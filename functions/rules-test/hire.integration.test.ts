/**
 * Car Hire (Automotive Phase 1), end to end on the emulator:
 * country switch off by default → Super Admin opens it; categories; commercial policies with maker-checker and
 * versioning; operator onboarding and verification; vehicle registration, review and duplicate registration guard;
 * per-vehicle subscription paid by mobile money (listing goes live, revenue and balanced journal, duplicate callback
 * ignored); search; booking request locks the days (concurrent requests: exactly one wins); operator confirm and
 * server-priced quotation; accept with version check; payment switch; payment held (escrow ledger + journal);
 * expiry releases days; late payment goes to finance review; expired subscription stops new bookings.
 */
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let M: typeof import("../src/hire/market");
let B: typeof import("../src/hire/bookings");
let A: typeof import("../src/hire/admin");
let St: typeof import("../src/hire/store");
let E: typeof import("../src/escrow");
let calls: { url: string; body: any }[] = [];
const run = Date.now().toString(36);
const op = `hOp_${run}`, op2 = `hOp2_${run}`, cust = `hC_${run}`, cust2 = `hC2_${run}`;
const call = <T = any>(fn: any, uid: string, token: Record<string, unknown>, data: unknown): Promise<T> => fn.run({ data, auth: { uid, token }, rawRequest: { ip: "1.1.1.1" } });
const U = { role: "BUYER" };
const SUPER = { admin: "super_admin", email: "super@test" };
const FIN1 = { admin: "finance", email: "fin1@test" }, FIN2 = { admin: "finance", email: "fin2@test" };
const OPS = { admin: "operations", email: "ops@test" }, COMP = { admin: "compliance", email: "comp@test" };
const collects = () => calls.filter((c) => c.url.includes("collect"));
const DAY = 86_400_000;
const cat = `suv_${run}`;
let vehicleId = "", before: any = null;
const kyc = (uid: string, n: string) => `kyc/${uid}/${n}-x.jpg`;
const balanced = (j: any) => j.lines.reduce((s: number, l: any) => s + l.debitMinor, 0) === j.lines.reduce((s: number, l: any) => s + l.creditMinor, 0);

async function photos(uid: string, n = 3) {
  const { getStorage } = await import("firebase-admin/storage");
  const out: string[] = [];
  for (let i = 0; i < n; i++) { const p = `listing-uploads/${uid}/h${run}/${i}.jpg`; await getStorage().bucket().file(p).save(Buffer.from(`jpeg-${uid}-${i}`), { contentType: "image/jpeg" }); out.push(p); }
  return out;
}
async function policy(data: any) {
  const { id } = await call(A.admin_hire_policySave, "fin1", FIN1, { countryCode: "ZM", currency: "ZMW", ...data });
  await call(A.admin_hire_policySubmit, "fin1", FIN1, { id });
  await call(A.admin_hire_policyDecide, "fin2", FIN2, { id, decision: "approve" });
  return id;
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  M = await import("../src/hire/market"); B = await import("../src/hire/bookings"); A = await import("../src/hire/admin"); St = await import("../src/hire/store"); E = await import("../src/escrow");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any, init: any) => { calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null }); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as any, async () => undefined);
  before = (await db.doc("hireConfig/main").get()).data() ?? null;
  await db.doc("hireConfig/main").delete(); St.clearHireCache();
  for (const [u, name, msisdn] of [[op, "Chanda Car Hire", "+260971500001"], [op2, "Other Hire", "+260971500002"], [cust, "Mutale Banda", "+260971500003"], [cust2, "Kelvin Phiri", "+260971500004"]] as const)
    await db.doc(`users/${u}`).set({ role: "BUYER", fullName: name, msisdn, accountStatus: "ACTIVE", countryCode: "ZM" });
  // old ACTIVE policies from earlier runs would change the numbers: retire them
  const old = await db.collection("commercialPolicies").where("status", "==", "ACTIVE").get();
  for (const d of old.docs) await d.ref.update({ status: "RETIRED" });
});
afterAll(async () => {
  if (before) await db.doc("hireConfig/main").set(before); else await db.doc("hireConfig/main").delete();
  St.clearHireCache();
});

describe("car hire: setup", () => {
  it("is off by default; only a Super Admin opens a country", async () => {
    await expect(call(M.hire_operatorSave, op, U, { kind: "COMPANY", businessName: "Chanda Car Hire", town: "Lusaka" })).rejects.toThrow(/isn't open/);
    await expect(call(A.admin_hire_configSave, "ops", OPS, { countries: { ZM: true } })).rejects.toThrow(/Super Admin/);
    const { config } = await call(A.admin_hire_configSave, "sup", SUPER, { countries: { ZM: true } });
    expect(config).toMatchObject({ countries: { ZM: true }, confirmHours: 24, makerChecker: true, bookingPayments: {} });
  });
  it("categories are managed in the back office", async () => {
    expect((await call(A.admin_hire_categorySave, "ops", OPS, { id: cat, name: `SUV ${run}`, sort: 1 })).id).toBe(cat);
    const named = await call(A.admin_hire_categorySave, "ops", OPS, { name: `Hidden ${run}`, active: false });
    await expect(call(A.admin_hire_categorySave, "ops", OPS, { name: `Hidden ${run}` })).rejects.toThrow(/exists/);
    const { categories } = await call(M.hire_categories, cust, U, {});
    expect(categories.map((c: any) => c.id)).toContain(cat);
    expect(categories.map((c: any) => c.id)).not.toContain(named.id); // inactive categories aren't offered
    await expect(call(A.admin_hire_categorySave, "x", COMP, { name: "Vans" })).rejects.toThrow(/role/);
  });
  it("maker-checker: the author can't approve their own price; a second finance admin can; new versions retire the old", async () => {
    const { id } = await call(A.admin_hire_policySave, "fin1", FIN1, { stream: "vehicle_subscription", countryCode: "ZM", currency: "ZMW", categoryId: cat, period: "MONTHLY", fixedMinor: 20000 });
    await expect(call(A.admin_hire_policyDecide, "fin1", FIN1, { id, decision: "approve" })).rejects.toThrow(/waiting for approval/);
    await call(A.admin_hire_policySubmit, "fin1", FIN1, { id });
    await expect(call(A.admin_hire_policyDecide, "fin1", FIN1, { id, decision: "approve" })).rejects.toThrow(/second admin/);
    expect((await call(A.admin_hire_policyDecide, "fin2", FIN2, { id, decision: "approve" })).status).toBe("ACTIVE");
    const v2 = await call(A.admin_hire_policySave, "fin1", FIN1, { stream: "vehicle_subscription", countryCode: "ZM", currency: "ZMW", categoryId: cat, period: "MONTHLY", fixedMinor: 25000, supersedes: id });
    expect(v2.version).toBe(2);
    St.clearHireCache();
    expect((await St.policyFor("vehicle_subscription", "ZM", "ZMW", cat, "MONTHLY", Date.now(), true))?.fixedMinor).toBe(20000); // v1 runs until v2 is approved
    await call(A.admin_hire_policySubmit, "fin1", FIN1, { id: v2.id });
    await call(A.admin_hire_policyDecide, "fin2", FIN2, { id: v2.id, decision: "approve" });
    expect((await db.doc(`commercialPolicies/${id}`).get()).get("status")).toBe("RETIRED");
    expect((await St.policyFor("vehicle_subscription", "ZM", "ZMW", cat, "MONTHLY", Date.now(), true))?.fixedMinor).toBe(25000);
    await policy({ stream: "booking_fee", fixedMinor: 1500 });
    // The commission isn't finance's to set: a Super Admin proposes it, a second admin approves.
    await expect(call(A.admin_hire_policySave, "fin1", FIN1, { stream: "rental_commission", countryCode: "ZM", currency: "ZMW", pct: 10 })).rejects.toThrow(/Super Admin/);
    await expect(call(A.admin_hire_policySave, "sup", SUPER, { stream: "rental_commission", countryCode: "ZM", currency: "ZMW", pct: 10 })).rejects.toThrow(/Automotive commission/);
    const CM = await import("../src/auto/commission");
    const { id: cid } = await call(CM.admin_auto_commissionSave, "sup", SUPER, { countryCode: "ZM", kind: "hire", pct: 10, reason: "Launch rate", confirm: "SET 10%", expected: "0% (default)" });
    await call(A.admin_hire_policyDecide, "fin1", FIN1, { id: cid, decision: "approve" });
    const audits = await db.collection("auditLogs").where("target", "==", `commercialPolicies/${id}`).get();
    expect(audits.size).toBeGreaterThanOrEqual(3);
  });
});

describe("car hire: operator and vehicle", () => {
  it("operator onboarding needs documents; staff verify", async () => {
    await call(M.hire_operatorSave, op, U, { kind: "COMPANY", businessName: "Chanda Car Hire", town: "Lusaka", registrationNo: "PACRA-1" });
    await expect(call(M.hire_operatorSubmit, op, U, {})).rejects.toThrow(/Upload/);
    await call(M.hire_operatorSave, op, U, { docs: { idFront: kyc(op, "idf"), idBack: kyc(op, "idb"), registration: kyc(op, "reg"), proofOfAddress: kyc(op, "poa") } });
    await expect(call(M.hire_operatorSave, op, U, { docs: { idFront: kyc(cust, "idf") } })).rejects.toThrow(/Invalid document/);
    expect((await call(M.hire_operatorSubmit, op, U, {})).status).toBe("PENDING");
    await expect(call(A.admin_hire_operatorDecide, "c", COMP, { uid: op, status: "REJECTED" })).rejects.toThrow(/reason/);
    expect((await call(A.admin_hire_operatorDecide, "c", COMP, { uid: op, status: "VERIFIED" })).status).toBe("VERIFIED");
  });
  it("vehicle: details, photos, documents, review; one listing per registration", async () => {
    const ph = await photos(op);
    const r = await call(M.hire_vehicleSave, op, U, { categoryId: cat, make: "Toyota", model: "Fortuner", year: 2021, registration: `ab${run.slice(-4)} zm`, colour: "White", seats: 7,
      fuel: "Diesel", transmission: "Automatic", rates: { DAY: 80000, WEEK: 500000 }, depositMinor: 100000, mileageKmPerDay: 200, chauffeur: true, photos: ph,
      docs: { ownership: kyc(op, "own"), insurance: kyc(op, "ins") } });
    vehicleId = r.id;
    expect(r.status).toBe("DRAFT");
    const v = (await db.doc(`fleetVehicles/${vehicleId}`).get()).data()!;
    expect(v.photos.every((p: any) => p.path.startsWith(`listing-media/hire/${vehicleId}/`))).toBe(true);
    expect(v.operatorVerified).toBe(true);
    expect((await call(M.hire_vehicleSubmit, op, U, { id: vehicleId })).status).toBe("PENDING_REVIEW");
    // another operator can't list the same registration
    await call(M.hire_operatorSave, op2, U, { kind: "INDIVIDUAL", town: "Ndola" });
    // fleet management stays locked until the Rent out your cars application is approved
    // "Write it for me" with the AI unreachable (no key here): a true description from the details, never an error.
    const w = await call(M.hire_aiDescribe, op, U, { make: "Toyota", model: "Fortuner", year: 2021, colour: "White", seats: 7, fuel: "Diesel", transmission: "Automatic", town: "Lusaka", selfDrive: true, chauffeur: true, minDriverAge: 25 });
    expect(w).toMatchObject({ source: "TEMPLATE", description: "White 2021 Toyota Fortuner for hire in Lusaka. 7 seats, automatic, diesel. Hire it to drive yourself or with a driver. Drivers must be at least 25." });
    await expect(call(M.hire_aiDescribe, op, U, { model: "Fortuner" })).rejects.toThrow(/make and model/);
    const day = new Date().toISOString().slice(0, 10);
    expect((await db.doc(`adgenUsage/hire_${op}_${day}`).get()).get("n")).toBe(0); // a failed try isn't counted
    await expect(call(M.hire_vehicleSave, op2, U, { categoryId: cat, make: "Toyota", model: "Axio", year: 2018, registration: `ZZ-${run.slice(-4)}ZM`, seats: 5, fuel: "Petrol",
      transmission: "Automatic", rates: { DAY: 1 } })).rejects.toThrow(/application is approved/);
    expect((await call(M.hire_operatorGet, op2, U, {})).access).toMatchObject({ fleet: false, role: null });
    expect((await call(M.hire_operatorGet, op, U, {})).access).toMatchObject({ fleet: true, role: "owner" });
    await db.doc(`hireOperators/${op2}`).update({ status: "VERIFIED" });
    await expect(call(M.hire_vehicleSave, op2, U, { categoryId: cat, make: "Toyota", model: "Fortuner", year: 2021, registration: `AB-${run.slice(-4)}ZM`, seats: 7, fuel: "Diesel",
      transmission: "Automatic", rates: { DAY: 1 } })).rejects.toThrow(/already listed/);
    expect((await call(A.admin_hire_vehicleDecide, "c", COMP, { id: vehicleId, status: "APPROVED" })).status).toBe("APPROVED");
  });
  it("isn't listed until its subscription is paid; payment is applied once and recorded double-entry", async () => {
    let s = await call(M.hire_search, cust, U, { countryCode: "ZM", categoryId: cat });
    expect(s.vehicles.map((v: any) => v.id)).not.toContain(vehicleId);
    const q = await call(M.hire_subscriptionQuote, op, U, { id: vehicleId });
    expect(q.options).toEqual([expect.objectContaining({ period: "MONTHLY", priceMinor: 25000 })]);
    await expect(call(M.hire_subscriptionPay, op, U, { id: vehicleId, period: "ANNUAL" })).rejects.toThrow(/aren't set/);
    calls = [];
    await call(M.hire_subscriptionPay, op, U, { id: vehicleId, period: "MONTHLY" });
    expect(collects()).toHaveLength(1);
    expect(collects()[0].body.amount).toBe(250);
    const ref = (await db.doc(`hireSubPayments/S${vehicleId}M`).get()).get("pendingRef");
    await E.processLipilaEvent(ref, "Successful", undefined, {});
    await E.processLipilaEvent(ref, "Successful", undefined, {}); // duplicate callback
    const v = (await db.doc(`fleetVehicles/${vehicleId}`).get()).data()!;
    expect(v.sub.status).toBe("ACTIVE");
    expect(v.sub.untilMs).toBeGreaterThan(Date.now() + 27 * DAY);
    const rev = await db.collection("platformRevenue").where("vehicleId", "==", vehicleId).get();
    expect(rev.size).toBe(1);
    const j = (await db.doc(`ledger_journal/hsb_${ref}`).get()).data()!;
    expect(balanced(j)).toBe(true);
    s = await call(M.hire_search, cust, U, { countryCode: "ZM", categoryId: cat });
    expect(s.vehicles.map((x: any) => x.id)).toContain(vehicleId);
    expect(JSON.stringify(s.vehicles)).not.toMatch(/registration|kyc\//);
  });
});

describe("car hire: booking", () => {
  const start = () => { const d = new Date(Date.now() + 10 * DAY); d.setUTCHours(6, 0, 0, 0); return d.getTime(); };
  let rid = "";
  it("a request holds the dates; two customers asking for the same dates at once: exactly one gets them", async () => {
    const st = start();
    const [a, b] = await Promise.allSettled([
      call(B.hire_request, cust, U, { vehicleId, startMs: st, endMs: st + 3 * DAY, unit: "DAY", chauffeur: true }),
      call(B.hire_request, cust2, U, { vehicleId, startMs: st + DAY, endMs: st + 2 * DAY, unit: "DAY" })]);
    const ok = [a, b].filter((x) => x.status === "fulfilled");
    expect(ok).toHaveLength(1);
    const winner = ok[0] as PromiseFulfilledResult<any>;
    rid = winner.value.id;
    const r = (await db.doc(`rentals/${rid}`).get()).data()!;
    if (r.customerUid !== cust) { // make the rest deterministic: cancel and rebook as cust
      await call(B.hire_cancel, r.customerUid, U, { id: rid });
      rid = (await call(B.hire_request, cust, U, { vehicleId, startMs: st, endMs: st + 3 * DAY, unit: "DAY", chauffeur: true })).id;
    }
    const rr = (await db.doc(`rentals/${rid}`).get()).data()!;
    expect(rr).toMatchObject({ state: "PENDING_OPERATOR", estimateMinor: 240000 });
    expect(rr.confirmByMs - rr.createdAtMs).toBe(24 * 3_600_000);
    await expect(call(B.hire_request, cust2, U, { vehicleId, startMs: st + DAY, endMs: st + 2 * DAY, unit: "DAY" })).rejects.toThrow(/no longer available/);
    await expect(call(B.hire_request, op, U, { vehicleId, startMs: st + 20 * DAY, endMs: st + 21 * DAY, unit: "DAY" })).rejects.toThrow(/your own/);
    const s = await call(M.hire_search, cust2, U, { countryCode: "ZM", categoryId: cat, startMs: st + DAY, endMs: st + 2 * DAY });
    expect(s.vehicles.map((x: any) => x.id)).not.toContain(vehicleId);
  });
  it("operator confirms and quotes; totals, booking fee and commission come from the server", async () => {
    await expect(call(B.hire_respond, op2, U, { id: rid, action: "confirm" })).rejects.toThrow(/not found/);
    await call(B.hire_respond, op, U, { id: rid, action: "confirm" });
    const { quote } = await call(B.hire_quote, op, U, { id: rid, quote: { chauffeurMinor: 30000, taxPct: 16, payableMinor: 1, bookingFeeMinor: 0 } });
    const sub = 240000 + 30000, tax = Math.round(sub * 0.16);
    expect(quote).toMatchObject({ rentalTotalMinor: sub + tax, bookingFeeMinor: 1500, depositMinor: 100000, payableMinor: sub + tax + 1500 + 100000, commissionPreviewMinor: 27_000, operatorNetPreviewMinor: sub + tax - 27_000 });
    const v = await call(B.hire_booking, cust, U, { id: rid });
    expect(v.booking.quote.commissionPreviewMinor).toBeUndefined(); // the customer doesn't see the operator's commission
    await call(B.hire_quote, op, U, { id: rid, quote: { chauffeurMinor: 30000, taxPct: 16, discountMinor: 20000 } }); // revision → v2
    await expect(call(B.hire_accept, cust, U, { id: rid, version: 1 })).rejects.toThrow(/updated the quotation/);
    expect((await call(B.hire_accept, cust, U, { id: rid, version: 2 })).state).toBe("AWAITING_PAYMENT");
  });
  it("payment needs the country's payment switch; then it's held (escrow ledger + balanced journal), once", async () => {
    await expect(call(B.hire_pay, cust, U, { id: rid })).rejects.toThrow(/isn't open in this country/);
    await call(A.admin_hire_configSave, "sup", SUPER, { bookingPayments: { ZM: true } });
    calls = [];
    await call(B.hire_pay, cust, U, { id: rid });
    const r = (await db.doc(`rentals/${rid}`).get()).data()!;
    expect(collects()[0].body.amount).toBe(r.quote.payableMinor / 100);
    const ref = r.payment.pendingRef;
    await E.processLipilaEvent(ref, "Successful", undefined, {});
    await E.processLipilaEvent(ref, "Successful", undefined, {});
    const p = (await db.doc(`rentals/${rid}`).get()).data()!;
    expect(p.state).toBe("PAYMENT_CONFIRMED");
    const led = await db.collection("escrow_ledger").where("kind", "==", "hire").where("orderId", "==", rid).get();
    const legs = Object.fromEntries(led.docs.map((d) => [d.get("leg"), d.get("amountNgwee")]));
    expect(legs).toEqual({ rental_payment: p.quote.rentalTotalMinor, booking_fee: 1500, security_deposit: 100000 });
    const j = (await db.doc(`ledger_journal/hrp_${ref}`).get()).data()!;
    expect(balanced(j)).toBe(true);
    expect(j.lines.find((l: any) => l.account === "liability:deposits_held").creditMinor).toBe(100000);
    await expect(call(B.hire_cancel, cust, U, { id: rid })).rejects.toThrow(/paid/);
    const ov = await call(A.admin_hire_overview, "a", { admin: "analyst" }, {});
    expect(ov.bookings.paid).toBeGreaterThanOrEqual(1);
  });
  it("an unanswered request expires and frees the days; a payment that lands afterwards goes to finance review", async () => {
    const st = start() + 30 * DAY;
    const { id } = await call(B.hire_request, cust2, U, { vehicleId, startMs: st, endMs: st + DAY, unit: "DAY" });
    await call(B.hire_respond, op, U, { id, action: "confirm" });
    await call(B.hire_quote, op, U, { id, quote: {} });
    await call(B.hire_accept, cust2, U, { id, version: 1 });
    await call(B.hire_pay, cust2, U, { id });
    const ref = (await db.doc(`rentals/${id}`).get()).get("payment.pendingRef");
    await db.doc(`rentals/${id}`).update({ deadlineMs: Date.now() - 1000, "payment.startedAtMs": Date.now() - 60 * 60_000 });
    expect(await B.expireHire()).toBeGreaterThanOrEqual(1);
    const r = (await db.doc(`rentals/${id}`).get()).data()!;
    expect(r.state).toBe("CANCELLED");
    expect((await db.doc(`fleetVehicles/${vehicleId}`).get()).get("busyDays")).not.toContain(r.days[0]);
    await E.processLipilaEvent(ref, "Successful", undefined, {});
    const ex = (await db.doc(`hirePayExceptions/${ref}`).get()).data()!;
    expect(ex).toMatchObject({ rentalId: id, status: "OPEN" });
    expect((await db.doc(`rentals/${id}`).get()).get("state")).toBe("CANCELLED");
    // the freed days can be booked again
    const again = await call(B.hire_request, cust2, U, { vehicleId, startMs: st, endMs: st + DAY, unit: "DAY" });
    await call(B.hire_cancel, cust2, U, { id: again.id });
  });
  it("an expired subscription stops new bookings but keeps the paid one", async () => {
    await db.doc(`fleetVehicles/${vehicleId}`).update({ "sub.untilMs": Date.now() - 1000 });
    await B.sweepSubscriptions();
    expect((await db.doc(`fleetVehicles/${vehicleId}`).get()).get("sub.status")).toBe("GRACE");
    const st = start() + 60 * DAY;
    await expect(call(B.hire_request, cust2, U, { vehicleId, startMs: st, endMs: st + DAY, unit: "DAY" })).rejects.toThrow(/subscription isn't active/);
    expect((await db.doc(`rentals/${rid}`).get()).get("state")).toBe("PAYMENT_CONFIRMED");
  });
});

describe("car hire: security rules", () => {
  it("phones can't read or write car hire records directly (callables only)", async () => {
    const { initializeTestEnvironment, assertFails } = await import("@firebase/rules-unit-testing");
    const { doc, getDoc, setDoc } = await import("firebase/firestore");
    const { readFileSync } = await import("node:fs");
    const env = await initializeTestEnvironment({ projectId: `rules-hire-${run}`, firestore: { rules: readFileSync("../firebase/firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 } });
    const me = env.authenticatedContext(cust).firestore();
    for (const p of ["rentals/r1", "fleetVehicles/v1", "fleetVehicles/v1/calendar/20270101", "hireOperators/" + cust, "commercialPolicies/p1", "hireConfig/main",
      "autoCategories/c1", "hireSubPayments/k1", "hirePayExceptions/e1", "ledger_journal/j1", "hireRegs/ZM_AB1", "rentals/r1/private/driver", "rentals/r1/track/1",
      "autoCases/c1", "hireStaff/" + cust, "managementAgreements/m1", "hireCorporates/c1", "svcConfig/main", "svcProviders/" + cust, "svcJobs/j1", "svcSubPayments/s1", "evStations/e1"]) {
      await assertFails(getDoc(doc(me, p)));
      await assertFails(setDoc(doc(me, p), { x: 1 }));
    }
    await env.cleanup();
  });
});
