import { describe, expect, it } from "vitest";
import { deliveryFee, quote, split } from "../src/domain";
import { DEFAULT_CONFIG } from "../src/domain-defaults";
import { PARCEL_DEFAULTS, quoteParcel, riderSplit, vehicleCanCarry, VEHICLE_MAX_KG } from "../src/parcel-rules";
import {
  activeSet, parcelRiderEligible, PARCEL_CATEGORY_IDS, assess, assessmentTable, categoryOfVehicle, compareWithProduction, DEFAULT_FUEL, eligibleCategories, feeConfigFor, fuelPerKm, parcelConfigFor,
  PROPOSED_CATEGORIES, proposedSet, requiredCategory, resolveDelivery, riderEligible, RIDER_VEHICLES, surchargeLines, validateSet, type TariffSet,
} from "../src/tariffs";

const NOW = 1_800_000_000_000;
const published = (over: Partial<TariffSet> = {}): TariffSet => ({ ...proposedSet(), version: 1, effectiveFromMs: NOW - 1000, ...over });
const cfgWith = (s: TariffSet | null, extra: Record<string, unknown> = {}) => ({ ...DEFAULT_CONFIG, ...PARCEL_DEFAULTS, ...(s ? { vehicleTariffs: s } : {}), ...extra }) as any;
const cat = (id: string) => PROPOSED_CATEGORIES.find((c) => c.id === id)!;
const marketFee = (id: string, km: number) => deliveryFee(km, feeConfigFor(DEFAULT_CONFIG as any, cat(id)));

describe("proposed tariffs (brief §4) through the existing calculator", () => {
  const table: [string, number, number, number][] = [
    ["motorbike", 10, 3.5, 20], ["car", 20, 6.5, 35], ["suv", 25, 7.5, 40], ["pickup", 35, 9, 50],
    ["van", 40, 10, 60], ["small_truck", 65, 14, 90], ["medium_truck", 90, 17, 120], ["heavy_truck", 120, 22, 160],
  ];
  it.each(table)("%s: base K%d + K%d/km, minimum K%d", (id, base, perKm, min) => {
    const c = cat(id);
    expect([c.baseFee, c.perKm, c.minFee]).toEqual([base, perKm, min]);
    expect(marketFee(id, 0)).toBe(min * 100);                                   // minimum applies
    expect(marketFee(id, 20)).toBe(Math.max(min, base + 20 * perKm) * 100);      // long trip: base + km × rate
  });
  it("matches the brief's worked examples (no double base charge)", () => {
    expect(marketFee("motorbike", 5)).toBe(2_750);       // 10 + 17.50 = K27.50
    expect(marketFee("car", 5)).toBe(5_250);             // 20 + 32.50
    expect(marketFee("van", 5)).toBe(9_000);             // 40 + 50
    expect(marketFee("heavy_truck", 5)).toBe(23_000);    // 120 + 110
    expect(marketFee("motorbike", 2)).toBe(2_000);       // 10 + 7 = 17 → minimum K20
  });
  it("decimal distances round to the ngwee", () => {
    expect(marketFee("motorbike", 3.37)).toBe(2_180);    // 10 + 11.795 = 21.795 → K21.80
    expect(marketFee("pickup", 12.345)).toBe(14_611);    // 35 + 111.105 = 146.105 → 146.11 (rounded half-up in ngwee)
  });
  it("negative/garbage distance never lowers the fee below the minimum", () => {
    expect(marketFee("car", -4)).toBe(3_500);
  });
  it("every proposed category validates and the set is publishable", () => {
    expect(validateSet(published())).toEqual([]);
  });
});

describe("legacy behaviour is unchanged until a set is published", () => {
  it("no set → resolveDelivery null and the config is the platform's", () => {
    expect(activeSet(cfgWith(null), NOW)).toBeNull();
    expect(resolveDelivery(cfgWith(null), "marketplace", 8, { nowMs: NOW })).toBeNull();
    const legacy = quote(10_000, 8, DEFAULT_CONFIG as any);
    expect(legacy.deliveryNgwee).toBe(Math.round((DEFAULT_CONFIG.deliveryBaseFee + 8 * DEFAULT_CONFIG.deliveryFeePerKm) * 100));
  });
  it("scope off → legacy for that flow only", () => {
    const s = published({ scope: { marketplace: false, parcels: true } });
    expect(resolveDelivery(cfgWith(s), "marketplace", 5, { nowMs: NOW })).toBeNull();
    expect(resolveDelivery(cfgWith(s), "parcels", 5, { nowMs: NOW })?.category.id).toBe("motorbike");
  });
  it("a set whose categories are all inactive falls back to legacy", () => {
    const s = published({ categories: proposedSet().categories.map((c) => ({ ...c, active: false })) });
    expect(activeSet(cfgWith(s), NOW)).toBeNull();
  });
  it("a scheduled set only applies from its effective time", () => {
    const cur = published(), next = published({ version: 2, effectiveFromMs: NOW + 3_600_000, categories: proposedSet().categories.map((c) => ({ ...c, baseFee: c.baseFee + 1 })) });
    const cfg = cfgWith(cur, { vehicleTariffsNext: next });
    expect(activeSet(cfg, NOW)?.version).toBe(1);
    expect(activeSet(cfg, NOW + 3_600_001)?.version).toBe(2);
  });
});

describe("vehicle choice and matching", () => {
  const s = published();
  it("smallest suitable category for the load; unknown weight → lightest", () => {
    expect(requiredCategory(s, 0)?.id).toBe("motorbike");
    expect(requiredCategory(s, 20)?.id).toBe("car");
    expect(requiredCategory(s, 900)?.id).toBe("pickup");
    expect(requiredCategory(s, 5000)?.id).toBe("medium_truck");
  });
  it("buyer may choose the required category or larger, never smaller", () => {
    expect(eligibleCategories(s, 20).map((c) => c.id)).not.toContain("motorbike");
    const r = resolveDelivery(cfgWith(s), "parcels", 5, { vehicleCategory: "motorbike", loadKg: 20, nowMs: NOW })!;
    expect(r.category.id).toBe("van"); // parcels: motorbike, van or truck only, so a 20 kg parcel goes by van
    expect(r.invalidChoice).toBe(true);
    expect(resolveDelivery(cfgWith(s), "marketplace", 5, { vehicleCategory: "van", nowMs: NOW })!.category.id).toBe("van");
  });
  it("inactive categories are never offered", () => {
    const off = published({ categories: proposedSet().categories.map((c) => c.id === "car" ? { ...c, active: false } : c) });
    expect(eligibleCategories(off, 20).map((c) => c.id)[0]).toBe("suv");
  });
  it("riders: own category or larger; legacy orders unrestricted", () => {
    expect(categoryOfVehicle(s, "Bicycle")?.id).toBe("bicycle");
    // Bicycle couriers keep the default light jobs; they can't take car jobs.
    expect(riderEligible(s, "Bicycle", "motorbike")).toBe(true);
    expect(riderEligible(s, "Bicycle", "car")).toBe(false);
    expect(riderEligible(s, "Motorbike", "bicycle")).toBe(true);
    expect(categoryOfVehicle(s, null)?.id).toBe("motorbike");
    expect(riderEligible(s, "Motorbike", "car")).toBe(false);
    expect(riderEligible(s, "Van", "car")).toBe(true);
    expect(riderEligible(s, "Car", "car")).toBe(true);
    expect(riderEligible(s, "Motorbike", null)).toBe(true);
    expect(riderEligible(null, "Bicycle", "heavy_truck")).toBe(true);
    expect(riderEligible(s, "Motorbike", "removed_category")).toBe(true);
  });
  it("every registrable vehicle has a carrying limit", () => {
    for (const v of RIDER_VEHICLES) expect(VEHICLE_MAX_KG[v]).toBeGreaterThan(0);
    expect(vehicleCanCarry("Pickup", "20–30 kg")).toBe(true);
  });
});

describe("surcharges: configured, disclosed, recorded", () => {
  const sc = { ...proposedSet().surcharges, extendedFromKm: 20, extendedPerKm: 2, difficultAccessFee: 15, difficultAccessZoneIds: ["z-hill"], heavyPerKg: 1.5 };
  it("off by default", () => {
    expect(surchargeLines(proposedSet().surcharges, 80, { difficultAccess: true, loadKg: 30 })).toEqual([]);
  });
  it("extended distance, hard-to-reach and heavy lines", () => {
    const l = surchargeLines(sc, 25.5, { difficultAccess: true, loadKg: 10 });
    expect(l.map((x) => [x.code, x.ngwee])).toEqual([["extended_distance", 1_100], ["difficult_access", 1_500], ["heavy_load", 750]]);
  });
  it("marketplace adds pre-payment surcharges once; parcel heavy replaces the legacy heavy fee", () => {
    const s = published({ surcharges: sc });
    const r = resolveDelivery(cfgWith(s), "marketplace", 25.5, { dropZoneIds: ["z-hill"], nowMs: NOW })!;
    const f = feeConfigFor(DEFAULT_CONFIG as any, r.category, r.surcharges);
    expect(deliveryFee(25.5, f)).toBe(Math.round((10 + 25.5 * 3.5) * 100) + 1_100 + 1_500);
    const p = resolveDelivery(cfgWith(s), "parcels", 4, { loadKg: 10, nowMs: NOW })!;
    expect(p.category.id).toBe("motorbike");
    const q = quoteParcel(4, 0, 0, parcelConfigFor(PARCEL_DEFAULTS, r.set, p.category, p.surcharges), "5–10 kg");
    expect(q.deliveryNgwee).toBe(2_400 + 750);            // 10 + 14 = 24 + (10−5)×1.50; the legacy K3/kg is not added
    const legacy = quoteParcel(4, 0, 0, PARCEL_DEFAULTS, "5–10 kg");
    expect(legacy.deliveryNgwee).toBeGreaterThan(0);
  });
});

describe("payout / platform split via the existing split functions", () => {
  it("marketplace: platform % of delivery from the category; rider gets the rest less Social Fund", () => {
    const f = feeConfigFor(DEFAULT_CONFIG as any, { ...cat("car"), platformPct: 12 });
    const fee = deliveryFee(10, f);                     // K85
    const s = split(0, fee, f);
    expect(s.riderPlatformFeeNgwee).toBe(1_020);
    expect(s.riderNetNgwee).toBe(fee - 1_020 - s.socialFundNgwee);
  });
  it("parcels: riderSplit reads the category's platform %", () => {
    const pc = parcelConfigFor(PARCEL_DEFAULTS, published(), { ...cat("van"), platformPct: 15 });
    const r = riderSplit(10_000, pc);
    expect(r.platformFeeNgwee).toBe(1_500);
  });
  it("an order's snapshot keeps its fee after tariffs change (historical immutability)", () => {
    const snapCfg = feeConfigFor(DEFAULT_CONFIG as any, cat("car"));
    const feeAtOrder = deliveryFee(10, snapCfg);
    const later = feeConfigFor(DEFAULT_CONFIG as any, { ...cat("car"), baseFee: 99, platformPct: 30 });
    expect(deliveryFee(10, later)).not.toBe(feeAtOrder);
    expect(split(0, feeAtOrder, snapCfg).riderNetNgwee).toBe(split(0, feeAtOrder, { ...snapCfg }).riderNetNgwee);
  });
});

describe("operating-cost assessment", () => {
  it("fuel per km = L/100km ÷ 100 × price", () => {
    expect(fuelPerKm(cat("motorbike"), DEFAULT_FUEL)).toBeCloseTo(1.0389, 4);   // 3 L/100km × K34.63
    expect(fuelPerKm(cat("heavy_truck"), DEFAULT_FUEL)).toBeCloseTo(13.363, 3); // 35 × K38.18
  });
  it("return journey factor raises the cost estimate, never the fee", () => {
    const a = assess(cat("car"), DEFAULT_FUEL, 10, { returnTripFactor: 0, socialFundPct: 5 });
    const b = assess(cat("car"), DEFAULT_FUEL, 10, { returnTripFactor: 1, socialFundPct: 5 });
    expect(b.feeNgwee).toBe(a.feeNgwee);
    expect(b.operatingKm).toBe(20);
    expect(b.fuelNgwee).toBeGreaterThan(a.fuelNgwee);
  });
  it("flags categories priced below estimated operating cost (never changes prices)", () => {
    const cheap = { ...proposedSet(), categories: [{ ...cat("heavy_truck"), baseFee: 1, perKm: 1, minFee: 0 }] };
    const t = assessmentTable(cheap, DEFAULT_FUEL, 5);
    expect(t[0].insufficientAt).toEqual([3, 8, 15, 30]);
    expect(cheap.categories[0].perKm).toBe(1);
  });
  it("fuel price change moves estimates only", () => {
    const lo = assess(cat("van"), DEFAULT_FUEL, 15, { returnTripFactor: .5, socialFundPct: 5 });
    const hi = assess(cat("van"), { ...DEFAULT_FUEL, diesel: 50 }, 15, { returnTripFactor: .5, socialFundPct: 5 });
    expect(hi.feeNgwee).toBe(lo.feeNgwee);
    expect(hi.fuelNgwee).toBeGreaterThan(lo.fuelNgwee);
  });
});

describe("validation", () => {
  const base = () => published();
  it.each([
    ["negative rate", (s: TariffSet) => { s.categories[0].perKm = -1; }],
    ["NaN base", (s: TariffSet) => { s.categories[0].baseFee = NaN; }],
    ["platform over 50%", (s: TariffSet) => { s.categories[0].platformPct = 60; }],
    ["bad fuel", (s: TariffSet) => { (s.categories[0] as any).fuelType = "lpg"; }],
    ["duplicate id", (s: TariffSet) => { s.categories[1].id = s.categories[0].id; }],
    ["vehicle in two categories", (s: TariffSet) => { s.categories[2].vehicles = ["Motorbike"]; }],
    ["a bigger vehicle cheaper than a smaller one", (s: TariffSet) => { const car = s.categories.find((c) => c.id === "car")!; car.baseFee = 1; car.perKm = 1; car.minFee = 2; }],
    ["bicycle not cheaper than motorbike", (s: TariffSet) => { const b = s.categories.find((c) => c.id === "bicycle")!; b.baseFee = 10; b.perKm = 3.5; b.minFee = 20; }],
    ["none active", (s: TariffSet) => { s.categories.forEach((c) => (c.active = false)); }],
    ["minimum below base", (s: TariffSet) => { s.categories[0].minFee = 5; }],
    ["return factor > 1", (s: TariffSet) => { s.returnTripFactor = 2; }],
    ["bad id", (s: TariffSet) => { s.categories[0].id = "Moto Bike"; }],
  ])("rejects %s", (_n, mutate) => { const s = base(); mutate(s); expect(validateSet(s).length).toBeGreaterThan(0); });
  it("no categories", () => expect(validateSet({ categories: [] })).toContain("Add at least one vehicle category."));
});

describe("comparison with production", () => {
  it("before publishing, compares against the current platform-wide fee", () => {
    const c = compareWithProduction(cfgWith(null), proposedSet());
    expect(c[0].legacy).toBe(true);
    expect(c[0].current.source).toMatch(/platform/);
    expect(c.find((r) => r.id === "van")!.at10km.proposedNgwee).toBe(14_000);
  });
  it("after publishing, compares against the live category", () => {
    const c = compareWithProduction(cfgWith(published({ effectiveFromMs: 0 })), proposedSet());
    expect(c[0].legacy).toBe(false);
  });
});

describe("bicycle and cargo (v7.23)", () => {
  const NOW2 = Date.now();
  const pub = (cats = proposedSet().categories) => ({ vehicleTariffs: { ...proposedSet(), categories: cats, version: 1, effectiveFromMs: 0 } });
  it("parcels go by bicycle or motorbike (sender's choice), van or truck: no car, SUV or pickup", () => {
    const r = resolveDelivery(pub() as any, "parcels", 5, { loadKg: 2, nowMs: NOW2, size: "small" })!;
    expect(r.category.id).toBe("motorbike"); // motorbike unless the sender picks the bicycle
    expect(r.eligible.map((c) => c.id)).toEqual(["bicycle", "motorbike"]);
    expect(resolveDelivery(pub() as any, "parcels", 5, { loadKg: 2, nowMs: NOW2, size: "small", vehicleCategory: "bicycle" })!.category.id).toBe("bicycle");
    // Too heavy for a bicycle (5 kg): only the motorbike.
    expect(resolveDelivery(pub() as any, "parcels", 5, { loadKg: 10, nowMs: NOW2, size: "small" })!.eligible.map((c) => c.id)).toEqual(["motorbike"]);
    const any = resolveDelivery(pub() as any, "parcels", 5, { loadKg: 2, nowMs: NOW2 })!;
    expect(any.eligible.map((c) => c.id)).toEqual(["bicycle", "motorbike", "van", "small_truck", "medium_truck", "heavy_truck"]);
    for (const id of ["car", "suv", "pickup"]) {
      const x = resolveDelivery(pub() as any, "parcels", 5, { loadKg: 2, nowMs: NOW2, vehicleCategory: id })!;
      expect(x.invalidChoice).toBe(true);
      expect(x.category.id).toBe("motorbike");
    }
    // A small parcel too heavy for a motorbike goes by van.
    expect(resolveDelivery(pub() as any, "parcels", 5, { loadKg: 25, nowMs: NOW2, size: "small" })!.category.id).toBe("van");
    // Marketplace orders keep their usual vehicles (cars and SUVs too), never the bicycle.
    expect(resolveDelivery(pub() as any, "marketplace", 5, { nowMs: NOW2 })!.category.id).toBe("motorbike");
    expect(resolveDelivery(pub() as any, "marketplace", 5, { nowMs: NOW2 })!.eligible.map((c) => c.id)).toContain("car");
  });
  it("parcel jobs go to the vehicle the sender chose: bicycle jobs to bicycles, motorbike jobs to motorbikes; cargo to vans and trucks", () => {
    const s2 = activeSet(pub() as any, NOW2)!;
    expect(parcelRiderEligible(s2, "Motorbike", "motorbike")).toBe(true);
    expect(parcelRiderEligible(s2, "Bicycle", "bicycle")).toBe(true);
    expect(parcelRiderEligible(s2, "On foot", "bicycle")).toBe(true);
    expect(parcelRiderEligible(s2, "Bicycle", "motorbike")).toBe(false);
    expect(parcelRiderEligible(s2, "Motorbike", "bicycle")).toBe(false);
    expect(parcelRiderEligible(s2, "Van", "motorbike")).toBe(true);
    expect(parcelRiderEligible(s2, "Small truck", "van")).toBe(true);
    for (const v of ["Car", "SUV", "Pickup"]) expect(parcelRiderEligible(s2, v, "motorbike")).toBe(false);
    expect(parcelRiderEligible(null, "Car", null)).toBe(false);
    expect(parcelRiderEligible(null, null, null)).toBe(true); // no vehicle recorded: treated as a motorbike, as before
    expect(parcelRiderEligible(null, "Bicycle", null)).toBe(false); // no choice made: bicycles only get parcels the sender chose them for
    expect(PARCEL_CATEGORY_IDS).toEqual(["bicycle", "motorbike", "van", "small_truck", "medium_truck", "heavy_truck"]);
  });
  it("cargo offers light van and trucks only, smallest that fits first", () => {
    const r = resolveDelivery(pub() as any, "parcels", 5, { loadKg: 500, nowMs: NOW2, size: "cargo" })!;
    expect(r.eligible.map((c) => c.id)).toEqual(["van", "small_truck", "medium_truck", "heavy_truck"]);
    expect(r.category.id).toBe("van");
    const big = resolveDelivery(pub() as any, "parcels", 5, { loadKg: 3000, nowMs: NOW2, size: "cargo" })!;
    expect(big.eligible[0].id).toBe("small_truck");
    expect(validateSet(proposedSet())).toEqual([]);
  });
  it("a set published before bicycles gets a derived bicycle price below the motorbike, which senders can choose", () => {
    const old = proposedSet().categories.filter((c) => c.id !== "bicycle").map((c) => c.id === "motorbike" ? { ...c, vehicles: ["Motorbike", "Bicycle", "On foot"] } : c);
    const set = activeSet(pub(old) as any, NOW2)!;
    const bike = set.categories.find((c) => c.id === "bicycle")!, mb = set.categories.find((c) => c.id === "motorbike")!;
    expect(bike.baseFee).toBeLessThan(mb.baseFee);
    expect(mb.vehicles).toEqual(["Motorbike"]);
    expect(resolveDelivery(pub(old) as any, "parcels", 3, { loadKg: 1, nowMs: NOW2, vehicleCategory: "bicycle" })!.category.id).toBe("bicycle");
  });
});
