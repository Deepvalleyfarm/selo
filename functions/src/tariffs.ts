/**
 * Vehicle tariffs — configuration, validation and mapping for the EXISTING delivery fee calculation (pure, unit-tested).
 *
 * This is not a second pricing engine. Fees are still computed by the existing functions:
 *   marketplace orders: domain.deliveryFee / domain.quote      (fee = base + km × rate)
 *   parcels:            parcel-rules.deliveryFeeNgwee / quoteParcel
 * with the existing road distance (geo.routeDistance). A published vehicle tariff only supplies the values those functions
 * already read (base, per-km, minimum, platform %) for the vehicle category that will do the delivery, through
 * `feeConfigFor` / `parcelConfigFor`. Payouts keep using the existing split()/riderSplit() on the order's own snapshot, so
 * completed and accepted deliveries never change when tariffs change.
 *
 * Nothing changes in production until a Super Admin publishes a tariff set: with no published set (or a set whose scope is
 * off) every function returns the platform config untouched and the legacy fees apply exactly as before.
 */
import type { FeeConfig } from "./domain";
import type { ParcelConfig } from "./parcel-rules";

export type FuelType = "petrol" | "diesel";
export interface VehicleTariff {
  id: string; label: string;
  /** Rider vehicle names (users.vehicle) that belong to this category. */
  vehicles: string[];
  /** Load the category is meant for (kg); used to pick the smallest suitable category. */
  maxKg: number;
  baseFee: number; perKm: number; minFee: number;           // ZMW
  /** Platform delivery revenue, % of the delivery fee. The rider gets the rest less the Social Fund (existing split). */
  platformPct: number;
  fuelType: FuelType; litresPer100Km: number;
  maintenancePerKm: number; tyresPerKm: number; depreciationPerKm: number; otherPerKm: number; // ZMW per km (estimates)
  labourPerHour: number; avgSpeedKmh: number;                                                 // rider/driver time (estimate)
  active: boolean;
  /** Never picked automatically (e.g. bicycle): only when the sender chooses it, so default prices don't drop. */
  optIn?: boolean;
}
export interface Surcharges {
  /** Per km beyond extendedFromKm (long trips). 0 = off. */
  extendedFromKm: number; extendedPerKm: number;
  /** Flat charge when the drop-off is in one of difficultAccessZoneIds. 0 = off. */
  difficultAccessFee: number; difficultAccessZoneIds: string[];
  /** Parcels over heavyFromKg: per kg above it. Replaces the legacy heavy charge while tariffs apply (never both). */
  heavyFromKg: number; heavyPerKg: number;
  /** Configured for later use; not charged automatically (need a stop list / buyer consent before payment). */
  additionalStopFee: number; waitingFreeMin: number; waitingPerMin: number; loadingFee: number;
}
export interface TariffSet {
  version: number; scope: { marketplace: boolean; parcels: boolean };
  categories: VehicleTariff[]; surcharges: Surcharges;
  /** Share of the one-way distance assumed driven back empty — used ONLY for the operating-cost estimate, never charged. */
  returnTripFactor: number;
  effectiveFromMs: number; publishedAt?: number; publishedBy?: string; reason?: string;
}
export type FuelPrices = { petrol: number; diesel: number };

/* ------------------------------------------------------------------ proposed starting values (Super Admin approves) */

export const DEFAULT_FUEL: FuelPrices = { petrol: 34.63, diesel: 38.18 };
const cat = (id: string, label: string, vehicles: string[], maxKg: number, baseFee: number, perKm: number, minFee: number, fuelType: FuelType,
  litresPer100Km: number, maintenancePerKm: number, tyresPerKm: number, depreciationPerKm: number, labourPerHour: number, avgSpeedKmh: number): VehicleTariff =>
  ({ id, label, vehicles, maxKg, baseFee, perKm, minFee, platformPct: 8, fuelType, litresPer100Km, maintenancePerKm, tyresPerKm, depreciationPerKm, otherPerKm: 0,
    labourPerHour, avgSpeedKmh, active: true, ...(id === "bicycle" ? { optIn: true } : {}) });
/** Recommended starting tariffs (brief §4) with operating assumptions. Estimates, editable, not permanent prices. */
export const PROPOSED_CATEGORIES: VehicleTariff[] = [
  // Bicycle (and on-foot) couriers: small parcels only, always cheaper than a motorbike. Chosen by the sender, never the default.
  cat("bicycle", "Bicycle", ["Bicycle", "On foot"], 5, 7, 2.5, 14, "petrol", 0, 0.1, 0.05, 0.1, 20, 14),
  cat("motorbike", "Motorbike", ["Motorbike"], 15, 10, 3.5, 20, "petrol", 3, 0.3, 0.1, 0.4, 25, 25),
  cat("car", "Car / sedan", ["Car"], 30, 20, 6.5, 35, "petrol", 7.5, 0.8, 0.3, 1.2, 30, 30),
  cat("suv", "SUV / crossover", ["SUV"], 60, 25, 7.5, 40, "petrol", 10, 1, 0.4, 1.6, 30, 30),
  cat("pickup", "Pickup truck", ["Pickup"], 1000, 35, 9, 50, "diesel", 11, 1.2, 0.5, 1.8, 35, 30),
  cat("van", "Light van", ["Van"], 1200, 40, 10, 60, "diesel", 12, 1.3, 0.5, 2, 35, 30),
  cat("small_truck", "Truck", ["Small truck"], 3500, 65, 14, 90, "diesel", 16, 2, 0.8, 3, 40, 28),
  cat("medium_truck", "Large truck", ["Medium truck"], 8000, 90, 17, 120, "diesel", 25, 3, 1.2, 4.5, 45, 25),
  cat("heavy_truck", "Heavy truck", ["Heavy truck"], 30000, 120, 22, 160, "diesel", 35, 4.5, 2, 6, 50, 22),
];
export const DEFAULT_SURCHARGES: Surcharges = { extendedFromKm: 0, extendedPerKm: 0, difficultAccessFee: 0, difficultAccessZoneIds: [], heavyFromKg: 5, heavyPerKg: 0,
  additionalStopFee: 0, waitingFreeMin: 10, waitingPerMin: 0, loadingFee: 0 };
export const proposedSet = (): Omit<TariffSet, "version" | "effectiveFromMs"> =>
  ({ scope: { marketplace: true, parcels: true }, categories: PROPOSED_CATEGORIES.map((c) => ({ ...c })), surcharges: { ...DEFAULT_SURCHARGES }, returnTripFactor: 0.5 });

/** Every vehicle name a rider may register (existing four + the new categories). */
export const RIDER_VEHICLES = ["Motorbike", "Bicycle", "On foot", "Car", "SUV", "Pickup", "Van", "Small truck", "Medium truck", "Heavy truck"];

/* ------------------------------------------------------------------ validation */

/** Distances (km) at which vehicle prices must keep their order. */
export const PRICE_CHECK_KM = [1, 3, 8, 15, 30];
/** Parcel sizes: small parcels go by bicycle, motorbike, car or SUV; cargo by pickup, van and trucks. */
export const SMALL_MAX_KG = 60;
export type ParcelSize = "small" | "cargo";
export const sizeOf = (c: Pick<VehicleTariff, "maxKg">): ParcelSize => (c.maxKg > SMALL_MAX_KG ? "cargo" : "small");
const fin = (v: unknown) => typeof v === "number" && Number.isFinite(v);
/** Problems with a draft (empty = publishable). */
export function validateSet(s: Partial<TariffSet>, currency = "ZMW"): string[] {
  const p: string[] = [];
  const cats = s.categories ?? [];
  if (!cats.length) p.push("Add at least one vehicle category.");
  const ids = new Set<string>();
  for (const c of cats) {
    const name = c.label || c.id;
    if (!/^[a-z][a-z0-9_]{1,30}$/.test(String(c.id ?? ""))) p.push(`${name}: id must be lower-case letters, digits or _.`);
    if (ids.has(c.id)) p.push(`${name}: duplicate category.`); ids.add(c.id);
    if (!String(c.label ?? "").trim()) p.push(`${c.id}: give the category a name.`);
    for (const k of ["baseFee", "perKm", "minFee", "platformPct", "maxKg", "litresPer100Km", "maintenancePerKm", "tyresPerKm", "depreciationPerKm", "otherPerKm", "labourPerHour", "avgSpeedKmh"] as const)
      if (!fin(c[k]) || (c[k] as number) < 0) p.push(`${name}: ${k} must be a number ≥ 0.`);
    if (fin(c.platformPct) && c.platformPct > 50) p.push(`${name}: platform share above 50% isn't allowed.`);
    if (currency === "ZMW" && fin(c.perKm) && c.perKm > 200) p.push(`${name}: K${c.perKm}/km looks wrong.`); // other currencies: amounts vary too widely for one cap
    if (fin(c.baseFee) && fin(c.minFee) && c.minFee > 0 && c.minFee < c.baseFee) p.push(`${name}: the minimum fee is below the base fee, so it never applies.`);
    if (!["petrol", "diesel"].includes(c.fuelType)) p.push(`${name}: fuel must be petrol or diesel.`);
    if (fin(c.avgSpeedKmh) && c.avgSpeedKmh <= 0) p.push(`${name}: average speed must be above 0.`);
    if (!Array.isArray(c.vehicles)) p.push(`${name}: rider vehicles must be a list.`);
  }
  const taken = new Map<string, string>();
  for (const c of cats) for (const v of c.vehicles ?? []) { if (taken.has(v)) p.push(`"${v}" riders are in both ${taken.get(v)} and ${c.label}.`); taken.set(v, c.label); }
  if (cats.length && !cats.some((c) => c.active)) p.push("At least one category must stay active, or checkout would have no delivery price.");
  // A bigger vehicle never costs less than a smaller one (bicycle < motorbike < car < … < trucks) at typical distances.
  const on = cats.filter((c) => c.active && fin(c.maxKg) && fin(c.baseFee) && fin(c.perKm) && fin(c.minFee)).sort((a, b) => a.maxKg - b.maxKg || a.baseFee - b.baseFee);
  const fee = (c: VehicleTariff, km: number) => Math.max(c.minFee, c.baseFee + km * c.perKm);
  for (let i = 1; i < on.length; i++) {
    const lo = on[i - 1], hi = on[i];
    if (hi.maxKg === lo.maxKg) continue;
    const bad = PRICE_CHECK_KM.find((km) => fee(hi, km) < fee(lo, km) || (isOptIn(lo) && fee(hi, km) <= fee(lo, km)));
    if (bad !== undefined) p.push(`${hi.label} must not cost less than ${lo.label} (at ${bad} km it does). Raise its base fee, per-km rate or minimum.`);
  }
  const sc = s.surcharges;
  if (sc) for (const [k, v] of Object.entries(sc)) if (k !== "difficultAccessZoneIds" && (!fin(v) || (v as number) < 0)) p.push(`Surcharge ${k} must be a number ≥ 0.`);
  if (sc && !Array.isArray(sc.difficultAccessZoneIds ?? [])) p.push("Hard-to-reach zones must be a list.");
  if (s.returnTripFactor != null && (!fin(s.returnTripFactor) || s.returnTripFactor < 0 || s.returnTripFactor > 1)) p.push("Return journey factor must be between 0 and 1.");
  return p;
}

/* ------------------------------------------------------------------ which set applies */

/** The published set in force at `nowMs` (a scheduled next set takes over at its effective time); null = legacy fees. */
export function activeSet(cfg: Record<string, any>, nowMs = Date.now()): TariffSet | null {
  const next = cfg.vehicleTariffsNext as TariffSet | undefined, cur = cfg.vehicleTariffs as TariffSet | undefined;
  const s = next && nowMs >= Number(next.effectiveFromMs ?? 0) ? next : cur && nowMs >= Number(cur.effectiveFromMs ?? 0) ? cur : null;
  return s && Array.isArray(s.categories) && s.categories.some((c) => c.active) ? withBicycle(s) : null;
}

/** Share of the motorbike price a bicycle pays when the published set has no bicycle category of its own. */
export const BICYCLE_FACTOR = 0.7;
const half = (v: number) => Math.round(v * 2) / 2;
/**
 * Sets published before bicycles had their own category: derive one from the motorbike at BICYCLE_FACTOR of its price
 * (opt-in only, so no default price changes). Publishing a set with a "bicycle" category replaces this.
 */
export function withBicycle(s: TariffSet): TariffSet {
  if (s.categories.some((c) => c.id === "bicycle")) return s;
  const mb = s.categories.find((c) => c.id === "motorbike" && c.active);
  if (!mb) return s;
  const bike: VehicleTariff = { ...mb, id: "bicycle", label: "Bicycle", vehicles: ["Bicycle", "On foot"], maxKg: Math.min(5, mb.maxKg),
    baseFee: half(mb.baseFee * BICYCLE_FACTOR), perKm: half(mb.perKm * BICYCLE_FACTOR), minFee: half(mb.minFee * BICYCLE_FACTOR), litresPer100Km: 0, optIn: true };
  return { ...s, categories: [bike, ...s.categories.map((c) => (c.id === "motorbike" ? { ...c, vehicles: c.vehicles.filter((v) => v !== "Bicycle" && v !== "On foot") } : c))] };
}
/** Opt-in categories (bicycle) are only used when the sender picks them. */
export const isOptIn = (c: Pick<VehicleTariff, "id" | "optIn">) => c.optIn === true || c.id === "bicycle";
const ordered = (s: TariffSet) => s.categories.filter((c) => c.active).sort((a, b) => a.maxKg - b.maxKg || a.baseFee - b.baseFee);

/** Category of a registered rider vehicle (null when no active category lists it). */
export function categoryOfVehicle(s: TariffSet, vehicle: string | null | undefined): VehicleTariff | null {
  const v = String(vehicle ?? "") || "Motorbike"; // riders with no recorded vehicle were treated as two-wheelers before
  return s.categories.find((c) => c.active && c.vehicles.includes(v)) ?? null;
}

/** Smallest active category that can take the load (kg unknown → the lightest). Opt-in categories (bicycle) are never the default. */
export function requiredCategory(s: TariffSet, loadKg = 0): VehicleTariff | null {
  const list = ordered(s).filter((c) => !isOptIn(c));
  return list.find((c) => c.maxKg >= loadKg) ?? list[list.length - 1] ?? null;
}

/** Categories a buyer may choose: the required one and every larger active one. */
export function eligibleCategories(s: TariffSet, loadKg = 0): VehicleTariff[] {
  const req = requiredCategory(s, loadKg);
  return req ? ordered(s).filter((c) => c.maxKg >= req.maxKg || (isOptIn(c) && c.maxKg >= loadKg)) : [];
}

/**
 * Parcels go by bicycle or motorbike (small parcels: the sender chooses which), or by van or truck (cargo). Cars, SUVs
 * and pickups don't carry parcels (cars and SUVs carry passengers; marketplace orders keep their usual vehicles).
 */
export const PARCEL_CATEGORY_IDS = ["bicycle", "motorbike", "van", "small_truck", "medium_truck", "heavy_truck"];
export const PARCEL_VEHICLES = ["Bicycle", "On foot", "Motorbike", "Van", "Small truck", "Medium truck", "Heavy truck"];
export const carriesParcels = (c: Pick<VehicleTariff, "id">) => PARCEL_CATEGORY_IDS.includes(c.id);
/**
 * May this rider take a parcel job: a parcel vehicle in a category at least as large as the one paid for. Small parcels
 * go only by the vehicle the sender chose: a Motorbike parcel to motorbikes, a Bicycle parcel to bicycles.
 */
export function parcelRiderEligible(s: TariffSet | null, riderVehicle: string | null | undefined, categoryId: string | null | undefined): boolean {
  const v = String(riderVehicle ?? "") || "Motorbike";
  if (!PARCEL_VEHICLES.includes(v)) return false;
  const need = s && categoryId ? s.categories.find((c) => c.id === categoryId) : null;
  const mine = s ? categoryOfVehicle(s, v) : null;
  if (need && mine && sizeOf(need) === "small" && sizeOf(mine) === "small") return mine.id === need.id;
  // Without a chosen category (older parcels, or no published tariff) the sender couldn't pick the bicycle: motorbike and up.
  if (!need && (v === "Bicycle" || v === "On foot")) return false;
  return riderEligible(s, v, categoryId);
}

/** May a rider with this vehicle take a delivery priced for `categoryId`? Their category must be at least as large. */
export function riderEligible(s: TariffSet | null, riderVehicle: string | null | undefined, categoryId: string | null | undefined): boolean {
  if (!s || !categoryId) return true;                         // legacy order / no tariffs: unchanged behaviour
  const need = s.categories.find((c) => c.id === categoryId);
  if (!need) return true;                                     // category since removed: don't strand the order
  const mine = categoryOfVehicle(s, riderVehicle);
  if (!mine) return false;
  if (mine.maxKg >= need.maxKg) return true;
  // Bicycle couriers keep the light jobs they always had (the default, smallest category); weight limits still apply.
  return isOptIn(mine) && requiredCategory(s, 0)?.id === need.id;
}

/* ------------------------------------------------------------------ surcharges */

export type SurchargeLine = { code: "extended_distance" | "difficult_access" | "heavy_load"; label: string; ngwee: number };
/** Surcharges known before payment. Heavy load is applied by the parcel calculator (parcelHeavyPerKgFee), listed here for display. */
export function surchargeLines(sc: Surcharges, km: number, opts: { difficultAccess?: boolean; loadKg?: number } = {}): SurchargeLine[] {
  const out: SurchargeLine[] = [];
  const extra = sc.extendedPerKm > 0 && sc.extendedFromKm > 0 ? Math.max(0, km - sc.extendedFromKm) : 0;
  if (extra > 0) out.push({ code: "extended_distance", label: `Long distance (${(Math.round(extra * 10) / 10)} km over ${sc.extendedFromKm} km)`, ngwee: Math.round(extra * sc.extendedPerKm * 100) });
  if (opts.difficultAccess && sc.difficultAccessFee > 0) out.push({ code: "difficult_access", label: "Hard-to-reach drop-off area", ngwee: Math.round(sc.difficultAccessFee * 100) });
  if (opts.loadKg && sc.heavyPerKg > 0 && opts.loadKg > sc.heavyFromKg) out.push({ code: "heavy_load", label: `Heavy load (over ${sc.heavyFromKg} kg)`, ngwee: Math.round((opts.loadKg - sc.heavyFromKg) * sc.heavyPerKg * 100) });
  return out;
}

/* ------------------------------------------------------------------ feeding the existing calculators */

export type TariffSnapshot = { categoryId: string; label: string; baseFee: number; perKm: number; minFee: number; platformPct: number; version: number; surcharges: SurchargeLine[] };
export const snapshotOf = (s: TariffSet, c: VehicleTariff, surcharges: SurchargeLine[]): TariffSnapshot =>
  ({ categoryId: c.id, label: c.label, baseFee: c.baseFee, perKm: c.perKm, minFee: c.minFee, platformPct: c.platformPct, version: s.version, surcharges });

/** FeeConfig for domain.quote/split: the category's base, rate, minimum and platform share, plus pre-payment surcharges. */
export function feeConfigFor<T extends FeeConfig>(cfg: T, c: VehicleTariff, surcharges: SurchargeLine[] = []): T {
  return { ...cfg, deliveryBaseFee: c.baseFee, deliveryFeePerKm: c.perKm, deliveryMinFee: c.minFee, riderPlatformFeePct: c.platformPct,
    deliverySurchargeNgwee: surcharges.filter((x) => x.code !== "heavy_load").reduce((a, x) => a + x.ngwee, 0) };
}

/** ParcelConfig for quoteParcel/riderSplit. The tariff's heavy surcharge replaces the legacy one (never both). */
export function parcelConfigFor<T extends ParcelConfig>(cfg: T, s: TariffSet, c: VehicleTariff, surcharges: SurchargeLine[] = []): T {
  return { ...cfg, parcelBaseFee: c.baseFee, parcelPerKmRate: c.perKm, parcelMinFee: c.minFee, parcelPlatformFeePct: c.platformPct,
    parcelHeavyPerKgFee: s.surcharges.heavyPerKg, parcelHeavyFromKg: s.surcharges.heavyFromKg,
    deliverySurchargeNgwee: surcharges.filter((x) => x.code !== "heavy_load").reduce((a, x) => a + x.ngwee, 0) } as T;
}

/* ------------------------------------------------------------------ operating-cost assessment (estimates) */

/** Fuel cost per km = (L/100 km ÷ 100) × price per litre. */
export const fuelPerKm = (c: Pick<VehicleTariff, "litresPer100Km" | "fuelType">, f: FuelPrices) => (c.litresPer100Km / 100) * (f[c.fuelType] ?? 0);
export const runningPerKm = (c: VehicleTariff, f: FuelPrices) => fuelPerKm(c, f) + c.maintenancePerKm + c.tyresPerKm + c.depreciationPerKm + c.otherPerKm;

/** Estimated economics of one delivery of `km` (one way). All costs are estimates from category assumptions. */
export function assess(c: VehicleTariff, f: FuelPrices, km: number, opts: { returnTripFactor: number; socialFundPct: number }) {
  const opKm = km * (1 + Math.max(0, Math.min(1, opts.returnTripFactor)));
  const fee = Math.max(Math.round(c.minFee * 100), Math.round((c.baseFee + km * c.perKm) * 100));
  const platform = Math.round((fee * c.platformPct) / 100), fund = Math.round((fee * opts.socialFundPct) / 100);
  const payout = fee - platform - fund;
  const litres = (opKm * c.litresPer100Km) / 100;
  const fuel = Math.round(litres * (f[c.fuelType] ?? 0) * 100);
  const vehicle = Math.round(opKm * (c.maintenancePerKm + c.tyresPerKm + c.depreciationPerKm + c.otherPerKm) * 100);
  const labour = Math.round(((opKm / Math.max(1, c.avgSpeedKmh)) + 10 / 60) * c.labourPerHour * 100); // + ~10 min at pickup/drop-off
  const cost = fuel + vehicle + labour;
  return { km, operatingKm: Math.round(opKm * 10) / 10, litres: Math.round(litres * 100) / 100, feeNgwee: fee, riderPayoutNgwee: payout, platformNgwee: platform,
    socialFundNgwee: fund, fuelNgwee: fuel, vehicleCostNgwee: vehicle, labourNgwee: labour, operatingCostNgwee: cost,
    riderMarginNgwee: payout - cost, sustainable: payout >= cost, costCoverPct: cost ? Math.round((payout / cost) * 100) : 100 };
}

/** Assessment table for the admin screen: each category at typical distances, flagged when the payout misses the estimate. */
export function assessmentTable(s: Pick<TariffSet, "categories" | "returnTripFactor">, f: FuelPrices, socialFundPct: number, distances = [3, 8, 15, 30]) {
  return s.categories.map((c) => {
    const rows = distances.map((km) => assess(c, f, km, { returnTripFactor: s.returnTripFactor, socialFundPct }));
    return { id: c.id, label: c.label, active: c.active, fuelPerKmNgwee: Math.round(fuelPerKm(c, f) * 100), runningPerKmNgwee: Math.round(runningPerKm(c, f) * 100),
      rows, insufficientAt: rows.filter((r) => !r.sustainable).map((r) => r.km) };
  });
}

/** Side-by-side: current production values vs the proposed/draft category values. */
export function compareWithProduction(cfg: Record<string, any>, draft: Pick<TariffSet, "categories">) {
  const cur = activeSet(cfg);
  return draft.categories.map((d) => {
    const live = cur?.categories.find((c) => c.id === d.id);
    const legacy = !live;
    return { id: d.id, label: d.label,
      current: live ? { baseFee: live.baseFee, perKm: live.perKm, minFee: live.minFee, platformPct: live.platformPct, source: "vehicle tariff" }
        : { baseFee: Number(cfg.deliveryBaseFee ?? 0), perKm: Number(cfg.deliveryFeePerKm ?? 0), minFee: 0, platformPct: Number(cfg.riderPlatformFeePct ?? 0),
            parcel: { baseFee: Number(cfg.parcelBaseFee ?? 0), perKm: Number(cfg.parcelPerKmRate ?? 0), minFee: Number(cfg.parcelMinFee ?? 0), platformPct: Number(cfg.parcelPlatformFeePct ?? 0) },
            source: "current platform fee (all vehicles)" },
      proposed: { baseFee: d.baseFee, perKm: d.perKm, minFee: d.minFee, platformPct: d.platformPct }, legacy,
      at10km: { currentNgwee: live ? Math.max(live.minFee * 100, Math.round((live.baseFee + 10 * live.perKm) * 100)) : Math.round((Number(cfg.deliveryBaseFee ?? 0) + 10 * Number(cfg.deliveryFeePerKm ?? 0)) * 100),
        proposedNgwee: Math.max(d.minFee * 100, Math.round((d.baseFee + 10 * d.perKm) * 100)) } };
  });
}

/**
 * Pricing inputs for one delivery under the active set: the category used (buyer's choice when eligible, else the smallest
 * suitable), the buyer's options with their fees, and surcharges. null = legacy fees (no published set / scope off).
 */
export function resolveDelivery(cfg: Record<string, any>, kind: "marketplace" | "parcels", km: number,
  opts: { vehicleCategory?: string | null; loadKg?: number; dropZoneIds?: string[]; nowMs?: number; size?: ParcelSize | null } = {}) {
  const s = activeSet(cfg, opts.nowMs);
  if (!s || !s.scope?.[kind]) return null;
  // Parcels: bicycle, motorbike, van and trucks. Marketplace orders keep their usual vehicles (never the opt-in bicycle).
  const all = eligibleCategories(s, opts.loadKg ?? 0).filter((c) => (kind === "parcels" ? carriesParcels(c) : !isOptIn(c)));
  // Parcels: small parcels → motorbike, cargo → vans and trucks (a small parcel too heavy for a motorbike goes by van).
  const bySize = opts.size ? all.filter((c) => sizeOf(c) === opts.size) : all;
  const eligible = bySize.length ? bySize : all;
  if (!eligible.length) return null;
  const chosen = (opts.vehicleCategory && eligible.find((c) => c.id === opts.vehicleCategory)) || eligible.find((c) => !isOptIn(c)) || eligible[0];
  const sc = { ...DEFAULT_SURCHARGES, ...(s.surcharges ?? {}) };
  const difficult = (opts.dropZoneIds ?? []).some((z) => (sc.difficultAccessZoneIds ?? []).includes(z));
  // The heavy-load charge stops at 30 kg: above that (cargo) the vehicle class price covers the weight.
  const lines = (c: VehicleTariff) => surchargeLines(sc, km, { difficultAccess: difficult, loadKg: kind === "parcels" ? Math.min(30, opts.loadKg ?? 0) : undefined });
  return { set: { ...s, surcharges: sc }, category: chosen, surcharges: lines(chosen), eligible, invalidChoice: !!opts.vehicleCategory && chosen.id !== opts.vehicleCategory };
}
