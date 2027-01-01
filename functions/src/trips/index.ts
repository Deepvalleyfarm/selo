/**
 * Passenger trips on the platform's existing engines (see trips/model.ts), with Passenger Guardian on top.
 *
 * Passenger: trip_quote → trip_request (mobile money into escrow) → SEARCHING → driver accepts → driver arrives →
 *            passenger gives the 4-digit boarding PIN → IN_PROGRESS → driver ends at the destination → fare released.
 * Guardian:  driver ID to check (QR or code), boarding PIN, a live trip link to share (and, if chosen, texted to the
 *            passenger's verified contacts at the start), SOS tied to the trip, and a check-in when the trip runs late.
 *
 * Off by default (config/trips.enabled + a per-country switch), and it needs a published vehicle tariff to price trips.
 */
import { smsName } from "../smsala/text";
import { ensureRiderPhoto } from "../riderPhoto";
import { randomBytes, randomInt } from "node:crypto";
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { HttpsError, onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { LIPILA_API_KEY, MAPS_API_KEY, SMS_API_KEY, SMS_SECRETS, TRACKING_BASE_URL, db, loadConfig } from "../config";
import { operatorLabel, collectionFailureReason } from "../domain";
import { disburse } from "../escrow";
import { routeDistance } from "../geo";
import { writeLedger } from "../ledger";
import { lipila } from "../lipila";
import { offerInWaves } from "../dispatch";
import { cityOf } from "../parcel-rules";
import { formatMoney } from "../country/commerce";
import { audit, notify, requireAdmin, requireUser, str } from "../util";
import {
  ACTIVE_TRIP, BOARDING_PIN_ATTEMPTS, CANCELLABLE, PAID_STATES, WITHDRAWABLE, authorisedRides, canMoveTrip, countriesWithRidesOn, driverProblem, endOutcome, mergeTrips, metres,
  defaultTariffFor, effectiveRides, moneyHeld, overdueAfterMin, passengerOptions, payAtOf, payProblem, tripsProblems, tripFare, vehiclePct, vehicleRide, RIDE_TIERS, RIDE_TIER_VEHICLES, RIDE_VEHICLE_HINT, type RideTier,
  type RideType, type TripState, type TripsConfig,
  PASSENGER_TIERS,
} from "./model";
import { chargedApproachKm, inReach } from "../mobility/reach";
import { loadMobility, recordReliability } from "../mobility";
import { cleanReason, EXEMPT_REASONS, passengerVehiclesFor, reliabilityScore } from "../mobility/model";
import * as Md from "./modes";

import { rideAccess } from "./areas";
export { ride_availability, ride_demand, admin_ride_demand, admin_ride_areas } from "./areas";

export const TRIPS_REF = "config/trips";
const tref = (id: string) => db.doc(`trips/${id}`);
const isLL = (v: any) => !!v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng)) && Math.abs(Number(v.lat)) <= 90 && Math.abs(Number(v.lng)) <= 180;
const base = () => { try { return TRACKING_BASE_URL.value().replace(/\/t\/?$/, ""); } catch { return "https://selonachipa.com"; } };
const shortId = () => `TRP-${randomBytes(4).readUInt32BE(0).toString(36).toUpperCase().padStart(7, "0").slice(0, 7)}`;
const PAY = { secrets: [...SMS_SECRETS, SMS_API_KEY, LIPILA_API_KEY, MAPS_API_KEY] };

let cache: { at: number; c: TripsConfig } | null = null;
export async function loadTrips(force = false) {
  if (!force && cache && Date.now() - cache.at < 30_000) return cache.c;
  const c = mergeTrips((await db.doc(TRIPS_REF).get()).data() as any);
  cache = { at: Date.now(), c };
  return c;
}
export const _clearTripsCache = () => { cache = null; };

/** Ride prices and money settings of a country: its ride types (config/trips), Social Fund % and currency. */
async function ridesFor(c: TripsConfig, cc: string): Promise<{ cats: RideType[]; socialFundPct: number; currency: string; fromTariff: boolean }> {
  const cfg = await loadConfig();
  const eff = effectiveRides(c, cc, await defaultTariffFor(cfg as Record<string, any>));
  let currency = "ZMW";
  if (cc !== "ZM") currency = (await (await import("../country/local")).localContext(cc))?.currency ?? currency;
  return { cats: eff.rides, socialFundPct: Number((cfg as any).socialFundPct ?? 5), currency, fromTariff: eff.fromTariff };
}

/**
 * Move a trip along its state machine. `t` is the trip as read in this transaction: its payment flow (payAt) decides
 * the allowed moves (pay at boarding: no start without a confirmed payment; legacy trips: paid at booking).
 */
function move(tx: Transaction, id: string, t: { status: TripState; payAt?: string | null }, to: TripState, extra: Record<string, unknown> = {}, event?: string, by = "system") {
  const from = t.status;
  if (!canMoveTrip(from, to, payAtOf(t))) throw new HttpsError("failed-precondition", `This trip can't go from ${from} to ${to}.`);
  tx.update(tref(id), { status: to, [`timeline.${to}`]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...extra });
  tx.set(db.collection(`trips/${id}/timeline`).doc(), { event: event ?? to, from, to, by, at: FieldValue.serverTimestamp() });
}

/**
 * The passenger may book: Book a Ride is on where they registered (country / province / city / zone switches, see
 * trips/areas.ts) and at the pickup. Anywhere else the app shows the unavailable state with "Tell us you want rides here".
 */
async function passengerCtx(uid: string, pickup?: unknown) {
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(u.countryCode ?? "ZM");
  const c = await loadTrips();
  const at = isLL(pickup) ? { lat: Number((pickup as any).lat), lng: Number((pickup as any).lng) } : null;
  const a = await rideAccess(c, u, at);
  if (!a.visible) throw new HttpsError("failed-precondition", `Book a Ride isn't available where you registered (${a.home.label}) yet.`, { reason: "RIDES_OFF_HOME", areaKey: a.home.key });
  if (!a.hereOn) throw new HttpsError("failed-precondition", `Book a Ride isn't available in ${a.here?.label ?? "this area"} yet, so you can't book a ride here. You can tell us you want it.`,
    { reason: "RIDES_OFF_HERE", areaKey: a.here?.key ?? null });
  return { u, cc, c };
}

interface Place { label: string; lat: number; lng: number; cityId: string | null; cityName: string | null }
export async function place(v: any, field: string, cc: string): Promise<Place> {
  if (!isLL(v)) throw new HttpsError("invalid-argument", `Choose the ${field} on the map or from the suggestions.`);
  const at = { lat: Number(v.lat), lng: Number(v.lng) };
  let city: { id: string; name: string } | null = null;
  if (cc === "ZM") { const c = cityOf(at); city = c ? { id: c.id, name: c.name } : null; }
  else { const hit = await (await import("../country/local")).serviceCityAt(at, cc); city = hit ? { id: hit.city.id, name: hit.city.name } : null; }
  if (!city) throw new HttpsError("failed-precondition", `That ${field} is outside the cities we serve.`);
  return { label: String(v.label ?? v.address ?? "").slice(0, 120) || `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`, ...at, cityId: city.id, cityName: city.name };
}

async function quoteFor(cc: string, c: TripsConfig, pickup: Place, dropoff: Place, seats: number, stops: Place[] = [], passengerUid: string | null = null) {
  if (pickup.cityId !== dropoff.cityId) throw new HttpsError("failed-precondition", `Trips are within one city for now. Choose a destination in ${pickup.cityName}.`);
  if (stops.some((x) => x.cityId !== pickup.cityId)) throw new HttpsError("failed-precondition", `Stops must be in ${pickup.cityName} too.`);
  const t = await ridesFor(c, cc);
  // Only ride types with a vehicle authorised to carry passengers in this country (Car and SUV unless a Super Admin adds more).
  const mob = await loadMobility();
  const vehicles = passengerVehiclesFor(mob, cc);
  const reach = mob.pickupReach;
  t.cats = authorisedRides(t.cats, vehicles);
  if (!t.cats.some((x) => x.active)) throw new HttpsError("failed-precondition", "Ride prices haven't been set yet.");
  // Multi-stop: the fare is for the whole route, pickup → each stop in order → destination.
  const pts = [pickup, ...stops, dropoff];
  const r = { distanceKm: 0, durationMin: 0, approximate: false };
  for (let i = 1; i < pts.length; i++) {
    const leg = await routeDistance(pts[i - 1], pts[i]);
    r.distanceKm += leg.distanceKm; r.durationMin += leg.durationMin + (i < pts.length - 1 ? 3 : 0); r.approximate = r.approximate || leg.approximate;
  }
  // The passenger chooses the car type too: one option per car type switched on for passengers in the country (back office,
  // Mobility Control Centre), e.g. "Car · Ordinary", "SUV · Ordinary", "Van · Comfort". The id is "<tier>.<vehicle>";
  // the price is the ride type's price × the car type's % (Rides settings), and only drivers with that vehicle are offered the trip.
  // Motorbikes never carry passengers.
  const skeleton = passengerOptions(t.cats, r.distanceKm, t.socialFundPct, seats).flatMap((o) => {
    const cat = t.cats.find((x) => x.id === o.categoryId)!;
    return RIDE_TIER_VEHICLES[o.categoryId as RideTier].filter((v) => vehicles.includes(v))
      .sort((a, b) => vehicles.indexOf(a) - vehicles.indexOf(b))
      .map((v) => ({ o, cat, v, pct: vehiclePct(c, cc, v), categoryId: `${o.categoryId}.${v}`, tier: o.categoryId }));
  });
  // Pickup reach: the nearest free driver's distance to the pickup (up to the cap) is part of the fare. With nobody placed
  // nearby yet the cap is used, and the fare comes down when the actual driver accepts (never above this price).
  const near = passengerUid && pickup.cityId && skeleton.length
    ? await freeDriversNear(pickup.cityId, passengerUid, cc, skeleton.map((x) => ({ categoryId: x.categoryId, tier: x.tier, vehicle: x.v })), { lat: pickup.lat, lng: pickup.lng }).catch(() => null)
    : null;
  const options = skeleton.map(({ o, cat, v, pct, categoryId, tier }) => {
    const nearestKm = near?.nearestKm[categoryId] ?? null;
    const pickupKm = chargedApproachKm(nearestKm, reach);
    return { ...o, ...tripFare(vehicleRide(cat, pct), r.distanceKm + pickupKm, t.socialFundPct), categoryId, tier, vehicle: v,
      vehicleHint: RIDE_VEHICLE_HINT[v] ?? "", pricePct: pct, label: `${v} · ${o.label}`, pickupKm, nearestDriverKm: nearestKm, inReach: inReach(nearestKm, reach) };
  }).sort((a, b) => RIDE_TIERS.indexOf(a.tier as RideTier) - RIDE_TIERS.indexOf(b.tier as RideTier) || a.fareNgwee - b.fareNgwee);
  if (!options.length) throw new HttpsError("failed-precondition", `No vehicle offers ${seats} seat${seats === 1 ? "" : "s"} yet.`);
  return { distanceKm: Math.round(r.distanceKm * 10) / 10, etaMin: Math.ceil(r.durationMin) + 3, approximate: r.approximate, options, currency: t.currency, cats: t.cats, socialFundPct: t.socialFundPct,
    near, reach };
}

/** Stops on the way (multi-stop rides), at most the country's limit. */
async function stopsOf(v: unknown, cc: string, b: Md.BookingRules): Promise<Place[]> {
  const list = Array.isArray(v) ? v : [];
  if (list.length > b.maxStops) throw new HttpsError("invalid-argument", b.maxStops ? `Add at most ${b.maxStops} stop${b.maxStops === 1 ? "" : "s"}.` : "Stops aren't available here.");
  const out: Place[] = [];
  for (const x of list) out.push(await place(x, "stop", cc));
  return out;
}

/** Business accounts this person may book rides on: active corporate memberships that can book, where the account has business rides on. */
async function rideAccounts(uid: string) {
  const { lgCan } = await import("../logistics/model");
  const ms = (await db.collection("orgMembers").where("uid", "==", uid).where("status", "==", "active").limit(20).get()).docs.map((d) => d.data())
    .filter((m) => m.kind === "corporate" && lgCan(m as any, "shipments.book"));
  const orgs = ms.length ? await db.getAll(...ms.map((m) => db.doc(`orgs/${m.orgId}`))) : [];
  return orgs.filter((o) => o.exists && o.get("status") === "active" && o.get("kind") === "corporate" && Md.cleanOrgMobility(o.get("mobility")).enabled)
    .map((o) => ({ orgId: o.id, name: String(o.get("tradingName") ?? o.get("legalName") ?? ""), requireReference: Md.cleanOrgMobility(o.get("mobility")).requireReference }));
}

/** What the booking screen may offer in this country (only options that are switched on). */
function bookingOptions(mob: Awaited<ReturnType<typeof loadMobility>>, cc: string) {
  const b = mob.booking;
  return { offers: Md.offersOn(b, cc), offerMinPct: b.offerMinPct, offerMaxPct: b.offerMaxPct, scheduled: Md.scheduledOn(b, cc), scheduleMinLeadMin: b.scheduleMinLeadMin,
    scheduleMaxDays: b.scheduleMaxDays, bookForOther: Md.bookForOtherOn(b, cc), maxStops: b.maxStops, corporate: Md.corporateOn(b, cc), carpool: mob.carpool[cc] === true,
    preferences: Md.preferencesFor(b, cc).map((id) => ({ id, label: Md.PREFERENCE_LABEL[id] })) };
}

/** A text to the person travelling when someone else booked for them (they may not have the app). Never throws. */
async function smsTraveller(t: any, id: string, text: string, event: string, sensitive = false) {
  if (!t.bookedFor?.msisdn) return;
  try { const { sendSms } = await import("../sms"); await sendSms(t.bookedFor.msisdn, text, { eventType: event, referenceId: id, sensitive }); }
  catch (e) { logger.warn("trip traveller sms", id, String(e)); }
}

/** Business rides: the booker's organisation, its ride rules, and this month's spend. */
async function orgCtx(req: any, orgId: unknown, cc: string, mob: Awaited<ReturnType<typeof loadMobility>>) {
  if (!Md.corporateOn(mob.booking, cc)) throw new HttpsError("failed-precondition", "Business rides aren't available here yet.");
  const { requireLogistics } = await import("../logistics/orgs");
  const { orgId: oid, org } = await requireLogistics(req, orgId, "shipments.book");
  if (org.kind !== "corporate") throw new HttpsError("failed-precondition", "Business rides are for corporate accounts.");
  const rules = Md.cleanOrgMobility(org.mobility);
  const spent = Number((await db.doc(`orgRideSpend/${oid}_${Md.monthKey(Date.now())}`).get()).get("spentNgwee") ?? 0);
  return { orgId: oid, orgName: String(org.tradingName ?? org.legalName ?? org.name ?? ""), rules, spent };
}

/* ------------------------------------------------------------------ passenger */

export const trip_quote = onCall({ secrets: [...SMS_SECRETS, MAPS_API_KEY] }, async (req) => {
  const { uid } = requireUser(req);
  const { cc, c } = await passengerCtx(uid, req.data?.pickup);
  const seats = Math.min(14, Math.max(1, Math.round(Number(req.data?.seats) || 1)));
  const mob = await loadMobility();
  const pick = await place(req.data?.pickup, "pickup", cc);
  const q = await quoteFor(cc, c, pick, await place(req.data?.dropoff, "destination", cc), seats, await stopsOf(req.data?.stops, cc, mob.booking), uid);
  const booking = { ...bookingOptions(mob, cc), accounts: Md.corporateOn(mob.booking, cc) ? await rideAccounts(uid) : [] };
  // How many free drivers could take each option right now (within reach of the pickup), so nobody books blind.
  const near = q.near;
  const free = near ? (q.reach.on ? near.inReach : near.count) : null;
  const none = free !== null && q.options.every((o) => !free[o.categoryId]);
  const drop = await place(req.data?.dropoff, "destination", cc);
  const stopPts = await stopsOf(req.data?.stops, cc, mob.booking);
  const path = await previewPath([pick, ...stopPts, drop].map((p) => ({ lat: p.lat, lng: p.lng })));
  return { distanceKm: q.distanceKm, etaMin: q.etaMin, approximate: q.approximate, currency: q.currency, booking,
    driversAvailable: free === null ? null : Object.values(free).reduce((a, b) => Math.max(a, b), 0),
    noDriversNote: none ? NO_DRIVERS_NOW : null,
    path: path.map((p) => ({ lat: Math.round(p.lat * 1e5) / 1e5, lng: Math.round(p.lng * 1e5) / 1e5 })), nearbyDrivers: near?.drivers.map(({ options: _o, ...d }) => d) ?? [],
    options: q.options.map((o) => ({ categoryId: o.categoryId, tier: o.tier, vehicle: o.vehicle, label: o.label, seats: o.seats, fareNgwee: o.fareNgwee, vehicleHint: o.vehicleHint, pricePct: o.pricePct,
      // The current app shows the hint under each option: say when nobody with that vehicle is free nearby.
      hint: free !== null && !free[o.categoryId] ? [o.hint, q.reach.on ? `No drivers within ${q.reach.maxKm} km right now` : "No drivers free nearby right now"].filter(Boolean).join(" · ") : o.hint,
      driversAvailable: free === null ? null : free[o.categoryId] ?? 0,
      // Minutes for the nearest free driver with this vehicle to reach the pickup (null when none is placed nearby).
      pickupEtaMin: near?.etaMin[o.categoryId] ?? null,
      platformFeeNgwee: o.platformFeeNgwee, driverEarningsNgwee: o.driverEarningsNgwee,
      // The fare covers the trip plus the driver's way to the pickup (at most the cap): shown on the booking screen.
      tripKm: q.distanceKm, pickupKm: o.pickupKm, nearestDriverKm: o.nearestDriverKm })),
    pickupReach: q.reach };
});

/**
 * Book a ride. Nothing is charged now: the passenger pays once the driver has arrived and the boarding PIN is
 * checked (trip_pay), and the driver can't start before the payment is confirmed. A wallet given here is only
 * remembered as the suggested number for that payment.
 */
export const trip_request = onCall(PAY, async (req) => {
  const { uid, role } = requireUser(req);
  const d = req.data ?? {};
  const { u, cc, c } = await passengerCtx(uid, d.pickup);
  const mob = await loadMobility();
  const b = mob.booking;
  const now = Date.now();
  const local = await import("../country/local");
  const wallet = d.walletMsisdn ? await local.msisdnIn(d.walletMsisdn, cc) : null;
  if (d.walletMsisdn && !wallet) throw new HttpsError("invalid-argument", "That isn't a mobile money number we can use.");
  // Book for someone else (PRD §5.3): the traveller's name and number; they get the trip details, the PIN and the link by SMS.
  let bookedFor: Md.OtherPassenger | null = null;
  if (d.forOther) {
    if (!Md.bookForOtherOn(b, cc)) throw new HttpsError("failed-precondition", "Booking for someone else isn't available here.");
    const p = Md.otherPassengerProblem(d.forOther);
    if (p) throw new HttpsError("invalid-argument", p);
    const msisdn = await local.msisdnIn(d.forOther.msisdn, cc);
    if (!msisdn) throw new HttpsError("invalid-argument", "Enter the passenger's phone number.");
    bookedFor = { name: String(d.forOther.name).trim().slice(0, 60), msisdn };
  }
  const payer: Md.Payer = bookedFor ? Md.cleanPayer(d.payer) : "BOOKER";
  // One ride of your own at a time; rides for other people (families, businesses) up to five at once.
  const active = await db.collection("trips").where("passengerUid", "==", uid).where("status", "in", [...ACTIVE_TRIP, "SCHEDULED"]).limit(10).get();
  if (!bookedFor && active.docs.some((x) => !x.get("bookedFor") && x.get("status") !== "SCHEDULED")) throw new HttpsError("failed-precondition", "You already have a trip in progress.");
  if (active.size >= 5) throw new HttpsError("resource-exhausted", "You have 5 rides booked. Wait for one to finish or cancel one.");
  if (bookedFor && active.docs.some((x) => x.get("bookedFor.msisdn") === bookedFor!.msisdn && ACTIVE_TRIP.includes(x.get("status")))) throw new HttpsError("failed-precondition", "That passenger already has a ride booked.");
  // Scheduled ride: drivers are offered it shortly before the pickup time.
  const scheduledForMs = d.scheduledForMs != null ? Number(d.scheduledForMs) : null;
  if (scheduledForMs != null) { const p = Md.scheduleProblem(b, cc, scheduledForMs, now); if (p) throw new HttpsError("invalid-argument", p); }
  const mode: Md.BookingMode = d.mode === "OFFERS" ? "OFFERS" : "AUTO";
  if (mode === "OFFERS" && !Md.offersOn(b, cc)) throw new HttpsError("failed-precondition", "Driver offers aren't available here. Book at the standard fare.");
  if (mode === "OFFERS" && scheduledForMs != null) throw new HttpsError("invalid-argument", "Driver offers are for rides now. Scheduled rides use the standard fare.");
  const pr = Md.cleanPreferences(d.preferences, Md.preferencesFor(b, cc));
  if (pr.problem) throw new HttpsError("invalid-argument", pr.problem);
  const seats = Math.min(14, Math.max(1, Math.round(Number(d.seats) || 1)));
  const pickup = await place(d.pickup, "pickup", cc), dropoff = await place(d.dropoff, "destination", cc);
  const stops = await stopsOf(d.stops, cc, b);
  const q = await quoteFor(cc, c, pickup, dropoff, seats, stops, uid);
  // "<tier>.<vehicle>" picks that vehicle; a bare ride type (older app builds) means any vehicle allowed for it.
  const exact = q.options.find((o) => o.categoryId === d.categoryId) ?? null;
  const opt = exact ?? q.options.find((o) => o.tier === d.categoryId) ?? null;
  if (!opt) throw new HttpsError("invalid-argument", "Choose one of the vehicle options.");
  const tierVehicles = q.options.filter((o) => o.tier === opt.tier).map((o) => o.vehicle);
  // The passenger never pays more than the price they saw (prices may have been republished, or the nearest driver moved
  // further away, since the quote). A lower price is kept.
  if (Number.isFinite(Number(d.expectedFareNgwee)) && opt.fareNgwee > Number(d.expectedFareNgwee))
    throw new HttpsError("aborted", `The fare is now ${formatMoney(opt.fareNgwee, q.currency)}. Check it and confirm again.`);
  // The car type's rates (ride type × its %): the platform share and the fare split follow the price the passenger saw.
  const cat = vehicleRide(q.cats.find((x) => x.id === opt.tier)!, exact ? vehiclePct(c, cc, opt.vehicle) : 100);
  // Negotiation (offers mode only): the passenger may propose a fare within the limits; drivers offer theirs.
  let proposedFareNgwee: number | null = null;
  if (mode === "OFFERS" && d.proposedFareNgwee != null) {
    const p = Md.fareOfferProblem(b, opt.fareNgwee, d.proposedFareNgwee, (n) => formatMoney(n, q.currency));
    if (p) throw new HttpsError("invalid-argument", p);
    proposedFareNgwee = Math.round(Number(d.proposedFareNgwee));
  }
  const fees = proposedFareNgwee ? Md.splitFare(proposedFareNgwee, cat.platformPct, q.socialFundPct) : { fareNgwee: opt.fareNgwee, platformFeeNgwee: opt.platformFeeNgwee, socialFundNgwee: opt.socialFundNgwee, driverEarningsNgwee: opt.driverEarningsNgwee };
  // Business ride: an authorised booker of a corporate account, within the account's limits, with its reference.
  const businessRef = String(d.businessRef ?? "").trim().slice(0, 60);
  const org = d.orgId ? await orgCtx(req, d.orgId, cc, mob) : null;
  if (org) { const p = Md.orgSpendProblem(org.rules, Math.round(fees.fareNgwee * (mode === "OFFERS" ? b.offerMaxPct / 100 : 1)), org.spent, businessRef); if (p) throw new HttpsError("failed-precondition", p); }
  const id = shortId();
  const boardingPin = String(randomInt(0, 10_000)).padStart(4, "0");
  const win = scheduledForMs != null ? Md.scheduleWindow(b, scheduledForMs, c.maxSearchMin) : null;
  const status: TripState = win ? "SCHEDULED" : "SEARCHING";
  await db.runTransaction(async (tx) => {
    tx.create(tref(id), {
      passengerUid: uid, passengerRole: role, passengerName: bookedFor?.name ?? u.fullName ?? "", passengerMsisdn: bookedFor?.msisdn ?? u.msisdn ?? null,
      bookedFor, bookerName: u.fullName ?? "", bookerMsisdn: u.msisdn ?? null, payer, countryCode: cc, currency: q.currency,
      cityId: pickup.cityId, cityName: pickup.cityName, pickup, dropoff, stops, seats, distanceKm: q.distanceKm, etaMin: q.etaMin, distanceApproximate: q.approximate,
      categoryId: cat.id, vehicleLabel: exact ? opt.label : cat.label, categoryVehicles: exact ? [opt.vehicle] : tierVehicles, vehicleType: exact ? opt.vehicle : null, preferences: pr.prefs,
      fees: { ...fees, tariff: { categoryId: cat.id, label: cat.label, baseFee: cat.baseFee, perKm: cat.perKm, minFee: cat.minFee, platformPct: cat.platformPct,
        vehicle: exact ? opt.vehicle : null, vehiclePricePct: exact ? opt.pricePct : 100 } },
      platformFareNgwee: opt.fareNgwee, socialFundPct: q.socialFundPct, mode, proposedFareNgwee,
      // Pickup reach: the fare covers tripDistanceKm + approachKmCharged; it is reworked (down, never up) for the driver who accepts.
      tripDistanceKm: q.distanceKm, approachKmCharged: opt.pickupKm, pickupReach: q.reach,
      orgId: org?.orgId ?? null, orgName: org?.orgName ?? null, businessRef: org ? businessRef : null,
      scheduledForMs: scheduledForMs ?? null, dispatchAtMs: win?.dispatchAtMs ?? null, preAlertAtMs: win?.preAlertAtMs ?? null,
      searchUntilMs: win ? win.searchUntilMs : now + c.maxSearchMin * 60_000,
      status, payAt: "BOARDING", paymentStatus: "NOT_DUE", escrowStatus: null, walletMsisdn: wallet ?? (payer === "PASSENGER" ? bookedFor?.msisdn ?? null : null), payAttempts: 0, payRef: null,
      riderUid: null, riderName: null, plate: null, notifiedRiders: [], declinedBy: [], searchingSinceMs: win ? null : now,
      shareToken: randomBytes(16).toString("base64url"), shareWithContacts: d.shareWithContacts === true, note: String(d.note ?? "").slice(0, 200),
      timeline: { [status]: FieldValue.serverTimestamp() }, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    // The boarding PIN is the passenger's only (rules: never readable by the driver).
    tx.set(db.doc(`trips/${id}/private/boarding`), { passengerUid: uid, pin: boardingPin, attempts: 0 });
    tx.set(db.collection(`trips/${id}/timeline`).doc(), { event: win ? "SCHEDULED" : "REQUESTED", by: uid, at: FieldValue.serverTimestamp() });
  });
  const when = win ? new Date(scheduledForMs!).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
  const price = mode === "OFFERS" ? "the fare you accept" : formatMoney(fees.fareNgwee, q.currency);
  await notify(uid, win ? "Ride scheduled" : mode === "OFFERS" ? "Waiting for driver offers" : "Finding your driver",
    `${win ? `Pickup ${when}. ` : ""}Nothing is charged now. ${payer === "PASSENGER" ? "The passenger pays" : "You pay"} ${price} when the driver has arrived and checked the PIN.`, win ? "TRIP_SCHEDULED" : "TRIP_SEARCHING", `selo://trips/${id}`);
  if (bookedFor) await smsTraveller({ bookedFor }, id, `SeloNaChipa: ${smsName(u.fullName || "Someone", 30)} booked you a ride${win ? ` for ${when}` : ""} from ${smsName(pickup.label, 40)} to ${smsName(dropoff.label, 40)}. `
    + `Your boarding PIN is ${boardingPin}: give it to the driver only after checking the plate we send you. ${payer === "PASSENGER" ? `You'll get a mobile money prompt to pay ${price} at pickup.` : "The ride is paid by the booker."} Trip: ${base()}/r/`
    + `${(await tref(id).get()).get("shareToken")}`, "TRIP_BOOKED_FOR_YOU", true); // contains the boarding PIN: masked in the SMS log
  if (!win) await offerTrip(id);
  return { tripId: id, fareNgwee: fees.fareNgwee, currency: q.currency, payAt: "BOARDING", status, mode };
});

async function collect(id: string, amount: number, msisdn: string, attempt: number, currency: string) {
  const reference = `SELO-COL-TRIP-${id}${attempt ? `-R${attempt}` : ""}`;
  const r = await lipila.collect(reference, amount, msisdn, `SeloNaChipa trip ${id}`, currency).catch(() => ({ ok: false, status: 0 }));
  await tref(id).update({ lipilaRef: reference, walletMsisdn: msisdn, collectionAttempt: attempt, [`attemptWallets.${reference}`]: msisdn,
    paymentStatus: r.ok ? "PENDING" : "FAILED", paymentFailure: r.ok ? null : `${operatorLabel(msisdn)} couldn't start the payment. Try again or use another number.` });
}

export const trip_retryPayment = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  if (t.status !== "PENDING_PAYMENT" || t.paymentStatus !== "FAILED") throw new HttpsError("failed-precondition", "This trip isn't waiting for a new payment.");
  const wallet = await (await import("../country/local")).msisdnIn(req.data?.walletMsisdn, t.countryCode);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter a mobile money number.");
  const attempt = (t.collectionAttempt ?? 0) + 1;
  if (attempt > 5) throw new HttpsError("resource-exhausted", "Too many attempts. Book the trip again.");
  await collect(id, t.fees.fareNgwee, wallet, attempt, t.currency);
  return { ok: true };
});

/**
 * Pay at boarding: the passenger approves the mobile money prompt once the driver has arrived and checked the PIN.
 * One payment in flight at a time; each attempt has its own reference (SELO-COL-TRIP-{id}-P{n}) and record.
 */
export const trip_pay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t0 = (await tref(id).get()).data();
  if (!t0 || t0.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  return startPayment(id, t0, req.data?.walletMsisdn ?? t0.walletMsisdn, uid);
});

/**
 * Ask for the fare by mobile money (one attempt, its own record). The booker taps Pay; when someone else was booked for
 * and pays themselves, it is started automatically on their number once the PIN is checked.
 */
async function startPayment(id: string, t0: any, walletRaw: unknown, uid: string) {
  const wallet = await (await import("../country/local")).msisdnIn(walletRaw, t0.countryCode);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter the mobile money number to pay with.");
  if (t0.orgId) {
    // Business ride: the account's monthly limit is checked again now that the fare is final.
    const mob = await loadMobility();
    const o = (await db.doc(`orgs/${t0.orgId}`).get()).data();
    const spent = Number((await db.doc(`orgRideSpend/${t0.orgId}_${Md.monthKey(Date.now())}`).get()).get("spentNgwee") ?? 0);
    const p = !Md.corporateOn(mob.booking, t0.countryCode) ? "Business rides aren't available here now." : Md.orgSpendProblem(Md.cleanOrgMobility(o?.mobility), t0.fees.fareNgwee, spent, String(t0.businessRef ?? "x"));
    if (p) throw new HttpsError("failed-precondition", `${p} Cancel the ride (nothing is charged) or ask your account admin.`);
  }
  const reference = await db.runTransaction(async (tx) => {
    const t = (await tx.get(tref(id))).data()!;
    const p = payProblem(t, Date.now());
    if (p) throw new HttpsError("failed-precondition", p);
    const n = Number(t.payAttempts ?? 0) + 1;
    if (n > 5) throw new HttpsError("resource-exhausted", "Too many payment attempts. Cancel the trip and book again, or contact support.");
    const ref = `SELO-COL-TRIP-${id}-P${n}`;
    tx.update(tref(id), { payAttempts: n, payRef: ref, paymentStatus: "PENDING", paymentFailure: null, payRequestedAtMs: Date.now(), walletMsisdn: wallet, [`attemptWallets.${ref}`]: wallet });
    tx.create(db.doc(`trips/${id}/payments/${ref}`), { ref, amountNgwee: t.fees.fareNgwee, currency: t.currency, msisdn: wallet, status: "PENDING", passengerUid: t.passengerUid, startedBy: uid, createdAt: FieldValue.serverTimestamp() });
    return ref;
  });
  const r = await lipila.collect(reference, t0.fees.fareNgwee, wallet, `SeloNaChipa trip ${id}`, t0.currency).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    const failure = `${operatorLabel(wallet)} couldn't start the payment. Try again or use another number.`;
    await db.runTransaction(async (tx) => {
      const t = (await tx.get(tref(id))).data();
      if (t?.payRef === reference && t.paymentStatus === "PENDING") tx.update(tref(id), { paymentStatus: "FAILED", paymentFailure: failure });
      tx.update(db.doc(`trips/${id}/payments/${reference}`), { status: "FAILED", failure });
    });
    throw new HttpsError("unavailable", failure);
  }
  return { ok: true, reference };
}

/** Give back one payment attempt, exactly once (guarded on its own record), e.g. a late or duplicate approval. */
async function refundPayment(id: string, reference: string, reason: string, by: string, leg = "trip_refund") {
  const pref = db.doc(`trips/${id}/payments/${reference}`);
  const res = await db.runTransaction(async (tx) => {
    const [ps, ts] = await Promise.all([tx.get(pref), tx.get(tref(id))]);
    const pay = ps.data(), t = ts.data();
    if (!t || !pay || pay.status !== "SUCCEEDED" || pay.refundedAt) return null;
    tx.update(pref, { refundedAt: FieldValue.serverTimestamp(), refundReason: reason, status: "REFUNDED" });
    if (pay.held) writeLedger(tx, { kind: "trip", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: t.passengerUid, amountNgwee: pay.amountNgwee, by, note: reason, ref: reference } as any);
    if (pay.held && t.orgId && pay.spendMonth) tx.set(db.doc(`orgRideSpend/${t.orgId}_${pay.spendMonth}`), { spentNgwee: FieldValue.increment(-pay.amountNgwee), rides: FieldValue.increment(-1) }, { merge: true });
    return { t, pay };
  });
  if (!res) return false;
  await disburse(`SELO-REF-${reference}`, leg, res.t.passengerUid, res.pay.amountNgwee, res.pay.msisdn ?? res.t.walletMsisdn, undefined, { currency: res.t.currency, tripId: id });
  await notify(res.t.passengerUid, "Payment refunded", `${formatMoney(res.pay.amountNgwee, res.t.currency)} is on its way back to your mobile money. ${reason}`, "TRIP_REFUND", `selo://trips/${id}`);
  return true;
}

/** Lipila webhook for pay-at-boarding references (SELO-COL-TRIP-{id}-P{n}). Idempotent per reference. */
async function onBoardingCollection(id: string, reference: string, ok: boolean, status: string, message?: string) {
  const pref = db.doc(`trips/${id}/payments/${reference}`);
  if (!ok) {
    const t = await db.runTransaction(async (tx): Promise<Record<string, any> | null> => {
      const [ts, ps] = await Promise.all([tx.get(tref(id)), tx.get(pref)]);
      const t = ts.data();
      if (!t || !ps.exists || ps.get("status") !== "PENDING") return null;
      const reason = collectionFailureReason(status, message, ps.get("msisdn"));
      tx.update(pref, { status: "FAILED", failure: reason, at: FieldValue.serverTimestamp() });
      if (t.payRef !== reference || t.status !== "AWAITING_PAYMENT") return null;
      tx.update(tref(id), { paymentStatus: "FAILED", paymentFailure: reason });
      return { ...(t as Record<string, any>), reason };
    });
    if (t) {
      await notify(t.passengerUid, "Payment didn't go through", `${t.reason} Try again or use another number.`, "PAYMENT_FAILED", `selo://trips/${id}`);
      if (t.riderUid) await notify(t.riderUid, "Passenger's payment failed", "Don't start yet: the passenger is trying again.", "TRIP_PAYMENT", `selo://rider/trips/${id}`);
    }
    return;
  }
  const out = await db.runTransaction(async (tx) => {
    const [ts, ps] = await Promise.all([tx.get(tref(id)), tx.get(pref)]);
    const t = ts.data();
    if (!t || !ps.exists) return "unknown" as const;
    const st = ps.get("status");
    if (st === "SUCCEEDED" || st === "REFUNDED") return "seen" as const;   // the same callback again: nothing to do
    const current = t.status === "AWAITING_PAYMENT" && t.payRef === reference;
    const spendMonth = current && t.orgId ? Md.monthKey(Date.now()) : null;
    tx.update(pref, { status: "SUCCEEDED", held: current, paidAt: FieldValue.serverTimestamp(), spendMonth });
    if (!current) return "refund" as const;
    // Business ride: counted against the organisation's monthly limit (given back if refunded).
    if (spendMonth) tx.set(db.doc(`orgRideSpend/${t.orgId}_${spendMonth}`), { orgId: t.orgId, month: spendMonth, spentNgwee: FieldValue.increment(t.fees.fareNgwee), rides: FieldValue.increment(1) }, { merge: true });                              // late (timed out, cancelled, driver changed) or superseded
    move(tx, id, t as any, "PAYMENT_CONFIRMED", { paymentStatus: "PAID", paidRef: reference, paidAt: FieldValue.serverTimestamp(), escrowStatus: "HELD", paymentFailure: null },
      "PAYMENT_CONFIRMED");
    writeLedger(tx, { kind: "trip", orderId: id, type: "HELD", leg: "trip_fare", party: "escrow", amountNgwee: t.fees.fareNgwee, ref: reference });
    return "held" as const;
  });
  if (out === "refund") { await refundPayment(id, reference, "This payment arrived after the booking had changed.", "system", "duplicate_refund"); return; }
  if (out !== "held") return;
  const t = (await tref(id).get()).data()!;
  await (await import("../payments/receipts")).issueReceipt({ reference, kind: "trip", refId: id, payerUid: t.passengerUid, payerName: t.passengerName ?? "", payerMsisdn: t.passengerMsisdn ?? "",
    onBehalfOf: { type: "rider", name: "your SeloNaChipa driver" }, lines: [{ label: `${t.vehicleLabel} trip ${t.pickup.label} → ${t.dropoff.label} (${t.distanceKm} km)`, amountNgwee: t.fees.fareNgwee, onBehalfOf: "the driver" }],
    totalNgwee: t.fees.fareNgwee, walletMsisdn: t.attemptWallets?.[reference] ?? t.walletMsisdn ?? "", currency: t.currency }).catch(() => undefined);
  await notify(t.passengerUid, "Payment confirmed", `${formatMoney(t.fees.fareNgwee, t.currency)} is held safely until ${t.bookedFor ? "the" : "your"} trip ends.`, "TRIP_PAID", `selo://trips/${id}`);
  if (t.riderUid) await notify(t.riderUid, "Payment confirmed", "The passenger has paid. You can start the trip.", "TRIP_PAYMENT", `selo://rider/trips/${id}`);
}

/** Lipila webhook for SELO-COL-TRIP-…: escrow HELD. Legacy trips (paid at booking) then go to drivers. */
export async function onTripCollection(reference: string, ok: boolean, status: string, message?: string) {
  const id = reference.replace(/^SELO-COL-TRIP-/, "").replace(/-[RP]\d+$/, "");
  if (/-P\d+$/.test(reference)) return onBoardingCollection(id, reference, ok, status, message);
  const t = (await tref(id).get()).data();
  if (!t) return;
  if (!ok) {
    if (t.status === "PENDING_PAYMENT" && t.lipilaRef === reference) {
      const reason = collectionFailureReason(status, message, t.walletMsisdn);
      await tref(id).update({ paymentStatus: "FAILED", paymentFailure: reason });
      await notify(t.passengerUid, "Payment didn't go through", `${reason} Open the trip to pay with another number.`, "PAYMENT_FAILED", `selo://trips/${id}`);
    }
    return;
  }
  const fresh = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(tref(id))).data();
    if (cur?.status !== "PENDING_PAYMENT") return false;
    move(tx, id, cur as any, "SEARCHING", { paymentStatus: "PAID", paidRef: reference, paidAt: FieldValue.serverTimestamp(), escrowStatus: "HELD" }, "PAYMENT_CONFIRMED");
    writeLedger(tx, { kind: "trip", orderId: id, type: "HELD", leg: "trip_fare", party: "escrow", amountNgwee: t.fees.fareNgwee, ref: reference });
    return true;
  });
  if (!fresh) { // duplicate or late approval → give it back
    if (t.paidRef !== reference) await disburse(`SELO-REF-${reference}`, "duplicate_refund", t.passengerUid, t.fees.fareNgwee, t.attemptWallets?.[reference] ?? t.walletMsisdn, undefined, { currency: t.currency });
    return;
  }
  await (await import("../payments/receipts")).issueReceipt({ reference, kind: "trip", refId: id, payerUid: t.passengerUid, payerName: t.passengerName ?? "", payerMsisdn: t.passengerMsisdn ?? "",
    onBehalfOf: { type: "rider", name: "your SeloNaChipa driver" }, lines: [{ label: `${t.vehicleLabel} trip ${t.pickup.label} → ${t.dropoff.label} (${t.distanceKm} km)`, amountNgwee: t.fees.fareNgwee, onBehalfOf: "the driver" }],
    totalNgwee: t.fees.fareNgwee, walletMsisdn: t.attemptWallets?.[reference] ?? t.walletMsisdn ?? "", currency: t.currency }).catch(() => undefined);
  await notify(t.passengerUid, "Finding your driver", `${formatMoney(t.fees.fareNgwee, t.currency)} is held safely until your trip ends.`, "TRIP_SEARCHING", `selo://trips/${id}`);
  await offerTrip(id);
}

/** Can this driver take this trip: the passenger rules plus the vehicle features the passenger asked for. */
function tripDriverProblem(r: any, t: any, uid: string, busy: number, mob: { cfg: Awaited<ReturnType<typeof loadMobility>>; nowMs: number }): string | null {
  const p = driverProblem(r, { countryCode: t.countryCode, passengerUid: t.passengerUid, categoryVehicles: t.categoryVehicles ?? [], categoryId: t.categoryId ?? null }, uid, busy, mob);
  if (p) return p;
  const miss = Md.featuresMissing(t.preferences, r?.vehicleFeatures);
  return miss.length ? `The passenger asked for: ${miss.map((x) => Md.PREFERENCE_LABEL[x].toLowerCase()).join(", ")}.` : null;
}

/** Pickup reach for dispatch: the limit in km, or null when the rule is off. */
const reachKmOf = (mob: Awaited<ReturnType<typeof loadMobility>>) => (mob.pickupReach.on ? mob.pickupReach.maxKm : null);

/** The driver's distance to the pickup from their last position (null if not known in the last 15 minutes). */
async function driverKmTo(uid: string, at: { lat: number; lng: number }): Promise<number | null> {
  const l = (await db.doc(`riderLocations/${uid}`).get()).data();
  if (!l || !isLL(l) || Date.now() - Number(l.lastAcceptedAt ?? 0) > 15 * 60_000) return null;
  return metres(at, { lat: Number(l.lat), lng: Number(l.lng) }) / 1000;
}
function reachProblem(km: number | null, reach: { on: boolean; maxKm: number }): string | null {
  if (!reach.on || inReach(km, reach as any)) return null;
  return km == null ? `We can't see your location. Turn on location and go online near the pickup (within ${reach.maxKm} km).`
    : `You're ${km.toFixed(1)} km from the pickup. Rides go to drivers within ${reach.maxKm} km.`;
}
/**
 * The fare for the driver who accepts: trip km + their way to the pickup (up to the cap), at the booked rates, and never
 * more than the price booked. Offers-mode and proposed fares keep their agreed price. Null = unchanged.
 */
function feesForDriver(t: any, km: number | null, reach: { on: boolean; maxKm: number; chargeMaxKm: number }) {
  if (!reach.on || t.mode === "OFFERS" || t.proposedFareNgwee != null || !t.fees?.tariff || t.tripDistanceKm == null) return null;
  const tar = t.fees.tariff;
  const pickupKm = chargedApproachKm(km, reach as any);
  const f = tripFare({ id: tar.categoryId, label: tar.label, baseFee: tar.baseFee, perKm: tar.perKm, minFee: tar.minFee, platformPct: tar.platformPct, vehicles: [], active: true },
    Number(t.tripDistanceKm) + pickupKm, Number(t.socialFundPct ?? 5));
  if (f.fareNgwee >= Number(t.fees.fareNgwee)) return { fees: t.fees, pickupKm: Number(t.approachKmCharged ?? pickupKm) };
  return { fees: { ...t.fees, ...f }, pickupKm };
}

/** Assign the driver (accept, or the passenger choosing an offer). Inside the caller's transaction. */
function assignDriver(tx: Transaction, id: string, t: any, uid: string, r: any, code: string | undefined, extra: Record<string, unknown> = {}, driverEarningsNgwee = t.fees.driverEarningsNgwee, event = "DRIVER_ACCEPTED") {
  move(tx, id, t, "DRIVER_ASSIGNED", { riderUid: uid, riderName: r.fullName ?? "", riderMsisdn: r.msisdn ?? null, plate: r.vehicleDetails?.plate ?? null,
    riderVehicle: [r.vehicle, r.vehicleDetails?.make, r.vehicleDetails?.model, r.vehicleDetails?.colour].filter(Boolean).join(" "), riderPhotoUrl: r.photoUrl ?? null,
    riderCode: code ?? null, assignedAt: FieldValue.serverTimestamp(), ...extra }, event, uid);
  tx.set(db.doc(`riderPresence/${uid}`), { activeCount: FieldValue.increment(1) }, { merge: true });
  tx.set(db.doc(`riderWallets/${uid}`), { activeCount: FieldValue.increment(1), pendingNgwee: FieldValue.increment(driverEarningsNgwee) }, { merge: true });
}

async function riderCodeOf(uid: string, r: any) {
  let code = r?.riderCode as string | undefined;
  if (!code && r) { code = `SNR-${randomBytes(3).toString("hex").toUpperCase()}`; await db.doc(`riderCodes/${code}`).create({ uid }); await db.doc(`users/${uid}`).update({ riderCode: code }); }
  return code;
}

/** After a driver is assigned: tell the booker and (booked for someone else) the traveller by SMS. */
async function announceDriver(id: string, t: any, r: any, uid: string) {
  await notify(t.passengerUid, "Driver on the way", `${r.fullName} · ${r.vehicleDetails?.plate ?? "plate pending"}. Check the plate and the driver's ID before ${t.bookedFor ? "the passenger gets" : "you get"} in.`, "TRIP_DRIVER_ASSIGNED", `selo://trips/${id}`);
  await smsTraveller(t, id, `SeloNaChipa: your driver is ${r.fullName ?? ""}, ${[r.vehicleDetails?.colour, r.vehicleDetails?.make, r.vehicleDetails?.model].filter(Boolean).join(" ")} plate ${r.vehicleDetails?.plate ?? "-"}. Only get in if the plate matches, then give your PIN.`, "TRIP_DRIVER_FOR_YOU");
  await recordReliability(uid, { kind: "ACCEPT" }, { tripId: id });
}

/** Offer the trip to verified drivers in the city with a vehicle in the booked category, best-scoring first. */
/** Online, free drivers in the trip's city who may take it (vehicle, class, features, approvals, documents). */
async function eligibleDrivers(t: any) {
  const mob = { cfg: await loadMobility(), nowMs: Date.now() };
  const online = await db.collection("riderPresence").where("isOnline", "==", true).limit(300).get();
  const ids = online.docs.filter((r) => (r.get("activeCount") ?? 0) === 0).map((r) => r.id).filter((u) => u !== t.passengerUid && !(t.declinedBy ?? []).includes(u));
  const [areas, users] = ids.length ? await Promise.all([db.getAll(...ids.map((u) => db.doc(`riderAreas/${u}`))), db.getAll(...ids.map((u) => db.doc(`users/${u}`)))]) : [[], []];
  const eligible = ids.filter((u, i) => {
    const a = areas[i]?.data(), r = users[i]?.data();
    if (!a || a.cityId !== t.cityId) return false;
    return !tripDriverProblem(r, t, u, 0, mob);
  });
  return { ids, users, eligible };
}

export const NO_DRIVERS_NOW = "No drivers are free near your pickup right now. You can still book: we keep looking and ask drivers as they come online " +
  "(nothing is charged until your driver arrives). Or schedule the ride for later, try another car type, or try again in a few minutes.";

/**
 * Free drivers who could take a ride from [at] right now (same checks as dispatch, without a trip): per option how many
 * are free in the city and the nearest one's minutes to the pickup, plus the nearby ones for the map (positions rounded
 * to ~100 m, no names or numbers). Drivers whose last position is older than 15 minutes aren't placed on the map.
 */
async function freeDriversNear(cityId: string, passengerUid: string, cc: string, options: { categoryId: string; tier: string; vehicle: string }[], at: { lat: number; lng: number } | null) {
  const mob = { cfg: await loadMobility(), nowMs: Date.now() };
  const online = await db.collection("riderPresence").where("isOnline", "==", true).limit(300).get();
  const ids = online.docs.filter((r) => (r.get("activeCount") ?? 0) === 0).map((r) => r.id).filter((u) => u !== passengerUid);
  const [areas, users, locs] = ids.length ? await Promise.all([db.getAll(...ids.map((u) => db.doc(`riderAreas/${u}`))), db.getAll(...ids.map((u) => db.doc(`users/${u}`))),
    at ? db.getAll(...ids.map((u) => db.doc(`riderLocations/${u}`))) : Promise.resolve([])]) : [[], [], []];
  const inCity = ids.map((u, i) => ({ u, a: areas[i]?.data(), r: users[i]?.data(), l: (locs as any[])[i]?.data() })).filter((x) => x.a?.cityId === cityId);
  const reach = mob.cfg.pickupReach;
  const count: Record<string, number> = {}, etaMin: Record<string, number | null> = {}, nearestKm: Record<string, number | null> = {}, inReachN: Record<string, number> = {};
  const placed = new Map<string, { lat: number; lng: number; km: number; vehicle: string | null; options: string[] }>();
  for (const o of options) {
    const ok = inCity.filter((x) => !tripDriverProblem(x.r, { countryCode: cc, passengerUid, categoryVehicles: [o.vehicle], categoryId: o.tier }, x.u, 0, mob));
    count[o.categoryId] = ok.length; etaMin[o.categoryId] = null; nearestKm[o.categoryId] = null; inReachN[o.categoryId] = 0;
    if (!at) continue;
    for (const x of ok) {
      const l = x.l;
      if (!l || !Number.isFinite(l.lat) || !Number.isFinite(l.lng) || mob.nowMs - Number(l.lastAcceptedAt ?? 0) > 15 * 60_000) continue;
      const km = metres(at, { lat: l.lat, lng: l.lng }) / 1000;
      if (nearestKm[o.categoryId] === null || km < nearestKm[o.categoryId]!) nearestKm[o.categoryId] = Math.round(km * 10) / 10;
      if (inReach(km, reach)) inReachN[o.categoryId]++;
      if (km > NEARBY_KM) continue;
      const e = driveMinutes(km);
      if (etaMin[o.categoryId] === null || e < etaMin[o.categoryId]!) etaMin[o.categoryId] = e;
      const p = placed.get(x.u) ?? { lat: l.lat, lng: l.lng, km, vehicle: (x.r?.vehicle as string) ?? null, options: [] as string[] };
      p.options.push(o.categoryId); placed.set(x.u, p);
    }
  }
  const drivers = [...placed.values()].sort((a, b) => a.km - b.km).slice(0, 25).map((d) => ({ lat: Math.round(d.lat * 1000) / 1000, lng: Math.round(d.lng * 1000) / 1000,
    distanceKm: Math.round(d.km * 10) / 10, etaMin: driveMinutes(d.km), vehicle: d.vehicle, options: d.options }));
  return { count, etaMin, drivers, nearestKm, inReach: inReachN };
}
/** Rough city driving time to the pickup (25 km/h, at least 2 minutes). */
const driveMinutes = (km: number) => Math.max(2, Math.round((km / 25) * 60));

/** Road route for the booking map: pickup → stops → destination. SeloNav, then Google, then straight lines. */
async function previewPath(pts: { lat: number; lng: number }[]): Promise<{ lat: number; lng: number }[]> {
  try {
    const out: { lat: number; lng: number }[] = [];
    const nav = await import("../nav/selonav");
    let ownAll = true;
    for (let i = 1; i < pts.length && ownAll; i++) {
      const own = await nav.learnedRouteBetween(pts[i - 1], pts[i], 0.6).catch(() => null);
      if (own?.path?.length) out.push(...own.path); else ownAll = false;
    }
    if (ownAll && out.length >= 2) return out;
    const { computeRoute } = await import("../maps/client");
    const r = await computeRoute(pts, await loadConfig(), ["DRIVE"]).catch(() => null);
    if (r?.polyline) return (await import("../maps/geo-math")).decodePolyline(r.polyline);
  } catch (e) { logger.warn("trip preview path", String(e)); }
  return pts;
}

/**
 * Before booking: the free drivers around the passenger's pickup, for the map, and whether rides are on here. Only
 * for passengers; positions rounded to ~100 m with no names or numbers.
 */
export const ride_nearby = onCall(async (req) => {
  const { uid } = requireUser(req);
  const { cc, c } = await passengerCtx(uid, req.data?.pickup);
  const pick = await place(req.data?.pickup, "pickup", cc);
  const t = await ridesFor(c, cc);
  const mob = await loadMobility();
  const vehicles = passengerVehiclesFor(mob, cc);
  const cats = authorisedRides(t.cats, vehicles).filter((x) => x.active && PASSENGER_TIERS.includes(x.id));
  const options = cats.flatMap((o) => RIDE_TIER_VEHICLES[o.id as RideTier].filter((v) => vehicles.includes(v)).map((v) => ({ categoryId: `${o.id}.${v}`, tier: o.id, vehicle: v })));
  const near = await freeDriversNear(pick.cityId!, uid, cc, options, { lat: pick.lat, lng: pick.lng });
  return { pickup: { label: pick.label, lat: pick.lat, lng: pick.lng, cityId: pick.cityId, cityName: pick.cityName }, radiusKm: NEARBY_KM,
    available: near.drivers.length, nearestEtaMin: near.drivers[0]?.etaMin ?? null, drivers: near.drivers.map(({ options: _o, ...d }) => d),
    bookForOther: Md.bookForOtherOn(mob.booking, cc) };
});

export async function offerTrip(id: string) {
  const t = (await tref(id).get()).data();
  if (!t || t.status !== "SEARCHING") return;
  const cfg = await loadConfig();
  const { ids, users, eligible } = await eligibleDrivers(t);
  // Reliable drivers rank a little higher (new drivers neutral): PRD §12.2.
  const bonus = Object.fromEntries(ids.map((u, i) => [u, Md.reliabilityBonus(reliabilityScore(users[i]?.get("reliability")))]));
  const round = t.dispatchRound ?? 0;
  const { fresh } = await offerInWaves(`trips/${id}`, eligible, { pickup: { lat: t.pickup.lat, lng: t.pickup.lng }, dropoff: { lat: t.dropoff.lat, lng: t.dropoff.lng } },
    cfg.maxConcurrentDeliveries, round, t.notifiedRiders ?? [], bonus, reachKmOf(await loadMobility()));
  const earn = formatMoney(t.fees.driverEarningsNgwee, t.currency);
  const stops = (t.stops ?? []).length ? ` · ${(t.stops ?? []).length} stop${t.stops.length === 1 ? "" : "s"}` : "";
  await Promise.all(fresh.map((r) => notify(r, t.mode === "OFFERS" ? "Passenger wants offers" : "New passenger trip",
    `${t.mode === "OFFERS" ? `Make an offer (standard fare ${formatMoney(t.platformFareNgwee ?? t.fees.fareNgwee, t.currency)})` : `Your earnings: ${earn}`} · ${t.pickup.label} → ${t.dropoff.label} · ${t.distanceKm} km${stops}`, "NEW_TRIP", `selo://rider/trips/${id}`)));
  if (!eligible.length) {
    await tref(id).update({ noDriversAt: FieldValue.serverTimestamp() });
    if (!t.noDriversToldAt) {
      await tref(id).update({ noDriversToldAt: FieldValue.serverTimestamp() });
      await notify(t.passengerUid, "No drivers free near you right now",
        `We're still looking and will ask drivers as they come online near ${t.pickup.label}. ${payAtOf(t as any) === "BOARDING" ? "Nothing is charged until your driver arrives." : "If nobody takes it, your fare is refunded in full."} ` +
        "You can keep waiting, cancel now at no charge, or book again later or for a set time.", "TRIP_NO_DRIVERS_YET", `selo://trips/${id}`).catch(() => undefined);
    }
  }
}

/**
 * "Finding a driver" map: where the available drivers who could take this ride are, and how far each is from the
 * pickup. Positions are rounded (about 100 m) and carry no names or numbers; only the passenger can ask.
 */
export const trip_nearbyDrivers = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  const pickup = { lat: t.pickup.lat, lng: t.pickup.lng };
  if (!["SEARCHING", "SCHEDULED"].includes(t.status)) return { pickup, radiusKm: NEARBY_KM, drivers: [], available: 0, offered: 0 };
  const { eligible } = await eligibleDrivers(t);
  const locs = eligible.length ? await db.getAll(...eligible.map((u) => db.doc(`riderLocations/${u}`))) : [];
  const now = Date.now(), offered = new Set<string>(t.notifiedRiders ?? []);
  const drivers = eligible.map((u, i) => ({ u, l: locs[i]?.data() }))
    .filter(({ l }) => l && Number.isFinite(l.lat) && Number.isFinite(l.lng) && now - Number(l.lastAcceptedAt ?? 0) < 15 * 60_000)
    .map(({ u, l }) => ({ u, lat: l!.lat as number, lng: l!.lng as number, km: metres(pickup, { lat: l!.lat, lng: l!.lng }) / 1000 }))
    .filter((d) => d.km <= NEARBY_KM).sort((a, b) => a.km - b.km).slice(0, 25);
  const vehicles = drivers.length ? await db.getAll(...drivers.map((d) => db.doc(`users/${d.u}`))) : [];
  return { pickup, radiusKm: NEARBY_KM, available: drivers.length, offered: drivers.filter((d) => offered.has(d.u)).length,
    drivers: drivers.map((d, i) => ({ lat: Math.round(d.lat * 1000) / 1000, lng: Math.round(d.lng * 1000) / 1000, distanceKm: Math.round(d.km * 10) / 10,
      // Rough city driving time to the pickup (25 km/h, at least 2 minutes).
      etaMin: Math.max(2, Math.round((d.km / 25) * 60)), vehicle: vehicles[i]?.get("vehicle") ?? null, offered: offered.has(d.u) })) };
});
const NEARBY_KM = 8;

/**
 * The road route for the trip's live map: the driver's car → the pickup until the passenger boards, then → the
 * destination. Passenger or driver of the trip only. Kept in trips/{id}/private/route and recomputed only when the leg
 * changes or the car has left the route (at most once a minute, 40 times a trip); Google → SeloNav → straight line.
 */
export const trip_route = onCall({ secrets: [...SMS_SECRETS, MAPS_API_KEY] }, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t || (t.passengerUid !== uid && t.riderUid !== uid)) throw new HttpsError("not-found", "Trip not found.");
  const TO_PICKUP = ["DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED"];
  const leg = TO_PICKUP.includes(t.status) ? "PICKUP" : t.status === "IN_PROGRESS" ? "DROPOFF" : null;
  if (!leg || !t.riderUid) return { leg: null, path: [], distanceM: 0, durationS: 0, source: "none" };
  const loc = (await db.doc(`riderLocations/${t.riderUid}`).get()).data();
  const G = await import("../maps/geo-math");
  const target = leg === "PICKUP" ? { lat: t.pickup.lat, lng: t.pickup.lng } : { lat: t.dropoff.lat, lng: t.dropoff.lng };
  if (!loc || !G.isLL(loc)) return { leg, path: [], distanceM: 0, durationS: 0, source: "none" };
  const car = G.toLL(loc);
  const ref = db.doc(`trips/${id}/private/route`);
  const cur = (await ref.get()).data();
  const cachedPath = cur?.leg === leg && cur?.polyline ? G.decodePolyline(cur.polyline) : [];
  const ageMs = Date.now() - Number(cur?.computedAtMs ?? 0);
  const offRoute = cachedPath.length ? G.distanceToPathM(car, cachedPath) > 150 : true;
  const reply = (path: { lat: number; lng: number }[], distanceM: number, durationS: number, source: string) => {
    // Only what's left of the route: from the point nearest the car onwards.
    let k = 0, best = Infinity;
    path.forEach((p, i) => { const d = G.haversineM(car, p); if (d < best) { best = d; k = i; } });
    const rest = [car, ...path.slice(k + 1)];
    let left = 0; for (let i = 1; i < rest.length; i++) left += G.haversineM(rest[i - 1], rest[i]);
    const full = Math.max(distanceM, 1);
    return { leg, path: rest.map((p) => ({ lat: p.lat, lng: p.lng })), distanceM: Math.round(left), durationS: Math.round(durationS * Math.min(1, left / full)), source };
  };
  if (cachedPath.length && (!offRoute || ageMs < 60_000 || Number(cur?.computes ?? 0) >= 40)) return reply(cachedPath, cur!.distanceM, cur!.durationS, cur!.source);

  const cfg = await loadConfig();
  const { computeRoute } = await import("../maps/client");
  const r = await computeRoute([car, target], cfg, ["DRIVE"]).catch(() => null);
  let path: { lat: number; lng: number }[] = [], distanceM = 0, durationS = 0, source = "google";
  if (r?.polyline) { path = G.decodePolyline(r.polyline); distanceM = r.distanceM; durationS = r.durationS; } else {
    const own = await (await import("../nav/selonav")).learnedRouteBetween(car, target, 0).catch(() => null);
    if (own?.path?.length) { path = own.path; distanceM = own.distanceM; durationS = own.durationS; source = "selonav"; } else {
      path = [car, target]; distanceM = Math.round(G.haversineM(car, target) * 1.3); durationS = Math.round((distanceM / 1000 / 25) * 3600); source = "straight";
    }
  }
  await ref.set({ leg, polyline: G.encodePolyline(path), distanceM, durationS, source, computedAtMs: Date.now(), computes: (cur?.leg === leg ? Number(cur?.computes ?? 0) : 0) + 1 });
  return reply(path, distanceM, durationS, source);
});

/**
 * Share this trip with my verified Guardian contacts (at booking or any time before the trip ends): if the trip has
 * started they're texted the live link now, otherwise as soon as it starts. Each contact gets the link once.
 */
export const trip_shareContacts = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  if (!ACTIVE_TRIP.includes(t.status) && t.status !== "SCHEDULED") throw new HttpsError("failed-precondition", "This trip has ended.");
  const G = await import("../guardian"), M = await import("../guardian/model");
  if (!M.guardianOn(await G.loadGuardian(), t.countryCode)) throw new HttpsError("failed-precondition", "Guardian isn't switched on in your country yet.");
  const cs = (await db.collection(`users/${uid}/guardianContacts`).get()).docs;
  const verified = cs.filter((c) => c.get("status") === "verified").length;
  if (!verified) throw new HttpsError("failed-precondition", cs.length
    ? "Your trusted contacts haven't confirmed yet. Open Guardian and verify them (they get a code by SMS), then share again."
    : "Add a trusted contact in Guardian first (they confirm with a code by SMS), then share again.");
  await tref(id).update({ shareWithContacts: true });
  if (t.status === "IN_PROGRESS") return { shared: await shareWithContacts(id, { ...t, shareWithContacts: true }), contacts: verified };
  return { shared: 0, contacts: verified, atStart: true };
});

/** What the passenger (or the assigned / offered driver) sees. The boarding PIN only for the passenger. */
export const trip_get = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t) throw new HttpsError("not-found", "Trip not found.");
  const passenger = t.passengerUid === uid, driver = t.riderUid === uid, offered = t.status === "SEARCHING" && (t.notifiedRiders ?? []).includes(uid);
  if (!passenger && !driver && !offered) throw new HttpsError("not-found", "Trip not found.");
  const pin = passenger && ["SCHEDULED", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED"].includes(t.status) && (t.bookedFor || t.status !== "SCHEDULED") ? (await db.doc(`trips/${id}/private/boarding`).get()).get("pin") : null;
  const LIVE = ["DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "IN_PROGRESS"];
  const loc = t.riderUid && LIVE.includes(t.status) ? (await db.doc(`riderLocations/${t.riderUid}`).get()).data() : null;
  return {
    id, status: t.status, pickup: t.pickup, dropoff: t.dropoff, seats: t.seats, distanceKm: t.distanceKm, etaMin: t.etaMin, vehicleLabel: t.vehicleLabel, currency: t.currency,
    fareNgwee: passenger ? t.fees.fareNgwee : null, driverEarningsNgwee: driver || offered ? t.fees.driverEarningsNgwee : null,
    paymentStatus: passenger ? t.paymentStatus : null, paymentFailure: passenger ? t.paymentFailure ?? null : null,
    passenger: driver ? { name: t.passengerName, msisdn: LIVE.includes(t.status) ? t.passengerMsisdn : null } : null,
    driver: t.riderUid ? { name: t.riderName, plate: t.plate, vehicle: t.riderVehicle, photoUrl: t.riderPhotoUrl ?? null, riderCode: t.riderCode ?? null,
      msisdn: passenger && LIVE.includes(t.status) ? t.riderMsisdn : null, verifiedByPassenger: !!t.driverVerifiedAt,
      lat: loc?.lat ?? null, lng: loc?.lng ?? null } : null,
    boardingPin: pin, shareUrl: passenger ? `${base()}/r/${t.shareToken}` : null, shareWithContacts: t.shareWithContacts === true,
    overdue: t.overdueAt ? true : false, canConfirm: passenger && t.status === "AWAITING_CONFIRMATION",
    // Pay at boarding: the passenger pays once the PIN is checked; the driver only sees whether it's confirmed.
    payAt: payAtOf(t), payDueByMs: t.payDueByMs ?? null, walletMsisdn: passenger ? t.walletMsisdn ?? null : null,
    canPay: passenger && !payProblem(t, Date.now()), paymentConfirmed: moneyHeld(t),
    canCancel: passenger && CANCELLABLE.includes(t.status),
    // Phase C/D
    mode: t.mode ?? "AUTO", standardFareNgwee: t.platformFareNgwee ?? t.fees.fareNgwee, proposedFareNgwee: t.proposedFareNgwee ?? null,
    bookedFor: passenger ? t.bookedFor ?? null : null, travellerName: t.bookedFor ? t.bookedFor.name : null, payer: t.payer ?? "BOOKER",
    scheduledForMs: t.scheduledForMs ?? null, stops: t.stops ?? [], preferences: t.preferences ?? [],
    orgName: passenger ? t.orgName ?? null : null, businessRef: passenger ? t.businessRef ?? null : null,
  };
});

export const trip_mine = onCall(async (req) => {
  const { uid } = requireUser(req);
  const [p, r] = await Promise.all([db.collection("trips").where("passengerUid", "==", uid).orderBy("createdAt", "desc").limit(20).get(),
    db.collection("trips").where("riderUid", "==", uid).orderBy("createdAt", "desc").limit(20).get()]);
  const row = (d: FirebaseFirestore.QueryDocumentSnapshot, as: string) => ({ id: d.id, as, status: d.get("status"), pickup: d.get("pickup.label"), dropoff: d.get("dropoff.label"),
    vehicleLabel: d.get("vehicleLabel"), currency: d.get("currency"), amountNgwee: as === "passenger" ? d.get("fees.fareNgwee") : d.get("fees.driverEarningsNgwee"), createdAtMs: d.get("createdAt")?.toMillis?.() ?? null,
    scheduledForMs: d.get("scheduledForMs") ?? null, travellerName: d.get("bookedFor.name") ?? null, orgName: as === "passenger" ? d.get("orgName") ?? null : null });
  return { trips: [...p.docs.map((d) => row(d, "passenger")), ...r.docs.map((d) => row(d, "driver"))].sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)) };
});

/** The passenger checked the driver's ID QR / code against the assigned driver. */
export const trip_verifyDriver = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const raw = String(req.data?.code ?? "").trim();
  const code = (raw.match(/SNR-[0-9A-F]{6}/i)?.[0] ?? raw).toUpperCase();
  const t = (await tref(id).get()).data();
  if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  if (!t.riderUid) throw new HttpsError("failed-precondition", "No driver yet.");
  const match = !!t.riderCode && code === t.riderCode;
  await tref(id).collection("timeline").add({ event: match ? "DRIVER_ID_MATCHED" : "DRIVER_ID_MISMATCH", by: uid, at: FieldValue.serverTimestamp() });
  if (match) await tref(id).update({ driverVerifiedAt: FieldValue.serverTimestamp() });
  else await db.collection("opsAlerts").add({ type: "TRIP_DRIVER_MISMATCH", tripId: id, passengerUid: uid, riderUid: t.riderUid, createdAt: FieldValue.serverTimestamp() });
  return { match, driverName: t.riderName, plate: t.plate };
});

async function refundTrip(id: string, reason: string, by: string) {
  const t = (await tref(id).get()).data();
  if (t && payAtOf(t) === "BOARDING") {
    // Pay at boarding: the held payment is refunded on its own record (a trip can be paid again after a new driver).
    if (t.paidRef && (await refundPayment(id, t.paidRef, reason, by))) await tref(id).update({ escrowStatus: "REFUNDED", refundedAt: FieldValue.serverTimestamp(), refundReason: reason });
    return;
  }
  if (!t || t.refundedAt || t.paymentStatus !== "PAID") return;
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(tref(id))).data();
    if (!cur || cur.refundedAt) return;
    tx.update(tref(id), { refundedAt: FieldValue.serverTimestamp(), escrowStatus: "REFUNDED", refundReason: reason });
    writeLedger(tx, { kind: "trip", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: t.passengerUid, amountNgwee: t.fees.fareNgwee, by, note: reason });
  });
  await disburse(`SELO-REF-TRIP-${id}`, "trip_refund", t.passengerUid, t.fees.fareNgwee, t.attemptWallets?.[t.paidRef] ?? t.walletMsisdn, undefined, { currency: t.currency, tripId: id });
  await notify(t.passengerUid, "Trip refunded", `${formatMoney(t.fees.fareNgwee, t.currency)} is on its way back to your mobile money. ${reason}`, "TRIP_REFUND", `selo://trips/${id}`);
}

const freeDriver = (tx: Transaction, uid: string) => {
  tx.set(db.doc(`riderPresence/${uid}`), { activeCount: FieldValue.increment(-1) }, { merge: true });
  tx.set(db.doc(`riderWallets/${uid}`), { activeCount: FieldValue.increment(-1) }, { merge: true });
};

/** Passenger cancels before the trip starts: full refund (no cancellation fee). */
export const trip_cancel = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = await db.runTransaction(async (tx) => {
    const t = (await tx.get(tref(id))).data();
    if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
    if (!CANCELLABLE.includes(t.status)) throw new HttpsError("failed-precondition", "The trip has started; it can't be cancelled now. Use SOS or Report a problem if you need help.");
    move(tx, id, t as any, "CANCELLED", { cancelledBy: "passenger", cancelReason: String(req.data?.reason ?? "").slice(0, 200), payRef: null }, "PASSENGER_CANCELLED", uid);
    if (t.riderUid) { freeDriver(tx, t.riderUid); tx.set(db.doc(`riderWallets/${t.riderUid}`), { pendingNgwee: FieldValue.increment(-t.fees.driverEarningsNgwee) }, { merge: true }); }
    return t;
  });
  // Money is only held once paid: legacy trips from booking, pay-at-boarding trips from PAYMENT_CONFIRMED. Either way it all comes back.
  if (payAtOf(t) === "BOARDING" ? moneyHeld(t) : PAID_STATES.includes(t.status)) await refundTrip(id, "You cancelled the trip.", uid);
  if (t.riderUid) await notify(t.riderUid, "Trip cancelled", "The passenger cancelled the trip.", "TRIP_CANCELLED", `selo://rider/trips/${id}`);
  return { ok: true };
});

/* ------------------------------------------------------------------ driver */

export const rider_acceptTrip = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.tripId, "trip");
  await ensureRiderPhoto(uid);
  const r = (await db.doc(`users/${uid}`).get()).data();
  const busy = (await db.doc(`riderPresence/${uid}`).get()).get("activeCount") ?? 0;
  const mob = { cfg: await loadMobility(), nowMs: Date.now() };
  const code = await riderCodeOf(uid, r);
  const pre = (await tref(id).get()).data();
  const km = pre?.pickup ? await driverKmTo(uid, pre.pickup) : null;
  const t = await db.runTransaction(async (tx) => {
    const t = (await tx.get(tref(id))).data();
    if (!t || t.status !== "SEARCHING" || t.riderUid) throw new HttpsError("already-exists", "Another driver took this trip.");
    // Offers mode: the passenger chooses, so drivers make an offer (at the passenger's price or their own) instead.
    if (t.mode === "OFFERS") throw new HttpsError("failed-precondition", "The passenger is choosing from offers. Make an offer instead.");
    const p = tripDriverProblem(r, t, uid, Number(busy), mob) ?? reachProblem(km, mob.cfg.pickupReach);
    if (p) throw new HttpsError("failed-precondition", p);
    // The fare for this driver: trip + their way to the pickup (up to the cap), never above the booked price.
    const re = feesForDriver(t, km, mob.cfg.pickupReach);
    if (re) assignDriver(tx, id, t, uid, r, code, { fees: re.fees, approachKmCharged: re.pickupKm, driverToPickupKm: km == null ? null : Math.round(km * 10) / 10 }, re.fees.driverEarningsNgwee);
    else assignDriver(tx, id, t, uid, r, code);
    return t;
  });
  await announceDriver(id, t, r, uid);
  return { ok: true };
});

/**
 * Offers mode: a driver offers a fare (within the limits around the platform fare). The offer stands for a few
 * minutes; the passenger sees the offers with each driver's vehicle and reliability and picks one.
 */
export const rider_tripBid = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.tripId, "trip");
  await ensureRiderPhoto(uid);
  const [ts, us, ps, ls] = await Promise.all([tref(id).get(), db.doc(`users/${uid}`).get(), db.doc(`riderPresence/${uid}`).get(), db.doc(`riderLocations/${uid}`).get()]);
  const t = ts.data(), r = us.data();
  if (!t || t.status !== "SEARCHING" || t.mode !== "OFFERS" || !(t.notifiedRiders ?? []).includes(uid) || (t.declinedBy ?? []).includes(uid)) throw new HttpsError("failed-precondition", "This trip isn't taking offers from you now.");
  const mob = await loadMobility();
  const lsd = ls.data();
  const bidKm = lsd && isLL(lsd) && Date.now() - Number(lsd.lastAcceptedAt ?? 0) <= 15 * 60_000 ? metres(lsd as any, t.pickup) / 1000 : null;
  const p = tripDriverProblem(r, t, uid, Number(ps.get("activeCount") ?? 0), { cfg: mob, nowMs: Date.now() }) ?? reachProblem(bidKm, mob.pickupReach);
  if (p) throw new HttpsError("failed-precondition", p);
  const fare = Math.round(Number(req.data?.fareNgwee ?? t.proposedFareNgwee ?? t.platformFareNgwee));
  const bad = Md.fareOfferProblem(mob.booking, t.platformFareNgwee, fare, (n) => formatMoney(n, t.currency));
  if (bad) throw new HttpsError("invalid-argument", bad);
  const loc = ls.data();
  const etaMin = loc && isLL(loc) ? Math.max(1, Math.round((metres(loc as any, t.pickup) / 1000 / 22) * 60)) : null;
  const split = Md.splitFare(fare, t.fees.tariff.platformPct, Number(t.socialFundPct ?? 5));
  await db.doc(`trips/${id}/bids/${uid}`).set({ riderUid: uid, fareNgwee: fare, driverEarningsNgwee: split.driverEarningsNgwee, name: r?.fullName ?? "", plate: r?.vehicleDetails?.plate ?? null,
    vehicle: [r?.vehicle, r?.vehicleDetails?.make, r?.vehicleDetails?.model, r?.vehicleDetails?.colour].filter(Boolean).join(" "), photoUrl: r?.photoUrl ?? null,
    reliabilityScore: reliabilityScore(r?.reliability), completedTrips: Number((await db.doc(`riderWallets/${uid}`).get()).get("completedTrips") ?? 0), etaMin,
    atPassengerPrice: t.proposedFareNgwee != null && fare === t.proposedFareNgwee, expiresAtMs: Date.now() + mob.booking.offerTtlSec * 1000, at: FieldValue.serverTimestamp() });
  await notify(t.passengerUid, "New driver offer", `${r?.fullName ?? "A driver"} offers ${formatMoney(fare, t.currency)}${etaMin ? ` · ${etaMin} min away` : ""}.`, "TRIP_OFFER", `selo://trips/${id}`);
  return { ok: true, earningsNgwee: split.driverEarningsNgwee, expiresInSec: mob.booking.offerTtlSec };
});

/** The passenger's live offers (not expired), cheapest first. */
export const trip_offers = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  const now = Date.now();
  const bids = t.mode === "OFFERS" && t.status === "SEARCHING" ? (await db.collection(`trips/${id}/bids`).get()).docs.map((d) => d.data()).filter((x) => x.expiresAtMs > now) : [];
  return { offers: bids.sort((a, b) => a.fareNgwee - b.fareNgwee).map((x) => ({ riderUid: x.riderUid, fareNgwee: x.fareNgwee, name: x.name, plate: x.plate, vehicle: x.vehicle, photoUrl: x.photoUrl,
    reliabilityScore: x.reliabilityScore, completedTrips: x.completedTrips, etaMin: x.etaMin, expiresAtMs: x.expiresAtMs })), standardFareNgwee: t.platformFareNgwee ?? t.fees.fareNgwee, currency: t.currency };
});

/** The passenger picks an offer: that driver is assigned at that fare (checked again, in one transaction). */
export const trip_chooseOffer = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const driver = str(req.data?.riderUid, "driver");
  const mob = { cfg: await loadMobility(), nowMs: Date.now() };
  await ensureRiderPhoto(driver);
  const r = (await db.doc(`users/${driver}`).get()).data();
  const code = await riderCodeOf(driver, r);
  const t = await db.runTransaction(async (tx) => {
    const [ts, bs, ps] = await Promise.all([tx.get(tref(id)), tx.get(db.doc(`trips/${id}/bids/${driver}`)), tx.get(db.doc(`riderPresence/${driver}`))]);
    const t = ts.data(), bid = bs.data();
    if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
    if (t.status !== "SEARCHING" || t.mode !== "OFFERS" || t.riderUid) throw new HttpsError("failed-precondition", "This trip isn't taking offers now.");
    if ((t.declinedBy ?? []).includes(driver)) throw new HttpsError("failed-precondition", "That driver can't take the trip now. Choose another offer.");
    if (!bid || bid.expiresAtMs <= Date.now()) throw new HttpsError("failed-precondition", "That offer has expired. Choose another one.");
    const p = tripDriverProblem(r, t, driver, Number(ps.get("activeCount") ?? 0), mob);
    if (p) throw new HttpsError("failed-precondition", "That driver can't take the trip now. Choose another offer.");
    const split = Md.splitFare(bid.fareNgwee, t.fees.tariff.platformPct, Number(t.socialFundPct ?? 5));
    assignDriver(tx, id, t, driver, r, code, { fees: { ...t.fees, ...split }, agreedFareNgwee: bid.fareNgwee, chosenOfferAt: FieldValue.serverTimestamp() }, split.driverEarningsNgwee, "OFFER_CHOSEN");
    return { ...(t as Record<string, any>), fees: { ...t.fees, ...split } } as Record<string, any>;
  });
  await notify(driver, "Your offer was accepted", `Go to ${t.pickup.label}. Fare ${formatMoney(t.fees.fareNgwee, t.currency)}, paid when the passenger boards.`, "TRIP_OFFER_ACCEPTED", `selo://rider/trips/${id}`);
  await announceDriver(id, t, r, driver);
  return { ok: true, fareNgwee: t.fees.fareNgwee };
});

/** Trips offered to this driver right now (searching, not declined), plus the driver's own active trip. */
export const rider_tripOffers = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const [offered, mine] = await Promise.all([
    db.collection("trips").where("notifiedRiders", "array-contains", uid).where("status", "==", "SEARCHING").limit(10).get(),
    db.collection("trips").where("riderUid", "==", uid).where("status", "in", ["DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "IN_PROGRESS"]).limit(1).get(),
  ]);
  const docs = offered.docs.filter((d) => !(d.get("declinedBy") ?? []).includes(uid));
  const bids = docs.length ? await db.getAll(...docs.map((d) => db.doc(`trips/${d.id}/bids/${uid}`))) : [];
  const offers = docs.map((d, i) => ({ id: d.id, pickup: d.get("pickup.label"), dropoff: d.get("dropoff.label"),
    distanceKm: d.get("distanceKm"), seats: d.get("seats"), vehicleLabel: d.get("vehicleLabel"), currency: d.get("currency"), driverEarningsNgwee: d.get("fees.driverEarningsNgwee"),
    mode: d.get("mode") ?? "AUTO", standardFareNgwee: d.get("platformFareNgwee") ?? d.get("fees.fareNgwee"), proposedFareNgwee: d.get("proposedFareNgwee") ?? null,
    myOfferNgwee: bids[i]?.exists && bids[i].get("expiresAtMs") > Date.now() ? bids[i].get("fareNgwee") : null,
    stops: (d.get("stops") ?? []).map((x: any) => x.label), preferences: d.get("preferences") ?? [], scheduledForMs: d.get("scheduledForMs") ?? null }));
  return { offers, activeTripId: mine.empty ? null : mine.docs[0].id };
});

export const rider_declineTrip = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.tripId, "trip");
  await tref(id).update({ notifiedRiders: FieldValue.arrayRemove(uid), declinedBy: FieldValue.arrayUnion(uid) }).catch(() => undefined);
  return { ok: true };
});

/**
 * Driver withdraws before the trip starts: the trip goes back to searching (the passenger keeps their booking, with a
 * new PIN). Pay at boarding: before payment nothing was charged; after payment the payment is refunded in full and the
 * passenger pays the next driver at boarding. The reason feeds the driver's reliability record (safety, breakdown,
 * emergency and passenger no-show don't count against them).
 */
export const rider_withdrawTrip = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.tripId, "trip");
  const reason = cleanReason(req.data?.reason);
  const t = await db.runTransaction(async (tx) => {
    const t = (await tx.get(tref(id))).data();
    if (!t || t.riderUid !== uid) throw new HttpsError("not-found", "Trip not found.");
    if (!WITHDRAWABLE.includes(t.status)) throw new HttpsError("failed-precondition", "The trip has started.");
    const boarding = payAtOf(t) === "BOARDING";
    move(tx, id, t as any, "SEARCHING", { riderUid: null, riderName: null, riderMsisdn: null, plate: null, riderVehicle: null, riderPhotoUrl: null, riderCode: null,
      driverVerifiedAt: null, declinedBy: FieldValue.arrayUnion(uid), notifiedRiders: [], dispatchRound: 0, searchingSinceMs: Date.now(), withdrawReason: reason,
      ...(boarding ? { paymentStatus: "NOT_DUE", payRef: null, payDueByMs: null, paymentFailure: null, escrowStatus: null, paidRef: null, pinVerifiedAt: null } : {}) }, "DRIVER_WITHDREW", uid);
    freeDriver(tx, uid);
    tx.set(db.doc(`riderWallets/${uid}`), { pendingNgwee: FieldValue.increment(-t.fees.driverEarningsNgwee) }, { merge: true });
    tx.set(db.doc(`trips/${id}/private/boarding`), { pin: String(randomInt(0, 10_000)).padStart(4, "0"), attempts: 0 }, { merge: true }); // new driver, new PIN
    return t;
  });
  const paid = payAtOf(t) === "BOARDING" && moneyHeld(t);
  if (paid) await refundPayment(id, t.paidRef, "Your driver couldn't take the trip.", uid);
  await notify(t.passengerUid, "Finding another driver", `Your driver couldn't make it. We're finding you another one.${paid ? " Your payment is being refunded; you pay the new driver when they arrive." : ""}`, "TRIP_SEARCHING", `selo://trips/${id}`);
  await recordReliability(uid, { kind: "CANCEL", reason, afterPayment: paid }, { tripId: id });
  await offerTrip(id);
  return { ok: true, counted: !EXEMPT_REASONS.includes(reason) };
});

async function driverAt(uid: string, d: any) {
  if (isLL(d)) return { lat: Number(d.lat), lng: Number(d.lng) };
  const l = (await db.doc(`riderLocations/${uid}`).get()).data();
  return l && isLL(l) ? { lat: Number(l.lat), lng: Number(l.lng) } : null;
}

export const rider_tripArrived = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.tripId, "trip");
  const c = await loadTrips();
  const at = await driverAt(uid, req.data);
  const t0 = (await tref(id).get()).data();
  if (!t0 || t0.riderUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  if (!at || metres(at, t0.pickup) > c.arriveRadiusM) {
    // Marking arrival far from the pickup is recorded (repeated fake arrivals pause new requests).
    if (at && metres(at, t0.pickup) > Math.max(1000, 4 * c.arriveRadiusM)) {
      await tref(id).collection("timeline").add({ event: "ARRIVAL_REJECTED", by: uid, distanceM: Math.round(metres(at, t0.pickup)), at: FieldValue.serverTimestamp() });
      await recordReliability(uid, { kind: "FAKE_ARRIVAL" }, { tripId: id });
    }
    throw new HttpsError("failed-precondition", `You're not at the pickup yet (within ${c.arriveRadiusM} m).`);
  }
  const t = await db.runTransaction(async (tx) => {
    const t = (await tx.get(tref(id))).data();
    if (!t || t.riderUid !== uid) throw new HttpsError("not-found", "Trip not found.");
    move(tx, id, t as any, "DRIVER_ARRIVED", { arrivedAt: FieldValue.serverTimestamp() }, "DRIVER_ARRIVED", uid);
    return t;
  });
  await notify(t.passengerUid, "Your driver is here", `${t.riderName} · ${t.plate ?? ""}. Check the plate and ID, then give them your boarding PIN.`, "TRIP_DRIVER_ARRIVED", `selo://trips/${id}`);
  return { ok: true };
});

/**
 * The passenger tells the driver the 4-digit boarding PIN: the right passenger in the right car.
 * Pay at boarding: a correct PIN moves the trip to AWAITING_PAYMENT and asks the passenger to pay; the driver calls
 * this again once the payment is confirmed (PAYMENT_CONFIRMED) to start. No confirmed payment, no start.
 * Legacy trips (paid at booking) start on the PIN as before.
 */
export const rider_tripStart = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.tripId, "trip");
  const pin = String(req.data?.pin ?? "").replace(/\D/g, "");
  const mob = await loadMobility();
  const res = await db.runTransaction(async (tx) => {
    const [snap, priv] = await Promise.all([tx.get(tref(id)), tx.get(db.doc(`trips/${id}/private/boarding`))]);
    const t = snap.data();
    if (!t || t.riderUid !== uid) throw new HttpsError("not-found", "Trip not found.");
    const boarding = payAtOf(t) === "BOARDING";
    if (boarding && t.status === "AWAITING_PAYMENT") throw new HttpsError("failed-precondition", "Waiting for the passenger's payment. Don't start until it's confirmed.");
    if (boarding && t.status === "PAYMENT_CONFIRMED") {
      // The backend's own record of the held payment, never the app's word for it.
      if (!moneyHeld(t) || !t.paidRef) throw new HttpsError("failed-precondition", "The payment isn't confirmed yet.");
      move(tx, id, t as any, "IN_PROGRESS", { startedAt: FieldValue.serverTimestamp(), startedAtMs: Date.now() }, "TRIP_STARTED", uid);
      return { ok: true as const, started: true, t };
    }
    if (t.status !== "DRIVER_ARRIVED") throw new HttpsError("failed-precondition", "Mark that you've arrived first.");
    const attempts = Number(priv.get("attempts") ?? 0) + 1;
    if (attempts > BOARDING_PIN_ATTEMPTS) throw new HttpsError("resource-exhausted", "Too many wrong PINs. Ask the passenger to check the PIN in their app, or contact support.");
    if (priv.get("pin") !== pin) { tx.update(priv.ref, { attempts }); return { ok: false as const, left: BOARDING_PIN_ATTEMPTS - attempts }; }
    tx.update(priv.ref, { attempts, usedAt: FieldValue.serverTimestamp() });
    if (boarding) {
      move(tx, id, t as any, "AWAITING_PAYMENT", { pinVerifiedAt: FieldValue.serverTimestamp(), paymentStatus: "DUE", payDueByMs: Date.now() + mob.paymentTimeoutMin * 60_000 }, "PIN_VERIFIED", uid);
      return { ok: true as const, started: false, t };
    }
    move(tx, id, t as any, "IN_PROGRESS", { startedAt: FieldValue.serverTimestamp(), startedAtMs: Date.now() }, "TRIP_STARTED", uid);
    return { ok: true as const, started: true, t };
  });
  if (!res.ok) throw new HttpsError("permission-denied", `That PIN doesn't match. ${res.left} attempt${res.left === 1 ? "" : "s"} left.`);
  const t = res.t;
  if (!res.started) {
    if (t.bookedFor && t.payer === "PASSENGER") {
      // The traveller pays: the prompt goes straight to their phone (the booker can also pay from the app).
      const sent = await startPayment(id, t, t.walletMsisdn ?? t.bookedFor.msisdn, uid).then(() => true).catch(() => false);
      await smsTraveller(t, id, `SeloNaChipa: PIN checked. ${sent ? `Approve the ${formatMoney(t.fees.fareNgwee, t.currency)} mobile money prompt on your phone` : `Pay ${formatMoney(t.fees.fareNgwee, t.currency)}: ask the person who booked to send the payment`} to start the trip.`, "TRIP_PAY_NOW");
      await notify(t.passengerUid, "Passenger is paying", `PIN checked. ${t.bookedFor.name} ${sent ? "has a payment prompt" : "couldn't get a payment prompt"}; you can also pay from the trip screen.`, "TRIP_PAY_NOW", `selo://trips/${id}`);
    } else await notify(t.passengerUid, "Pay for your trip", `PIN checked. Pay ${formatMoney(t.fees.fareNgwee, t.currency)} now to start ${t.bookedFor ? "the" : "your"} trip; it's held safely until arrival.`, "TRIP_PAY_NOW", `selo://trips/${id}`);
    return { ok: true, status: "AWAITING_PAYMENT", payDueInMin: mob.paymentTimeoutMin };
  }
  await notify(t.passengerUid, "Trip started", `Share your trip link with someone you trust. SOS is on the trip screen if you need help.`, "TRIP_STARTED", `selo://trips/${id}`);
  if (t.shareWithContacts) await shareWithContacts(id, t).catch((e) => logger.warn("trip share sms", id, String(e)));
  return { ok: true, status: "IN_PROGRESS" };
});

/** Opted in at booking: each verified Guardian contact gets the live trip link once (within the Guardian SMS caps). */
async function shareWithContacts(id: string, t: any): Promise<number> {
  const G = await import("../guardian"), M = await import("../guardian/model");
  const gcfg = await G.loadGuardian();
  if (!M.guardianOn(gcfg, t.countryCode)) return 0;
  if (Number((await tref(id).get()).get("sharedWithContacts") ?? 0) > 0) return 0;   // each contact gets the link once
  const cs = (await db.collection(`users/${t.passengerUid}/guardianContacts`).where("status", "==", "verified").get()).docs;
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const userRef = db.doc(`guardianUsage/u_${t.passengerUid}_${day}`), platRef = db.doc(`guardianUsage/platform_${day}`);
  const n = await db.runTransaction(async (tx) => {
    const [us, pl] = await Promise.all([tx.get(userRef), tx.get(platRef)]);
    const n = M.smsAllowance(gcfg, { incident: 0, userToday: Number(us.get("sms") ?? 0), platformToday: Number(pl.get("sms") ?? 0) }, cs.length);
    if (n > 0) { tx.set(userRef, { sms: FieldValue.increment(n), uid: t.passengerUid, day }, { merge: true }); tx.set(platRef, { sms: FieldValue.increment(n), day }, { merge: true }); }
    return n;
  });
  const { sendSms } = await import("../sms");
  const text = `SeloNaChipa: ${t.passengerName || "Your contact"} started a trip with ${t.riderName ?? "a driver"}${t.plate ? ` (plate ${t.plate})` : ""} to ${t.dropoff.label}. Follow it live: ${base()}/r/${t.shareToken}`;
  for (const c of cs.slice(0, n)) await sendSms(c.get("phone"), text, { eventType: "TRIP_SHARE", referenceId: id });
  await tref(id).update({ sharedWithContacts: n });
  return n;
}

/** Driver ends the trip. At the destination the fare is released; elsewhere the passenger confirms (or it releases after the window). */
export const rider_tripEnd = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.tripId, "trip");
  const c = await loadTrips();
  const at = await driverAt(uid, req.data);
  const outcome = await db.runTransaction(async (tx) => {
    const t = (await tx.get(tref(id))).data();
    if (!t || t.riderUid !== uid) throw new HttpsError("not-found", "Trip not found.");
    if (t.status !== "IN_PROGRESS") throw new HttpsError("failed-precondition", "This trip isn't in progress.");
    const o = endOutcome(c, at, t.dropoff);
    move(tx, id, t as any, o, { endedAt: FieldValue.serverTimestamp(), endedAtMs: Date.now(), endLat: at?.lat ?? null, endLng: at?.lng ?? null,
      ...(o === "AWAITING_CONFIRMATION" ? { confirmBy: Timestamp.fromMillis(Date.now() + c.confirmHours * 3_600_000) } : {}) }, o === "COMPLETED" ? "ARRIVED" : "ENDED_AWAY_FROM_DESTINATION", uid);
    return { o, t };
  });
  await recordReliability(uid, { kind: "COMPLETE" }, { tripId: id });
  if (outcome.o === "COMPLETED") await releaseTrip(id, "destination");
  else await notify(outcome.t.passengerUid, "Did you arrive?", "Your driver ended the trip away from the destination. Confirm you arrived, or report a problem.", "TRIP_CONFIRM", `selo://trips/${id}`);
  return { status: outcome.o };
});

export const trip_confirmArrival = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  if (t.status !== "AWAITING_CONFIRMATION") throw new HttpsError("failed-precondition", "Nothing to confirm.");
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(tref(id))).data();
    if (cur?.status === "AWAITING_CONFIRMATION") move(tx, id, cur as any, "COMPLETED", { confirmedAt: FieldValue.serverTimestamp() }, "PASSENGER_CONFIRMED", uid);
  });
  await releaseTrip(id, "passenger");
  return { ok: true };
});

export const trip_reportIssue = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t || (t.passengerUid !== uid && t.riderUid !== uid)) throw new HttpsError("not-found", "Trip not found.");
  const text = String(req.data?.text ?? "").trim().slice(0, 800);
  if (text.length < 5) throw new HttpsError("invalid-argument", "Describe what happened.");
  await tref(id).update({ issue: { by: uid, text, at: FieldValue.serverTimestamp() }, ...(t.status === "AWAITING_CONFIRMATION" ? { releaseHold: true } : {}) });
  await tref(id).collection("timeline").add({ event: "ISSUE_REPORTED", by: uid, at: FieldValue.serverTimestamp() });
  await db.collection("opsAlerts").add({ type: "TRIP_ISSUE", tripId: id, uid, createdAt: FieldValue.serverTimestamp() });
  return { ok: true };
});

/** Fare → driver, platform fee, Social Fund; exactly once (escrow_releases guard). */
export async function releaseTrip(id: string, by: string) {
  await db.runTransaction(async (tx) => {
    const guard = db.doc(`escrow_releases/trip_${id}`);
    const [snap, g] = await Promise.all([tx.get(tref(id)), tx.get(guard)]);
    const t = snap.data();
    if (!t || g.exists || t.status !== "COMPLETED" || t.escrowStatus !== "HELD" || t.refundedInstead) return;
    const w = (await tx.get(db.doc(`riderWallets/${t.riderUid}`))).data() ?? {};
    const f = t.fees;
    const L = (leg: any, party: any, amount: number, extra: Record<string, unknown> = {}) => amount > 0 &&
      writeLedger(tx, { kind: "trip", orderId: id, type: "RELEASED", leg, party, amountNgwee: amount, by, ...extra });
    const before = Number(w.availableNgwee ?? 0);
    L("platform_fee", "platform", f.platformFeeNgwee);
    L("rider_earnings", "rider", f.driverEarningsNgwee, { partyUid: t.riderUid, balanceBefore: before, balanceAfter: before + f.driverEarningsNgwee });
    L("social_fund", "rider_social_fund", f.socialFundNgwee, { partyUid: t.riderUid });
    tx.set(db.doc(`riderWallets/${t.riderUid}`), { availableNgwee: before + f.driverEarningsNgwee, pendingNgwee: Math.max(0, Number(w.pendingNgwee ?? 0) - f.driverEarningsNgwee),
      socialFundNgwee: Number(w.socialFundNgwee ?? 0) + f.socialFundNgwee, lifetimeNgwee: Number(w.lifetimeNgwee ?? 0) + f.driverEarningsNgwee,
      completedTrips: FieldValue.increment(1), activeCount: Math.max(0, Number(w.activeCount ?? 1) - 1), todayNetNgwee: FieldValue.increment(f.driverEarningsNgwee), lastUpdated: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.doc(`riderPresence/${t.riderUid}`), { activeCount: FieldValue.increment(-1) }, { merge: true });
    tx.set(db.collection(`ledgers/${t.riderUid}/entries`).doc(), { type: "trip_credit", kind: "trip", orderId: id, gross: f.fareNgwee, platformFee: f.platformFeeNgwee,
      socialLevy: f.socialFundNgwee, net: f.driverEarningsNgwee, km: t.distanceKm, pickup: t.pickup.label, dropoff: t.dropoff.label, at: FieldValue.serverTimestamp() });
    tx.set(db.collection("socialFundTransactions").doc(), { riderUid: t.riderUid, kind: "trip", orderId: id, amountNgwee: f.socialFundNgwee, type: "CONTRIBUTION", at: FieldValue.serverTimestamp() });
    tx.set(db.doc(`platformRevenue/rev_release_trip_${id}`), { source: "trip_fees", kind: "trip", orderId: id, countryCode: t.countryCode, currency: t.currency,
      amountNgwee: f.platformFeeNgwee, breakdown: { platform_fee: f.platformFeeNgwee }, at: FieldValue.serverTimestamp() });
    tx.create(guard, { kind: "trip", orderId: id, riderUid: t.riderUid, riderEarningsNgwee: f.driverEarningsNgwee, by, at: FieldValue.serverTimestamp() });
    tx.update(tref(id), { escrowStatus: "RELEASED", riderPayoutStatus: "RELEASED", releasedAt: FieldValue.serverTimestamp(), releasedBy: by });
  });
  const t = (await tref(id).get()).data();
  if (t?.escrowStatus === "RELEASED") {
    await notify(t.riderUid, "Trip paid", `${formatMoney(t.fees.driverEarningsNgwee, t.currency)} added to your earnings.`, "TRIP_PAID", `selo://rider/trips/${id}`).catch(() => undefined);
    await notify(t.passengerUid, "You've arrived", "Thanks for riding with SeloNaChipa.", "TRIP_COMPLETED", `selo://trips/${id}`).catch(() => undefined);
  }
}

/* ------------------------------------------------------------------ public trip link */

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** /r/{token}: a shared trip or, when no trip has that token, a payment receipt (the app shares both under /r/). */
export const trip_view = onRequest(async (req, res) => {
  const token = String(req.path.split("/").pop() ?? "").slice(0, 40);
  const q = token ? await db.collection("trips").where("shareToken", "==", token).limit(1).get() : null;
  const t = q?.docs[0]?.data();
  if (!t) {
    const receipt = await (await import("../payments/receipts")).receiptPage(token);
    if (receipt) { res.set("Cache-Control", "private, max-age=300").set("X-Robots-Tag", "noindex").send(receipt); return; }
    res.status(404).set("Cache-Control", "no-store").send("This link has expired or isn't valid."); return;
  }
  const ended = t && ["COMPLETED", "CANCELLED", "NO_DRIVER"].includes(t.status);
  const endedMs = t?.timeline?.[t.status]?.toMillis?.() ?? 0;
  if (ended && Date.now() - endedMs > 6 * 3_600_000) { res.status(404).set("Cache-Control", "no-store").send("This trip link has expired."); return; }
  const live = t.riderUid && !ended ? (await db.doc(`riderLocations/${t.riderUid}`).get()).data() : null;
  const M = await import("../guardian/model"), G = await import("../guardian");
  const emergency = M.numbersLine(M.numbersFor(await G.loadGuardian(), t.countryCode));
  const label: Record<string, string> = { SEARCHING: "Finding a driver", DRIVER_ASSIGNED: "Driver on the way", DRIVER_ARRIVED: "Driver at pickup", IN_PROGRESS: "On the trip",
    AWAITING_CONFIRMATION: "Trip ended", COMPLETED: "Arrived", CANCELLED: "Cancelled", NO_DRIVER: "No driver found", PENDING_PAYMENT: "Booking",
    AWAITING_PAYMENT: "Driver at pickup", PAYMENT_CONFIRMED: "About to start" };
  const pos = live && isLL(live) ? `https://maps.google.com/?q=${Number(live.lat).toFixed(6)},${Number(live.lng).toFixed(6)}` : null;
  res.set("Cache-Control", "no-store").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${!ended ? '<meta http-equiv="refresh" content="20">' : ""}<meta name="robots" content="noindex"><title>Trip · SeloNaChipa</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px;background:#f4f4f6;color:#111}.c{max-width:480px;margin:auto;background:#fff;border-radius:16px;padding:20px}
.b{display:inline-block;border-radius:99px;padding:4px 12px;font-weight:800;color:#fff;background:${ended ? "#166534" : "#0F766E"}}a.btn{display:block;text-align:center;background:#0F766E;color:#fff;padding:14px;border-radius:12px;font-weight:800;text-decoration:none;margin-top:12px}.m{color:#6b7280;font-size:13px}</style></head>
<body><div class="c"><span class="b">${esc(label[t.status] ?? t.status)}</span><h2>${esc(t.passengerName)}</h2>
<p>${esc(t.pickup.label)} → <b>${esc(t.dropoff.label)}</b></p>
${t.riderName ? `<p>Driver <b>${esc(t.riderName)}</b>${t.plate ? ` · plate <b>${esc(t.plate)}</b>` : ""}${t.riderVehicle ? ` · ${esc(t.riderVehicle)}` : ""}</p>` : ""}
${pos ? `<a class="btn" href="${pos}">Open the car's location in Maps</a>` : ""}
<p class="m">If you think they're in danger: ${esc(emergency)} · SeloNaChipa support +260 978 070 734</p></div></body></html>`);
});

/* ------------------------------------------------------------------ schedules */

/** Every minute: re-offer searching trips, refund after the search limit, release unconfirmed trips, Guardian check-ins on overdue trips. */
export const scheduled_trips = onSchedule({ schedule: "every 1 minutes", secrets: [...SMS_SECRETS, LIPILA_API_KEY, SMS_API_KEY] }, async () => { await tripsTick(); });

export async function tripsTick(nowMs = Date.now()) {
  const c = await loadTrips(true);
  // Scheduled rides: a heads-up to nearby drivers about 30 min before dispatch (so someone is close), then offered
  // to drivers shortly before the pickup time. Nothing is charged until boarding, as for any ride.
  const scheduled = await db.collection("trips").where("status", "==", "SCHEDULED").where("dispatchAtMs", "<=", nowMs + 45 * 60_000).limit(200).get();
  for (const d of scheduled.docs) {
    const t = d.data();
    if (t.dispatchAtMs <= nowMs) {
      const moved = await db.runTransaction(async (tx) => {
        const cur = (await tx.get(d.ref)).data();
        if (cur?.status !== "SCHEDULED") return false;
        move(tx, d.id, cur as any, "SEARCHING", { searchingSinceMs: nowMs }, "SCHEDULED_DISPATCH");
        return true;
      });
      if (moved) { await notify(t.passengerUid, "Finding your driver", `Your ${t.bookedFor ? `ride for ${t.bookedFor.name}` : "scheduled ride"} is being offered to drivers now.`, "TRIP_SEARCHING", `selo://trips/${d.id}`).catch(() => undefined); await offerTrip(d.id); }
    } else if (!t.preAlertedAt && t.preAlertAtMs <= nowMs) {
      await d.ref.update({ preAlertedAt: FieldValue.serverTimestamp() });
      await preAlertDrivers(d.id, t).catch((e) => logger.warn("trip pre-alert", d.id, String(e)));
    }
  }
  const searching = await db.collection("trips").where("status", "==", "SEARCHING").limit(200).get();
  for (const d of searching.docs) {
    const t = d.data();
    // Searching since: the request (or a driver withdrawing); legacy trips from the payment.
    const since = Number(t.searchingSinceMs ?? 0) || (t.paidAt as Timestamp | undefined)?.toMillis() || (t.createdAt as Timestamp | undefined)?.toMillis() || nowMs;
    // A scheduled ride keeps searching until a little after its pickup time; others for the usual search time.
    const until = t.scheduledForMs ? Math.max(Number(t.searchUntilMs ?? 0), since + c.maxSearchMin * 60_000) : since + c.maxSearchMin * 60_000;
    if (nowMs >= until) {
      const moved = await db.runTransaction(async (tx) => { const cur = (await tx.get(d.ref)).data(); if (cur?.status !== "SEARCHING") return false; move(tx, d.id, cur as any, "NO_DRIVER", {}, "NO_DRIVER"); return true; });
      if (moved) {
        await refundTrip(d.id, "No driver was available.", "system");
        await notify(t.passengerUid, "No driver found this time",
          `Sorry, no driver was free near ${t.pickup.label}. ${payAtOf(t as any) === "BOARDING" ? "You weren't charged." : "Your fare is being refunded to your mobile money."} ` +
          "What you can do: try again in 10–15 minutes (drivers come online all the time), schedule the ride for a later time, choose another car type, " +
          "or send a parcel instead.", "TRIP_NO_DRIVER", `selo://trips/${d.id}`).catch(() => undefined);
      }
      continue;
    }
    const waveAt = (t.waveAt as Timestamp | undefined)?.toMillis() ?? 0;
    if (nowMs - waveAt >= 60_000) await offerTrip(d.id);
  }
  const waiting = await db.collection("trips").where("status", "==", "AWAITING_CONFIRMATION").limit(200).get();
  for (const d of waiting.docs) {
    const t = d.data();
    if (t.releaseHold || (t.confirmBy as Timestamp | undefined)?.toMillis()! > nowMs) continue;
    await db.runTransaction(async (tx) => { const cur = (await tx.get(d.ref)).data(); if (cur?.status === "AWAITING_CONFIRMATION" && !cur.releaseHold) move(tx, d.id, cur as any, "COMPLETED", {}, "AUTO_CONFIRMED"); });
    await releaseTrip(d.id, "auto_confirm");
  }
  // Pay at boarding: no payment within the window → the booking is released, nothing charged, the driver is free.
  // (A payment still being approved gets a short grace; if it lands afterwards it's refunded automatically.)
  const unpaid = await db.collection("trips").where("status", "==", "AWAITING_PAYMENT").limit(200).get();
  for (const d of unpaid.docs) {
    const t = d.data();
    if (!t.payDueByMs || t.payDueByMs > nowMs) continue;
    if (t.paymentStatus === "PENDING" && nowMs - Number(t.payRequestedAtMs ?? 0) < 120_000) continue;
    const done = await db.runTransaction(async (tx) => {
      const cur = (await tx.get(d.ref)).data();
      if (cur?.status !== "AWAITING_PAYMENT" || !cur.payDueByMs || cur.payDueByMs > nowMs) return null;
      move(tx, d.id, cur as any, "CANCELLED", { cancelledBy: "system", cancelReason: "PAYMENT_TIMEOUT", paymentStatus: "TIMED_OUT", payRef: null }, "PAYMENT_TIMEOUT");
      if (cur.riderUid) { freeDriver(tx, cur.riderUid); tx.set(db.doc(`riderWallets/${cur.riderUid}`), { pendingNgwee: FieldValue.increment(-cur.fees.driverEarningsNgwee) }, { merge: true }); }
      return cur;
    });
    if (!done) continue;
    await notify(done.passengerUid, "Booking released", "The payment wasn't completed in time, so the trip was cancelled. Nothing was charged.", "TRIP_CANCELLED", `selo://trips/${d.id}`).catch(() => undefined);
    if (done.riderUid) await notify(done.riderUid, "Trip cancelled", "The passenger didn't pay in time. You're free for new requests.", "TRIP_CANCELLED", `selo://rider/trips/${d.id}`).catch(() => undefined);
  }
  // Paid but never started: flag it for operations once (the driver can still withdraw, which refunds the passenger).
  const paidIdle = await db.collection("trips").where("status", "==", "PAYMENT_CONFIRMED").limit(200).get();
  for (const d of paidIdle.docs) {
    const t = d.data();
    const paidMs = (t.paidAt as Timestamp | undefined)?.toMillis() ?? nowMs;
    if (t.notStartedAlertAt || nowMs - paidMs < 15 * 60_000) continue;
    await d.ref.update({ notStartedAlertAt: FieldValue.serverTimestamp() });
    await db.collection("opsAlerts").add({ type: "TRIP_PAID_NOT_STARTED", tripId: d.id, riderUid: t.riderUid ?? null, passengerUid: t.passengerUid, createdAt: FieldValue.serverTimestamp() });
  }
  const running = await db.collection("trips").where("status", "==", "IN_PROGRESS").limit(300).get();
  for (const d of running.docs) {
    const t = d.data();
    if (t.overdueAt || !t.startedAtMs) continue;
    if (nowMs - t.startedAtMs < overdueAfterMin(c, Number(t.etaMin ?? 20)) * 60_000) continue;
    await d.ref.update({ overdueAt: FieldValue.serverTimestamp() });
    await journeyCheckIn(d.id, t).catch((e) => logger.warn("trip check-in", d.id, String(e)));
  }  // Carpool seat holds, payment windows, drop-off confirmations and stale journeys.
  await (await import("./carpool")).carpoolTick(nowMs).catch((e) => logger.warn("carpool tick", String(e)));
}

/**
 * Predictive positioning for a scheduled ride: online drivers in the city who could take it get one heads-up with the
 * pickup area and time, so a driver is nearby when it is offered. They don't commit to anything.
 */
async function preAlertDrivers(id: string, t: any) {
  const mob = { cfg: await loadMobility(), nowMs: Date.now() };
  const online = await db.collection("riderPresence").where("isOnline", "==", true).limit(300).get();
  const ids = online.docs.map((r) => r.id).filter((u) => u !== t.passengerUid);
  if (!ids.length) return;
  const [areas, users] = await Promise.all([db.getAll(...ids.map((u) => db.doc(`riderAreas/${u}`))), db.getAll(...ids.map((u) => db.doc(`users/${u}`)))]);
  const ok = ids.filter((u, i) => areas[i]?.get("cityId") === t.cityId && !tripDriverProblem(users[i]?.data(), t, u, 0, mob)).slice(0, 15);
  const at = new Date(t.scheduledForMs).toLocaleTimeString("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit" });
  await Promise.all(ok.map((u) => notify(u, "Scheduled ride coming up", `A ${t.vehicleLabel} ride from ${t.pickup.label} at ${at}. It's offered to drivers nearby about ${mob.cfg.booking.dispatchLeadMin} minutes before.`, "TRIP_PREALERT", "selo://rider/trips")));
  await tref(id).update({ preAlerted: ok.length });
}

/** A trip running far past its estimate: ask the passenger, and put a level-1 check-in on the Command Centre board. */
async function journeyCheckIn(id: string, t: any) {
  await notify(t.passengerUid, "Is everything OK?", "Your trip is taking much longer than expected. Tap to tell us you're fine, or press SOS.", "TRIP_CHECKIN", `selo://trips/${id}`);
  const G = await import("../guardian"), M = await import("../guardian/model");
  if (!M.guardianOn(await G.loadGuardian(), t.countryCode)) return;
  const live = (await db.doc(`riderLocations/${t.riderUid}`).get()).data();
  const ref = db.collection("sosAlerts").doc();
  await ref.set({ uid: t.passengerUid, role: t.passengerRole ?? null, name: t.passengerName ?? "", msisdn: t.passengerMsisdn ?? null, countryCode: t.countryCode,
    chain: [`country:${t.countryCode}`, ...(t.cityId ? [`city:${t.cityId}`] : [])], cityId: t.cityId ?? null, riderUid: null, riderName: t.passengerName ?? "", riderMsisdn: t.passengerMsisdn ?? "",
    kind: "journey_check", silent: false, level: 1, state: "open", status: "OPEN", token: randomBytes(16).toString("base64url"), linkRevoked: false,
    lat: live?.lat ?? null, lng: live?.lng ?? null, tripId: id, trip: { id, passengerUid: t.passengerUid, riderUid: t.riderUid, driver: t.riderName, plate: t.plate, vehicle: t.riderVehicle ?? null },
    note: `Trip running past its estimate (${t.etaMin} min).`, source: "trip", contactNotified: false, contactsNotified: 0, smsSent: 0, guardian: true,
    purpose: "Passenger safety check on an overdue trip (Data Protection Act 2021).", createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  await ref.collection("events").add({ type: "raised", kind: "journey_check", by: "system", source: "trip_overdue", at: FieldValue.serverTimestamp() });
  await tref(id).update({ checkInIncidentId: ref.id });
}

/** Passenger answers the check-in: "I'm fine" closes it. */
export const trip_checkInOk = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.tripId, "trip");
  const t = (await tref(id).get()).data();
  if (!t || t.passengerUid !== uid) throw new HttpsError("not-found", "Trip not found.");
  if (t.checkInIncidentId) {
    const ref = db.doc(`sosAlerts/${t.checkInIncidentId}`);
    const a = (await ref.get()).data();
    if (a && a.state === "open" && a.kind === "journey_check") {
      await ref.update({ state: "resolved", status: "SAFE", resolution: "user_safe", closedAt: FieldValue.serverTimestamp(), closedAtMs: Date.now() });
      await ref.collection("events").add({ type: "user_safe", by: "user", at: FieldValue.serverTimestamp() });
    }
  }
  await tref(id).collection("timeline").add({ event: "CHECKIN_OK", by: uid, at: FieldValue.serverTimestamp() });
  return { ok: true };
});

/* ------------------------------------------------------------------ back office */

export const admin_trips = onCall(async (req) => {
  const { requireScopedAdmin, inScope } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req, "operations", "support", "dispatcher", "finance");
  const status = typeof req.data?.status === "string" ? req.data.status : null;
  const q = status ? db.collection("trips").where("status", "==", status).limit(200) : db.collection("trips").orderBy("createdAt", "desc").limit(200);
  const snap = await q.get();
  return { trips: snap.docs.filter((d) => inScope(a.scope, [`country:${d.get("countryCode") ?? "ZM"}`, ...(d.get("cityId") ? [`city:${d.get("cityId")}`] : [])])).map((d) => {
    const t = d.data();
    return { id: d.id, status: t.status, passengerName: t.passengerName, riderName: t.riderName, plate: t.plate, vehicleLabel: t.vehicleLabel, pickup: t.pickup?.label, dropoff: t.dropoff?.label,
      distanceKm: t.distanceKm, fareNgwee: t.fees?.fareNgwee, currency: t.currency, escrowStatus: t.escrowStatus ?? null, issue: t.issue?.text ?? null, overdue: !!t.overdueAt,
      driverVerified: !!t.driverVerifiedAt, createdAtMs: t.createdAt?.toMillis?.() ?? null };
  }) };
});

/** Staff settle a trip with a problem: release the fare to the driver, or refund the passenger. Audited. */
export const admin_trip_settle = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "operations", "finance");
  const id = str(req.data?.tripId, "trip");
  const action = req.data?.action === "refund" ? "refund" : "release";
  const reason = String(req.data?.reason ?? "").trim();
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give the reason (it's kept on the trip and in the audit log).");
  const t = (await tref(id).get()).data();
  if (!t) throw new HttpsError("not-found", "Trip not found.");
  if (t.escrowStatus !== "HELD") throw new HttpsError("failed-precondition", "This trip's money is already settled.");
  if (action === "release") {
    if (!["IN_PROGRESS", "AWAITING_CONFIRMATION"].includes(t.status)) throw new HttpsError("failed-precondition", "Only a started trip can be released.");
    await db.runTransaction(async (tx) => { const cur = (await tx.get(tref(id))).data()!; move(tx, id, cur as any, "COMPLETED", { settledBy: a.email, settleReason: reason }, "ADMIN_RELEASED", a.email); });
    await releaseTrip(id, a.email || a.uid);
  } else {
    await db.runTransaction(async (tx) => {
      const cur = (await tx.get(tref(id))).data()!;
      if (cur.escrowStatus !== "HELD") throw new HttpsError("failed-precondition", "This trip's money is already settled.");
      // A started trip can't go back: it is closed as completed, with the fare refunded instead of released.
      const to: TripState = cur.status === "IN_PROGRESS" || cur.status === "AWAITING_CONFIRMATION" ? "COMPLETED" : "CANCELLED";
      move(tx, id, cur as any, to, { settledBy: a.email, settleReason: reason, refundedInstead: true, releaseHold: true, ...(to === "CANCELLED" ? { cancelledBy: "admin" } : {}) }, "ADMIN_REFUND", a.email);
      if (cur.riderUid) { freeDriver(tx, cur.riderUid); tx.set(db.doc(`riderWallets/${cur.riderUid}`), { pendingNgwee: FieldValue.increment(-cur.fees.driverEarningsNgwee) }, { merge: true }); }
    });
    await refundTrip(id, reason, a.email || a.uid);
  }
  await audit(a, `trip.${action}`, `trips/${id}`, { status: t.status, escrow: t.escrowStatus }, { reason });
  return { ok: true };
});

export const admin_trip_config = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "finance");
  const before = await loadTrips(true);
  if (!req.data?.set) {
    // The default prices (from the vehicle tariff) Zambia uses while no ride prices are saved, for the back office to show.
    const { defaultRides } = await import("./model");
    return { config: before, defaults: { ZM: defaultRides(await defaultTariffFor((await loadConfig()) as Record<string, any>)) } };
  }
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin changes passenger trip settings.");
  const next = mergeTrips({ ...before, ...req.data.set });
  const turnedOn = [...Object.entries(next.countries).filter(([cc, on]) => on && !before.countries[cc]).map(([cc]) => cc),
    ...Object.entries(next.areas).filter(([k, on]) => on && before.areas[k] !== true).map(([k]) => k)];
  if ((turnedOn.length || (next.enabled && !before.enabled)) && String(req.data?.confirm ?? "") !== "TURN ON")
    throw new HttpsError("failed-precondition", "Turning passenger trips on is a production change. Type TURN ON to confirm.");
  // Ride prices are checked for every country that has them (and are required where trips are on).
  // A city or zone switched on needs its country's prices too (the city's country comes from the area hierarchy; Zambia otherwise).
  const g = await (await import("../geozones/store")).geoData().catch(() => null);
  const provCountry = new Map((g?.provinces ?? []).map((p) => [p.id, p.countryCode]));
  const cityCountry: Record<string, string> = {};
  for (const x of g?.cities ?? []) cityCountry[`city:${x.id}`] = provCountry.get(x.provinceId) ?? "ZM";
  for (const z of g?.zones ?? []) cityCountry[`zone:${z.id}`] = cityCountry[`city:${z.cityId}`] ?? "ZM";
  for (const p of g?.provinces ?? []) cityCountry[`province:${p.id}`] = p.countryCode ?? "ZM";
  for (const k of Object.keys(next.areas)) if (!k.startsWith("country:") && !cityCountry[k]) cityCountry[k] = "ZM";
  const tariff = await defaultTariffFor((await loadConfig()) as Record<string, any>);
  for (const cc of new Set([...countriesWithRidesOn(next, cityCountry), ...Object.keys(next.rides)])) {
    const p = tripsProblems(next, cc, tariff);
    if (p.length) throw new HttpsError("invalid-argument", p[0]);
  }
  await db.doc(TRIPS_REF).set({ ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email });
  _clearTripsCache();
  await audit(a, "trips.config", TRIPS_REF, before, next);
  return { config: next };
});
export { org_mobilitySettings, org_rideStatement } from "./business";
export { carpool_publish, carpool_priceCap, carpool_search, carpool_book, carpool_respond, carpool_cancelSeat, carpool_arrived, carpool_verifyPin, carpool_pay, carpool_board,
  carpool_noShow, carpool_drop, carpool_confirm, carpool_reportIssue, carpool_cancelJourney, carpool_completeJourney, carpool_get, carpool_mine, admin_carpools, admin_carpoolSettle, onCarpoolCollection } from "./carpool";
