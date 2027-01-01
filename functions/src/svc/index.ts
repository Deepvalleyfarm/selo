/**
 * Automotive Services Marketplace (Automotive Phase 5). Firestore (server-only):
 *   svcConfig/main · svcProviders/{uid} (+ /catalog/{id}) · svcSubPayments/{key} · svcJobs/{id} (+ /card/{auto})
 * Money: the customer pays into escrow (SELO-SVP-…); extra work is approved and paid separately; on confirmation (or
 * automatically after the window) the commission (the approved `service_commission` policy, or none) goes to platform revenue and the rest
 * to the provider's Selo Ledger balance. Disputes are decided by staff (refund part or all). Nothing is priced unless
 * Super Admin set a policy; the module is off per country until opened.
 */
import { createHash } from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { GEMINI_API_KEY, LIPILA_API_KEY, SMS_SECRETS, db } from "../config";
import { shopFacts, shopPrompt, shopTemplate, trustedText, type ServiceShop } from "../describe";
import { untrue } from "../truth";
import { operatorLabel } from "../domain";
import { disburse } from "../escrow";
import { postJournal, writeLedger } from "../ledger";
import { lipila } from "../lipila";
import { audit, notify, requireAdmin, requireUser } from "../util";
import { applyPolicy, distanceKm, subscriptionWindow, SUB_PERIODS, type SubPeriod } from "../hire/model";
import { activePolicies, idOf, localOf, money, newId, now, ownsKyc, ownsUpload, policyFor, publicUrl, text } from "../hire/store";
import { CATEGORY_IDS, EV_ONLY, JOB_LABEL, MODES, SERVICE_CATEGORIES, buildSvcQuote, canMoveJob, commissionTerms, nearestProviders, settleSvc, type JobState, type Mode } from "./model";

const PAY = { secrets: [...SMS_SECRETS, LIPILA_API_KEY] };
const S = {
  config: () => db.doc("svcConfig/main"),
  provider: (uid: string) => db.doc(`svcProviders/${uid}`),
  providers: () => db.collection("svcProviders"),
  item: (uid: string, id: string) => db.doc(`svcProviders/${uid}/catalog/${id}`),
  job: (id: string) => db.doc(`svcJobs/${id}`),
  jobs: () => db.collection("svcJobs"),
  subPay: (k: string) => db.doc(`svcSubPayments/${k}`),
  guard: (id: string) => db.doc(`escrow_releases/svc_${id}`),
};
const link = (id: string) => `selo://services/job/${id}`;

async function cfg() {
  const r = (await S.config().get()).data() ?? {};
  const n = (x: unknown, lo: number, hi: number, d: number) => { const v = Number(x); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  return { countries: (r.countries ?? {}) as Record<string, boolean>, payments: (r.payments ?? {}) as Record<string, boolean>, hidden: (r.hidden ?? []) as string[],
    respondHours: n(r.respondHours, 1, 168, 24), roadsideMinutes: n(r.roadsideMinutes, 5, 240, 30), roadsideKm: n(r.roadsideKm, 1, 200, 30), acceptHours: n(r.acceptHours, 1, 336, 48), payHours: n(r.payHours, 1, 168, 24) };
}
const categories = (hidden: string[]) => SERVICE_CATEGORIES.filter(([id]) => !hidden.includes(id)).map(([id, name]) => ({ id, name }));
function move(tx: Transaction, ref: FirebaseFirestore.DocumentReference, j: any, to: JobState, by: string, extra: Record<string, unknown> = {}) {
  if (j.state !== to && !canMoveJob(j.state, to)) throw new HttpsError("failed-precondition", `This job is ${JOB_LABEL[j.state as JobState]?.toLowerCase() ?? j.state}.`);
  tx.update(ref, { state: to, updatedAtMs: now(), ...extra, timeline: FieldValue.arrayUnion({ state: to, by, atMs: now() }) });
}
async function subRequired(cc: string, currency: string) {
  return (await activePolicies(true)).some((p) => p.stream === "provider_subscription" && p.countryCode === cc && p.currency === currency);
}
const listed = (p: any, subNeeded: boolean, t = now()) => p?.status === "VERIFIED" && (!subNeeded || Number(p.sub?.untilMs ?? 0) > t);

/* ------------------------------------------------------------------ providers */

export const svc_categories = onCall(async () => ({ categories: categories((await cfg()).hidden), modes: MODES }));

export const svc_providerGet = onCall(async (req) => {
  const { uid } = requireUser(req);
  const [p, c, u] = await Promise.all([S.provider(uid).get(), cfg(), db.doc(`users/${uid}`).get()]);
  const items = await S.provider(uid).collection("catalog").limit(100).get();
  const cc = String(u.get("countryCode") ?? "ZM");
  const terms = commissionTerms(await policyFor("service_commission", cc, (await localOf(cc)).currency, null, null), null)!;
  return { provider: p.data() ?? null, catalog: items.docs.map((d) => ({ id: d.id, ...d.data() })), open: c.countries[cc] === true, categories: categories(c.hidden),
    commissionPct: terms.beforeTax && terms.pct > 0 && !terms.fixedMinor && !terms.minMinor && !terms.maxMinor ? terms.pct : null };
});

export const svc_providerSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(u.countryCode ?? "ZM");
  const c = await cfg();
  if (c.countries[cc] !== true) throw new HttpsError("failed-precondition", "Automotive services aren't open in your country yet.");
  const d = req.data ?? {};
  const cur = (await S.provider(uid).get()).data();
  const cats = (Array.isArray(d.categories) ? d.categories : cur?.categories ?? []).map(String).filter((x: string) => CATEGORY_IDS.includes(x)).slice(0, 23);
  if (!cats.length) throw new HttpsError("invalid-argument", "Choose at least one service category.");
  const docs: Record<string, string> = { ...(cur?.docs ?? {}) };
  for (const [k, p] of Object.entries(d.docs ?? {})) { if (!["idFront", "idBack", "registration", "tradeCertificate", "premises", "hvQualification"].includes(k)) continue; if (p === null) { delete docs[k]; continue; }
    if (!ownsKyc(uid, String(p))) throw new HttpsError("permission-denied", "Invalid document."); docs[k] = String(p); }
  const gps = d.gps && Number.isFinite(Number(d.gps.lat)) && Number.isFinite(Number(d.gps.lng)) ? { lat: Number(d.gps.lat), lng: Number(d.gps.lng) } : cur?.gps ?? null;
  const { currency } = await localOf(cc);
  const upd = { uid, countryCode: cc, currency, kind: d.kind === "COMPANY" ? "COMPANY" : "INDIVIDUAL", businessName: text(d.businessName ?? cur?.businessName ?? u.fullName ?? "", 80),
    phone: cur?.phone ?? u.msisdn ?? null, town: text(d.town ?? cur?.town ?? "", 60), address: text(d.address ?? cur?.address ?? "", 160), gps, categories: cats,
    mobile: (d.mobile ?? cur?.mobile) === true, roadside: (d.roadside ?? cur?.roadside) === true, radiusKm: Math.max(1, Math.min(200, Number(d.radiusKm ?? cur?.radiusKm ?? 20))),
    hours: text(d.hours ?? cur?.hours ?? "", 120), description: text(d.description ?? cur?.description ?? "", 800), evQualified: docs.hvQualification ? (cur?.evQualified ?? false) : false,
    docs, updatedAtMs: now(), ...(cur ? {} : { status: "DRAFT", createdAtMs: now(), sub: { status: "NONE", untilMs: null } }) };
  if (!upd.businessName || !upd.town) throw new HttpsError("invalid-argument", "Enter your business name and town.");
  if (upd.roadside && !gps) throw new HttpsError("invalid-argument", "Roadside help needs your base location.");
  const identity = cur && JSON.stringify(cur.docs ?? {}) !== JSON.stringify(docs);
  await S.provider(uid).set({ ...upd, ...(identity && cur?.status === "VERIFIED" ? { status: "PENDING", reviewReason: "Documents changed" } : {}) }, { merge: true });
  return { ok: true };
});

/** "Write it for me" on the car services profile, from what's on the screen. Runs inside auto_api (no new deployed function). */
export const svc_aiDescribe = onCall({ secrets: [...SMS_SECRETS, GEMINI_API_KEY], timeoutSeconds: 60 }, async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const names = new Map<string, string>(SERVICE_CATEGORIES.map(([id, name]) => [id, name]));
  const shop: ServiceShop = { businessName: text(d.businessName ?? "", 80), town: text(d.town ?? "", 60), hours: text(d.hours ?? "", 120), mobile: d.mobile === true, roadside: d.roadside === true, notes: text(d.notes ?? "", 600),
    services: (Array.isArray(d.categories) ? d.categories : []).map((x: unknown) => names.get(String(x))).filter((x: string | undefined): x is string => !!x).slice(0, 23) };
  if (!shop.services.length) throw new HttpsError("invalid-argument", "Choose your services first.");
  const tpl = shopTemplate(shop), facts = shopFacts(shop);
  const { adQuota, adQuotaReturn } = await import("../adgen");
  if (!(await adQuota(`svc_${uid}`, 30))) return { description: tpl, source: "TEMPLATE", note: "You've used the writing assistant 30 times today, so here's a factual description from your details." };
  try {
    const r = await (await import("../aiwriter")).writeChecked({ feature: "services", parts: [], prompt: shopPrompt(shop), budgetMs: 40_000,
      check: (j) => (String(j?.description ?? "").trim() ? untrue(j.description, facts) : ["The description is empty."]) });
    const t = trustedText(r.answer.description, facts, tpl, 800);
    return { description: t.text, source: t.source, note: t.source === "AI" ? null : "The assistant's text included something not in your details, so a factual version is shown." };
  } catch (e) {
    logger.info("svc ai", String((e as Error)?.message ?? e).slice(0, 160)); await adQuotaReturn(`svc_${uid}`);
    return { description: tpl, source: "TEMPLATE", note: "The writing assistant isn't available right now, so here's a factual description from your details." };
  }
});

export const svc_providerSubmit = onCall(async (req) => {
  const { uid } = requireUser(req);
  const p = (await S.provider(uid).get()).data();
  if (!p) throw new HttpsError("failed-precondition", "Fill in your provider details first.");
  if (!["DRAFT", "REJECTED"].includes(p.status)) return { status: p.status };
  const need = ["idFront", "idBack", ...(p.kind === "COMPANY" ? ["registration"] : [])].filter((k) => !p.docs?.[k]);
  if (need.length) throw new HttpsError("failed-precondition", `Upload: ${need.join(", ")}.`, { missing: need });
  await S.provider(uid).update({ status: "PENDING", submittedAtMs: now() });
  return { status: "PENDING" };
});

export const svc_catalogSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const p = (await S.provider(uid).get()).data();
  if (!p) throw new HttpsError("failed-precondition", "Set up your provider profile first.");
  const d = req.data ?? {};
  const id = d.id ? idOf(d.id, "item") : newId("SI");
  if (d.remove === true) { await S.item(uid, id).delete(); return { removed: true }; }
  const category = String(d.category ?? "");
  if (!p.categories.includes(category)) throw new HttpsError("invalid-argument", "Choose one of your categories.");
  const priceType = ["FIXED", "FROM", "QUOTE"].includes(d.priceType) ? d.priceType : "QUOTE";
  const priceMinor = priceType === "QUOTE" ? null : Math.round(Number(d.priceMinor));
  if (priceType !== "QUOTE" && (!Number.isFinite(priceMinor!) || priceMinor! <= 0)) throw new HttpsError("invalid-argument", "Enter the price.");
  let photo: string | null = d.photo === undefined ? null : d.photo;
  if (photo && !String(photo).startsWith("listing-media/")) {
    if (!ownsUpload(uid, photo)) throw new HttpsError("permission-denied", "Invalid photo.");
    const dest = `listing-media/services/${uid}/${id}-${now()}.jpg`;
    const { getStorage } = await import("firebase-admin/storage");
    await getStorage().bucket().file(photo).copy(getStorage().bucket().file(dest)).catch(() => { throw new HttpsError("failed-precondition", "The photo is still uploading."); });
    photo = dest;
  }
  await S.item(uid, id).set({ category, title: text(d.title, 80), priceType, priceMinor, durationMin: Math.max(0, Math.min(10_080, Math.round(Number(d.durationMin ?? 0)))) || null,
    description: text(d.description ?? "", 400), photo, ev: d.ev === true, updatedAtMs: now() }, { merge: true });
  return { id };
});

/* provider subscription (only when a provider_subscription policy is active for the country) */
export const svc_subscriptionQuote = onCall(async (req) => {
  const { uid } = requireUser(req);
  const p = (await S.provider(uid).get()).data();
  if (!p) throw new HttpsError("failed-precondition", "Set up your provider profile first.");
  const out = [];
  for (const per of SUB_PERIODS) { const pol = await policyFor("provider_subscription", p.countryCode, p.currency, null, per); if (pol) out.push({ period: per, priceMinor: pol.fixedMinor }); }
  return { currency: p.currency, options: out, required: out.length > 0, sub: p.sub ?? null };
});
export const svc_subscriptionPay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const period = String(req.data?.period ?? "") as SubPeriod;
  const p = (await S.provider(uid).get()).data();
  if (!p || p.status !== "VERIFIED") throw new HttpsError("failed-precondition", "You can subscribe once you're verified.");
  const pol = await policyFor("provider_subscription", p.countryCode, p.currency, null, period, now(), true);
  if (!pol) throw new HttpsError("failed-precondition", "No subscription price is set for that period.");
  const key = `P${createHash("sha256").update(uid).digest("hex").slice(0, 16).toUpperCase()}${period[0]}`;
  const msisdn = String(req.data?.msisdn ?? p.phone ?? "");
  const ref = await db.runTransaction(async (tx) => {
    const s = (await tx.get(S.subPay(key))).data();
    if (s?.status === "PENDING" && now() - (s.startedAtMs ?? 0) < 10 * 60_000) return null;
    const n = (s?.attempts ?? 0) + 1; const r = `SELO-PSB-${key}-${n}`;
    tx.set(S.subPay(key), { uid, period, amountMinor: pol.fixedMinor, currency: p.currency, attempts: n, pendingRef: r, status: "PENDING", startedAtMs: now(), refs: FieldValue.arrayUnion(r) }, { merge: true });
    return r;
  });
  if (!ref) return { status: "PAYMENT_PENDING", message: "Approve the payment on your phone." };
  const r = await lipila.collect(ref, pol.fixedMinor, msisdn, `SeloNaChipa services listing (${period.toLowerCase()})`, p.currency).catch(() => ({ ok: false }));
  if (!r.ok) { await S.subPay(key).update({ status: "FAILED", pendingRef: null }); throw new HttpsError("unavailable", `${operatorLabel(msisdn)} couldn't start the payment. Nothing was charged.`); }
  return { status: "PAYMENT_PENDING", message: `Approve ${money(pol.fixedMinor, p.currency)} on ${msisdn}.` };
});
export async function onSvcSubPayment(reference: string, ok: boolean) {
  const m = /^SELO-PSB-(P[A-F0-9]{16}[MQA])-(\d{1,3})$/.exec(reference); if (!m) return;
  await db.runTransaction(async (tx) => {
    const ps = await tx.get(S.subPay(m[1])); const s = ps.data(); if (!s || !(s.refs ?? []).includes(reference)) return;
    if (!ok) { if (s.pendingRef === reference) tx.update(ps.ref, { status: "FAILED", pendingRef: null }); return; }
    if ((s.paidRefs ?? []).includes(reference)) return;
    const pv = await tx.get(S.provider(s.uid));
    const w = subscriptionWindow(pv.get("sub"), s.period, now());
    tx.update(ps.ref, { status: "PAID", pendingRef: null, paidRefs: FieldValue.arrayUnion(reference) });
    tx.update(pv.ref, { sub: { status: "ACTIVE", period: s.period, startMs: w.startMs, untilMs: w.untilMs, lastRef: reference } });
    tx.set(db.doc(`platformRevenue/rev_svcsub_${reference}`), { source: "provider_subscription", kind: "provider_subscription", providerUid: s.uid, currency: s.currency, amountNgwee: s.amountMinor, reference, at: FieldValue.serverTimestamp() });
    postJournal(tx, { key: `psb_${reference}`, category: "provider_subscription", currency: s.currency, ref: reference, lines: [{ account: "asset:payments_clearing", debitMinor: s.amountMinor }, { account: "revenue:provider_subscription", creditMinor: s.amountMinor }] });
  });
}

/* ------------------------------------------------------------------ customer: search, request */

function providerPublic(uid: string, p: any) {
  const r = p.rating ?? {};
  return { uid, name: p.businessName, town: p.town, categories: p.categories, mobile: !!p.mobile, roadside: !!p.roadside, hours: p.hours, description: p.description,
    verified: p.status === "VERIFIED", evQualified: p.evQualified === true, rating: r.count ? { avg: Math.round((r.sum / r.count) * 10) / 10, count: r.count } : null };
}
export const svc_search = onCall(async (req) => {
  requireUser(req);
  const cc = String(req.data?.countryCode ?? "ZM").toUpperCase();
  const c = await cfg();
  if (c.countries[cc] !== true) return { open: false, providers: [] };
  const cat = req.data?.category ? String(req.data.category) : null;
  const { currency } = await localOf(cc);
  const need = await subRequired(cc, currency);
  let q: FirebaseFirestore.Query = S.providers().where("countryCode", "==", cc).where("status", "==", "VERIFIED");
  if (cat) q = q.where("categories", "array-contains", cat);
  const s = await q.limit(300).get();
  const at = req.data?.lat != null ? { lat: Number(req.data.lat), lng: Number(req.data.lng) } : null;
  const town = text(req.data?.town ?? "", 60).toLowerCase();
  const rows = s.docs.filter((d) => listed(d.data(), need)).filter((d) => !town || String(d.get("town") ?? "").toLowerCase().includes(town))
    .filter((d) => req.data?.ev !== true || d.get("evQualified") === true)
    .map((d) => ({ ...providerPublic(d.id, d.data()), km: at && d.get("gps") ? Math.round(distanceKm(at, d.get("gps")) * 10) / 10 : null }));
  return { open: true, providers: rows.sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9) || (b.rating?.count ?? 0) - (a.rating?.count ?? 0)).slice(0, 100) };
});
export const svc_provider = onCall(async (req) => {
  requireUser(req);
  const uid = idOf(req.data?.uid, "provider");
  const p = (await S.provider(uid).get()).data();
  if (!p || p.status !== "VERIFIED") throw new HttpsError("not-found", "Provider not found.");
  const items = await S.provider(uid).collection("catalog").limit(100).get();
  return { provider: providerPublic(uid, p), catalog: items.docs.map((d) => ({ id: d.id, ...d.data(), photoUrl: publicUrl(d.get("photo")) })) };
});

/** Book a provider (workshop or mobile), or ask for roadside help nearby (offered to the nearest verified roadside providers). */
export const svc_request = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(u.countryCode ?? "ZM");
  const c = await cfg();
  if (c.countries[cc] !== true) throw new HttpsError("failed-precondition", "Automotive services aren't open in your country yet.");
  const mode = String(d.mode ?? "WORKSHOP") as Mode;
  if (!(MODES as readonly string[]).includes(mode)) throw new HttpsError("invalid-argument", "Choose workshop, mobile or roadside.");
  const category = String(d.category ?? (mode === "ROADSIDE" ? "roadside" : ""));
  if (!CATEGORY_IDS.includes(category)) throw new HttpsError("invalid-argument", "Choose a service.");
  const loc = d.location && Number.isFinite(Number(d.location.lat)) ? { lat: Number(d.location.lat), lng: Number(d.location.lng), address: text(d.location.address ?? "", 200) } : null;
  if (mode !== "WORKSHOP" && !loc) throw new HttpsError("invalid-argument", "Share where the car is.");
  const photos = (Array.isArray(d.photos) ? d.photos : []).slice(0, 6).map(String);
  if (photos.some((p: string) => !ownsKyc(uid, p))) throw new HttpsError("invalid-argument", "Invalid photo.");
  const open = await S.jobs().where("customerUid", "==", uid).where("state", "in", ["REQUESTED", "OPEN_ROADSIDE", "QUOTED", "AWAITING_PAYMENT"]).limit(6).get();
  if (open.size >= 5) throw new HttpsError("resource-exhausted", "You have 5 open requests. Finish or cancel one first.");
  const { currency } = await localOf(cc);
  const id = newId("SJ");
  const base = { category, mode, countryCode: cc, currency, customerUid: uid, customerName: String(u.fullName ?? "Customer"), customerPhone: String(u.msisdn ?? ""),
    vehicle: { make: text(d.vehicle?.make ?? "", 30), model: text(d.vehicle?.model ?? "", 40), year: Number(d.vehicle?.year) || null, registration: text(d.vehicle?.registration ?? "", 16), ev: d.vehicle?.ev === true },
    description: text(d.description, 1000), photos, location: loc, preferredAtMs: Number.isFinite(Number(d.preferredAtMs)) ? Number(d.preferredAtMs) : null,
    quote: null, quoteVersion: 0, paid: { totalMinor: 0, bookingFeeMinor: 0, commissionMinor: 0, refs: [] }, createdAtMs: now(), updatedAtMs: now(), timeline: [{ state: "REQUESTED", by: uid, atMs: now() }] };
  if (!base.description) throw new HttpsError("invalid-argument", "Describe the problem.");
  const need = await subRequired(cc, currency);
  if (mode === "ROADSIDE" && !d.providerUid) {
    const s = await S.providers().where("countryCode", "==", cc).where("status", "==", "VERIFIED").where("roadside", "==", true).limit(500).get();
    const near = nearestProviders(s.docs.filter((x) => listed(x.data(), need) && x.id !== uid).map((x) => ({ uid: x.id, gps: x.get("gps"), radiusKm: x.get("radiusKm") })), loc!, distanceKm, c.roadsideKm);
    if (!near.length) throw new HttpsError("not-found", "No roadside help is registered near you yet. Call emergency services if you're in danger.");
    await S.job(id).set({ ...base, state: "OPEN_ROADSIDE", providerUid: null, offeredTo: near.map((x) => x.uid), offers: near, deadlineMs: now() + c.roadsideMinutes * 60_000 });
    for (const p of near) await notify(p.uid, "Roadside help needed nearby", `${JOB_LABEL.OPEN_ROADSIDE}: ${p.km} km away. First to accept gets the job.`, "SERVICES", link(id)).catch(() => undefined);
    return { id, state: "OPEN_ROADSIDE", offered: near.length };
  }
  const providerUid = idOf(d.providerUid, "provider");
  const p = (await S.provider(providerUid).get()).data();
  if (!listed(p, need) || providerUid === uid) throw new HttpsError("failed-precondition", "This provider isn't available.");
  if (!p!.categories.includes(category)) throw new HttpsError("failed-precondition", "This provider doesn't offer that service.");
  if (mode === "MOBILE" && !p!.mobile) throw new HttpsError("failed-precondition", "This provider doesn't come to you.");
  if (mode === "ROADSIDE" && !p!.roadside) throw new HttpsError("failed-precondition", "This provider doesn't do roadside help.");
  if (((base.vehicle.ev && ["mechanical", "auto_electrical", "battery", "diagnostics"].includes(category)) || EV_ONLY.includes(category)) && p!.evQualified !== true) throw new HttpsError("failed-precondition", "This provider isn't verified for high-voltage (EV) work.");
  await S.job(id).set({ ...base, state: "REQUESTED", providerUid, providerName: p!.businessName, providerPhone: p!.phone ?? null, deadlineMs: now() + c.respondHours * 3_600_000 });
  await notify(providerUid, "New service request", `${SERVICE_CATEGORIES.find(([k]) => k === category)?.[1]}: reply with a quotation within ${c.respondHours} hours.`, "SERVICES", link(id)).catch(() => undefined);
  return { id, state: "REQUESTED" };
});

/** A roadside provider who was offered the job claims it (first one wins). */
export const svc_claim = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const c = await cfg();
  const out = await db.runTransaction(async (tx) => {
    const ref = S.job(id); const j = (await tx.get(ref)).data();
    if (!j || !(j.offeredTo ?? []).includes(uid)) throw new HttpsError("not-found", "Job not found.");
    if (j.state !== "OPEN_ROADSIDE") throw new HttpsError("failed-precondition", "Another provider already took this job.");
    const p = (await tx.get(S.provider(uid))).data();
    move(tx, ref, j, "REQUESTED", uid, { providerUid: uid, providerName: p?.businessName ?? "Provider", providerPhone: p?.phone ?? null, deadlineMs: now() + c.respondHours * 3_600_000 });
    return j;
  });
  await notify(out.customerUid, "Help is on the way", "A roadside provider accepted your request. Their quotation follows.", "SERVICES", link(id)).catch(() => undefined);
  return { state: "REQUESTED" };
});

/* ------------------------------------------------------------------ quotation, approval, payment */

async function jobFor(uid: string, id: string, tx?: Transaction) {
  const ref = S.job(id); const j = (tx ? await tx.get(ref) : await ref.get()).data();
  if (!j || (j.customerUid !== uid && j.providerUid !== uid)) throw new HttpsError("not-found", "Job not found.");
  return { ref, j, isProvider: j.providerUid === uid };
}

/** Provider quotes (or, during work, proposes extra work that the customer must approve and pay). */
export const svc_quote = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const j0 = (await jobFor(uid, id)).j;
  const policy = await policyFor("service_commission", j0.countryCode, j0.currency, j0.category, null, now(), true);
  const com = commissionTerms(policy, j0.state === "IN_PROGRESS" ? { terms: j0.quote?.commissionTerms } : null);
  const q = buildSvcQuote(req.data?.quote, null, com, applyPolicy);
  if (typeof q === "string") throw new HttpsError("invalid-argument", q);
  const c = await cfg();
  const out = await db.runTransaction(async (tx) => {
    const { ref, j, isProvider } = await jobFor(uid, id, tx);
    if (!isProvider) throw new HttpsError("permission-denied", "Only the provider quotes.");
    const v = (j.quoteVersion ?? 0) + 1;
    if (["REQUESTED", "QUOTED"].includes(j.state)) { move(tx, ref, j, "QUOTED", uid, { quote: { ...q, version: v, issuedAtMs: now() }, quoteVersion: v, deadlineMs: now() + c.acceptHours * 3_600_000 }); return { j, extra: false }; }
    if (j.state === "IN_PROGRESS") {
      const reason = text(req.data?.reason ?? "", 300);
      if (reason.length < 5) throw new HttpsError("invalid-argument", "Explain why the extra work is needed.");
      move(tx, ref, j, "AWAITING_APPROVAL", uid, { extra: { ...q, version: v, reason, issuedAtMs: now() }, quoteVersion: v });
      return { j, extra: true };
    }
    throw new HttpsError("failed-precondition", "This job can't be quoted now.");
  });
  await notify(out.j.customerUid, out.extra ? "Extra work needs your approval" : "Your service quotation", `${money(q.payableMinor, out.j.currency)}. Review it in the app.`, "SERVICES", link(id)).catch(() => undefined);
  return { quote: q };
});

/** Customer accepts the quotation or the extra work (then pays), or declines extra work (work continues as agreed). */
export const svc_accept = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const decline = req.data?.decline === true;
  const c = await cfg();
  const out = await db.runTransaction(async (tx) => {
    const { ref, j } = await jobFor(uid, id, tx);
    if (j.customerUid !== uid) throw new HttpsError("permission-denied", "Only the customer accepts.");
    if (Number(req.data?.version) !== j.quoteVersion) throw new HttpsError("failed-precondition", "The quotation changed. Review the new one.");
    if (j.state === "QUOTED") { move(tx, ref, j, "AWAITING_PAYMENT", uid, { amountDueMinor: j.quote.payableMinor, due: "quote", deadlineMs: now() + c.payHours * 3_600_000 }); return { j, amount: j.quote.payableMinor }; }
    if (j.state === "AWAITING_APPROVAL") {
      if (decline) { move(tx, ref, j, "IN_PROGRESS", uid, { extra: { ...j.extra, declined: true } }); return { j, amount: 0 }; }
      move(tx, ref, j, "AWAITING_PAYMENT", uid, { amountDueMinor: j.extra.payableMinor, due: "extra" }); return { j, amount: j.extra.payableMinor };
    }
    throw new HttpsError("failed-precondition", "There's nothing to accept.");
  });
  await notify(out.j.providerUid, decline ? "Extra work declined" : "Quotation accepted", decline ? "Continue with the agreed work." : "The customer is paying.", "SERVICES", link(id)).catch(() => undefined);
  return { amountDueMinor: out.amount };
});

export const svc_pay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const c = await cfg();
  const res = await db.runTransaction(async (tx) => {
    const { ref, j } = await jobFor(uid, id, tx);
    if (j.customerUid !== uid || j.state !== "AWAITING_PAYMENT") throw new HttpsError("failed-precondition", "There's nothing to pay.");
    if (c.payments[j.countryCode] !== true) throw new HttpsError("failed-precondition", "Online payment for services isn't open in this country yet.");
    const p = j.payment ?? {};
    if (p.status === "PENDING" && now() - (p.startedAtMs ?? 0) < 10 * 60_000) return { j, ref2: null as string | null, msisdn: "" };
    const n = (p.attempts ?? 0) + 1; const r = `SELO-SVP-${id}-${n}`;
    const msisdn = String(req.data?.msisdn ?? j.customerPhone);
    tx.update(ref, { payment: { status: "PENDING", attempts: n, pendingRef: r, amountMinor: j.amountDueMinor, due: j.due, msisdn, startedAtMs: now(), refs: FieldValue.arrayUnion(r) } });
    return { j, ref2: r, msisdn };
  });
  if (!res.ref2) return { status: "PAYMENT_PENDING", message: "Approve the payment on your phone." };
  const x = await lipila.collect(res.ref2, res.j.amountDueMinor, res.msisdn, `SeloNaChipa service ${id}`, res.j.currency).catch(() => ({ ok: false }));
  if (!x.ok) { await S.job(id).update({ "payment.status": "FAILED", "payment.pendingRef": null }); throw new HttpsError("unavailable", `${operatorLabel(res.msisdn)} couldn't start the payment. Nothing was charged.`); }
  return { status: "PAYMENT_PENDING", message: `Approve ${money(res.j.amountDueMinor, res.j.currency)} on ${res.msisdn}.` };
});

export async function onSvcPayment(reference: string, ok: boolean, status: string) {
  const m = /^SELO-SVP-(SJ[A-Z0-9]{10})-(\d{1,3})$/.exec(reference); if (!m) return;
  const id = m[1];
  const out = await db.runTransaction(async (tx) => {
    const ref = S.job(id); const j = (await tx.get(ref)).data(); if (!j) return null;
    const p = j.payment ?? {};
    if (!(p.refs ?? []).includes(reference)) return null;
    if (!ok) { if (p.pendingRef === reference) tx.update(ref, { "payment.status": "FAILED", "payment.pendingRef": null }); return { j, kind: "failed" }; }
    if ((j.paid?.refs ?? []).includes(reference)) return null;
    if (j.state !== "AWAITING_PAYMENT" || p.pendingRef !== reference) {
      tx.set(db.doc(`hirePayExceptions/${reference}`), { module: "services", jobId: id, reason: `payment arrived while job was ${j.state}`, amountMinor: p.amountMinor, currency: j.currency, customerUid: j.customerUid, status: "OPEN", atMs: now() }, { merge: true });
      return { j, kind: "exception" };
    }
    const q = p.due === "extra" ? j.extra : j.quote;
    const paid = { totalMinor: (j.paid?.totalMinor ?? 0) + q.totalMinor, bookingFeeMinor: (j.paid?.bookingFeeMinor ?? 0) + q.bookingFeeMinor,
      commissionMinor: (j.paid?.commissionMinor ?? 0) + q.commissionPreviewMinor, refs: [...(j.paid?.refs ?? []), reference] };
    move(tx, ref, j, p.due === "extra" ? "IN_PROGRESS" : "PAID", "payment", { paid, payment: { ...p, status: "PAID", pendingRef: null, paidAtMs: now() }, amountDueMinor: 0, deadlineMs: null });
    writeLedger(tx, { kind: "service", orderId: id, type: "HELD", leg: "service_payment", amountNgwee: q.totalMinor, party: "escrow", partyUid: j.customerUid, ref: reference });
    postJournal(tx, { key: `svp_${reference}`, category: "service_payment", currency: j.currency, ref: reference, meta: { jobId: id, providerUid: j.providerUid },
      lines: [{ account: "asset:payments_clearing", debitMinor: q.payableMinor }, { account: "liability:escrow:services", creditMinor: q.payableMinor }] });
    return { j, kind: "paid" };
  });
  if (!out) return;
  if (out.kind === "paid") { await notify(out.j.providerUid, "Customer paid", "The money is held until the customer confirms the work.", "SERVICES", link(id)).catch(() => undefined); await notify(out.j.customerUid, "Payment received", "SeloNaChipa holds it until you confirm the work is done.", "SERVICES", link(id)).catch(() => undefined); }
  else if (out.kind === "failed") await notify(out.j.customerUid, "Payment didn't go through", "Nothing was charged. Try again in the app.", "SERVICES", link(id)).catch(() => undefined);
  else logger.error("service payment exception", { reference, id, status });
}

/* ------------------------------------------------------------------ job card, completion, settlement */

export const svc_start = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  await db.runTransaction(async (tx) => { const { ref, j, isProvider } = await jobFor(uid, id, tx); if (!isProvider) throw new HttpsError("permission-denied", "Only the provider starts work."); move(tx, ref, j, "IN_PROGRESS", uid, { startedAtMs: now() }); });
  return { state: "IN_PROGRESS" };
});

/** Job card: the provider records what was found and done, parts used and photos. The customer can read it. */
export const svc_card = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const { j, isProvider } = await jobFor(uid, id);
  if (!isProvider) throw new HttpsError("permission-denied", "Only the provider writes the job card.");
  if (!["PAID", "IN_PROGRESS", "AWAITING_APPROVAL", "COMPLETED_BY_PROVIDER"].includes(j.state)) throw new HttpsError("failed-precondition", "The job card opens once the job is paid.");
  const photos = (Array.isArray(req.data?.photos) ? req.data.photos : []).slice(0, 8).map(String);
  if (photos.some((p: string) => !ownsKyc(uid, p))) throw new HttpsError("invalid-argument", "Invalid photo.");
  const note = text(req.data?.note, 1000);
  if (!note && !photos.length) throw new HttpsError("invalid-argument", "Write a note or add a photo.");
  await S.job(id).collection("card").add({ note, parts: (Array.isArray(req.data?.parts) ? req.data.parts : []).slice(0, 20).map((p: any) => ({ name: text(p?.name, 60), qty: Number(p?.qty) || 1, partNo: text(p?.partNo ?? "", 40) || null })),
    photos, odometerKm: Number(req.data?.odometerKm) || null, by: uid, atMs: now() });
  return { ok: true };
});

export const svc_complete = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const c = await cfg();
  const out = await db.runTransaction(async (tx) => {
    const { ref, j, isProvider } = await jobFor(uid, id, tx);
    if (!isProvider) throw new HttpsError("permission-denied", "Only the provider marks the work done.");
    move(tx, ref, j, "COMPLETED_BY_PROVIDER", uid, { completedAtMs: now(), summary: text(req.data?.summary ?? "", 1000), deadlineMs: now() + c.acceptHours * 3_600_000 });
    return j;
  });
  await notify(out.customerUid, "Work done · please confirm", `Check the job card and confirm within ${c.acceptHours} hours.`, "SERVICES", link(id)).catch(() => undefined);
  return { state: "COMPLETED_BY_PROVIDER" };
});

export async function settleJob(id: string, refundMinor: number, by: string, note: string) {
  const out = await db.runTransaction(async (tx) => {
    const ref = S.job(id);
    const [js, gs] = await Promise.all([tx.get(ref), tx.get(S.guard(id))]);
    const j = js.data(); if (!j || gs.exists) return null;
    if (!["COMPLETED_BY_PROVIDER", "DISPUTED"].includes(j.state)) throw new HttpsError("failed-precondition", "This job isn't ready to settle.");
    const s = settleSvc(j.paid, refundMinor);
    if (!s.check) throw new Error(`service ${id}: settlement does not balance`);
    tx.create(S.guard(id), { kind: "service", jobId: id, ...s, by, atMs: now() });
    if (s.commissionMinor > 0) { writeLedger(tx, { kind: "service", orderId: id, type: "RELEASED", leg: "commission", amountNgwee: s.commissionMinor, party: "platform", by, note });
      tx.set(db.doc(`platformRevenue/rev_svccom_${id}`), { source: "service_commission", kind: "service", jobId: id, providerUid: j.providerUid, customerUid: j.customerUid, category: j.category,
        countryCode: j.countryCode, currency: j.currency, amountNgwee: s.commissionMinor, grossNgwee: j.paid.totalMinor - s.refundMinor, at: FieldValue.serverTimestamp() }); }
    if (s.bookingFeeMinor > 0) writeLedger(tx, { kind: "service", orderId: id, type: "RELEASED", leg: "booking_fee", amountNgwee: s.bookingFeeMinor, party: "platform", by, note });
    if (s.providerMinor > 0) {
      writeLedger(tx, { kind: "service", orderId: id, type: "RELEASED", leg: "service_payment", amountNgwee: s.providerMinor, party: "provider", partyUid: j.providerUid, by, note });
      tx.set(db.doc(`sellerStats/${j.providerUid}`), { earningsNgwee: FieldValue.increment(s.providerMinor), monthNgwee: FieldValue.increment(s.providerMinor), lastCreditAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(db.doc(`ledgers/${j.providerUid}/entries/svc_${id}`), { type: "service_credit", kind: "service", jobId: id, gross: j.paid.totalMinor, platformFee: s.commissionMinor, net: s.providerMinor,
        balanceDelta: s.providerMinor, currency: j.currency, status: "CREDITED", at: FieldValue.serverTimestamp() });
    }
    if (s.refundMinor > 0) writeLedger(tx, { kind: "service", orderId: id, type: "REFUNDED", leg: "refund", amountNgwee: s.refundMinor, party: "payer", partyUid: j.customerUid, by, note });
    postJournal(tx, { key: `sst_${id}`, category: "service_settlement", currency: j.currency, ref: id, lines: [{ account: "liability:escrow:services", debitMinor: j.paid.totalMinor + j.paid.bookingFeeMinor },
      { account: "revenue:service_commission", creditMinor: s.commissionMinor }, { account: "revenue:booking_fee", creditMinor: s.bookingFeeMinor },
      { account: `liability:wallet:${j.providerUid}`, creditMinor: s.providerMinor }, { account: "liability:refunds_payable", creditMinor: s.refundMinor }] });
    move(tx, ref, j, "SETTLED", by, { settlement: { ...s, atMs: now(), note }, deadlineMs: null });
    return { j, s };
  });
  if (!out) return null;
  if (out.s.refundMinor > 0) await disburse(`SELO-REF-SVC-${id}`, "service_refund", out.j.customerUid, out.s.refundMinor, out.j.payment?.msisdn ?? out.j.customerPhone, undefined, { currency: out.j.currency, jobId: id });
  await notify(out.j.providerUid, "Job settled", `${money(out.s.providerMinor, out.j.currency)} added to your Selo Ledger balance.`, "SERVICES", link(id)).catch(() => undefined);
  await notify(out.j.customerUid, "Job complete", out.s.refundMinor > 0 ? `${money(out.s.refundMinor, out.j.currency)} refunded to your wallet.` : "Thanks for using SeloNaChipa services.", "SERVICES", link(id)).catch(() => undefined);
  return out.s;
}

export const svc_confirm = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const { j } = await jobFor(uid, id);
  if (j.customerUid !== uid) throw new HttpsError("permission-denied", "Only the customer confirms.");
  if (j.state !== "COMPLETED_BY_PROVIDER") throw new HttpsError("failed-precondition", "There's nothing to confirm.");
  const s = await settleJob(id, 0, uid, "Confirmed by the customer");
  const rating = Math.round(Number(req.data?.rating));
  if (s && rating >= 1 && rating <= 5) await S.provider(j.providerUid).set({ rating: { sum: FieldValue.increment(rating), count: FieldValue.increment(1) } }, { merge: true });
  return { state: "SETTLED", settlement: s };
});

export const svc_dispute = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const reason = text(req.data?.reason, 1000);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Explain what's wrong (at least 10 characters).");
  const out = await db.runTransaction(async (tx) => {
    const { ref, j, isProvider } = await jobFor(uid, id, tx);
    move(tx, ref, j, "DISPUTED", uid, { dispute: { by: isProvider ? "provider" : "customer", reason, atMs: now(), stateBefore: j.state }, deadlineMs: null });
    return { j, isProvider };
  });
  await notify(out.isProvider ? out.j.customerUid : out.j.providerUid, "Job under review", "SeloNaChipa is reviewing this job. The money stays held.", "SERVICES", link(id)).catch(() => undefined);
  return { state: "DISPUTED" };
});

/** Cancel before work starts: unpaid → closed; paid → full refund. */
export const svc_cancel = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const reason = text(req.data?.reason ?? "Cancelled", 200);
  const out = await db.runTransaction(async (tx) => {
    const { ref, j, isProvider } = await jobFor(uid, id, tx);
    if (j.state === "PAID") {
      const g = await tx.get(S.guard(id)); if (g.exists) throw new HttpsError("failed-precondition", "Already settled.");
      tx.create(S.guard(id), { kind: "service_cancel", jobId: id, refundMinor: j.paid.totalMinor + j.paid.bookingFeeMinor, by: uid, atMs: now() });
      writeLedger(tx, { kind: "service", orderId: id, type: "REFUNDED", leg: "refund", amountNgwee: j.paid.totalMinor + j.paid.bookingFeeMinor, party: "payer", partyUid: j.customerUid, by: uid, note: reason });
      postJournal(tx, { key: `scx_${id}`, category: "service_cancellation", currency: j.currency, ref: id, lines: [{ account: "liability:escrow:services", debitMinor: j.paid.totalMinor + j.paid.bookingFeeMinor },
        { account: "liability:refunds_payable", creditMinor: j.paid.totalMinor + j.paid.bookingFeeMinor }] });
      move(tx, ref, j, "CANCELLED", uid, { cancel: { by: isProvider ? "provider" : "customer", reason, atMs: now(), refundMinor: j.paid.totalMinor + j.paid.bookingFeeMinor } });
      return { j, refund: j.paid.totalMinor + j.paid.bookingFeeMinor, isProvider };
    }
    if (!["REQUESTED", "OPEN_ROADSIDE", "QUOTED", "AWAITING_PAYMENT"].includes(j.state)) throw new HttpsError("failed-precondition", "Work has started. Report a problem instead.");
    if (j.payment?.status === "PENDING" && now() - (j.payment.startedAtMs ?? 0) < 10 * 60_000) throw new HttpsError("failed-precondition", "A payment is in progress. Try again in a few minutes.");
    move(tx, ref, j, "CANCELLED", uid, { cancel: { by: isProvider ? "provider" : "customer", reason, atMs: now() } });
    return { j, refund: 0, isProvider };
  });
  if (out.refund > 0) await disburse(`SELO-REF-SVC-${id}`, "service_refund", out.j.customerUid, out.refund, out.j.payment?.msisdn ?? out.j.customerPhone, undefined, { currency: out.j.currency, jobId: id });
  const other = out.isProvider ? out.j.customerUid : out.j.providerUid;
  if (other) await notify(other, "Service job cancelled", out.refund > 0 ? `${money(out.refund, out.j.currency)} refunded to the customer.` : reason, "SERVICES", link(id)).catch(() => undefined);
  return { state: "CANCELLED", refundMinor: out.refund };
});

export const svc_jobs = onCall(async (req) => {
  const { uid } = requireUser(req);
  const as = req.data?.as === "provider" ? "provider" : "customer";
  const [a, b] = await Promise.all([S.jobs().where(as === "provider" ? "providerUid" : "customerUid", "==", uid).orderBy("createdAtMs", "desc").limit(100).get(),
    as === "provider" ? S.jobs().where("offeredTo", "array-contains", uid).where("state", "==", "OPEN_ROADSIDE").limit(20).get() : Promise.resolve(null)]);
  const view = (d: FirebaseFirestore.QueryDocumentSnapshot) => { const j = d.data(); return { id: d.id, state: j.state, label: JOB_LABEL[j.state as JobState], category: j.category, mode: j.mode,
    providerName: j.providerName ?? null, customerName: as === "provider" ? j.customerName : undefined, vehicle: j.vehicle, createdAtMs: j.createdAtMs,
    amountMinor: j.quote?.payableMinor ?? null, currency: j.currency, km: as === "provider" ? (j.offers ?? []).find((o: any) => o.uid === uid)?.km ?? null : undefined }; };
  return { jobs: [...(b?.docs ?? []).map(view), ...a.docs.map(view)] };
});

export const svc_job = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "job");
  const s = await S.job(id).get(); const j = s.data();
  const offered = (j?.offeredTo ?? []).includes(uid) && j?.state === "OPEN_ROADSIDE";
  if (!j || (j.customerUid !== uid && j.providerUid !== uid && !offered)) throw new HttpsError("not-found", "Job not found.");
  const isProvider = j.providerUid === uid || offered;
  const card = j.state === "OPEN_ROADSIDE" ? [] : (await s.ref.collection("card").orderBy("atMs").limit(100).get()).docs.map((d) => d.data());
  const { getStorage } = await import("firebase-admin/storage");
  const sign = async (p: string) => (await getStorage().bucket().file(p).getSignedUrl({ action: "read", expires: now() + 10 * 60_000 }).catch(() => [null]))[0];
  const quote = j.quote ? { ...j.quote } : null;
  if (quote && !isProvider) { delete quote.commissionPreviewMinor; delete quote.providerNetPreviewMinor; delete quote.commissionTerms; }
  return { job: { id, state: j.state, label: JOB_LABEL[j.state as JobState], category: j.category, mode: j.mode, currency: j.currency, vehicle: j.vehicle, description: j.description,
    location: isProvider || j.customerUid === uid ? j.location : null, preferredAtMs: j.preferredAtMs, providerUid: j.providerUid, providerName: j.providerName ?? null,
    providerPhone: ["PAID", "IN_PROGRESS", "AWAITING_APPROVAL", "COMPLETED_BY_PROVIDER"].includes(j.state) || isProvider ? j.providerPhone ?? null : null,
    customerName: j.customerName, customerPhone: isProvider && j.state !== "OPEN_ROADSIDE" ? j.customerPhone : null, quote, quoteVersion: j.quoteVersion, extra: j.extra ?? null,
    amountDueMinor: j.amountDueMinor ?? 0, paid: { totalMinor: j.paid?.totalMinor ?? 0 }, deadlineMs: j.deadlineMs ?? null, summary: j.summary ?? null, settlement: j.settlement ?? null,
    dispute: j.dispute ?? null, cancel: j.cancel ?? null, timeline: j.timeline ?? [], photoUrls: await Promise.all((j.photos ?? []).map(sign)), isProvider, offered },
    card: await Promise.all(card.map(async (c: any) => ({ ...c, photoUrls: await Promise.all((c.photos ?? []).map(sign)), photos: undefined }))) };
});

/* ------------------------------------------------------------------ scheduled */

export async function svcTick(nowMs = now()) {
  let n = 0;
  for (const state of ["REQUESTED", "OPEN_ROADSIDE", "QUOTED", "AWAITING_PAYMENT"] as const) {
    const s = await S.jobs().where("state", "==", state).where("deadlineMs", "<", nowMs).limit(200).get();
    for (const d of s.docs) {
      const ok = await db.runTransaction(async (tx) => { const j = (await tx.get(d.ref)).data(); if (!j || j.state !== state || !(j.deadlineMs < nowMs)) return null;
        if (j.payment?.status === "PENDING" && nowMs - (j.payment.startedAtMs ?? 0) < 15 * 60_000) return null;
        move(tx, d.ref, j, "CANCELLED", "system", { cancel: { by: "system", reason: state === "OPEN_ROADSIDE" ? "No roadside provider accepted in time" : "Expired", atMs: nowMs }, deadlineMs: null }); return j; }).catch(() => null);
      if (!ok) continue; n++;
      await notify(ok.customerUid, "Service request closed", state === "OPEN_ROADSIDE" ? "No roadside provider accepted in time. Try again or call emergency services if you're in danger." : "The request expired. Nothing was charged.", "SERVICES", link(d.id)).catch(() => undefined);
    }
  }
  const done = await S.jobs().where("state", "==", "COMPLETED_BY_PROVIDER").where("deadlineMs", "<", nowMs).limit(100).get();
  for (const d of done.docs) { await settleJob(d.id, 0, "system", "Accepted automatically after the review window").catch((e) => logger.error("svc auto-settle", { id: d.id, e: String(e) })); n++; }
  return n;
}
export const scheduled_svc = onSchedule({ schedule: "every 10 minutes", timeoutSeconds: 300, secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => { await svcTick(); });

/* ------------------------------------------------------------------ admin */

export const admin_svc_config = onCall(async (req) => { requireAdmin(req, "operations", "finance", "analyst");
  return { config: await cfg(), categories: SERVICE_CATEGORIES.map(([id, name]) => ({ id, name })) };
});
export const admin_svc_configSave = onCall(async (req) => {
  const a = requireAdmin(req);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change service settings.");
  const before = await cfg(); const d = req.data ?? {};
  const merged: Record<string, unknown> = { ...before, countries: { ...before.countries, ...(d.countries ?? {}) }, payments: { ...before.payments, ...(d.payments ?? {}) } };
  for (const k of ["respondHours", "roadsideMinutes", "roadsideKm", "acceptHours", "payHours"]) if (d[k] != null) merged[k] = Number(d[k]);
  if (Array.isArray(d.hidden)) merged.hidden = d.hidden.map(String).filter((x: string) => CATEGORY_IDS.includes(x));
  await S.config().set({ ...merged, updatedAtMs: now(), updatedBy: a.uid }, { merge: true });
  await audit(a, "svc.config", "svcConfig/main", before, merged, req.rawRequest?.ip);
  return { config: await cfg() };
});
export const admin_svc_providers = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations", "support", "analyst");
  let q: FirebaseFirestore.Query = S.providers(); if (req.data?.status) q = q.where("status", "==", String(req.data.status));
  const s = await q.limit(300).get();
  const { getStorage } = await import("firebase-admin/storage");
  const withDocs = req.data?.uid ? s.docs.filter((d) => d.id === req.data.uid) : [];
  const docLinks: Record<string, string | null> = {};
  for (const d of withDocs) for (const [k, p] of Object.entries(d.get("docs") ?? {})) docLinks[k] = (await getStorage().bucket().file(String(p)).getSignedUrl({ action: "read", expires: now() + 10 * 60_000 }).catch(() => [null]))[0];
  return { providers: s.docs.map((d) => ({ uid: d.id, name: d.get("businessName"), town: d.get("town"), countryCode: d.get("countryCode"), categories: d.get("categories"), roadside: d.get("roadside") === true,
    mobile: d.get("mobile") === true, status: d.get("status"), docs: Object.keys(d.get("docs") ?? {}), evQualified: d.get("evQualified") === true, sub: d.get("sub") ?? null })), docLinks };
});
export const admin_svc_providerDecide = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = idOf(req.data?.uid, "provider");
  const to = String(req.data?.status ?? "");
  if (!["VERIFIED", "REJECTED", "SUSPENDED"].includes(to)) throw new HttpsError("invalid-argument", "Verify, reject or suspend.");
  const note = text(req.data?.note ?? "", 300);
  if (to !== "VERIFIED" && !note) throw new HttpsError("invalid-argument", "Give a reason the provider can act on.");
  const ref = S.provider(uid); const p = (await ref.get()).data(); if (!p) throw new HttpsError("not-found", "Provider not found.");
  const ev = req.data?.evQualified === true && !!p.docs?.hvQualification;
  await ref.update({ status: to, reviewNote: note || null, reviewedBy: a.uid, reviewedAtMs: now(), ...(to === "VERIFIED" ? { evQualified: ev } : {}) });
  await audit(a, "svc.provider.decide", ref.path, { status: p.status }, { status: to, note, evQualified: ev }, req.rawRequest?.ip);
  await notify(uid, to === "VERIFIED" ? "You're a verified service provider" : `Service provider: ${to.toLowerCase()}`, to === "VERIFIED" ? "Customers can now book you." : note, "SERVICES", "selo://services/provider").catch(() => undefined);
  return { status: to };
});
export const admin_svc_jobs = onCall(async (req) => {
  requireAdmin(req, "operations", "support", "finance", "analyst");
  let q: FirebaseFirestore.Query = S.jobs(); if (req.data?.state) q = q.where("state", "==", String(req.data.state));
  const s = await q.orderBy("createdAtMs", "desc").limit(200).get();
  return { jobs: s.docs.map((d) => ({ id: d.id, ...d.data(), photos: undefined })) };
});
export const admin_svc_disputeDecide = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "operations", "finance");
  const id = idOf(req.data?.id, "job");
  const note = text(req.data?.note, 500);
  if (note.length < 10) throw new HttpsError("invalid-argument", "Explain the decision (both sides see it).");
  const j = (await S.job(id).get()).data();
  if (!j || j.state !== "DISPUTED") throw new HttpsError("failed-precondition", "This job isn't in dispute.");
  const refund = Math.round(Number(req.data?.refundMinor ?? 0));
  if (!Number.isFinite(refund) || refund < 0 || refund > (j.paid?.totalMinor ?? 0)) throw new HttpsError("invalid-argument", "The refund must be between zero and what was paid for the work.");
  const s = await settleJob(id, refund, a.uid, `Dispute decided: ${note}`);
  await audit(a, "svc.dispute.decide", `svcJobs/${id}`, j.dispute, { refund, note }, req.rawRequest?.ip);
  return { settlement: s };
});
