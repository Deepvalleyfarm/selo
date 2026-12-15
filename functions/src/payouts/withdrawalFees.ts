/**
 * Centralised seller withdrawal fees (docs/WITHDRAWAL_FEES.md).
 *
 * While `withdrawalFeeSettings/main.enabled` is on:
 *   - every seller credit (marketplace, restaurant, car dealer, real estate, services) credits 100% of the eligible
 *     proceeds, and the commission the existing per-sale rules would have taken is written as an accrual
 *     (`sellerFeeAccruals/{kind}_{key}`) together with the platformRevenue record(s) it would have created;
 *   - nothing is recognised as platform revenue at sale time;
 *   - on withdrawal the fee engine (feeRules.ts) prices commission + platform withdrawal fee + gateway fee; the gross is
 *     locked, the net is sent, and only when the gateway confirms success are the accruals marked COLLECTED and the
 *     platformRevenue records written (so Territory Partner shares follow the money actually collected). A failed
 *     withdrawal releases the accruals untouched.
 * While it is off, every credit path behaves exactly as before (the deduction at sale time).
 * Proceeds credited before the switch carry no accrual, so they are never charged commission.
 */
import { createHash } from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { db } from "../config";
import { audit, requireAdmin, requireUser, str } from "../util";
import { geoData, resolveZoneAt } from "../geozones/store";
import { areaChain } from "../franchise/scope";
import { territoryFor } from "../franchise/partnerModel";
import { allocate, balanced, COMPONENT_LABEL, quote, resolveRules, validateRule, withdrawalJournal, type Ctx, type FeeRule, type Quote } from "./feeRules";

export const SETTINGS = () => db.doc("withdrawalFeeSettings/main");
export const RULES = () => db.collection("withdrawalFeeRules");
const RULE_HISTORY = () => db.collection("withdrawalFeeRuleHistory");
export const ACCRUALS = () => db.collection("sellerFeeAccruals");
const JOURNAL = () => db.collection("withdrawalJournal");
/** Most accruals collected by one withdrawal (Firestore's 500-write transaction limit); any more stay open for the next. */
export const MAX_ACCRUALS = 150;

export type FeeMode = "SALE" | "WITHDRAWAL";
/** Read once per credit, before the transaction (a policy switch, not money). */
export async function sellerFeeMode(): Promise<FeeMode> {
  return (await SETTINGS().get()).get("enabled") === true ? "WITHDRAWAL" : "SALE";
}

export interface RevenueRecord { id: string; data: Record<string, unknown> }

/**
 * The single place a seller's platform cut is handled at credit time. SALE mode: writes the revenue record(s) now and
 * returns 0 (the caller credits net). WITHDRAWAL mode: writes an accrual holding those records and returns the cut,
 * which the caller adds back so the seller is credited 100%.
 */
export function sellerCutInTx(tx: Transaction, mode: FeeMode, a: { sellerUid: string; kind: string; orderId: string; key: string; creditedMinor: number; cutMinor: number;
  revenues: RevenueRecord[]; currency?: string | null; countryCode?: string | null; note?: string }): number {
  const cut = Math.max(0, Math.round(a.cutMinor));
  if (mode === "SALE") {
    for (const r of a.revenues) if (Number(r.data.amountNgwee ?? 0) !== 0) tx.set(db.doc(`platformRevenue/${r.id}`), { ...r.data, at: FieldValue.serverTimestamp() });
    return 0;
  }
  tx.set(ACCRUALS().doc(`${a.kind}_${a.key}`), { sellerUid: a.sellerUid, kind: a.kind, orderId: a.orderId, grossMinor: Math.round(a.creditedMinor) + cut, accruedMinor: cut,
    revenues: a.revenues.map((r) => ({ id: r.id, data: r.data })), currency: a.currency ?? "ZMW", countryCode: a.countryCode ?? "ZM", note: a.note ?? null,
    status: "OPEN", withdrawalId: null, collectedMinor: 0, createdAtMs: Date.now(), at: FieldValue.serverTimestamp() });
  return cut;
}

/* ================================================================== the withdrawal side */

async function sellerTerritory(u: FirebaseFirestore.DocumentData): Promise<string | null> {
  if (typeof u.territoryId === "string") return u.territoryId;
  const loc = u.storeLocation?.geo ?? (u.location ? { lat: u.location.latitude, lng: u.location.longitude } : null);
  if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lng))) return null;
  try {
    const res = await resolveZoneAt(Number(loc.lat), Number(loc.lng));
    if (!res) return null;
    const chain = areaChain((await geoData()) as any, { zoneId: res.zoneId, cityId: res.cityId });
    const ts = (await db.collection("territories").where("status", "==", "active").get()).docs.map((d) => ({ id: d.id, ...d.data() }) as any);
    return territoryFor(chain, ts)?.id ?? null;
  } catch { return null; }
}

/** Everything the lock transaction needs that isn't money (read before it). */
export async function feeContext(uid: string, role: string, gateway = "lipila"): Promise<{ ctx: Ctx; enabled: boolean; rules: FeeRule[] }> {
  const [s, u, rs] = await Promise.all([SETTINGS().get(), db.doc(`users/${uid}`).get(), RULES().where("enabled", "==", true).get()]);
  const ud = u.data() ?? {};
  return { enabled: s.get("enabled") === true, rules: rs.docs.map((d) => ({ id: d.id, ...d.data() }) as FeeRule),
    ctx: { sellerUid: uid, sellerCategory: (ud.businessCategory as string) ?? null, territoryId: role === "SELLER" ? await sellerTerritory(ud) : null,
      countryCode: String(ud.countryCode ?? "ZM"), gateway, role, atMs: Date.now() } };
}

export interface FeeSnapshot extends Omit<Quote, "rules"> {
  rules: Record<string, FeeRule>; accrualIds: string[]; commissionableMinor: number; accruedMinor: number; ctx: Ctx; enabled: boolean;
}

/**
 * Inside the lock transaction (after its reads of the wallet): reads the seller's open accruals, prices the withdrawal,
 * and reserves those accruals for it. Returns the snapshot stored on the withdrawal request (never recalculated later).
 */
export async function priceAndReserveInTx(tx: Transaction, withdrawalId: string, uid: string, grossMinor: number, fc: Awaited<ReturnType<typeof feeContext>>):
  Promise<{ snap: FeeSnapshot; write: () => void }> {
  const acc = fc.ctx.role === "SELLER"
    ? (await tx.get(ACCRUALS().where("sellerUid", "==", uid).where("status", "==", "OPEN").orderBy("createdAtMs").limit(MAX_ACCRUALS))).docs : [];
  const commissionable = acc.reduce((a, d) => a + Number(d.get("grossMinor") ?? 0), 0);
  const accrued = acc.reduce((a, d) => a + Number(d.get("accruedMinor") ?? 0), 0);
  const rules = resolveRules(fc.rules, fc.ctx);
  const q = quote({ grossMinor, commissionableMinor: commissionable, accruedMinor: accrued, enabled: fc.enabled }, rules);
  const snap: FeeSnapshot = { ...q, rules: Object.fromEntries(Object.entries(q.rules).map(([k, r]) => [k, r!])), accrualIds: fc.enabled || q.commissionMinor > 0 ? acc.map((d) => d.id) : [],
    commissionableMinor: Math.min(commissionable, grossMinor), accruedMinor: accrued, ctx: fc.ctx, enabled: fc.enabled };
  return { snap, write: () => { for (const id of snap.accrualIds) tx.update(ACCRUALS().doc(id), { status: "RESERVED", withdrawalId, reservedAtMs: Date.now() }); } };
}

/**
 * In the COMPLETED transaction: the gateway confirmed the payout, so the deductions are now collected. Reads first
 * (the accruals), then returns a writer. Idempotent because complete() only runs once per withdrawal.
 */
export async function collectInTx(tx: Transaction, withdrawalId: string, w: FirebaseFirestore.DocumentData) {
  const f = w.fee as FeeSnapshot | undefined;
  const accs = f?.accrualIds?.length ? await Promise.all(f.accrualIds.map((id) => tx.get(ACCRUALS().doc(id)))) : [];
  return () => {
    if (!f) return;
    // commission → each accrual pro rata (ACCRUED basis: exactly what accrued), then its original revenue records pro rata
    const live = accs.filter((s) => s.exists && s.get("withdrawalId") === withdrawalId && s.get("status") === "RESERVED");
    const shares = allocate(f.commissionMinor, live.map((s) => f.commissionBasis === "ACCRUED" ? Number(s.get("accruedMinor") ?? 0) : Number(s.get("grossMinor") ?? 0)));
    live.forEach((s, i) => {
      const amt = shares[i];
      tx.update(s.ref, { status: "COLLECTED", collectedMinor: amt, collectedAtMs: Date.now() });
      if (amt <= 0) return;
      const revs = (s.get("revenues") ?? []) as RevenueRecord[];
      const base: RevenueRecord[] = revs.length ? revs : [{ id: `rev_wd_${s.id}`, data: { source: "seller_withdrawal_commission", kind: s.get("kind"), orderId: s.get("orderId"), breakdown: { seller_commission: 0 } } }];
      const parts = allocate(amt, base.map((r) => Number(r.data.amountNgwee ?? 0)));
      base.forEach((r, j) => {
        if (parts[j] <= 0) return;
        const bd = (r.data.breakdown ?? {}) as Record<string, number>;
        const keys = Object.keys(bd);
        const bparts = allocate(parts[j], keys.map((k) => Number(bd[k] ?? 0)));
        tx.set(db.doc(`platformRevenue/rev_wd_${withdrawalId}_${r.id}`), { ...r.data, amountNgwee: parts[j], breakdown: Object.fromEntries(keys.map((k, x) => [k, bparts[x]])),
          collectedAtWithdrawal: withdrawalId, sellerUid: w.user_id, at: FieldValue.serverTimestamp() });
      });
    });
    if (f.withdrawalFeeMinor > 0) tx.set(db.doc(`platformRevenue/rev_wdfee_${withdrawalId}`), { source: "seller_withdrawal_fee", kind: "withdrawal", withdrawalId, sellerUid: w.user_id,
      countryCode: f.ctx.countryCode, territoryId: f.ctx.territoryId, amountNgwee: f.withdrawalFeeMinor, breakdown: { withdrawal_fee: f.withdrawalFeeMinor }, at: FieldValue.serverTimestamp() });
    // Gateway charges are a cost passed through, never platform revenue.
    if (f.gatewayFeeMinor > 0) tx.set(db.doc(`gatewayCharges/${withdrawalId}`), { withdrawalId, sellerUid: w.user_id, gateway: f.ctx.gateway, amountMinor: f.gatewayFeeMinor,
      deductedByGateway: f.gatewayDeductsItself, reference: w.reference_id, countryCode: f.ctx.countryCode, at: FieldValue.serverTimestamp(), atMs: Date.now() });
    const j = withdrawalJournal(w.user_id, f);
    if (!balanced(j)) throw new Error(`withdrawal ${withdrawalId}: unbalanced journal`);
    j.forEach((l, i) => tx.set(JOURNAL().doc(`${withdrawalId}_${i}`), { withdrawalId, ...l, at: FieldValue.serverTimestamp(), atMs: Date.now() }));
  };
}

/** In the FAILED transaction: nothing was collected; the reserved accruals go back to OPEN. */
export async function releaseWithdrawalInTx(tx: Transaction, withdrawalId: string, w: FirebaseFirestore.DocumentData) {
  const ids = ((w.fee as FeeSnapshot | undefined)?.accrualIds ?? []);
  const accs = ids.length ? await Promise.all(ids.map((id) => tx.get(ACCRUALS().doc(id)))) : [];
  return () => { for (const s of accs) if (s.exists && s.get("withdrawalId") === withdrawalId && s.get("status") === "RESERVED") tx.update(s.ref, { status: "OPEN", withdrawalId: null }); };
}

/** Idempotency: the same key from the same user always maps to the same withdrawal id. */
export const withdrawalIdFor = (uid: string, key: string) => `wd_${createHash("sha256").update(`${uid}:${key}`).digest("hex").slice(0, 32)}`;

/* ================================================================== statement */

const movement = (e: FirebaseFirestore.DocumentData): number => {
  if (typeof e.balanceDelta === "number") return e.balanceDelta;
  if (e.type === "withdrawal") return -Number(e.gross ?? 0);
  return Number(e.net ?? 0);
};
const LABEL: Record<string, string> = { sale_credit: "Sales proceeds", withdrawal: "Withdrawal", agent_commission_reserved: "Agent commission set aside", commission_credit: "Agent commission",
  agent_commission_released: "Agent commission returned", agent_commission_reversal: "Agent commission reversed", trip_credit: "Trip earnings", carpool_credit: "Carpool earnings" };

/** The seller's statement for a period: opening, every line with its references and deductions, closing. */
export async function buildStatement(uid: string, fromMs: number, toMs: number) {
  const [stats, all] = await Promise.all([db.doc(`sellerStats/${uid}`).get(), db.collection(`ledgers/${uid}/entries`).orderBy("at", "desc").limit(2000).get()]);
  const current = Number(stats.get("earningsNgwee") ?? 0) + Number(stats.get("lockedNgwee") ?? 0);
  const ms = (e: FirebaseFirestore.DocumentData) => e.at?.toMillis?.() ?? 0;
  const entries = all.docs.map((d) => ({ id: d.id, ...d.data() }) as Record<string, any>);
  const after = entries.filter((e) => ms(e) >= toMs).reduce((a, e) => a + movement(e), 0);
  const inRange = entries.filter((e) => ms(e) >= fromMs && ms(e) < toMs).reverse();
  const closing = current - after;
  const opening = closing - inRange.reduce((a, e) => a + movement(e), 0);
  let bal = opening;
  const lines = inRange.map((e) => {
    bal += movement(e);
    const wd = e.type === "withdrawal";
    return { id: e.id, atMs: ms(e), type: e.type, description: LABEL[e.type] ?? String(e.type ?? "Adjustment"), kind: e.kind ?? null, orderRef: e.orderId ?? null,
      paymentRef: e.settlementRef ?? e.lipilaRef ?? null, item: e.item ?? null, currency: e.currency ?? "ZMW",
      creditMinor: Math.max(0, movement(e)), debitMinor: Math.max(0, -movement(e)),
      grossWithdrawalMinor: wd ? Number(e.gross ?? 0) : null, commissionMinor: wd ? Number(e.commission ?? 0) : null, withdrawalFeeMinor: wd ? Number(e.withdrawalFee ?? 0) : null,
      gatewayFeeMinor: wd ? Number(e.gatewayFee ?? 0) : null, totalDeductionsMinor: wd ? Number(e.fee ?? 0) : null, netPaidMinor: wd ? Number(e.net ?? 0) : null,
      destination: e.destination ?? null, transactionRef: wd ? (e.lipilaRef ?? e.withdrawalId) : (e.orderId ?? null), status: e.status ?? (wd ? "COMPLETED" : "CREDITED"),
      saleCommissionMinor: !wd ? Number(e.platformFee ?? e.commission ?? 0) : null, commissionDeferredMinor: e.commissionDeferredMinor ?? null, balanceMinor: bal };
  });
  const sum = (f: (l: (typeof lines)[number]) => number | null) => lines.reduce((a, l) => a + (f(l) ?? 0), 0);
  // Withdrawals still in progress (not yet a ledger line) are shown so the balance reads true.
  const open = (await db.collection("withdrawal_requests").where("user_id", "==", uid).where("status", "in", ["LOCKED", "SUBMITTED", "PENDING", "MANUAL_REVIEW"]).get()).docs
    .map((d) => ({ id: d.id, grossMinor: d.get("amount_ngwee"), status: d.get("status"), atMs: d.get("created_at")?.toMillis?.() ?? null, reference: d.get("reference_id") }));
  return { fromMs, toMs, openingMinor: opening, closingMinor: closing, lines, inProgress: open,
    totals: { salesProceedsMinor: sum((l) => l.type === "sale_credit" ? l.creditMinor : 0), grossWithdrawalsMinor: sum((l) => l.grossWithdrawalMinor),
      commissionMinor: sum((l) => l.commissionMinor), withdrawalFeesMinor: sum((l) => l.withdrawalFeeMinor), gatewayFeesMinor: sum((l) => l.gatewayFeeMinor),
      totalDeductionsMinor: sum((l) => l.totalDeductionsMinor), netPaidMinor: sum((l) => l.netPaidMinor) } };
}

const csvCell = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const K = (m: number | null) => (m == null ? "" : (m / 100).toFixed(2));
export function statementCsv(s: Awaited<ReturnType<typeof buildStatement>>) {
  const head = ["Date", "Description", "Order ref", "Payment / settlement ref", "Credit", "Debit", "Gross withdrawal", "Platform commission", "Platform withdrawal fee",
    "Gateway transfer fee", "Total deductions", "Net paid", "Destination", "Transaction ref", "Status", "Balance"];
  const rows = s.lines.map((l) => [new Date(l.atMs).toISOString(), l.description, l.orderRef, l.paymentRef, K(l.creditMinor), K(l.debitMinor), K(l.grossWithdrawalMinor),
    K(l.commissionMinor), K(l.withdrawalFeeMinor), K(l.gatewayFeeMinor), K(l.totalDeductionsMinor), K(l.netPaidMinor), l.destination, l.transactionRef, l.status, K(l.balanceMinor)]);
  return [["Opening balance", "", "", "", "", "", "", "", "", "", "", "", "", "", "", K(s.openingMinor)], head, ...rows, ["Closing balance", "", "", "", "", "", "", "", "", "", "", "", "", "", "", K(s.closingMinor)]]
    .map((r) => r.map(csvCell).join(",")).join("\n");
}

export const wallet_statement = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT", "RIDER");
  const toMs = Number.isFinite(req.data?.toMs) ? Number(req.data.toMs) : Date.now() + 1;
  const fromMs = Number.isFinite(req.data?.fromMs) ? Number(req.data.fromMs) : toMs - 30 * 86_400_000;
  if (fromMs >= toMs) throw new HttpsError("invalid-argument", "The start date must be before the end date.");
  const s = await buildStatement(uid, fromMs, toMs);
  return req.data?.format === "csv" ? { csv: statementCsv(s), filename: `selo-statement-${new Date(fromMs).toISOString().slice(0, 10)}-${new Date(toMs).toISOString().slice(0, 10)}.csv` } : s;
});

/* ================================================================== back office */

function cleanRule(d: Record<string, any>): Omit<FeeRule, "id"> {
  const n = (v: unknown) => (v == null || v === "" ? null : Math.round(Number(v)));
  const component = String(d.component) as FeeRule["component"];
  return { component, enabled: d.enabled !== false, basis: component === "COMMISSION" ? (["PERCENT", "FIXED"].includes(d.basis) ? d.basis : "ACCRUED") : undefined,
    type: component === "COMMISSION" ? undefined : d.type === "FIXED" ? "FIXED" : "PERCENT", pct: Number(d.pct ?? 0) || 0, fixedMinor: n(d.fixedMinor) ?? 0,
    minMinor: n(d.minMinor), maxMinor: n(d.maxMinor), sellerUid: d.sellerUid ? String(d.sellerUid).slice(0, 128) : null, sellerCategory: d.sellerCategory ? String(d.sellerCategory).slice(0, 40) : null,
    territoryId: d.territoryId ? String(d.territoryId).slice(0, 80) : null, countryCode: d.countryCode ? String(d.countryCode).toUpperCase().slice(0, 2) : null,
    gateway: component === "GATEWAY_FEE" && d.gateway ? String(d.gateway).slice(0, 40) : null, deductedByGateway: component === "GATEWAY_FEE" ? d.deductedByGateway === true : false,
    roles: component === "GATEWAY_FEE" ? ((Array.isArray(d.roles) && d.roles.length ? d.roles : ["SELLER"]) as string[]).filter((r) => ["SELLER", "AGENT", "RIDER"].includes(r)) : ["SELLER"],
    effectiveFromMs: Number(d.effectiveFromMs ?? Date.now()), expiresAtMs: d.expiresAtMs == null || d.expiresAtMs === "" ? null : Number(d.expiresAtMs) };
}

export const wfees_config = onCall(async (req) => {
  requireAdmin(req, "finance");
  const [s, rs, h] = await Promise.all([SETTINGS().get(), RULES().get(), RULE_HISTORY().orderBy("atMs", "desc").limit(200).get()]);
  return { settings: s.data() ?? { enabled: false }, rules: rs.docs.map((d) => ({ id: d.id, ...d.data() })), history: h.docs.map((d) => ({ id: d.id, ...d.data() })), labels: COMPONENT_LABEL };
});

export const wfees_ruleSave = onCall(async (req) => {
  const a = requireAdmin(req); // Super Administrators only
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only Super Administrators can change withdrawal fees.");
  const d = req.data ?? {};
  const reason = str(d.reason, "reason for the change", 300);
  const next = cleanRule(d);
  const bad = validateRule(next);
  if (bad) throw new HttpsError("invalid-argument", bad);
  const ref = d.id ? RULES().doc(str(d.id, "rule", 80)) : RULES().doc();
  const prev = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref); const prev = s.exists ? s.data()! : null;
    tx.set(ref, { ...next, updatedAtMs: Date.now(), updatedBy: a.uid, ...(s.exists ? {} : { createdAtMs: Date.now() }) });
    tx.set(RULE_HISTORY().doc(), { ruleId: ref.id, previous: prev, next, adminId: a.uid, adminEmail: a.email, reason, atMs: Date.now(), at: FieldValue.serverTimestamp() });
    return prev;
  });
  await audit({ uid: a.uid, email: a.email, role: a.role }, "withdrawal_fees.rule", ref.path, prev, { ...next, reason }, req.rawRequest?.ip);
  return { id: ref.id };
});

/** The switch. Turning it on moves seller commission from sale time to withdrawal time for every seller category at once. */
export const wfees_settingsSave = onCall(async (req) => {
  const a = requireAdmin(req);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only Super Administrators can change withdrawal fees.");
  const reason = str(req.data?.reason, "reason for the change", 300);
  const enabled = req.data?.enabled === true;
  const prev = await db.runTransaction(async (tx) => {
    const s = await tx.get(SETTINGS()); const prev = s.data() ?? { enabled: false };
    tx.set(SETTINGS(), { enabled, updatedAtMs: Date.now(), updatedBy: a.uid, ...(enabled && !prev.enabled ? { enabledAtMs: Date.now() } : {}), ...(!enabled && prev.enabled ? { disabledAtMs: Date.now() } : {}) }, { merge: true });
    tx.set(RULE_HISTORY().doc(), { ruleId: "settings", previous: prev, next: { enabled }, adminId: a.uid, adminEmail: a.email, reason, atMs: Date.now(), at: FieldValue.serverTimestamp() });
    return prev;
  });
  await audit({ uid: a.uid, email: a.email, role: a.role }, "withdrawal_fees.settings", "withdrawalFeeSettings/main", prev, { enabled, reason }, req.rawRequest?.ip);
  return { enabled };
});

/**
 * Dry run (no writes): every seller's balance today, what's commissionable, and what a withdrawal now would deduct and
 * pay, under the current rules, as if the switch were on. Balances are never changed by switching.
 */
export const wfees_dryRun = onCall({ timeoutSeconds: 300 }, async (req) => {
  requireAdmin(req, "finance");
  const limit = Math.min(500, Number(req.data?.limit) || 200);
  const q = req.data?.sellerUid ? [await db.doc(`sellerStats/${str(req.data.sellerUid, "seller", 128)}`).get()] : (await db.collection("sellerStats").orderBy("earningsNgwee", "desc").limit(limit).get()).docs;
  const rules = (await RULES().where("enabled", "==", true).get()).docs.map((d) => ({ id: d.id, ...d.data() }) as FeeRule);
  const rows = [];
  for (const s of q) {
    if (!s.exists) continue;
    const u = (await db.doc(`users/${s.id}`).get()).data() ?? {};
    if (u.role !== "SELLER") continue;
    const acc = (await ACCRUALS().where("sellerUid", "==", s.id).where("status", "==", "OPEN").limit(MAX_ACCRUALS).get()).docs;
    const balance = Number(s.get("earningsNgwee") ?? 0);
    const accGross = acc.reduce((a, d) => a + Number(d.get("grossMinor") ?? 0), 0);
    const ctx: Ctx = { sellerUid: s.id, sellerCategory: u.businessCategory ?? null, territoryId: await sellerTerritory(u), countryCode: String(u.countryCode ?? "ZM"), gateway: "lipila", role: "SELLER", atMs: Date.now() };
    const qt = quote({ grossMinor: balance, commissionableMinor: accGross, accruedMinor: acc.reduce((a, d) => a + Number(d.get("accruedMinor") ?? 0), 0), enabled: true }, resolveRules(rules, ctx));
    const commissionable = Math.min(balance, accGross);
    rows.push({ sellerUid: s.id, name: u.storeName ?? u.fullName ?? "", sellerCategory: ctx.sellerCategory, territoryId: ctx.territoryId, countryCode: ctx.countryCode,
      balanceMinor: balance, lockedMinor: Number(s.get("lockedNgwee") ?? 0), legacyMinor: balance - commissionable, commissionableMinor: commissionable,
      commissionMinor: qt.commissionMinor, withdrawalFeeMinor: qt.withdrawalFeeMinor,
      gatewayFeeMinor: qt.gatewayFeeMinor, netMinor: qt.netMinor, basis: qt.commissionBasis });
  }
  return { rows, note: "Dry run: nothing was written. Balances do not change when the switch is turned on; only proceeds credited afterwards are commissionable." };
});

/** Fee collection report: withdrawals (gross, each deduction, net), proceeds credited, filterable and groupable. */
export const wfees_report = onCall({ timeoutSeconds: 120 }, async (req) => {
  requireAdmin(req, "finance");
  const d = req.data ?? {};
  const toMs = Number(d.toMs) || Date.now() + 1, fromMs = Number(d.fromMs) || toMs - 30 * 86_400_000;
  const ws = (await db.collection("withdrawal_requests").where("created_at", ">=", new Date(fromMs)).where("created_at", "<", new Date(toMs)).get()).docs;
  const groupBy = ["status", "seller", "category", "territory", "country", "gateway", "day"].includes(d.groupBy) ? d.groupBy : "status";
  const rows = ws.map((x) => { const w = x.data(); const f = (w.fee ?? {}) as Partial<FeeSnapshot>;
    return { id: x.id, sellerUid: w.user_id, role: w.role, status: w.status, reference: w.reference_id, atMs: w.created_at?.toMillis?.() ?? 0, grossMinor: Number(w.amount_ngwee ?? 0),
      commissionMinor: f.commissionMinor ?? 0, withdrawalFeeMinor: f.withdrawalFeeMinor ?? 0, gatewayFeeMinor: f.gatewayFeeMinor ?? 0, netMinor: f.netMinor ?? Number(w.amount_ngwee ?? 0),
      category: f.ctx?.sellerCategory ?? null, territoryId: f.ctx?.territoryId ?? null, countryCode: f.ctx?.countryCode ?? null, gateway: f.ctx?.gateway ?? "lipila", basis: f.commissionBasis ?? "NONE" }; })
    .filter((r) => (d.role ? r.role === d.role : r.role === "SELLER") && (!d.sellerUid || r.sellerUid === d.sellerUid) && (!d.sellerCategory || r.category === d.sellerCategory)
      && (!d.territoryId || r.territoryId === d.territoryId) && (!d.countryCode || r.countryCode === d.countryCode) && (!d.gateway || r.gateway === d.gateway));
  const keyOf = (r: (typeof rows)[number]) => groupBy === "seller" ? r.sellerUid : groupBy === "category" ? r.category ?? "—" : groupBy === "territory" ? r.territoryId ?? "—"
    : groupBy === "country" ? r.countryCode ?? "—" : groupBy === "gateway" ? r.gateway : groupBy === "day" ? new Date(r.atMs).toISOString().slice(0, 10) : r.status;
  const done = (r: (typeof rows)[number]) => r.status === "COMPLETED";
  const groups = new Map<string, any>();
  for (const r of rows) {
    const g = groups.get(keyOf(r)) ?? { key: keyOf(r), count: 0, grossMinor: 0, commissionMinor: 0, withdrawalFeeMinor: 0, gatewayFeeMinor: 0, netMinor: 0, pending: 0, failed: 0 };
    g.count++; if (done(r)) { g.grossMinor += r.grossMinor; g.commissionMinor += r.commissionMinor; g.withdrawalFeeMinor += r.withdrawalFeeMinor; g.gatewayFeeMinor += r.gatewayFeeMinor; g.netMinor += r.netMinor; }
    if (["LOCKED", "SUBMITTED", "PENDING", "MANUAL_REVIEW"].includes(r.status)) g.pending++; if (r.status === "FAILED") g.failed++;
    groups.set(g.key, g);
  }
  const acc = (await ACCRUALS().where("createdAtMs", ">=", fromMs).where("createdAtMs", "<", toMs).get()).docs.map((x) => x.data());
  const completed = rows.filter(done);
  const t = (f: (r: (typeof rows)[number]) => number) => completed.reduce((a, r) => a + f(r), 0);
  const issues = completed.filter((r) => r.grossMinor !== r.commissionMinor + r.withdrawalFeeMinor + r.gatewayFeeMinor + r.netMinor).map((r) => ({ id: r.id, issue: "gross_mismatch" }));
  return { groupBy, groups: [...groups.values()], rows, issues,
    totals: { proceedsCreditedMinor: acc.filter((a) => !d.sellerUid || a.sellerUid === d.sellerUid).reduce((a, x) => a + Number(x.grossMinor ?? 0), 0),
      requests: rows.length, grossMinor: t((r) => r.grossMinor), commissionMinor: t((r) => r.commissionMinor), withdrawalFeeMinor: t((r) => r.withdrawalFeeMinor),
      gatewayFeeMinor: t((r) => r.gatewayFeeMinor), netMinor: t((r) => r.netMinor), pending: rows.filter((r) => ["LOCKED", "SUBMITTED", "PENDING", "MANUAL_REVIEW"].includes(r.status)).length,
      failed: rows.filter((r) => r.status === "FAILED").length } };
});
