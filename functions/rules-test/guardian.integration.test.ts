/**
 * SelonaChipa Guardian + passenger trips against the emulators:
 *  - off by default; turning on needs the TURN ON confirmation;
 *  - contacts confirmed by a code sent to the contact's phone; own number refused;
 *  - SOS for a buyer: incident, timeline, SMS to verified contacts only, SMS caps, "I'm safe";
 *  - silent SOS and the distress PIN: nothing on the device, incident on the board, not closable from the phone;
 *  - Command Centre: actions need reasons, scoped admins see only their area, phone reveal audited;
 *  - retention purges location only after counsel's decision is recorded;
 *  - passenger trip: quote, request (nothing charged) → searching, verified driver accepts, boarding PIN → passenger
 *    pays → payment confirmed → start, end at destination → fare released once; cancelling unpaid charges nothing;
 *    drivers can't read the PIN; overdue trip → check-in.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_SMS_SINK = "1";
process.env.OPEN_API_ENC_KEY ??= "it-enc-key-0123456789";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { reachOff } from "./reachOff";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";

vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let G: typeof import("../src/guardian");
let T: typeof import("../src/trips");
let S: typeof import("../src/safety");
let sink: { to: string; text: string; eventType?: string }[];
const R = Date.now().toString(36);
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown> = {}, role = "BUYER") => ({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1", headers: {} } });
const admin = (role: string, data: Record<string, unknown> = {}, uid = `adm-${role}-${R}`, extra: Record<string, unknown> = {}) =>
  ({ data, auth: { uid, token: { admin: role, email: `${role}@test`, ...extra } }, rawRequest: {} });
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const n7 = (k: number) => String(1_000_000 + ((Date.now() + k * 7919) % 8_999_999)).slice(-7);
const phone = (k: number) => `+26097${n7(k)}`;

const buyer = `gBuy_${R}`, rider = `gRid_${R}`, driver = `gDrv_${R}`, other = `gOth_${R}`;
const BUYER_MSISDN = phone(1), C1 = phone(2), C2 = phone(3), C3 = phone(4);
const RIDES = [
  { id: "ordinary", baseFee: 20, perKm: 7, minFee: 30, seats: 4, platformPct: 8 },
  { id: "luxury", baseFee: 30, perKm: 10, minFee: 45, seats: 4, platformPct: 8 },
];
const PICK = { lat: -15.4167, lng: 28.2833, label: "Cairo Road" }, DROP = { lat: -15.4400, lng: 28.3200, label: "Arcades" };
const lastCode = (to: string) => { const m = [...sink].reverse().find((s) => s.to === to && /code: (\d{6})/.test(s.text)); return m?.text.match(/code: (\d{6})/)?.[1] ?? ""; };

async function turnOn(extra: Record<string, unknown> = {}) {
  return call(G.admin_guardian_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true }, ...extra }, confirm: "TURN ON" }));
}
async function addVerified(uid: string, name: string, p: string) {
  const r = await call<{ contactId: string }>(G.guardian_contactAdd, as(uid, { name, phone: p, relation: "parent" }));
  await call(G.guardian_contactVerify, as(uid, { contactId: r.contactId, code: lastCode(p) }));
  return r.contactId;
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  await reachOff(db);
  G = await import("../src/guardian");
  T = await import("../src/trips");
  S = await import("../src/safety");
  sink = (await import("../src/sms")).smsTestSink!;
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 })) as typeof fetch, async () => undefined);
  await db.doc("config/guardian").delete().catch(() => undefined);
  await db.doc("config/trips").delete().catch(() => undefined);
  G._clearGuardianCache(); T._clearTripsCache();
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Bupe Banda", msisdn: BUYER_MSISDN, accountStatus: "ACTIVE", countryCode: "ZM" });
  await db.doc(`users/${buyer}/private/security`).set({ pinHash: await bcrypt.hash("482915", 4), failedPinAttempts: 0 });
  await db.doc(`msisdnIndex/${BUYER_MSISDN}`).set({ uid: buyer, role: "BUYER" });
  await db.doc(`users/${rider}`).set({ role: "RIDER", fullName: "Rider Ray", msisdn: phone(5), accountStatus: "ACTIVE", countryCode: "ZM", emergencyContact: { name: "Old Contact", phone: phone(6) } });
  await db.doc(`users/${driver}`).set({ role: "RIDER", fullName: "Chanda Driver", msisdn: phone(7), accountStatus: "ACTIVE", kycStatus: "VERIFIED", vehicle: "Car", countryCode: "ZM", services: { passenger: true, parcels: true },
    vehicleDetails: { plate: "BAZ 1234", make: "Toyota", model: "Corolla" } });
  await db.doc(`users/${other}`).set({ role: "RIDER", fullName: "Unverified", msisdn: phone(8), accountStatus: "ACTIVE", kycStatus: "PENDING", vehicle: "Car", countryCode: "ZM" });
  for (const u of [driver, other]) {
    await db.doc(`riderWallets/${u}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, socialFundNgwee: 0 });
    await db.doc(`riderPresence/${u}`).set({ isOnline: true, activeCount: 0 });
  }
});

afterAll(async () => {
  await db.doc("config/guardian").delete().catch(() => undefined);
  await db.doc("config/trips").delete().catch(() => undefined);
});

describe("Guardian switch", () => {
  it("is off by default: status says off, endpoints refuse, rider SOS works as before", async () => {
    expect((await call(G.guardian_status, as(buyer))).on).toBe(false);
    expect((await errOf(call(G.guardian_contactAdd, as(buyer, { name: "Mum", phone: C1 }))))?.message).toMatch(/aren't available/);
    const r = await call(S.rider_sos, as(rider, { lat: -15.41, lng: 28.28 }, "RIDER"));
    expect(r.alertId).toBeTruthy();
    expect((await db.doc(`sosAlerts/${r.alertId}`).get()).get("guardian")).toBeUndefined(); // legacy path
    await call(S.rider_sosUpdate, as(rider, { alertId: r.alertId, status: "SAFE" }, "RIDER"));
  });
  it("turning on is a production change: TURN ON is required; only a Super Admin changes it", async () => {
    expect((await errOf(call(G.admin_guardian_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true } } }))))?.message).toMatch(/TURN ON/);
    expect((await errOf(call(G.admin_guardian_config, admin("operations", { set: { enabled: true }, confirm: "TURN ON" }))))?.code).toBe("permission-denied");
    expect((await errOf(call(G.admin_guardian_config, admin("super_admin", { set: { enabled: true, countries: { ZW: true } }, confirm: "TURN ON" }))))?.message).toMatch(/ZW's emergency numbers/);
    const r = await turnOn();
    expect(r.config.enabled).toBe(true);
    expect((await db.collection("auditLogs").where("action", "==", "guardian.config").limit(1).get()).size).toBe(1);
  });
});

describe("emergency contacts", () => {
  it("a code goes to the contact's own phone; the wrong code is refused; the right one verifies", async () => {
    expect((await errOf(call(G.guardian_contactAdd, as(buyer, { name: "Me", phone: BUYER_MSISDN, relation: "other" }))))?.message).toMatch(/someone else/);
    const r = await call<{ contactId: string }>(G.guardian_contactAdd, as(buyer, { name: "Mum", phone: C1, relation: "parent" }));
    const sms = sink.filter((s) => s.to === C1).pop()!;
    expect(sms.text).toMatch(/Bupe Banda .* wants to add you as an emergency contact/);
    expect((await errOf(call(G.guardian_contactVerify, as(buyer, { contactId: r.contactId, code: "000000" }))))?.message).toMatch(/wrong. 4 attempts left/);
    const firstCode = lastCode(C1), had = sink.length;
    await call(G.guardian_contactResend, as(buyer, { contactId: r.contactId })); expect(sink.length).toBe(had + 1); expect(lastCode(C1)).toBe(firstCode);
    expect((await call(G.guardian_contactVerify, as(buyer, { contactId: r.contactId, code: lastCode(C1) }))).status).toBe("verified");
    const st = await call(G.guardian_status, as(buyer));
    expect(st.on).toBe(true);
    expect(st.contacts).toEqual([expect.objectContaining({ name: "Mum", verified: true })]);
    expect(st.emergencyNumbers.map((n: any) => n.number)).toEqual(["999", "991"]);
    // the code hash never leaves the server
    expect(JSON.stringify(st)).not.toMatch(/codeHash/);
  });
  it("an unverified contact gets no SOS message", async () => {
    await call(G.guardian_contactAdd, as(buyer, { name: "Brother", phone: C2, relation: "sibling" })); // never verified
    expect((await call(G.guardian_status, as(buyer))).contacts).toHaveLength(2);
  });
});

describe("SOS for a buyer", () => {
  let incident = "";
  it("creates an incident, texts verified contacts only, logs a masked notice and an ops alert", async () => {
    const before = sink.length;
    const r = await call(G.guardian_sos, as(buyer, { lat: -15.42, lng: 28.29 }));
    incident = r.incidentId;
    expect(r.contactsNotified).toBe(1);
    const sent = sink.slice(before).filter((s) => s.eventType === "GUARDIAN_SOS");
    expect(sent.map((s) => s.to)).toEqual([C1]);
    expect(sent[0].text).toContain("Police 999 / Ambulance 991");
    // The SMS points at the exact position sent with the SOS, the same one stored on the alert and returned to the app.
    expect(sent[0].text).toContain("Location: https://maps.google.com/?q=-15.420000,28.290000 Live updates: ");
    expect(r.mapsUrl).toBe("https://maps.google.com/?q=-15.420000,28.290000");
    // The live page behind the SMS link opens the same position.
    let html = "";
    const res: any = { status: () => res, set: () => res, send: (b: string) => { html = b; } };
    await (S.sos_view as any)({ path: `/s/${(await db.doc(`sosAlerts/${incident}`).get()).get("token")}` }, res);
    expect(html).toContain('href="https://maps.google.com/?q=-15.420000,28.290000"');
    const a = (await db.doc(`sosAlerts/${incident}`).get()).data()!;
    expect(a).toMatchObject({ uid: buyer, kind: "sos", state: "open", status: "OPEN", level: 2, countryCode: "ZM", guardian: true });
    const notices = await db.collection(`sosAlerts/${incident}/notices`).get();
    expect(notices.docs[0].get("to")).not.toContain(C1.slice(-5));
    expect((await db.collection("opsAlerts").where("alertId", "==", incident).get()).size).toBe(1);
  });
  it("pressing SOS again reuses the incident and sends nothing more", async () => {
    const before = sink.length;
    const r = await call(G.guardian_sos, as(buyer, { lat: -15.421, lng: 28.291 }));
    expect(r.incidentId).toBe(incident);
    expect(r.reused).toBe(true);
    expect(sink.length).toBe(before);
  });
  it("'I'm safe' closes it and tells the contacts", async () => {
    const before = sink.length;
    await call(G.guardian_sosUpdate, as(buyer, { incidentId: incident, safe: true }));
    expect((await db.doc(`sosAlerts/${incident}`).get()).get("status")).toBe("SAFE");
    expect(sink.slice(before).some((s) => s.to === C1 && /SAFE/.test(s.text))).toBe(true);
  });
  it("an SOS raised without a position texts the Maps link once the first position arrives", async () => {
    const before = sink.length;
    const r = await call(G.guardian_sos, as(buyer, {}));
    expect(r.mapsUrl).toBeNull();
    expect(sink.slice(before).find((x) => x.to === C1)?.text).toContain("Location not available yet");
    await call(G.guardian_sosUpdate, as(buyer, { incidentId: r.incidentId, lat: -15.4301, lng: 28.3002, accuracy: 12 }));
    await call(G.guardian_sosUpdate, as(buyer, { incidentId: r.incidentId, lat: -15.4302, lng: 28.3003, accuracy: 12 }));
    const follow = sink.slice(before).filter((x) => x.eventType === "GUARDIAN_SOS_LOCATION");
    expect(follow.map((x) => x.to)).toEqual([C1]);
    expect(follow[0].text).toContain("https://maps.google.com/?q=-15.430100,28.300200");
    await call(G.guardian_sosUpdate, as(buyer, { incidentId: r.incidentId, safe: true }));
    // Give back the 3 messages this test used so later tests see the same daily SMS count as before.
    for (const d of (await db.collection("guardianUsage").where("uid", "==", buyer).get()).docs) await d.ref.update({ sms: Math.max(0, Number(d.get("sms") ?? 0) - 3) });
  });
  it("SMS caps: with a 1-message incident cap, the second contact is recorded as capped", async () => {
    await turnOn({ sms: { perIncident: 1, perUserPerDay: 12, platformPerDay: 2000, otpPerContactPerDay: 3 } });
    await addVerified(buyer, "Dad", C3);
    const r = await call(G.guardian_sos, as(buyer, { lat: -15.42, lng: 28.29 }));
    expect(r.contactsNotified).toBe(1);
    const notes = (await db.collection(`sosAlerts/${r.incidentId}/notices`).get()).docs.map((d) => d.get("error"));
    expect(notes).toContain("sms_cap");
    await call(G.guardian_sosUpdate, as(buyer, { incidentId: r.incidentId, safe: true }));
    await turnOn({ sms: { perIncident: 6, perUserPerDay: 12, platformPerDay: 2000, otpPerContactPerDay: 3 } });
  });
});

describe("silent SOS and the distress PIN", () => {
  it("silent SOS returns nothing to show, isn't listed on the device and can't be closed from it", async () => {
    const r = await call(G.guardian_sos, as(buyer, { lat: -15.42, lng: 28.29, silent: true }));
    expect(r).toEqual({ ok: true });
    expect((await call(G.guardian_status, as(buyer))).openIncident).toBeNull();
    const open = await db.collection("sosAlerts").where("uid", "==", buyer).where("status", "==", "OPEN").get();
    expect(open.docs[0].get("kind")).toBe("silent_sos");
    expect((await errOf(call(G.guardian_sosUpdate, as(buyer, { incidentId: open.docs[0].id, safe: true }))))?.code).toBe("not-found");
    // the heartbeat keeps its location fresh without revealing it
    expect(await call(G.guardian_ping, as(buyer, { lat: -15.5, lng: 28.4 }))).toEqual({ ok: true });
    expect((await open.docs[0].ref.get()).get("lat")).toBe(-15.5);
    await call(G.admin_guardian_act, admin("operations", { incidentId: open.docs[0].id, action: "resolve", reason: "Called her, she is safe at home" }));
  });
  it("the distress PIN needs the current PIN and must differ by two digits", async () => {
    expect((await errOf(call(G.guardian_settings, as(buyer, { currentPin: "000000", distressPin: "915482" }))))?.code).toBe("permission-denied");
    expect((await errOf(call(G.guardian_settings, as(buyer, { currentPin: "482915", distressPin: "482916" }))))?.message).toMatch(/two digits/);
    expect((await call(G.guardian_settings, as(buyer, { currentPin: "482915", distressPin: "915482" }))).hasDistressPin).toBe(true);
    expect((await db.doc(`users/${buyer}/private/security`).get()).get("distressPinHash")).toMatch(/^\$2/);
  });
  it("signing in with the distress PIN looks like a normal login and raises a silent incident", async () => {
    const A = await import("../src/auth");
    const res = await (A.auth_loginWithPin as any).run({ data: { msisdn: BUYER_MSISDN, pin: "915482", location: { lat: -15.43, lng: 28.3 } }, rawRequest: { ip: "1.1.1.1", headers: {} } });
    expect(typeof res.token).toBe("string");
    const open = await db.collection("sosAlerts").where("uid", "==", buyer).where("status", "==", "OPEN").get();
    expect(open.docs[0].get("kind")).toBe("distress_pin");
    expect(open.docs[0].get("silent")).toBe(true);
    expect((await call(G.guardian_status, as(buyer))).openIncident).toBeNull();
    // a wrong PIN is still wrong
    expect(await errOf((A.auth_loginWithPin as any).run({ data: { msisdn: BUYER_MSISDN, pin: "111111" }, rawRequest: { ip: "1.1.1.1", headers: {} } }))).toMatchObject({ code: "unauthenticated" });
  });
});

describe("Safety Command Centre", () => {
  it("lists open incidents, most severe first; actions need reasons; every action is on the timeline and audited", async () => {
    const list = await call(G.admin_guardian_incidents, admin("operations"));
    const mine = list.incidents.find((i: any) => i.kind === "distress_pin" && i.name === "Bupe Banda");
    expect(mine).toBeTruthy();
    expect(mine.phone).not.toBe(BUYER_MSISDN);
    expect((await errOf(call(G.admin_guardian_act, admin("operations", { incidentId: mine.id, action: "escalate", level: 3 }))))?.message).toMatch(/Say why/);
    await call(G.admin_guardian_act, admin("operations", { incidentId: mine.id, action: "acknowledge" }));
    await call(G.admin_guardian_act, admin("operations", { incidentId: mine.id, action: "escalate", level: 3, reason: "No answer from user or contacts" }));
    const d = await call(G.admin_guardian_incident, admin("operations", { incidentId: mine.id }));
    expect(d.incident.level).toBe(3);
    expect(d.incident.emergencyNumbers.map((n: any) => n.label)).toEqual(["Police", "Ambulance"]);
    expect(d.events.map((e: any) => e.type)).toEqual(expect.arrayContaining(["raised", "acknowledge", "escalate"]));
    expect(d.contacts.every((c: any) => c.phone.includes("•••"))).toBe(true);
    const shown = await call(G.admin_guardian_incident, admin("operations", { incidentId: mine.id, reveal: true }));
    expect(shown.incident.phone).toBe(BUYER_MSISDN);
    expect((await db.collection("auditLogs").where("action", "==", "guardian.reveal_phone").where("target", "==", `sosAlerts/${mine.id}`).get()).size).toBe(1);
  });
  it("an admin scoped to another area doesn't see or act on it; analysts are refused", async () => {
    const uid = `adm-scoped-${R}`;
    await db.doc(`admins/${uid}`).set({ scope: ["country:ZW"] });
    const list = await call(G.admin_guardian_incidents, admin("operations", {}, uid, { adminScoped: true }));
    expect(list.incidents.some((i: any) => i.name === "Bupe Banda")).toBe(false);
    const id = (await db.collection("sosAlerts").where("uid", "==", buyer).where("status", "==", "OPEN").get()).docs[0].id;
    expect((await errOf(call(G.admin_guardian_act, admin("operations", { incidentId: id, action: "acknowledge" }, uid, { adminScoped: true }))))?.code).toBe("permission-denied");
    expect((await errOf(call(G.admin_guardian_incidents, admin("analyst"))))?.code).toBe("permission-denied");
  });
  it("resolving closes it; a closed incident can't be escalated", async () => {
    const id = (await db.collection("sosAlerts").where("uid", "==", buyer).where("status", "==", "OPEN").get()).docs[0].id;
    expect((await errOf(call(G.admin_guardian_act, admin("operations", { incidentId: id, action: "resolve" }))))?.message).toMatch(/Describe/);
    await call(G.admin_guardian_act, admin("operations", { incidentId: id, action: "resolve", reason: "Police attended, user safe" }));
    expect((await db.doc(`sosAlerts/${id}`).get()).get("status")).toBe("CLOSED");
    expect((await errOf(call(G.admin_guardian_act, admin("operations", { incidentId: id, action: "escalate", level: 4, reason: "again" }))))?.message).toMatch(/closed/);
  });
});

describe("rider SOS through Guardian and the contact import", () => {
  it("rider contacts import as unverified; rider SOS then goes through Guardian", async () => {
    const r = await call(G.admin_guardian_importRiderContacts, admin("super_admin"));
    expect(r.imported).toBeGreaterThanOrEqual(1);
    const cs = await db.collection(`users/${rider}/guardianContacts`).get();
    expect(cs.docs[0].data()).toMatchObject({ name: "Old Contact", status: "unverified", imported: true });
    const sos = await call(S.rider_sos, as(rider, { lat: -15.41, lng: 28.28 }, "RIDER"));
    expect(sos.hasContact).toBe(false); // the imported contact isn't verified yet, so it isn't texted
    expect((await db.doc(`sosAlerts/${sos.alertId}`).get()).get("guardian")).toBe(true);
    await call(S.rider_sosUpdate, as(rider, { alertId: sos.alertId, status: "SAFE" }, "RIDER"));
  });
});

describe("retention (recommendation 5)", () => {
  it("nothing is purged until a compliance admin records counsel's decision; then old closed incidents lose location", async () => {
    const ref = db.collection("sosAlerts").doc();
    await ref.set({ uid: `old_${R}`, status: "CLOSED", state: "resolved", closedAtMs: Date.now() - 200 * 86_400_000, lat: -15.4, lng: 28.2, guardian: true });
    await ref.collection("track").add({ lat: -15.4, lng: 28.2 });
    expect(await G.purgeLocations()).toBe(0);
    expect((await errOf(call(G.admin_guardian_config, admin("compliance", { set: { retention: { locationDays: 90 } }, confirmRetention: true }))))?.message).toMatch(/counsel's reference/);
    await call(G.admin_guardian_config, admin("compliance", { set: { retention: { locationDays: 90, evidenceDays: 365 } }, confirmRetention: true, counselRef: "Memo DPA-2026-14" }));
    expect(await G.purgeLocations()).toBeGreaterThanOrEqual(1);
    const a = (await ref.get()).data()!;
    expect(a.lat).toBeNull();
    expect((await ref.collection("track").get()).size).toBe(0);
    // compliance can't touch the other settings
    const cfg = (await call(G.admin_guardian_config, admin("compliance", { set: { enabled: false, retention: {} } }))).config;
    expect(cfg.enabled).toBe(true);
  });
});

describe("passenger trips (recommendation 1) with Passenger Guardian", () => {
  let tripId = "";
  it("are off until a Super Admin turns them on with TURN ON", async () => {
    expect((await errOf(call(T.trip_quote, as(buyer, { pickup: PICK, dropoff: DROP }))))?.message).toMatch(/isn't available/);
    expect((await errOf(call(T.admin_trip_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true } } }))))?.message).toMatch(/TURN ON/);
    // Default pricing: with no ride prices saved, Zambia's rides are priced from the vehicle tariff (Car = Ordinary, SUV = Comfort).
    await call(T.admin_trip_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true } }, confirm: "TURN ON" }));
    const dq = await call(T.trip_quote, as(buyer, { pickup: PICK, dropoff: DROP }));
    expect(dq.options.map((o: any) => o.tier)).toContain("ordinary");
    expect(dq.options.every((o: any) => o.fareNgwee > 0)).toBe(true);
    // Luxury priced like Ordinary is refused: the dearer ride type must cost more
    const flat = RIDES.map((r) => r.id === "luxury" ? { ...r, baseFee: 20, perKm: 7, minFee: 30 } : r);
    expect((await errOf(call(T.admin_trip_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true }, rides: { ZM: flat } }, confirm: "TURN ON" }))))?.message)
      .toMatch(/Luxury must cost more than/);
    // a car type's price must be 50–300% of the ride type's
    expect((await errOf(call(T.admin_trip_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true }, rides: { ZM: RIDES }, vehiclePricePct: { ZM: { SUV: 20 } } }, confirm: "TURN ON" }))))?.message)
      .toMatch(/SUV price must be 50–300%/);
    await call(T.admin_trip_config, admin("super_admin", { set: { enabled: true, countries: { ZM: true }, rides: { ZM: RIDES } }, confirm: "TURN ON" }));
  });
  it("quote lists the published passenger categories; request holds the price the passenger saw", async () => {
    const q = await call(T.trip_quote, as(buyer, { pickup: PICK, dropoff: DROP }));
    // Bike rides need motorcycles authorised for passengers in the country (Mobility Control Centre); off by default.
    // One option per ride type and passenger vehicle (Car, SUV by default), e.g. "ordinary.Car".
    expect([...new Set(q.options.map((o: any) => o.tier))]).toEqual(["ordinary", "luxury"]);
    expect(q.options.map((o: any) => o.categoryId)).toEqual(["ordinary.Car", "ordinary.SUV", "luxury.Car", "luxury.SUV"]);
    const saloon = q.options.find((o: any) => o.tier === "ordinary").fareNgwee, suv = q.options.find((o: any) => o.tier === "luxury").fareNgwee;
    expect(saloon).toBeLessThan(suv);
    const car = q.options.find((o: any) => o.tier === "ordinary");
    expect((await errOf(call(T.trip_request, as(buyer, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", walletMsisdn: "0971200002", expectedFareNgwee: car.fareNgwee - 1 }))))?.code).toBe("aborted"); // never more than the price seen
    const r = await call(T.trip_request, as(buyer, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", walletMsisdn: "0971200002", expectedFareNgwee: car.fareNgwee, shareWithContacts: true }));
    tripId = r.tripId;
    expect(r.fareNgwee).toBe(car.fareNgwee);
    expect((await errOf(call(T.trip_request, as(buyer, { pickup: PICK, dropoff: DROP, categoryId: "ordinary", walletMsisdn: "0971200002" }))))?.message).toMatch(/already have a trip/);
  });
  it("booking charges nothing; the trip is offered to verified car drivers only", async () => {
    const t = (await db.doc(`trips/${tripId}`).get()).data()!;
    expect(t).toMatchObject({ status: "SEARCHING", payAt: "BOARDING", paymentStatus: "NOT_DUE" });
    expect(t.lipilaRef).toBeUndefined();
    for (const u of [driver, other]) await db.doc(`riderAreas/${u}`).set({ cityId: t.cityId, cityName: t.cityName, wholeCity: true, neighbourhoods: [] });
    await T.offerTrip(tripId);
    const after = (await db.doc(`trips/${tripId}`).get()).data()!;
    expect(after.notifiedRiders).toContain(driver);
    expect(after.notifiedRiders).not.toContain(other); // not ID-verified
    expect((await db.collection("escrow_ledger").where("orderId", "==", tripId).get()).size).toBe(0);
  });
  it("unverified drivers are refused; a verified car driver accepts", async () => {
    expect((await errOf(call(T.rider_acceptTrip, as(other, { tripId }, "RIDER"))))?.message).toMatch(/ID-verified/);
    // the app's offer list: the driver sees the offer (with their earnings), the passenger's status says trips are on
    const offers = await call(T.rider_tripOffers, as(driver, {}, "RIDER"));
    expect(offers.offers.map((o: any) => o.id)).toContain(tripId);
    expect(offers.activeTripId).toBeNull();
    expect((await call(G.guardian_status, as(buyer))).tripsOn).toBe(true);
    await call(T.rider_acceptTrip, as(driver, { tripId }, "RIDER"));
    expect((await call(T.rider_tripOffers, as(driver, {}, "RIDER"))).activeTripId).toBe(tripId);
    const t = await call(T.trip_get, as(buyer, { tripId }));
    expect(t.status).toBe("DRIVER_ASSIGNED");
    expect(t.driver).toMatchObject({ name: "Chanda Driver", plate: "BAZ 1234" });
    expect(t.boardingPin).toMatch(/^\d{4}$/);
    expect(t.driver.riderCode).toMatch(/^SNR-/);
    const d = await call(T.trip_get, as(driver, { tripId }, "RIDER"));
    expect(d.boardingPin).toBeNull(); // the driver never sees the PIN
  });
  it("the passenger checks the driver's ID; a wrong code alerts operations", async () => {
    const t = await call(T.trip_get, as(buyer, { tripId }));
    expect((await call(T.trip_verifyDriver, as(buyer, { tripId, code: "SNR-000000" }))).match).toBe(false);
    expect((await db.collection("opsAlerts").where("tripId", "==", tripId).where("type", "==", "TRIP_DRIVER_MISMATCH").get()).size).toBe(1);
    expect((await call(T.trip_verifyDriver, as(buyer, { tripId, code: `https://x/v/${t.driver.riderCode}` }))).match).toBe(true);
  });
  it("arrival needs the driver at the pickup; the PIN, then the passenger's payment, then the start", async () => {
    expect((await errOf(call(T.rider_tripArrived, as(driver, { tripId, lat: -15.5, lng: 28.5 }, "RIDER"))))?.message).toMatch(/not at the pickup/);
    await call(T.rider_tripArrived, as(driver, { tripId, lat: PICK.lat, lng: PICK.lng }, "RIDER"));
    expect((await errOf(call(T.rider_tripStart, as(driver, { tripId, pin: "0000" === (await call(T.trip_get, as(buyer, { tripId }))).boardingPin ? "1111" : "0000" }, "RIDER"))))?.message).toMatch(/doesn't match/);
    const pin = (await call(T.trip_get, as(buyer, { tripId }))).boardingPin;
    expect((await call(T.rider_tripStart, as(driver, { tripId, pin }, "RIDER"))).status).toBe("AWAITING_PAYMENT");
    // no start without a confirmed payment
    expect((await errOf(call(T.rider_tripStart, as(driver, { tripId }, "RIDER"))))?.message).toMatch(/Waiting for the passenger's payment/);
    expect((await call(T.trip_get, as(buyer, { tripId }))).canPay).toBe(true);
    const { reference } = await call(T.trip_pay, as(buyer, { tripId, walletMsisdn: "0971200002" }));
    await T.onTripCollection(reference, true, "Successful");
    const t = (await db.doc(`trips/${tripId}`).get()).data()!;
    expect(t).toMatchObject({ status: "PAYMENT_CONFIRMED", escrowStatus: "HELD", paidRef: reference });
    await T.onTripCollection(reference, true, "Successful"); // duplicate callback: one hold
    expect((await db.collection("escrow_ledger").where("orderId", "==", tripId).where("type", "==", "HELD").get()).size).toBe(1);
    const before = sink.length;
    await call(T.rider_tripStart, as(driver, { tripId }, "RIDER"));
    expect((await db.doc(`trips/${tripId}`).get()).get("status")).toBe("IN_PROGRESS");
    // shared with the passenger's verified contacts, once each
    const shared = sink.slice(before).filter((s) => s.eventType === "TRIP_SHARE");
    expect(shared.map((s) => s.to).sort()).toEqual([C1, C3].sort());
    expect(shared[0].text).toMatch(/BAZ 1234/);
  });
  it("SOS during the trip names the driver and plate", async () => {
    const before = sink.length;
    const r = await call(G.guardian_sos, as(buyer, { lat: -15.43, lng: 28.30, tripId }));
    expect(r.kind).toBe("trip_sos");
    expect(sink.slice(before).find((s) => s.eventType === "GUARDIAN_SOS")!.text).toMatch(/with Chanda Driver, plate BAZ 1234/);
    await call(G.guardian_sosUpdate, as(buyer, { incidentId: r.incidentId, safe: true }));
  });
  it("an overdue trip gets a level-1 check-in; 'I'm fine' closes it", async () => {
    await db.doc(`trips/${tripId}`).update({ startedAtMs: Date.now() - 3 * 3_600_000 });
    await T.tripsTick();
    const t = (await db.doc(`trips/${tripId}`).get()).data()!;
    expect(t.overdueAt).toBeTruthy();
    const inc = (await db.doc(`sosAlerts/${t.checkInIncidentId}`).get()).data()!;
    expect(inc).toMatchObject({ kind: "journey_check", level: 1, tripId });
    await call(T.trip_checkInOk, as(buyer, { tripId }));
    expect((await db.doc(`sosAlerts/${t.checkInIncidentId}`).get()).get("status")).toBe("SAFE");
  });
  it("ending at the destination releases the fare once: driver, platform, Social Fund", async () => {
    expect((await call(T.rider_tripEnd, as(driver, { tripId, lat: DROP.lat, lng: DROP.lng }, "RIDER"))).status).toBe("COMPLETED");
    await T.releaseTrip(tripId, "again"); // idempotent
    const t = (await db.doc(`trips/${tripId}`).get()).data()!;
    expect(t.escrowStatus).toBe("RELEASED");
    const rel = (await db.collection("escrow_ledger").where("orderId", "==", tripId).where("type", "==", "RELEASED").get()).docs.map((d) => d.data());
    expect(rel.reduce((s, e) => s + e.amountNgwee, 0)).toBe(t.fees.fareNgwee);
    expect(rel.filter((e) => e.leg === "rider_earnings")).toHaveLength(1);
    expect((await db.doc(`riderWallets/${driver}`).get()).get("availableNgwee")).toBe(t.fees.driverEarningsNgwee);
    expect((await db.doc(`riderPresence/${driver}`).get()).get("activeCount")).toBe(0);
  });
  it("cancelling before paying charges and refunds nothing", async () => {
    const r = await call(T.trip_request, as(buyer, { pickup: PICK, dropoff: DROP, categoryId: "ordinary" }));
    await call(T.trip_cancel, as(buyer, { tripId: r.tripId }));
    const after = (await db.doc(`trips/${r.tripId}`).get()).data()!;
    expect(after.status).toBe("CANCELLED");
    expect(after.escrowStatus ?? null).toBeNull();
    expect((await db.collection("escrow_ledger").where("orderId", "==", r.tripId).get()).size).toBe(0);
  });
  it("location switch: off where the user is → unavailable, demand recorded once per user, reported to admins", async () => {
    // Switch rides off for Zambia as an area (country on, area off: the area switch wins).
    await call(T.admin_trip_config, admin("super_admin", { set: { areas: { "country:ZM": false } } }));
    const a = await call(T.ride_availability, as(buyer, PICK));
    expect(a).toMatchObject({ visible: false, hereOn: false, asked: false });
    expect(a.message).toMatch(/isn't available/);
    expect((await call(G.guardian_status, as(buyer))).tripsOn).toBe(false);
    expect((await errOf(call(T.trip_quote, as(buyer, { pickup: PICK, dropoff: DROP }))))?.message).toMatch(/isn't available/);
    const d1 = await call(T.ride_demand, as(buyer, { ...PICK, source: "test" }));
    expect(d1).toMatchObject({ ok: true, alreadyOn: false, repeat: false });
    expect((await call(T.ride_demand, as(buyer, PICK))).repeat).toBe(true);       // same user, same day: not counted again
    await call(T.ride_demand, as(other, PICK));
    const agg = (await db.doc(`rideDemandAreas/${d1.area.key}`).get()).data()!;
    expect(agg.uniqueUsers).toBeGreaterThanOrEqual(2);
    expect((await call(T.ride_availability, as(buyer, PICK))).asked).toBe(true);
    const rep = await call(T.admin_ride_demand, admin("operations", {}));
    expect(rep.rows.find((r: any) => r.areaKey === d1.area.key)).toMatchObject({ onNow: false });
    expect((await errOf(call(T.admin_ride_demand, as(buyer, {}))))?.code).toBe("permission-denied");
    // Switching the area back on is a production change.
    expect((await errOf(call(T.admin_trip_config, admin("super_admin", { set: { areas: { "country:ZM": true } } }))))?.message).toMatch(/TURN ON/);
    await call(T.admin_trip_config, admin("super_admin", { set: { areas: {} } }));
    expect((await call(T.ride_availability, as(buyer, PICK))).hereOn).toBe(true);
  });
  it("Firestore rules: drivers can't read the boarding PIN; strangers can't read the trip", async () => {
    const { initializeTestEnvironment, assertFails, assertSucceeds } = await import("@firebase/rules-unit-testing");
    const { doc, getDoc, setDoc } = await import("firebase/firestore");
    const { readFileSync } = await import("node:fs");
    const env = await initializeTestEnvironment({ projectId: `rules-guardian-${R}`, firestore: { rules: readFileSync("../firebase/firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 } });
    await env.withSecurityRulesDisabled(async (c) => {
      const f = c.firestore();
      await setDoc(doc(f, "trips/t1"), { passengerUid: "p1", riderUid: "d1" });
      await setDoc(doc(f, "trips/t1/private/boarding"), { pin: "1234" });
      await setDoc(doc(f, "sosAlerts/s1"), { riderUid: "d1", silent: true });
      await setDoc(doc(f, "users/p1/guardianContacts/c1"), { phone: "x", codeHash: "y" });
      await setDoc(doc(f, "rideDemand/country_ZM__p1"), { uid: "p1" });
    });
    const as2 = (uid: string) => env.authenticatedContext(uid, { role: "BUYER" }).firestore();
    await assertSucceeds(getDoc(doc(as2("d1"), "trips/t1")));
    await assertFails(getDoc(doc(as2("d1"), "trips/t1/private/boarding")));
    await assertFails(getDoc(doc(as2("x9"), "trips/t1")));
    await assertFails(getDoc(doc(as2("d1"), "sosAlerts/s1")));
    await assertFails(getDoc(doc(as2("p1"), "users/p1/guardianContacts/c1")));
    await assertFails(getDoc(doc(as2("p1"), "rideDemand/country_ZM__p1")));
    await env.cleanup();
  });
});
