/**
 * Real Estate — Phases 3–6 (offers and negotiation, transactions, instalments, escrow, completion, disputes, rentals,
 * services and Growth Network): everything here moves money only through the existing rails — Lipila collections and
 * payouts, the append-only escrow_ledger, escrow_releases guards, the seller's Selo Ledger (sellerStats + ledgers),
 * platformRevenue (→ Territory Partner commissions) and the Growth Network engine (→ the buyer's referrer).
 *
 * Rules that never bend: a payment counts only when the provider confirms it; a callback is applied once; money paid
 * beyond what's owed is refunded to the wallet it came from; a disputed transaction can't release; a sale releases only
 * after two different finance approvals (admin.ts); commission rates are locked when the offer is accepted; and no
 * purchase money is collected in a country until its escrow arrangement with an authorised partner is confirmed.
 */
import { smsName } from "../smsala/text";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { DELIVERY_CODE_SECRET, LIPILA_API_KEY, SMS_SECRETS, db } from "../config";
/** Release-code callables read the delivery-code secret (hashing) and send SMS. */
const CODE = { secrets: [...SMS_SECRETS, LIPILA_API_KEY, DELIVERY_CODE_SECRET] };
import { collectionFailureReason, network, operatorLabel } from "../domain";
import { disburse } from "../escrow";
import { writeLedger } from "../ledger";
import { sellerCutInTx, sellerFeeMode } from "../payouts/withdrawalFees";
import { isFailed, isSuccessful, lipila } from "../lipila";
import { notify, requireUser } from "../util";
import { nextPayment, splitInstallments } from "../auto/core";
import {
  HOLDING, PAYABLE, PLAN_PRESETS, RELEASE_HELP, SERVICE_LABEL, TXN_HELP, applySchedule, buildPlan, canMove, cancellationSplit, countryCfg, depositReturn,
  moveInCharges, offerProblems, planProblems, releaseProblems, rentalCommission, saleCommission, settleSale, txnLimit,
  type CountryRe, type Part, type Service, type TxnStatus,
} from "./core";
import { withCover } from "../media/publicUrl";
import { R, countryOn, cover, idOf, money, newTxnId, now, reConfig, shortName, text, timeline, txnSummary } from "./store";
import { PAY } from "./seller";

const DAY = 86_400_000;
const PENDING_GRACE_MS = 10 * 60_000;
const REF_RE = /^SELO-RE-(RE[A-Z0-9]{8})-(\d{1,4})$/;
const dl = (id: string) => `selo://property/txn/${id}`;
async function userOf(uid: string) { return (await db.doc(`users/${uid}`).get()).data() ?? {}; }

/** What the seller confirms before asking the buyer to confirm completion (sale). */
export const SALE_CHECKLIST = ["Contract of sale signed by both parties", "Original title documents handed to the buyer or their conveyancer",
  "Transfer forms and consents signed", "Rates, ground rent and utilities cleared to date", "Keys and access handed over / vacant possession given"];
/** What the buyer confirms (each is the buyer's own check, not SeloNaChipa's). */
export const BUYER_CHECKLIST = ["I have the signed contract of sale", "My conveyancer or I have the title documents and signed transfer forms",
  "I have inspected the property and received the keys or access", "Any agreed services were delivered"];
export const DISPUTE_REASONS = ["seller_not_transferring", "documents_problem", "property_not_as_described", "access_not_given", "payment_problem", "service_not_delivered",
  "deposit_deductions", "other"] as const;

/* ------------------------------------------------------------------ state helpers */

function move(tx: Transaction, id: string, from: TxnStatus, to: TxnStatus, upd: Record<string, unknown>, by: string, event?: string, force = false) {
  if (!force && !canMove(from, to)) throw new HttpsError("failed-precondition", `This transaction can't go from ${from.toLowerCase()} to ${to.toLowerCase()}.`);
  tx.update(R.txn(id), { ...upd, status: to, updatedAtMs: now(), ...(from !== to ? { statusHistory: FieldValue.arrayUnion({ from, to, atMs: now(), by }) } : {}) });
  timeline(tx, id, event ?? to, by, { from, to });
}
async function loadTxn(id: string) {
  const t = (await R.txn(id).get()).data();
  if (!t) throw new HttpsError("not-found", "Transaction not found.");
  return t;
}
const partyOf = (t: any, uid: string): "BUYER" | "SELLER" | null => (t.buyerUid === uid ? "BUYER" : t.sellerUid === uid ? "SELLER" : null);
async function cfgFor(cc: string) { return countryCfg(await reConfig(), cc); }
function listingStatusFor(t: { kind: string; status: TxnStatus }): string | null {
  if (["AGREED"].includes(t.status)) return "UNDER_OFFER";
  if (["RESERVED", "PART_PAID", "FULLY_PAID", "COMPLETION_PENDING", "BUYER_CONFIRMED", "RELEASE_ELIGIBLE", "DISPUTED"].includes(t.status)) return t.kind === "RENTAL" ? "UNDER_OFFER" : "RESERVED";
  if (t.status === "SETTLED" || t.status === "PARTLY_REFUNDED") return "SOLD";
  if (t.status === "ACTIVE_TENANCY") return "RENTED";
  return null;
}
function syncListing(tx: Transaction, t: any, to: TxnStatus) {
  if (t.kind === "SERVICE") return;
  const st = listingStatusFor({ kind: t.kind, status: to });
  if (st) tx.update(R.listing(t.listingId), { status: st, activeTxnId: ["SOLD"].includes(st) ? null : t.id ?? t.number, updatedAtMs: now(), ...(st === "SOLD" ? { soldAtMs: now() } : {}) });
}

/** Default due dates: deposit now; the rest spread evenly up to the completion date (or monthly when none). */
function defaultDue(n: number, completionByMs: number | null, t = now()): (number | null)[] {
  if (n <= 1) return [t];
  const end = completionByMs && completionByMs > t + n * 7 * DAY ? completionByMs : t + (n - 1) * 30 * DAY;
  const step = Math.floor((end - t) / (n - 1));
  return Array.from({ length: n }, (_, i) => (i === 0 ? t : t + step * i));
}
function planFrom(d: any, priceMinor: number, completionByMs: number | null, c: CountryRe): Part[] {
  const pcts: number[] = Array.isArray(d.planPcts) && d.planPcts.length ? d.planPcts.map(Number) : PLAN_PRESETS[String(d.plan ?? "FULL")] ?? PLAN_PRESETS.FULL;
  let parts: Part[];
  try { parts = buildPlan(priceMinor, pcts, Array.isArray(d.dueAtMs) && d.dueAtMs.length === pcts.length ? d.dueAtMs.map((x: unknown) => (x ? Number(x) : null)) : defaultDue(pcts.length, completionByMs)); }
  catch (e) { throw new HttpsError("invalid-argument", "Payment parts must be positive and add up to 100%."); }
  parts[0].dueAtMs = parts[0].dueAtMs ?? now();
  const p = planProblems(parts, priceMinor, c, now() - 60_000);
  if (p.length) throw new HttpsError("invalid-argument", p[0]);
  return parts;
}
function pickServices(l: any, ids: unknown): Service[] {
  const want = new Set(((Array.isArray(ids) ? ids : []) as unknown[]).map(String));
  return ((l.services ?? []) as Service[]).filter((s) => s.active && want.has(s.id) && s.priceMinor > 0 && ["FIXED", "FROM", "PER_SIZE", "BY_LOCATION", "CONSULTATION"].includes(s.pricing));
}

/* ================================================================== offers */

/** Buyer makes an offer: amount, payment plan (full / 2 / 4 parts or custom), validity, completion date, conditions, services. */
export const re_offer = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const id = idOf(d.listingId, "listing");
  const l = (await R.listing(id).get()).data();
  if (!l || l.status !== "ACTIVE" || l.purpose !== "SALE") throw new HttpsError("failed-precondition", l?.status === "RESERVED" || l?.status === "UNDER_OFFER" ? "This property already has an accepted offer." : "This property isn't taking offers.");
  if (l.sellerUid === uid) throw new HttpsError("failed-precondition", "That's your own listing.");
  const { c } = await countryOn(l.countryCode);
  const amount = Math.round(Number(d.amountMinor));
  const bad = offerProblems(amount, l.priceMinor, l.acceptOffers !== false, "BUYER");
  if (bad) throw new HttpsError("invalid-argument", bad);
  const hours = c.offerHours.includes(Number(d.validityHours)) ? Number(d.validityHours) : c.offerHours[c.offerHours.length - 1] ?? 72;
  const completionByMs = Number(d.completionByMs) > now() ? Number(d.completionByMs) : null;
  const plan = planFrom(d, amount, completionByMs, c);
  const services = pickServices(l, d.serviceIds);
  const open = await R.offers().where("listingId", "==", id).where("buyerUid", "==", uid).where("status", "==", "OPEN").limit(1).get();
  if (!open.empty) throw new HttpsError("already-exists", "You already have an open offer on this property. Change it from your offers.");
  const u = await userOf(uid);
  const terms = { amountMinor: amount, plan, validityHours: hours, completionByMs, conditions: text(d.conditions, 600), serviceIds: services.map((s) => s.id), note: text(d.note, 300) };
  const ref = R.offers().doc();
  await db.runTransaction(async (tx) => {
    tx.create(ref, { listingId: id, listingTitle: l.title, coverUrl: cover(l), sellerUid: l.sellerUid, sellerName: l.sellerName, buyerUid: uid,
      buyerName: shortName(u.fullName), countryCode: l.countryCode, currency: l.currency, askingMinor: l.priceMinor, ...terms, by: "BUYER", status: "OPEN", round: 1,
      expiresAtMs: now() + hours * 3_600_000, createdAtMs: now(), updatedAtMs: now(), history: [{ by: "BUYER", ...terms, atMs: now(), action: "OFFER" }] });
    tx.update(R.listing(id), { offersCount: FieldValue.increment(1), enquiries: FieldValue.increment(1) });
  });
  await notify(l.sellerUid, "New offer", `${shortName(u.fullName)} offered ${money(amount, l.currency)} for ${l.title} (${plan.length === 1 ? "in full" : `${plan.length} payments`}). It expires in ${hours} hours.`, "RE_OFFER", `selo://property/offer/${ref.id}`).catch(() => undefined);
  return { id: ref.id, expiresAtMs: now() + hours * 3_600_000 };
});

/** Accept, reject, counter (new amount/plan/terms) or withdraw. Each step is kept in the offer's history permanently. */
export const re_offerRespond = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const oid = idOf(d.id, "offer");
  const action = String(d.action ?? "");
  const o0 = (await R.offer(oid).get()).data();
  if (!o0) throw new HttpsError("not-found", "Offer not found.");
  const me = o0.buyerUid === uid ? "BUYER" : o0.sellerUid === uid ? "SELLER" : null;
  if (!me) throw new HttpsError("not-found", "Offer not found.");
  if (o0.status !== "OPEN") throw new HttpsError("failed-precondition", `This offer is ${String(o0.status).toLowerCase()}.`);
  if (o0.expiresAtMs < now()) throw new HttpsError("failed-precondition", "This offer has expired.");
  if (action === "accept") {
    if (me === o0.by) throw new HttpsError("failed-precondition", "Wait for the other side to respond to your terms.");
    const txnId = await acceptOffer(oid, uid, d);
    return { txnId };
  }
  const { c } = await countryOn(o0.countryCode);
  let msg = "";
  await db.runTransaction(async (tx) => {
    const o = (await tx.get(R.offer(oid))).data()!;
    if (o.status !== "OPEN") throw new HttpsError("failed-precondition", "This offer has changed. Refresh and try again.");
    if (action === "reject") {
      if (me === o.by) throw new HttpsError("failed-precondition", "You can withdraw your own offer instead.");
      tx.update(R.offer(oid), { status: "REJECTED", closedAtMs: now(), updatedAtMs: now(), history: FieldValue.arrayUnion({ by: me, action: "REJECT", note: text(d.note, 300), atMs: now() }) });
      msg = `${me === "SELLER" ? "The seller" : "The buyer"} declined the offer on ${o.listingTitle}.`;
    } else if (action === "withdraw") {
      if (me !== o.by) throw new HttpsError("failed-precondition", "You can reject or counter the other side's terms.");
      tx.update(R.offer(oid), { status: "WITHDRAWN", closedAtMs: now(), updatedAtMs: now(), history: FieldValue.arrayUnion({ by: me, action: "WITHDRAW", atMs: now() }) });
      msg = `The offer on ${o.listingTitle} was withdrawn.`;
    } else if (action === "counter") {
      if (me === o.by) throw new HttpsError("failed-precondition", "Wait for the other side to respond.");
      if (o.round >= 10) throw new HttpsError("resource-exhausted", "Too many rounds. Agree terms, or start again.");
      const amount = Math.round(Number(d.amountMinor ?? o.amountMinor));
      const bad = offerProblems(amount, o.askingMinor, true, me);
      if (bad) throw new HttpsError("invalid-argument", bad);
      const hours = c.offerHours.includes(Number(d.validityHours)) ? Number(d.validityHours) : o.validityHours;
      const completionByMs = d.completionByMs !== undefined ? (Number(d.completionByMs) > now() ? Number(d.completionByMs) : null) : o.completionByMs;
      const plan = d.planPcts || d.plan || amount !== o.amountMinor ? planFrom({ planPcts: d.planPcts ?? (d.plan ? undefined : o.plan.map((p: Part) => p.pct)), plan: d.plan, dueAtMs: d.dueAtMs }, amount, completionByMs, c) : o.plan;
      const terms = { amountMinor: amount, plan, validityHours: hours, completionByMs, conditions: d.conditions !== undefined ? text(d.conditions, 600) : o.conditions,
        serviceIds: o.serviceIds, note: text(d.note, 300) };
      tx.update(R.offer(oid), { ...terms, by: me, round: o.round + 1, expiresAtMs: now() + hours * 3_600_000, updatedAtMs: now(), history: FieldValue.arrayUnion({ by: me, ...terms, action: "COUNTER", atMs: now() }) });
      msg = `${me === "SELLER" ? "The seller" : "The buyer"} countered with ${money(amount, o.currency)} for ${o.listingTitle}. It expires in ${hours} hours.`;
    } else throw new HttpsError("invalid-argument", "Unknown action.");
  });
  await notify(me === "SELLER" ? o0.buyerUid : o0.sellerUid, "Offer update", msg, "RE_OFFER", `selo://property/offer/${oid}`).catch(() => undefined);
  return { ok: true };
});

/** Buy now: an offer at the asking price that the seller pre-agreed by enabling Buy now. Creates the transaction at once. */
export const re_buyNow = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const id = idOf(d.listingId, "listing");
  const l = (await R.listing(id).get()).data();
  if (!l || l.status !== "ACTIVE" || l.purpose !== "SALE" || l.buyNow === false) throw new HttpsError("failed-precondition", "Buy now isn't available for this property.");
  if (l.sellerUid === uid) throw new HttpsError("failed-precondition", "That's your own listing.");
  const { c } = await countryOn(l.countryCode);
  if (!c.paymentsEnabled) throw new HttpsError("failed-precondition", "In-app property payments aren't open in this country yet. Make an offer or book a viewing instead.");
  const completionByMs = Number(d.completionByMs) > now() ? Number(d.completionByMs) : null;
  const plan = planFrom(d, l.priceMinor, completionByMs, c);
  const services = pickServices(l, d.serviceIds);
  const u = await userOf(uid);
  const terms = { amountMinor: l.priceMinor, plan, validityHours: 1, completionByMs, conditions: "", serviceIds: services.map((s) => s.id), note: "Buy now at the asking price" };
  const ref = R.offers().doc();
  await ref.set({ listingId: id, listingTitle: l.title, coverUrl: cover(l), sellerUid: l.sellerUid, sellerName: l.sellerName, buyerUid: uid,
    buyerName: shortName(u.fullName), countryCode: l.countryCode, currency: l.currency, askingMinor: l.priceMinor, ...terms, by: "BUYER", status: "OPEN", round: 1, buyNow: true,
    expiresAtMs: now() + 3_600_000, createdAtMs: now(), updatedAtMs: now(), history: [{ by: "BUYER", ...terms, atMs: now(), action: "BUY_NOW" }] });
  const txnId = await acceptOffer(ref.id, "buy_now", {});
  return { txnId };
});

/**
 * Accepting creates the transaction (one at a time per property): agreement v1 from the agreed terms, commission and
 * Growth Network shares locked, the listing marked under offer, other open offers closed with a note.
 */
async function acceptOffer(oid: string, by: string, d: any): Promise<string> {
  const cfg = await reConfig();
  const txnId = newTxnId();
  const out = await db.runTransaction(async (tx) => {
    const os = await tx.get(R.offer(oid));
    const o = os.data()!;
    const [ls, ss, others, bu] = await Promise.all([tx.get(R.listing(o.listingId)), tx.get(R.seller(o.sellerUid)),
      tx.get(R.offers().where("listingId", "==", o.listingId).where("status", "==", "OPEN").limit(50)), tx.get(db.doc(`users/${o.buyerUid}`))]);
    const l = ls.data();
    if (o.status !== "OPEN" || o.expiresAtMs < now()) throw new HttpsError("failed-precondition", "This offer is no longer open.");
    if (!l || l.status !== "ACTIVE" || l.activeTxnId) throw new HttpsError("failed-precondition", "This property already has an accepted offer.");
    if (ss.get("status") !== "APPROVED") throw new HttpsError("failed-precondition", "The seller's account isn't able to accept offers right now.");
    const c = countryCfg(cfg, l.countryCode);
    const com = saleCommission(c.commission, o.amountMinor);
    const services = pickServices(l, o.serviceIds).map((s) => ({ id: s.id, kind: s.kind, label: SERVICE_LABEL[s.kind] ?? s.name, name: s.name, priceMinor: s.priceMinor, payee: s.payee, provider: s.provider, licence: s.licence }));
    const servicesMinor = services.reduce((a, s) => a + s.priceMinor, 0);
    const resFee = Math.max(0, Math.min(o.plan[0].amountMinor, Math.round(Number(d.reservationFeeMinor ?? o.plan[0].amountMinor))));
    const resDays = Math.max(1, Math.min(c.reservationMaxDays, Math.round(Number(d.reservationDays ?? 14))));
    const t = {
      id: txnId, number: txnId, kind: "SALE", listingId: o.listingId, listingTitle: l.title, coverUrl: cover(l), offerId: oid,
      sellerUid: o.sellerUid, sellerName: l.sellerName, buyerUid: o.buyerUid, buyerName: o.buyerName, buyerMsisdn: bu.get("msisdn") ?? null,
      countryCode: l.countryCode, currency: l.currency, priceMinor: o.amountMinor, askingMinor: l.priceMinor, plan: o.plan, receivedMinor: 0,
      services, servicesMinor, servicesReceivedMinor: 0, completionByMs: o.completionByMs ?? null, conditions: o.conditions ?? "",
      reservation: { feeMinor: resFee, days: resDays, forfeit: d.forfeitOnWithdrawal === true, untilMs: null },
      commission: { pct: com.pct, fixedMinor: com.fixedMinor, estimateMinor: com.amountMinor, growthPartnerPct: c.share.growthPartnerPct, buyerReferrerPct: c.share.buyerReferrerPct, servicePct: c.commission.servicePct },
      escrow: { partnerName: c.escrow.partnerName || null, arrangementRef: c.escrow.arrangementRef || null, confirmed: c.escrow.confirmed },
      agreementVersion: 1, sellerAgreedAtMs: now(), buyerAgreedAtMs: null, status: "AGREED", paySeq: 0, pendingRef: null, missed: 0, disputeOpen: false, hold: null,
      createdAtMs: now(), updatedAtMs: now(), statusHistory: [{ from: null, to: "AGREED", atMs: now(), by }],
    };
    tx.create(R.txn(txnId), t);
    tx.set(R.agreement(txnId, 1), agreementDoc(t, l, c));
    tx.update(os.ref, { status: "ACCEPTED", txnId, acceptedAtMs: now(), updatedAtMs: now(), history: FieldValue.arrayUnion({ by: by === "buy_now" ? "SYSTEM" : (by === o.sellerUid ? "SELLER" : "BUYER"), action: "ACCEPT", atMs: now() }) });
    tx.update(ls.ref, { status: "UNDER_OFFER", activeTxnId: txnId, updatedAtMs: now() });
    for (const x of others.docs) if (x.id !== oid) tx.update(x.ref, { status: "SUPERSEDED", closedAtMs: now(), updatedAtMs: now(), history: FieldValue.arrayUnion({ by: "SYSTEM", action: "ANOTHER_OFFER_ACCEPTED", atMs: now() }) });
    timeline(tx, txnId, "OFFER_ACCEPTED", by, { offerId: oid, amountMinor: o.amountMinor });
    return { o, l, others: others.docs.filter((x) => x.id !== oid).map((x) => x.get("buyerUid") as string) };
  });
  const { o } = out;
  await notify(o.buyerUid, "Offer accepted", `${o.listingTitle}: ${money(o.amountMinor, o.currency)} agreed. Read the agreement and make your first payment to reserve it.`, "RE_TXN", dl(txnId)).catch(() => undefined);
  await notify(o.sellerUid, "Transaction created", `${txnId} · ${o.listingTitle} at ${money(o.amountMinor, o.currency)}. The buyer has been asked to pay.`, "RE_TXN", dl(txnId)).catch(() => undefined);
  for (const b of out.others) await notify(b, "Another offer was accepted", `The seller accepted another offer on ${o.listingTitle}. We'll tell you if it becomes available again.`, "RE_OFFER", `selo://property/listing/${o.listingId}`).catch(() => undefined);
  return txnId;
}

/** The written terms both sides agree to (versioned; a change needs a new version both accept). */
function agreementDoc(t: any, l: any, c: CountryRe) {
  const m = (v: number) => money(v, t.currency);
  const lines = [
    `Property: ${l.title}${l.suburb ? `, ${l.suburb}` : ""}${l.town ? `, ${l.town}` : ""} (listing ${t.listingId}).`,
    `Seller: ${t.sellerName}. Buyer: ${t.buyerName}.`,
    t.kind === "RENTAL" ? `Rent ${m(t.rentMinor)} per month from ${new Date(t.moveInMs ?? now()).toISOString().slice(0, 10)} for ${t.months} months. Deposit ${m(t.depositMinor)} (held separately and refundable less agreed deductions).`
      : `Agreed price: ${m(t.priceMinor)}${t.askingMinor && t.askingMinor !== t.priceMinor ? ` (asking was ${m(t.askingMinor)})` : ""}.`,
    `Payment plan: ${(t.plan as Part[]).map((p) => `${p.label} ${m(p.amountMinor)}${p.dueAtMs ? ` by ${new Date(p.dueAtMs).toISOString().slice(0, 10)}` : ""}`).join("; ")}.`,
    ...(t.reservation?.feeMinor ? [`Reservation: once ${m(t.reservation.feeMinor)} is paid the property is reserved for ${t.reservation.days} days. It counts toward the price. ${t.reservation.forfeit ? "If the buyer withdraws, the reservation fee goes to the seller." : "If the buyer withdraws, the reservation fee is refunded."}`] : []),
    ...(t.completionByMs ? [`Target completion: ${new Date(t.completionByMs).toISOString().slice(0, 10)}.`] : []),
    ...(t.conditions ? [`Conditions: ${t.conditions}`] : []),
    ...(t.services?.length ? [`Services (separate from the property price): ${t.services.map((s: any) => `${s.label} ${m(s.priceMinor)}${s.payee === "THIRD_PARTY" ? ` by ${s.provider}` : ""}`).join("; ")}.`] : []),
    `Payments are made only in the SeloNaChipa app by mobile money (or a bank transfer recorded by SeloNaChipa finance) and are held${t.escrow?.partnerName ? ` with ${t.escrow.partnerName}` : ""} until completion is confirmed and two SeloNaChipa finance approvals release them.`,
    t.kind === "RENTAL" ? `SeloNaChipa's commission (${c.commission.rentalPct}% of rent) is deducted from rent before it reaches the landlord. The tenant pays no commission.`
      : `SeloNaChipa's commission (${t.commission.pct}%${t.commission.fixedMinor ? ` + ${m(t.commission.fixedMinor)}` : ""} of the price) is deducted from the seller's proceeds. The buyer pays the agreed price only.`,
    "If a payment is missed by more than the grace period twice, the seller may cancel; money held is then refunded as these terms say.",
    "Either side can report a problem; disputed money is frozen until SeloNaChipa decides. SeloNaChipa is not a party to the sale, does not guarantee title and does not give legal advice. Use a qualified conveyancer.",
  ];
  return { version: 1, kind: t.kind, lines, createdAtMs: now(), sellerAgreedAtMs: t.sellerAgreedAtMs ?? now(), buyerAgreedAtMs: null };
}

/** The buyer agrees to the written terms (needed before the first payment). */
export const re_agree = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.txnId, "transaction");
  if (req.data?.accept !== true) throw new HttpsError("invalid-argument", "Tick the box to agree to the terms.");
  await db.runTransaction(async (tx) => {
    const t = (await tx.get(R.txn(id))).data();
    if (!t || t.buyerUid !== uid) throw new HttpsError("not-found", "Transaction not found.");
    if (t.buyerAgreedAtMs) return;
    tx.update(R.txn(id), { buyerAgreedAtMs: now(), updatedAtMs: now() });
    tx.update(R.agreement(id, t.agreementVersion ?? 1), { buyerAgreedAtMs: now() });
    timeline(tx, id, "BUYER_AGREED", uid, { version: t.agreementVersion ?? 1 });
  });
  return { ok: true };
});

/* ================================================================== payments */

/** Outstanding for a purpose; the default request is the rest of the next instalment (never more than the wallet limit). */
function owed(t: any, purpose: string) {
  if (purpose === "SERVICES") return Math.max(0, (t.servicesMinor ?? 0) - (t.servicesReceivedMinor ?? 0));
  if (purpose === "RENT") return t.rentMinor ?? 0;
  return Math.max(0, t.priceMinor - (t.receivedMinor ?? 0));
}
function suggested(t: any, purpose: string, graceDays: number) {
  if (purpose !== "PROPERTY") return owed(t, purpose);
  const s = applySchedule(t.plan, t.receivedMinor ?? 0, now(), graceDays);
  const next = s.schedule[s.nextIndex];
  return next ? next.amountMinor - next.paidMinor : 0;
}

/**
 * Start one mobile money payment toward the property (an instalment or part of one), the services, or a month's rent.
 * One reference per attempt; only one at a time; credited only when the provider confirms.
 */
export const re_pay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const id = idOf(d.txnId, "transaction");
  const purpose = ["PROPERTY", "SERVICES", "RENT"].includes(d.purpose) ? String(d.purpose) : "PROPERTY";
  const t0 = await loadTxn(id);
  if (t0.buyerUid !== uid) throw new HttpsError("not-found", "Transaction not found.");
  const c = await cfgFor(t0.countryCode);
  if (!c.paymentsEnabled || !c.escrow.confirmed) throw new HttpsError("failed-precondition", "In-app property payments aren't open in this country yet. Nothing has been charged.");
  if (!t0.buyerAgreedAtMs) throw new HttpsError("failed-precondition", "Read and agree to the terms first.");
  const { msisdnIn } = await import("../country/local");
  const msisdn = await msisdnIn(d.msisdn ?? t0.buyerMsisdn, t0.countryCode);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter a valid mobile money number.");
  const limit = txnLimit(c, network(msisdn));
  const asked = d.amountMinor !== undefined ? Math.round(Number(d.amountMinor)) : null;
  const { ref, amount, t } = await db.runTransaction(async (tx) => {
    const t = (await tx.get(R.txn(id))).data()!;
    if (t.hold) throw new HttpsError("failed-precondition", "This transaction is on hold. Contact support.");
    if (t.status === "DISPUTED") throw new HttpsError("failed-precondition", "Payments are paused while a problem is being reviewed.");
    if (purpose === "PROPERTY" && !PAYABLE.includes(t.status)) throw new HttpsError("failed-precondition", t.status === "FULLY_PAID" ? "This property is fully paid." : "This transaction isn't taking payments.");
    if (purpose === "SERVICES" && (!["AGREED", "RESERVED", "PART_PAID", "FULLY_PAID", "COMPLETION_PENDING"].includes(t.status) || !(t.servicesMinor > 0))) throw new HttpsError("failed-precondition", "There are no services to pay for.");
    if (purpose === "RENT" && t.status !== "ACTIVE_TENANCY") throw new HttpsError("failed-precondition", "Rent can be paid once the tenancy is active.");
    if (t.pendingRef) {
      const p = (await tx.get(R.payment(id, t.pendingRef))).data();
      if (p?.status === "PENDING" && now() - p.createdAtMs < PENDING_GRACE_MS) throw new HttpsError("failed-precondition", "Approve the payment on your phone first (or wait a few minutes if it didn't arrive).");
    }
    const left = owed(t, purpose);
    if (left <= 0) throw new HttpsError("failed-precondition", "Nothing left to pay.");
    // Never above the limit or the balance, and never leaving a remainder too small to pay (auto/core.ts nextPayment).
    const min = Math.min(left, 10_000);
    const amt = nextPayment(left, 0, limit, asked && asked > 0 ? asked : suggested(t, purpose, c.graceDays));
    if (asked && asked > 0 && asked < min) throw new HttpsError("invalid-argument", `The smallest payment is ${money(min, t.currency)}.`);
    const seq = Number(t.paySeq ?? 0) + 1;
    if (seq > 9999) throw new HttpsError("resource-exhausted", "Too many payment attempts. Contact support.");
    const ref = `SELO-RE-${id}-${seq}`;
    tx.create(R.payment(id, ref), { kind: "property", ref, seq, txnId: id, purpose, amountMinor: amt, msisdn, network: network(msisdn), status: "PENDING", currency: t.currency,
      createdAtMs: now(), by: uid, ...(purpose === "RENT" ? { month: new Date().toISOString().slice(0, 7) } : {}) });
    tx.update(R.txn(id), { paySeq: seq, pendingRef: ref, walletMsisdn: msisdn, updatedAtMs: now() });
    timeline(tx, id, "PAYMENT_STARTED", uid, { ref, amountMinor: amt, purpose });
    return { ref, amount: amt, t };
  });
  const r = await lipila.collect(ref, amount, msisdn, `SeloNaChipa property ${id}`, t.currency).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    await db.runTransaction(async (tx) => {
      const cur = (await tx.get(R.txn(id))).data()!; const p = (await tx.get(R.payment(id, ref))).data();
      if (p?.status === "PENDING") tx.update(R.payment(id, ref), { status: "FAILED", failure: "not_started", failedAtMs: now() });
      if (cur.pendingRef === ref) tx.update(R.txn(id), { pendingRef: null });
    });
    throw new HttpsError("unavailable", `${operatorLabel(msisdn)} couldn't start the payment. Nothing was charged. Try again or use another number.`);
  }
  return { ref, amountMinor: amount, amountText: money(amount, t.currency), message: `Approve ${money(amount, t.currency)} on ${msisdn}. One reference per payment: ${ref}.` };
});

/**
 * Provider result for SELO-RE-… Applied once. Property and service money is HELD in escrow; rent during a tenancy is
 * passed to the landlord's Selo Ledger at once (less commission). Excess or late money is refunded to the same wallet.
 */
export async function onPropertyPayment(reference: string, ok: boolean, status: string, message?: string) {
  const m = REF_RE.exec(reference);
  if (!m) { logger.warn("property payment: unknown reference", { reference }); return; }
  const id = m[1];
  if (!ok) {
    const failed = await db.runTransaction(async (tx) => {
      const [ts, ps] = await Promise.all([tx.get(R.txn(id)), tx.get(R.payment(id, reference))]);
      const p = ps.data();
      if (!p || !["PENDING", "TIMEOUT"].includes(p.status)) return null;
      tx.update(ps.ref, { status: "FAILED", failure: String(status).slice(0, 40), failedAtMs: now() });
      if (ts.get("pendingRef") === reference) tx.update(ts.ref, { pendingRef: null });
      timeline(tx, id, "PAYMENT_FAILED", "provider", { ref: reference });
      return { buyer: ts.get("buyerUid"), msisdn: p.msisdn };
    });
    if (failed) await notify(failed.buyer, "Payment didn't go through", `${collectionFailureReason(status, message, failed.msisdn)} Nothing was charged. Open the transaction to try again.`, "RE_PAYMENT_FAILED", dl(id)).catch(() => undefined);
    return;
  }
  const cfg = await reConfig();
  const feeMode = await sellerFeeMode();
  const out = await db.runTransaction(async (tx) => {
    const [ts, ps] = await Promise.all([tx.get(R.txn(id)), tx.get(R.payment(id, reference))]);
    const t = ts.data(), p = ps.data();
    if (!t || !p) return { kind: "unknown" as const };
    if (["CONFIRMED", "REFUND_DUE", "REFUNDED"].includes(p.status)) return { kind: "duplicate" as const };
    const c = countryCfg(cfg, t.countryCode);
    const amount = Number(p.amountMinor);
    const purpose = String(p.purpose ?? "PROPERTY");
    writeLedger(tx, { kind: "property", orderId: id, type: "HELD", leg: purpose === "RENT" ? "rent" : "property_payment", party: "escrow", amountNgwee: amount, ref: reference, partyUid: t.buyerUid, note: purpose });
    const blocked = !!t.hold || t.status === "DISPUTED";
    let applied = 0;
    const upd: Record<string, unknown> = { lastPaymentAtMs: now(), ...(t.pendingRef === reference ? { pendingRef: null } : {}) };
    let to: TxnStatus = t.status;
    if (purpose === "PROPERTY") {
      applied = PAYABLE.includes(t.status) && !blocked ? Math.min(amount, Math.max(0, t.priceMinor - (t.receivedMinor ?? 0))) : 0;
      const received = (t.receivedMinor ?? 0) + applied;
      upd.receivedMinor = received;
      if (applied > 0) {
        const fee = t.reservation?.feeMinor ?? 0;
        if (received >= t.priceMinor) to = "FULLY_PAID";
        else if (t.status === "AGREED" && fee > 0 && received >= fee && received === fee) to = "RESERVED";
        else if (t.status === "AGREED" && fee > 0 && received > fee) to = "PART_PAID";
        else if (t.status === "AGREED" && fee === 0) to = "PART_PAID";
        else if (t.status === "RESERVED" && received > fee) to = "PART_PAID";
        if (fee > 0 && received >= fee && !t.reservation?.untilMs) upd["reservation.untilMs"] = now() + (t.reservation.days ?? 14) * DAY;
        if (to === "FULLY_PAID") upd.fullyPaidAtMs = now();
        if (t.kind === "SERVICE") to = t.status;
      }
    } else if (purpose === "SERVICES") {
      applied = !blocked && HOLDING.includes(t.status) ? Math.min(amount, Math.max(0, (t.servicesMinor ?? 0) - (t.servicesReceivedMinor ?? 0))) : 0;
      upd.servicesReceivedMinor = (t.servicesReceivedMinor ?? 0) + applied;
      if (t.kind === "SERVICE" && applied > 0 && (t.servicesReceivedMinor ?? 0) + applied >= t.servicesMinor && PAYABLE.includes(t.status)) { to = "FULLY_PAID"; upd.fullyPaidAtMs = now(); }
    } else if (purpose === "RENT") {
      const month = String(p.month ?? new Date().toISOString().slice(0, 7));
      applied = t.status === "ACTIVE_TENANCY" && !blocked && !(t.rentPaidMonths ?? []).includes(month) ? Math.min(amount, t.rentMinor) : 0;
      if (applied > 0) {
        const com = c.commission.rentalBasis === "EACH_PAYMENT" ? rentalCommission(t.commission ?? c.commission, applied) : 0;
        const net = applied - com;
        // Commission: taken now (SALE) or deferred to the landlord's next withdrawal (WITHDRAWAL) — never both.
        const back = sellerCutInTx(tx, feeMode, { sellerUid: t.sellerUid, kind: "property", orderId: id, key: `rent_${reference}`, creditedMinor: net, cutMinor: com, currency: t.currency, countryCode: t.countryCode,
          note: "rental commission", revenues: [{ id: `rev_property_rent_${reference}`, data: { source: "property_rental_commission", kind: "property", orderId: id, countryCode: t.countryCode, currency: t.currency,
            amountNgwee: com, breakdown: { rental_commission: com } } }] });
        writeLedger(tx, { kind: "property", orderId: id, type: "RELEASED", leg: "seller_proceeds", party: "seller", partyUid: t.sellerUid, amountNgwee: net + back, ref: reference, note: `${id} · rent ${month} · to Selo Ledger` });
        if (com > 0 && feeMode === "SALE") writeLedger(tx, { kind: "property", orderId: id, type: "RELEASED", leg: "commission", party: "platform", amountNgwee: com, ref: reference });
        creditSeller(tx, t, net + back, `rent_${reference}`, { gross: applied, commission: com, deferred: back, note: `${id} · rent ${month}` });
        upd.rentPaidMonths = FieldValue.arrayUnion(month);
        upd.rentReceivedMinor = FieldValue.increment(applied);
      }
    }
    const excess = amount - applied;
    tx.update(ps.ref, { status: excess > 0 && applied === 0 ? "REFUND_DUE" : "CONFIRMED", appliedMinor: applied, excessMinor: excess, confirmedAtMs: now(), providerStatus: String(status).slice(0, 40) });
    if (excess > 0) {
      writeLedger(tx, { kind: "property", orderId: id, type: "REFUNDED", leg: "excess_refund", party: "payer", partyUid: t.buyerUid, amountNgwee: excess, ref: reference,
        note: applied > 0 ? "Paid more than was owed" : `Payment arrived while the transaction was ${String(t.status).toLowerCase().replace(/_/g, " ")}` });
      upd.refundedMinor = FieldValue.increment(excess);
    }
    if (to !== t.status) { move(tx, id, t.status, to, upd, "provider", to === "FULLY_PAID" ? "FULLY_PAID_HELD" : to === "RESERVED" ? "RESERVED" : "PAYMENT_CONFIRMED"); syncListing(tx, { ...t, id }, to); }
    else tx.update(ts.ref, { ...upd, updatedAtMs: now() });
    timeline(tx, id, excess > 0 ? "EXCESS_REFUND_DUE" : "PAYMENT_RECEIVED", "provider", { ref: reference, appliedMinor: applied, excessMinor: excess, purpose });
    return { kind: "ok" as const, t, p, applied, excess, to, purpose };
  });
  if (out.kind !== "ok") { if (out.kind === "unknown") logger.warn("property payment: no such payment", { reference }); return; }
  const { t, p, applied, excess, to, purpose } = out;
  if (excess > 0) await refundTo(id, `SELO-REF-${reference}`, t.buyerUid, excess, p.msisdn, t.currency, t.countryCode, "property_excess_refund");
  if (applied <= 0) return;
  const label = purpose === "RENT" ? `rent ${p.month}` : purpose === "SERVICES" ? "services" : `payment ${p.seq}`;
  await (await import("../payments/receipts")).issueReceipt({ reference, kind: "property", refId: id, payerUid: t.buyerUid, payerName: t.buyerName ?? "", payerMsisdn: t.buyerMsisdn ?? "",
    onBehalfOf: { type: "seller", name: t.sellerName, uid: t.sellerUid, via: purpose === "RENT" ? "SeloNaChipa" : "Selo Escrow" },
    lines: [{ label: `${id} · ${label} · ${t.listingTitle}${purpose === "RENT" ? "" : " (held until completion)"}`, amountNgwee: applied, onBehalfOf: t.sellerName }],
    totalNgwee: applied, walletMsisdn: p.msisdn, currency: t.currency }).then((rid) => R.payment(id, reference).update({ receiptId: rid })).catch((e) => logger.warn("property receipt", String(e)));
  const received = purpose === "PROPERTY" ? (t.receivedMinor ?? 0) + applied : 0;
  await notify(t.buyerUid, to === "FULLY_PAID" ? "Fully paid — held until completion" : "Payment confirmed",
    purpose === "PROPERTY" ? `${money(applied, t.currency)} confirmed. ${money(received, t.currency)} of ${money(t.priceMinor, t.currency)} paid and held.` : `${money(applied, t.currency)} confirmed for ${label}.`, "RE_PAYMENT", dl(id)).catch(() => undefined);
  await notify(t.sellerUid, to === "FULLY_PAID" ? "Fully paid" : "Payment received", purpose === "RENT" ? `${money(applied, t.currency)} rent from ${t.buyerName} is in your Selo Ledger${feeMode === "SALE" ? " (less commission)" : ""}.`
    : `${t.buyerName} paid ${money(applied, t.currency)} toward ${t.listingTitle}. It's held until completion.${to === "FULLY_PAID" ? " Complete the transfer obligations next." : ""}`, "RE_PAYMENT", dl(id)).catch(() => undefined);
}

/** Seller's Selo Ledger: balance + statement line (the same structures as every other seller credit). */
function creditSeller(tx: Transaction, t: any, net: number, key: string, x: { gross: number; commission: number; note: string; countDeal?: boolean; deferred?: number }) {
  const inc = FieldValue.increment(net);
  tx.set(db.doc(`sellerStats/${t.sellerUid}`), { earningsNgwee: inc, todayNgwee: inc, monthNgwee: inc, ...(x.countDeal ? { monthOrders: FieldValue.increment(1) } : {}), lastCreditAt: FieldValue.serverTimestamp() }, { merge: true });
  tx.set(db.doc(`ledgers/${t.sellerUid}/entries/property_${key}`), { type: "sale_credit", kind: "property", orderId: t.id ?? t.number, gross: x.gross, commission: x.commission, platformFee: x.commission,
    net, balanceDelta: net, ...(x.deferred ? { commissionDeferredMinor: x.deferred, commission: 0, platformFee: 0 } : {}), item: t.listingTitle, currency: t.currency, note: x.note, at: FieldValue.serverTimestamp() });
}

/** Pays money back to a wallet in pieces no bigger than the per-transaction limit (each its own payout; idempotent). */
async function refundTo(txnId: string, baseRef: string, uid: string, amountMinor: number, msisdn: string, currency: string, cc: string, leg: string) {
  if (!(amountMinor > 0) || !msisdn) return;
  const c = await cfgFor(cc);
  const parts = splitInstallments(amountMinor, txnLimit(c, network(msisdn)));
  for (let i = 0; i < parts.length; i++) {
    const ref = parts.length === 1 ? baseRef : `${baseRef}-P${i + 1}`;
    if ((await db.doc(`payouts/${ref}`).get()).exists) continue;
    await disburse(ref, leg, uid, parts[i], msisdn, undefined, { currency, propertyTxnId: txnId });
  }
}
/** Which wallet each refunded amount goes back to: most recent confirmed payments first. */
async function walletsFor(tx: Transaction, id: string, amount: number, fallback: string | null) {
  const pays = await tx.get(R.payments(id).where("status", "==", "CONFIRMED"));
  const by = new Map<string, number>();
  let left = amount;
  for (const p of pays.docs.filter((x) => x.get("purpose") !== "RENT").sort((a, b) => b.get("seq") - a.get("seq"))) {
    if (left <= 0) break;
    const a = Math.min(left, Number(p.get("appliedMinor") ?? p.get("amountMinor")));
    by.set(p.get("msisdn"), (by.get(p.get("msisdn")) ?? 0) + a); left -= a;
  }
  if (left > 0 && fallback) by.set(fallback, (by.get(fallback) ?? 0) + left);
  return [...by.entries()];
}

/* ================================================================== cancellation and refunds */

/**
 * Ends a transaction before completion and returns the held money: all of it, or all but a reservation fee the buyer
 * agreed to forfeit (that goes to the seller's Selo Ledger). The listing becomes available again. Runs once.
 */
export async function refundTxn(id: string, reason: string, by: string, opts: { by?: "BUYER" | "SELLER" | "PLATFORM"; force?: boolean; to?: TxnStatus } = {}) {
  const out = await db.runTransaction(async (tx) => {
    const ts = await tx.get(R.txn(id));
    const t = ts.data();
    if (!t) return null;
    const allowed: TxnStatus[] = opts.force ? [...HOLDING.filter((s) => s !== "ACTIVE_TENANCY")] : [...PAYABLE, "FULLY_PAID"];
    if (!allowed.includes(t.status)) return null;
    const ls = t.kind === "SERVICE" ? null : await tx.get(R.listing(t.listingId));
    const held = (t.receivedMinor ?? 0) + (t.servicesReceivedMinor ?? 0);
    const split = cancellationSplit(t.receivedMinor ?? 0, t.reservation?.feeMinor ?? 0, (t.receivedMinor ?? 0) >= (t.reservation?.feeMinor ?? Infinity), opts.by === "BUYER" ? "BUYER" : "SELLER", !!t.reservation?.forfeit);
    const refund = split.refundMinor + (t.servicesReceivedMinor ?? 0);
    const wallets = await walletsFor(tx, id, refund, t.walletMsisdn ?? null);
    const final: TxnStatus = held > 0 ? (opts.to ?? "REFUNDED") : "CANCELLED";
    move(tx, id, t.status, final, { refundReason: reason, refundedMinor: FieldValue.increment(refund), forfeitedMinor: split.toSellerMinor, pendingRef: null, disputeOpen: false, hold: null,
      closedAtMs: now(), cancelledBy: opts.by ?? "PLATFORM" }, by, held > 0 ? "REFUNDED" : "CANCELLED", true);
    if (refund > 0) writeLedger(tx, { kind: "property", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: t.buyerUid, amountNgwee: refund, by, note: reason });
    if (split.toSellerMinor > 0) {
      writeLedger(tx, { kind: "property", orderId: id, type: "RELEASED", leg: "seller_proceeds", party: "seller", partyUid: t.sellerUid, amountNgwee: split.toSellerMinor, by, note: `${id} · reservation fee kept under the agreement` });
      creditSeller(tx, { ...t, id }, split.toSellerMinor, `forfeit_${id}`, { gross: split.toSellerMinor, commission: 0, note: `${id} · reservation fee (buyer withdrew)` });
    }
    if (ls?.exists && ls.get("activeTxnId") === id) tx.update(ls.ref, { status: (ls.get("expiresAtMs") ?? 0) > now() ? "ACTIVE" : "EXPIRED", activeTxnId: null, updatedAtMs: now() });
    if (t.offerId) tx.update(R.offer(t.offerId), { status: "CANCELLED", updatedAtMs: now() });
    return { t, refund, wallets, final };
  });
  if (!out) return false;
  let n = 0;
  for (const [msisdn, a] of out.wallets) await refundTo(id, `SELO-REF-RE-${id}-${++n}`, out.t.buyerUid, a, msisdn, out.t.currency, out.t.countryCode, "property_refund");
  const msg = out.refund > 0 ? `${reason} ${money(out.refund, out.t.currency)} is on its way back to your mobile money.` : reason;
  await notify(out.t.buyerUid, out.refund > 0 ? "Refund on its way" : "Transaction cancelled", msg, "RE_REFUND", dl(id)).catch(() => undefined);
  await notify(out.t.sellerUid, "Transaction ended", `${id}: ${reason}`, "RE_REFUND", dl(id)).catch(() => undefined);
  if (out.t.kind === "SALE" || out.t.kind === "RENTAL") await (await import("./listings")).alertSavers(out.t.listingId, "available").catch(() => undefined);
  return true;
}

/**
 * Cancel before full payment: the buyer can withdraw (the reservation fee is kept only if that was agreed); the seller can
 * cancel and the buyer gets everything back, or after the buyer missed payments beyond the grace period (as agreed).
 */
export const re_cancel = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.txnId, "transaction");
  const t = await loadTxn(id);
  const me = partyOf(t, uid);
  if (!me) throw new HttpsError("not-found", "Transaction not found.");
  if (!PAYABLE.includes(t.status)) throw new HttpsError("failed-precondition", t.status === "FULLY_PAID" ? "Fully paid transactions can only end through completion or a reported problem." : "This transaction can't be cancelled now.");
  if (t.pendingRef) { const p = (await R.payment(id, t.pendingRef).get()).data(); if (p?.status === "PENDING") throw new HttpsError("failed-precondition", "A payment is in progress. Try again in a few minutes."); }
  const reason = text(req.data?.reason, 200) || (me === "BUYER" ? "The buyer withdrew." : "The seller cancelled.");
  const done = await refundTxn(id, reason, uid, { by: me });
  if (!done) throw new HttpsError("failed-precondition", "This transaction changed. Refresh and try again.");
  return { ok: true };
});

/* ================================================================== completion */

/** Seller: transfer obligations done (checklist + optional documents) → the buyer is asked to confirm. */
export const re_sellerComplete = onCall(CODE, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.txnId, "transaction");
  const items = ((req.data?.items ?? []) as unknown[]).map((x) => text(x, 120)).filter(Boolean).slice(0, 12);
  const docs = ((req.data?.docPaths ?? []) as unknown[]).map(String).filter((p) => p.replace(/^\//, "").startsWith(`kyc/${uid}/`)).slice(0, 10);
  const t = await db.runTransaction(async (tx) => {
    const t = (await tx.get(R.txn(id))).data();
    if (!t || t.sellerUid !== uid) throw new HttpsError("not-found", "Transaction not found.");
    if (t.status !== "FULLY_PAID") throw new HttpsError("failed-precondition", "This is done once the buyer has paid in full.");
    if (t.kind === "SALE" && items.length < Math.min(3, SALE_CHECKLIST.length)) throw new HttpsError("invalid-argument", "Tick what you've done (at least the contract, title documents and transfer forms).");
    move(tx, id, t.status, "COMPLETION_PENDING", { sellerCompletion: { items, docPaths: docs, note: text(req.data?.note, 600), atMs: now() } }, uid, "SELLER_OBLIGATIONS_DONE");
    return t;
  });
  await notify(t.buyerUid, "Please confirm completion", `${t.sellerName} says the transfer obligations for ${t.listingTitle} are done. Check, then confirm in the app — or report a problem. Money stays held until you do.`, "RE_TXN", dl(id)).catch(() => undefined);
  // Sales: the buyer gets the release code now; they give it to the seller only once satisfied (re_releaseWithCode).
  if (t.kind === "SALE") await issueReleaseCode(id, uid).catch((e) => logger.warn("re release code", id, String(e)));
  return { ok: true };
});

/**
 * Buyer confirms completion. The automatic review runs at once: if nothing blocks release, a sale becomes eligible for
 * release (two finance approvals in the back office); a services-only purchase releases now.
 */
export const re_confirmComplete = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.txnId, "transaction");
  const checks = ((req.data?.checks ?? []) as unknown[]).map((x) => text(x, 120)).filter(Boolean);
  if (req.data?.confirm !== true) throw new HttpsError("invalid-argument", "Confirm that the transaction is complete.");
  const t = await db.runTransaction(async (tx) => {
    const t = (await tx.get(R.txn(id))).data();
    if (!t || t.buyerUid !== uid) throw new HttpsError("not-found", "Transaction not found.");
    if (t.kind === "RENTAL") throw new HttpsError("failed-precondition", "For a rental, confirm move-in instead.");
    if (t.status !== "COMPLETION_PENDING") throw new HttpsError("failed-precondition", "The seller hasn't marked the obligations as done yet.");
    if (t.kind === "SALE" && checks.length < BUYER_CHECKLIST.length - 1) throw new HttpsError("invalid-argument", "Tick each check you've done. If something's missing, report a problem instead.");
    move(tx, id, t.status, "BUYER_CONFIRMED", { buyerConfirmedAtMs: now(), buyerChecks: checks }, uid, "BUYER_CONFIRMED_COMPLETION");
    return t;
  });
  await reviewRelease(id);
  if (t.kind === "SERVICE") await settleTxn(id, "system", { auto: true }).catch((e) => logger.warn("re service settle", String(e)));
  await notify(t.sellerUid, "Buyer confirmed completion", `${t.buyerName} confirmed ${t.listingTitle} is complete. ${t.kind === "SERVICE" ? "Payment is being released." : "Release follows SeloNaChipa's checks and approvals."}`, "RE_TXN", dl(id)).catch(() => undefined);
  return { ok: true };
});

/** Automatic release review: BUYER_CONFIRMED → RELEASE_ELIGIBLE when nothing blocks it (else the reasons are recorded). */
export async function reviewRelease(id: string) {
  const cfg = await reConfig();
  return db.runTransaction(async (tx) => {
    const t = (await tx.get(R.txn(id))).data();
    if (!t || t.status !== "BUYER_CONFIRMED") return null;
    const s = (await tx.get(R.seller(t.sellerUid))).data();
    const c = countryCfg(cfg, t.countryCode);
    const p = releaseProblems({ status: t.status, receivedMinor: t.receivedMinor ?? 0, priceMinor: t.priceMinor, disputeOpen: t.disputeOpen, hold: t.hold, buyerConfirmedAtMs: t.buyerConfirmedAtMs,
      escrowConfirmed: c.escrow.confirmed, sellerStatus: s?.status ?? "", kind: t.kind }).filter((x) => x !== "wrong_status");
    if (p.length) { tx.update(R.txn(id), { releaseBlockers: p, updatedAtMs: now() }); return p; }
    move(tx, id, t.status, "RELEASE_ELIGIBLE", { releaseBlockers: [], release: { eligibleAtMs: now(), approvals: [], decision: null } }, "system", "RELEASE_REVIEW_PASSED");
    return [];
  });
}

/**
 * Settlement — the money leaves escrow exactly once (escrow_releases/property_{id}):
 *   property: seller's proceeds (price − commission at the locked rate) → Selo Ledger; commission → platform revenue
 *   (source property_sales, carrying the locked Territory Partner share → franchise commissions); the buyer's referrer
 *   earns their locked share through the Growth Network engine afterwards.
 *   services: seller-provided → Selo Ledger less service commission; third-party → owed to the provider (payables).
 *   A partial outcome refunds part of the property money first and charges commission only on what is released.
 */
export async function settleTxn(id: string, by: string, opts: { refundMinor?: number; force?: boolean; auto?: boolean; note?: string } = {}) {
  const cfg = await reConfig();
  const feeMode = await sellerFeeMode();
  const out = await db.runTransaction(async (tx) => {
    const [ts, guard] = await Promise.all([tx.get(R.txn(id)), tx.get(db.doc(`escrow_releases/property_${id}`))]);
    const t = ts.data();
    if (!t) throw new HttpsError("not-found", "Transaction not found.");
    if (guard.exists) throw new HttpsError("already-exists", "This transaction was already settled.");
    const s = (await tx.get(R.seller(t.sellerUid))).data();
    const ls = t.kind === "SERVICE" ? null : await tx.get(R.listing(t.listingId));
    const c = countryCfg(cfg, t.countryCode);
    const problems = releaseProblems({ status: t.status, receivedMinor: t.receivedMinor ?? 0, priceMinor: t.priceMinor, disputeOpen: t.disputeOpen, hold: t.hold, buyerConfirmedAtMs: t.buyerConfirmedAtMs,
      escrowConfirmed: c.escrow.confirmed, sellerStatus: s?.status ?? "", kind: t.kind });
    const blocking = opts.force ? problems.filter((p) => ["escrow_arrangement_not_confirmed"].includes(p)) : t.kind === "SERVICE" ? problems.filter((p) => p !== "wrong_status" || t.status !== "BUYER_CONFIRMED") : problems;
    if (blocking.length) throw new HttpsError("failed-precondition", blocking.map((p) => RELEASE_HELP[p] ?? p).join(" "));
    if (opts.force && !["DISPUTED", "RELEASE_ELIGIBLE", "BUYER_CONFIRMED", "COMPLETION_PENDING", "FULLY_PAID"].includes(t.status)) throw new HttpsError("failed-precondition", "This transaction isn't at a stage that can be settled.");
    const held = t.receivedMinor ?? 0;
    const refund = Math.max(0, Math.round(opts.refundMinor ?? 0));
    if (refund >= held && held > 0) throw new HttpsError("invalid-argument", "To refund everything, choose a full refund instead.");
    const releaseProp = held - refund;
    const snap = t.commission ?? { pct: c.commission.salePct, fixedMinor: 0, growthPartnerPct: c.share.growthPartnerPct, buyerReferrerPct: c.share.buyerReferrerPct, servicePct: c.commission.servicePct };
    const sale = releaseProp > 0 ? settleSale(releaseProp, snap, { hasTerritoryPartner: true, hasBuyerReferrer: true }) : { priceMinor: 0, commissionMinor: 0, growthPartnerMinor: 0, buyerReferrerMinor: 0, platformRetainedMinor: 0, sellerNetMinor: 0 };
    // Services actually paid for.
    let svcLeft = t.servicesReceivedMinor ?? 0, svcSellerNet = 0, svcCommission = 0;
    const thirdParty: { label: string; provider: string; amountMinor: number; id: string }[] = [];
    for (const sv of (t.services ?? []) as any[]) {
      const amt = Math.min(svcLeft, sv.priceMinor); svcLeft -= amt;
      if (amt <= 0) continue;
      if (sv.payee === "THIRD_PARTY") thirdParty.push({ label: sv.label, provider: sv.provider, amountMinor: amt, id: sv.id });
      else { const cm = Math.round((amt * (snap.servicePct ?? c.commission.servicePct)) / 100); svcCommission += cm; svcSellerNet += amt - cm; }
    }
    const wallets = refund > 0 ? await walletsFor(tx, id, refund, t.walletMsisdn ?? null) : []; // last read: everything after this writes
    const L = (leg: any, party: any, amount: number, x: Record<string, unknown> = {}) => amount > 0 && writeLedger(tx, { kind: "property", orderId: id, type: "RELEASED", leg, party, amountNgwee: amount, by, ...x });
    if (refund > 0) writeLedger(tx, { kind: "property", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: t.buyerUid, amountNgwee: refund, by, note: opts.note ?? "partial outcome" });
    const back = sellerCutInTx(tx, feeMode, { sellerUid: t.sellerUid, kind: "property", orderId: id, key: `sale_${id}`, creditedMinor: sale.sellerNetMinor + svcSellerNet,
      cutMinor: sale.commissionMinor + svcCommission, currency: t.currency, countryCode: t.countryCode, note: t.kind === "SERVICE" ? "service commission" : "property sale commission", revenues: [
        { id: `rev_release_property_${id}`, data: { source: "property_sales", kind: "property", orderId: id, countryCode: t.countryCode, currency: t.currency, amountNgwee: sale.commissionMinor,
          partnerSharePct: snap.growthPartnerPct, buyerReferrerPct: snap.buyerReferrerPct, breakdown: { commission: sale.commissionMinor } } },
        { id: `rev_release_property_svc_${id}`, data: { source: "property_service_commission", kind: "property", orderId: id, countryCode: t.countryCode, currency: t.currency,
          amountNgwee: svcCommission, breakdown: { service_commission: svcCommission } } }] });
    const sellerNet = sale.sellerNetMinor + svcSellerNet + back;
    L("seller_proceeds", "seller", sellerNet, { partyUid: t.sellerUid, note: `${id} · to Selo Ledger` });
    if (feeMode === "SALE") L("commission", "platform", sale.commissionMinor + svcCommission);
    for (const x of thirdParty) {
      L("third_party_service", "provider", x.amountMinor, { note: `${x.label} · ${x.provider}` });
      tx.set(R.payable(`${id}_${x.id}`), { txnId: id, label: x.label, provider: x.provider, amountMinor: x.amountMinor, currency: t.currency, countryCode: t.countryCode, status: "OWED", createdAtMs: now() });
    }
    if (sellerNet > 0) creditSeller(tx, { ...t, id }, sellerNet, `sale_${id}`, { gross: releaseProp + (t.servicesReceivedMinor ?? 0), commission: sale.commissionMinor + svcCommission, deferred: back, note: `${id} · ${t.kind === "SERVICE" ? "services" : "property sale"}`, countDeal: true });
    tx.create(guard.ref, { kind: "property", orderId: id, sellerUid: t.sellerUid, netMinor: sellerNet, refundMinor: refund, by, at: FieldValue.serverTimestamp() });
    const to: TxnStatus = refund > 0 ? "PARTLY_REFUNDED" : "SETTLED";
    const settlement = { ...sale, refundMinor: refund, servicesMinor: t.servicesReceivedMinor ?? 0, serviceCommissionMinor: svcCommission, serviceSellerNetMinor: svcSellerNet, thirdParty, sellerNetTotalMinor: sellerNet, commissionDeferredMinor: back };
    move(tx, id, t.status, to, { settlement, settledAtMs: now(), closedAtMs: now(), disputeOpen: false, hold: null, settledBy: by, settleNote: opts.note ?? null, ...(refund > 0 ? { refundedMinor: FieldValue.increment(refund) } : {}) },
      by, opts.force ? "SETTLED_BY_DECISION" : "ESCROW_RELEASED", true);
    if (ls?.exists) tx.update(ls.ref, { status: "SOLD", activeTxnId: null, soldAtMs: now(), updatedAtMs: now() });
    tx.set(R.seller(t.sellerUid), { stats: { completedDeals: FieldValue.increment(1) } }, { merge: true });
    if (t.offerId) tx.update(R.offer(t.offerId), { status: "COMPLETED", updatedAtMs: now() });
    return { t, sale, refund, wallets, sellerNet, back };
  });
  const { t, sale, refund, wallets, sellerNet, back } = out;
  let n = 0;
  for (const [msisdn, a] of wallets) await refundTo(id, `SELO-REF-RE-${id}-PART${++n}`, t.buyerUid, a, msisdn, t.currency, t.countryCode, "property_partial_refund");
  // Growth Network: the buyer's direct referrer earns the locked share of the commission (programme rules, budgets and fraud checks apply).
  if (sale.commissionMinor > 0 && (t.commission?.buyerReferrerPct ?? 0) > 0) {
    const pct = t.commission.buyerReferrerPct;
    await (await import("../growth/engine")).accrue({ calcId: `property_${id}`, sourceKind: "property", sourceId: id, category: "property",
      parties: [{ actor: "customer", uid: t.buyerUid, role: "BUYER" }, { actor: "merchant", uid: t.sellerUid, role: "SELLER" }],
      revenueNgwee: sale.commissionMinor, collectedNgwee: sale.commissionMinor, creditFundedNgwee: 0, currency: t.currency, countryCode: t.countryCode,
      ruleOverride: { l1Pct: pct, capNgwee: Math.floor((sale.commissionMinor * pct) / 100) } }).catch((e) => logger.warn("re growth accrue", String(e)));
  }
  await notify(t.sellerUid, "Funds released", `${money(sellerNet, t.currency)} for ${t.listingTitle} is in your Selo Ledger.${sale.commissionMinor && !back ? ` Commission ${money(sale.commissionMinor, t.currency)} was deducted as agreed.` : ""}`, "RE_SETTLED", dl(id)).catch(() => undefined);
  await notify(t.buyerUid, refund > 0 ? "Partly refunded and settled" : "Transaction settled", refund > 0 ? `${money(refund, t.currency)} is on its way back to you; the rest was released to the seller.` : `${t.listingTitle} is settled. Thank you for using SeloNaChipa. Leave a review for the seller.`, "RE_SETTLED", dl(id)).catch(() => undefined);
  return { sellerNetMinor: sellerNet, commissionMinor: sale.commissionMinor, refundMinor: refund };
}

/* ================================================================== disputes */

/** Either side reports a problem: the transaction is frozen (nothing can be released) until SeloNaChipa decides. */
export const re_dispute = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const id = idOf(d.txnId, "transaction");
  const reason = String(d.reason ?? "");
  if (!(DISPUTE_REASONS as readonly string[]).includes(reason)) throw new HttpsError("invalid-argument", "Choose what went wrong.");
  const detail = text(d.detail, 2000);
  if (detail.length < 20) throw new HttpsError("invalid-argument", "Describe the problem (at least a sentence).");
  const evidence = ((d.evidencePaths ?? []) as unknown[]).map(String).filter((p) => /^(incidents|kyc|listing-uploads)\//.test(p.replace(/^\//, "")) && p.replace(/^\//, "").split("/")[1] === uid).slice(0, 10);
  const dref = R.disputes().doc();
  const t = await db.runTransaction(async (tx) => {
    const t = (await tx.get(R.txn(id))).data();
    const me = t ? partyOf(t, uid) : null;
    if (!t || !me) throw new HttpsError("not-found", "Transaction not found.");
    if (t.disputeOpen) throw new HttpsError("already-exists", "A problem is already being reviewed for this transaction.");
    if (!HOLDING.includes(t.status) || t.status === "DISPUTED") throw new HttpsError("failed-precondition", "This transaction can't be disputed now.");
    tx.create(dref, { txnId: id, listingTitle: t.listingTitle, kind: t.kind, openedBy: me, openedByUid: uid, buyerUid: t.buyerUid, sellerUid: t.sellerUid, reason, detail, evidence,
      amountMinor: Math.max(0, Math.min((t.receivedMinor ?? 0) + (t.servicesReceivedMinor ?? 0), Math.round(Number(d.amountMinor ?? 0)))) || null,
      heldMinor: (t.receivedMinor ?? 0) + (t.servicesReceivedMinor ?? 0) + (t.depositHeldMinor ?? 0), prevStatus: t.status, status: "OPEN", countryCode: t.countryCode, currency: t.currency,
      messages: [], createdAtMs: now(), updatedAtMs: now() });
    move(tx, id, t.status, "DISPUTED", { disputeOpen: true, disputeId: dref.id, prevStatus: t.status }, uid, "DISPUTE_OPENED_FUNDS_FROZEN");
    return { ...(t as any), me } as any;
  });
  await notify(t.me === "BUYER" ? t.sellerUid : t.buyerUid, "A problem was reported", `${t.me === "BUYER" ? t.buyerName : t.sellerName} reported a problem with ${t.listingTitle}. The money is frozen while SeloNaChipa reviews it. Add your side in the app.`, "RE_DISPUTE", dl(id)).catch(() => undefined);
  return { disputeId: dref.id };
});

/** The other side (or the opener) adds their account and evidence. */
export const re_disputeRespond = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.disputeId, "dispute");
  const body = text(req.data?.text, 2000);
  if (!body) throw new HttpsError("invalid-argument", "Write your response.");
  const evidence = ((req.data?.evidencePaths ?? []) as unknown[]).map(String).filter((p) => p.replace(/^\//, "").split("/")[1] === uid).slice(0, 10);
  const ds = await R.dispute(id).get();
  const x = ds.data();
  if (!x || (x.buyerUid !== uid && x.sellerUid !== uid)) throw new HttpsError("not-found", "Not found.");
  if (!["OPEN", "INVESTIGATING", "DECISION_PENDING"].includes(x.status)) throw new HttpsError("failed-precondition", "This case is closed.");
  await ds.ref.update({ messages: FieldValue.arrayUnion({ by: x.buyerUid === uid ? "BUYER" : "SELLER", text: body, evidence, atMs: now() }), updatedAtMs: now() });
  return { ok: true };
});

/* ================================================================== rentals */

/** Rental application (consent-based: screening only with the applicant's explicit consent). */
export const re_apply = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const id = idOf(d.listingId, "listing");
  const l = (await R.listing(id).get()).data();
  if (!l || l.purpose !== "RENT" || l.status !== "ACTIVE") throw new HttpsError("failed-precondition", "This property isn't taking applications.");
  if (l.sellerUid === uid) throw new HttpsError("failed-precondition", "That's your own listing.");
  if (d.consent !== true) throw new HttpsError("invalid-argument", "Tick the consent box so the landlord can consider your application.");
  const months = Math.max(1, Math.min(240, Math.round(Number(d.months ?? l.rent?.minMonths ?? 12))));
  if (l.rent?.minMonths && months < l.rent.minMonths) throw new HttpsError("invalid-argument", `The minimum lease is ${l.rent.minMonths} months.`);
  const moveInMs = Number(d.moveInMs) > now() - DAY ? Number(d.moveInMs) : now() + 7 * DAY;
  const dup = await R.applications().where("listingId", "==", id).where("uid", "==", uid).where("status", "in", ["SUBMITTED", "INFO_REQUESTED"]).limit(1).get();
  if (!dup.empty) throw new HttpsError("already-exists", "You've already applied for this property.");
  const docs = ((d.docPaths ?? []) as unknown[]).map(String).filter((p) => p.replace(/^\//, "").startsWith(`kyc/${uid}/`)).slice(0, 6);
  const u = await userOf(uid);
  const ref = R.applications().doc();
  await ref.set({ listingId: id, listingTitle: l.title, sellerUid: l.sellerUid, uid, name: shortName(u.fullName), moveInMs, months, occupants: Math.max(1, Math.min(30, Math.round(Number(d.occupants ?? 1)))),
    employment: text(d.employment, 120), incomeBand: text(d.incomeBand, 40), references: text(d.references, 300), note: text(d.note, 600), docPaths: docs,
    consent: { atMs: now(), text: "I agree that the landlord may see this application and the documents I attach to decide on my tenancy, and that SeloNaChipa keeps them for this purpose." },
    rentMinor: l.priceMinor, currency: l.currency, countryCode: l.countryCode, status: "SUBMITTED", createdAtMs: now(), updatedAtMs: now() });
  await R.listing(id).update({ enquiries: FieldValue.increment(1), applications: FieldValue.increment(1) });
  await notify(l.sellerUid, "New rental application", `${shortName(u.fullName)} applied for ${l.title} (${months} months from ${new Date(moveInMs).toISOString().slice(0, 10)}).`, "RE_RENTAL", "selo://property/seller/rentals").catch(() => undefined);
  return { id: ref.id };
});

/** Landlord: approve (creates the rental transaction with move-in charges), decline or ask for more information. */
export const re_applicationRespond = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.id, "application");
  const action = String(req.data?.action ?? "");
  const note = text(req.data?.note, 400);
  const cfg = await reConfig();
  const txnId = newTxnId();
  const out = await db.runTransaction(async (tx) => {
    const as = await tx.get(R.application(id));
    const a = as.data();
    if (!a || a.sellerUid !== uid) throw new HttpsError("not-found", "Application not found.");
    if (!["SUBMITTED", "INFO_REQUESTED"].includes(a.status)) throw new HttpsError("failed-precondition", "This application was already decided.");
    if (action === "decline") { tx.update(as.ref, { status: "DECLINED", note, decidedAtMs: now(), updatedAtMs: now() }); return { a, txn: null }; }
    if (action === "request_info") { tx.update(as.ref, { status: "INFO_REQUESTED", note, updatedAtMs: now() }); return { a, txn: null }; }
    if (action !== "approve") throw new HttpsError("invalid-argument", "Unknown action.");
    const [ls, ss, bu] = await Promise.all([tx.get(R.listing(a.listingId)), tx.get(R.seller(uid)), tx.get(db.doc(`users/${a.uid}`))]);
    const l = ls.data();
    if (!l || l.status !== "ACTIVE" || l.activeTxnId) throw new HttpsError("failed-precondition", "This property already has an approved tenant in progress.");
    if (ss.get("status") !== "APPROVED") throw new HttpsError("failed-precondition", "Your account must be approved.");
    const c = countryCfg(cfg, l.countryCode);
    const rent = l.priceMinor, deposit = l.rent?.depositMinor ?? 0, adv = l.rent?.advanceMonths ?? 0;
    const mi = moveInCharges(rent, deposit, adv);
    const plan = buildPlan(mi.totalMinor, [100], [now()]);
    const t = { id: txnId, number: txnId, kind: "RENTAL", listingId: a.listingId, listingTitle: l.title, coverUrl: cover(l), applicationId: id,
      sellerUid: uid, sellerName: l.sellerName, buyerUid: a.uid, buyerName: a.name, buyerMsisdn: bu.get("msisdn") ?? null, countryCode: l.countryCode, currency: l.currency,
      priceMinor: mi.totalMinor, plan, receivedMinor: 0, moveInLines: mi.lines, rentMinor: rent, depositMinor: deposit, advanceMonths: adv, months: a.months, moveInMs: a.moveInMs,
      services: [], servicesMinor: 0, servicesReceivedMinor: 0, reservation: { feeMinor: 0, days: 0, forfeit: false, untilMs: null },
      commission: { pct: 0, fixedMinor: 0, rentalPct: c.commission.rentalPct, rentalBasis: c.commission.rentalBasis, growthPartnerPct: 0, buyerReferrerPct: 0, servicePct: c.commission.servicePct, salePct: c.commission.salePct, saleFixedMinor: 0, bands: [], servicePct2: 0 },
      escrow: { partnerName: c.escrow.partnerName || null, arrangementRef: c.escrow.arrangementRef || null, confirmed: c.escrow.confirmed },
      agreementVersion: 1, sellerAgreedAtMs: now(), buyerAgreedAtMs: null, status: "AGREED", paySeq: 0, pendingRef: null, missed: 0, disputeOpen: false, hold: null,
      createdAtMs: now(), updatedAtMs: now(), statusHistory: [{ from: null, to: "AGREED", atMs: now(), by: uid }] };
    tx.create(R.txn(txnId), t);
    tx.set(R.agreement(txnId, 1), agreementDoc(t, l, c));
    tx.update(as.ref, { status: "APPROVED", txnId, note, decidedAtMs: now(), updatedAtMs: now() });
    tx.update(ls.ref, { status: "UNDER_OFFER", activeTxnId: txnId, updatedAtMs: now() });
    timeline(tx, txnId, "APPLICATION_APPROVED", uid, { applicationId: id });
    return { a, txn: t };
  });
  const msg = action === "approve" ? `Approved! Agree to the lease terms and pay the move-in total of ${money(out.txn!.priceMinor, out.txn!.currency)} in the app. It's held until you confirm move-in.`
    : action === "decline" ? "The landlord decided not to go ahead with your application." : `The landlord asked for more information: ${note}`;
  await notify(out.a.uid, "Rental application update", `${out.a.listingTitle}: ${msg}`, "RE_RENTAL", out.txn ? dl(txnId) : `selo://property/listing/${out.a.listingId}`).catch(() => undefined);
  return { txnId: out.txn ? txnId : null };
});

/**
 * Tenant confirms move-in: rent paid up front goes to the landlord's Selo Ledger (less commission); the deposit stays
 * held separately until the tenancy ends.
 */
export const re_moveIn = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.txnId, "transaction");
  if (req.data?.confirm !== true) throw new HttpsError("invalid-argument", "Confirm that you've moved in and received the keys.");
  const feeMode = await sellerFeeMode();
  const t = await db.runTransaction(async (tx) => {
    const [ts, g] = await Promise.all([tx.get(R.txn(id)), tx.get(db.doc(`escrow_releases/property_${id}_movein`))]);
    const t = ts.data();
    if (!t || t.buyerUid !== uid || t.kind !== "RENTAL") throw new HttpsError("not-found", "Tenancy not found.");
    if (t.status !== "FULLY_PAID" || g.exists) throw new HttpsError("failed-precondition", "Move-in is confirmed once the move-in total is paid.");
    const rentPaid = t.rentMinor * (1 + (t.advanceMonths ?? 0));
    const deposit = Math.min(t.depositMinor ?? 0, t.receivedMinor - rentPaid);
    const com = t.commission?.rentalBasis === "EACH_PAYMENT" ? Math.round((rentPaid * t.commission.rentalPct) / 100) : Math.round((t.rentMinor * (t.commission?.rentalPct ?? 0)) / 100);
    const back = sellerCutInTx(tx, feeMode, { sellerUid: t.sellerUid, kind: "property", orderId: id, key: `movein_${id}`, creditedMinor: rentPaid - com, cutMinor: com, currency: t.currency, countryCode: t.countryCode,
      note: "rental commission", revenues: [{ id: `rev_property_movein_${id}`, data: { source: "property_rental_commission", kind: "property", orderId: id, countryCode: t.countryCode, currency: t.currency,
        amountNgwee: com, breakdown: { rental_commission: com } } }] });
    const net = rentPaid - com + back;
    writeLedger(tx, { kind: "property", orderId: id, type: "RELEASED", leg: "seller_proceeds", party: "seller", partyUid: t.sellerUid, amountNgwee: net, by: uid, note: `${id} · rent on move-in · to Selo Ledger` });
    if (com > 0 && feeMode === "SALE") writeLedger(tx, { kind: "property", orderId: id, type: "RELEASED", leg: "commission", party: "platform", amountNgwee: com, by: uid });
    creditSeller(tx, { ...t, id }, net, `movein_${id}`, { gross: rentPaid, commission: com, deferred: back, note: `${id} · first rent`, countDeal: true });
    tx.create(g.ref, { kind: "property", orderId: id, part: "move_in", netMinor: net, depositHeldMinor: deposit, by: uid, at: FieldValue.serverTimestamp() });
    const month = new Date(t.moveInMs ?? now()).toISOString().slice(0, 7);
    move(tx, id, t.status, "ACTIVE_TENANCY", { movedInAtMs: now(), depositHeldMinor: deposit, rentPaidMonths: [month], tenancyEndsAtMs: (t.moveInMs ?? now()) + (t.months ?? 12) * 30 * DAY }, uid, "TENANT_MOVED_IN");
    tx.update(R.listing(t.listingId), { status: "RENTED", activeTxnId: id, updatedAtMs: now() });
    return { ...(t as any), net } as any;
  });
  await notify(t.sellerUid, "Tenant moved in", `${t.buyerName} confirmed move-in at ${t.listingTitle}. ${money(t.net, t.currency)} rent is in your Selo Ledger; the deposit stays held until the tenancy ends.`, "RE_RENTAL", dl(id)).catch(() => undefined);
  return { ok: true };
});

/** End of tenancy: the landlord proposes deposit deductions; the tenant accepts (deposit is settled) or reports a problem. */
export const re_tenancyEnd = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.txnId, "transaction");
  const action = String(req.data?.action ?? "");
  const t0 = await loadTxn(id);
  const me = partyOf(t0, uid);
  if (!me || t0.kind !== "RENTAL") throw new HttpsError("not-found", "Tenancy not found.");
  if (t0.status !== "ACTIVE_TENANCY") throw new HttpsError("failed-precondition", "This tenancy isn't active.");
  if (action === "propose") {
    if (me !== "SELLER") throw new HttpsError("permission-denied", "Only the landlord proposes deductions.");
    const ded = Math.max(0, Math.min(t0.depositHeldMinor ?? 0, Math.round(Number(req.data?.deductionsMinor ?? 0))));
    if (ded > 0 && text(req.data?.reason, 600).length < 10) throw new HttpsError("invalid-argument", "Explain the deductions.");
    await R.txn(id).update({ depositProposal: { deductionsMinor: ded, reason: text(req.data?.reason, 600), atMs: now() }, updatedAtMs: now() });
    await notify(t0.buyerUid, "Deposit return proposed", `${money((t0.depositHeldMinor ?? 0) - ded, t0.currency)} of your ${money(t0.depositHeldMinor ?? 0, t0.currency)} deposit${ded ? `; deductions ${money(ded, t0.currency)}: ${text(req.data?.reason, 120)}` : ""}. Accept it or report a problem.`, "RE_RENTAL", dl(id)).catch(() => undefined);
    return { ok: true };
  }
  if (action !== "accept" || me !== "BUYER") throw new HttpsError("invalid-argument", "Unknown action.");
  const out = await db.runTransaction(async (tx) => {
    const t = (await tx.get(R.txn(id))).data()!;
    if (t.status !== "ACTIVE_TENANCY" || !t.depositProposal) throw new HttpsError("failed-precondition", "The landlord hasn't proposed the deposit return yet.");
    const r = depositReturn(t.depositHeldMinor ?? 0, t.depositProposal.deductionsMinor);
    if (r.toLandlordMinor > 0) {
      writeLedger(tx, { kind: "property", orderId: id, type: "RELEASED", leg: "security_deposit", party: "seller", partyUid: t.sellerUid, amountNgwee: r.toLandlordMinor, by: uid, note: `${id} · agreed deposit deductions` });
      creditSeller(tx, { ...t, id }, r.toLandlordMinor, `deposit_${id}`, { gross: r.toLandlordMinor, commission: 0, note: `${id} · deposit deductions` });
    }
    if (r.toTenantMinor > 0) writeLedger(tx, { kind: "property", orderId: id, type: "REFUNDED", leg: "security_deposit", party: "payer", partyUid: t.buyerUid, amountNgwee: r.toTenantMinor, by: uid, note: `${id} · deposit returned` });
    move(tx, id, t.status, "ENDED", { depositSettlement: { ...r, atMs: now() }, depositHeldMinor: 0, endedAtMs: now(), closedAtMs: now() }, uid, "TENANCY_ENDED_DEPOSIT_SETTLED");
    tx.update(R.listing(t.listingId), { status: "PAUSED", activeTxnId: null, updatedAtMs: now() });
    return { t, r };
  });
  if (out.r.toTenantMinor > 0) await refundTo(id, `SELO-REF-RE-${id}-DEP`, out.t.buyerUid, out.r.toTenantMinor, out.t.walletMsisdn ?? out.t.buyerMsisdn, out.t.currency, out.t.countryCode, "property_deposit_return");
  await notify(out.t.sellerUid, "Tenancy ended", `${out.t.listingTitle}: deposit settled. The listing is paused; reactivate it to find a new tenant.`, "RE_RENTAL", dl(id)).catch(() => undefined);
  return { ok: true, toTenantMinor: out.r.toTenantMinor };
});

/** A buyer orders services on a listing without buying the property (e.g. a valuation or title search before an offer). */
export const re_orderServices = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.listingId, "listing");
  const l = (await R.listing(id).get()).data();
  if (!l || !["ACTIVE", "UNDER_OFFER", "RESERVED"].includes(l.status)) throw new HttpsError("failed-precondition", "This listing isn't available.");
  if (l.sellerUid === uid) throw new HttpsError("failed-precondition", "That's your own listing.");
  const services = pickServices(l, req.data?.serviceIds).map((s) => ({ id: s.id, kind: s.kind, label: SERVICE_LABEL[s.kind] ?? s.name, name: s.name, priceMinor: s.priceMinor, payee: s.payee, provider: s.provider, licence: s.licence }));
  if (!services.length) throw new HttpsError("invalid-argument", "Choose at least one priced service.");
  const { c } = await countryOn(l.countryCode);
  const u = await userOf(uid);
  const txnId = newTxnId();
  const total = services.reduce((a, s) => a + s.priceMinor, 0);
  const t = { id: txnId, number: txnId, kind: "SERVICE", listingId: id, listingTitle: l.title, coverUrl: cover(l), sellerUid: l.sellerUid, sellerName: l.sellerName,
    buyerUid: uid, buyerName: shortName(u.fullName), buyerMsisdn: u.msisdn ?? null, countryCode: l.countryCode, currency: l.currency, priceMinor: 0, plan: [], receivedMinor: 0,
    services, servicesMinor: total, servicesReceivedMinor: 0, reservation: { feeMinor: 0, days: 0, forfeit: false, untilMs: null },
    commission: { pct: 0, fixedMinor: 0, growthPartnerPct: 0, buyerReferrerPct: 0, servicePct: c.commission.servicePct },
    escrow: { partnerName: c.escrow.partnerName || null, arrangementRef: c.escrow.arrangementRef || null, confirmed: c.escrow.confirmed },
    agreementVersion: 0, sellerAgreedAtMs: null, buyerAgreedAtMs: now(), status: "AGREED", paySeq: 0, pendingRef: null, missed: 0, disputeOpen: false, hold: null,
    createdAtMs: now(), updatedAtMs: now(), statusHistory: [{ from: null, to: "AGREED", atMs: now(), by: uid }] };
  await db.runTransaction(async (tx) => { tx.create(R.txn(txnId), t); timeline(tx, txnId, "SERVICES_ORDERED", uid, { totalMinor: total }); });
  await notify(l.sellerUid, "Services ordered", `${shortName(u.fullName)} ordered ${services.map((s) => s.label).join(", ")} for ${l.title}.`, "RE_TXN", dl(txnId)).catch(() => undefined);
  return { txnId, totalMinor: total };
});

/* ================================================================== reviews */

export const re_review = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.txnId, "transaction");
  const stars = Math.round(Number(req.data?.stars));
  if (!(stars >= 1 && stars <= 5)) throw new HttpsError("invalid-argument", "Choose 1 to 5 stars.");
  await db.runTransaction(async (tx) => {
    const [t, r] = await Promise.all([tx.get(R.txn(id)), tx.get(R.review(id))]);
    if (!t.exists || t.get("buyerUid") !== uid) throw new HttpsError("not-found", "Transaction not found.");
    if (!["SETTLED", "PARTLY_REFUNDED", "ENDED", "ACTIVE_TENANCY"].includes(t.get("status"))) throw new HttpsError("failed-precondition", "You can review once the transaction is complete.");
    if (r.exists) throw new HttpsError("already-exists", "You've already reviewed this transaction.");
    tx.create(r.ref, { txnId: id, sellerUid: t.get("sellerUid"), buyerUid: uid, buyerName: t.get("buyerName"), listingTitle: t.get("listingTitle"), stars, text: text(req.data?.text, 600), atMs: now() });
    tx.set(R.seller(t.get("sellerUid")), { rating: { sum: FieldValue.increment(stars), count: FieldValue.increment(1) } }, { merge: true });
  });
  return { ok: true };
});

/* ================================================================== views */

/** Rental applications received by the landlord (documents stay private: only a count is sent). */
export const re_applications = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  let q = R.applications().where("sellerUid", "==", uid);
  if (req.data?.listingId) q = q.where("listingId", "==", idOf(req.data.listingId, "listing"));
  const s = await q.orderBy("createdAtMs", "desc").limit(100).get();
  return { applications: s.docs.map((d) => { const a = d.data(); return { id: d.id, ...a, uid: undefined, docPaths: undefined, docsCount: (a.docPaths ?? []).length,
    rentText: money(a.rentMinor ?? 0, a.currency) }; }) };
});

/** Offers for the seller (per listing or all) or the buyer. */
export const re_offers = onCall(async (req) => {
  const { uid } = requireUser(req);
  const as = req.data?.as === "SELLER" ? "sellerUid" : "buyerUid";
  let q = R.offers().where(as, "==", uid);
  if (req.data?.listingId) q = q.where("listingId", "==", idOf(req.data.listingId, "listing"));
  const s = await q.orderBy("updatedAtMs", "desc").limit(100).get();
  return { offers: s.docs.map((d) => offerView(d.id, d.data(), as === "sellerUid" ? "SELLER" : "BUYER")) };
});
function offerView(id: string, o: any, me: "SELLER" | "BUYER") {
  const m = (v: number) => money(v, o.currency);
  return { id, ...withCover(o), amountText: m(o.amountMinor), askingText: m(o.askingMinor), belowAskingPct: o.askingMinor ? Math.round(((o.askingMinor - o.amountMinor) / o.askingMinor) * 100) : 0,
    planText: (o.plan as Part[]).map((p) => `${p.pct}%`).join(" / "), myTurn: o.status === "OPEN" && o.by !== me, msLeft: o.status === "OPEN" ? Math.max(0, o.expiresAtMs - now()) : 0,
    history: (o.history ?? []).map((h: any) => ({ ...h, amountText: h.amountMinor ? m(h.amountMinor) : null })) };
}
export const re_offerGet = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "offer");
  const o = (await R.offer(id).get()).data();
  if (!o || (o.buyerUid !== uid && o.sellerUid !== uid)) throw new HttpsError("not-found", "Offer not found.");
  const others = o.sellerUid === uid ? await R.offers().where("listingId", "==", o.listingId).where("status", "==", "OPEN").limit(20).get() : null;
  return { offer: offerView(id, o, o.sellerUid === uid ? "SELLER" : "BUYER"), others: others?.docs.filter((d) => d.id !== id).map((d) => offerView(d.id, d.data(), "SELLER")) ?? [] };
});

/** One transaction for either party: schedule, payments, timeline, agreement, dispute, release state and next actions. */
export const re_txn = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.txnId, "transaction");
  const t = await loadTxn(id);
  const me = partyOf(t, uid);
  if (!me) throw new HttpsError("not-found", "Transaction not found.");
  const c = await cfgFor(t.countryCode);
  const [pays, tl, ag, dis] = await Promise.all([R.payments(id).orderBy("createdAtMs", "desc").limit(100).get(), db.collection(`propertyTxns/${id}/timeline`).orderBy("atMs", "asc").limit(200).get(),
    t.agreementVersion ? R.agreement(id, t.agreementVersion).get() : null, t.disputeId ? R.dispute(t.disputeId).get() : null]);
  const sched = t.plan?.length ? applySchedule(t.plan, t.receivedMinor ?? 0, now(), c.graceDays) : null;
  const m = (v: number) => money(v, t.currency);
  const actions: string[] = [];
  if (me === "BUYER") {
    if (!t.buyerAgreedAtMs && t.agreementVersion) actions.push("AGREE");
    if (t.buyerAgreedAtMs && PAYABLE.includes(t.status) && t.priceMinor > (t.receivedMinor ?? 0)) actions.push("PAY");
    if ((t.servicesMinor ?? 0) > (t.servicesReceivedMinor ?? 0) && !["SETTLED", "CANCELLED", "REFUNDED", "DISPUTED"].includes(t.status)) actions.push("PAY_SERVICES");
    if (t.status === "COMPLETION_PENDING") actions.push("CONFIRM_COMPLETE");
    if (t.kind === "RENTAL" && t.status === "FULLY_PAID") actions.push("CONFIRM_MOVE_IN");
    if (t.status === "ACTIVE_TENANCY") actions.push("PAY_RENT");
    if (t.depositProposal && t.status === "ACTIVE_TENANCY") actions.push("ACCEPT_DEPOSIT_RETURN");
    if (["SETTLED", "PARTLY_REFUNDED", "ENDED"].includes(t.status)) actions.push("REVIEW");
  } else {
    if (t.status === "FULLY_PAID" && t.kind !== "RENTAL") actions.push("MARK_COMPLETE");
    // Sales: the seller asks for release and enters the buyer's release code.
    if (t.status === "COMPLETION_PENDING" && t.kind === "SALE") actions.push("ENTER_RELEASE_CODE");
    if (t.status === "ACTIVE_TENANCY") actions.push("PROPOSE_DEPOSIT_RETURN");
  }
  if (PAYABLE.includes(t.status)) actions.push("CANCEL");
  if (HOLDING.includes(t.status) && !t.disputeOpen) actions.push("REPORT_PROBLEM");
  return {
    txn: { ...txnSummary(id, t), raw: { ...withCover(t), buyerMsisdn: undefined, walletMsisdn: undefined }, help: TXN_HELP[t.status as TxnStatus], me },
    held: { propertyMinor: t.receivedMinor ?? 0, servicesMinor: t.servicesReceivedMinor ?? 0, depositMinor: t.depositHeldMinor ?? 0, text: m((t.receivedMinor ?? 0) + (t.servicesReceivedMinor ?? 0) + (t.depositHeldMinor ?? 0)),
      with: t.escrow?.partnerName ? `Held with ${t.escrow.partnerName} under SeloNaChipa's escrow arrangement` : "Held in Selo Escrow" },
    schedule: sched ? { ...sched, schedule: sched.schedule.map((p) => ({ ...p, amountText: m(p.amountMinor), paidText: m(p.paidMinor) })), balanceText: m(sched.balanceMinor) } : null,
    payments: pays.docs.map((p) => ({ ref: p.id, seq: p.get("seq"), purpose: p.get("purpose"), amountMinor: p.get("amountMinor"), amountText: m(p.get("amountMinor")), status: p.get("status"),
      network: p.get("network"), createdAtMs: p.get("createdAtMs"), confirmedAtMs: p.get("confirmedAtMs") ?? null, receiptId: p.get("receiptId") ?? null, appliedMinor: p.get("appliedMinor") ?? null })),
    timeline: tl.docs.map((x) => ({ event: x.get("event"), atMs: x.get("atMs"), by: x.get("by") === uid ? "you" : ["system", "provider"].includes(x.get("by")) ? x.get("by") : x.get("by") === t.buyerUid ? "buyer" : x.get("by") === t.sellerUid ? "seller" : "SeloNaChipa" })),
    agreement: ag?.data() ?? null, dispute: dis?.exists ? { id: dis.id, ...dis.data() } : null, checklists: { seller: SALE_CHECKLIST, buyer: BUYER_CHECKLIST }, disputeReasons: DISPUTE_REASONS,
    releaseBlockers: (t.releaseBlockers ?? []).map((k: string) => RELEASE_HELP[k] ?? k), actions, paymentsEnabled: c.paymentsEnabled && c.escrow.confirmed,
    escrowSteps: ["Offer accepted", "Transaction created", "Payments received", "Payments reconciled", "Documents and transfer", "Buyer confirms", "Release review", "Settlement"],
  };
});

/** Buyer's "My property": offers, transactions, applications, viewings, saved properties and searches. */
export const re_myDeals = onCall(async (req) => {
  const { uid } = requireUser(req);
  const [offers, txns, apps, saves, viewings] = await Promise.all([
    R.offers().where("buyerUid", "==", uid).orderBy("updatedAtMs", "desc").limit(50).get(), R.txns().where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(50).get(),
    R.applications().where("uid", "==", uid).orderBy("createdAtMs", "desc").limit(30).get(), R.saves().where("uid", "==", uid).orderBy("atMs", "desc").limit(60).get(),
    R.viewings().where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(30).get()]);
  const savedListings = saves.size ? (await db.getAll(...saves.docs.map((d) => R.listing(d.get("listingId"))))).filter((s) => s.exists) : [];
  const { card } = await import("./store");
  return { offers: offers.docs.map((d) => offerView(d.id, d.data(), "BUYER")), txns: txns.docs.map((d) => ({ ...txnSummary(d.id, d.data()), help: TXN_HELP[d.get("status") as TxnStatus] })),
    applications: apps.docs.map((d) => ({ id: d.id, ...d.data(), docPaths: undefined })), saved: savedListings.map((s) => card(s.id, s.data())), viewings: viewings.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

/** Seller dashboard: Selo Ledger, money held for their transactions, KPIs and what needs attention. */
export const re_sellerDashboard = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const cfg = await reConfig();
  const [s, stats, ls, offers, txns, viewings, threads, apps] = await Promise.all([R.seller(uid).get(), db.doc(`sellerStats/${uid}`).get(),
    R.listings().where("sellerUid", "==", uid).limit(300).get(), R.offers().where("sellerUid", "==", uid).where("status", "==", "OPEN").limit(100).get(),
    R.txns().where("sellerUid", "==", uid).orderBy("createdAtMs", "desc").limit(100).get(), R.viewings().where("sellerUid", "==", uid).where("status", "==", "REQUESTED").limit(50).get(),
    R.threads().where("sellerUid", "==", uid).where("unreadSeller", ">", 0).limit(50).get(), R.applications().where("sellerUid", "==", uid).where("status", "==", "SUBMITTED").limit(50).get()]);
  if (!s.exists) return { setUp: false };
  const sd = s.data()!;
  const currency = ls.docs[0]?.get("currency") ?? (await (await import("./store")).currencyFor(sd.countryCode ?? "ZM"));
  const m = (v: number) => money(v, currency);
  const active = txns.docs.filter((d) => HOLDING.includes(d.get("status")));
  const held = active.reduce((a, d) => a + (d.get("receivedMinor") ?? 0) + (d.get("servicesReceivedMinor") ?? 0) + (d.get("depositHeldMinor") ?? 0), 0);
  const attention: { kind: string; text: string; link: string }[] = [];
  offers.docs.filter((o) => o.get("by") === "BUYER").forEach((o) => attention.push({ kind: "OFFER", text: `Offer ${m(o.get("amountMinor"))} on ${o.get("listingTitle")} — expires in ${Math.max(0, Math.round((o.get("expiresAtMs") - now()) / 3_600_000))} h`, link: `selo://property/offer/${o.id}` }));
  active.filter((d) => d.get("status") === "FULLY_PAID" && d.get("kind") !== "RENTAL").forEach((d) => attention.push({ kind: "COMPLETE", text: `${d.get("listingTitle")} is fully paid — complete the transfer obligations`, link: dl(d.id) }));
  active.filter((d) => d.get("status") === "DISPUTED").forEach((d) => attention.push({ kind: "DISPUTE", text: `Problem reported on ${d.get("listingTitle")} — add your side`, link: dl(d.id) }));
  viewings.docs.forEach((v) => attention.push({ kind: "VIEWING", text: `${v.get("buyerName")} wants to view ${v.get("listingTitle")}`, link: "selo://property/seller/viewings" }));
  apps.docs.forEach((a) => attention.push({ kind: "APPLICATION", text: `Rental application from ${a.get("name")} for ${a.get("listingTitle")}`, link: "selo://property/seller/rentals" }));
  ls.docs.filter((d) => d.get("status") === "ACTIVE" && (d.get("expiresAtMs") ?? Infinity) - now() < 7 * DAY).forEach((d) => attention.push({ kind: "EXPIRING", text: `${d.get("title")} expires soon — renew`, link: `selo://property/listing/${d.id}` }));
  ls.docs.filter((d) => d.get("status") === "PENDING_PAYMENT").forEach((d) => attention.push({ kind: "SUBMIT", text: `${d.get("title")} is ready to submit — listing is free`, link: `selo://property/listing/${d.id}` }));
  const by = (st: string[]) => ls.docs.filter((d) => st.includes(d.get("status"))).length;
  const { sellerBadges } = await import("./store");
  return { setUp: true, status: sd.status, badges: sellerBadges(sd, cfg), countryCode: sd.countryCode, currency,
    ledger: { availableMinor: stats.get("earningsNgwee") ?? 0, availableText: m(stats.get("earningsNgwee") ?? 0), heldMinor: held, heldText: m(held), heldCount: active.length },
    kpis: { active: by(["ACTIVE"]), underOffer: by(["UNDER_OFFER", "RESERVED"]), sold: by(["SOLD"]), rented: by(["RENTED"]), drafts: by(["DRAFT", "PENDING_PAYMENT"]),
      views: ls.docs.reduce((a, d) => a + (d.get("views") ?? 0), 0), saves: ls.docs.reduce((a, d) => a + (d.get("saves") ?? 0), 0), enquiries: ls.docs.reduce((a, d) => a + (d.get("enquiries") ?? 0), 0),
      openOffers: offers.size, unread: threads.size, viewingRequests: viewings.size, applications: apps.size },
    attention: attention.slice(0, 30), txns: txns.docs.slice(0, 20).map((d) => ({ ...txnSummary(d.id, d.data()), help: TXN_HELP[d.get("status") as TxnStatus] })),
    subscription: sd.subscription ?? null };
});

/** Growth Network for property: what this user earned from property referrals, and how the commission is shared. */
export const re_growth = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cc = /^[A-Z]{2}$/.test(String(req.data?.countryCode ?? "")) ? String(req.data.countryCode) : "ZM";
  const c = await cfgFor(cc);
  const currency = await (await import("./store")).currencyFor(cc);
  const rows = await db.collection("growthCommissions").where("beneficiaryUid", "==", uid).where("sourceKind", "==", "property").limit(100).get().catch(() => null);
  const ex = settleSale(250_000_000, { pct: c.commission.salePct, fixedMinor: 0, growthPartnerPct: c.share.growthPartnerPct, buyerReferrerPct: c.share.buyerReferrerPct }, { hasTerritoryPartner: true, hasBuyerReferrer: true });
  const m = (v: number) => money(v, currency);
  return { share: { salePct: c.commission.salePct, platformPct: 100 - c.share.growthPartnerPct - c.share.buyerReferrerPct, growthPartnerPct: c.share.growthPartnerPct, buyerReferrerPct: c.share.buyerReferrerPct },
    example: { price: m(ex.priceMinor), commission: m(ex.commissionMinor), platform: m(ex.platformRetainedMinor), growthPartner: m(ex.growthPartnerMinor), buyerReferrer: m(ex.buyerReferrerMinor) },
    rules: ["Earned only on a sale that is settled through SeloNaChipa.", "Never on your own purchase or sale, or between connected accounts.", "Reversed if the sale is refunded.",
      "The buyer's referrer earns Growth Network credits under the programme's rules and limits; Territory Partners earn through their partner commission statement."],
    commissions: (rows?.docs ?? []).map((d) => ({ id: d.id, amountMinor: d.get("amountNgwee"), amountText: m(d.get("amountNgwee")), status: d.get("status"), sourceId: d.get("sourceId"), createdAtMs: d.get("createdAt")?.toMillis?.() ?? null })) };
});

/* ================================================================== scheduler */

export const scheduled_realestate = onSchedule({ schedule: "every 15 minutes", secrets: PAY.secrets, timeoutSeconds: 540 }, async () => { await reTick(); });

export async function reTick(t = now()) {
  const out = { offersExpired: 0, unpaidCancelled: 0, reservationsLapsed: 0, overdue: 0, reminders: 0, paymentsChecked: 0, paymentsTimedOut: 0, chargesChecked: 0,
    listingsReleased: 0, listingsReturned: 0, listingsExpired: 0, subscriptionsExpired: 0, subscriptionReminders: 0, releaseReviewed: 0, escalated: 0 };
  const cfg = await reConfig(true);
  // Offers past their validity.
  const offers = await R.offers().where("status", "==", "OPEN").where("expiresAtMs", "<", t).limit(300).get();
  for (const d of offers.docs) {
    await d.ref.update({ status: "EXPIRED", closedAtMs: t, history: FieldValue.arrayUnion({ by: "SYSTEM", action: "EXPIRED", atMs: t }) });
    await notify(d.get("by") === "BUYER" ? d.get("buyerUid") : d.get("sellerUid"), "Offer expired", `Your offer on ${d.get("listingTitle")} expired without a reply.`, "RE_OFFER", `selo://property/offer/${d.id}`).catch(() => undefined);
    out.offersExpired++;
  }
  // Payment plans: missed instalments, reminders, reservations that lapsed, transactions never paid.
  const open = await R.txns().where("status", "in", ["AGREED", "RESERVED", "PART_PAID"]).limit(400).get();
  for (const d of open.docs) {
    const x = d.data();
    const c = countryCfg(cfg, x.countryCode);
    if (x.pendingRef) { const p = (await R.payment(d.id, x.pendingRef).get()).data(); if (p?.status === "PENDING") continue; }
    if (x.status === "AGREED" && (x.receivedMinor ?? 0) === 0 && t - x.createdAtMs > 7 * DAY && x.kind !== "SERVICE") {
      if (await refundTxn(d.id, "No payment was made within 7 days of the offer being accepted, so the property is available again.", "system", { by: "PLATFORM" })) out.unpaidCancelled++;
      continue;
    }
    if (x.status === "RESERVED" && x.reservation?.untilMs && x.reservation.untilMs < t && !x.reservationLapsedAtMs) {
      await d.ref.update({ reservationLapsedAtMs: t });
      await notify(x.buyerUid, "Reservation period ended", `Your reservation of ${x.listingTitle} has ended. Keep paying as agreed; the seller may cancel if payments are missed.`, "RE_TXN", dl(d.id)).catch(() => undefined);
      out.reservationsLapsed++;
    }
    if (!x.plan?.length) continue;
    const s = applySchedule(x.plan, x.receivedMinor ?? 0, t, c.graceDays);
    const upd: Record<string, unknown> = {};
    if (s.missed !== (x.missed ?? 0)) {
      upd.missed = s.missed; upd.cancellable = s.missed >= c.missedToCancel;
      if (s.missed > (x.missed ?? 0)) {
        out.overdue++;
        await notify(x.buyerUid, "Payment overdue", `A payment for ${x.listingTitle} is past its due date and grace period. Pay now to keep the agreement on track.`, "RE_OVERDUE", dl(d.id)).catch(() => undefined);
        await notify(x.sellerUid, "Buyer missed a payment", `${d.id}: ${s.missed} payment${s.missed === 1 ? "" : "s"} overdue.${s.missed >= c.missedToCancel ? " Under the agreement you may now cancel; held money is refunded as agreed." : ""}`, "RE_OVERDUE", dl(d.id)).catch(() => undefined);
      }
    }
    const next = s.schedule[s.nextIndex];
    if (next?.dueAtMs && next.dueAtMs - t < 3 * DAY && next.dueAtMs > t && !(x.remindedParts ?? []).includes(next.n)) {
      upd.remindedParts = FieldValue.arrayUnion(next.n);
      await notify(x.buyerUid, "Payment due soon", `${next.label} of ${money(next.amountMinor - next.paidMinor, x.currency)} for ${x.listingTitle} is due ${new Date(next.dueAtMs).toISOString().slice(0, 10)}.`, "RE_REMINDER", dl(d.id)).catch(() => undefined);
      out.reminders++;
    }
    if (Object.keys(upd).length) await d.ref.update(upd);
  }
  // Payments with no final result yet: ask the provider; give up blocking after 2 hours (a late success is still credited).
  const pend = await db.collectionGroup("payments").where("kind", "==", "property").where("status", "==", "PENDING").where("createdAtMs", "<", t - 5 * 60_000).limit(200).get();
  for (const p of pend.docs) {
    if (!REF_RE.test(p.id)) continue;
    out.paymentsChecked++;
    const st = await lipila.status("collection", p.id).catch(() => null);
    if (st && (isSuccessful(st.status) || isFailed(st.status))) { await onPropertyPayment(p.id, isSuccessful(st.status), st.status, st.message); continue; }
    if (t - p.get("createdAtMs") > 2 * 3_600_000) {
      await db.runTransaction(async (tx) => {
        const cur = (await tx.get(p.ref)).data(); if (cur?.status !== "PENDING") return;
        const x = (await tx.get(R.txn(cur.txnId))).data();
        tx.update(p.ref, { status: "TIMEOUT", timedOutAtMs: t });
        if (x?.pendingRef === p.id) tx.update(R.txn(cur.txnId), { pendingRef: null });
      });
      out.paymentsTimedOut++;
    }
  }
  // Boost and verified-tick charges (and any listing fee from before listing was free) awaiting the provider.
  const charges = await R.charges().where("status", "==", "PENDING").limit(200).get();
  for (const ch of charges.docs) {
    const ref = ch.get("pendingRef");
    if (!ref || t - (ch.get("updatedAtMs") ?? t) < 5 * 60_000) continue;
    out.chargesChecked++;
    const st = await lipila.status("collection", ref).catch(() => null);
    if (st && (isSuccessful(st.status) || isFailed(st.status))) { await (await import("./seller")).onChargePayment(ref, isSuccessful(st.status), st.status); continue; }
    if (t - (ch.get("updatedAtMs") ?? t) > 2 * 3_600_000) await ch.ref.update({ status: "FAILED", pendingRef: null, failure: "timeout", updatedAtMs: t });
  }
  // Listings that were waiting for a listing fee when listing became free: into review, once each.
  const freed = await (await import("./publish")).releaseUnpaidListings();
  out.listingsReleased = freed.released; out.listingsReturned = freed.returned;
  // Listings past their period.
  const exp = await R.listings().where("status", "in", ["ACTIVE", "PAUSED"]).where("expiresAtMs", "<", t).limit(300).get();
  for (const d of exp.docs) {
    if (d.get("activeTxnId")) continue;
    await d.ref.update({ status: "EXPIRED", expiredAtMs: t, updatedAtMs: t, featuredUntilMs: null });
    await notify(d.get("sellerUid"), "Listing expired", `${d.get("title")} is no longer visible. Renew it to publish it again.`, "RE_LISTING", `selo://property/listing/${d.id}`).catch(() => undefined);
    out.listingsExpired++;
  }
  // Verified-tick subscriptions: reminders before expiry, removal after the grace period.
  const subs = await R.sellers().where("subscription.status", "==", "ACTIVE").limit(500).get();
  for (const d of subs.docs) {
    const sub = d.get("subscription");
    const c = countryCfg(cfg, d.get("countryCode") ?? "ZM");
    const daysLeft = Math.ceil((sub.paidUntilMs - t) / DAY);
    const sent: number[] = sub.remindersSent ?? [];
    const due = c.verified.reminderDays.find((r) => daysLeft <= r && daysLeft > 0 && !sent.includes(r));
    if (due !== undefined) {
      await d.ref.update({ "subscription.remindersSent": FieldValue.arrayUnion(due) });
      await notify(d.id, "Verified tick renewal", `Your SeloNaChipa Verified tick expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}. Renew to keep it.`, "RE_SUBSCRIPTION", "selo://property/seller").catch(() => undefined);
      out.subscriptionReminders++;
    }
    if (sub.paidUntilMs + c.verified.graceDays * DAY < t) {
      await d.ref.update({ "subscription.status": "EXPIRED", history: FieldValue.arrayUnion({ status: "VERIFIED_EXPIRED", atMs: t, by: "system" }) });
      const ls = await R.listings().where("sellerUid", "==", d.id).limit(300).get();
      const b = db.batch(); ls.docs.forEach((x) => b.update(x.ref, { sellerVerified: false })); await b.commit();
      await (await import("./map")).syncPins(d.id, false).catch((e) => logger.warn("re syncPins off", String(e))); // exact pins go back to the area
      await notify(d.id, "Verified tick removed", "Your verification subscription has ended, so the tick was removed from your listings. Renew any time.", "RE_SUBSCRIPTION", "selo://property/seller").catch(() => undefined);
      out.subscriptionsExpired++;
    }
  }
  // Release review catch-up, and completion requests the buyer hasn't answered in 14 days go to SeloNaChipa.
  const conf = await R.txns().where("status", "==", "BUYER_CONFIRMED").limit(100).get();
  for (const d of conf.docs) { await reviewRelease(d.id).catch(() => undefined); out.releaseReviewed++; }
  const waiting = await R.txns().where("status", "==", "COMPLETION_PENDING").limit(200).get();
  for (const d of waiting.docs) {
    if (d.get("escalatedAtMs") || t - (d.get("sellerCompletion.atMs") ?? t) < 14 * DAY) continue;
    await d.ref.update({ escalatedAtMs: t, needsReview: "buyer_not_responding" });
    await notify(d.get("buyerUid"), "Please confirm or report a problem", `${d.get("listingTitle")}: the seller marked the transfer done 14 days ago. SeloNaChipa will review the case.`, "RE_TXN", dl(d.id)).catch(() => undefined);
    out.escalated++;
  }
  await db.doc("reStats/scheduler").set({ lastRunAtMs: t, last: out }, { merge: true });
  return out;
}

/* ================================================================== release code (seller requests, buyer's code releases) */

/**
 * Property sale release with the buyer's code — the same rule as cars:
 *   1. the seller has done their part and asks for release (re_sellerComplete, or re_requestReleaseCode to resend);
 *   2. a 6-digit release code goes to the buyer by SMS and in the app; the buyer checks the property and documents;
 *   3. only if satisfied, the buyer gives the code to the seller, who enters it (re_releaseWithCode);
 *   4. a valid code releases the money from escrow to the seller's Selo Ledger at once (settleTxn, exactly once).
 * The existing safeguards still apply (paid in full, no dispute or hold, escrow arrangement confirmed, seller not
 * restricted). Wrong codes count; after 5 the code locks for SeloNaChipa to review. It is stored as a hash,
 * plus encrypted so a resend repeats the same code.
 */
const REL_MAX_ATTEMPTS = 5, REL_EXPIRY_HOURS = 72, REL_MAX_ISSUES = 6;
const relRef = (id: string) => db.doc(`propertyTxns/${id}/releaseCode/current`);
async function relHash(id: string, code: string) {
  const [{ codeSecret }, { hashCode }] = await Promise.all([import("../deliveryConfirmation"), import("../parcel-rules")]);
  return hashCode(codeSecret(), `property:${id}`, code);
}

export async function issueReleaseCode(id: string, by: string) {
  const { newCode6 } = await import("../auto/commerce");
  const { openCode, sealCode } = await import("../rails/store"), { expireCopy } = await import("../codeCopies");
  const fresh = newCode6(), freshHash = await relHash(id, fresh);
  const { t, code } = await db.runTransaction(async (tx) => {
    const [ts, cs] = await Promise.all([tx.get(R.txn(id)), tx.get(relRef(id))]);
    const t = ts.data(), cur = cs.data();
    if (!t) throw new HttpsError("not-found", "Transaction not found.");
    if (t.kind !== "SALE") throw new HttpsError("failed-precondition", "Release codes are for property sales.");
    if (t.status !== "COMPLETION_PENDING") throw new HttpsError("failed-precondition", "Mark your obligations as done first; then the buyer gets the release code.");
    if (cur?.locked) throw new HttpsError("failed-precondition", "The release code is locked after too many wrong tries. SeloNaChipa support will review it.");
    if ((cur?.issues ?? 0) >= REL_MAX_ISSUES) throw new HttpsError("resource-exhausted", "No more codes can be sent for this sale. Contact support.");
    // Resending while the code is valid repeats the same code (wrong tries still count).
    const again = cur && !cur.used && cur.expiresAtMs > now() ? openCode(cur.enc, 6) : null;
    tx.set(relRef(id), { hash: again ? cur!.hash : freshHash, enc: again ? cur!.enc : sealCode(fresh), expiresAtMs: now() + REL_EXPIRY_HOURS * 3_600_000, attempts: again ? Number(cur!.attempts ?? 0) : 0, locked: false, used: false, issues: (cur?.issues ?? 0) + 1, issuedAtMs: now(), buyerUid: t.buyerUid });
    expireCopy(tx, relRef(id), now() + REL_EXPIRY_HOURS * 3_600_000);
    timeline(tx, id, "RELEASE_CODE_ISSUED", by);
    return { t, code: again ?? fresh };
  });
  if (t.buyerMsisdn) {
    const { sendSms } = await import("../sms");
    await sendSms(t.buyerMsisdn, `SeloNaChipa: release code ${code} for ${smsName(t.listingTitle, 30)}. It pays the seller from escrow. Share it ONLY after checking the property and documents.`,
      { eventType: "property_release_code", referenceId: id, sensitive: true }).catch(() => undefined);
  }
  await notify(t.buyerUid, "Your release code", `${t.sellerName} asked for payment for ${t.listingTitle}. Check the property first; give your code (sent by SMS) only if you're satisfied.`, "RE_RELEASE_CODE").catch(() => undefined);
  return { ok: true, expiresInHours: REL_EXPIRY_HOURS };
}

/** Seller: send the buyer's release code (again). */
export const re_requestReleaseCode = onCall(CODE, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.txnId, "transaction");
  const t = await loadTxn(id);
  if (t.sellerUid !== uid) throw new HttpsError("not-found", "Transaction not found.");
  return issueReleaseCode(id, uid);
});

/** Seller enters the buyer's code: a valid code releases the money from escrow to the seller. */
export const re_releaseWithCode = onCall(CODE, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.txnId, "transaction");
  const code = String(req.data?.code ?? "").replace(/\D/g, "");
  if (code.length !== 6) throw new HttpsError("invalid-argument", "Enter the buyer's 6-digit release code.");
  const hash = await relHash(id, code);
  const cfg = await reConfig();
  const r = await db.runTransaction(async (tx) => {
    const [ts, cs] = await Promise.all([tx.get(R.txn(id)), tx.get(relRef(id))]);
    const t = ts.data(), k = cs.data();
    if (!t || t.sellerUid !== uid) throw new HttpsError("not-found", "Transaction not found.");
    if (t.status !== "COMPLETION_PENDING") return { ok: false as const, error: "This sale isn't waiting for a release code." };
    const s = (await tx.get(R.seller(t.sellerUid))).data();
    const c = countryCfg(cfg, t.countryCode);
    // Every safeguard except the buyer's confirmation, which the code itself is.
    const probs = releaseProblems({ status: "BUYER_CONFIRMED", receivedMinor: t.receivedMinor ?? 0, priceMinor: t.priceMinor, disputeOpen: t.disputeOpen, hold: t.hold, buyerConfirmedAtMs: now(),
      escrowConfirmed: c.escrow.confirmed, sellerStatus: s?.status ?? "", kind: t.kind });
    if (probs.length) return { ok: false as const, error: probs.map((p) => RELEASE_HELP[p] ?? p).join(" ") };
    if (!k || k.used) return { ok: false as const, error: "There's no active release code. Tap 'Send code to buyer'." };
    if (k.locked) return { ok: false as const, error: "The code is locked after too many wrong tries. SeloNaChipa support will review this sale." };
    if (k.expiresAtMs < now()) return { ok: false as const, error: "The code has expired. Tap 'Send code to buyer' for a new one." };
    const { timingSafeEqual } = await import("node:crypto");
    const same = Buffer.from(k.hash).length === Buffer.from(hash).length && timingSafeEqual(Buffer.from(k.hash), Buffer.from(hash));
    if (!same) {
      const attempts = (k.attempts ?? 0) + 1, locked = attempts >= REL_MAX_ATTEMPTS;
      tx.update(cs.ref, { attempts, locked, lastWrongAtMs: now(), ...(locked ? { enc: FieldValue.delete() } : {}) });
      timeline(tx, id, locked ? "RELEASE_CODE_LOCKED" : "RELEASE_CODE_WRONG", uid, { attempts });
      return { ok: false as const, locked, error: locked ? "Wrong code. The code is now locked and SeloNaChipa will review this sale." : `Wrong code. ${REL_MAX_ATTEMPTS - attempts} ${REL_MAX_ATTEMPTS - attempts === 1 ? "try" : "tries"} left.` };
    }
    tx.update(cs.ref, { used: true, usedAtMs: now(), enc: FieldValue.delete() });
    move(tx, id, t.status, "BUYER_CONFIRMED", { buyerConfirmedAtMs: now(), buyerConfirmedBy: "release_code" }, uid, "BUYER_RELEASE_CODE");
    return { ok: true as const, t };
  });
  if (!r.ok) {
    if ((r as any).locked) { const t = await loadTxn(id); await notify(t.buyerUid, "Release code locked", "The seller entered a wrong code too many times. Your money stays in escrow; SeloNaChipa will contact you.", "RE_CODE_LOCKED").catch(() => undefined); }
    throw new HttpsError("failed-precondition", r.error);
  }
  await settleTxn(id, uid, { note: "released with the buyer's code" });
  const t = await loadTxn(id);
  await notify(t.buyerUid, "Payment released", `Your payment for ${t.listingTitle} has been released to ${t.sellerName}. Congratulations!`, "RE_SETTLED").catch(() => undefined);
  await notify(t.sellerUid, "Payment released", `The buyer's code was accepted. Your proceeds for ${t.listingTitle} are in your Selo Ledger.`, "RE_SETTLED").catch(() => undefined);
  return { ok: true };
});
