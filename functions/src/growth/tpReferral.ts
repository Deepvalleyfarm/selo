/**
 * Growth Network — Territory Partner Acquisition (referral commissions on partner platform fees).
 *
 * Reuses the Growth Network identity (the member's one referral code and growth profile), its wallet document and its
 * append-only ledger (growthWalletTx, category "tp_referral"), its risk records and audit log. Nothing here touches the
 * marketplace reward balances (credits): partner-referral commissions live in their own per-currency buckets on the
 * same wallet (growthWallets/{uid}.tp.{CUR}) because, unlike marketplace credits, they are paid out to mobile money.
 *
 * Collections (server-only; clients read through the callables):
 *   tpConfig/main (+ /versions/{n})      programme settings, versioned; changes apply to payments cleared after them
 *   tpReferrals/{partnerUid}             attribution: first valid referral, created once (tx.create), admin changes audited
 *   tpCommissions/{paymentReference}     one per cleared franchise payment (idempotent by the payment reference)
 *   tpPayouts/{id}                       referrer payouts (Lipila disbursement SELO-TPR-…)
 *   tpStats/visits                       link visits
 *
 * Triggers: onFranchisePayment → tpOnPayment(reference); partner approval/activation/rejection → tpStageChanged;
 * finance records a refund/chargeback → tpReversePayment; daily job → maturities (PENDING/APPROVED → PAYABLE).
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall } from "../activity";
import { db, LIPILA_API_KEY, SMS_SECRETS } from "../config";
import { normaliseMsisdn } from "../domain";
import { lipila } from "../lipila";
import { notify, requireUser } from "../util";
import { requireScopedAdmin } from "../franchise/scope";
import { normaliseCode } from "./core";
import { BASE_URL } from "./attribution";
import { C as G, ensureProfile, growthAudit, riskEvent, uidForCode } from "./store";
import {
  businessMetrics, commissionFor, relationshipSignals, referrerProblem, reversalFor, TP_CATEGORIES, TP_REASON_HELP, TP_STATUS_HELP, TP_TRANSITIONS,
  tpCategoryOf, tpConfigProblems, tpWithDefaults, type FeeKind, type TpConfig,
} from "./tpCore";

const PARTNER_KIND = "territory_partner";
export const CAMPAIGN = "tp_acquisition";
const LARGE_PAYOUT_MINOR = 5_000_000;

const T = {
  config: () => db.doc("tpConfig/main"),
  version: (n: number) => db.doc(`tpConfig/main/versions/${n}`),
  referral: (partnerUid: string) => db.doc(`tpReferrals/${partnerUid}`),
  referrals: () => db.collection("tpReferrals"),
  commission: (ref: string) => db.doc(`tpCommissions/${ref}`),
  commissions: () => db.collection("tpCommissions"),
  payout: (id: string) => db.doc(`tpPayouts/${id}`),
  payouts: () => db.collection("tpPayouts"),
  stats: () => db.doc("tpStats/visits"),
};

const str = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
const money = (minor: number, cur: string) => `${cur === "ZMW" ? "K" : `${cur} `}${(minor / 100).toFixed(2)}`;
const shortName = (v: unknown) => { const p = String(v ?? "").trim().split(/\s+/); return p[0] ? `${p[0]}${p[1] ? ` ${p[1][0]}.` : ""}` : "Partner"; };
export const tpLinkFor = (code: string) => `${BASE_URL}/business/?tpref=${encodeURIComponent(code)}#partner`;

/* ------------------------------------------------------------------ config */

let cache: { at: number; cfg: TpConfig } | null = null;
export async function tpConfig(fresh = false): Promise<TpConfig> {
  if (!fresh && cache && Date.now() - cache.at < 15_000) return cache.cfg;
  const cfg = tpWithDefaults((await T.config().get()).data());
  cache = { at: Date.now(), cfg };
  return cfg;
}
export const clearTpCache = () => { cache = null; };

/* ------------------------------------------------------------------ wallet (same wallet doc, per-currency partner-referral buckets) */

type Bucket = "pending" | "withheld" | "payable" | "requested" | "paid" | "reversed" | "debt";
/** Apply deltas to growthWallets/{uid}.tp.{cur} and append the matching growthWalletTx row (inside the caller's transaction, after its reads). */
function tpMove(tx: Transaction, uid: string, cur: string, type: string, delta: Partial<Record<Bucket, number>>, refs: Record<string, unknown> = {}) {
  const inc: Record<string, unknown> = {};
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(delta)) if (v) { inc[`${k}Minor`] = FieldValue.increment(v); clean[k] = v; }
  if (!Object.keys(clean).length) return;
  tx.set(G.wallet(uid), { uid, tp: { [cur]: inc }, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  tx.set(G.walletTx(), { uid, type, category: "tp_referral", currency: cur, delta: clean, amountMinor: Math.abs(Object.values(clean)[0] ?? 0), ...refs, at: FieldValue.serverTimestamp() });
}
/** What's left of a commission in its wallet bucket: amount − reversed − debt already offset against it. */
const live = (c: Record<string, any>) => Math.max(0, Number(c.amountMinor ?? 0) - Number(c.reversedMinor ?? 0) - Number(c.debtOffsetMinor ?? 0));
/** Which wallet bucket a commission's (unreversed) amount sits in for a status. */
const bucketOf = (status: string): Bucket | null =>
  ["PENDING", "HELD_REVIEW", "APPROVED"].includes(status) ? "pending" : ["WITHHELD", "DISPUTED"].includes(status) ? "withheld"
    : status === "PAYABLE" ? "payable" : status === "REQUESTED" ? "requested" : status === "PAID" ? "paid" : null;

/* ------------------------------------------------------------------ attribution */

async function referrerFacts(uid: string) {
  const [u, p, r] = await Promise.all([db.doc(`users/${uid}`).get(), G.profile(uid).get(), G.risk(uid).get()]);
  return { uid, exists: u.exists, user: u.data() ?? {}, status: u.get("accountStatus") ?? "ACTIVE", role: u.get("role") ?? "BUYER", kycVerified: u.get("kycStatus") === "VERIFIED",
    termsVersion: p.get("tpTermsVersion") ?? null, growthDisqualified: !!p.get("disqualified"), linkDisabled: !!p.get("linkDisabled"), risk: r.get("level") ?? "low" };
}

async function identityOf(uid: string, extra: { nationalId?: string | null; payoutMsisdn?: string | null } = {}) {
  const [u, s] = await Promise.all([db.doc(`users/${uid}`).get(), db.doc(`growthSignals/${uid}`).get()]);
  return { uid, msisdn: u.get("msisdn") ?? null, nationalId: extra.nationalId ?? u.get("idNumber") ?? u.get("nrc") ?? null, payoutMsisdn: extra.payoutMsisdn ?? u.get("payoutWallet") ?? null,
    deviceHashes: (s.get("deviceHashes") ?? []) as string[], ipHashes: (s.get("ipHashes") ?? []) as string[] };
}

/** Has this person already been a Territory Partner (owner/member of a partner organisation or an activated application)? */
async function existingPartner(partnerUid: string, exceptApplicationId?: string | null): Promise<boolean> {
  const [mem, apps] = await Promise.all([
    db.collection("orgMembers").where("uid", "==", partnerUid).where("kind", "==", PARTNER_KIND).limit(5).get(),
    db.collection("franchiseApplications").where("applicantUid", "==", partnerUid).limit(20).get(),
  ]);
  const appOrgs = new Set(apps.docs.filter((d) => d.id === exceptApplicationId).map((d) => d.get("orgId")).filter(Boolean));
  if (mem.docs.some((m) => !appOrgs.has(m.get("orgId")))) return true;
  return apps.docs.some((d) => d.id !== exceptApplicationId && d.get("status") === "ACTIVATED");
}

/**
 * Record the referral of a prospective partner (at the start of registration). First valid referral wins and can't be
 * overwritten; a bad code never blocks the application. Returns the referral status recorded, or null.
 */
export async function tpAttribute(partnerUid: string, codeIn: unknown, ctx: { applicationId?: string | null; source: "code" | "link" | "admin"; nationalId?: string | null;
  countryCode?: string | null; territoryNames?: string[]; by?: string; reason?: string }): Promise<string | null> {
  const code = normaliseCode(codeIn);
  if (!code) return null;
  const ref = T.referral(partnerUid);
  if ((await ref.get()).exists) return "exists";
  const c = await uidForCode(code);
  if (!c || c.disabled) { if (c?.disabled) await riskEvent(c.uid, "tp_disabled_link_used", "low", { partnerUid }).catch(() => undefined); return null; }
  const cfg = await tpConfig();
  const f = await referrerFacts(c.uid);
  const problem = referrerProblem(f, cfg);
  // Terms are needed to hold a link; an admin attribution records the referral but the referrer still needs eligibility at payment time.
  if (problem && !(ctx.source === "admin" && problem === "referrer_terms_missing")) return null;
  const [refId, partnerId] = await Promise.all([identityOf(c.uid), identityOf(partnerUid, { nationalId: ctx.nationalId ?? null })]);
  // A referrer who is a member of the partner organisation is caught once the organisation exists (evaluate).
  const rel = relationshipSignals(refId, { ...partnerId, orgMemberUids: [] });
  const notNew = await existingPartner(partnerUid, ctx.applicationId ?? null);
  const status = rel.level === "block" ? "BLOCKED" : notNew ? "NOT_NEW" : "ACTIVE";
  const now = Date.now();
  const doc = {
    partnerUid, referrerUid: c.uid, referrerCategory: tpCategoryOf(f.user), code, campaign: CAMPAIGN, source: ctx.source, originalSource: { code, source: ctx.source, atMs: now },
    applicationId: ctx.applicationId ?? null, orgId: null, subscriptionId: null, extraSubscriptionIds: [], countryCode: ctx.countryCode ?? null, territoryNames: ctx.territoryNames ?? [],
    partnerDisplay: shortName((await db.doc(`users/${partnerUid}`).get()).get("fullName")), status, stage: "ONBOARDING", relationship: rel,
    registeredAtMs: now, verifiedAtMs: null, approvedAtMs: null, activatedAtMs: null, firstPaymentAtMs: null, windowStartMs: null,
    earned: {}, feesCollected: {}, history: ctx.source === "admin" ? [{ action: "admin_attribute", by: ctx.by ?? null, reason: ctx.reason ?? null, atMs: now }] : [],
    createdAt: FieldValue.serverTimestamp(),
  };
  try { await db.runTransaction(async (tx) => { if ((await tx.get(ref)).exists) throw new Error("exists"); tx.create(ref, doc); }); }
  catch (e) { if ((e as Error).message === "exists" || (e as any)?.code === 6) return "exists"; throw e; }
  if (rel.level === "block") await riskEvent(c.uid, "tp_self_referral", "high", { partnerUid, reasons: rel.reasons }).catch(() => undefined);
  else if (rel.level === "review") await riskEvent(c.uid, "tp_related_referral", "medium", { partnerUid, reasons: rel.reasons }).catch(() => undefined);
  if (status === "ACTIVE") await notify(c.uid, "A partner you referred has registered", `${doc.partnerDisplay} started a Territory Partner application with your referral.`, "GROWTH").catch(() => undefined);
  return status;
}

/** Referral commission recipients can't approve or verify their own referred partners. */
export async function assertNotReferrer(adminUid: string, applicantUid: string) {
  const r = await T.referral(applicantUid).get();
  if (r.exists && r.get("referrerUid") === adminUid) throw new HttpsError("permission-denied", "You referred this partner, so another admin must review it.");
}

/** Application/organisation stage changed (verification complete, approved, activated, rejected): stamp it and tell the referrer. */
export async function tpStageChanged(applicantUid: string, stage: "VERIFIED" | "APPROVED" | "ACTIVATED" | "REJECTED", ids: { orgId?: string | null; subscriptionId?: string | null } = {}) {
  const ref = T.referral(applicantUid);
  const r = await ref.get();
  if (!r.exists) return;
  const now = Date.now();
  const upd: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
  if (stage === "VERIFIED" && !r.get("verifiedAtMs")) upd.verifiedAtMs = now;
  if (stage === "APPROVED") { upd.approvedAtMs = r.get("approvedAtMs") ?? now; upd.stage = "APPROVED"; }
  if (stage === "ACTIVATED") { upd.activatedAtMs = r.get("activatedAtMs") ?? now; upd.stage = "ACTIVATED"; }
  if (stage === "REJECTED") upd.stage = "REJECTED";
  if (ids.orgId && !r.get("orgId")) upd.orgId = ids.orgId;
  await ref.update(upd);
  if (r.get("status") === "BLOCKED") return;
  const name = r.get("partnerDisplay") ?? "Your referred partner";
  const msg: Record<string, [string, string]> = {
    VERIFIED: ["Partner verification complete", `${name} has completed verification.`],
    APPROVED: ["Your referred partner was approved", `${name} was approved as a Territory Partner. Commission starts only when they pay their platform fee.`],
    ACTIVATED: ["Your referred partner is active", `${name} has activated their territory.`],
    REJECTED: ["Partner application closed", `${name}'s application wasn't approved, so no commission will be earned.`],
  };
  await notify(r.get("referrerUid"), msg[stage][0], msg[stage][1], "GROWTH").catch(() => undefined);
  if (stage === "ACTIVATED") await processAwaiting(applicantUid);
}

/* ------------------------------------------------------------------ payments → commissions */

/** Resolve the partner person behind a subscription (the applicant, else the organisation owner). */
async function partnerOfSubscription(sub: Record<string, any>): Promise<{ partnerUid: string | null; org: Record<string, any> | null; app: Record<string, any> | null }> {
  const org = sub.partnerOrgId ? (await db.doc(`orgs/${sub.partnerOrgId}`).get()).data() ?? null : null;
  const app = sub.applicationId ? (await db.doc(`franchiseApplications/${sub.applicationId}`).get()).data() ?? null : null;
  return { partnerUid: app?.applicantUid ?? org?.ownerUid ?? null, org, app };
}

/**
 * A franchise subscription payment cleared (called after onFranchisePayment commits). Idempotent by the payment
 * reference: webhook retries and duplicate callbacks can never create a second commission.
 */
export async function tpOnPayment(reference: string): Promise<string> {
  const led = (await db.doc(`franchiseLedger/${reference}`).get()).data();
  if (!led || led.type !== "subscription_payment") return "no_payment";
  if ((await T.commission(reference).get()).exists) return "duplicate";
  const subSnap = await db.doc(`franchiseSubscriptions/${led.subscriptionId}`).get();
  const sub = subSnap.data();
  if (!sub) return "no_subscription";
  const { partnerUid, org } = await partnerOfSubscription(sub);
  if (!partnerUid) return "no_partner";
  const rSnap = await T.referral(partnerUid).get();
  if (!rSnap.exists) return "no_referral";
  const inv = (await db.doc(`franchiseSubscriptions/${led.subscriptionId}/invoices/${led.invoiceId}`).get()).data() ?? {};
  const members = (await db.collection("orgMembers").where("orgId", "==", sub.partnerOrgId).get()).docs.map((d) => d.get("uid") as string);
  return evaluate(reference, led, sub, org, inv, partnerUid, members);
}

async function evaluate(reference: string, led: Record<string, any>, sub: Record<string, any>, org: Record<string, any> | null, inv: Record<string, any>, partnerUid: string, members: string[]): Promise<string> {
  const cfg = await tpConfig(true);
  const facts = await referrerFacts((await T.referral(partnerUid).get()).get("referrerUid"));
  const feeKind: FeeKind = inv.kind === "renewal" ? "renewal" : "initial";
  const nonFee = Math.max(0, Math.round(Number(inv.nonFeeNgwee ?? 0) * (Number(led.amountNgwee) / Math.max(1, Number(inv.totalNgwee ?? led.amountNgwee)))));
  const result = await db.runTransaction(async (tx) => {
    const [cSnap, rSnap] = await Promise.all([tx.get(T.commission(reference)), tx.get(T.referral(partnerUid))]);
    if (cSnap.exists) return "duplicate";
    const r = rSnap.data()!;
    const cur = String(led.currency ?? "ZMW");
    const paidAtMs = Number(led.atMs ?? Date.now());
    const base = { reference, referralId: partnerUid, referrerUid: r.referrerUid, referrerCategory: r.referrerCategory, partnerUid, orgId: sub.partnerOrgId, subscriptionId: led.subscriptionId,
      invoiceId: led.invoiceId, countryCode: led.countryCode ?? sub.countryCode ?? null, territoryNames: r.territoryNames ?? [], currency: cur,
      payment: { amountMinor: Number(led.amountNgwee), netMinor: Number(led.netNgwee), taxMinor: Number(led.taxNgwee ?? 0), nonFeeMinor: nonFee, feeKind, paidAtMs },
      configVersion: cfg.version, reversedMinor: 0, refundedNetMinor: 0, payoutId: null, createdAt: FieldValue.serverTimestamp() };
    const record = (status: string, reason: string, extra: Record<string, unknown> = {}) => {
      tx.create(T.commission(reference), { ...base, amountMinor: 0, status, reason, history: [{ status, atMs: Date.now(), by: "system", reason }], ...extra });
      return status;
    };
    // Who, which subscription, and whether this is still the same acquisition.
    if (members.includes(r.referrerUid) || org?.ownerUid === r.referrerUid) {
      tx.update(rSnap.ref, { status: "BLOCKED", relationship: { level: "block", reasons: [...(r.relationship?.reasons ?? []), "member_of_partner"] } });
      return record("NOT_ELIGIBLE", "referral_blocked");
    }
    if (r.status === "BLOCKED") return record("NOT_ELIGIBLE", "referral_blocked");
    if (r.status === "NOT_NEW") return record("NOT_ELIGIBLE", "not_new_partner");
    if (r.status === "SUSPENDED") return record("NOT_ELIGIBLE", "referral_suspended");
    const acqSub = r.subscriptionId ?? led.subscriptionId;
    if (acqSub !== led.subscriptionId && !(r.extraSubscriptionIds ?? []).includes(led.subscriptionId)) return record("NOT_ELIGIBLE", "other_subscription");
    if (!cfg.enabled) return record("NOT_ELIGIBLE", "programme_off");
    const problem = referrerProblem(facts, { ...cfg, requireTerms: false }); // terms were checked when the link was issued
    if (problem && problem !== "referrer_under_review") return record("NOT_ELIGIBLE", "referrer_ineligible", { referrerProblem: problem });
    // A payment before activation (the first invoice is normally paid before activation) waits for activation.
    const activatedAtMs = r.activatedAtMs ?? (org?.status === "active" ? Number(org.activatedAtMs ?? 0) || null : null);
    if (!activatedAtMs) {
      tx.update(rSnap.ref, { subscriptionId: acqSub });
      return record("AWAITING_ACTIVATION", "awaiting_activation");
    }
    const effectiveAt = Math.max(paidAtMs, activatedAtMs);
    const earnedMinor = Number(r.earned?.[cur] ?? 0);
    const res = commissionFor({ amountMinor: Number(led.amountNgwee), netMinor: Number(led.netNgwee), currency: cur, paidAtMs: effectiveAt, feeKind, nonFeeMinor: nonFee,
      otherIncentivesMinor: Number(led.incentivesNgwee ?? 0) }, { earnedMinor, windowStartMs: r.windowStartMs ?? null }, cfg, base.countryCode ?? "ZM",
      { manualReview: problem === "referrer_under_review" || r.relationship?.level === "review" });
    const amount = res.amountMinor;
    const status = res.status;
    tx.create(T.commission(reference), { ...base, calc: res, amountMinor: amount, status, reason: res.reason, payableAtMs: res.payableAtMs,
      history: [{ status, atMs: Date.now(), by: "system", reason: res.reason }] });
    const rUpd: Record<string, unknown> = { subscriptionId: acqSub, stage: "PAYING", updatedAt: FieldValue.serverTimestamp(),
      [`feesCollected.${cur}`]: FieldValue.increment(res.eligibleNetMinor) };
    if (!r.firstPaymentAtMs) rUpd.firstPaymentAtMs = effectiveAt;
    if (!r.windowStartMs && (amount > 0 || res.reason === "cap_reached" || res.reason === "margin_protection")) { rUpd.windowStartMs = res.windowStartMs; rUpd.windowEndMs = res.windowEndMs; }
    if (amount > 0) rUpd[`earned.${cur}`] = FieldValue.increment(amount);
    tx.update(rSnap.ref, rUpd);
    if (amount > 0) tpMove(tx, r.referrerUid, cur, "TP_ACCRUE", { pending: amount }, { commissionId: reference, partnerUid });
    return status;
  });
  if (["PENDING", "HELD_REVIEW"].includes(result)) {
    const c = (await T.commission(reference).get()).data()!;
    await notify(c.referrerUid, "Partner referral commission earned", `Your referred partner paid their platform fee. ${money(c.amountMinor, c.currency)} commission is ${result === "PENDING" ? "pending the holding period" : "held for a routine review"}.`, "GROWTH").catch(() => undefined);
  }
  return result;
}

/** After activation, evaluate payments that cleared before it. */
async function processAwaiting(partnerUid: string) {
  const q = await T.commissions().where("partnerUid", "==", partnerUid).where("status", "==", "AWAITING_ACTIVATION").get();
  for (const d of q.docs) {
    await d.ref.delete(); // the awaiting marker carried no money; re-evaluate the payment with the same idempotency key
    await tpOnPayment(d.id);
  }
}

/* ------------------------------------------------------------------ refunds, chargebacks, reversals */

/**
 * Part (or all) of a cleared partner payment was refunded or charged back: reverse the commission in proportion.
 * Money already paid out becomes a debt recovered from future partner-referral commissions (never from other balances).
 */
export async function tpReversePayment(reference: string, refundedNetMinor: number, reason: string, by: string): Promise<{ reversedMinor: number }> {
  const out = await db.runTransaction(async (tx) => {
    const s = await tx.get(T.commission(reference));
    if (!s.exists) return { reversedMinor: 0, uid: null as string | null, cur: "" };
    const c = s.data()!;
    const amt = reversalFor(Number(c.amountMinor), Number(c.reversedMinor ?? 0), Number(c.payment?.netMinor ?? 0), refundedNetMinor, Number(c.refundedNetMinor ?? 0));
    const upd: Record<string, unknown> = { refundedNetMinor: FieldValue.increment(refundedNetMinor) };
    if (amt <= 0) { tx.update(s.ref, upd); return { reversedMinor: 0, uid: null, cur: "" }; }
    reverseIn(tx, s.ref, c, amt, by, reason, upd);
    tx.update(T.referral(c.partnerUid), { [`feesCollected.${c.currency}`]: FieldValue.increment(-Math.min(refundedNetMinor, Number(c.payment?.netMinor ?? 0))) });
    return { reversedMinor: amt, uid: c.referrerUid as string, cur: c.currency as string };
  });
  if (out.uid && out.reversedMinor > 0) await notify(out.uid, "Partner referral commission reversed", `${money(out.reversedMinor, out.cur)} was reversed because the partner's payment was refunded.`, "GROWTH").catch(() => undefined);
  return { reversedMinor: out.reversedMinor };
}

/**
 * Reverse amt of a commission (inside a transaction, after its reads). Money still in the referrer's buckets is taken
 * back from there; money already paid (or being paid), or already used to clear an earlier debt, becomes debt that
 * future partner-referral commissions offset.
 */
function reverseIn(tx: Transaction, ref: FirebaseFirestore.DocumentReference, c: Record<string, any>, amt: number, by: string, reason: string, upd: Record<string, unknown> = {}) {
  const b = bucketOf(c.status);
  const paidOut = b === "paid" || b === "requested";
  const fromBucket = paidOut || !b ? 0 : Math.min(amt, live(c));
  const toDebt = amt - fromBucket;
  tpMove(tx, c.referrerUid, c.currency, "TP_REVERSE", { reversed: amt, ...(fromBucket && b ? { [b]: -fromBucket } : {}), ...(toDebt ? { debt: toDebt } : {}) }, { commissionId: ref.id, reason });
  const full = Number(c.reversedMinor ?? 0) + amt >= Number(c.amountMinor);
  const status = full && !paidOut ? "REVERSED" : c.status;
  tx.update(ref, { ...upd, reversedMinor: FieldValue.increment(amt), debtRestoredMinor: FieldValue.increment(toDebt), status, partiallyReversed: !full,
    history: FieldValue.arrayUnion({ status: full ? "REVERSED" : "PARTIALLY_REVERSED", atMs: Date.now(), by, reason, amountMinor: amt }) });
  tx.update(T.referral(c.partnerUid), { [`earned.${c.currency}`]: FieldValue.increment(-amt) });
}

/* ------------------------------------------------------------------ maturities */

/** PENDING/APPROVED commissions past their holding period become PAYABLE (offsetting any reversal debt first). */
export async function runTpMaturities(nowMs = Date.now(), limit = 300): Promise<number> {
  let n = 0;
  for (const st of ["PENDING", "APPROVED"]) {
    const q = await T.commissions().where("status", "==", st).where("payableAtMs", "<=", nowMs).limit(limit).get();
    for (const d of q.docs) {
      const moved = await db.runTransaction(async (tx) => {
        const s = await tx.get(d.ref);
        const c = s.data();
        if (!c || c.status !== st || Number(c.payableAtMs ?? Infinity) > nowMs) return false;
        const w = await tx.get(G.wallet(c.referrerUid));
        const amt = live(c);
        const debt = Math.max(0, Number(w.get(`tp.${c.currency}.debtMinor`) ?? 0));
        const offset = Math.min(debt, amt);
        tpMove(tx, c.referrerUid, c.currency, "TP_PAYABLE", { pending: -amt, payable: amt - offset, ...(offset ? { debt: -offset } : {}) }, { commissionId: d.id, debtOffsetMinor: offset });
        tx.update(d.ref, { status: "PAYABLE", payableSinceMs: nowMs, debtOffsetMinor: FieldValue.increment(offset), history: FieldValue.arrayUnion({ status: "PAYABLE", atMs: nowMs, by: "system", reason: offset ? "debt_offset" : null }) });
        return { uid: c.referrerUid as string, amt: amt - offset, cur: c.currency as string };
      });
      if (moved) { n++; if (moved.amt > 0) await notify(moved.uid, "Partner referral commission payable", `${money(moved.amt, moved.cur)} is ready to withdraw.`, "GROWTH").catch(() => undefined); }
    }
  }
  return n;
}
export const scheduled_tpReferrals = onSchedule({ schedule: "20 7 * * *", timeZone: "Africa/Lusaka", timeoutSeconds: 300 }, async () => {
  const matured = await runTpMaturities();
  const rec = await tpReconcile();
  await db.doc("tpStats/reconcile").set({ atMs: Date.now(), matured, checked: rec.checked, differenceCount: rec.differences.length, differences: rec.differences.slice(0, 50) });
  if (rec.differences.length) console.warn("tpReferrals: reconciliation differences", rec.differences.length);
});

/* ------------------------------------------------------------------ referrer callables */

async function tpSummary(uid: string) {
  const [w, refs, coms] = await Promise.all([G.wallet(uid).get(), T.referrals().where("referrerUid", "==", uid).limit(200).get(),
    T.commissions().where("referrerUid", "==", uid).limit(500).get()]);
  const wallet = (w.get("tp") ?? {}) as Record<string, Record<string, number>>;
  const rows = refs.docs.map((d) => d.data());
  const paid = (r: any) => Object.values(r.feesCollected ?? {}).some((v: any) => v > 0);
  const stats = {
    referred: rows.length,
    underVerification: rows.filter((r) => ["ONBOARDING", "UNDER_REVIEW"].includes(r.stage)).length,
    approved: rows.filter((r) => r.approvedAtMs).length,
    activated: rows.filter((r) => r.activatedAtMs).length,
    paying: rows.filter(paid).length,
    feesCollected: rows.reduce((acc: Record<string, number>, r) => { for (const [k, v] of Object.entries(r.feesCollected ?? {})) acc[k] = (acc[k] ?? 0) + Number(v); return acc; }, {}),
  };
  const byRef = new Map<string, any[]>();
  for (const c of coms.docs.map((d) => ({ id: d.id, ...d.data() }) as any)) byRef.set(c.partnerUid, [...(byRef.get(c.partnerUid) ?? []), c]);
  const shown = (c: any) => c.partiallyReversed && c.status !== "PAID" && c.status !== "REVERSED" ? "PARTIALLY_REVERSED" : c.status;
  return {
    wallet, stats,
    referrals: rows.map((r) => {
      const cs = (byRef.get(r.partnerUid) ?? []).filter((c) => c.status !== "AWAITING_ACTIVATION");
      return { partner: r.partnerDisplay, territories: r.territoryNames ?? [], registeredAtMs: r.registeredAtMs, stage: r.status === "BLOCKED" ? "NOT_ELIGIBLE" : r.stage,
        approved: !!r.approvedAtMs, activated: !!r.activatedAtMs, feesPaid: r.feesCollected ?? {}, commission: r.earned ?? {}, windowEndsMs: r.windowEndMs ?? null,
        eligible: r.status === "ACTIVE", note: r.status === "NOT_NEW" ? TP_REASON_HELP.not_new_partner : r.status === "BLOCKED" ? TP_REASON_HELP.referral_blocked : r.status === "SUSPENDED" ? TP_REASON_HELP.referral_suspended : null,
        commissions: cs.map((c) => ({ id: c.id, amountMinor: Number(c.amountMinor) - Number(c.reversedMinor ?? 0), currency: c.currency, status: shown(c), reason: c.reason ? TP_REASON_HELP[c.reason] ?? null : null,
          paidAtMs: c.payment?.paidAtMs, payableAtMs: c.payableAtMs ?? null })) };
    }).sort((a, b) => b.registeredAtMs - a.registeredAtMs),
  };
}

export const growth_tpReferral = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await tpConfig();
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const prof = await ensureProfile(uid, user);
  const accepted = prof.tpTermsVersion === cfg.termsVersion;
  const f = await referrerFacts(uid);
  const problem = referrerProblem(f, { ...cfg, requireTerms: false });
  const s = await tpSummary(uid);
  return {
    programme: { enabled: cfg.enabled, ratePct: cfg.ratePct, windowMonths: cfg.windowMonths, holdDays: cfg.holdDays, capByCurrency: cfg.capByCurrency, termsVersion: cfg.termsVersion,
      minPayoutMinor: cfg.minPayoutMinor },
    me: { category: tpCategoryOf(user), accepted, eligible: !problem, problem, payoutWallet: user.payoutWallet ?? user.msisdn ?? null },
    share: accepted && !problem ? { code: prof.code, link: tpLinkFor(prof.code) } : null,
    ...s, statusHelp: TP_STATUS_HELP,
    terms: TP_TERMS,
  };
});

export const TP_TERMS: { heading: string; body: string }[] = [
  { heading: "1. What you can earn", body: "If someone you introduce becomes a SeloNaChipa Territory Partner, is approved, activates their territory and pays their platform fee, you earn a share of the platform fee SeloNaChipa actually receives from them during the earning window, up to a limit per partner. The current rate, window and limit are shown on this page." },
  { heading: "2. What doesn't earn", body: "Nothing is earned for a registration, an application, an approval or an activation on its own. Commission is never paid on a partner's sales, deliveries, rider earnings, deposits, float, taxes or refunded payments. Additional territories taken by the same partner don't earn a new commission." },
  { heading: "3. Who counts as your referral", body: "A partner is linked to you only if they use your partner referral link or code when they start their application. The first valid referral is kept and can't be changed by you or them. Corrections are made only by SeloNaChipa and are logged." },
  { heading: "4. Holding period and payment", body: "Each commission waits for a holding period after the partner's payment clears, then becomes payable to your registered mobile money wallet. Large or unusual commissions are checked first. Withholding tax is deducted where the law requires it." },
  { heading: "5. Refunds and reversals", body: "If the partner's payment is refunded or charged back, the commission from it is reversed. If it was already paid, the amount is recovered from your future partner-referral commissions." },
  { heading: "6. Fair play", body: "You can't refer yourself, a business you own or control, your own staff, or use several accounts. Referrals connected to the partner are blocked or held for review. You have no say in whether a partner is approved or which territory they get." },
  { heading: "7. Taxes and changes", body: "You're responsible for declaring your commission income. SeloNaChipa may change or pause the programme; commissions already earned keep the terms that applied when the payment cleared." },
];

export const growth_tpAcceptTerms = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await tpConfig();
  if (req.data?.accept !== true || req.data?.termsVersion !== cfg.termsVersion) throw new HttpsError("invalid-argument", "Read and accept the current partner referral terms.");
  await ensureProfile(uid);
  await G.profile(uid).set({ tpTermsVersion: cfg.termsVersion, tpTermsAcceptedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { ok: true };
});

/** Public: a visit to a partner referral link (counted once per page load; no personal data). */
export const tp_linkVisit = onCall(async (req) => {
  const code = normaliseCode(req.data?.code);
  const c = code ? await uidForCode(code) : null;
  if (!c || c.disabled) return { ok: false };
  await Promise.all([G.profile(c.uid).set({ counts: { tpVisits: FieldValue.increment(1) } }, { merge: true }), T.stats().set({ visits: FieldValue.increment(1) }, { merge: true })]);
  return { ok: true };
});

/** Withdraw payable partner-referral commission (all payable commissions in one currency) to the registered wallet. */
export const growth_tpPayoutRequest = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await tpConfig();
  const cur = /^[A-Z]{3}$/.test(String(req.data?.currency ?? "")) ? String(req.data.currency) : "ZMW";
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const wallet = normaliseMsisdn(user.payoutWallet ?? user.msisdn);
  if (!wallet) throw new HttpsError("failed-precondition", "Add a mobile money payout wallet to your account first.");
  const f = await referrerFacts(uid);
  if (referrerProblem(f, { ...cfg, requireTerms: false })) throw new HttpsError("failed-precondition", "Your account can't withdraw partner referral commission right now. Contact support.");
  const ref = T.payouts().doc();
  const r = await db.runTransaction(async (tx) => {
    const [open, coms, w] = await Promise.all([
      tx.get(T.payouts().where("uid", "==", uid).where("status", "in", ["REQUESTED", "APPROVED", "PROCESSING"]).limit(1)),
      tx.get(T.commissions().where("referrerUid", "==", uid).where("status", "==", "PAYABLE").limit(200)),
      tx.get(G.wallet(uid)),
    ]);
    if (!open.empty) throw new HttpsError("failed-precondition", "You already have a payout in progress.");
    const mine = coms.docs.filter((d) => d.get("currency") === cur);
    const amount = mine.reduce((s, d) => s + live(d.data()), 0);
    const walletPayable = Number(w.get(`tp.${cur}.payableMinor`) ?? 0);
    const take = Math.min(amount, walletPayable); // the wallet is the source of truth if they ever disagree
    const min = Number(cfg.minPayoutMinor?.[cur] ?? 0);
    if (!(take > 0)) throw new HttpsError("failed-precondition", "Nothing is payable yet.");
    if (take < min) throw new HttpsError("failed-precondition", `The minimum payout is ${money(min, cur)}.`);
    const withholding = Math.floor((take * cfg.withholdingTaxPct) / 100);
    tx.create(ref, { uid, currency: cur, amountMinor: take, withholdingMinor: withholding, netMinor: take - withholding, withholdingTaxPct: cfg.withholdingTaxPct, wallet,
      commissionIds: mine.map((d) => d.id), status: "REQUESTED", attempts: 0, requestedAtMs: Date.now(), history: [{ status: "REQUESTED", atMs: Date.now(), by: uid }] });
    for (const d of mine) tx.update(d.ref, { status: "REQUESTED", payoutId: ref.id, history: FieldValue.arrayUnion({ status: "REQUESTED", atMs: Date.now(), by: uid }) });
    tpMove(tx, uid, cur, "TP_PAYOUT_REQUEST", { payable: -take, requested: take }, { payoutId: ref.id });
    return { take, withholding };
  });
  return { id: ref.id, amountMinor: r.take, withholdingMinor: r.withholding, netMinor: r.take - r.withholding };
});

/* ------------------------------------------------------------------ admin */

async function adminOf(req: CallableRequest, write = false) {
  const a = await requireScopedAdmin(req, "finance", "compliance");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't manage partner referral commissions.");
  if (write && a.role !== "super_admin" && a.role !== "finance" && a.role !== "compliance") throw new HttpsError("permission-denied", "Your admin role can't do this.");
  return a;
}

export const admin_tpReferral_config = onCall(async (req) => {
  await adminOf(req);
  const cfg = await tpConfig(true);
  const versions = await T.config().collection("versions").orderBy("version", "desc").limit(20).get();
  return { config: cfg, problems: tpConfigProblems(cfg), versions: versions.docs.map((d) => d.data()) };
});

/** Super Admin: save a new configuration version (prospective only). Switching on needs the three sign-offs and typing ENABLE. */
export const admin_tpReferral_configSave = onCall(async (req) => {
  const a = await adminOf(req, true);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change partner referral settings.");
  const reason = str(req.data?.reason, 300);
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason for the change.");
  const before = await tpConfig(true);
  const next = tpWithDefaults({ ...before, ...(req.data?.config ?? {}), version: before.version + 1 });
  if (next.compliance.legalApproved !== before.compliance.legalApproved || next.compliance.financeApproved !== before.compliance.financeApproved || next.compliance.complianceApproved !== before.compliance.complianceApproved)
    next.compliance = { ...next.compliance, approvedBy: a.email, approvedAtMs: Date.now() };
  const problems = tpConfigProblems(next);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  if (next.enabled && !before.enabled && req.data?.confirm !== "ENABLE") throw new HttpsError("failed-precondition", "Type ENABLE to switch the partner referral programme on.");
  await db.runTransaction(async (tx) => {
    tx.set(T.config(), { ...next, updatedBy: a.email, updatedAtMs: Date.now() });
    tx.set(T.version(next.version), { version: next.version, config: next, before, by: a.email, reason, atMs: Date.now() });
  });
  clearTpCache();
  await growthAudit({ uid: a.uid, email: a.email, role: a.role }, "tp.config_save", "tpConfig/main", before, next, reason);
  return { ok: true, version: next.version };
});

export const admin_tpReferrals = onCall(async (req) => {
  await adminOf(req);
  const st = str(req.data?.status, 30);
  let q: FirebaseFirestore.Query = T.referrals();
  if (st) q = q.where("status", "==", st);
  const refs = await q.limit(300).get();
  const queue = await T.commissions().where("status", "in", ["HELD_REVIEW", "WITHHELD", "DISPUTED"]).limit(200).get();
  const payouts = await T.payouts().where("status", "in", ["REQUESTED", "APPROVED", "PROCESSING"]).limit(100).get();
  return {
    referrals: refs.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: undefined })),
    reviewQueue: queue.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: undefined })),
    payouts: payouts.docs.map((d) => ({ id: d.id, ...d.data() })),
  };
});

export const admin_tpReferral = onCall(async (req) => {
  await adminOf(req);
  const id = str(req.data?.partnerUid, 80);
  const r = await T.referral(id).get();
  if (!r.exists) throw new HttpsError("not-found", "Referral not found.");
  const coms = await T.commissions().where("partnerUid", "==", id).get();
  const risk = await G.risk(r.get("referrerUid")).get();
  return { referral: { id, ...r.data(), createdAt: undefined }, commissions: coms.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: undefined })), referrerRisk: risk.data() ?? null };
});

/**
 * Admin attribution: record a referral for a partner who registered without the code (approved administrative
 * process), or correct one. Changing an existing referral needs a Super Admin and is impossible after a commission
 * has been paid.
 */
export const admin_tpReferral_attribute = onCall(async (req) => {
  const a = await adminOf(req, true);
  const partnerUid = str(req.data?.partnerUid, 80), reason = str(req.data?.reason, 300);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Give a reason (at least 10 characters).");
  const code = normaliseCode(req.data?.code);
  const ref = T.referral(partnerUid);
  const cur = await ref.get();
  const app = (await db.collection("franchiseApplications").where("applicantUid", "==", partnerUid).limit(1).get()).docs[0];
  if (!app) throw new HttpsError("failed-precondition", "This person hasn't applied to be a Territory Partner.");
  if (cur.exists) {
    if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change an existing referral.");
    const paid = await T.commissions().where("partnerUid", "==", partnerUid).where("status", "in", ["REQUESTED", "PAID"]).limit(1).get();
    if (!paid.empty) throw new HttpsError("failed-precondition", "A commission on this referral has been paid; reverse it before changing the referral.");
    const live = await T.commissions().where("partnerUid", "==", partnerUid).where("amountMinor", ">", 0).limit(1).get();
    if (!live.empty) throw new HttpsError("failed-precondition", "Reverse this referral's commissions before changing the referral.");
    const before = cur.data();
    await db.runTransaction(async (tx) => {
      tx.set(db.collection("tpReferralCorrections").doc(), { partnerUid, before, by: a.email, reason, atMs: Date.now() });
      tx.delete(ref);
    });
    await growthAudit({ uid: a.uid, email: a.email, role: a.role }, "tp.referral_remove", ref.path, before, null, reason);
    if (!code) return { ok: true, status: "removed" };
  }
  const st = await tpAttribute(partnerUid, code, { applicationId: app.id, source: "admin", nationalId: app.get("personal")?.nationalId ?? null, countryCode: app.get("countryCode"),
    territoryNames: app.get("territoryNames") ?? [], by: a.email, reason });
  if (!st) throw new HttpsError("failed-precondition", "That referral code isn't valid or its owner can't earn right now.");
  // Carry over stages that already happened.
  const appStatus = app.get("status");
  if (["APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED", "ACTIVATED"].includes(appStatus)) await ref.update({ approvedAtMs: Date.now(), stage: "APPROVED", orgId: app.get("orgId") ?? null });
  if (appStatus === "ACTIVATED") await ref.update({ activatedAtMs: Date.now(), stage: "ACTIVATED" });
  await growthAudit({ uid: a.uid, email: a.email, role: a.role }, "tp.referral_attribute", ref.path, cur.exists ? cur.data() : null, { code, status: st }, reason);
  return { ok: true, status: st };
});

/** Admin: suspend or reinstate a referral relationship; approve a separate acquisition for an extra subscription. */
export const admin_tpReferral_setStatus = onCall(async (req) => {
  const a = await adminOf(req, true);
  const partnerUid = str(req.data?.partnerUid, 80), reason = str(req.data?.reason, 300), action = str(req.data?.action, 30);
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason.");
  const ref = T.referral(partnerUid);
  const r = await ref.get();
  if (!r.exists) throw new HttpsError("not-found", "Referral not found.");
  if (r.get("referrerUid") === a.uid) throw new HttpsError("permission-denied", "You can't decide on your own referral.");
  const hist = { action, by: a.email, reason, atMs: Date.now() };
  if (action === "suspend") await ref.update({ status: "SUSPENDED", statusBefore: r.get("status"), history: FieldValue.arrayUnion(hist) });
  else if (action === "reinstate") {
    if (r.get("status") !== "SUSPENDED") throw new HttpsError("failed-precondition", "Only a suspended referral can be reinstated.");
    await ref.update({ status: r.get("statusBefore") ?? "ACTIVE", history: FieldValue.arrayUnion(hist) });
  } else if (action === "approve_extra_acquisition") {
    if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can approve a separate acquisition.");
    if (!(await tpConfig()).allowExtraAcquisition) throw new HttpsError("failed-precondition", "Separate acquisitions are switched off in the programme settings.");
    const subId = str(req.data?.subscriptionId, 80);
    if (!(await db.doc(`franchiseSubscriptions/${subId}`).get()).exists) throw new HttpsError("not-found", "Subscription not found.");
    await ref.update({ extraSubscriptionIds: FieldValue.arrayUnion(subId), history: FieldValue.arrayUnion({ ...hist, subscriptionId: subId }) });
  } else throw new HttpsError("invalid-argument", "Unknown action.");
  await growthAudit({ uid: a.uid, email: a.email, role: a.role }, `tp.referral_${action}`, ref.path, { status: r.get("status") }, { action }, reason);
  return { ok: true };
});

/** Admin decision on a commission: approve (from review), withhold, mark disputed, or reverse in full. */
export const admin_tpCommission_decide = onCall(async (req) => {
  const a = await adminOf(req, true);
  const id = str(req.data?.id, 120), action = str(req.data?.action, 20), reason = str(req.data?.reason, 300);
  if (!TP_TRANSITIONS[action]) throw new HttpsError("invalid-argument", "Unknown action.");
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason.");
  const before = (await T.commission(id).get()).data();
  if (!before) throw new HttpsError("not-found", "Commission not found.");
  if (before.referrerUid === a.uid) throw new HttpsError("permission-denied", "You can't decide on your own commission.");
  if (!TP_TRANSITIONS[action].includes(before.status)) throw new HttpsError("failed-precondition", `A ${before.status.toLowerCase()} commission can't be ${action === "approve" ? "approved" : action + "ed"}.`);
  if (action === "reverse") {
    // Full reversal of whatever hasn't been reversed yet (ineligible or fraudulent; the payment itself stands).
    await db.runTransaction(async (tx) => {
      const s = await tx.get(T.commission(id)); const c = s.data()!;
      const rest = Number(c.amountMinor) - Number(c.reversedMinor ?? 0);
      if (rest > 0) reverseIn(tx, s.ref, c, rest, a.email, reason);
    });
  } else {
    await db.runTransaction(async (tx) => {
      const s = await tx.get(T.commission(id)); const c = s.data()!;
      if (!TP_TRANSITIONS[action].includes(c.status)) throw new HttpsError("failed-precondition", "The commission changed; reload.");
      const amt = live(c);
      const status = action === "withhold" ? "WITHHELD" : action === "dispute" ? "DISPUTED" : "APPROVED";
      const from = bucketOf(c.status), to = bucketOf(status);
      if (from !== to && amt > 0) tpMove(tx, c.referrerUid, c.currency, `TP_${action.toUpperCase()}`, { ...(from ? { [from]: -amt } : {}), ...(to ? { [to]: amt } : {}) }, { commissionId: id, reason });
      tx.update(s.ref, { status, history: FieldValue.arrayUnion({ status, atMs: Date.now(), by: a.email, reason }) });
    });
    if (action === "approve") await runTpMaturities(Date.now(), 50);
  }
  await growthAudit({ uid: a.uid, email: a.email, role: a.role }, `tp.commission_${action}`, `tpCommissions/${id}`, { status: before.status }, { action }, reason);
  const msg: Record<string, string> = { withhold: "is withheld while we check the referral", dispute: "is paused while a payment dispute is resolved", approve: "was approved after review", reverse: "was reversed" };
  await notify(before.referrerUid, "Partner referral commission update", `A partner referral commission ${msg[action]}.`, "GROWTH").catch(() => undefined);
  return { ok: true };
});

/**
 * Finance records a refund or chargeback of a partner's franchise payment (the money itself is returned outside this
 * call). Adds an adjustment row to the franchise ledger and reverses the referral commission in proportion.
 */
export const admin_franchisePayment_refund = onCall(async (req) => {
  const a = await adminOf(req, true);
  if (a.role !== "super_admin" && a.role !== "finance") throw new HttpsError("permission-denied", "Only finance can record refunds.");
  const reference = str(req.data?.reference, 120), reason = str(req.data?.reason, 300), kind = req.data?.kind === "chargeback" ? "chargeback" : "refund";
  const amount = Math.round(Number(req.data?.amountMinor));
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason.");
  const ledRef = db.doc(`franchiseLedger/${reference}`);
  const net = await db.runTransaction(async (tx) => {
    const l = await tx.get(ledRef);
    if (!l.exists || l.get("type") !== "subscription_payment") throw new HttpsError("not-found", "Payment not found in the franchise ledger.");
    const already = Number(l.get("refundedNgwee") ?? 0), paid = Number(l.get("amountNgwee"));
    if (!(amount > 0) || already + amount > paid) throw new HttpsError("invalid-argument", `You can refund up to ${money(paid - already, l.get("currency") ?? "ZMW")}.`);
    const netPart = Math.round((amount * Number(l.get("netNgwee"))) / Math.max(1, paid));
    const n = Number(l.get("refundCount") ?? 0) + 1;
    tx.set(db.doc(`franchiseLedger/${reference}_${kind}_${n}`), { type: `subscription_${kind}`, paymentReference: reference, subscriptionId: l.get("subscriptionId"), invoiceId: l.get("invoiceId"),
      partnerOrgId: l.get("partnerOrgId"), countryCode: l.get("countryCode"), currency: l.get("currency"), amountNgwee: -amount, netNgwee: -netPart, taxNgwee: -(amount - netPart),
      reason, by: a.email, at: FieldValue.serverTimestamp(), atMs: Date.now() });
    tx.update(ledRef, { refundedNgwee: FieldValue.increment(amount), refundCount: n });
    return netPart;
  });
  const r = await tpReversePayment(reference, net, `${kind}: ${reason}`, a.email);
  await growthAudit({ uid: a.uid, email: a.email, role: a.role }, `tp.payment_${kind}`, ledRef.path, null, { amountMinor: amount, netMinor: net, reversedMinor: r.reversedMinor }, reason);
  return { ok: true, refundedNetMinor: net, commissionReversedMinor: r.reversedMinor };
});

/* ------------------------------------------------------------------ admin: payouts */

async function startTpDisbursement(id: string, by: string) {
  const ref = T.payout(id);
  const p: Record<string, any> = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    if (!cur || cur.status !== "APPROVED") throw new HttpsError("failed-precondition", "Only an approved payout can be sent.");
    const n = Number(cur.attempts ?? 0) + 1;
    const reference = `SELO-TPR-${id}-${n}`;
    tx.update(ref, { status: "PROCESSING", attempts: n, reference, history: FieldValue.arrayUnion({ status: "PROCESSING", atMs: Date.now(), by, reference }) });
    return { ...cur, reference };
  });
  const r = await lipila.disburse(p.reference, p.netMinor, p.wallet, "SeloNaChipa partner referral commission").catch((e) => ({ ok: false, message: String(e) }) as any);
  if (!r.ok) {
    await ref.update({ status: "APPROVED", lastError: String(r.message ?? "Disbursement did not start").slice(0, 200), history: FieldValue.arrayUnion({ status: "APPROVED", atMs: Date.now(), by: "system", reason: "Disbursement did not start" }) });
    return { ok: false, reference: p.reference };
  }
  return { ok: true, reference: p.reference };
}

export const admin_tpPayout_decide = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const a = await adminOf(req, true);
  if (a.role !== "super_admin" && a.role !== "finance") throw new HttpsError("permission-denied", "Only finance can decide payouts.");
  const id = str(req.data?.id, 60), approve = req.data?.approve === true, reason = str(req.data?.reason, 300);
  const ref = T.payout(id);
  const before = (await ref.get()).data();
  if (!before) throw new HttpsError("not-found", "Payout not found.");
  if (before.uid === a.uid) throw new HttpsError("permission-denied", "You can't decide your own payout.");
  if (approve && before.amountMinor > LARGE_PAYOUT_MINOR && a.role !== "super_admin") throw new HttpsError("permission-denied", "Payouts above K50,000 need a Super Admin.");
  if (!approve && reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason for rejecting.");
  if (!(approve && before.status === "APPROVED")) await db.runTransaction(async (tx) => {
    const p = (await tx.get(ref)).data()!;
    if (p.status !== "REQUESTED") throw new HttpsError("failed-precondition", `This payout is ${String(p.status).toLowerCase()}.`);
    const coms = await Promise.all((p.commissionIds ?? []).map((c: string) => tx.get(T.commission(c))));
    const status = approve ? "APPROVED" : "REJECTED";
    tx.update(ref, { status, decidedBy: a.email, decidedAtMs: Date.now(), reason: reason || null, history: FieldValue.arrayUnion({ status, atMs: Date.now(), by: a.email, reason }) });
    if (!approve) {
      tpMove(tx, p.uid, p.currency, "TP_PAYOUT_REJECT", { requested: -p.amountMinor, payable: p.amountMinor }, { payoutId: id, reason });
      for (const c of coms) if (c.exists && c.get("status") === "REQUESTED") tx.update(c.ref, { status: "PAYABLE", payoutId: null, history: FieldValue.arrayUnion({ status: "PAYABLE", atMs: Date.now(), by: a.email, reason: "Payout rejected" }) });
    }
  });
  await growthAudit({ uid: a.uid, email: a.email, role: a.role }, approve ? "tp.payout_approve" : "tp.payout_reject", ref.path, { status: before.status }, { approve }, reason || "approved");
  if (!approve) { await notify(before.uid, "Payout not approved", `Your partner referral payout wasn't approved: ${reason}`, "GROWTH").catch(() => undefined); return { status: "REJECTED" }; }
  const s = await startTpDisbursement(id, a.email);
  if (!s.ok) throw new HttpsError("unavailable", "Approved, but the mobile money transfer didn't start. Try sending again.");
  return { status: "PROCESSING", reference: s.reference };
});

/** Lipila callback (routed from processLipilaEvent for SELO-TPR-). Idempotent per reference. */
export async function onTpPayout(reference: string, ok: boolean, nowMs = Date.now()) {
  const m = /^SELO-TPR-([^-]+)-(\d+)$/.exec(reference);
  if (!m) return "ignored";
  const ref = T.payout(m[1]);
  const res = await db.runTransaction(async (tx) => {
    const p = (await tx.get(ref)).data();
    if (!p || p.reference !== reference || p.status !== "PROCESSING") return "duplicate";
    const coms = await Promise.all((p.commissionIds ?? []).map((c: string) => tx.get(T.commission(c))));
    if (ok) {
      tx.update(ref, { status: "PAID", paidAtMs: nowMs, history: FieldValue.arrayUnion({ status: "PAID", atMs: nowMs, by: "lipila", reference }) });
      tpMove(tx, p.uid, p.currency, "TP_PAID", { requested: -p.amountMinor, paid: p.amountMinor }, { payoutId: m[1], reference });
      for (const c of coms) if (c.exists && c.get("status") === "REQUESTED") tx.update(c.ref, { status: "PAID", paidAtMs: nowMs, history: FieldValue.arrayUnion({ status: "PAID", atMs: nowMs, by: "lipila", reference }) });
      return "paid";
    }
    tx.update(ref, { status: "APPROVED", lastError: "Transfer failed", history: FieldValue.arrayUnion({ status: "APPROVED", atMs: nowMs, by: "lipila", reason: "Transfer failed", reference }) });
    return "failed";
  });
  if (res === "paid") { const p = (await ref.get()).data()!; await notify(p.uid, "Partner referral commission paid", `${money(p.netMinor, p.currency)} has been sent to your mobile money wallet.`, "GROWTH").catch(() => undefined); }
  return res;
}

/* ------------------------------------------------------------------ reports, reconciliation */

export async function tpReport(f: { fromMs?: number; toMs?: number; currency?: string; category?: string; countryCode?: string }) {
  const [refs, coms, visits, links] = await Promise.all([T.referrals().limit(5000).get(), T.commissions().limit(20000).get(), T.stats().get(),
    db.collection("growthProfiles").where("tpTermsVersion", "!=", null).count().get().then((r) => r.data().count).catch(() => 0)]);
  const inRange = (ms?: number | null) => ms != null && (!f.fromMs || ms >= f.fromMs) && (!f.toMs || ms < f.toMs);
  const R = refs.docs.map((d) => d.data()).filter((r) => (!f.category || r.referrerCategory === f.category) && (!f.countryCode || r.countryCode === f.countryCode) && inRange(r.registeredAtMs));
  const ids = new Set(R.map((r) => r.partnerUid));
  const Cm = coms.docs.map((d) => ({ id: d.id, ...d.data() }) as any).filter((c) => ids.has(c.partnerUid) && (!f.currency || c.currency === f.currency));
  const cur = f.currency ?? "ZMW";
  const sum = (xs: any[], fn: (x: any) => number) => xs.reduce((s, x) => s + fn(x), 0);
  const live = (c: any) => Number(c.amountMinor) - Number(c.reversedMinor ?? 0);
  const C2 = Cm.filter((c) => c.currency === cur);
  const paying = new Set(C2.filter((c) => Number(c.payment?.netMinor ?? 0) > 0 && c.status !== "AWAITING_ACTIVATION").map((c) => c.partnerUid));
  const fee = sum(C2.filter((c) => c.status !== "AWAITING_ACTIVATION"), (c) => Math.max(0, Number(c.calc?.eligibleNetMinor ?? 0) - Number(c.refundedNetMinor ?? 0)));
  const accrued = sum(C2, live);
  const paid = sum(C2.filter((c) => c.status === "PAID"), live);
  const reversed = sum(C2, (c) => Number(c.reversedMinor ?? 0));
  const outstanding = sum(C2.filter((c) => ["PENDING", "HELD_REVIEW", "APPROVED", "PAYABLE", "REQUESTED", "WITHHELD", "DISPUTED"].includes(c.status)), live);
  const funnel = { visits: Number(visits.get("visits") ?? 0), referrersWithLinks: links, registered: R.length, verified: R.filter((r) => r.verifiedAtMs).length,
    approved: R.filter((r) => r.approvedAtMs).length, activated: R.filter((r) => r.activatedAtMs).length, paying: paying.size,
    notEligible: R.filter((r) => r.status !== "ACTIVE").length };
  const rate = (a: number, b: number) => b > 0 ? Math.round((a / b) * 1000) / 10 : null;
  const by = (key: (r: any) => string) => {
    const m = new Map<string, any>();
    for (const r of R) {
      const k = key(r) || "—";
      const x = m.get(k) ?? { key: k, referrals: 0, approved: 0, paying: 0, feesMinor: 0, commissionsMinor: 0, reversedMinor: 0 };
      x.referrals++; if (r.approvedAtMs) x.approved++; if (paying.has(r.partnerUid)) x.paying++;
      const cs = C2.filter((c) => c.partnerUid === r.partnerUid);
      x.feesMinor += sum(cs.filter((c) => c.status !== "AWAITING_ACTIVATION"), (c) => Math.max(0, Number(c.calc?.eligibleNetMinor ?? 0) - Number(c.refundedNetMinor ?? 0)));
      x.commissionsMinor += sum(cs, live); x.reversedMinor += sum(cs, (c) => Number(c.reversedMinor ?? 0));
      m.set(k, x);
    }
    return [...m.values()].map((x) => ({ ...x, conversionPct: rate(x.paying, x.referrals), avgCommissionMinor: x.paying ? Math.round(x.commissionsMinor / x.paying) : null }));
  };
  return {
    currency: cur, funnel,
    conversion: { registrationPerVisitPct: rate(funnel.registered, funnel.visits), approvalPct: rate(funnel.approved, funnel.registered), activationPct: rate(funnel.activated, funnel.approved),
      firstPaymentPct: rate(funnel.paying, funnel.activated) },
    financial: { eligibleFeeRevenueMinor: fee, commissionsAccruedMinor: accrued, commissionsPaidMinor: paid, outstandingMinor: outstanding, reversedMinor: reversed,
      withheldMinor: sum(C2.filter((c) => ["WITHHELD", "DISPUTED", "HELD_REVIEW"].includes(c.status)), live),
      avgCommissionPerPartnerMinor: paying.size ? Math.round(accrued / paying.size) : null, netAfterCommissionsMinor: fee - accrued,
      avgRevenuePerPartnerMinor: paying.size ? Math.round(fee / paying.size) : null },
    business: businessMetrics({ feeRevenueMinor: fee, commissionsPaidMinor: paid, commissionsAccruedMinor: accrued, payingPartners: paying.size }),
    byCategory: TP_CATEGORIES.map((k) => by((r) => r.referrerCategory).find((x) => x.key === k) ?? { key: k, referrals: 0, approved: 0, paying: 0, feesMinor: 0, commissionsMinor: 0, reversedMinor: 0, conversionPct: null, avgCommissionMinor: null }),
    byCountry: by((r) => r.countryCode), byTerritory: by((r) => (r.territoryNames ?? []).join(", ")),
    rows: Cm.map((c) => ({ id: c.id, referrerUid: c.referrerUid, category: c.referrerCategory, partnerUid: c.partnerUid, territories: (c.territoryNames ?? []).join("; "), country: c.countryCode,
      currency: c.currency, paidAtMs: c.payment?.paidAtMs, paymentMinor: c.payment?.amountMinor, eligibleNetMinor: c.calc?.eligibleNetMinor ?? 0, rateBps: c.calc?.rateBps ?? 0,
      commissionMinor: c.amountMinor, reversedMinor: c.reversedMinor ?? 0, status: c.status, reason: c.reason ?? "", configVersion: c.configVersion, payoutId: c.payoutId ?? "" })),
  };
}

export const admin_tpReferral_report = onCall(async (req) => {
  await adminOf(req);
  const d = req.data ?? {};
  const r = await tpReport({ fromMs: Number(d.fromMs) || undefined, toMs: Number(d.toMs) || undefined, currency: d.currency ? str(d.currency, 3) : undefined,
    category: d.category ? str(d.category, 10) : undefined, countryCode: d.countryCode ? str(d.countryCode, 2) : undefined });
  if (d.format === "csv") {
    const head = ["commission", "referrerUid", "category", "partnerUid", "territories", "country", "currency", "paidAt", "payment", "eligibleNet", "rateBps", "commission", "reversed", "status", "reason", "configVersion", "payoutId"];
    const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = r.rows.map((x) => [x.id, x.referrerUid, x.category, x.partnerUid, x.territories, x.country, x.currency, x.paidAtMs ? new Date(x.paidAtMs).toISOString() : "",
      x.paymentMinor, x.eligibleNetMinor, x.rateBps, x.commissionMinor, x.reversedMinor, x.status, x.reason, x.configVersion, x.payoutId].map(esc).join(","));
    return { csv: [head.join(","), ...lines].join("\n") };
  }
  return { ...r, rows: r.rows.slice(0, 500) };
});

/**
 * Rebuild every referrer's partner-referral buckets from the commissions and payouts, and compare with the wallets.
 * Read-only: returns the differences for finance to investigate.
 */
export async function tpReconcile() {
  const [coms, wallets, payouts] = await Promise.all([T.commissions().get(), db.collection("growthWallets").get(), T.payouts().get()]);
  const want = new Map<string, Record<string, number>>();
  const add = (uid: string, cur: string, k: string, v: number) => { const key = `${uid}|${cur}`; const m = want.get(key) ?? {}; m[k] = (m[k] ?? 0) + v; want.set(key, m); };
  for (const d of coms.docs) {
    const c = d.data();
    if (Number(c.reversedMinor ?? 0)) add(c.referrerUid, c.currency, "reversedMinor", Number(c.reversedMinor));
    const b = bucketOf(c.status);
    if (b && b !== "paid" && b !== "requested") add(c.referrerUid, c.currency, `${b}Minor`, live(c));
    add(c.referrerUid, c.currency, "debtMinor", Number(c.debtRestoredMinor ?? 0) - Number(c.debtOffsetMinor ?? 0));
  }
  for (const d of payouts.docs) {
    const p = d.data();
    if (["REQUESTED", "APPROVED", "PROCESSING"].includes(p.status)) add(p.uid, p.currency, "requestedMinor", Number(p.amountMinor));
    if (p.status === "PAID") add(p.uid, p.currency, "paidMinor", Number(p.amountMinor));
  }
  const diffs: any[] = [];
  const have = new Map<string, Record<string, number>>();
  for (const w of wallets.docs) for (const [cur, b] of Object.entries((w.get("tp") ?? {}) as Record<string, Record<string, number>>)) have.set(`${w.id}|${cur}`, b);
  for (const key of new Set([...want.keys(), ...have.keys()])) {
    const a = want.get(key) ?? {}, b = have.get(key) ?? {};
    for (const k of ["pendingMinor", "withheldMinor", "payableMinor", "requestedMinor", "paidMinor", "reversedMinor", "debtMinor"]) {
      const x = Math.round(a[k] ?? 0), y = Math.round(b[k] ?? 0);
      if (x !== y) diffs.push({ key, field: k, expected: x, wallet: y });
    }
  }
  return { checked: want.size, differences: diffs };
}

export const admin_tpReferral_reconcile = onCall(async (req) => {
  await adminOf(req);
  return tpReconcile();
});
