/**
 * Restaurant Phase 5 — Sales & Reconciliation Centre (I/O). Reads the authoritative records only:
 *   orders (with their contract snapshot), the escrow ledger (escrow_ledger), and payouts.
 * Exceptions are stored in reconExceptions/{orgId}_{orderId}_{type}; a resolved exception stays resolved (with its
 * note and who resolved it) unless the disagreement comes back with a different amount.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { DB_ID, db, SMS_SECRETS } from "../config";
import { kwachaToNgwee } from "../domain";
import { str } from "../util";
import { moneyText } from "../money";
import { EXCEPTION_LABEL, findExceptions, statement, summarise, toCsv, type ExceptionType, type LedgerRow, type OrderRow, type PayoutRow, type Statement } from "./finance-rules";
import { lusaka } from "./kitchen";
import { isOrgRole, type Membership } from "./model";
import { requireMember } from "./orgs";

const DAY = 86_400_000;
const ms = (t: any): number => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : 0);

function range(from: unknown, to: unknown, maxDays = 92) {
  const end = Number(to) > 0 ? Number(to) : Date.now();
  const start = Number(from) > 0 ? Number(from) : Date.parse(`${lusaka(end).date}T00:00:00+02:00`);
  if (end < start) throw new HttpsError("invalid-argument", "The end date is before the start date.");
  if (end - start > maxDays * DAY) throw new HttpsError("invalid-argument", `Choose a range of at most ${maxDays} days.`);
  return { start, end };
}

const chunks = <T>(xs: T[], n = 30) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

function orderRow(id: string, o: FirebaseFirestore.DocumentData): OrderRow {
  return { id, currency: o.currency ?? "ZMW", state: o.state, kitchenStatus: o.kitchen?.status ?? null, branchId: o.branchId ?? null, branchName: o.branchName ?? null, createdMs: ms(o.createdAt),
    items: (o.items ?? []).map((i: any) => ({ title: i.title, qty: i.qty, unitNgwee: i.unitNgwee ?? 0, lineNgwee: i.lineNgwee ?? (i.unitNgwee ?? 0) * i.qty, modsNgwee: i.modsNgwee ?? 0, mods: i.mods ?? [] })),
    goodsNgwee: o.goodsNgwee ?? 0, savingsNgwee: o.pricing?.savingsNgwee ?? 0, deliveryNgwee: o.deliveryNgwee ?? 0, serviceFeeNgwee: o.serviceFeeNgwee ?? 0,
    processingFeeNgwee: o.processingFeeNgwee ?? 0, totalNgwee: o.totalNgwee ?? 0, paymentStatus: o.paymentStatus, paidRef: o.paidRef ?? null, fulfilment: o.fulfilment ?? "delivery",
    finance: o.finance ?? null, flatPlatformFeeNgwee: kwachaToNgwee(o.feeSnapshot?.flatPlatformFeeKwacha ?? 0) };
}

/** Orders of one organisation in a period, with their ledger entries and payouts (branch staff: their branches). */
export async function load(orgId: string, m: Membership | null, from: number, to: number, branchId?: unknown) {
  const snap = await db.collection("orders").where("orgId", "==", orgId).where("createdAt", ">=", Timestamp.fromMillis(from)).where("createdAt", "<=", Timestamp.fromMillis(to))
    .orderBy("createdAt", "desc").limit(3000).get();
  const b = typeof branchId === "string" && branchId ? branchId : null;
  const docs = snap.docs.filter((d) => (!m || isOrgRole(m.role) || (m.branchIds ?? []).includes(d.get("branchId"))) && (!b || d.get("branchId") === b));
  const ids = docs.map((d) => d.id);
  const ledger = new Map<string, LedgerRow[]>(), payouts = new Map<string, PayoutRow[]>();
  for (const c of chunks(ids)) {
    const [l, p] = await Promise.all([db.collection("escrow_ledger").where("orderId", "in", c).get(), db.collection("payouts").where("orderId", "in", c).get()]);
    for (const e of l.docs) if (e.get("kind") === "order") ledger.set(e.get("orderId"), [...(ledger.get(e.get("orderId")) ?? []), { type: e.get("type"), leg: e.get("leg"), party: e.get("party"), amountNgwee: e.get("amountNgwee") }]);
    for (const e of p.docs) payouts.set(e.get("orderId"), [...(payouts.get(e.get("orderId")) ?? []), { ref: e.get("ref") ?? e.id, leg: e.get("leg"), amountNgwee: e.get("amountNgwee"), status: e.get("status") }]);
  }
  // Seller proceeds are credited to the restaurant's Selo Ledger (not paid out per order): that credit is the settlement.
  const settledRows = (id: string, o: FirebaseFirestore.DocumentData): PayoutRow[] => {
    const rows = payouts.get(id) ?? [];
    return o.sellerPayoutStatus === "CREDITED" && !rows.some((p) => p.leg === "seller")
      ? [...rows, { ref: `SELO-LEDGER-${id}`, leg: "seller", amountNgwee: o.sellerCreditNgwee ?? 0, status: "CREDITED" }] : rows;
  };
  return docs.map((d) => ({ order: orderRow(d.id, d.data()), ledger: ledger.get(d.id) ?? [], payouts: settledRows(d.id, d.data()), raw: d.data() }));
}

/** Runs the comparison for a period and stores new or changed exceptions (resolved ones stay resolved unless the amount changes). */
export async function reconcile(orgId: string, from: number, to: number) {
  const rows = await load(orgId, null, from, to);
  const found = findExceptions(rows, Date.now());
  const branch = new Map(rows.map((r) => [r.order.id, r.order.branchId]));
  let opened = 0;
  for (const e of found) {
    const ref = db.doc(`reconExceptions/${orgId}_${e.orderId}_${e.type}`);
    const cur = (await ref.get()).data();
    if (cur?.status === "resolved" && cur.amountNgwee === e.amountNgwee) continue;
    if (cur?.status === "open" && cur.amountNgwee === e.amountNgwee) { await ref.update({ lastSeenAt: FieldValue.serverTimestamp() }); continue; }
    await ref.set({ orgId, orderId: e.orderId, branchId: branch.get(e.orderId) ?? null, type: e.type, label: EXCEPTION_LABEL[e.type], detail: e.detail, amountNgwee: e.amountNgwee,
      status: "open", resolution: null, resolvedBy: null, resolvedAt: null, firstSeenAt: cur?.firstSeenAt ?? FieldValue.serverTimestamp(), lastSeenAt: FieldValue.serverTimestamp() });
    opened++;
  }
  // Exceptions that no longer occur close themselves (the records now agree), with that noted.
  const stillOpen = await db.collection("reconExceptions").where("orgId", "==", orgId).where("status", "==", "open").get();
  const now = new Set(found.map((e) => `${orgId}_${e.orderId}_${e.type}`));
  const inRange = new Set(rows.map((r) => r.order.id));
  for (const d of stillOpen.docs) if (inRange.has(d.get("orderId")) && !now.has(d.id))
    await d.ref.update({ status: "resolved", resolution: "Records now agree (closed automatically).", resolvedBy: "system", resolvedAt: FieldValue.serverTimestamp() });
  if (opened > 0) {
    const { orgNotify } = await import("./notifications");
    await orgNotify(orgId, null, "recon_exception", `${opened} new reconciliation exception${opened === 1 ? "" : "s"}`,
      "Orders, payments, refunds and payouts disagree. Review them in Sales & reconciliation → Exceptions.", "#finance", `recon_${new Date().toISOString().slice(0, 13)}`).catch(() => undefined);
  }
  await db.collection("reconRuns").add({ orgId, from: Timestamp.fromMillis(from), to: Timestamp.fromMillis(to), orders: rows.length, exceptions: found.length, opened, at: FieldValue.serverTimestamp() });
  return { orders: rows.length, exceptions: found.length, opened };
}

/** The reconciliation centre for a period: totals, per-branch totals, order statements and open exceptions. */
export const merchant_reconciliation = onCall({ timeoutSeconds: 120 }, async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId, "finance.view");
  const { start, end } = range(req.data?.from, req.data?.to);
  const rows = await load(orgId, m, start, end, req.data?.branchId);
  const st = rows.map((r) => statement(r.order, r.ledger, r.payouts));
  const branches = [...new Map(st.map((s) => [s.branchId, s.branchName])).entries()];
  const exc = await db.collection("reconExceptions").where("orgId", "==", orgId).where("status", "==", "open").limit(500).get();
  const visible = exc.docs.filter((d) => isOrgRole(m.role) || (m.branchIds ?? []).includes(d.get("branchId")));
  const lastRun = await db.collection("reconRuns").where("orgId", "==", orgId).orderBy("at", "desc").limit(1).get();
  return {
    from: start, to: end, summary: summarise(st),
    byBranch: branches.map(([id, name]) => ({ branchId: id, name, ...summarise(st.filter((s) => s.branchId === id)) })),
    statements: st.slice(0, 1000), truncated: st.length > 1000,
    exceptions: visible.map((d) => ({ id: d.id, ...d.data(), firstSeenAt: ms(d.get("firstSeenAt")), lastSeenAt: ms(d.get("lastSeenAt")), resolvedAt: undefined })),
    lastRunAt: lastRun.empty ? null : ms(lastRun.docs[0].get("at")),
  };
});

/** CSV of the period's order statements (opened in Excel); the portal prints the same figures as PDF. */
export const merchant_reconciliationCsv = onCall({ timeoutSeconds: 120 }, async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId, "finance.view");
  const { start, end } = range(req.data?.from, req.data?.to);
  const st: Statement[] = (await load(orgId, m, start, end, req.data?.branchId)).map((r) => statement(r.order, r.ledger, r.payouts));
  return { filename: `selonachipa-${lusaka(start).date}-to-${lusaka(end).date}.csv`, csv: toCsv(st) };
});

/** One order's financial record with its ledger lines and payouts. */
export const merchant_orderStatement = onCall(async (req) => {
  const orderId = str(req.data?.orderId, "order", 40);
  const o = (await db.doc(`orders/${orderId}`).get()).data();
  const { orgId } = await requireMember(req, req.data?.orgId, "finance.view", o?.branchId ?? null);
  if (!o || o.orgId !== orgId) throw new HttpsError("not-found", "Order not found.");
  const [l, p] = await Promise.all([db.collection("escrow_ledger").where("orderId", "==", orderId).get(), db.collection("payouts").where("orderId", "==", orderId).get()]);
  const ledger = l.docs.filter((e) => e.get("kind") === "order").map((e) => ({ type: e.get("type"), leg: e.get("leg"), party: e.get("party"), amountNgwee: e.get("amountNgwee"), at: ms(e.get("at")) }));
  const payouts = p.docs.map((e) => ({ ref: e.get("ref") ?? e.id, leg: e.get("leg"), amountNgwee: e.get("amountNgwee"), status: e.get("status"), at: ms(e.get("createdAt")) }));
  return { statement: statement(orderRow(orderId, o), ledger, payouts), ledger: ledger.sort((a, b) => a.at - b.at), payouts,
    items: (o.items ?? []).map((i: any) => ({ title: i.title, qty: i.qty, lineNgwee: i.lineNgwee, mods: i.mods ?? [] })), contract: o.finance ?? null };
});

/** Re-run the comparison now (finance.reconcile), e.g. after fixing a payout. */
export const merchant_runReconciliation = onCall({ timeoutSeconds: 300 }, async (req) => {
  const { orgId } = await requireMember(req, req.data?.orgId, "finance.reconcile");
  const { start, end } = range(req.data?.from, req.data?.to, 31);
  return reconcile(orgId, start, end);
});

/** Investigate and close an exception with a note; the note and who closed it are kept, and it's audited. */
export const merchant_resolveException = onCall(async (req) => {
  const id = str(req.data?.id, "exception", 200);
  const note = str(req.data?.note, "note", 500);
  if (note.length < 5) throw new HttpsError("invalid-argument", "Explain how this was resolved.");
  const cur = (await db.doc(`reconExceptions/${id}`).get()).data();
  const { uid, orgId } = await requireMember(req, req.data?.orgId, "finance.reconcile", cur?.branchId ?? null);
  if (!cur || cur.orgId !== orgId) throw new HttpsError("not-found", "Exception not found.");
  await db.doc(`reconExceptions/${id}`).update({ status: "resolved", resolution: note, resolvedBy: uid, resolvedAt: FieldValue.serverTimestamp() });
  await db.collection("orgAudit").add({ orgId, actorUid: uid, action: "recon.resolved", before: { status: cur.status, type: cur.type }, after: { id, note }, at: FieldValue.serverTimestamp() });
  return { ok: true };
});

/** Settlement history: every payout to the restaurant with its order, amount, reference and status. */
export const merchant_settlements = onCall(async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId, "finance.view");
  const { start, end } = range(req.data?.from, req.data?.to);
  const rows = await load(orgId, m, start, end, req.data?.branchId);
  const out = rows.flatMap((r) => r.payouts.filter((p) => p.leg === "seller").map((p) => ({ orderId: r.order.id, branchName: r.order.branchName, ...p })));
  const total = (s: string[]) => out.filter((p) => s.includes(p.status)).reduce((a, p) => a + p.amountNgwee, 0);
  return { settlements: out, paidNgwee: total(["DISBURSED", "CREDITED"]), inProgressNgwee: total(["PENDING"]), failedNgwee: total(["FAILED_RETRY", "ESCALATED"]) };
});

/** Every night (02:30 Lusaka): reconcile the last 7 days for every active restaurant, so late refunds and payouts are caught. */
export const scheduled_reconcileRestaurants = onSchedule({ schedule: "30 2 * * *", timeZone: "Africa/Lusaka", timeoutSeconds: 540 }, async () => {
  const orgs = await db.collection("orgs").where("status", "in", ["active", "suspended"]).get();
  const to = Date.now(), from = to - 7 * DAY;
  for (const o of orgs.docs) await reconcile(o.id, from, to).catch((e) => logger.error("reconcile failed", o.id, String(e)));
});

export type { ExceptionType };

/** Settlement status to the restaurant: confirmed only on the payment provider's confirmation (DISBURSED), failures at once. */
export const onRestaurantPayout = onDocumentWritten({ document: "payouts/{ref}", database: DB_ID, secrets: [...SMS_SECRETS] }, async (e) => {
  const a = e.data?.after.data(), b = e.data?.before.data();
  if (!a || a.leg !== "seller" || !a.orderId || a.status === b?.status) return;
  const o = (await db.doc(`orders/${a.orderId}`).get()).data();
  if (!o?.orgId) return;
  const { orgNotify } = await import("./notifications");
  const K = (n: number) => moneyText(n, a.currency ?? o.currency ?? "ZMW");
  if (a.status === "DISBURSED") await orgNotify(o.orgId, o.branchId ?? null, "settlement_confirmed", `Settlement paid: ${K(a.amountNgwee)}`, `Order #${String(a.orderId).slice(-6).toUpperCase()} · reference ${e.params.ref}.`, "#finance", `pay_${e.params.ref}_ok`);
  if (["FAILED_RETRY", "ESCALATED"].includes(a.status)) await orgNotify(o.orgId, o.branchId ?? null, "settlement_failed", `Settlement failed: ${K(a.amountNgwee)}`, `Order #${String(a.orderId).slice(-6).toUpperCase()} · ${a.lastError ?? "the mobile money transfer failed"}. It's being retried; check your payout wallet.`, "#finance", `pay_${e.params.ref}_${a.status}`);
});
