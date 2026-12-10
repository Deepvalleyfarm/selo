/** Growth Network lifecycle (emulator): attribution, qualification, commissions, wallet, redemption, reversals, fraud, admin. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/growth/engine"); let AT: typeof import("../src/growth/attribution"); let ST: typeof import("../src/growth/store");
let U: typeof import("../src/growth/user"); let AD: typeof import("../src/growth/admin"); let CP: typeof import("../src/growth/campaigns");
const P = `g${Date.now().toString(36)}`;
const id = (s: string) => `${P}_${s}`;
const as = (fn: any, uid: string, data: unknown = {}, role = "BUYER") => fn.run({ data, auth: { uid, token: { role } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const admin = (fn: any, data: unknown, role = "super_admin") => fn.run({ data, auth: { uid: "adm", token: { admin: role, email: "boss@selo.test" } }, rawRequest: {} });

async function user(name: string, role = "BUYER", extra: Record<string, unknown> = {}) {
  const uid = id(name);
  await db.doc(`users/${uid}`).set({ role, fullName: `${name} Banda`, msisdn: `+26097${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`, accountStatus: "ACTIVE",
    createdAt: Timestamp.now(), ...extra });
  await ST.ensureProfile(uid);
  return uid;
}
const code = async (uid: string) => (await db.doc(`growthProfiles/${uid}`).get()).get("code") as string;
const enrol = async (uid: string) => { const cfg = await ST.growthConfig(true); await as(U.growth_enrol, uid, { accept: true, termsVersion: cfg.termsVersion }); };
const wallet = async (uid: string) => (await db.doc(`growthWallets/${uid}`).get()).data() ?? {};
async function setConfig(c: Record<string, unknown>) { await db.doc("growthConfig/main").set(c, { merge: true }); ST.clearGrowthCache(); }

/** A completed marketplace order with K116 of platform fees on a K1,000 collection (eligible contribution K74.50). */
async function completedOrder(name: string, buyer: string, seller: string, extra: Record<string, unknown> = {}) {
  const oid = id(name);
  const o = { buyerUid: buyer, sellerUid: seller, state: "COMPLETED", totalNgwee: 100_000, deliveryNgwee: 0, riderUid: null, ...extra };
  await db.doc(`orders/${oid}`).set(o);
  await db.doc(`platformRevenue/rev_${oid}`).set({ source: "order_fees", orderId: oid, amountNgwee: 11_600 });
  return { oid, o };
}
const settle = async (oid: string, o: Record<string, unknown>) => { for (const s of await E.orderSources(oid, o)) await E.accrue(s); };
const commissionsFor = async (calc: string) => (await db.collection("growthCommissions").where("calcId", "==", calc).get()).docs.map((d) => d.data());

let A: string, B: string, Cc: string, S1: string, S2: string;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  ST = await import("../src/growth/store"); E = await import("../src/growth/engine"); AT = await import("../src/growth/attribution");
  U = await import("../src/growth/user"); AD = await import("../src/growth/admin"); CP = await import("../src/growth/campaigns");
  await db.doc("growthConfig/main").delete(); await db.doc("growthTotals/main").delete();
  await setConfig({ accrualEnabled: true, settlementDelayHours: 0, totalBudgetNgwee: 5_000_000, monthlyBudgetNgwee: 500_000, manualReviewAboveNgwee: 100_000 });
});

describe("attribution", () => {
  it("1. buyer refers buyer through a code; attribution is permanent and can't be switched", async () => {
    A = await user("ann"); B = await user("ben");
    expect(await AT.attachSponsor(B, { code: await code(A) })).toBe(A);
    const other = await user("oscar");
    expect(await AT.attachSponsor(B, { code: await code(other) })).toBeNull(); // sponsor switching
    expect((await db.doc(`growthAttributions/${B}`).get()).get("sponsorUid")).toBe(A);
    expect((await db.doc(`growthProfiles/${A}`).get()).get("counts.direct")).toBe(1);
  });
  it("14. self-referral and unknown or disabled codes don't attach (and never block sign-up)", async () => {
    const me = await user("self");
    expect(await AT.attachSponsor(me, { code: await code(me) })).toBeNull();
    expect(await AT.attachSponsor(await user("nobody"), { code: "SNZZZZZZ" })).toBeNull();
    expect((await db.collection("growthRiskEvents").where("uid", "==", me).get()).docs.map((d) => d.get("type"))).toContain("self_referral_attempt");
  });
  it("15/28. an existing account can't be re-attributed; a phone invite works on any device", async () => {
    const old = await user("old", "BUYER", { createdAt: Timestamp.fromMillis(Date.now() - 3 * 86_400_000) });
    expect(await AT.attachSponsor(old, { code: await code(A) })).toBeNull();
    const msisdn = `+2609771${String(Date.now()).slice(-5)}`;
    expect((await as(AT.growth_invite, A, { msisdn })).ok).toBe(true);
    expect((await as(AT.growth_invite, await user("rival"), { msisdn })).ok).toBe(false); // first invitation wins
    Cc = id("cara");
    await db.doc(`users/${Cc}`).set({ role: "BUYER", fullName: "Cara Phiri", msisdn, accountStatus: "ACTIVE", createdAt: Timestamp.now() });
    expect(await AT.attachSponsor(Cc, { deviceId: "another-phone" })).toBe(A);
    expect((await db.doc(`growthAttributions/${Cc}`).get()).get("source")).toBe("invite");
  });
});

describe("commissions", () => {
  it("11. registration without a purchase earns nothing", async () => {
    const s = await as(U.growth_overview, A);
    expect(s.commissions.PENDING.count).toBe(0);
    expect(s.stats.revenueClients).toBe(0);
  });
  it("a sponsor who hasn't accepted the programme rules doesn't earn", async () => {
    S1 = await user("shop1", "SELLER");
    const { oid, o } = await completedOrder("o-notenrolled", B, S1);
    await settle(oid, o);
    expect((await db.doc(`growthCalcs/order_${oid}`).get()).get("lines")[0].skipped).toBe("not_enrolled");
  });
  it("prompt example: direct 5% of the eligible contribution, second level off until legally approved", async () => {
    await enrol(A);
    const D = await user("dan"); await enrol(D);
    void D;
    const { oid, o } = await completedOrder("o1", B, S1);
    await settle(oid, o);
    const c = await commissionsFor(`order_${oid}`);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ beneficiaryUid: A, level: 1, amountNgwee: 372, status: "PENDING", eligibleNgwee: 7_450 });
    const calc = (await db.doc(`growthCalcs/order_${oid}`).get()).data()!;
    expect(calc.paidNgwee).toBeLessThanOrEqual(calc.poolNgwee);
    expect(calc.retainedNgwee).toBe(7_450 - 372);
    expect((await wallet(A)).pendingNgwee).toBe(372);
  });
  it("10. second-level referral earns 2% once level 2 is switched on", async () => {
    await setConfig({ level2Enabled: true, legalReview: { level2Approved: true } });
    const E1 = await user("eve"); expect(await AT.attachSponsor(E1, { code: await code(B) })).toBe(B); await enrol(B);
    const { oid, o } = await completedOrder("o-l2", E1, S1);
    await settle(oid, o);
    const c = await commissionsFor(`order_${oid}`);
    expect(c.map((x) => [x.beneficiaryUid, x.level, x.amountNgwee]).sort()).toEqual([[A, 2, 149], [B, 1, 372]].sort());
  });
  it("23. two simultaneous settlements of the same order give one set of commissions", async () => {
    const { oid, o } = await completedOrder("o-race", Cc, S1);
    const srcs = await E.orderSources(oid, o);
    await Promise.allSettled([E.accrue(srcs[0]), E.accrue(srcs[0]), E.accrue(srcs[0])]);
    expect(await commissionsFor(`order_${oid}`)).toHaveLength(1);
  });
  it("4/5. seller refers seller and buyer; a sponsor who is a party to the sale earns nothing from it", async () => {
    await enrol(S1);
    S2 = await user("shop2", "SELLER"); expect(await AT.attachSponsor(S2, { code: await code(S1) })).toBe(S1);
    const buyer = await user("bob"); expect(await AT.attachSponsor(buyer, { code: await code(S1) })).toBe(S1);
    const a = await completedOrder("o-s2", buyer, S2); await settle(a.oid, a.o);
    expect((await commissionsFor(`order_${a.oid}`)).filter((x) => x.beneficiaryUid === S1)).toHaveLength(1); // one reward even though S1 sponsors both sides
    const b = await completedOrder("o-self", buyer, S1); await settle(b.oid, b.o);
    expect((await commissionsFor(`order_${b.oid}`)).filter((x) => x.beneficiaryUid === S1)).toHaveLength(0);
  });
  it("6/9. rider referrals qualify only after 5 genuine deliveries", async () => {
    const R1 = await user("rider1", "RIDER"); const R2 = await user("rider2", "RIDER"); await enrol(R1);
    expect(await AT.attachSponsor(R2, { code: await code(R1) })).toBe(R1);
    const sender = await user("sender");
    for (let i = 0; i < 5; i++) {
      const pid = id(`p${i}`);
      const p = { senderUid: sender, riderUid: R2, status: "COMPLETED", fees: { totalNgwee: 6_000 } };
      await db.doc(`parcels/${pid}`).set(p);
      await db.doc(`platformRevenue/rev_release_parcel_${pid}`).set({ source: "parcel_fees", orderId: pid, amountNgwee: 4_000, breakdown: { insurance: 0 } });
      for (const s of await E.parcelSources(pid, p)) await E.accrue(s);
    }
    const mine = (await db.collection("growthCommissions").where("beneficiaryUid", "==", R1).get()).docs;
    expect(mine).toHaveLength(1); // only the 5th delivery
    expect((await db.doc(`growthProfiles/${R2}`).get()).get("revenueGenerating")).toBe(true);
  });
  it("8/24. restaurant refers restaurant; a chain's branches are one referral (the owner)", async () => {
    const R1 = await user("resto1", "SELLER", { businessType: "restaurant" }); await enrol(R1);
    const R2 = await user("resto2", "SELLER", { businessType: "restaurant" }); expect(await AT.attachSponsor(R2, { code: await code(R1) })).toBe(R1);
    await db.doc(`orgs/${id("org2")}`).set({ ownerUid: R2, status: "active", kind: "restaurant" });
    for (const br of ["b1", "b2"]) { const x = await completedOrder(`o-${br}`, await user(`diner${br}`), R2, { orgId: id("org2"), branchId: br }); await settle(x.oid, x.o); }
    const c = (await db.collection("growthCommissions").where("beneficiaryUid", "==", R1).get()).docs.map((d) => d.data());
    expect(c.every((x) => x.category === "restaurant" && x.actor === "merchant")).toBe(true);
    expect((await db.doc(`growthProfiles/${R1}`).get()).get("counts.direct")).toBe(1);
  });
  it("22. a transaction with no positive contribution earns nothing", async () => {
    const oid = id("o-tiny");
    const o = { buyerUid: B, sellerUid: S1, state: "COMPLETED", totalNgwee: 100_000, deliveryNgwee: 0 };
    await db.doc(`platformRevenue/rev_${oid}`).set({ source: "order_fees", orderId: oid, amountNgwee: 500 });
    await settle(oid, o);
    expect(await commissionsFor(`order_${oid}`)).toHaveLength(0);
  });
  it("16. a connected buyer and seller trading repeatedly are held for review", async () => {
    await setConfig({ risk: { pairTxPerWeek: 3 } });
    const buyer = await user("loop-b"); const seller = await user("loop-s", "SELLER");
    await AT.attachSponsor(buyer, { code: await code(A) }); await AT.attachSponsor(seller, { code: await code(A) });
    for (let i = 0; i < 3; i++) { const x = await completedOrder(`o-loop${i}`, buyer, seller); await settle(x.oid, x.o); }
    const last = await commissionsFor(`order_${id("o-loop2")}`);
    expect(last.every((x) => x.status === "HELD_REVIEW" && x.holdReason === "repeat_connected_pair")).toBe(true);
    await setConfig({ risk: { pairTxPerWeek: 5 } });
  });
  it("emergency switch stops new commissions but still tracks activity", async () => {
    await admin(AD.admin_growthEmergency, { accrualEnabled: false, reason: "Testing the emergency switch" }, "finance");
    const x = await completedOrder("o-paused", B, S1); await settle(x.oid, x.o);
    expect(await commissionsFor(`order_${x.oid}`)).toHaveLength(0);
    expect((await db.doc(`growthCalcs/order_${x.oid}`).get()).get("lines").every((l: any) => l.skipped === "programme_paused")).toBe(true);
    await expect(admin(AD.admin_growthEmergency, { accrualEnabled: true, reason: "Resuming after the test" }, "finance")).rejects.toThrow(/Super Admin/);
    await admin(AD.admin_growthEmergency, { accrualEnabled: true, reason: "Resuming after the test" });
  });
});

describe("wallet, redemption and reversals", () => {
  it("approval moves pending to available as an expiring lot", async () => {
    const r = await E.runApprovals();
    expect(r.approved).toBeGreaterThan(0);
    const w = await wallet(A);
    expect(w.availableNgwee).toBeGreaterThanOrEqual(372 + 149);
    // what's still pending is only the rewards held for review (the repeat buyer/seller pair)
    const held = (await db.collection("growthCommissions").where("beneficiaryUid", "==", A).where("status", "==", "HELD_REVIEW").get()).docs.reduce((s, d) => s + d.get("amountNgwee"), 0);
    expect(w.pendingNgwee).toBe(held);
  });
  it("26/20. credits pay part of an order; the same checkout can't reserve twice; two orders can't overspend", async () => {
    const before = (await wallet(A)).availableNgwee;
    const r1 = await ST.reserveCredits(A, "order", id("chk1"), "product", 600);
    expect(r1).toBe(300); // capped at 50% of the order
    expect(await ST.reserveCredits(A, "order", id("chk1"), "product", 600)).toBe(300);
    const [x, y] = await Promise.all([ST.reserveCredits(A, "order", id("chk2"), "product", 100_000), ST.reserveCredits(A, "order", id("chk3"), "product", 100_000)]);
    expect(r1 + x + y).toBeLessThanOrEqual(before);
    const w = await wallet(A);
    expect(w.availableNgwee).toBe(before - r1 - x - y);
    expect(w.reservedNgwee).toBe(r1 + x + y);
    await ST.releaseRedemption("order", id("chk2"), "test"); await ST.releaseRedemption("order", id("chk3"), "test");
    await ST.finaliseRedemption("order", id("chk1"));
    expect((await wallet(A)).redeemedNgwee).toBe(300);
  });
  it("27. a refunded order gives the credits back to the rewards wallet, not as cash", async () => {
    const before = (await wallet(A)).availableNgwee;
    await ST.releaseRedemption("order", id("chk1"), "order refunded");
    const w = await wallet(A);
    expect(w.availableNgwee).toBe(before + 300);
    expect(w.redeemedNgwee).toBe(0);
    expect((await db.doc(`growthRedemptions/order_${id("chk1")}`).get()).get("status")).toBe("RESTORED");
  });
  it("12/13. refund after approval reverses the reward; spent credits become debt offset from future rewards", async () => {
    const x = await completedOrder("o-refund", Cc, S1); await settle(x.oid, x.o);
    const [c] = await commissionsFor(`order_${x.oid}`);
    await E.approve(`order_${x.oid}_${A}`);
    // spend almost everything
    const avail = (await wallet(A)).availableNgwee;
    await setConfig({ redemption: { maxPctOfOrder: 100 } });
    await ST.reserveCredits(A, "order", id("spend"), "product", avail); await ST.finaliseRedemption("order", id("spend"));
    await E.reverseSource(`order_${x.oid}`, "the order was refunded");
    const w = await wallet(A);
    expect(w.availableNgwee).toBe(0);
    expect(w.debtNgwee).toBe(c.amountNgwee);
    expect((await db.doc(`growthCalcs/order_${x.oid}`).get()).get("reversed")).toBe(true);
    await settle(x.oid, x.o); // a second settlement can't create new commissions
    expect((await commissionsFor(`order_${x.oid}`)).every((d) => d.status === "REVERSED")).toBe(true);
    // the next approved reward settles the debt first
    const y = await completedOrder("o-after", B, S2); await settle(y.oid, y.o); await E.runApprovals();
    expect((await wallet(A)).debtNgwee).toBeLessThan(c.amountNgwee);
    await setConfig({ redemption: { maxPctOfOrder: 50 } });
  });
  it("18/19. there is no way to withdraw or transfer credits", async () => {
    const fns = Object.keys(await import("../src/growth"));
    // Territory Partner referral commissions are a separate, cash-paid category (tp.* buckets), never marketplace credits.
    const tpCash = ["growth_tpPayoutRequest", "admin_tpPayout_decide"];
    expect(fns.filter((f) => /withdraw|transfer|cashout|payout/i.test(f) && !tpCash.includes(f))).toEqual([]);
  });
  it("21. a campaign stops at its budget and each member claims it once", async () => {
    const cid = (await admin(AD.admin_growthCampaignSave, { reason: "Test campaign", campaign: { name: "Bring 1 active buyer", roles: ["BUYER"], metric: "revenue_clients",
      target: 1, reward: { type: "credit", amountNgwee: 1_000 }, budgetNgwee: 1_000, startAt: Date.now() - 86_400_000, endAt: Date.now() + 86_400_000 } }, "operations")).id;
    await admin(AD.admin_growthCampaignStatus, { id: cid, status: "active", reason: "Start the test campaign" }, "operations");
    expect(await CP.grant(cid, A)).toBe(true);
    expect(await CP.grant(cid, A)).toBe(false);
    expect(await CP.grant(cid, B)).toBe(false); // budget used
    expect((await db.doc(`growthCampaigns/${cid}`).get()).get("spentNgwee")).toBe(1_000);
    await admin(AD.admin_growthCampaignStatus, { id: cid, status: "ended", reason: "Test finished" }, "operations");
  });
  it("the ledger reconciles with every wallet", async () => {
    const r = await E.reconcile();
    const mine = (r.exceptions as any[]).filter((e) => String(e.uid).startsWith(P));
    expect(mine).toEqual([]);
  });
});

describe("admin controls", () => {
  it("17. attribution corrections are Super-Admin only, audited, and can't create loops", async () => {
    await expect(admin(AD.admin_growthCorrectSponsor, { uid: A, sponsorUid: B, reason: "Correcting after dispute #42" }, "finance")).rejects.toThrow(/Super Admin/);
    await expect(admin(AD.admin_growthCorrectSponsor, { uid: A, sponsorUid: B, reason: "Correcting after dispute #42" })).rejects.toThrow(/loop/);
    const X = await user("xavier");
    await admin(AD.admin_growthCorrectSponsor, { uid: Cc, sponsorUid: X, reason: "Proven dispute: Cara was invited by Xavier" });
    expect((await db.doc(`growthProfiles/${Cc}`).get()).get("ancestors")[0]).toBe(X);
    expect((await db.collection("growthAttributionCorrections").where("uid", "==", Cc).get()).size).toBe(1);
    expect((await db.collection("growthAudit").where("action", "==", "attribution.correct").get()).size).toBeGreaterThan(0);
  });
  it("configuration that could pay more than the pool is rejected", async () => {
    await expect(admin(AD.admin_growthConfigSave, { reason: "Raise rates a lot", config: { categories: { product: { l1Pct: 30 } } } })).rejects.toThrow(/reward allocation/);
    await expect(admin(AD.admin_growthConfigSave, { reason: "x", config: {} })).rejects.toThrow(/reason/);
  });
  it("manual adjustments need finance, a reason, and are idempotent", async () => {
    await expect(admin(AD.admin_growthAdjust, { uid: B, amountNgwee: 500, reason: "Goodwill credit" }, "operations")).rejects.toThrow();
    const before = (await wallet(B)).availableNgwee ?? 0;
    await admin(AD.admin_growthAdjust, { uid: B, amountNgwee: 500, reason: "Goodwill credit for a late delivery", idempotencyKey: id("adj1") }, "finance");
    await admin(AD.admin_growthAdjust, { uid: B, amountNgwee: 500, reason: "Goodwill credit for a late delivery", idempotencyKey: id("adj1") }, "finance");
    expect((await wallet(B)).availableNgwee).toBe(before + 500);
  });
  it("members see only a privacy-limited view of their network", async () => {
    const n = await as(U.growth_network, A, {});
    expect(n.members.length).toBeGreaterThan(0);
    expect(JSON.stringify(n)).not.toMatch(/\+2609/);
    expect(n.members.every((m: any) => !String(m.name).includes("Banda"))).toBe(true); // surname reduced to an initial
    await FieldValue.serverTimestamp();
  });
});
