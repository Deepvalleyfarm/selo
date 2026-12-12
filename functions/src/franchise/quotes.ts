/**
 * Territory Partner application quotes, fees, partial approvals and refunds.
 *
 * Pricing is NOT defined here. Every amount comes from the Global Franchise Control Centre fee rule in force
 * (franchiseFeeRules, edited only through admin_feeRule_save) and the country's tax set-up, through
 * model.ts priceSubscription — which builds on the same priceTerritories used for every franchise invoice.
 * This module only retrieves, displays, quotes, collects and refunds.
 *
 * Collections (server-only; Firestore rules deny every client read and write):
 *   franchiseQuotes/{FQ-…}                     one immutable priced quote: inputs, fee-rule version, itemised lines, tax, expiry, status
 *   franchiseQuoteKeys/{sha}                   dedupe: the same applicant, selection, rule and tax reuse one live quote
 *   franchiseApplicationPayments/{reference}   one per Lipila collection (SELO-FAP-…), idempotent; split into application fee and deposit
 *   franchiseRefunds/{reference}               one per refund (SELO-FRF-…), naming the quote, the lines and the original payments
 *   franchiseLedger/{…}                        application_fee (non-refundable), subscription_deposit (held, refundable),
 *                                              subscription_deposit_applied / subscription_deposit_refund (negative) — never platformRevenue
 *
 * Quote status: ACTIVE (live, may expire) → LOCKED (application submitted on it) → PAID (money collected on it: amounts frozen)
 * or SUPERSEDED (expired before payment and recalculated; the new quote names it).
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db, LIPILA_API_KEY, SMS_SECRETS } from "../config";
import { lipila } from "../lipila";
import { normaliseMsisdn } from "../domain";
import { audit, notify } from "../util";
import { requireScopedAdmin } from "./scope";
import type { Stream } from "./partnerModel";
import { country, loadRules, territoriesById } from "./admin";
import { baseStreams, DEFAULT_DURATIONS, DEFAULT_QUOTE_VALIDITY_DAYS, DEFAULT_REFUND_TERMS, priceSubscription, ruleAt, type FeeRule, type QuoteLine, type SubscriptionQuote } from "./model";

const DAY = 86_400_000;
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const ip = (r: CallableRequest) => r.rawRequest?.ip;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const QUOTES = () => db.collection("franchiseQuotes");
const APPS = () => db.collection("franchiseApplications");
const PAYS = () => db.collection("franchiseApplicationPayments");
/** How long an unanswered collection blocks a new one (prevents double charging on a second tap). */
const PENDING_WINDOW_MS = 10 * 60_000;

export type QuoteInput = { territoryIds: string[]; componentIds: string[]; durationMonths: number | null; categoryId: string | null };

export function readInput(d: any): QuoteInput {
  const ids = (v: unknown, n: number) => [...new Set(((Array.isArray(v) ? v : []) as unknown[]).map((x) => str(x, 60)).filter(Boolean))].slice(0, n);
  const months = Number(d?.durationMonths);
  return { territoryIds: ids(d?.territoryIds, 10), componentIds: ids(d?.componentIds, 20), durationMonths: Number.isInteger(months) && months > 0 ? months : null,
    categoryId: str(d?.categoryId, 30) || null };
}

/** Price a selection with the rule and tax in force now. Applicant quotes only cover published territories open for applications. */
export async function priceNow(input: QuoteInput, opts: { applicant: boolean; atMs?: number }) {
  if (!input.territoryIds.length) throw new HttpsError("invalid-argument", "Choose at least one territory.");
  const ts = await territoriesById(input.territoryIds);
  if (opts.applicant && ts.some((t: any) => !t.published || t.status !== "active" || t.operatingMode === "partner"))
    throw new HttpsError("failed-precondition", "One of these territories isn't open for applications.");
  const cc = ts[0].countryCode;
  if (ts.some((t) => t.countryCode !== cc)) throw new HttpsError("invalid-argument", "Choose territories in one country (one currency).");
  const at = opts.atMs ?? Date.now();
  const [c, rules] = await Promise.all([country(cc), loadRules(cc)]);
  const rule = ruleAt(rules, cc, at);
  const q = priceSubscription(ts, rule, { atMs: at, componentIds: input.componentIds, durationMonths: input.durationMonths ?? undefined, categoryId: input.categoryId, tax: c.tax });
  return { ts, q, rule, cc, tax: c.tax };
}

/** What the applicant may choose for a country, straight from the rule in force (no amounts are invented here). */
export function quoteOptions(rule: FeeRule | null) {
  return { available: !!rule, components: (rule?.components ?? []).filter((c) => c.active !== false).map((c) => ({ id: c.id, label: c.label, streams: c.streams ?? [] })),
    baseStreams: baseStreams(rule?.components),
    durations: rule?.durations?.length ? rule.durations : DEFAULT_DURATIONS, categories: rule?.partnerCategories ?? [],
    applicationFeeMinor: rule?.applicationFeeMinor ?? 0, collectAtApplication: rule?.collectAtApplication === true,
    validityDays: rule?.quoteValidityDays ?? DEFAULT_QUOTE_VALIDITY_DAYS, paymentFrequency: "upfront", refundTerms: rule?.refundTerms?.trim() || DEFAULT_REFUND_TERMS, currency: rule?.currency ?? null };
}

let seq = 0;
const quoteRef = () => `FQ-${new Date().getUTCFullYear()}-${Date.now().toString(36).toUpperCase()}${(seq++ % 1296).toString(36).toUpperCase().padStart(2, "0")}`;

/**
 * Store a quote, or return the live one for the same applicant, selection, rule version and tax (no duplicate
 * calculations). A quote is never edited after it is priced: a new calculation is a new quote.
 */
export async function issueQuote(uid: string, input: QuoteInput, opts: { applicationId?: string | null; supersedes?: string | null; nowMs?: number } = {}) {
  const now = opts.nowMs ?? Date.now();
  const { ts, q, rule, cc, tax } = await priceNow(input, { applicant: true, atMs: now });
  if (q.problems.length) throw new HttpsError("failed-precondition", `We can't quote this yet: ${q.problems.join(" ")}`);
  const key = sha(JSON.stringify({ uid, cc, t: [...input.territoryIds].sort(), c: [...q.componentIds].sort(), m: q.durationMonths, cat: q.categoryId, rule: q.ruleId, tax, app: opts.applicationId ?? null }));
  const keyRef = db.doc(`franchiseQuoteKeys/${key}`);
  return db.runTransaction(async (tx) => {
    const k = await tx.get(keyRef);
    if (k.exists && !opts.supersedes) {
      const cur = await tx.get(QUOTES().doc(String(k.get("quoteRef"))));
      if (cur.exists && cur.get("status") === "ACTIVE" && Number(cur.get("expiresMs")) > now) return { ref: cur.id, quote: cur.data()!, deduped: true };
    }
    const ref = quoteRef();
    const doc = { ref, applicantUid: uid, applicationId: opts.applicationId ?? null, countryCode: cc, territoryIds: input.territoryIds, territoryNames: ts.map((t) => t.name), ...q,
      ruleVersion: { ruleId: q.ruleId, effectiveFromMs: rule!.effectiveFromMs }, dedupeKey: key, status: "ACTIVE", createdAtMs: now, expiresMs: now + q.validityDays * DAY,
      supersedes: opts.supersedes ?? null, supersededBy: null, lockedAtMs: null, paidAtMs: null, paymentReferences: [], createdAt: FieldValue.serverTimestamp() };
    tx.create(QUOTES().doc(ref), doc);
    tx.set(keyRef, { quoteRef: ref, at: now });
    tx.update(db.doc(`franchiseFeeRules/${q.ruleId}`), { usedAt: FieldValue.serverTimestamp() });
    if (opts.supersedes) tx.update(QUOTES().doc(opts.supersedes), { status: "SUPERSEDED", supersededBy: ref, supersededAtMs: now });
    return { ref, quote: doc as Record<string, any>, deduped: false };
  });
}

/** What a quote's components cover (stored on the quote; recomputed from its rule version for quotes stored before streams existed). */
export async function quoteStreams(q: Record<string, any>): Promise<{ baseStreams: Stream[]; streamsByComponent: Record<string, Stream[]> }> {
  if (q.baseStreams && q.streamsByComponent) return { baseStreams: q.baseStreams, streamsByComponent: q.streamsByComponent };
  const rule = (await db.doc(`franchiseFeeRules/${q.ruleId}`).get()).data() as FeeRule | undefined;
  return { baseStreams: baseStreams(rule?.components), streamsByComponent: Object.fromEntries((rule?.components ?? []).map((c) => [c.id, c.streams ?? []])) };
}

/** The applicant-facing view of a stored quote (the itemised table and the fee summary). */
export function quoteView(q: Record<string, any> | null | undefined, nowMs = Date.now()) {
  if (!q) return null;
  const expired = !["PAID", "SUPERSEDED"].includes(q.status) && Number(q.expiresMs) <= nowMs;
  return { ref: q.ref, status: expired ? "EXPIRED" : q.status, applicationId: q.applicationId ?? null, countryCode: q.countryCode, currency: q.currency, territoryIds: q.territoryIds,
    territoryNames: q.territoryNames, componentIds: q.componentIds, durationMonths: q.durationMonths, durationLabel: q.durationLabel, categoryId: q.categoryId, categoryLabel: q.categoryLabel,
    lines: q.lines, adjustments: q.adjustments, listTotal: q.listTotal, adjustmentTotal: q.adjustmentTotal, netTotal: q.netTotal, taxTotal: q.taxTotal, total: q.total, tax: q.tax,
    applicationFee: q.applicationFee, collectAtApplication: q.collectAtApplication, payableNow: q.payableNow, paymentFrequency: q.paymentFrequency, refundTerms: q.refundTerms,
    ruleVersion: q.ruleVersion, baseStreams: q.baseStreams ?? null, streamsByComponent: q.streamsByComponent ?? null, grantedStreams: q.grantedStreams ?? null, createdAtMs: q.createdAtMs, expiresMs: q.expiresMs, supersedes: q.supersedes ?? null, supersededBy: q.supersededBy ?? null };
}

/** Fees an application owes from its quote, as separate lines: the non-refundable processing fee and the refundable subscription deposit. */
export function feesFor(q: Pick<SubscriptionQuote, "applicationFee" | "collectAtApplication" | "total">) {
  const applicationFee = q.applicationFee?.total ?? 0, deposit = q.collectAtApplication ? q.total : 0;
  return { applicationFee, deposit, payable: applicationFee + deposit, paid: 0, applicationFeePaid: 0, depositPaid: 0, depositHeld: 0, depositApplied: 0, depositRefunded: 0,
    status: applicationFee + deposit > 0 ? "UNPAID" : "NOT_REQUIRED", attempts: 0, pending: {} as Record<string, unknown>, payments: [] as string[] };
}

/** Is the money due with the application settled (or not required)? */
export const feesSettled = (a: any) => !a?.fees || ["PAID", "NOT_REQUIRED"].includes(a.fees.status);

/* ------------------------------------------------------------------ applicant callables */

function signedIn(req: CallableRequest) { if (!req.auth) throw new HttpsError("unauthenticated", "Sign in with your SeloNaChipa number and PIN."); return req.auth.uid; }

/** Live itemised quote while the applicant chooses territories, components, duration and category. Amounts are always computed here. */
export const partner_quote = onCall(async (req) => {
  const uid = signedIn(req);
  const input = readInput(req.data);
  const { q } = await priceNow(input, { applicant: true });
  if (q.problems.length) return { quote: null, preview: q, problems: q.problems };
  const r = await issueQuote(uid, input);
  return { quote: quoteView(r.quote), problems: [], deduped: r.deduped };
});

/** Recalculate an application's quote when it expired before anything was paid. Returns the quote to show either way. */
export async function refreshApplicationQuote(appId: string, by: string, nowMs = Date.now()) {
  const ref = APPS().doc(appId);
  const app = (await ref.get()).data();
  if (!app?.quoteRef) return { quote: null, requoted: false };
  const cur = (await QUOTES().doc(app.quoteRef).get()).data();
  const paidSomething = Number(app.fees?.paid ?? 0) > 0;
  if (!cur || cur.status === "PAID" || paidSomething || Number(cur.expiresMs) > nowMs) return { quote: cur ?? null, requoted: false };
  const n = await issueQuote(app.applicantUid, { territoryIds: cur.territoryIds, componentIds: cur.componentIds, durationMonths: cur.durationMonths, categoryId: cur.categoryId },
    { applicationId: appId, supersedes: cur.ref, nowMs });
  await QUOTES().doc(n.ref).update({ status: "LOCKED", lockedAtMs: nowMs });
  const fees = { ...feesFor(n.quote as any), attempts: Number(app.fees?.attempts ?? 0), pending: app.fees?.pending ?? {} };
  await ref.update({ quoteRef: n.ref, fees, updatedAtMs: nowMs, quoteHistory: FieldValue.arrayUnion({ from: cur.ref, to: n.ref, atMs: nowMs, by, reason: "Quote expired before payment; recalculated at the fee rule in force" }) });
  return { quote: { ...n.quote, status: "LOCKED" }, requoted: true };
}

export const partner_applicationQuote = onCall(async (req) => {
  const uid = signedIn(req);
  const appId = str(req.data?.applicationId, 60);
  const app = (await APPS().doc(appId).get()).data();
  if (!app || app.applicantUid !== uid) throw new HttpsError("not-found", "Application not found.");
  const r = ["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(app.status) ? await refreshApplicationQuote(appId, uid) : { quote: app.quoteRef ? (await QUOTES().doc(app.quoteRef).get()).data() : null, requoted: false };
  const fresh = (await APPS().doc(appId).get()).data()!;
  return { quote: quoteView(r.quote), requoted: r.requoted, fees: publicFees(fresh), refunds: fresh.refunds ?? [], decisions: fresh.decisions ?? null };
});

export function publicFees(a: any) {
  if (!a?.fees) return null;
  const { pending, ...f } = a.fees;
  return { ...f, pendingPayment: Object.values(pending ?? {}).some((p: any) => p.status === "PENDING" && Date.now() - Number(p.atMs) < PENDING_WINDOW_MS) };
}

/**
 * Pay what the application owes now (application processing fee, plus the subscription fee where the rule collects it
 * with the application). The amount is taken from the stored quote — never from the request. The applicant confirms
 * the quote reference they saw; if the quote expired it is recalculated and shown again before any money moves.
 */
export const partner_applicationPay = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const uid = signedIn(req);
  const appId = str(req.data?.applicationId, 60);
  const wallet = normaliseMsisdn(req.data?.walletMsisdn);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter the mobile money number to pay from.");
  const ref = APPS().doc(appId);
  const app = (await ref.get()).data();
  if (!app || app.applicantUid !== uid) throw new HttpsError("not-found", "Application not found.");
  if (!["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(app.status)) throw new HttpsError("failed-precondition", "This application isn't waiting for payment.");
  if (feesSettled(app)) throw new HttpsError("failed-precondition", "Nothing is due on this application.");
  const r = await refreshApplicationQuote(appId, uid);
  if (r.requoted) return { requoted: true, quote: quoteView(r.quote), message: "Your quote expired and has been recalculated with the current fees. Check the new amount, then pay." };
  if (str(req.data?.quoteRef, 40) !== app.quoteRef) throw new HttpsError("failed-precondition", "Your quote has changed. Reload it and check the amount before paying.");
  const out = await db.runTransaction(async (tx) => {
    const a = (await tx.get(ref)).data()!;
    const f = a.fees;
    const live = Object.entries(f.pending ?? {}).find(([, p]: [string, any]) => p.status === "PENDING" && Date.now() - Number(p.atMs) < PENDING_WINDOW_MS);
    if (live) return { reference: `SELO-FAP-${appId}-${live[0]}`, amount: Number((live[1] as any).amount), existing: true };
    const amount = Number(f.payable) - Number(f.paid);
    if (!(amount > 0)) throw new HttpsError("failed-precondition", "Nothing is due on this application.");
    const n = Number(f.attempts ?? 0) + 1;
    tx.update(ref, { "fees.attempts": n, [`fees.pending.${n}`]: { amount, wallet, atMs: Date.now(), quoteRef: a.quoteRef, status: "PENDING" } });
    return { reference: `SELO-FAP-${appId}-${n}`, amount, existing: false };
  });
  if (out.existing) return { reference: out.reference, amountNgwee: out.amount, alreadyRequested: true };
  const q = (await QUOTES().doc(app.quoteRef).get()).data()!;
  const ok = (await lipila.collect(out.reference, out.amount, wallet, `SeloNaChipa partner application ${q.ref}`, q.currency).catch(() => ({ ok: false }))).ok;
  if (!ok) {
    const n = out.reference.split("-").pop()!;
    await ref.update({ [`fees.pending.${n}.status`]: "FAILED" });
    throw new HttpsError("unavailable", "The payment couldn't start. Try again or use another number.");
  }
  return { reference: out.reference, amountNgwee: out.amount };
});

/** Lipila callback for SELO-FAP-{applicationId}-{n}. Idempotent per reference. A payment arriving after the fees were settled is returned. */
export async function onApplicationPayment(reference: string, ok: boolean, paidAtMs = Date.now()) {
  const m = /^SELO-FAP-([A-Za-z0-9]+)-(\d+)$/.exec(reference);
  if (!m) return "ignored";
  const [, appId, n] = m;
  const ref = APPS().doc(appId), payRef = PAYS().doc(reference);
  const res = await db.runTransaction(async (tx) => {
    const [a, pay] = await Promise.all([tx.get(ref), tx.get(payRef)]);
    if (pay.exists) return { r: "duplicate" as const };
    const app = a.data();
    const pend = app?.fees?.pending?.[n];
    if (!app || !pend) return { r: "unknown" as const };
    if (!ok) { if (pend.status === "PENDING") tx.update(ref, { [`fees.pending.${n}.status`]: "FAILED" }); return { r: "failed" as const }; }
    const f = app.fees;
    const amount = Number(pend.amount);
    const due = Math.max(0, Number(f.payable) - Number(f.paid));
    const take = Math.min(amount, due), extra = amount - take;
    const feePart = Math.min(take, Math.max(0, Number(f.applicationFee) - Number(f.applicationFeePaid)));
    const depositPart = take - feePart;
    const q = (await tx.get(QUOTES().doc(pend.quoteRef))).data();
    tx.create(payRef, { reference, applicationId: appId, applicantUid: app.applicantUid, quoteRef: pend.quoteRef, amountNgwee: amount, applicationFeeNgwee: feePart, depositNgwee: depositPart,
      overpaidNgwee: extra, currency: q?.currency ?? "ZMW", wallet: pend.wallet, method: "mobile_money", provider: "lipila", paidAtMs, createdAt: FieldValue.serverTimestamp() });
    const base = { applicationId: appId, applicantUid: app.applicantUid, countryCode: app.countryCode, currency: q?.currency ?? "ZMW", quoteRef: pend.quoteRef, paymentReference: reference,
      at: FieldValue.serverTimestamp(), atMs: paidAtMs };
    if (feePart > 0) tx.set(db.doc(`franchiseLedger/${reference}-AF`), { ...base, type: "application_fee", refundable: false, amountNgwee: feePart });
    if (depositPart > 0) tx.set(db.doc(`franchiseLedger/${reference}-SD`), { ...base, type: "subscription_deposit", refundable: true, amountNgwee: depositPart });
    const paid = Number(f.paid) + take;
    const fully = paid >= Number(f.payable);
    tx.update(ref, { "fees.paid": paid, "fees.applicationFeePaid": Number(f.applicationFeePaid) + feePart, "fees.depositPaid": Number(f.depositPaid) + depositPart,
      "fees.depositHeld": Number(f.depositHeld) + depositPart, "fees.status": fully ? "PAID" : "PART_PAID", [`fees.pending.${n}.status`]: "PAID",
      "fees.payments": FieldValue.arrayUnion(reference), updatedAtMs: paidAtMs,
      history: FieldValue.arrayUnion({ status: app.status, atMs: paidAtMs, by: "payment", note: `Paid ${(take / 100).toFixed(2)} ${q?.currency ?? ""} on quote ${pend.quoteRef}` }) });
    if (q && take > 0) tx.update(QUOTES().doc(pend.quoteRef), { status: "PAID", paidAtMs: q.paidAtMs ?? paidAtMs, paymentReferences: FieldValue.arrayUnion(reference) });
    return { r: "paid" as const, extra, wallet: pend.wallet as string, uid: app.applicantUid as string, currency: q?.currency ?? "ZMW", quoteRef: pend.quoteRef as string };
  });
  if (res.r !== "paid") return res.r;
  if (res.extra > 0) {
    // Paid twice (e.g. a second number approved late): the surplus goes straight back.
    await sendRefund({ appId, uid: res.uid, amount: res.extra, wallet: res.wallet, currency: res.currency, quoteRef: res.quoteRef, paymentReferences: [reference], lineIds: [],
      reason: "Duplicate payment returned", by: "system", kind: "duplicate" });
  }
  await notify(res.uid, "Partner application payment received", "Thank you. Your payment for your Territory Partner application has been received.", "FRANCHISE").catch(() => undefined);
  return res.extra > 0 ? "paid_with_refund" : "paid";
}

/* ------------------------------------------------------------------ refunds */

let refundSeq = 0;
/** Disburse a refund and record it. The ledger entry and the refund record name the quote, the lines and the original payments. */
async function sendRefund(o: { appId: string; uid: string; amount: number; wallet: string; currency: string; quoteRef: string; paymentReferences: string[]; lineIds: string[]; reason: string; by: string;
  kind: "unsuccessful" | "withdrawn" | "declined" | "duplicate" }) {
  const reference = `SELO-FRF-${o.appId}-${Date.now().toString(36)}${(refundSeq++ % 36).toString(36)}`;
  await db.doc(`franchiseRefunds/${reference}`).create({ reference, applicationId: o.appId, applicantUid: o.uid, quoteRef: o.quoteRef, paymentReferences: o.paymentReferences, lineIds: o.lineIds,
    amountNgwee: o.amount, currency: o.currency, wallet: o.wallet, reason: o.reason, kind: o.kind, by: o.by, atMs: Date.now(), createdAt: FieldValue.serverTimestamp() });
  await db.doc(`franchiseLedger/${reference}`).set({ type: o.kind === "duplicate" ? "duplicate_payment_refund" : "subscription_deposit_refund", applicationId: o.appId, applicantUid: o.uid,
    quoteRef: o.quoteRef, paymentReferences: o.paymentReferences, lineIds: o.lineIds, currency: o.currency, amountNgwee: -o.amount, reference, at: FieldValue.serverTimestamp(), atMs: Date.now() });
  const { disburse } = await import("../escrow");
  await disburse(reference, "franchise_refund", o.uid, o.amount, o.wallet, undefined, { currency: o.currency, applicationId: o.appId, quoteRef: o.quoteRef, paymentReferences: o.paymentReferences });
  return reference;
}

/** Line money states on an application: held (paid, undecided or pending), applied (to the subscription invoice), refunded. */
export type LineMoney = Record<string, "held" | "applied" | "refunded">;

/**
 * Refund the deposit share of these quote lines (each line's quoted total, which already includes its share of every
 * discount and tax). Lines already refunded or applied are skipped, so running it twice refunds once.
 * The non-refundable application processing fee is never touched.
 */
export async function refundLines(appId: string, lineIds: string[] | "all_held", reason: string, by: string, kind: "unsuccessful" | "withdrawn" | "declined") {
  const ref = APPS().doc(appId);
  const pays = await PAYS().where("applicationId", "==", appId).get();
  const deposits = pays.docs.filter((p) => Number(p.get("depositNgwee")) > 0);
  const plan = await db.runTransaction(async (tx) => {
    const app = (await tx.get(ref)).data();
    if (!app?.quoteRef || !(Number(app.fees?.depositHeld ?? 0) > 0)) return null;
    const q = (await tx.get(QUOTES().doc(app.quoteRef))).data();
    if (!q) return null;
    const money: LineMoney = { ...(app.lineMoney ?? {}) };
    const want = (q.lines as QuoteLine[]).filter((l) => (lineIds === "all_held" || lineIds.includes(l.lineId)) && (money[l.lineId] ?? "held") === "held");
    if (!want.length) return null;
    const amount = Math.min(want.reduce((a, l) => a + l.total, 0), Number(app.fees.depositHeld));
    for (const l of want) money[l.lineId] = "refunded";
    tx.update(ref, { lineMoney: money, "fees.depositHeld": Number(app.fees.depositHeld) - amount, "fees.depositRefunded": Number(app.fees.depositRefunded ?? 0) + amount, updatedAtMs: Date.now() });
    return { amount, lines: want.map((l) => l.lineId), uid: app.applicantUid as string, quoteRef: app.quoteRef as string, currency: q.currency as string,
      wallet: String(deposits[deposits.length - 1]?.get("wallet") ?? app.personal?.msisdn ?? ""), paymentReferences: deposits.map((p) => p.id) };
  });
  if (!plan || !(plan.amount > 0)) return null;
  const reference = await sendRefund({ appId, uid: plan.uid, amount: plan.amount, wallet: plan.wallet, currency: plan.currency, quoteRef: plan.quoteRef, paymentReferences: plan.paymentReferences,
    lineIds: plan.lines, reason, by, kind });
  await ref.update({ refunds: FieldValue.arrayUnion({ reference, amountNgwee: plan.amount, lineIds: plan.lines, reason, kind, quoteRef: plan.quoteRef, paymentReferences: plan.paymentReferences, atMs: Date.now(), by }) });
  await notify(plan.uid, "Partner application refund", `A refund of ${(plan.amount / 100).toFixed(2)} ${plan.currency} is on its way to your mobile money wallet.`, "FRANCHISE").catch(() => undefined);
  return { reference, amountNgwee: plan.amount, lineIds: plan.lines };
}

/**
 * The partner proceeded with the appointment (accepted the agreement): the deposit share of the approved lines pays the
 * subscription invoice. Idempotent (fixed reference; settleInvoice records it once).
 */
export async function applyDeposit(appId: string) {
  const ref = APPS().doc(appId);
  const app = (await ref.get()).data();
  if (!app?.subscriptionId || !app.quoteRef || app.fees?.depositAppliedRef || !(Number(app.fees?.depositHeld ?? 0) > 0)) return null;
  const q = (await QUOTES().doc(app.quoteRef).get()).data();
  const sub = (await db.doc(`franchiseSubscriptions/${app.subscriptionId}`).get()).data();
  if (!q || !sub) return null;
  const money: LineMoney = { ...(app.lineMoney ?? {}) };
  const approved = (q.lines as QuoteLine[]).filter((l) => app.decisions?.[l.lineId] === "approved" && (money[l.lineId] ?? "held") === "held");
  const amount = Math.min(approved.reduce((a, l) => a + l.total, 0), Number(app.fees.depositHeld));
  if (!(amount > 0)) return null;
  const reference = `SELO-FAP-${appId}-APPLIED`;
  const { settleInvoice } = await import("./admin");
  const r = await settleInvoice(app.subscriptionId, sub.currentInvoiceId, reference, { amountNgwee: amount, source: "application_deposit", quoteRef: app.quoteRef,
    paymentReference: (app.fees.payments ?? []).join(",") || null });
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data()!;
    if (cur.fees?.depositAppliedRef) return;
    const m: LineMoney = { ...(cur.lineMoney ?? {}) };
    for (const l of approved) m[l.lineId] = "applied";
    tx.update(ref, { lineMoney: m, "fees.depositHeld": Number(cur.fees.depositHeld) - amount, "fees.depositApplied": Number(cur.fees.depositApplied ?? 0) + amount,
      "fees.depositAppliedRef": reference, updatedAtMs: Date.now() });
    tx.set(db.doc(`franchiseLedger/${reference}-DA`), { type: "subscription_deposit_applied", applicationId: appId, applicantUid: cur.applicantUid, quoteRef: cur.quoteRef, currency: q.currency,
      amountNgwee: -amount, subscriptionPaymentReference: reference, lineIds: approved.map((l) => l.lineId), at: FieldValue.serverTimestamp(), atMs: Date.now() });
  });
  if (r === "paid" || r === "part_paid") {
    try { const { tpOnPayment } = await import("../growth/tpReferral"); await tpOnPayment(reference); } catch { /* never blocks */ }
  }
  return { reference, amountNgwee: amount, result: r };
}

/* ------------------------------------------------------------------ admin */

const READ = ["finance", "operations", "compliance", "analyst"] as const;

export const admin_franchise_quotes = onCall(async (req) => {
  const a = await requireScopedAdmin(req, ...READ);
  if (a.scope !== null) throw new HttpsError("permission-denied", "Quotes are listed globally.");
  const s = await QUOTES().orderBy("createdAtMs", "desc").limit(200).get();
  return { quotes: s.docs.map((d) => quoteView(d.data())) };
});

/** Admin preview of any selection at the rule in force (or a given date), without storing a quote. */
export const admin_franchise_quotePreview = onCall(async (req) => {
  await requireScopedAdmin(req, "finance", "operations", "analyst");
  const { q, rule } = await priceNow(readInput(req.data), { applicant: false, atMs: Number(req.data?.atMs) || Date.now() });
  return { quote: q, options: quoteOptions(rule) };
});

/**
 * Reconcile application money: payments = fees paid; ledger (fee + deposit) = payments; deposit held = paid − applied − refunded;
 * every refund has a payout; amounts on each paid quote unchanged.
 */
export async function reconcileApplicationFees() {
  const apps = await APPS().where("fees.payable", ">", 0).get();
  const issues: { applicationId: string; problem: string }[] = [];
  let collected = 0, refunded = 0, held = 0;
  for (const d of apps.docs) {
    const a = d.data(), f = a.fees;
    const [pays, led, refs] = await Promise.all([PAYS().where("applicationId", "==", d.id).get(), db.collection("franchiseLedger").where("applicationId", "==", d.id).get(),
      db.collection("franchiseRefunds").where("applicationId", "==", d.id).get()]);
    const paid = pays.docs.reduce((s, p) => s + Number(p.get("amountNgwee")) - Number(p.get("overpaidNgwee") ?? 0), 0);
    const byType = (t: string) => led.docs.filter((l) => l.get("type") === t).reduce((s, l) => s + Number(l.get("amountNgwee")), 0);
    collected += paid; held += Number(f.depositHeld ?? 0);
    if (paid !== Number(f.paid)) issues.push({ applicationId: d.id, problem: `Payments total ${paid}; the application shows ${f.paid} paid.` });
    if (byType("application_fee") + byType("subscription_deposit") !== paid) issues.push({ applicationId: d.id, problem: "Ledger fee + deposit differs from payments." });
    if (byType("application_fee") > Number(f.applicationFee)) issues.push({ applicationId: d.id, problem: "More application fee recorded than the quote." });
    const depRefund = -byType("subscription_deposit_refund"), applied = -byType("subscription_deposit_applied");
    refunded += depRefund;
    if (byType("subscription_deposit") - applied - depRefund !== Number(f.depositHeld ?? 0)) issues.push({ applicationId: d.id, problem: `Deposit held ${f.depositHeld} differs from ledger.` });
    for (const r of refs.docs) {
      const p = (await db.doc(`payouts/${r.id}`).get()).data();
      if (!p) issues.push({ applicationId: d.id, problem: `Refund ${r.id} has no payout record.` });
      else if (p.status !== "DISBURSED") issues.push({ applicationId: d.id, problem: `Refund ${r.id} payout is ${p.status}.` });
    }
    for (const qRef of new Set(pays.docs.map((p) => String(p.get("quoteRef"))))) {
      const q = (await QUOTES().doc(qRef).get()).data();
      if (!q) { issues.push({ applicationId: d.id, problem: `Paid quote ${qRef} is missing.` }); continue; }
      const sum = (q.lines as QuoteLine[]).reduce((s, l) => s + l.total, 0);
      if (sum !== q.total) issues.push({ applicationId: d.id, problem: `Quote ${qRef} lines (${sum}) don't add up to its total (${q.total}).` });
    }
  }
  return { applications: apps.size, collectedNgwee: collected, refundedNgwee: refunded, heldNgwee: held, issues };
}

export const admin_franchise_applicationReconcile = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Reconciliation is global.");
  const r = await reconcileApplicationFees();
  await audit(a, "franchise.application_reconcile", "franchiseApplications", null, { issues: r.issues.length }, ip(req));
  return r;
});
