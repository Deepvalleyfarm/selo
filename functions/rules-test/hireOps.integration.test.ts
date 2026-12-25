/**
 * Car Hire Phase 2 on the emulator: paid booking → driver details (encrypted) → agreement PDF → both sign (version
 * check) → pick-up inspection → customer confirms → ACTIVE → overdue flag → return inspection with deductions capped at
 * the deposit → customer accepts → settlement once (operator Selo Ledger credit, revenue, deposit refund payout,
 * balanced journal). Also: dispute decided by SeloNaChipa, paid cancellation by customer (policy fee) and by operator
 * (full refund), automatic acceptance after the window.
 */
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
process.env.DELIVERY_CODE_SECRET = process.env.DELIVERY_CODE_SECRET || "test-delivery-secret-0123456789";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let O: typeof import("../src/hire/ops");
let St: typeof import("../src/hire/store");
let calls: { url: string; body: any }[] = [];
const run = Date.now().toString(36);
const op = `oOp_${run}`, cust = `oC_${run}`;
const call = <T = any>(fn: any, uid: string, data: unknown, token: Record<string, unknown> = { role: "BUYER" }): Promise<T> => fn.run({ data, auth: { uid, token }, rawRequest: { ip: "1.1.1.1" } });
const OPS = { admin: "operations", email: "ops@test" };
const DAY = 86_400_000;
const kyc = (uid: string, n: string) => `kyc/${uid}/${n}-${run}.jpg`;
const photos = (uid: string) => [1, 2, 3, 4].map((i) => kyc(uid, `p${i}`));
const quote = { unit: "DAY", units: 3, rateMinor: 100_000, baseMinor: 300_000, lines: [], discountMinor: 0, subtotalMinor: 300_000, taxPct: 0, taxMinor: 0, rentalTotalMinor: 300_000,
  bookingFeeMinor: 1500, depositMinor: 100_000, payableMinor: 401_500, commissionPreviewMinor: 30_000, operatorNetPreviewMinor: 270_000,
  terms: { mileageKmPerDay: 200, excessPerKmMinor: 500, lateReturnPerHourMinor: 10_000 }, bookingFeePolicy: null, commissionPolicy: { id: "p", version: 1 }, note: null, version: 1 };
const balanced = (j: any) => j.lines.reduce((s: number, l: any) => s + l.debitMinor, 0) === j.lines.reduce((s: number, l: any) => s + l.creditMinor, 0);
let before: any = null;

async function paidBooking(n: string, startInMs = DAY, chauffeur = false) {
  const id = `HRT${run.toUpperCase().slice(-5)}${n}`.slice(0, 12).padEnd(12, "X");
  const startMs = Date.now() + startInMs;
  await db.doc(`rentals/${id}`).set({ state: "PAYMENT_CONFIRMED", vehicleId: `veh_${run}`, vehicleTitle: "2021 Toyota Fortuner", operatorUid: op, operatorName: "Chanda Hire", operatorPhone: "+260971600001",
    customerUid: cust, customerName: "Mutale Banda", customerPhone: "+260971600002", countryCode: "ZM", currency: "ZMW", timeZone: "Africa/Lusaka", categoryId: "suv",
    startMs, endMs: startMs + 3 * DAY, unit: "DAY", days: [], chauffeur, quote, quoteVersion: 1, payment: { status: "PAID", paidMinor: 401_500, msisdn: "+260971600002", paidRef: `SELO-HRP-${id}-1` },
    createdAtMs: Date.now(), updatedAtMs: Date.now() });
  return id;
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  O = await import("../src/hire/ops"); St = await import("../src/hire/store");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any, init: any) => { calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null }); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as any, async () => undefined);
  before = (await db.doc("hireConfig/main").get()).data() ?? null;
  await db.doc("hireConfig/main").set({ countries: { ZM: true }, acceptHours: 48, returnGraceMin: 60 }); St.clearHireCache();
  await db.doc(`hireOperators/${op}`).set({ status: "VERIFIED", businessName: "Chanda Hire", phone: "+260971600001", clauses: [{ id: "c1", text: "No smoking inside the vehicle.", status: "APPROVED" }, { id: "c2", text: "Pending clause text here", status: "PENDING" }] });
  await db.doc(`fleetVehicles/veh_${run}`).set({ ownerUid: op, registration: "ABZ 1234", minDriverAge: 21, status: "APPROVED" });
  const { getStorage } = await import("firebase-admin/storage");
  for (const p of [...photos(op), ...photos(cust), kyc(cust, "lf"), kyc(cust, "lb")]) await getStorage().bucket().file(p).save(Buffer.from("jpeg"), { contentType: "image/jpeg" });
});
afterAll(async () => { if (before) await db.doc("hireConfig/main").set(before); else await db.doc("hireConfig/main").delete(); St.clearHireCache(); });

describe("car hire phase 2: from payment to settlement", () => {
  let id = "";
  it("driver details are encrypted; the licence must cover the hire; the agreement PDF is generated with approved clauses only", async () => {
    id = await paidBooking("A", 6 * 3_600_000);
    const base = { id, fullName: "Mutale Banda", licenceNo: "ZM123456", licenceClass: "B", dobMs: Date.UTC(1990, 0, 1), licenceFront: kyc(cust, "lf"), licenceBack: kyc(cust, "lb"),
      nextOfKin: { name: "Bwalya Banda", phone: "0977000000", relation: "Sister" } };
    await expect(call(O.hire_driverSave, cust, { ...base, licenceExpiryMs: Date.now() + DAY })).rejects.toThrow(/valid until the end/);
    await expect(call(O.hire_driverSave, op, { ...base, licenceExpiryMs: Date.now() + 400 * DAY })).rejects.toThrow(/Only the customer/);
    expect((await call(O.hire_driverSave, cust, { ...base, licenceExpiryMs: Date.now() + 400 * DAY })).state).toBe("AGREEMENT_PENDING");
    const stored = (await db.doc(`rentals/${id}/private/driver`).get()).data()!;
    expect(JSON.stringify(stored)).not.toMatch(/ZM123456|0977000000/);
    const g = await call(O.hire_driverGet, op, { id });
    expect(g.details.driver.licenceNo).toBe("ZM123456");
    const a = (await call(O.hire_agreement, cust, { id })).agreement;
    expect(a.version).toBe(1);
    const all = JSON.stringify(a.sections);
    expect(all).toMatch(/No smoking/); expect(all).not.toMatch(/Pending clause/); expect(all).toMatch(/ABZ 1234/);
  });
  it("both sign the current version; then pick-up inspection, customer confirms → ACTIVE", async () => {
    const a = (await call(O.hire_agreement, cust, { id })).agreement;
    await expect(call(O.hire_sign, cust, { id, name: "Mutale Banda", accept: true, version: a.version, hash: "wrong" })).rejects.toThrow(/changed/);
    expect((await call(O.hire_sign, cust, { id, name: "Mutale Banda", accept: true, version: a.version, hash: a.hash })).state).toBe("AGREEMENT_PENDING");
    expect((await call(O.hire_sign, op, { id, name: "Chanda Mwila", accept: true, version: a.version, hash: a.hash })).state).toBe("READY_FOR_COLLECTION");
    await expect(call(O.hire_handover, cust, { id })).rejects.toThrow(/inspection first/);
    await expect(call(O.hire_inspect, cust, { id, stage: "pre", inspection: { odometerKm: 1000, fuel: 8, photos: photos(cust) } })).rejects.toThrow(/operator records/);
    await call(O.hire_inspect, op, { id, stage: "pre", inspection: { odometerKm: 1000, fuel: 8, photos: photos(op), marks: [{ zone: "rear_bumper", type: "scratch" }] } });
    expect((await call(O.hire_handover, cust, { id })).state).toBe("ACTIVE");
  });
  it("an unreturned car becomes overdue", async () => {
    await db.doc(`rentals/${id}`).update({ endMs: Date.now() - 2 * 3_600_000 });
    await O.hireOpsTick();
    expect((await db.doc(`rentals/${id}`).get()).get("state")).toBe("RETURN_OVERDUE");
  });
  it("return: damage deduction needs new damage; deductions can't exceed the deposit; acceptance settles once", async () => {
    const ins = { odometerKm: 1500, fuel: 6, photos: photos(op), marks: [{ zone: "rear_bumper", type: "scratch" }] };
    await expect(call(O.hire_inspect, op, { id, stage: "post", inspection: ins, deductions: [{ kind: "damage", amountMinor: 10_000 }] })).rejects.toThrow(/new damage/);
    await expect(call(O.hire_inspect, op, { id, stage: "post", inspection: ins, deductions: [{ kind: "fuel", amountMinor: 200_000 }] })).rejects.toThrow(/more than the deposit/);
    await call(O.hire_inspect, op, { id, stage: "post", inspection: { ...ins, marks: [...ins.marks, { zone: "bonnet", type: "dent" }] },
      deductions: [{ kind: "fuel", label: "Fuel (2/8)", amountMinor: 15_000 }, { kind: "damage", label: "Bonnet dent", amountMinor: 25_000 }] });
    const ii = await call(O.hire_inspections, cust, { id });
    expect(ii.post.newDamages).toEqual([expect.objectContaining({ zone: "bonnet" })]);
    expect(ii.post.suggested.map((s: any) => s.kind)).toContain("late");
    const earnBefore = Number((await db.doc(`sellerStats/${op}`).get()).get("earningsNgwee") ?? 0);
    calls = [];
    const r = await call(O.hire_returnAccept, cust, { id });
    expect(r.settlement).toMatchObject({ commissionMinor: 30_000, deductionsMinor: 40_000, operatorMinor: 310_000, refundMinor: 60_000 });
    await expect(call(O.hire_returnAccept, cust, { id })).rejects.toThrow(/nothing to accept/);
    expect(Number((await db.doc(`sellerStats/${op}`).get()).get("earningsNgwee"))).toBe(earnBefore + 310_000);
    expect((await db.doc(`payouts/SELO-REF-HIRE-${id}`).get()).get("amountNgwee")).toBe(60_000);
    expect(calls.filter((c) => c.url.includes("disburse")).length).toBeGreaterThanOrEqual(1);
    const j = (await db.doc(`ledger_journal/hst_${id}`).get()).data()!;
    expect(balanced(j)).toBe(true);
    expect((await db.doc(`platformRevenue/rev_hirerental_commission_${id}`).get()).get("amountNgwee")).toBe(30_000);
    expect((await db.doc(`rentals/${id}`).get()).get("state")).toBe("COMPLETED");
  });
});

describe("car hire phase 2: disputes, cancellations, automatic acceptance", () => {
  async function toReturn(n: string) {
    const id = await paidBooking(n, 6 * 3_600_000, true);
    await call(O.hire_driverSave, cust, { id, nextOfKin: { name: "Bwalya Banda", phone: "0977000000", relation: "Sister" } });
    const a = (await call(O.hire_agreement, cust, { id })).agreement;
    await call(O.hire_sign, cust, { id, name: "Mutale Banda", accept: true, version: a.version, hash: a.hash });
    await call(O.hire_sign, op, { id, name: "Chanda Mwila", accept: true, version: a.version, hash: a.hash });
    await call(O.hire_inspect, op, { id, stage: "pre", inspection: { odometerKm: 1000, fuel: 8, photos: photos(op) } });
    await call(O.hire_handover, cust, { id });
    await call(O.hire_inspect, op, { id, stage: "post", inspection: { odometerKm: 1100, fuel: 8, photos: photos(op), marks: [{ zone: "windscreen", type: "crack" }] }, deductions: [{ kind: "damage", label: "Windscreen", amountMinor: 90_000 }] });
    return id;
  }
  it("a disputed deduction is decided by SeloNaChipa and settled with the decided amount", async () => {
    const id = await toReturn("B");
    expect((await call(O.hire_dispute, cust, { id, reason: "The crack was there before, see my photo." })).state).toBe("DISPUTED");
    await expect(call(O.admin_hire_disputeDecide, "a", { rentalId: id, deductionMinor: 999_999, note: "Photos reviewed by ops." }, OPS)).rejects.toThrow(/between zero and the deposit/);
    await call(O.admin_hire_disputeDecide, "a", { rentalId: id, deductionMinor: 30_000, note: "Partial: chip existed, crack spread." }, OPS);
    const r = (await db.doc(`rentals/${id}`).get()).data()!;
    expect(r).toMatchObject({ state: "COMPLETED", settlement: expect.objectContaining({ deductionsMinor: 30_000, refundMinor: 70_000 }) });
    expect((await db.doc(`autoCases/hire_${id}`).get()).get("status")).toBe("DECIDED");
  });
  it("no answer within the window: deductions are accepted automatically", async () => {
    const id = await toReturn("C");
    await db.doc(`rentals/${id}`).update({ deadlineMs: Date.now() - 1000 });
    await O.hireOpsTick();
    expect((await db.doc(`rentals/${id}`).get()).get("state")).toBe("COMPLETED");
  });
  it("paid cancellation: customer pays the cancellation fee; operator cancellation refunds everything; both once", async () => {
    await db.doc(`commercialPolicies/cx_${run}`).set({ stream: "cancellation_fee", countryCode: "ZM", currency: "ZMW", categoryId: null, period: null, fixedMinor: 0, pct: 10, minMinor: null, maxMinor: null,
      effectiveFromMs: 0, effectiveToMs: null, status: "ACTIVE", version: 1 });
    St.clearHireCache();
    const a = await paidBooking("D", 5 * DAY);
    const q = await call(O.hire_cancelQuote, cust, { id: a });
    expect(q).toMatchObject({ refundMinor: 401_500 - 30_000 - 1500, operatorFeeMinor: 30_000, platformKeepsMinor: 1500 });
    await expect(call(O.hire_cancelPaid, cust, { id: a })).rejects.toThrow(/Confirm/);
    expect((await call(O.hire_cancelPaid, cust, { id: a, confirm: true })).refundMinor).toBe(370_000);
    await expect(call(O.hire_cancelPaid, cust, { id: a, confirm: true })).rejects.toThrow(/already settled/);
    expect(balanced((await db.doc(`ledger_journal/hcx_${a}`).get()).data())).toBe(true);
    const b = await paidBooking("E", 5 * DAY);
    expect((await call(O.hire_cancelPaid, op, { id: b, confirm: true })).refundMinor).toBe(401_500);
    await db.doc(`commercialPolicies/cx_${run}`).update({ status: "RETIRED" });
  });
});

describe("car hire phase 3: tracking on the renter's phone", () => {
  let T: typeof import("../src/hire/tracking");
  let id = "";
  beforeAll(async () => { T = await import("../src/hire/tracking"); });
  it("nothing is accepted before consent; consent needs the current notice version; then batches (incl. buffered) are stored", async () => {
    id = await paidBooking("T", -3_600_000);
    await db.doc(`rentals/${id}`).update({ state: "ACTIVE" });
    expect(await call(T.hire_track, cust, { id, points: [{ lat: -15.4, lng: 28.3, ts: Date.now() }] })).toMatchObject({ stop: true, status: "NOT_CONSENTED" });
    await expect(call(T.hire_trackConsent, cust, { id, accept: true, version: "old" })).rejects.toThrow(/current tracking notice/);
    const v = (await call(T.hire_trackView, cust, { id })).consentVersion;
    await call(T.hire_trackConsent, cust, { id, accept: true, version: v });
    const now = Date.now();
    const r = await call(T.hire_track, cust, { id, points: [{ lat: -15.41, lng: 28.29, ts: now - 20 * 60_000 }, { lat: -15.4, lng: 28.3, ts: now - 1000 }, { lat: 0, lng: 0, ts: now }] });
    expect(r).toMatchObject({ accepted: 2, status: "LIVE" });
  });
  it("the operator sees status, last point and path; the customer sees only their status", async () => {
    const o = (await call(T.hire_trackView, op, { id })).tracking;
    expect(o.status).toBe("LIVE"); expect(o.path).toHaveLength(2); expect(o.last.lat).toBe(-15.4);
    const c = (await call(T.hire_trackView, cust, { id })).tracking;
    expect(c.path).toBeUndefined(); expect(c.last).toBeUndefined();
    await expect(call(T.hire_trackView, "stranger", { id })).rejects.toThrow(/not found/);
  });
  it("leaving the geofence alerts the operator once an hour", async () => {
    await call(T.hire_geofenceSet, op, { vehicleId: `veh_${run}`, geofence: { lat: -15.4167, lng: 28.2833, radiusKm: 50 } });
    await call(T.hire_track, cust, { id, points: [{ lat: -12.97, lng: 28.64, ts: Date.now() }] });
    const r1 = (await db.doc(`rentals/${id}`).get()).data()!;
    expect(r1.tracking.outside).toBe(true);
    const at = r1.tracking.geofenceAlertAtMs;
    await call(T.hire_track, cust, { id, points: [{ lat: -12.96, lng: 28.65, ts: Date.now() + 1 }] });
    expect((await db.doc(`rentals/${id}`).get()).get("tracking.geofenceAlertAtMs")).toBe(at);
    await call(T.hire_geofenceSet, op, { vehicleId: `veh_${run}`, geofence: null });
  });
  it("stale data shows as delayed/offline, never live; the customer can stop sharing; it stops when the hire ends; history is purged", async () => {
    await db.doc(`rentals/${id}`).update({ "tracking.lastTs": Date.now() - 45 * 60_000 });
    expect((await call(T.hire_trackView, op, { id })).tracking.status).toBe("OFFLINE");
    await call(T.hire_trackConsent, cust, { id, accept: false });
    expect((await call(T.hire_trackView, op, { id })).tracking.status).toBe("PERMISSION_REVOKED");
    expect(await call(T.hire_track, cust, { id, points: [{ lat: -15.4, lng: 28.3, ts: Date.now() }] })).toMatchObject({ stop: true });
    await db.doc(`rentals/${id}`).update({ state: "COMPLETED", updatedAtMs: Date.now() - 40 * DAY });
    expect((await call(T.hire_trackView, op, { id })).tracking.status).toBe("STOPPED");
    await T.purgeTracks();
    expect((await db.collection(`rentals/${id}/track`).get()).size).toBe(0);
  });
});

describe("car hire phase 4: fleet management", () => {
  let F: typeof import("../src/hire/fleet");
  let B: typeof import("../src/hire/bookings");
  const agent = `oAg_${run}`, insp = `oIn_${run}`, owner = `oOw_${run}`;
  beforeAll(async () => {
    F = await import("../src/hire/fleet"); B = await import("../src/hire/bookings");
    for (const [u, m] of [[agent, "+260971600011"], [insp, "+260971600012"], [owner, "+260971600013"]] as const) await db.doc(`users/${u}`).set({ fullName: u, msisdn: m, countryCode: "ZM", role: "BUYER" });
  });
  it("owner adds staff by phone number; roles limit what each can do", async () => {
    await call(F.hire_staffSave, op, { msisdn: "0971600011", role: "agent" });
    await call(F.hire_staffSave, op, { msisdn: "0971600012", role: "inspector" });
    await expect(call(F.hire_staffSave, agent, { msisdn: "0971600013", role: "agent" })).rejects.toThrow(/staff role/);
    const t = await call(F.hire_team, op, {});
    expect(t.staff.map((s: any) => s.role).sort()).toEqual(["agent", "inspector"]);
    const id = await paidBooking("S", 6 * 3_600_000);
    await db.doc(`rentals/${id}`).update({ state: "PENDING_OPERATOR", confirmByMs: Date.now() + 3_600_000 });
    expect((await call(B.hire_respond, agent, { id, action: "confirm" })).state).toBe("AVAILABILITY_CONFIRMED");     // agent: requests ✓
    await expect(call(B.hire_respond, insp, { id, action: "confirm" })).rejects.toThrow(/staff role|not found|AVAILABILITY|available/i);
    const list = await call(B.hire_bookings, agent, { as: "operator" });
    expect(list.bookings.map((b: any) => b.id)).toContain(id);
    await db.doc(`rentals/${id}`).update({ state: "READY_FOR_COLLECTION", agreement: { version: 1, hash: "h", signatures: {} } });
    await expect(call(O.hire_inspect, agent, { id, stage: "pre", inspection: { odometerKm: 1, fuel: 8, photos: photos(agent) } })).rejects.toThrow(/can't record inspections/);
    await expect(call(O.hire_operatorDashboard, insp, {})).rejects.toThrow(/staff role/);
    await db.doc(`rentals/${id}`).update({ state: "CANCELLED" });
  });
  it("maintenance in progress takes the car off; done brings it back; compliance expiry holds new bookings", async () => {
    const vid = `veh_${run}`;
    const { id: mid } = await call(F.hire_maintenanceSave, op, { vehicleId: vid, kind: "service", status: "IN_PROGRESS", costMinor: 120_000 });
    expect((await db.doc(`fleetVehicles/${vid}`).get()).get("status")).toBe("MAINTENANCE");
    await call(F.hire_maintenanceSave, op, { vehicleId: vid, id: mid, kind: "service", status: "DONE", costMinor: 120_000, odometerKm: 52_000 });
    expect((await db.doc(`fleetVehicles/${vid}`).get()).data()).toMatchObject({ status: "APPROVED", mileageKm: 52_000 });
    const r = await call(F.hire_complianceSave, op, { vehicleId: vid, insurance: Date.now() - 1000, fitness: Date.now() + 200 * DAY });
    expect(r).toMatchObject({ hold: true, expired: ["insurance"] });
    const { isListed } = await import("../src/hire/store");
    const { bookableProblem } = await import("../src/hire/model");
    const v = (await db.doc(`fleetVehicles/${vid}`).get()).data()!;
    expect(isListed({ ...v, operatorVerified: true, sub: { status: "ACTIVE", untilMs: Date.now() + DAY } })).toBe(false);
    expect(bookableProblem(v, { status: "VERIFIED" }, { status: "ACTIVE", untilMs: Date.now() + DAY }, true, Date.now())).toMatch(/expired/);
    await call(F.hire_complianceSave, op, { vehicleId: vid, insurance: Date.now() + 365 * DAY });
    expect((await db.doc(`fleetVehicles/${vid}`).get()).get("complianceHold")).toBe(false);
  });
  it("owner/operator agreement: owner accepts; the owner's share is credited at settlement; journal balances", async () => {
    const vid = `veh_${run}`;
    const { id: ag } = await call(F.hire_mgmtPropose, op, { vehicleId: vid, ownerMsisdn: "0971600013", ownerPct: 60 });
    await expect(call(F.hire_mgmtRespond, op, { id: ag, action: "accept" })).rejects.toThrow(/Only the owner/);
    expect((await call(F.hire_mgmtRespond, owner, { id: ag, action: "accept" })).status).toBe("ACTIVE");
    const id = await paidBooking("W", 6 * 3_600_000, true);
    await db.doc(`rentals/${id}`).update({ state: "RETURN_INSPECTION", deductionsMinor: 0 });
    const ownBefore = Number((await db.doc(`sellerStats/${owner}`).get()).get("earningsNgwee") ?? 0);
    const s = await O.settleHire(id, 0, "test", "test");
    expect(s?.operatorMinor).toBe(270_000);
    expect(Number((await db.doc(`sellerStats/${owner}`).get()).get("earningsNgwee"))).toBe(ownBefore + 162_000);
    expect((await db.doc(`rentals/${id}`).get()).get("settlement")).toMatchObject({ ownerMinor: 162_000, operatorNetMinor: 108_000 });
    const j = (await db.doc(`ledger_journal/hst_${id}`).get()).data()!;
    expect(j.lines.reduce((a: number, l: any) => a + l.debitMinor, 0)).toBe(j.lines.reduce((a: number, l: any) => a + l.creditMinor, 0));
    const prof = await call(F.hire_profitability, op, { days: 90 });
    const row = prof.vehicles.find((x: any) => x.vehicleId === vid);
    expect(row.maintenanceMinor).toBe(120_000);
    expect(row.earnedMinor).toBeGreaterThanOrEqual(108_000);
    await call(F.hire_mgmtRespond, owner, { id: ag, action: "end" });
    expect((await db.doc(`fleetVehicles/${vid}`).get()).get("managementAgreementId")).toBeNull();
  });
});

describe("car hire: walk-in customers, documents, multi-period renewal", () => {
  let W: typeof import("../src/hire/walkin");
  let B: typeof import("../src/hire/bookings");
  let M: typeof import("../src/hire/market");
  const vid = `vehW${run}`;
  beforeAll(async () => {
    W = await import("../src/hire/walkin"); B = await import("../src/hire/bookings"); M = await import("../src/hire/market");
    await db.doc(`users/${op}`).set({ fullName: "Chanda Mwila", msisdn: "+260971600001", countryCode: "ZM", role: "BUYER" }, { merge: true });
    await db.doc(`fleetVehicles/${vid}`).set({ ownerUid: op, registration: "WLK 1", status: "APPROVED", countryCode: "ZM", currency: "ZMW", categoryId: "suv", categoryName: "SUV",
      year: 2020, make: "Toyota", model: "Prado", rates: { DAY: 90_000 }, depositMinor: 50_000, sub: { status: "ACTIVE", untilMs: Date.now() + 5 * DAY }, busyDays: [] });
  });
  it("a car without a valid subscription can't be hired at the counter either", async () => {
    await db.doc(`fleetVehicles/${vid}`).update({ "sub.untilMs": Date.now() - 1 });
    await expect(call(W.hire_walkIn, op, { vehicleId: vid, customerName: "Walk In", customerPhone: "0977123456", startMs: Date.now(), endMs: Date.now() + 2 * DAY, unit: "DAY" })).rejects.toThrow(/subscription isn't active/);
    await db.doc(`fleetVehicles/${vid}`).update({ "sub.untilMs": Date.now() + 5 * DAY });
  });
  it("operator books a walk-in, sends the payment request to the customer's phone, and issues quotation, invoice and receipt", async () => {
    await expect(call(W.hire_walkIn, cust, { vehicleId: vid, customerName: "X", customerPhone: "0977123456", startMs: Date.now(), endMs: Date.now() + DAY, unit: "DAY" })).rejects.toThrow(/not found/);
    const r = await call(W.hire_walkIn, op, { vehicleId: vid, customerName: "Walk In Customer", customerPhone: "0977123456", startMs: Date.now(), endMs: Date.now() + 2 * DAY, unit: "DAY", quote: { taxPct: 16 } });
    expect(r).toMatchObject({ state: "AWAITING_PAYMENT", quote: expect.objectContaining({ baseMinor: 180_000, depositMinor: 50_000 }) });
    const id = r.id;
    expect((await db.doc(`rentals/${id}`).get()).get("customerUid")).toMatch(/^walkin_/);
    await expect(call(W.hire_walkIn, op, { vehicleId: vid, customerName: "Other", customerPhone: "0977000111", startMs: Date.now() + DAY, endMs: Date.now() + 3 * DAY, unit: "DAY" })).rejects.toThrow(/already booked/);
    const qt = await call(W.hire_document, op, { id, kind: "quotation" });
    expect(qt.number).toMatch(/^QT-/);
    expect((await call(W.hire_document, op, { id, kind: "invoice" })).number).toBe(`INV-${id}`);
    await expect(call(W.hire_document, op, { id, kind: "receipt" })).rejects.toThrow(/once the payment/);
    await db.doc("hireConfig/main").set({ bookingPayments: { ZM: true } }, { merge: true }); St.clearHireCache();
    calls = [];
    await call(B.hire_pay, op, { id });
    const c = calls.find((x) => x.url.includes("collect"))!;
    expect(JSON.stringify(c.body)).toMatch(/977123456/);
    const ref = (await db.doc(`rentals/${id}`).get()).get("payment.pendingRef");
    await (await import("../src/escrow")).processLipilaEvent(ref, "Successful", undefined, {});
    expect((await db.doc(`rentals/${id}`).get()).get("state")).toBe("PAYMENT_CONFIRMED");
    expect((await call(W.hire_document, op, { id, kind: "receipt" })).number).toBe(`RCT-${id}`);
    await expect(call(W.hire_document, "stranger", { id, kind: "receipt" })).rejects.toThrow(/not found/);
    // the operator completes the customer's steps in person
    await call(O.hire_driverSave, op, { id, forCustomer: true, fullName: "Walk In Customer", licenceNo: "ZM998877", licenceClass: "B", licenceExpiryMs: Date.now() + 400 * DAY,
      licenceFront: kyc(op, "p1"), licenceBack: kyc(op, "p2"), nextOfKin: { name: "Kin", phone: "0977000222", relation: "Brother" } });
    const a = (await call(O.hire_agreement, op, { id })).agreement;
    await call(O.hire_sign, op, { id, forCustomer: true, name: "Walk In Customer", accept: true, version: a.version, hash: a.hash });
    expect((await call(O.hire_sign, op, { id, name: "Chanda Mwila", accept: true, version: a.version, hash: a.hash })).state).toBe("READY_FOR_COLLECTION");
    expect((await db.doc(`rentals/${id}`).get()).get("agreement.signatures.customer.inPersonOnOperatorDevice")).toBe(true);
  });
  it("several subscription periods can be paid at once and stack onto the current expiry", async () => {
    await db.doc(`commercialPolicies/sub_${run}`).set({ stream: "vehicle_subscription", countryCode: "ZM", currency: "ZMW", categoryId: null, period: "MONTHLY", fixedMinor: 20_000, pct: 0,
      minMinor: null, maxMinor: null, effectiveFromMs: 0, effectiveToMs: null, status: "ACTIVE", version: 1 });
    St.clearHireCache();
    await expect(call(M.hire_subscriptionPay, op, { id: vid, period: "MONTHLY", count: 13 })).rejects.toThrow(/between 1 and 12/);
    calls = [];
    await call(M.hire_subscriptionPay, op, { id: vid, period: "MONTHLY", count: 3 });
    expect(calls.find((x) => x.url.includes("collect"))!.body.amount).toBe(600);
    const before = (await db.doc(`fleetVehicles/${vid}`).get()).get("sub.untilMs");
    const ref = (await db.doc(`hireSubPayments/S${vid}M`).get()).get("pendingRef");
    await (await import("../src/escrow")).processLipilaEvent(ref, "Successful", undefined, {});
    const after = (await db.doc(`fleetVehicles/${vid}`).get()).get("sub");
    expect(after.periods).toBe(3);
    expect(after.untilMs - before).toBeGreaterThan(88 * DAY);
    await db.doc(`commercialPolicies/sub_${run}`).update({ status: "RETIRED" });
  });
});

describe("car hire phase 7: corporate accounts and the fleet assistant", () => {
  let K: typeof import("../src/hire/corporate");
  let B: typeof import("../src/hire/bookings");
  const boss = `oBoss_${run}`, vid = `vehW${run}`;
  beforeAll(async () => {
    K = await import("../src/hire/corporate"); B = await import("../src/hire/bookings");
    await db.doc(`users/${boss}`).set({ fullName: "Boss", msisdn: "+260971600031", countryCode: "ZM", role: "BUYER" });
    await db.doc(`users/${cust}`).set({ fullName: "Mutale Banda", msisdn: "+260971600002", countryCode: "ZM", role: "BUYER" }, { merge: true });
    await db.doc(`fleetVehicles/${vid}`).update({ busyDays: [], operatorVerified: true, "sub.status": "ACTIVE", "sub.untilMs": Date.now() + 90 * DAY });
  });
  it("company booking above the approval threshold waits for an approver before payment", async () => {
    const { id: corp } = await call(K.hire_corpSave, boss, { name: "Acme Mining", approvalAboveMinor: 100_000 });
    await call(K.hire_corpMember, boss, { id: corp, msisdn: "0971600002", role: "booker" });
    await expect(call(K.hire_corpMember, cust, { id: corp, msisdn: "0971600031", role: "admin" })).rejects.toThrow(/Only a company admin/);
    const start = Date.now() + 40 * DAY;
    const { id } = await call(B.hire_request, cust, { vehicleId: vid, startMs: start, endMs: start + 2 * DAY, unit: "DAY", corporateId: corp });
    await call(B.hire_respond, op, { id, action: "confirm" });
    await call(B.hire_quote, op, { id, quote: {} });
    const acc = await call(B.hire_accept, cust, { id, version: 1 });
    expect(acc.approval).toMatchObject({ status: "PENDING" });
    await expect(call(B.hire_pay, cust, { id })).rejects.toThrow(/company to approve/);
    await expect(call(K.hire_corpApprove, cust, { rentalId: id, approve: true })).rejects.toThrow(/approver/);
    const rep = await call(K.hire_corpReport, boss, { id: corp });
    expect(rep.pending.map((p: any) => p.id)).toContain(id);
    await call(K.hire_corpApprove, boss, { rentalId: id, approve: true });
    calls = [];
    await call(B.hire_pay, cust, { id });
    expect(calls.some((c) => c.url.includes("collect"))).toBe(true);
  });
  it("the fleet assistant lists highlights from the operator's own records (no AI needed for highlights)", async () => {
    await db.doc(`fleetVehicles/${vid}`).update({ compliance: { insurance: Date.now() - DAY }, "sub.untilMs": Date.now() + 90 * DAY });
    const r = await call(K.hire_fleetAssistant, op, {});
    expect(r.highlights.some((h: any) => /insurance expired/.test(h.text) && h.refs.includes(vid))).toBe(true);
    await expect(call(K.hire_fleetAssistant, "stranger", {})).resolves.toMatchObject({ highlights: [] });
  });
});

describe("automotive phase 8: reconciliation", () => {
  it("every journal balances and every paid/settled hire has its records", async () => {
    const { reconcileAutomotive } = await import("../src/hire/reconcile");
    const out = await reconcileAutomotive();
    expect(out.checked.journals).toBeGreaterThan(0);
    // bookings seeded straight into a paid/completed state by these tests (ids HRT…) skip the payment and settlement
    // code by design; the checker correctly flags them. Everything that went through the real flow must be clean.
    const real = out.problems.filter((p) => !p.id.startsWith("HRT"));
    expect(real).toEqual([]);
  });
});
