/**
 * Real Estate Seller — Phase 1 and Phase 5: the seller type on the existing account, secure onboarding with the
 * country's document registry, duplicate checks, verification states, the annual SeloNaChipa Verified subscription,
 * and seller charges (listing fee, featured listing, verified tick) collected with one reference per charge.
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
  SELLER_KINDS, SELLER_KIND_LABEL, SELLER_STATUS_LABEL, countryCfg, entityOf, listingCharges, renewUntil, verifiedTick, type Category, type FeeLine, type Purpose,
} from "./core";
import { R, countryOn, currencyFor, idOf, money, now, publicUrl, reConfig, sellerBadges, text } from "./store";

export const PAY = { secrets: [...SMS_SECRETS, LIPILA_API_KEY] };
const ownsKyc = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`kyc/${uid}/`);
const ownsUpload = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`listing-uploads/${uid}/`);
const hashId = (cc: string, v: string) => createHash("sha256").update(`${cc}|${v.toUpperCase().replace(/[^A-Z0-9]/g, "")}`).digest("hex").slice(0, 32);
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

/* ================================================================== charges: listing fee, featured, verified tick */

/** What a listing will cost before publishing (no money moves). */
export const re_fees = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const s = (await R.seller(uid).get()).data();
  const cfg = await reConfig();
  const cc = String(s?.countryCode ?? "ZM");
  const c = countryCfg(cfg, cc);
  const currency = await currencyFor(cc);
  const purpose = (req.data?.purpose === "RENT" ? "RENT" : "SALE") as Purpose;
  const category = String(req.data?.category ?? "RESIDENTIAL") as Category;
  const tick = s ? verifiedTick(s.status, s.subscription, c.verified.graceDays) : null;
  const lines = listingCharges(c, { purpose, category }, { featured: req.data?.featured === true, verified: req.data?.verified === true && !(tick?.state === "ACTIVE" && tick.daysLeft > 30) ? (entityOf(s?.kinds ?? []) === "COMPANY" ? "COMPANY" : "INDIVIDUAL") : null, renewal: req.data?.renewal === true });
  return { currency, lines: lines.map((l) => ({ ...l, amountText: money(l.amountMinor, currency) })), totalMinor: lines.reduce((t, l) => t + l.amountMinor, 0),
    totalText: money(lines.reduce((t, l) => t + l.amountMinor, 0), currency), featuredDays: c.featured.days, listingDays: purpose === "SALE" ? c.listingFee.saleDays : c.listingFee.rentDays,
    verified: { individualMinor: c.verified.individualMinor, corporateMinor: c.verified.corporateMinor, state: tick?.state ?? "NOT_APPROVED", daysLeft: tick?.daysLeft ?? 0 },
    tickNote: "The tick confirms who you are. It does not confirm title to any property, and it never buys reviews or ranking." };
});

/**
 * Start paying a charge. The charge id is derived from what is being paid for, so a retry or a page refresh finds the
 * same charge (and its pending payment) instead of charging twice. Free charges apply immediately.
 */
export const re_chargePay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const s = (await R.seller(uid).get()).data();
  if (!s) throw new HttpsError("failed-precondition", "Set up your real estate profile first.");
  const cc = String(s.countryCode ?? "ZM");
  const { c } = await countryOn(cc);
  const currency = await currencyFor(cc);
  const listingId = req.data?.listingId ? idOf(req.data.listingId, "listing") : null;
  const featured = req.data?.featured === true, wantTick = req.data?.verified === true, renewal = req.data?.renewal === true;
  let lines: FeeLine[] = [];
  let cycle = 0;
  if (listingId) {
    const l = (await R.listing(listingId).get()).data();
    if (!l || l.sellerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
    if (!renewal && !["DRAFT", "PENDING_PAYMENT", "REJECTED"].includes(l.status) && !featured) throw new HttpsError("failed-precondition", "This listing's fee is already paid.");
    if (renewal && !["EXPIRED", "ACTIVE", "PAUSED"].includes(l.status)) throw new HttpsError("failed-precondition", "Only live, paused or expired listings can be renewed.");
    cycle = Number(l.feeCycle ?? 0) + (renewal ? 1 : 0);
    const paidThisCycle = l.listingFee?.paidCycle === cycle;
    lines = listingCharges(c, { purpose: l.purpose, category: l.category }, { featured, verified: null, renewal });
    if (paidThisCycle) lines = lines.filter((x) => x.kind !== "listing" && x.kind !== "renewal");
  }
  if (wantTick) {
    if (s.status !== "APPROVED") throw new HttpsError("failed-precondition", "The Verified tick is available once your seller account is approved.");
    lines.push(...listingCharges(c, { purpose: "SALE", category: "RESIDENTIAL" }, { verified: entityOf(s.kinds ?? []) === "COMPANY" ? "COMPANY" : "INDIVIDUAL" }).filter((x) => x.kind === "verified"));
  }
  if (!lines.length) throw new HttpsError("invalid-argument", "Nothing to pay.");
  const total = lines.reduce((t, l) => t + l.amountMinor, 0);
  const key = [uid, listingId ?? "none", cycle, lines.map((l) => l.kind).sort().join("+"), wantTick ? new Date().toISOString().slice(0, 10) : ""].join("|");
  const chargeId = `PC${createHash("sha1").update(key).digest("hex").slice(0, 12).toUpperCase()}`;
  const { msisdnIn } = await import("../country/local");
  const msisdn = total > 0 ? await msisdnIn(req.data?.msisdn ?? s.msisdn ?? s.payoutMsisdn, cc) : null;
  if (total > 0 && !msisdn) throw new HttpsError("invalid-argument", "Enter a valid mobile money number.");
  const res = await db.runTransaction(async (tx) => {
    const cs = await tx.get(R.charge(chargeId));
    const ch = cs.data();
    if (ch?.status === "PAID") return { state: "PAID" as const, ref: ch.paidRef };
    if (ch?.status === "PENDING" && ch.pendingRef && now() - ch.updatedAtMs < 10 * 60_000) return { state: "PENDING" as const, ref: ch.pendingRef };
    const attempt = Number(ch?.attempts ?? 0) + 1;
    if (attempt > 20) throw new HttpsError("resource-exhausted", "Too many attempts for this charge. Contact support.");
    const ref = `SELO-PRF-${chargeId}-${attempt}`;
    tx.set(R.charge(chargeId), { uid, listingId, cycle, lines, totalMinor: total, currency, countryCode: cc, status: total > 0 ? "PENDING" : "PAID", pendingRef: total > 0 ? ref : null,
      attempts: attempt, msisdn, createdAtMs: ch?.createdAtMs ?? now(), updatedAtMs: now(), refs: FieldValue.arrayUnion(ref) }, { merge: true });
    return { state: total > 0 ? "START" as const : "FREE" as const, ref };
  });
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
    if (ch) await notify(ch.uid, "Payment didn't go through", "Nothing was charged. Open the listing to try again.", "RE_CHARGE", "selo://property/seller").catch(() => undefined);
    return;
  }
  await applyCharge(m[1], reference, String(status));
}

/** Applies a paid charge once: listing to review (or live), featuring, the subscription; revenue and receipt. */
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
    let wentLive = false;
    const sSnap = await tx.get(R.seller(ch.uid));
    const lSnap = ch.listingId ? await tx.get(R.listing(ch.listingId)) : null;
    const sellerListings = kinds.includes("verified") ? await tx.get(R.listings().where("sellerUid", "==", ch.uid).limit(300)) : null; // all reads before any write
    tx.update(cs.ref, { status: "PAID", paidRef: reference, pendingRef: null, paidAtMs: now(), providerStatus: providerStatus.slice(0, 40), updatedAtMs: now() });
    for (const l of ch.lines as FeeLine[]) if (l.amountMinor > 0)
      tx.set(db.doc(`platformRevenue/rev_property_${l.kind}_${chargeId}`), { source: `property_${l.kind === "renewal" ? "listing" : l.kind}_fee`, kind: "property_fee", chargeId, sellerUid: ch.uid,
        listingId: ch.listingId ?? null, countryCode: ch.countryCode, currency: ch.currency, amountNgwee: l.amountMinor, at: FieldValue.serverTimestamp() });
    if (lSnap?.exists) {
      const l = lSnap.data()!;
      const upd: Record<string, unknown> = { updatedAtMs: now() };
      if (kinds.includes("listing") || kinds.includes("renewal")) {
        const days = l.purpose === "SALE" ? c.listingFee.saleDays : c.listingFee.rentDays;
        upd.listingFee = { paidCycle: ch.cycle, chargeId, paidAtMs: now(), days, amountMinor: (ch.lines as FeeLine[]).find((x) => x.kind === "listing" || x.kind === "renewal")!.amountMinor };
        upd.feeCycle = ch.cycle;
        if (kinds.includes("renewal") && ["ACTIVE", "PAUSED", "UNDER_OFFER", "RESERVED"].includes(l.status)) upd.expiresAtMs = Math.max(now(), Number(l.expiresAtMs ?? 0)) + days * 86_400_000;
        else if (["DRAFT", "PENDING_PAYMENT", "REJECTED", "EXPIRED"].includes(l.status)) {
          const lowRisk = cfg.autoApproveLowRisk && !(l.flags ?? []).length && sSnap.get("status") === "APPROVED";
          upd.status = lowRisk ? "ACTIVE" : "PENDING_REVIEW";
          wentLive = lowRisk;
          upd.submittedAtMs = now();
          if (lowRisk) { upd.publishedAtMs = l.publishedAtMs ?? now(); upd.expiresAtMs = now() + days * 86_400_000; upd.lastVerifiedAtMs = now(); }
        }
      }
      if (kinds.includes("featured")) upd.featuredUntilMs = Math.max(now(), Number(l.featuredUntilMs ?? 0)) + c.featured.days * 86_400_000;
      tx.update(lSnap.ref, upd);
    }
    if (kinds.includes("verified") && sSnap.exists) {
      const sub = sSnap.get("subscription") ?? {};
      const until = renewUntil(sub.paidUntilMs, c.verified.validityDays);
      tx.update(sSnap.ref, { subscription: { status: "ACTIVE", paidUntilMs: until, lastChargeId: chargeId, entity: entityOf(sSnap.get("kinds") ?? []), remindersSent: [] },
        history: FieldValue.arrayUnion({ status: "VERIFIED_SUBSCRIPTION", atMs: now(), by: "payment", note: `paid until ${new Date(until).toISOString().slice(0, 10)}` }) });
      for (const d of sellerListings?.docs ?? []) tx.update(d.ref, { sellerVerified: true });
    }
    return { duplicate: false as const, ch, kinds, wentLive };
  });
  if (!out) return;
  if (out.duplicate) {
    // A second successful payment for an already-paid charge: refund it in full (never charge twice).
    const { disburse } = await import("../escrow");
    await disburse(`SELO-RFD-${reference}`.slice(0, 60), "duplicate_refund", out.ch.uid, out.ch.totalMinor, out.ch.msisdn, undefined, { currency: out.ch.currency, propertyChargeId: chargeId });
    return;
  }
  const ch = out.ch;
  if (out.kinds!.includes("verified")) await (await import("./map")).syncPins(ch.uid).catch((e) => logger.warn("re syncPins on", String(e))); // exact pins show again
  if (out.wentLive && ch.listingId) await (await import("./listings")).afterPublish(ch.listingId).catch((e) => logger.warn("re afterPublish", String(e)));
  if (ch.totalMinor > 0) await (await import("../payments/receipts")).issueReceipt({ reference, kind: "property_fee", refId: chargeId, payerUid: ch.uid, payerName: "", payerMsisdn: ch.msisdn ?? "",
    onBehalfOf: { type: "selonachipa", name: "SeloNaChipa", uid: null, via: null },
    lines: (ch.lines as FeeLine[]).map((l) => ({ label: l.label, amountNgwee: l.amountMinor, onBehalfOf: "SeloNaChipa" })), totalNgwee: ch.totalMinor, walletMsisdn: ch.msisdn ?? "", currency: ch.currency })
    .catch((e) => logger.warn("property charge receipt", String(e)));
  await notify(ch.uid, "Payment received", out.kinds!.includes("verified") ? "Your SeloNaChipa Verified tick is active." : "Your listing has gone for a quick moderation check.", "RE_CHARGE", ch.listingId ? `selo://property/listing/${ch.listingId}` : "selo://property/seller").catch(() => undefined);
}

/** Status of a charge (the app polls this after the payment prompt). */
export const re_chargeStatus = onCall(async (req) => {
  const { uid } = requireUser(req);
  const ch = (await R.charge(String(req.data?.chargeId ?? "").slice(0, 20)).get()).data();
  if (!ch || ch.uid !== uid) throw new HttpsError("not-found", "Charge not found.");
  return { status: ch.status, totalMinor: ch.totalMinor, currency: ch.currency, paidAtMs: ch.paidAtMs ?? null, failure: ch.failure ?? null };
});
