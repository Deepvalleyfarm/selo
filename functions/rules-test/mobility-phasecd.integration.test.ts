/**
 * Mobility Phase C/D acceptance against the Firestore emulator, on the real callables:
 *  - book for someone else (traveller texted the PIN and driver; traveller pays on their own phone);
 *  - scheduled rides (not offered until shortly before pickup; free to cancel);
 *  - driver offers / negotiated fare (within limits; passenger chooses; agreed fare is what's collected);
 *  - passenger preferences (only drivers whose vehicle has the feature) and multi-stop fares;
 *  - business rides (authorised bookers, limits, monthly spend and statement);
 *  - carpooling (route fit, transactional seat holds, no overbooking, per-seat PIN → pay → board → drop, independent
 *    escrow per passenger, hold expiry, journey cancel refunds);
 *  - malicious calls on other people's bookings and the new switches.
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
let sink: { to: string; text: string; eventType?: string }[];
const calls: { url: string; body: any }[] = [];
const R = Date.now().toString(36);
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown> = {}, role = "BUYER") => ({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1", headers: {} } });
const admin = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `adm-${role}-${R}`, token: { admin: role, email: `${role}@test` } }, rawRequest: {} });
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const n7 = (k: number) => String(1_000_000 + ((Date.now() + k * 7919) % 8_999_999)).slice(-7);
const phone = (k: number) => `+26097${n7(k)}`;
const YEAR = 365 * 86_400_000;

const RIDES = [
  { id: "ordinary", baseFee: 20, perKm: 7, minFee: 30, seats: 4, platformPct: 8 },
  { id: "luxury", baseFee: 30, perKm: 10, minFee: 45, seats: 4, platformPct: 8 },
];
const PICK = { lat: -15.4167, lng: 28.2833, label: "Cairo Road" }, DROP = { lat: -15.4400, lng: 28.3200, label: "Arcades" };
const STOP = { lat: -15.4000, lng: 28.3150, label: "Kabulonga shops" };
const pax = `cPax_${R}`, pax2 = `cPax2_${R}`, pax3 = `cPax3_${R}`, booker = `cBook_${R}`, outsider = `cOut_${R}`;
const car1 = `cCar1_${R}`, car2 = `cCar2_${R}`, pooler = `cPool_${R}`;
const ORG = `org_${"ab12".repeat(4)}`;
const approved = (...s: string[]) => Object.fromEntries(s.map((k) => [k, { status: "APPROVED", atMs: 1, by: "test" }]));
const goodOperator = () => ({ licenceClass: "B", licenceExpiryMs: Date.now() + YEAR, insuranceExpiryMs: Date.now() + YEAR });
let cityId = "";

async function rider(uid: string, vehicle: string, extra: Record<string, unknown> = {}) {
  await db.doc(`users/${uid}`).set({ role: "RIDER", fullName: `Driver ${uid.slice(0, 5)}`, msisdn: phone(uid.length + vehicle.length), accountStatus: "ACTIVE", kycStatus: "VERIFIED",
    vehicle, countryCode: "ZM", vehicleDetails: { plate: `B${uid.slice(1, 4).toUpperCase()} 1`, make: "Toyota", model: "Corolla", colour: "White" }, ...extra });
  await db.doc(`riderWallets/${uid}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, socialFundNgwee: 0 });
  await db.doc(`riderPresence/${uid}`).set({ isOnline: true, activeCount: 0 });
  await db.doc(`riderAreas/${uid}`).set({ cityId, cityName: "Lusaka", wholeCity: true, neighbourhoods: [] });
}
const trip = async (id: string) => (await db.doc(`trips/${id}`).get()).data()!;
const seat = async (id: string) => (await db.doc(`carpoolSeats/${id}`).get()).data()!;
const journey = async (id: string) => (await db.doc(`carpoolJourneys/${id}`).get()).data()!;
const collects = () => calls.filter((c) => c.url.includes("collections"));
async function setMobility(set: Record<string, unknown>, confirm = "AUTHORISE") {
  const cur = (await call(M.admin_mobility_config, admin("super_admin"))).config;
  return call(M.admin_mobility_config, admin("super_admin", { set: { ...cur, ...set, booking: { ...cur.booking, ...(set.booking as any ?? {}) } }, confirm }));
}
const free = async (...uids: string[]) => { for (const u of uids) await db.doc(`riderPresence/${u}`).set({ activeCount: 0 }, { merge: true }); };
async function arriveAndPin(id: string, driver: string) {
  await call(T.rider_tripArrived, as(driver, { tripId: id, lat: PICK.lat, lng: PICK.lng }, "RIDER"));
  const pin = (await db.doc(`trips/${id}/private/boarding`).get()).get("pin");
  return call(T.rider_tripStart, as(driver, { tripId: id, pin }, "RIDER"));
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  await reachOff(db);
  T = await import("../src/trips");
  M = await import("../src/mobility");
  sink = (await import("../src/sms")).smsTestSink!;
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any, init: any) => { calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  cityId = (await import("../src/parcel-rules")).cityOf(PICK)!.id;
  await db.doc("config/trips").delete().catch(() => undefined);
  await db.doc("config/mobility").delete().catch(() => undefined); await reachOff(db);
  T._clearTripsCache(); M._clearMobilityCache();
  await call(T.admin_trip_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true }, rides: { ZM: RIDES } }, confirm: "TURN ON" }));
  for (const u of [pax, pax2, pax3, booker, outsider]) await db.doc(`users/${u}`).set({ role: "BUYER", fullName: `Passenger ${u.slice(0, 5)}`, msisdn: phone(u.length * 3), accountStatus: "ACTIVE", countryCode: "ZM" });
  await rider(car1, "Car", { serviceApprovals: approved("passenger"), operator: goodOperator(), vehicleFeatures: ["AC"] });
  await rider(car2, "Car", { serviceApprovals: approved("passenger"), operator: goodOperator() });
  await rider(pooler, "SUV", { serviceApprovals: approved("passenger", "carpool"), operator: goodOperator() });
  await db.doc(`riderPresence/${pooler}`).set({ isOnline: false }, { merge: true }); // the carpool driver isn't taking solo rides
});

afterAll(async () => {
  await db.doc("config/trips").delete().catch(() => undefined);
  await db.doc("config/mobility").delete().catch(() => undefined); await reachOff(db);
});

describe("book for someone else (§5.3)", () => {
  it("the traveller gets the PIN and the driver by SMS, the driver sees the traveller, and the traveller pays on their phone", async () => {
    const before = sink.length;
    const r = await call(T.trip_request, as(booker, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", forOther: { name: "Grace Mwale", msisdn: "0977111222" }, payer: "PASSENGER" }));
    const t = await trip(r.tripId);
    expect(t).toMatchObject({ passengerUid: booker, passengerName: "Grace Mwale", bookedFor: { name: "Grace Mwale", msisdn: "+260977111222" }, payer: "PASSENGER", walletMsisdn: "+260977111222" });
    const pin = (await db.doc(`trips/${r.tripId}/private/boarding`).get()).get("pin");
    const toTraveller = sink.slice(before).filter((m) => m.to === "+260977111222");
    expect(toTraveller[0].text).toContain(pin);
    // a second ride for the same traveller is refused; the booker may book for someone else at the same time
    expect((await errOf(call(T.trip_request, as(booker, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", forOther: { name: "Grace Mwale", msisdn: "0977111222" } }))))?.message).toMatch(/already has a ride/);
    await free(car1, car2);
    await call(T.rider_acceptTrip, as(car1, { tripId: r.tripId }, "RIDER"));
    expect(sink.slice(before).some((m) => m.to === "+260977111222" && m.eventType === "TRIP_DRIVER_FOR_YOU" && m.text.includes("plate"))).toBe(true);
    const asDriver = await call(T.trip_get, as(car1, { tripId: r.tripId }, "RIDER"));
    expect(asDriver.passenger.name).toBe("Grace Mwale");
    expect(asDriver.boardingPin).toBeNull();
    const n = collects().length;
    expect((await arriveAndPin(r.tripId, car1)).status).toBe("AWAITING_PAYMENT");
    // the payment prompt went straight to the traveller's number
    const c = collects().slice(n);
    expect(c.length).toBe(1);
    expect(JSON.stringify(c[0].body)).toContain("977111222");
    await call(T.trip_cancel, as(booker, { tripId: r.tripId }));
  });
  it("is refused where the country switched it off", async () => {
    await setMobility({ booking: { bookForOther: { ZM: false } } });
    expect((await errOf(call(T.trip_request, as(booker, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", forOther: { name: "Ann", msisdn: "0977111333" } }))))?.message).toMatch(/isn't available/);
    await setMobility({ booking: { bookForOther: {} } });
  });
});

describe("scheduled rides", () => {
  it("are off until switched on, then wait without offering drivers until shortly before the pickup", async () => {
    const at = Date.now() + 2 * 3_600_000;
    expect((await errOf(call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", scheduledForMs: at }))))?.message).toMatch(/Scheduled rides aren't available/);
    await setMobility({ booking: { scheduled: { ZM: true } } });
    expect((await errOf(call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", scheduledForMs: Date.now() + 5 * 60_000 }))))?.message).toMatch(/at least 30 minutes/);
    const r = await call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", scheduledForMs: at }));
    expect(r.status).toBe("SCHEDULED");
    let t = await trip(r.tripId);
    expect(t.notifiedRiders).toEqual([]);
    await free(car1, car2);
    await T.tripsTick(Date.now());
    expect((await trip(r.tripId)).status).toBe("SCHEDULED");
    // 15 minutes before pickup it goes to drivers
    await T.tripsTick(at - 14 * 60_000);
    t = await trip(r.tripId);
    expect(t.status).toBe("SEARCHING");
    expect(t.notifiedRiders.length).toBeGreaterThan(0);
    await call(T.trip_cancel, as(pax, { tripId: r.tripId }));
  });
  it("a scheduled ride can be cancelled for free and doesn't block booking a ride now", async () => {
    const r = await call(T.trip_request, as(pax2, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", scheduledForMs: Date.now() + 3 * 3_600_000 }));
    const now = await call(T.trip_request, as(pax2, { pickup: PICK, dropoff: DROP, categoryId: "ordinary" }));
    expect(now.status).toBe("SEARCHING");
    const n = collects().length;
    await call(T.trip_cancel, as(pax2, { tripId: r.tripId }));
    await call(T.trip_cancel, as(pax2, { tripId: now.tripId }));
    expect((await trip(r.tripId)).status).toBe("CANCELLED");
    expect(collects().length).toBe(n);
  });
});

describe("driver offers and negotiated fare (§5.2)", () => {
  it("needs AUTHORISE to switch on, and is refused where it's off", async () => {
    expect((await errOf(call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", mode: "OFFERS" }))))?.message).toMatch(/Driver offers aren't available/);
    expect((await errOf(setMobility({ booking: { offers: { ZM: true } } }, "")))?.message).toMatch(/AUTHORISE/);
    await setMobility({ booking: { offers: { ZM: true } } });
  });
  it("drivers offer within the limits, the passenger chooses, and the agreed fare is what's collected", async () => {
    await free(car1, car2);
    const r = await call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", mode: "OFFERS" }));
    const t = await trip(r.tripId);
    const std = t.platformFareNgwee;
    expect(t.notifiedRiders).toEqual(expect.arrayContaining([car1, car2]));
    expect((await errOf(call(T.rider_acceptTrip, as(car1, { tripId: r.tripId }, "RIDER"))))?.message).toMatch(/offer/i);
    expect((await errOf(call(T.rider_tripBid, as(car1, { tripId: r.tripId, fareNgwee: Math.round(std * 2) }, "RIDER"))))?.message).toMatch(/between/);
    expect((await errOf(call(T.rider_tripBid, as(pooler, { tripId: r.tripId, fareNgwee: std }, "RIDER"))))?.message).toMatch(/isn't taking offers from you/);
    await call(T.rider_tripBid, as(car1, { tripId: r.tripId, fareNgwee: Math.round(std * 1.2) }, "RIDER"));
    await call(T.rider_tripBid, as(car2, { tripId: r.tripId, fareNgwee: Math.round(std * 0.9) }, "RIDER"));
    const offers = (await call(T.trip_offers, as(pax, { tripId: r.tripId }))).offers;
    expect(offers.map((o: any) => o.riderUid)).toEqual([car2, car1]);
    expect((await errOf(call(T.trip_chooseOffer, as(outsider, { tripId: r.tripId, riderUid: car2 }))))?.code).toBe("not-found");
    await call(T.trip_chooseOffer, as(pax, { tripId: r.tripId, riderUid: car2 }));
    const after = await trip(r.tripId);
    expect(after).toMatchObject({ status: "DRIVER_ASSIGNED", riderUid: car2, agreedFareNgwee: Math.round(std * 0.9) });
    expect(after.fees.fareNgwee).toBe(Math.round(std * 0.9));
    expect(after.fees.driverEarningsNgwee + after.fees.platformFeeNgwee + after.fees.socialFundNgwee).toBe(after.fees.fareNgwee);
    await arriveAndPin(r.tripId, car2);
    const n = collects().length;
    await call(T.trip_pay, as(pax, { tripId: r.tripId, walletMsisdn: "0971200002" }));
    expect(collects()[n].body.amount ?? JSON.stringify(collects()[n].body)).toBeTruthy();
    expect(JSON.stringify(collects()[n].body)).toContain(String((Math.round(std * 0.9) / 100)));
    await call(T.trip_cancel, as(pax, { tripId: r.tripId }));
  });
  it("an expired offer can't be chosen, and the passenger's proposed fare must be within the limits", async () => {
    await free(car1, car2);
    const base = await call(T.trip_quote, as(pax, { pickup: PICK, dropoff: DROP }));
    const std = base.options.find((o: any) => o.tier === "ordinary").fareNgwee;
    expect(base.booking).toMatchObject({ offers: true, scheduled: true, bookForOther: true, carpool: false });
    expect((await errOf(call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", mode: "OFFERS", proposedFareNgwee: Math.round(std * 0.5) }))))?.message).toMatch(/between/);
    const r = await call(T.trip_request, as(pax, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", mode: "OFFERS", proposedFareNgwee: Math.round(std * 0.85) }));
    await call(T.rider_tripBid, as(car1, { tripId: r.tripId }, "RIDER")); // at the passenger's price
    expect((await db.doc(`trips/${r.tripId}/bids/${car1}`).get()).get("fareNgwee")).toBe(Math.round(std * 0.85));
    await db.doc(`trips/${r.tripId}/bids/${car1}`).update({ expiresAtMs: Date.now() - 1 });
    expect((await errOf(call(T.trip_chooseOffer, as(pax, { tripId: r.tripId, riderUid: car1 }))))?.message).toMatch(/expired/);
    await call(T.trip_cancel, as(pax, { tripId: r.tripId }));
  });
});

describe("preferences and multi-stop (§12.3)", () => {
  it("only offered preferences are accepted, and only drivers with the feature are offered the ride", async () => {
    await free(car1, car2);
    expect((await errOf(call(T.trip_request, as(pax3, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", preferences: ["AC"] }))))?.message).toMatch(/isn't offered/);
    await setMobility({ booking: { preferences: { ZM: ["AC", "QUIET"] } } });
    const r = await call(T.trip_request, as(pax3, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", preferences: ["AC", "QUIET"] }));
    const t = await trip(r.tripId);
    expect(t.notifiedRiders).toContain(car1);
    expect(t.notifiedRiders).not.toContain(car2);
    expect((await errOf(call(T.rider_acceptTrip, as(car2, { tripId: r.tripId }, "RIDER"))))?.message).toMatch(/air conditioning/);
    await call(T.trip_cancel, as(pax3, { tripId: r.tripId }));
  });
  it("drivers set their vehicle's features themselves (only known features are kept)", async () => {
    await call(M.rider_operatorProfile, as(car2, { set: { features: ["AC", "JACUZZI", "QUIET"] } }, "RIDER"));
    expect((await db.doc(`users/${car2}`).get()).get("vehicleFeatures")).toEqual(["AC"]);
    const p = await call(M.rider_operatorProfile, as(car2, {}, "RIDER"));
    expect(p.featureOptions.map((f: any) => f.id)).not.toContain("QUIET");
    await db.doc(`users/${car2}`).update({ vehicleFeatures: [] });
  });
  it("a stop on the way is priced into the fare; too many stops are refused", async () => {
    const plain = await call(T.trip_quote, as(pax3, { pickup: PICK, dropoff: DROP }));
    const via = await call(T.trip_quote, as(pax3, { pickup: PICK, dropoff: DROP, stops: [STOP] }));
    expect(via.distanceKm).toBeGreaterThan(plain.distanceKm);
    expect(via.options[0].fareNgwee).toBeGreaterThan(plain.options[0].fareNgwee);
    expect((await errOf(call(T.trip_quote, as(pax3, { pickup: PICK, dropoff: DROP, stops: [STOP, STOP, STOP] }))))?.message).toMatch(/at most 2 stops/);
    const r = await call(T.trip_request, as(pax3, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", stops: [STOP] }));
    expect((await trip(r.tripId)).stops[0].label).toBe("Kabulonga shops");
    await call(T.trip_cancel, as(pax3, { tripId: r.tripId }));
  });
});

describe("business rides (§12.1)", () => {
  beforeAll(async () => {
    await db.doc(`orgs/${ORG}`).set({ kind: "corporate", status: "active", tradingName: "Acme Ltd", countryCode: "ZM",
      mobility: { enabled: true, perTripLimitNgwee: 0, monthlyLimitNgwee: 0, requireReference: true } });
    await db.doc(`orgMembers/${ORG}_${booker}`).set({ orgId: ORG, uid: booker, kind: "corporate", role: "booking_officer", status: "active" });
    await db.doc(`orgMembers/${ORG}_${pax}`).set({ orgId: ORG, uid: pax, kind: "corporate", role: "finance_officer", status: "active" });
  });
  it("off until authorised; then only bookers, with the reference and within the limits; paid rides count and show on the statement", async () => {
    const req = (who: string, extra: Record<string, unknown> = {}) => call(T.trip_request, as(who, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", orgId: ORG, businessRef: "CC-100",
      forOther: { name: "Visitor One", msisdn: "0977222333" }, ...extra }));
    expect((await errOf(req(booker)))?.message).toMatch(/Business rides aren't available/);
    await setMobility({ booking: { corporate: { ZM: true }, offers: {} } });
    expect((await call(T.trip_quote, as(booker, { pickup: PICK, dropoff: DROP }))).booking.accounts).toEqual([{ orgId: ORG, name: "Acme Ltd", requireReference: true }]);
    expect((await call(T.trip_quote, as(pax, { pickup: PICK, dropoff: DROP }))).booking.accounts).toEqual([]);
    expect((await errOf(req(outsider)))?.code).toBe("permission-denied");
    expect((await errOf(req(pax)))?.message).toMatch(/can't do this/);   // finance officer can't book
    expect((await errOf(req(booker, { businessRef: "" })))?.message).toMatch(/reference/);
    await db.doc(`orgs/${ORG}`).update({ "mobility.perTripLimitNgwee": 100 });
    expect((await errOf(req(booker)))?.message).toMatch(/limit per trip/);
    await db.doc(`orgs/${ORG}`).update({ "mobility.perTripLimitNgwee": 0 });
    await free(car1, car2);
    const r = await req(booker);
    const t = await trip(r.tripId);
    expect(t).toMatchObject({ orgId: ORG, orgName: "Acme Ltd", businessRef: "CC-100" });
    await call(T.rider_acceptTrip, as(car1, { tripId: r.tripId }, "RIDER"));
    await arriveAndPin(r.tripId, car1);
    const { reference } = await call(T.trip_pay, as(booker, { tripId: r.tripId, walletMsisdn: "0971200002" }));
    await T.onTripCollection(reference, true, "Successful");
    const month = new Date().toISOString().slice(0, 7).replace("-", "");
    expect((await db.doc(`orgRideSpend/${ORG}_${month}`).get()).get("spentNgwee")).toBe(t.fees.fareNgwee);
    const st = await call(T.org_rideStatement, as(pax, { orgId: ORG }));
    expect(st.rides.find((x: any) => x.id === r.tripId)).toMatchObject({ passenger: "Visitor One", reference: "CC-100", paid: true });
    expect((await errOf(call(T.org_rideStatement, as(booker, { orgId: ORG }))))?.message).toMatch(/can't do this/);
    // refunded rides come off the monthly spend
    await call(T.trip_cancel, as(booker, { tripId: r.tripId }));
    expect((await db.doc(`orgRideSpend/${ORG}_${month}`).get()).get("spentNgwee")).toBe(0);
  });
});

describe("carpooling (§6)", () => {
  const ORIGIN = { lat: -15.4100, lng: 28.2700, label: "Town" }, DEST = { lat: -15.4100, lng: 28.3600, label: "East Park" };
  const P1 = { lat: -15.4105, lng: 28.2900, label: "P1" }, D1 = { lat: -15.4110, lng: 28.3300, label: "D1" };
  const P2 = { lat: -15.4102, lng: 28.3000, label: "P2" }, D2 = { lat: -15.4100, lng: 28.3550, label: "D2" };
  let jid = "", maxPrice = 0;

  it("is off until a Super Admin authorises it; only drivers approved for carpooling can publish", async () => {
    const off = await errOf(call(T.carpool_publish, as(pooler, { origin: ORIGIN, destination: DEST, departAtMs: Date.now() + 3_600_000, seats: 2, pricePerSeatNgwee: 1000 }, "RIDER")));
    expect(off?.message).toMatch(/Carpooling isn't available/);
    expect((await errOf(setMobility({ carpool: { ZM: true } }, "")))?.message).toMatch(/AUTHORISE/);
    await setMobility({ carpool: { ZM: true } });
    expect((await errOf(call(T.carpool_publish, as(car2, { origin: ORIGIN, destination: DEST, departAtMs: Date.now() + 3_600_000, seats: 2, pricePerSeatNgwee: 1000 }, "RIDER"))))?.message).toMatch(/Ask for this service|haven't|approved|request/i);
  });
  it("price per seat is capped and seats can't exceed the car", async () => {
    const cap = await call(T.carpool_priceCap, as(pooler, { origin: ORIGIN, destination: DEST }, "RIDER"));
    maxPrice = cap.maxPriceNgwee;
    expect(cap.maxSeats).toBe(6);
    const base = { origin: ORIGIN, destination: DEST, departAtMs: Date.now() + 3_600_000 };
    expect((await errOf(call(T.carpool_publish, as(pooler, { ...base, seats: 2, pricePerSeatNgwee: maxPrice + 100 }, "RIDER"))))?.message).toMatch(/Price per seat/);
    expect((await errOf(call(T.carpool_publish, as(pooler, { ...base, seats: 7, pricePerSeatNgwee: maxPrice }, "RIDER"))))?.message).toMatch(/1–6 seats/);
    jid = (await call(T.carpool_publish, as(pooler, { ...base, seats: 2, pricePerSeatNgwee: maxPrice }, "RIDER"))).journeyId;
    expect((await errOf(call(T.carpool_publish, as(pooler, { ...base, seats: 1, pricePerSeatNgwee: maxPrice }, "RIDER"))))?.message).toMatch(/current carpool/);
  });
  it("search finds journeys along the way only; seats are held without overbooking", async () => {
    const found = (await call(T.carpool_search, as(pax, { pickup: P1, dropoff: D1, seats: 1 }))).journeys;
    expect(found.map((j: any) => j.journeyId)).toContain(jid);
    const back = (await call(T.carpool_search, as(pax, { pickup: D1, dropoff: P1, seats: 1 }))).journeys;
    expect(back.map((j: any) => j.journeyId)).not.toContain(jid);
    const far = (await call(T.carpool_search, as(pax, { pickup: { lat: -15.46, lng: 28.29 }, dropoff: { lat: -15.46, lng: 28.33 }, seats: 1 }))).journeys;
    expect(far.map((j: any) => j.journeyId)).not.toContain(jid);
    // two seats left: three passengers try for one each at the same time → exactly two get one
    const tries = await Promise.all([pax, pax2, pax3].map((u, i) => errOf(call(T.carpool_book, as(u, { journeyId: jid, seats: 1, pickup: i ? P2 : P1, dropoff: i ? D2 : D1 })))));
    expect(tries.filter((x) => x === null).length).toBe(2);
    expect((await journey(jid)).seatsLeft).toBe(0);
    expect(collects().filter((c) => JSON.stringify(c.body).includes("carpool")).length).toBe(0); // nothing charged
  });
  it("each passenger: driver accepts → arrived → PIN → pays → boards → dropped; only that seat's money is released", async () => {
    const seats = (await db.collection("carpoolSeats").where("journeyId", "==", jid).where("status", "==", "REQUESTED").get()).docs.map((d) => d.data());
    const [a, b] = seats;
    expect((await errOf(call(T.carpool_respond, as(car1, { seatId: a.id, accept: true }, "RIDER"))))?.code).toBe("not-found");
    for (const s of seats) await call(T.carpool_respond, as(pooler, { seatId: s.id, accept: true }, "RIDER"));
    const refs: Record<string, string> = {};
    for (const s of [a, b]) {
      await call(T.carpool_arrived, as(pooler, { seatId: s.id, lat: s.pickup.lat, lng: s.pickup.lng }, "RIDER"));
      expect((await errOf(call(T.carpool_board, as(pooler, { seatId: s.id }, "RIDER"))))?.message).toMatch(/payment isn't confirmed|can't go/);
      const pin = (await db.doc(`carpoolSeats/${s.id}/private/boarding`).get()).get("pin");
      expect((await errOf(call(T.carpool_verifyPin, as(pooler, { seatId: s.id, pin: "0000" === pin ? "1111" : "0000" }, "RIDER"))))?.code).toBe("permission-denied");
      await call(T.carpool_verifyPin, as(pooler, { seatId: s.id, pin }, "RIDER"));
      expect((await errOf(call(T.carpool_pay, as(outsider, { seatId: s.id }))))?.code).toBe("not-found");
      refs[s.id] = (await call(T.carpool_pay, as(s.passengerUid, { seatId: s.id, walletMsisdn: "0971200002" }))).reference;
      await T.onCarpoolCollection(refs[s.id], true, "Successful");
      await T.onCarpoolCollection(refs[s.id], true, "Successful"); // duplicate callback: nothing more
      expect(await seat(s.id)).toMatchObject({ status: "PAID", escrowStatus: "HELD" });
      await call(T.carpool_board, as(pooler, { seatId: s.id }, "RIDER"));
    }
    expect((await journey(jid)).status).toBe("DEPARTED");
    expect((await db.collection("escrow_ledger").where("orderId", "in", [a.id, b.id]).where("type", "==", "HELD").get()).size).toBe(2);
    // drop the first passenger at their destination: only their seat is released
    await call(T.carpool_drop, as(pooler, { seatId: a.id, lat: a.dropoff.lat, lng: a.dropoff.lng }, "RIDER"));
    expect(await seat(a.id)).toMatchObject({ status: "COMPLETED", escrowStatus: "RELEASED" });
    expect(await seat(b.id)).toMatchObject({ status: "BOARDED", escrowStatus: "HELD" });
    expect((await errOf(call(T.carpool_completeJourney, as(pooler, { journeyId: jid }, "RIDER"))))?.message).toMatch(/Drop off/);
    // the second is dropped away from their destination: held until they confirm
    await call(T.carpool_drop, as(pooler, { seatId: b.id, lat: ORIGIN.lat, lng: ORIGIN.lng }, "RIDER"));
    expect(await seat(b.id)).toMatchObject({ status: "DROP_PENDING", escrowStatus: "HELD" });
    await call(T.carpool_confirm, as(b.passengerUid, { seatId: b.id }));
    expect((await seat(b.id)).escrowStatus).toBe("RELEASED");
    const w = (await db.doc(`riderWallets/${pooler}`).get()).data()!;
    expect(w.availableNgwee).toBe(a.fees.driverEarningsNgwee + b.fees.driverEarningsNgwee);
    await call(T.carpool_completeJourney, as(pooler, { journeyId: jid }, "RIDER"));
    expect((await journey(jid)).status).toBe("COMPLETED");
  });
  it("an unanswered request expires and gives the seat back; a cancelled journey refunds paid seats", async () => {
    const j2 = (await call(T.carpool_publish, as(pooler, { origin: ORIGIN, destination: DEST, departAtMs: Date.now() + 3_600_000, seats: 3, pricePerSeatNgwee: maxPrice }, "RIDER"))).journeyId;
    const s1 = (await call(T.carpool_book, as(pax, { journeyId: j2, seats: 1, pickup: P1, dropoff: D1 }))).seatId;
    const s2 = (await call(T.carpool_book, as(pax2, { journeyId: j2, seats: 2, pickup: P2, dropoff: D2 }))).seatId;
    expect((await journey(j2)).seatsLeft).toBe(0);
    await T.tripsTick(Date.now() + 11 * 60_000);
    expect((await seat(s1)).status).toBe("EXPIRED");
    expect((await seat(s2)).status).toBe("EXPIRED");
    expect((await journey(j2)).seatsLeft).toBe(3);
    expect((await journey(j2)).stops).toEqual([]);
    const s3 = (await call(T.carpool_book, as(pax3, { journeyId: j2, seats: 1, pickup: P1, dropoff: D1 }))).seatId;
    await call(T.carpool_respond, as(pooler, { seatId: s3, accept: true }, "RIDER"));
    await call(T.carpool_arrived, as(pooler, { seatId: s3, lat: P1.lat, lng: P1.lng }, "RIDER"));
    await call(T.carpool_verifyPin, as(pooler, { seatId: s3, pin: (await db.doc(`carpoolSeats/${s3}/private/boarding`).get()).get("pin") }, "RIDER"));
    const ref = (await call(T.carpool_pay, as(pax3, { seatId: s3, walletMsisdn: "0971200002" }))).reference;
    await T.onCarpoolCollection(ref, true, "Successful");
    const d = calls.filter((c) => c.url.includes("disbursements")).length;
    const res = await call(T.carpool_cancelJourney, as(pooler, { journeyId: j2, reason: "PERSONAL" }, "RIDER"));
    expect(res).toMatchObject({ confirmed: 1, refunded: 1 });
    expect(await seat(s3)).toMatchObject({ status: "CANCELLED", escrowStatus: "REFUNDED" });
    expect(calls.filter((c) => c.url.includes("disbursements")).length).toBe(d + 1);
    // a late duplicate success after the refund is not refunded twice
    await T.onCarpoolCollection(ref, true, "Successful");
    expect(calls.filter((c) => c.url.includes("disbursements")).length).toBe(d + 1);
  });
  it("the app sees carpooling only where it's on; a reported problem holds that seat's money until staff settle it", async () => {
    expect((await call(T.ride_availability, as(pax, { lat: PICK.lat, lng: PICK.lng }))).carpool).toBe(true);
    const j3 = (await call(T.carpool_publish, as(pooler, { origin: ORIGIN, destination: DEST, departAtMs: Date.now() + 3_600_000, seats: 2, pricePerSeatNgwee: maxPrice }, "RIDER"))).journeyId;
    const who = [[pax, P1, D1], [pax2, P2, D2]] as const;
    const ids: string[] = [];
    for (const [u, p, d] of who) ids.push((await call(T.carpool_book, as(u, { journeyId: j3, seats: 1, pickup: p, dropoff: d }))).seatId);
    for (const [i, [u, p]] of who.entries()) {
      const id = ids[i];
      await call(T.carpool_respond, as(pooler, { seatId: id, accept: true }, "RIDER"));
      await call(T.carpool_arrived, as(pooler, { seatId: id, lat: p.lat, lng: p.lng }, "RIDER"));
      await call(T.carpool_verifyPin, as(pooler, { seatId: id, pin: (await db.doc(`carpoolSeats/${id}/private/boarding`).get()).get("pin") }, "RIDER"));
      await T.onCarpoolCollection((await call(T.carpool_pay, as(u, { seatId: id, walletMsisdn: "0971200002" }))).reference, true, "Successful");
      await call(T.carpool_board, as(pooler, { seatId: id }, "RIDER"));
    }
    // both dropped short; one passenger reports a problem → auto-confirm releases only the other
    for (const id of ids) await call(T.carpool_drop, as(pooler, { seatId: id, lat: ORIGIN.lat, lng: ORIGIN.lng }, "RIDER"));
    await call(T.carpool_reportIssue, as(pax2, { seatId: ids[1], text: "Dropped far from my stop" }));
    await T.tripsTick(Date.now() + 3 * 3_600_000);
    expect((await seat(ids[0])).escrowStatus).toBe("RELEASED");
    expect((await seat(ids[1])).escrowStatus).toBe("HELD");
    expect((await errOf(call(T.admin_carpoolSettle, admin("operations", { seatId: ids[1], action: "refund", reason: "" }))))?.message).toMatch(/reason/);
    expect((await errOf(call(T.admin_carpoolSettle, admin("support", { seatId: ids[1], action: "refund", reason: "Dropped short, refund" }))))?.code).toBe("permission-denied");
    await call(T.admin_carpoolSettle, admin("operations", { seatId: ids[1], action: "refund", reason: "Dropped short, refund" }));
    expect((await seat(ids[1])).escrowStatus).toBe("REFUNDED");
    const list = (await call(T.admin_carpools, admin("operations"))).journeys.find((j: any) => j.id === j3);
    expect(list.seats.find((x: any) => x.id === ids[1]).issue).toBe("Dropped far from my stop");
    await call(T.carpool_completeJourney, as(pooler, { journeyId: j3 }, "RIDER"));
  });
  it("other people can't read or act on a booking", async () => {
    const s = (await db.collection("carpoolSeats").where("passengerUid", "==", pax3).limit(1).get()).docs[0].id;
    expect((await errOf(call(T.carpool_get, as(outsider, { seatId: s }))))?.code).toBe("not-found");
    expect((await errOf(call(T.carpool_cancelSeat, as(outsider, { seatId: s }))))?.code).toBe("not-found");
    expect((await errOf(call(T.carpool_get, as(outsider, { journeyId: jid }))))?.code).toBe("not-found");
    expect((await errOf(call(M.admin_mobility_config, admin("operations", { set: { carpool: { ZM: false } } }))))?.message).toMatch(/Only a Super Admin/);
  });
});
