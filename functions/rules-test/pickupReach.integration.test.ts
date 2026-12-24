/**
 * Pickup reach on the emulator (rides and parcels), with the rule on as in production:
 *  - the ride quote includes the nearest free driver's way to the pickup (km, capped at 2);
 *  - only drivers within 2 km are offered the ride; one further away can't accept it;
 *  - the driver who accepts gets the fare reworked from their own distance, never above the booked price;
 *  - parcel quotes include the nearest suitable rider's way to the pickup; a rider over 2 km away can't accept.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_SMS_SINK = "1";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let T: typeof import("../src/trips");
let P: typeof import("../src/parcels");
const R = Date.now().toString(36);
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown> = {}, role = "BUYER") => ({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1", headers: {} } });
const admin = (data: Record<string, unknown>) => ({ data, auth: { uid: `adm-${R}`, token: { admin: "super_admin", email: "sa@test" } }, rawRequest: {} });
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return String(e.message); } };
const phone = (k: number) => `+26097${String(1_000_000 + ((Date.now() + k * 7919) % 8_999_999)).slice(-7)}`;

const PICK = { lat: -15.4167, lng: 28.2833, label: "Cairo Road" }, DROP = { lat: -15.4400, lng: 28.3200, label: "Arcades" };
const north = (km: number) => ({ lat: PICK.lat + km / 111.2, lng: PICK.lng }); // ~km north of the pickup
const passenger = `prPas_${R}`, near = `prNear_${R}`, far = `prFar_${R}`, bikeNear = `prMb_${R}`, bikeFar = `prMbF_${R}`;
const RIDES = [{ id: "ordinary", baseFee: 20, perKm: 7, minFee: 30, seats: 4, platformPct: 8 }, { id: "luxury", baseFee: 50, perKm: 14, minFee: 80, seats: 4, platformPct: 10 }];

/** A driver/rider online here now: presence (dispatch), live location (rides), area (city). */
async function at(uid: string, pos: { lat: number; lng: number }) {
  await db.doc(`riderPresence/${uid}`).set({ isOnline: true, activeCount: 0, geo: pos, lastPingAt: Timestamp.now() }, { merge: true });
  await db.doc(`riderLocations/${uid}`).set({ lat: pos.lat, lng: pos.lng, lastAcceptedAt: Date.now() }, { merge: true });
}
async function driverUser(uid: string, vehicle: string, k: number) {
  await db.doc(`users/${uid}`).set({ role: "RIDER", fullName: `Driver ${k}`, msisdn: phone(k), accountStatus: "ACTIVE", kycStatus: "VERIFIED", vehicle, countryCode: "ZM",
    services: { passenger: vehicle === "Car", parcels: true }, vehicleDetails: { plate: `BAZ ${1000 + k}`, make: "Toyota", model: "Corolla" } });
  await db.doc(`riderWallets/${uid}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, socialFundNgwee: 0 });
  await db.doc(`riderAreas/${uid}`).set({ cityId: "lusaka", cityName: "Lusaka", wholeCity: true, neighbourhoods: [] });
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  T = await import("../src/trips");
  P = await import("../src/parcels");
  await db.doc("config/mobility").delete().catch(() => undefined); // defaults: pickup reach on, 2 km / 2 km
  (await import("../src/mobility"))._clearMobilityCache();
  await db.doc("config/trips").delete().catch(() => undefined);
  T._clearTripsCache();
  await call(T.admin_trip_config, admin({ set: { enabled: true, countries: { ZM: true }, rides: { ZM: RIDES } }, confirm: "TURN ON" }));
  await db.doc(`users/${passenger}`).set({ role: "BUYER", fullName: "Pat Passenger", msisdn: phone(1), accountStatus: "ACTIVE", countryCode: "ZM" });
  await driverUser(near, "Car", 2); await driverUser(far, "Car", 3);
  await driverUser(bikeNear, "Motorbike", 4); await driverUser(bikeFar, "Motorbike", 5);
  await at(near, north(1.2)); await at(far, north(3));
  await at(bikeNear, north(1)); await at(bikeFar, north(2.6));
});

afterAll(async () => {
  for (const u of [near, far, bikeNear, bikeFar]) await db.doc(`riderPresence/${u}`).set({ isOnline: false }, { merge: true });
  await db.doc("config/trips").delete().catch(() => undefined);
});

describe("rides: the driver's way to the pickup is in the fare, up to 2 km; drivers within 2 km only", () => {
  let tripId = "", booked = 0, tripKm = 0;
  it("the quote prices trip km + the nearest free driver's km (1.2) at the ride rates", async () => {
    const q = await call<any>(T.trip_quote, as(passenger, { pickup: PICK, dropoff: DROP }));
    expect(q.pickupReach).toMatchObject({ on: true, maxKm: 2, chargeMaxKm: 2 });
    expect(q.options.map((o: any) => o.tier)).toEqual(expect.arrayContaining(["ordinary", "luxury"]));
    expect(q.options.map((o: any) => o.tier)).not.toContain("comfort");
    const car = q.options.find((o: any) => o.categoryId === "ordinary.Car");
    expect(car.pickupKm).toBe(1.2);
    tripKm = q.distanceKm;
    // base 20 + (trip + 1.2 km) × 7, in ngwee (trip km is rounded to 0.1 for display, so allow a few ngwee)
    expect(Math.abs(car.fareNgwee - (20 + (tripKm + 1.2) * 7) * 100)).toBeLessThan(40);
    booked = car.fareNgwee;
  });
  it("booking offers the ride only to the driver within 2 km", async () => {
    const r = await call<any>(T.trip_request, as(passenger, { pickup: PICK, dropoff: DROP, categoryId: "ordinary.Car", expectedFareNgwee: booked }));
    tripId = r.tripId;
    expect(r.fareNgwee).toBe(booked);
    const t = (await db.doc(`trips/${tripId}`).get()).data()!;
    expect(t).toMatchObject({ approachKmCharged: 1.2, tripDistanceKm: tripKm });
    expect(t.notifiedRiders).toContain(near);
    expect(t.notifiedRiders).not.toContain(far);
  });
  it("a driver 3 km away can't accept it", async () => {
    expect(await errOf(call(T.rider_acceptTrip, as(far, { tripId }, "RIDER")))).toMatch(/3\.0 km from the pickup.*within 2 km/);
  });
  it("the driver who accepts is now 0.4 km away: the fare comes down to trip + 0.4 km (never up)", async () => {
    await at(near, north(0.4));
    await call(T.rider_acceptTrip, as(near, { tripId }, "RIDER"));
    const t = (await db.doc(`trips/${tripId}`).get()).data()!;
    expect(t.status).toBe("DRIVER_ASSIGNED");
    expect(t.approachKmCharged).toBe(0.4);
    expect(t.driverToPickupKm).toBe(0.4);
    expect(t.fees.fareNgwee).toBeLessThan(booked);
    expect(Math.abs(booked - t.fees.fareNgwee - 0.8 * 7 * 100)).toBeLessThan(5);
    expect(t.fees.driverEarningsNgwee).toBe(t.fees.fareNgwee - t.fees.platformFeeNgwee - t.fees.socialFundNgwee);
    expect((await db.doc(`riderWallets/${near}`).get()).get("pendingNgwee")).toBe(t.fees.driverEarningsNgwee);
    await call(T.trip_cancel, as(passenger, { tripId, reason: "test" })).catch(() => undefined);
  });
});

describe("parcels: the rider's way to the pickup is in the price; riders within 2 km only", () => {
  it("the quote includes the nearest rider's km (1.0), not the cap", async () => {
    const q = await call<any>(P.parcel_quote, as(passenger, { pickup: PICK, dropoff: DROP, weightBand: "Under 1 kg" }));
    expect(q.pickupReach).toMatchObject({ on: true, maxKm: 2 });
    expect(q.pickupKm).toBe(1);
    expect(q.distanceKm).toBe(q.tripKm); // the distance shown is the trip, not trip + approach
  });
  it("a rider 2.6 km from the pickup can't accept the job; one 1 km away can", async () => {
    const id = `PCL-PR-${R}`;
    await db.doc(`parcels/${id}`).set({ status: "AWAITING_RIDER", senderUid: passenger, countryCode: "ZM", cityId: "lusaka", currency: "ZMW",
      pickup: { ...PICK, neighbourhood: "Central" }, dropoff: { ...DROP, neighbourhood: "Arcades" }, weightBand: "Under 1 kg",
      fees: { deliveryNgwee: 3000, riderEarningsNgwee: 2500, totalNgwee: 3500 }, notifiedRiders: [], declinedBy: [] });
    expect(await errOf(call(P.rider_acceptParcel, as(bikeFar, { parcelId: id }, "RIDER")))).toMatch(/2\.6 km from the pickup.*within 2 km/);
    await call(P.rider_acceptParcel, as(bikeNear, { parcelId: id }, "RIDER"));
    expect((await db.doc(`parcels/${id}`).get()).data()).toMatchObject({ status: "RIDER_ASSIGNED", riderUid: bikeNear });
  });
});

describe("rider / driver sign-up: licence class (not bicycles); vans and trucks give tonnage and body type", () => {
  it("asks each vehicle type for what it needs", async () => {
    const { operatorSignup } = await import("../src/mobility");
    const now = Date.now(), lic = { licenceClass: "C", licenceExpiry: "26/03/2030" };
    expect(() => operatorSignup({ requestedServices: ["parcels"] }, "Bicycle", now)).not.toThrow(); // no licence for bicycles
    expect(() => operatorSignup({ requestedServices: ["parcels"] }, "Motorbike", now)).toThrow(/licence class/);
    expect(() => operatorSignup({ requestedServices: ["cargo"], ...lic }, "Medium truck", now)).toThrow(/tonnes/);
    expect(() => operatorSignup({ requestedServices: ["cargo"], ...lic, capacityTonnes: 8 }, "Medium truck", now)).toThrow(/body type/);
    const ok = operatorSignup({ requestedServices: ["cargo"], ...lic, capacityTonnes: 8, bodyType: "REFRIGERATED" }, "Medium truck", now) as any;
    expect(ok.operatorPending).toMatchObject({ capacityKg: 8000, bodyType: "REFRIGERATED", licenceClass: "C" });
    expect(ok.operatorType).toBe("TRUCK");
  });
});
