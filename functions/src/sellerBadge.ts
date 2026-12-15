/**
 * Blue tick — the paid Verified Seller badge for every marketplace seller.
 *
 *   1. The seller fills in enhanced KYC: entity, legal name, ID number, address, directors (businesses), copies of IDs,
 *      proof of address, business licence or certification (or "not applicable").
 *   2. They pay the annual fee set per country by a Super Admin (mobile money, `SELO-VBG-…`). The fee is non-refundable.
 *   3. Compliance vets it within 1–7 days: approve (tick on for `validityDays`), ask for more information (resubmit free
 *      in the same paid cycle) or reject (fee kept; a new application needs a new fee).
 *   4. The tick shows only while `users/{uid}.blueTick.untilMs` is in the future. Reminders 30/7/1 days before expiry;
 *      renewal opens 30 days before and extends from the current expiry.
 *
 * Until a country's programme is opened (with a fee), sellers there keep the old NRC/TPIN tick (kycStatus VERIFIED).
 * Opening it switches every seller in that country to the paid tick only.
 *
 * Firestore: sellerBadges/{uid} (application, server-only), sellerBadges/{uid}/private/kyc (ID numbers),
 * sellerBadgePayments/{key} (payment reference → seller and cycle), config/sellerBadge (fees per country).
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "./activity";
import { LIPILA_API_KEY, SMS_SECRETS, db } from "./config";
import { operatorLabel } from "./domain";
import { lipila } from "./lipila";
import { audit, notify, requireAdmin, requireUser } from "./util";
import { formatMoney } from "./country/commerce";
import * as B from "./sellerBadge-rules";

const PAY = { secrets: [...SMS_SECRETS, LIPILA_API_KEY] };
const now = () => Date.now();
const app = (uid: string) => db.doc(`sellerBadges/${uid}`);
const priv = (uid: string) => db.doc(`sellerBadges/${uid}/private/kyc`);
const payDoc = (key: string) => db.doc(`sellerBadgePayments/${key}`);
const CFG = () => db.doc("config/sellerBadge");
const ip = (r: { rawRequest?: { ip?: string } }) => r.rawRequest?.ip;
const money = (minor: number, currency: string) => formatMoney(Math.round(minor), currency);
const DOC_KEYS = ["idFront", "idBack", "selfie", "proofOfAddress", "businessLicence", "certificate", "registration"] as const;

let cfgCache: { at: number; v: Record<string, any> } | null = null;
export const _clearBadgeCache = () => { cfgCache = null; };
export async function badgeConfig(fresh = false): Promise<Record<string, any>> {
  if (!fresh && cfgCache && now() - cfgCache.at < 60_000) return cfgCache.v;
  const v = (await CFG().get()).data() ?? {};
  cfgCache = { at: now(), v };
  return v;
}
export async function programmeOpen(cc: string | null | undefined) { return B.countryBadge(await badgeConfig(), String(cc ?? "ZM")).open; }

/** Whether a seller shows the blue tick now (listings, shop page, feed). */
export async function sellerTick(u: Record<string, any> | undefined): Promise<boolean> {
  if (!u) return false;
  return B.tickOn(u, await programmeOpen(u.countryCode), now());
}

async function currencyOf(cc: string) {
  if (cc === "ZM") return "ZMW";
  const ctx = await (await import("./country/local")).localContext(cc);
  return ctx?.currency ?? "ZMW";
}

/**
 * Keep the denormalised tick in step: on the user's own listings (sellerVerified) and on listings they posted as an
 * agent for other sellers (agentVerified). Agents get the same blue tick as sellers.
 */
export async function syncListings(uid: string, on: boolean) {
  let n = 0;
  for (const [by, field] of [["sellerUid", "sellerVerified"], ["agentUid", "agentVerified"]] as const) {
    for (;;) {
      const q = await db.collection("listings").where(by, "==", uid).where(field, "==", !on).limit(400).get();
      if (q.empty) break;
      const b = db.batch();
      q.docs.forEach((d) => b.update(d.ref, { [field]: on }));
      await b.commit();
      n += q.size;
      if (q.size < 400) break;
    }
  }
  return n;
}

function view(a: Record<string, any> | undefined, u: Record<string, any>, c: B.BadgeCountry, currency: string) {
  const t = B.tickState(u.blueTick?.untilMs, now());
  const edit = B.canEdit(a?.status, u.blueTick?.untilMs, now());
  const application = a ? {
    status: a.status, statusLabel: B.STATUS_LABEL[a.status as B.BadgeStatus] ?? a.status, cycle: a.cycle ?? 1, entity: a.entity ?? null, legalName: a.legalName ?? "",
    tradingName: a.tradingName ?? "", idType: a.idType ?? "NRC", idNumberMasked: a.idLast4 ? `•••• ${a.idLast4}` : null, dateOfBirth: a.dateOfBirth ?? "", tpin: a.tpin ?? "",
    registrationNumber: a.registrationNumber ?? "", physicalAddress: a.physicalAddress ?? "", town: a.town ?? "", email: a.email ?? "",
    directors: (a.directors ?? []).map((d: B.Director) => ({ name: d.name, hasId: !!d.idDoc })), licenceNotApplicable: a.licenceNotApplicable === true, licenceType: a.licenceType ?? "",
    docs: Object.fromEntries(DOC_KEYS.map((k) => [k, !!a.docs?.[k]])), reason: a.reason ?? null, paid: a.paidCycle === (a.cycle ?? 1),
    paymentFailure: a.paymentFailure ?? null, reviewDueByMs: a.reviewDueByMs ?? null, submittedAtMs: a.submittedAtMs ?? null,
    missing: B.missingItems({ ...a, idNumber: a.idLast4 ? "set" : "" }),
  } : null;
  return {
    open: c.open, feeMinor: c.feeMinor, feeText: c.feeMinor ? money(c.feeMinor, currency) : null, currency, validityDays: c.validityDays,
    reviewText: `${c.reviewDaysMin} to ${c.reviewDaysMax} days`, nonRefundable: B.NON_REFUNDABLE_NOTE,
    tick: { ...t, on: B.tickOn(u, c.open, now()), legacy: !c.open && u.kycStatus === "VERIFIED" && t.state !== "ACTIVE" && t.state !== "EXPIRING" },
    canEdit: edit.ok, whyNot: edit.why ?? null, application,
    benefits: u.role === "AGENT"
      ? ["Blue tick next to your name on every listing you post for sellers", "Your listings rank higher in the feed and search", "Buyers and sellers see you've been vetted by SeloNaChipa"]
      : ["Blue tick next to your name in the feed, search and your shop", "Your listings rank higher in the feed and search", "Buyers see you've been vetted by SeloNaChipa"],
  };
}

async function sellerOf(uid: string) {
  const u = (await db.doc(`users/${uid}`).get()).data();
  if (!u || !["SELLER", "AGENT"].includes(u.role)) throw new HttpsError("permission-denied", "The blue tick is for sellers and agents.");
  return u;
}

/** My blue tick: the fee, my application and the tick state. */
export const badge_get = onCall(async (req) => {
  const { uid } = requireUser(req);
  const u = await sellerOf(uid);
  const cc = String(u.countryCode ?? "ZM");
  const [a, cfg, currency] = await Promise.all([app(uid).get(), badgeConfig(true), currencyOf(cc)]);
  return view(a.data(), u, B.countryBadge(cfg, cc), currency);
});

const text = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);
const ownsKyc = (uid: string, p: unknown) => typeof p === "string" && /^[\w\-./]+$/.test(p) && p.replace(/^\//, "").startsWith(`kyc/${uid}/`) && !p.includes("..");

/** Save the application (draft). Documents must be the seller's own uploads under kyc/{uid}/. */
export const badge_save = onCall(async (req) => {
  const { uid } = requireUser(req);
  const u = await sellerOf(uid);
  const d = req.data ?? {};
  const snap = await app(uid).get();
  const cur = snap.data();
  const edit = B.canEdit(cur?.status, u.blueTick?.untilMs, now());
  if (!edit.ok) throw new HttpsError("failed-precondition", edit.why!);
  const upd: Record<string, unknown> = { uid, countryCode: String(u.countryCode ?? "ZM"), updatedAtMs: now() };
  const startNewCycle = !cur || ["REJECTED", "REVOKED", "APPROVED"].includes(cur.status);
  if (startNewCycle) { upd.status = "DRAFT"; upd.cycle = Number(cur?.cycle ?? 0) + 1; upd.reason = null; upd.createdAtMs = cur?.createdAtMs ?? now(); }
  if (d.entity === "INDIVIDUAL" || d.entity === "BUSINESS") upd.entity = d.entity;
  for (const k of ["legalName", "tradingName", "registrationNumber", "physicalAddress", "town", "licenceType", "tpin", "dateOfBirth"] as const) { const v = text(d[k], k === "physicalAddress" ? 300 : 120); if (v !== undefined) upd[k] = v; }
  if (typeof d.email === "string") { const e = d.email.trim().slice(0, 120); if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new HttpsError("invalid-argument", "Enter a valid email address."); upd.email = e; }
  if (["NRC", "PASSPORT", "DRIVING_LICENCE", "NATIONAL_ID"].includes(d.idType)) upd.idType = d.idType;
  if (typeof d.licenceNotApplicable === "boolean") upd.licenceNotApplicable = d.licenceNotApplicable;
  if (d.docs && typeof d.docs === "object") {
    const docs: Record<string, string> = {};
    for (const k of DOC_KEYS) if (d.docs[k] != null) {
      if (!ownsKyc(uid, d.docs[k])) throw new HttpsError("invalid-argument", "Upload the document again.");
      docs[k] = String(d.docs[k]).replace(/^\//, "");
    }
    if (Object.keys(docs).length) upd.docs = docs; // set(merge) deep-merges maps, keeping documents uploaded earlier
  }
  if (Array.isArray(d.directors)) {
    if (d.directors.length > 10) throw new HttpsError("invalid-argument", "Add up to 10 directors.");
    const prev: B.Director[] = cur?.directors ?? [];
    upd.directors = d.directors.map((x: any, i: number) => {
      const name = text(x?.name, 100) ?? "";
      if (x?.idDoc != null && !ownsKyc(uid, x.idDoc)) throw new HttpsError("invalid-argument", "Upload the director's ID again.");
      const idDoc = x?.idDoc ? String(x.idDoc).replace(/^\//, "") : prev.find((p) => p.name === name)?.idDoc ?? prev[i]?.idDoc ?? null;
      return { name, idDoc };
    }).filter((x: B.Director) => x.name.length >= 2);
  }
  const idNumber = text(d.idNumber, 40);
  if (idNumber) {
    const clean = idNumber.toUpperCase().replace(/[^A-Z0-9/]/g, "");
    if (clean.length < 5) throw new HttpsError("invalid-argument", "Enter your full ID number.");
    upd.idLast4 = clean.replace(/\//g, "").slice(-4);
    upd.idHash = createHash("sha256").update(`${upd.countryCode}|${clean.replace(/\//g, "")}`).digest("hex").slice(0, 32);
  }
  if (startNewCycle && cur) { upd.paidCycle = cur.paidCycle ?? null; upd.paymentFailure = null; upd.reviewDueByMs = null; upd.submittedAtMs = null; }
  await app(uid).set(upd, { merge: true });
  if (idNumber) await priv(uid).set({ idNumber: idNumber.toUpperCase(), updatedAtMs: now() }, { merge: true });
  if (Array.isArray(d.directors)) {
    const ids = d.directors.map((x: any) => ({ name: text(x?.name, 100) ?? "", idNumber: text(x?.idNumber, 40) ?? null })).filter((x: any) => x.name.length >= 2);
    await priv(uid).set({ directors: ids }, { merge: true });
  }
  const a = (await app(uid).get()).data()!;
  return { ok: true, status: a.status, missing: B.missingItems({ ...a, idNumber: a.idLast4 ? "set" : "" }) };
});

/**
 * Submit: in the same paid cycle (after "more information needed") it goes straight back to vetting; otherwise it starts
 * the non-refundable fee payment. The seller must confirm they understand the fee is non-refundable.
 */
export const badge_submit = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const u = await sellerOf(uid);
  const cc = String(u.countryCode ?? "ZM");
  const c = B.countryBadge(await badgeConfig(true), cc);
  if (!c.open) throw new HttpsError("failed-precondition", "The blue tick isn't open in your country yet.");
  if (u.accountStatus !== "ACTIVE") throw new HttpsError("failed-precondition", "Your seller account must be approved first.");
  const snap = await app(uid).get();
  const a = snap.data();
  if (!a) throw new HttpsError("failed-precondition", "Fill in the application first.");
  // A prompt still open is answered with the same prompt (no second charge); after 10 minutes a new one may be sent.
  const pendingOpen = a.status === "PAYMENT_PENDING" && now() - Number(a.updatedAtMs ?? 0) < 10 * 60_000;
  if (pendingOpen) return { status: "PAYMENT_PENDING", message: "Approve the payment prompt on your phone." };
  const edit = a.status === "PAYMENT_PENDING" ? { ok: true } : B.canEdit(a.status, u.blueTick?.untilMs, now());
  if (!edit.ok) throw new HttpsError("failed-precondition", (edit as { why?: string }).why!);
  if (a.status === "APPROVED" || a.status === "REJECTED" || a.status === "REVOKED") throw new HttpsError("failed-precondition", "Save your application again to start a new one.");
  const missing = B.missingItems({ ...a, idNumber: a.idLast4 ? "set" : "" });
  if (missing.length) throw new HttpsError("failed-precondition", `Still needed: ${missing.join(", ")}.`);
  const cycle = Number(a.cycle ?? 1);
  // Duplicate checks for compliance (they never decide on their own).
  const checks: string[] = [];
  if (a.idHash) { const q = await db.collection("sellerBadges").where("idHash", "==", a.idHash).limit(5).get(); const o = q.docs.filter((d) => d.id !== uid); if (o.length) checks.push(`ID number matches ${o.length} other seller application(s)`); }

  if (a.paidCycle === cycle) { // resubmission after "more information needed": no new fee
    await app(uid).update({ status: "IN_REVIEW", submittedAtMs: now(), reviewDueByMs: B.reviewDueBy(now(), c), checks, reason: null,
      history: FieldValue.arrayUnion({ status: "IN_REVIEW", atMs: now(), by: uid, note: "resubmitted" }) });
    return { status: "IN_REVIEW", message: `Resubmitted. Vetting takes ${c.reviewDaysMin} to ${c.reviewDaysMax} days.` };
  }
  if (req.data?.acceptNonRefundable !== true) throw new HttpsError("failed-precondition", `Confirm that you understand: ${B.NON_REFUNDABLE_NOTE}`);
  const { msisdnIn } = await import("./country/local");
  const msisdn = await msisdnIn(req.data?.msisdn ?? u.msisdn, cc);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter a valid mobile money number.");
  const currency = await currencyOf(cc);
  const key = `B${createHash("sha1").update(`${uid}|${cycle}`).digest("hex").slice(0, 12).toUpperCase()}`;
  const res = await db.runTransaction(async (tx) => {
    const [as, ps] = await Promise.all([tx.get(app(uid)), tx.get(payDoc(key))]);
    const x = as.data()!, p = ps.data();
    if (x.paidCycle === cycle) return { state: "PAID" as const };
    if (x.status === "PAYMENT_PENDING" && p?.pendingRef && now() - Number(p.updatedAtMs ?? 0) < 10 * 60_000) return { state: "PENDING" as const, ref: p.pendingRef as string };
    const attempt = Number(p?.attempts ?? 0) + 1;
    if (attempt > 20) throw new HttpsError("resource-exhausted", "Too many payment attempts. Contact support.");
    const ref = `SELO-VBG-${key}-${attempt}`;
    tx.set(payDoc(key), { uid, cycle, feeMinor: c.feeMinor, currency, countryCode: cc, msisdn, attempts: attempt, pendingRef: ref, status: "PENDING",
      refs: FieldValue.arrayUnion(ref), createdAtMs: p?.createdAtMs ?? now(), updatedAtMs: now() }, { merge: true });
    tx.update(app(uid), { status: "PAYMENT_PENDING", payKey: key, paymentFailure: null, checks, acceptedNonRefundableAtMs: now(), feeMinor: c.feeMinor, currency, updatedAtMs: now() });
    return { state: "START" as const, ref };
  });
  if (res.state === "PAID") return { status: "IN_REVIEW", message: "Already paid." };
  if (res.state === "PENDING") return { status: "PAYMENT_PENDING", message: `Approve ${money(c.feeMinor, currency)} on your phone.` };
  const r = await lipila.collect(res.ref, c.feeMinor, msisdn, "SeloNaChipa blue tick (annual, non-refundable)", currency).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    await payDoc(key).update({ status: "FAILED", pendingRef: null, updatedAtMs: now() });
    await app(uid).update({ status: "PAYMENT_FAILED", paymentFailure: "The payment couldn't start.", updatedAtMs: now() });
    throw new HttpsError("unavailable", `${operatorLabel(msisdn)} couldn't start the payment. Nothing was charged.`);
  }
  return { status: "PAYMENT_PENDING", message: `Approve ${money(c.feeMinor, currency)} on ${msisdn}. Vetting starts once it's paid.` };
});

/** Provider callback for SELO-VBG-… (verified webhook → processLipilaEvent). Applies a payment exactly once. */
export async function onBadgePayment(reference: string, ok: boolean, status: string, message?: string) {
  const m = /^SELO-VBG-(B[A-F0-9]{12})-(\d{1,3})$/.exec(reference);
  if (!m) { logger.warn("blue tick: unknown reference", { reference }); return; }
  const key = m[1];
  const out = await db.runTransaction(async (tx) => {
    const ps = await tx.get(payDoc(key));
    const p = ps.data();
    if (!p) return null;
    const as = await tx.get(app(p.uid));
    const a = as.data();
    if (!ok) {
      if (p.status === "PENDING" && p.pendingRef === reference) {
        tx.update(ps.ref, { status: "FAILED", pendingRef: null, updatedAtMs: now() });
        if (a?.status === "PAYMENT_PENDING" && Number(a.cycle) === p.cycle) tx.update(as.ref, { status: "PAYMENT_FAILED", paymentFailure: String(message || status || "Declined").slice(0, 120), updatedAtMs: now() });
        return { kind: "failed" as const, p };
      }
      return null;
    }
    if (p.status === "PAID") return p.paidRef === reference ? null : { kind: "duplicate" as const, p };
    const cfg = B.countryBadge(await badgeConfig(true), p.countryCode);
    tx.update(ps.ref, { status: "PAID", paidRef: reference, pendingRef: null, paidAtMs: now(), providerStatus: String(status).slice(0, 40), updatedAtMs: now() });
    tx.set(db.doc(`platformRevenue/rev_bluetick_${key}`), { source: "blue_tick_fee", kind: "blue_tick_fee", sellerUid: p.uid, cycle: p.cycle, countryCode: p.countryCode,
      currency: p.currency, amountNgwee: p.feeMinor, refundable: false, reference, at: FieldValue.serverTimestamp() });
    if (a && Number(a.cycle) === p.cycle) tx.update(as.ref, { status: "IN_REVIEW", paidCycle: p.cycle, paidAtMs: now(), submittedAtMs: now(), reviewDueByMs: B.reviewDueBy(now(), cfg),
      paymentFailure: null, updatedAtMs: now(), history: FieldValue.arrayUnion({ status: "IN_REVIEW", atMs: now(), by: "payment", note: reference }) });
    return { kind: "paid" as const, p, cfg };
  });
  if (!out) return;
  const p = out.p;
  if (out.kind === "failed") {
    await notify(p.uid, "Blue tick payment didn't go through", "Nothing was charged. Open Blue tick to try again.", "BLUE_TICK", "selo://seller/bluetick").catch(() => undefined);
    return;
  }
  if (out.kind === "duplicate") { // a second approval for an already-paid fee is returned (never charged twice)
    const { disburse } = await import("./escrow");
    await disburse(`SELO-RFD-${reference}`.slice(0, 60), "duplicate_refund", p.uid, p.feeMinor, p.msisdn, undefined, { currency: p.currency, blueTickKey: key });
    return;
  }
  await (await import("./payments/receipts")).issueReceipt({ reference, kind: "blue_tick_fee", refId: key, payerUid: p.uid, payerName: "", payerMsisdn: p.msisdn ?? "",
    onBehalfOf: { type: "selonachipa", name: "SeloNaChipa", uid: null, via: null },
    lines: [{ label: "Blue tick vetting and annual fee (non-refundable)", amountNgwee: p.feeMinor, onBehalfOf: "SeloNaChipa" }], totalNgwee: p.feeMinor, walletMsisdn: p.msisdn ?? "", currency: p.currency })
    .catch((e) => logger.warn("blue tick receipt", String(e)));
  await notify(p.uid, "Blue tick: payment received", `We're vetting your documents. This takes ${out.cfg.reviewDaysMin} to ${out.cfg.reviewDaysMax} days; your tick switches on once approved.`, "BLUE_TICK", "selo://seller/bluetick").catch(() => undefined);
}

/* ===================================================================== back office */

const REVIEWERS = ["compliance"] as const;

/** Vetting queue (compliance, super admin). */
export const admin_badge_queue = onCall(async (req) => {
  requireAdmin(req, ...REVIEWERS);
  const status = ["IN_REVIEW", "INFO_REQUIRED", "APPROVED", "REJECTED", "PAYMENT_PENDING", "PAYMENT_FAILED", "DRAFT", "REVOKED"].includes(req.data?.status) ? req.data.status : "IN_REVIEW";
  const q = await db.collection("sellerBadges").where("status", "==", status).limit(200).get();
  const users = q.empty ? [] : await db.getAll(...q.docs.map((d) => db.doc(`users/${d.id}`)));
  const byUid = new Map(users.map((s) => [s.id, s.data() ?? {}]));
  const rows = q.docs.map((d) => { const a = d.data(); const u = byUid.get(d.id) ?? {};
    return { uid: d.id, status: a.status, entity: a.entity ?? null, legalName: a.legalName ?? "", tradingName: a.tradingName ?? "", storeName: u.storeName ?? u.fullName ?? "",
      countryCode: a.countryCode ?? "ZM", submittedAtMs: a.submittedAtMs ?? null, reviewDueByMs: a.reviewDueByMs ?? null, overdue: a.status === "IN_REVIEW" && Number(a.reviewDueByMs ?? 0) < now(),
      checks: a.checks ?? [], cycle: a.cycle ?? 1, tickUntilMs: u.blueTick?.untilMs ?? null, reason: a.reason ?? null }; })
    .sort((x, y) => Number(x.reviewDueByMs ?? x.submittedAtMs ?? 0) - Number(y.reviewDueByMs ?? y.submittedAtMs ?? 0));
  return { status, rows };
});

/** One application with short-lived document links. Viewing documents is audited. */
export const admin_badge_get = onCall(async (req) => {
  const a = requireAdmin(req, ...REVIEWERS);
  const uid = String(req.data?.uid ?? "").slice(0, 128);
  const [s, p, u] = await Promise.all([app(uid).get(), priv(uid).get(), db.doc(`users/${uid}`).get()]);
  if (!s.exists) throw new HttpsError("not-found", "Application not found.");
  const x = s.data()!;
  const bucket = getStorage().bucket();
  const sign = async (path?: string | null) => path ? (await bucket.file(path).getSignedUrl({ action: "read", expires: now() + 10 * 60_000 }).catch(() => [null]))[0] : null;
  const docs: Record<string, string | null> = {};
  for (const k of DOC_KEYS) if (x.docs?.[k]) docs[k] = await sign(x.docs[k]);
  const pd = p.data() ?? {};
  const directors = await Promise.all((x.directors ?? []).map(async (d: B.Director) => ({ name: d.name, idNumber: (pd.directors ?? []).find((y: any) => y.name === d.name)?.idNumber ?? null, idDocUrl: await sign(d.idDoc) })));
  await audit(a, "blue_tick_documents_viewed", `sellerBadges/${uid}`, null, { docs: Object.keys(docs) }, ip(req));
  const uu = u.data() ?? {};
  return { application: { uid, ...x, idHash: undefined }, idNumber: pd.idNumber ?? null, directors, documentLinks: docs,
    seller: { name: uu.fullName ?? "", storeName: uu.storeName ?? "", msisdn: uu.msisdn ?? "", kycStatus: uu.kycStatus ?? null, accountStatus: uu.accountStatus ?? null, blueTick: uu.blueTick ?? null } };
});

/** Approve (tick on), ask for more information (resubmit free), or reject (fee kept, non-refundable). */
export const admin_badge_decide = onCall(async (req) => {
  const a = requireAdmin(req, ...REVIEWERS);
  const uid = String(req.data?.uid ?? "").slice(0, 128);
  const decision = String(req.data?.decision ?? "");
  if (!["APPROVE", "REQUEST_INFO", "REJECT"].includes(decision)) throw new HttpsError("invalid-argument", "Choose approve, request information or reject.");
  const reason = typeof req.data?.reason === "string" ? req.data.reason.trim().slice(0, 500) : "";
  if (decision !== "APPROVE" && reason.length < 5) throw new HttpsError("invalid-argument", "Tell the seller why (at least 5 characters).");
  const out = await db.runTransaction(async (tx) => {
    const [as, us] = await Promise.all([tx.get(app(uid)), tx.get(db.doc(`users/${uid}`))]);
    const x = as.data();
    if (!x) throw new HttpsError("not-found", "Application not found.");
    if (x.status !== "IN_REVIEW") throw new HttpsError("failed-precondition", `Only applications being vetted can be decided (this one is ${B.STATUS_LABEL[x.status as B.BadgeStatus] ?? x.status}).`);
    if (x.paidCycle !== x.cycle) throw new HttpsError("failed-precondition", "The fee for this application isn't paid.");
    const cfg = B.countryBadge(await badgeConfig(true), x.countryCode ?? "ZM");
    const hist = { status: decision === "APPROVE" ? "APPROVED" : decision === "REJECT" ? "REJECTED" : "INFO_REQUIRED", atMs: now(), by: a.email || a.uid, note: reason || null };
    if (decision === "APPROVE") {
      const until = B.extendTick(us.get("blueTick.untilMs"), now(), cfg.validityDays);
      tx.update(as.ref, { status: "APPROVED", reason: null, decidedAtMs: now(), decidedBy: a.email || a.uid, history: FieldValue.arrayUnion(hist), updatedAtMs: now() });
      tx.update(us.ref, { blueTick: { untilMs: until, sinceMs: us.get("blueTick.sinceMs") ?? now(), cycle: x.cycle, remindersSent: [] } });
      return { until, x };
    }
    tx.update(as.ref, { status: decision === "REJECT" ? "REJECTED" : "INFO_REQUIRED", reason, decidedAtMs: now(), decidedBy: a.email || a.uid, history: FieldValue.arrayUnion(hist), updatedAtMs: now() });
    return { until: null, x };
  });
  await audit(a, `blue_tick_${decision.toLowerCase()}`, `sellerBadges/${uid}`, { status: "IN_REVIEW" }, { decision, reason: reason || null, untilMs: out.until }, ip(req));
  if (out.until) {
    await syncListings(uid, true);
    await notify(uid, "Your blue tick is on", `You're verified until ${new Date(out.until).toISOString().slice(0, 10)}. Buyers now see the blue tick on your listings and shop.`, "BLUE_TICK", "selo://seller/bluetick").catch(() => undefined);
  } else if (decision === "REQUEST_INFO") {
    await notify(uid, "Blue tick: more information needed", `${reason} Update your application and resubmit; there's no extra fee.`, "BLUE_TICK", "selo://seller/bluetick").catch(() => undefined);
  } else {
    await notify(uid, "Blue tick not approved", `${reason} ${B.NON_REFUNDABLE_NOTE}`, "BLUE_TICK", "selo://seller/bluetick").catch(() => undefined);
  }
  return { ok: true, untilMs: out.until };
});

/** Remove a live tick (fraud, forged documents). The fee is not refunded. */
export const admin_badge_revoke = onCall(async (req) => {
  const a = requireAdmin(req, ...REVIEWERS);
  const uid = String(req.data?.uid ?? "").slice(0, 128);
  const reason = typeof req.data?.reason === "string" ? req.data.reason.trim().slice(0, 500) : "";
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give the reason (at least 5 characters).");
  const u = (await db.doc(`users/${uid}`).get()).data();
  if (!u) throw new HttpsError("not-found", "Seller not found.");
  await db.doc(`users/${uid}`).update({ blueTick: FieldValue.delete() });
  await app(uid).set({ status: "REVOKED", reason, updatedAtMs: now(), history: FieldValue.arrayUnion({ status: "REVOKED", atMs: now(), by: a.email || a.uid, note: reason }) }, { merge: true });
  const open = await programmeOpen(u.countryCode);
  await syncListings(uid, B.tickOn({ ...u, blueTick: null }, open, now()));
  await audit(a, "blue_tick_revoke", `users/${uid}`, { blueTick: u.blueTick ?? null }, { reason }, ip(req));
  await notify(uid, "Blue tick removed", `${reason} Contact support if you think this is a mistake.`, "BLUE_TICK", "selo://seller/bluetick").catch(() => undefined);
  return { ok: true };
});

/**
 * Conversion of verified (blue tick) vs unverified listings, from the listing counters (views, detail taps, add to
 * cart, enquiries, paid orders). Measured, not promised: the back office shows it as observed rates per view.
 */
export const admin_badge_conversion = onCall(async (req) => {
  requireAdmin(req, ...REVIEWERS, "operations", "analyst");
  const cc = typeof req.data?.countryCode === "string" && /^[A-Z]{2}$/.test(req.data.countryCode) ? req.data.countryCode : null;
  let q = db.collection("listings").where("status", "==", "live") as FirebaseFirestore.Query;
  if (cc) q = q.where("countryCode", "==", cc);
  const snap = await q.orderBy("publishedAt", "desc").limit(5000).get();
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
  const rows: B.ConvRow[] = snap.docs.map((d) => {
    const x = d.data(), st = x.stats ?? {};
    return { verified: x.sellerVerified === true || x.agentVerified === true, byAgent: x.postedBy === "AGENT" || !!x.agentUid,
      views: n(st.views), taps: n(st.taps), carts: n(st.carts), enquiries: n(st.enquiries), orders: n(st.orders) };
  });
  const cfg = await import("./config").then((m) => m.loadConfig());
  return { ...B.conversionReport(rows), sample: rows.length, countryCode: cc, verifiedRankBoost: cfg.verifiedRankBoost ?? null,
    note: "Observed rates per view on live listings. Cart and order counters start when this release is deployed." };
});

/** Stamp who-posted-it on older agent listings (agentName, agentVerified, postedBy). Idempotent. */
export const admin_badge_stamp_agents = onCall(async (req) => {
  const a = requireAdmin(req, ...REVIEWERS);
  const snap = await db.collection("listings").where("agentUid", ">", "").limit(2000).get();
  const agents = new Map<string, Record<string, any>>();
  let stamped = 0, b = db.batch(), inBatch = 0;
  for (const d of snap.docs) {
    const uid = String(d.get("agentUid"));
    if (!agents.has(uid)) agents.set(uid, (await db.doc(`users/${uid}`).get()).data() ?? {});
    const u = agents.get(uid)!;
    const want = { postedBy: "AGENT", agentName: String(u.fullName ?? u.storeName ?? "").slice(0, 80), agentVerified: await sellerTick(u) };
    if (d.get("postedBy") === want.postedBy && d.get("agentName") === want.agentName && d.get("agentVerified") === want.agentVerified) continue;
    b.update(d.ref, want); stamped++;
    if (++inBatch === 400) { await b.commit(); b = db.batch(); inBatch = 0; }
  }
  if (inBatch) await b.commit();
  await audit(a, "blue_tick_stamp_agents", "listings", null, { stamped, scanned: snap.size }, ip(req));
  return { ok: true, scanned: snap.size, stamped };
});

/** Fees and switches per country. Super Admin only; opening needs a fee and the typed confirmation "OPEN". */
export const admin_badge_config = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const cc = String(req.data?.countryCode ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) throw new HttpsError("invalid-argument", "Choose a country.");
  if (req.data?.read === true) { const cfg = await badgeConfig(true); return { countries: cfg.countries ?? {}, version: cfg.version ?? 0, current: B.countryBadge(cfg, cc) }; }
  const next: Partial<B.BadgeCountry> = {
    open: req.data?.open === true, feeMinor: Math.round(Number(req.data?.feeMinor)),
    validityDays: req.data?.validityDays != null ? Math.round(Number(req.data.validityDays)) : 365,
    reviewDaysMin: req.data?.reviewDaysMin != null ? Math.round(Number(req.data.reviewDaysMin)) : 1,
    reviewDaysMax: req.data?.reviewDaysMax != null ? Math.round(Number(req.data.reviewDaysMax)) : 7,
  };
  if (!Number.isFinite(next.feeMinor)) next.feeMinor = 0;
  const problems = B.configProblems(next);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const before = await badgeConfig(true);
  const wasOpen = B.countryBadge(before, cc).open;
  if (next.open && !wasOpen && req.data?.confirm !== "OPEN") throw new HttpsError("failed-precondition", "Type OPEN to confirm. Every seller in this country then needs the paid blue tick; the old NRC/TPIN tick stops showing.");
  await CFG().set({ countries: { [cc]: { ...next, updatedAtMs: now(), updatedBy: a.email || a.uid } }, version: FieldValue.increment(1) }, { merge: true });
  _clearBadgeCache();
  await audit(a, "blue_tick_config", `config/sellerBadge#${cc}`, before.countries?.[cc] ?? null, next, ip(req));
  let cleared = 0;
  if (next.open && !wasOpen) cleared = await clearLegacyTicks(cc);
  if (!next.open && wasOpen) await restoreLegacyTicks(cc);
  return { ok: true, legacyTicksCleared: cleared };
});

/** Opening: listings in the country lose the old KYC tick unless their seller has a paid, approved tick. */
export async function clearLegacyTicks(cc: string, max = 5000) {
  let n = 0;
  const seen = new Map<string, boolean>();
  for (const [by, field] of [["sellerUid", "sellerVerified"], ["agentUid", "agentVerified"]] as const) {
    for (;;) {
      const q = await db.collection("listings").where("countryCode", "==", cc).where(field, "==", true).limit(300).get();
      if (q.empty) break;
      const b = db.batch();
      let changed = 0;
      for (const d of q.docs) {
        const s = String(d.get(by) ?? "");
        if (!seen.has(s)) seen.set(s, Number((await db.doc(`users/${s}`).get()).get("blueTick.untilMs") ?? 0) > now());
        if (!seen.get(s)) { b.update(d.ref, { [field]: false }); changed++; }
      }
      if (!changed) break;
      await b.commit();
      n += changed;
      if (n >= max || q.size < 300) break;
    }
  }
  return n;
}
/** Closing again: sellers with the old KYC verification get their tick back on their listings. */
async function restoreLegacyTicks(cc: string) {
  const q = await db.collection("users").where("countryCode", "==", cc).where("kycStatus", "==", "VERIFIED").limit(2000).get().catch(() => null);
  for (const d of q?.docs ?? []) if (["SELLER", "AGENT"].includes(d.get("role"))) await syncListings(d.id, true);
}

/* ===================================================================== daily: expiry, reminders, stale payments */

export async function badgeTick(nowMs = now()) {
  let expired = 0, reminded = 0, stale = 0;
  const live = await db.collection("users").where("blueTick.untilMs", "<=", nowMs + B.RENEW_WINDOW_DAYS * B.DAY).limit(500).get();
  for (const d of live.docs) {
    const t = d.get("blueTick") ?? {};
    if (Number(t.untilMs) <= nowMs) {
      await d.ref.update({ blueTick: FieldValue.delete(), blueTickExpiredAtMs: Number(t.untilMs) });
      await syncListings(d.id, B.tickOn({ ...d.data(), blueTick: null }, await programmeOpen(d.get("countryCode")), nowMs));
      await notify(d.id, "Your blue tick has expired", "Renew it to show the blue tick again. Your documents are saved; you'll only need to update anything that changed.", "BLUE_TICK", "selo://seller/bluetick").catch(() => undefined);
      expired++;
      continue;
    }
    const due = B.reminderDue(Number(t.untilMs), nowMs, t.remindersSent ?? []);
    if (due != null) {
      await d.ref.update({ "blueTick.remindersSent": FieldValue.arrayUnion(due) });
      await notify(d.id, `Blue tick expires in ${due} day${due === 1 ? "" : "s"}`, "Renew now to keep your blue tick without a gap. Renewal adds a full year from your current expiry.", "BLUE_TICK", "selo://seller/bluetick").catch(() => undefined);
      reminded++;
    }
  }
  // A payment prompt nobody answered: let the seller try again (a late approval still lands via the webhook).
  const pend = await db.collection("sellerBadges").where("status", "==", "PAYMENT_PENDING").limit(200).get();
  for (const d of pend.docs) if (nowMs - Number(d.get("updatedAtMs") ?? 0) > 30 * 60_000) {
    await d.ref.update({ status: "PAYMENT_FAILED", paymentFailure: "The payment wasn't approved in time. Nothing was charged.", updatedAtMs: nowMs });
    stale++;
  }
  return { expired, reminded, stale };
}

export const scheduled_sellerBadges = onSchedule({ schedule: "every 6 hours", timeoutSeconds: 540 }, async () => { await badgeTick(); });
