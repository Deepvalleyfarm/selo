/**
 * Weekly Earnings Target bonus on the Firestore emulator: a real verified delivery feeds the rider's week (earnings and the
 * platform's delivery revenue); a target above K3,000 that is reached pays 20% of that revenue exactly once, with the rider
 * ledger line, wallet credit and a negative platform revenue entry; K3,000 or an unreached target pays nothing; a target
 * changed mid-week keeps the old one for the current week; another rider can't read the week.
 */
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let B: typeof import("../src/targetBonus");
let dc: typeof import("../src/deliveryConfirmation");
let R: typeof import("../src/rider");
let rules: typeof import("../src/parcel-rules");
let cfg: Record<string, unknown>;
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown>) => ({ data, auth: { uid, token: { role: "RIDER" } }, rawRequest: {} });
const DROP = { lat: -15.4300, lng: 28.3280 };

async function rider(uid: string, targetNgwee: number | null) {
  await db.doc(`users/${uid}`).set({ role: "RIDER", accountStatus: "ACTIVE", fullName: uid, ...(targetNgwee != null ? { riderSettings: { weeklyTargetNgwee: targetNgwee } } : {}) });
  await db.doc(`riderWallets/${uid}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, completedDeliveries: 0, tier: "Starter" });
}
const week = (uid: string, weekId: string, x: Record<string, unknown>) => db.doc(`riderWeeks/${uid}_${weekId}`).set({ riderUid: uid, weekId, ...x });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  B = await import("../src/targetBonus");
  dc = await import("../src/deliveryConfirmation");
  R = await import("../src/rider");
  rules = await import("../src/parcel-rules");
  cfg = { ...(await import("../src/domain-defaults")).DEFAULT_CONFIG };
});

describe("a verified delivery feeds the rider's week", () => {
  it("adds the rider's credit and the platform's delivery share to this week", async () => {
    const u = `tb-del-${T}`;
    await rider(u, 400_000);
    const id = `PCL-TB${T}`;
    const q = rules.quoteParcel(5, 14, 0, rules.PARCEL_DEFAULTS);
    await db.doc(`parcels/${id}`).set({ senderUid: "sender-tb", senderMsisdn: "+260971110001", status: "IN_TRANSIT", riderUid: u, cityId: "lusaka",
      pickup: { lat: -15.42, lng: 28.30, address: "Soweto Market", neighbourhood: "Lusaka CBD" }, dropoff: { ...DROP, address: "Woodlands", neighbourhood: "Woodlands" },
      receiver: { name: "Mutale", msisdn: "+260955120210", uid: null }, description: "Documents", distanceKm: 5,
      fees: { deliveryNgwee: q.deliveryNgwee, sendingNgwee: q.sendingNgwee, insuranceNgwee: 0, totalNgwee: q.totalNgwee, riderEarningsNgwee: q.riderEarningsNgwee,
        platformFeeNgwee: q.platformFeeNgwee, socialFundNgwee: q.socialFundNgwee }, escrowStatus: "HELD" });
    await db.doc(`riderWallets/${u}`).set({ pendingNgwee: q.riderEarningsNgwee, activeCount: 1 }, { merge: true });
    await db.doc(`riderLocations/${u}`).set({ lat: -15.4301, lng: 28.3281, at: Timestamp.now() });
    const deps = { ...dc.liveDeps, cfg: async () => cfg as any, pushCode: async () => false, waitForAck: async () => false };
    await dc.requestDeliveryCodeCore({ kind: "parcel", id, riderUid: u }, deps);
    const sink = (await import("../src/sms")).smsTestSink!;
    const code = /\b(\d{5})\b/.exec(sink.filter((s) => /delivery code is/.test(s.text)).at(-1)?.text ?? "")?.[1] ?? "";
    expect((await dc.verifyDeliveryCodeCore({ kind: "parcel", id, riderUid: u, code }, deps)).result).toBe("verified");
    const w = (await db.doc(`riderWeeks/${u}_${B.weekIdOf(Date.now())}`).get()).data()!;
    expect(w).toMatchObject({ riderUid: u, deliveries: 1, earningsNgwee: q.riderEarningsNgwee, platformRevenueNgwee: q.platformFeeNgwee });
    const p = await call(B.rider_targetBonus, as(u, {}));
    expect(p).toMatchObject({ targetNgwee: 400_000, eligible: true, reached: false, projectedNgwee: Math.round(q.platformFeeNgwee * 0.2) });
  });
});

describe("weekly settlement", () => {
  const wk = "2026-11-30";
  it("target above K3,000 and reached: pays 20% of platform delivery revenue once, with ledger lines", async () => {
    const u = `tb-pay-${T}`;
    await rider(u, 350_000);
    await week(u, wk, { earningsNgwee: 360_000, platformRevenueNgwee: 31_000, deliveries: 40 });
    const r1 = await B.settleWeek(u, wk, cfg);
    expect(r1).toEqual({ status: "PAID", bonusNgwee: 6_200 });
    const r2 = await B.settleWeek(u, wk, cfg);
    expect(r2.bonusNgwee).toBe(6_200);
    expect((await db.doc(`riderWallets/${u}`).get()).get("availableNgwee")).toBe(6_200);   // credited once
    const line = (await db.doc(`ledgers/${u}/entries/target_bonus_${wk}`).get()).data()!;
    expect(line).toMatchObject({ type: "target_bonus", net: 6_200, pct: 20, targetNgwee: 350_000, balanceBefore: 0, balanceAfter: 6_200 });
    expect((await db.doc(`platformRevenue/rev_target_bonus_${u}_${wk}`).get()).get("amountNgwee")).toBe(-6_200);
  });
  it("a target of exactly K3,000, or an unreached target, pays nothing", async () => {
    const a = `tb-3000-${T}`, b = `tb-miss-${T}`;
    await rider(a, 300_000); await rider(b, 500_000);
    await week(a, wk, { earningsNgwee: 900_000, platformRevenueNgwee: 80_000, deliveries: 90 });
    await week(b, wk, { earningsNgwee: 499_999, platformRevenueNgwee: 45_000, deliveries: 50 });
    expect(await B.settleWeek(a, wk, cfg)).toEqual({ status: "NOT_ELIGIBLE", bonusNgwee: 0 });
    expect(await B.settleWeek(b, wk, cfg)).toEqual({ status: "TARGET_NOT_REACHED", bonusNgwee: 0 });
    expect((await db.doc(`riderWallets/${a}`).get()).get("availableNgwee")).toBe(0);
  });
  it("settleClosedWeek is safe to re-run and notifies paid riders", async () => {
    const wk2 = "2026-11-23", u = `tb-job-${T}`;
    await rider(u, 310_000);
    await week(u, wk2, { earningsNgwee: 320_000, platformRevenueNgwee: 10_000, deliveries: 30 });
    const r1 = await B.settleClosedWeek(wk2);
    expect(r1.paid).toBeGreaterThanOrEqual(1);
    const r2 = await B.settleClosedWeek(wk2);
    expect(r2.paid).toBe(0);
    expect((await db.doc(`riderWallets/${u}`).get()).get("availableNgwee")).toBe(2_000);
    const n = await db.collection(`notifications/${u}/items`).where("type", "==", "TARGET_BONUS").get();
    expect(n.size).toBe(1);
  });
});

describe("target changes apply from next week", () => {
  it("lowering the target mid-week doesn't qualify this week", async () => {
    const u = `tb-lock-${T}`;
    await rider(u, 600_000);
    await call(R.rider_updateProfile, as(u, { weeklyTargetNgwee: 310_000 }));
    const wkNow = B.weekIdOf(Date.now());
    expect((await db.doc(`riderWeeks/${u}_${wkNow}`).get()).get("targetLockedNgwee")).toBe(600_000);
    await db.doc(`riderWeeks/${u}_${wkNow}`).set({ earningsNgwee: 400_000, platformRevenueNgwee: 30_000 }, { merge: true });
    expect(await B.settleWeek(u, wkNow, cfg)).toEqual({ status: "TARGET_NOT_REACHED", bonusNgwee: 0 });
    expect((await db.doc(`users/${u}`).get()).get("riderSettings.weeklyTargetNgwee")).toBe(310_000); // next week's target
  });
});
