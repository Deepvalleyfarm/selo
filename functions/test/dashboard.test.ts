import { describe, expect, it } from "vitest";
import { clampDays, dailySeries, inCountry, summariseOrders, summariseParcels } from "../src/dashboard/rules";

describe("dashboard aggregation", () => {
  const now = Date.UTC(2026, 11, 8, 10);
  const orders = [
    { state: "DELIVERED", totalNgwee: 10_000, deliveryNgwee: 2_000, createdMs: now },
    { state: "IN_TRANSIT", totalNgwee: 5_000, deliveryNgwee: 1_500, currency: "ZMW", countryCode: "ZM", createdMs: now - 86_400_000 },
    { state: "ESCROW_LOCKED", totalNgwee: 300_000, currency: "KES", countryCode: "KE", restaurant: false, createdMs: now },
    { state: "CANCELLED", totalNgwee: 9_999, createdMs: now },
    { state: "REFUNDED", totalNgwee: 4_000, restaurant: true, createdMs: now },
  ];
  it("never adds money across currencies; legacy orders are Zambian kwacha", () => {
    const s = summariseOrders(orders);
    expect(s.gmv).toEqual({ ZMW: 15_000, KES: 300_000 });
    expect(s.held).toEqual({ ZMW: 1_500, KES: 300_000 }); // in transit holds only the delivery fee
    expect(s).toMatchObject({ count: 5, sales: 3, open: 2, delivered: 1, refunded: 1, restaurant: 1 });
    expect(s.byCountry).toEqual({ ZM: 4, KE: 1 });
    expect(s.averageBasket).toEqual({ ZMW: 7_500, KES: 300_000 });
  });
  it("filters by country, treating missing country as Zambia", () => {
    expect(inCountry(orders, "ZM")).toHaveLength(4);
    expect(inCountry(orders, "KE")).toHaveLength(1);
    expect(inCountry(orders, null)).toHaveLength(5);
  });
  it("summarises parcels with a delivery success rate", () => {
    const s = summariseParcels([{ status: "DELIVERED", totalNgwee: 4_000, org: true }, { status: "DELIVERY_FAILED", totalNgwee: 3_000 }, { status: "PENDING_PAYMENT", totalNgwee: 1 },
      { status: "IN_TRANSIT_INTERTOWN", totalNgwee: 9_000, intertown: true }]);
    expect(s).toMatchObject({ count: 4, paid: 3, open: 1, delivered: 1, failed: 1, business: 1, intertown: 1, successPct: 50, revenue: { ZMW: 16_000 } });
  });
  it("builds a gap-free daily series in Lusaka days", () => {
    const d = dailySeries(orders, [{ status: "DELIVERED", createdMs: now }], 7, now);
    expect(d).toHaveLength(7);
    expect(d[6]).toMatchObject({ day: "2026-12-08", orders: 4, parcels: 1, gmv: { ZMW: 10_000, KES: 300_000 } });
    expect(d[5]).toMatchObject({ orders: 1, gmv: { ZMW: 5_000 } });
    expect(d[0].orders).toBe(0);
  });
  it("only allows the offered windows", () => { expect(clampDays(30)).toBe(30); expect(clampDays(365)).toBe(7); expect(clampDays("x")).toBe(7); });
});
