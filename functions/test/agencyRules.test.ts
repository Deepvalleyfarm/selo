import { describe, expect, it } from "vitest";
import {
  type FeeConfig, balances, buyerRef, canMoveCommission, earnPostings, grossCommission, platformFee, reconcile, releasePostings, reservePostings,
  resolveFee, reversalPostings, payoutPostings, statusForWithdrawal, validateFeeConfig, validateTerms,
} from "../src/agency/rules";

const cfg = (x: Partial<FeeConfig>): FeeConfig => ({ id: "c", enabled: true, countryCode: null, category: null, sellerCategory: null, type: "PERCENT", pct: 10,
  fixedMinor: 0, minMinor: null, maxMinor: null, effectiveFromMs: 0, expiresAtMs: null, ...x });
const ctx = { countryCode: "ZM", category: "Groceries", sellerCategory: "RETAIL", atMs: 1_000 };

describe("agency commission arithmetic (spec example)", () => {
  it("K10,000 sale at 5% → K500 gross; 10% platform fee → K50; agent net K450", () => {
    const gross = grossCommission(1_000_000, { type: "PERCENT", pct: 5, fixedMinor: 0 });
    expect(gross).toBe(50_000);
    expect(platformFee(gross, { type: "PERCENT", pct: 10, fixedMinor: 0, minMinor: null, maxMinor: null })).toEqual({ grossMinor: 50_000, feeMinor: 5_000, netMinor: 45_000 });
  });
  it("fee is on the commission, never the purchase; fixed fees, limits and a non-negative net", () => {
    expect(platformFee(50_000, { type: "FIXED", pct: 0, fixedMinor: 2_000, minMinor: null, maxMinor: null }).netMinor).toBe(48_000);
    expect(platformFee(1_000, { type: "FIXED", pct: 0, fixedMinor: 2_000, minMinor: null, maxMinor: null })).toEqual({ grossMinor: 1_000, feeMinor: 1_000, netMinor: 0 });
    expect(platformFee(50_000, { type: "PERCENT", pct: 10, fixedMinor: 0, minMinor: 6_000, maxMinor: null }).feeMinor).toBe(6_000);
    expect(platformFee(50_000, { type: "PERCENT", pct: 10, fixedMinor: 0, minMinor: null, maxMinor: 3_000 }).feeMinor).toBe(3_000);
    expect(platformFee(100, { type: "PERCENT", pct: 10, fixedMinor: 0, minMinor: 500, maxMinor: null }).netMinor).toBe(0);
    expect(grossCommission(10_000, { type: "FIXED", pct: 0, fixedMinor: 50_000 })).toBe(10_000);   // never above the sale
    expect(grossCommission(0, { type: "PERCENT", pct: 5, fixedMinor: 0 })).toBe(0);
  });
  it("agreements need real terms (no default rate)", () => {
    expect(validateTerms({})).toBeTruthy(); expect(validateTerms({ type: "PERCENT", pct: 0 })).toBeTruthy(); expect(validateTerms({ type: "PERCENT", pct: 60 })).toBeTruthy();
    expect(validateTerms({ type: "PERCENT", pct: 5 })).toBeNull(); expect(validateTerms({ type: "FIXED", fixedMinor: 2_500 })).toBeNull();
  });
});

describe("platform fee configuration", () => {
  it("precedence: country › category › seller category › global; latest start wins a tie", () => {
    const all = [cfg({ id: "global", pct: 10 }), cfg({ id: "seller", sellerCategory: "RETAIL", pct: 9 }), cfg({ id: "cat", category: "Groceries", pct: 8 }),
      cfg({ id: "country", countryCode: "ZM", pct: 7 })];
    expect(resolveFee(all, ctx, 5).configId).toBe("country");
    expect(resolveFee(all.slice(0, 3), ctx, 5).configId).toBe("cat");
    expect(resolveFee(all.slice(0, 2), ctx, 5).configId).toBe("seller");
    expect(resolveFee(all.slice(0, 1), ctx, 5).configId).toBe("global");
    expect(resolveFee([], ctx, 5)).toMatchObject({ configId: null, source: "platform_default", pct: 5 });
    expect(resolveFee([cfg({ id: "old", effectiveFromMs: 0, pct: 3 }), cfg({ id: "new", effectiveFromMs: 500, pct: 4 })], ctx, 5).configId).toBe("new");
  });
  it("disabled, not-yet-effective, expired and other-country configs don't apply", () => {
    expect(resolveFee([cfg({ id: "off", enabled: false })], ctx, 5).source).toBe("platform_default");
    expect(resolveFee([cfg({ id: "future", effectiveFromMs: 2_000 })], ctx, 5).source).toBe("platform_default");
    expect(resolveFee([cfg({ id: "expired", expiresAtMs: 900 })], ctx, 5).source).toBe("platform_default");
    expect(resolveFee([cfg({ id: "mw", countryCode: "MW" })], ctx, 5).source).toBe("platform_default");
  });
  it("validation", () => {
    expect(validateFeeConfig(cfg({ pct: 120 }))).toMatch(/0% and 100%/);
    expect(validateFeeConfig(cfg({ type: "FIXED", fixedMinor: 100 }))).toMatch(/country/);
    expect(validateFeeConfig(cfg({ countryCode: "ZM", minMinor: 10, maxMinor: 5 }))).toMatch(/minimum/);
    expect(validateFeeConfig(cfg({ effectiveFromMs: 10, expiresAtMs: 5 }))).toMatch(/expiry/);
    expect(validateFeeConfig(cfg({}))).toBeNull();
  });
});

describe("postings and statuses", () => {
  const amt = { grossMinor: 50_000, feeMinor: 5_000, netMinor: 45_000 };
  it("reserve + earn + payout is balanced and lands in the right accounts", () => {
    const ps = [...reservePostings("s", 50_000), ...earnPostings("s", "a", amt), ...payoutPostings("a", 45_000)];
    const b = balances(ps);
    expect(Object.values(b).reduce((x, y) => x + y, 0)).toBe(0);
    expect(b["seller:s:proceeds"]).toBe(-50_000); expect(b["seller:s:reserve"]).toBe(0); expect(b["agent:a:entitlement"]).toBe(0);
    expect(b["platform:agency_fee"]).toBe(5_000); expect(b["agent:a:wallet"]).toBe(0); expect(b["agent:a:payout"]).toBe(45_000);
  });
  it("cancel releases the reserve; reversal mirrors everything back to the seller", () => {
    expect(balances([...reservePostings("s", 50_000), ...releasePostings("s", 50_000)])["seller:s:proceeds"]).toBe(0);
    const b = balances([...reservePostings("s", 50_000), ...earnPostings("s", "a", amt), ...reversalPostings("s", "a", amt)]);
    for (const v of Object.values(b)) expect(v).toBe(0);
  });
  it("status machine: no fee before earned; paid only from a real payout", () => {
    expect(canMoveCommission("PENDING", "CREDITED")).toBe(false);
    expect(canMoveCommission("PENDING", "CANCELLED")).toBe(true);
    expect(canMoveCommission("CREDITED", "CANCELLED")).toBe(false);
    expect(canMoveCommission("CREDITED", "PAID")).toBe(false);
    expect(canMoveCommission("PROCESSING", "PAID")).toBe(true);
    expect(canMoveCommission("REVERSED", "CREDITED")).toBe(false);
    expect(statusForWithdrawal("LOCKED")).toBe("WITHDRAWAL_REQUESTED"); expect(statusForWithdrawal("PENDING")).toBe("PROCESSING");
    expect(statusForWithdrawal("COMPLETED")).toBe("PAID"); expect(statusForWithdrawal("FAILED")).toBe("FAILED"); expect(statusForWithdrawal("REQUESTED")).toBeNull();
  });
  it("buyer reference is stable and reveals nothing", () => {
    expect(buyerRef("uid-123")).toBe(buyerRef("uid-123")); expect(buyerRef("uid-123")).not.toContain("uid"); expect(buyerRef("uid-123")).toMatch(/^B-[0-9A-Z]{6}$/);
  });
});

describe("reconciliation checks", () => {
  const base = (over: Record<string, unknown> = {}) => {
    const amt = { grossMinor: 50_000, feeMinor: 5_000, netMinor: 45_000 };
    const ps = [...reservePostings("s", 50_000), ...earnPostings("s", "a", amt)].map((p, i) => ({ ...p, entryId: `e${i}` }));
    return { commissionId: "o1", orderId: "o1", sellerUid: "s", agentUid: "a", status: "CREDITED" as const, ...amt, reservedMinor: 50_000, postings: ps,
      proceeds: [{ partyUid: "s", leg: "seller_proceeds", amountMinor: 1_000_000 }], platformRevenueMinor: 5_000, agentLedgerMinor: 45_000,
      sellerReserveLedgerMinor: -50_000, paidOutMinor: 0, ...over };
  };
  it("a correct commission has no issues", () => expect(reconcile(base())).toEqual([]));
  it("flags wrong beneficiary, duplicates, missing postings and ledger mismatches", () => {
    expect(reconcile(base({ proceeds: [{ partyUid: "a", leg: "seller_proceeds", amountMinor: 1_000_000 }] })).map((i) => i.issue)).toContain("wrong_beneficiary");
    const dup = base(); dup.postings.push({ ...dup.postings[2], entryId: "dup" });
    expect(reconcile(dup).map((i) => i.issue)).toContain("duplicate_posting");
    expect(reconcile(base({ platformRevenueMinor: 0 })).map((i) => i.issue)).toContain("platform_revenue_mismatch");
    expect(reconcile(base({ agentLedgerMinor: 50_000 })).map((i) => i.issue)).toContain("agent_ledger_mismatch");
    expect(reconcile(base({ feeMinor: 4_000 })).map((i) => i.issue)).toContain("split_mismatch");
    expect(reconcile(base({ status: "PENDING", platformRevenueMinor: 0, agentLedgerMinor: 0 })).map((i) => i.issue)).toContain("fee_before_earned");
    expect(reconcile(base({ status: "PAID" })).map((i) => i.issue)).toContain("paid_without_payout");
  });
});
