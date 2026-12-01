/**
 * Corporate Logistics API — Business portal integration settings (Logistics Phase 5).
 * An organisation's account owner (or anyone granted api.manage) enables the API, issues and rotates credentials,
 * sets the webhook, runs sandbox tests and reads request and webhook logs. The integration is an Open Network
 * partner record linked to the organisation (openPartners/{ptn_org_…}.orgId), so OAuth, scopes, rate limits,
 * idempotency, audit and webhook delivery are the existing gateway's — not a second API stack.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { LIPILA_API_KEY, MAPS_API_KEY, SMS_SECRETS, db } from "../config";
import { OPEN_SECRETS, ORG_API_SCOPES, ORG_EVENTS, type Env, type Partner } from "../open/model";
import { lgAudit, requireLogistics } from "./orgs";

const opts = { secrets: [...SMS_SECRETS, ...OPEN_SECRETS, LIPILA_API_KEY, MAPS_API_KEY] };
const ms = (t: any): number | null => (t?.toMillis ? t.toMillis() : null);
export const orgPartnerId = (orgId: string) => `ptn_${orgId}`;

async function integration(req: any, needActive = true) {
  const ctx = await requireLogistics(req, req.data?.orgId, "api.manage");
  const pid = orgPartnerId(ctx.orgId);
  const p = (await db.doc(`openPartners/${pid}`).get()).data() as Partner | undefined;
  if (needActive && (!p || p.status !== "ACTIVE")) throw new HttpsError("failed-precondition", "Turn on the API first.");
  return { ...ctx, pid, p };
}

/** Integration overview: status, credentials, webhook, usage (30 days), recent requests and webhook deliveries. */
export const logistics_apiStatus = onCall(opts, async (req) => {
  const { orgId, pid, p } = await integration(req, false);
  if (!p) return { enabled: false, scopes: ORG_API_SCOPES, events: ORG_EVENTS };
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const [clients, usage, calls, events] = await Promise.all([
    db.collection("openClients").where("partnerId", "==", pid).get(),
    db.collection("openUsage").where("pid", "==", pid).where("day", ">=", since).get(),
    db.collection("openAudit").where("pid", "==", pid).orderBy("at", "desc").limit(100).get(),
    db.collection("openEvents").where("pid", "==", pid).orderBy("createdAt", "desc").limit(100).get(),
  ]);
  return {
    enabled: p.status === "ACTIVE", status: p.status, partnerId: pid, orgId, scopes: p.scopes, events: ORG_EVENTS, rateLimitPerMin: p.rateLimitPerMin,
    environments: p.environments, webhook: { url: p.webhook?.url ?? null, events: p.webhook?.events ?? [], hasSecret: !!p.webhook?.secretEnc },
    clients: clients.docs.filter((c) => !c.get("portal")).map((c) => ({ clientId: c.id, env: c.get("env"), status: c.get("status"), createdAt: ms(c.get("createdAt")),
      rotatedAt: ms(c.get("rotatedAt")), lastTokenAt: ms(c.get("lastTokenAt")) })),
    usage: usage.docs.map((s) => ({ day: s.get("day"), env: s.get("env"), calls: s.get("calls") ?? 0, errors: s.get("errors") ?? 0 })).sort((a, b) => a.day.localeCompare(b.day)),
    requests: calls.docs.map((d) => ({ id: d.id, env: d.get("env"), method: d.get("method"), path: d.get("path"), status: d.get("status"), ms: d.get("ms"), clientId: d.get("cid"), at: ms(d.get("at")) })),
    deliveries: events.docs.map((d) => ({ id: d.id, env: d.get("env"), type: d.get("type"), subject: d.get("subject"), status: d.get("status"), attempts: d.get("attempts") ?? 0,
      lastStatus: d.get("lastStatus") ?? null, lastError: d.get("lastError") ?? null, createdAt: ms(d.get("createdAt")) })),
  };
});

/** Turn the API on (or back on) for this organisation: sandbox and production, organisation scopes only. */
export const logistics_apiEnable = onCall(opts, async (req) => {
  const { uid, orgId, org, pid, p } = await integration(req, false);
  const name = `${org.tradingName ?? org.name} (Business API)`;
  if (!p) {
    await db.doc(`openPartners/${pid}`).create({ name, slug: pid, status: "ACTIVE", orgId, services: { commerce: false, logistics: true }, scopes: ORG_API_SCOPES,
      environments: { sandbox: true, production: true }, rateLimitPerMin: 120, pricing: {}, webhook: null, ownerUids: [], contact: { name: org.contactName ?? "", email: org.email ?? "", phone: org.phone ?? "" },
      createdAt: FieldValue.serverTimestamp(), createdBy: `org:${uid}` });
  } else await db.doc(`openPartners/${pid}`).update({ status: "ACTIVE", scopes: ORG_API_SCOPES, updatedAt: FieldValue.serverTimestamp() });
  await db.doc(`orgs/${orgId}`).update({ apiPartnerId: pid, apiEnabled: true });
  await lgAudit(orgId, uid, "api.enabled", null, { partnerId: pid });
  return { enabled: true, partnerId: pid };
});

/** Turn the API off: every token stops working at once and no more webhooks are sent. Credentials are kept (revoke them separately). */
export const logistics_apiDisable = onCall(opts, async (req) => {
  const { uid, orgId, pid, p } = await integration(req, false);
  if (!p) return { enabled: false };
  await db.doc(`openPartners/${pid}`).update({ status: "SUSPENDED", updatedAt: FieldValue.serverTimestamp() });
  await db.doc(`orgs/${orgId}`).update({ apiPartnerId: FieldValue.delete(), apiEnabled: false });
  await lgAudit(orgId, uid, "api.disabled", null, { partnerId: pid });
  return { enabled: false };
});

/** create / rotate / revoke a client credential. The secret is shown once and never stored in plain text. */
export const logistics_apiCredentials = onCall(opts, async (req) => {
  const { uid, orgId, pid } = await integration(req);
  const action = String(req.data?.action ?? "");
  const M = await import("../open/manage");
  const { hashSecret, newClientSecret } = await import("../open/crypto");
  if (action === "create") {
    const env: Env = req.data?.env === "production" ? "production" : "sandbox";
    const n = await db.collection("openClients").where("partnerId", "==", pid).where("env", "==", env).where("status", "==", "ACTIVE").count().get();
    if (n.data().count >= 5) throw new HttpsError("resource-exhausted", "You already have 5 active credentials for this environment. Revoke one first.");
    const r = await M.createClient(pid, env, `org:${uid}`);
    await lgAudit(orgId, uid, "api.credentials.create", null, { clientId: r.clientId, env });
    return r;
  }
  const cid = String(req.data?.clientId ?? "").slice(0, 80);
  const ref = db.doc(`openClients/${cid}`), c = (await ref.get()).data();
  if (!c || c.partnerId !== pid || c.portal) throw new HttpsError("not-found", "Credential not found.");
  if (action === "revoke") {
    await ref.update({ status: "REVOKED", revokedAt: FieldValue.serverTimestamp(), revokedBy: `org:${uid}` });
    await lgAudit(orgId, uid, "api.credentials.revoke", null, { clientId: cid });
    return { ok: true };
  }
  if (action === "rotate") {
    if (c.status !== "ACTIVE") throw new HttpsError("failed-precondition", "A revoked credential can't be rotated. Create a new one.");
    const secret = newClientSecret(), { salt, hash } = hashSecret(secret);
    await ref.update({ salt, hash, rotatedAt: FieldValue.serverTimestamp(), rotatedBy: `org:${uid}` });
    await lgAudit(orgId, uid, "api.credentials.rotate", null, { clientId: cid });
    return { clientId: cid, clientSecret: secret, environment: c.env, note: "The previous secret has stopped working. Store this one now — it is shown only once." };
  }
  throw new HttpsError("invalid-argument", "action must be create, rotate or revoke.");
});

/** Webhook URL and events. A signing secret is generated the first time (or on rotate) and shown once. */
export const logistics_apiWebhook = onCall(opts, async (req) => {
  const { uid, orgId, pid } = await integration(req);
  const events = (Array.isArray(req.data?.events) ? req.data.events : []).filter((e: string) => (ORG_EVENTS as readonly string[]).includes(e));
  const { saveWebhook } = await import("../open/manage");
  const r = await saveWebhook(pid, req.data?.url, events, req.data?.rotateSecret === true);
  await lgAudit(orgId, uid, "api.webhook.update", null, { url: r.url, events: r.events, rotated: !!r.signingSecret });
  return r;
});

/**
 * Sandbox test console: connection, quote, booking, tracking, webhook — each runs through the real gateway with a
 * two-minute sandbox token, so what passes here passes for the organisation's own system.
 */
export const logistics_apiTest = onCall({ ...opts, timeoutSeconds: 120 }, async (req) => {
  const { orgId, pid, p } = await integration(req);
  const { sandboxRequest } = await import("../open/manage");
  const test = String(req.data?.test ?? "connection");
  const sites = await db.collection(`orgs/${orgId}/branches`).limit(1).get();
  const site = sites.docs[0];
  const sample = { siteId: site?.id ?? undefined, pickup: site ? undefined : req.data?.pickup, dropoff: req.data?.dropoff, receiver: { name: "Test Receiver", phone: req.data?.receiverPhone ?? "0971234567" },
    weightBand: "1–2 kg", description: "Sandbox test parcel", reference: "TEST", externalRef: `test-${Date.now()}` };
  switch (test) {
    case "connection": return sandboxRequest(pid, p!, "GET", "/org", null);
    case "quote": return sandboxRequest(pid, p!, "POST", "/shipments/quotes", req.data?.body ?? sample);
    case "booking": return sandboxRequest(pid, p!, "POST", "/shipments", req.data?.body ?? sample);
    case "track": return sandboxRequest(pid, p!, "GET", `/shipments/${String(req.data?.shipmentId ?? "").slice(0, 20)}`, null);
    case "webhook": {
      const { emit } = await import("../open/webhooks");
      const id = await emit(pid, "sandbox", "shipment.booked", `test-${Date.now()}`, { test: true, message: "Test webhook from your SeloNaChipa Business portal" });
      return { status: 202, body: { eventId: id, note: "Sent to your webhook URL. Check the deliveries log in a few seconds." } };
    }
    case "request": return sandboxRequest(pid, p!, req.data?.method, req.data?.path, req.data?.body);
    default: throw new HttpsError("invalid-argument", "Unknown test.");
  }
});

/** Send a webhook again with the same event id (receivers de-duplicate by id). */
export const logistics_apiReplay = onCall(opts, async (req) => {
  const { uid, orgId, pid } = await integration(req);
  const { replay } = await import("../open/webhooks");
  const r = await replay(String(req.data?.eventId ?? "").slice(0, 80), pid);
  if (!r) throw new HttpsError("not-found", "Event not found.");
  await lgAudit(orgId, uid, "api.webhook.replay", null, { eventId: req.data?.eventId, result: r });
  return { status: r };
});

