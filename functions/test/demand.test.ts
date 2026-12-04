import { describe, expect, it } from "vitest";
import {
  aggregate, alertText, breakdown, dedupe, feasibleUnassigned, filtersFor, fromOrder, fromParcel, groupOf, levelOf, pickAlert, riderScore, slice, zoneScore,
  type ZoneMeta,
} from "../src/demand/core";
import { CATEGORIES } from "../src/listings";

const NOW = Date.parse("2026-12-04T10:00:00Z"); // 12:00 in Lusaka (not quiet hours)
const ts = (minAgo: number) => ({ toMillis: () => NOW - minAgo * 60_000 });
const CBD = { lat: -15.4167, lng: 28.2833 }, WOOD = { lat: -15.43, lng: 28.32 };
const zones: ZoneMeta[] = [
  { id: "cbd", name: "Lusaka CBD", cityId: "lusaka", centroid: CBD, radiusM: 1500 },
  { id: "woodlands", name: "Woodlands", cityId: "lusaka", centroid: WOOD, radiusM: 2000 },
];
const resolve = (p: { lat: number; lng: number }) => ({ zoneId: Math.abs(p.lat - CBD.lat) < 0.005 ? "cbd" : "woodlands", cityId: "lusaka" });
const opts = { nowMs: NOW, bulkyCategories: ["Furniture", "Building materials"] };
const noLookup = () => undefined;

const order = (over: Record<string, unknown> = {}) => ({ state: "BROADCASTING", riderUid: null, pickupGeo: CBD, dropoffGeo: WOOD, createdAt: ts(5), packedAt: ts(4),
  items: [{ listingId: "l1", qty: 1, category: "Fast food" }], ...over });
const parcel = (over: Record<string, unknown> = {}) => ({ status: "AWAITING_RIDER", riderUid: null, pickup: { ...WOOD, address: "Plot 5 secret road" }, dropoff: CBD,
  weightBand: "Under 1 kg", senderRole: "BUYER", senderName: "Jane", senderMsisdn: "+260970000000", receiver: { name: "Joe", msisdn: "+260960000000" }, createdAt: ts(10), ...over });

describe("classification: every delivery type maps to one unified record", () => {
  it("food, grocery, retail, electronics, household, hardware and general orders take their group from the taxonomy", () => {
    const cases: [string, string][] = [["Fast food", "food"], ["Groceries", "groceries"], ["Fresh produce", "groceries"], ["Fashion", "retail"], ["Electronics", "electronics"],
      ["Phones & accessories", "electronics"], ["Home", "household"], ["Hardware", "hardware"], ["Other", "general"], ["Vehicles & parts", "general"]];
    for (const [cat, g] of cases) {
      const d = fromOrder("o", order({ items: [{ listingId: "x", qty: 1, category: cat }] }), noLookup, resolve, opts)!;
      expect([d.categoryName, d.group, d.sourceType]).toEqual([cat, g, "marketplace_order"]);
    }
  });
  it("restaurant orders are food; collection orders (no rider) are excluded", () => {
    expect(fromOrder("r", order({ orgId: "org1", items: [{ listingId: "m", qty: 2 }] }), noLookup, resolve, opts)).toMatchObject({ group: "food", sourceType: "restaurant_order" });
    expect(fromOrder("r", order({ orgId: "org1", fulfilment: "collection" }), noLookup, resolve, opts)).toBeNull();
  });
  it("old orders without line categories use the listing lookup; a mixed basket takes the category with most items", () => {
    const o = order({ items: [{ listingId: "a", qty: 1 }, { listingId: "b", qty: 3 }] });
    const d = fromOrder("o", o, (id) => (id === "a" ? "Electronics" : "Groceries"), resolve, opts)!;
    expect(d.categoryName).toBe("Groceries");
  });
  it("customer, merchant, business and partner parcels are parcels; size sets the vehicle needed", () => {
    expect(fromParcel("p1", parcel(), resolve, opts)).toMatchObject({ sourceType: "customer_parcel", group: "parcels", minVehicleKg: 5, assignmentStatus: "unassigned", pickupZoneId: "woodlands", destinationZoneId: "cbd" });
    expect(fromParcel("p2", parcel({ senderRole: "SELLER" }), resolve, opts)!.sourceType).toBe("merchant_parcel");
    expect(fromParcel("p3", parcel({ orgId: "acme" }), resolve, opts)!.sourceType).toBe("merchant_parcel");
    expect(fromParcel("p4", parcel({ senderRole: "PARTNER", partnerId: "pp" }), resolve, opts)!.sourceType).toBe("partner_parcel");
    expect(fromParcel("p5", parcel({ weightBand: "10–15 kg" }), resolve, opts)!.minVehicleKg).toBe(15);
  });
  it("only eligible, unfulfilled deliveries: unpaid, done, cancelled, refunded, sandbox and far-future scheduled ones are out", () => {
    for (const state of ["INITIATED", "DELIVERED", "COMPLETED", "REFUNDED", "CANCELLED", "DISPUTED"]) expect(fromOrder("o", order({ state }), noLookup, resolve, opts)).toBeNull();
    for (const status of ["PENDING_PAYMENT", "DELIVERED", "COMPLETED", "CANCELLED", "AT_ORIGIN_HUB"]) expect(fromParcel("p", parcel({ status }), resolve, opts)).toBeNull();
    expect(fromParcel("p", parcel({ env: "sandbox" }), resolve, opts)).toBeNull();
    expect(fromParcel("p", parcel({ scheduledFor: { toMillis: () => NOW + 3 * 3600_000 } }), resolve, opts)).toBeNull();
    expect(fromParcel("p", parcel({ scheduledFor: { toMillis: () => NOW + 10 * 60_000 } }), resolve, opts)).not.toBeNull();
    // unconfirmed paid order past the 60-minute rule is about to be refunded
    expect(fromOrder("o", order({ state: "ESCROW_LOCKED", packedAt: null, createdAt: ts(61) }), noLookup, resolve, opts)).toBeNull();
    expect(fromOrder("o", order({ state: "ESCROW_LOCKED", packedAt: null, createdAt: ts(20) }), noLookup, resolve, opts)).toMatchObject({ assignmentStatus: "unassigned", ready: false });
  });
  it("assigned deliveries are distinguished from unassigned; an assigned parcel is never a new opportunity", () => {
    expect(fromOrder("o", order({ state: "RIDER_ASSIGNED", riderUid: "r1" }), noLookup, resolve, opts)!.assignmentStatus).toBe("assigned");
    const p = fromParcel("p", parcel({ status: "RIDER_ASSIGNED", riderUid: "r1" }), resolve, opts)!;
    expect([p.assignmentStatus, p.isEligibleForAssignment]).toEqual(["assigned", false]);
  });
  it("bulky goods need a motorbike or car", () => {
    expect(fromOrder("o", order({ items: [{ listingId: "x", qty: 1, category: "Furniture" }] }), noLookup, resolve, opts)!.minVehicleKg).toBe(15);
  });
});

describe("aggregation", () => {
  const demands = [
    fromOrder("o1", order({ items: [{ listingId: "a", qty: 5, category: "Fast food" }, { listingId: "b", qty: 2, category: "Fast food" }] }), noLookup, resolve, opts),
    fromOrder("o1", order({ items: [{ listingId: "a", qty: 5, category: "Fast food" }] }), noLookup, resolve, opts), // same order read twice
    fromOrder("o2", order({ items: [{ listingId: "g", qty: 1, category: "Groceries" }], createdAt: ts(40) }), noLookup, resolve, opts),
    fromOrder("o3", order({ state: "RIDER_ASSIGNED", riderUid: "r9", items: [{ listingId: "f", qty: 1, category: "Fashion" }] }), noLookup, resolve, opts),
    fromParcel("p1", parcel({ pickup: CBD, dropoff: WOOD }), resolve, opts),
    fromParcel("p2", parcel({ pickup: CBD, weightBand: "20–30 kg", createdAt: ts(90) }), resolve, opts),
  ];
  const riders = [{ uid: "r1", zoneId: "cbd", available: true }, { uid: "r2", zoneId: "cbd", available: false }, { uid: "r9", zoneId: "cbd", available: false }];
  const [cbd, wood] = aggregate(demands.filter(Boolean) as any, zones, riders, NOW);

  it("one delivery is counted once regardless of products or duplicate reads", () => {
    expect(dedupe(demands as any)).toHaveLength(5);
    expect(cbd.all.active).toBe(5);
    expect(cbd.groups.food!.active).toBe(1);
  });
  it("counts totals, unassigned, per group and per category, and new in 15/30/60 minutes", () => {
    expect(cbd.all).toMatchObject({ active: 5, unassigned: 4, ready: 4, n15: 3, n30: 3, n60: 4 });
    expect(cbd.groups.parcels).toMatchObject({ active: 2, unassigned: 2, u15: 1, u30: 1 });
    expect(cbd.groups.retail).toMatchObject({ active: 1, unassigned: 0 });
    expect(cbd.categories["Groceries"].unassigned).toBe(1);
    expect(slice(cbd, "groceries").unassigned).toBe(1);
    expect(slice(cbd, "Fast food").unassigned).toBe(1);
    expect(cbd.sources).toMatchObject({ marketplace_order: 3, customer_parcel: 2 });
  });
  it("available riders are online with spare capacity in the zone; incoming riders are delivering into it", () => {
    expect(cbd.availableRiders).toBe(1);
    expect(wood.incomingRiders).toBe(1);   // r9 is delivering o3 to Woodlands
    expect(cbd.incomingRiders).toBe(0);
  });
  it("breakdown lists the groups present", () => {
    expect(breakdown(cbd).map((b) => b.id)).toEqual(["food", "groceries", "retail", "parcels"]);
  });
  it("category filter recalculates level and score for that category only", () => {
    expect(levelOf(slice(cbd, "all"), [3, 8, 15])).toBe("moderate");
    expect(levelOf(slice(cbd, "food"), [3, 8, 15])).toBe("low");
    expect(zoneScore(slice(cbd, "all"), 1, 0)).toBeGreaterThan(zoneScore(slice(cbd, "food"), 1, 0));
    expect(zoneScore(slice(cbd, "electronics"), 1, 0)).toBe(0);
  });
});

describe("opportunity and eligibility", () => {
  const many = Array.from({ length: 12 }, (_, i) => fromParcel(`h${i}`, parcel({ pickup: CBD, weightBand: "10–15 kg" }), resolve, opts));
  const light = Array.from({ length: 4 }, (_, i) => fromParcel(`l${i}`, parcel({ pickup: CBD }), resolve, opts));
  const [cbd] = aggregate([...many, ...light] as any, zones, [], NOW);
  it("a bicycle rider is not offered deliveries it can't carry", () => {
    expect(feasibleUnassigned(cbd.all, "Bicycle")).toBe(4);
    expect(feasibleUnassigned(cbd.all, "Motorbike")).toBe(16);
    expect(riderScore(cbd, "all", { geo: CBD, vehicle: "Motorbike" }).score).toBeGreaterThan(riderScore(cbd, "all", { geo: CBD, vehicle: "Bicycle" }).score);
  });
  it("more supply lowers the score; distance lowers the personal score", () => {
    expect(zoneScore(cbd.all, 0, 0)).toBeGreaterThan(zoneScore(cbd.all, 10, 4));
    const near = riderScore(cbd, "all", { geo: CBD, vehicle: "Motorbike" }), far = riderScore(cbd, "all", { geo: { lat: -15.6, lng: 28.5 }, vehicle: "Motorbike" });
    expect(near.score).toBeGreaterThan(far.score);
    expect(far.eta).toBeGreaterThan(near.eta!);
  });
  it("historical demand and growth raise the score", () => {
    expect(zoneScore(cbd.all, 3, 0, 10)).toBeGreaterThan(zoneScore(cbd.all, 3, 0, 0));
  });
});

describe("filters come from the real taxonomy", () => {
  const f = filtersFor(CATEGORIES, []);
  it("default ALL first; groups only where a real category maps; parcels included", () => {
    expect(f[0].id).toBe("all");
    expect(f.map((x) => x.id)).toEqual(expect.arrayContaining(["food", "groceries", "retail", "electronics", "household", "general", "parcels"]));
    expect(f.map((x) => x.id)).not.toContain("bakery"); // no bakery category exists today
  });
  it("a future category is picked up without code changes", () => {
    const g = filtersFor([...CATEGORIES, "Bakery & cakes", "Pet supplies"], []);
    expect(g.find((x) => x.id === "bakery")!.categories).toEqual(["Bakery & cakes"]);
    expect(groupOf("Pet supplies")).toBe("other");
    expect(g.find((x) => x.id === "other")!.categories).toContain("Pet supplies");
  });
});

describe("rider alerts", () => {
  const food = Array.from({ length: 12 }, (_, i) => fromOrder(`f${i}`, order({ items: [{ listingId: "x", qty: 1, category: "Fast food" }] }), noLookup, resolve, opts));
  const parcels = Array.from({ length: 9 }, (_, i) => fromParcel(`p${i}`, parcel(), resolve, opts));
  const zs = aggregate([...food, ...parcels] as any, zones, [], NOW);
  const rider = { geo: CBD, zoneIds: ["cbd"], vehicle: "Motorbike" };
  it("food-only, parcel-only and all-category riders get messages in their own filter", () => {
    expect(pickAlert(zs, { mode: "food" }, rider, {}, NOW)!.body).toBe("12 food deliveries are awaiting riders near Lusaka CBD.");
    expect(pickAlert(zs, { mode: "parcels" }, rider, {}, NOW)!.body).toBe("9 unassigned parcel deliveries near Woodlands.");
    expect(pickAlert(zs, { mode: "all" }, rider, {}, NOW)!.body).toMatch(/High delivery demand detected in Lusaka CBD: 12/);
    expect(pickAlert(zs, { mode: "grocery_retail" }, rider, {}, NOW)).toBeNull();
    expect(pickAlert(zs, { mode: "off" }, rider, {}, NOW)).toBeNull();
    expect(pickAlert(zs, { mode: "custom", groups: ["parcels"] }, rider, {}, NOW)!.zone.zoneId).toBe("woodlands");
  });
  it("deduplicated per zone and filter, minimum gap, max per 3 hours, quiet at night", () => {
    const first = pickAlert(zs, { mode: "food" }, rider, {}, NOW)!;
    expect(pickAlert(zs, { mode: "food" }, rider, { lastAt: NOW - 10 * 60_000, sent: [{ key: first.key, at: NOW - 10 * 60_000 }] }, NOW)).toBeNull(); // gap
    expect(pickAlert(zs, { mode: "food" }, rider, { lastAt: NOW - 30 * 60_000, sent: [{ key: first.key, at: NOW - 30 * 60_000 }] }, NOW)).toBeNull(); // same zone within 60 min
    expect(pickAlert(zs, { mode: "food" }, rider, { lastAt: NOW - 70 * 60_000, sent: [{ key: first.key, at: NOW - 70 * 60_000 }] }, NOW)).not.toBeNull();
    const three = [1, 2, 3].map((h) => ({ key: `z${h}`, at: NOW - h * 40 * 60_000 }));
    expect(pickAlert(zs, { mode: "food" }, rider, { lastAt: NOW - 40 * 60_000, sent: three }, NOW)).toBeNull();
    expect(pickAlert(zs, { mode: "food" }, rider, {}, Date.parse("2026-12-04T21:30:00Z"))).toBeNull(); // 23:30 Lusaka
  });
  it("riders out of reach, or whose vehicle can't carry the demand, aren't alerted", () => {
    expect(pickAlert(zs, { mode: "food" }, { geo: { lat: -12.8, lng: 28.2 }, zoneIds: [], vehicle: "Motorbike" }, {}, NOW)).toBeNull();
    const heavy = aggregate(Array.from({ length: 9 }, (_, i) => fromParcel(`h${i}`, parcel({ weightBand: "20–30 kg" }), resolve, opts)) as any, zones, [], NOW);
    expect(pickAlert(heavy, { mode: "parcels" }, { ...rider, vehicle: "Bicycle" }, {}, NOW)).toBeNull();
    expect(pickAlert(heavy, { mode: "parcels" }, { ...rider, vehicle: "Car" }, {}, NOW)).not.toBeNull();
  });
  it("grocery & retail rising message", () => {
    const gr = aggregate(Array.from({ length: 8 }, (_, i) => fromOrder(`g${i}`, order({ items: [{ listingId: "x", qty: 1, category: i % 2 ? "Groceries" : "Fashion" }] }), noLookup, resolve, opts)) as any, zones, [], NOW);
    expect(alertText(gr[0], ["groceries", "retail"], gr[0].all).body).toBe("Groceries and retail delivery demand is increasing in Lusaka CBD (8 waiting).");
  });
});

describe("privacy", () => {
  it("published zone aggregates carry no sender, receiver, phone or address data", () => {
    const zs = aggregate([fromParcel("p", parcel(), resolve, opts)] as any, zones, [], NOW);
    const json = JSON.stringify(zs);
    for (const s of ["Jane", "Joe", "+260", "secret road", "p\""]) expect(json).not.toContain(s);
  });
});
