/** Phase 8 performance: finance and report code over a busy restaurant's month (3,000 orders) stays fast. */
import { describe, expect, it } from "vitest";
import { findExceptions, statement, summarise, toCsv } from "../src/restaurants/finance-rules";
import { buildReport } from "../src/restaurants/report-rules";

describe("performance at 3,000 orders", () => {
  it("statements, exceptions, totals, CSV and every report in well under a second each", () => {
    const now = Date.UTC(2026, 11, 1);
    const rows = Array.from({ length: 3000 }, (_, i) => {
      const order = { id: `o${i}`, state: i % 20 ? "DELIVERED" : "REFUNDED", kitchenStatus: i % 20 ? "collected" : "rejected", branchId: `b${i % 5}`, branchName: `Branch ${i % 5}`,
        createdMs: now - (i % 30) * 86_400_000, items: [{ title: `Meal ${i % 40}`, qty: 1 + (i % 3), unitNgwee: 5000, lineNgwee: 5000 * (1 + (i % 3)) }, { title: "Drink", qty: 1, unitNgwee: 1500, lineNgwee: 1500 }],
        goodsNgwee: 5000 * (1 + (i % 3)) + 1500, savingsNgwee: 0, deliveryNgwee: 2000, serviceFeeNgwee: 0, processingFeeNgwee: 0, totalNgwee: 5000 * (1 + (i % 3)) + 3500, paidRef: `R${i}`,
        fulfilment: i % 2 ? "delivery" : "collection", finance: { contractFrom: "x", commissionPct: 12, processingFeePct: 2, processingFeeParty: "restaurant", discountFunding: "restaurant", restaurantProcessingNgwee: 100, platformProcessingNgwee: 0 } } as any;
      const ledger = [{ type: "HELD", leg: "goods", amountNgwee: order.totalNgwee }, ...(i % 20 ? [] : [{ type: "REFUNDED", leg: "refund", amountNgwee: order.totalNgwee }])] as any[];
      return { order, ledger, payouts: [] as any[], raw: { items: order.items, walletMsisdn: "0971234567", kitchen: { acceptedBy: `u${i % 7}`, acceptedAt: 1000, paidAt: 1, readyAt: 600_000, readyBy: 900_000 } } };
    });
    const t0 = performance.now();
    const st = rows.map((r) => statement(r.order, r.ledger, r.payouts));
    findExceptions(rows, now); summarise(st); toCsv(st);
    const t1 = performance.now();
    for (const type of ["sales", "branches", "products", "combos", "payments", "cancellations", "refunds", "commission", "settlements", "prep", "delivery", "staff"] as const)
      buildReport(type, st.map((s, i) => ({ s, raw: rows[i].raw })));
    const t2 = performance.now();
    expect(t1 - t0).toBeLessThan(1000);
    expect(t2 - t1).toBeLessThan(1500);
  });
});
