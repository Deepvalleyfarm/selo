/**
 * Carpooling (PRD §6), on the trip engine's rules: approved car drivers publish a journey (route, departure, seats,
 * price per seat within a cap); passengers find journeys that fit their trip without an unreasonable detour and request
 * seats. Seats are held in a transaction (no overbooking); the driver accepts or rejects each request.
 *
 * Every seat is its own booking with its own boarding PIN, its own pay-at-boarding mobile money payment and its own
 * escrow: SEAT  REQUESTED → ACCEPTED → (driver at pickup) ARRIVED → (PIN) AWAITING_PAYMENT → (paid) PAID → BOARDED →
 * (driver at the drop-off) COMPLETED, fare released to the driver for that seat only. Another passenger finishing
 * releases nothing for anyone else.
 *
 *   carpoolJourneys/{id}                driver, route, departure, seats left, price per seat, stops of held seats
 *   carpoolSeats/{id}                   one passenger's booking (seats, pickup, drop-off, fare, state, payment)
 *   carpoolSeats/{id}/private/boarding  the passenger's PIN
 *   carpoolSeats/{id}/payments/{ref}    payment attempts (SELO-COL-CPL-{seatId}-P{n})
 *
 * Off everywhere until a Super Admin switches carpooling on for a country (AUTHORISE), after passenger rides are proven.
 */
import { randomBytes, randomInt } from "node:crypto";
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { LIPILA_API_KEY, MAPS_API_KEY, SMS_API_KEY, SMS_SECRETS, db, loadConfig } from "../config";
import { collectionFailureReason, operatorLabel } from "../domain";
import { disburse } from "../escrow";
import { routeDistance } from "../geo";
import { writeLedger } from "../ledger";
import { lipila } from "../lipila";
import { formatMoney } from "../country/commerce";
import { audit, notify, requireAdmin, requireUser, str } from "../util";
import { loadMobility, recordReliability } from "../mobility";
import { reliabilityScore, serviceProblem } from "../mobility/model";
import { metres, tripFare } from "./model";
import * as Md from "./modes";

const PAY = { secrets: [...SMS_SECRETS, SMS_API_KEY, LIPILA_API_KEY, MAPS_API_KEY] };
const jref = (id: string) => db.doc(`carpoolJourneys/${id}`);
const sref = (id: string) => db.doc(`carpoolSeats/${id}`);
const isLL = (v: any) => !!v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng)) && Math.abs(Number(v.lat)) <= 90 && Math.abs(Number(v.lng)) <= 180;
const newId = (p: string) => `${p}-${randomBytes(4).readUInt32BE(0).toString(36).toUpperCase().padStart(7, "0").slice(0, 7)}`;

/** Move a seat along its state machine (inside the caller's transaction). */
function moveSeat(tx: Transaction, id: string, s: { status: Md.SeatState }, to: Md.SeatState, extra: Record<string, unknown> = {}, by = "system") {
  if (!Md.canMoveSeat(s.status, to)) throw new HttpsError("failed-precondition", `This seat can't go from ${s.status} to ${to}.`);
  tx.update(sref(id), { status: to, [`timeline.${to}`]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...extra });
  tx.set(db.collection(`carpoolSeats/${id}/timeline`).doc(), { from: s.status, to, by, at: FieldValue.serverTimestamp() });
}
/** Give the seats back on the journey and drop this booking's stops. */
function freeSeats(tx: Transaction, s: any) {
  tx.update(jref(s.journeyId), { seatsLeft: FieldValue.increment(s.seats), stops: FieldValue.arrayRemove(...stopsOf(s)), updatedAt: FieldValue.serverTimestamp() });
}
const stopsOf = (s: any) => [{ seatId: s.id, kind: "pickup", lat: s.pickup.lat, lng: s.pickup.lng }, { seatId: s.id, kind: "dropoff", lat: s.dropoff.lat, lng: s.dropoff.lng }];

/** Ordinary (cheapest car) solo fare for the journey in this country: the base of the price-per-seat cap. */
async function soloFare(cc: string, km: number) {
  const { loadTrips } = await import("./index");
  const c = await loadTrips();
  const cfg = await loadConfig();
  const { effectiveRides, defaultTariffFor } = await import("./model");
  const rides = effectiveRides(c, cc, await defaultTariffFor(cfg as Record<string, any>)).rides;
  const ride = rides.find((r) => r.id === "ordinary" && r.active) ?? rides.find((r) => r.active);
  if (!ride) throw new HttpsError("failed-precondition", "Ride prices aren't set in this country yet, so carpool prices can't be checked.");
  return { fare: tripFare(ride, km, Number((cfg as any).socialFundPct ?? 5)).fareNgwee, platformPct: ride.platformPct, socialFundPct: Number((cfg as any).socialFundPct ?? 5) };
}
async function currencyOf(cc: string) {
  if (cc === "ZM") return "ZMW";
  return (await (await import("../country/local")).localContext(cc))?.currency ?? "ZMW";
}

/* ------------------------------------------------------------------ driver: journeys */

/** Publish a journey: origin, destination, departure, seats (within the car's capacity), price per seat (within the cap). */
export const carpool_publish = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const d = req.data ?? {};
  const r = (await db.doc(`users/${uid}`).get()).data();
  const mob = await loadMobility();
  const now = Date.now();
  const p = serviceProblem(r as any, "carpool", mob, now);
  if (p) throw new HttpsError("failed-precondition", p);
  const cc = String(r!.countryCode ?? "ZM");
  const { place } = await import("./index");
  const origin = await place(d.origin, "start", cc), destination = await place(d.destination, "destination", cc);
  const departAtMs = Number(d.departAtMs);
  if (!Number.isFinite(departAtMs) || departAtMs < now + 15 * 60_000 || departAtMs > now + 7 * 86_400_000) throw new HttpsError("invalid-argument", "Choose a departure between 15 minutes and 7 days from now.");
  const cap = Md.CARPOOL_MAX_SEATS[String(r!.vehicle)] ?? 0;
  const seats = Math.round(Number(d.seats));
  if (!cap) throw new HttpsError("failed-precondition", "Carpooling is for cars and SUVs.");
  if (!(seats >= 1 && seats <= cap)) throw new HttpsError("invalid-argument", `Offer 1–${cap} seats.`);
  const open = await db.collection("carpoolJourneys").where("driverUid", "==", uid).where("status", "in", ["OPEN", "DEPARTED"]).limit(1).get();
  if (!open.empty) throw new HttpsError("failed-precondition", "Finish or cancel your current carpool journey first.");
  const route = await routeDistance(origin, destination);
  const solo = await soloFare(cc, route.distanceKm);
  const maxPrice = Md.maxSeatPrice(solo.fare, mob.carpoolRules);
  const price = Math.round(Number(d.pricePerSeatNgwee));
  const currency = await currencyOf(cc);
  if (!(price >= 100 && price <= maxPrice)) throw new HttpsError("invalid-argument", `Price per seat must be between ${formatMoney(100, currency)} and ${formatMoney(maxPrice, currency)} for this journey.`);
  const id = newId("CPJ");
  await jref(id).create({ driverUid: uid, driverName: r!.fullName ?? "", driverMsisdn: r!.msisdn ?? null, plate: r!.vehicleDetails?.plate ?? null,
    vehicle: [r!.vehicle, r!.vehicleDetails?.make, r!.vehicleDetails?.model, r!.vehicleDetails?.colour].filter(Boolean).join(" "), riderCode: r!.riderCode ?? null,
    countryCode: cc, currency, origin, destination, distanceKm: Math.round(route.distanceKm * 10) / 10, etaMin: Math.ceil(route.durationMin), departAtMs,
    seatsTotal: seats, seatsLeft: seats, pricePerSeatNgwee: price, maxPriceNgwee: maxPrice, platformPct: solo.platformPct, socialFundPct: solo.socialFundPct,
    stops: [], status: "OPEN", note: String(d.note ?? "").slice(0, 200), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  return { journeyId: id, maxPriceNgwee: maxPrice };
});

/** Price cap for a planned journey (so the app can show it before publishing). */
export const carpool_priceCap = onCall({ secrets: [...SMS_SECRETS, MAPS_API_KEY] }, async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const r = (await db.doc(`users/${uid}`).get()).data();
  const cc = String(r?.countryCode ?? "ZM");
  const { place } = await import("./index");
  const a = await place(req.data?.origin, "start", cc), b = await place(req.data?.destination, "destination", cc);
  const route = await routeDistance(a, b);
  const solo = await soloFare(cc, route.distanceKm);
  const mob = await loadMobility();
  return { distanceKm: Math.round(route.distanceKm * 10) / 10, maxPriceNgwee: Md.maxSeatPrice(solo.fare, mob.carpoolRules), currency: await currencyOf(cc),
    maxSeats: Md.CARPOOL_MAX_SEATS[String(r?.vehicle)] ?? 0, problem: serviceProblem(r as any, "carpool", mob, Date.now()) };
});

/* ------------------------------------------------------------------ passenger: find and book */

/** Journeys that fit: same country, departing in the window, enough seats, pickup before drop-off, detour within limits. */
export const carpool_search = onCall(async (req) => {
  const { uid } = requireUser(req);
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(u.countryCode ?? "ZM");
  const mob = await loadMobility();
  if (mob.carpool[cc] !== true) throw new HttpsError("failed-precondition", "Carpooling isn't available here yet.");
  if (!isLL(req.data?.pickup) || !isLL(req.data?.dropoff)) throw new HttpsError("invalid-argument", "Choose your pickup and destination.");
  const pickup = { lat: Number(req.data.pickup.lat), lng: Number(req.data.pickup.lng) }, dropoff = { lat: Number(req.data.dropoff.lat), lng: Number(req.data.dropoff.lng) };
  const seats = Math.max(1, Math.min(6, Math.round(Number(req.data?.seats) || 1)));
  const now = Date.now();
  const from = Math.max(now, Number(req.data?.departFromMs) || now), to = Math.min(now + mob.carpoolRules.searchHours * 3_600_000, Number(req.data?.departToMs) || Infinity);
  const snap = await db.collection("carpoolJourneys").where("countryCode", "==", cc).where("status", "==", "OPEN").where("departAtMs", ">=", from).where("departAtMs", "<=", to).limit(200).get();
  const out = [];
  for (const d of snap.docs) {
    const j = d.data();
    if (j.driverUid === uid || j.seatsLeft < seats) continue;
    const fit = Md.carpoolFit({ origin: j.origin, destination: j.destination, stops: j.stops ?? [] }, pickup, dropoff, mob.carpoolRules);
    if (!fit.ok) continue;
    out.push({ journeyId: d.id, driverName: j.driverName, vehicle: j.vehicle, plate: j.plate, origin: j.origin.label, destination: j.destination.label, departAtMs: j.departAtMs,
      seatsLeft: j.seatsLeft, pricePerSeatNgwee: j.pricePerSeatNgwee, fareNgwee: j.pricePerSeatNgwee * seats, currency: j.currency, detourKm: fit.detourKm,
      // Other passengers' stops along the way (locations only, never who they are).
      stops: (j.stops ?? []).length / 2 });
  }
  const users = out.length ? await db.getAll(...out.map((o) => db.doc(`users/${snap.docs.find((d) => d.id === o.journeyId)!.get("driverUid")}`))) : [];
  return { journeys: out.map((o, i) => ({ ...o, reliabilityScore: reliabilityScore(users[i]?.get("reliability")) })).sort((a, b) => a.departAtMs - b.departAtMs || a.detourKm - b.detourKm) };
});

/** Request seats: held now (in a transaction, so the car is never overbooked) until the driver answers. Nothing is charged. */
export const carpool_book = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(u.countryCode ?? "ZM");
  const mob = await loadMobility();
  if (mob.carpool[cc] !== true) throw new HttpsError("failed-precondition", "Carpooling isn't available here yet.");
  const journeyId = str(req.data?.journeyId, "journey");
  const seats = Math.max(1, Math.min(6, Math.round(Number(req.data?.seats) || 1)));
  const { place } = await import("./index");
  const pickup = await place(req.data?.pickup, "pickup", cc), dropoff = await place(req.data?.dropoff, "destination", cc);
  const id = newId("CPS");
  const pin = String(randomInt(0, 10_000)).padStart(4, "0");
  const now = Date.now();
  const mine = db.collection("carpoolSeats").where("journeyId", "==", journeyId).where("passengerUid", "==", uid).where("status", "in", Md.SEAT_HOLDING);
  const j = await db.runTransaction(async (tx) => {
    const [js, ms] = await Promise.all([tx.get(jref(journeyId)), tx.get(mine)]);
    const j = js.data();
    if (!j || j.countryCode !== cc) throw new HttpsError("not-found", "Journey not found.");
    if (j.status !== "OPEN" || j.departAtMs <= now) throw new HttpsError("failed-precondition", "This journey isn't taking bookings any more.");
    if (j.driverUid === uid) throw new HttpsError("failed-precondition", "You can't book your own journey.");
    if (!ms.empty) throw new HttpsError("already-exists", "You already have seats on this journey.");
    if (j.seatsLeft < seats) throw new HttpsError("resource-exhausted", j.seatsLeft ? `Only ${j.seatsLeft} seat${j.seatsLeft === 1 ? "" : "s"} left.` : "This journey is full.");
    const fit = Md.carpoolFit({ origin: j.origin, destination: j.destination, stops: j.stops ?? [] }, pickup, dropoff, mob.carpoolRules);
    if (!fit.ok) throw new HttpsError("failed-precondition", fit.reason);
    const fees = Md.splitFare(j.pricePerSeatNgwee * seats, j.platformPct, j.socialFundPct);
    const seat = { id, journeyId, driverUid: j.driverUid, passengerUid: uid, passengerName: u.fullName ?? "", passengerMsisdn: u.msisdn ?? null, countryCode: cc, currency: j.currency,
      seats, pickup, dropoff, detourKm: fit.detourKm, fees, status: "REQUESTED", holdUntilMs: now + mob.carpoolRules.holdMin * 60_000, payAttempts: 0, payRef: null,
      paymentStatus: "NOT_DUE", escrowStatus: null, departAtMs: j.departAtMs, timeline: { REQUESTED: FieldValue.serverTimestamp() },
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
    tx.create(sref(id), seat);
    tx.set(db.doc(`carpoolSeats/${id}/private/boarding`), { passengerUid: uid, pin, attempts: 0 });
    tx.update(jref(journeyId), { seatsLeft: FieldValue.increment(-seats), stops: FieldValue.arrayUnion(...stopsOf(seat)), updatedAt: FieldValue.serverTimestamp() });
    return j;
  });
  await notify(j.driverUid, "Carpool seat request", `${u.fullName ?? "A passenger"} wants ${seats} seat${seats === 1 ? "" : "s"}: ${pickup.label} → ${dropoff.label}. Answer within ${mob.carpoolRules.holdMin} minutes.`, "CARPOOL_REQUEST", `selo://rider/carpool/${journeyId}`);
  return { seatId: id, fareNgwee: j.pricePerSeatNgwee * seats, currency: j.currency, holdMin: mob.carpoolRules.holdMin };
});

/** Driver accepts or rejects a seat request (a rejection gives the seats back). */
export const carpool_respond = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.seatId, "seat");
  const accept = req.data?.accept === true;
  const s = await db.runTransaction(async (tx) => {
    const s = (await tx.get(sref(id))).data();
    if (!s || s.driverUid !== uid) throw new HttpsError("not-found", "Request not found.");
    if (s.status !== "REQUESTED" || s.holdUntilMs <= Date.now()) throw new HttpsError("failed-precondition", "This request has expired.");
    moveSeat(tx, id, s as any, accept ? "ACCEPTED" : "REJECTED", {}, uid);
    if (!accept) freeSeats(tx, s);
    return s;
  });
  await notify(s.passengerUid, accept ? "Carpool seat confirmed" : "Carpool request declined",
    accept ? `Be at ${s.pickup.label} on time. Nothing is charged until you board.` : "The driver couldn't take you. Search again for another journey.", "CARPOOL_SEAT", `selo://carpool/${id}`);
  return { ok: true };
});

/** Passenger cancels (before boarding): seats go back; a payment already held is refunded in full. */
export const carpool_cancelSeat = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.seatId, "seat");
  const s = await db.runTransaction(async (tx) => {
    const s = (await tx.get(sref(id))).data();
    if (!s || s.passengerUid !== uid) throw new HttpsError("not-found", "Booking not found.");
    if (!Md.SEAT_CANCELLABLE.includes(s.status)) throw new HttpsError("failed-precondition", "You've boarded; this booking can't be cancelled now.");
    moveSeat(tx, id, s as any, "CANCELLED", { cancelledBy: "passenger" }, uid);
    freeSeats(tx, s);
    return s;
  });
  if (s.status === "PAID" && s.paidRef) await refundSeatPayment(id, s.paidRef, "You cancelled your carpool seat.", uid);
  await notify(s.driverUid, "Carpool seat cancelled", `${s.passengerName || "A passenger"} cancelled.`, "CARPOOL_SEAT", `selo://rider/carpool/${s.journeyId}`);
  return { ok: true };
});

/* ------------------------------------------------------------------ boarding, payment, drop-off */

/** Driver at this passenger's pickup (within the arrival radius). */
export const carpool_arrived = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.seatId, "seat");
  const { loadTrips } = await import("./index");
  const c = await loadTrips();
  const loc = isLL(req.data) ? { lat: Number(req.data.lat), lng: Number(req.data.lng) } : (await db.doc(`riderLocations/${uid}`).get()).data();
  const s0 = (await sref(id).get()).data();
  if (!s0 || s0.driverUid !== uid) throw new HttpsError("not-found", "Booking not found.");
  if (!loc || !isLL(loc) || metres(loc as any, s0.pickup) > c.arriveRadiusM) throw new HttpsError("failed-precondition", `You're not at this passenger's pickup yet (within ${c.arriveRadiusM} m).`);
  await db.runTransaction(async (tx) => { const s = (await tx.get(sref(id))).data()!; moveSeat(tx, id, s as any, "ARRIVED", { arrivedAtMs: Date.now() }, uid); });
  await notify(s0.passengerUid, "Your carpool is here", "Check the plate and the driver's ID, then give them your boarding PIN.", "CARPOOL_ARRIVED", `selo://carpool/${id}`);
  return { ok: true };
});

/** The passenger's PIN, then they pay (pay at boarding, as for every ride). */
export const carpool_verifyPin = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.seatId, "seat");
  const pin = String(req.data?.pin ?? "").replace(/\D/g, "");
  const mob = await loadMobility();
  const res = await db.runTransaction(async (tx) => {
    const [ss, ps] = await Promise.all([tx.get(sref(id)), tx.get(db.doc(`carpoolSeats/${id}/private/boarding`))]);
    const s = ss.data();
    if (!s || s.driverUid !== uid) throw new HttpsError("not-found", "Booking not found.");
    if (s.status !== "ARRIVED") throw new HttpsError("failed-precondition", "Mark that you've arrived at this passenger first.");
    const attempts = Number(ps.get("attempts") ?? 0) + 1;
    if (attempts > 5) throw new HttpsError("resource-exhausted", "Too many wrong PINs. Ask the passenger to check the PIN in their app.");
    if (ps.get("pin") !== pin) { tx.update(ps.ref, { attempts }); return { ok: false as const, left: 5 - attempts }; }
    tx.update(ps.ref, { attempts, usedAt: FieldValue.serverTimestamp() });
    moveSeat(tx, id, s as any, "AWAITING_PAYMENT", { paymentStatus: "DUE", payDueByMs: Date.now() + mob.paymentTimeoutMin * 60_000 }, uid);
    return { ok: true as const, s };
  });
  if (!res.ok) throw new HttpsError("permission-denied", `That PIN doesn't match. ${res.left} attempt${res.left === 1 ? "" : "s"} left.`);
  await notify(res.s.passengerUid, "Pay for your seat", `PIN checked. Pay ${formatMoney(res.s.fees.fareNgwee, res.s.currency)}; it's held safely until you're dropped off.`, "CARPOOL_PAY_NOW", `selo://carpool/${id}`);
  return { ok: true, status: "AWAITING_PAYMENT" };
});

export const carpool_pay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.seatId, "seat");
  const s0 = (await sref(id).get()).data();
  if (!s0 || s0.passengerUid !== uid) throw new HttpsError("not-found", "Booking not found.");
  const wallet = await (await import("../country/local")).msisdnIn(req.data?.walletMsisdn ?? s0.passengerMsisdn, s0.countryCode);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter the mobile money number to pay with.");
  const reference = await db.runTransaction(async (tx) => {
    const s = (await tx.get(sref(id))).data()!;
    if (s.status !== "AWAITING_PAYMENT") throw new HttpsError("failed-precondition", s.status === "PAID" ? "Already paid." : "You pay once the driver has checked your PIN.");
    if (s.paymentStatus === "PENDING" && Date.now() - Number(s.payRequestedAtMs ?? 0) < 120_000) throw new HttpsError("failed-precondition", "Your payment is being processed. Approve it on your phone.");
    const n = Number(s.payAttempts ?? 0) + 1;
    if (n > 5) throw new HttpsError("resource-exhausted", "Too many payment attempts. Cancel and book again, or contact support.");
    const ref = `SELO-COL-CPL-${id}-P${n}`;
    tx.update(sref(id), { payAttempts: n, payRef: ref, paymentStatus: "PENDING", payRequestedAtMs: Date.now(), paymentFailure: null });
    tx.create(db.doc(`carpoolSeats/${id}/payments/${ref}`), { ref, amountNgwee: s.fees.fareNgwee, currency: s.currency, msisdn: wallet, status: "PENDING", passengerUid: uid, createdAt: FieldValue.serverTimestamp() });
    return ref;
  });
  const r = await lipila.collect(reference, s0.fees.fareNgwee, wallet, `SeloNaChipa carpool ${id}`, s0.currency).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    const failure = `${operatorLabel(wallet)} couldn't start the payment. Try again or use another number.`;
    await db.runTransaction(async (tx) => {
      const s = (await tx.get(sref(id))).data();
      if (s?.payRef === reference && s.paymentStatus === "PENDING") tx.update(sref(id), { paymentStatus: "FAILED", paymentFailure: failure });
      tx.update(db.doc(`carpoolSeats/${id}/payments/${reference}`), { status: "FAILED", failure });
    });
    throw new HttpsError("unavailable", failure);
  }
  return { ok: true, reference };
});

/** Lipila webhook for SELO-COL-CPL-{seatId}-P{n}: this seat's money only. Idempotent per reference. */
export async function onCarpoolCollection(reference: string, ok: boolean, status: string, message?: string) {
  const id = reference.replace(/^SELO-COL-CPL-/, "").replace(/-P\d+$/, "");
  const pref = db.doc(`carpoolSeats/${id}/payments/${reference}`);
  if (!ok) {
    const s = await db.runTransaction(async (tx) => {
      const [ss, ps] = await Promise.all([tx.get(sref(id)), tx.get(pref)]);
      if (!ss.exists || !ps.exists || ps.get("status") !== "PENDING") return null;
      const reason = collectionFailureReason(status, message, ps.get("msisdn"));
      tx.update(pref, { status: "FAILED", failure: reason });
      if (ss.get("payRef") === reference && ss.get("status") === "AWAITING_PAYMENT") tx.update(sref(id), { paymentStatus: "FAILED", paymentFailure: reason });
      return { ...(ss.data() as Record<string, any>), reason } as Record<string, any>;
    });
    if (s) await notify(s.passengerUid, "Payment didn't go through", `${s.reason} Try again or use another number.`, "PAYMENT_FAILED", `selo://carpool/${id}`);
    return;
  }
  const out = await db.runTransaction(async (tx) => {
    const [ss, ps] = await Promise.all([tx.get(sref(id)), tx.get(pref)]);
    const s = ss.data();
    if (!s || !ps.exists) return "unknown" as const;
    if (["SUCCEEDED", "REFUNDED"].includes(ps.get("status"))) return "seen" as const;
    const current = s.status === "AWAITING_PAYMENT" && s.payRef === reference;
    tx.update(pref, { status: "SUCCEEDED", held: current, paidAt: FieldValue.serverTimestamp() });
    if (!current) return "refund" as const;
    moveSeat(tx, id, s as any, "PAID", { paymentStatus: "PAID", paidRef: reference, escrowStatus: "HELD", paidAtMs: Date.now() });
    writeLedger(tx, { kind: "carpool", orderId: id, type: "HELD", leg: "trip_fare", party: "escrow", amountNgwee: s.fees.fareNgwee, ref: reference });
    return "held" as const;
  });
  if (out === "refund") { await refundSeatPayment(id, reference, "This payment arrived after the booking had changed.", "system", "duplicate_refund"); return; }
  if (out !== "held") return;
  const s = (await sref(id).get()).data()!;
  await (await import("../payments/receipts")).issueReceipt({ reference, kind: "trip", refId: id, payerUid: s.passengerUid, payerName: s.passengerName ?? "", payerMsisdn: s.passengerMsisdn ?? "",
    onBehalfOf: { type: "rider", name: "your SeloNaChipa carpool driver" }, lines: [{ label: `Carpool ${s.seats} seat${s.seats === 1 ? "" : "s"} ${s.pickup.label} → ${s.dropoff.label}`, amountNgwee: s.fees.fareNgwee, onBehalfOf: "the driver" }],
    totalNgwee: s.fees.fareNgwee, walletMsisdn: (await pref.get()).get("msisdn") ?? "", currency: s.currency }).catch(() => undefined);
  await notify(s.passengerUid, "Payment confirmed", `${formatMoney(s.fees.fareNgwee, s.currency)} is held safely until you're dropped off.`, "CARPOOL_PAID", `selo://carpool/${id}`);
  await notify(s.driverUid, "Seat paid", `${s.passengerName || "The passenger"} has paid. Tap Boarded once they're in.`, "CARPOOL_PAID", `selo://rider/carpool/${s.journeyId}`);
}

/** Refund one payment attempt exactly once (guarded on its record). */
async function refundSeatPayment(id: string, reference: string, reason: string, by: string, leg = "trip_refund") {
  const pref = db.doc(`carpoolSeats/${id}/payments/${reference}`);
  const res = await db.runTransaction(async (tx) => {
    const [ps, ss] = await Promise.all([tx.get(pref), tx.get(sref(id))]);
    const pay = ps.data(), s = ss.data();
    if (!s || !pay || pay.status !== "SUCCEEDED" || pay.refundedAt) return null;
    tx.update(pref, { status: "REFUNDED", refundedAt: FieldValue.serverTimestamp(), refundReason: reason });
    if (pay.held) {
      writeLedger(tx, { kind: "carpool", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: s.passengerUid, amountNgwee: pay.amountNgwee, by, note: reason, ref: reference } as any);
      tx.update(sref(id), { escrowStatus: "REFUNDED", refundedAt: FieldValue.serverTimestamp(), refundReason: reason });
    }
    return { s, pay };
  });
  if (!res) return false;
  await disburse(`SELO-REF-${reference}`, leg, res.s.passengerUid, res.pay.amountNgwee, res.pay.msisdn, undefined, { currency: res.s.currency, carpoolSeatId: id });
  await notify(res.s.passengerUid, "Payment refunded", `${formatMoney(res.pay.amountNgwee, res.s.currency)} is on its way back to your mobile money. ${reason}`, "CARPOOL_REFUND", `selo://carpool/${id}`);
  return true;
}

/** Passenger is in the car (only with this seat's payment confirmed by the backend). The journey departs with the first boarding. */
export const carpool_board = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.seatId, "seat");
  await db.runTransaction(async (tx) => {
    const s = (await tx.get(sref(id))).data();
    if (!s || s.driverUid !== uid) throw new HttpsError("not-found", "Booking not found.");
    const j = (await tx.get(jref(s.journeyId))).data()!;
    if (s.status !== "PAID" || s.escrowStatus !== "HELD" || !s.paidRef) throw new HttpsError("failed-precondition", "This passenger's payment isn't confirmed yet. Don't board them until it is.");
    moveSeat(tx, id, s as any, "BOARDED", { boardedAtMs: Date.now() }, uid);
    if (j.status === "OPEN") {
      tx.update(jref(s.journeyId), { status: "DEPARTED", departedAtMs: Date.now() });
      tx.set(db.doc(`riderPresence/${uid}`), { activeCount: FieldValue.increment(1) }, { merge: true });
    }
  });
  return { ok: true };
});

/** The passenger didn't turn up (the driver waited at the pickup): seats freed, nothing charged, not counted against the driver. */
export const carpool_noShow = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.seatId, "seat");
  const s = await db.runTransaction(async (tx) => {
    const s = (await tx.get(sref(id))).data();
    if (!s || s.driverUid !== uid) throw new HttpsError("not-found", "Booking not found.");
    if (s.status !== "ARRIVED" || Date.now() - Number(s.arrivedAtMs ?? 0) < 5 * 60_000) throw new HttpsError("failed-precondition", "Wait at the pickup for 5 minutes before marking a no-show.");
    moveSeat(tx, id, s as any, "NO_SHOW", {}, uid);
    freeSeats(tx, s);
    return s;
  });
  await notify(s.passengerUid, "Missed your carpool", "The driver waited at your pickup and had to leave. Nothing was charged.", "CARPOOL_NO_SHOW", `selo://carpool/${id}`);
  await recordReliability(uid, { kind: "CANCEL", reason: "PASSENGER_NO_SHOW" }, { carpoolSeatId: id });
  return { ok: true };
});

/** Drop-off: at the passenger's destination this seat's fare is released; elsewhere the passenger confirms first. */
export const carpool_drop = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.seatId, "seat");
  const { loadTrips } = await import("./index");
  const c = await loadTrips();
  const loc = isLL(req.data) ? { lat: Number(req.data.lat), lng: Number(req.data.lng) } : (await db.doc(`riderLocations/${uid}`).get()).data();
  const s = await db.runTransaction(async (tx) => {
    const s = (await tx.get(sref(id))).data();
    if (!s || s.driverUid !== uid) throw new HttpsError("not-found", "Booking not found.");
    if (s.status !== "BOARDED") throw new HttpsError("failed-precondition", "This passenger isn't on board.");
    const atDest = !!loc && isLL(loc) && metres(loc as any, s.dropoff) <= c.endRadiusM;
    moveSeat(tx, id, s as any, atDest ? "COMPLETED" : "DROP_PENDING", { droppedAtMs: Date.now(), ...(atDest ? {} : { confirmBy: Timestamp.fromMillis(Date.now() + c.confirmHours * 3_600_000) }) }, uid);
    return { ...(s as Record<string, any>), atDest } as Record<string, any>;
  });
  if (s.atDest) await releaseSeat(id, "destination");
  else await notify(s.passengerUid, "Did you arrive?", "Your driver dropped you away from your destination. Confirm you arrived, or report a problem.", "CARPOOL_CONFIRM", `selo://carpool/${id}`);
  return { status: s.atDest ? "COMPLETED" : "DROP_PENDING" };
});

export const carpool_confirm = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.seatId, "seat");
  await db.runTransaction(async (tx) => {
    const s = (await tx.get(sref(id))).data();
    if (!s || s.passengerUid !== uid) throw new HttpsError("not-found", "Booking not found.");
    if (s.status !== "DROP_PENDING") throw new HttpsError("failed-precondition", "Nothing to confirm.");
    moveSeat(tx, id, s as any, "COMPLETED", { confirmedAt: FieldValue.serverTimestamp() }, uid);
  });
  await releaseSeat(id, "passenger");
  return { ok: true };
});

/** A problem with a seat: holds its release for staff (and only this seat's). */
export const carpool_reportIssue = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.seatId, "seat");
  const s = (await sref(id).get()).data();
  if (!s || (s.passengerUid !== uid && s.driverUid !== uid)) throw new HttpsError("not-found", "Booking not found.");
  const text = String(req.data?.text ?? "").trim().slice(0, 800);
  if (text.length < 5) throw new HttpsError("invalid-argument", "Describe what happened.");
  await sref(id).update({ issue: { by: uid, text, at: FieldValue.serverTimestamp() }, releaseHold: true });
  await db.collection("opsAlerts").add({ type: "CARPOOL_ISSUE", seatId: id, journeyId: s.journeyId, uid, createdAt: FieldValue.serverTimestamp() });
  return { ok: true };
});

/** This seat's fare → driver, platform, Social Fund; exactly once (escrow_releases guard). */
export async function releaseSeat(id: string, by: string) {
  await db.runTransaction(async (tx) => {
    const guard = db.doc(`escrow_releases/carpool_${id}`);
    const [ss, g] = await Promise.all([tx.get(sref(id)), tx.get(guard)]);
    const s = ss.data();
    if (!s || g.exists || s.status !== "COMPLETED" || s.escrowStatus !== "HELD" || s.releaseHold) return;
    const w = (await tx.get(db.doc(`riderWallets/${s.driverUid}`))).data() ?? {};
    const f = s.fees;
    const L = (leg: any, party: any, amount: number, extra: Record<string, unknown> = {}) => amount > 0 &&
      writeLedger(tx, { kind: "carpool", orderId: id, type: "RELEASED", leg, party, amountNgwee: amount, by, ...extra });
    const before = Number(w.availableNgwee ?? 0);
    L("platform_fee", "platform", f.platformFeeNgwee);
    L("rider_earnings", "rider", f.driverEarningsNgwee, { partyUid: s.driverUid, balanceBefore: before, balanceAfter: before + f.driverEarningsNgwee });
    L("social_fund", "rider_social_fund", f.socialFundNgwee, { partyUid: s.driverUid });
    tx.set(db.doc(`riderWallets/${s.driverUid}`), { availableNgwee: before + f.driverEarningsNgwee, socialFundNgwee: Number(w.socialFundNgwee ?? 0) + f.socialFundNgwee,
      lifetimeNgwee: Number(w.lifetimeNgwee ?? 0) + f.driverEarningsNgwee, todayNetNgwee: FieldValue.increment(f.driverEarningsNgwee), lastUpdated: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.collection(`ledgers/${s.driverUid}/entries`).doc(), { type: "carpool_credit", kind: "carpool", orderId: id, gross: f.fareNgwee, platformFee: f.platformFeeNgwee,
      socialLevy: f.socialFundNgwee, net: f.driverEarningsNgwee, pickup: s.pickup.label, dropoff: s.dropoff.label, at: FieldValue.serverTimestamp() });
    tx.set(db.collection("socialFundTransactions").doc(), { riderUid: s.driverUid, kind: "carpool", orderId: id, amountNgwee: f.socialFundNgwee, type: "CONTRIBUTION", at: FieldValue.serverTimestamp() });
    tx.set(db.doc(`platformRevenue/rev_release_carpool_${id}`), { source: "carpool_fees", kind: "carpool", orderId: id, countryCode: s.countryCode, currency: s.currency,
      amountNgwee: f.platformFeeNgwee, breakdown: { platform_fee: f.platformFeeNgwee }, at: FieldValue.serverTimestamp() });
    tx.create(guard, { kind: "carpool", orderId: id, riderUid: s.driverUid, riderEarningsNgwee: f.driverEarningsNgwee, by, at: FieldValue.serverTimestamp() });
    tx.update(sref(id), { escrowStatus: "RELEASED", releasedAt: FieldValue.serverTimestamp(), releasedBy: by });
  });
  const s = (await sref(id).get()).data();
  if (s?.escrowStatus === "RELEASED") {
    await notify(s.driverUid, "Carpool seat paid", `${formatMoney(s.fees.driverEarningsNgwee, s.currency)} added to your earnings.`, "CARPOOL_RELEASED", `selo://rider/carpool/${s.journeyId}`).catch(() => undefined);
    await recordReliability(s.driverUid, { kind: "COMPLETE" }, { carpoolSeatId: id });
  }
}

/** Driver cancels the journey before anyone boards: every booking is cancelled (paid ones refunded in full). */
export const carpool_cancelJourney = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const jid = str(req.data?.journeyId, "journey");
  const reason = (await import("../mobility/model")).cleanReason(req.data?.reason);
  const j = (await jref(jid).get()).data();
  if (!j || j.driverUid !== uid) throw new HttpsError("not-found", "Journey not found.");
  if (j.status !== "OPEN") throw new HttpsError("failed-precondition", "Passengers are on board; finish the journey instead.");
  const res = await cancelJourney(jid, "Your driver cancelled the journey.", uid);
  // Cancelling on people who were confirmed counts against the driver (safety, breakdown and emergency don't).
  if (res.confirmed > 0) await recordReliability(uid, { kind: "CANCEL", reason, afterPayment: res.refunded > 0 }, { carpoolJourneyId: jid });
  return { ok: true, ...res };
});

async function cancelJourney(jid: string, why: string, by: string) {
  const seats = (await db.collection("carpoolSeats").where("journeyId", "==", jid).where("status", "in", Md.SEAT_HOLDING).get()).docs;
  let confirmed = 0, refunded = 0;
  await db.runTransaction(async (tx) => {
    const j = (await tx.get(jref(jid))).data();
    const cur = await Promise.all(seats.map((d) => tx.get(d.ref)));
    if (!j || j.status !== "OPEN") throw new HttpsError("failed-precondition", "This journey can't be cancelled now.");
    if (cur.some((d) => ["BOARDED", "DROP_PENDING"].includes(d.get("status")))) throw new HttpsError("failed-precondition", "Passengers are on board.");
    tx.update(jref(jid), { status: "CANCELLED", cancelledBy: by, cancelledAt: FieldValue.serverTimestamp() });
    for (const d of cur) {
      const s = d.data()!;
      if (s.status !== "REQUESTED") confirmed++;
      moveSeat(tx, d.id, s as any, "CANCELLED", { cancelledBy: "driver" }, by);
    }
  });
  for (const d of seats) {
    const s = (await d.ref.get()).data()!;
    if (s.paidRef && s.escrowStatus === "HELD" && (await refundSeatPayment(d.id, s.paidRef, why, by))) refunded++;
    await notify(s.passengerUid, "Carpool cancelled", `${why} ${s.escrowStatus === "HELD" ? "Your payment is being refunded." : "Nothing was charged."}`, "CARPOOL_CANCELLED", `selo://carpool/${d.id}`).catch(() => undefined);
  }
  return { confirmed, refunded };
}

/** Driver ends the whole journey once every passenger is dropped off (or never boarded). */
export const carpool_completeJourney = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const jid = str(req.data?.journeyId, "journey");
  const open = await db.collection("carpoolSeats").where("journeyId", "==", jid).where("status", "in", ["ACCEPTED", "ARRIVED", "AWAITING_PAYMENT", "PAID", "BOARDED"]).get();
  await db.runTransaction(async (tx) => {
    const j = (await tx.get(jref(jid))).data();
    if (!j || j.driverUid !== uid) throw new HttpsError("not-found", "Journey not found.");
    if (j.status !== "DEPARTED") throw new HttpsError("failed-precondition", "This journey hasn't departed.");
    if (!open.empty) throw new HttpsError("failed-precondition", "Drop off (or mark as no-show) every passenger first.");
    tx.update(jref(jid), { status: "COMPLETED", completedAtMs: Date.now() });
    tx.set(db.doc(`riderPresence/${uid}`), { activeCount: FieldValue.increment(-1) }, { merge: true });
  });
  return { ok: true };
});

/* ------------------------------------------------------------------ views */

/** Passenger: one booking (with the PIN until boarding). Driver: one journey with its bookings (no PINs). */
export const carpool_get = onCall(async (req) => {
  const { uid } = requireUser(req);
  if (req.data?.seatId) {
    const id = str(req.data.seatId, "seat");
    const s = (await sref(id).get()).data();
    if (!s || s.passengerUid !== uid) throw new HttpsError("not-found", "Booking not found.");
    const j = (await jref(s.journeyId).get()).data()!;
    const pin = ["ACCEPTED", "ARRIVED"].includes(s.status) ? (await db.doc(`carpoolSeats/${id}/private/boarding`).get()).get("pin") : null;
    const live = ["ACCEPTED", "ARRIVED", "AWAITING_PAYMENT", "PAID", "BOARDED"].includes(s.status);
    const loc = live ? (await db.doc(`riderLocations/${s.driverUid}`).get()).data() : null;
    return { seatId: id, status: s.status, seats: s.seats, pickup: s.pickup, dropoff: s.dropoff, fareNgwee: s.fees.fareNgwee, currency: s.currency, departAtMs: j.departAtMs,
      holdUntilMs: s.status === "REQUESTED" ? s.holdUntilMs : null, payDueByMs: s.payDueByMs ?? null, paymentStatus: s.paymentStatus, paymentFailure: s.paymentFailure ?? null,
      escrowStatus: s.escrowStatus, boardingPin: pin, canPay: s.status === "AWAITING_PAYMENT", canCancel: Md.SEAT_CANCELLABLE.includes(s.status), canConfirm: s.status === "DROP_PENDING",
      driver: { name: j.driverName, vehicle: j.vehicle, plate: j.plate, riderCode: j.riderCode, msisdn: live ? j.driverMsisdn : null, lat: loc?.lat ?? null, lng: loc?.lng ?? null },
      journey: { origin: j.origin.label, destination: j.destination.label, status: j.status } };
  }
  const jid = str(req.data?.journeyId, "journey");
  const j = (await jref(jid).get()).data();
  if (!j || j.driverUid !== uid) throw new HttpsError("not-found", "Journey not found.");
  const seats = (await db.collection("carpoolSeats").where("journeyId", "==", jid).get()).docs.map((d) => d.data())
    .sort((a, b) => Md.along(j.origin, j.destination, a.pickup) - Md.along(j.origin, j.destination, b.pickup));
  return { journeyId: jid, status: j.status, origin: j.origin, destination: j.destination, departAtMs: j.departAtMs, seatsTotal: j.seatsTotal, seatsLeft: j.seatsLeft,
    pricePerSeatNgwee: j.pricePerSeatNgwee, currency: j.currency, distanceKm: j.distanceKm,
    bookings: seats.map((s) => ({ seatId: s.id, status: s.status, seats: s.seats, passengerName: s.passengerName, passengerMsisdn: Md.SEAT_FINAL.includes(s.status) ? null : s.passengerMsisdn,
      pickup: s.pickup, dropoff: s.dropoff, fareNgwee: s.fees.fareNgwee, driverEarningsNgwee: s.fees.driverEarningsNgwee, holdUntilMs: s.status === "REQUESTED" ? s.holdUntilMs : null,
      paid: s.escrowStatus === "HELD" || s.escrowStatus === "RELEASED", released: s.escrowStatus === "RELEASED" })) };
});

export const carpool_mine = onCall(async (req) => {
  const { uid } = requireUser(req);
  const [seats, journeys] = await Promise.all([db.collection("carpoolSeats").where("passengerUid", "==", uid).orderBy("createdAt", "desc").limit(20).get(),
    db.collection("carpoolJourneys").where("driverUid", "==", uid).orderBy("createdAt", "desc").limit(20).get()]);
  return {
    seats: seats.docs.map((d) => ({ seatId: d.id, status: d.get("status"), pickup: d.get("pickup.label"), dropoff: d.get("dropoff.label"), departAtMs: d.get("departAtMs"), fareNgwee: d.get("fees.fareNgwee"), currency: d.get("currency") })),
    journeys: journeys.docs.map((d) => ({ journeyId: d.id, status: d.get("status"), origin: d.get("origin.label"), destination: d.get("destination.label"), departAtMs: d.get("departAtMs"),
      seatsTotal: d.get("seatsTotal"), seatsLeft: d.get("seatsLeft"), pricePerSeatNgwee: d.get("pricePerSeatNgwee"), currency: d.get("currency") })),
  };
});

/* ------------------------------------------------------------------ timers (run from the trips minute tick) */

export async function carpoolTick(nowMs = Date.now()) {
  // Seat requests the driver didn't answer in time: seats back, passenger told.
  const req = await db.collection("carpoolSeats").where("status", "==", "REQUESTED").where("holdUntilMs", "<=", nowMs).limit(200).get();
  for (const d of req.docs) {
    const s = await db.runTransaction(async (tx) => {
      const s = (await tx.get(d.ref)).data();
      if (s?.status !== "REQUESTED" || s.holdUntilMs > nowMs) return null;
      moveSeat(tx, d.id, s as any, "EXPIRED"); freeSeats(tx, s);
      return s;
    });
    if (s) await notify(s.passengerUid, "Carpool request expired", "The driver didn't answer in time. Search again for another journey.", "CARPOOL_SEAT", `selo://carpool/${d.id}`).catch(() => undefined);
  }
  // PIN checked but not paid in time: released with no charge (a late payment is refunded automatically).
  const unpaid = await db.collection("carpoolSeats").where("status", "==", "AWAITING_PAYMENT").where("payDueByMs", "<=", nowMs).limit(200).get();
  for (const d of unpaid.docs) {
    if (d.get("paymentStatus") === "PENDING" && nowMs - Number(d.get("payRequestedAtMs") ?? 0) < 120_000) continue;
    const s = await db.runTransaction(async (tx) => {
      const s = (await tx.get(d.ref)).data();
      if (s?.status !== "AWAITING_PAYMENT" || s.payDueByMs > nowMs) return null;
      moveSeat(tx, d.id, s as any, "CANCELLED", { cancelledBy: "system", cancelReason: "PAYMENT_TIMEOUT", paymentStatus: "TIMED_OUT", payRef: null }); freeSeats(tx, s);
      return s;
    });
    if (s) {
      await notify(s.passengerUid, "Seat released", "The payment wasn't completed in time, so your seat was released. Nothing was charged.", "CARPOOL_CANCELLED", `selo://carpool/${d.id}`).catch(() => undefined);
      await notify(s.driverUid, "Seat released", `${s.passengerName || "The passenger"} didn't pay in time. Don't take them.`, "CARPOOL_CANCELLED", `selo://rider/carpool/${s.journeyId}`).catch(() => undefined);
    }
  }
  // Dropped away from the destination and not confirmed: released after the window unless a problem was reported.
  const pending = await db.collection("carpoolSeats").where("status", "==", "DROP_PENDING").limit(200).get();
  for (const d of pending.docs) {
    if (d.get("releaseHold") || (d.get("confirmBy") as Timestamp | undefined)?.toMillis()! > nowMs) continue;
    await db.runTransaction(async (tx) => { const s = (await tx.get(d.ref)).data(); if (s?.status === "DROP_PENDING" && !s.releaseHold) moveSeat(tx, d.id, s as any, "COMPLETED", {}, "auto_confirm"); });
    await releaseSeat(d.id, "auto_confirm");
  }
  // A journey that never departed, 3 hours after its departure time: closed, any held payment refunded.
  const stale = await db.collection("carpoolJourneys").where("status", "==", "OPEN").where("departAtMs", "<=", nowMs - 3 * 3_600_000).limit(50).get();
  for (const d of stale.docs) await cancelJourney(d.id, "The journey didn't go ahead.", "system").catch(() => undefined);
  // Paid but not boarded after 15 minutes: one alert for operations.
  const paid = await db.collection("carpoolSeats").where("status", "==", "PAID").where("paidAtMs", "<=", nowMs - 15 * 60_000).limit(100).get();
  for (const d of paid.docs) {
    if (d.get("notBoardedAlertAt")) continue;
    await d.ref.update({ notBoardedAlertAt: FieldValue.serverTimestamp() });
    await db.collection("opsAlerts").add({ type: "CARPOOL_PAID_NOT_BOARDED", seatId: d.id, journeyId: d.get("journeyId"), createdAt: FieldValue.serverTimestamp() });
  }
}

/* ------------------------------------------------------------------ back office */

export const admin_carpools = onCall(async (req) => {
  const { requireScopedAdmin, inScope } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req, "operations", "support", "dispatcher", "finance");
  const snap = await db.collection("carpoolJourneys").orderBy("createdAt", "desc").limit(100).get();
  const js = snap.docs.filter((d) => inScope(a.scope, [`country:${d.get("countryCode") ?? "ZM"}`]));
  const seats = js.length ? await Promise.all(js.map((d) => db.collection("carpoolSeats").where("journeyId", "==", d.id).get())) : [];
  return { journeys: js.map((d, i) => { const j = d.data(); return { id: d.id, status: j.status, driverName: j.driverName, plate: j.plate, origin: j.origin?.label, destination: j.destination?.label,
    departAtMs: j.departAtMs, seatsTotal: j.seatsTotal, seatsLeft: j.seatsLeft, pricePerSeatNgwee: j.pricePerSeatNgwee, currency: j.currency,
    seats: seats[i].docs.map((s) => ({ id: s.id, status: s.get("status"), passengerName: s.get("passengerName"), seats: s.get("seats"), fareNgwee: s.get("fees.fareNgwee"),
      escrowStatus: s.get("escrowStatus") ?? null, issue: s.get("issue.text") ?? null })) }; }) };
});

/** Staff settle a seat with a problem: release its fare to the driver or refund the passenger. Only that seat. Audited. */
export const admin_carpoolSettle = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "operations", "finance");
  const id = str(req.data?.seatId, "seat");
  const action = req.data?.action === "refund" ? "refund" : "release";
  const reason = String(req.data?.reason ?? "").trim();
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give the reason (it's kept on the booking and in the audit log).");
  const s = (await sref(id).get()).data();
  if (!s || s.escrowStatus !== "HELD") throw new HttpsError("failed-precondition", "This seat's money isn't held.");
  if (action === "release") {
    if (!["BOARDED", "DROP_PENDING", "COMPLETED"].includes(s.status)) throw new HttpsError("failed-precondition", "Only a seat that boarded can be released.");
    await db.runTransaction(async (tx) => { const cur = (await tx.get(sref(id))).data()!; if (cur.status !== "COMPLETED") moveSeat(tx, id, cur as any, "COMPLETED", {}, a.email); tx.update(sref(id), { releaseHold: false, settledBy: a.email, settleReason: reason }); });
    await releaseSeat(id, a.email || a.uid);
  } else {
    await db.runTransaction(async (tx) => {
      const cur = (await tx.get(sref(id))).data()!;
      if (Md.SEAT_CANCELLABLE.includes(cur.status)) { moveSeat(tx, id, cur as any, "CANCELLED", { cancelledBy: "admin" }, a.email); freeSeats(tx, cur); }
      tx.update(sref(id), { releaseHold: true, settledBy: a.email, settleReason: reason });
    });
    await refundSeatPayment(id, s.paidRef, reason, a.email || a.uid);
  }
  await audit(a, `carpool.${action}`, `carpoolSeats/${id}`, { status: s.status, escrow: s.escrowStatus }, { reason });
  return { ok: true };
});
