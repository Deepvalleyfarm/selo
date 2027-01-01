import { cleanServices } from "./trips/model";
import { operatorSignup } from "./mobility";
import { logger } from "firebase-functions/v2";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { LIPILA_API_KEY, db, loadConfig, SMS_SECRETS } from "./config";
import { SECURITY_QUESTION_BANK } from "./domain-defaults";
import { parseInternationalMobile } from "./phone";
import { collectionFailureReason, normaliseAnswer, normaliseMsisdn, operatorLabel, pinProblem, kwachaToNgwee } from "./domain";
import { lipila } from "./lipila";
import { peekOtpToken } from "./account";
import { geohash } from "./maps/geo-math";
import { sendTemplate } from "./sms";
import { AppRole, requireUser, securityEvent, str } from "./util";

/**
 * PIN + security-question authentication. No SMS OTP is sent anywhere (Auth Redesign, PRD §4).
 * Secrets live in users/{uid}/private/security, which no client can read.
 */
const ROLES: AppRole[] = ["BUYER", "SELLER", "AGENT", "RIDER"];
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Question bank = built-in 12 questions, with any active Firestore wording or extra questions on top. */
async function questionBank(): Promise<{ id: string; text: string }[]> {
  const docs = await db.collection("securityQuestionBank").where("active", "==", true).get().then((s) => s.docs).catch(() => []);
  const fromDb = new Map(docs.map((d) => [d.id, String(d.get("text_en") ?? "")]));
  const ids = [...new Set([...Object.keys(SECURITY_QUESTION_BANK), ...fromDb.keys()])];
  return ids.map((id) => ({ id, text: fromDb.get(id) || SECURITY_QUESTION_BANK[id] || id }));
}
const minutes = (m: number) => Timestamp.fromMillis(Date.now() + m * 60_000);

async function token(uid: string, role: AppRole, sid?: string, pinReset = false) {
  return getAuth().createCustomToken(uid, { role, ...(sid ? { sid } : {}), ...(pinReset ? { pinReset: true } : {}) });
}

/**
 * Makes sure the Firebase sign-in user exists with the right role claim. Accounts are written to Firestore first; if
 * the sign-in user wasn't created afterwards (a timeout, a retried webhook), login would otherwise fail for good.
 */
const toMillis = (v: any): number => v?.toMillis ? v.toMillis() : typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) || 0 : v instanceof Date ? v.getTime() : 0;

const BUSINESS: Record<string, string> = { "Restaurant / Fast food": "RESTAURANT", "Retail / General merchandise": "RETAIL", "Car dealer / Vehicles": "CAR_DEALER", "Real estate / Property": "REAL_ESTATE" };
export const businessCategoryOf = (v: unknown) => BUSINESS[String(v ?? "")] ?? null;

export async function ensureAuthUser(uid: string, role: AppRole, displayName?: string | null, enable = false) {
  const auth = getAuth();
  const u = await auth.getUser(uid).catch((e) => { if (e?.code === "auth/user-not-found") return null; throw e; });
  if (!u) {
    await auth.createUser({ uid, ...(displayName ? { displayName: String(displayName).slice(0, 100) } : {}) })
      .catch((e) => { if (e?.code !== "auth/uid-already-exists") throw e; });
    logger.warn("auth user was missing; created", { uid });
  }
  if (u?.disabled && enable) { await auth.updateUser(uid, { disabled: false }); logger.warn("auth user was disabled; re-enabled", { uid }); }
  if (role && u?.customClaims?.role !== role) await auth.setCustomUserClaims(uid, { ...(u?.customClaims ?? {}), role });
}

/* ================================================================ registration */

const FEE_ROLES: AppRole[] = ["SELLER", "AGENT"];
const PENDING_HOURS = 24;
const STATUS_POLL_CAP = 400;

/** Everything a registration needs, validated and with the PIN and answers already hashed (never stored in clear). */
interface Prepared {
  role: AppRole; msisdn: string; pinHash: string; answerHashes: { questionId: string; answerHash: string }[];
  profile: Record<string, any>; id: { key: string; idType: string; idNumber: string }; corporate: boolean; accountStatus: string; fullName: string;
  payoutWallet: string | null; referredBy: string | null; acceptedTermsVersion: string | null; msisdnVerified: boolean;
  /** Country of the account (from the number) and its currency; Zambia unless signing up from a launch country. */
  countryCode: string; currency: string; precision: number; registrationFeeMinor: number | null;
  /** Growth Network attribution captured at sign-up (attached server-side after the account exists). */
  growth?: { code: string | null; token: string | null; deviceId: string | null; ip: string | null; campaignId: string | null };
}

async function prepareRegistration(d: Record<string, any>): Promise<Prepared> {
  const role = d.role as AppRole;
  if (!ROLES.includes(role)) throw new HttpsError("invalid-argument", "Choose a role.");
  const msisdn = normaliseMsisdn(d.msisdn);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter a valid mobile number: Airtel, MTN or Zamtel in Zambia, or another country's number with its country code.");
  // Outside Zambia only where SeloNaChipa is operating (pilot or active) and sign-up is open.
  const country = await (await import("./country/signup")).signupCountryFor(msisdn);
  const pinErr = pinProblem(d.pin);
  if (pinErr) throw new HttpsError("invalid-argument", pinErr);
  // Only checked here; the pass is spent when the account is actually created, so a failed attempt can be retried.
  const msisdnVerified = await peekOtpToken(msisdn, d.otpToken);
  if ((await loadConfig()).signupOtpRequired && !msisdnVerified)
    throw new HttpsError("failed-precondition", "Confirm your number with the SMS code first.", { reason: "otp_required" });
  const qs = Array.isArray(d.questions) ? d.questions as { questionId: string; answer: string }[] : [];
  if (qs.length !== 3 || new Set(qs.map((q) => q.questionId)).size !== 3) throw new HttpsError("invalid-argument", "Choose 3 different security questions.");
  const valid = new Set((await questionBank()).map((q) => q.id));
  if (qs.some((q) => !valid.has(q.questionId))) throw new HttpsError("invalid-argument", "Unknown security question.");
  if (qs.some((q) => normaliseAnswer(String(q.answer ?? "")).length < 2)) throw new HttpsError("invalid-argument", "Answers must be at least 2 characters.");
  const profile = (d.profile ?? {}) as Record<string, any>;
  const id = identityOf(profile, role);
  if (typeof id === "string") throw new HttpsError("invalid-argument", id);
  const corporate = (role === "SELLER" || role === "AGENT") && isCorporate(profile);
  // Fail early (before any payment) if the number or ID is already registered.
  const [idx, idDoc] = await Promise.all([db.doc(`msisdnIndex/${msisdn}`).get(), db.doc(`idIndex/${id.key}`).get()]);
  if (idx.exists && !(idx.get("lite") === true && msisdnVerified)) throw new HttpsError("already-exists", idx.get("lite") === true
    ? "Confirm your number with the SMS code to finish setting up the account you used for checkout." : "This number is already registered. Log in or contact support.");
  if (idDoc.exists) throw new HttpsError("already-exists", `This ${id.idType} number is already registered to another account. Contact support if this is you.`);
  let referredBy: string | null = null;
  if (typeof d.referralCode === "string" && d.referralCode.trim()) {
    const r = await db.collection("users").where("referralCode", "==", d.referralCode.trim().toUpperCase()).limit(1).get();
    referredBy = r.docs[0]?.id ?? null;
  }
  const [pinHash, answerHashes] = await Promise.all([
    bcrypt.hash(d.pin, 12),
    Promise.all(qs.map(async (q) => ({ questionId: q.questionId, answerHash: await bcrypt.hash(normaliseAnswer(q.answer), 12) }))),
  ]);
  return { role, msisdn, pinHash, answerHashes, profile: JSON.parse(JSON.stringify(profile)), id, corporate,
    accountStatus: role === "BUYER" ? "ACTIVE" : role === "RIDER" ? "PENDING_VERIFICATION" : "PENDING_KYC",
    fullName: corporate ? String(profile.storeName ?? "").trim().slice(0, 120) : String(profile.fullName ?? [profile.firstName, profile.otherName, profile.surname].filter(Boolean).join(" ")).slice(0, 120),
    payoutWallet: sameCountry(normaliseMsisdn(d.payoutWallet), msisdn), referredBy, acceptedTermsVersion: d.acceptedTermsVersion ?? null, msisdnVerified,
    countryCode: country.code, currency: country.currency, precision: country.precision, registrationFeeMinor: country.registrationFeeMinor };
}

/** Wallets must be in the account's own country (its currency and payment gateways). */
const ccOfNumber = (m: string) => m.startsWith("+260") ? "ZM" : (parseInternationalMobile(m)?.country ?? "??");
function sameCountry(wallet: string | null, msisdn: string): string | null {
  return wallet && ccOfNumber(wallet) === ccOfNumber(msisdn) ? wallet : null;
}

/**
 * Creates the account in one transaction: number and ID indexes, profile, KYC record, secrets, wallets — and spends
 * the "number verified" pass in the same transaction. Throws already-exists if the number or ID was taken meanwhile.
 */
async function createAccount(p: Prepared, extra: Record<string, unknown> = {}): Promise<string> {
  let uid: string = randomUUID();
  const profile = p.profile;
  const referralCode = randomBytes(4).toString("hex").toUpperCase();
  // Riders: operator type, the services they asked for (each PENDING until staff approve it) and declared licence / document details.
  const { _licenceNumber: licenceNumber = null, ...operatorFields } = p.role === "RIDER" ? operatorSignup(profile, profile.vehicleType ?? null, Date.now()) as any : {} as any;
  await db.runTransaction(async (tx) => {
    const idx = db.doc(`msisdnIndex/${p.msisdn}`), idRef = db.doc(`idIndex/${p.id.key}`), otp = db.doc(`otp/${p.msisdn}`);
    const [idxSnap, idSnap] = await Promise.all([tx.get(idx), tx.get(idRef)]);
    // A light buyer profile from web checkout (Selo Escrow link) becomes this account: same uid, its orders kept.
    const claim = idxSnap.exists && idxSnap.get("lite") === true && p.msisdnVerified;
    if (idxSnap.exists && !claim) throw new HttpsError("already-exists", "This number is already registered. Log in or contact support.");
    if (claim) uid = String(idxSnap.get("uid"));
    if (idSnap.exists) throw new HttpsError("already-exists", `This ${p.id.idType} number is already registered to another account. Contact support if this is you.`);
    tx.delete(otp);
    tx.set(idx, { uid, role: p.role, createdAt: FieldValue.serverTimestamp(), ...(claim ? { claimedFromLiteAt: FieldValue.serverTimestamp() } : {}) });
    tx.create(idRef, { uid, idType: p.id.idType, createdAt: FieldValue.serverTimestamp() });
    tx.create(db.doc(`users/${uid}/private/kyc`), { idType: p.id.idType, idNumber: p.id.idNumber, tpin: profile.tpin && !tpinProblem(profile.tpin) ? String(profile.tpin).trim() : null,
      corporate: p.corporate ? { regNumber: p.id.idNumber, regAddress: String(profile.regAddress ?? "").trim().slice(0, 200) } : null,
      ...(licenceNumber ? { licenceNumber } : {}), createdAt: FieldValue.serverTimestamp() });
    tx.set(db.doc(`users/${uid}`), {
      ...(claim ? { lite: FieldValue.delete(), claimedFromLite: true } : {}),
      role: p.role, msisdn: p.msisdn, msisdnVerified: p.msisdnVerified, countryCode: p.countryCode ?? "ZM", currency: p.currency ?? "ZMW", fullName: p.fullName, firstName: p.corporate ? p.fullName : String(profile.firstName ?? p.fullName.split(" ")[0] ?? ""),
      accountStatus: p.accountStatus, kycStatus: p.role === "BUYER" ? "NOT_REQUIRED" : "SUBMITTED",
      storeName: profile.storeName ?? null, area: profile.area ?? profile.hub ?? null, province: profile.province ?? null,
      district: profile.district ?? null, landmark: profile.landmark ?? null,
      geo: profile.lat ? { lat: Number(profile.lat), lng: Number(profile.lng) } : null,
      location: profile.lat ? { address: String(profile.address ?? profile.landmark ?? profile.area ?? "").slice(0, 200), latitude: Number(profile.lat), longitude: Number(profile.lng),
        placeId: typeof profile.placeId === "string" ? profile.placeId : null, source: "registration", updatedAt: FieldValue.serverTimestamp() } : null,
      categories: profile.categories ?? [], vehicle: profile.vehicleType ?? null,
      vehicleDetails: p.role === "RIDER" ? { make: profile.make ?? null, model: profile.model ?? null, plate: profile.plate ?? null } : null,
      ...(p.role === "RIDER" ? { ...riderServices(profile), ...operatorFields } : {}),
      hub: profile.hub ?? null, workingDays: profile.workingDays ?? null, businessType: profile.businessType ?? null,
      // What the seller chose at sign-up (Restaurant, Retail, Car dealer or Real estate). It doesn't change the seller type:
      // car dealers and real estate sellers continue into their own setup (dealer verification, property seller verification).
      businessCategory: p.role === "SELLER" ? businessCategoryOf(profile.businessCategory) : null,
      accountType: p.corporate ? "CORPORATE" : "INDIVIDUAL", registeredAddress: p.corporate ? String(profile.regAddress ?? "").trim().slice(0, 200) : null,
      corporate: p.corporate ? { regNumber: p.id.idNumber, tpin: String(profile.tpin ?? "").trim() } : null,
      payoutWallet: p.payoutWallet, payoutWalletNetwork: profile.walletNetwork ?? null, referralCode, referredBy: null,
      acceptedTermsVersion: p.acceptedTermsVersion, consentAt: FieldValue.serverTimestamp(),
      memberSince: new Date().toLocaleString("en-GB", { month: "short", year: "numeric" }), createdAt: FieldValue.serverTimestamp(), ...extra,
    }, { merge: true });
    tx.create(db.doc(`users/${uid}/private/security`), {
      pinHash: p.pinHash, securityQuestions: p.answerHashes, failedPinAttempts: 0, pinLockedUntil: null, sqAttempts: 0, sqWindowStart: null, sqLockedUntil: null,
    });
    // Everyone who needs verification is in the KYC queue from the start, documents or not.
    if (p.role !== "BUYER") tx.set(db.doc(`kycQueue/${uid}`), { uid, role: p.role, status: "AWAITING_DOCUMENTS", documents: [], createdAt: FieldValue.serverTimestamp() });
    if (p.role === "RIDER") tx.create(db.doc(`riderWallets/${uid}`), { availableNgwee: 0, socialFundNgwee: 0, completedDeliveries: 0, activeCount: 0,
      acceptanceRate: 100, tier: "Starter", todayNetNgwee: 0, todayDeliveries: 0, weekFund: [0, 0, 0, 0, 0, 0, 0] });
    if (p.role === "SELLER") tx.create(db.doc(`sellerStats/${uid}`), { earningsNgwee: 0, todayNgwee: 0, toPack: 0, liveListings: 0, lowStock: 0, monthNgwee: 0, monthOrders: 0 });
  });
  await ensureAuthUser(uid, p.role, p.fullName);
  // Growth Network: permanent referral identity + the sponsor (code, link token or phone invite), server-side and once.
  try { const { attachSponsor } = await import("./growth/attribution"); await attachSponsor(uid, { code: p.growth?.code ?? null, token: p.growth?.token ?? null,
    deviceId: p.growth?.deviceId ?? null, ip: p.growth?.ip ?? null, campaignId: p.growth?.campaignId ?? null }); }
  catch (e) { (await import("firebase-functions/v2")).logger.warn("growth attach failed", uid, String(e)); }
  // Partner onboarding: a partner code typed or scanned at sign-up, or a partner link opened before it, links the customer
  // to that partner for good (first touch). Never blocks sign-up.
  try { const { attachPartner } = await import("./franchise/partnerOnboarding"); await attachPartner(uid, { code: p.growth?.code ?? null, token: p.growth?.token ?? null }); }
  catch (e) { (await import("firebase-functions/v2")).logger.warn("partner attach failed", uid, String(e)); }
  await sendTemplate("ACCOUNT_CREATED", p.msisdn, [p.corporate ? p.fullName : String(profile.firstName ?? p.fullName.split(" ")[0] ?? "there")], uid).catch(() => undefined);
  if (p.role === "SELLER" && profile.lat) {
    const at = { lat: Number(profile.lat), lng: Number(profile.lng) };
    await db.doc(`stores/${uid}`).set({ name: profile.storeName ?? p.fullName, address: String(profile.address ?? profile.landmark ?? profile.area ?? "").slice(0, 200),
      latitude: at.lat, longitude: at.lng, geohash: geohash(at), geohash5: geohash(at, 5), sellerUid: uid, active: false, updatedAt: FieldValue.serverTimestamp() });
  }
  return uid;
}

/** Rider onboarding: services offered (passenger rides, parcels incl. bicycle couriers, cargo) and passenger class. */
function riderServices(profile: Record<string, any>) {
  const vehicle = profile.vehicleType ?? null;
  const services = cleanServices(profile.services ?? { parcels: true }, vehicle);
  // Car drivers choose Ordinary or Luxury (Luxury is checked with the vehicle before passenger rides are approved).
  const cls = profile.passengerClass === "luxury" ? "luxury" : "ordinary";
  return { services, passengerClass: services.passenger && vehicle !== "Motorbike" ? cls : null };
}

/**
 * Buyers and riders get their account straight away. Sellers and agents pay the one-time registration fee first:
 * the application is held (validated, secrets hashed), the Lipila prompt goes to their wallet, and the account is
 * created automatically when Lipila confirms the payment (completeRegistration). Returns { token } or { pending }.
 */
export const auth_register = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY], enforceAppCheck: false }, async (req) => {
  const p = await prepareRegistration(req.data ?? {});
  const gs = (v: unknown, n: number) => typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null;
  p.growth = { code: gs(req.data?.referralCode, 16), token: gs(req.data?.growthToken, 40), deviceId: gs(req.data?.deviceId, 80),
    ip: gs(String(req.rawRequest?.headers?.["x-forwarded-for"] ?? req.rawRequest?.ip ?? ""), 60), campaignId: gs(req.data?.growthCampaign, 40) };
  const cfg = await loadConfig();
  const home = p.countryCode === "ZM";
  // Outside Zambia the fee is set per country, in its currency; not set yet = seller and agent sign-up not open there.
  if (!home && FEE_ROLES.includes(p.role) && p.registrationFeeMinor == null)
    throw new HttpsError("failed-precondition", `Seller and agent sign-up isn't open in ${p.countryCode} yet. You can join as a buyer.`, { reason: "role_not_open" });
  const fee = home ? kwachaToNgwee(cfg.sellerRegistrationFee) : (p.registrationFeeMinor ?? 0);
  if (!FEE_ROLES.includes(p.role) || fee <= 0) {
    const uid = await createAccount(p);
    return { token: await token(uid, p.role), uid };
  }
  const wallet = sameCountry(normaliseMsisdn(req.data?.feeWallet), p.msisdn) ?? p.payoutWallet ?? p.msisdn;
  // One live application per number: an older unpaid one is replaced.
  const old = await db.collection("pendingRegistrations").where("msisdn", "==", p.msisdn).where("status", "in", ["AWAITING_PAYMENT", "PAYMENT_FAILED"]).get();
  await Promise.all(old.docs.map((o) => o.ref.update({ status: "SUPERSEDED", updatedAt: FieldValue.serverTimestamp() })));
  const regId = `reg_${randomBytes(8).toString("hex")}`;
  await db.doc(`pendingRegistrations/${regId}`).set({ ...p, status: "AWAITING_PAYMENT", amountNgwee: fee, currency: p.currency ?? "ZMW", walletMsisdn: wallet, attempt: 0, references: [], statusChecks: 0,
    expiresAt: Timestamp.fromMillis(Date.now() + PENDING_HOURS * 3_600_000), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  const started = await chargeRegistration(regId, wallet, 0);
  return { pending: true, regId, amountNgwee: fee, currency: p.currency ?? "ZMW", walletMsisdn: wallet, status: started.ok ? "AWAITING_PAYMENT" : "PAYMENT_FAILED", message: started.message };
});

async function chargeRegistration(regId: string, wallet: string, attempt: number): Promise<{ ok: boolean; message: string | null }> {
  const r = (await db.doc(`pendingRegistrations/${regId}`).get()).data()!;
  const ref = `SELO-REG-${regId}${attempt ? `-R${attempt}` : ""}`;
  await db.doc(`registrationFees/${ref}`).set({ regId, uid: null, msisdn: r.msisdn, amountNgwee: r.amountNgwee, currency: r.currency ?? "ZMW", walletMsisdn: wallet, status: "PENDING", createdAt: FieldValue.serverTimestamp() });
  const res = await lipila.collect(ref, r.amountNgwee, wallet, "SeloNaChipa registration fee", r.currency ?? "ZMW").catch(() => ({ ok: false, status: 0 }));
  const message = res.ok ? null : `${operatorLabel(wallet)} couldn't start the payment. Try again or pay with another number.`;
  await db.doc(`pendingRegistrations/${regId}`).update({ status: res.ok ? "AWAITING_PAYMENT" : "PAYMENT_FAILED", attempt, walletMsisdn: wallet, currentRef: ref,
    references: FieldValue.arrayUnion(ref), paymentMessage: message, updatedAt: FieldValue.serverTimestamp() });
  return { ok: res.ok, message };
}

/** Lipila confirmed (or declined) a registration fee. Called from processLipilaEvent for SELO-REG-reg_… references. */
export async function onRegistrationPayment(ref: string, ok: boolean, status: string, message?: string) {
  const fee = (await db.doc(`registrationFees/${ref}`).get()).data();
  if (!fee?.regId) return false;
  const pref = db.doc(`pendingRegistrations/${fee.regId}`);
  if (!ok) {
    await db.doc(`registrationFees/${ref}`).update({ status: "FAILED" });
    await db.runTransaction(async (tx) => {
      const r = (await tx.get(pref)).data();
      if (r?.status === "AWAITING_PAYMENT" && r.currentRef === ref)
        tx.update(pref, { status: "PAYMENT_FAILED", paymentMessage: collectionFailureReason(status, message, r.walletMsisdn), updatedAt: FieldValue.serverTimestamp() });
    });
    return true;
  }
  // Claim the completion once, even if Lipila calls twice or the app's status check races the callback.
  const claim = await db.runTransaction(async (tx) => {
    const r = (await tx.get(pref)).data();
    if (!r || !["AWAITING_PAYMENT", "PAYMENT_FAILED", "SUPERSEDED", "EXPIRED"].includes(r.status)) return null;
    tx.update(pref, { status: "CREATING", paidRef: ref, updatedAt: FieldValue.serverTimestamp() });
    return r as unknown as Prepared & { amountNgwee: number; walletMsisdn: string };
  });
  await db.doc(`registrationFees/${ref}`).update({ status: "PAID" });
  if (!claim) {
    // Paid twice (another attempt already created the account): send this payment back.
    const { disburse } = await import("./escrow");
    await disburse(`SELO-REGREF-${ref}`, "registration_refund", "", fee.amountNgwee, fee.walletMsisdn, undefined, { currency: fee.currency ?? "ZMW" }).catch(() => undefined);
    return true;
  }
  try {
    const uid = await createAccount(claim, { registrationFeeRef: ref, registrationFeePaidAt: FieldValue.serverTimestamp() });
    await pref.update({ status: "COMPLETED", uid, pinHash: FieldValue.delete(), answerHashes: FieldValue.delete(), completedAt: FieldValue.serverTimestamp() });
    await db.doc(`registrationFees/${ref}`).update({ uid });
    await (await import("./payments/receipts")).issueReceipt({ reference: ref, kind: "registration", refId: ref, payerUid: uid, payerName: claim.profile.storeName ?? claim.fullName,
      payerMsisdn: claim.msisdn, onBehalfOf: { type: "selonachipa", name: "SeloNaChipa" },
      lines: [{ label: `${claim.role === "AGENT" ? "Agent" : "Seller"} registration fee (one-time)`, amountNgwee: claim.amountNgwee }],
      totalNgwee: claim.amountNgwee, walletMsisdn: fee.walletMsisdn ?? "", currency: claim.currency ?? "ZMW" }).catch(() => undefined);
  } catch (e) {
    // Number or ID registered by someone else after this application: refund the fee in full.
    const why = e instanceof HttpsError ? e.message : "We couldn't create your account.";
    const cur = claim.currency ?? "ZMW";
    const amt = cur === "ZMW" ? `K${(claim.amountNgwee / 100).toFixed(0)}` : `${cur} ${(claim.amountNgwee / 10 ** Number(claim.precision ?? 2)).toFixed(0)}`;
    await pref.update({ status: "FAILED", paymentMessage: `${why} Your ${amt} is being refunded.`, updatedAt: FieldValue.serverTimestamp() });
    const { disburse } = await import("./escrow");
    await disburse(`SELO-REGREF-${ref}`, "registration_refund", "", claim.amountNgwee, fee.walletMsisdn, undefined, { currency: cur }).catch(() => undefined);
  }
  return true;
}

/** The app polls this while the buyer approves the prompt; the PIN proves it's the applicant. Returns a sign-in token once created. */
export const auth_registrationStatus = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY], enforceAppCheck: false }, async (req) => {
  const regId = str(req.data?.regId, "registration", 40);
  const ref = db.doc(`pendingRegistrations/${regId}`);
  const r = (await ref.get()).data();
  if (!r) throw new HttpsError("not-found", "Registration not found. Start again.");
  if ((r.statusChecks ?? 0) > STATUS_POLL_CAP) throw new HttpsError("resource-exhausted", "Too many checks. Log in once your payment is approved.");
  await ref.update({ statusChecks: FieldValue.increment(1) });
  if (r.status === "COMPLETED") {
    const sec = (await db.doc(`users/${r.uid}/private/security`).get()).data();
    if (!sec || !(await bcrypt.compare(String(req.data?.pin ?? ""), sec.pinHash))) throw new HttpsError("permission-denied", "Incorrect PIN.");
    return { status: "COMPLETED", token: await token(r.uid, r.role), uid: r.uid };
  }
  if (!r.pinHash || !(await bcrypt.compare(String(req.data?.pin ?? ""), r.pinHash))) throw new HttpsError("permission-denied", "Incorrect PIN.");
  if (r.status === "AWAITING_PAYMENT" && (r.expiresAt as Timestamp).toMillis() < Date.now()) {
    await ref.update({ status: "EXPIRED" });
    return { status: "EXPIRED", message: "This application expired. Submit again to get a new payment prompt." };
  }
  // No callback yet after 20 s: ask Lipila directly, so a missed callback never leaves the applicant waiting.
  const age = Date.now() - ((r.updatedAt as Timestamp | undefined)?.toMillis() ?? Date.now());
  if (r.status === "AWAITING_PAYMENT" && r.currentRef && age > 20_000) {
    const st = await lipila.status("collection", r.currentRef).catch(() => null);
    if (st) { const { processLipilaEvent } = await import("./escrow"); await processLipilaEvent(r.currentRef, st.status, st.message, st.raw).catch(() => undefined); }
    const again = (await ref.get()).data()!;
    if (again.status === "COMPLETED") return { status: "COMPLETED", token: await token(again.uid, again.role), uid: again.uid };
    return { status: again.status, message: again.paymentMessage ?? null };
  }
  return { status: r.status, message: r.paymentMessage ?? null, walletMsisdn: r.walletMsisdn };
});

/** Payment declined, timed out or expired: send a new prompt, optionally to another number. */
export const auth_retryRegistrationPayment = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY], enforceAppCheck: false }, async (req) => {
  const regId = str(req.data?.regId, "registration", 40);
  const ref = db.doc(`pendingRegistrations/${regId}`);
  const r = (await ref.get()).data();
  if (!r || !r.pinHash || !(await bcrypt.compare(String(req.data?.pin ?? ""), r.pinHash))) throw new HttpsError("permission-denied", "Incorrect PIN.");
  if (!["PAYMENT_FAILED", "EXPIRED", "AWAITING_PAYMENT"].includes(r.status)) throw new HttpsError("failed-precondition", r.status === "COMPLETED" ? "Your account is already created. Log in." : "Start the registration again.");
  if ((r.attempt ?? 0) >= 5) throw new HttpsError("resource-exhausted", "Too many payment attempts. Submit the registration again.");
  const wallet = sameCountry(normaliseMsisdn(req.data?.walletMsisdn), r.msisdn) ?? r.walletMsisdn;
  await ref.update({ expiresAt: Timestamp.fromMillis(Date.now() + PENDING_HOURS * 3_600_000) });
  const res = await chargeRegistration(regId, wallet, (r.attempt ?? 0) + 1);
  return { status: res.ok ? "AWAITING_PAYMENT" : "PAYMENT_FAILED", message: res.message, walletMsisdn: wallet };
});

export const auth_loginWithPin = onCall(async (req) => {
  const msisdn = normaliseMsisdn(req.data?.msisdn);
  const generic = "Incorrect number or PIN.";
  if (!msisdn || typeof req.data?.pin !== "string") throw new HttpsError("invalid-argument", generic);
  const idx = await db.doc(`msisdnIndex/${msisdn}`).get();
  if (!idx.exists) throw new HttpsError("unauthenticated", generic);
  const uid = String(idx.get("uid") ?? "");
  const cfg = await loadConfig();
  const secRef = db.doc(`users/${uid}/private/security`);
  const [secSnap, userSnap] = uid ? await Promise.all([secRef.get(), db.doc(`users/${uid}`).get()]) : [null, null];
  const sec = secSnap?.data();
  if (idx.get("lite") === true) throw new HttpsError("failed-precondition", "You used this number to buy with a Selo Escrow link. Tap Sign up and use this number to set your PIN; your orders stay with you.", { reason: "lite_account" });
  if (typeof sec?.pinHash !== "string" || !userSnap?.exists) {
    logger.error("login: account records incomplete", { uid, security: !!sec, pin: typeof sec?.pinHash, profile: !!userSnap?.exists });
    throw new HttpsError("failed-precondition", "Your account setup didn't finish. Contact SeloNaChipa support and we'll fix it.");
  }
  const user = userSnap.data()!;
  const role = (idx.get("role") ?? user.role) as AppRole;
  const lockedMs = toMillis(sec.pinLockedUntil);
  if (lockedMs > Date.now())
    throw new HttpsError("resource-exhausted", `Too many attempts. Locked until ${new Date(lockedMs).toLocaleTimeString("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit" })}.`);
  if (user.accountStatus === "SUSPENDED") throw new HttpsError("permission-denied", "This account is suspended. Contact support.");
  if (user.accountStatus === "DELETING" || user.accountStatus === "DELETED") throw new HttpsError("unauthenticated", generic);

  // Guardian distress PIN: signs in exactly like the real PIN (normal home screen) and quietly raises a silent incident.
  const pinOk = await bcrypt.compare(req.data.pin, sec.pinHash);
  const distress = !pinOk && await (await import("./guardian")).isDistressPin(uid, req.data.pin, sec, user).catch(() => false);
  if (distress) {
    const loc = req.data?.location;
    await (await import("./guardian")).raiseIncident({ uid, kind: "distress_pin", lat: loc?.lat ?? null, lng: loc?.lng ?? null, accuracy: Number(loc?.accuracy) || null, source: "login" })
      .catch((e) => logger.error("distress incident failed", { uid, error: String(e) }));
  }
  if (!pinOk && !distress) {
    const failed = (Number(sec.failedPinAttempts) || 0) + 1;
    const lock = failed >= cfg.pinMaxAttempts;
    await secRef.update({ failedPinAttempts: lock ? 0 : failed, pinLockedUntil: lock ? minutes(cfg.pinLockMinutes) : null });
    if (lock) await securityEvent("PIN_LOCKOUT", { uid, msisdn });
    throw new HttpsError("unauthenticated", lock ? `Too many attempts. Locked for ${cfg.pinLockMinutes} minutes.`
      : `${generic} ${cfg.pinMaxAttempts - failed} attempts left.`);
  }
  await secRef.update({ failedPinAttempts: 0, pinLockedUntil: null });
  // A deletion asked for without the PIN is waiting: the owner is back, so the account stays.
  if (user.deletionDueAtMs) await (await import("./accountDeletion")).cancelScheduled(uid, "login").catch((e) => logger.error("login: scheduled deletion not cancelled", { uid, error: String(e) }));
  await ensureAuthUser(uid, role, user.fullName, user.accountStatus !== "SUSPENDED");
  // A temporary PIN (sent by email to a new Territory Partner): valid for a limited time, on the partner dashboard only,
  // and the only thing it allows is setting their own PIN (auth_changePin).
  if (sec.mustChangePin === true) {
    if (Number(sec.tempPinExpiresMs ?? 0) < Date.now()) throw new HttpsError("failed-precondition", "Your temporary PIN has expired. Contact the SeloNaChipa Partnership Team for a new one.");
    if (req.data?.surface !== "business_web") throw new HttpsError("failed-precondition", "Sign in to your partner dashboard at selonachipa.com/business first to set your own PIN.");
    await securityEvent("LOGIN_TEMP_PIN", { uid, ip: req.rawRequest.ip ?? null }).catch(() => undefined);
    return { token: await token(uid, role, undefined, true), mustChangePin: true };
  }
  // Restaurant headquarters on the web: staff with an active restaurant membership sign in on a browser without
  // signing their phone out. Everyone else keeps the one-device rule.
  // Business portal (corporate logistics, courier companies, courier customers): any account may sign in on the web
  // without signing the phone out — applicants and invited staff aren't members yet. Access to each organisation
  // is still checked on every call.
  if (req.data?.surface === "business_web") {
    await securityEvent("LOGIN_BUSINESS_WEB", { uid, ip: req.rawRequest.ip ?? null }).catch(() => undefined);
    return { token: await token(uid, role) };
  }
  if (req.data?.surface === "merchant_web") {
    const ms = await db.collection("orgMembers").where("uid", "==", uid).where("status", "==", "active").limit(1).get();
    if (ms.empty) throw new HttpsError("permission-denied", "This number isn't staff of any restaurant on SeloNaChipa.");
    await securityEvent("LOGIN_MERCHANT_WEB", { uid, ip: req.rawRequest.ip ?? null });
    return { token: await token(uid, role) };
  }
  // One phone per account: this login becomes the account's phone session (users/{uid}.phoneSession, server-written).
  // Any other phone sees the new id and signs itself out within seconds. Web sessions (restaurant headquarters,
  // business portal) are NOT ended: revoking all tokens here used to log those out the next time a button talked to
  // the server. PIN reset and admin suspension still end every session.
  const sid = randomBytes(12).toString("base64url");
  await db.doc(`users/${uid}`).update({ lastLoginAt: FieldValue.serverTimestamp(), phoneSession: { sid, at: FieldValue.serverTimestamp() } })
    .catch((e) => logger.error("login: session write failed", { uid, error: String(e) }));
  await securityEvent("LOGIN", { uid, ip: req.rawRequest.ip ?? null }).catch(() => undefined);
  return { token: await token(uid, role, sid) };
});

/** Returns the user's own 3 questions. Unknown numbers get 3 plausible questions so numbers can't be enumerated. */
export const auth_getRecoveryQuestions = onCall(async (req) => {
  const msisdn = normaliseMsisdn(req.data?.msisdn);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter a valid number.");
  const bank = await questionBank();
  const text = (id: string) => bank.find((b) => b.id === id)?.text ?? SECURITY_QUESTION_BANK[id] ?? id;
  const idx = await db.doc(`msisdnIndex/${msisdn}`).get();
  if (!idx.exists) {
    const h = parseInt(sha256(msisdn).slice(0, 8), 16);
    const pick = [0, 1, 2].map((i) => bank[(h + i * 5) % bank.length]);
    return { hasQuestions: true, questions: pick.map((b) => ({ id: b.id, text: b.text })) };
  }
  const sec = (await db.doc(`users/${idx.get("uid")}/private/security`).get()).data();
  const qs = (sec?.securityQuestions ?? []) as { questionId: string }[];
  if (qs.length < 3) return { hasQuestions: false };
  return { hasQuestions: true, questions: qs.map((q) => ({ id: q.questionId, text: text(q.questionId) })) };
});

export const auth_verifySecurityAnswers = onCall(async (req) => {
  const msisdn = normaliseMsisdn(req.data?.msisdn);
  const answers = (req.data?.answers ?? []) as { questionId: string; answer: string }[];
  const fail = "One or more answers did not match. Try again.";
  if (!msisdn || answers.length !== 3) throw new HttpsError("invalid-argument", fail);
  const idx = await db.doc(`msisdnIndex/${msisdn}`).get();
  if (!idx.exists) { await bcrypt.hash("timing-equaliser", 12); throw new HttpsError("permission-denied", fail); }
  const uid = idx.get("uid") as string;
  const cfg = await loadConfig();
  const secRef = db.doc(`users/${uid}/private/security`);
  const sec = (await secRef.get()).data()!;
  const lockedUntil = sec.sqLockedUntil as Timestamp | null;
  if (lockedUntil && lockedUntil.toMillis() > Date.now())
    throw new HttpsError("resource-exhausted", `Too many failed attempts. Try again in ${Math.ceil((lockedUntil.toMillis() - Date.now()) / 60000)} minutes. If you are still locked out, contact support.`);

  const stored = sec.securityQuestions as { questionId: string; answerHash: string }[];
  const results = await Promise.all(stored.map((s) => {
    const a = answers.find((x) => x.questionId === s.questionId);
    return bcrypt.compare(normaliseAnswer(String(a?.answer ?? "")), s.answerHash);
  }));
  if (!results.every(Boolean)) {
    const windowStart = sec.sqWindowStart as Timestamp | null;
    const fresh = !windowStart || Date.now() - windowStart.toMillis() > cfg.sqLockMinutes * 60_000;
    const attempts = (fresh ? 0 : sec.sqAttempts ?? 0) + 1;
    const lock = attempts >= cfg.sqMaxAttempts;
    await secRef.update({ sqAttempts: lock ? 0 : attempts, sqWindowStart: fresh ? Timestamp.now() : windowStart,
      sqLockedUntil: lock ? minutes(cfg.sqLockMinutes) : null });
    if (lock) await securityEvent("SECURITY_QUESTION_LOCKOUT", { uid, msisdn, ip: req.rawRequest.ip ?? null });
    throw new HttpsError("permission-denied", lock ? `Too many failed attempts. Try again in ${cfg.sqLockMinutes} minutes.` : fail);
  }
  const raw = randomBytes(24).toString("hex");
  await secRef.update({ sqAttempts: 0, sqWindowStart: null, sqLockedUntil: null, resetTokenHash: sha256(raw), resetTokenExpires: minutes(10) });
  return { resetToken: `${uid}.${raw}` };
});

export const auth_resetPin = onCall(async (req) => {
  const [uid, raw] = String(req.data?.resetToken ?? "").split(".");
  const pinErr = pinProblem(req.data?.pin);
  if (pinErr) throw new HttpsError("invalid-argument", pinErr);
  if (!uid || !raw) throw new HttpsError("permission-denied", "Reset link expired. Start again.");
  const secRef = db.doc(`users/${uid}/private/security`);
  await db.runTransaction(async (tx) => {
    const sec = (await tx.get(secRef)).data();
    const exp = sec?.resetTokenExpires as Timestamp | undefined;
    if (!sec || sec.resetTokenHash !== sha256(raw) || !exp || exp.toMillis() < Date.now())
      throw new HttpsError("permission-denied", "Reset expired. Start again.");
    tx.update(secRef, { pinHash: await bcrypt.hash(req.data.pin, 12), resetTokenHash: FieldValue.delete(), resetTokenExpires: FieldValue.delete(),
      failedPinAttempts: 0, pinLockedUntil: null });
  });
  await ensureAuthUser(uid, (await db.doc(`users/${uid}`).get()).get("role"));
  await getAuth().revokeRefreshTokens(uid);
  await securityEvent("PIN_RESET", { uid });
  return { ok: true };
});

export const auth_changePin = onCall(async (req) => {
  const uid = req.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Please log in again.");
  const pinErr = pinProblem(req.data?.newPin);
  if (pinErr) throw new HttpsError("invalid-argument", pinErr);
  const secRef = db.doc(`users/${uid}/private/security`);
  const sec = (await secRef.get()).data()!;
  if (!(await bcrypt.compare(String(req.data?.currentPin ?? ""), sec.pinHash))) throw new HttpsError("permission-denied", "Current PIN is incorrect.");
  if (req.data.newPin === req.data.currentPin) throw new HttpsError("invalid-argument", "Choose a PIN different from the temporary one.");
  await secRef.update({ pinHash: await bcrypt.hash(req.data.newPin, 12), mustChangePin: FieldValue.delete(), tempPinExpiresMs: FieldValue.delete() });
  await securityEvent("PIN_CHANGED", { uid });
  return { ok: true };
});

/** Records uploaded KYC image paths (kyc/{uid}/...) and puts the user in the compliance queue. */
export const auth_submitKyc = onCall(async (req) => {
  const { uid, role } = requireUser(req);
  const docs = (req.data?.documents ?? {}) as Record<string, string>;
  if (Object.values(docs).some((p) => !String(p).startsWith(`/kyc/${uid}/`) && !String(p).startsWith(`kyc/${uid}/`)))
    throw new HttpsError("invalid-argument", "Invalid document path.");
  if (!Object.keys(docs).length) throw new HttpsError("invalid-argument", "Add at least one document.");
  const prev = ((await db.doc(`users/${uid}/private/kyc`).get()).get("documents") ?? {}) as Record<string, string>;
  const all = { ...prev, ...docs }; // a re-upload replaces only the documents sent again
  await db.doc(`users/${uid}/private/kyc`).set({ documents: all, submittedAt: FieldValue.serverTimestamp() }, { merge: true });
  await db.doc(`kycQueue/${uid}`).set({ uid, role, status: "PENDING", documents: Object.keys(all), submittedAt: FieldValue.serverTimestamp(), reason: null }, { merge: true });
  const u = (await db.doc(`users/${uid}`).get()).data();
  if (u && u.kycStatus !== "VERIFIED") await db.doc(`users/${uid}`).update({ kycStatus: "SUBMITTED", kycReason: null });
  // Riders and drivers: the captured sign-up selfie becomes their profile picture (kept private documents stay private).
  if ((role === "RIDER" || u?.role === "RIDER") && (docs.portrait || docs.selfie)) await (await import("./riderPhoto")).ensureRiderPhoto(uid);
  return { ok: true };
});

export const user_registerFcmToken = onCall(async (req) => {
  const { uid } = requireUser(req);
  const t = str(req.data?.token, "token", 400);
  // App versions with the ringing job alert say so; their job offers come as full-screen alerts with the Selo ring.
  await db.doc(`users/${uid}/private/devices`).set({ fcmTokens: FieldValue.arrayUnion(t),
    jobAlertTokens: req.data?.jobAlerts === true ? FieldValue.arrayUnion(t) : FieldValue.arrayRemove(t) }, { merge: true });
  return { ok: true };
});

/** Called on logout so a shared or handed-over phone stops getting the previous user's pushes. */
export const user_unregisterFcmToken = onCall(async (req) => {
  const { uid } = requireUser(req);
  const t = str(req.data?.token, "token", 400);
  await db.doc(`users/${uid}/private/devices`).set({ fcmTokens: FieldValue.arrayRemove(t), jobAlertTokens: FieldValue.arrayRemove(t) }, { merge: true });
  // Logout: a rider shows as offline on the live map straight away (last position kept), unless a job is in progress.
  if (req.auth?.token?.role === "RIDER" && !((await db.doc(`riderPresence/${uid}`).get()).get("activeCount") > 0))
    await (await import("./geozones/ingest")).markRiderOffline(uid, "logout").catch(() => undefined);
  return { ok: true };
});


/** Sign-up identity: NRC (XXXXXX/XX/X), passport or driver's licence. Returns an error message or the cleaned ID. */
/** TPIN (ZRA Taxpayer Identification Number): exactly 10 digits — no letters, spaces or symbols. */
export const TPIN_RE = /^\d{10}$/;
export const tpinProblem = (v: unknown) => (TPIN_RE.test(String(v ?? "").trim()) ? null : "Enter the 10-digit TPIN (numbers only, no letters or spaces).");

export const isCorporate = (p: Record<string, unknown>) => /corporate/i.test(String(p.businessType ?? ""));

/**
 * Corporate sellers and agencies are identified by the company, not a person: organisation name, PACRA registration
 * number, 10-digit TPIN and registered address. The registration number is the unique identity.
 */
export function corporateOf(p: Record<string, unknown>): string | { idType: string; idNumber: string; key: string } {
  const name = String(p.storeName ?? "").trim(), reg = String(p.regNumber ?? "").trim().toUpperCase(), tpin = String(p.tpin ?? "").trim();
  if (name.length < 2) return "Enter the registered name of the organisation.";
  if (!/^[A-Z0-9/-]{5,20}$/.test(reg)) return "Enter the company registration number as on the PACRA certificate (5–20 letters and digits).";
  if (tpinProblem(tpin)) return "Enter the organisation's 10-digit TPIN (numbers only, no letters or spaces).";
  if (String(p.regAddress ?? "").trim().length < 5) return "Enter the organisation's registered address.";
  return { idType: "Company registration", idNumber: reg, key: `CompanyReg_${reg.replace(/\W/g, "")}` };
}

export function identityOf(p: Record<string, unknown>, role?: string): string | { idType: string; idNumber: string; key: string } {
  if ((role === "SELLER" || role === "AGENT") && isCorporate(p)) return corporateOf(p);
  if (role === "AGENT" && String(p.idType ?? "NRC") !== "NRC") return "Agents sign up with their NRC.";
  const type = String(p.idType ?? (p.nrc ? "NRC" : ""));
  const raw = String(p.idNumber ?? p.nrc ?? "").trim().toUpperCase();
  if (!["NRC", "Passport", "Driver's licence"].includes(type)) return "Choose your ID type: NRC, passport or driver's licence.";
  if (!raw) return `Enter your ${type} number.`;
  if (type === "NRC" && !/^\d{6}\/\d{2}\/\d$/.test(raw)) return "Enter your NRC number as XXXXXX/XX/X (for example 123456/78/1).";
  if (type === "Passport" && !/^[A-Z0-9]{6,9}$/.test(raw)) return "Enter your passport number as printed (6–9 letters and digits, e.g. ZN123456).";
  if (type === "Driver's licence" && !/^[A-Z0-9-]{5,15}$/.test(raw)) return "Enter your driver's licence number as printed (5–15 letters and digits).";
  return { idType: type, idNumber: raw, key: `${type.replace(/\W/g, "")}_${raw.replace(/\W/g, "")}` };
}
