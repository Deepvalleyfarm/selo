/**
 * Passenger trips: pure rules (unit-tested in test/trips.test.ts).
 *
 * A passenger trip is priced, paid, dispatched and settled on the platform's existing engines: the published vehicle
 * tariff set (tariffs.ts) gives the fare for the vehicle category, Lipila mobile money collects it into escrow, riders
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

export interface TripCategory { id: string; seats: number }
export interface TripsConfig {
  enabled: boolean;
  countries: Record<string, boolean>;
  /** Vehicle tariff categories that carry passengers, with the seats offered. */
  categories: TripCategory[];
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
  enabled: false, countries: {},
  categories: [{ id: "motorbike", seats: 1 }, { id: "car", seats: 4 }, { id: "suv", seats: 6 }],
  maxSearchMin: 10, arriveRadiusM: 300, endRadiusM: 400, confirmHours: 2, overdueFactor: 2, overdueExtraMin: 20,
};
export function mergeTrips(raw: Partial<TripsConfig> | null | undefined): TripsConfig {
  const r = raw ?? {};
  const num = (k: keyof TripsConfig) => (Number.isFinite(Number((r as any)[k])) ? Number((r as any)[k]) : (DEFAULT_TRIPS as any)[k]);
  return { enabled: r.enabled === true, countries: { ...(r.countries ?? {}) }, categories: Array.isArray(r.categories) && r.categories.length ? r.categories.map((c) => ({ id: String(c.id), seats: Math.round(Number(c.seats) || 1) })) : DEFAULT_TRIPS.categories.map((c) => ({ ...c })),
    maxSearchMin: num("maxSearchMin"), arriveRadiusM: num("arriveRadiusM"), endRadiusM: num("endRadiusM"), confirmHours: num("confirmHours"),
    overdueFactor: num("overdueFactor"), overdueExtraMin: num("overdueExtraMin") };
}
export const tripsOn = (c: TripsConfig, cc: string | null | undefined) => c.enabled && c.countries[String(cc ?? "ZM")] === true;
export function tripsProblems(c: TripsConfig, tariffCategoryIds: string[]): string[] {
  const p: string[] = [];
  if (!c.categories.length) p.push("Choose at least one vehicle category for passengers.");
  for (const k of c.categories) {
    if (!tariffCategoryIds.includes(k.id)) p.push(`"${k.id}" isn't in the published vehicle tariff.`);
    if (!(k.seats >= 1 && k.seats <= 14)) p.push(`${k.id}: seats must be 1–14.`);
  }
  if (!(c.maxSearchMin >= 2 && c.maxSearchMin <= 60)) p.push("Driver search time must be 2–60 minutes.");
  if (!(c.arriveRadiusM >= 50 && c.arriveRadiusM <= 2000) || !(c.endRadiusM >= 50 && c.endRadiusM <= 3000)) p.push("Arrival and drop-off radius must be 50–3,000 m.");
  if (!(c.confirmHours >= 0.5 && c.confirmHours <= 72)) p.push("Confirmation window must be 0.5–72 hours.");
  if (!(c.overdueFactor >= 1.2 && c.overdueFactor <= 5) || !(c.overdueExtraMin >= 5 && c.overdueExtraMin <= 120)) p.push("Overdue check settings are out of range.");
  return p;
}

/** Tariff category fields the fare needs (a subset of tariffs.VehicleTariff), in the country's major unit. */
export interface FareCategory { id: string; label: string; baseFee: number; perKm: number; minFee: number; platformPct: number; vehicles: string[]; active: boolean }

/** Fare in minor units: max(minimum, base + km × rate). Driver gets the fare less the platform % and the Social Fund %. */
export function tripFare(c: FareCategory, km: number, socialFundPct: number) {
  const fare = Math.round(Math.max(c.minFee, c.baseFee + Math.max(0, km) * c.perKm) * 100);
  const platform = Math.round((fare * c.platformPct) / 100);
  const fund = Math.round((fare * socialFundPct) / 100);
  return { fareNgwee: fare, platformFeeNgwee: platform, socialFundNgwee: fund, driverEarningsNgwee: fare - platform - fund };
}

/** Passenger categories available under the published tariff, cheapest first. */
export function passengerOptions(cfg: TripsConfig, tariffCats: FareCategory[], km: number, socialFundPct: number, seats = 1) {
  return cfg.categories
    .map((k) => ({ k, t: tariffCats.find((t) => t.id === k.id && t.active) }))
    .filter((x): x is { k: TripCategory; t: FareCategory } => !!x.t && x.k.seats >= seats)
    .map(({ k, t }) => ({ categoryId: t.id, label: t.label, seats: k.seats, ...tripFare(t, km, socialFundPct) }))
    .sort((a, b) => a.fareNgwee - b.fareNgwee);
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
