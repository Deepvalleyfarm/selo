/** Restaurant Phase 5: contract fees, per-order statements, reconciliation exceptions, period totals, CSV. */
import { describe, expect, it } from "vitest";
import { split, type FeeConfig } from "../src/domain";
import { applyContract, findExceptions, restaurantDeduction, statement, summarise, toCsv, type ContractTerms, type LedgerRow, type OrderRow, type PayoutRow } from "../src/restaurants/finance-rules";

const contract = (o: Partial<ContractTerms> = {}): ContractTerms => ({ effectiveFrom: "2026-11-01", commissionPct: 15, processingFeePct: 2, processingFeeParty: "restaurant",
  deliveryFeeParty: "customer", defaultDiscountFunding: "restaurant", settlementSchedule: "daily", ...o });
const q = { goodsNgwee: 10_000, deliveryNgwee: 2_000, serviceFeeNgwee: 0, insurancePremiumNgwee: 0, processingFeeNgwee: 360, totalNgwee: 12_360 };
const H = 3_600_000, NOW = Date.parse("2026-12-01T10:00:00Z");

const order = (o: Partial<OrderRow> = {}): OrderRow => ({ id: "o1", state: "DELIVERED", kitchenStatus: "collected", branchId: "b1", branchName: "Cairo Rd", createdMs: NOW - 2 * H,
  items: [{ title: "Burger", qty: 2, unitNgwee: 5_000, lineNgwee: 10_000, modsNgwee: 500 }], goodsNgwee: 10_000, savingsNgwee: 1_000, deliveryNgwee: 0, serviceFeeNgwee: 0,
  processingFeeNgwee: 0, totalNgwee: 10_000, paymentStatus: "PAID", paidRef: "SELO-o1", fulfilment: "collection",
  finance: applyContract({ ...q, deliveryNgwee: 0 }, contract()).finance, ...o });
const held = (n = 10_000): LedgerRow => ({ type: "HELD", leg: "goods", party: "escrow", amountNgwee: n });
const rel = (n: number): LedgerRow => ({ type: "RELEASED", leg: "seller_proceeds", party: "seller", amountNgwee: n });
const paid = (n: number, status = "DISBURSED"): PayoutRow => ({ ref: "SELO-SELR-o1", leg: "seller", amountNgwee: n, status });

describe("contract at checkout", () => {
  it("customer-paid processing fee is added to the total", () => {
    const r = applyContract(q, contract({ processingFeeParty: "customer" }));
    expect(r.quote.processingFeeNgwee).toBe(240); expect(r.quote.totalNgwee).toBe(12_240);
    expect(r.finance).toMatchObject({ restaurantProcessingNgwee: 0, platformProcessingNgwee: 0, commissionPct: 15 });
  });
  it("restaurant-paid fee is not charged to the customer but recorded for deduction", () => {
    const r = applyContract(q, contract());
    expect(r.quote.processingFeeNgwee).toBe(0); expect(r.quote.totalNgwee).toBe(12_000); expect(r.finance.restaurantProcessingNgwee).toBe(240);
  });
  it("platform-absorbed fee is charged to nobody", () => {
    const r = applyContract(q, contract({ processingFeeParty: "platform" }));
    expect(r.quote.totalNgwee).toBe(12_000); expect(r.finance).toMatchObject({ restaurantProcessingNgwee: 0, platformProcessingNgwee: 240 });
  });
});

describe("restaurant deduction and release split", () => {
  it("commission plus restaurant processing, capped at the food value", () => {
    expect(restaurantDeduction(10_000, { commissionPct: 15, restaurantProcessingNgwee: 240 })).toEqual({ commissionNgwee: 1_500, processingNgwee: 240, totalNgwee: 1_740 });
    expect(restaurantDeduction(1_000, { commissionPct: 90, restaurantProcessingNgwee: 500 }).totalNgwee).toBe(1_000);
  });
  it("split() uses the contract instead of the flat fee", () => {
    const base = { flatPlatformFeeKwacha: 5, riderPlatformFeePct: 8, socialFundPct: 5 } as FeeConfig;
    expect(split(10_000, 0, base).sellerNetNgwee).toBe(9_500);
    const s = split(10_000, 2_000, { ...base, restaurant: { commissionPct: 15, restaurantProcessingNgwee: 240 } });
    expect(s).toMatchObject({ sellerNetNgwee: 8_260, platformFeeNgwee: 1_740, riderPlatformFeeNgwee: 160 });
  });
});

describe("order statement", () => {
  it("breaks the order into products, modifiers, discounts, commission and payable", () => {
    const s = statement(order(), [held(), rel(8_300)], [paid(8_300)]);
    expect(s).toMatchObject({ productsNgwee: 9_000, modifiersNgwee: 1_000, grossNgwee: 11_000, discountNgwee: 1_000, foodNgwee: 10_000,
      commissionNgwee: 1_500, restaurantProcessingNgwee: 200, payableNgwee: 8_300, releasedNgwee: 8_300, settledNgwee: 8_300, settlementStatus: "DISBURSED", completed: true });
  });
  it("cancelled orders owe the restaurant nothing", () => {
    const s = statement(order({ state: "REFUNDED", kitchenStatus: "rejected" }), [held(), { type: "REFUNDED", leg: "refund", amountNgwee: 10_000 }], []);
    expect(s).toMatchObject({ payableNgwee: 0, commissionNgwee: 0, refundNgwee: 10_000, cancelled: true });
  });
  it("orders without a contract use the flat fee", () => {
    expect(statement(order({ finance: null, flatPlatformFeeNgwee: 500 }), [held()], []).payableNgwee).toBe(9_500);
  });
});

describe("reconciliation exceptions", () => {
  const types = (rows: Parameters<typeof findExceptions>[0]) => findExceptions(rows, NOW).map((e) => e.type).sort();
  it("a clean order raises nothing", () => expect(types([{ order: order(), ledger: [held(), rel(8_300)], payouts: [paid(8_300)] }])).toEqual([]));
  it("completed without payment", () => expect(types([{ order: order(), ledger: [], payouts: [] }])).toEqual(["completed_not_paid"]));
  it("cancelled after payment without refund", () => expect(types([{ order: order({ state: "ESCROW_LOCKED", kitchenStatus: "rejected" }), ledger: [held()], payouts: [] }])).toEqual(["refund_missing"]));
  it("paid but stuck", () => {
    expect(types([{ order: order({ state: "ESCROW_LOCKED", kitchenStatus: "preparing", createdMs: NOW - 30 * H }), ledger: [held()], payouts: [] }])).toEqual(["paid_not_completed"]);
    expect(types([{ order: order({ state: "ESCROW_LOCKED", kitchenStatus: "preparing" }), ledger: [held()], payouts: [] }])).toEqual([]);
  });
  it("refund with no payment", () => expect(types([{ order: order({ state: "REFUNDED" }), ledger: [{ type: "REFUNDED", leg: "refund", amountNgwee: 10_000 }], payouts: [] }])).toEqual(["orphan_refund"]));
  it("released amount differs from payable", () => expect(types([{ order: order(), ledger: [held(), rel(9_500)], payouts: [paid(9_500)] }])).toEqual(["settlement_mismatch"]));
  it("payout failed, or released but not paid out after 48 h", () => {
    expect(types([{ order: order(), ledger: [held(), rel(8_300)], payouts: [paid(8_300, "ESCALATED")] }])).toEqual(["payout_failed"]);
    expect(types([{ order: order({ createdMs: NOW - 50 * H }), ledger: [held(), rel(8_300)], payouts: [] }])).toEqual(["unsettled"]);
  });
  it("one payment reference on two orders", () => {
    const e = findExceptions([{ order: order(), ledger: [held(), rel(8_300)], payouts: [paid(8_300)] }, { order: order({ id: "o2" }), ledger: [held(), rel(8_300)], payouts: [paid(8_300)] }], NOW);
    expect(e.filter((x) => x.type === "duplicate_reference").map((x) => x.orderId)).toEqual(["o1", "o2"]);
  });
});

describe("period summary and CSV", () => {
  const st = [statement(order(), [held(), rel(8_300)], [paid(8_300)]), statement(order({ id: "o2", state: "REFUNDED", kitchenStatus: "rejected" }), [held(), { type: "REFUNDED", leg: "refund", amountNgwee: 10_000 }], []),
    statement(order({ id: "o3", state: "DELIVERED", paidRef: "SELO-o3, \"x\"" }), [held(), rel(8_300)], [])];
  it("totals", () => {
    expect(summarise(st)).toMatchObject({ ordersReceived: 3, ordersCompleted: 2, ordersCancelled: 1, grossCompletedNgwee: 22_000, restaurantDiscountsNgwee: 2_000,
      commissionNgwee: 3_000, processingFeesNgwee: 400, refundsNgwee: 10_000, payableNgwee: 16_600, settledNgwee: 8_300, outstandingNgwee: 8_300 });
  });
  it("CSV has a header, one row per order and quotes awkward values", () => {
    const lines = toCsv(st).split("\n");
    expect(lines).toHaveLength(4); expect(lines[0]).toMatch(/^Order,Date,Branch/);
    expect(lines[1]).toContain("o1,"); expect(lines[1]).toContain(",83.00,83.00,SELO-SELR-o1,SELO-o1");
    expect(lines[3]).toContain('"SELO-o3, ""x"""');
  });
});
