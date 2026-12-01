/** Logistics Phases 5–6: organisation webhook mapping and inter-town rules (pure). */
import { describe, expect, it } from "vitest";
import { canMoveManifest, cleanRoute, combineQuote, linehaulPrice, loadProblem, reconcile, routeProblem, scanMeaning } from "../src/logistics/intertown-rules";
import { ORG_API_SCOPES, ORG_EVENTS, SCOPES, effectiveScopes, shipmentEventsFor } from "../src/open/model";
import { canMoveParcel } from "../src/parcel-rules";

const types = (b: any, a: any) => shipmentEventsFor(b, a).map((e) => e.type);

describe("organisation shipment webhooks", () => {
  it("booked on create; payment.received only on PENDING_PAYMENT → AWAITING_RIDER when paid", () => {
    expect(types(null, { status: "PENDING_PAYMENT" })).toEqual(["shipment.booked"]);
    expect(types(null, { status: "AWAITING_RIDER" })).toEqual(["shipment.booked"]);
    expect(types({ status: "PENDING_PAYMENT" }, { status: "AWAITING_RIDER", paymentStatus: "PAID" })).toEqual(["payment.received"]);
    expect(types({ status: "PENDING_PAYMENT" }, { status: "PENDING_PAYMENT", paymentStatus: "FAILED" })).toEqual([]);
  });
  it("local delivery: assigned, collected + out_for_delivery, delivered once (DELIVERED then COMPLETED)", () => {
    expect(types({ status: "AWAITING_RIDER" }, { status: "RIDER_ASSIGNED" })).toEqual(["shipment.assigned"]);
    expect(types({ status: "RIDER_ASSIGNED" }, { status: "IN_TRANSIT" })).toEqual(["shipment.collected", "shipment.out_for_delivery"]);
    expect(types({ status: "AWAITING_DELIVERY_CODE" }, { status: "IN_TRANSIT" })).toEqual([]);
    expect(types({ status: "AWAITING_DELIVERY_CODE" }, { status: "DELIVERED" })).toEqual(["shipment.delivered"]);
    expect(types({ status: "DELIVERED" }, { status: "COMPLETED" })).toEqual([]);
    expect(types({ status: "AWAITING_DELIVERY_CODE" }, { status: "COMPLETED" })).toEqual(["shipment.delivered"]);
    expect(types({ status: "IN_TRANSIT" }, { status: "DELIVERY_FAILED" })).toEqual(["shipment.failed"]);
    expect(types({ status: "AWAITING_RIDER" }, { status: "CANCELLED" })).toEqual(["shipment.cancelled"]);
    expect(types({ status: "DELIVERY_FAILED" }, { status: "DELIVERY_FAILED", returned: true })).toEqual(["shipment.returned"]);
  });
  it("inter-town legs: collected → hub_arrival (origin) → in_transit → hub_arrival (destination) → out_for_delivery", () => {
    expect(types({ status: "RIDER_ASSIGNED", leg: "first_mile" }, { status: "IN_TRANSIT", leg: "first_mile" })).toEqual(["shipment.collected"]);
    const origin = shipmentEventsFor({ status: "IN_TRANSIT" }, { status: "AT_ORIGIN_HUB", leg: "linehaul" });
    const dest = shipmentEventsFor({ status: "IN_TRANSIT_INTERTOWN" }, { status: "AT_DESTINATION_HUB", leg: "last_mile" });
    expect(origin[0].type).toBe("shipment.hub_arrival"); expect(dest[0].type).toBe("shipment.hub_arrival");
    expect(origin[0].version).not.toBe(dest[0].version); // two hub arrivals are two events
    expect(types({ status: "AT_ORIGIN_HUB" }, { status: "IN_TRANSIT_INTERTOWN" })).toEqual(["shipment.in_transit"]);
    expect(types({ status: "RIDER_ASSIGNED", leg: "last_mile" }, { status: "IN_TRANSIT", leg: "last_mile" })).toEqual(["shipment.out_for_delivery"]);
    expect(types({ status: "AT_DESTINATION_HUB", leg: "hub_collect" }, { status: "COMPLETED", leg: "hub_collect" })).toEqual(["shipment.delivered"]);
  });
  it("organisation integrations get organisation scopes and events only", () => {
    expect(ORG_API_SCOPES.every((s) => SCOPES[s])).toBe(true);
    expect(effectiveScopes({ scopes: ORG_API_SCOPES, services: { commerce: false, logistics: true } })).toEqual(ORG_API_SCOPES);
    expect(effectiveScopes({ scopes: ORG_API_SCOPES, services: { commerce: false, logistics: false } })).toEqual(["webhooks:manage"]);
    expect(ORG_EVENTS).toContain("invoice.generated"); expect(ORG_EVENTS).not.toContain("product.created");
  });
});

const route = { originHubId: "hub_a", destHubId: "hub_b", operatorId: "op_1", status: "active" as const, baseNgwee: 5_000, perKgNgwee: 200, operatorSharePct: 70, transitHours: 6 };
const hubA = { name: "Lusaka Hub", cityId: "lusaka", lat: -15.4, lng: 28.3, status: "active" as const }, hubB = { ...hubA, name: "Ndola Hub", cityId: "ndola" };

describe("inter-town pricing", () => {
  it("line-haul = base + per kg × band maximum; operator share and SeloNaChipa margin add up", () => {
    expect(linehaulPrice(route, "Under 1 kg")).toEqual({ linehaulNgwee: 5_200, operatorNgwee: 3_640, marginNgwee: 1_560 });
    const heavy = linehaulPrice(route, "20–30 kg");
    expect(heavy.linehaulNgwee).toBe(5_000 + 200 * 30);
    expect(heavy.operatorNgwee + heavy.marginNgwee).toBe(heavy.linehaulNgwee);
    expect(linehaulPrice({ ...route, operatorSharePct: 140 }, "1–2 kg").marginNgwee).toBe(0); // clamped to 100%
  });
  it("total = first mile + line-haul + last-mile delivery; service fee and insurance once", () => {
    const leg = (d: number) => ({ deliveryNgwee: d, sendingNgwee: 500, insuranceNgwee: 100, totalNgwee: d + 600, riderEarningsNgwee: 0, platformFeeNgwee: 0, socialFundNgwee: 0, etaMin: 30, distanceKm: 5 });
    const q = combineQuote(leg(2_000), linehaulPrice(route, "Under 1 kg"), leg(1_500), 6);
    expect(q.totalNgwee).toBe(2_000 + 600 + 5_200 + 1_500);
    expect(q.etaMin).toBe(30 + 360 + 30);
    expect(combineQuote(leg(2_000), linehaulPrice(route, "Under 1 kg"), null, 6)).toMatchObject({ lastMileNgwee: 0, totalNgwee: 2_600 + 5_200 });
  });
  it("nothing is bookable while the service is off, a route is draft, a hub closed or the operator inactive", () => {
    const op = { status: "active" };
    expect(routeProblem(route, false, hubA, hubB, op)).toMatch(/isn't available yet/);
    expect(routeProblem({ ...route, status: "draft" }, true, hubA, hubB, op)).toMatch(/isn't running/);
    expect(routeProblem(route, true, { ...hubA, status: "inactive" }, hubB, op)).toMatch(/hub/);
    expect(routeProblem(route, true, hubA, hubB, { status: "pending" })).toMatch(/operator/);
    expect(routeProblem(route, true, hubA, hubB, op)).toBeNull();
  });
  it("route form validation", () => {
    expect(cleanRoute({ ...route, destHubId: "hub_a" }).problem).toMatch(/different/);
    expect(cleanRoute({ ...route, baseNgwee: 0 }).problem).toMatch(/base price/);
    expect(cleanRoute({ ...route, operatorSharePct: 101 }).problem).toMatch(/0–100/);
    expect(cleanRoute({ ...route, status: undefined }).route?.status).toBe("draft"); // new routes start as drafts
  });
});

describe("hub scanning, manifests and reconciliation", () => {
  const it_ = { originHubId: "hub_a", destHubId: "hub_b", mode: "door" };
  it("a scan means the right thing at the right hub", () => {
    expect(scanMeaning({ status: "IN_TRANSIT", leg: "first_mile", intertown: it_ }, "hub_a")).toEqual({ action: "receive_first_mile" });
    expect(scanMeaning({ status: "AT_ORIGIN_HUB", intertown: it_ }, "hub_a")).toEqual({ action: "load" });
    expect(scanMeaning({ status: "IN_TRANSIT_INTERTOWN", intertown: it_ }, "hub_b")).toEqual({ action: "receive_linehaul" });
    expect(scanMeaning({ status: "AT_DESTINATION_HUB", intertown: { ...it_, mode: "hub_collect" } }, "hub_b")).toEqual({ action: "collect" });
    expect(scanMeaning({ status: "IN_TRANSIT_INTERTOWN", intertown: it_ }, "hub_a")).toHaveProperty("problem");
    expect(scanMeaning({ status: "IN_TRANSIT", leg: "first_mile", intertown: it_ }, "hub_x")).toEqual({ problem: "This parcel isn't routed through this hub." });
    expect(scanMeaning({ status: "IN_TRANSIT" }, "hub_a")).toHaveProperty("problem");
  });
  it("a parcel is loaded once, on the right route, only from the hub's custody", () => {
    const m = { status: "OPEN", originHubId: "hub_a", destHubId: "hub_b" };
    expect(loadProblem({ status: "AT_ORIGIN_HUB", intertown: it_ }, m)).toBeNull();
    expect(loadProblem({ status: "AT_ORIGIN_HUB", intertown: it_, manifestId: "MNF-1" }, m)).toMatch(/already on a manifest/);
    expect(loadProblem({ status: "IN_TRANSIT", intertown: it_ }, m)).toMatch(/received at the hub/);
    expect(loadProblem({ status: "AT_ORIGIN_HUB", intertown: { ...it_, destHubId: "hub_c" } }, m)).toMatch(/different route/);
    expect(loadProblem({ status: "AT_ORIGIN_HUB", intertown: it_ }, { ...m, status: "DEPARTED" })).toMatch(/closed for loading/);
  });
  it("reconciliation: received, missing, damaged, unexpected", () => {
    expect(reconcile(["a", "b", "c"], ["a", "c", "x"], ["c", "z"])).toEqual({ received: ["a", "c"], missing: ["b"], damaged: ["c"], unexpected: ["x"] });
  });
  it("manifest and parcel state machines", () => {
    expect(canMoveManifest("OPEN", "DEPARTED")).toBe(true); expect(canMoveManifest("OPEN", "CLOSED")).toBe(false); expect(canMoveManifest("CLOSED", "OPEN")).toBe(false);
    expect(canMoveParcel("IN_TRANSIT", "AT_ORIGIN_HUB")).toBe(true);
    expect(canMoveParcel("AT_ORIGIN_HUB", "IN_TRANSIT_INTERTOWN")).toBe(true);
    expect(canMoveParcel("IN_TRANSIT_INTERTOWN", "AT_DESTINATION_HUB")).toBe(true);
    expect(canMoveParcel("AT_DESTINATION_HUB", "AWAITING_RIDER")).toBe(true);
    expect(canMoveParcel("AT_ORIGIN_HUB", "COMPLETED")).toBe(false);
    expect(canMoveParcel("AT_ORIGIN_HUB", "CANCELLED")).toBe(false);
  });
});
