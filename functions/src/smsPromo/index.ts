/**
 * Promotional SMS: back office calls and the sender.
 *   admin_sms_api   { fn: "admin_sms_…", data }  Super Admin only
 *   scheduled_sms   every minute: deletes expired codes kept for resends, asks SMSala about messages with no delivery report yet, then sends from running campaigns
 * Both run in europe-west1: us-central1 is at its Cloud Run quota (see autoApi.ts). The sender is a separate function
 * with one instance, so promotional SMS never waits in the same line as sign-up or delivery codes.
 */
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { SMS_SECRETS, db } from "../config";
import { audit, requireAdmin } from "../util";
import { TYPE_NAMES, zambianMsisdn, type TypeName } from "../smsala/text";
import { missingFor } from "../smsala/admin";
import { dropExpiredCodes } from "../codeCopies";
import { checkPendingMessages } from "../smsala/messages";
import { ROUTED, clearRailsCache, getProviderAnyStatus, smsRoutingMap, type RoutedNetwork } from "../rails/store";
import { hasConsent, marketingRef, optOut, recordConsent, removeConsent, type Marketing } from "./consent";
import { cleanPageSettings, pageRef, pageSettings } from "./consentPage";
import { campaignDelivery, campaignRef, cleanAudience, cleanSettings, confirmText, controlCampaign, findAudience, promoMessage, promoSettings, routingText, saveCampaign, sendDueCampaigns, settingsRef, startCampaign, testCampaign, withinHours, zambiaDay } from "./campaigns";

type Admin = { uid: string; role: string; email: string };
const reasonOf = (v: unknown) => { const r = String(v ?? "").trim(); if (r.length < 5) throw new HttpsError("invalid-argument", "Give a reason (kept in the audit log)."); return r.slice(0, 300); };
const hidden = (n: string) => `${n.slice(0, 5)}•••${n.slice(-3)}`;
/** Where the consent came from. "Accepted the terms" and "sellers may contact me" are not marketing consent. */
export const SOURCES = ["paper_form", "online_form", "in_person", "phone_call", "sms_or_whatsapp", "event"];
const audienceLog = (a: any) => (a?.mode === "one" ? { mode: "one", msisdn: hidden(a.msisdn ?? "") } : a ?? null);
const row = (d: FirebaseFirestore.DocumentSnapshot) => { const c = d.data()!; return { id: d.id, name: c.name, text: c.text, parts: c.parts, length: c.length, audience: c.audience, status: c.status, gateway: c.gateway ?? null,
  counts: c.counts, note: c.note ?? null, test: c.test ? { ok: c.test.ok, atMs: c.test.atMs, to: c.test.to, error: c.test.error ?? null } : null, createdAtMs: c.createdAtMs, createdBy: c.createdBy, startedAtMs: c.startedAtMs ?? null, doneAtMs: c.doneAtMs ?? null }; };

export const FNS: Record<string, (d: any, a: Admin) => Promise<unknown>> = {
  async admin_sms_overview() {
    const now = Date.now(), M = db.collection("smsMarketing");
    const [s, day, list, consented, out, g] = await Promise.all([promoSettings(), db.doc(`smsPromoDays/${zambiaDay(now)}`).get(), db.collection("smsCampaigns").orderBy("createdAtMs", "desc").limit(50).get(),
      M.where("consentAtMs", ">", 0).count().get(), M.where("optedOutAtMs", ">", 0).count().get(), smsRoutingMap("promotional")]);
    return { settings: s, withinHours: withinHours(s, now), sentToday: day.get("sent") ?? 0, consentRecords: consented.data().count, optOuts: out.data().count, sources: SOURCES,
      gateway: await routingText(g), campaigns: list.docs.map(row) };
  },
  async admin_sms_campaign(d) {
    const c = await campaignRef(String(d.id ?? "")).get();
    if (!c.exists) throw new HttpsError("not-found", "Campaign not found.");
    return { ...row(c), delivery: await campaignDelivery(c.id) };
  },
  /** SMSala's sender list says "approved" for the country only, so what support confirms for each network and message type is recorded here. */
  async admin_sms_networkReady(d, a) {
    if (!ROUTED.includes(d.network)) throw new HttpsError("invalid-argument", "Choose Airtel, MTN or Zamtel.");
    if (!TYPE_NAMES.includes(d.type)) throw new HttpsError("invalid-argument", "Choose OTP, transactional or promotional.");
    const n = d.network as RoutedNetwork, type = d.type as TypeName, confirmed = d.confirmed === true, reason = reasonOf(d.reason), ref = db.doc("railsConfig/sms");
    const saved = (await ref.get()).data() ?? {}, before = saved.smsalaReady?.[n]?.[type]?.confirmed === true;
    // Where SMSala is already chosen, confirming a type starts sending it there, so its sender must be approved first.
    const p = confirmed ? await getProviderAnyStatus(saved.networks?.[n] ?? saved.active ?? "env") : null;
    const missing = p?.type === "smsala" ? await missingFor(p, { needTest: false, types: [type] }) : [];
    if (missing.length) throw new HttpsError("failed-precondition", `Not saved. ${missing.join(" ")}`, { missing });
    await ref.set({ smsalaReady: { [n]: { [type]: { confirmed, by: a.email, atMs: Date.now() } } } }, { merge: true });
    clearRailsCache();
    await audit(a, "rails.sms.networkReady", "railsConfig/sms", { network: n, type, confirmed: before }, { network: n, type, confirmed, reason });
    return { ok: true };
  },
  async admin_sms_settings(d, a) {
    const next = cleanSettings(d), reason = reasonOf(d.reason), before = await promoSettings();
    await settingsRef().set({ ...next, updatedAtMs: Date.now(), updatedBy: a.email });
    await audit(a, "sms.promo.settings", "config/smsPromo", before, { ...next, reason });
    return { ok: true };
  },
  /** Up to 500 numbers that agreed on the same date in the same way. */
  async admin_sms_consent(d, a) {
    const raw = String(d.numbers ?? "").split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
    const source = String(d.source ?? ""), evidence = String(d.evidence ?? "").trim().slice(0, 300), atMs = Date.parse(`${String(d.date ?? "")}T00:00:00+02:00`);
    if (!raw.length || raw.length > 500) throw new HttpsError("invalid-argument", "Enter 1 to 500 numbers.");
    if (!SOURCES.includes(source)) throw new HttpsError("invalid-argument", "Choose how they agreed.");
    if (evidence.length < 10) throw new HttpsError("invalid-argument", "Say where the proof is kept (for example the form or list name).");
    if (!Number.isFinite(atMs) || atMs > Date.now()) throw new HttpsError("invalid-argument", "Enter the date they agreed. It can't be in the future.");
    const numbers = [...new Set(raw.map((x) => zambianMsisdn(x)).filter((x): x is string => !!x))], n = { saved: 0, older: 0, opted_out: 0 };
    for (let i = 0; i < numbers.length; i += 20) for (const r of await Promise.all(numbers.slice(i, i + 20).map((m) => recordConsent(m, { atMs, source, evidence }, a.email)))) n[r]++;
    await audit(a, "sms.promo.consent", "smsMarketing", null, { ...n, source, evidence, date: d.date });
    return { saved: n.saved, alreadyNewer: n.older, stillOptedOut: n.opted_out, invalid: raw.filter((x) => !zambianMsisdn(x)).length };
  },
  /** How many agreed, by source, and by day for the last 30 days (Zambian time). */
  async admin_sms_consents() {
    const M = db.collection("smsMarketing"), sources = [...SOURCES, "web_page"], from = Date.now() - 30 * 86_400_000;
    const [page, totals, recent] = await Promise.all([pageSettings(), Promise.all(sources.map((s) => M.where("consent.source", "==", s).count().get())),
      M.where("consentAtMs", ">=", from).orderBy("consentAtMs", "desc").limit(5_000).select("consent.source", "consent.atMs", "optedOutAtMs").get()]);
    const days = new Map<string, { day: string; source: string; agreed: number; stopped: number }>();
    for (const d of recent.docs) {
      const m = d.data() as Marketing; if (!m.consent) continue;
      const day = zambiaDay(m.consent.atMs), k = `${day}|${m.consent.source}`, x = days.get(k) ?? { day, source: m.consent.source, agreed: 0, stopped: 0 };
      x.agreed++; if (!hasConsent(m)) x.stopped++;
      days.set(k, x);
    }
    return { page, totals: sources.map((source, i) => ({ source, agreed: totals[i].data().count })).filter((x) => x.agreed), days: [...days.values()], partial: recent.size === 5_000 };
  },
  async admin_sms_consentLookup(d, a) {
    const m = zambianMsisdn(d.msisdn); if (!m) throw new HttpsError("invalid-argument", "Enter an Airtel, MTN or Zamtel number.");
    const x = (await marketingRef(m).get()).data() as Marketing | undefined;
    await audit(a, "sms.promo.consentView", "smsMarketing", null, { msisdn: hidden(m) });
    return { msisdn: m, agreed: hasConsent(x), consent: x?.consent ?? null, optedOutAtMs: x?.optedOutAtMs ?? null };
  },
  async admin_sms_consentRemove(d, a) {
    const m = zambianMsisdn(d.msisdn); if (!m) throw new HttpsError("invalid-argument", "Enter an Airtel, MTN or Zamtel number.");
    const reason = reasonOf(d.reason), was = await removeConsent(m);
    if (!was) throw new HttpsError("not-found", "This number has no consent record.");
    await audit(a, "sms.promo.consentRemove", "smsMarketing", { source: was.source, atMs: was.atMs }, { msisdn: hidden(m), reason });
    return { ok: true };
  },
  /** The off switch and limits of selonachipa.com/sms. */
  async admin_sms_consentPage(d, a) {
    const next = cleanPageSettings(d), reason = reasonOf(d.reason), before = await pageSettings();
    await pageRef().set({ ...next, updatedAtMs: Date.now(), updatedBy: a.email });
    await audit(a, "sms.promo.consentPage", "config/smsConsentPage", before, { ...next, reason });
    return { ok: true };
  },
  async admin_sms_optOut(d, a) {
    const m = zambianMsisdn(d.msisdn); if (!m) throw new HttpsError("invalid-argument", "Enter an Airtel, MTN or Zamtel number.");
    const reason = reasonOf(d.reason);
    await optOut(m, "back_office");
    await audit(a, "sms.promo.optOut", "smsMarketing", null, { msisdn: hidden(m), reason });
    return { ok: true };
  },
  async admin_sms_preview(d) {
    const m = promoMessage(d.text), [{ people, leftOut }, s, g] = await Promise.all([findAudience(cleanAudience(d.audience)), promoSettings(), smsRoutingMap("promotional")]);
    const totalParts = people.length * m.parts, withAccount = people.filter((p) => p.uid).length;
    return { recipients: people.length, withAccount, withoutAccount: people.length - withAccount, leftOut, length: m.length, parts: m.parts, totalParts, costNgwee: s.costPerPartNgwee === null ? null : Math.round(totalParts * s.costPerPartNgwee), confirm: confirmText(people.length),
      text: m.text, gateway: await routingText(g), days: s.dailyLimit ? Math.ceil(people.length / s.dailyLimit) : null };
  },
  async admin_sms_save(d, a) {
    const id = await saveCampaign(d, a.email);
    await audit(a, "sms.promo.save", `smsCampaigns/${id}`, null, { name: d.name, text: d.text, audience: audienceLog(cleanAudience(d.audience)) });
    return { id };
  },
  async admin_sms_test(d, a) {
    const r = await testCampaign(String(d.id ?? ""), d.msisdn);
    await audit(a, "sms.promo.test", `smsCampaigns/${d.id}`, null, { to: hidden(zambianMsisdn(d.msisdn)!), ok: r.ok });
    return r;
  },
  async admin_sms_start(d, a) {
    const r = await startCampaign(String(d.id ?? ""), d.confirm, a.email);
    await audit(a, "sms.promo.start", `smsCampaigns/${d.id}`, null, r);
    return r;
  },
  async admin_sms_control(d, a) {
    if (!["pause", "resume", "cancel"].includes(d.action)) throw new HttpsError("invalid-argument", "Use pause, resume or cancel.");
    const status = await controlCampaign(String(d.id ?? ""), d.action);
    await audit(a, `sms.promo.${d.action}`, `smsCampaigns/${d.id}`, null, { status });
    return { status };
  },
};

const OPTS = { region: "europe-west1", secrets: SMS_SECRETS };
export const admin_sms_api = onCall({ ...OPTS, maxInstances: 2, timeoutSeconds: 300, memory: "512MiB" }, async (req: CallableRequest) => {
  const a = requireAdmin(req, "super_admin"), name = String(req.data?.fn ?? "");
  if (!Object.hasOwn(FNS, name)) throw new HttpsError("not-found", "Unknown action.");
  return FNS[name](req.data?.data && typeof req.data.data === "object" ? req.data.data : {}, a);
});

export const scheduled_sms = onSchedule({ ...OPTS, maxInstances: 1, schedule: "every 1 minutes", timeoutSeconds: 120, memory: "512MiB" }, async () => {
  await dropExpiredCodes().catch((e) => logger.error("expired codes not deleted", String(e)));
  await checkPendingMessages().catch((e) => logger.error("sms delivery check failed", String(e)));
  await sendDueCampaigns().catch((e) => logger.error("sms campaigns failed", String(e)));
});
