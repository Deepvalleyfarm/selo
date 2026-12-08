/**
 * Payment rail: sends each payment operation to the provider chosen in the back office.
 *   type "lipila"       — Lipila with credentials and paths saved in the back office
 *   type "generic_rest" — any mobile money / wallet API (e.g. Jabu Wallet) described entirely by data:
 *                         base URL, auth, request templates, response paths, status lists, webhook paths and signing
 *   no provider chosen  — Lipila from the deployment settings (as before)
 * Webhooks from every provider arrive at payments_webhook/{providerId} and join the same verified, idempotent
 * pipeline as Lipila's (lipila_webhook_events → processLipilaEvent), so orders, parcels, payouts, invoices and
 * registrations behave identically whichever provider moved the money.
 */
import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { onRequest } from "firebase-functions/v2/https";
import { REGION, SMS_SECRETS, db } from "../config";
import { holderName, lipilaEnv, makeLipila, toAccountNumber, type LipilaResult, type WalletLookup } from "../lipila";
import { parseSecrets, toPayload, verifyLipilaSignature } from "../payments/lipila-webhook";
import { formatMsisdn, getPath, mapStatus, readWebhook, renderBody, renderString, verifySignature, type Vars } from "./rails-core";
import { getProvider, getProviderAnyStatus, healthId, providerForTx, providerId, recordHealth, rememberTx, routeFor, type Pick, type RailProvider, type Route } from "./store";

let fetchImpl: typeof fetch = (...a) => fetch(...a);
/** Test hook. */
export function _setRailsTransport(f: typeof fetch) { fetchImpl = f; }

/** Where a provider sends its webhooks (shown in the back office to paste into the provider's dashboard). */
export function webhookUrl(providerId: string) {
  const base = process.env.PAYMENTS_WEBHOOK_BASE || `https://${REGION}-${process.env.GCLOUD_PROJECT ?? "mabala-f2d65"}.cloudfunctions.net`;
  return `${base}/payments_webhook/${providerId}`;
}

function lipilaFor(p: RailProvider) {
  const c = p.config;
  return makeLipila(() => ({ baseUrl: String(c.baseUrl ?? "").replace(/\/+$/, ""), apiKey: p.secrets.apiKey ?? "", callbackUrl: c.callbackUrl || webhookUrl(p.id),
    webhookSecret: p.secrets.webhookSecret ?? "", collectionPath: c.collectionPath || "/api/v1/collections/mobile-money",
    disbursementPath: c.disbursementPath || "/api/v1/disbursements/mobile-money", collectionStatusPath: c.collectionStatusPath ?? "",
    disbursementStatusPath: c.disbursementStatusPath ?? "", lookupPath: c.lookupPath ?? "" }));
}

/* ---------------------------------------------------------------- generic REST */

function varsFor(p: RailProvider, v: { reference?: string; amountNgwee?: number; msisdn?: string; narration?: string; identifier?: string | null; callingCode?: string; currency?: string }): Vars {
  const c = p.config;
  const out: Vars = {
    reference: v.reference ?? "", identifier: v.identifier ?? "", narration: (v.narration ?? "").slice(0, 100), currency: v.currency || c.currency || "ZMW",
    amountNgwee: v.amountNgwee ?? 0, amountKwacha: v.amountNgwee != null ? Math.round(v.amountNgwee) / 100 : 0,
    amount: v.amountNgwee == null ? 0 : c.amountUnit === "ngwee" ? Math.round(v.amountNgwee) : Math.round(v.amountNgwee) / 100,
    msisdn: v.msisdn ? formatMsisdn(v.msisdn, c.msisdnFormat, v.callingCode) : "", callbackUrl: c.callbackUrl || webhookUrl(p.id), timestamp: new Date().toISOString(),
  };
  for (const [k, x] of Object.entries((c.variables ?? {}) as Record<string, string>)) out[`var.${k}`] = x;
  for (const [k, x] of Object.entries(p.secrets)) out[`secret.${k}`] = x;
  return out;
}

function headersFor(p: RailProvider, vars: Vars): Record<string, string> {
  const c = p.config, a = c.auth ?? {};
  const h: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  if (a.type === "bearer") h.authorization = `Bearer ${p.secrets.apiKey ?? ""}`;
  else if (a.type === "basic") h.authorization = `Basic ${Buffer.from(`${p.secrets.apiKey ?? ""}:${p.secrets.apiSecret ?? ""}`).toString("base64")}`;
  else if (a.type === "header" && a.header) h[String(a.header).toLowerCase()] = String(renderString(a.value || "{{secret.apiKey}}", vars));
  for (const [k, v] of Object.entries((c.headers ?? {}) as Record<string, string>)) h[k.toLowerCase()] = String(renderString(v, vars));
  return h;
}

export interface GenericCall { ok: boolean; status: number; raw: unknown; network: boolean; request: { method: string; url: string; body: unknown } }
/** One call as configured. dryRun returns the request it would send (secrets masked) without sending. */
export async function genericCall(p: RailProvider, op: "collect" | "disburse" | "status" | "lookup", vars: Vars, dryRun = false): Promise<GenericCall> {
  const o = p.config.ops?.[op];
  if (!o?.path) return { ok: false, status: 0, raw: { error: `${op} isn't set up for ${p.name}` }, network: false, request: { method: "", url: "", body: null } };
  const method = String(o.method || (op === "status" ? "GET" : "POST")).toUpperCase();
  const url = `${String(p.config.baseUrl ?? "").replace(/\/+$/, "")}${String(renderString(o.path, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, encodeURIComponent(String(v ?? ""))]))))}`;
  const body = method === "GET" ? undefined : renderBody(o.body ?? {}, vars);
  if (dryRun) {
    const masked = JSON.parse(JSON.stringify(body ?? null, (_k, v) => typeof v === "string" && Object.values(p.secrets).some((s) => s && v.includes(s)) ? "••••" : v));
    return { ok: true, status: 0, raw: null, network: false, request: { method, url, body: masked } };
  }
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetchImpl(url, { method, headers: headersFor(p, vars), body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal });
    const raw = await res.json().catch(async () => ({ text: (await res.text().catch(() => "")).slice(0, 500) }));
    return { ok: res.ok, status: res.status, raw, network: false, request: { method, url, body: null } };
  } catch { return { ok: false, status: 0, raw: null, network: true, request: { method, url, body: null } }; }
  finally { clearTimeout(t); }
}

async function genericMove(p: RailProvider, op: "collect" | "disburse", reference: string, amountNgwee: number, msisdn: string, narration: string, callingCode?: string, currency?: string): Promise<LipilaResult> {
  const o = p.config.ops?.[op] ?? {};
  const r = await genericCall(p, op, varsFor(p, { reference, amountNgwee, msisdn, narration, callingCode, currency }));
  const providerStatus = getPath(r.raw, o.statusPath);
  const mapped = providerStatus === undefined ? "Pending" : mapStatus(providerStatus, p.config.statusMap);
  return { ok: r.ok && mapped !== "Failed", status: r.status, reference, lipilaStatus: providerStatus == null ? undefined : String(providerStatus),
    identifier: getPath(r.raw, o.idPath) as string | undefined, message: (getPath(r.raw, o.messagePath ?? "message") as string | undefined) ?? (r.network ? `Could not reach ${p.name}` : undefined),
    raw: r.raw, network: r.network };
}

/* ---------------------------------------------------------------- the rail */

const run = (p: Pick, op: "collect" | "disburse", reference: string, amountNgwee: number, msisdn: string, narration: string, callingCode?: string, currency?: string): Promise<LipilaResult> =>
  p === "env" ? (op === "collect" ? lipilaEnv.collect(reference, amountNgwee, msisdn, narration) : lipilaEnv.disburse(reference, amountNgwee, msisdn, narration))
    : p.type === "lipila" ? lipilaFor(p)[op](reference, amountNgwee, msisdn, narration) : genericMove(p, op, reference, amountNgwee, msisdn, narration, callingCode, currency);

/**
 * Phase 8: the route for this number's country. Zambia (and any number without a country setup) uses the existing
 * global route unless Zambia's country routing is switched on; another country uses only its own gateways.
 */
async function countryRoute(msisdn: string, amountMinor?: number, currency = "ZMW"): Promise<(Route & { callingCode?: string; currency?: string }) | { refuse: string }> {
  const global = () => routeFor("payments").catch(() => ({ active: "env" as Pick, backup: null, autoFailover: false }));
  const d = await (await import("../country/routing")).paymentRouteFor(msisdn, amountMinor, currency).catch(() => ({ use: "global" as const }));
  if (d.use === "global") return global();
  if (d.use === "refuse") return { refuse: d.reason };
  const pick = async (id: string): Promise<Pick | null> => id === "env" ? (d.country === "ZM" ? "env" : null) : await getProvider(id).catch(() => null);
  const active = await pick(d.order[0].providerId);
  if (!active) return { refuse: "The country's payment gateway is unavailable." };
  const backup = d.order[1] ? await pick(d.order[1].providerId) : null;
  return { active, backup, autoFailover: d.autoFailover, callingCode: d.callingCode, currency };
}

/** The provider didn't take the request at all (unreachable, server error, bad credentials, not configured) — safe to try the backup. */
export const providerDown = (r: LipilaResult) => !r.ok && (r.network === true || r.status === 0 || r.status >= 500 || r.status === 401 || r.status === 403 || r.status === 429);

/**
 * Collection or payout through the service's active provider; remembers which provider took it.
 * Collections move to the backup when the active provider is down (a duplicate approval is refunded automatically).
 * Payouts never retry on another provider by themselves: a slow provider might still pay, and money must not go
 * out twice — they stay pending for reconciliation and operations switch the active provider.
 */
export async function railCollect(op: "collect" | "disburse", reference: string, amountNgwee: number, msisdn: string, narration: string, currency = "ZMW"): Promise<LipilaResult> {
  const route = await countryRoute(msisdn, amountNgwee, currency);
  if ("refuse" in route) return { ok: false, status: 0, reference, message: route.refuse };
  let used = route.active;
  let r = await run(used, op, reference, amountNgwee, msisdn, narration, route.callingCode, route.currency);
  await recordHealth(healthId("payments", used), !providerDown(r), r.message);
  if (op === "collect" && providerDown(r) && route.autoFailover && route.backup) {
    logger.warn("payments failover", { from: providerId(used), to: providerId(route.backup), reference, status: r.status });
    used = route.backup;
    r = await run(used, op, reference, amountNgwee, msisdn, narration, route.callingCode, route.currency);
    await recordHealth(healthId("payments", used), !providerDown(r), r.message);
  }
  if (r.ok && used !== "env") await rememberTx(reference, used.id, op === "collect" ? "collection" : "disbursement");
  return r;
}

/** Status lookup at the provider that took the transaction. null = can't tell (caller must not assume failure). */
export async function railStatus(kind: "collection" | "disbursement", reference: string, identifier?: string | null) {
  const p = await providerForTx(reference).catch(() => "env" as const);
  if (p === "env" || p === null) return lipilaEnv.status(kind, reference, identifier);
  if (p.type === "lipila") return lipilaFor(p).status(kind, reference, identifier);
  const r = await genericCall(p, "status", varsFor(p, { reference, identifier }));
  const raw = getPath(r.raw, p.config.ops?.status?.statusPath);
  if (!r.ok || raw == null) return null;
  // Report in Lipila's words so reconciliation code reads every provider the same way.
  return { status: mapStatus(raw, p.config.statusMap), message: getPath(r.raw, p.config.ops?.status?.messagePath ?? "message") as string | undefined, raw: r.raw };
}

async function lookupAt(p: Pick, msisdn: string, waits?: number[], callingCode?: string): Promise<WalletLookup> {
  if (p === "env") return lipilaEnv.lookupDetailed(msisdn, waits);
  if (p.type === "lipila") return lipilaFor(p).lookupDetailed(msisdn, waits);
  const r = await genericCall(p, "lookup", varsFor(p, { msisdn, callingCode }));
  if (r.network || r.status >= 500 || r.status === 429 || r.status === 401 || r.status === 403 || (!r.ok && r.status === 0)) return { status: "unavailable", name: null, attempts: 1, reason: r.network ? "network" : `http_${r.status}` };
  const name = (getPath(r.raw, p.config.ops?.lookup?.namePath) as string | undefined) ?? holderName(r.raw);
  return r.ok && name ? { status: "found", name: String(name).slice(0, 80), attempts: 1 } : { status: "not_found", name: null, attempts: 1 };
}
/** Account-holder name for a mobile money number (active provider; the backup when the active one can't answer). */
export async function railLookup(msisdn: string, waits?: number[]): Promise<WalletLookup> {
  const route = await countryRoute(msisdn);
  if ("refuse" in route) return { status: "unavailable", name: null, attempts: 0, reason: "country_not_configured" };
  const r = await lookupAt(route.active, msisdn, waits, route.callingCode);
  if (r.status === "unavailable" && route.backup && route.autoFailover) return lookupAt(route.backup, msisdn, waits, route.callingCode);
  return r;
}

/* ---------------------------------------------------------------- webhooks for every provider */

/**
 * POST /payments_webhook/{providerId}. Verifies the provider's signature, reads the event with the provider's
 * paths, stores it once (idempotent) in the same event log Lipila's webhook uses; processing is shared.
 */
export const payments_webhook = onRequest({ secrets: SMS_SECRETS }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("method"); return; }
  const id = String(req.path ?? "").replace(/^\/+/, "").split("/")[0] || String(req.query.provider ?? "");
  const doc = id ? (await db.doc(`railProviders/${id}`).get()).data() : null;
  if (!doc || doc.kind !== "payments") { res.status(404).send("unknown provider"); return; }
  // Disabled providers still get their webhooks: payments started before a switch must finish.
  const p = await getProviderAnyStatus(id);
  if (!p) { res.status(404).send("unknown provider"); return; }
  const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  let body: unknown; try { body = JSON.parse(raw.toString("utf8")); } catch { body = null; }
  let ev: { referenceId: string; status: string; message: string; identifier: string; amount: number; type: string; providerStatus?: string; currency?: string; accountNumber?: string; paymentType?: string };
  let eventId: string;
  try {
    if (p.type === "lipila") {
      ({ webhookId: eventId } = verifyLipilaSignature(raw, req.headers as Record<string, unknown>, parseSecrets(p.secrets.webhookSecret ?? ""), { toleranceSeconds: 300 }));
      const x = toPayload(body); ev = { ...x, providerStatus: x.status };
    } else {
      const sig = p.config.webhook?.signature ?? {};
      if (!verifySignature(sig.type, p.secrets.webhookSecret, raw, req.headers as Record<string, unknown>, sig.header)) throw new Error("bad signature");
      ev = readWebhook(body, p.config.webhook, p.config.statusMap);
      eventId = String(req.get("webhook-id") ?? req.get("x-request-id") ?? req.get("x-event-id") ?? "") || createHash("sha256").update(raw).digest("hex").slice(0, 40);
    }
  } catch (e) {
    logger.warn("payments webhook rejected", { provider: id, reason: (e as Error).message, ip: req.ip });
    res.status(401).send("unauthorized"); return;
  }
  const key = `${id}_${eventId}`.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 200);
  const batch = db.batch();
  batch.create(db.doc(`webhook_idempotency_log/${key}`), { webhook_id: key, received_at: FieldValue.serverTimestamp(), expires_at: Timestamp.fromMillis(Date.now() + 86_400_000) });
  batch.create(db.doc(`lipila_webhook_events/${key}`), { webhookId: key, providerId: id, providerName: p.name, referenceId: ev.referenceId, status: ev.status,
    providerStatus: ev.providerStatus ?? ev.status, message: ev.message, identifier: ev.identifier, amount: ev.amount, type: ev.type, currency: ev.currency ?? "ZMW",
    accountNumber: ev.accountNumber ?? "", paymentType: ev.paymentType ?? p.name, rawPayload: body ?? null, processedAt: FieldValue.serverTimestamp(), source: "webhook", processed: false });
  try { await batch.commit(); }
  catch (e) {
    if (/already exists|ALREADY_EXISTS/i.test(String((e as Error).message ?? e)) || (e as { code?: number }).code === 6) { res.status(200).send("duplicate"); return; }
    logger.error("payments webhook store failed", { provider: id, error: String(e) });
    res.status(503).send("retry"); return;
  }
  res.status(200).send("ok");
});

/** Back-office tests against one specific provider. */
export const collectWith = (p: Pick, reference: string, amountNgwee: number, msisdn: string) => run(p, "collect", reference, amountNgwee, msisdn, "SeloNaChipa provider test");
export const lookupWith = (p: Pick, msisdn: string) => lookupAt(p, msisdn);
export const _forTests = { varsFor, headersFor, toAccountNumber };
