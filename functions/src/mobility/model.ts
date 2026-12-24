/**
 * Mobility rules (pure; unit-tested in test/mobility.test.ts). Extends the existing rider, trip and parcel engines:
 *
 *  - Operator types: what kind of service a rider provides (cyclist, motorcycle, car, van, truck), derived from the
 *    vehicle they register. Each type has its own document requirements (cyclists are never asked for a licence).
 *  - Service approvals: passenger rides, parcels, cargo and carpooling are approved independently. Approving one never
 *    approves another. Riders approved before this existed keep the services they had (legacy fallback, no migration).
 *  - Vehicle permissions: which vehicles may carry passengers in each country (default Car and SUV only) and the load
 *    and size each vehicle takes for parcels (a truck never gets a 1 kg parcel).
 *  - Driver reliability: cancellations, fake arrivals and no-shows feed warnings and temporary dispatch restrictions.
 *    Safety-related cancellations are recorded but never penalised.
 *
 * Every rule here is enforced on the server at quote, dispatch, accept and each state change.
 */

/* ------------------------------------------------------------------ operator types */

import { DEFAULT_BOOKING, DEFAULT_CARPOOL, mergeBooking, mergeCarpool, type BookingRules, type CarpoolRules } from "../trips/modes";
import { DEFAULT_REACH, mergeReach, type PickupReach } from "./reach";
export { chargedApproachKm, inReach, type PickupReach } from "./reach";
export const OPERATOR_TYPES = ["CYCLIST", "MOTORCYCLE", "CAR", "VAN", "TRUCK"] as const;
export type OperatorType = (typeof OPERATOR_TYPES)[number];
export const OPERATOR_LABEL: Record<OperatorType, string> = {
  CYCLIST: "Cyclist / Bicycle delivery", MOTORCYCLE: "Motorcycle delivery", CAR: "Car driver", VAN: "Van delivery", TRUCK: "Truck / Cargo operator",
};
/** Rider vehicles (tariffs.ts RIDER_VEHICLES) of each operator type. */
export const OPERATOR_VEHICLES: Record<OperatorType, string[]> = {
  CYCLIST: ["Bicycle", "On foot"], MOTORCYCLE: ["Motorbike"], CAR: ["Car", "SUV"], VAN: ["Van", "Pickup"], TRUCK: ["Small truck", "Medium truck", "Heavy truck"],
};
export function operatorTypeOf(vehicle: string | null | undefined): OperatorType | null {
  const v = String(vehicle ?? "");
  return (OPERATOR_TYPES.find((t) => OPERATOR_VEHICLES[t].includes(v)) as OperatorType | undefined) ?? null;
}

/* ------------------------------------------------------------------ services and approvals */

export const SERVICES = ["passenger", "parcels", "cargo", "carpool"] as const;
export type Service = (typeof SERVICES)[number];
export const SERVICE_LABEL: Record<Service, string> = { passenger: "Passenger rides", parcels: "Parcel deliveries", cargo: "Cargo", carpool: "Carpooling" };
export const APPROVAL_STATES = ["NOT_REQUESTED", "PENDING", "APPROVED", "REJECTED", "SUSPENDED"] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];
export interface Approval { status: ApprovalState; reason?: string | null; atMs?: number | null; by?: string | null }

/** Services an operator type may ever request (country rules then narrow passenger and car parcels). */
export const TYPE_SERVICES: Record<OperatorType, Service[]> = {
  CYCLIST: ["parcels"], MOTORCYCLE: ["parcels", "passenger"], CAR: ["passenger", "carpool", "parcels"], VAN: ["parcels", "cargo", "passenger"], TRUCK: ["cargo", "passenger"],
};
/** What each type is approved for by default when asked (passenger for motorcycles, vans and trucks needs the country to authorise it). */
export const DEFAULT_REQUESTED: Record<OperatorType, Service[]> = {
  CYCLIST: ["parcels"], MOTORCYCLE: ["parcels"], CAR: ["passenger", "parcels"], VAN: ["parcels", "cargo"], TRUCK: ["cargo"],
};

type RiderLike = {
  role?: string; accountStatus?: string; kycStatus?: string; vehicle?: string | null; countryCode?: string | null;
  services?: { passenger?: boolean; parcels?: boolean; cargo?: boolean; carpool?: boolean } | null;
  serviceApprovals?: Partial<Record<Service, Approval>> | null;
  operator?: { licenceClass?: string | null; licenceExpiryMs?: number | null; insuranceExpiryMs?: number | null; roadworthyExpiryMs?: number | null } | null;
  reliability?: { restrictedUntilMs?: number | null } | null;
};

/** The vehicle-implied services a rider had before per-service approvals (trips/model servicesFor, repeated to keep this module pure). */
function legacyServices(r: RiderLike): Record<Service, boolean> {
  const v = String(r.vehicle ?? "");
  const cargoV = ["Pickup", "Van", "Small truck", "Medium truck", "Heavy truck"].includes(v);
  const s = r.services ?? null;
  const can = { passenger: ["Car", "SUV", "Van"].includes(v), parcels: !cargoV || v === "Van" || v === "Pickup", cargo: cargoV };
  // No services saved (riders from before onboarding asked): they kept every delivery job their vehicle could do.
  if (!s) return { passenger: false, parcels: can.parcels, cargo: can.cargo, carpool: false };
  return { passenger: s.passenger === true && can.passenger, parcels: s.parcels !== false && can.parcels, cargo: s.cargo === true && can.cargo, carpool: false };
}

/**
 * Approval of one service. With no serviceApprovals on the account (riders verified before per-service approvals), an
 * ID-verified rider keeps exactly the services they had; anyone else is pending for what they asked and not requested
 * for the rest.
 */
export function approvalOf(r: RiderLike | undefined, s: Service): Approval {
  const a = r?.serviceApprovals?.[s];
  if (a && (APPROVAL_STATES as readonly string[]).includes(a.status)) return a;
  if (!r || r.serviceApprovals) return { status: "NOT_REQUESTED" };
  const had = legacyServices(r)[s];
  if (!had) return { status: "NOT_REQUESTED" };
  return { status: r.kycStatus === "VERIFIED" ? "APPROVED" : "PENDING" };
}

/** Initial approvals when a rider asks for services (at sign-up or later): requested → PENDING, the rest untouched. */
export function requestServices(type: OperatorType, wanted: Service[], cur: Partial<Record<Service, Approval>> = {}, nowMs = 0): Partial<Record<Service, Approval>> {
  const out: Partial<Record<Service, Approval>> = { ...cur };
  for (const s of wanted) {
    if (!TYPE_SERVICES[type].includes(s)) continue;
    const st = cur[s]?.status;
    if (st === "APPROVED" || st === "SUSPENDED" || st === "PENDING") continue; // a suspension is lifted by staff, not by asking again
    out[s] = { status: "PENDING", reason: null, atMs: nowMs, by: "rider" };
  }
  return out;
}

/** After a vehicle change: anything that depends on the vehicle goes back to review (or is dropped if the new type can't offer it). */
export function afterVehicleChange(type: OperatorType, cur: Partial<Record<Service, Approval>>, nowMs = 0): Partial<Record<Service, Approval>> {
  const out: Partial<Record<Service, Approval>> = {};
  for (const s of SERVICES) {
    const a = cur[s];
    if (!a || a.status === "NOT_REQUESTED") continue;
    if (!TYPE_SERVICES[type].includes(s)) { out[s] = { status: "NOT_REQUESTED", reason: "Your new vehicle can't offer this service.", atMs: nowMs, by: "system" }; continue; }
    out[s] = a.status === "SUSPENDED" || a.status === "REJECTED" ? a : { status: "PENDING", reason: "Vehicle changed: re-verification needed.", atMs: nowMs, by: "system" };
  }
  return out;
}

/* ------------------------------------------------------------------ document requirements */

export const DOCS = ["licence", "vehicleRegistration", "vehiclePhotos", "insurance", "roadworthiness", "commercialPermit"] as const;
export type DocKey = (typeof DOCS)[number];
export const DOC_LABEL: Record<DocKey, string> = {
  licence: "Driver's licence", vehicleRegistration: "Vehicle registration (blue book)", vehiclePhotos: "Vehicle photos", insurance: "Insurance certificate",
  roadworthiness: "Roadworthiness / fitness certificate", commercialPermit: "Commercial vehicle permit",
};
/** KYC document keys (Android RegistrationWizard / KycUpload) that satisfy each requirement. */
export const DOC_FILES: Record<DocKey, string[]> = {
  licence: ["licenceFront"], vehicleRegistration: ["blueBook"], vehiclePhotos: ["vehicle"], insurance: ["insurance"], roadworthiness: ["roadworthy"], commercialPermit: ["commercialPermit"],
};
export type Requirement = "required" | "optional" | "none";
export type Requirements = Record<DocKey, Requirement>;
/**
 * Generic defaults per operator type (PRD §4.2). Country rules override these; "per law" items default to required for
 * motor vehicles that carry passengers and optional otherwise, and staff confirm them against the local law.
 */
export const DEFAULT_REQUIREMENTS: Record<OperatorType, Requirements> = {
  CYCLIST: { licence: "none", vehicleRegistration: "none", vehiclePhotos: "optional", insurance: "optional", roadworthiness: "none", commercialPermit: "none" },
  MOTORCYCLE: { licence: "required", vehicleRegistration: "required", vehiclePhotos: "required", insurance: "optional", roadworthiness: "optional", commercialPermit: "none" },
  CAR: { licence: "required", vehicleRegistration: "required", vehiclePhotos: "required", insurance: "required", roadworthiness: "optional", commercialPermit: "none" },
  VAN: { licence: "required", vehicleRegistration: "required", vehiclePhotos: "required", insurance: "required", roadworthiness: "optional", commercialPermit: "none" },
  TRUCK: { licence: "required", vehicleRegistration: "required", vehiclePhotos: "required", insurance: "required", roadworthiness: "required", commercialPermit: "optional" },
};
/** Licence classes that authorise each vehicle (generic defaults; a country sets its own). */
export const DEFAULT_LICENCE_CLASSES: Record<string, string[]> = {
  Motorbike: ["A", "A1"], Car: ["B"], SUV: ["B"], Pickup: ["B", "C1"], Van: ["B", "C1"], "Small truck": ["C1", "C"], "Medium truck": ["C"], "Heavy truck": ["C", "CE"],
};
export const requirementsFor = (type: OperatorType, cfg: MobilityConfig, cc: string): Requirements =>
  ({ ...DEFAULT_REQUIREMENTS[type], ...(cfg.requirements[cc]?.[type] ?? {}) });

/* ------------------------------------------------------------------ vehicle limits (parcels and cargo) */

export interface VehicleLimit { minKg: number; maxKg: number; maxLengthCm: number; maxWidthCm: number; maxHeightCm: number }
/**
 * Defaults by vehicle. A van or pickup starts at 5 kg, so documents and small parcels go to cyclists, motorcycles and
 * cars; trucks start at 100 kg, 500 kg and 1 t. Staff tune these in the Mobility Control Centre.
 */
export const DEFAULT_VEHICLE_LIMITS: Record<string, VehicleLimit> = {
  "On foot": { minKg: 0, maxKg: 5, maxLengthCm: 45, maxWidthCm: 35, maxHeightCm: 30 },
  Bicycle: { minKg: 0, maxKg: 5, maxLengthCm: 50, maxWidthCm: 40, maxHeightCm: 40 },
  Motorbike: { minKg: 0, maxKg: 15, maxLengthCm: 60, maxWidthCm: 50, maxHeightCm: 50 },
  Car: { minKg: 0, maxKg: 30, maxLengthCm: 100, maxWidthCm: 80, maxHeightCm: 60 },
  SUV: { minKg: 0, maxKg: 30, maxLengthCm: 120, maxWidthCm: 100, maxHeightCm: 80 },
  Pickup: { minKg: 5, maxKg: 1000, maxLengthCm: 180, maxWidthCm: 150, maxHeightCm: 150 },
  Van: { minKg: 5, maxKg: 1000, maxLengthCm: 300, maxWidthCm: 170, maxHeightCm: 170 },
  "Small truck": { minKg: 100, maxKg: 3000, maxLengthCm: 420, maxWidthCm: 200, maxHeightCm: 200 },
  "Medium truck": { minKg: 500, maxKg: 8000, maxLengthCm: 650, maxWidthCm: 240, maxHeightCm: 250 },
  "Heavy truck": { minKg: 1000, maxKg: 8000, maxLengthCm: 1200, maxWidthCm: 250, maxHeightCm: 270 },
};
/** Weight bands (parcel-rules.ts) as [lowest, highest] kg. */
export const BAND_RANGE: Record<string, [number, number]> = {
  "Under 1 kg": [0, 1], "1–2 kg": [1, 2], "2–3 kg": [2, 3], "3–4 kg": [3, 4], "4–5 kg": [4, 5], "5–10 kg": [5, 10], "10–15 kg": [10, 15], "15–20 kg": [15, 20],
  "20–30 kg": [20, 30], "30–100 kg": [30, 100], "100–500 kg": [100, 500], "500 kg–1 t": [500, 1000], "1–3 t": [1000, 3000], "3–8 t": [3000, 8000],
};
export interface Dims { lengthCm?: number | null; widthCm?: number | null; heightCm?: number | null }

/**
 * Van and truck body types. A booking asks for one: OPEN (normal) goods go on any body; CONTAINER (closed box) needs a
 * container or refrigerated body; REFRIGERATED needs a refrigerated body.
 */
export const BODY_TYPES = ["OPEN", "CONTAINER", "REFRIGERATED"] as const;
export type BodyType = (typeof BODY_TYPES)[number];
export const BODY_LABEL: Record<BodyType, string> = { OPEN: "Normal (open / flatbed)", CONTAINER: "Container (closed box)", REFRIGERATED: "Refrigerated" };
export function cleanBodyType(v: unknown): BodyType | null {
  const x = String(v ?? "").trim().toUpperCase();
  if (x === "NORMAL" || x === "OPEN" || x === "FLATBED") return "OPEN";
  return (BODY_TYPES as readonly string[]).includes(x) ? (x as BodyType) : null;
}
export const bodyServes = (have: BodyType | null | undefined, need: BodyType | null | undefined) =>
  !need || need === "OPEN" || (need === "CONTAINER" ? have === "CONTAINER" || have === "REFRIGERATED" : have === "REFRIGERATED");
/** Tonnage the vehicle declared (operator details), in kg; null if not recorded. */
export const capacityKgOf = (r: { operator?: any; operatorPending?: any } | undefined): number | null => {
  const k = Number(r?.operator?.capacityKg ?? r?.operatorPending?.capacityKg);
  return Number.isFinite(k) && k > 0 ? k : null;
};
/** Clean optional parcel dimensions (cm, 1–2,000). Missing or invalid values are null. */
export function cleanDims(v: any): Dims | null {
  const n = (x: unknown) => { const k = Math.round(Number(x)); return Number.isFinite(k) && k >= 1 && k <= 2000 ? k : null; };
  const d = { lengthCm: n(v?.lengthCm), widthCm: n(v?.widthCm), heightCm: n(v?.heightCm) };
  return d.lengthCm || d.widthCm || d.heightCm ? d : null;
}
/** Can this vehicle take this parcel? The band must sit inside [minKg, maxKg]; given dimensions must fit (sorted, so orientation doesn't matter). */
export function loadProblem(cfg: MobilityConfig, vehicle: string | null | undefined, band: string | null | undefined, dims?: Dims | null): string | null {
  const v = String(vehicle ?? "") || "Motorbike";
  const lim = cfg.vehicleLimits[v];
  if (!lim) return null; // unknown vehicle: the tariff and weight checks still apply
  const r = BAND_RANGE[String(band ?? "")];
  if (r) {
    if (r[1] > lim.maxKg) return `Too heavy for a ${v.toLowerCase()} (up to ${lim.maxKg} kg).`;
    if (r[0] < lim.minKg) return `${v} jobs start at ${lim.minKg} kg. Smaller parcels go to smaller vehicles.`;
  }
  if (dims) {
    const p = [dims.lengthCm ?? 0, dims.widthCm ?? 0, dims.heightCm ?? 0].sort((a, b) => b - a);
    const m = [lim.maxLengthCm, lim.maxWidthCm, lim.maxHeightCm].sort((a, b) => b - a);
    if (p[0] > m[0] || p[1] > m[1] || p[2] > m[2]) return `Too big for a ${v.toLowerCase()} (up to ${m.join(" × ")} cm).`;
  }
  return null;
}

/* ------------------------------------------------------------------ reliability */

export interface ReliabilityConfig {
  windowDays: number;           // events older than this don't count
  warnCancels: number;          // avoidable cancellations in the window before a warning
  restrictCancels: number;      // … before a temporary dispatch restriction
  restrictHours: number;
  reviewCancels: number;        // … before the account goes to review (staff)
  fakeArrivalLimit: number;     // "arrived" taps far from the pickup before a restriction
}
export const DEFAULT_RELIABILITY: ReliabilityConfig = { windowDays: 7, warnCancels: 2, restrictCancels: 4, restrictHours: 12, reviewCancels: 7, fakeArrivalLimit: 3 };
export const CANCEL_REASONS = ["SAFETY", "VEHICLE_BREAKDOWN", "EMERGENCY", "PASSENGER_NO_SHOW", "WRONG_PICKUP", "TOO_FAR", "PERSONAL", "OTHER"] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];
/** Reasons that never count against the driver (recorded, and staff see them). */
export const EXEMPT_REASONS: CancelReason[] = ["SAFETY", "VEHICLE_BREAKDOWN", "EMERGENCY", "PASSENGER_NO_SHOW"];
export type ReliabilityEvent = { kind: "ACCEPT" | "COMPLETE" | "CANCEL" | "FAKE_ARRIVAL"; atMs: number; reason?: CancelReason | null; afterPayment?: boolean };
export interface Reliability { events: ReliabilityEvent[]; restrictedUntilMs: number | null; reviewAt: number | null; warnedAtMs: number | null }

export const cleanReason = (v: unknown): CancelReason => ((CANCEL_REASONS as readonly string[]).includes(String(v)) ? String(v) as CancelReason : "OTHER");
/** Add an event, drop old ones, and work out warnings, restrictions and review. */
export function addReliability(cur: Partial<Reliability> | null | undefined, e: ReliabilityEvent, c: ReliabilityConfig, nowMs: number) {
  const from = nowMs - c.windowDays * 86_400_000;
  const events = [...(cur?.events ?? []).filter((x) => x.atMs >= from), e].slice(-100);
  const avoidable = events.filter((x) => x.kind === "CANCEL" && !EXEMPT_REASONS.includes(x.reason ?? "OTHER")).length;
  const fake = events.filter((x) => x.kind === "FAKE_ARRIVAL").length;
  let restrictedUntilMs = cur?.restrictedUntilMs ?? null;
  let warn = false, restrict = false, review = false;
  if (e.kind === "CANCEL" && !EXEMPT_REASONS.includes(e.reason ?? "OTHER")) {
    if (avoidable >= c.reviewCancels) review = true;
    if (avoidable >= c.restrictCancels) restrict = true;
    else if (avoidable >= c.warnCancels) warn = true;
  }
  if (e.kind === "FAKE_ARRIVAL" && fake >= c.fakeArrivalLimit) restrict = true;
  if (restrict) restrictedUntilMs = Math.max(restrictedUntilMs ?? 0, nowMs + c.restrictHours * 3_600_000);
  return { next: { events, restrictedUntilMs, reviewAt: review ? nowMs : cur?.reviewAt ?? null, warnedAtMs: warn ? nowMs : cur?.warnedAtMs ?? null } as Reliability,
    warn, restrict, review, avoidable, fake };
}
/** 0–100 score for dispatch ordering: completions help, avoidable cancellations and fake arrivals hurt. New drivers start at 80, so they still get work. */
export function reliabilityScore(r: Partial<Reliability> | null | undefined): number {
  const ev = r?.events ?? [];
  const done = ev.filter((x) => x.kind === "COMPLETE").length, acc = ev.filter((x) => x.kind === "ACCEPT").length;
  const bad = ev.filter((x) => x.kind === "CANCEL" && !EXEMPT_REASONS.includes(x.reason ?? "OTHER")).length + 2 * ev.filter((x) => x.kind === "FAKE_ARRIVAL").length;
  if (!acc) return 80;
  return Math.max(0, Math.min(100, Math.round(80 + Math.min(20, done * 2) - bad * 12)));
}

/* ------------------------------------------------------------------ config */

export interface MobilityConfig {
  /** Vehicles allowed to carry passengers per country (ISO → vehicles). Missing country → DEFAULT_PASSENGER_VEHICLES. */
  passengerVehicles: Record<string, string[]>;
  /** May cars (Car, SUV) take parcels in this country? Default yes. */
  carParcels: Record<string, boolean>;
  /** Carpooling per country (off by default; needs passenger rides on too). */
  carpool: Record<string, boolean>;
  vehicleLimits: Record<string, VehicleLimit>;
  requirements: Record<string, Partial<Record<OperatorType, Partial<Requirements>>>>;
  licenceClasses: Record<string, Record<string, string[]>>;
  reliability: ReliabilityConfig;
  /** Minutes the passenger has to pay once the PIN is verified before the booking is released (no charge). */
  paymentTimeoutMin: number;
  /** Phase C/D booking options: offers, scheduled rides, book for others, stops, preferences, business rides. */
  booking: BookingRules;
  /** Carpool matching and pricing rules (carpooling itself is switched on per country in `carpool`). */
  carpoolRules: CarpoolRules;
  /** Rides and parcels: only drivers/riders within maxKm of the pickup, and the approach (up to chargeMaxKm) is in the price. */
  pickupReach: PickupReach;
}
export const DEFAULT_PASSENGER_VEHICLES = ["Car", "SUV"];
/** Vehicles that can ever be authorised to carry passengers (bicycles and on-foot couriers never). */
/** Motorbikes and bicycles never carry passengers (parcels only). */
export const AUTHORISABLE_PASSENGER_VEHICLES = ["Car", "SUV", "Van", "Pickup", "Small truck", "Medium truck", "Heavy truck"];
export const DEFAULT_MOBILITY: MobilityConfig = {
  passengerVehicles: {}, carParcels: {}, carpool: {}, vehicleLimits: DEFAULT_VEHICLE_LIMITS, requirements: {}, licenceClasses: {},
  reliability: DEFAULT_RELIABILITY, paymentTimeoutMin: 10, booking: DEFAULT_BOOKING, carpoolRules: DEFAULT_CARPOOL, pickupReach: DEFAULT_REACH,
};

const num = (x: unknown, lo: number, hi: number, d: number) => { const n = Number(x); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
export function mergeMobility(raw: any): MobilityConfig {
  const r = raw ?? {};
  const pv: Record<string, string[]> = {};
  for (const [cc, list] of Object.entries(r.passengerVehicles ?? {})) if (/^[A-Z]{2}$/.test(cc) && Array.isArray(list))
    pv[cc] = [...new Set((list as unknown[]).map(String).filter((v) => AUTHORISABLE_PASSENGER_VEHICLES.includes(v)))];
  const flags = (o: any) => Object.fromEntries(Object.entries(o ?? {}).filter(([cc, v]) => /^[A-Z]{2}$/.test(cc) && typeof v === "boolean")) as Record<string, boolean>;
  const vehicleLimits: Record<string, VehicleLimit> = {};
  for (const [v, d] of Object.entries(DEFAULT_VEHICLE_LIMITS)) {
    const x = r.vehicleLimits?.[v] ?? {};
    const maxKg = num(x.maxKg, 1, 40000, d.maxKg);
    vehicleLimits[v] = { minKg: num(x.minKg, 0, maxKg, d.minKg), maxKg, maxLengthCm: num(x.maxLengthCm, 10, 2000, d.maxLengthCm),
      maxWidthCm: num(x.maxWidthCm, 10, 2000, d.maxWidthCm), maxHeightCm: num(x.maxHeightCm, 10, 2000, d.maxHeightCm) };
  }
  const requirements: MobilityConfig["requirements"] = {};
  for (const [cc, byType] of Object.entries(r.requirements ?? {})) {
    if (!/^[A-Z]{2}$/.test(cc)) continue;
    requirements[cc] = {};
    for (const t of OPERATOR_TYPES) {
      const o = (byType as any)?.[t];
      if (!o) continue;
      const clean: Partial<Requirements> = {};
      for (const k of DOCS) if (["required", "optional", "none"].includes(o[k])) clean[k] = o[k];
      // Cyclists are never asked for a licence (PRD §4.2), whatever a country rule says.
      if (t === "CYCLIST") clean.licence = "none";
      requirements[cc][t] = clean;
    }
  }
  const licenceClasses: MobilityConfig["licenceClasses"] = {};
  for (const [cc, byV] of Object.entries(r.licenceClasses ?? {})) if (/^[A-Z]{2}$/.test(cc)) licenceClasses[cc] = Object.fromEntries(Object.entries(byV as any)
    .filter(([v, l]) => v in DEFAULT_LICENCE_CLASSES && Array.isArray(l)).map(([v, l]) => [v, (l as unknown[]).map((x) => String(x).toUpperCase().slice(0, 6)).filter(Boolean)]));
  const rel = r.reliability ?? {};
  return {
    passengerVehicles: pv, carParcels: flags(r.carParcels), carpool: flags(r.carpool), vehicleLimits, requirements, licenceClasses,
    reliability: { windowDays: num(rel.windowDays, 1, 90, DEFAULT_RELIABILITY.windowDays), warnCancels: num(rel.warnCancels, 1, 50, DEFAULT_RELIABILITY.warnCancels),
      restrictCancels: num(rel.restrictCancels, 1, 50, DEFAULT_RELIABILITY.restrictCancels), restrictHours: num(rel.restrictHours, 1, 720, DEFAULT_RELIABILITY.restrictHours),
      reviewCancels: num(rel.reviewCancels, 1, 100, DEFAULT_RELIABILITY.reviewCancels), fakeArrivalLimit: num(rel.fakeArrivalLimit, 1, 20, DEFAULT_RELIABILITY.fakeArrivalLimit) },
    paymentTimeoutMin: num(r.paymentTimeoutMin, 3, 30, DEFAULT_MOBILITY.paymentTimeoutMin),
    booking: mergeBooking(r.booking), carpoolRules: mergeCarpool(r.carpoolRules), pickupReach: mergeReach(r.pickupReach),
  };
}
export const passengerVehiclesFor = (c: MobilityConfig, cc: string) =>
  (c.passengerVehicles[cc] ?? DEFAULT_PASSENGER_VEHICLES).filter((v) => AUTHORISABLE_PASSENGER_VEHICLES.includes(v));
export const licenceClassesFor = (c: MobilityConfig, cc: string, vehicle: string) => c.licenceClasses[cc]?.[vehicle] ?? DEFAULT_LICENCE_CLASSES[vehicle] ?? [];

/* ------------------------------------------------------------------ eligibility */

/** Why this rider can't do this service right now (null = they can). Checked on every dispatch, accept and start. */
export function serviceProblem(r: RiderLike | undefined, s: Service, c: MobilityConfig, nowMs: number): string | null {
  if (!r || r.accountStatus !== "ACTIVE") return "Your account isn't active.";
  if (r.kycStatus !== "VERIFIED") return "Your ID isn't verified yet.";
  const type = operatorTypeOf(r.vehicle);
  if (!type) return "Add your vehicle first.";
  const cc = String(r.countryCode ?? "ZM");
  if (!TYPE_SERVICES[type].includes(s)) return `${OPERATOR_LABEL[type]}s don't offer ${SERVICE_LABEL[s].toLowerCase()}.`;
  if ((s === "passenger" || s === "carpool") && !passengerVehiclesFor(c, cc).includes(String(r.vehicle)))
    return `${r.vehicle} drivers can't carry passengers here.`;
  if (s === "carpool" && c.carpool[cc] !== true) return "Carpooling isn't available here.";
  if (s === "parcels" && type === "CAR" && c.carParcels[cc] === false) return "Cars don't take parcels here.";
  const a = approvalOf(r, s);
  if (a.status === "SUSPENDED") return `${SERVICE_LABEL[s]} is suspended on your account${a.reason ? `: ${a.reason}` : "."}`;
  if (a.status !== "APPROVED") return a.status === "PENDING" ? `${SERVICE_LABEL[s]} is waiting for approval.` : `You're not approved for ${SERVICE_LABEL[s].toLowerCase()}.`;
  if ((r.reliability?.restrictedUntilMs ?? 0) > nowMs) return "New requests are paused for a while after repeated cancellations.";
  // Motor vehicles: licence, insurance and roadworthiness must not have expired (where recorded or required).
  if (type !== "CYCLIST") {
    const o = r.operator ?? {};
    if (o.licenceExpiryMs && o.licenceExpiryMs < nowMs) return "Your driver's licence has expired. Upload the new one.";
    if (o.insuranceExpiryMs && o.insuranceExpiryMs < nowMs) return "Your vehicle insurance has expired. Upload the new certificate.";
    if (o.roadworthyExpiryMs && o.roadworthyExpiryMs < nowMs) return "Your roadworthiness certificate has expired.";
  }
  return null;
}

/**
 * What staff must see before approving a service: licence class and expiry for the vehicle, required documents on file.
 * `files` are the KYC document keys uploaded (users/{uid}/private/kyc.documents).
 */
export function approvalProblems(r: RiderLike & { operator?: any }, s: Service, files: string[], c: MobilityConfig, nowMs: number): string[] {
  const p: string[] = [];
  const type = operatorTypeOf(r.vehicle);
  if (!type) return ["The rider hasn't registered a vehicle."];
  const cc = String(r.countryCode ?? "ZM");
  if (!TYPE_SERVICES[type].includes(s)) return [`${OPERATOR_LABEL[type]}s can't offer ${SERVICE_LABEL[s].toLowerCase()}.`];
  if ((s === "passenger" || s === "carpool") && !passengerVehiclesFor(c, cc).includes(String(r.vehicle))) p.push(`${r.vehicle} isn't authorised to carry passengers in ${cc}.`);
  if (r.kycStatus !== "VERIFIED") p.push("Verify the rider's ID first.");
  const req = requirementsFor(type, c, cc);
  for (const k of DOCS) {
    // A licence, the vehicle registration and insurance are always required to carry passengers.
    const need = req[k] === "required" || ((s === "passenger" || s === "carpool") && (k === "insurance" || k === "licence" || k === "vehicleRegistration"));
    if (need && !DOC_FILES[k].some((f) => files.includes(f))) p.push(`${DOC_LABEL[k]} is missing.`);
  }
  const o = r.operator ?? {};
  if (req.licence !== "none" || s === "passenger" || s === "carpool") {
    const classes = licenceClassesFor(c, cc, String(r.vehicle));
    if (!o.licenceClass) p.push("Licence class isn't recorded.");
    else if (classes.length && !classes.includes(String(o.licenceClass).toUpperCase())) p.push(`Licence class ${o.licenceClass} doesn't cover a ${r.vehicle} (needs ${classes.join(" or ")}).`);
    if (!o.licenceExpiryMs) p.push("Licence expiry date isn't recorded.");
    else if (o.licenceExpiryMs < nowMs) p.push("The licence has expired.");
  }
  if (o.insuranceExpiryMs && o.insuranceExpiryMs < nowMs) p.push("The insurance has expired.");
  if (o.roadworthyExpiryMs && o.roadworthyExpiryMs < nowMs) p.push("The roadworthiness certificate has expired.");
  return p;
}

/** Days until the earliest recorded document expiry (for reminders); null when nothing is recorded. */
export function nextExpiry(o: { licenceExpiryMs?: number | null; insuranceExpiryMs?: number | null; roadworthyExpiryMs?: number | null } | null | undefined, nowMs: number) {
  const list = ([["licence", o?.licenceExpiryMs], ["insurance", o?.insuranceExpiryMs], ["roadworthiness", o?.roadworthyExpiryMs]] as const)
    .filter(([, t]) => !!t).map(([k, t]) => ({ doc: k, days: Math.floor(((t as number) - nowMs) / 86_400_000) })).sort((a, b) => a.days - b.days);
  return list[0] ?? null;
}

/** Operator details a rider may set (licence and vehicle documents). Dates are ISO yyyy-mm-dd or epoch ms. */
export function cleanOperator(v: any, nowMs: number) {
  const date = (x: unknown) => {
    if (x === null || x === undefined || x === "") return null;
    // Day-first dates as printed on Zambian documents (26/03/2029) as well as YYYY-MM-DD; never month-first.
    const dm = typeof x === "string" ? /^\s*(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})\s*$/.exec(x) : null;
    const t = typeof x === "number" ? x : dm ? Date.UTC(Number(dm[3]), Number(dm[2]) - 1, Number(dm[1])) : Date.parse(String(x));
    if (dm && (Number(dm[2]) > 12 || Number(dm[1]) > 31)) return NaN;
    return Number.isFinite(t) && t > nowMs - 50 * 365 * 86_400_000 && t < nowMs + 30 * 365 * 86_400_000 ? t : NaN;
  };
  const out = {
    licenceNumber: v?.licenceNumber ? String(v.licenceNumber).trim().toUpperCase().replace(/[^A-Z0-9/ -]/g, "").slice(0, 30) || null : null,
    licenceClass: v?.licenceClass ? String(v.licenceClass).trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || null : null,
    licenceExpiryMs: date(v?.licenceExpiry ?? v?.licenceExpiryMs), insuranceExpiryMs: date(v?.insuranceExpiry ?? v?.insuranceExpiryMs),
    roadworthyExpiryMs: date(v?.roadworthyExpiry ?? v?.roadworthyExpiryMs),
    // Tonnage (vans and trucks): tonnes or kg; stored in kg.
    capacityKg: Number.isFinite(Number(v?.capacityTonnes)) && Number(v.capacityTonnes) > 0 ? Math.min(40000, Math.round(Number(v.capacityTonnes) * 1000))
      : Number.isFinite(Number(v?.capacityKg)) && Number(v.capacityKg) > 0 ? Math.min(40000, Math.round(Number(v.capacityKg))) : null,
    bodyType: cleanBodyType(v?.bodyType),
    seats: Number.isFinite(Number(v?.seats)) && Number(v.seats) >= 1 ? Math.min(14, Math.round(Number(v.seats))) : null,
  };
  const bad = (["licenceExpiryMs", "insuranceExpiryMs", "roadworthyExpiryMs"] as const).find((k) => Number.isNaN(out[k]));
  const label = { licenceExpiryMs: "licence expiry date", insuranceExpiryMs: "insurance expiry date", roadworthyExpiryMs: "roadworthiness expiry date" } as const;
  return { out, problem: bad ? `Check the ${label[bad]}: enter it as day/month/year (for example 26/03/2029), within the next 30 years.` : null };
}

/** The current approval of every service (legacy accounts materialised), e.g. before writing a change. */
export function approvalsOf(r: RiderLike | undefined): Partial<Record<Service, Approval>> {
  const out: Partial<Record<Service, Approval>> = {};
  for (const s of SERVICES) { const a = approvalOf(r, s); if (a.status !== "NOT_REQUESTED") out[s] = a; }
  return out;
}

/**
 * May this rider take this parcel or cargo job? Load (weight band within the vehicle's min/max, dimensions), the
 * service (parcels or cargo) approved for the rider (accounts from before per-service approvals keep the jobs they
 * had), car parcels on in the country, no reliability restriction and no expired licence / insurance.
 */
export function parcelJobProblem(r: RiderLike | undefined, job: { weightBand?: string | null; dims?: Dims | null; cargo: boolean; bodyType?: string | null }, c: MobilityConfig, nowMs: number): string | null {
  if (!r) return "Your account isn't active.";
  const vehicle = String(r.vehicle ?? "") || "Motorbike"; // riders with no recorded vehicle were two-wheelers
  const load = loadProblem(c, vehicle, job.weightBand, job.dims);
  if (load) return load;
  if (job.cargo) {
    // Tonnage: the van/truck's declared load capacity must take the heaviest weight in the booked band (e.g. 3 t for "1–3 t").
    const cap = capacityKgOf(r as any), band = BAND_RANGE[String(job.weightBand ?? "")];
    if (cap != null && band && cap < band[1]) return `This load is ${job.weightBand}; your vehicle takes up to ${cap >= 1000 ? `${cap / 1000} t` : `${cap} kg`}.`;
    // Body type: container and refrigerated loads need the right body.
    const need = cleanBodyType(job.bodyType), have = cleanBodyType((r as any).operator?.bodyType ?? (r as any).operatorPending?.bodyType) ?? "OPEN";
    if (!bodyServes(have, need)) return `This load needs a ${BODY_LABEL[need!].toLowerCase()} vehicle; yours is ${BODY_LABEL[have].toLowerCase()}.`;
  }
  const s: Service = job.cargo ? "cargo" : "parcels";
  const type = operatorTypeOf(vehicle) ?? "MOTORCYCLE";
  const cc = String(r.countryCode ?? "ZM");
  // A truck's band check already keeps small parcels away; a 30 kg+ parcel on a van or truck is a cargo job.
  if (!TYPE_SERVICES[type].includes(s)) return `${OPERATOR_LABEL[type]}s don't take ${job.cargo ? "cargo" : "parcel"} jobs.`;
  if (s === "parcels" && type === "CAR" && c.carParcels[cc] === false) return "Cars don't take parcels here.";
  if (r.services && r.services[s] === false) return job.cargo ? "This is a cargo job. Turn on Cargo in Services you offer to take it." : "Turn on Parcels in Services you offer to take parcel jobs.";
  if (r.serviceApprovals) {
    const a = approvalOf(r, s);
    if (a.status === "SUSPENDED") return `${SERVICE_LABEL[s]} is suspended on your account${a.reason ? `: ${a.reason}` : "."}`;
    if (a.status !== "APPROVED") return a.status === "PENDING" ? `${SERVICE_LABEL[s]} is waiting for approval.`
      : job.cargo ? "This is a cargo job. Ask for Cargo in Services you offer to take it." : "Ask for Parcels in Services you offer to take parcel jobs.";
  } else if (!legacyServices({ ...r, vehicle })[s]) return job.cargo ? "This is a cargo job. Turn on Cargo in Services you offer to take it." : "Turn on Parcels in Services you offer to take parcel jobs.";
  if ((r.reliability?.restrictedUntilMs ?? 0) > nowMs) return "New requests are paused for a while after repeated cancellations.";
  if (type !== "CYCLIST") {
    const o = r.operator ?? {};
    if (o.licenceExpiryMs && o.licenceExpiryMs < nowMs) return "Your driver's licence has expired. Upload the new one.";
    if (o.insuranceExpiryMs && o.insuranceExpiryMs < nowMs) return "Your vehicle insurance has expired. Upload the new certificate.";
  }
  return null;
}

/** Can any vehicle of a tariff category take this band? (Senders aren't offered a truck for a 1 kg parcel.) */
export const categoryTakes = (c: MobilityConfig, vehicles: string[], band: string | null | undefined, dims?: Dims | null) =>
  !vehicles.length || vehicles.some((v) => !loadProblem(c, v, band, dims));
