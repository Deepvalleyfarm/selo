/**
 * Growth Network — data access and the rewards wallet.
 *
 * The wallet is closed-loop: credits can only pay for things on SeloNaChipa. There is no transfer, withdrawal or cash-out
 * path anywhere in the code. Every balance change is an append-only entry in growthWalletTx carrying the exact deltas,
 * so wallets can always be rebuilt from the ledger (see reconcile in engine.ts).
 *
 * Balances (ngwee): pending (accrued, not yet approved) · available · reserved (held by an unpaid checkout) ·
 * redeemed · reversed · expired · debt (reversals of credits already spent, offset against future rewards — never cash).
 */
import { randomInt } from "node:crypto";
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { db } from "../config";
import { consumeLots, newCode, normaliseCode, withDefaults, type Category, type GrowthConfig, type GrowthRole, type Lot } from "./core";

export const C = {
  config: () => db.doc("growthConfig/main"),
  profile: (uid: string) => db.doc(`growthProfiles/${uid}`),
  code: (code: string) => db.doc(`growthCodes/${code}`),
  attribution: (uid: string) => db.doc(`growthAttributions/${uid}`),
  wallet: (uid: string) => db.doc(`growthWallets/${uid}`),
  walletTx: () => db.collection("growthWalletTx").doc(),
  lots: () => db.collection("growthLots"),
  calc: (id: string) => db.doc(`growthCalcs/${id}`),
  commission: (id: string) => db.doc(`growthCommissions/${id}`),
  redemption: (id: string) => db.doc(`growthRedemptions/${id}`),
  /** Kwacha totals keep their ids; every other currency has its own (budgets never mix currencies). */
  totals: (cur = "ZMW") => db.doc(cur === "ZMW" ? "growthTotals/main" : `growthTotals/main_${cur}`),
  month: (key: string, cur = "ZMW") => db.doc(cur === "ZMW" ? `growthTotals/m_${key}` : `growthTotals/m_${key}_${cur}`),
  risk: (uid: string) => db.doc(`growthRisk/${uid}`),
  riskEvents: () => db.collection("growthRiskEvents"),
  audit: () => db.collection("growthAudit"),
};

let cache: { at: number; cfg: GrowthConfig } | null = null;
export async function growthConfig(fresh = false): Promise<GrowthConfig> {
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.cfg;
  const snap = await Promise.race([C.config().get(), new Promise<null>((r) => setTimeout(() => r(null), 3_000))]).catch(() => null);
  const cfg = withDefaults(snap && "data" in snap ? snap.data() : undefined);
  cache = { at: Date.now(), cfg };
  return cfg;
}
export const clearGrowthCache = () => { cache = null; };

/* ------------------------------------------------------------ identity */

/** The programme role a user earns under: restaurant owners are sellers with a restaurant organisation. */
export function growthRoleOf(u: Record<string, any> | undefined): GrowthRole {
  const r = String(u?.role ?? "BUYER").toUpperCase();
  if ((r === "SELLER" || r === "AGENT") && (u?.businessType === "restaurant" || (u?.orgIds ?? []).length)) return "RESTAURANT";
  if (r === "SELLER" || r === "AGENT") return "SELLER";
  if (r === "RIDER") return "RIDER";
  return "BUYER";
}

/**
 * One permanent referral identity per user (same code on every device and surface). Reuses the account's existing
 * referralCode when it's free; otherwise issues a new one. Idempotent.
 */
export async function ensureProfile(uid: string, user?: Record<string, any>): Promise<Record<string, any>> {
  const ref = C.profile(uid);
  const have = await ref.get();
  if (have.exists && have.get("code")) return have.data()!;
  const u = user ?? (await db.doc(`users/${uid}`).get()).data() ?? {};
  for (let attempt = 0; attempt < 6; attempt++) {
    const wanted = attempt === 0 && u.referralCode ? normaliseCode(u.referralCode) : newCode((n) => randomInt(n));
    try {
      return await db.runTransaction(async (tx) => {
        const [p, c] = await Promise.all([tx.get(ref), tx.get(C.code(wanted))]);
        if (p.exists && p.get("code")) return p.data()!;
        if (c.exists && c.get("uid") !== uid) throw new Error("code_taken");
        const doc = { uid, code: wanted, role: growthRoleOf(u), name: String(u.storeName ?? u.fullName ?? "").slice(0, 80), sponsorUid: null, ancestors: [],
          counts: { direct: 0, indirect: 0, directByRole: {}, revenueClients: 0, revenueClientsL2: 0 }, roles: {}, networkContributionNgwee: 0,
          networkTxNgwee: 0, networkTxCount: 0, enrolled: false, linkDisabled: false, disqualified: false, createdAt: FieldValue.serverTimestamp(), ...(p.data() ?? {}) };
        doc.code = wanted;
        tx.set(ref, doc, { merge: true });
        tx.set(C.code(wanted), { uid, disabled: false, createdAt: FieldValue.serverTimestamp() });
        if (u.referralCode !== wanted) tx.set(db.doc(`users/${uid}`), { referralCode: wanted }, { merge: true });
        return doc;
      });
    } catch (e) { if ((e as Error).message !== "code_taken") throw e; }
  }
  throw new Error("could not issue a referral code");
}

export async function uidForCode(code: string): Promise<{ uid: string; disabled: boolean } | null> {
  const c = normaliseCode(code);
  if (!c) return null;
  const s = await C.code(c).get();
  if (s.exists) return { uid: s.get("uid"), disabled: !!s.get("disabled") };
  // Accounts created before the Growth Network: their existing users.referralCode.
  const q = await db.collection("users").where("referralCode", "==", c).limit(1).get();
  if (q.empty) return null;
  await ensureProfile(q.docs[0].id, q.docs[0].data()).catch(() => undefined);
  return { uid: q.docs[0].id, disabled: false };
}

/* ------------------------------------------------------------ wallet */

export type WalletDelta = Partial<Record<"pending" | "available" | "reserved" | "redeemed" | "reversed" | "expired" | "debt" | "lifetime", number>>;
const FIELDS: Record<keyof WalletDelta, string> = { pending: "pendingNgwee", available: "availableNgwee", reserved: "reservedNgwee", redeemed: "redeemedNgwee",
  reversed: "reversedNgwee", expired: "expiredNgwee", debt: "debtNgwee", lifetime: "lifetimeNgwee" };

/** Apply deltas to a wallet and append the matching immutable ledger entry (inside the caller's transaction, after its reads). */
export function walletMove(tx: Transaction, uid: string, type: string, delta: WalletDelta, refs: Record<string, unknown> = {}) {
  const upd: Record<string, unknown> = { uid, updatedAt: FieldValue.serverTimestamp() };
  for (const [k, v] of Object.entries(delta)) if (v) upd[FIELDS[k as keyof WalletDelta]] = FieldValue.increment(v);
  tx.set(C.wallet(uid), upd, { merge: true });
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(delta)) if (v) clean[k] = v;
  tx.set(C.walletTx(), { uid, type, delta: clean, amountNgwee: Math.abs(Object.values(clean)[0] ?? 0), ...refs, at: FieldValue.serverTimestamp() });
}

export const totalsMove = (tx: Transaction, month: string, d: Record<string, number>, cur = "ZMW") => {
  const inc = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v).map(([k, v]) => [k, FieldValue.increment(v)]));
  tx.set(C.totals(cur), { ...inc(d), currency: cur, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  tx.set(C.month(month, cur), { month, ...inc(d), currency: cur, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
};

/** Open lots of a user (read inside a transaction). */
export async function readLots(tx: Transaction, uid: string): Promise<(Lot & { ref: FirebaseFirestore.DocumentReference })[]> {
  const q = await tx.get(C.lots().where("uid", "==", uid).where("remainingNgwee", ">", 0).limit(200));
  return q.docs.map((d) => ({ id: d.id, ref: d.ref, remainingNgwee: Number(d.get("remainingNgwee") ?? 0), expiresAtMs: (d.get("expiresAt") as Timestamp)?.toMillis?.() ?? 0,
    restrict: d.get("restrict") ?? null }));
}

/** A new lot of approved credits that expires after the configured period. */
export function addLot(tx: Transaction, uid: string, amountNgwee: number, expiryDays: number, refs: Record<string, unknown>, restrict: Category[] | null = null, expiresAtMs?: number) {
  const ref = C.lots().doc();
  tx.set(ref, { uid, amountNgwee, remainingNgwee: amountNgwee, restrict, expiresAt: Timestamp.fromMillis(expiresAtMs ?? Date.now() + expiryDays * 86_400_000),
    warned: false, ...refs, createdAt: FieldValue.serverTimestamp() });
  return ref.id;
}

/* ------------------------------------------------------------ redemption */

/**
 * Reserve credits for a checkout before the order is written (its own transaction, keyed by the order id so a retry
 * can't reserve twice). The amount is recomputed here from the wallet — nothing from the client is trusted.
 */
export async function reserveCredits(uid: string, kind: "order" | "parcel" | "promotion", id: string, category: Category, orderTotalNgwee: number, wantNgwee?: number, currency = "ZMW"): Promise<number> {
  const cfg = await growthConfig();
  const { redeemable } = await import("./core");
  return db.runTransaction(async (tx) => {
    const rid = `${kind}_${id}`;
    const [r, w] = await Promise.all([tx.get(C.redemption(rid)), tx.get(C.wallet(uid))]);
    if (r.exists) return Number(r.get("amountNgwee") ?? 0);
    if (String(w.get("currency") ?? "ZMW") !== currency) return 0; // credits are spent only in the currency they were earned in
    const risk = (await tx.get(C.risk(uid))).get("level");
    if (["suspicious", "under_investigation"].includes(risk)) return 0;
    const lots = await readLots(tx, uid);
    const usable = consumeLots(lots, Number.MAX_SAFE_INTEGER, category).total;
    const available = Math.min(usable, Number(w.get("availableNgwee") ?? 0));
    const amount = redeemable(available, orderTotalNgwee, cfg, category, wantNgwee);
    if (amount <= 0) return 0;
    const { takes } = consumeLots(lots, amount, category);
    for (const t of takes) tx.update(C.lots().doc(t.id), { remainingNgwee: FieldValue.increment(-t.amountNgwee) });
    tx.create(C.redemption(rid), { uid, kind, sourceId: id, category, amountNgwee: amount, currency, takes, status: "RESERVED", orderTotalNgwee, createdAt: FieldValue.serverTimestamp() });
    walletMove(tx, uid, "RESERVE", { available: -amount, reserved: amount }, { redemptionId: rid, sourceKind: kind, sourceId: id });
    return amount;
  });
}

/** Payment confirmed → reserved credits become redeemed. Idempotent. */
export async function finaliseRedemption(kind: string, id: string) {
  const rid = `${kind}_${id}`;
  await db.runTransaction(async (tx) => {
    const r = await tx.get(C.redemption(rid));
    if (!r.exists || r.get("status") !== "RESERVED") return;
    const amt = Number(r.get("amountNgwee"));
    tx.update(r.ref, { status: "REDEEMED", redeemedAt: FieldValue.serverTimestamp() });
    walletMove(tx, r.get("uid"), "REDEEM", { reserved: -amt, redeemed: amt }, { redemptionId: rid, sourceKind: kind, sourceId: id });
    totalsMove(tx, (await import("./core")).monthKey(Date.now()), { redeemedNgwee: amt }, String(r.get("currency") ?? "ZMW"));
  });
}

/** Checkout abandoned/cancelled before payment → reserved credits go back to the same lots. Payment refunded → credits restored (never cash). */
export async function releaseRedemption(kind: string, id: string, reason: string) {
  const rid = `${kind}_${id}`;
  await db.runTransaction(async (tx) => {
    const r = await tx.get(C.redemption(rid));
    if (!r.exists) return;
    const st = r.get("status"), amt = Number(r.get("amountNgwee")), uid = r.get("uid");
    if (st !== "RESERVED" && st !== "REDEEMED") return;
    const takes = (r.get("takes") ?? []) as { id: string; amountNgwee: number }[];
    const lotSnaps = await Promise.all(takes.map((t) => tx.get(C.lots().doc(t.id))));
    const cfg = await growthConfig();
    const minExpiry = Date.now() + 30 * 86_400_000;
    for (const [i, t] of takes.entries()) {
      const exp = (lotSnaps[i].get("expiresAt") as Timestamp | undefined)?.toMillis() ?? 0;
      if (st === "RESERVED" || exp > minExpiry) tx.update(lotSnaps[i].ref, { remainingNgwee: FieldValue.increment(t.amountNgwee) });
      else addLot(tx, uid, t.amountNgwee, cfg.rewardExpiryDays, { source: "restored", redemptionId: rid, currency: String(r.get("currency") ?? "ZMW") }, lotSnaps[i].get("restrict") ?? null, minExpiry);
    }
    tx.update(r.ref, { status: st === "RESERVED" ? "RELEASED" : "RESTORED", releaseReason: reason, releasedAt: FieldValue.serverTimestamp() });
    if (st === "RESERVED") walletMove(tx, uid, "RELEASE", { reserved: -amt, available: amt }, { redemptionId: rid, sourceKind: kind, sourceId: id, reason });
    else {
      walletMove(tx, uid, "RESTORE", { redeemed: -amt, available: amt }, { redemptionId: rid, sourceKind: kind, sourceId: id, reason });
      totalsMove(tx, (await import("./core")).monthKey(Date.now()), { redeemedNgwee: -amt }, String(r.get("currency") ?? "ZMW"));
    }
  });
}

/* ------------------------------------------------------------ audit / risk */

export async function growthAudit(actor: { uid: string; email?: string; role?: string }, action: string, target: string, before: unknown, after: unknown, reason: string) {
  const clean = (v: unknown) => v === undefined ? null : JSON.parse(JSON.stringify(v, (_k, x) => x?.toMillis ? x.toMillis() : x) ?? "null");
  await C.audit().add({ actorUid: actor.uid, actorEmail: actor.email ?? null, actorRole: actor.role ?? null, action, target, before: clean(before), after: clean(after),
    reason, at: FieldValue.serverTimestamp() });
}

const RANK: Record<string, number> = { low: 0, medium: 1, high: 2, suspicious: 3, under_investigation: 4 };
/** Record a fraud signal; the account's risk level only ever rises automatically (lowering is an admin decision). */
export async function riskEvent(uid: string, type: string, level: "low" | "medium" | "high" | "suspicious", detail: Record<string, unknown> = {}) {
  await C.riskEvents().add({ uid, type, level, detail, status: "open", at: FieldValue.serverTimestamp() });
  await db.runTransaction(async (tx) => {
    const r = await tx.get(C.risk(uid));
    const cur = r.get("level") ?? "low";
    tx.set(C.risk(uid), { uid, level: RANK[level] > RANK[cur] ? level : cur, reasons: FieldValue.arrayUnion(type), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}
