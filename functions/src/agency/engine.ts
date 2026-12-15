/**
 * Seller–Agent agency: agreements, the agent commission ledger and the SeloNaChipa platform fee on commissions.
 * Rules (pure): ./rules.ts · Guide: docs/AGENCY_COMMISSIONS.md
 *
 * Money path
 *   1. Checkout stamps the order with the active agency agreement's terms (orders/{id}.agency). The buyer pays the order as
 *      usual; escrow and creditSellerInTx credit the SELLER. The agent is never a party to the purchase money.
 *   2. When the seller's proceeds are credited, the commission obligation is set aside from them in the same
 *      transaction (reserveInTx): the seller sees it as a separate ledger line, never as a smaller sale.
 *   3. When the sale succeeds (DELIVERED/COMPLETED and the seller credited), evaluate() charges the platform fee on the
 *      gross commission and credits the net to the agent's commission ledger (sellerStats/{agent}.earningsNgwee).
 *   4. Cancelled before that → the reserve returns to the seller, no fee. Refunded after → every posting is mirrored.
 *   5. Agents withdraw through the existing withdrawal machine; syncWithdrawal() follows its real status.
 *
 * Collections
 *   agentLinks/{id}                 agency agreements (proposed → active → terminated); listing_publish already requires ACTIVE
 *   agencyCommissions/{orderId}     one commission record per purchase (deterministic id → duplicate payment events can't duplicate it)
 *   agencyLedger/{id}               append-only, balanced double-entry postings (never updated or deleted)
 *   agencyFeeConfigs/{id}           platform fee configuration · agencyFeeConfigHistory/{id} every change · agencyFeeDelegations/{orgId}
 */
import { FieldValue, Timestamp, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { logger } from "firebase-functions/v2";
import { DB_ID, db, loadConfig } from "../config";
import { audit, notify, requireAdmin, requireUser, str } from "../util";
import { normaliseMsisdn } from "../domain";
import {
  type AgreementTerms, type CommissionStatus, type FeeConfig, type FeeSnapshot, type Posting, type ReconRow, EARNED, FINAL, STATUS_LABEL,
  buyerRef, canMoveCommission, earnPostings, grossCommission, payoutPostings, platformFee, reconcile, releasePostings, reservePostings,
  resolveFee, reversalPostings, statusForWithdrawal, validateFeeConfig, validateTerms,
} from "./rules";

const AGREEMENTS = () => db.collection("agentLinks");
const COMMISSIONS = () => db.collection("agencyCommissions");
const LEDGER = () => db.collection("agencyLedger");
const FEES = () => db.collection("agencyFeeConfigs");
const FEE_HISTORY = () => db.collection("agencyFeeConfigHistory");
const DELEGATIONS = () => db.collection("agencyFeeDelegations");
const cRef = (orderId: string) => COMMISSIONS().doc(orderId);

const fmt = (m: number, cur = "ZMW") => `${cur === "ZMW" ? "K" : `${cur} `}${(m / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* ================================================================== agreements */

export interface AgencyStamp {
  agentUid: string; sellerUid: string; verified: boolean; reason: string | null;
  agreementId: string | null; version: number; terms: AgreementTerms | null;
  commissionableMinor: number; grossMinor: number; category: string | null; sellerCategory: string | null; countryCode: string; currency: string;
  listingIds: string[];
}

function termsOf(id: string, a: FirebaseFirestore.DocumentData): AgreementTerms | null {
  if (validateTerms(a)) return null;   // an agreement without valid terms never produces a commission (no default rate)
  return { agreementId: id, version: Number(a.version ?? 1), type: a.type, pct: Number(a.pct ?? 0), fixedMinor: Number(a.fixedMinor ?? 0),
    categories: (a.categories ?? []) as string[], reverseOnRefund: a.reverseOnRefund !== false };
}

/** The agreement in force between this agent and seller at atMs (ACTIVE, started, not ended). */
export async function activeAgreement(agentUid: string, sellerUid: string, atMs: number) {
  const q = await AGREEMENTS().where("agentUid", "==", agentUid).where("sellerUid", "==", sellerUid).where("status", "==", "ACTIVE").get();
  return q.docs.find((d) => (d.get("startAtMs") ?? 0) <= atMs && (d.get("endAtMs") == null || d.get("endAtMs") > atMs)) ?? null;
}

/**
 * Checkout: who listed it, under which agreement, and the commissionable value (goods only). Called before the order is
 * written; the result is stored on the order so later steps never re-read terms that may have changed since.
 */
export async function agencyForCheckout(listings: DocumentSnapshot[], sellerUid: string, lines: { listingId: string; lineNgwee: number; category?: string | null }[],
  goodsNgwee: number, seller: FirebaseFirestore.DocumentData, atMs = Date.now()): Promise<AgencyStamp | null> {
  const agentUid = (listings[0]?.get("agentUid") as string | null) ?? null;
  if (!agentUid) return null;
  for (const l of listings) if (l.get("sellerUid") !== sellerUid) throw new HttpsError("failed-precondition", "These items belong to different sellers.");
  if (agentUid === sellerUid) throw new HttpsError("failed-precondition", "This listing's agent and seller are the same account.");
  const base = { agentUid, sellerUid, countryCode: String(seller.countryCode ?? "ZM"), currency: String(seller.currency ?? "ZMW"),
    sellerCategory: (seller.businessCategory as string | null) ?? null };
  const byAgent = new Set(listings.filter((l) => l.get("agentUid") === agentUid).map((l) => l.id));
  const agentLines = lines.filter((l) => byAgent.has(l.listingId));
  const a = await activeAgreement(agentUid, sellerUid, atMs);
  const terms = a ? termsOf(a.id, a.data()!) : null;
  const unverified = (reason: string): AgencyStamp => ({ ...base, verified: false, reason, agreementId: a?.id ?? null, version: Number(a?.get("version") ?? 0), terms: null,
    commissionableMinor: 0, grossMinor: 0, category: agentLines[0]?.category ?? null, listingIds: [...byAgent] });
  if (!a) return unverified("No active agency agreement between this agent and seller at the time of purchase");
  if (!terms) return unverified("The agency agreement has no valid commission terms");
  const covered = agentLines.filter((l) => !terms.categories.length || (l.category != null && terms.categories.includes(l.category)));
  const allLines = lines.reduce((s, l) => s + l.lineNgwee, 0);
  const coveredSum = covered.reduce((s, l) => s + l.lineNgwee, 0);
  // Order-level savings (Marketing Centre deals) are shared across lines in proportion, so commission is on what the buyer paid for goods.
  const commissionable = allLines > 0 ? Math.round((coveredSum * Math.min(goodsNgwee, allLines)) / allLines) : 0;
  if (commissionable <= 0) return unverified("None of the agent's items in this order are covered by the agreement");
  return { ...base, verified: true, reason: null, agreementId: a.id, version: terms.version, terms, commissionableMinor: commissionable,
    grossMinor: grossCommission(commissionable, terms), category: covered[0]?.category ?? null, listingIds: covered.map((l) => l.listingId) };
}

const ROLE_OF: Record<string, "SELLER" | "AGENT"> = { SELLER: "SELLER", AGENT: "AGENT" };

export const agency_agreementPropose = onCall(async (req) => {
  const { uid, role } = requireUser(req, "SELLER", "AGENT");
  const d = req.data ?? {};
  const raw = str(d.counterpartyMsisdn, "phone number", 20);
  const msisdn = normaliseMsisdn(raw) ?? raw.replace(/\s/g, "");
  const other = await db.collection("users").where("msisdn", "==", msisdn).limit(1).get();
  const o = other.docs[0];
  const want = role === "AGENT" ? "SELLER" : "AGENT";
  if (!o || ROLE_OF[String(o.get("role"))] !== want) throw new HttpsError("not-found", `No ${want === "SELLER" ? "seller" : "agent"} account uses that number.`);
  if (o.id === uid) throw new HttpsError("invalid-argument", "You can't make an agreement with yourself.");
  const terms = { type: d.type, pct: d.type === "PERCENT" ? Number(d.pct) : 0, fixedMinor: d.type === "FIXED" ? Math.round(Number(d.fixedMinor)) : 0 };
  const bad = validateTerms(terms);
  if (bad) throw new HttpsError("invalid-argument", bad);
  const agentUid = role === "AGENT" ? uid : o.id, sellerUid = role === "SELLER" ? uid : o.id;
  const open = await AGREEMENTS().where("agentUid", "==", agentUid).where("sellerUid", "==", sellerUid).where("status", "in", ["PROPOSED", "ACTIVE"]).get();
  if (!open.empty) throw new HttpsError("already-exists", "There's already an open or active agreement between you. End it before proposing new terms.");
  const startAtMs = Number.isFinite(d.startAtMs) ? Math.max(Date.now(), Number(d.startAtMs)) : Date.now();
  const endAtMs = Number.isFinite(d.endAtMs) ? Number(d.endAtMs) : null;
  if (endAtMs != null && endAtMs <= startAtMs) throw new HttpsError("invalid-argument", "The end date must be after the start date.");
  const me = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const ref = AGREEMENTS().doc();
  await ref.set({ agentUid, sellerUid, status: "PROPOSED", proposedBy: uid, proposedByRole: role, ...terms,
    categories: ((d.categories ?? []) as unknown[]).map(String).slice(0, 20), reverseOnRefund: d.reverseOnRefund !== false,
    startAtMs, endAtMs, version: 1, currency: String((role === "SELLER" ? me : o.data()).currency ?? "ZMW"),
    agentName: role === "AGENT" ? me.fullName ?? "" : o.get("fullName") ?? "", sellerName: role === "SELLER" ? me.storeName ?? me.fullName ?? "" : o.get("storeName") ?? o.get("fullName") ?? "",
    notes: typeof d.notes === "string" ? d.notes.slice(0, 500) : null,
    history: [{ at: Date.now(), by: uid, event: "PROPOSED" }], createdAt: FieldValue.serverTimestamp() });
  const rate = terms.type === "PERCENT" ? `${terms.pct}%` : fmt(terms.fixedMinor);
  await notify(o.id, "Agency agreement proposed", `${role === "AGENT" ? "An agent" : "A seller"} proposed an agency agreement: ${rate} commission per successful sale. Review it in Agency.`, "AGENCY", "selo://agency");
  return { agreementId: ref.id };
});

export const agency_agreementRespond = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const id = str(req.data?.agreementId, "agreement", 80);
  const accept = req.data?.accept === true;
  const a = await db.runTransaction(async (tx) => {
    const s = await tx.get(AGREEMENTS().doc(id)); const a = s.data();
    if (!a || (a.agentUid !== uid && a.sellerUid !== uid)) throw new HttpsError("not-found", "Agreement not found.");
    if (a.status !== "PROPOSED") throw new HttpsError("failed-precondition", "This agreement isn't waiting for an answer.");
    if (a.proposedBy === uid) throw new HttpsError("permission-denied", "The other party has to accept it.");
    tx.update(s.ref, { status: accept ? "ACTIVE" : "DECLINED", respondedAt: FieldValue.serverTimestamp(), [accept ? "acceptedBy" : "declinedBy"]: uid,
      history: FieldValue.arrayUnion({ at: Date.now(), by: uid, event: accept ? "ACCEPTED" : "DECLINED" }) });
    return a;
  });
  await notify(a.proposedBy, accept ? "Agency agreement accepted" : "Agency agreement declined", accept ? "Your agency agreement is now active." : "Your proposed agency agreement was declined.", "AGENCY", "selo://agency");
  return { status: accept ? "ACTIVE" : "DECLINED" };
});

export const agency_agreementTerminate = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const id = str(req.data?.agreementId, "agreement", 80);
  const reason = str(req.data?.reason, "reason", 300);
  const a = await db.runTransaction(async (tx) => {
    const s = await tx.get(AGREEMENTS().doc(id)); const a = s.data();
    if (!a || (a.agentUid !== uid && a.sellerUid !== uid)) throw new HttpsError("not-found", "Agreement not found.");
    if (!["ACTIVE", "PROPOSED"].includes(a.status)) throw new HttpsError("failed-precondition", "This agreement has already ended.");
    tx.update(s.ref, { status: a.status === "PROPOSED" ? "WITHDRAWN" : "TERMINATED", endAtMs: Date.now(), terminatedBy: uid, terminationReason: reason,
      history: FieldValue.arrayUnion({ at: Date.now(), by: uid, event: "TERMINATED", reason }) });
    return a;
  });
  await notify(a.agentUid === uid ? a.sellerUid : a.agentUid, "Agency agreement ended", `The agency agreement was ended: ${reason}. Sales already made keep the terms they were made under.`, "AGENCY", "selo://agency");
  return { ok: true };
});

export const agency_agreements = onCall(async (req) => {
  const { uid, role } = requireUser(req, "SELLER", "AGENT");
  const q = await AGREEMENTS().where(role === "AGENT" ? "agentUid" : "sellerUid", "==", uid).get();
  return { agreements: q.docs.map((d) => { const a = d.data(); return {
    id: d.id, status: a.status, type: a.type ?? null, pct: a.pct ?? null, fixedMinor: a.fixedMinor ?? null, currency: a.currency ?? "ZMW",
    categories: a.categories ?? [], reverseOnRefund: a.reverseOnRefund !== false, startAtMs: a.startAtMs ?? null, endAtMs: a.endAtMs ?? null,
    counterparty: role === "AGENT" ? a.sellerName ?? "" : a.agentName ?? "", proposedByMe: a.proposedBy === uid, notes: a.notes ?? null,
    termsValid: !validateTerms(a) }; }).sort((x, y) => (y.startAtMs ?? 0) - (x.startAtMs ?? 0)) };
});

/* ================================================================== postings */

function post(tx: Transaction, commissionId: string, o: FirebaseFirestore.DocumentData, ps: Posting[], extra: Record<string, unknown> = {}, suffix = "") {
  for (const p of ps) {
    if (!Number.isInteger(p.amountMinor) || p.amountMinor < 0) throw new Error(`bad agency posting ${p.step} ${p.amountMinor}`);
    tx.set(LEDGER().doc(`${commissionId}_${p.step}${suffix}`), { commissionId, orderId: o.orderId ?? commissionId, sellerUid: o.sellerUid, agentUid: o.agentUid,
      countryCode: o.countryCode ?? "ZM", currency: o.currency ?? "ZMW", ...p, ...extra, at: FieldValue.serverTimestamp(), atMs: Date.now() });
  }
}

function baseCommission(orderId: string, o: FirebaseFirestore.DocumentData) {
  const ag = o.agency as AgencyStamp;
  return { orderId, commissionId: orderId, purchaseTransactionId: orderId, agentUid: ag.agentUid, sellerUid: o.sellerUid, agreementId: ag.agreementId,
    agreementVersion: ag.version, listingIds: ag.listingIds, items: (o.items ?? []).filter((i: { listingId: string }) => ag.listingIds.includes(i.listingId))
      .map((i: { title: string; qty: number }) => `${i.qty} × ${i.title}`).join(", ").slice(0, 200),
    sellerName: o.sellerName ?? "", buyerRef: buyerRef(o.buyerUid), countryCode: o.countryCode ?? ag.countryCode, currency: o.currency ?? ag.currency,
    category: ag.category, sellerCategory: ag.sellerCategory, grossPurchaseMinor: o.goodsNgwee ?? 0, commissionableMinor: ag.commissionableMinor,
    rateType: ag.terms?.type ?? null, ratePct: ag.terms?.type === "PERCENT" ? ag.terms.pct : null, rateFixedMinor: ag.terms?.type === "FIXED" ? ag.terms.fixedMinor : null,
    grossMinor: ag.grossMinor, reverseOnRefund: ag.terms?.reverseOnRefund ?? true, verified: ag.verified, unverifiedReason: ag.reason };
}

/**
 * Called by creditSellerInTx in the same transaction that credits the seller (no reads: the terms are on the order).
 * Returns the amount set aside so the caller credits the seller's balance net of it.
 */
export function reserveInTx(tx: Transaction, orderId: string, o: FirebaseFirestore.DocumentData, creditedMinor: number): number {
  const ag = o.agency as AgencyStamp | undefined;
  if (!ag) return 0;
  if (ag.agentUid === o.sellerUid) throw new Error("agency: agent and seller are the same account");
  if (!ag.verified || ag.grossMinor <= 0) return 0;
  const reserve = Math.max(0, Math.min(ag.grossMinor, Math.round(creditedMinor)));
  if (reserve === 0) return 0;
  const doc = { ...o, orderId, agentUid: ag.agentUid };
  post(tx, orderId, doc, reservePostings(o.sellerUid, reserve));
  tx.set(db.collection(`ledgers/${o.sellerUid}/entries`).doc(`agc_${orderId}`), { type: "agent_commission_reserved", kind: "order", orderId, agentUid: ag.agentUid,
    agreementId: ag.agreementId, gross: 0, platformFee: 0, net: -reserve, item: `Agent commission set aside (${ag.terms?.type === "PERCENT" ? `${ag.terms.pct}%` : "fixed"})`,
    note: "Owed to your agent under your agency agreement. Returned to you if the sale is cancelled.", at: FieldValue.serverTimestamp() });
  tx.set(cRef(orderId), { ...baseCommission(orderId, o), reservedMinor: reserve, reservedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return reserve;
}

/* ================================================================== evaluate (the commission state machine) */

const SUCCESS = new Set(["DELIVERED", "COMPLETED"]);
const UNDONE = new Set(["REFUNDED", "CANCELLED"]);

async function feeConfigsInTx(tx: Transaction): Promise<FeeConfig[]> {
  const s = await tx.get(FEES().where("enabled", "==", true));
  return s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FeeConfig, "id">) }));
}

function moveTo(cur: CommissionStatus, to: CommissionStatus, path: CommissionStatus[] = [to]) {
  let s = cur; const hist: { status: CommissionStatus; atMs: number }[] = [];
  for (const n of path) { if (!canMoveCommission(s, n)) throw new Error(`agency: ${s} → ${n} not allowed`); s = n; hist.push({ status: n, atMs: Date.now() }); }
  return hist;
}

export type EvalResult = "none" | "pending" | "credited" | "payable" | "cancelled" | "reversed" | "disputed" | "unchanged";

/** Brings one order's commission in line with the order. Idempotent: running it any number of times posts once. */
export async function evaluate(orderId: string, nowMs = Date.now()): Promise<EvalResult> {
  const cfg = await loadConfig();
  const r = await db.runTransaction(async (tx): Promise<{ res: EvalResult; o?: FirebaseFirestore.DocumentData; c?: Record<string, any> }> => {
    const oSnap = await tx.get(db.doc(`orders/${orderId}`));
    const o = oSnap.data();
    if (!o?.agency) return { res: "none" };
    const cSnap = await tx.get(cRef(orderId));
    const fees = await feeConfigsInTx(tx);
    const sellerStats = await tx.get(db.doc(`sellerStats/${o.sellerUid}`));
    const c: Record<string, any> = cSnap.exists ? cSnap.data()! : {};
    const ag = o.agency as AgencyStamp;
    if (ag.agentUid === o.sellerUid) throw new Error("agency: agent and seller are the same account");
    const doc = { ...o, orderId, agentUid: ag.agentUid };
    let status = (c.status ?? null) as CommissionStatus | null;
    const pre: { status: CommissionStatus; atMs: number }[] = [];
    const set = (fields: Record<string, unknown>, hist: { status: CommissionStatus; atMs: number }[] = []) => {
      const h = [...pre.splice(0), ...hist];
      tx.set(cRef(orderId), { ...baseCommission(orderId, o), ...fields, ...(h.length ? { statusHistory: FieldValue.arrayUnion(...h) } : {}),
        ...(c.createdAtMs ? {} : { createdAt: FieldValue.serverTimestamp(), createdAtMs: nowMs }), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    };
    const isNew = status == null;
    if (status == null) {
      // First sight of this purchase: the agent's transaction record (PENDING, or CANCELLED when no agreement covers it).
      if (!ag.verified) { set({ status: "CANCELLED", reservedMinor: c.reservedMinor ?? 0, feeMinor: 0, netMinor: 0 }, [{ status: "CANCELLED", atMs: nowMs }]); return { res: "cancelled", o, c }; }
      status = "PENDING"; pre.push({ status: "PENDING", atMs: nowMs });
    }
    const pendingOnly = (): { res: EvalResult; o?: FirebaseFirestore.DocumentData; c?: Record<string, any> } => {
      if (!isNew) return { res: "unchanged" };
      set({ status: "PENDING", reservedMinor: c.reservedMinor ?? 0, feeMinor: 0, netMinor: 0 });
      return { res: "pending", o, c: { ...c, status: "PENDING", isNew: true } };
    };
    if (FINAL.includes(status)) return { res: "unchanged" };
    const earned = c.creditedAtMs != null;
    const reserved = Number(c.reservedMinor ?? 0);

    if (UNDONE.has(o.state)) {
      if (!earned) {
        post(tx, orderId, doc, releasePostings(o.sellerUid, reserved));
        if (reserved > 0) {
          tx.set(db.doc(`sellerStats/${o.sellerUid}`), { earningsNgwee: FieldValue.increment(reserved) }, { merge: true });
          tx.set(db.collection(`ledgers/${o.sellerUid}/entries`).doc(`agc_rel_${orderId}`), { type: "agent_commission_released", kind: "order", orderId, agentUid: ag.agentUid,
            gross: 0, platformFee: 0, net: reserved, item: "Agent commission returned", note: `Sale ${o.state === "REFUNDED" ? "refunded" : "cancelled"}: no commission is owed.`, at: FieldValue.serverTimestamp() });
        }
        set({ status: "CANCELLED", cancelledReason: `Sale ${o.state.toLowerCase()}`, feeMinor: 0, netMinor: 0 }, [{ status: "CANCELLED", atMs: nowMs }]);
        return { res: "cancelled", o, c };
      }
      if (c.reverseOnRefund === false) { set({ refundNote: "Sale refunded; the agreement keeps the commission (no reversal)." }); return { res: "unchanged" }; }
      const agentUid = ag.agentUid;
      const amounts = { grossMinor: Number(c.grossMinor), feeMinor: Number(c.feeMinor), netMinor: Number(c.netMinor) };
      post(tx, orderId, doc, reversalPostings(o.sellerUid, agentUid, amounts));
      tx.set(db.doc(`sellerStats/${agentUid}`), { earningsNgwee: FieldValue.increment(-amounts.netMinor), commissionReversedNgwee: FieldValue.increment(amounts.netMinor) }, { merge: true });
      tx.set(db.collection(`ledgers/${agentUid}/entries`).doc(`agc_rev_${orderId}`), { type: "commission_reversal", kind: "order", orderId, sellerUid: o.sellerUid,
        gross: -amounts.grossMinor, platformFee: -amounts.feeMinor, net: -amounts.netMinor, item: "Commission reversed", note: `Sale refunded (${orderId})`, at: FieldValue.serverTimestamp() });
      tx.set(db.doc(`sellerStats/${o.sellerUid}`), { earningsNgwee: FieldValue.increment(amounts.grossMinor) }, { merge: true });
      tx.set(db.collection(`ledgers/${o.sellerUid}/entries`).doc(`agc_rel_${orderId}`), { type: "agent_commission_released", kind: "order", orderId, agentUid: agentUid,
        gross: 0, platformFee: 0, net: amounts.grossMinor, item: "Agent commission returned", note: "Sale refunded: the commission was reversed.", at: FieldValue.serverTimestamp() });
      if (amounts.feeMinor > 0) tx.set(db.doc(`platformRevenue/rev_agency_fee_rev_${orderId}`), { source: "agency_commission_fee", kind: "order", orderId, countryCode: o.countryCode ?? "ZM",
        currency: o.currency ?? "ZMW", amountNgwee: -amounts.feeMinor, reverses: `rev_agency_fee_${orderId}`, breakdown: { agency_commission_fee: -amounts.feeMinor }, at: FieldValue.serverTimestamp() });
      set({ status: "REVERSED", reversedAtMs: nowMs, reversedReason: "Sale refunded" }, moveTo(status === "DISPUTED" ? "DISPUTED" : status, "REVERSED"));
      return { res: "reversed", o, c };
    }

    if (o.state === "DISPUTED") {
      if (status === "DISPUTED") return pendingOnly();
      set({ status: "DISPUTED", statusBeforeDispute: status }, moveTo(status, "DISPUTED"));
      return { res: "disputed", o, c };
    }

    if (!(SUCCESS.has(o.state) && o.sellerPayoutStatus === "CREDITED")) return pendingOnly();
    if (earned) {
      // A dispute that ended in the sale standing: back to where the commission was.
      if (status === "DISPUTED") { const back = (c.statusBeforeDispute ?? "CREDITED") as CommissionStatus; set({ status: back, statusBeforeDispute: null }, moveTo("DISPUTED", back)); return { res: "credited", o, c }; }
      return pendingOnly();
    }
    // Successful sale. Fee is fixed now (or already fixed when it went PAYABLE) and never re-read afterwards.
    const fee: FeeSnapshot = c.feeSnapshot ?? resolveFee(fees, { countryCode: o.countryCode ?? "ZM", category: c.category ?? null, sellerCategory: c.sellerCategory ?? null, atMs: nowMs },
      Number(cfg.agentPlatformCutPct ?? 0));
    const split = platformFee(Number(c.grossMinor ?? ag.grossMinor), fee);
    let topUp = 0;
    if (reserved < split.grossMinor) {
      const shortfall = split.grossMinor - reserved;
      const bal = Number(sellerStats.get("earningsNgwee") ?? 0);
      if (bal < shortfall) {
        if (status === "PAYABLE") return pendingOnly();
        const steps: CommissionStatus[] = ["ELIGIBLE", "APPROVED", "PAYABLE"];
        const path = status === "DISPUTED" ? steps : steps.slice((["PENDING", "ELIGIBLE", "APPROVED"] as CommissionStatus[]).indexOf(status));
        set({ status: "PAYABLE", feeSnapshot: fee, feeMinor: split.feeMinor, netMinor: split.netMinor, awaitingSellerFundsMinor: shortfall }, moveTo(status, "PAYABLE", path));
        return { res: "payable", o, c };
      }
      topUp = shortfall;
      post(tx, orderId, doc, reservePostings(o.sellerUid, topUp), { note: "commission collected from the seller's ledger balance" }, "_TOPUP");
      tx.set(db.doc(`sellerStats/${o.sellerUid}`), { earningsNgwee: FieldValue.increment(-topUp) }, { merge: true });
      tx.set(db.collection(`ledgers/${o.sellerUid}/entries`).doc(`agc_top_${orderId}`), { type: "agent_commission_reserved", kind: "order", orderId, agentUid: ag.agentUid,
        gross: 0, platformFee: 0, net: -topUp, item: "Agent commission collected", note: "Owed to your agent under your agency agreement.", at: FieldValue.serverTimestamp() });
    }
    post(tx, orderId, doc, earnPostings(o.sellerUid, ag.agentUid, split), { feeConfigId: fee.configId });
    tx.set(db.doc(`sellerStats/${ag.agentUid}`), { earningsNgwee: FieldValue.increment(split.netMinor), commissionNetNgwee: FieldValue.increment(split.netMinor),
      monthNgwee: FieldValue.increment(split.netMinor), lastCreditAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.collection(`ledgers/${ag.agentUid}/entries`).doc(`agc_${orderId}`), { type: "commission_credit", kind: "order", orderId, sellerUid: o.sellerUid,
      agreementId: ag.agreementId, gross: split.grossMinor, platformFee: split.feeMinor, net: split.netMinor, item: c.items ?? "",
      note: `Commission on ${orderId} · SeloNaChipa fee ${fee.type === "PERCENT" ? `${fee.pct}%` : fmt(fee.fixedMinor, o.currency)}`, at: FieldValue.serverTimestamp() });
    if (split.feeMinor > 0) tx.set(db.doc(`platformRevenue/rev_agency_fee_${orderId}`), { source: "agency_commission_fee", kind: "order", orderId, countryCode: o.countryCode ?? "ZM",
      currency: o.currency ?? "ZMW", amountNgwee: split.feeMinor, feeConfigId: fee.configId, breakdown: { agency_commission_fee: split.feeMinor }, at: FieldValue.serverTimestamp() });
    const from: CommissionStatus = status;
    const path: CommissionStatus[] = from === "DISPUTED" ? ["ELIGIBLE", "APPROVED", "PAYABLE", "CREDITED"]
      : (["ELIGIBLE", "APPROVED", "PAYABLE", "CREDITED"] as CommissionStatus[]).slice((["PENDING", "ELIGIBLE", "APPROVED", "PAYABLE"] as CommissionStatus[]).indexOf(from));
    set({ status: "CREDITED", feeSnapshot: fee, feeConfigId: fee.configId, feePct: fee.type === "PERCENT" ? fee.pct : null, feeFixedMinor: fee.type === "FIXED" ? fee.fixedMinor : null,
      grossMinor: split.grossMinor, feeMinor: split.feeMinor, netMinor: split.netMinor, reservedMinor: reserved + topUp, awaitingSellerFundsMinor: 0,
      earnedAtMs: nowMs, creditedAtMs: nowMs, completionRef: `${orderId}:${o.state}` }, moveTo(from, "CREDITED", path));
    return { res: "credited", o, c: { ...c, ...split, currency: o.currency } };
  });
  const { res, o, c } = r;
  if (o && c) {
    const cur = String(o.currency ?? "ZMW");
    if (res === "pending" && c.isNew) await notify(o.agency.agentUid, "New sale on your listing", `${o.sellerName ?? "A seller"} received an order (${orderId}). Your commission is pending until the sale completes.`, "AGENCY_SALE", "selo://agency/sales");
    if (res === "credited" && c.netMinor != null) {
      await notify(o.agency.agentUid, "Commission credited", `${fmt(c.netMinor, cur)} net commission on ${orderId} is in your commission ledger (gross ${fmt(c.grossMinor, cur)}, SeloNaChipa fee ${fmt(c.feeMinor, cur)}).`, "AGENCY_COMMISSION", "selo://agency/sales");
      await notify(o.sellerUid, "Agent commission paid", `${fmt(c.grossMinor, cur)} agent commission on ${orderId} was paid from the amount set aside for it.`, "AGENCY_COMMISSION");
    }
    if (res === "reversed") {
      await notify(o.agency.agentUid, "Commission reversed", `The sale ${orderId} was refunded, so its commission was reversed.`, "AGENCY_COMMISSION", "selo://agency/sales");
      await notify(o.sellerUid, "Agent commission returned", `The sale ${orderId} was refunded; the agent commission came back to your Selo Ledger.`, "AGENCY_COMMISSION");
    }
    if (res === "cancelled" && Number(c.reservedMinor ?? 0) > 0) await notify(o.sellerUid, "Agent commission returned", `The sale ${orderId} didn't complete; the amount set aside for your agent is back in your Selo Ledger.`, "AGENCY_COMMISSION");
    if (res === "payable") await notify(o.sellerUid, "Agent commission due", `Your agent's commission on ${orderId} will be taken from your next sale proceeds.`, "AGENCY_COMMISSION");
  }
  return res;
}

/** Any write to an order with an agency stamp re-evaluates its commission (the sweep below catches anything missed). */
export const agency_onOrderWrite = onDocumentWritten({ document: "orders/{orderId}", database: DB_ID }, async (e) => {
  const after = e.data?.after?.data();
  if (!after?.agency) return;
  const before = e.data?.before?.data();
  if (before && before.state === after.state && before.sellerPayoutStatus === after.sellerPayoutStatus) return;
  await evaluate(e.params.orderId).catch((err) => logger.error("agency evaluate failed", e.params.orderId, String(err)));
});

/** Re-checks every commission that can still move (missed triggers, commissions waiting for seller funds). */
export async function sweep(limit = 300) {
  const open = await COMMISSIONS().where("status", "in", ["PENDING", "ELIGIBLE", "APPROVED", "PAYABLE", "DISPUTED", "CREDITED"]).limit(limit).get();
  let n = 0;
  for (const d of open.docs) { const r = await evaluate(d.id).catch(() => "unchanged"); if (r !== "unchanged" && r !== "none") n++; }
  return { checked: open.size, changed: n };
}

/* ================================================================== withdrawals: follow the real payout */

export async function syncWithdrawal(id: string, before: FirebaseFirestore.DocumentData | undefined, after: FirebaseFirestore.DocumentData | undefined) {
  if (!after || String(after.role ?? "").toUpperCase() !== "AGENT" || before?.status === after.status) return 0;
  const to = statusForWithdrawal(String(after.status));
  if (!to) return 0;
  const uid = String(after.user_id);
  let q: FirebaseFirestore.QuerySnapshot;
  if (to === "WITHDRAWAL_REQUESTED") {
    // The withdrawal took the whole balance at lock time: every commission credited by then is inside it.
    const lockedAtMs = (after.updated_at as Timestamp | undefined)?.toMillis?.() ?? Date.now();
    q = await COMMISSIONS().where("agentUid", "==", uid).where("status", "in", ["CREDITED", "FAILED"]).get();
    const ids = q.docs.filter((d) => (d.get("creditedAtMs") ?? 0) <= lockedAtMs).map((d) => d.id);
    for (const cid of ids) await db.runTransaction(async (tx) => {
      const c = (await tx.get(cRef(cid))).data()!;
      if (!["CREDITED", "FAILED"].includes(c.status)) return;
      tx.update(cRef(cid), { status: to, withdrawalId: id, payoutRef: after.reference_id ?? null, statusHistory: FieldValue.arrayUnion(...moveTo(c.status, to)), updatedAt: FieldValue.serverTimestamp() });
    });
    return ids.length;
  }
  q = await COMMISSIONS().where("withdrawalId", "==", id).get();
  let n = 0;
  for (const d of q.docs) await db.runTransaction(async (tx) => {
    const c = (await tx.get(d.ref)).data()!;
    if (c.status === to || !canMoveCommission(c.status, to)) return;
    const fields: Record<string, unknown> = { status: to, statusHistory: FieldValue.arrayUnion(...moveTo(c.status, to)), updatedAt: FieldValue.serverTimestamp() };
    if (to === "PAID") {
      post(tx, d.id, { ...c, orderId: c.orderId }, payoutPostings(c.agentUid, Number(c.netMinor)), { withdrawalId: id, payoutRef: after.reference_id ?? null }, `_${id}`);
      Object.assign(fields, { paidAtMs: Date.now(), paidOutMinor: Number(c.netMinor), settlementRef: after.reference_id ?? null });
    }
    // Failed payout: the withdrawal machine restored the balance; the commission is still in the agent's ledger.
    if (to === "FAILED") Object.assign(fields, { withdrawalId: null, lastWithdrawalId: id, payoutFailure: after.error_message ?? null });
    tx.update(d.ref, fields); n++;
  });
  return n;
}

export const agency_onWithdrawalWrite = onDocumentWritten({ document: "withdrawal_requests/{id}", database: DB_ID }, async (e) => {
  await syncWithdrawal(e.params.id, e.data?.before?.data(), e.data?.after?.data()).catch((err) => logger.error("agency withdrawal sync failed", e.params.id, String(err)));
});

/* ================================================================== agent and seller views */

const view = (c: FirebaseFirestore.DocumentData) => ({
  transactionRef: c.orderId, commissionId: c.commissionId ?? c.orderId, sellerName: c.sellerName ?? "", product: c.items ?? "", listingRefs: c.listingIds ?? [],
  buyerRef: c.buyerRef ?? null, purchaseMinor: c.grossPurchaseMinor ?? 0, commissionableMinor: c.commissionableMinor ?? 0, currency: c.currency ?? "ZMW",
  dateMs: c.createdAtMs ?? null, status: c.status, statusLabel: STATUS_LABEL[c.status as CommissionStatus] ?? c.status, agreementRef: c.agreementId ?? null,
  rate: c.rateType === "PERCENT" ? `${c.ratePct}%` : c.rateType === "FIXED" ? `${c.currency ?? "ZMW"} ${(Number(c.rateFixedMinor) / 100).toFixed(2)} fixed` : "—",
  grossCommissionMinor: c.verified ? c.grossMinor ?? 0 : 0, platformFeeMinor: c.feeMinor ?? 0, netCommissionMinor: c.netMinor ?? 0,
  platformFeeRate: c.feeSnapshot ? (c.feeSnapshot.type === "PERCENT" ? `${c.feeSnapshot.pct}%` : "fixed") : null,
  settlementRef: c.settlementRef ?? c.payoutRef ?? null, note: c.unverifiedReason ?? c.cancelledReason ?? c.reversedReason ?? c.refundNote ?? null,
});

const sum = (xs: FirebaseFirestore.DocumentData[], f: (c: FirebaseFirestore.DocumentData) => number) => xs.reduce((a, c) => a + f(c), 0);

/** Agent Dashboard → My Sales & Transactions. Only the agent's own commission records: never the seller's ledger, balance or other sales. */
export const agency_mySales = onCall(async (req) => {
  const { uid } = requireUser(req, "AGENT");
  const q = await COMMISSIONS().where("agentUid", "==", uid).orderBy("createdAtMs", "desc").limit(Math.min(200, Number(req.data?.limit) || 100)).get();
  const cs = q.docs.map((d) => d.data());
  const earned = cs.filter((c) => EARNED.includes(c.status) || (c.status === "DISPUTED" && c.creditedAtMs));
  return {
    totals: { sales: cs.length, pendingGrossMinor: sum(cs.filter((c) => ["PENDING", "ELIGIBLE", "APPROVED", "PAYABLE"].includes(c.status)), (c) => c.grossMinor ?? 0),
      earnedGrossMinor: sum(earned, (c) => c.grossMinor ?? 0), platformFeeMinor: sum(earned, (c) => c.feeMinor ?? 0), netEarnedMinor: sum(earned, (c) => c.netMinor ?? 0),
      paidOutMinor: sum(cs.filter((c) => c.status === "PAID"), (c) => c.netMinor ?? 0), reversedMinor: sum(cs.filter((c) => c.status === "REVERSED"), (c) => c.netMinor ?? 0) },
    sales: cs.map(view),
  };
});

/** Seller: every agent-attributed sale with its proceeds, settlement and the commission it owed — to reconcile independently. */
export const agency_sellerSales = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const q = await COMMISSIONS().where("sellerUid", "==", uid).orderBy("createdAtMs", "desc").limit(200).get();
  const rows = [];
  for (const d of q.docs) {
    const c = d.data(); const o = (await db.doc(`orders/${c.orderId}`).get()).data() ?? {};
    rows.push({ ...view(c), agentName: (await db.doc(`users/${c.agentUid}`).get()).get("fullName") ?? "", agentId: c.agentUid,
      deliveryMinor: o.deliveryNgwee ?? 0, buyerFeesMinor: (o.serviceFeeNgwee ?? 0) + (o.processingFeeNgwee ?? 0), taxesMinor: o.taxNgwee ?? 0,
      platformTransactionFeeMinor: Math.max(0, (o.goodsNgwee ?? 0) - (o.sellerCreditNgwee ?? o.goodsNgwee ?? 0)), sellerProceedsMinor: o.sellerCreditNgwee ?? null,
      commissionSetAsideMinor: c.reservedMinor ?? 0, escrowStatus: o.escrowStatus ?? null, sellerPayoutStatus: o.sellerPayoutStatus ?? null, orderState: o.state ?? null,
      paymentMethod: "Mobile money", settlementRef: o.sellerPayoutStatus === "CREDITED" ? `sale_${c.orderId}` : null });
  }
  return { sales: rows };
});

/* ================================================================== platform fee configuration */

function cleanConfig(d: Record<string, any>): Omit<FeeConfig, "id"> {
  const n = (v: unknown) => (v == null || v === "" ? null : Math.round(Number(v)));
  return { enabled: d.enabled !== false, countryCode: d.countryCode ? String(d.countryCode).toUpperCase().slice(0, 2) : null,
    category: d.category ? String(d.category).slice(0, 60) : null, sellerCategory: d.sellerCategory ? String(d.sellerCategory).slice(0, 40) : null,
    type: d.type === "FIXED" ? "FIXED" : "PERCENT", pct: d.type === "FIXED" ? 0 : Number(d.pct), fixedMinor: d.type === "FIXED" ? Math.round(Number(d.fixedMinor)) : 0,
    minMinor: n(d.minMinor), maxMinor: n(d.maxMinor), effectiveFromMs: Number(d.effectiveFromMs ?? Date.now()), expiresAtMs: d.expiresAtMs == null || d.expiresAtMs === "" ? null : Number(d.expiresAtMs) };
}

async function saveConfig(d: Record<string, any>, actor: { uid: string; email?: string; role?: string; partnerOrgId?: string }, ipAddr?: string) {
  const reason = str(d.reason, "reason for the change", 300);
  const next = cleanConfig(d);
  const bad = validateFeeConfig(next);
  if (bad) throw new HttpsError("invalid-argument", bad);
  const ref = d.id ? FEES().doc(str(d.id, "config", 80)) : FEES().doc();
  const prev = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref); const prev = s.exists ? s.data()! : null;
    if (actor.partnerOrgId && prev && prev.partnerOrgId !== actor.partnerOrgId) throw new HttpsError("permission-denied", "You can only change your own territory's settings.");
    tx.set(ref, { ...next, updatedAtMs: Date.now(), updatedBy: actor.uid, ...(actor.partnerOrgId ? { partnerOrgId: actor.partnerOrgId } : {}), ...(s.exists ? {} : { createdAtMs: Date.now() }) });
    tx.set(FEE_HISTORY().doc(), { configId: ref.id, previous: prev, next, adminId: actor.uid, adminEmail: actor.email ?? null, adminRole: actor.role ?? null,
      partnerOrgId: actor.partnerOrgId ?? null, reason, effectiveFromMs: next.effectiveFromMs, countryCode: next.countryCode, category: next.category,
      sellerCategory: next.sellerCategory, atMs: Date.now(), at: FieldValue.serverTimestamp() });
    return prev;
  });
  await audit(actor, "agency.fee_config", ref.path, prev, { ...next, reason }, ipAddr);
  return { id: ref.id };
}

export const agency_feeConfigs = onCall(async (req) => {
  requireAdmin(req, "super_admin", "finance");
  const [cs, h, del, cfg] = await Promise.all([FEES().get(), FEE_HISTORY().orderBy("atMs", "desc").limit(100).get(), DELEGATIONS().get(), loadConfig()]);
  return { configs: cs.docs.map((d) => ({ id: d.id, ...d.data() })), history: h.docs.map((d) => ({ id: d.id, ...d.data(), at: undefined })),
    delegations: del.docs.map((d) => ({ orgId: d.id, ...d.data() })), platformDefaultPct: Number(cfg.agentPlatformCutPct ?? 0) };
});

/** Only Super Administrators change the platform fee on agent commissions. Changes never touch commissions already earned. */
export const agency_feeConfigSave = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Administrator can change the platform fee.");
  return saveConfig(req.data ?? {}, a, req.rawRequest?.ip);
});

/** Lets a Territory Partner manage the fee for one country, within a cap. Granted (and withdrawn) by a Super Administrator. */
export const agency_feeDelegationSave = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Administrator can delegate fee settings.");
  const orgId = str(req.data?.orgId, "partner", 80);
  const o = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!o) throw new HttpsError("not-found", "Partner organisation not found.");
  const rec = { countryCode: str(req.data?.countryCode, "country", 2).toUpperCase(), enabled: req.data?.enabled !== false,
    maxPct: req.data?.maxPct == null ? null : Math.max(0, Math.min(100, Number(req.data.maxPct))), grantedBy: a.uid, reason: str(req.data?.reason, "reason", 300), atMs: Date.now() };
  const prev = (await DELEGATIONS().doc(orgId).get()).data() ?? null;
  await DELEGATIONS().doc(orgId).set(rec);
  await audit(a, "agency.fee_delegation", `agencyFeeDelegations/${orgId}`, prev, rec, req.rawRequest?.ip);
  return { ok: true };
});

export const agency_partnerFeeConfigSave = onCall(async (req) => {
  const { requirePartnerMember } = await import("../franchise/partners");
  const m = await requirePartnerMember(req, req.data?.orgId, "edit_profile");
  if (m.role !== "owner") throw new HttpsError("permission-denied", "Only the partner organisation's owner can change fee settings.");
  const del = (await DELEGATIONS().doc(m.orgId).get()).data();
  if (!del?.enabled) throw new HttpsError("permission-denied", "The Global Franchise Control Centre hasn't authorised your organisation to manage agency fees.");
  const d = { ...(req.data ?? {}), countryCode: del.countryCode };
  if (d.type !== "PERCENT") throw new HttpsError("invalid-argument", "Territory Partners can set a percentage fee only.");
  if (del.maxPct != null && Number(d.pct) > del.maxPct) throw new HttpsError("invalid-argument", `The fee can't be above ${del.maxPct}% for your territory.`);
  return saveConfig(d, { uid: m.uid, role: "territory_partner", partnerOrgId: m.orgId }, req.rawRequest?.ip);
});

/* ================================================================== reconciliation */

async function reconRow(c: FirebaseFirestore.DocumentData): Promise<ReconRow & { territoryId: string | null }> {
  const id = c.orderId as string;
  const [posts, esc, rev, revRev, agentL, sellerL, ev] = await Promise.all([
    LEDGER().where("commissionId", "==", id).get(),
    db.collection("escrow_ledger").where("orderId", "==", id).get(),
    db.doc(`platformRevenue/rev_agency_fee_${id}`).get(), db.doc(`platformRevenue/rev_agency_fee_rev_${id}`).get(),
    db.collection(`ledgers/${c.agentUid}/entries`).where("orderId", "==", id).get(),
    db.collection(`ledgers/${c.sellerUid}/entries`).where("orderId", "==", id).get(),
    db.doc(`franchiseRevenueEvents/rev_agency_fee_${id}`).get()]);
  return {
    commissionId: id, orderId: id, sellerUid: c.sellerUid, agentUid: c.agentUid, status: c.status, grossMinor: c.verified ? c.grossMinor ?? 0 : 0,
    feeMinor: c.feeMinor ?? 0, netMinor: c.netMinor ?? 0, reservedMinor: c.reservedMinor ?? 0,
    postings: posts.docs.map((d) => ({ entryId: d.id, step: d.get("step"), debit: d.get("debit"), credit: d.get("credit"), amountMinor: d.get("amountMinor") })),
    proceeds: esc.docs.filter((d) => d.get("type") === "RELEASED" && ["seller", "rider"].includes(d.get("party")) || d.get("partyUid") === c.agentUid)
      .map((d) => ({ partyUid: d.get("partyUid") ?? null, leg: d.get("leg"), amountMinor: d.get("amountNgwee") })),
    platformRevenueMinor: (rev.get("amountNgwee") ?? 0) + (revRev.get("amountNgwee") ?? 0),
    agentLedgerMinor: agentL.docs.filter((d) => String(d.get("type")).startsWith("commission_")).reduce((a, d) => a + (d.get("net") ?? 0), 0),
    sellerReserveLedgerMinor: sellerL.docs.filter((d) => String(d.get("type")).startsWith("agent_commission_")).reduce((a, d) => a + (d.get("net") ?? 0), 0),
    paidOutMinor: posts.docs.filter((d) => d.get("step") === "AGENT_PAYOUT").reduce((a, d) => a + (d.get("amountMinor") ?? 0), 0),
    territoryId: (ev.get("territoryId") as string | undefined) ?? null,
  };
}

const GROUPS = ["country", "territory", "seller", "agent", "category", "agreement", "status", "feeConfig", "day"] as const;

/** Agency Financial Reconciliation: buyer → seller, commission → fee + net, net → agent, withdrawals → payouts. */
export const agency_reconciliation = onCall({ timeoutSeconds: 300 }, async (req) => {
  requireAdmin(req, "super_admin", "finance");
  const f = req.data ?? {};
  const fromMs = Number(f.fromMs ?? Date.now() - 30 * 86_400_000), toMs = Number(f.toMs ?? Date.now() + 1);
  const cs = (await COMMISSIONS().where("createdAtMs", ">=", fromMs).where("createdAtMs", "<", toMs).limit(1000).get()).docs.map((d) => d.data())
    .filter((c) => (!f.countryCode || c.countryCode === f.countryCode) && (!f.sellerUid || c.sellerUid === f.sellerUid) && (!f.agentUid || c.agentUid === f.agentUid)
      && (!f.category || c.category === f.category) && (!f.status || c.status === f.status) && (!f.agreementId || c.agreementId === f.agreementId)
      && (!f.feeConfigId || (c.feeConfigId ?? "platform_default") === f.feeConfigId) && (!f.transactionId || c.orderId === f.transactionId)
      && (!f.paidFromMs || (c.paidAtMs ?? 0) >= f.paidFromMs));
  const rows = [];
  for (const c of cs) { const r = await reconRow(c); if (!f.territoryId || r.territoryId === f.territoryId) rows.push({ c, r, issues: reconcile(r) }); }
  // Agent-attributed purchases with an agency stamp but no commission record at all.
  const stamped = await db.collection("orders").where("agency.verified", "==", true).where("createdAt", ">=", Timestamp.fromMillis(fromMs)).where("createdAt", "<", Timestamp.fromMillis(toMs)).limit(1000).get();
  const known = new Set(cs.map((c) => c.orderId));
  const missing = stamped.docs.filter((d) => !known.has(d.id) && !["INITIATED"].includes(d.get("state"))).map((d) => ({ commissionId: null, orderId: d.id, issue: "missing_commission", detail: `order ${d.get("state")} has no commission record` }));
  const by = GROUPS.includes(f.groupBy) ? f.groupBy as (typeof GROUPS)[number] : "status";
  const key = (x: { c: FirebaseFirestore.DocumentData; r: { territoryId: string | null } }) => ({ country: x.c.countryCode, territory: x.r.territoryId ?? "—", seller: x.c.sellerName || x.c.sellerUid,
    agent: x.c.agentUid, category: x.c.category ?? "—", agreement: x.c.agreementId ?? "—", status: x.c.status, feeConfig: x.c.feeConfigId ?? (x.c.feeSnapshot ? "platform_default" : "—"),
    day: new Date(x.c.createdAtMs ?? 0).toISOString().slice(0, 10) })[by];
  const groups = new Map<string, Record<string, number>>();
  for (const x of rows) {
    const g = groups.get(key(x)) ?? { count: 0, purchaseMinor: 0, sellerProceedsMinor: 0, grossCommissionMinor: 0, platformFeeMinor: 0, netCommissionMinor: 0, paidOutMinor: 0, issues: 0 };
    const earned = EARNED.includes(x.c.status) || (x.c.status === "DISPUTED" && x.c.creditedAtMs);
    g.count++; g.purchaseMinor += x.c.grossPurchaseMinor ?? 0;
    g.sellerProceedsMinor += x.r.proceeds.filter((p) => p.leg === "seller_proceeds").reduce((a, p) => a + p.amountMinor, 0);
    if (earned) { g.grossCommissionMinor += x.c.grossMinor ?? 0; g.platformFeeMinor += x.c.feeMinor ?? 0; g.netCommissionMinor += x.c.netMinor ?? 0; }
    g.paidOutMinor += x.r.paidOutMinor; g.issues += x.issues.length;
    groups.set(key(x), g);
  }
  return {
    groupBy: by, groups: [...groups.entries()].map(([k, v]) => ({ key: k, ...v })),
    rows: rows.slice(0, 300).map((x) => ({ ...view(x.c), sellerUid: x.c.sellerUid, agentUid: x.c.agentUid, territoryId: x.r.territoryId, feeConfigId: x.c.feeConfigId ?? null,
      sellerProceedsMinor: x.r.proceeds.filter((p) => p.leg === "seller_proceeds").reduce((a, p) => a + p.amountMinor, 0), reservedMinor: x.c.reservedMinor ?? 0,
      platformRevenueMinor: x.r.platformRevenueMinor, agentLedgerMinor: x.r.agentLedgerMinor, paidOutMinor: x.r.paidOutMinor, issues: x.issues })),
    issues: [...rows.flatMap((x) => x.issues), ...missing],
    totals: { commissions: rows.length, issues: rows.reduce((a, x) => a + x.issues.length, 0) + missing.length },
  };
});
