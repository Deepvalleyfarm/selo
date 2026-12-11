/**
 * Mobility Phase C/D: pure rules (unit-tested in test/mobility-modes.test.ts). No Firestore here.
 *
 * Booking modes (PRD §5.2): AUTO (platform picks the driver at the platform fare; the default) or OFFERS (drivers
 * offer a fare within limits around the platform fare and the passenger chooses). A passenger may propose a fare in
 * OFFERS mode (negotiation); negotiation is never required.
 * Also: book for someone else (§5.3), scheduled rides, passenger preferences (§12.3), multi-stop rides, corporate
 * bookings (§12.1) and carpooling (§6): route fit with a detour limit, seat holds, per-seat states.
 */
/** Metres between two points (haversine). Kept here so this file imports nothing (mobility/model uses it). */
function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6_371_000, toR = (d: number) => (d * Math.PI) / 180;
  const dLat = toR(b.lat - a.lat), dLng = toR(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export type BookingMode = "AUTO" | "OFFERS";
export const PREFERENCES = ["AC", "LUGGAGE", "CHILD_SEAT", "ACCESSIBLE", "PET_FRIENDLY", "QUIET"] as const;
export type Preference = (typeof PREFERENCES)[number];
export const PREFERENCE_LABEL: Record<Preference, string> = {
  AC: "Air conditioning", LUGGAGE: "Extra luggage space", CHILD_SEAT: "Child seat", ACCESSIBLE: "Wheelchair accessible", PET_FRIENDLY: "Pet friendly", QUIET: "Quiet ride",
};
/** Preferences the vehicle must have (a quiet ride is a request to the driver, not a vehicle feature). */
export const VEHICLE_FEATURES: Preference[] = ["AC", "LUGGAGE", "CHILD_SEAT", "ACCESSIBLE", "PET_FRIENDLY"];

export interface BookingRules {
  /** Driver offers / passenger choice per country (off unless switched on). */
  offers: Record<string, boolean>;
  /** Driver offers must be within these % of the platform fare. */
  offerMinPct: number; offerMaxPct: number;
  /** An offer stands this long (seconds). */
  offerTtlSec: number;
  /** Scheduled rides per country (off unless switched on). */
  scheduled: Record<string, boolean>;
  scheduleMinLeadMin: number; scheduleMaxDays: number;
  /** Minutes before the pickup time when drivers are offered a scheduled ride. */
  dispatchLeadMin: number;
  /** Book for someone else per country (on unless switched off). */
  bookForOther: Record<string, boolean>;
  /** Extra stops on the way (0 = none). */
  maxStops: number;
  /** Passenger preferences offered per country (only what drivers there can actually provide). */
  preferences: Record<string, Preference[]>;
  /** Business (corporate) ride bookings per country (off unless switched on). */
  corporate: Record<string, boolean>;
}
export interface CarpoolRules {
  /** A new passenger may add at most this detour to the driver's route (km), and at most this % of the base route. */
  maxDetourKm: number; maxDetourPct: number;
  /** Price per seat at most this % of the Ordinary solo fare for the whole journey. */
  maxSeatPct: number;
  /** A requested seat is held this long for the driver to accept (minutes). */
  holdMin: number;
  /** Search window: journeys departing within this many hours. */
  searchHours: number;
}
export const DEFAULT_BOOKING: BookingRules = {
  offers: {}, offerMinPct: 80, offerMaxPct: 150, offerTtlSec: 180, scheduled: {}, scheduleMinLeadMin: 30, scheduleMaxDays: 7, dispatchLeadMin: 15,
  bookForOther: {}, maxStops: 2, preferences: {}, corporate: {},
};
export const DEFAULT_CARPOOL: CarpoolRules = { maxDetourKm: 3, maxDetourPct: 25, maxSeatPct: 60, holdMin: 10, searchHours: 24 };

const num = (x: unknown, lo: number, hi: number, d: number) => { const n = Number(x); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const flags = (o: any) => Object.fromEntries(Object.entries(o ?? {}).filter(([cc, v]) => /^[A-Z]{2}$/.test(cc) && typeof v === "boolean")) as Record<string, boolean>;
export function mergeBooking(raw: any): BookingRules {
  const r = raw ?? {};
  const prefs: Record<string, Preference[]> = {};
  for (const [cc, list] of Object.entries(r.preferences ?? {})) if (/^[A-Z]{2}$/.test(cc) && Array.isArray(list))
    prefs[cc] = [...new Set((list as unknown[]).map(String).filter((p): p is Preference => (PREFERENCES as readonly string[]).includes(p)))];
  const offerMinPct = num(r.offerMinPct, 50, 100, DEFAULT_BOOKING.offerMinPct);
  return {
    offers: flags(r.offers), offerMinPct, offerMaxPct: num(r.offerMaxPct, 100, 300, DEFAULT_BOOKING.offerMaxPct), offerTtlSec: num(r.offerTtlSec, 30, 900, DEFAULT_BOOKING.offerTtlSec),
    scheduled: flags(r.scheduled), scheduleMinLeadMin: num(r.scheduleMinLeadMin, 15, 720, DEFAULT_BOOKING.scheduleMinLeadMin), scheduleMaxDays: num(r.scheduleMaxDays, 1, 30, DEFAULT_BOOKING.scheduleMaxDays),
    dispatchLeadMin: num(r.dispatchLeadMin, 5, 60, DEFAULT_BOOKING.dispatchLeadMin), bookForOther: flags(r.bookForOther), maxStops: Math.round(num(r.maxStops, 0, 4, DEFAULT_BOOKING.maxStops)),
    preferences: prefs, corporate: flags(r.corporate),
  };
}
export function mergeCarpool(raw: any): CarpoolRules {
  const r = raw ?? {};
  return { maxDetourKm: num(r.maxDetourKm, 0.5, 20, DEFAULT_CARPOOL.maxDetourKm), maxDetourPct: num(r.maxDetourPct, 5, 100, DEFAULT_CARPOOL.maxDetourPct),
    maxSeatPct: num(r.maxSeatPct, 10, 100, DEFAULT_CARPOOL.maxSeatPct), holdMin: num(r.holdMin, 2, 60, DEFAULT_CARPOOL.holdMin), searchHours: num(r.searchHours, 1, 168, DEFAULT_CARPOOL.searchHours) };
}
export const offersOn = (b: BookingRules, cc: string) => b.offers[cc] === true;
export const scheduledOn = (b: BookingRules, cc: string) => b.scheduled[cc] === true;
export const bookForOtherOn = (b: BookingRules, cc: string) => b.bookForOther[cc] !== false;
export const corporateOn = (b: BookingRules, cc: string) => b.corporate[cc] === true;
export const preferencesFor = (b: BookingRules, cc: string): Preference[] => b.preferences[cc] ?? [];

/* ------------------------------------------------------------------ fares */

/** Split a fare the same way as the price list: platform %, Social Fund %, the rest to the driver. */
export function splitFare(fareNgwee: number, platformPct: number, socialFundPct: number) {
  const fare = Math.round(fareNgwee);
  const platform = Math.round((fare * platformPct) / 100), fund = Math.round((fare * socialFundPct) / 100);
  return { fareNgwee: fare, platformFeeNgwee: platform, socialFundNgwee: fund, driverEarningsNgwee: fare - platform - fund };
}
/** Is this offered / proposed fare inside the limits around the platform fare? Returns the problem, or null. */
export function fareOfferProblem(b: BookingRules, platformFareNgwee: number, offerNgwee: unknown, currencyFmt: (n: number) => string = (n) => `${(n / 100).toFixed(2)}`): string | null {
  const n = Number(offerNgwee);
  if (!Number.isFinite(n) || n <= 0) return "Enter a fare.";
  const lo = Math.ceil((platformFareNgwee * b.offerMinPct) / 100), hi = Math.floor((platformFareNgwee * b.offerMaxPct) / 100);
  if (n < lo || n > hi) return `The fare must be between ${currencyFmt(lo)} and ${currencyFmt(hi)}.`;
  return null;
}

/* ------------------------------------------------------------------ scheduled rides */

/** Problem with a requested pickup time (null = fine). */
export function scheduleProblem(b: BookingRules, cc: string, atMs: unknown, nowMs: number): string | null {
  if (!scheduledOn(b, cc)) return "Scheduled rides aren't available here yet.";
  const t = Number(atMs);
  if (!Number.isFinite(t)) return "Choose the pickup time.";
  if (t < nowMs + b.scheduleMinLeadMin * 60_000) return `Schedule at least ${b.scheduleMinLeadMin} minutes ahead, or book now.`;
  if (t > nowMs + b.scheduleMaxDays * 86_400_000) return `You can schedule up to ${b.scheduleMaxDays} days ahead.`;
  return null;
}
/** When drivers start being offered a scheduled ride, and when the search gives up. */
export const scheduleWindow = (b: BookingRules, atMs: number, maxSearchMin: number) =>
  ({ dispatchAtMs: atMs - b.dispatchLeadMin * 60_000, searchUntilMs: atMs + maxSearchMin * 60_000, preAlertAtMs: atMs - (b.dispatchLeadMin + 30) * 60_000 });

/* ------------------------------------------------------------------ book for someone else */

export interface OtherPassenger { name: string; msisdn: string }
/** The traveller's name and number when booking for someone else (the number is normalised by the caller). */
export function otherPassengerProblem(v: any): string | null {
  const name = String(v?.name ?? "").trim();
  if (name.length < 2 || name.length > 60) return "Enter the passenger's name.";
  if (!String(v?.msisdn ?? "").replace(/\D/g, "")) return "Enter the passenger's phone number.";
  return null;
}
export const PAYERS = ["BOOKER", "PASSENGER"] as const;
export type Payer = (typeof PAYERS)[number];
export const cleanPayer = (v: unknown): Payer => (v === "PASSENGER" ? "PASSENGER" : "BOOKER");

/* ------------------------------------------------------------------ preferences */

export function cleanPreferences(v: unknown, allowed: Preference[]): { prefs: Preference[]; problem: string | null } {
  const list = Array.isArray(v) ? [...new Set(v.map(String))] : [];
  const bad = list.find((p) => !allowed.includes(p as Preference));
  if (bad) return { prefs: [], problem: (PREFERENCES as readonly string[]).includes(bad) ? `${PREFERENCE_LABEL[bad as Preference]} isn't offered here.` : "Unknown preference." };
  return { prefs: list as Preference[], problem: null };
}
/** Does the driver's vehicle have every feature the passenger asked for? */
export function featuresMissing(prefs: Preference[] | null | undefined, features: unknown): Preference[] {
  const have = new Set(Array.isArray(features) ? features.map(String) : []);
  return (prefs ?? []).filter((p) => VEHICLE_FEATURES.includes(p) && !have.has(p));
}
export const cleanFeatures = (v: unknown): Preference[] => (Array.isArray(v) ? [...new Set(v.map(String))].filter((p): p is Preference => VEHICLE_FEATURES.includes(p as Preference)) : []);

/* ------------------------------------------------------------------ dispatch */

/**
 * Bonus added to a driver's dispatch score from the reliability score (new drivers start at 80 = no bonus): reliable
 * drivers rank a little higher, unreliable ones a little lower, nobody is excluded for being new.
 */
export const reliabilityBonus = (score: number) => Math.max(-6, Math.min(6, (Number(score) - 80) / 3));

/* ------------------------------------------------------------------ corporate */

export interface OrgMobility { enabled: boolean; perTripLimitNgwee: number; monthlyLimitNgwee: number; requireReference: boolean }
export function cleanOrgMobility(v: any): OrgMobility {
  const n = (x: unknown) => Math.max(0, Math.round(Number(x) || 0));
  return { enabled: v?.enabled === true, perTripLimitNgwee: n(v?.perTripLimitNgwee), monthlyLimitNgwee: n(v?.monthlyLimitNgwee), requireReference: v?.requireReference === true };
}
/** Can this booker charge another ride of this fare to the organisation this month? Limits of 0 mean no limit. */
export function orgSpendProblem(o: OrgMobility, fareNgwee: number, spentThisMonthNgwee: number, reference: string): string | null {
  if (!o.enabled) return "Business rides aren't switched on for this organisation.";
  if (o.requireReference && reference.trim().length < 2) return "Enter the booking reference (cost centre or job number).";
  if (o.perTripLimitNgwee > 0 && fareNgwee > o.perTripLimitNgwee) return "This ride is over your organisation's limit per trip.";
  if (o.monthlyLimitNgwee > 0 && spentThisMonthNgwee + fareNgwee > o.monthlyLimitNgwee) return "This ride would take you over your monthly business-ride limit.";
  return null;
}
export const monthKey = (ms: number) => new Date(ms).toISOString().slice(0, 7).replace("-", "");

/* ------------------------------------------------------------------ carpooling */

type LL = { lat: number; lng: number };
const km = (a: LL, b: LL) => metres(a, b) / 1000;
/** Position of p along the line a→b (0 at a, 1 at b), for ordering stops on the driver's route. */
export function along(a: LL, b: LL, p: LL): number {
  const kx = Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  const bx = (b.lng - a.lng) * kx, by = b.lat - a.lat, px = (p.lng - a.lng) * kx, py = p.lat - a.lat;
  const L = bx * bx + by * by;
  return L === 0 ? 0 : (px * bx + py * by) / L;
}
/** Length (km, straight lines) of the route origin → stops in route order → destination. */
export function routeKm(origin: LL, dest: LL, stops: LL[]): number {
  const pts = [origin, ...[...stops].sort((x, y) => along(origin, dest, x) - along(origin, dest, y)), dest];
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += km(pts[i - 1], pts[i]);
  return s;
}
/**
 * Does a new passenger (pickup → drop-off) fit the driver's journey? The pickup must come before the drop-off along the
 * route, both must lie along it (not behind the start or past the end by much), and the extra distance must stay within
 * the detour limit (the lower of km and % of the route). Existing passengers' stops are kept in the route.
 */
export function carpoolFit(j: { origin: LL; destination: LL; stops?: LL[] }, pickup: LL, dropoff: LL, r: CarpoolRules) {
  const tP = along(j.origin, j.destination, pickup), tD = along(j.origin, j.destination, dropoff);
  if (!(tD > tP)) return { ok: false as const, reason: "Going the other way." };
  if (tP < -0.1 || tD > 1.1) return { ok: false as const, reason: "Outside the driver's route." };
  const base = routeKm(j.origin, j.destination, j.stops ?? []);
  const withNew = routeKm(j.origin, j.destination, [...(j.stops ?? []), pickup, dropoff]);
  const detourKm = Math.max(0, withNew - base);
  const limit = Math.max(0.5, Math.min(r.maxDetourKm, (km(j.origin, j.destination) * r.maxDetourPct) / 100));
  if (detourKm > limit) return { ok: false as const, reason: "Too far off the driver's route.", detourKm };
  return { ok: true as const, detourKm: Math.round(detourKm * 10) / 10 };
}
/** Highest price per seat a driver may set: a share of the Ordinary solo fare for the whole journey. */
export const maxSeatPrice = (soloFareNgwee: number, r: CarpoolRules) => Math.floor((soloFareNgwee * r.maxSeatPct) / 100 / 100) * 100;
/** Seats a car can offer (driver excluded). */
export const CARPOOL_MAX_SEATS: Record<string, number> = { Car: 4, SUV: 6 };

export const SEAT_STATES = ["REQUESTED", "ACCEPTED", "ARRIVED", "AWAITING_PAYMENT", "PAID", "BOARDED", "DROP_PENDING", "COMPLETED",
  "REJECTED", "EXPIRED", "CANCELLED", "NO_SHOW"] as const;
export type SeatState = (typeof SEAT_STATES)[number];
const SEAT_MOVES: Record<SeatState, SeatState[]> = {
  REQUESTED: ["ACCEPTED", "REJECTED", "EXPIRED", "CANCELLED"],
  ACCEPTED: ["ARRIVED", "CANCELLED"],
  ARRIVED: ["AWAITING_PAYMENT", "NO_SHOW", "CANCELLED"],
  // No payment in time → released with no charge (CANCELLED); paid → PAID (escrow held for this seat only).
  AWAITING_PAYMENT: ["PAID", "CANCELLED"],
  // Paid, not boarded: only boarding, or a cancel with a full refund.
  PAID: ["BOARDED", "CANCELLED"],
  BOARDED: ["COMPLETED", "DROP_PENDING"],
  DROP_PENDING: ["COMPLETED"],
  COMPLETED: [], REJECTED: [], EXPIRED: [], CANCELLED: [], NO_SHOW: [],
};
export const canMoveSeat = (from: SeatState, to: SeatState) => !!SEAT_MOVES[from]?.includes(to);
/** Seat states that still take up a seat in the car. */
export const SEAT_HOLDING: SeatState[] = ["REQUESTED", "ACCEPTED", "ARRIVED", "AWAITING_PAYMENT", "PAID", "BOARDED", "DROP_PENDING"];
/** States in which the passenger may cancel (a held payment is refunded in full). */
export const SEAT_CANCELLABLE: SeatState[] = ["REQUESTED", "ACCEPTED", "ARRIVED", "AWAITING_PAYMENT", "PAID"];
export const SEAT_FINAL: SeatState[] = ["COMPLETED", "REJECTED", "EXPIRED", "CANCELLED", "NO_SHOW"];
export const JOURNEY_STATES = ["OPEN", "DEPARTED", "COMPLETED", "CANCELLED"] as const;
export type JourneyState = (typeof JOURNEY_STATES)[number];
