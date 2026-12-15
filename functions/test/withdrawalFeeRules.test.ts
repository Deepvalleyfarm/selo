import { describe, expect, it } from "vitest";
import { allocate, balanced, quote, resolveRules, validateRule, withdrawalJournal, type Ctx, type FeeRule } from "../src/payouts/feeRules";

// Every rate below is an illustrative test value configured by the test, not a real tariff.
const ctx = (x: Partial<Ctx> = {}): Ctx => ({ sellerUid: "s1", sellerCategory: "RETAIL", territoryId: "t1", countryCode: "ZM", gateway: "lipila", role: "SELLER", atMs: 1_000_000, ...x });
const rule = (x: Partial<FeeRule> & Pick<FeeRule, "id" | "component">): FeeRule => ({ enabled: true, effectiveFromMs: 0, ...x });
const K = (kwacha: number) => kwacha * 100;

describe("rule priority: seller › category › territory › global, one per component", () => {
  const rules = [
    rule({ id: "global", component: "WITHDRAWAL_FEE", type: "PERCENT", pct: 1 }),
    rule({ id: "terr", component: "WITHDRAWAL_FEE", type: "PERCENT", pct: 2, territoryId: "t1" }),
    rule({ id: "cat", component: "WITHDRAWAL_FEE", type: "PERCENT", pct: 3, sellerCategory: "RETAIL" }),
    rule({ id: "seller", component: "WITHDRAWAL_FEE", type: "PERCENT", pct: 4, sellerUid: "s1" }),
  ];
  it("picks the most specific matching rule", () => {
    expect(resolveRules(rules, ctx()).WITHDRAWAL_FEE?.id).toBe("seller");
    expect(resolveRules(rules, ctx({ sellerUid: "s2" })).WITHDRAWAL_FEE?.id).toBe("cat");
    expect(resolveRules(rules, ctx({ sellerUid: "s2", sellerCategory: "RESTAURANT" })).WITHDRAWAL_FEE?.id).toBe("terr");
    expect(resolveRules(rules, ctx({ sellerUid: "s2", sellerCategory: "RESTAURANT", territoryId: null })).WITHDRAWAL_FEE?.id).toBe("global");
  });
  it("never stacks rules of the same component", () => {
    const q = quote({ grossMinor: K(1000), commissionableMinor: K(1000), accruedMinor: 0, enabled: true }, resolveRules(rules, ctx()));
    expect(q.withdrawalFeeMinor).toBe(K(40)); // 4% only, not 1+2+3+4
  });
  it("ignores disabled, future and expired rules, and other countries", () => {
    const rs = [rule({ id: "off", component: "WITHDRAWAL_FEE", pct: 9, enabled: false }), rule({ id: "future", component: "WITHDRAWAL_FEE", pct: 9, effectiveFromMs: 2_000_000 }),
      rule({ id: "expired", component: "WITHDRAWAL_FEE", pct: 9, expiresAtMs: 1_000_000 }), rule({ id: "mw", component: "WITHDRAWAL_FEE", pct: 9, countryCode: "MW" })];
    expect(resolveRules(rs, ctx()).WITHDRAWAL_FEE).toBeUndefined();
  });
  it("seller commission and withdrawal fees never apply to agent or rider ledgers", () => {
    const rs = [rule({ id: "c", component: "COMMISSION", basis: "PERCENT", pct: 5 }), rule({ id: "w", component: "WITHDRAWAL_FEE", pct: 1 }), rule({ id: "g", component: "GATEWAY_FEE", pct: 1 })];
    expect(resolveRules(rs, ctx({ role: "AGENT" }))).toEqual({});
    expect(resolveRules(rs, ctx({ role: "RIDER" }))).toEqual({});
  });
  it("gateway rules match the gateway", () => {
    const rs = [rule({ id: "g", component: "GATEWAY_FEE", pct: 1, gateway: "other" })];
    expect(resolveRules(rs, ctx()).GATEWAY_FEE).toBeUndefined();
  });
});

describe("quote", () => {
  it("K1,000 withdrawal with configured commission 5%, withdrawal fee 1%, gateway fee K2.50 fixed", () => {
    const rs = resolveRules([rule({ id: "c", component: "COMMISSION", basis: "PERCENT", pct: 5 }), rule({ id: "w", component: "WITHDRAWAL_FEE", type: "PERCENT", pct: 1 }),
      rule({ id: "g", component: "GATEWAY_FEE", type: "FIXED", fixedMinor: 250, countryCode: "ZM" })], ctx());
    const q = quote({ grossMinor: K(1000), commissionableMinor: K(1000), accruedMinor: 0, enabled: true }, rs);
    expect(q).toMatchObject({ commissionMinor: K(50), withdrawalFeeMinor: K(10), gatewayFeeMinor: 250, totalDeductionsMinor: K(60) + 250, netMinor: K(940) - 250, disburseMinor: K(940) - 250 });
    expect(q.commissionMinor + q.withdrawalFeeMinor + q.gatewayFeeMinor + q.netMinor).toBe(q.grossMinor);
  });
  it("no rules configured: only the commission accrued at the existing per-sale rates", () => {
    const q = quote({ grossMinor: K(1000), commissionableMinor: K(1000), accruedMinor: K(30), enabled: true }, {});
    expect(q).toMatchObject({ commissionMinor: K(30), withdrawalFeeMinor: 0, gatewayFeeMinor: 0, netMinor: K(970), commissionBasis: "ACCRUED" });
  });
  it("legacy balance (nothing commissionable, nothing accrued) is not charged commission", () => {
    const rs = resolveRules([rule({ id: "c", component: "COMMISSION", basis: "PERCENT", pct: 5 })], ctx());
    expect(quote({ grossMinor: K(500), commissionableMinor: 0, accruedMinor: 0, enabled: true }, rs).commissionMinor).toBe(0);
  });
  it("percent commission applies only to the commissionable part", () => {
    const rs = resolveRules([rule({ id: "c", component: "COMMISSION", basis: "PERCENT", pct: 10 })], ctx());
    expect(quote({ grossMinor: K(1000), commissionableMinor: K(400), accruedMinor: 0, enabled: true }, rs).commissionMinor).toBe(K(40));
  });
  it("min and max clamp", () => {
    const min = resolveRules([rule({ id: "w", component: "WITHDRAWAL_FEE", pct: 1, minMinor: K(5), countryCode: "ZM" })], ctx());
    expect(quote({ grossMinor: K(100), commissionableMinor: 0, accruedMinor: 0, enabled: true }, min).withdrawalFeeMinor).toBe(K(5));
    const max = resolveRules([rule({ id: "w", component: "WITHDRAWAL_FEE", pct: 1, maxMinor: K(20), countryCode: "ZM" })], ctx());
    expect(quote({ grossMinor: K(10000), commissionableMinor: 0, accruedMinor: 0, enabled: true }, max).withdrawalFeeMinor).toBe(K(20));
  });
  it("deductions never exceed the gross", () => {
    const rs = resolveRules([rule({ id: "w", component: "WITHDRAWAL_FEE", type: "FIXED", fixedMinor: K(50), countryCode: "ZM" }), rule({ id: "g", component: "GATEWAY_FEE", type: "FIXED", fixedMinor: K(50), countryCode: "ZM" })], ctx());
    const q = quote({ grossMinor: K(30), commissionableMinor: K(30), accruedMinor: K(10), enabled: true }, rs);
    expect(q.totalDeductionsMinor).toBe(K(30));
    expect(q.netMinor).toBe(0);
  });
  it("a gateway that deducts its own fee is not charged twice: we send net + fee and the gateway keeps the fee", () => {
    const rs = resolveRules([rule({ id: "g", component: "GATEWAY_FEE", type: "FIXED", fixedMinor: 300, countryCode: "ZM", deductedByGateway: true })], ctx());
    const q = quote({ grossMinor: K(100), commissionableMinor: 0, accruedMinor: 0, enabled: true }, rs);
    expect(q).toMatchObject({ gatewayFeeMinor: 300, netMinor: K(100) - 300, disburseMinor: K(100), gatewayDeductsItself: true });
  });
  it("switched off: no new fees, but commission accrued while it was on is still collected once", () => {
    const rs = resolveRules([rule({ id: "w", component: "WITHDRAWAL_FEE", pct: 1 })], ctx());
    expect(quote({ grossMinor: K(200), commissionableMinor: K(200), accruedMinor: K(7), enabled: false }, rs)).toMatchObject({ commissionMinor: K(7), withdrawalFeeMinor: 0, gatewayFeeMinor: 0, netMinor: K(193) });
    expect(quote({ grossMinor: K(200), commissionableMinor: 0, accruedMinor: 0, enabled: false }, rs)).toMatchObject({ totalDeductionsMinor: 0, netMinor: K(200) });
  });
});

describe("allocate and journal", () => {
  it("allocate sums exactly", () => {
    const out = allocate(1001, [1, 1, 1]);
    expect(out.reduce((a, b) => a + b, 0)).toBe(1001);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
    expect(allocate(10, [0, 0])).toEqual([10, 0]);
  });
  it("journal balances and keeps gateway charges out of platform revenue", () => {
    const j = withdrawalJournal("s1", { grossMinor: 10000, commissionMinor: 500, withdrawalFeeMinor: 100, gatewayFeeMinor: 250, netMinor: 9150 });
    expect(balanced(j)).toBe(true);
    expect(j.find((l) => l.account === "gateway:transfer_charges")?.creditMinor).toBe(250);
    expect(j.filter((l) => l.account.startsWith("platform:")).reduce((a, l) => a + l.creditMinor, 0)).toBe(600);
  });
});

describe("validateRule", () => {
  it("rejects bad rules", () => {
    expect(validateRule({ component: "WITHDRAWAL_FEE", enabled: true, type: "PERCENT", pct: 0, effectiveFromMs: 0 })).toMatch(/percentage/);
    expect(validateRule({ component: "WITHDRAWAL_FEE", enabled: true, type: "PERCENT", pct: 60, effectiveFromMs: 0 })).toMatch(/percentage/);
    expect(validateRule({ component: "WITHDRAWAL_FEE", enabled: true, type: "FIXED", fixedMinor: 100, effectiveFromMs: 0 })).toMatch(/country/);
    expect(validateRule({ component: "WITHDRAWAL_FEE", enabled: true, pct: 1, minMinor: 500, maxMinor: 100, countryCode: "ZM", effectiveFromMs: 0 })).toMatch(/minimum/);
    expect(validateRule({ component: "COMMISSION", enabled: true, basis: "PERCENT", pct: 5, gateway: "lipila", effectiveFromMs: 0 })).toMatch(/gateway/);
    expect(validateRule({ component: "GATEWAY_FEE", enabled: true, pct: 1, effectiveFromMs: 10, expiresAtMs: 5 })).toMatch(/expiry/);
  });
  it("accepts a valid rule and the default ACCRUED commission", () => {
    expect(validateRule({ component: "GATEWAY_FEE", enabled: true, type: "FIXED", fixedMinor: 250, countryCode: "ZM", gateway: "lipila", effectiveFromMs: 0 })).toBeNull();
    expect(validateRule({ component: "COMMISSION", enabled: true, effectiveFromMs: 0 })).toBeNull();
  });
});
