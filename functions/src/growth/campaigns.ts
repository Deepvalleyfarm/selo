/**
 * Growth campaigns and benefits. Targets are commercial results only: revenue-generating referrals (people who
 * completed settled transactions), network contribution, or completed network transactions. Never sign-ups.
 *
 * Reward types:
 *   credit            reward credits (any eligible category)
 *   free_delivery     credits usable only on delivery and parcel charges
 *   promotion_credit  credits usable only on Boosts / Feed Stories (promotional visibility)
 *   fee_discount      a % of the member's own platform fees returned as credits for N days (the subscription / service-fee
 *                     discount for sellers and restaurants; capped per grant)
 * Each member can claim a campaign once (growthGrants/{campaign_uid} is created with tx.create); every grant is costed
 * against the campaign budget.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { db } from "../config";
import { notify } from "../util";
import { monthKey, type Category, type GrowthRole } from "./core";
import { addLot, growthConfig, growthRoleOf, totalsMove, walletMove } from "./store";

export type Metric = "revenue_clients" | "network_contribution" | "network_transactions";
export type RewardType = "credit" | "free_delivery" | "promotion_credit" | "fee_discount";
export interface Campaign {
  name: string; description: string; roles: GrowthRole[]; metric: Metric; targetRole: GrowthRole | null; target: number;
  reward: { type: RewardType; amountNgwee?: number; pct?: number; days?: number; capNgwee?: number };
  budgetNgwee: number; spentNgwee: number; startAt: Timestamp; endAt: Timestamp; status: "active" | "paused" | "ended";
}

export function campaignProblems(c: Partial<Campaign>): string[] {
  const p: string[] = [];
  if (!c.name || c.name.length < 3) p.push("Give the campaign a name.");
  if (!["revenue_clients", "network_contribution", "network_transactions"].includes(String(c.metric))) p.push("Choose what the campaign measures.");
  if (!(Number(c.target) > 0)) p.push("Set a target above zero.");
  if (!c.roles?.length) p.push("Choose at least one account type.");
  const r = c.reward;
  if (!r || !["credit", "free_delivery", "promotion_credit", "fee_discount"].includes(r.type)) p.push("Choose a reward.");
  else if (r.type === "fee_discount") { if (!(Number(r.pct) > 0 && Number(r.pct) <= 100)) p.push("Discount must be 1–100%."); if (![7, 14, 30, 60, 90, 180, 365].includes(Number(r.days))) p.push("Discount period must be 7, 14, 30, 60, 90 days, 6 or 12 months."); if (!(Number(r.capNgwee) > 0)) p.push("Set a maximum discount value per member."); }
  else if (!(Number(r.amountNgwee) > 0)) p.push("Set the credit amount.");
  if (!(Number(c.budgetNgwee) > 0)) p.push("Set a campaign budget.");
  const unit = r?.type === "fee_discount" ? Number(r.capNgwee ?? 0) : Number(r?.amountNgwee ?? 0);
  if (unit > Number(c.budgetNgwee ?? 0)) p.push("One reward costs more than the whole budget.");
  if (c.startAt && c.endAt && c.endAt.toMillis() <= c.startAt.toMillis()) p.push("The end date must be after the start date.");
  return p;
}

const RESTRICT: Record<RewardType, Category[] | null> = { credit: null, free_delivery: ["delivery", "parcel"], promotion_credit: ["promotion"], fee_discount: null };

/** Progress of every member for one campaign. */
export async function progressFor(cid: string, c: Campaign): Promise<Map<string, number>> {
  const start = c.startAt, out = new Map<string, number>();
  if (c.metric === "revenue_clients") {
    const atts = await db.collection("growthAttributions").where("at", ">=", start).limit(5000).get();
    const refs = atts.docs.filter((d) => !c.targetRole || d.get("role") === c.targetRole);
    for (let i = 0; i < refs.length; i += 100) {
      const profs = await db.getAll(...refs.slice(i, i + 100).map((d) => db.doc(`growthProfiles/${d.id}`)));
      profs.forEach((p, k) => { if (p.get("revenueGenerating") && (p.get("revenueGeneratingAt") as Timestamp)?.toMillis() <= c.endAt.toMillis()) {
        const s = refs[i + k].get("sponsorUid"); out.set(s, (out.get(s) ?? 0) + 1); } });
    }
  } else {
    const calcs = await db.collection("growthCalcs").where("at", ">=", start).where("at", "<=", c.endAt).limit(10000).get();
    for (const d of calcs.docs) for (const s of (d.get("sponsorsL1") ?? []) as string[])
      out.set(s, (out.get(s) ?? 0) + (c.metric === "network_contribution" ? Number(d.get("contribution.eligibleNgwee") ?? 0) : 1));
  }
  void cid;
  return out;
}

export async function runCampaigns() {
  const cfg = await growthConfig(true);
  if (!cfg.enabled || !cfg.campaignsEnabled) return { campaigns: 0, grants: 0 };
  const now = Timestamp.now();
  const live = await db.collection("growthCampaigns").where("status", "==", "active").get();
  let grants = 0;
  for (const cd of live.docs) {
    const c = cd.data() as Campaign;
    if (c.startAt.toMillis() > now.toMillis()) continue;
    if (c.endAt.toMillis() < now.toMillis() - 86_400_000) { await cd.ref.update({ status: "ended" }); continue; }
    const prog = await progressFor(cd.id, c);
    const batch = db.batch();
    let n = 0;
    for (const [uid, v] of prog) { batch.set(db.doc(`growthCampaignProgress/${cd.id}_${uid}`), { campaignId: cd.id, uid, progress: v, target: c.target, updatedAt: FieldValue.serverTimestamp() }, { merge: true }); if (++n >= 450) break; }
    await batch.commit();
    if (!cfg.accrualEnabled) continue; // emergency switch: no new campaign rewards
    for (const [uid, v] of prog) if (v >= c.target && await grant(cd.id, uid)) grants++;
  }
  return { campaigns: live.size, grants };
}

/** Award a campaign to one member, once, within budget. */
export async function grant(cid: string, uid: string): Promise<boolean> {
  const cfg = await growthConfig();
  const user = (await db.doc(`users/${uid}`).get()).data();
  if (!user || String(user.accountStatus).toUpperCase() !== "ACTIVE") return false;
  if (String(user.currency ?? "ZMW") !== "ZMW") return false; // campaigns are budgeted in kwacha: Zambian members only
  const risk = String((await db.doc(`growthRisk/${uid}`).get()).get("level") ?? "low");
  const role = growthRoleOf(user);
  const ok = await db.runTransaction(async (tx) => {
    const [cs, gs] = await Promise.all([tx.get(db.doc(`growthCampaigns/${cid}`)), tx.get(db.doc(`growthGrants/${cid}_${uid}`))]);
    const c = cs.data() as Campaign | undefined;
    if (!c || gs.exists || c.status !== "active" || !c.roles.includes(role)) return false;
    const r = c.reward;
    const cost = r.type === "fee_discount" ? Number(r.capNgwee) : Number(r.amountNgwee);
    if (Number(c.spentNgwee ?? 0) + cost > c.budgetNgwee) { tx.update(cs.ref, { budgetExhaustedAt: FieldValue.serverTimestamp() }); return false; }
    const held = cfg.risk.holdLevels.includes(risk as any);
    tx.update(cs.ref, { spentNgwee: FieldValue.increment(cost), grants: FieldValue.increment(1) });
    const base = { campaignId: cid, campaignName: c.name, uid, type: r.type, costNgwee: cost, createdAt: FieldValue.serverTimestamp() };
    if (r.type === "fee_discount") {
      tx.create(gs.ref, { ...base, pct: r.pct, days: r.days, capNgwee: r.capNgwee, usedNgwee: 0, status: held ? "held" : "active",
        validUntil: Timestamp.fromMillis(Date.now() + Number(r.days) * 86_400_000) });
    } else if (held) {
      tx.create(gs.ref, { ...base, amountNgwee: r.amountNgwee, status: "held" });
    } else {
      tx.create(gs.ref, { ...base, amountNgwee: r.amountNgwee, status: "issued" });
      walletMove(tx, uid, "CAMPAIGN", { available: Number(r.amountNgwee), lifetime: Number(r.amountNgwee) }, { campaignId: cid, grantId: gs.ref.id });
      addLot(tx, uid, Number(r.amountNgwee), cfg.rewardExpiryDays, { source: "campaign", campaignId: cid, grantId: gs.ref.id }, RESTRICT[r.type]);
      totalsMove(tx, monthKey(Date.now()), { campaignNgwee: Number(r.amountNgwee) });
    }
    return true;
  });
  if (ok) await notify(uid, "Campaign reward unlocked", "You reached a Growth Network campaign target. See Subscription Benefits in My Growth Network.", "GROWTH", "selo://growth").catch(() => undefined);
  return ok;
}

/** Active fee-discount grant for a merchant (used at accrual to return part of their own platform fees as credits). */
export async function activeFeeDiscount(uid: string) {
  const q = await db.collection("growthGrants").where("uid", "==", uid).where("type", "==", "fee_discount").where("status", "==", "active").limit(5).get();
  return q.docs.find((d) => (d.get("validUntil") as Timestamp).toMillis() > Date.now() && Number(d.get("usedNgwee") ?? 0) < Number(d.get("capNgwee") ?? 0)) ?? null;
}
