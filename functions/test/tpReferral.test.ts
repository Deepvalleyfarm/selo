import { describe, expect, it } from "vitest";
import {
  businessMetrics, commissionFor, eligibleNet, rateFor, referrerProblem, relationshipSignals, reversalFor, stageOf, TP_DEFAULTS, tpCategoryOf, tpConfigProblems, tpWithDefaults,
  type TpConfig,
} from "../src/growth/tpCore";

const on: TpConfig = { ...TP_DEFAULTS, enabled: true, compliance: { ...TP_DEFAULTS.compliance, legalApproved: true, financeApproved: true, complianceApproved: true } };
const pay = (net: number, extra: Partial<Parameters<typeof commissionFor>[0]> = {}) =>
  ({ amountMinor: Math.round(net * 1.16), netMinor: net, currency: "ZMW", paidAtMs: Date.UTC(2027, 0, 10), feeKind: "initial" as const, ...extra });

describe("Territory Partner referral config", () => {
  it("defaults: 10%, 12 months, K10,000 cap, 30-day hold, 80% retention, off until signed off", () => {
    expect(TP_DEFAULTS).toMatchObject({ enabled: false, ratePct: 10, windowMonths: 12, capByCurrency: { ZMW: 1_000_000 }, holdDays: 30, minRetentionPct: 80 });
    expect(tpConfigProblems(TP_DEFAULTS)).toEqual([]);
  });
  it("switching on needs legal, finance and compliance sign-off", () => {
    expect(tpConfigProblems({ ...TP_DEFAULTS, enabled: true }).join(" ")).toMatch(/legal, finance, compliance/);
    expect(tpConfigProblems(on)).toEqual([]);
  });
  it("the rate can never eat into the platform's minimum retention; caps are required; deposits never earn", () => {
    expect(tpConfigProblems({ ...on, ratePct: 25 }).join(" ")).toMatch(/between 0% and 20%/);
    expect(tpConfigProblems({ ...on, minRetentionPct: 90, ratePct: 15 }).join(" ")).toMatch(/0% and 10%/);
    expect(tpConfigProblems({ ...on, capByCurrency: {} }).join(" ")).toMatch(/cap/);
    expect(tpConfigProblems({ ...on, eligibleFeeKinds: ["initial", "deposit"] }).join(" ")).toMatch(/never commission-eligible/);
    expect(tpConfigProblems({ ...on, countries: { ZM: { enabled: true, ratePct: 30 } } }).join(" ")).toMatch(/ZM/);
  });
  it("stored settings merge over defaults; country overrides and switches", () => {
    const c = tpWithDefaults({ ratePct: 8, countries: { MW: { enabled: false }, TZ: { enabled: true, ratePct: 5 } } });
    expect(c.windowMonths).toBe(12);
    expect(rateFor(c, "ZM")).toBe(8);
    expect(rateFor(c, "MW")).toBe(0);
    expect(rateFor(c, "TZ")).toBe(5);
  });
});

describe("eligibility and relationships", () => {
  it("buyers, sellers, agents and riders can all refer; suspended or flagged accounts can't", () => {
    for (const role of ["BUYER", "SELLER", "AGENT", "RIDER"]) expect(referrerProblem({ uid: "r", exists: true, role, termsVersion: on.termsVersion }, on)).toBeNull();
    expect(tpCategoryOf({ role: "AGENT" })).toBe("AGENT");
    expect(referrerProblem({ uid: "r", exists: true, status: "SUSPENDED", termsVersion: on.termsVersion }, on)).toBe("referrer_suspended");
    expect(referrerProblem({ uid: "r", exists: true, risk: "under_investigation", termsVersion: on.termsVersion }, on)).toBe("referrer_under_review");
    expect(referrerProblem({ uid: "r", exists: true, termsVersion: null }, on)).toBe("referrer_terms_missing");
    expect(referrerProblem({ uid: "r", exists: true, termsVersion: on.termsVersion }, { ...on, requireKyc: true })).toBe("referrer_kyc_missing");
    expect(referrerProblem({ uid: "r", exists: true, role: "RIDER", termsVersion: on.termsVersion }, { ...on, categories: { ...on.categories, RIDER: false } })).toBe("category_disabled");
  });
  it("self-referral is blocked; a shared wallet goes to review; a shared device is only a signal", () => {
    expect(relationshipSignals({ uid: "a" }, { uid: "a" }).level).toBe("block");
    expect(relationshipSignals({ uid: "a", msisdn: "+260971111111" }, { uid: "b", msisdn: "+260 97 111 1111" }).level).toBe("block");
    expect(relationshipSignals({ uid: "a", nationalId: "123456/10/1" }, { uid: "b", nationalId: "123456101" }).level).toBe("block");
    expect(relationshipSignals({ uid: "a" }, { uid: "b", orgMemberUids: ["a"] }).level).toBe("block");
    expect(relationshipSignals({ uid: "a", msisdn: "+260971", payoutMsisdn: "+260955" }, { uid: "b", msisdn: "+260977", payoutMsisdn: "+260955" }).level).toBe("review");
    expect(relationshipSignals({ uid: "a", deviceHashes: ["d1"] }, { uid: "b", deviceHashes: ["d1"] })).toEqual({ level: "watch", reasons: ["shared_device"] });
    expect(relationshipSignals({ uid: "a" }, { uid: "b" }).level).toBe("none");
  });
});

describe("commission on cleared partner fees", () => {
  it("K10,000 net fee at 10% → K1,000, pending for 30 days", () => {
    const r = commissionFor(pay(1_000_000), { earnedMinor: 0, windowStartMs: null }, on, "ZM");
    expect(r).toMatchObject({ eligibleNetMinor: 1_000_000, amountMinor: 100_000, rateBps: 1000, status: "PENDING", capped: false });
    expect(r.payableAtMs).toBe(pay(0).paidAtMs + 30 * 86_400_000);
  });
  it("tax and non-fee money (deposit/float) are removed before calculating", () => {
    expect(eligibleNet({ netMinor: 1_000_000, nonFeeMinor: 300_000 })).toBe(700_000);
    expect(commissionFor(pay(1_000_000, { nonFeeMinor: 300_000 }), { earnedMinor: 0, windowStartMs: null }, on, "ZM").amountMinor).toBe(70_000);
  });
  it("only configured fee kinds earn", () => {
    expect(commissionFor(pay(1_000_000, { feeKind: "deposit" }), { earnedMinor: 0, windowStartMs: null }, on, "ZM")).toMatchObject({ status: "NOT_ELIGIBLE", reason: "fee_kind_not_eligible" });
    expect(commissionFor(pay(1_000_000, { feeKind: "renewal" }), { earnedMinor: 0, windowStartMs: null }, { ...on, eligibleFeeKinds: ["initial"] }, "ZM").reason).toBe("fee_kind_not_eligible");
  });
  it("the window: 12 months from the first eligible payment, never restarted", () => {
    const start = Date.UTC(2027, 0, 10);
    expect(commissionFor(pay(1_000_000, { paidAtMs: Date.UTC(2027, 11, 31) }), { earnedMinor: 100_000, windowStartMs: start }, on, "ZM").status).toBe("PENDING");
    expect(commissionFor(pay(1_000_000, { paidAtMs: Date.UTC(2028, 0, 10) }), { earnedMinor: 100_000, windowStartMs: start }, on, "ZM")).toMatchObject({ status: "EXPIRED", amountMinor: 0 });
  });
  it("the cap per partner stops commissions; the margin guard limits stacking", () => {
    const big = commissionFor(pay(6_000_000), { earnedMinor: 600_000, windowStartMs: Date.UTC(2027, 0, 1) }, on, "ZM");
    expect(big).toMatchObject({ amountMinor: 400_000, capped: true });
    expect(commissionFor(pay(1_000_000), { earnedMinor: 1_000_000, windowStartMs: Date.UTC(2027, 0, 1) }, on, "ZM")).toMatchObject({ status: "NOT_ELIGIBLE", reason: "cap_reached" });
    const stacked = commissionFor(pay(1_000_000, { otherIncentivesMinor: 150_000 }), { earnedMinor: 0, windowStartMs: null }, on, "ZM");
    expect(stacked).toMatchObject({ amountMinor: 50_000, marginLimited: true });
    expect(commissionFor(pay(1_000_000, { otherIncentivesMinor: 200_000 }), { earnedMinor: 0, windowStartMs: null }, on, "ZM").reason).toBe("margin_protection");
  });
  it("no cap configured for the currency → nothing (no implicit conversion); disabled country → nothing", () => {
    expect(commissionFor(pay(1_000_000, { currency: "MWK" }), { earnedMinor: 0, windowStartMs: null }, on, "MW").reason).toBe("no_cap_for_currency");
    expect(commissionFor(pay(1_000_000), { earnedMinor: 0, windowStartMs: null }, { ...on, countries: { ZM: { enabled: false } } }, "ZM").reason).toBe("country_disabled");
  });
  it("large commissions and risky referrals go to review", () => {
    expect(commissionFor(pay(6_000_000), { earnedMinor: 0, windowStartMs: null }, on, "ZM")).toMatchObject({ status: "HELD_REVIEW", reason: "large_amount", amountMinor: 600_000 });
    expect(commissionFor(pay(1_000_000), { earnedMinor: 0, windowStartMs: null }, on, "ZM", { manualReview: true })).toMatchObject({ status: "HELD_REVIEW", reason: "risk_review" });
  });
  it("is reproducible", () => {
    const a = commissionFor(pay(1_234_567), { earnedMinor: 12, windowStartMs: null }, on, "ZM");
    expect(commissionFor(pay(1_234_567), { earnedMinor: 12, windowStartMs: null }, on, "ZM")).toEqual(a);
  });
});

describe("reversals, stages and metrics", () => {
  it("refunds reverse proportionally and never more than the commission", () => {
    expect(reversalFor(100_000, 0, 1_000_000, 200_000)).toBe(20_000);
    expect(reversalFor(100_000, 20_000, 1_000_000, 900_000, 200_000)).toBe(80_000);
    expect(reversalFor(100_000, 100_000, 1_000_000, 1)).toBe(0);
    expect(reversalFor(0, 0, 1_000_000, 500_000)).toBe(0);
  });
  it("registration and approval alone never count as paying", () => {
    expect(stageOf({ status: "SUBMITTED" }, null, 0)).toBe("ONBOARDING");
    expect(stageOf({ status: "APPROVED_IN_PRINCIPLE" }, { status: "onboarding" }, 0)).toBe("APPROVED");
    expect(stageOf({ status: "ACTIVATED" }, { status: "active" }, 0)).toBe("ACTIVATED");
    expect(stageOf({ status: "ACTIVATED" }, { status: "active" }, 1)).toBe("PAYING");
    expect(stageOf({ status: "REJECTED" }, null, 0)).toBe("REJECTED");
  });
  it("acquisition cost, revenue multiple and net contribution", () => {
    expect(businessMetrics({ feeRevenueMinor: 3_000_000, commissionsPaidMinor: 300_000, commissionsAccruedMinor: 300_000, payingPartners: 3 }))
      .toEqual({ referralAcquisitionCostMinor: 100_000, referralRevenueMultiple: 10, netReferralContributionMinor: 2_700_000, commissionToRevenuePct: 10 });
    expect(businessMetrics({ feeRevenueMinor: 0, commissionsPaidMinor: 0, commissionsAccruedMinor: 0, payingPartners: 0 }).referralAcquisitionCostMinor).toBeNull();
  });
});
