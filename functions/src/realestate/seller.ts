/**
 * Real Estate Seller — Phase 1 and Phase 5: the seller type on the existing account, secure onboarding with the
 * country's document registry, duplicate checks, verification states, the annual SeloNaChipa Verified subscription,
 * and seller charges (boosting a live listing, verified tick) collected with one reference per charge.
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { LIPILA_API_KEY, SMS_SECRETS, db } from "../config";
import { network, operatorLabel } from "../domain";
import { lipila } from "../lipila";
import { notify, requireUser } from "../util";
import {
  SELLER_KINDS, SELLER_KIND_LABEL, SELLER_STATUS_LABEL, countryCfg, boostLine, canBoost, entityOf, listingDays, listingLine, renewUntil, tickLine, verifiedTick, type FeeLine, type Purpose,
} from "./core";
import { R, countryOn, currencyFor, idOf, money, now, publicUrl, reConfig, sellerBadges, text } from "./store";
import { SUBMITTABLE, renewListing, submissionUpdate, submitListing, renewedUntil } from "./publish";

export const PAY = { secrets: [...SMS_SECRETS, LIPILA_API_KEY] };
const ownsKyc = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`kyc/${uid}/`);
const ownsUpload = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`listing-uploads/${uid}/`);
const hashId = (cc: string, v: string) => createHash("sha256").update(`${cc}|${v.toUpperCase().replace(/[^A-Z0-9]/g, "")}`).digest("hex").slice(0, 32);
/** Fee lines that only exist on charges started before listing became free. */
const FEE_KINDS: string[] = ["listing", "renewal"];
const NOT_LIVE = "Only a live listing can be boosted. Nothing was charged.";
async function userOf(uid: string) { return (await db.doc(`users/${uid}`).get()).data() ?? {}; }

const FIELDS = ["displayName", "legalName", "businessName", "registrationNumber", "countryOfIncorporation", "address", "town", "province", "email", "agencyAffiliation",
  "licenceNumber", "representativeName", "directors", "description"] as const;

/** My Real Estate seller profile, the country's document list and my verified-tick state. */
export const re_sellerGet = onCall(async (req) => {
  const { uid } = requireUser(req);
  const [s, u, cfg] = await Promise.all([R.seller(uid).get(), userOf(uid), reConfig()]);
  const x = s.data();
  const cc = String(x?.countryCode ?? u.countryCode ?? "ZM");
  const c = countryCfg(cfg, cc);
  const entity = entityOf(x?.kinds ?? []);
  const required = c.docTypes.filter((d) => d.scope === "SELLER" && (d.entity === "BOTH" || d.entity === entity));
  const tick = x ? verifiedTick(x.status, x.subscription, c.verified.graceDays) : null;
  return {
    seller: x ? { ...x, logoUrl: publicUrl(x.logoPath), statusLabel: SELLER_STATUS_LABEL[x.status as keyof typeof SELLER_STATUS_LABEL] ?? x.status, badges: sellerBadges(x, cfg), tick } : null,
    countryCode: cc, countryOpen: c.enabled, currency: c.enabled ? await currencyFor(cc).catch(() => null) : null,
    kinds: SELLER_KINDS.map((k) => ({ id: k, label: SELLER_KIND_LABEL[k] })), entity,
    documents: required.map((d) => ({ key: d.key, name: d.name, issuer: d.issuer, mandatory: d.mandatory, note: d.note,
      status: x?.docStatus?.[d.key] ?? (x?.docs?.[d.key] ? "IN_REVIEW" : "UPLOAD") })),
    verifiedPrice: { individualMinor: c.verified.individualMinor, corporateMinor: c.verified.corporateMinor, graceDays: c.verified.graceDays },
    role: u.role ?? null, sellerType: u.sellerType ?? null,
    note: "Two separate checks: this verifies you. Each property's title or lease papers are reviewed separately before it can show Property Documents Reviewed.",
  };
});

/**
 * Save (autosave) the profile. Choosing Real Estate adds a property dashboard to the existing seller profile: same
 * account, PIN and Selo Ledger; other seller types keep working. Identity numbers go to a private record only.
 */
export const re_sellerSave = onCall(async (req) => {
  const { uid, role } = requireUser(req);
  if (role !== "SELLER") throw new HttpsError("permission-denied", "Switch to a seller account to sell or rent property.");
  const d = req.data ?? {};
  const u = await userOf(uid);
  const ref = R.seller(uid);
  const cur = (await ref.get()).data();
  if (cur && ["SUSPENDED", "RESTRICTED"].includes(cur.status)) throw new HttpsError("permission-denied", "Your real estate profile is suspended. Contact support.");
  if (cur?.status === "PENDING" && (d.kinds || d.docs || d.idNumber)) throw new HttpsError("failed-precondition", "Your application is being reviewed. You can change it if we ask for more information.");
  const upd: Record<string, unknown> = { uid, countryCode: cur?.countryCode ?? String(u.countryCode ?? "ZM"), msisdn: u.msisdn ?? null, updatedAtMs: now() };
  if (Array.isArray(d.kinds)) {
    const kinds = [...new Set((d.kinds as unknown[]).map(String))].filter((k) => (SELLER_KINDS as readonly string[]).includes(k));
    if (!kinds.length) throw new HttpsError("invalid-argument", "Choose at least one: owner, agent, agency, developer…");
    upd.kinds = kinds; upd.entity = entityOf(kinds);
  }
  for (const k of FIELDS) if (d[k] !== undefined) upd[k] = text(d[k], k === "description" || k === "directors" ? 800 : 120);
  if (d.payoutMsisdn !== undefined) {
    const { msisdnIn } = await import("../country/local");
    const m = await msisdnIn(d.payoutMsisdn, String(upd.countryCode));
    if (!m) throw new HttpsError("invalid-argument", "Enter a valid mobile money number for payouts.");
    if (cur?.payoutMsisdn && cur.payoutMsisdn !== m && cur.status === "APPROVED") upd.payoutChangedAtMs = now(); // payout changes are flagged for review
    upd.payoutMsisdn = m;
  }
  if (typeof d.logoPath === "string" && d.logoPath) {
    if (!ownsUpload(uid, d.logoPath)) throw new HttpsError("permission-denied", "Invalid photo.");
    const { getStorage } = await import("firebase-admin/storage");
    const dest = `listing-media/property-sellers/${uid}/logo-${now()}.jpg`;
    await getStorage().bucket().file(d.logoPath.replace(/^\//, "")).copy(getStorage().bucket().file(dest)).catch(() => { throw new HttpsError("failed-precondition", "That photo is still uploading."); });
    upd.logoPath = dest;
  }
  const priv: Record<string, unknown> = {};
  if (d.idNumber !== undefined) { const v = text(d.idNumber, 40); priv.idNumber = v; upd.idHash = v ? hashId(String(upd.countryCode), v) : null; }
  if (d.registrationNumber) upd.regHash = hashId(String(upd.countryCode), String(d.registrationNumber));
  if (d.docs && typeof d.docs === "object") {
    const docs: Record<string, string> = { ...(cur?.docs ?? {}) };
    const docStatus: Record<string, string> = { ...(cur?.docStatus ?? {}) };
    for (const [k, p] of Object.entries(d.docs as Record<string, unknown>)) {
      if (!/^[a-z_]{2,40}$/.test(k)) continue;
      if (p === null) { delete docs[k]; delete docStatus[k]; continue; }
      if (typeof p !== "string" || !ownsKyc(uid, p)) throw new HttpsError("invalid-argument", "Documents must be uploaded from your own account.");
      docs[k] = p.replace(/^\//, ""); docStatus[k] = "IN_REVIEW";
    }
    upd.docs = docs; upd.docStatus = docStatus;
  }
  if (!cur) Object.assign(upd, { status: "DRAFT", createdAtMs: now(), rating: { sum: 0, count: 0 }, subscription: { status: "NONE", paidUntilMs: null },
    stats: { completedDeals: 0, completedRentals: 0, responseMinsSum: 0, responseCount: 0, cancellations: 0 }, history: [{ status: "DRAFT", atMs: now(), by: uid }] });
  else if (["REJECTED", "INFO_REQUIRED", "EXPIRED"].includes(cur.status) && d.reapply === true) Object.assign(upd, { status: "DRAFT", history: FieldValue.arrayUnion({ status: "DRAFT", atMs: now(), by: uid, note: "updated to reapply" }) });
  const batch = db.batch();
  batch.set(ref, upd, { merge: true });
  if (Object.keys(priv).length) batch.set(R.sellerPrivate(uid), { ...priv, updatedAtMs: now() }, { merge: true });
  // Same user record, one more seller capability: existing seller types (general, car dealer, restaurant) are untouched.
  batch.set(db.doc(`users/${uid}`), { realEstateSeller: true, sellerCategories: FieldValue.arrayUnion("REAL_ESTATE") }, { merge: true });
  await batch.commit();
  return { ok: true };
});

/** Submit for verification: mandatory documents and details present; duplicate-account checks run and are shown to compliance. */
export const re_sellerSubmit = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const [s, cfg] = await Promise.all([R.seller(uid).get(), reConfig()]);
  const x = s.data();
  if (!x) throw new HttpsError("failed-precondition", "Fill in your profile first.");
  if (!["DRAFT", "INFO_REQUIRED", "REJECTED", "EXPIRED"].includes(x.status)) throw new HttpsError("failed-precondition", x.status === "PENDING" ? "Already submitted. Compliance usually replies within 2 working days." : "Your profile can't be submitted now.");
  const c = countryCfg(cfg, x.countryCode);
  if (!c.enabled) throw new HttpsError("failed-precondition", "Real estate isn't open in your country yet.");
  const entity = entityOf(x.kinds ?? []);
  const need = c.docTypes.filter((d) => d.scope === "SELLER" && d.mandatory && (d.entity === "BOTH" || d.entity === entity)).map((d) => d.key);
  const missingDocs = need.filter((k) => !x.docs?.[k]);
  const priv = (await R.sellerPrivate(uid).get()).data() ?? {};
  const missing = [!(x.kinds ?? []).length && "what kind of seller you are", entity === "INDIVIDUAL" && !x.legalName && "full legal name",
    entity === "INDIVIDUAL" && !priv.idNumber && "ID or passport number", entity === "COMPANY" && !x.businessName && "registered business name",
    entity === "COMPANY" && !x.registrationNumber && "registration number", entity === "COMPANY" && !x.representativeName && "authorised representative",
    !x.address && "physical address", !x.town && "town", !x.payoutMsisdn && "payout mobile money number",
    (x.kinds ?? []).includes("AGENT") && !x.agencyAffiliation && !x.licenceNumber && "agency or licence"].filter(Boolean) as string[];
  if (missing.length || missingDocs.length) {
    const labels = missingDocs.map((k) => c.docTypes.find((d) => d.key === k)?.name ?? k);
    throw new HttpsError("failed-precondition", `Still needed: ${[...missing, ...labels].join(", ")}.`);
  }
  // Duplicate checks (shown to compliance; they never decide on their own).
  const checks: { type: string; detail: string }[] = [];
  if (x.idHash) { const q = await R.sellers().where("idHash", "==", x.idHash).limit(5).get(); const o = q.docs.filter((d) => d.id !== uid); if (o.length) checks.push({ type: "duplicate_id", detail: `ID matches ${o.length} other seller account(s)` }); }
  if (x.regHash) { const q = await R.sellers().where("regHash", "==", x.regHash).limit(5).get(); const o = q.docs.filter((d) => d.id !== uid); if (o.length) checks.push({ type: "duplicate_registration", detail: `Registration number matches ${o.length} other account(s)` }); }
  await R.seller(uid).update({ status: "PENDING", submittedAtMs: now(), checks, history: FieldValue.arrayUnion({ status: "PENDING", atMs: now(), by: uid }) });
  await notify(uid, "Application submitted", "Compliance usually replies within 2 working days. You can draft listings meanwhile.", "RE_SELLER", "selo://property/seller").catch(() => undefined);
  return { ok: true, status: "PENDING", checks: checks.length };
});

/* ================================================================== charges: boosting a live listing, verified tick */

/**
 * What listing costs (nothing) and the price of the optional extras. Apps up to 7.59.0 show `lines` and `totalText` on
 * their publish step and can ask to include featuring there: it is listed as not charged, because only a live listing
 * can be boosted.
 */
export const re_fees = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const s = (await R.seller(uid).get()).data();
  const cfg = await reConfig();
  const cc = String(s?.countryCode ?? "ZM");
  const c = countryCfg(cfg, cc);
  const currency = await currencyFor(cc);
  const purpose = (req.data?.purpose === "RENT" ? "RENT" : "SALE") as Purpose;
  const tick = s ? verifiedTick(s.status, s.subscription, c.verified.graceDays) : null;
  const listing = listingLine(c, purpose, req.data?.renewal === true), boost = boostLine(c);
  const lines = [{ ...listing, amountText: "Free" },
    ...(req.data?.featured === true ? [{ kind: "featured", label: "Boosting isn't included. Choose it in Manage listing once your listing is live.", amountMinor: 0, amountText: "Not charged" }] : [])];
  return { free: true, currency, lines, totalMinor: 0, totalText: `${money(0, currency)} (free)`, featuredDays: c.featured.days, listingDays: listingDays(c, purpose),
    boost: { amountMinor: boost.amountMinor, amountText: money(boost.amountMinor, currency), days: c.featured.days },
    verified: { individualMinor: c.verified.individualMinor, corporateMinor: c.verified.corporateMinor, state: tick?.state ?? "NOT_APPROVED", daysLeft: tick?.daysLeft ?? 0 },
    tickNote: "The tick confirms who you are. It does not confirm title to any property, and it never buys reviews or ranking." };
});

/**
 * Pay to boost a live listing or for the Verified tick. The charge id is derived from what is being paid for, so a retry
 * or a page refresh finds the same charge (and its pending payment) instead of charging twice.
 *
 * Listing and renewing never reach the payment code. Apps up to 7.59.0 call this after re_listingSubmit (with a mobile
 * money number, and `featured` if ticked) and to renew: those calls submit or renew for free and answer with a message
 * for the seller. Their "Feature it" button on a live listing sends `featured: true` together with a `renewal` field;
 * their publish step has no `renewal` field, so its featured tick is never charged, even if the listing went straight live.
 */
export const re_chargePay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const s = (await R.seller(uid).get()).data();
  if (!s) throw new HttpsError("failed-precondition", "Set up your real estate profile first.");
  const listingId = req.data?.listingId ? idOf(req.data.listingId, "listing") : null;
  const wantTick = !listingId && req.data?.verified === true;
  if (listingId && req.data?.boost !== true) {
    const free = (r: { message: string; status: string }, note = "") => ({ chargeId: null, status: "FREE", totalMinor: 0, listingStatus: r.status, message: `${r.message}${note}` });
    if (req.data?.renewal === true) return free(await renewListing(listingId, uid));
    const featured = req.data?.featured === true;
    const l = (await R.listing(listingId).get()).data();
    if (!l || l.sellerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
    if (!(featured && req.data?.renewal === false && !SUBMITTABLE.includes(l.status) && l.status !== "PENDING_REVIEW"))
      return free(await submitListing(listingId, uid), featured ? " To boost it, use Manage listing once it's live." : "");
  }
  const cc = String(s.countryCode ?? "ZM");
  const { c } = await countryOn(cc);
  const currency = await currencyFor(cc);
  let lines: FeeLine[] = [];
  let cycle = 0;
  if (listingId) {
    const l = (await R.listing(listingId).get()).data();
    if (!l || l.sellerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
    if (!canBoost(l)) throw new HttpsError("failed-precondition", NOT_LIVE);
    cycle = Number(l.feeCycle ?? 0);
    lines = [boostLine(c)];
  }
  if (wantTick) {
    if (s.status !== "APPROVED") throw new HttpsError("failed-precondition", "The Verified tick is available once your seller account is approved.");
    lines = [tickLine(c, entityOf(s.kinds ?? []))];
  }
  if (!lines.length) throw new HttpsError("invalid-argument", "Nothing to pay.");
  const total = lines.reduce((t, l) => t + l.amountMinor, 0);
  const key = [uid, listingId ?? "none", cycle, lines.map((l) => l.kind).sort().join("+"), wantTick ? new Date().toISOString().slice(0, 10) : ""].join("|");
  // A listing can be boosted again once a boost has ended: each further boost is its own charge.
  const idFor = (n: number) => `PC${createHash("sha1").update(n ? `${key}|${n}` : key).digest("hex").slice(0, 12).toUpperCase()}`;
  const { msisdnIn } = await import("../country/local");
  const msisdn = total > 0 ? await msisdnIn(req.data?.msisdn ?? s.msisdn ?? s.payoutMsisdn, cc) : null;
  if (total > 0 && !msisdn) throw new HttpsError("invalid-argument", "Enter a valid mobile money number.");
  const res = await db.runTransaction(async (tx) => {
    if (listingId) {
      const l = (await tx.get(R.listing(listingId))).data() ?? {};
      if (!canBoost(l)) throw new HttpsError("failed-precondition", NOT_LIVE);
      if (Number(l.featuredUntilMs ?? 0) > now()) return { state: "BOOSTED" as const, ref: null, chargeId: null, until: Number(l.featuredUntilMs) };
    }
    let n = 0, chargeId = idFor(0), ch = (await tx.get(R.charge(chargeId))).data();
    while (listingId && ch?.status === "PAID" && n < 100) { chargeId = idFor(++n); ch = (await tx.get(R.charge(chargeId))).data(); }
    if (ch?.status === "PAID") return { state: "PAID" as const, ref: ch.paidRef, chargeId };
    if (ch?.status === "PENDING" && ch.pendingRef && now() - ch.updatedAtMs < 10 * 60_000) return { state: "PENDING" as const, ref: ch.pendingRef, chargeId };
    const attempt = Number(ch?.attempts ?? 0) + 1;
    if (attempt > 20) throw new HttpsError("resource-exhausted", "Too many attempts for this charge. Contact support.");
    const ref = `SELO-PRF-${chargeId}-${attempt}`;
    tx.set(R.charge(chargeId), { uid, listingId, cycle, lines, totalMinor: total, currency, countryCode: cc, status: "PENDING", pendingRef: total > 0 ? ref : null,
      attempts: attempt, msisdn, createdAtMs: ch?.createdAtMs ?? now(), updatedAtMs: now(), refs: FieldValue.arrayUnion(ref) }, { merge: true });
    return { state: total > 0 ? "START" as const : "FREE" as const, ref, chargeId };
  });
  if (res.state === "BOOSTED") return { chargeId: null, status: "PAID", totalMinor: 0, message: `Already boosted until ${new Date(res.until).toISOString().slice(0, 10)}. Nothing was charged.` };
  const chargeId = res.chargeId;
  if (res.state === "FREE") { await applyCharge(chargeId, res.ref, "free"); return { chargeId, status: "PAID", totalMinor: 0 }; }
  if (res.state !== "START") return { chargeId, status: res.state, ref: res.ref, totalMinor: total, message: res.state === "PAID" ? "Already paid." : "Approve the payment on your phone." };
  const r = await lipila.collect(res.ref, total, msisdn!, `SeloNaChipa property ${lines.map((l) => l.kind).join("+")}`, currency).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    await R.charge(chargeId).update({ status: "FAILED", pendingRef: null, failure: "not_started", updatedAtMs: now() });
    throw new HttpsError("unavailable", `${operatorLabel(msisdn!)} couldn't start the payment. Nothing was charged.`);
  }
  return { chargeId, status: "PENDING", ref: res.ref, totalMinor: total, totalText: money(total, currency), message: `Approve ${money(total, currency)} on ${msisdn}.`, network: network(msisdn!) };
});

/** Provider callback for SELO-PRF-… (verified webhook → processLipilaEvent). Applies a charge exactly once. */
export async function onChargePayment(reference: string, ok: boolean, status: string) {
  const m = /^SELO-PRF-(PC[A-Z0-9]{12})-(\d{1,3})$/.exec(reference);
  if (!m) { logger.warn("property charge: unknown reference", { reference }); return; }
  if (!ok) {
    await db.runTransaction(async (tx) => {
      const ch = (await tx.get(R.charge(m[1]))).data();
      if (ch?.status === "PENDING" && ch.pendingRef === reference) tx.update(R.charge(m[1]), { status: "FAILED", pendingRef: null, failure: String(status).slice(0, 40), updatedAtMs: now() });
    });
    const ch = (await R.charge(m[1]).get()).data();
    const oldFee = (ch?.lines as FeeLine[] | undefined)?.some((l) => FEE_KINDS.includes(l.kind));
    if (ch) await notify(ch.uid, "Payment didn't go through", oldFee ? "Nothing was charged, and you don't need to pay: listing is free now." : "Nothing was charged. Open the listing to try again.", "RE_CHARGE", "selo://property/seller").catch(() => undefined);
    return;
  }
  await applyCharge(m[1], reference, String(status));
}

/**
 * Applies a paid charge once: boosting, the subscription; revenue and receipt. Money for something the seller no longer
 * has to pay for (a listing or renewal fee started before listing became free, or a boost whose listing is no longer
 * available) is recorded on the charge as `refundDue` and in the back office Payables list, and isn't booked as revenue.
 * It is never sent back from here: finance decides. The listing still moves on.
 */
export async function applyCharge(chargeId: string, reference: string, providerStatus: string) {
  const cfg = await reConfig();
  const out = await db.runTransaction(async (tx) => {
    const cs = await tx.get(R.charge(chargeId));
    const ch = cs.data();
    if (!ch) return null;
    if (ch.status === "PAID" && ch.paidRef && ch.paidRef !== reference) return { duplicate: true as const, ch };
    if (ch.status === "PAID") return null;
    const c = countryCfg(cfg, ch.countryCode);
    const kinds = (ch.lines as FeeLine[]).map((l) => l.kind);
    let wentLive = false, movedOn = false;
    const sSnap = await tx.get(R.seller(ch.uid));
    const lSnap = ch.listingId ? await tx.get(R.listing(ch.listingId)) : null;
    const sellerListings = kinds.includes("verified") ? await tx.get(R.listings().where("sellerUid", "==", ch.uid).limit(300)) : null; // all reads before any write
    tx.update(cs.ref, { status: "PAID", paidRef: reference, pendingRef: null, paidAtMs: now(), providerStatus: providerStatus.slice(0, 40), updatedAtMs: now() });
    // The listing's next state, worked out first: a boost counts only if the listing is still available to buyers.
    const l = lSnap?.data();
    const upd: Record<string, unknown> = { updatedAtMs: now() };
    const refund = new Set<string>();
    if (kinds.some((k) => FEE_KINDS.includes(k))) {
      kinds.filter((k) => FEE_KINDS.includes(k)).forEach((k) => refund.add(k));
      if (l) {
        const days = listingDays(c, l.purpose);
        upd.listingFee = { paidCycle: ch.cycle, chargeId, paidAtMs: now(), days, amountMinor: (ch.lines as FeeLine[]).find((x) => FEE_KINDS.includes(x.kind))!.amountMinor, refundDue: true };
        if (l.status === "PENDING_PAYMENT" || (kinds.includes("renewal") && l.status === "EXPIRED")) {
          const r = submissionUpdate(l, sSnap.get("status"), cfg, c, "payment");
          Object.assign(upd, r.upd); wentLive = r.live; movedOn = true;
        } else if (kinds.includes("renewal") && ["ACTIVE", "PAUSED", "UNDER_OFFER", "RESERVED"].includes(l.status)) upd.expiresAtMs = renewedUntil(l.expiresAtMs, days, now());
      }
    }
    if (kinds.includes("featured")) {
      if (l && ["ACTIVE", "PAUSED", "UNDER_OFFER", "RESERVED"].includes(String(upd.status ?? l.status))) upd.featuredUntilMs = Math.max(now(), Number(l.featuredUntilMs ?? 0)) + c.featured.days * 86_400_000;
      else refund.add("featured");
    }
    const owed = (ch.lines as FeeLine[]).filter((x) => refund.has(x.kind) && x.amountMinor > 0);
    const owedMinor = owed.reduce((t, x) => t + x.amountMinor, 0);
    if (owedMinor > 0) {
      tx.update(cs.ref, { refundDue: { status: "DUE", amountMinor: owedMinor, kinds: owed.map((x) => x.kind), reason: owed.some((x) => FEE_KINDS.includes(x.kind)) ? "listing_is_free" : "listing_not_live", reference, flaggedAtMs: now() } });
      tx.set(R.payable(`fee_refund_${chargeId}`), { kind: "FEE_REFUND", chargeId, txnId: reference, listingId: ch.listingId ?? null, sellerUid: ch.uid, provider: `Seller ${ch.msisdn ?? ch.uid}`,
        label: `Refund due: ${owed.map((x) => x.label).join(" + ")}`, amountMinor: owedMinor, currency: ch.currency, countryCode: ch.countryCode, status: "OWED", createdAtMs: now() });
    }
    if (l) tx.update(lSnap!.ref, upd);
    for (const l of ch.lines as FeeLine[]) if (l.amountMinor > 0 && !refund.has(l.kind))
      tx.set(db.doc(`platformRevenue/rev_property_${l.kind}_${chargeId}`), { source: `property_${l.kind === "renewal" ? "listing" : l.kind}_fee`, kind: "property_fee", chargeId, sellerUid: ch.uid,
        listingId: ch.listingId ?? null, countryCode: ch.countryCode, currency: ch.currency, amountNgwee: l.amountMinor, at: FieldValue.serverTimestamp() });
    if (kinds.includes("verified") && sSnap.exists) {
      const sub = sSnap.get("subscription") ?? {};
      const until = renewUntil(sub.paidUntilMs, c.verified.validityDays);
      tx.update(sSnap.ref, { subscription: { status: "ACTIVE", paidUntilMs: until, lastChargeId: chargeId, entity: entityOf(sSnap.get("kinds") ?? []), remindersSent: [] },
        history: FieldValue.arrayUnion({ status: "VERIFIED_SUBSCRIPTION", atMs: now(), by: "payment", note: `paid until ${new Date(until).toISOString().slice(0, 10)}` }) });
      for (const d of sellerListings?.docs ?? []) tx.update(d.ref, { sellerVerified: true });
    }
    return { duplicate: false as const, ch, kinds, wentLive, movedOn, owedMinor, boostUntil: (upd.featuredUntilMs as number | undefined) ?? null };
  });
  if (!out) return;
  if (out.duplicate) {
    // A second successful payment for an already-paid charge: refund it in full (never charge twice).
    const { disburse } = await import("../escrow");
    await disburse(`SELO-RFD-${reference}`.slice(0, 60), "duplicate_refund", out.ch.uid, out.ch.totalMinor, out.ch.msisdn, undefined, { currency: out.ch.currency, propertyChargeId: chargeId });
    return;
  }
  const ch = out.ch;
  if (out.kinds.includes("verified")) await (await import("./map")).syncPins(ch.uid).catch((e) => logger.warn("re syncPins on", String(e))); // exact pins show again
  if (out.wentLive && ch.listingId) await (await import("./listings")).afterPublish(ch.listingId).catch((e) => logger.warn("re afterPublish", String(e)));
  if (ch.totalMinor > 0) await (await import("../payments/receipts")).issueReceipt({ reference, kind: "property_fee", refId: chargeId, payerUid: ch.uid, payerName: "", payerMsisdn: ch.msisdn ?? "",
    onBehalfOf: { type: "selonachipa", name: "SeloNaChipa", uid: null, via: null },
    lines: (ch.lines as FeeLine[]).map((l) => ({ label: l.label, amountNgwee: l.amountMinor, onBehalfOf: "SeloNaChipa" })), totalNgwee: ch.totalMinor, walletMsisdn: ch.msisdn ?? "", currency: ch.currency })
    .catch((e) => logger.warn("property charge receipt", String(e)));
  const owed = out.owedMinor ? ` ${money(out.owedMinor, ch.currency)} is marked for refund.` : "";
  const what = out.kinds.some((k) => FEE_KINDS.includes(k)) ? `Listing is free now, so you didn't need to pay.${owed}${out.wentLive ? " Your listing is live." : out.movedOn ? " Your listing has gone for a quick check." : ""}`
    : out.kinds.includes("verified") ? "Your SeloNaChipa Verified tick is active."
      : out.boostUntil ? `Your listing is boosted until ${new Date(out.boostUntil).toISOString().slice(0, 10)}.` : `The listing is no longer live, so it wasn't boosted.${owed}`;
  await notify(ch.uid, "Payment received", what, "RE_CHARGE", ch.listingId ? `selo://property/listing/${ch.listingId}` : "selo://property/seller").catch(() => undefined);
}

/** Status of a charge (the app polls this after the payment prompt). */
export const re_chargeStatus = onCall(async (req) => {
  const { uid } = requireUser(req);
  const ch = (await R.charge(String(req.data?.chargeId ?? "").slice(0, 20)).get()).data();
  if (!ch || ch.uid !== uid) throw new HttpsError("not-found", "Charge not found.");
  return { status: ch.status, totalMinor: ch.totalMinor, currency: ch.currency, paidAtMs: ch.paidAtMs ?? null, failure: ch.failure ?? null };
});
