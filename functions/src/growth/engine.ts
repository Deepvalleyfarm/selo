/**
 * Growth Network — commission engine.
 *
 * When a transaction is settled (order or parcel COMPLETED after its dispute window; a paid promotion), the engine:
 *   1. works out the eligible platform contribution from the platform's own revenue records (platformRevenue),
 *      after tax, pass-through, payment processing, variable costs and any reward credits used to pay;
 *   2. finds each participant's sponsors (level 1, and level 2 only when switched on after legal review);
 *   3. shares a pool capped at allocationCapPct of the contribution (pro rata, per-transaction cap, budgets, user caps);
 *   4. records commissions as PENDING with a settlement delay, or HELD_REVIEW when a fraud rule or size limit applies.
 * A guard document per source (growthCalcs) makes all of this happen once, even with duplicate triggers.
 * Refunds and cancellations reverse the commissions; credits already spent become a debt offset, never a cash debit.
 */
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { onDocumentCreated, onDocumentWritten } from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { db, DB_ID } from "../config";
import { notify } from "../util";
import {
  clawback, consumeLots, contribution, distribute, generatesCommission, monthKey, offsetDebt, type Actor, type Category, type ChainMember, type GrowthConfig, type GrowthRole,
} from "./core";
import { addLot, C, ensureProfile, finaliseRedemption, growthConfig, growthRoleOf, readLots, releaseRedemption, riskEvent, totalsMove, walletMove } from "./store";

import { moneyText } from "../money";
const K = (n: number, cur = "ZMW") => moneyText(n, cur);

export interface Party { actor: Actor; uid: string; role: GrowthRole }
export interface Source {
  calcId: string; sourceKind: "order" | "parcel" | "promotion" | "property" | "service" | "vehicle" | "hire"; sourceId: string; category: Category; parties: Party[];
  /**
   * Real Estate sales: the referrer's share is a fixed percentage of SeloNaChipa's commission, set in the Real Estate fees and
   * locked when the offer was accepted. It replaces the category rate and the pool cap for this one source, and the commission
   * is already net revenue (no VAT/processing deductions). Programme switches, budgets, per-user caps, qualification, fraud
   * holds and the self-referral checks all still apply.
   */
  ruleOverride?: { l1Pct: number; capNgwee: number } | null;
  revenueNgwee: number; collectedNgwee: number; creditFundedNgwee: number; passThroughNgwee?: number; extraCostNgwee?: number;
  hold?: string | null; grossNgwee?: number;
  /** Currency of every amount (ZMW unless the order or parcel was in another country) and that country. */
  currency?: string; countryCode?: string;
}

/** Budgets and limits for a currency: the programme's own for kwacha; a country's Growth limits otherwise (null = not set). */
async function limitsFor(cfg: GrowthConfig, cur: string, cc: string | undefined): Promise<GrowthConfig | null> {
  if (cur === "ZMW") return cfg;
  if (!cc) return null;
  const ex = (await db.doc(`countryCommerce/${cc}`).get()).get("extras") ?? {};
  const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
  if (ex.growth !== true || !(n(ex.growthMonthlyBudgetMinor) > 0) || !(n(ex.growthTotalBudgetMinor) > 0)) return null;
  return { ...cfg, monthlyBudgetNgwee: n(ex.growthMonthlyBudgetMinor), totalBudgetNgwee: n(ex.growthTotalBudgetMinor),
    maxRewardPerUserMonthNgwee: n(ex.growthMaxPerUserMonthMinor) || n(ex.growthMonthlyBudgetMinor), minRewardNgwee: Math.max(1, n(ex.growthMinRewardMinor)) };
}


/** Accrue commissions for one settled source. Safe to call any number of times. */
export async function accrue(s: Source, cfg?: GrowthConfig): Promise<{ status: string; commissions: number }> {
  cfg = cfg ?? await growthConfig();
  if (!cfg.enabled) return { status: "programme_off", commissions: 0 };
  if ((await C.calc(s.calcId).get()).exists) return { status: "duplicate", commissions: 0 };
  const cur = s.currency ?? "ZMW";
  const lim = await limitsFor(cfg, cur, s.countryCode);
  if (!lim) return { status: "currency_not_open", commissions: 0 };
  cfg = lim;
  const parties = s.parties.filter((p) => p.uid);
  const uids = [...new Set(parties.map((p) => p.uid))];
  // Same person on both sides of a transaction (buyer = seller, sender = rider…) never earns anyone anything.
  const selfDealing = uids.length < parties.length;
  if (selfDealing) await riskEvent(parties[0].uid, "self_dealing_transaction", "high", { source: s.calcId });
  const profiles = Object.fromEntries(await Promise.all(uids.map(async (u) => [u, await ensureProfile(u).catch(() => null)] as const)));

  // Sponsors of each participant, up to the configured depth.
  const members: ChainMember[] = [];
  for (const p of parties) {
    const anc = (profiles[p.uid]?.ancestors ?? []) as string[];
    anc.slice(0, cfg.maxDepth).forEach((uid, i) => members.push({ uid, level: (i + 1) as 1 | 2 | 3, actor: p.actor, actorUid: p.uid }));
  }
  const ov = s.ruleOverride ?? null;
  const c = contribution({ revenueNgwee: s.revenueNgwee, collectedNgwee: s.collectedNgwee, creditFundedNgwee: s.creditFundedNgwee, passThroughNgwee: s.passThroughNgwee,
    extraCostNgwee: s.extraCostNgwee }, ov ? { vatPct: 0, vatInclusive: false, collectionCostPct: 0, variableCostNgwee: 0 } : cfg.costs);
  const base = cfg.categories[s.category];
  const rule = ov ? { ...base, l1Pct: ov.l1Pct, l2Pct: 0 } : base;
  const { poolNgwee, allocations } = distribute(c.eligibleNgwee, members.filter((m) => !ov || m.level === 1), rule,
    ov ? { ...cfg, allocationCapPct: Math.min(100, ov.l1Pct), maxRewardPerTxNgwee: ov.capNgwee, maxDepth: 1 } : cfg, new Set(uids));

  // Participant qualification (e.g. a rider's first 5 deliveries earn nothing for their sponsors).
  const settled: Record<string, number> = {};
  for (const p of parties) settled[`${p.uid}:${p.role}`] = Number(profiles[p.uid]?.roles?.[p.role]?.settledTx ?? 0) + 1;
  for (const a of allocations) {
    const p = parties.find((x) => x.uid === a.actorUid && x.actor === a.actor)!;
    if (!a.skipped && !generatesCommission(p.role, settled[`${p.uid}:${p.role}`], cfg)) { a.skipped = "not_qualified"; a.amountNgwee = 0; }
    if (!a.skipped && selfDealing) { a.skipped = "party_to_transaction"; a.amountNgwee = 0; }
  }

  // Beneficiary checks and fraud holds.
  const bens = [...new Set(allocations.filter((a) => a.amountNgwee > 0).map((a) => a.uid))];
  const benData = Object.fromEntries(await Promise.all(bens.map(async (u) => {
    const [user, prof, risk] = await Promise.all([db.doc(`users/${u}`).get(), C.profile(u).get(), C.risk(u).get()]);
    return [u, { user: user.data() ?? {}, prof: prof.data() ?? {}, risk: String(risk.get("level") ?? "low") }] as const;
  })));
  const pairKeys = pairsOf(parties);
  const connected = isConnected(parties, profiles);
  let hold = s.hold ?? null;
  if (!hold && connected && pairKeys.length) {
    const since = Timestamp.fromMillis(Date.now() - 7 * 86_400_000);
    const n = await db.collection("growthCalcs").where("pairKeys", "array-contains", pairKeys[0]).where("at", ">=", since).count().get().then((r) => r.data().count).catch(() => 0);
    if (n + 1 >= cfg.risk.pairTxPerWeek) { hold = "repeat_connected_pair"; await riskEvent(parties[0].uid, "repeat_connected_pair", "medium", { pair: pairKeys[0], count7d: n + 1 }); }
  }
  if (!hold && connected && await sharedDevice(uids)) hold = "shared_device_between_parties";

  // Fee-discount benefit (campaign): part of the merchant's own platform fees comes back as credits.
  const merchant = parties.find((p) => p.actor === "merchant");
  const fd = merchant && !ov && s.category !== "service" && cfg.accrualEnabled && !selfDealing ? await (await import("./campaigns")).activeFeeDiscount(merchant.uid).catch(() => null) : null;
  const nowMs = Date.now(), month = monthKey(nowMs);
  const availableAt = Timestamp.fromMillis(nowMs + cfg.settlementDelayHours * 3_600_000);
  return db.runTransaction(async (tx) => {
    const guard = await tx.get(C.calc(s.calcId));
    if (guard.exists) return { status: "duplicate", commissions: 0 };
    const [tot, mon, fdSnap, ...wallets] = await Promise.all([tx.get(C.totals(cur)), tx.get(C.month(month, cur)), fd ? tx.get(fd.ref) : Promise.resolve(null), ...bens.map((u) => tx.get(C.wallet(u)))]);
    const walletOf = Object.fromEntries(bens.map((u, i) => [u, wallets[i]]));
    let monthLeft = cfg.monthlyBudgetNgwee - Number(mon.get("accruedNgwee") ?? 0) + Number(mon.get("reversedNgwee") ?? 0);
    let totalLeft = cfg.totalBudgetNgwee - Number(tot.get("accruedNgwee") ?? 0) + Number(tot.get("reversedNgwee") ?? 0);
    const userMonth: Record<string, number> = {};
    let paid = 0, count = 0;
    const lines: Record<string, unknown>[] = [];
    for (const a of allocations) {
      let skipped = a.skipped, amount = a.amountNgwee;
      if (!skipped && !cfg.accrualEnabled) skipped = "programme_paused";
      const b = benData[a.uid];
      if (!skipped && b) {
        const st = String(b.user.accountStatus ?? "").toUpperCase();
        if (st !== "ACTIVE" || b.prof.disqualified) skipped = "sponsor_ineligible";
        else if (!b.prof.enrolled) skipped = "not_enrolled";
        else if (!cfg.roles[growthRoleOf(b.user)]) skipped = "role_disabled";
        else if (String(b.user.currency ?? "ZMW") !== cur) skipped = "other_currency"; // a sponsor elsewhere can't hold these credits
      }
      if (!skipped) {
        const w = walletOf[a.uid];
        const used = (w?.get("month") === month ? Number(w?.get("monthAccruedNgwee") ?? 0) : 0) + (userMonth[a.uid] ?? 0);
        const userLeft = cfg.maxRewardPerUserMonthNgwee - used;
        const fit = Math.min(amount, userLeft, monthLeft, totalLeft);
        if (fit < cfg.minRewardNgwee) { skipped = userLeft < amount ? "user_cap" : "budget"; amount = 0; }
        else amount = fit;
      }
      if (skipped) { lines.push({ uid: a.uid, level: a.level, actor: a.actor, amountNgwee: 0, skipped }); continue; }
      monthLeft -= amount; totalLeft -= amount; userMonth[a.uid] = (userMonth[a.uid] ?? 0) + amount; paid += amount; count++;
      const heldFor = hold ?? (cfg.risk.holdLevels.includes(b.risk as any) ? `risk_${b.risk}` : null);
      const id = `${s.calcId}_${a.uid}`;
      tx.set(C.commission(id), { beneficiaryUid: a.uid, level: a.level, actor: a.actor, actorUid: a.actorUid, sourceKind: s.sourceKind, sourceId: s.sourceId, calcId: s.calcId,
        category: s.category, rateBps: a.rateBps, eligibleNgwee: c.eligibleNgwee, amountNgwee: amount, status: heldFor ? "HELD_REVIEW" : "PENDING", holdReason: heldFor,
        availableAt, campaignId: null, currency: cur, createdAt: FieldValue.serverTimestamp() });
      const w = walletOf[a.uid];
      walletMove(tx, a.uid, "ACCRUE", { pending: amount }, { commissionId: id, calcId: s.calcId, sourceKind: s.sourceKind, sourceId: s.sourceId, level: a.level });
      tx.set(C.wallet(a.uid), { month, monthAccruedNgwee: w?.get("month") === month ? FieldValue.increment(amount) : userMonth[a.uid], ...(cur !== "ZMW" ? { currency: cur } : {}) }, { merge: true });
      lines.push({ uid: a.uid, level: a.level, actor: a.actor, amountNgwee: amount, commissionId: id });
    }
    if (paid > poolNgwee) throw new Error(`growth: paid ${paid} > pool ${poolNgwee}`); // hard guardrail
    let rebate = 0;
    if (fdSnap?.exists && merchant) {
      const left = Number(fdSnap.get("capNgwee") ?? 0) - Number(fdSnap.get("usedNgwee") ?? 0);
      rebate = Math.max(0, Math.min(Math.floor((c.revenueNgwee * Number(fdSnap.get("pct") ?? 0)) / 100), left, c.eligibleNgwee - paid));
      if (rebate >= cfg.minRewardNgwee) {
        const id = `${s.calcId}_fd_${merchant.uid}`;
        tx.set(C.commission(id), { beneficiaryUid: merchant.uid, level: 0, actor: "merchant", actorUid: merchant.uid, sourceKind: s.sourceKind, sourceId: s.sourceId, calcId: s.calcId,
          category: s.category, rateBps: Math.round(Number(fdSnap.get("pct")) * 100), eligibleNgwee: c.eligibleNgwee, amountNgwee: rebate, status: "PENDING", holdReason: null,
          availableAt, campaignId: fdSnap.get("campaignId"), grantId: fdSnap.id, kind: "fee_discount", currency: cur, createdAt: FieldValue.serverTimestamp() });
        walletMove(tx, merchant.uid, "ACCRUE", { pending: rebate }, { commissionId: id, calcId: s.calcId, grantId: fdSnap.id, kind: "fee_discount" });
        tx.update(fdSnap.ref, { usedNgwee: FieldValue.increment(rebate) });
        lines.push({ uid: merchant.uid, level: 0, actor: "merchant", amountNgwee: rebate, commissionId: id, kind: "fee_discount" });
        paid += rebate; count++;
      } else rebate = 0;
    }
    tx.create(C.calc(s.calcId), { currency: cur, countryCode: s.countryCode ?? "ZM", sourceKind: s.sourceKind, sourceId: s.sourceId, category: s.category, parties: parties.map((p) => ({ ...p })),
      contribution: c, poolNgwee, paidNgwee: paid, feeDiscountNgwee: rebate, retainedNgwee: c.eligibleNgwee - paid, grossNgwee: s.grossNgwee ?? s.collectedNgwee, lines, hold,
      pairKeys, sponsorsL1: [...new Set(members.filter((m) => m.level === 1).map((m) => m.uid))], accrualEnabled: cfg.accrualEnabled, reversed: false,
      at: FieldValue.serverTimestamp() });
    if (paid) totalsMove(tx, month, { accruedNgwee: paid, pendingNgwee: paid, contributionNgwee: c.eligibleNgwee, transactions: 1 }, cur);
    else totalsMove(tx, month, { contributionNgwee: c.eligibleNgwee, transactions: 1 }, cur);
    // Participant activity (qualification) and network statistics for their sponsors.
    for (const p of parties) {
      const prof = profiles[p.uid];
      const n = settled[`${p.uid}:${p.role}`];
      const firstQualify = generatesCommission(p.role, n, cfg) && !prof?.revenueGenerating;
      tx.set(C.profile(p.uid), { roles: { [p.role]: { settledTx: FieldValue.increment(1), lastTxAt: FieldValue.serverTimestamp() } }, lastTxAt: FieldValue.serverTimestamp(),
        ...(firstQualify ? { revenueGenerating: true, revenueGeneratingAt: FieldValue.serverTimestamp() } : {}) }, { merge: true });
      const anc = (prof?.ancestors ?? []) as string[];
      if (anc[0]) tx.set(C.profile(anc[0]), { networkContributionNgwee: FieldValue.increment(c.eligibleNgwee), networkTxNgwee: FieldValue.increment(s.grossNgwee ?? s.collectedNgwee),
        networkTxCount: FieldValue.increment(1), ...(firstQualify ? { counts: { revenueClients: FieldValue.increment(1) } } : {}) }, { merge: true });
      if (anc[1]) tx.set(C.profile(anc[1]), { networkL2ContributionNgwee: FieldValue.increment(c.eligibleNgwee),
        ...(firstQualify ? { counts: { revenueClientsL2: FieldValue.increment(1) } } : {}) }, { merge: true });
      if (firstQualify && anc[0]) tx.set(db.collection(`notifications/${anc[0]}/items`).doc(), { type: "GROWTH", title: "Your referral is now revenue-generating",
        body: `${prof?.name || "A member you invited"} completed their first qualifying ${p.role === "RIDER" ? "deliveries" : "transaction"}.`, deepLink: "selo://growth", readAt: null, createdAt: FieldValue.serverTimestamp() });
    }
    return { status: "accrued", commissions: count };
  }).then(async (r) => {
    if (r.status === "accrued") for (const l of allocations.filter((a) => a.amountNgwee > 0)) {
      if (!cfg!.accrualEnabled) break;
      await notify(l.uid, "Commission earned", `A ${s.category} transaction in your network earned you a pending reward. It becomes available after the settlement period.`, "GROWTH", "selo://growth").catch(() => undefined);
    }
    return r;
  });
}

const pairsOf = (ps: Party[]) => {
  const out: string[] = [];
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) out.push([ps[i].uid, ps[j].uid].sort().join("|"));
  return out;
};
/** Parties linked through the network (one sponsors the other, or they share a sponsor). */
function isConnected(ps: Party[], profiles: Record<string, any>) {
  for (const a of ps) for (const b of ps) {
    if (a.uid === b.uid) continue;
    const aa = (profiles[a.uid]?.ancestors ?? []) as string[], bb = (profiles[b.uid]?.ancestors ?? []) as string[];
    if (aa.includes(b.uid) || (aa[0] && aa[0] === bb[0])) return true;
  }
  return false;
}
async function sharedDevice(uids: string[]) {
  const s = await Promise.all(uids.map((u) => db.doc(`growthSignals/${u}`).get()));
  const seen = new Set<string>();
  for (const d of s) for (const h of (d.get("deviceHashes") ?? []) as string[]) { if (seen.has(h)) return true; }
  s.forEach((d) => ((d.get("deviceHashes") ?? []) as string[]).forEach((h) => seen.add(h)));
  return false;
}

/* ------------------------------------------------------------ approval / reversal */

/** Approve one commission: pending → available (after settling any debt), as a lot that expires. */
export async function approve(id: string, by = "system", cfg?: GrowthConfig) {
  cfg = cfg ?? await growthConfig();
  const r = await db.runTransaction(async (tx) => {
    const cm = await tx.get(C.commission(id));
    if (!cm.exists || !["PENDING", "HELD_REVIEW"].includes(cm.get("status"))) return null;
    const calc = await tx.get(C.calc(cm.get("calcId")));
    const uid = cm.get("beneficiaryUid"), amt = Number(cm.get("amountNgwee"));
    const w = await tx.get(C.wallet(uid));
    if (calc.get("reversed")) return null;
    const { offset, credited } = offsetDebt(Number(w.get("debtNgwee") ?? 0), amt);
    walletMove(tx, uid, "APPROVE", { pending: -amt, available: credited, debt: -offset, lifetime: amt }, { commissionId: id, by, debtOffsetNgwee: offset });
    const cur = String(cm.get("currency") ?? "ZMW");
    const lotId = credited > 0 ? addLot(tx, uid, credited, cfg!.rewardExpiryDays, { source: "commission", commissionId: id, calcId: cm.get("calcId"), currency: cur }) : null;
    tx.update(cm.ref, { status: "APPROVED", approvedAt: FieldValue.serverTimestamp(), approvedBy: by, lotId, debtOffsetNgwee: offset,
      expiresAt: Timestamp.fromMillis(Date.now() + cfg!.rewardExpiryDays * 86_400_000) });
    totalsMove(tx, monthKey(Date.now()), { pendingNgwee: -amt, approvedNgwee: amt }, cur);
    return { uid, amt, cur };
  });
  if (r) await notify(r.uid, "Reward credits added", `${K(r.amt, r.cur)} in Growth Rewards is ready to use on SeloNaChipa.`, "GROWTH", "selo://growth").catch(() => undefined);
  return !!r;
}

export async function reject(id: string, by: string, reason: string) {
  return db.runTransaction(async (tx) => {
    const cm = await tx.get(C.commission(id));
    if (!cm.exists || !["PENDING", "HELD_REVIEW"].includes(cm.get("status"))) return false;
    const amt = Number(cm.get("amountNgwee")), uid = cm.get("beneficiaryUid");
    walletMove(tx, uid, "REJECT", { pending: -amt, reversed: amt }, { commissionId: id, by, reason });
    tx.update(cm.ref, { status: "REJECTED", rejectedAt: FieldValue.serverTimestamp(), rejectedBy: by, reason });
    totalsMove(tx, monthKey(Date.now()), { pendingNgwee: -amt, reversedNgwee: amt }, String(cm.get("currency") ?? "ZMW"));
    return true;
  });
}

/** Reverse every commission of a source (refund, cancellation, fraud). Approved credits are clawed back from the wallet; anything already spent becomes debt. */
export async function reverseSource(calcId: string, reason: string, by = "system") {
  const calc = await C.calc(calcId).get();
  if (!calc.exists || calc.get("reversed")) return 0;
  const cms = await db.collection("growthCommissions").where("calcId", "==", calcId).get();
  let n = 0;
  for (const d of cms.docs) {
    const ok = await db.runTransaction(async (tx) => {
      const cm = await tx.get(d.ref);
      const st = cm.get("status"), amt = Number(cm.get("amountNgwee")), uid = cm.get("beneficiaryUid");
      if (!["PENDING", "HELD_REVIEW", "APPROVED"].includes(st)) return false;
      if (st !== "APPROVED") {
        walletMove(tx, uid, "REVERSE", { pending: -amt, reversed: amt }, { commissionId: d.id, calcId, reason, by });
        totalsMove(tx, monthKey(Date.now()), { pendingNgwee: -amt, reversedNgwee: amt }, String(cm.get("currency") ?? "ZMW"));
      } else {
        const w = await tx.get(C.wallet(uid));
        const lots = await readLots(tx, uid);
        const credited = amt - Number(cm.get("debtOffsetNgwee") ?? 0);
        const { fromAvailable, toDebt } = clawback(Number(w.get("availableNgwee") ?? 0), credited);
        // take from this reward's own lot first, then the others
        const own = lots.find((l) => l.id === cm.get("lotId"));
        const ordered = own ? [own, ...lots.filter((l) => l !== own)] : lots;
        let left = fromAvailable;
        for (const l of ordered) { if (left <= 0) break; const t = Math.min(l.remainingNgwee, left); if (t > 0) { tx.update(l.ref, { remainingNgwee: FieldValue.increment(-t) }); left -= t; } }
        const taken = fromAvailable - left, debt = toDebt + left;
        walletMove(tx, uid, "REVERSE_APPROVED", { available: -taken, debt, reversed: amt, lifetime: -amt }, { commissionId: d.id, calcId, reason, by, clawedBackNgwee: taken, debtNgwee: debt });
        totalsMove(tx, monthKey(Date.now()), { reversedNgwee: amt, clawedBackNgwee: taken, debtNgwee: debt }, String(cm.get("currency") ?? "ZMW"));
      }
      tx.update(cm.ref, { status: "REVERSED", reversedAt: FieldValue.serverTimestamp(), reversalReason: reason, reversedBy: by });
      return true;
    });
    if (ok) { n++; await notify(d.get("beneficiaryUid"), "Reward reversed", `A reward of ${K(d.get("amountNgwee"))} was reversed: ${reason}.`, "GROWTH", "selo://growth").catch(() => undefined); }
  }
  await C.calc(calcId).update({ reversed: true, reversalReason: reason, reversedAt: FieldValue.serverTimestamp() });
  return n;
}

/** Hold (dispute opened) or release (dispute closed in the member's favour) a source's pending commissions. */
export async function holdSource(calcId: string, hold: boolean, reason: string) {
  const cms = await db.collection("growthCommissions").where("calcId", "==", calcId).where("status", "in", hold ? ["PENDING"] : ["HELD_REVIEW"]).get();
  for (const d of cms.docs) if (hold || d.get("holdReason") === reason) await d.ref.update(hold ? { status: "HELD_REVIEW", holdReason: reason } : { status: "PENDING", holdReason: null });
}

/* ------------------------------------------------------------ sources */

async function revenueFor(field: "orderId" | "promoId", id: string) {
  const q = await db.collection("platformRevenue").where(field, "==", id).get();
  return q.docs.map((d) => ({ id: d.id, ...d.data() } as Record<string, any>));
}

async function merchantOf(o: Record<string, any>): Promise<{ uid: string; role: GrowthRole }> {
  if (o.orgId) {
    const org = (await db.doc(`orgs/${o.orgId}`).get()).data();
    return { uid: org?.ownerUid ?? o.sellerUid, role: "RESTAURANT" };
  }
  const u = (await db.doc(`users/${o.sellerUid}`).get()).data();
  return { uid: o.sellerUid, role: growthRoleOf(u) === "RESTAURANT" ? "RESTAURANT" : "SELLER" };
}

export async function orderSources(id: string, o: Record<string, any>): Promise<Source[]> {
  const rev = await revenueFor("orderId", id);
  let product = 0, delivery = 0;
  for (const r of rev) {
    if (r.source === "order_rider_fees" && r.breakdown) {
      delivery += Number(r.breakdown.rider_platform_fee ?? 0) + Number(r.breakdown.hero_bonus ?? 0);
      product += Number(r.breakdown.seller_platform_fee ?? 0);
    } else product += Number(r.amountNgwee ?? 0);
  }
  const m = await merchantOf(o);
  const credit = Number(o.growthCreditNgwee ?? 0);
  const collected = Number(o.totalNgwee ?? 0), dFee = Number(o.deliveryNgwee ?? 0);
  const hold = o.deliveryOverride ? "delivery_admin_override" : null;
  const money = { currency: String(o.currency ?? "ZMW"), countryCode: String(o.countryCode ?? "ZM") };
  const out: Source[] = [{ ...money,
    calcId: `order_${id}`, sourceKind: "order", sourceId: id, category: o.orgId ? "restaurant" : "product",
    parties: [{ actor: "customer", uid: o.buyerUid, role: "BUYER" }, { actor: "merchant", uid: m.uid, role: m.role }],
    revenueNgwee: product, collectedNgwee: Math.max(0, collected - dFee), creditFundedNgwee: credit, hold, grossNgwee: collected + credit - dFee,
  }];
  if (o.riderUid && delivery > 0) out.push({ ...money, calcId: `order_${id}_dlv`, sourceKind: "order", sourceId: id, category: "delivery",
    parties: [{ actor: "rider", uid: o.riderUid, role: "RIDER" }, { actor: "customer", uid: o.buyerUid, role: "BUYER" }],
    revenueNgwee: delivery, collectedNgwee: Math.min(dFee, collected), creditFundedNgwee: 0, hold, grossNgwee: dFee });
  return out;
}

export async function parcelSources(id: string, p: Record<string, any>): Promise<Source[]> {
  const rev = await revenueFor("orderId", id);
  let revenue = 0, insurance = 0;
  for (const r of rev) { revenue += Number(r.amountNgwee ?? 0); insurance += Number(r.breakdown?.insurance ?? 0); }
  const collected = Number(p.fees?.totalNgwee ?? 0);
  return [{ currency: String(p.currency ?? "ZMW"), countryCode: String(p.countryCode ?? "ZM"), calcId: `parcel_${id}`, sourceKind: "parcel", sourceId: id, category: "parcel",
    parties: [{ actor: "customer", uid: p.senderUid, role: "BUYER" }, ...(p.riderUid ? [{ actor: "rider" as Actor, uid: p.riderUid, role: "RIDER" as GrowthRole }] : [])],
    revenueNgwee: revenue, passThroughNgwee: insurance, collectedNgwee: collected, creditFundedNgwee: Number(p.growthCreditNgwee ?? 0),
    hold: p.deliveryOverride ? "delivery_admin_override" : null, grossNgwee: collected + Number(p.growthCreditNgwee ?? 0) }];
}

/* ------------------------------------------------------------ triggers */

const PAID_ORDER = ["ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE", "DELIVERED", "COMPLETED"];

export const onGrowthOrder = onDocumentWritten({ document: "orders/{id}", database: DB_ID, timeoutSeconds: 120 }, async (e) => {
  const before = e.data?.before.data(), after = e.data?.after.data();
  if (!after) return;
  const id = e.params.id, b = before?.state, a = after.state;
  if (b === a) return;
  try {
    if (after.growthCreditNgwee) {
      if (PAID_ORDER.includes(a) && (!b || b === "INITIATED")) await finaliseRedemption("order", id);
      if (a === "CANCELLED" && (!b || b === "INITIATED")) await releaseRedemption("order", id, "checkout not paid");
      if (a === "REFUNDED") await releaseRedemption("order", id, "order refunded");
    }
    if (a === "COMPLETED" && b !== "COMPLETED") {
      if ((await C.calc(`order_${id}`).get()).exists) { for (const s of [`order_${id}`, `order_${id}_dlv`]) await holdSource(s, false, "dispute"); return; }
      for (const s of await orderSources(id, after)) await accrue(s);
    }
    if (a === "DISPUTED") for (const s of [`order_${id}`, `order_${id}_dlv`]) await holdSource(s, true, "dispute");
    if (a === "REFUNDED" || a === "CANCELLED") for (const s of [`order_${id}`, `order_${id}_dlv`]) await reverseSource(s, a === "REFUNDED" ? "the order was refunded" : "the order was cancelled");
  } catch (err) { logger.error("growth order", id, err); throw err; }
});

export const onGrowthParcel = onDocumentWritten({ document: "parcels/{id}", database: DB_ID, timeoutSeconds: 120 }, async (e) => {
  const before = e.data?.before.data(), after = e.data?.after.data();
  if (!after) return;
  const id = e.params.id, b = before?.status, a = after.status;
  if (b === a) return;
  try {
    if (after.growthCreditNgwee) {
      if (b === "PENDING_PAYMENT" && a !== "CANCELLED") await finaliseRedemption("parcel", id);
      if (a === "CANCELLED") await releaseRedemption("parcel", id, b === "PENDING_PAYMENT" ? "parcel not paid" : "parcel cancelled and refunded");
    }
    if (a === "COMPLETED") {
      if ((await C.calc(`parcel_${id}`).get()).exists) { await holdSource(`parcel_${id}`, false, "dispute"); return; }
      for (const s of await parcelSources(id, after)) await accrue(s);
    }
    if (a === "DISPUTED") await holdSource(`parcel_${id}`, true, "dispute");
    if (a === "CANCELLED") await reverseSource(`parcel_${id}`, "the parcel was cancelled and refunded");
  } catch (err) { logger.error("growth parcel", id, err); throw err; }
});

/** Cars: the commission on a completed sale, hire or service job, or on the services a dealer provided with a sale. */
export function serviceSource(r: Record<string, any>): Source | null {
  const id = r.jobId ?? r.rentalId ?? r.orderId, amount = Number(r.amountNgwee ?? 0);
  if (!["service_commission", "vehicle_sales", "rental_commission"].includes(r.source) || !id || !(amount > 0) || !r.providerUid || !r.customerUid) return null;
  const gross = Number(r.grossNgwee ?? 0);
  return { calcId: `${r.source === "vehicle_sales" ? "carsale" : r.rentalId ? "hire" : "service"}_${id}`, sourceKind: r.jobId ? "service" : r.rentalId ? "hire" : "vehicle", sourceId: String(id), category: "service", currency: String(r.currency ?? "ZMW"), countryCode: String(r.countryCode ?? "ZM"),
    parties: [{ actor: "customer", uid: r.customerUid, role: "BUYER" }, { actor: "merchant", uid: r.providerUid, role: "SELLER" }],
    revenueNgwee: amount, collectedNgwee: gross, creditFundedNgwee: 0, grossNgwee: gross };
}

/** Paid promotions (Boosts, Feed Stories) earn on payment; refunds (rev_refund_…) reverse. Registration fees never earn. */
export const onGrowthRevenue = onDocumentCreated({ document: "platformRevenue/{id}", database: DB_ID }, async (e) => {
  const r = e.data?.data();
  const svc = r ? serviceSource(r) : null;
  if (svc) { await accrue(svc); return; }
  if (!r || !["boost", "feed_story"].includes(r.source) || !r.promoId) return;
  const id = e.params.id;
  if (id.startsWith("rev_refund_") || Number(r.amountNgwee) < 0) { await reverseSource(`promotion_${r.promoId}`, "the promotion was refunded"); return; }
  const p = (await db.doc(`promotions/${r.promoId}`).get()).data() ?? {};
  const m = await merchantOf({ sellerUid: r.sellerUid ?? p.sellerUid });
  await accrue({ calcId: `promotion_${r.promoId}`, sourceKind: "promotion", sourceId: r.promoId, category: "promotion",
    parties: [{ actor: "merchant", uid: m.uid, role: m.role }], revenueNgwee: Number(r.amountNgwee ?? 0), collectedNgwee: Number(r.amountNgwee ?? 0),
    creditFundedNgwee: Number(p.growthCreditNgwee ?? 0), grossNgwee: Number(r.amountNgwee ?? 0) });
});

/* ------------------------------------------------------------ scheduled */

/** Is the source still settled (not refunded / disputed) at approval time? */
async function stillSettled(kind: string, id: string) {
  if (kind === "property") { const t = (await db.doc(`propertyTxns/${id}`).get()).data(); return !!t && ["SETTLED", "PARTLY_REFUNDED"].includes(String(t.status)); }
  if (kind === "hire") return (await db.doc(`rentals/${id}`).get()).get("state") === "COMPLETED";
  if (kind === "service") return (await db.doc(`svcJobs/${id}`).get()).get("state") === "SETTLED";
  if (kind === "vehicle") return ["COMPLETED", "PARTLY_REFUNDED"].includes(String((await db.doc(`vehicleOrders/${id}`).get()).get("status")));
  if (kind === "promotion") { const p = (await db.doc(`promotions/${id}`).get()).data(); return !!p && !["REFUNDED", "CANCELLED"].includes(String(p.status)); }
  const d = (await db.doc(`${kind === "parcel" ? "parcels" : "orders"}/${id}`).get()).data();
  return !!d && (kind === "parcel" ? d.status : d.state) === "COMPLETED";
}

export async function runApprovals(limit = 300) {
  const cfg = await growthConfig(true);
  const due = await db.collection("growthCommissions").where("status", "==", "PENDING").where("availableAt", "<=", Timestamp.now()).limit(limit).get();
  let approved = 0, held = 0;
  for (const d of due.docs) {
    const c = d.data();
    if (!(await stillSettled(c.sourceKind, c.sourceId))) { await d.ref.update({ status: "HELD_REVIEW", holdReason: "source_not_settled" }); held++; continue; }
    const risk = String((await C.risk(c.beneficiaryUid).get()).get("level") ?? "low");
    if (!cfg.autoApprove || c.amountNgwee > cfg.manualReviewAboveNgwee || cfg.risk.holdLevels.includes(risk as any)) {
      await d.ref.update({ status: "HELD_REVIEW", holdReason: !cfg.autoApprove ? "manual_approval" : c.amountNgwee > cfg.manualReviewAboveNgwee ? "above_review_threshold" : `risk_${risk}` });
      held++; continue;
    }
    if (await approve(d.id, "system", cfg)) approved++;
  }
  return { approved, held };
}

export async function runExpiry(limit = 300) {
  const q = await C.lots().where("expiresAt", "<=", Timestamp.now()).where("remainingNgwee", ">", 0).limit(limit).get();
  let n = 0;
  for (const d of q.docs) {
    await db.runTransaction(async (tx) => {
      const l = await tx.get(d.ref);
      const left = Number(l.get("remainingNgwee") ?? 0);
      if (left <= 0) return;
      tx.update(d.ref, { remainingNgwee: 0, expiredNgwee: left, expiredAt: FieldValue.serverTimestamp() });
      walletMove(tx, l.get("uid"), "EXPIRE", { available: -left, expired: left }, { lotId: d.id });
      totalsMove(tx, monthKey(Date.now()), { expiredNgwee: left }, String(l.get("currency") ?? "ZMW"));
      n++;
    });
  }
  // a week's notice before credits expire (once per lot)
  const soon = await C.lots().where("expiresAt", "<=", Timestamp.fromMillis(Date.now() + 7 * 86_400_000)).where("warned", "==", false).limit(200).get();
  for (const d of soon.docs) {
    if (Number(d.get("remainingNgwee") ?? 0) <= 0) { await d.ref.update({ warned: true }); continue; }
    await d.ref.update({ warned: true });
    await notify(d.get("uid"), "Rewards expiring soon", `${K(d.get("remainingNgwee"))} of your Growth Rewards expire within 7 days. Use them on an order, parcel or promotion.`, "GROWTH", "selo://growth").catch(() => undefined);
  }
  return n;
}

/**
 * Daily reconciliation: every wallet must equal the sum of its ledger deltas, and each wallet's available balance must
 * equal the remaining credits in its lots. Differences are written to growthReconciliations for finance.
 */
export async function reconcile(limitWallets = 2000) {
  const wallets = await db.collection("growthWallets").limit(limitWallets).get();
  const exceptions: Record<string, unknown>[] = [];
  const sums = { available: 0, pending: 0, reserved: 0, redeemed: 0, reversed: 0, expired: 0, debt: 0 };
  for (const w of wallets.docs) {
    const uid = w.id;
    const [tx, lots] = await Promise.all([db.collection("growthWalletTx").where("uid", "==", uid).get(), C.lots().where("uid", "==", uid).where("remainingNgwee", ">", 0).get()]);
    const led: Record<string, number> = {};
    for (const t of tx.docs) for (const [k, v] of Object.entries((t.get("delta") ?? {}) as Record<string, number>)) led[k] = (led[k] ?? 0) + v;
    const lotSum = lots.docs.reduce((s, l) => s + Number(l.get("remainingNgwee") ?? 0), 0);
    for (const k of Object.keys(sums) as (keyof typeof sums)[]) {
      const have = Number(w.get(`${k}Ngwee`) ?? 0);
      sums[k] += have;
      if (have !== (led[k] ?? 0)) exceptions.push({ uid, field: k, wallet: have, ledger: led[k] ?? 0 });
    }
    if (lotSum !== Number(w.get("availableNgwee") ?? 0)) exceptions.push({ uid, field: "lots", wallet: Number(w.get("availableNgwee") ?? 0), lots: lotSum });
    if (Number(w.get("availableNgwee") ?? 0) < 0 || Number(w.get("reservedNgwee") ?? 0) < 0) exceptions.push({ uid, field: "negative_balance" });
  }
  const totals = (await C.totals().get()).data() ?? {};
  const day = new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10);
  const out = { day, wallets: wallets.size, sums, totals: { pendingNgwee: totals.pendingNgwee ?? 0, approvedNgwee: totals.approvedNgwee ?? 0, redeemedNgwee: totals.redeemedNgwee ?? 0 },
    exceptions: exceptions.slice(0, 200), exceptionCount: exceptions.length, ok: exceptions.length === 0, at: FieldValue.serverTimestamp() };
  await db.doc(`growthReconciliations/${day}`).set(out);
  return out;
}

export const scheduled_growth = onSchedule({ schedule: "every 60 minutes", timeoutSeconds: 540 }, async () => {
  const a = await runApprovals().catch((e) => { logger.error("growth approvals", e); return null; });
  const x = await runExpiry().catch((e) => { logger.error("growth expiry", e); return null; });
  const { runCampaigns } = await import("./campaigns");
  const c = await runCampaigns().catch((e) => { logger.error("growth campaigns", e); return null; });
  logger.info("growth hourly", { a, x, c });
});

export const scheduled_growthReconcile = onSchedule({ schedule: "15 3 * * *", timeZone: "Africa/Lusaka", timeoutSeconds: 540 }, async () => {
  const r = await reconcile();
  if (!r.ok) logger.warn("growth reconciliation exceptions", r.exceptionCount);
});

/* used by admin manual adjustments */
export function adjustInTx(tx: Transaction, uid: string, amountNgwee: number, w: FirebaseFirestore.DocumentSnapshot, lots: { id: string; remainingNgwee: number; ref: FirebaseFirestore.DocumentReference }[],
  cfg: GrowthConfig, refs: Record<string, unknown>) {
  if (amountNgwee > 0) {
    const { offset, credited } = offsetDebt(Number(w.get("debtNgwee") ?? 0), amountNgwee);
    walletMove(tx, uid, "ADJUST", { available: credited, debt: -offset, lifetime: amountNgwee }, refs);
    if (credited) addLot(tx, uid, credited, cfg.rewardExpiryDays, { source: "adjustment", ...refs });
    totalsMove(tx, monthKey(Date.now()), { adjustmentsNgwee: amountNgwee });
  } else {
    const take = Math.min(-amountNgwee, Number(w.get("availableNgwee") ?? 0));
    let left = take;
    for (const l of lots) { if (left <= 0) break; const t = Math.min(l.remainingNgwee, left); tx.update(l.ref, { remainingNgwee: FieldValue.increment(-t) }); left -= t; }
    walletMove(tx, uid, "ADJUST", { available: -(take - left), debt: -amountNgwee - (take - left), lifetime: amountNgwee }, refs);
    totalsMove(tx, monthKey(Date.now()), { adjustmentsNgwee: amountNgwee });
  }
}
export { consumeLots };
