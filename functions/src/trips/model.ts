import { serviceProblem, type MobilityConfig } from "../mobility/model";
/**
 * Passenger trips: pure rules (unit-tested in test/trips.test.ts).
 *
 * A passenger trip (rides are for people, never goods: parcels have their own flow) is priced from the ride price list
 * for the ride type and car type the passenger picks (car, SUV, minivan), Lipila mobile money collects it into escrow, riders
 * are offered the trip in smart-dispatch waves (dispatch.ts), and the fare is released to the driver through the escrow
 * ledger when the trip ends at the destination (or the passenger confirms arrival).
 *
 * Passenger Guardian sits on top: a boarding PIN only the passenger has (the driver can't start the trip without it),
 * the driver's verified ID to check (QR), a trip link to share, SOS tied to the trip, and a check-in when a trip runs far
 * past its estimate.
 */

export const TRIP_STATES = ["SCHEDULED", "PENDING_PAYMENT", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "IN_PROGRESS",
  "AWAITING_CONFIRMATION", "COMPLETED", "CANCELLED", "NO_DRIVER"] as const;
export type TripState = (typeof TRIP_STATES)[number];
export const ACTIVE_TRIP: TripState[] = ["PENDING_PAYMENT", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "IN_PROGRESS", "AWAITING_CONFIRMATION"];

/**
 * Two payment flows share one state machine:
 *  - "BOARDING" (every trip booked from this version on, PRD §3.2): nothing is charged until the driver has arrived and
 *    the passenger's PIN is verified. SEARCHING → DRIVER_ASSIGNED → DRIVER_ARRIVED → (PIN) AWAITING_PAYMENT →
 *    (mobile money confirmed into escrow) PAYMENT_CONFIRMED → (driver starts) IN_PROGRESS.
 *  - "REQUEST" (trips booked before it): paid at request, PENDING_PAYMENT → SEARCHING → … → DRIVER_ARRIVED → (PIN) IN_PROGRESS.
 */
export type PayAt = "BOARDING" | "REQUEST";
export const payAtOf = (t: { payAt?: string | null } | null | undefined): PayAt => (t?.payAt === "BOARDING" ? "BOARDING" : "REQUEST");

const MOVES: Record<TripState, TripState[]> = {
  // Booked for later: drivers are offered it shortly before the pickup time. Cancelling costs nothing.
  SCHEDULED: ["SEARCHING", "CANCELLED"],
  PENDING_PAYMENT: ["SEARCHING", "CANCELLED"],
  SEARCHING: ["DRIVER_ASSIGNED", "CANCELLED", "NO_DRIVER"],
  // A driver who withdraws sends the trip back to SEARCHING.
  DRIVER_ASSIGNED: ["DRIVER_ARRIVED", "SEARCHING", "CANCELLED"],
  DRIVER_ARRIVED: ["IN_PROGRESS", "AWAITING_PAYMENT", "SEARCHING", "CANCELLED"],
  // Payment not completed in time, or the driver leaves: back to searching or cancelled, never started.
  AWAITING_PAYMENT: ["PAYMENT_CONFIRMED", "SEARCHING", "CANCELLED"],
  // Paid but not started: only the driver's Start (or a refund on cancel / driver withdrawal).
  PAYMENT_CONFIRMED: ["IN_PROGRESS", "SEARCHING", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "AWAITING_CONFIRMATION"],
  AWAITING_CONFIRMATION: ["COMPLETED"],
  COMPLETED: [], CANCELLED: [], NO_DRIVER: [],
};
const BOARDING_ONLY: TripState[] = ["AWAITING_PAYMENT", "PAYMENT_CONFIRMED"];
/** Is the move allowed for this trip's payment flow? A pay-at-boarding trip can only start from PAYMENT_CONFIRMED. */
export function canMoveTrip(from: TripState, to: TripState, payAt: PayAt = "REQUEST"): boolean {
  if (!MOVES[from]?.includes(to)) return false;
  if (from === "SCHEDULED" && payAt !== "BOARDING") return false;
  if (payAt === "BOARDING") {
    if (from === "PENDING_PAYMENT") return false;
    if (to === "IN_PROGRESS" && from !== "PAYMENT_CONFIRMED") return false;
  } else if (BOARDING_ONLY.includes(from) || BOARDING_ONLY.includes(to)) return false;
  return true;
}
/** Legacy (pay-at-request) trips: money was taken in these states, so leaving them other than by completing means a refund. */
export const PAID_STATES: TripState[] = ["SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED"];
/** Is the passenger's money held for this trip right now (either flow)? */
export const moneyHeld = (t: { paymentStatus?: string | null; escrowStatus?: string | null }) => t.paymentStatus === "PAID" && t.escrowStatus === "HELD";
/** States the passenger may cancel in without any charge (a payment already held is refunded). */
export const CANCELLABLE: TripState[] = ["SCHEDULED", "PENDING_PAYMENT", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED"];
/** States where the assigned driver may withdraw (the trip goes back to searching; a payment already held is refunded). */
export const WITHDRAWABLE: TripState[] = ["DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED"];
/** May the passenger pay now? Only once the PIN is verified, and not while a collection is in flight (unless it's stale). */
export function payProblem(t: { status?: string; payAt?: string | null; paymentStatus?: string | null; payRequestedAtMs?: number | null }, nowMs: number, staleMs = 120_000): string | null {
  if (payAtOf(t) !== "BOARDING") return "This trip was paid when it was booked.";
  if (t.status === "PAYMENT_CONFIRMED") return "This trip is already paid.";
  if (t.status !== "AWAITING_PAYMENT") return "You pay once your driver has arrived and your PIN is checked.";
  if (t.paymentStatus === "PENDING" && nowMs - Number(t.payRequestedAtMs ?? 0) < staleMs) return "Your payment is being processed. Approve it on your phone.";
  return null;
}

/**
 * Rides are for people only, priced from their own list (not the goods / parcel vehicle tariff).
 * Ride types, cheapest to dearest: Ordinary, Comfort, Luxury. Motorbikes never carry passengers (they carry parcels). A dearer type always costs more
 * than the one below it at every distance. Car types are served by drivers whose approved passenger class is at least
 * that class (a Luxury driver may take Comfort and Ordinary trips; an Ordinary driver only Ordinary).
 */
export const RIDE_TIERS = ["ordinary", "comfort", "luxury"] as const;
export type RideTier = (typeof RIDE_TIERS)[number];
export const RIDE_TIER_LABEL: Record<RideTier, string> = { ordinary: "Ordinary", comfort: "Comfort", luxury: "Luxury" };
export const RIDE_TIER_HINT: Record<RideTier, string> = { ordinary: "Everyday saloon car", comfort: "Newer, roomier car or SUV",
  luxury: "Premium car, top-rated driver" };
/** Rider vehicles that may carry each ride type. Motorbikes, bicycles and goods vehicles (pickups, trucks) never carry passengers. */
export const RIDE_TIER_VEHICLES: Record<RideTier, string[]> = { ordinary: ["Car", "SUV", "Van"], comfort: ["Car", "SUV", "Van"], luxury: ["Car", "SUV"] };
export const RIDE_TIER_MAX_SEATS: Record<RideTier, number> = { ordinary: 4, comfort: 6, luxury: 4 };
/**
 * What passengers choose from and drivers sign up as: Ordinary or Luxury. Comfort stays in the data (older saved prices
 * and drivers) but is no longer offered; a Comfort driver serves Ordinary rides.
 */
export const PASSENGER_TIERS: RideTier[] = ["ordinary", "luxury"];
export const DRIVER_CLASSES = ["ordinary", "luxury"] as const;
/** Car types a passenger can choose, and what the app shows for each. */
export const RIDE_VEHICLES = ["Car", "SUV", "Van"] as const;
export const RIDE_VEHICLE_HINT: Record<string, string> = { Car: "Saloon or hatchback", SUV: "SUV or crossover, more room", Van: "Minivan, room for luggage" };
/** Never a passenger vehicle, whatever is saved in settings. */
export const NEVER_PASSENGER = ["Motorbike", "Bicycle", "On foot"];
/** Passenger classes a car driver can be approved for. */
export const PASSENGER_CLASSES = ["ordinary", "comfort", "luxury"] as const;
export type PassengerClass = (typeof PASSENGER_CLASSES)[number];
/** Older ride ids (before Ordinary/Comfort/Luxury) map onto the new ones. */
const LEGACY_TIER: Record<string, RideTier> = { saloon: "ordinary", suv: "comfort" };
/** A driver's passenger class: the approved one, else Ordinary for a car, SUV or van (Luxury is never implied). */
export function driverClass(r: { vehicle?: string | null; passengerClass?: string | null }): PassengerClass | null {
  if ((PASSENGER_CLASSES as readonly string[]).includes(String(r.passengerClass ?? ""))) return r.passengerClass as PassengerClass;
  const v = String(r.vehicle ?? "");
  return v === "Car" || v === "SUV" || v === "Van" ? "ordinary" : null;
}
/** Can this driver carry this ride type? */
export function driverServesTier(r: { vehicle?: string | null; passengerClass?: string | null }, tier: string): boolean {
  const t = (LEGACY_TIER[tier] ?? tier) as RideTier;
  if (!(RIDE_TIERS as readonly string[]).includes(t)) return false;
  if (!RIDE_TIER_VEHICLES[t].includes(String(r.vehicle ?? ""))) return false;
  const c = driverClass(r);
  // Comfort is no longer offered: a ride booked as Comfort earlier can be taken by any Ordinary (or Luxury) driver.
  const need: PassengerClass = t === "comfort" ? "ordinary" : (t as PassengerClass);
  return !!c && PASSENGER_CLASSES.indexOf(c) >= PASSENGER_CLASSES.indexOf(need);
}

/** Fare fields, in the country's major unit (e.g. kwacha). */
export interface FareCategory { id: string; label: string; baseFee: number; perKm: number; minFee: number; platformPct: number; vehicles: string[]; active: boolean }
export interface RideType extends FareCategory { id: RideTier; seats: number }

/* ------------------------------------------------------------------ where rides are on (country, province, city, zone) */

/** Area key: "country:ZM", "province:lusaka", "city:lusaka", "zone:kabulonga" (the franchise / geozone hierarchy). */
export const AREA_KEY = /^(country|province|city|zone):[A-Za-z0-9_.-]{1,80}$/;
/**
 * Is booking on for this area chain (most specific first, e.g. [zone, city, province, country])?
 * The most specific explicit switch wins; with none, the legacy per-country switch applies. Master switch off = off everywhere.
 */
export function rideAreaOn(c: Pick<TripsConfig, "enabled" | "countries" | "areas">, chain: string[]): boolean {
  if (!c.enabled) return false;
  for (const k of chain) if (typeof c.areas?.[k] === "boolean") return c.areas[k];
  const cc = chain.find((k) => k.startsWith("country:"))?.slice(8);
  return !!cc && c.countries[cc] === true;
}
/** The key in the chain that decided (for messages and the demand report): the switch that applied, else the most specific area. */
export const decidingArea = (c: Pick<TripsConfig, "areas">, chain: string[]) => chain.find((k) => typeof c.areas?.[k] === "boolean") ?? chain[0] ?? null;
/** Country codes that have any ride area switched on (they need ride prices). */
export function countriesWithRidesOn(c: TripsConfig, cityCountry: Record<string, string> = {}): string[] {
  const out = new Set(Object.keys(c.countries).filter((k) => c.countries[k]));
  for (const [k, on] of Object.entries(c.areas ?? {})) {
    if (!on) continue;
    if (k.startsWith("country:")) out.add(k.slice(8));
    else if (cityCountry[k]) out.add(cityCountry[k]);
  }
  return [...out];
}

export interface TripsConfig {
  enabled: boolean;
  countries: Record<string, boolean>;
  /** Per-area switches (country / province / city / zone key → on|off). The most specific explicit switch wins. */
  areas: Record<string, boolean>;
  /** Ride prices per country (ISO code → ride types). A country can't be switched on without them. */
  rides: Record<string, RideType[]>;
  /**
   * Price per car type, per country (ISO → vehicle → % of the ride type's price). Car 100 = the ride type's price;
   * SUV 125 = a quarter dearer. Missing = 100. Applies to base fee, per-km rate and minimum alike.
   */
  vehiclePricePct: Record<string, Record<string, number>>;
  /** Minutes to find a driver before the trip is refunded in full. */
  maxSearchMin: number;
  /** Driver must be this close (m) to mark arrival at the pickup, and to end the trip without the passenger confirming. */
  arriveRadiusM: number; endRadiusM: number;
  /** Ended away from the destination: the passenger has this long to confirm or report a problem before the fare is released. */
  confirmHours: number;
  /** A trip running past max(eta × factor, eta + extraMin) gets a Guardian check-in. */
  overdueFactor: number; overdueExtraMin: number;
}
export const DEFAULT_TRIPS: TripsConfig = {
  enabled: false, countries: {}, areas: {}, rides: {}, vehiclePricePct: {},
  maxSearchMin: 10, arriveRadiusM: 300, endRadiusM: 400, confirmHours: 2, overdueFactor: 2, overdueExtraMin: 20,
};

function cleanRide(v: any): RideType | null {
  const raw = String(v?.id ?? "");
  const id = (LEGACY_TIER[raw] ?? raw) as RideTier;
  if (!(RIDE_TIERS as readonly string[]).includes(id)) return null;
  const n = (x: unknown, d = 0) => (Number.isFinite(Number(x)) ? Number(x) : d);
  const label = LEGACY_TIER[raw] ? RIDE_TIER_LABEL[id] : String(v.label ?? "").trim().slice(0, 40) || RIDE_TIER_LABEL[id];
  return { id, label, seats: Math.min(RIDE_TIER_MAX_SEATS[id], Math.round(n(v.seats, RIDE_TIER_MAX_SEATS[id]))),
    vehicles: RIDE_TIER_VEHICLES[id], baseFee: n(v.baseFee), perKm: n(v.perKm), minFee: n(v.minFee), platformPct: n(v.platformPct, 8), active: v.active !== false };
}
export function mergeTrips(raw: Partial<TripsConfig> | null | undefined): TripsConfig {
  const r = raw ?? {};
  const num = (k: keyof TripsConfig) => (Number.isFinite(Number((r as any)[k])) ? Number((r as any)[k]) : (DEFAULT_TRIPS as any)[k]);
  const rides: Record<string, RideType[]> = {};
  for (const [cc, list] of Object.entries((r as any).rides ?? {})) {
    if (!/^[A-Z]{2}$/.test(cc) || !Array.isArray(list)) continue;
    const seen = new Set<string>();
    rides[cc] = (list as any[]).map(cleanRide).filter((x): x is RideType => !!x && !seen.has(x.id) && !!seen.add(x.id))
      .sort((a, b) => RIDE_TIERS.indexOf(a.id) - RIDE_TIERS.indexOf(b.id));
  }
  const areas: Record<string, boolean> = {};
  for (const [k, v] of Object.entries((r as any).areas ?? {})) if (AREA_KEY.test(k) && typeof v === "boolean") areas[k] = v;
  const vehiclePricePct: Record<string, Record<string, number>> = {};
  for (const [cc, m] of Object.entries((r as any).vehiclePricePct ?? {})) {
    if (!/^[A-Z]{2}$/.test(cc) || !m || typeof m !== "object") continue;
    const out: Record<string, number> = {};
    for (const v of RIDE_VEHICLES) if (Number.isFinite(Number((m as any)[v]))) out[v] = Math.round(Number((m as any)[v]));
    vehiclePricePct[cc] = out;
  }
  return { enabled: r.enabled === true, countries: { ...(r.countries ?? {}) }, areas, rides, vehiclePricePct,
    maxSearchMin: num("maxSearchMin"), arriveRadiusM: num("arriveRadiusM"), endRadiusM: num("endRadiusM"), confirmHours: num("confirmHours"),
    overdueFactor: num("overdueFactor"), overdueExtraMin: num("overdueExtraMin") };
}
/** Rides on anywhere in the country (a country switch, or any area switched on there). Use rideAreaOn for a place. */
export const tripsOn = (c: TripsConfig, cc: string | null | undefined, cityCountry: Record<string, string> = {}) =>
  c.enabled && countriesWithRidesOn(c, cityCountry).includes(String(cc ?? "ZM"));

/** Distances (km) at which each dearer ride type must cost more than the one below it. */
const CHECK_KM = [1, 3, 8, 15, 30];
/** Problems with a country's ride prices (empty = fine). */
export function ridePriceProblems(list: RideType[]): string[] {
  const p: string[] = [];
  const on = list.filter((r) => r.active);
  if (!on.length) return ["Set at least one ride type with prices."];
  for (const r of on) {
    if (!(r.baseFee >= 0 && r.perKm > 0 && r.minFee > 0)) p.push(`${r.label}: base fee, per-km rate and minimum fare must be set.`);
    if (!(r.platformPct >= 0 && r.platformPct <= 30)) p.push(`${r.label}: platform share must be 0–30%.`);
    if (!(r.seats >= 1 && r.seats <= RIDE_TIER_MAX_SEATS[r.id])) p.push(`${r.label}: seats must be 1–${RIDE_TIER_MAX_SEATS[r.id]}.`);
  }
  for (let i = 1; i < on.length; i++) {
    const lo = on[i - 1], hi = on[i];
    const bad = CHECK_KM.find((km) => tripFare(hi, km, 0).fareNgwee <= tripFare(lo, km, 0).fareNgwee);
    if (bad !== undefined) p.push(`${hi.label} must cost more than ${lo.label} at every distance (not at ${bad} km). Raise its base fee, per-km rate or minimum.`);
  }
  return p;
}
/**
 * Default ride prices: when a Super Admin hasn't saved ride prices for Zambia, rides are priced from the platform's
 * published vehicle tariff (the same Car and SUV prices deliveries use): Ordinary = the Car category, Luxury = the
 * SUV category (only if it is dearer at every distance). Comfort is no longer offered.
 * Saved ride prices always win. Other countries have no ZMW tariff to borrow, so they need their own prices.
 */
type TariffCat = { id: string; baseFee: number; perKm: number; minFee: number; platformPct: number; active: boolean };
export function defaultRides(set: { categories: TariffCat[] } | null | undefined): RideType[] {
  const of = (id: string) => (set?.categories ?? []).find((c) => c.id === id && c.active && c.perKm > 0 && c.minFee > 0);
  const make = (tier: RideTier, c: TariffCat): RideType => ({ id: tier, label: RIDE_TIER_LABEL[tier], seats: RIDE_TIER_MAX_SEATS[tier], vehicles: RIDE_TIER_VEHICLES[tier],
    baseFee: c.baseFee, perKm: c.perKm, minFee: c.minFee, platformPct: c.platformPct, active: true });
  const car = of("car"), suv = of("suv");
  const out: RideType[] = car ? [make("ordinary", car)] : [];
  if (suv) { const lux = make("luxury", suv); if (!out.length || ridePriceProblems([...out, lux]).length === 0) out.push(lux); }
  return out;
}
/** The ride prices in force for a country: saved ones, else (Zambia) the defaults from the published vehicle tariff. */
export function effectiveRides(c: Pick<TripsConfig, "rides">, cc: string, tariff: { categories: TariffCat[] } | null | undefined): { rides: RideType[]; fromTariff: boolean } {
  const saved = c.rides[cc] ?? [];
  if (saved.some((r) => r.active) || cc !== "ZM") return { rides: saved, fromTariff: false };
  const d = defaultRides(tariff);
  return { rides: d, fromTariff: d.length > 0 };
}
export function tripsProblems(c: TripsConfig, cc?: string, tariff?: { categories: TariffCat[] } | null): string[] {
  const p: string[] = [];
  if (cc) p.push(...ridePriceProblems(effectiveRides(c, cc, tariff).rides).map((x) => `${cc}: ${x}`));
  for (const [k, m] of Object.entries(c.vehiclePricePct ?? {})) for (const [v, pct] of Object.entries(m))
    if (!(pct >= 50 && pct <= 300)) p.push(`${k}: ${v} price must be 50–300% of the ride type's price.`);
  if (!(c.maxSearchMin >= 2 && c.maxSearchMin <= 60)) p.push("Driver search time must be 2–60 minutes.");
  if (!(c.arriveRadiusM >= 50 && c.arriveRadiusM <= 2000) || !(c.endRadiusM >= 50 && c.endRadiusM <= 3000)) p.push("Arrival and drop-off radius must be 50–3,000 m.");
  if (!(c.confirmHours >= 0.5 && c.confirmHours <= 72)) p.push("Confirmation window must be 0.5–72 hours.");
  if (!(c.overdueFactor >= 1.2 && c.overdueFactor <= 5) || !(c.overdueExtraMin >= 5 && c.overdueExtraMin <= 120)) p.push("Overdue check settings are out of range.");
  return p;
}

/** Fare in minor units: max(minimum, base + km × rate). Driver gets the fare less the platform % and the Social Fund %. */
export function tripFare(c: FareCategory, km: number, socialFundPct: number) {
  const fare = Math.round(Math.max(c.minFee, c.baseFee + Math.max(0, km) * c.perKm) * 100);
  const platform = Math.round((fare * c.platformPct) / 100);
  const fund = Math.round((fare * socialFundPct) / 100);
  return { fareNgwee: fare, platformFeeNgwee: platform, socialFundNgwee: fund, driverEarningsNgwee: fare - platform - fund };
}

/** % of the ride type's price for this car type in this country (100 when not set). */
export const vehiclePct = (c: Pick<TripsConfig, "vehiclePricePct">, cc: string, vehicle: string) => c.vehiclePricePct?.[cc]?.[vehicle] ?? 100;
/** The ride type's rates for one car type (base, per-km and minimum scaled by its %). */
export const vehicleRide = <T extends FareCategory>(r: T, pct: number): T =>
  pct === 100 ? r : { ...r, baseFee: Math.round(r.baseFee * pct) / 100, perKm: Math.round(r.perKm * pct) / 100, minFee: Math.round(r.minFee * pct) / 100 };

/** Ride types the passenger can choose for this many seats, cheapest first (each priced by its own rates). */
export function passengerOptions(rides: RideType[], km: number, socialFundPct: number, seats = 1) {
  return rides.filter((r) => r.active && r.seats >= seats && PASSENGER_TIERS.includes(r.id))
    .map((r) => ({ categoryId: r.id, label: r.label, hint: RIDE_TIER_HINT[r.id], seats: r.seats, ...tripFare(r, km, socialFundPct) }));
}

/** Ride types whose vehicles are authorised to carry passengers in the country (motorbikes never are). */
export const authorisedRides = (rides: RideType[], vehicles: string[]) =>
  rides.filter((r) => RIDE_TIER_VEHICLES[r.id].some((v) => vehicles.includes(v) && !NEVER_PASSENGER.includes(v)));

/** A driver can take a passenger trip: verified account and ID, a vehicle in the category, nothing else on board. */
export function driverProblem(r: { accountStatus?: string; kycStatus?: string; vehicle?: string | null; countryCode?: string | null; passengerClass?: string | null;
  services?: { passenger?: boolean } | null } | undefined,
  trip: { countryCode: string; passengerUid: string; categoryVehicles: string[]; categoryId?: string | null }, uid: string, activeJobs: number,
  mob?: { cfg: MobilityConfig; nowMs: number }): string | null {
  if (!r || r.accountStatus !== "ACTIVE") return "Your account isn't active.";
  if (r.kycStatus !== "VERIFIED") return "Only ID-verified drivers can carry passengers.";
  if (uid === trip.passengerUid) return "You can't drive your own trip.";
  if (String(r.countryCode ?? "ZM") !== trip.countryCode) return "This trip is in another country.";
  if (r.services && r.services.passenger === false) return "You haven't signed up to carry passengers. Turn it on in Services you offer.";
  if (trip.categoryId && (RIDE_TIERS as readonly string[]).concat(Object.keys(LEGACY_TIER)).includes(trip.categoryId)) {
    if (!driverServesTier(r, trip.categoryId)) {
      const t = (LEGACY_TIER[trip.categoryId] ?? trip.categoryId) as RideTier;
      if (!RIDE_TIER_VEHICLES[t].includes(String(r.vehicle ?? ""))) return `This trip needs a ${RIDE_TIER_VEHICLES[t].join(" / ")}; your vehicle is ${r.vehicle ?? "not set"}.`;
      return `This trip is ${RIDE_TIER_LABEL[t]}; your approved class is ${driverClass(r) ?? "not set"}.`;
    }
    // The passenger chose a vehicle (e.g. SUV): only drivers with that vehicle.
    if (trip.categoryVehicles.length && !trip.categoryVehicles.includes(String(r.vehicle ?? ""))) return `The passenger asked for a ${trip.categoryVehicles.join(" / ")}; your vehicle is ${r.vehicle ?? "not set"}.`;
  } else if (!trip.categoryVehicles.includes(String(r.vehicle ?? ""))) return `This trip needs a ${trip.categoryVehicles.join(" / ")}; your vehicle is ${r.vehicle ?? "not set"}.`;
  if (activeJobs > 0) return "Finish your current deliveries or trip before taking a passenger.";
  // Mobility rules: the vehicle must be authorised for passengers in the country, passenger rides approved for this
  // driver (independently of parcels), licence / insurance not expired, and no reliability restriction.
  if (mob) return serviceProblem(r as any, "passenger", mob.cfg, mob.nowMs);
  return null;
}

export const BOARDING_PIN_ATTEMPTS = 5;

/** Metres between two points (haversine). */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6_371_000, toR = (d: number) => (d * Math.PI) / 180;
  const dLat = toR(b.lat - a.lat), dLng = toR(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Minutes after the trip starts when Guardian checks in with the passenger. */
export const overdueAfterMin = (c: TripsConfig, etaMin: number) => Math.round(Math.max(etaMin * c.overdueFactor, etaMin + c.overdueExtraMin));

/** How the trip ends when the driver taps "End trip". */
export const endOutcome = (c: TripsConfig, driverAt: { lat: number; lng: number } | null, dropoff: { lat: number; lng: number }) =>
  driverAt && metres(driverAt, dropoff) <= c.endRadiusM ? "COMPLETED" as const : "AWAITING_CONFIRMATION" as const;

/* ------------------------------------------------------------------ rider services (onboarding) */

/** What a rider offers: passenger rides, small parcels (incl. bicycle couriers) and/or cargo (vans and trucks). */
export interface RiderServices { passenger: boolean; parcels: boolean; cargo: boolean }
const PASSENGER_VEHICLES = ["Car", "SUV", "Van"];
const CARGO_VEHICLES = ["Pickup", "Van", "Small truck", "Medium truck", "Heavy truck"];
/** Services this vehicle can offer at all. */
export const servicesFor = (vehicle: string | null | undefined): RiderServices => {
  const v = String(vehicle ?? "");
  return { passenger: PASSENGER_VEHICLES.includes(v), parcels: !CARGO_VEHICLES.includes(v) || v === "Van" || v === "Pickup", cargo: CARGO_VEHICLES.includes(v) };
};
/** The rider's choice, limited to what the vehicle can do; at least one service. */
export function cleanServices(v: any, vehicle: string | null | undefined): RiderServices {
  const can = servicesFor(vehicle);
  const out = { passenger: v?.passenger === true && can.passenger, parcels: v?.parcels !== false && can.parcels, cargo: v?.cargo === true && can.cargo };
  if (!out.passenger && !out.parcels && !out.cargo) return { passenger: false, parcels: can.parcels, cargo: !can.parcels && can.cargo };
  return out;
}
/**
 * Passenger class a car driver may set themselves: any class before their ID and vehicle are verified (the check
 * confirms it); after that only the same or a lower class (an upgrade needs a new vehicle check through support).
 */
export function classChangeProblem(cur: string | null | undefined, next: string, verified: boolean): string | null {
  if (!(DRIVER_CLASSES as readonly string[]).includes(next)) return "Choose Ordinary or Luxury.";
  if (!verified || !cur) return null;
  const i = PASSENGER_CLASSES.indexOf(cur as PassengerClass), j = PASSENGER_CLASSES.indexOf(next as PassengerClass);
  return j > i ? "Moving up a class needs a vehicle check. Contact support to arrange it." : null;
}

/** The tariff ride defaults come from: the published vehicle tariff, else the platform's recommended starting tariff. */
export async function defaultTariffFor(cfg: Record<string, any>): Promise<{ categories: TariffCat[] }> {
  const T = await import("../tariffs");
  return T.activeSet(cfg) ?? T.proposedSet();
}
