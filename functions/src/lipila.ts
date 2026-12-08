/**
 * Lipila mobile-money gateway client (Airtel Money, MTN MoMo, Zamtel Kwacha) — production configuration.
 *
 *  POST {LIPILA_BASE_URL}{LIPILA_COLLECTION_PATH}    buyer payments (goods, parcels, boosts, registration)
 *  POST {LIPILA_BASE_URL}{LIPILA_DISBURSEMENT_PATH}  payouts and wallet withdrawals
 *  headers: accept, Content-Type, x-api-key (Secret Manager), callbackUrl (our webhook, carrying a secret token)
 *  body:    { referenceId, amount, accountNumber (260…), currency: "ZMW", narration }
 *
 * The production base URL must be set explicitly (LIPILA_BASE_URL); there is no default, so a deployment can never
 * silently talk to the sandbox. Status-lookup paths are configurable because they aren't in the integration notes;
 * without them, reconciliation sends stuck items to manual review instead of guessing.
 * The API key is never logged.
 */
import { defineString } from "firebase-functions/params";
import { LIPILA_API_KEY, LIPILA_BASE_URL, LIPILA_CALLBACK_URL, LIPILA_WEBHOOK_SECRET } from "./config";

const P = {
  collectionPath: defineString("LIPILA_COLLECTION_PATH", { default: "/api/v1/collections/mobile-money" }),
  disbursementPath: defineString("LIPILA_DISBURSEMENT_PATH", { default: "/api/v1/disbursements/mobile-money" }),
  // e.g. /api/v1/collections/check-status?referenceId={referenceId} — confirm with Lipila, then set these.
  collectionStatusPath: defineString("LIPILA_COLLECTION_STATUS_PATH", { default: "" }),
  disbursementStatusPath: defineString("LIPILA_DISBURSEMENT_STATUS_PATH", { default: "" }),
  lookupPath: defineString("LIPILA_LOOKUP_PATH", { default: "" }),
};
const val = (p: { value(): string }, env: string, def = "") => { try { return p.value() || process.env[env] || def; } catch { return process.env[env] || def; } };

export interface LipilaResult { ok: boolean; status: number; reference: string; lipilaStatus?: string; identifier?: string; message?: string; raw?: unknown; network?: boolean }

let fetchImpl: typeof fetch = (...a) => fetch(...a);
let sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Test hooks. */
export function _setLipilaTransport(f: typeof fetch, s?: (ms: number) => Promise<void>) { fetchImpl = f; if (s) sleep = s; }
export type LipilaCfg = ReturnType<typeof lipilaEnvConfig>;
/** Lipila settings from deployment (the default provider until another is chosen in the back office). */
export const lipilaConfig = () => lipilaEnvConfig();
const lipilaEnvConfig = () => ({
  baseUrl: val(LIPILA_BASE_URL, "LIPILA_BASE_URL").replace(/\/+$/, ""), apiKey: val(LIPILA_API_KEY, "LIPILA_API_KEY"),
  callbackUrl: val(LIPILA_CALLBACK_URL, "LIPILA_CALLBACK_URL"), webhookSecret: val(LIPILA_WEBHOOK_SECRET, "LIPILA_WEBHOOK_SECRET"),
  collectionPath: val(P.collectionPath, "LIPILA_COLLECTION_PATH", "/api/v1/collections/mobile-money"),
  disbursementPath: val(P.disbursementPath, "LIPILA_DISBURSEMENT_PATH", "/api/v1/disbursements/mobile-money"),
  collectionStatusPath: val(P.collectionStatusPath, "LIPILA_COLLECTION_STATUS_PATH"), disbursementStatusPath: val(P.disbursementStatusPath, "LIPILA_DISBURSEMENT_STATUS_PATH"),
  lookupPath: val(P.lookupPath, "LIPILA_LOOKUP_PATH")
});
const cfgProblem = (c: LipilaCfg) => !c.baseUrl ? "LIPILA_BASE_URL is not set" : !c.apiKey ? "LIPILA_API_KEY is not set" : !c.callbackUrl ? "LIPILA_CALLBACK_URL is not set" : null;
export const lipilaConfigProblem = () => { const c = lipilaConfig(); return !c.baseUrl ? "LIPILA_BASE_URL is not set" : !c.apiKey ? "LIPILA_API_KEY is not set" : !c.callbackUrl ? "LIPILA_CALLBACK_URL is not set" : null; };

/** Lipila wants 260XXXXXXXXX. */
export const toAccountNumber = (msisdn: string) => String(msisdn).replace(/\D/g, "").replace(/^0(?=[79]\d{8}$)/, "260");

async function request(c: LipilaCfg, method: "GET" | "POST", url: string, body?: Record<string, unknown>): Promise<Omit<LipilaResult, "reference">> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetchImpl(url, { method, signal: ctl.signal,
      headers: { accept: "application/json", "Content-Type": "application/json", "x-api-key": c.apiKey, callbackUrl: c.callbackUrl },
      body: body ? JSON.stringify(body) : undefined });
    const raw = await res.json().catch(() => ({})) as Record<string, any>;
    const d = (raw?.data ?? raw) as Record<string, any>;
    return { ok: res.ok, status: res.status, lipilaStatus: d?.status ?? raw?.status, identifier: d?.identifier ?? raw?.identifier,
      message: d?.message ?? raw?.message ?? raw?.error ?? raw?.title, raw, network: false };
  } catch {
    return { ok: false, status: 0, network: true, message: "Could not reach Lipila" };
  } finally { clearTimeout(t); }
}

/** POST with bounded backoff on 429 only (2 retries). Other errors return immediately. */
async function send(c: LipilaCfg, path: string, body: Record<string, unknown>): Promise<LipilaResult> {
  const problem = cfgProblem(c);
  if (problem) return { ok: false, status: 0, reference: String(body.referenceId), message: `Payments are not configured (${problem}).` };
  const url = `${c.baseUrl}${path}`;
  let r = await request(c, "POST", url, body);
  for (const wait of [1_000, 3_000]) { if (r.status !== 429) break; await sleep(wait); r = await request(c, "POST", url, body); }
  return { ...r, reference: String(body.referenceId) };
}

const kwacha = (ngwee: number) => Math.round(ngwee) / 100;

/** A Lipila client over a given configuration (deployment settings, or a Lipila account saved in the back office). */
export function makeLipila(cfg: () => LipilaCfg) { return {
  /** Push prompt on the payer's phone. Payment is confirmed only by the webhook / status lookup, never by this reply. */
  collect: (referenceId: string, amountNgwee: number, msisdn: string, narration: string) =>
    send(cfg(), cfg().collectionPath, { referenceId, amount: kwacha(amountNgwee), accountNumber: toAccountNumber(msisdn), currency: "ZMW", narration: narration.slice(0, 100) }),

  disburse: (referenceId: string, amountNgwee: number, msisdn: string, narration: string) =>
    send(cfg(), cfg().disbursementPath, { referenceId, amount: kwacha(amountNgwee), accountNumber: toAccountNumber(msisdn), currency: "ZMW", narration: narration.slice(0, 100) }),

  /** Status lookup for reconciliation. null = not configured or unreachable (caller must not assume failure). */
  async status(kind: "collection" | "disbursement", referenceId: string, identifier?: string | null): Promise<{ status: string; message?: string; raw: unknown } | null> {
    const c = cfg();
    const tpl = kind === "collection" ? c.collectionStatusPath : c.disbursementStatusPath;
    if (!tpl || cfgProblem(c)) return null;
    const path = tpl.replace("{referenceId}", encodeURIComponent(referenceId)).replace("{identifier}", encodeURIComponent(identifier ?? ""));
    const r = await request(c, "GET", `${c.baseUrl}${path}`);
    if (!r.ok || !r.lipilaStatus) return null;
    return { status: String(r.lipilaStatus), message: r.message, raw: r.raw };
  },

  /** Account-holder name lookup ("Wallet found: NAME. Is this you?"). null when not configured or not found. */
  async lookup(msisdn: string): Promise<string | null> {
    const r = await this.lookupDetailed(msisdn);
    return r.status === "found" ? r.name : null;
  },

  /**
   * Name lookup with retries: network errors, 429 and 5xx are retried (3 tries, short backoff). "unavailable" means
   * the name couldn't be checked (not configured or Lipila unreachable) — the caller lets the user carry on and
   * confirm the number instead; "not_found" means Lipila answered that there is no wallet on the number.
   */
  async lookupDetailed(msisdn: string, waits: number[] = [800, 2_000]): Promise<WalletLookup> {
    const c = cfg();
    if (!c.lookupPath || cfgProblem(c)) return { status: "unavailable", name: null, attempts: 0, reason: "not_configured" };
    const url = `${c.baseUrl}${c.lookupPath}`;
    let attempts = 0;
    let r = await request(c, "POST", url, { accountNumber: toAccountNumber(msisdn) }); attempts++;
    for (const wait of waits) {
      if (!(r.network || r.status === 429 || r.status >= 500)) break;
      await sleep(wait); r = await request(c, "POST", url, { accountNumber: toAccountNumber(msisdn) }); attempts++;
    }
    const name = holderName(r.raw);
    if (r.ok && name) return { status: "found", name, attempts };
    if (r.network || r.status === 429 || r.status >= 500 || r.status === 401 || r.status === 403) return { status: "unavailable", name: null, attempts, reason: r.network ? "network" : `http_${r.status}` };
    return { status: "not_found", name: null, attempts, reason: r.message ? String(r.message).slice(0, 120) : `http_${r.status}` };
  },
}; }

/** Lipila from deployment settings. */
export const lipilaEnv = makeLipila(lipilaEnvConfig);

/**
 * The payment rail every feature uses (collections, payouts, status checks, name lookups). It sends each call to the
 * provider chosen in the back office (Integrations → Payment & SMS providers) — Lipila, or any other mobile money API
 * set up there — and falls back to the deployment's Lipila settings. Switching provider needs no code change.
 */
export const lipila = {
  /** Amounts are minor units of `currency` (ZMW ngwee unless stated). A currency the number's country can't take is refused. */
  collect: async (referenceId: string, amountNgwee: number, msisdn: string, narration: string, currency = "ZMW"): Promise<LipilaResult> =>
    (await import("./rails/payments")).railCollect("collect", referenceId, amountNgwee, msisdn, narration, currency),
  disburse: async (referenceId: string, amountNgwee: number, msisdn: string, narration: string, currency = "ZMW"): Promise<LipilaResult> =>
    (await import("./rails/payments")).railCollect("disburse", referenceId, amountNgwee, msisdn, narration, currency),
  status: async (kind: "collection" | "disbursement", referenceId: string, identifier?: string | null) =>
    (await import("./rails/payments")).railStatus(kind, referenceId, identifier),
  async lookup(msisdn: string): Promise<string | null> { const r = await this.lookupDetailed(msisdn); return r.status === "found" ? r.name : null; },
  lookupDetailed: async (msisdn: string, waits?: number[]): Promise<WalletLookup> => (await import("./rails/payments")).railLookup(msisdn, waits),
};
/** Same object under a provider-neutral name. */
export const payments = lipila;

export type WalletLookup = { status: "found" | "not_found" | "unavailable"; name: string | null; attempts: number; reason?: string };

/** The holder's name in whichever shape the lookup answers with; blank or placeholder names don't count. */
export function holderName(raw: unknown): string | null {
  const r = raw as Record<string, any> | undefined;
  const d = (r?.data ?? {}) as Record<string, any>;
  const v = d.accountName ?? d.name ?? d.fullName ?? d.customerName ?? r?.accountName ?? r?.name ?? r?.fullName ?? r?.customerName;
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s.length >= 2 && !/^(n\/?a|null|unknown|-)$/i.test(s) ? s.toUpperCase().slice(0, 80) : null;
}

export { isSuccessStatus as isSuccessful, isFinalFailure as isFailed } from "./payments/lipila-webhook";

