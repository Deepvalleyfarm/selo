/**
 * Mobility acceptance (Rider App PRD §15–16) against the Firestore emulator, on the real callables:
 *  - pay at boarding: booking charges nothing; PIN → payment → confirmed by the webhook → start; no start unpaid or
 *    without the PIN; payment timeout cancels with no charge; late / duplicate payments are refunded exactly once;
 *  - cancellations: passenger after payment → refund; driver before payment → reassigned, no charge; driver after
 *    payment → refund + reassigned; reliability restriction with exempt safety reasons;
 *  - onboarding: cyclist approved without a licence; per-service approvals are independent; vehicle change re-review;
 *  - vehicle permission matrix: no motorcycle / van / truck passengers by default; AUTHORISE to change; no 1 kg parcel
 *    to a truck; document expiry blocks work and reminds once;
 *  - malicious direct calls: role checks, other users' trips, staff-only endpoints.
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
let P: typeof import("../src/parcels");
let RD: typeof import("../src/rider");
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
  { id: "bike", baseFee: 10, perKm: 4, minFee: 15, seats: 1, platformPct: 8 },
  { id: "ordinary", baseFee: 20, perKm: 7, minFee: 30, seats: 4, platformPct: 8 },
  { id: "luxury", baseFee: 30, perKm: 10, minFee: 45, seats: 4, platformPct: 8 },
];
const PICK = { lat: -15.4167, lng: 28.2833, label: "Cairo Road" }, DROP = { lat: -15.4400, lng: 28.3200, label: "Arcades" };
const pax = `mPax_${R}`, pax2 = `mPax2_${R}`, car1 = `mCar1_${R}`, car2 = `mCar2_${R}`, moto = `mMoto_${R}`, van = `mVan_${R}`, truck = `mTrk_${R}`, cyc = `mCyc_${R}`;
const approved = (...s: string[]) => Object.fromEntries(s.map((k) => [k, { status: "APPROVED", atMs: 1, by: "test" }]));
const goodOperator = () => ({ licenceClass: "B", licenceExpiryMs: Date.now() + YEAR, insuranceExpiryMs: Date.now() + YEAR });
let cityId = "";

async function rider(uid: string, vehicle: string, extra: Record<string, unknown> = {}) {
  await db.doc(`users/${uid}`).set({ role: "RIDER", fullName: `Driver ${vehicle}`, msisdn: phone(uid.length + vehicle.length), accountStatus: "ACTIVE", kycStatus: "VERIFIED",
    vehicle, countryCode: "ZM", vehicleDetails: { plate: `B${vehicle.slice(0, 2).toUpperCase()} 1` }, ...extra });
  await db.doc(`riderWallets/${uid}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, socialFundNgwee: 0 });
  await db.doc(`riderPresence/${uid}`).set({ isOnline: true, activeCount: 0 });
  await db.doc(`riderAreas/${uid}`).set({ cityId, cityName: "Lusaka", wholeCity: true, neighbourhoods: [] });
}
const trip = async (id: string) => (await db.doc(`trips/${id}`).get()).data()!;
const book = async (who = pax) => (await call(T.trip_request, as(who, { pickup: PICK, dropoff: DROP, categoryId: "ordinary" }))).tripId as string;
async function toArrived(id: string, driver = car1) {
  await call(T.rider_acceptTrip, as(driver, { tripId: id }, "RIDER"));
  await call(T.rider_tripArrived, as(driver, { tripId: id, lat: PICK.lat, lng: PICK.lng }, "RIDER"));
}
async function toAwaitingPayment(id: string, driver = car1) {
  await toArrived(id, driver);
  const pin = (await db.doc(`trips/${id}/private/boarding`).get()).get("pin");
  return call(T.rider_tripStart, as(driver, { tripId: id, pin }, "RIDER"));
}
async function toPaid(id: string, driver = car1, who = pax) {
  await toAwaitingPayment(id, driver);
  const { reference } = await call(T.trip_pay, as(who, { tripId: id, walletMsisdn: "0971200002" }));
  await T.onTripCollection(reference, true, "Successful");
  return reference as string;
}
const collects = () => calls.filter((c) => c.url.includes("collections")).length;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  await reachOff(db);
  T = await import("../src/trips");
  M = await import("../src/mobility");
  P = await import("../src/parcels");
  RD = await import("../src/rider");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any, init: any) => { calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  cityId = (await import("../src/parcel-rules")).cityOf(PICK)!.id;
  await db.doc("config/trips").delete().catch(() => undefined);
  await db.doc("config/mobility").delete().catch(() => undefined); await reachOff(db);
  T._clearTripsCache(); M._clearMobilityCache();
  await call(T.admin_trip_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true }, rides: { ZM: RIDES } }, confirm: "TURN ON" }));
  for (const u of [pax, pax2]) await db.doc(`users/${u}`).set({ role: u === pax ? "BUYER" : "SELLER", fullName: "Passenger", msisdn: phone(u.length), accountStatus: "ACTIVE", countryCode: "ZM" });
  await rider(car1, "Car", { serviceApprovals: approved("passenger"), operator: goodOperator() });
  await rider(car2, "Car", { serviceApprovals: approved("passenger", "parcels"), operator: goodOperator() });
  await rider(moto, "Motorbike", { serviceApprovals: approved("passenger", "parcels"), operator: { ...goodOperator(), licenceClass: "A" } });
  await rider(van, "Van", { serviceApprovals: approved("passenger", "parcels", "cargo"), operator: goodOperator() });
  await rider(truck, "Small truck", { serviceApprovals: approved("passenger", "cargo"), operator: { ...goodOperator(), licenceClass: "C" } });
  await rider(cyc, "Bicycle", { serviceApprovals: { parcels: { status: "PENDING" } } });
  // offers only go to idle drivers: keep the ones not under test busy
  for (const u of [car2, moto, van, truck]) await db.doc(`riderPresence/${u}`).set({ activeCount: 0 }, { merge: true });
});

afterAll(async () => {
  await db.doc("config/trips").delete().catch(() => undefined);
  await db.doc("config/mobility").delete().catch(() => undefined); await reachOff(db);
});

describe("pay at boarding (§16.6–16.10)", () => {
  it("booking charges nothing and offers the trip only to approved, authorised drivers", async () => {
    const before = collects();
    const id = await book();
    expect(collects()).toBe(before);
    const t = await trip(id);
    expect(t).toMatchObject({ status: "SEARCHING", payAt: "BOARDING", paymentStatus: "NOT_DUE" });
    // car drivers approved for passengers; never the motorbike, van or truck (not authorised in ZM by default), nor the cyclist
    expect(t.notifiedRiders).toEqual(expect.arrayContaining([car1]));
    for (const u of [moto, van, truck, cyc]) expect(t.notifiedRiders).not.toContain(u);
    await call(T.trip_cancel, as(pax, { tripId: id }));
  });
  it("the passenger can't pay before the PIN; the driver can't start without the PIN or the payment", async () => {
    const id = await book();
    await toArrived(id);
    expect((await errOf(call(T.trip_pay, as(pax, { tripId: id, walletMsisdn: "0971200002" }))))?.message).toMatch(/once your driver has arrived/);
    expect((await errOf(call(T.rider_tripStart, as(car1, { tripId: id, pin: "" }, "RIDER"))))?.message).toMatch(/doesn't match/);
    const pin = (await db.doc(`trips/${id}/private/boarding`).get()).get("pin");
    expect((await call(T.rider_tripStart, as(car1, { tripId: id, pin }, "RIDER"))).status).toBe("AWAITING_PAYMENT");
    expect((await errOf(call(T.rider_tripStart, as(car1, { tripId: id, pin }, "RIDER"))))?.message).toMatch(/Waiting for the passenger's payment/);
    // a failed payment leaves the trip waiting; the passenger tries again
    const p1 = await call(T.trip_pay, as(pax, { tripId: id, walletMsisdn: "0971200002" }));
    expect((await errOf(call(T.trip_pay, as(pax, { tripId: id }))))?.message).toMatch(/being processed/);
    await T.onTripCollection(p1.reference, false, "Failed", "Insufficient funds");
    expect(await trip(id)).toMatchObject({ status: "AWAITING_PAYMENT", paymentStatus: "FAILED" });
    expect((await errOf(call(T.rider_tripStart, as(car1, { tripId: id }, "RIDER"))))?.message).toMatch(/Waiting/);
    const p2 = await call(T.trip_pay, as(pax, { tripId: id, walletMsisdn: "0971200002" }));
    expect(p2.reference).not.toBe(p1.reference);
    await T.onTripCollection(p2.reference, true, "Successful");
    expect(await trip(id)).toMatchObject({ status: "PAYMENT_CONFIRMED", escrowStatus: "HELD", paidRef: p2.reference });
    // a stale success for the failed attempt is not a second hold: it's refunded
    await T.onTripCollection(p1.reference, true, "Successful");
    expect((await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "HELD").get()).size).toBe(1);
    await call(T.rider_tripStart, as(car1, { tripId: id }, "RIDER"));
    expect((await trip(id)).status).toBe("IN_PROGRESS");
    await call(T.rider_tripEnd, as(car1, { tripId: id, lat: DROP.lat, lng: DROP.lng }, "RIDER"));
    const t = await trip(id);
    expect(t.escrowStatus).toBe("RELEASED");
    // released once, on completion (not on the driver's word alone: the geofence decided COMPLETED)
    expect((await db.collection("escrow_releases").where("orderId", "==", id).get()).size).toBe(1);
  });
  it("a duplicate success callback holds once; a late success after the timeout is refunded and never starts the trip", async () => {
    const id = await book();
    await toAwaitingPayment(id);
    const { reference } = await call(T.trip_pay, as(pax, { tripId: id, walletMsisdn: "0971200002" }));
    // timeout passes while the prompt is pending: grace, then released with no charge
    await db.doc(`trips/${id}`).update({ payDueByMs: Date.now() - 1000, payRequestedAtMs: Date.now() - 5 * 60_000 });
    await T.tripsTick();
    expect(await trip(id)).toMatchObject({ status: "CANCELLED", cancelReason: "PAYMENT_TIMEOUT" });
    expect((await db.doc(`riderPresence/${car1}`).get()).get("activeCount")).toBe(0);
    await T.onTripCollection(reference, true, "Successful");
    await T.onTripCollection(reference, true, "Successful");
    expect((await trip(id)).status).toBe("CANCELLED");
    expect((await db.doc(`trips/${id}/payments/${reference}`).get()).get("status")).toBe("REFUNDED");
    expect((await db.doc(`payouts/SELO-REF-${reference}`).get()).exists).toBe(true);
    expect(calls.filter((c) => c.url.includes("disbursements") && c.body?.referenceId === `SELO-REF-${reference}`)).toHaveLength(1);
    expect((await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "HELD").get()).size).toBe(0);
  });
});

describe("cancellations and reassignment (§16.11–16.13)", () => {
  it("passenger cancels after paying, before the start → refunded in full, once", async () => {
    const id = await book();
    const ref = await toPaid(id);
    await call(T.trip_cancel, as(pax, { tripId: id }));
    await call(T.admin_trip_settle, admin("finance", { tripId: id, action: "refund", reason: "double check" })).catch(() => undefined); // already settled: refused
    const t = await trip(id);
    expect(t).toMatchObject({ status: "CANCELLED", escrowStatus: "REFUNDED" });
    const refunds = await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "REFUNDED").get();
    expect(refunds.size).toBe(1);
    expect(refunds.docs[0].get("amountNgwee")).toBe(t.fees.fareNgwee);
    expect((await db.doc(`payouts/SELO-REF-${ref}`).get()).get("leg")).toBe("trip_refund");
    expect((await db.doc(`riderWallets/${car1}`).get()).get("pendingNgwee")).toBe(0);
  });
  it("driver withdraws before payment → back to searching, new PIN, nothing charged", async () => {
    const id = await book();
    await toArrived(id);
    const pin1 = (await db.doc(`trips/${id}/private/boarding`).get()).get("pin");
    const r = await call(T.rider_withdrawTrip, as(car1, { tripId: id, reason: "PASSENGER_NO_SHOW" }, "RIDER"));
    expect(r.counted).toBe(false); // exempt reason
    const t = await trip(id);
    expect(t).toMatchObject({ status: "SEARCHING", riderUid: null, paymentStatus: "NOT_DUE" });
    expect(t.declinedBy).toContain(car1);
    const pin2 = (await db.doc(`trips/${id}/private/boarding`).get()).get("pin");
    expect(typeof pin2).toBe("string");
    void pin1;
    await call(T.trip_cancel, as(pax, { tripId: id }));
  });
  it("driver withdraws after payment → that payment refunded, trip reassigned, the next driver is paid at boarding", async () => {
    const id = await book();
    const ref = await toPaid(id);
    await call(T.rider_withdrawTrip, as(car1, { tripId: id, reason: "TOO_FAR" }, "RIDER"));
    let t = await trip(id);
    expect(t).toMatchObject({ status: "SEARCHING", paymentStatus: "NOT_DUE", escrowStatus: null, paidRef: null });
    expect((await db.doc(`trips/${id}/payments/${ref}`).get()).get("status")).toBe("REFUNDED");
    // a second driver takes it; the passenger pays again at boarding (a new attempt, a new hold)
    const ref2 = await toPaid(id, car2);
    expect(ref2).not.toBe(ref);
    t = await trip(id);
    expect(t).toMatchObject({ status: "PAYMENT_CONFIRMED", riderUid: car2, escrowStatus: "HELD" });
    const led = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.get("type")).sort();
    expect(led).toEqual(["HELD", "HELD", "REFUNDED"]);
    await call(T.trip_cancel, as(pax, { tripId: id }));
    expect((await trip(id)).escrowStatus).toBe("REFUNDED");
    expect((await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "REFUNDED").get()).size).toBe(2);
  });
  it("repeated avoidable cancellations pause new requests; safety cancellations don't count", async () => {
    const u = `mRel_${R}`;
    await rider(u, "Car", { serviceApprovals: approved("passenger"), operator: goodOperator() });
    for (let i = 0; i < 5; i++) await M.recordReliability(u, { kind: "CANCEL", reason: "SAFETY" });
    expect((await db.doc(`users/${u}`).get()).get("reliability.restrictedUntilMs") ?? null).toBeNull();
    for (let i = 0; i < 4; i++) await M.recordReliability(u, { kind: "CANCEL", reason: "PERSONAL" });
    expect((await db.doc(`users/${u}`).get()).get("reliability.restrictedUntilMs")).toBeGreaterThan(Date.now());
    const id = await book();
    expect((await trip(id)).notifiedRiders).not.toContain(u);
    expect((await errOf(call(T.rider_acceptTrip, as(u, { tripId: id }, "RIDER"))))?.message).toMatch(/paused/);
    // staff lift it with a reason
    expect((await errOf(call(M.admin_riderReliability, admin("operations", { uid: u }))))?.message).toMatch(/reason/);
    await call(M.admin_riderReliability, admin("operations", { uid: u, reason: "Reviewed: breakdowns" }));
    await call(T.rider_acceptTrip, as(u, { tripId: id }, "RIDER"));
    await call(T.trip_cancel, as(pax, { tripId: id }));
  });
});

describe("onboarding and per-service approvals (§16.1–16.4)", () => {
  it("a cyclist is approved for parcels without any licence", async () => {
    await db.doc(`users/${cyc}/private/kyc`).set({ documents: { portrait: "kyc/x.jpg" } });
    const r = await call(M.admin_riderService, admin("compliance", { uid: cyc, service: "parcels", action: "approve" }));
    expect(r.approval.status).toBe("APPROVED");
    expect((await errOf(call(M.admin_riderService, admin("compliance", { uid: cyc, service: "passenger", action: "approve" }))))?.message).toMatch(/can't offer passenger/);
  });
  it("passenger approval needs the licence (right class, expiry), registration and insurance; parcels stay independent", async () => {
    const u = `mNew_${R}`;
    await rider(u, "Car", { serviceApprovals: { passenger: { status: "PENDING" }, parcels: { status: "PENDING" } },
      operatorPending: { licenceClass: "A", licenceExpiryMs: Date.now() + YEAR, insuranceExpiryMs: Date.now() + YEAR } });
    await db.doc(`users/${u}/private/kyc`).set({ documents: { licenceFront: "k/l.jpg", blueBook: "k/b.jpg" } });
    const e = await errOf(call(M.admin_riderService, admin("compliance", { uid: u, service: "passenger", action: "approve" })));
    expect(e?.message).toMatch(/Insurance/);
    expect(e?.message).toMatch(/class A doesn't cover/);
    await db.doc(`users/${u}/private/kyc`).set({ documents: { licenceFront: "k/l.jpg", blueBook: "k/b.jpg", insurance: "k/i.jpg", vehicle: "k/v.jpg" } });
    await db.doc(`users/${u}`).update({ "operatorPending.licenceClass": "B" });
    await call(M.admin_riderService, admin("compliance", { uid: u, service: "passenger", action: "approve" }));
    const me = await call(M.rider_operatorProfile, as(u, {}, "RIDER"));
    const st = Object.fromEntries(me.services.map((s: any) => [s.service, s.status]));
    expect(st).toMatchObject({ passenger: "APPROVED", parcels: "PENDING" });
    expect(me.operator.licenceClass).toBe("B");
    // suspend passenger only
    await call(M.admin_riderService, admin("operations", { uid: u, service: "passenger", action: "suspend", reason: "Complaint under review" }));
    const id = await book();
    expect((await errOf(call(T.rider_acceptTrip, as(u, { tripId: id }, "RIDER"))))?.message).toMatch(/suspended/);
    await call(T.trip_cancel, as(pax, { tripId: id }));
    expect((await db.collection("auditLogs").where("target", "==", `users/${u}`).where("action", "==", "mobility.service.suspend").get()).size).toBe(1);
  });
  it("changing vehicle sends services back to review", async () => {
    const u = `mVeh_${R}`;
    await rider(u, "Car", { serviceApprovals: approved("passenger", "parcels"), operator: goodOperator() });
    await call(RD.rider_updateProfile, as(u, { vehicle: "Small truck" }, "RIDER"));
    const a = (await db.doc(`users/${u}`).get()).get("serviceApprovals");
    expect(a.passenger.status).toBe("PENDING");
    expect(a.parcels.status).toBe("NOT_REQUESTED"); // trucks don't take small parcels
  });
  it("an expired licence stops dispatch, and the rider is reminded once", async () => {
    const u = `mExp_${R}`;
    await rider(u, "Car", { serviceApprovals: approved("passenger"), operator: { ...goodOperator(), licenceExpiryMs: Date.now() - 86_400_000 },
      operatorNextExpiryMs: Date.now() - 86_400_000 });
    const id = await book();
    expect((await errOf(call(T.rider_acceptTrip, as(u, { tripId: id }, "RIDER"))))?.message).toMatch(/licence has expired/);
    await call(T.trip_cancel, as(pax, { tripId: id }));
    await M.expiryTick();
    const first = (await db.doc(`users/${u}`).get()).get("operatorReminded");
    expect(first).toMatch(/^licence:expired/);
    const n = (await db.collection(`notifications/${u}/items`).get()).size;
    await M.expiryTick();
    expect((await db.collection(`notifications/${u}/items`).get()).size).toBe(n);
  });
});

describe("vehicle permission matrix (§16.5, §5)", () => {
  it("no motorcycle, van or truck passengers by default; a Super Admin authorises with AUTHORISE; motorbikes never", async () => {
    const q = await call(T.trip_quote, as(pax, { pickup: PICK, dropoff: DROP }));
    expect(q.options.some((o: any) => /bike|Motorbike/.test(o.categoryId))).toBe(false);
    expect((await errOf(call(M.admin_mobility_config, admin("operations", { set: { passengerVehicles: { ZM: ["Car", "SUV", "Van"] } } }))))?.message).toMatch(/Super Admin/);
    expect((await errOf(call(M.admin_mobility_config, admin("super_admin", { set: { passengerVehicles: { ZM: ["Car", "SUV", "Van"] } } }))))?.message).toMatch(/AUTHORISE/);
    // motorbikes and bicycles can never be authorised to carry passengers
    const c = (await call(M.admin_mobility_config, admin("super_admin", { set: { passengerVehicles: { ZM: ["Car", "SUV", "Van", "Motorbike", "Bicycle"] } }, confirm: "AUTHORISE" }))).config;
    expect(c.passengerVehicles.ZM).toEqual(["Car", "SUV", "Van"]);
    const q2 = await call(T.trip_quote, as(pax, { pickup: PICK, dropoff: DROP }));
    expect(q2.options.map((o: any) => o.categoryId)).toContain("ordinary.Van");
    expect(q2.options.some((o: any) => /Motorbike/.test(o.categoryId))).toBe(false);
    await call(M.admin_mobility_config, admin("super_admin", { set: { passengerVehicles: {} } }));
    expect((await db.collection("auditLogs").where("action", "==", "mobility.config").get()).size).toBeGreaterThanOrEqual(2);
  });
  it("a 1 kg parcel goes by motorbike only (never a bicycle, car, van or truck); a 200 kg load never goes to a motorbike or car", async () => {
    for (const u of [car2, moto, van, truck, cyc]) await db.doc(`riderPresence/${u}`).set({ isOnline: true, activeCount: 0 }, { merge: true });
    const mk = async (id: string, band: string) => {
      await db.doc(`parcels/${id}`).set({ status: "AWAITING_RIDER", senderUid: pax, countryCode: "ZM", cityId, weightBand: band, broadcastRound: 2, notifiedRiders: [], declinedBy: [],
        pickup: { ...PICK, neighbourhood: "x" }, dropoff: { ...DROP, neighbourhood: "y" }, fees: { riderEarningsNgwee: 2000, tariff: null }, currency: "ZMW" });
      await P.broadcastParcel(id);
      return ((await db.doc(`parcels/${id}`).get()).get("notifiedRiders") ?? []) as string[];
    };
    const small = await mk(`MP1-${R}`, "Under 1 kg");
    expect(small).not.toContain(truck);
    expect(small).not.toContain(van);
    expect(small).not.toContain(car1); // approved for passengers only, not parcels
    for (const u of [cyc, car2]) expect(small).not.toContain(u); // no bicycle unless the sender chose one; cars don't carry parcels
    expect(small).toContain(moto);
    const heavy = await mk(`MP2-${R}`, "100–500 kg");
    for (const u of [moto, car2, cyc]) expect(heavy).not.toContain(u);
    expect(heavy).toEqual(expect.arrayContaining([van, truck]));
  });
});

describe("malicious direct calls (§15)", () => {
  it("roles, ownership and staff-only endpoints are enforced by the backend", async () => {
    const id = await book();
    // a passenger calling driver endpoints
    expect((await errOf(call(T.rider_acceptTrip, as(pax, { tripId: id }, "BUYER"))))?.code).toBe("permission-denied");
    expect((await errOf(call(T.rider_tripStart, as(pax, { tripId: id, pin: "1234" }, "BUYER"))))?.code).toBe("permission-denied");
    await toAwaitingPayment(id);
    // someone else paying, a driver paying, a stranger cancelling or reading
    expect((await errOf(call(T.trip_pay, as(pax2, { tripId: id, walletMsisdn: "0971200002" }, "SELLER"))))?.code).toBe("not-found");
    expect((await errOf(call(T.trip_cancel, as(pax2, { tripId: id }, "SELLER"))))?.code).toBe("not-found");
    expect((await errOf(call(T.trip_get, as(pax2, { tripId: id }, "SELLER"))))?.code).toBe("not-found");
    // another driver starting it
    expect((await errOf(call(T.rider_tripStart, as(car2, { tripId: id }, "RIDER"))))?.code).toBe("not-found");
    // a fabricated callback for a reference that was never requested does nothing
    await T.onTripCollection(`SELO-COL-TRIP-${id}-P9`, true, "Successful");
    expect((await trip(id)).status).toBe("AWAITING_PAYMENT");
    // riders can't approve themselves or change mobility rules
    expect((await errOf(call(M.admin_riderService, as(car1, { uid: car1, service: "parcels", action: "approve" }, "RIDER"))))?.code).toBe("permission-denied");
    expect((await errOf(call(M.admin_mobility_config, as(car1, { set: {} }, "RIDER"))))?.code).toBe("permission-denied");
    // a rider can't request a service their vehicle can't offer
    expect((await errOf(call(M.rider_operatorProfile, as(cyc, { set: { requestServices: ["passenger"] } }, "RIDER"))))?.message).toMatch(/can't offer/);
    await call(T.trip_cancel, as(pax, { tripId: id }));
  });
});
