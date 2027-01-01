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
    expect(cleanPolicy({ stream: "booking_fee", countryCode: "ZM", currency: "ZMW", fixedMinor: 0, pct: 0 }, NOW)).toMatch(/fixed amount, a percentage, or both/);
    expect(cleanPolicy({ stream: "rental_commission", countryCode: "ZM", currency: "ZMW", fixedMinor: 0 }, NOW)).toMatch(/fixed amount, a percentage, or both/); // left blank isn't 0%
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
    expect(canMove("PAYMENT_CONFIRMED", "CANCELLED")).toBe(true); // paid cancellation with refund (Phase 2)
    expect(canMove("ACTIVE", "CANCELLED")).toBe(false);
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
    expect(q.commissionPreviewMinor).toBe(28_500); // 10% of K2,850 before tax; the operator keeps the tax in full
    expect(q.operatorNetPreviewMinor).toBe(285_000 - 28_500 + q.taxMinor);
    expect(q.operatorNetPreviewMinor).toBe(q.rentalTotalMinor - q.commissionPreviewMinor);
    expect(q.terms).toEqual({ mileageKmPerDay: 200, excessPerKmMinor: 500, lateReturnPerHourMinor: null });
    expect(q.commissionPolicy).toEqual({ id: "com", version: 1 });
    // no policies set: no fee, no commission (never invented)
    const bare = buildQuote({ startMs: start, endMs: end, unit: "DAY" }, { DAY: 80_000 }, {}, null, null);
    expect(bare).toMatchObject({ bookingFeeMinor: 0, commissionPreviewMinor: 24_000, operatorNetPreviewMinor: 216_000, payableMinor: 240_000 });
    expect(buildQuote({ startMs: start, endMs: end, unit: "DAY" }, { DAY: 80_000 }, { discountMinor: 999_999 }, null, null)).toMatch(/discount/);
    expect(buildQuote({ startMs: start, endMs: end, unit: "DAY" }, { DAY: 80_000 }, { chauffeurMinor: -1 }, null, null)).toMatch(/chauffeur/);
  });
});

import { cancellationRefund, cleanDeductions, cleanInspection, newDamages, settlement, suggestedCharges, agreementSections } from "../src/hire/model";
import { textPdf } from "../src/hire/pdf";

describe("phase 2: inspections, deductions, settlement, cancellation", () => {
  const own = (p: string) => p.startsWith("kyc/u/");
  const photos = ["kyc/u/1", "kyc/u/2", "kyc/u/3", "kyc/u/4"];
  it("inspections need odometer, fuel, 4+ own photos and valid marks; new damage is what wasn't there before", () => {
    expect(cleanInspection({ odometerKm: 1000, fuel: 8, photos: photos.slice(0, 3) }, own)).toMatch(/at least 4 photos/);
    expect(cleanInspection({ odometerKm: 1000, fuel: 8, photos: ["kyc/x/1", ...photos] }, own)).toMatch(/Invalid photo/);
    expect(cleanInspection({ odometerKm: 1000, fuel: 9, photos }, own)).toMatch(/fuel/);
    const pre = cleanInspection({ odometerKm: 1000, fuel: 8, photos, marks: [{ zone: "rear_bumper", type: "scratch" }] }, own) as any;
    const post = cleanInspection({ odometerKm: 1900, fuel: 6, photos, marks: [{ zone: "rear_bumper", type: "scratch" }, { zone: "bonnet", type: "dent" }] }, own) as any;
    expect(newDamages(pre, post)).toEqual([expect.objectContaining({ zone: "bonnet", type: "dent" })]);
    const sug = suggestedCharges({ startMs: 0, endMs: 3 * 86_400_000, terms: { mileageKmPerDay: 200, excessPerKmMinor: 500, lateReturnPerHourMinor: 10_000 } }, pre, post, 3 * 86_400_000 + 3 * 3_600_000, 60);
    expect(sug).toEqual([{ kind: "late", label: "Late return (2 h)", amountMinor: 20_000 }, { kind: "excess_km", label: "Extra distance (300 km)", amountMinor: 150_000 }]);
  });
  it("deductions are capped at the deposit", () => {
    expect(cleanDeductions([{ kind: "damage", amountMinor: 60_000 }, { kind: "fuel", amountMinor: 50_000 }], 100_000)).toMatch(/more than the deposit/);
    expect(cleanDeductions([{ kind: "teleport", amountMinor: 1 }], 100_000)).toMatch(/Check the deductions/);
    expect(cleanDeductions([{ kind: "fuel", amountMinor: 20_000 }], 100_000)).toHaveLength(1);
  });
  it("settlement balances: operator gets charges − commission + deductions; customer gets the rest of the deposit", () => {
    const q = { rentalTotalMinor: 300_000, bookingFeeMinor: 1500, depositMinor: 100_000, commissionPreviewMinor: 30_000 };
    expect(settlement(q, 20_000)).toEqual({ commissionMinor: 30_000, bookingFeeMinor: 1500, deductionsMinor: 20_000, operatorMinor: 290_000, refundMinor: 80_000, check: true });
    expect(settlement(q, 999_999).deductionsMinor).toBe(100_000);
  });
  it("paid cancellation: customer pays the cancellation fee (and the booking fee unless refundable); operator cancels → full refund", () => {
    const q = { rentalTotalMinor: 300_000, bookingFeeMinor: 1500, depositMinor: 100_000, payableMinor: 401_500 };
    const fee = { fixedMinor: 0, pct: 20, minMinor: null, maxMinor: null };
    expect(cancellationRefund(q, "customer", fee, false)).toEqual({ refundMinor: 401_500 - 60_000 - 1500, operatorFeeMinor: 60_000, platformKeepsMinor: 1500 });
    expect(cancellationRefund(q, "customer", null, true).refundMinor).toBe(401_500);
    expect(cancellationRefund(q, "operator", fee, false).refundMinor).toBe(401_500);
  });
  it("agreement sections include charges, terms and the legal-review notice; the PDF is a valid document", () => {
    const quote: any = { rentalTotalMinor: 300_000, taxMinor: 0, bookingFeeMinor: 1500, depositMinor: 100_000, payableMinor: 401_500, terms: { mileageKmPerDay: 200, excessPerKmMinor: 500, lateReturnPerHourMinor: null } };
    const s = agreementSections({ rentalId: "HR1", operatorName: "Op", customerName: "Cu", driverName: "Cu", licenceNo: "L1", vehicle: "Toyota", registration: "ABC 1", startText: "a", endText: "b",
      chauffeur: false, currency: "ZMW", quote, clauses: ["No smoking in the car."], money: (m) => `K${m / 100}` });
    const all = JSON.stringify(s);
    expect(all).toMatch(/K4015/); expect(all).toMatch(/200 km per day/); expect(all).toMatch(/DRAFT FOR LEGAL REVIEW/); expect(all).toMatch(/No smoking/);
    const pdf = textPdf("Agreement", s, "HR1");
    expect(pdf.subarray(0, 8).toString()).toBe("%PDF-1.4");
    expect(pdf.subarray(-6).toString()).toMatch(/%%EOF/);
  });
});

import { trackStatus, cleanPoints, cleanGeofence, outside } from "../src/hire/model";
describe("phase 3: tracking", () => {
  const N = 1_800_000_000_000;
  it("status is honest: live < 5 min, delayed < 30 min, then offline; revoked/not agreed/stopped", () => {
    expect(trackStatus({ consent: true, lastTs: N - 60_000 }, true, N)).toBe("LIVE");
    expect(trackStatus({ consent: true, lastTs: N - 10 * 60_000 }, true, N)).toBe("DELAYED");
    expect(trackStatus({ consent: true, lastTs: N - 60 * 60_000 }, true, N)).toBe("OFFLINE");
    expect(trackStatus({ consent: true }, true, N)).toBe("OFFLINE");
    expect(trackStatus({ consent: false, revoked: true }, true, N)).toBe("PERMISSION_REVOKED");
    expect(trackStatus({}, true, N)).toBe("NOT_CONSENTED");
    expect(trackStatus({ consent: true, lastTs: N }, false, N)).toBe("STOPPED");
  });
  it("buffered points keep their times; junk, future and duplicate points are dropped; sorted", () => {
    const pts = cleanPoints([{ lat: -15.4, lng: 28.3, ts: N - 1000 }, { lat: -15.41, lng: 28.31, ts: N - 5000 }, { lat: 0, lng: 0, ts: N }, { lat: 95, lng: 1, ts: N },
      { lat: -15.4, lng: 28.3, ts: N + 10 * 60_000 }, { lat: -15.4, lng: 28.3, ts: N - 1000 }], N - 86_400_000, N);
    expect(pts.map((p) => p.ts)).toEqual([N - 5000, N - 1000]);
  });
  it("geofence: validated, and outside is by great-circle distance", () => {
    expect(cleanGeofence({ lat: -15.4, lng: 28.3, radiusKm: 0 })).toMatch(/1 to 2,000/);
    const g = cleanGeofence({ lat: -15.4167, lng: 28.2833, radiusKm: 50 }) as any;
    expect(outside(g, { lat: -15.42, lng: 28.3 })).toBe(false);   // Lusaka
    expect(outside(g, { lat: -12.97, lng: 28.64 })).toBe(true);   // Ndola, ~270 km
    expect(outside(null, { lat: 0, lng: 0 })).toBe(false);
  });
});

import { complianceState, reminderDue, can, profitRow, ownerSplit } from "../src/hire/model";
describe("phase 4: fleet management", () => {
  const N = 1_800_000_000_000, D = 86_400_000;
  it("expired compliance puts the vehicle on hold; reminders at 30, 7 and 1 days", () => {
    expect(complianceState({ insurance: N - 1, fitness: N + 10 * D }, N)).toEqual({ hold: true, expired: ["insurance"], dueSoon: [{ key: "fitness", days: 10 }] });
    expect(complianceState({}, N).hold).toBe(false);
    expect(reminderDue(N + 30 * D, N)).toBe(30); expect(reminderDue(N + 7 * D, N)).toBe(7); expect(reminderDue(N + 1 * D, N)).toBe(1);
    expect(reminderDue(N + 20 * D, N)).toBe(30); expect(reminderDue(N + 3 * D, N)).toBe(7); expect(reminderDue(N + 40 * D, N)).toBeNull(); expect(reminderDue(N - D, N)).toBeNull();
  });
  it("staff roles: agents handle requests only, inspectors inspections only, finance sees money only", () => {
    expect(can("agent", "requests")).toBe(true); expect(can("agent", "inspections")).toBe(false);
    expect(can("inspector", "inspections")).toBe(true); expect(can("inspector", "sign")).toBe(false);
    expect(can("finance", "finance")).toBe(true); expect(can("manager", "staff")).toBe(false); expect(can("owner", "staff")).toBe(true);
  });
  it("profit and utilisation; owner share", () => {
    expect(profitRow({ earnedMinor: 500_000, maintenanceMinor: 120_000, subscriptionMinor: 30_000, bookedDays: 45 }, 90)).toMatchObject({ profitMinor: 350_000, utilisationPct: 50 });
    expect(ownerSplit(310_000, 60)).toEqual({ ownerMinor: 186_000, operatorMinor: 124_000 });
    expect(ownerSplit(310_000, null)).toEqual({ ownerMinor: 0, operatorMinor: 310_000 });
  });
});

import { needsApproval } from "../src/hire/corporate";
describe("phase 7: corporate approval rule", () => {
  it("approval when above the threshold or the booker's monthly limit", () => {
    expect(needsApproval(500_000, 300_000, null, 0)).toMatch(/threshold/);
    expect(needsApproval(200_000, 300_000, 400_000, 250_000)).toMatch(/monthly limit/);
    expect(needsApproval(200_000, 300_000, 400_000, 100_000)).toBeNull();
    expect(needsApproval(200_000, null, null, 0)).toBeNull();
  });
});

describe("fleet management access (Rent out your cars must be approved first)", () => {
  it("opens only for a verified operator or active staff of a verified operator", async () => {
    const { fleetAccess } = await import("../src/hire/model");
    expect(fleetAccess(null, null)).toEqual({ fleet: false, role: null, status: "NONE" });
    for (const s of ["DRAFT", "PENDING", "UNDER_REVIEW", "REJECTED", "SUSPENDED"]) expect(fleetAccess({ status: s }, null).fleet).toBe(false);
    expect(fleetAccess({ status: "VERIFIED" }, null)).toEqual({ fleet: true, role: "owner", status: "VERIFIED" });
    expect(fleetAccess(null, { active: true, role: "agent", operatorStatus: "VERIFIED" })).toEqual({ fleet: true, role: "agent", status: "VERIFIED" });
    expect(fleetAccess(null, { active: true, role: "agent", operatorStatus: "PENDING" }).fleet).toBe(false);
    expect(fleetAccess(null, { active: false, role: "manager", operatorStatus: "VERIFIED" }).fleet).toBe(false);
    expect(fleetAccess({ status: "PENDING" }, { active: true, role: "manager", operatorStatus: "VERIFIED" }).role).toBe("manager");
  });
});
