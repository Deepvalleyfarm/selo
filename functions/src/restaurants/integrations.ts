/**
 * Restaurant Phase 6 — Enterprise Integrations Centre (I/O).
 *
 *  orgs/{orgId}/integrations/{id}  configuration (no secrets), status, wizard progress, health — read through callables
 *  integrationSecrets/{id}          credentials, inbound and signing secrets, encrypted (AES-256-GCM, OPEN_API_ENC_KEY) — server only
 *  integrationEvents/{id}           outbox: one event per order/menu change per integration; deterministic ids (no duplicates),
 *                                   retries with back-off, then FAILED (dead letter) until retried from the monitor
 *  integrationLogs/{id}             every call in and out, with outcome (archived with the other logs)
 *  integrationInbound/{id}          idempotency record for each inbound webhook id
 *
 * Inbound updates act as a restricted system member of the restaurant (orgMembers/{orgId}_integration_{id},
 * role "supervisor" + menu.price) and go through the same order and menu functions as staff — no second order engine.
 * Outbound calls only reach public HTTPS addresses: every connection's resolved IP is checked (SSRF protection),
 * redirects are not followed, responses are capped and timed out.
 */
import { randomBytes, randomUUID } from "node:crypto";
import dns from "node:dns";
import https from "node:https";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { HttpsError, onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall } from "../activity";
import { DB_ID, db, loadConfig, SMS_SECRETS } from "../config";
import { decrypt, encrypt, sha256, signWebhook, verifyWebhook } from "../open/crypto";
import { OPEN_API_ENC_KEY } from "../open/model";
import { nextDelayMin } from "../open/webhooks";
import { requireAdmin, str } from "../util";
import {
  CATEGORY_LABEL, CONNECTORS, EVENT_TYPES, REQUESTED_SYSTEMS, blockedIp, cleanConfig, health, inboundAction, mapOutbound, parseMenuCsv, standardOrder,
  urlProblem, type EventType, type IntegrationConfig,
} from "./integration-rules";
import { isOrgRole } from "./model";
import { requireMember } from "./orgs";

const SECRETS = [...SMS_SECRETS]; // OPEN_API_ENC_KEY is part of SMS_SECRETS
const encKey = () => process.env.OPEN_API_ENC_KEY || OPEN_API_ENC_KEY.value();
const intRef = (orgId: string, id: string) => db.doc(`orgs/${orgId}/integrations/${id}`);
const secRef = (id: string) => db.doc(`integrationSecrets/${id}`);
const sysUid = (id: string) => `integration_${id}`;
const ms = (t: any): number | null => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : null);

async function enabled(orgId: string) {
  const [cfg, org] = await Promise.all([loadConfig(), db.doc(`orgs/${orgId}`).get()]);
  if ((cfg as any).restaurantIntegrations === false) throw new HttpsError("failed-precondition", "Integrations are switched off on SeloNaChipa right now.");
  if (org.get("integrationsAllowed") === false) throw new HttpsError("permission-denied", "Integrations aren't enabled for this restaurant. Contact SeloNaChipa.");
}
async function audit(orgId: string, uid: string, action: string, after: unknown) {
  await db.collection("orgAudit").add({ orgId, actorUid: uid, action, before: null, after, at: FieldValue.serverTimestamp() });
}
async function log(orgId: string, iid: string, direction: "in" | "out", kind: string, ok: boolean, message: string, status?: number | null) {
  await db.collection("integrationLogs").add({ orgId, iid, direction, kind, ok, status: status ?? null, message: message.slice(0, 500), at: FieldValue.serverTimestamp() })
    .catch(() => undefined);
}

/* ================================================================ safe outbound HTTP */

type Http = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text: string }>;

/** HTTPS only; the address is checked at connection time (no DNS-rebinding window); no redirects; 10 s; 8 KB read. */
const safeHttp: Http = (url, init) => new Promise((resolve, reject) => {
  const p = urlProblem(url); if (p) return reject(new Error(p));
  const req = https.request(url, {
    method: init.method, headers: { ...init.headers, ...(init.body ? { "content-length": Buffer.byteLength(init.body) } : {}) }, timeout: 10_000,
    lookup: (host, opts, cb) => dns.lookup(host, { all: true }, (err, addrs) => {
      if (err) return (cb as any)(err);
      const list = addrs as dns.LookupAddress[];
      if (!list.length || list.some((a) => blockedIp(a.address))) return (cb as any)(new Error("That address is on a private or reserved network."));
      (opts as any).all ? (cb as any)(null, list) : (cb as any)(null, list[0].address, list[0].family);
    }),
  }, (res) => {
    let text = ""; res.setEncoding("utf8");
    res.on("data", (c) => { if (text.length < 8192) text += c; });
    res.on("end", () => resolve({ status: res.statusCode ?? 0, text: text.slice(0, 8192) }));
  });
  req.on("timeout", () => req.destroy(new Error("No answer within 10 seconds.")));
  req.on("error", reject);
  if (init.body) req.write(init.body);
  req.end();
});
let http: Http = safeHttp;
export function _setIntegrationTransport(f: Http | null) { http = f ?? safeHttp; }

interface Secrets { orgId: string; credEnc?: string | null; inboundSecretEnc: string; signingSecretEnc: string; token?: { enc: string; exp: number } | null; credHint?: string | null }
async function secrets(id: string) { return (await secRef(id).get()).data() as Secrets | undefined; }

/** Authorization header for the integration's auth method (client-credentials tokens are cached until a minute before expiry). */
async function authHeaders(id: string, c: IntegrationConfig): Promise<Record<string, string>> {
  const s = await secrets(id);
  const cred = s?.credEnc ? JSON.parse(decrypt(s.credEnc, encKey())) as Record<string, string> : {};
  switch (c.auth) {
    case "api_key_header": return cred.apiKey ? { [c.apiKeyHeader ?? "X-API-Key"]: cred.apiKey } : {};
    case "bearer": return cred.token ? { authorization: `Bearer ${cred.token}` } : {};
    case "basic": return cred.username ? { authorization: `Basic ${Buffer.from(`${cred.username}:${cred.password ?? ""}`).toString("base64")}` } : {};
    case "oauth2_client_credentials": {
      if (s?.token && s.token.exp > Date.now() + 60_000) return { authorization: `Bearer ${decrypt(s.token.enc, encKey())}` };
      if (!c.tokenUrl) throw new Error("Add the token URL for OAuth.");
      const body = new URLSearchParams({ grant_type: "client_credentials", client_id: cred.clientId ?? "", client_secret: cred.clientSecret ?? "", ...(cred.scope ? { scope: cred.scope } : {}) }).toString();
      const r = await http(c.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body });
      if (r.status < 200 || r.status >= 300) throw new Error(`Token request refused (HTTP ${r.status}).`);
      const j = JSON.parse(r.text || "{}");
      if (!j.access_token) throw new Error("The token response had no access_token.");
      await secRef(id).update({ token: { enc: encrypt(String(j.access_token), encKey()), exp: Date.now() + Math.max(60, Number(j.expires_in) || 3600) * 1000 } });
      return { authorization: `Bearer ${j.access_token}` };
    }
    default: return {};
  }
}

/** One signed request to the external system. */
async function send(orgId: string, id: string, c: IntegrationConfig, ep: { method: string; path: string }, payload: unknown, eventId: string) {
  const s = await secrets(id);
  const body = ep.method === "GET" ? undefined : JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  const signing = s?.signingSecretEnc ? decrypt(s.signingSecretEnc, encKey()) : "";
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json", "user-agent": "SeloNaChipa-Integrations/1",
    "idempotency-key": eventId, "webhook-id": eventId, "webhook-timestamp": String(ts), ...(body && signing ? { "webhook-signature": signWebhook(signing, eventId, ts, body) } : {}),
    ...c.headers, ...(await authHeaders(id, c)) };
  const url = c.baseUrl + ep.path.replace(/\{orderId\}/g, encodeURIComponent(String((payload as any)?.data?.orderId ?? "")));
  const t0 = Date.now();
  const r = await http(url, { method: ep.method, headers, body });
  return { ...r, ms: Date.now() - t0 };
}

/* ================================================================ catalogue, list, save */

export const merchant_integrationCatalogue = onCall(async (req) => {
  const { orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  await enabled(orgId);
  return { categories: CATEGORY_LABEL, connectors: CONNECTORS, notYetSupported: REQUESTED_SYSTEMS, events: EVENT_TYPES,
    inboundUrl: `https://${process.env.FUNCTION_REGION ?? "us-central1"}-${process.env.GCLOUD_PROJECT}.cloudfunctions.net/integration_inbound`,
    contract: { version: "2026-12-01", outbound: "POST JSON {id,type,version,data:StandardOrder}, headers webhook-id, webhook-timestamp, webhook-signature (v1,HMAC-SHA256 of id.timestamp.body), idempotency-key",
      inbound: "POST JSON {type: menu.upsert|stock.update|order.status, data}, same signature headers using the inbound secret, query ?i=<integration id>" } };
});

async function stats(id: string) {
  const since = Timestamp.fromMillis(Date.now() - 86_400_000);
  const [failed, pending] = await Promise.all([
    db.collection("integrationEvents").where("iid", "==", id).where("status", "==", "FAILED").where("createdAt", ">=", since).count().get(),
    db.collection("integrationEvents").where("iid", "==", id).where("status", "in", ["PENDING", "RETRYING"]).count().get(),
  ]);
  return { failed24h: failed.data().count, pending: pending.data().count };
}

export const merchant_integrations = onCall(async (req) => {
  const { orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  await enabled(orgId);
  const snap = await db.collection(`orgs/${orgId}/integrations`).orderBy("createdAt", "desc").limit(50).get();
  const list = await Promise.all(snap.docs.map(async (d) => {
    const x = d.data(), st = await stats(d.id), s = await secrets(d.id);
    return { id: d.id, ...x, credHint: s?.credHint ?? null, createdAt: ms(x.createdAt), updatedAt: ms(x.updatedAt), lastSuccessAt: ms(x.lastSuccessAt), lastReceivedAt: ms(x.lastReceivedAt),
      lastTest: x.lastTest ? { ...x.lastTest, at: ms(x.lastTest.at) } : null, ...st,
      health: health({ status: x.status, lastSuccessAt: ms(x.lastSuccessAt), ...st, credentialExpiresAt: x.config?.credentialExpiresAt }, Date.now()) };
  }));
  return { integrations: list };
});

/** Create or update (steps 1–6). Credentials are encrypted and never returned; only a hint like "••••a1b2". */
export const merchant_integrationSave = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  await enabled(orgId);
  const { config, problem } = cleanConfig(req.data?.config);
  if (!config) throw new HttpsError("invalid-argument", problem!);
  const branches = new Set((await db.collection(`orgs/${orgId}/branches`).get()).docs.map((d) => d.id));
  for (const b of Object.values(config.branchMap)) if (!branches.has(b)) throw new HttpsError("invalid-argument", `Branch mapping points to an unknown branch (${b}).`);
  const org = (await db.doc(`orgs/${orgId}`).get()).data()!;
  const listingIds = Object.values(config.productMap);
  for (let i = 0; i < listingIds.length; i += 30) {
    const chunk = listingIds.slice(i, i + 30);
    const got = await db.getAll(...chunk.map((l) => db.doc(`listings/${l}`)));
    const bad = got.find((g) => !g.exists || g.get("sellerUid") !== org.legacySellerUid);
    if (bad) throw new HttpsError("invalid-argument", `Product mapping points to an item that isn't on your menu (${bad.id}).`);
  }
  if (config.auth === "oauth2_client_credentials") { const p = urlProblem(config.tokenUrl ?? ""); if (p) throw new HttpsError("invalid-argument", `Token URL: ${p}`); }
  const id = typeof req.data?.integrationId === "string" && /^int_[a-z0-9]{12}$/.test(req.data.integrationId) ? req.data.integrationId : `int_${randomBytes(6).toString("hex")}`;
  const ref = intRef(orgId, id), cur = (await ref.get()).data();
  if (req.data?.integrationId && !cur) throw new HttpsError("not-found", "Integration not found.");
  const cred = req.data?.credentials && typeof req.data.credentials === "object" ? Object.fromEntries(Object.entries(req.data.credentials as Record<string, unknown>)
    .filter(([k, v]) => ["apiKey", "token", "username", "password", "clientId", "clientSecret", "scope"].includes(k) && typeof v === "string" && v).map(([k, v]) => [k, String(v).slice(0, 2000)])) : null;
  const hint = cred ? `••••${String(cred.apiKey ?? cred.token ?? cred.clientSecret ?? cred.password ?? "").slice(-4)}` : null;
  await db.runTransaction(async (tx) => {
    const s = (await tx.get(secRef(id))).data();
    tx.set(ref, { config, status: cur?.status === "active" ? "active" : cur?.status ?? "draft", wizardStep: Math.max(Number(cur?.wizardStep ?? 0), Number(req.data?.step) || 6),
      updatedAt: FieldValue.serverTimestamp(), updatedBy: uid, ...(cur ? {} : { createdAt: FieldValue.serverTimestamp(), createdBy: uid, lastTest: null }) }, { merge: true });
    tx.set(secRef(id), {
      orgId, inboundSecretEnc: s?.inboundSecretEnc ?? encrypt(`whsec_${randomBytes(24).toString("base64")}`, encKey()),
      signingSecretEnc: s?.signingSecretEnc ?? encrypt(`whsec_${randomBytes(24).toString("base64")}`, encKey()),
      ...(cred ? { credEnc: encrypt(JSON.stringify(cred), encKey()), credHint: hint, token: null } : {}),
    }, { merge: true });
  });
  await audit(orgId, uid, cur ? "integration.updated" : "integration.created", { id, name: config.name, connector: config.connector, credentialsChanged: !!cred });
  return { id };
});

/* ================================================================ test, sample, activate */

/** Step 7: DNS + TLS + authentication + the health endpoint (or the base address) answers. */
export const merchant_integrationTest = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  const id = str(req.data?.integrationId, "integration", 40);
  const cur = (await intRef(orgId, id).get()).data();
  if (!cur) throw new HttpsError("not-found", "Integration not found.");
  const c = cur.config as IntegrationConfig;
  let result: { ok: boolean; status: number | null; message: string; ms: number | null };
  if (c.connector === "menu_file_import") result = { ok: true, status: null, message: "File import needs no connection.", ms: null };
  else {
    try {
      const r = await send(orgId, id, c, c.endpoints.health ?? { method: "GET", path: "" }, { id: `test_${Date.now()}`, type: "health", data: {} }, `test_${randomUUID()}`);
      const ok = r.status >= 200 && r.status < 400;
      result = { ok, status: r.status, ms: r.ms, message: ok ? `Connected (HTTP ${r.status}, ${r.ms} ms).`
        : r.status === 401 || r.status === 403 ? `Connected, but the credentials were refused (HTTP ${r.status}).` : `The system answered HTTP ${r.status}.` };
    } catch (e) { result = { ok: false, status: null, ms: null, message: (e as Error).message }; }
  }
  await intRef(orgId, id).update({ lastTest: { ...result, at: FieldValue.serverTimestamp(), by: uid }, wizardStep: Math.max(Number(cur.wizardStep ?? 0), result.ok ? 7 : 6),
    ...(cur.status === "draft" && result.ok ? { status: "testing" } : {}) });
  await log(orgId, id, "out", "test", result.ok, result.message, result.status);
  return result;
});

/** Step 8: what the external system would receive for a real order (latest order, or a sample), plus mapping gaps. */
export const merchant_integrationSample = onCall(async (req) => {
  const { orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  const id = str(req.data?.integrationId, "integration", 40);
  const cur = (await intRef(orgId, id).get()).data();
  if (!cur) throw new HttpsError("not-found", "Integration not found.");
  const c = cur.config as IntegrationConfig;
  const last = (await db.collection("orders").where("orgId", "==", orgId).orderBy("createdAt", "desc").limit(1).get()).docs[0];
  const o = last?.data() ?? { state: "ESCROW_LOCKED", kitchen: { status: "awaiting_acceptance" }, fulfilment: "collection", buyerName: "Sample Customer",
    items: [{ listingId: Object.values(c.productMap)[0] ?? "lst_sample", title: "Sample meal", qty: 1, unitNgwee: 8500, lineNgwee: 8500, mods: [] }], goodsNgwee: 8500, totalNgwee: 8500 };
  const std = standardOrder({ ...o, createdMs: ms(o.createdAt) ?? Date.now() }, last?.id ?? "ord_sample", c);
  const body = mapOutbound({ id: "evt_sample", type: "order.paid", data: std as any }, c.fieldMap);
  const unmappedProducts = std.items.filter((i) => !i.externalProductId).map((i) => i.title);
  const unmappedBranch = std.branchId && !std.externalBranchId ? std.branchId : null;
  await intRef(orgId, id).update({ wizardStep: Math.max(Number(cur.wizardStep ?? 0), 8) });
  return { fromRealOrder: !!last, standard: std, body, gaps: { unmappedProducts, unmappedBranch, missingEndpoints: c.events.filter((e) => !c.endpoints[e]) } };
});

/** Sends one real test event (marked test: true) through the full pipeline so the restaurant can confirm it arrives. */
export const merchant_integrationSendTest = onCall({ secrets: SECRETS }, async (req) => {
  const { orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  const id = str(req.data?.integrationId, "integration", 40);
  const cur = (await intRef(orgId, id).get()).data();
  if (!cur) throw new HttpsError("not-found", "Integration not found.");
  const c = cur.config as IntegrationConfig;
  const type = (c.events[0] ?? "order.paid") as EventType;
  if (!c.endpoints[type]) throw new HttpsError("failed-precondition", `Set an endpoint for ${type} first.`);
  const evt = `itest_${randomBytes(8).toString("hex")}`;
  await db.doc(`integrationEvents/${evt}`).set({ orgId, iid: id, type, subject: "test", test: true, data: { test: true, orderId: "TEST-ORDER", note: "Test event from SeloNaChipa" },
    status: "PENDING", attempts: 0, nextAttemptAt: Timestamp.now(), createdAt: FieldValue.serverTimestamp() });
  return { eventId: evt, status: await deliverIntegrationEvent(evt, true) };
});

/** Step 9: go live. Needs a passing connection test (except file import). */
export const merchant_integrationActivate = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  await enabled(orgId);
  const id = str(req.data?.integrationId, "integration", 40);
  const cur = (await intRef(orgId, id).get()).data();
  if (!cur) throw new HttpsError("not-found", "Integration not found.");
  const c = cur.config as IntegrationConfig;
  if (c.connector !== "menu_file_import" && !cur.lastTest?.ok) throw new HttpsError("failed-precondition", "Run a successful connection test first.");
  const branchIds = (await db.collection(`orgs/${orgId}/branches`).get()).docs.map((d) => d.id);
  await db.runTransaction(async (tx) => {
    tx.update(intRef(orgId, id), { status: "active", activatedAt: FieldValue.serverTimestamp(), activatedBy: uid, wizardStep: 10 });
    // Restricted system member used by inbound updates: orders and kitchen, branch availability, prices.
    tx.set(db.doc(`orgMembers/${orgId}_${sysUid(id)}`), { orgId, uid: sysUid(id), role: "supervisor", status: "active", branchIds, grants: ["menu.price"], revokes: [],
      system: true, name: `Integration: ${c.name}`, createdAt: FieldValue.serverTimestamp() });
  });
  await audit(orgId, uid, "integration.activated", { id, name: c.name, env: c.env });
  return { status: "active" };
});

/** Monitor actions: pause, resume, retry failed, rotate inbound secret, revoke credentials, disconnect. */
export const merchant_integrationAction = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  const id = str(req.data?.integrationId, "integration", 40);
  const action = String(req.data?.action ?? "");
  const cur = (await intRef(orgId, id).get()).data();
  if (!cur) throw new HttpsError("not-found", "Integration not found.");
  const memberRef = db.doc(`orgMembers/${orgId}_${sysUid(id)}`);
  let out: Record<string, unknown> = { ok: true };
  switch (action) {
    case "pause": await intRef(orgId, id).update({ status: "paused" }); await memberRef.set({ status: "suspended" }, { merge: true }); break;
    case "resume":
      await enabled(orgId);
      if (cur.status !== "paused") throw new HttpsError("failed-precondition", "Only a paused integration can be resumed.");
      await intRef(orgId, id).update({ status: "active" }); await memberRef.set({ status: "active" }, { merge: true }); break;
    case "retry_failed": {
      const failed = await db.collection("integrationEvents").where("iid", "==", id).where("status", "==", "FAILED").limit(200).get();
      const b = db.batch(); failed.docs.forEach((d) => b.update(d.ref, { status: "RETRYING", attempts: 0, nextAttemptAt: Timestamp.now(), lastError: null })); await b.commit();
      out = { retried: failed.size }; break;
    }
    case "rotate_inbound_secret": {
      const secret = `whsec_${randomBytes(24).toString("base64")}`;
      await secRef(id).update({ inboundSecretEnc: encrypt(secret, encKey()) });
      out = { inboundSecret: secret, note: "Shown once. Paste it into your system now." }; break;
    }
    case "show_signing_secret": {
      // Needed once to configure signature checks on the receiving side; every reveal is audited.
      const s = await secrets(id); out = { signingSecret: s?.signingSecretEnc ? decrypt(s.signingSecretEnc, encKey()) : null }; break;
    }
    case "revoke_credentials": await secRef(id).update({ credEnc: null, credHint: null, token: null }); break;
    case "disconnect":
      await intRef(orgId, id).update({ status: "disconnected", disconnectedAt: FieldValue.serverTimestamp() });
      await memberRef.set({ status: "suspended" }, { merge: true });
      await secRef(id).update({ credEnc: null, credHint: null, token: null });
      break;
    default: throw new HttpsError("invalid-argument", "Unknown action.");
  }
  await audit(orgId, uid, `integration.${action}`, { id, ...(action === "retry_failed" ? out : {}) });
  return out;
});

/** Monitoring: events (with retry history), logs and counts. */
export const merchant_integrationLogs = onCall(async (req) => {
  const { orgId } = await requireMember(req, req.data?.orgId, "integrations.manage");
  const id = str(req.data?.integrationId, "integration", 40);
  if (!(await intRef(orgId, id).get()).exists) throw new HttpsError("not-found", "Integration not found.");
  const [ev, lg] = await Promise.all([
    db.collection("integrationEvents").where("iid", "==", id).orderBy("createdAt", "desc").limit(100).get(),
    db.collection("integrationLogs").where("iid", "==", id).orderBy("at", "desc").limit(100).get(),
  ]);
  return { events: ev.docs.map((d) => { const x = d.data(); return { id: d.id, type: x.type, subject: x.subject, status: x.status, attempts: x.attempts, lastStatus: x.lastStatus ?? null,
      lastError: x.lastError ?? null, test: !!x.test, createdAt: ms(x.createdAt), deliveredAt: ms(x.deliveredAt), nextAttemptAt: ms(x.nextAttemptAt), history: x.history ?? [] }; }),
    logs: lg.docs.map((d) => ({ id: d.id, ...d.data(), at: ms(d.get("at")) })), ...(await stats(id)) };
});

/* ================================================================ CSV menu import */

/** Prices and availability from a POS export. Dry run first (shows what would change), then apply. */
export const merchant_menuImport = onCall({ timeoutSeconds: 120 }, async (req) => {
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId, "integrations.manage");
  const csv = String(req.data?.csv ?? "");
  if (csv.length > 1_000_000) throw new HttpsError("invalid-argument", "The file is too large (1 MB max).");
  const { rows, problems } = parseMenuCsv(csv);
  const org = (await db.doc(`orgs/${orgId}`).get()).data()!;
  const iid = typeof req.data?.integrationId === "string" ? req.data.integrationId : null;
  const productMap: Record<string, string> = iid ? ((await intRef(orgId, iid).get()).get("config.productMap") ?? {}) : {};
  const menu = (await db.collection("listings").where("sellerUid", "==", org.legacySellerUid).limit(2000).get()).docs;
  const byTitle = new Map(menu.map((d) => [String(d.get("title") ?? "").trim().toLowerCase(), d]));
  const byId = new Map(menu.map((d) => [d.id, d]));
  const changes: { listingId: string; title: string; externalId: string; priceNgwee?: number; availability?: string }[] = [];
  const unmatched: string[] = [];
  for (const r of rows) {
    const d = byId.get(productMap[r.externalId]) ?? byTitle.get(r.name.trim().toLowerCase());
    if (!d) { unmatched.push(r.name || r.externalId); continue; }
    const c: (typeof changes)[number] = { listingId: d.id, title: d.get("title"), externalId: r.externalId };
    if (r.priceNgwee != null && r.priceNgwee !== d.get("priceNgwee")) c.priceNgwee = r.priceNgwee;
    const curAv = d.get("restaurant.availability") ?? "available";
    if (r.available != null && (r.available ? "available" : "sold_out") !== curAv) c.availability = r.available ? "available" : "sold_out";
    if (c.priceNgwee != null || c.availability) changes.push(c);
  }
  if (req.data?.apply !== true) return { dryRun: true, rows: rows.length, changes, unmatched, problems };
  const { can } = await import("./model");
  if (changes.some((c) => c.priceNgwee != null) && !can(m, "menu.price")) throw new HttpsError("permission-denied", "Your role can't change prices.");
  if (changes.some((c) => c.availability) && (!can(m, "menu.availability") || !isOrgRole(m.role))) throw new HttpsError("permission-denied", "Only head office can change availability everywhere.");
  for (let i = 0; i < changes.length; i += 400) {
    const b = db.batch();
    for (const c of changes.slice(i, i + 400)) b.update(db.doc(`listings/${c.listingId}`), { ...(c.priceNgwee != null ? { priceNgwee: c.priceNgwee } : {}),
      ...(c.availability ? { "restaurant.availability": c.availability } : {}), updatedAt: FieldValue.serverTimestamp() });
    await b.commit();
  }
  await audit(orgId, uid, "menu.imported", { rows: rows.length, changed: changes.length, unmatched: unmatched.length, sample: changes.slice(0, 20) });
  if (iid) await log(orgId, iid, "in", "menu.import", true, `${changes.length} items changed from ${rows.length} rows`);
  return { dryRun: false, rows: rows.length, changed: changes.length, unmatched, problems };
});

/* ================================================================ outbound events */

const eventIdFor = (iid: string, type: string, subject: string, version: string | number) => `ie_${sha256(`${iid}|${type}|${subject}|${version}`).slice(0, 28)}`;

/** Called from the order trigger: one event per subscribed, active integration of the restaurant. */
export async function emitIntegrationEvents(orgId: string, type: EventType, subject: string, order: Record<string, any>, version: string | number) {
  const active = await db.collection(`orgs/${orgId}/integrations`).where("status", "==", "active").get();
  for (const d of active.docs) {
    const c = d.get("config") as IntegrationConfig;
    if (!c.events.includes(type) || !c.endpoints[type]) continue;
    const id = eventIdFor(d.id, type, subject, version);
    const data = type === "menu.updated" ? order : standardOrder(order, subject, c);
    await db.doc(`integrationEvents/${id}`).create({ orgId, iid: d.id, type, subject, data, status: "PENDING", attempts: 0, nextAttemptAt: Timestamp.now(),
      createdAt: FieldValue.serverTimestamp() }).catch(() => undefined); // already emitted (duplicate trigger) → ignored
  }
}

/** Delivers one event; retries with back-off up to the integration's limit, then FAILED (kept for manual retry). */
export async function deliverIntegrationEvent(id: string, force = false): Promise<string> {
  const ref = db.doc(`integrationEvents/${id}`);
  const ev = (await ref.get()).data();
  if (!ev || ev.status === "DELIVERED" || ev.status === "SKIPPED") return ev?.status ?? "MISSING";
  const integ = (await intRef(ev.orgId, ev.iid).get()).data();
  if (!integ || (!force && integ.status !== "active")) { await ref.update({ status: "SKIPPED", lastError: integ ? `integration ${integ.status}` : "integration deleted" }); return "SKIPPED"; }
  const c = integ.config as IntegrationConfig;
  const ep = c.endpoints[ev.type as EventType];
  if (!ep) { await ref.update({ status: "SKIPPED", lastError: "no endpoint for this event" }); return "SKIPPED"; }
  let status = 0, err: string | null = null, took = 0;
  try {
    const r = await send(ev.orgId, ev.iid, c, ep, mapOutbound({ id, type: ev.type, data: ev.data }, c.fieldMap), id);
    status = r.status; took = r.ms;
    if (status < 200 || status >= 300) err = `HTTP ${status}: ${r.text.slice(0, 200)}`;
  } catch (e) { err = (e as Error).message.slice(0, 300); }
  const attempts = (ev.attempts ?? 0) + 1;
  const history = [...(ev.history ?? []), { at: Date.now(), status: status || null, error: err, ms: took }].slice(-10);
  if (!err) {
    await ref.update({ status: "DELIVERED", attempts, lastStatus: status, deliveredAt: FieldValue.serverTimestamp(), lastError: null, history });
    await intRef(ev.orgId, ev.iid).update({ lastSuccessAt: FieldValue.serverTimestamp(), lastError: null });
    await log(ev.orgId, ev.iid, "out", ev.type, true, `${ev.type} ${ev.subject} delivered`, status);
    return "DELIVERED";
  }
  // 4xx other than 408/429 won't succeed on retry: fail at once (dead letter) so it's visible.
  const permanent = status >= 400 && status < 500 && ![408, 429].includes(status);
  const failed = permanent || attempts >= (c.retry?.maxAttempts ?? 6);
  await ref.update({ status: failed ? "FAILED" : "RETRYING", attempts, lastStatus: status || null, lastError: err, history,
    nextAttemptAt: failed ? null : Timestamp.fromMillis(Date.now() + nextDelayMin(attempts - 1) * 60_000) });
  await intRef(ev.orgId, ev.iid).update({ lastError: { at: FieldValue.serverTimestamp(), message: err } });
  await log(ev.orgId, ev.iid, "out", ev.type, false, `${ev.type} ${ev.subject}: ${err}`, status || null);
  if (failed && !ev.test) {
    const { orgNotify } = await import("./notifications");
    await orgNotify(ev.orgId, null, "integration_failure", `Integration problem: ${c.name}`, `${ev.type} for order ${ev.subject} couldn't be delivered: ${err}`, `#integrations`).catch(() => undefined);
  }
  return failed ? "FAILED" : "RETRYING";
}

export const onIntegrationEvent = onDocumentCreated({ document: "integrationEvents/{id}", database: DB_ID, secrets: SECRETS }, async (e) => {
  if (e.data?.get("test")) return; // test events are sent directly by the caller
  await deliverIntegrationEvent(e.params.id);
});

export const scheduled_integrationRetry = onSchedule({ schedule: "every 1 minutes", secrets: SECRETS, timeoutSeconds: 120 }, async () => {
  const due = await db.collection("integrationEvents").where("status", "==", "RETRYING").where("nextAttemptAt", "<=", Timestamp.now()).orderBy("nextAttemptAt").limit(100).get();
  for (const d of due.docs) await deliverIntegrationEvent(d.id).catch((e) => logger.error("integration retry", d.id, String(e)));
});

/** Daily: credential expiry warnings to the restaurant. */
export const scheduled_integrationHealth = onSchedule({ schedule: "0 7 * * *", timeZone: "Africa/Lusaka" }, async () => {
  const soon = Date.now() + 14 * 86_400_000;
  const all = await db.collectionGroup("integrations").where("status", "==", "active").get();
  const { orgNotify } = await import("./notifications");
  for (const d of all.docs) {
    const exp = Number(d.get("config.credentialExpiresAt") ?? 0);
    if (exp && exp < soon) await orgNotify(d.ref.parent.parent!.id, null, "integration_failure", `Credentials expiring: ${d.get("config.name")}`,
      exp < Date.now() ? "The credentials have expired. Update them in the Integrations Centre." : `They expire on ${new Date(exp).toDateString()}. Update them in the Integrations Centre.`, "#integrations").catch(() => undefined);
  }
});

/* ================================================================ inbound webhooks */

/**
 * POST /integration_inbound?i=<integration id> — signed with the integration's inbound secret.
 *   menu.upsert  { items: [{ externalProductId, priceNgwee?, available? }] }
 *   stock.update { items: [{ externalProductId, available, externalBranchId? }] }
 *   order.status { orderId, status }   (status mapped through the restaurant's order status map)
 * Every webhook id is processed once (repeats answer 200 with duplicate: true).
 */
export const integration_inbound = onRequest({ secrets: SECRETS, cors: false }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ error: "POST only" }); return; }
  const iid = String(req.query.i ?? "");
  const s = /^int_[a-z0-9]{12}$/.test(iid) ? await secrets(iid) : undefined;
  if (!s) { res.status(404).json({ error: "unknown integration" }); return; }
  const raw = (req as any).rawBody?.toString("utf8") ?? JSON.stringify(req.body ?? {});
  const wid = String(req.header("webhook-id") ?? ""), ts = Number(req.header("webhook-timestamp")), sig = String(req.header("webhook-signature") ?? "");
  if (!wid || !verifyWebhook(decrypt(s.inboundSecretEnc, encKey()), wid, ts, raw, sig)) {
    await log(s.orgId, iid, "in", "signature", false, "Rejected: missing or wrong signature", 401); res.status(401).json({ error: "bad signature" }); return;
  }
  const integ = (await intRef(s.orgId, iid).get()).data();
  if (integ?.status !== "active") { res.status(409).json({ error: `integration ${integ?.status ?? "missing"}` }); return; }
  const seen = db.doc(`integrationInbound/${iid}_${sha256(wid).slice(0, 32)}`);
  try { await seen.create({ orgId: s.orgId, iid, at: FieldValue.serverTimestamp() }); } catch { res.status(200).json({ ok: true, duplicate: true }); return; }
  let body: any; try { body = JSON.parse(raw); } catch { res.status(400).json({ error: "invalid JSON" }); return; }
  const c = integ.config as IntegrationConfig;
  const actor = { auth: { uid: sysUid(iid), token: {} }, rawRequest: { ip: req.ip } };
  const results: unknown[] = [];
  try {
    const orders = await import("./orders");
    if (body.type === "order.status") {
      const action = inboundAction(String(body.data?.status ?? ""), c.orderStatusMap);
      if (!action) throw new HttpsError("invalid-argument", `No mapping for status "${body.data?.status}".`);
      results.push(await (orders.merchant_order as any).run({ ...actor, data: { orgId: s.orgId, orderId: String(body.data?.orderId ?? ""), action,
        ...(action === "reject" ? { reason: String(body.data?.reason ?? "Rejected in POS") } : {}) } }));
    } else if (body.type === "menu.upsert" || body.type === "stock.update") {
      const branchFor = (ext?: string) => (ext ? c.branchMap[ext] : undefined);
      const branchIds = (await db.collection(`orgs/${s.orgId}/branches`).get()).docs.map((d) => d.id);
      for (const it of (body.data?.items ?? []).slice(0, 500)) {
        const listingId = c.productMap[String(it.externalProductId ?? "")];
        if (!listingId) { results.push({ externalProductId: it.externalProductId, error: "not mapped" }); continue; }
        const changes: Record<string, unknown> = {};
        if (body.type === "menu.upsert" && it.priceNgwee != null) changes.priceNgwee = Number(it.priceNgwee);
        if (it.available != null) {
          const v = it.available ? "available" : "sold_out";
          const only = branchFor(it.externalBranchId);
          changes.branchAvailability = Object.fromEntries((only ? [only] : branchIds).map((b) => [b, v]));
        }
        if (!Object.keys(changes).length) continue;
        try { await (orders.merchant_menuUpdate as any).run({ ...actor, data: { orgId: s.orgId, listingId, changes } }); results.push({ externalProductId: it.externalProductId, ok: true }); }
        catch (e) { results.push({ externalProductId: it.externalProductId, error: (e as Error).message }); }
      }
    } else throw new HttpsError("invalid-argument", "Unknown type. Use menu.upsert, stock.update or order.status.");
    await intRef(s.orgId, iid).update({ lastReceivedAt: FieldValue.serverTimestamp() });
    await log(s.orgId, iid, "in", body.type, true, `${body.type}: ${JSON.stringify(results).slice(0, 300)}`, 200);
    res.status(200).json({ ok: true, results });
  } catch (e) {
    await seen.delete().catch(() => undefined); // let the sender retry after fixing
    const msg = (e as Error).message;
    await log(s.orgId, iid, "in", String(body?.type ?? "unknown"), false, msg, 422);
    res.status(422).json({ error: msg });
  }
});

/* ================================================================ super admin */

/** Platform view of every restaurant integration, and the per-restaurant switch (audited). */
export const admin_restaurantIntegrations = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "compliance");
  if (req.data?.orgId && typeof req.data?.allowed === "boolean") {
    await db.doc(`orgs/${req.data.orgId}`).update({ integrationsAllowed: req.data.allowed });
    if (!req.data.allowed) {
      const act = await db.collection(`orgs/${req.data.orgId}/integrations`).where("status", "==", "active").get();
      for (const d of act.docs) { await d.ref.update({ status: "paused" }); await db.doc(`orgMembers/${req.data.orgId}_${sysUid(d.id)}`).set({ status: "suspended" }, { merge: true }); }
    }
    const { audit: adminAudit } = await import("../util");
    await adminAudit(a, req.data.allowed ? "restaurant.integrations_allowed" : "restaurant.integrations_blocked", `orgs/${req.data.orgId}`, null, { allowed: req.data.allowed });
  }
  const all = await db.collectionGroup("integrations").limit(500).get();
  return { integrations: await Promise.all(all.docs.map(async (d) => {
    const x = d.data(), st = await stats(d.id);
    return { id: d.id, orgId: d.ref.parent.parent!.id, name: x.config?.name, connector: x.config?.connector, env: x.config?.env, status: x.status,
      lastSuccessAt: ms(x.lastSuccessAt), lastReceivedAt: ms(x.lastReceivedAt), lastError: x.lastError?.message ?? null, ...st,
      health: health({ status: x.status, lastSuccessAt: ms(x.lastSuccessAt), ...st, credentialExpiresAt: x.config?.credentialExpiresAt }, Date.now()) };
  })) };
});
