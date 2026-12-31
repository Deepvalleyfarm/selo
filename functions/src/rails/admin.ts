/**
 * Back office: Payment & SMS providers (Integrations). Several providers per service; exactly one active, one
 * optional backup. Credentials are write-only (encrypted; only a masked hint is shown). Every change is audited
 * with a reason. Super Admin changes; operations and finance can view and test.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { LIPILA_API_KEY, LIPILA_WEBHOOK_SECRET, SMS_SECRETS, db } from "../config";
import { audit, requireAdmin } from "../util";
import { maskLast4, maskSecret, urlProblem } from "./rails-core";
import { checkSenders, cleanSmsalaConfig, codeResults, missingFor, newCallbackSecret, previewSmsala } from "../smsala/admin";
import { clearSmsalaCache, viaSmsala } from "../smsala/messages";
import { clearRailsCache, getProviderAnyStatus, ROUTED, openSecret, sealSecret, smsRoutingByType, smsalaConfirmed, type RailKind, type RailProvider, type RoutedNetwork } from "./store";
import { TYPE_NAMES } from "../smsala/text";

const SECRETS = [...SMS_SECRETS, LIPILA_API_KEY, LIPILA_WEBHOOK_SECRET];
const KINDS: RailKind[] = ["payments", "sms", "email"];
const TYPES: Record<RailKind, string[]> = { payments: ["lipila", "generic_rest"], sms: ["beem", "smsala", "generic_rest"], email: ["generic_rest"] };
const ms = (t: any) => t?.toMillis?.() ?? null;
const kindOf = (v: unknown): RailKind => { if (!KINDS.includes(v as RailKind)) throw new HttpsError("invalid-argument", "Choose payments, SMS or email."); return v as RailKind; };
const reasonOf = (v: unknown) => { const r = String(v ?? "").trim(); if (r.length < 5) throw new HttpsError("invalid-argument", "Give a reason (kept in the audit log)."); return r.slice(0, 300); };

/** A Zambia SMS setup under Countries that is switched on goes before the gateway switch, so it is shown as a warning. */
async function zambiaOverride() {
  const c = (await db.doc("countrySms/ZM").get()).data();
  return c?.enabled ? { primary: c.primary ?? null, backup: c.backup ?? null } : null;
}

/** Is this provider the main one, or the one chosen for a network? */
const usedBy = (route: Record<string, any> | undefined, id: string) => route?.active === id || Object.values(route?.networks ?? {}).includes(id);
/** The message types SMSala has confirmed on any of these networks: the ones it would really carry there. */
const confirmedTypes = (saved: Record<string, any> | undefined, nets: RoutedNetwork[]) => TYPE_NAMES.filter((t) => nets.some((n) => smsalaConfirmed(saved ?? {}, n, t)));
const gatewayOf = (route: Record<string, any> | undefined, n: RoutedNetwork): string => route?.networks?.[n] ?? route?.active ?? "env";

/** Every provider per service, the active one and the backup, health, and the webhook URL to give each provider. */
export const admin_railsOverview = onCall({ secrets: SECRETS }, async (req) => {
  requireAdmin(req, "operations", "finance");
  const [provs, cfgs, health, override, results, map] = await Promise.all([db.collection("railProviders").get(), db.collection("railsConfig").get(), db.collection("railHealth").get(), zambiaOverride(), codeResults(), smsRoutingByType()]);
  const smsSaved = cfgs.docs.find((d) => d.id === "sms")?.data() ?? {};
  const { lipilaConfigProblem } = await import("../lipila");
  const { beemConfig, configProblem } = await import("../beem/beem.config");
  const { webhookUrl } = await import("./payments");
  const h = Object.fromEntries(health.docs.map((d) => [d.id, { ok: d.get("ok") ?? 0, fail: d.get("fail") ?? 0, lastOkAt: ms(d.get("lastOkAt")), lastFailAt: ms(d.get("lastFailAt")), lastError: d.get("lastError") ?? null }]));
  const routes = Object.fromEntries(cfgs.docs.map((d) => [d.id, { active: d.get("active") ?? "env", backup: d.get("backup") ?? null, autoFailover: d.get("autoFailover") !== false,
    updatedAt: ms(d.get("updatedAt")), updatedBy: d.get("updatedBy") ?? null }]));
  return {
    sms: { override, results, cacheSeconds: 30, routing: map, networks: smsSaved.networks ?? {}, ready: Object.fromEntries(ROUTED.map((n) => [n, Object.fromEntries(TYPE_NAMES.map((t) => [t, { confirmed: smsalaConfirmed(smsSaved, n, t), by: smsSaved.smsalaReady?.[n]?.[t]?.by ?? null, atMs: smsSaved.smsalaReady?.[n]?.[t]?.atMs ?? null }]))])) },
    routes: { payments: routes.payments ?? { active: "env", backup: null, autoFailover: true }, sms: routes.sms ?? { active: "env", backup: null, autoFailover: true },
      email: routes.email ?? { active: "env", backup: null, autoFailover: true } },
    deployment: { payments: { name: "Lipila (deployment settings)", problem: lipilaConfigProblem(), health: h.env_payments ?? null },
      sms: { name: `Beem (deployment settings, sender ${beemConfig().senderId || "—"})`, problem: configProblem(beemConfig()), health: h.env_sms ?? null },
      // No email provider is built in: "env" for email means email is off.
      email: { name: "None (email off)", problem: null, health: null } },
    providers: provs.docs.map((d) => ({ id: d.id, kind: d.get("kind"), type: d.get("type"), name: d.get("name"), status: d.get("status") ?? "enabled", config: d.get("config") ?? {},
      secretHints: d.get("secretHints") ?? {}, health: h[d.id] ?? null, webhookUrl: d.get("kind") === "payments" ? webhookUrl(d.id) : null,
      ...(d.get("type") === "smsala" ? { lastTest: d.get("lastTest") ?? null } : {}),
      updatedAt: ms(d.get("updatedAt")), updatedBy: d.get("updatedBy") ?? null })),
  };
});

/** Add or edit a provider. Blank secret fields keep the saved value. */
export const admin_railsProviderSave = onCall({ secrets: SECRETS }, async (req) => {
  const a = requireAdmin(req, "super_admin");
  const d = req.data ?? {};
  const kind = kindOf(d.kind);
  const type = String(d.type ?? "");
  if (!TYPES[kind].includes(type)) throw new HttpsError("invalid-argument", `Type must be one of ${TYPES[kind].join(", ")}.`);
  const name = String(d.name ?? "").trim().slice(0, 60);
  if (name.length < 2) throw new HttpsError("invalid-argument", "Name the provider (e.g. Jabu Wallet).");
  const smsala = type === "smsala";
  const given = (d.config && typeof d.config === "object" ? d.config : {}) as Record<string, any>;
  const config = smsala ? cleanSmsalaConfig(given) : given;
  const base = String(config.baseUrl ?? "").trim();
  if (type !== "beem" || base) { const p = urlProblem(base); if (p) throw new HttpsError("invalid-argument", p); }
  if (type === "generic_rest" && kind === "payments" && !config.ops?.collect?.path) throw new HttpsError("invalid-argument", "Set the collection endpoint path.");
  if (type === "generic_rest" && kind === "sms" && !config.ops?.send?.path) throw new HttpsError("invalid-argument", "Set the send-SMS endpoint path.");
  if (kind === "email" && !config.ops?.send?.path) throw new HttpsError("invalid-argument", "Set the send-email endpoint path.");
  if (kind === "email" && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(config.from ?? ""))) throw new HttpsError("invalid-argument", "Set the sender address (from), on a domain verified with the email provider.");
  const reason = reasonOf(d.reason);
  const id = typeof d.id === "string" && /^rp_[a-z0-9_]{3,60}$/.test(d.id) ? d.id : `rp_${kind}_${name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 30)}_${Date.now().toString(36)}`;
  const ref = db.doc(`railProviders/${id}`), before = (await ref.get()).data();
  if (before && before.kind !== kind) throw new HttpsError("invalid-argument", "A provider can't change service.");
  if (before && before.type !== type && (smsala || before.type === "smsala")) throw new HttpsError("invalid-argument", "Add a new provider instead of changing this one's type.");
  const secretsEnc: Record<string, string> = { ...(before?.secretsEnc ?? {}) }, hints: Record<string, string> = { ...(before?.secretHints ?? {}) };
  for (const [k, v] of Object.entries((d.secrets ?? {}) as Record<string, unknown>)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{1,30}$/.test(k)) continue;
    // SMSala's API uses the token only: a login, password or endpoint name is never stored.
    if (smsala && k !== "apiToken") throw new HttpsError("invalid-argument", "Only the SMSala API token is needed.");
    const val = smsala ? String(v ?? "").trim() : String(v ?? "");
    if (val === "__delete__") { delete secretsEnc[k]; delete hints[k]; continue; }
    if (!val) continue; // blank = keep
    secretsEnc[k] = sealSecret(val); hints[k] = smsala ? maskLast4(val) : maskSecret(val);
  }
  if (smsala) {
    secretsEnc.callbackSecret ??= sealSecret(newCallbackSecret());
    // Production SMS already goes through this account: a change that would stop it is refused.
    const live = (await db.doc("railsConfig/sms").get()).data();
    if (usedBy(live, id)) {
      const next: RailProvider = { id, kind, type: "smsala", name, status: "active", config, secrets: Object.fromEntries(Object.entries(secretsEnc).map(([k, v]) => [k, openSecret(v)])) };
      const missing = await missingFor(next, { needTest: false, types: confirmedTypes(live, ROUTED.filter((n) => gatewayOf(live, n) === id)) });
      if (missing.length) throw new HttpsError("failed-precondition", `This is the production SMS gateway, so it wasn't changed. ${missing.join(" ")}`, { missing });
    }
  }
  await ref.set({ kind, type, name, status: before?.status ?? "enabled", config: JSON.parse(JSON.stringify(config)), secretsEnc, secretHints: hints,
    updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email, ...(before ? {} : { createdAt: FieldValue.serverTimestamp() }) });
  clearRailsCache(); clearSmsalaCache();
  await audit(a, `rails.provider.${before ? "update" : "create"}`, `railProviders/${id}`, before ? { name: before.name, type: before.type, config: before.config, secrets: Object.keys(before.secretHints ?? {}) } : null,
    { name, type, config, secrets: Object.keys(hints), reason });
  return { id };
});

/** Enable / disable a provider. The active provider can't be disabled (choose another active one first). */
export const admin_railsProviderStatus = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const id = String(req.data?.id ?? ""); const enabled = req.data?.enabled === true; const reason = reasonOf(req.data?.reason);
  const ref = db.doc(`railProviders/${id}`), p = (await ref.get()).data();
  if (!p) throw new HttpsError("not-found", "Provider not found.");
  const route = (await db.doc(`railsConfig/${p.kind}`).get()).data() ?? {};
  if (!enabled && route.active === id) throw new HttpsError("failed-precondition", "This is the active provider. Make another provider active first.");
  if (!enabled && usedBy(route, id)) throw new HttpsError("failed-precondition", "A network is routed to this provider. Move that network first.");
  await ref.update({ status: enabled ? "enabled" : "disabled", updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email });
  if (!enabled && route.backup === id) await db.doc(`railsConfig/${p.kind}`).update({ backup: null });
  clearRailsCache();
  await audit(a, `rails.provider.${enabled ? "enable" : "disable"}`, `railProviders/${id}`, { status: p.status }, { status: enabled ? "enabled" : "disabled", reason });
  return { ok: true };
});

/** Choose the one active provider for a service and its backup. */
export const admin_railsSetRoute = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const kind = kindOf(req.data?.kind); const reason = reasonOf(req.data?.reason);
  const active = String(req.data?.active ?? "env"), backup = req.data?.backup ? String(req.data.backup) : null;
  // SMS only: a different gateway for one network. Anything not sent means "same as the main gateway".
  const networks = kind === "sms" ? Object.fromEntries(ROUTED.map((n) => { const v = req.data?.networks?.[n]; return [n, v && v !== active ? String(v) : null]; })) : null;
  const own = Object.values(networks ?? {}).filter((x): x is string => !!x);
  if (backup && backup === active && !own.length) throw new HttpsError("invalid-argument", "The backup must be a different provider from the active one.");
  for (const id of [active, backup, ...own]) {
    if (!id || id === "env") continue;
    const p = (await db.doc(`railProviders/${id}`).get()).data();
    if (!p || p.kind !== kind) throw new HttpsError("invalid-argument", "Unknown provider for this service.");
    if (p.status === "disabled") throw new HttpsError("failed-precondition", `${p.name} is disabled. Enable it first.`);
  }
  const ref = db.doc(`railsConfig/${kind}`), before: Record<string, any> = { active: "env", backup: null, ...(await ref.get()).data() };
  // Moving to SMSala needs these checks. Moving back to Beem never does.
  if (kind === "sms") {
    clearRailsCache();
    // Only what SMSala will really carry is checked. A message type it hasn't confirmed on a network stays on Beem (store smsRouteFor).
    for (const id of new Set([active, ...own])) {
      const p = id === "env" ? null : await getProviderAnyStatus(id);
      if (p?.type !== "smsala") continue;
      const moved = ROUTED.filter((n) => gatewayOf({ active, networks }, n) === id && gatewayOf(before, n) !== id);
      const missing = usedBy(before, id) && !moved.length ? [] : await missingFor(p, { types: confirmedTypes(before, moved) });
      if (missing.length) throw new HttpsError("failed-precondition", `SMSala can't be a production gateway yet. ${missing.join(" ")}`, { missing });
    }
  }
  await ref.set({ active, backup, autoFailover: req.data?.autoFailover !== false, ...(networks ? { networks } : {}), updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email }, { merge: true });
  clearRailsCache();
  await audit(a, `rails.route.${kind}`, `railsConfig/${kind}`, { active: before.active, backup: before.backup ?? null, ...(networks ? { networks: before.networks ?? null } : {}) }, { active, backup, ...(networks ? { networks } : {}), autoFailover: req.data?.autoFailover !== false, reason });
  return { ok: true, ...(kind === "sms" ? { override: await zambiaOverride(), routing: await smsRoutingByType() } : {}) };
});

/**
 * Test a provider before (or after) making it active:
 *   preview  — the exact request it would send for a collection / SMS (secrets masked), nothing sent
 *   lookup   — wallet-holder name lookup for a number (payments)
 *   collect  — a real K1 collection prompt to a number you hold (payments; the K1 stays with the platform)
 *   sms      — a real test SMS to a number (SMS)
 *   senders  — the sender IDs SMSala has approved, against the ones saved here (SMSala)
 *   ready    — what is still missing before SMSala can be the production gateway
 */
export const admin_railsTest = onCall({ secrets: SECRETS }, async (req) => {
  const a = requireAdmin(req, "operations", "finance");
  const id = String(req.data?.id ?? ""), test = String(req.data?.test ?? "preview");
  const { normaliseMsisdn } = await import("../domain");
  const msisdn = normaliseMsisdn(req.data?.msisdn) ?? "+260970000000";
  const P = await import("./payments"), S = await import("./sms");
  const { lipilaEnv, lipilaConfig } = await import("../lipila");
  const p = id === "env" ? "env" as const : await getProviderAnyStatus(id);
  if (!p) throw new HttpsError("not-found", "Provider not found.");
  const kind = p === "env" ? kindOf(req.data?.kind) : p.kind;
  const ref = `SELO-TEST-${Date.now().toString(36).toUpperCase()}`;
  if (test !== "preview") await audit(a, `rails.test.${test}`, id === "env" ? `railsConfig/${kind}` : `railProviders/${id}`, null, { msisdn: msisdn.slice(0, 7) + "•••" });
  if (kind === "email") {
    if (p === "env") return { preview: { note: "Email is off: no email provider is active." } };
    const E = await import("./email");
    const to = String(req.data?.email ?? "").trim();
    if (test === "preview") return E.testEmailProvider(p.id, to || "test@example.com", true);
    if (test !== "email") throw new HttpsError("invalid-argument", "Use preview or email.");
    if (!E.cleanRecipients(to).length) throw new HttpsError("invalid-argument", "Enter your email address.");
    const r = await E.testEmailProvider(p.id, to, false);
    return { ok: r.ok, error: r.error ?? null };
  }
  if (kind === "sms" && p !== "env" && p.type === "smsala") {
    const type = ["1", "2", "3"].includes(String(req.data?.messageType)) ? String(req.data.messageType) as "1" | "2" | "3" : "2";
    if (test === "senders") return checkSenders(p);
    if (test === "ready") { const t = confirmedTypes((await db.doc("railsConfig/sms").get()).data(), ROUTED); return { missing: await missingFor(p, t.length ? { types: t } : {}) }; }
    const text = "SeloNaChipa test message. No action needed.";
    if (test === "preview") return { preview: previewSmsala(p, msisdn, text, type) };
    if (test !== "sms") throw new HttpsError("invalid-argument", "Use preview, senders, ready or sms.");
    if (!req.data?.msisdn) throw new HttpsError("invalid-argument", "Enter your own number.");
    const r = await viaSmsala(p, { to: String(req.data.msisdn), text, eventType: "ADMIN_TEST" }, type);
    if (r.ok) await db.doc(`railProviders/${id}`).update({ lastTest: { acceptedAtMs: Date.now(), type } });
    return { ok: r.ok, messageId: r.requestId ?? null, error: r.ok ? null : r.unconfirmed ? `Not confirmed: ${r.error}` : r.error ?? null };
  }
  if (kind === "sms") {
    if (test === "preview") return p === "env" ? { preview: { note: "Deployment Beem: POST /send with sender ID and message" } } : p.type === "generic_rest" ? await S.viaGeneric(p, { to: msisdn, text: "SeloNaChipa test message" }, true) : { preview: { note: `Beem send as ${p.config.senderId ?? "deployment sender"}` } };
    if (test !== "sms") throw new HttpsError("invalid-argument", "Use preview or sms.");
    if (p === "env") { const { smsService } = await import("../beem"); const r = await smsService.send({ to: msisdn, message: "SeloNaChipa test message (deployment Beem).", eventType: "ADMIN_TEST" }); return { ok: r.success, error: r.error ?? null }; }
    const r = p.type === "generic_rest" ? await S.viaGeneric(p, { to: msisdn, text: `SeloNaChipa test message (${p.name}).`, eventType: "ADMIN_TEST" })
      : await (async () => { const { BeemSmsService } = await import("../beem/beem-sms.service"); const { beemStore } = await import("../beem"); const { beemConfig } = await import("../beem/beem.config");
        const r2 = await new BeemSmsService(beemStore, () => ({ ...beemConfig(), apiKey: p.secrets.apiKey ?? "", secretKey: p.secrets.apiSecret ?? "", senderId: p.config.senderId || beemConfig().senderId })).send({ to: msisdn, message: `SeloNaChipa test message (${p.name}).`, eventType: "ADMIN_TEST" });
        return { ok: r2.success, provider: p.name, error: r2.error }; })();
    return { ok: r.ok, error: r.error ?? null };
  }
  // payments
  if (test === "preview") {
    if (p === "env") return { preview: { method: "POST", url: `${lipilaConfig().baseUrl}${lipilaConfig().collectionPath}`, body: { referenceId: ref, amount: 1, accountNumber: msisdn.replace("+", ""), currency: "ZMW" } } };
    if (p.type === "lipila") return { preview: { method: "POST", url: `${p.config.baseUrl}${p.config.collectionPath || "/api/v1/collections/mobile-money"}`, body: { referenceId: ref, amount: 1, accountNumber: msisdn.replace("+", "") } } };
    const r = await P.genericCall(p, "collect", P._forTests.varsFor(p, { reference: ref, amountNgwee: 100, msisdn, narration: "SeloNaChipa test" }), true);
    return { preview: r.request };
  }
  if (test === "lookup") {
    const r = p === "env" ? await lipilaEnv.lookupDetailed(msisdn) : await P.lookupWith(p, msisdn);
    return { result: r };
  }
  if (test === "collect") {
    if (req.data?.confirm !== true) throw new HttpsError("failed-precondition", "Confirm the K1 test collection.");
    const r = p === "env" ? await lipilaEnv.collect(ref, 100, msisdn, "SeloNaChipa provider test") : await P.collectWith(p, ref, 100, msisdn);
    return { reference: ref, ok: r.ok, status: r.status, providerStatus: r.lipilaStatus ?? null, message: r.message ?? null };
  }
  throw new HttpsError("invalid-argument", "Use preview, lookup or collect.");
});
