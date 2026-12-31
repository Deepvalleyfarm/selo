/**
 * Integration rails storage: providers saved from the back office, the active provider per job, and which provider
 * handled each transaction.
 *   railProviders/{id}   { kind: payments|sms|email, type: lipila|beem|smsala|generic_rest, name, status: enabled|disabled, config, secretsEnc, secretHints }
 *   railsConfig/{kind}   { active, backup, autoFailover } — exactly one active provider per service; "env" = the provider
 *                        configured in deployment settings (Lipila / Beem); backup takes over when the active one is down
 *                        sms only: networks { airtel, mtn, zamtel } — a different gateway for one network (null = same as active);
 *                        smsalaReady { network: { otp, transactional, promotional } } — what SMSala has confirmed for our sender ID
 *                        (default: nothing). Anything not confirmed goes through Beem, even where SMSala is chosen
 *   railHealth/{id}      recent successes / failures per provider (shown in the back office)
 *   railsTx/{reference}  { providerId } — status checks and refunds go to the provider that took the payment.
 * Secrets are encrypted (AES-GCM, key in Secret Manager) and never returned to any client.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { db } from "../config";
import { OPEN_API_ENC_KEY } from "../beem/beem.config";
import { decrypt, encrypt } from "../open/crypto";
import { SAMPLE_EVENT, TYPE_LABEL, TYPE_NAMES, messageTypeFor, networkOf, smsalaAllowed, type Network, type TypeName } from "../smsala/text";

export type RailKind = "payments" | "sms" | "email";
export interface RailProvider {
  id: string; kind: RailKind; type: "lipila" | "beem" | "smsala" | "generic_rest"; name: string; status: "active" | "disabled";
  config: Record<string, any>; secrets: Record<string, string>; // decrypted, server memory only
}

const keyValue = () => { try { return OPEN_API_ENC_KEY.value() || process.env.OPEN_API_ENC_KEY || ""; } catch { return process.env.OPEN_API_ENC_KEY ?? ""; } };
export const sealSecret = (plain: string) => encrypt(plain, keyValue());
export const openSecret = (enc: string) => { try { return decrypt(enc, keyValue()); } catch { return ""; } };

/** A one-time code kept encrypted, only so the same code can be sent again while it is valid. null = can't be kept. */
export const sealCode = (code: string): string | null => { try { return keyValue() ? sealSecret(code) : null; } catch { return null; } };
export const openCode = (enc: unknown, digits: number): string | null => { const c = typeof enc === "string" && enc ? openSecret(enc) : ""; return new RegExp(`^\\d{${digits}}$`).test(c) ? c : null; };

const cache = new Map<string, { at: number; v: unknown }>();
const TTL = 30_000;
async function cached<T>(k: string, load: () => Promise<T>): Promise<T> {
  const c = cache.get(k); if (c && Date.now() - c.at < TTL) return c.v as T;
  const v = await load(); cache.set(k, { at: Date.now(), v }); return v;
}
export const clearRailsCache = () => { cache.clear(); lastSms = null; };

export async function getProvider(id: string | null | undefined): Promise<RailProvider | null> {
  const p = await getProviderAnyStatus(id);
  return p && p.status !== "disabled" ? p : null;
}
/** Including disabled providers (their webhooks still finish payments started before a switch). */
export async function getProviderAnyStatus(id: string | null | undefined): Promise<RailProvider | null> {
  if (!id || id === "env") return null;
  return cached(`p:${id}`, async () => {
    const d = (await db.doc(`railProviders/${id}`).get()).data();
    if (!d) return null;
    const secrets = Object.fromEntries(Object.entries((d.secretsEnc ?? {}) as Record<string, string>).map(([k, v]) => [k, openSecret(v)]));
    return { id, kind: d.kind, type: d.type, name: d.name, status: d.status, config: d.config ?? {}, secrets } as RailProvider;
  });
}

export type Pick = RailProvider | "env";
/** The last SMS route read, so a slow read can't quietly switch codes to another gateway. */
let lastSms: Record<string, any> | null = null;
export interface Route { active: Pick; backup: Pick | null; autoFailover: boolean }
/** The service's active provider and backup. "env" = deployment settings (the default until one is chosen). */
export async function routeFor(kind: RailKind): Promise<Route> {
  if (process.env.SELO_RAILS_OFF === "1") return { active: "env", backup: null, autoFailover: false };
  return resolve(await savedRoute(kind));
}
export type RoutedNetwork = Exclude<Network, "other">;
export const ROUTED: RoutedNetwork[] = ["airtel", "mtn", "zamtel"];
/** Has SMSala confirmed our sender ID on this network for this type of message? Unknown networks count as not confirmed. */
export const smsalaConfirmed = (saved: Record<string, any>, net: Network, type: TypeName) => net !== "other" && saved.smsalaReady?.[net]?.[type]?.confirmed === true;
const carries = (saved: Record<string, any>, msisdn: string, eventType: string | undefined) =>
  smsalaAllowed(eventType) && smsalaConfirmed(saved, networkOf(msisdn), TYPE_LABEL[messageTypeFor(eventType)] as TypeName);
/** May SMSala carry this message to this number? */
export const smsalaMayCarry = async (msisdn: string, eventType: string | undefined) => carries(await savedRoute("sms"), msisdn, eventType);
/**
 * The gateway for one message to one Zambian number: the only place that chooses it. The network's own gateway if one is
 * set, otherwise the main one. Where that is SMSala but this message type isn't confirmed on the network, the message goes
 * through the main gateway (if it isn't SMSala) or Beem instead, and SMSala isn't its backup either.
 */
export async function smsRouteFor(msisdn: string, eventType: string | undefined): Promise<Route> {
  if (process.env.SELO_RAILS_OFF === "1") return { active: "env", backup: null, autoFailover: false };
  const saved = await savedRoute("sms"), net = networkOf(msisdn);
  const r = await resolve({ ...saved, active: (net !== "other" && saved.networks?.[net]) || saved.active });
  if (carries(saved, msisdn, eventType)) return r;
  const smsala = (p: Pick | null) => !!p && p !== "env" && p.type === "smsala";
  const backup = smsala(r.backup) ? null : r.backup;
  if (!smsala(r.active)) return { ...r, backup };
  const main = (await resolve({ active: saved.active })).active;
  const active: Pick = !smsala(main) ? main : backup && (backup === "env" || backup.type === "beem") ? backup : "env";
  return { ...r, active, backup: backup && providerId(backup) !== providerId(active) ? backup : null };
}
/** The gateway ID for each network, for one kind of message. */
export async function smsRoutingMap(type: TypeName): Promise<Record<Network, string>> {
  const id = async (n: string) => providerId((await smsRouteFor(n, SAMPLE_EVENT[type])).active);
  return { airtel: await id("260970000000"), mtn: await id("260960000000"), zamtel: await id("260950000000"), other: await id("") };
}
export const smsRoutingByType = async () => Object.fromEntries(await Promise.all(TYPE_NAMES.map(async (t) => [t, await smsRoutingMap(t)]))) as Record<TypeName, Record<Network, string>>;
async function savedRoute(kind: RailKind): Promise<Record<string, any>> {
  // Never hold up a payment or an SMS on a slow read: after 1.5 s use the deployment default (and retry next time).
  return cached(`r:${kind}`, async () => {
    const timeout = new Promise<null>((res) => setTimeout(() => res(null), 1_500));
    const d = await Promise.race([db.doc(`railsConfig/${kind}`).get().then((x) => x.data() ?? {}).catch(() => null), timeout]);
    if (d === null) { setTimeout(() => cache.delete(`r:${kind}`), 0); return (kind === "sms" && lastSms) || {}; }
    if (kind === "sms") lastSms = d;
    return d;
  }) as Promise<Record<string, any>>;
}
async function resolve(r: Record<string, any>): Promise<Route> {
  const pick = async (id: unknown): Promise<Pick | null> => (!id ? null : id === "env" ? "env" : await getProvider(String(id)));
  const active = (await pick(r.active)) ?? "env";
  const backup = await pick(r.backup);
  const id = (p: Pick) => (p === "env" ? "env" : p.id);
  return { active, backup: backup && id(backup) !== id(active) ? backup : null, autoFailover: r.autoFailover !== false };
}
/** Back-compat: the provider used for a job (payments: collect/disburse/lookup; sms: primary/fallback). */
export async function activeProvider(kind: RailKind, job: string): Promise<RailProvider | null> {
  const r = await routeFor(kind);
  const p = job === "fallback" ? r.backup : r.active;
  return p && p !== "env" ? p : null;
}

/** Provider health counters (back office). */
export async function recordHealth(id: string, ok: boolean, error?: string) {
  await db.doc(`railHealth/${id}`).set({ [ok ? "ok" : "fail"]: FieldValue.increment(1), ...(ok ? { lastOkAt: FieldValue.serverTimestamp() } : { lastFailAt: FieldValue.serverTimestamp(), lastError: String(error ?? "").slice(0, 200) }) },
    { merge: true }).catch(() => undefined);
}
export const providerId = (p: Pick) => p === "env" ? "env" : p.id;
/** Health id: deployment Lipila and deployment Beem are counted separately. */
export const healthId = (kind: RailKind, p: Pick) => p === "env" ? `env_${kind}` : p.id;

/** Remember which provider took a transaction (90 days), so later status checks go to the same provider. */
export async function rememberTx(reference: string, providerId: string, kind: "collection" | "disbursement") {
  await db.doc(`railsTx/${reference}`).set({ providerId, kind, at: FieldValue.serverTimestamp(), expireAt: Timestamp.fromMillis(Date.now() + 90 * 86_400_000) }).catch(() => undefined);
}
export async function providerForTx(reference: string): Promise<RailProvider | null | "env"> {
  if (process.env.SELO_RAILS_OFF === "1") return "env";
  const d = (await db.doc(`railsTx/${reference.replace(/-R\d+$/, "")}`).get().catch(() => null))?.data() ?? (await db.doc(`railsTx/${reference}`).get().catch(() => null))?.data();
  if (!d) return "env";
  return getProvider(d.providerId);
}
