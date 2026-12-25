import { describe, expect, it } from "vitest";
import {
  addMonths, applyPolicy, approvalProblem, bookableProblem, buildQuote, canMove, cleanPolicy, cleanRates, daysBetween, dayKey, mergeHire,
  regKey, requestProblem, resolvePolicy, subscriptionStatusAt, subscriptionWindow, unitsFor, type Policy,
} from "../src/hire/model";

const NOW = Date.UTC(2027, 0, 10, 8, 0, 0); // 10 Jan 2027, 10:00 Lusaka
const pol = (o: Partial<Policy>): Policy => ({ id: "p", stream: "rental_commission", countryCode: "ZM", currency: "ZMW", categoryId: null, period: null, fixedMinor: 0, pct: 10,
  minMinor: null, maxMinor: null, effectiveFromMs: 0, effectiveToMs: null, status: "ACTIVE", version: 1, ...o });

describe("commercial policies", () => {
  it("validates drafts: subscriptions are fixed prices per period; commissions fixed, % or both", () => {
    expect(cleanPolicy({ stream: "vehicle_subscription", countryCode: "ZM", currency: "ZMW", period: "MONTHLY", fixedMinor: 25000 }, NOW)).toMatchObject({ fixedMinor: 25000, pct: 0 });
    expect(cleanPolicy({ stream: "vehicle_subscription", countryCode: "ZM", currency: "ZMW", fixedMinor: 25000 }, NOW)).toMatch(/monthly, quarterly or annual/);
    expect(cleanPolicy({ stream: "vehicle_subscription", countryCode: "ZM", currency: "ZMW", period: "ANNUAL", pct: 5 }, NOW)).toMatch(/fixed price/);
    expect(cleanPolicy({ stream: "rental_commission", countryCode: "ZM", currency: "ZMW", fixedMinor: 0, pct: 0 }, NOW)).toMatch(/fixed amount, a percentage, or both/);
    expect(cleanPolicy({ stream: "rental_commission", countryCode: "ZM", currency: "ZMW", fixedMinor: 1000, pct: 8, minMinor: 5000, maxMinor: 1000 }, NOW)).toMatch(/minimum can't be above/);
    expect(cleanPolicy({ stream: "nope", countryCode: "ZM", currency: "ZMW" }, NOW)).toMatch(/what this price is for/);
  });
  it("resolves the most specific active policy in its date window", () => {
    const list = [pol({ id: "generic", pct: 10 }), pol({ id: "suv", categoryId: "suv", pct: 12 }), pol({ id: "suvDay", categoryId: "suv", period: "DAY", pct: 15 }),
      pol({ id: "future", categoryId: "suv", period: "DAY", pct: 20, effectiveFromMs: NOW + 1 }), pol({ id: "draft", categoryId: "suv", period: "DAY", pct: 30, status: "DRAFT" }),
      pol({ id: "usd", currency: "USD", pct: 1 })];
    const q = { stream: "rental_commission" as const, countryCode: "ZM", currency: "ZMW" };
    expect(resolvePolicy(list, { ...q, categoryId: "suv", period: "DAY" }, NOW)?.id).toBe("suvDay");
    expect(resolvePolicy(list, { ...q, categoryId: "suv", period: "WEEK" }, NOW)?.id).toBe("suv");
    expect(resolvePolicy(list, { ...q, categoryId: "sedan", period: "DAY" }, NOW)?.id).toBe("generic");
    expect(resolvePolicy(list, { ...q, categoryId: "suv", period: "DAY" }, NOW + 2)?.id).toBe("future");
    expect(resolvePolicy(list, { ...q, countryCode: "MW" }, NOW)).toBeNull();
  });
  it("applies fixed + %, with min/max caps", () => {
    expect(applyPolicy({ fixedMinor: 500, pct: 10, minMinor: null, maxMinor: null }, 100_000)).toBe(10_500);
    expect(applyPolicy({ fixedMinor: 0, pct: 10, minMinor: 2000, maxMinor: null }, 1000)).toBe(2000);
    expect(applyPolicy({ fixedMinor: 0, pct: 10, minMinor: null, maxMinor: 5000 }, 100_000)).toBe(5000);
  });
  it("maker-checker: the creator can't approve their own policy", () => {
    expect(approvalProblem({ status: "PENDING_APPROVAL", createdBy: "a" }, "a", true)).toMatch(/second admin/);
    expect(approvalProblem({ status: "PENDING_APPROVAL", createdBy: "a" }, "b", true)).toBeNull();
    expect(approvalProblem({ status: "PENDING_APPROVAL", createdBy: "a" }, "a", false)).toBeNull();
    expect(approvalProblem({ status: "DRAFT", createdBy: "a" }, "b", true)).toMatch(/waiting for approval/);
  });
});

describe("vehicles, subscriptions and availability", () => {
  it("rates need at least one unit; registration keys ignore spacing", () => {
    expect(cleanRates({ DAY: 80000 })).toEqual({ DAY: 80000 });
    expect(cleanRates({})).toMatch(/at least one/);
    expect(cleanRates({ DAY: -5 })).toMatch(/day rate/);
    expect(regKey("ZM", "abz 1234")).toBe(regKey("ZM", "ABZ-1234"));
  });
  it("a vehicle takes bookings only when approved, operator verified, subscription active and the country on", () => {
    const v = { status: "APPROVED" }, op = { status: "VERIFIED" }, sub = { status: "ACTIVE", untilMs: NOW + 1000 };
    expect(bookableProblem(v, op, sub, true, NOW)).toBeNull();
    expect(bookableProblem(v, op, sub, false, NOW)).toMatch(/isn't available in this country/);
    expect(bookableProblem({ status: "MAINTENANCE" }, op, sub, true, NOW)).toMatch(/maintenance/);
    expect(bookableProblem(v, { status: "PENDING" }, sub, true, NOW)).toMatch(/operator isn't verified/);
    expect(bookableProblem(v, op, { status: "ACTIVE", untilMs: NOW - 1 }, true, NOW)).toMatch(/subscription isn't active/);
  });
  it("subscription periods: calendar months, early renewal extends from the expiry, grace then expiry", () => {
    expect(new Date(addMonths(Date.UTC(2027, 0, 31), 1)).toISOString().slice(0, 10)).toBe("2027-02-28");
    const w = subscriptionWindow({ untilMs: NOW + 5 * 86_400_000 }, "QUARTERLY", NOW);
    expect(w.startMs).toBe(NOW + 5 * 86_400_000);
    expect(subscriptionWindow(undefined, "MONTHLY", NOW).startMs).toBe(NOW);
    const s = { status: "ACTIVE", untilMs: NOW };
    expect(subscriptionStatusAt(s, 3, NOW - 1)).toBe("ACTIVE");
    expect(subscriptionStatusAt(s, 3, NOW + 86_400_000)).toBe("GRACE");
    expect(subscriptionStatusAt(s, 3, NOW + 4 * 86_400_000)).toBe("EXPIRED");
    expect(subscriptionStatusAt({ status: "SUSPENDED", untilMs: NOW + 1e9 }, 3, NOW)).toBe("SUSPENDED");
  });
  it("day keys are local (Lusaka) days; a hire holds every day it touches", () => {
    expect(dayKey(Date.UTC(2027, 0, 10, 22, 30))).toBe("20270111"); // 00:30 next day in Lusaka
    expect(daysBetween(Date.UTC(2027, 0, 10, 6), Date.UTC(2027, 0, 12, 6))).toEqual(["20270110", "20270111", "20270112"]);
    expect(daysBetween(Date.UTC(2027, 0, 10, 6), Date.UTC(2027, 0, 10, 9))).toEqual(["20270110"]);
  });
});

describe("bookings and quotations", () => {
  const c = mergeHire({});
  it("defaults: 24 h to confirm, maker-checker on, every country off", () => {
    expect(c).toMatchObject({ confirmHours: 24, makerChecker: true, countries: {} });
  });
  it("request checks: lead time, horizon, length, and an offered rental type", () => {
    const start = NOW + 2 * 3_600_000;
    expect(requestProblem({ startMs: start, endMs: start + 2 * 86_400_000, unit: "DAY" }, { DAY: 1 }, c, NOW)).toBeNull();
    expect(requestProblem({ startMs: NOW + 60_000, endMs: NOW + 86_400_000, unit: "DAY" }, { DAY: 1 }, c, NOW)).toMatch(/at least 60 minutes/);
    expect(requestProblem({ startMs: start, endMs: start + 200 * 86_400_000, unit: "DAY" }, { DAY: 1 }, c, NOW)).toMatch(/up to 120 days/);
    expect(requestProblem({ startMs: start, endMs: start + 86_400_000, unit: "HOUR" }, { DAY: 1 }, c, NOW)).toMatch(/by the hour/);
    expect(unitsFor(0, 25 * 3_600_000, "DAY")).toBe(2);
  });
  it("states move forward only; paid states can't be cancelled from the waiting stages' paths", () => {
    expect(canMove("PENDING_OPERATOR", "QUOTED")).toBe(true);
    expect(canMove("AWAITING_PAYMENT", "PAYMENT_CONFIRMED")).toBe(true);
    expect(canMove("PAYMENT_CONFIRMED", "CANCELLED")).toBe(false);
    expect(canMove("COMPLETED", "ACTIVE")).toBe(false);
  });
  it("builds the quote on the server: rate × units + extras − discount + tax; booking fee and deposit apart; commission previewed", () => {
    const start = NOW, end = NOW + 3 * 86_400_000;
    const fee = pol({ id: "fee", stream: "booking_fee", fixedMinor: 1000, pct: 0 });
    const com = pol({ id: "com", pct: 10 });
    const q = buildQuote({ startMs: start, endMs: end, unit: "DAY" }, { DAY: 80_000 }, { chauffeurMinor: 30_000, outOfTownMinor: 20_000, discountMinor: 10_000, taxPct: 16, depositMinor: 100_000,
      extras: [{ label: "Child seat", amountMinor: 5000 }], mileageKmPerDay: 200, excessPerKmMinor: 500 }, fee, com);
    if (typeof q === "string") throw new Error(q);
    expect(q.baseMinor).toBe(240_000);
    expect(q.subtotalMinor).toBe(240_000 + 30_000 + 20_000 + 5000 - 10_000);
    expect(q.taxMinor).toBe(Math.round(q.subtotalMinor * 0.16));
    expect(q.rentalTotalMinor).toBe(q.subtotalMinor + q.taxMinor);
    expect(q.bookingFeeMinor).toBe(1000);
    expect(q.payableMinor).toBe(q.rentalTotalMinor + 1000 + 100_000);
    expect(q.commissionPreviewMinor).toBe(Math.round(q.rentalTotalMinor * 0.1));
    expect(q.operatorNetPreviewMinor).toBe(q.rentalTotalMinor - q.commissionPreviewMinor);
    expect(q.terms).toEqual({ mileageKmPerDay: 200, excessPerKmMinor: 500, lateReturnPerHourMinor: null });
    expect(q.commissionPolicy).toEqual({ id: "com", version: 1 });
    // no policies set: no fee, no commission (never invented)
    const bare = buildQuote({ startMs: start, endMs: end, unit: "DAY" }, { DAY: 80_000 }, {}, null, null);
    expect(bare).toMatchObject({ bookingFeeMinor: 0, commissionPreviewMinor: 0, payableMinor: 240_000 });
    expect(buildQuote({ startMs: start, endMs: end, unit: "DAY" }, { DAY: 80_000 }, { discountMinor: 999_999 }, null, null)).toMatch(/discount/);
    expect(buildQuote({ startMs: start, endMs: end, unit: "DAY" }, { DAY: 80_000 }, { chauffeurMinor: -1 }, null, null)).toMatch(/chauffeur/);
  });
});
