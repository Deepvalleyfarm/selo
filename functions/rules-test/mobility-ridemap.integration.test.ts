/**
 * Ride booking improvements against the Firestore emulator, on the real callables:
 *  - car type: one option per vehicle switched on for passengers; a Car request is offered only to Car drivers;
 *    a bare ride-type id (older app) still books; each option says how many drivers are free right now;
 *  - no drivers in the area: the quote says so, and the passenger is told once (with options) when nobody is free;
 *  - "Finding a driver" map: nearby drivers for the passenger only, rounded positions, distances, no identity;
 *  - live route for the passenger's map (car → pickup);
 *  - Guardian: sharing a trip with verified contacts any time (once per contact), clear errors without them.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_SMS_SINK = "1";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { reachOff } from "./reachOff";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let T: typeof import("../src/trips");
let M: typeof import("../src/mobility");
let G: typeof import("../src/guardian");
let sink: { to: string; text: string; eventType?: string }[];
const R = Date.now().toString(36);
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown> = {}, role = "BUYER") => ({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1", headers: {} } });
const admin = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `adm-${role}-${R}`, token: { admin: role, email: `${role}@test` } }, rawRequest: {} });
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const n7 = (k: number) => String(1_000_000 + ((Date.now() + k * 7919) % 8_999_999)).slice(-7);
const phone = (k: number) => `+26096${n7(k)}`;
const YEAR = 365 * 86_400_000;
const RIDES = [
  { id: "ordinary", baseFee: 20, perKm: 7, minFee: 30, seats: 4, platformPct: 8 },
  { id: "luxury", baseFee: 30, perKm: 10, minFee: 45, seats: 4, platformPct: 8 },
];
const PICK = { lat: -15.4167, lng: 28.2833, label: "Cairo Road" }, DROP = { lat: -15.4400, lng: 28.3200, label: "Arcades" };
const pax = `mPax_${R}`, pax2 = `mPax2_${R}`, outsider = `mOut_${R}`, car = `mCar_${R}`, suv = `mSuv_${R}`;
const approved = (...s: string[]) => Object.fromEntries(s.map((k) => [k, { status: "APPROVED", atMs: 1, by: "test" }]));
const goodOperator = () => ({ licenceClass: "B", licenceExpiryMs: Date.now() + YEAR, insuranceExpiryMs: Date.now() + YEAR });
let cityId = "";
const trip = async (id: string) => (await db.doc(`trips/${id}`).get()).data()!;

async function rider(uid: string, vehicle: string, online = true) {
  await db.doc(`users/${uid}`).set({ role: "RIDER", fullName: `Driver ${uid.slice(0, 5)}`, msisdn: phone(uid.length + vehicle.length), accountStatus: "ACTIVE", kycStatus: "VERIFIED",
    vehicle, countryCode: "ZM", vehicleDetails: { plate: `B${uid.slice(1, 4).toUpperCase()} 9`, make: "Toyota", model: "Corolla", colour: "White" },
    serviceApprovals: approved("passenger"), operator: goodOperator() });
  await db.doc(`riderWallets/${uid}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, socialFundNgwee: 0 });
  await db.doc(`riderPresence/${uid}`).set({ isOnline: online, activeCount: 0 });
  await db.doc(`riderAreas/${uid}`).set({ cityId, cityName: "Lusaka", wholeCity: true, neighbourhoods: [] });
}
const offline = async (...uids: string[]) => { for (const u of uids) await db.doc(`riderPresence/${u}`).set({ isOnline: false }, { merge: true }); };
const online = async (...uids: string[]) => { for (const u of uids) await db.doc(`riderPresence/${u}`).set({ isOnline: true, activeCount: 0 }, { merge: true }); };

beforeAll(async () => {
  db = (await import("../src/config")).db;
  await reachOff(db);
  T = await import("../src/trips");
  M = await import("../src/mobility");
  G = await import("../src/guardian");
  sink = (await import("../src/sms")).smsTestSink!;
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 })) as unknown as typeof fetch, async () => undefined);
  cityId = (await import("../src/parcel-rules")).cityOf(PICK)!.id;
  // Other suites leave online drivers behind: take everyone offline so the counts here are ours.
  for (const d of (await db.collection("riderPresence").where("isOnline", "==", true).get()).docs) await d.ref.set({ isOnline: false }, { merge: true });
  await db.doc("config/trips").delete().catch(() => undefined);
  await db.doc("config/mobility").delete().catch(() => undefined); await reachOff(db);
  T._clearTripsCache(); M._clearMobilityCache();
  await call(T.admin_trip_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true }, rides: { ZM: RIDES } }, confirm: "TURN ON" }));
  for (const u of [pax, pax2, outsider]) await db.doc(`users/${u}`).set({ role: "BUYER", fullName: `Passenger ${u.slice(0, 5)}`, msisdn: phone(u.length * 5), accountStatus: "ACTIVE", countryCode: "ZM" });
  await rider(car, "Car");
  await rider(suv, "SUV");
});

afterAll(async () => {
  await offline(car, suv);
  await db.doc("config/trips").delete().catch(() => undefined);
  await db.doc("config/mobility").delete().catch(() => undefined); await reachOff(db);
});

describe("choose the car type", () => {
  it("offers each ride type per vehicle switched on for passengers, with how many drivers are free", async () => {
    const q = await call(T.trip_quote, as(pax, { pickup: PICK, dropoff: DROP }));
    const ids = q.options.map((o: any) => o.categoryId);
    expect(ids).toEqual(expect.arrayContaining(["ordinary.Car", "ordinary.SUV", "luxury.Car", "luxury.SUV"]));
    expect(ids.some((x: string) => x.includes("Motorbike"))).toBe(false); // not switched on for passengers
    const o = (id: string) => q.options.find((x: any) => x.categoryId === id);
    expect(o("ordinary.Car").label).toMatch(/^Car · /);
    expect(o("ordinary.Car").driversAvailable).toBe(1);
    expect(o("ordinary.SUV").driversAvailable).toBe(1);
    expect(q.noDriversNote).toBeNull();
  });
  it("a Car request is offered to the Car driver only; the SUV driver can't take it", async () => {
    const r = await call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary.Car" }));
    const t = await trip(r.tripId);
    expect(t).toMatchObject({ categoryId: "ordinary", categoryVehicles: ["Car"], vehicleType: "Car" });
    expect(t.vehicleLabel).toMatch(/^Car · /);
    expect(t.notifiedRiders).toContain(car);
    expect(t.notifiedRiders).not.toContain(suv);
    expect((await errOf(call(T.rider_acceptTrip, as(suv, { tripId: r.tripId }, "RIDER"))))).not.toBeNull();
    await call(T.trip_cancel, as(pax, { tripId: r.tripId }));
  });
  it("an older app sending just the ride type still books (any vehicle for it)", async () => {
    const r = await call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary" }));
    const t = await trip(r.tripId);
    expect(t.categoryVehicles).toEqual(expect.arrayContaining(["Car", "SUV"]));
    await call(T.trip_cancel, as(pax, { tripId: r.tripId }));
  });
});

describe("each car type has its own price (v7.40)", () => {
  it("SUV at 125% costs a quarter more than a Car for the same ride type; the booking keeps that fare and its split", async () => {
    await call(T.admin_trip_config, admin("super_admin", { set: { vehiclePricePct: { ZM: { Car: 100, SUV: 125 } } } }));
    const q = await call(T.trip_quote, as(pax, { pickup: PICK, dropoff: DROP }));
    const o = (id: string) => q.options.find((x: any) => x.categoryId === id);
    expect(o("ordinary.Car").pricePct).toBe(100);
    expect(o("ordinary.SUV").pricePct).toBe(125);
    expect(o("ordinary.SUV").fareNgwee).toBeGreaterThan(o("ordinary.Car").fareNgwee);
    expect(Math.abs(o("ordinary.SUV").fareNgwee - o("ordinary.Car").fareNgwee * 1.25)).toBeLessThanOrEqual(100); // rates rounded to the ngwee
    expect(o("ordinary.Car").vehicleHint).toMatch(/Saloon/);
    // cheapest first within each ride type
    const ord = q.options.filter((x: any) => x.tier === "ordinary").map((x: any) => x.fareNgwee);
    expect(ord).toEqual([...ord].sort((a: number, b: number) => a - b));
    // the price must be the one shown
    expect((await errOf(call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary.SUV", expectedFareNgwee: o("ordinary.Car").fareNgwee }))))?.message).toMatch(/fare is now/);
    const r = await call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary.SUV", expectedFareNgwee: o("ordinary.SUV").fareNgwee }));
    const t = await trip(r.tripId);
    expect(t.fees.fareNgwee).toBe(o("ordinary.SUV").fareNgwee);
    expect(t.fees.platformFeeNgwee + t.fees.socialFundNgwee + t.fees.driverEarningsNgwee).toBe(t.fees.fareNgwee);
    expect(t.fees.tariff).toMatchObject({ categoryId: "ordinary", vehicle: "SUV", vehiclePricePct: 125, baseFee: 25 });
    expect(t.notifiedRiders).toContain(suv);
    expect(t.notifiedRiders).not.toContain(car);
    await call(T.trip_cancel, as(pax, { tripId: r.tripId }));
    expect((await errOf(call(T.admin_trip_config, admin("super_admin", { set: { vehiclePricePct: { ZM: { SUV: 500 } } } }))))?.message).toMatch(/50–300%/);
    await call(T.admin_trip_config, admin("super_admin", { set: { vehiclePricePct: {} } }));
  });
});

describe("no drivers in the area", () => {
  it("the quote says so with options, and the passenger is told once when the request finds nobody", async () => {
    await offline(car, suv);
    const q = await call(T.trip_quote, as(pax2, { pickup: PICK, dropoff: DROP }));
    expect(q.noDriversNote).toMatch(/No drivers are free near your pickup.*schedule the ride for later/);
    expect(q.options.every((o: any) => o.driversAvailable === 0 && /No drivers free nearby/.test(o.hint))).toBe(true);
    const r = await call(T.trip_request, as(pax2, { pickup: PICK, dropoff: DROP, categoryId: "ordinary.Car" }));
    const t = await trip(r.tripId);
    expect(t.noDriversToldAt).toBeTruthy();
    const told = (await db.collection(`notifications/${pax2}/items`).get()).docs.map((d) => d.data())
      .filter((n) => n.type === "TRIP_NO_DRIVERS_YET");
    expect(told.length).toBe(1);
    expect(told[0].body).toMatch(/cancel now at no charge/);
    await T.offerTrip(r.tripId); // a later wave doesn't repeat it
    expect((await db.collection(`notifications/${pax2}/items`).get()).docs.filter((d) => d.get("type") === "TRIP_NO_DRIVERS_YET").length).toBe(1);
    await call(T.trip_cancel, as(pax2, { tripId: r.tripId }));
    await online(car, suv);
  });
});

describe("finding a driver map and live route", () => {
  it("shows the passenger nearby drivers (rounded, with distance, no names) and nobody else; empty once assigned", async () => {
    await db.doc(`riderLocations/${car}`).set({ lat: -15.41234, lng: 28.28765, lastAcceptedAt: Date.now() });
    await db.doc(`riderLocations/${suv}`).set({ lat: -15.42, lng: 28.29, lastAcceptedAt: Date.now() });
    const r = await call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary" }));
    const n = await call(T.trip_nearbyDrivers, as(pax, { tripId: r.tripId }));
    expect(n.available).toBe(2);
    expect(n.drivers[0]).toEqual({ lat: -15.412, lng: 28.288, distanceKm: expect.any(Number), etaMin: expect.any(Number), vehicle: "Car", offered: true });
    expect(n.drivers[0].distanceKm).toBeLessThan(1);
    expect(JSON.stringify(n)).not.toMatch(/Driver m|msisdn|\+260/);
    expect((await errOf(call(T.trip_nearbyDrivers, as(outsider, { tripId: r.tripId }))))?.code).toBe("not-found");
    // before a driver: no route
    expect((await call(T.trip_route, as(pax, { tripId: r.tripId }))).leg).toBeNull();
    await call(T.rider_acceptTrip, as(car, { tripId: r.tripId }, "RIDER"));
    expect((await call(T.trip_nearbyDrivers, as(pax, { tripId: r.tripId }))).drivers).toEqual([]);
    const route = await call(T.trip_route, as(pax, { tripId: r.tripId }));
    expect(route.leg).toBe("PICKUP");
    expect(route.path.length).toBeGreaterThanOrEqual(2);
    expect(route.path[0]).toEqual({ lat: -15.41234, lng: 28.28765 });
    expect(route.distanceM).toBeGreaterThan(0);
    expect((await call(T.trip_route, as(car, { tripId: r.tripId }, "RIDER"))).leg).toBe("PICKUP");
    expect((await errOf(call(T.trip_route, as(outsider, { tripId: r.tripId }))))?.code).toBe("not-found");
    await call(T.trip_cancel, as(pax, { tripId: r.tripId }));
    await online(car, suv);
  });
});

describe("before booking: drivers around the detected pickup, route and pickup times on the quote", () => {
  it("shows free drivers near the pickup (rounded, no names), the nearest one's minutes, and each car type's pickup time", async () => {
    await online(car, suv);
    await db.doc(`riderLocations/${car}`).set({ lat: -15.41234, lng: 28.28765, lastAcceptedAt: Date.now() });
    await db.doc(`riderLocations/${suv}`).set({ lat: -15.44, lng: 28.33, lastAcceptedAt: Date.now() });
    const n = await call(T.ride_nearby, as(pax, { pickup: PICK }));
    expect(n.pickup).toMatchObject({ lat: PICK.lat, lng: PICK.lng, cityId });
    expect(n.available).toBe(2);
    expect(n.drivers[0]).toEqual({ lat: -15.412, lng: 28.288, distanceKm: expect.any(Number), etaMin: expect.any(Number), vehicle: "Car" });
    expect(n.nearestEtaMin).toBe(n.drivers[0].etaMin);
    expect(JSON.stringify(n)).not.toMatch(/Driver m|msisdn|\+260|mCar_|mSuv_/);
    const q = await call(T.trip_quote, as(pax, { pickup: PICK, dropoff: DROP }));
    const o = (id: string) => q.options.find((x: any) => x.categoryId === id);
    expect(o("ordinary.Car").pickupEtaMin).toBe(n.drivers[0].etaMin);
    expect(o("ordinary.SUV").pickupEtaMin).toBeGreaterThanOrEqual(o("ordinary.Car").pickupEtaMin);
    // The route line for the map runs from the pickup to the destination.
    expect(q.path.length).toBeGreaterThanOrEqual(2);
    expect(q.path[0]).toEqual({ lat: PICK.lat, lng: PICK.lng });
    expect(q.path[q.path.length - 1]).toEqual({ lat: DROP.lat, lng: DROP.lng });
    expect(q.nearbyDrivers.length).toBe(2);
    // A stale position (over 15 minutes) isn't placed on the map.
    await db.doc(`riderLocations/${suv}`).set({ lat: -15.44, lng: 28.33, lastAcceptedAt: Date.now() - 20 * 60_000 });
    expect((await call(T.ride_nearby, as(pax, { pickup: PICK }))).available).toBe(1);
  });
});

describe("Guardian: share the trip with trusted contacts", () => {
  it("explains what's missing, then shares at the start (or now), each contact once", async () => {
    await call(G.admin_guardian_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true } }, confirm: "TURN ON" }));
    const r = await call(T.trip_request, as(pax2, { pickup: PICK, dropoff: DROP, categoryId: "ordinary" }));
    expect((await errOf(call(T.trip_shareContacts, as(pax2, { tripId: r.tripId }))))?.message).toMatch(/Add a trusted contact/);
    await db.doc(`users/${pax2}/guardianContacts/c1`).set({ name: "Mum", phone: "+260977000111", status: "pending" });
    expect((await errOf(call(T.trip_shareContacts, as(pax2, { tripId: r.tripId }))))?.message).toMatch(/haven't confirmed yet/);
    await db.doc(`users/${pax2}/guardianContacts/c1`).set({ status: "verified" }, { merge: true });
    expect((await errOf(call(T.trip_shareContacts, as(outsider, { tripId: r.tripId }))))?.code).toBe("not-found");
    expect(await call(T.trip_shareContacts, as(pax2, { tripId: r.tripId }))).toMatchObject({ atStart: true });
    expect((await trip(r.tripId)).shareWithContacts).toBe(true);
    // once the trip is under way, sharing texts the link now, and only once
    await db.doc(`trips/${r.tripId}`).update({ status: "IN_PROGRESS" });
    const before = sink.length;
    expect((await call(T.trip_shareContacts, as(pax2, { tripId: r.tripId }))).shared).toBe(1);
    expect((await call(T.trip_shareContacts, as(pax2, { tripId: r.tripId }))).shared).toBe(0);
    const sent = sink.slice(before).filter((m) => m.to === "+260977000111");
    expect(sent.length).toBe(1);
    expect(sent[0].text).toMatch(/Follow it live/);
    await db.doc(`trips/${r.tripId}`).update({ status: "CANCELLED" });
    await db.doc("config/guardian").delete().catch(() => undefined); G._clearGuardianCache();
  });
});
