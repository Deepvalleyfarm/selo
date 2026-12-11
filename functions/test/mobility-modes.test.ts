import { describe, expect, it } from "vitest";
import * as Md from "../src/trips/modes";
import { canMoveTrip } from "../src/trips/model";
import { mergeMobility } from "../src/mobility/model";

const B = Md.mergeBooking({ offers: { ZM: true }, scheduled: { ZM: true }, preferences: { ZM: ["AC", "CHILD_SEAT", "QUIET", "NOPE"] } });
const now = Date.UTC(2026, 11, 11, 10, 0);

describe("booking rules", () => {
  it("defaults keep new options off except book-for-others and 2 stops", () => {
    const d = Md.mergeBooking(null);
    expect(Md.offersOn(d, "ZM")).toBe(false);
    expect(Md.scheduledOn(d, "ZM")).toBe(false);
    expect(Md.corporateOn(d, "ZM")).toBe(false);
    expect(Md.bookForOtherOn(d, "ZM")).toBe(true);
    expect(d.maxStops).toBe(2);
    expect(mergeMobility(null).booking.offerMinPct).toBe(80);
  });
  it("cleans unknown preferences and clamps limits", () => {
    expect(B.preferences.ZM).toEqual(["AC", "CHILD_SEAT", "QUIET"]);
    expect(Md.mergeBooking({ offerMinPct: 10, offerMaxPct: 999 })).toMatchObject({ offerMinPct: 50, offerMaxPct: 300 });
  });
  it("driver offers must stay within the % limits of the platform fare", () => {
    expect(Md.fareOfferProblem(B, 10000, 8000)).toBeNull();
    expect(Md.fareOfferProblem(B, 10000, 15000)).toBeNull();
    expect(Md.fareOfferProblem(B, 10000, 7999)).toMatch(/between/);
    expect(Md.fareOfferProblem(B, 10000, 15001)).toMatch(/between/);
    expect(Md.fareOfferProblem(B, 10000, "x")).toMatch(/Enter/);
  });
  it("splits an agreed fare like the price list", () => {
    expect(Md.splitFare(10000, 8, 5)).toEqual({ fareNgwee: 10000, platformFeeNgwee: 800, socialFundNgwee: 500, driverEarningsNgwee: 8700 });
  });
  it("schedules only ahead within the window, and only where switched on", () => {
    expect(Md.scheduleProblem(B, "ZM", now + 10 * 60_000, now)).toMatch(/at least 30/);
    expect(Md.scheduleProblem(B, "ZM", now + 60 * 60_000, now)).toBeNull();
    expect(Md.scheduleProblem(B, "ZM", now + 8 * 86_400_000, now)).toMatch(/7 days/);
    expect(Md.scheduleProblem(B, "MW", now + 60 * 60_000, now)).toMatch(/aren't available/);
    const w = Md.scheduleWindow(B, now + 3_600_000, 10);
    expect(w.dispatchAtMs).toBe(now + 45 * 60_000);
    expect(w.searchUntilMs).toBe(now + 70 * 60_000);
  });
  it("book for someone else needs the traveller's name and number", () => {
    expect(Md.otherPassengerProblem({ name: "A", msisdn: "0977" })).toMatch(/name/);
    expect(Md.otherPassengerProblem({ name: "Mum", msisdn: "" })).toMatch(/phone/);
    expect(Md.otherPassengerProblem({ name: "Mum", msisdn: "0977123456" })).toBeNull();
    expect(Md.cleanPayer("PASSENGER")).toBe("PASSENGER");
    expect(Md.cleanPayer("x")).toBe("BOOKER");
  });
  it("preferences: only offered ones, and vehicle features must match", () => {
    expect(Md.cleanPreferences(["AC"], B.preferences.ZM).problem).toBeNull();
    expect(Md.cleanPreferences(["PET_FRIENDLY"], B.preferences.ZM).problem).toMatch(/isn't offered/);
    expect(Md.featuresMissing(["AC", "QUIET", "CHILD_SEAT"], ["AC"])).toEqual(["CHILD_SEAT"]);
    expect(Md.featuresMissing(["QUIET"], [])).toEqual([]);
    expect(Md.cleanFeatures(["AC", "QUIET", "BAD"])).toEqual(["AC"]);
  });
  it("reliability bonus: new drivers neutral, bounded either way", () => {
    expect(Md.reliabilityBonus(80)).toBe(0);
    expect(Md.reliabilityBonus(100)).toBe(6);
    expect(Md.reliabilityBonus(0)).toBe(-6);
  });
  it("business rides: reference, per-trip and monthly limits", () => {
    const o = Md.cleanOrgMobility({ enabled: true, perTripLimitNgwee: 20000, monthlyLimitNgwee: 50000, requireReference: true });
    expect(Md.orgSpendProblem(o, 10000, 0, "")).toMatch(/reference/);
    expect(Md.orgSpendProblem(o, 25000, 0, "CC-1")).toMatch(/per trip/);
    expect(Md.orgSpendProblem(o, 15000, 40000, "CC-1")).toMatch(/monthly/);
    expect(Md.orgSpendProblem(o, 10000, 40000, "CC-1")).toBeNull();
    expect(Md.orgSpendProblem(Md.cleanOrgMobility({}), 1, 0, "x")).toMatch(/aren't switched on/);
    expect(Md.monthKey(now)).toBe("202612");
  });
  it("SCHEDULED trips only move to searching or cancelled (pay at boarding)", () => {
    expect(canMoveTrip("SCHEDULED", "SEARCHING", "BOARDING")).toBe(true);
    expect(canMoveTrip("SCHEDULED", "CANCELLED", "BOARDING")).toBe(true);
    expect(canMoveTrip("SCHEDULED", "DRIVER_ASSIGNED", "BOARDING")).toBe(false);
    expect(canMoveTrip("SCHEDULED", "SEARCHING", "REQUEST")).toBe(false);
  });
});

describe("carpool rules", () => {
  // Lusaka-ish straight route west → east, ~11 km.
  const j = { origin: { lat: -15.40, lng: 28.25 }, destination: { lat: -15.40, lng: 28.35 } };
  const R = Md.mergeCarpool(null);
  it("a passenger along the route fits with a small detour", () => {
    const f = Md.carpoolFit(j, { lat: -15.401, lng: 28.27 }, { lat: -15.402, lng: 28.33 }, R);
    expect(f.ok).toBe(true);
  });
  it("going the other way, or a big detour, doesn't fit", () => {
    expect(Md.carpoolFit(j, { lat: -15.40, lng: 28.33 }, { lat: -15.40, lng: 28.27 }, R)).toMatchObject({ ok: false, reason: "Going the other way." });
    expect(Md.carpoolFit(j, { lat: -15.43, lng: 28.27 }, { lat: -15.43, lng: 28.33 }, R)).toMatchObject({ ok: false });
    expect(Md.carpoolFit(j, { lat: -15.40, lng: 28.10 }, { lat: -15.40, lng: 28.20 }, R)).toMatchObject({ ok: false });
  });
  it("other passengers' stops stay in the route", () => {
    const withStops = { ...j, stops: [{ lat: -15.41, lng: 28.28 }, { lat: -15.41, lng: 28.31 }] };
    const f = Md.carpoolFit(withStops, { lat: -15.401, lng: 28.27 }, { lat: -15.402, lng: 28.33 }, R);
    expect(f.ok).toBe(true);
  });
  it("price per seat cap is a share of the solo fare, rounded down to whole units", () => {
    expect(Md.maxSeatPrice(12345, R)).toBe(7400);
  });
  it("seat state machine: no boarding without payment, no release before drop-off", () => {
    expect(Md.canMoveSeat("ARRIVED", "BOARDED")).toBe(false);
    expect(Md.canMoveSeat("AWAITING_PAYMENT", "BOARDED")).toBe(false);
    expect(Md.canMoveSeat("PAID", "BOARDED")).toBe(true);
    expect(Md.canMoveSeat("BOARDED", "CANCELLED")).toBe(false);
    expect(Md.canMoveSeat("REQUESTED", "EXPIRED")).toBe(true);
    expect(Md.SEAT_CANCELLABLE).not.toContain("BOARDED");
  });
});
