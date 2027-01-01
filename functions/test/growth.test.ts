import { describe, expect, it } from "vitest";
import {
  bucket, clawback, configProblems, consumeLots, contribution, distribute, generatesCommission, GROWTH_DEFAULTS, newCode, normaliseCode, offsetDebt,
  qualification, redeemable, series, tierFor, withDefaults, type ChainMember,
} from "../src/growth/core";

const cfg = withDefaults({});
const on = withDefaults({ level2Enabled: true, legalReview: { level2Approved: true } });

describe("growth config", () => {
  it("defaults are valid, safe and paused for money", () => {
    expect(configProblems(cfg)).toEqual([]);
    expect(cfg.accrualEnabled).toBe(false);
    expect(cfg.level2Enabled).toBe(false);
    expect(cfg.categories.subscription.enabled).toBe(false);
  });
  it("rejects rates above the pool, unlimited budgets and level 2 without legal review", () => {
    expect(configProblems(withDefaults({ categories: { product: { l1Pct: 25 } } })).join()).toMatch(/more than the reward allocation/);
    expect(configProblems(withDefaults({ allocationCapPct: 80 })).join()).toMatch(/Reward allocation/);
    expect(configProblems(withDefaults({ totalBudgetNgwee: 0 })).join()).toMatch(/unlimited budget/);
    expect(configProblems(withDefaults({ level2Enabled: true })).join()).toMatch(/legal review/);
    expect(configProblems(withDefaults({ maxDepth: 3, legalReview: { level2Approved: true } })).join()).toMatch(/third level/);
    expect(configProblems(withDefaults({ categories: { subscription: { enabled: true, l1Pct: 1 } } })).join()).toMatch(/reward joining/);
    expect(configProblems(withDefaults({ qualification: { RIDER: 0 } })).join()).toMatch(/RIDER/);
  });
  it("merges stored config over defaults", () => {
    const c = withDefaults({ categories: { product: { l1Pct: 4 } } });
    expect(c.categories.product.l1Pct).toBe(4);
    expect(c.categories.product.l2Pct).toBe(GROWTH_DEFAULTS.categories.product.l2Pct);
    expect(c.categories.parcel.l1Pct).toBe(5);
  });
});

describe("eligible contribution", () => {
  it("nets tax, processing, variable cost, pass-through and credits", () => {
    const c = contribution({ revenueNgwee: 11_650, collectedNgwee: 100_000, creditFundedNgwee: 0 }, cfg.costs);
    expect(c.taxNgwee).toBe(1_650); // 16.5% VAT inside K116.50
    expect(c.processingNgwee).toBe(2_500);
    expect(c.variableNgwee).toBe(50);
    expect(c.eligibleNgwee).toBe(11_650 - 1_650 - 2_500 - 50);
  });
  it("a VAT rate saved in Growth settings wins over the default", () => {
    expect(withDefaults({}).costs.vatPct).toBe(16.5);
    expect(contribution({ revenueNgwee: 11_600, collectedNgwee: 0, creditFundedNgwee: 0 }, withDefaults({ costs: { vatPct: 16 } }).costs).taxNgwee).toBe(1_600);
  });
  it("never goes negative; credit-funded value earns nothing", () => {
    expect(contribution({ revenueNgwee: 100, collectedNgwee: 100_000, creditFundedNgwee: 0 }, cfg.costs).eligibleNgwee).toBe(0);
    expect(contribution({ revenueNgwee: 5_000, collectedNgwee: 0, creditFundedNgwee: 5_000 }, cfg.costs).eligibleNgwee).toBe(0);
    expect(contribution({ revenueNgwee: 5_000, collectedNgwee: 0, creditFundedNgwee: 0, passThroughNgwee: 5_000 }, cfg.costs).eligibleNgwee).toBe(0);
  });
});

const m = (uid: string, level: 1 | 2, actor: "customer" | "merchant" | "rider" = "customer", actorUid = "A"): ChainMember => ({ uid, level, actor, actorUid });

describe("pool distribution", () => {
  it("prompt example: K100 contribution, 20% pool, 5% direct and 2% second level", () => {
    const { poolNgwee, allocations } = distribute(10_000, [m("S1", 1), m("S2", 2)], on.categories.product, on);
    expect(poolNgwee).toBe(2_000);
    expect(allocations.map((a) => a.amountNgwee)).toEqual([500, 200]);
  });
  it("level 2 earns nothing until switched on", () => {
    const { allocations } = distribute(10_000, [m("S1", 1), m("S2", 2)], cfg.categories.product, cfg);
    expect(allocations[1]).toMatchObject({ amountNgwee: 0, skipped: "level_disabled" });
  });
  it("scales down so the total never exceeds the pool or the per-transaction cap", () => {
    const rule = { enabled: true, l1Pct: 15, l2Pct: 5, actors: ["customer", "merchant", "rider"] as const };
    const members = [m("a", 1, "customer"), m("b", 2, "customer"), m("c", 1, "merchant", "B"), m("d", 2, "merchant", "B"), m("e", 1, "rider", "C")];
    const r = distribute(100_000, members, { ...rule, actors: [...rule.actors] }, { ...on, allocationCapPct: 20, maxRewardPerTxNgwee: 1_000_000 });
    const total = r.allocations.reduce((s, a) => s + a.amountNgwee, 0);
    expect(total).toBeLessThanOrEqual(r.poolNgwee);
    const capped = distribute(100_000, members, { ...rule, actors: [...rule.actors] }, { ...on, maxRewardPerTxNgwee: 1_000 });
    expect(capped.allocations.reduce((s, a) => s + a.amountNgwee, 0)).toBeLessThanOrEqual(1_000);
  });
  it("no commission on zero or negative contribution", () => {
    expect(distribute(0, [m("S1", 1)], cfg.categories.product, cfg).allocations[0]).toMatchObject({ amountNgwee: 0, skipped: "no_contribution" });
  });
  it("parties to the transaction, ineligible participants and duplicates earn nothing", () => {
    const r = distribute(10_000, [m("SELLER", 1, "customer"), m("X", 1, "rider")], cfg.categories.product, cfg, new Set(["SELLER"]));
    expect(r.allocations[0].skipped).toBe("party_to_transaction");
    expect(r.allocations[1].skipped).toBe("participant_not_eligible");
    const d = distribute(10_000, [m("S", 1, "customer", "A"), m("S", 1, "merchant", "B")], cfg.categories.product, cfg);
    expect(d.allocations.filter((a) => a.amountNgwee > 0)).toHaveLength(1);
  });
  it("drops amounts below the minimum", () => {
    expect(distribute(100, [m("S", 1)], cfg.categories.product, cfg).allocations[0].skipped).toBe("below_minimum");
  });
});

describe("qualification", () => {
  const q = (o: Partial<Parameters<typeof qualification>[0]>) => qualification({ accountStatus: "ACTIVE", settledTx: 0, role: "BUYER", ...o }, cfg, 1_000 * 86_400_000);
  it("registration alone is never revenue-generating", () => {
    expect(q({})).toBe("verified");
    expect(q({ accountStatus: "PENDING_KYC", role: "SELLER" })).toBe("verification_pending");
    expect(q({ settledTx: 1, lastTxAtMs: 999 * 86_400_000 })).toBe("revenue_generating");
    expect(q({ settledTx: 3, role: "RIDER", lastTxAtMs: 999 * 86_400_000 })).toBe("active"); // riders need 5
    expect(q({ settledTx: 1, lastTxAtMs: 1 })).toBe("inactive");
    expect(q({ accountStatus: "SUSPENDED", settledTx: 9 })).toBe("suspended");
    expect(q({ disqualified: true })).toBe("disqualified");
    expect(q({ role: "RESTAURANT", orgStatus: "pending_review" })).toBe("verification_pending");
  });
  it("a rider's first deliveries don't generate commission", () => {
    expect(generatesCommission("RIDER", 4, cfg)).toBe(false);
    expect(generatesCommission("RIDER", 5, cfg)).toBe(true);
    expect(generatesCommission("BUYER", 1, cfg)).toBe(true);
  });
});

describe("rewards wallet", () => {
  const now = 1_000;
  const lots = [{ id: "b", remainingNgwee: 300, expiresAtMs: 5_000 }, { id: "a", remainingNgwee: 200, expiresAtMs: 2_000 },
    { id: "x", remainingNgwee: 900, expiresAtMs: 500 }, { id: "d", remainingNgwee: 400, expiresAtMs: 3_000, restrict: ["delivery" as const] }];
  it("spends the soonest-expiring usable lots first and never expired ones", () => {
    expect(consumeLots(lots, 350, "product", now)).toEqual({ takes: [{ id: "a", amountNgwee: 200 }, { id: "b", amountNgwee: 150 }], total: 350 });
    expect(consumeLots(lots, 10_000, "product", now).total).toBe(500);
    expect(consumeLots(lots, 10_000, "delivery", now).total).toBe(900);
  });
  it("redeemable amount is capped by the order share and availability", () => {
    expect(redeemable(10_000, 4_000, cfg, "product")).toBe(2_000);
    expect(redeemable(500, 4_000, cfg, "product")).toBe(500);
    expect(redeemable(10_000, 4_000, withDefaults({ redemption: { maxPctOfOrder: 100 } }), "product")).toBe(4_000);
    expect(redeemable(10_000, 4_000, cfg, "subscription")).toBe(0);
    expect(redeemable(10_000, 4_000, withDefaults({ redemption: { enabled: false } }), "product")).toBe(0);
  });
  it("reversal of spent credits becomes debt, settled from future rewards", () => {
    expect(clawback(300, 1_000)).toEqual({ fromAvailable: 300, toDebt: 700 });
    expect(offsetDebt(700, 500)).toEqual({ offset: 500, credited: 0 });
    expect(offsetDebt(200, 500)).toEqual({ offset: 200, credited: 300 });
  });
});

describe("tiers, codes and analytics", () => {
  it("tiers need real business, not recruits", () => {
    expect(tierFor(200, 0, cfg.tiers).name).toBe("Starter");
    expect(tierFor(5, 100_000, cfg.tiers).name).toBe("Silver");
    expect(tierFor(100, 10_000_000, cfg.tiers)).toMatchObject({ name: "Enterprise Growth Partner", next: null });
  });
  it("codes", () => {
    const c = newCode(() => 0);
    expect(c).toMatch(/^SN[A-Z2-9]{6}$/);
    expect(normaliseCode(" sn-ab cd12 ")).toBe("SNABCD12");
  });
  it("period buckets (Lusaka time)", () => {
    const t = Date.UTC(2026, 11, 31, 23, 0); // 1 Jan 2027 01:00 in Lusaka
    expect(bucket(t, "daily")).toBe("2027-01-01");
    expect(bucket(t, "monthly")).toBe("2027-01");
    expect(bucket(t, "quarterly")).toBe("2027-Q1");
    expect(series([{ atMs: t, value: 5 }, { atMs: t + 1, value: 2 }], "annually")).toEqual([{ key: "2027", value: 7 }]);
  });
});
