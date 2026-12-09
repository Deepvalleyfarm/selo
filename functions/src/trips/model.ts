/**
 * Passenger trips: pure rules (unit-tested in test/trips.test.ts).
 *
 * A passenger trip (rides are for people, never goods: parcels have their own flow) is priced from the ride price list
 * for the type the passenger picks (bike, saloon car, SUV, minivan), Lipila mobile money collects it into escrow, riders
 * are offered the trip in smart-dispatch waves (dispatch.ts), and the fare is released to the driver through the escrow
 * ledger when the trip ends at the destination (or the passenger confirms arrival).
 *
 * Passenger Guardian sits on top: a boarding PIN only the passenger has (the driver can't start the trip without it),
 * the driver's verified ID to check (QR), a trip link to share, SOS tied to the trip, and a check-in when a trip runs far
 * past its estimate.
 */

export const TRIP_STATES = ["PENDING_PAYMENT", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED", "IN_PROGRESS", "AWAITING_CONFIRMATION", "COMPLETED",
  "CANCELLED", "NO_DRIVER"] as const;
export type TripState = (typeof TRIP_STATES)[number];
export const ACTIVE_TRIP: TripState[] = ["PENDING_PAYMENT", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED", "IN_PROGRESS", "AWAITING_CONFIRMATION"];

const MOVES: Record<TripState, TripState[]> = {
  PENDING_PAYMENT: ["SEARCHING", "CANCELLED"],
  SEARCHING: ["DRIVER_ASSIGNED", "CANCELLED", "NO_DRIVER"],
  // A driver who withdraws sends the trip back to SEARCHING.
  DRIVER_ASSIGNED: ["DRIVER_ARRIVED", "SEARCHING", "CANCELLED"],
  DRIVER_ARRIVED: ["IN_PROGRESS", "SEARCHING", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "AWAITING_CONFIRMATION"],
  AWAITING_CONFIRMATION: ["COMPLETED"],
  COMPLETED: [], CANCELLED: [], NO_DRIVER: [],
};
export const canMoveTrip = (from: TripState, to: TripState) => MOVES[from]?.includes(to) ?? false;
/** Money was taken for these states: leaving them other than by completing means a refund. */
export const PAID_STATES: TripState[] = ["SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED"];

/**
 * Rides are for people only, priced from their own list (not the goods / parcel vehicle tariff). Each ride type says
 * which rider vehicles may carry it; goods vehicles (pickups, trucks) and bicycles never carry passengers.
 * Tiers run cheapest to dearest: a bike ride always costs less than a saloon car, a saloon less than an SUV, and so on.
 */
export const RIDE_TIERS = ["bike", "saloon", "suv", "minivan"] as const;
export type RideTier = (typeof RIDE_TIERS)[number];
export const RIDE_TIER_LABEL: Record<RideTier, string> = { bike: "Bike", saloon: "Saloon car", suv: "SUV", minivan: "Minivan" };
/** Rider vehicles that may carry each ride type. */
export const RIDE_TIER_VEHICLES: Record<RideTier, string[]> = { bike: ["Motorbike"], saloon: ["Car"], suv: ["SUV"], minivan: ["Van"] };
export const RIDE_TIER_MAX_SEATS: Record<RideTier, number> = { bike: 1, saloon: 4, suv: 6, minivan: 14 };

/** Fare fields, in the country's major unit (e.g. kwacha). */
export interface FareCategory { id: string; label: string; baseFee: number; perKm: number; minFee: number; platformPct: number; vehicles: string[]; active: boolean }
export interface RideType extends FareCategory { id: RideTier; seats: number }

export interface TripsConfig {
  enabled: boolean;
  countries: Record<string, boolean>;
  /** Ride prices per country (ISO code → ride types). A country can't be switched on without them. */
  rides: Record<string, RideType[]>;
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
  enabled: false, countries: {}, rides: {},
  maxSearchMin: 10, arriveRadiusM: 300, endRadiusM: 400, confirmHours: 2, overdueFactor: 2, overdueExtraMin: 20,
};

function cleanRide(v: any): RideType | null {
  const id = String(v?.id ?? "") as RideTier;
  if (!(RIDE_TIERS as readonly string[]).includes(id)) return null;
  const n = (x: unknown, d = 0) => (Number.isFinite(Number(x)) ? Number(x) : d);
  return { id, label: String(v.label ?? "").trim().slice(0, 40) || RIDE_TIER_LABEL[id], seats: Math.round(n(v.seats, RIDE_TIER_MAX_SEATS[id])),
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
  return { enabled: r.enabled === true, countries: { ...(r.countries ?? {}) }, rides,
    maxSearchMin: num("maxSearchMin"), arriveRadiusM: num("arriveRadiusM"), endRadiusM: num("endRadiusM"), confirmHours: num("confirmHours"),
    overdueFactor: num("overdueFactor"), overdueExtraMin: num("overdueExtraMin") };
}
export const tripsOn = (c: TripsConfig, cc: string | null | undefined) => c.enabled && c.countries[String(cc ?? "ZM")] === true;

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
export function tripsProblems(c: TripsConfig, cc?: string): string[] {
  const p: string[] = [];
  if (cc) p.push(...ridePriceProblems(c.rides[cc] ?? []).map((x) => `${cc}: ${x}`));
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

/** Ride types the passenger can choose for this many seats, bike first (each priced by its own rates). */
export function passengerOptions(rides: RideType[], km: number, socialFundPct: number, seats = 1) {
  return rides.filter((r) => r.active && r.seats >= seats)
    .map((r) => ({ categoryId: r.id, label: r.label, seats: r.seats, ...tripFare(r, km, socialFundPct) }));
}

/** A driver can take a passenger trip: verified account and ID, a vehicle in the category, nothing else on board. */
export function driverProblem(r: { accountStatus?: string; kycStatus?: string; vehicle?: string | null; countryCode?: string | null } | undefined,
  trip: { countryCode: string; passengerUid: string; categoryVehicles: string[] }, uid: string, activeJobs: number): string | null {
  if (!r || r.accountStatus !== "ACTIVE") return "Your account isn't active.";
  if (r.kycStatus !== "VERIFIED") return "Only ID-verified drivers can carry passengers.";
  if (uid === trip.passengerUid) return "You can't drive your own trip.";
  if (String(r.countryCode ?? "ZM") !== trip.countryCode) return "This trip is in another country.";
  if (!trip.categoryVehicles.includes(String(r.vehicle ?? ""))) return `This trip needs a ${trip.categoryVehicles.join(" / ")}; your vehicle is ${r.vehicle ?? "not set"}.`;
  if (activeJobs > 0) return "Finish your current deliveries or trip before taking a passenger.";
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
