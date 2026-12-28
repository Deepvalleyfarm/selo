/**
 * Automotive Marketplace & Car Dealer module on the emulators — the PRD's acceptance tests (§22, numbered 1–25 below)
 * and the financial stress tests. Real paths throughout: callables, Cloud Storage copies, the payment callback router
 * (processLipilaEvent → onVehiclePayment), escrow ledger, delivery code, settlement, refunds, scheduler, admin.
 * Only the mobile-money provider's HTTP endpoint is stubbed (it answers "Pending"); success/failure arrives as the
 * provider callback would.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let M: typeof import("../src/auto/market");
let C: typeof import("../src/auto/commerce");
let AD: typeof import("../src/auto/admin");
let E: typeof import("../src/escrow");
let sms: { to: string; text: string }[];
const T = Date.now().toString(36);
const K = (n: number) => n * 100;
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code as string, message: String(e.message) }; } };
const as = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const SA = (data: Record<string, unknown> = {}) => as("super_admin", data);
const user = (uid: string, role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid, token: { role } }, rawRequest: { ip: "10.0.0.2", headers: {} } });
let n = 0;
const msisdn = () => `+26097${String((Date.now() + n++ * 7919) % 1e7).padStart(7, "0")}`;
const sent: any[] = [];

const SPECS = { make: "Toyota", model: "Fortuner", year: 2017, body: "SUV", transmission: "Automatic", fuel: "Diesel", engineCc: 2800, mileageKm: 98_000,
  drivetrain: "4WD", steering: "Right-hand", colour: "White", condition: "Used", registration: "Registered", trim: "2.8 GD-6" };

async function upload(uid: string, count: number) {
  const { getStorage } = await import("firebase-admin/storage");
  const paths: string[] = [];
  for (let i = 0; i < count; i++) {
    const p = `listing-uploads/${uid}/b${T}/${i}-${n++}.jpg`;
    await getStorage().bucket().file(p).save(Buffer.from(`jpeg-${uid}-${i}-${Math.random()}`), { contentType: "image/jpeg" });
    paths.push(p);
  }
  return paths;
}
const SLOTS = ["side", "front", "rear", "interior", "detail", "side"];

async function dealer(name: string, opts: { verify?: boolean; kind?: string } = {}) {
  const uid = `dlr_${name}_${T}`;
  await db.doc(`users/${uid}`).set({ fullName: `${name} Motors Owner`, msisdn: msisdn(), role: "SELLER", accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW" });
  await call(M.auto_dealerSave, user(uid, "SELLER", { kind: opts.kind ?? "DEALERSHIP", businessName: `${name} Motors`, repName: "Mwila Banda", phone: "0971000000", town: "Lusaka",
    province: "Lusaka", address: "Plot 1, Great East Rd", registrationNumber: `PACRA-${name}`, docs: { registration_certificate: `kyc/${uid}/pacra.pdf`, rep_id: `kyc/${uid}/nrc.jpg`, yard_photo: `kyc/${uid}/yard.jpg`, owner_id: `kyc/${uid}/id.jpg` } }));
  await call(M.auto_dealerSubmit, user(uid, "SELLER"));
  if (opts.verify !== false) await call(AD.admin_auto_dealerDecide, as("compliance", { uid, decision: "VERIFY" }));
  return uid;
}
async function buyer(name: string) {
  const uid = `byr_${name}_${T}`;
  await db.doc(`users/${uid}`).set({ fullName: `${name} Tembo`, msisdn: msisdn(), role: "BUYER", accountStatus: "ACTIVE", countryCode: "ZM" });
  return uid;
}
async function listCar(dealerUid: string, priceKwacha: number, extra: Record<string, unknown> = {}) {
  const photos = (await upload(dealerUid, 3)).map((path, i) => ({ path, slot: SLOTS[i] }));
  const r = await call(M.auto_vehicleSave, user(dealerUid, "SELLER", { specs: SPECS, photos, priceMinor: K(priceKwacha), negotiable: true, province: "Lusaka", town: "Lusaka", ...extra }));
  await call(M.auto_publish, user(dealerUid, "SELLER", { vehicleId: r.id, withAd: false }));
  return r.id as string;
}
async function buy(buyerUid: string, vehicleId: string, serviceIds: string[] = []) {
  const q = await call(C.auto_quote, user(buyerUid, "BUYER", { vehicleId, serviceIds }));
  const b = await call(C.auto_buy, user(buyerUid, "BUYER", { quoteId: q.quoteId }));
  return { q, orderId: b.orderId as string };
}
/** Starts the next installment through the real callable and delivers the provider's callback. */
async function pay(buyerUid: string, orderId: string, outcome: "Successful" | "Failed" | null = "Successful") {
  const p = await call(C.auto_pay, user(buyerUid, "BUYER", { orderId }));
  if (outcome) await E.processLipilaEvent(p.ref, outcome, outcome === "Failed" ? "Insufficient funds" : "ok", {});
  return p as { ref: string; amountMinor: number };
}
const order = async (id: string) => (await db.doc(`vehicleOrders/${id}`).get()).data()!;
const vehicle = async (id: string) => (await db.doc(`vehicles/${id}`).get()).data()!;
const ledger = async (id: string) => (await db.collection("escrow_ledger").where("kind", "==", "vehicle").where("orderId", "==", id).get()).docs.map((d) => d.data());
const earnings = async (uid: string) => Number((await db.doc(`sellerStats/${uid}`).get()).get("earningsNgwee") ?? 0);
const notes = async (uid: string) => (await db.collection(`notifications/${uid}/items`).get()).docs.map((d) => d.data());
const codeFromSms = (to: string) => { const m = [...sms].reverse().find((s) => s.to === to && /handover code/.test(s.text)); return m ? /is (\d{6})/.exec(m.text)![1] : null; };
async function fundAndAccept(buyerUid: string, dealerUid: string, orderId: string) {
  for (let i = 0; i < 60 && (await order(orderId)).status !== "FUNDED"; i++) await pay(buyerUid, orderId);
  await call(C.auto_startHandover, user(dealerUid, "SELLER", { orderId }));
  const view = await call(C.auto_order, user(buyerUid, "BUYER", { orderId }));
  await call(C.auto_accept, user(buyerUid, "BUYER", { orderId, acknowledge: true, checklist: Object.fromEntries(view.checklist.map((c: any) => [c.key, true])) }));
  return view.code as string;
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  M = await import("../src/auto/market");
  C = await import("../src/auto/commerce");
  AD = await import("../src/auto/admin");
  E = await import("../src/escrow");
  sms = (await import("../src/sms")).smsTestSink! as any;
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (_u: any, init: any) => { sent.push(JSON.parse(String(init?.body ?? "{}"))); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-V" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  await db.doc(`geoProvinces/zmlsk${T}`).set({ name: "Lusaka", slug: `zmlsk${T}`, countryCode: "ZM", centroid: { lat: -15.4, lng: 28.3 }, isActive: true });
  await db.doc(`geoCities/lusaka${T}`).set({ provinceId: `zmlsk${T}`, name: "Lusaka", slug: `lusaka${T}`, centroid: { lat: -15.4, lng: 28.3 }, radiusM: 25000, defaultZoom: 12, isActive: true });
  await db.doc(`geoCities/ndola${T}`).set({ provinceId: `zmlsk${T}`, name: "Ndola", slug: `ndola${T}`, centroid: { lat: -12.9, lng: 28.6 }, radiusM: 15000, defaultZoom: 12, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  await db.doc("autoConfig/main").delete();
  (await import("../src/auto/store")).clearAutoCache();
});

describe("configuration (Control Centre)", () => {
  it("ships switched off; opening needs TURN ON and payments need ENABLE PAYMENTS (super admin only)", async () => {
    expect((await call(AD.admin_auto_config, as("finance"))).config.countries.ZM).toMatchObject({ commissionPct: 10, platformFeeMinor: 0 });
    // As a country saved before the 10% default: it keeps 3% and K100 until a Super Admin changes them.
    await db.doc("autoConfig/main").set({ countries: { ZM: { enabled: false, paymentsEnabled: false, commissionPct: 3, platformFeeMinor: K(100) } } }); (await import("../src/auto/store")).clearAutoCache();
    const cfg = (await call(AD.admin_auto_config, as("finance"))).config;
    expect(cfg.countries.ZM).toMatchObject({ enabled: false, paymentsEnabled: false, maxTxnMinor: K(10_000) });
    const ZM = { ...cfg.countries.ZM, enabled: true, paymentsEnabled: true };
    expect((await errOf(call(AD.admin_auto_configSave, as("finance", { config: { ...cfg, countries: { ZM } } }))))?.code).toBe("permission-denied");
    expect((await errOf(call(AD.admin_auto_configSave, SA({ config: { ...cfg, countries: { ZM } }, confirm: "TURN ON" }))))?.message).toMatch(/ENABLE PAYMENTS/);
    expect((await errOf(call(AD.admin_auto_configSave, SA({ config: { ...cfg, countries: { ZM: { ...ZM, maxDiscountPct: 95 } } }, confirm: "ENABLE PAYMENTS" }))))?.message).toMatch(/discount/);
    const r = await call(AD.admin_auto_configSave, SA({ config: { ...cfg, countries: { ZM: { ...ZM, commissionPct: 7, platformFeeMinor: 5 } } }, confirm: "ENABLE PAYMENTS", note: "test launch" }));
    expect((await call(AD.admin_auto_config, as("finance"))).config.countries.ZM).toMatchObject({ enabled: true, commissionPct: 3, platformFeeMinor: K(100) }); // this save can't change the commission
    expect(r.version).toBeGreaterThan(0);
  });
});

describe("Phase 1: dealer, listing, AI advert", () => {
  const S: Record<string, any> = {};
  it("1. Seller selects Car Dealer → automotive profile and dashboard are activated (same account)", async () => {
    const uid = `dlr_one_${T}`;
    await db.doc(`users/${uid}`).set({ fullName: "Chanda Motors", msisdn: msisdn(), role: "SELLER", accountStatus: "ACTIVE", countryCode: "ZM" });
    expect((await errOf(call(M.auto_dealerSave, user(uid, "BUYER", { kind: "DEALERSHIP" }))))?.code).toBe("permission-denied");
    await call(M.auto_dealerSave, user(uid, "SELLER", { kind: "DEALERSHIP", businessName: "Chanda Motors", repName: "Chanda M", phone: "0971111111", town: "Lusaka", address: "Cairo Rd" }));
    expect((await db.doc(`users/${uid}`).get()).get("sellerType")).toBe("CAR_DEALER");
    const g = await call(M.auto_dealerGet, user(uid, "SELLER"));
    expect(g.dealer).toMatchObject({ status: "UNVERIFIED", businessName: "Chanda Motors" });
    expect((await errOf(call(M.auto_dealerSubmit, user(uid, "SELLER"))))?.message).toMatch(/PACRA|registration certificate/);
    const dash = await call(C.auto_dealerDashboard, user(uid, "SELLER"));
    expect(dash.dealer).toMatchObject({ status: "UNVERIFIED" });
    expect(dash.ledgerBalanceMinor).toBe(0);
    S.dealer = await dealer("Kabwe");
  });
  it("2. six photographs are rejected", async () => {
    const photos = (await upload(S.dealer, 6)).map((path, i) => ({ path, slot: SLOTS[i] }));
    expect((await errOf(call(M.auto_vehicleSave, user(S.dealer, "SELLER", { specs: SPECS, photos, priceMinor: K(275_000) }))))?.message).toMatch(/Up to 5/);
  });
  it("3. five photographs are accepted and copied to public listing media as originals", async () => {
    const photos = (await upload(S.dealer, 5)).map((path, i) => ({ path, slot: SLOTS[i] }));
    const r = await call(M.auto_vehicleSave, user(S.dealer, "SELLER", { specs: SPECS, photos, priceMinor: K(275_000), originalMinor: K(295_000), minPriceMinor: K(265_000),
      negotiable: true, province: "Lusaka", town: "Lusaka", vin: "AHTJB8FS40K123456", plate: "BAH 1234",
      services: [{ kind: "ownership", name: "Change of ownership", priceMinor: K(1_500), provider: "Kabwe Motors", payee: "DEALER", days: 5 },
        { kind: "insurance", name: "Comprehensive insurance", priceMinor: K(3_200), provider: "Insurer Ltd", payee: "THIRD_PARTY", days: 1 }] }));
    const v = await vehicle(r.id);
    expect(v.media.originals).toHaveLength(5);
    expect(v.media.originals.every((o: any) => o.path.startsWith(`listing-media/vehicles/${r.id}/original-`))).toBe(true);
    expect(v.status).toBe("DRAFT");
    S.vehicle = r.id;
  });
  it("4. AI advert: generated (factual fallback without AI keys), honesty-checked edits, dealer approves and publishes", async () => {
    const g = await call(M.auto_generateAd, user(S.dealer, "SELLER", { vehicleId: S.vehicle }));
    expect(g.ad).toMatchObject({ status: "DRAFT" });
    expect(g.ad.headline).toContain("Toyota Fortuner");
    expect(g.originals).toHaveLength(5);
    expect(g.ad.checks.length).toBeGreaterThan(0);
    expect((await errOf(call(M.auto_adSave, user(S.dealer, "SELLER", { vehicleId: S.vehicle, description: "Accident-free with only 40,000 km and a full service history, really clean car." }))))?.message).toMatch(/accident|40,000/);
    await call(M.auto_adSave, user(S.dealer, "SELLER", { vehicleId: S.vehicle, headline: "2017 Toyota Fortuner 2.8 GD-6 4x4", description: "White 2017 Toyota Fortuner, 2.8 diesel automatic, 4WD, 98,000 km. Viewing in Lusaka." }));
    const p = await call(M.auto_publish, user(S.dealer, "SELLER", { vehicleId: S.vehicle }));
    expect(p.status).toBe("AVAILABLE");
    expect((await vehicle(S.vehicle)).ad.status).toBe("APPROVED");
  });
  it("unverified sellers' listings wait, and go live on verification", async () => {
    const d = await dealer("Pending", { verify: false });
    const photos = (await upload(d, 2)).map((path, i) => ({ path, slot: SLOTS[i] }));
    const r = await call(M.auto_vehicleSave, user(d, "SELLER", { specs: SPECS, photos, priceMinor: K(200_000), town: "Lusaka" }));
    expect((await call(M.auto_publish, user(d, "SELLER", { vehicleId: r.id, withAd: false }))).status).toBe("WAITING_VERIFICATION");
    expect((await vehicle(r.id)).status).toBe("DRAFT");
    const res = await call(AD.admin_auto_dealerDecide, as("compliance", { uid: d, decision: "VERIFY" }));
    expect(res.published).toBe(1);
    expect((await vehicle(r.id)).status).toBe("AVAILABLE");
  });
  it("5. buyer views the listing: original photos accessible; private fields never exposed", async () => {
    const b = await buyer("Viewer");
    const v = await call(M.auto_vehicle, user(b, "BUYER", { id: S.vehicle }));
    expect(v.media.originals).toHaveLength(5);
    expect(v.media.originals[0].url).toMatch(/listing-media%2Fvehicles|listing-media\/vehicles/);
    expect(v.minPriceMinor).toBeUndefined();
    expect(JSON.stringify(v)).not.toContain("BAH 1234");
    expect(v.vin).not.toBe("AHTJB8FS40K123456");
    expect(v).toMatchObject({ priceMinor: K(275_000), originalMinor: K(295_000), discountPct: 6, dealer: { status: "VERIFIED", badge: { tone: "verified" } } });
    expect(v.dealer.verificationNote).toMatch(/isn't a check of any car/);
    expect(v.services.map((s: any) => s.payee)).toEqual(["DEALER", "THIRD_PARTY"]);
    S.viewer = b;
  });
  it("6. searching Lusaka filters by location (filters and natural language)", async () => {
    const nd = await dealer("Ndola");
    const ndCar = await listCar(nd, 250_000, { province: "Copperbelt", town: "Ndola" });
    const byFilter = await call(M.auto_search, { data: { countryCode: "ZM", filters: { town: "Lusaka" } } });
    const ids = byFilter.vehicles.map((v: any) => v.id);
    expect(ids).toContain(S.vehicle);
    expect(ids).not.toContain(ndCar);
    const byText = await call(M.auto_search, { data: { countryCode: "ZM", text: "Toyota SUV under K300,000 in Lusaka" } });
    expect(byText.filters).toMatchObject({ make: "Toyota", body: "SUV", town: "Lusaka", priceMax: K(300_000) });
    expect(byText.vehicles.every((v: any) => v.town === "Lusaka")).toBe(true);
    const off = await call(M.auto_search, { data: { countryCode: "KE" } });
    expect(off.enabled).toBe(false);
  });
});

describe("negotiation", () => {
  it("7–8. offer → dealer notified; counter → buyer notified; accept locks the price for the quotation", async () => {
    const d = await dealer("Nego"), b = await buyer("Nego");
    const v = await listCar(d, 275_000, { minPriceMinor: K(268_000) });
    expect((await errOf(call(M.auto_offer, user(b, "BUYER", { vehicleId: v, amountMinor: K(100_000) }))))?.message).toMatch(/half/);
    const o = await call(M.auto_offer, user(b, "BUYER", { vehicleId: v, amountMinor: K(255_000) }));
    expect((await notes(d)).some((x) => x.type === "AUTO_OFFER" && /255,000/.test(x.body))).toBe(true);
    const t = await call(M.auto_thread, user(d, "SELLER", { threadId: o.threadId }));
    expect(t.suggestion.amountMinor).toBeGreaterThanOrEqual(K(268_000)); // AI suggestion only, never below the private minimum
    expect((await errOf(call(M.auto_offer, user(b, "BUYER", { threadId: o.threadId, action: "accept" }))))?.message).toMatch(/own offer/);
    await call(M.auto_offer, user(d, "SELLER", { threadId: o.threadId, action: "counter", amountMinor: K(270_000) }));
    expect((await notes(b)).some((x) => /Counter-offer/.test(x.body))).toBe(true);
    const acc = await call(M.auto_offer, user(b, "BUYER", { threadId: o.threadId, action: "accept" }));
    expect(acc.accepted.amountMinor).toBe(K(270_000));
    const q = await call(C.auto_quote, user(b, "BUYER", { vehicleId: v }));
    expect(q).toMatchObject({ negotiated: true, vehicleMinor: K(270_000) });
    const th = (await db.doc(`vehicleThreads/${o.threadId}`).get()).data()!;
    expect(th.offers.map((x: any) => [x.by, x.status])).toEqual([["BUYER", "COUNTERED"]]);
    expect(th.offer).toMatchObject({ by: "DEALER", status: "ACCEPTED", amountMinor: K(270_000) });
  });
});

describe("negotiation is the seller's choice", () => {
  it("a car posted without switching negotiation on is fixed price: buyers can't make offers", async () => {
    const d = await dealer("Fixed"), b = await buyer("Fixed");
    const id = await listCar(d, 50_000, { negotiable: undefined });
    expect((await vehicle(id)).negotiable).toBe(false);
    await expect(call(M.auto_offer, user(b, "BUYER", { vehicleId: id, action: "offer", amountMinor: K(45_000) }))).rejects.toThrow(/fixed price/);
  });
});

describe("Phase 2–3: K24,000 purchase end to end", () => {
  const S: Record<string, any> = {};
  it("9–10. purchase creates the order; K24,000 splits into K10,000 + K10,000 + K4,000", async () => {
    S.dealer = await dealer("Small"); S.buyer = await buyer("Small");
    S.vehicle = await listCar(S.dealer, 24_000, { negotiable: false });
    const { q, orderId } = await buy(S.buyer, S.vehicle);
    expect(q.plan).toEqual([K(10_000), K(10_000), K(4_000)]);
    const o = await order(orderId);
    expect(o).toMatchObject({ status: "RESERVED", totalMinor: K(24_000), receivedMinor: 0, buyerUid: S.buyer, dealerUid: S.dealer, plannedPayments: 3 });
    expect((await vehicle(S.vehicle)).status).toBe("RESERVED");
    S.order = orderId;
  });
  it("11. first installment succeeds → received balance increases by K10,000", async () => {
    const p = await pay(S.buyer, S.order);
    expect(p.amountMinor).toBe(K(10_000));
    expect(p.ref).toBe(`SELO-VEH-${S.order}-1`);
    expect(sent.some((x) => JSON.stringify(x).includes(p.ref))).toBe(true);
    expect(await order(S.order)).toMatchObject({ receivedMinor: K(10_000), status: "PART_PAID", escrowStatus: "HOLDING" });
    S.ref1 = p.ref;
  });
  it("12. a repeated callback is not credited twice", async () => {
    await E.processLipilaEvent(S.ref1, "Successful", "ok", {});
    await E.processLipilaEvent(S.ref1, "Successful", "ok", {});
    expect((await order(S.order)).receivedMinor).toBe(K(10_000));
    expect((await ledger(S.order)).filter((l) => l.type === "HELD")).toHaveLength(1);
    expect((await db.collection("receipts").where("paymentReference", "==", S.ref1).get()).size).toBe(1);
  });
  it("13. a failed installment leaves the order part paid; the retry is a new reference", async () => {
    const f = await pay(S.buyer, S.order, "Failed");
    expect(await order(S.order)).toMatchObject({ receivedMinor: K(10_000), status: "PART_PAID", pendingRef: null });
    expect((await db.doc(`vehicleOrders/${S.order}/payments/${f.ref}`).get()).get("status")).toBe("FAILED");
    const r = await pay(S.buyer, S.order);
    expect(r.ref).not.toBe(f.ref);
    expect((await order(S.order)).receivedMinor).toBe(K(20_000));
  });
  it("one payment at a time: a new one can't start while the last awaits approval", async () => {
    const p = await pay(S.buyer, S.order, null);
    expect(p.amountMinor).toBe(K(4_000));
    expect((await errOf(call(C.auto_pay, user(S.buyer, "BUYER", { orderId: S.order }))))?.message).toMatch(/Approve/);
    S.lastRef = p.ref;
  });
  it("16. the dealer can't withdraw or start the handover before full payment", async () => {
    expect(await earnings(S.dealer)).toBe(0);
    expect((await errOf(call(C.auto_startHandover, user(S.dealer, "SELLER", { orderId: S.order }))))?.message).toMatch(/fully paid/);
    const dash = await call(C.auto_dealerDashboard, user(S.dealer, "SELLER"));
    expect(dash).toMatchObject({ ledgerBalanceMinor: 0, inEscrowMinor: K(20_000) });
  });
  it("14–15. all installments → fully funded; the money is recorded in escrow", async () => {
    await E.processLipilaEvent(S.lastRef, "Successful", "ok", {});
    expect(await order(S.order)).toMatchObject({ status: "FUNDED", escrowStatus: "LOCKED", receivedMinor: K(24_000) });
    expect((await vehicle(S.vehicle)).status).toBe("PAID");
    const held = (await ledger(S.order)).filter((l) => l.type === "HELD").reduce((s, l) => s + l.amountNgwee, 0);
    expect(held).toBe(K(24_000));
    expect((await errOf(call(C.auto_pay, user(S.buyer, "BUYER", { orderId: S.order }))))?.message).toMatch(/fully paid/);
  });
  it("17. the dealer starts the handover → only the buyer receives the secure code", async () => {
    await call(C.auto_startHandover, user(S.dealer, "SELLER", { orderId: S.order }));
    const bv = await call(C.auto_order, user(S.buyer, "BUYER", { orderId: S.order }));
    const dv = await call(C.auto_order, user(S.dealer, "SELLER", { orderId: S.order }));
    expect(bv.code).toMatch(/^\d{6}$/);
    expect(dv.code).toBeNull();
    const buyerMsisdn = (await db.doc(`users/${S.buyer}`).get()).get("msisdn");
    expect(codeFromSms(buyerMsisdn)).toBe(bv.code);
    const stored = (await db.doc(`vehicleOrders/${S.order}/private/code`).get()).data()!;
    expect(JSON.stringify(stored)).not.toContain(bv.code);
    S.code = bv.code;
  });
  it("the code alone can't release before the buyer accepts", async () => {
    expect((await errOf(call(C.auto_confirmDelivery, user(S.dealer, "SELLER", { orderId: S.order, code: S.code }))))?.message).toMatch(/hasn't accepted/);
    expect((await order(S.order)).escrowStatus).toBe("LOCKED");
  });
  it("acceptance needs the explicit acknowledgement and records the checklist", async () => {
    expect((await errOf(call(C.auto_accept, user(S.buyer, "BUYER", { orderId: S.order, checklist: { vin: true } }))))?.message).toMatch(/acknowledgement/);
    await call(C.auto_accept, user(S.buyer, "BUYER", { orderId: S.order, acknowledge: true, checklist: { vin: true, plate: true, mileage: true } }));
    const a = (await db.doc(`vehicleOrders/${S.order}/acceptance/main`).get()).data()!;
    expect(a.atMs).toBeGreaterThan(0);
    expect(a.unchecked).toContain("keys");
  });
  it("18. an incorrect code keeps the escrow locked", async () => {
    const wrong = S.code === "482915" ? "482916" : "482915";
    expect((await errOf(call(C.auto_confirmDelivery, user(S.dealer, "SELLER", { orderId: S.order, code: wrong }))))?.message).toMatch(/Wrong code. 2 tries left/);
    expect(await order(S.order)).toMatchObject({ escrowStatus: "LOCKED", status: "ACCEPTED" });
    expect(await earnings(S.dealer)).toBe(0);
  });
  it("20–21. accepted + valid code → released; the correct net reaches the dealer's Selo Ledger", async () => {
    const r = await call(C.auto_confirmDelivery, user(S.dealer, "SELLER", { orderId: S.order, code: S.code }));
    const expectedNet = K(24_000) - Math.round(K(24_000) * 0.03) - K(100);
    expect(r.settlement.netMinor).toBe(expectedNet);
    expect(await earnings(S.dealer)).toBe(expectedNet);
    expect(await order(S.order)).toMatchObject({ status: "COMPLETED", escrowStatus: "RELEASED" });
    const L = await ledger(S.order);
    const held = L.filter((l) => l.type === "HELD").reduce((s, l) => s + l.amountNgwee, 0);
    const out = L.filter((l) => l.type !== "HELD").reduce((s, l) => s + l.amountNgwee, 0);
    expect(out).toBe(held);
    expect((await db.doc(`ledgers/${S.dealer}/entries/vehicle_${S.order}`).get()).get("net")).toBe(expectedNet);
    expect((await errOf(call(C.auto_confirmDelivery, user(S.dealer, "SELLER", { orderId: S.order, code: S.code }))))).not.toBeNull();
    expect(await earnings(S.dealer)).toBe(expectedNet);
  });
  it("24. a sold car can't be bought again", async () => {
    expect((await vehicle(S.vehicle)).status).toBe("SOLD");
    const b2 = await buyer("Late");
    expect((await errOf(call(C.auto_quote, user(b2, "BUYER", { vehicleId: S.vehicle }))))?.message).toMatch(/isn't available/);
  });
  it("verified review after purchase, once", async () => {
    const scores = { accuracy: 5, communication: 4, documents: 5, handover: 5, value: 4 };
    expect((await call(C.auto_review, user(S.buyer, "BUYER", { orderId: S.order, scores, text: "Smooth" }))).overall).toBe(4.6);
    expect((await errOf(call(C.auto_review, user(S.buyer, "BUYER", { orderId: S.order, scores }))))?.code).toBe("already-exists");
  });
  it("22. a dealer sees only their own orders and earnings", async () => {
    const other = await dealer("Other");
    expect((await errOf(call(C.auto_order, user(other, "SELLER", { orderId: S.order }))))?.code).toBe("not-found");
    expect((await call(C.auto_orders, user(other, "SELLER", { as: "DEALER" }))).orders).toHaveLength(0);
    const dash = await call(C.auto_dealerDashboard, user(other, "SELLER"));
    expect(dash.ledgerBalanceMinor).toBe(0);
    expect((await errOf(call(C.auto_order, user(S.viewer ?? (await buyer("Nosy")), "BUYER", { orderId: S.order }))))?.code).toBe("not-found");
  });
});

describe("optional services, disputes, code lock", () => {
  it("23. optional services appear separately; third-party services are owed to the provider, not the dealer", async () => {
    const d = await dealer("Svc"), b = await buyer("Svc");
    const v = await listCar(d, 24_000, { services: [{ kind: "ownership", name: "Change of ownership", priceMinor: K(1_500), provider: "Svc Motors", payee: "DEALER", days: 5 },
      { kind: "insurance", name: "Insurance", priceMinor: K(3_200), provider: "Insurer Ltd", payee: "THIRD_PARTY", days: 1 }] });
    const sv = (await vehicle(v)).services;
    const { q, orderId } = await buy(b, v, sv.map((s: any) => s.id));
    expect(q.lines.map((l: any) => [l.kind, l.payee])).toEqual([["vehicle", "DEALER"], ["ownership", "DEALER"], ["insurance", "THIRD_PARTY"]]);
    expect(q.totalMinor).toBe(K(28_700));
    expect(q.plan).toEqual([K(10_000), K(10_000), K(8_700)]);
    const code = await fundAndAccept(b, d, orderId);
    const r = await call(C.auto_confirmDelivery, user(d, "SELLER", { orderId, code }));
    expect(r.settlement).toMatchObject({ vehicleMinor: K(24_000), dealerServicesMinor: K(1_500), thirdPartyMinor: K(3_200), serviceCommissionMinor: K(150), netMinor: K(24_000) + K(1_500) - K(720) - K(150) - K(100) });
    const pay = (await db.collection("vehicleServicePayables").where("orderId", "==", orderId).get()).docs.map((x) => x.data());
    expect(pay).toEqual([expect.objectContaining({ provider: "Insurer Ltd", amountMinor: K(3_200), status: "OWED" })]);
  });
  it("19. a dispute suspends release, even with the right code", async () => {
    const d = await dealer("Disp"), b = await buyer("Disp");
    const v = await listCar(d, 24_000);
    const { orderId } = await buy(b, v);
    const code = await fundAndAccept(b, d, orderId);
    expect((await errOf(call(C.auto_dispute, user(b, "BUYER", { orderId, reason: "undisclosed_damage", description: "Gearbox slips", evidence: [`incidents/someoneelse/x.jpg`] }))))?.message).toMatch(/own account/);
    const r = await call(C.auto_dispute, user(b, "BUYER", { orderId, reason: "undisclosed_damage", description: "Gearbox slips in third gear", evidence: [`incidents/${b}/gear.jpg`] }));
    expect(await order(orderId)).toMatchObject({ status: "DISPUTED", disputeOpen: true, escrowStatus: "LOCKED" });
    expect((await errOf(call(C.auto_confirmDelivery, user(d, "SELLER", { orderId, code }))))?.message).toMatch(/dispute/);
    expect(await earnings(d)).toBe(0);
    // Nothing moves on a timer.
    await C.autoTick(Date.now() + 60 * 86_400_000);
    expect(await order(orderId)).toMatchObject({ status: "DISPUTED", escrowStatus: "LOCKED" });
    // Finance decides a partial refund: K4,000 back to the buyer, the rest settles to the dealer.
    expect((await errOf(call(AD.admin_auto_disputeDecide, as("operations", { disputeId: r.disputeId, decision: "PARTIAL", refundMinor: K(4_000), note: "Agreed repair cost" }))))?.code).toBe("permission-denied");
    await call(AD.admin_auto_disputeDecide, as("finance", { disputeId: r.disputeId, decision: "PARTIAL", refundMinor: K(4_000), note: "Agreed repair cost of the gearbox" }));
    const o = await order(orderId);
    expect(o).toMatchObject({ status: "PARTLY_REFUNDED", partialRefundMinor: K(4_000) });
    const expectedNet = K(20_000) - Math.round(K(20_000) * 0.03) - K(100);
    expect(await earnings(d)).toBe(expectedNet);
    expect((await db.doc(`payouts/SELO-REF-VEH-${orderId}-PART`).get()).get("amountNgwee")).toBe(K(4_000));
    const L = await ledger(orderId);
    expect(L.filter((l) => l.type !== "HELD").reduce((s, l) => s + l.amountNgwee, 0)).toBe(K(24_000));
  });
  it("a full refund after a dispute returns every payment and relists the car", async () => {
    const d = await dealer("Refund"), b = await buyer("Refund");
    const v = await listCar(d, 24_000);
    const { orderId } = await buy(b, v);
    for (let i = 0; i < 3; i++) await pay(b, orderId);
    const r = await call(C.auto_dispute, user(b, "BUYER", { orderId, reason: "not_delivered", description: "Dealer never showed the car" }));
    await call(AD.admin_auto_disputeDecide, as("finance", { disputeId: r.disputeId, decision: "REFUND", note: "Dealer could not produce the vehicle" }));
    expect(await order(orderId)).toMatchObject({ status: "REFUNDED", escrowStatus: "REFUNDED", receivedMinor: 0 });
    const payouts = (await db.collection("payouts").where("vehicleOrderId", "==", orderId).get()).docs.map((x) => x.get("amountNgwee"));
    expect(payouts.reduce((s, a) => s + a, 0)).toBe(K(24_000));
    expect(Math.max(...payouts)).toBeLessThanOrEqual(K(10_000)); // refunds also respect the per-transaction cap
    expect((await vehicle(v)).status).toBe("AVAILABLE");
    expect(await earnings(d)).toBe(0);
  });
  it("three wrong codes lock it; operations reset sends the buyer a new code", async () => {
    const d = await dealer("Lock"), b = await buyer("Lock");
    const v = await listCar(d, 24_000);
    const { orderId } = await buy(b, v);
    const code = await fundAndAccept(b, d, orderId);
    const wrong = code === "482915" ? "482916" : "482915";
    for (let i = 0; i < 3; i++) await errOf(call(C.auto_confirmDelivery, user(d, "SELLER", { orderId, code: wrong })));
    expect((await errOf(call(C.auto_confirmDelivery, user(d, "SELLER", { orderId, code }))))?.message).toMatch(/locked/);
    expect((await call(AD.admin_auto_order, as("operations", { id: orderId }))).code).toMatchObject({ locked: true, attempts: 3 });
    await call(AD.admin_auto_codeReset, as("operations", { orderId, note: "Spoke to both, typo" }));
    const fresh = (await call(C.auto_order, user(b, "BUYER", { orderId }))).code;
    expect(fresh).toMatch(/^\d{6}$/);
    await call(C.auto_confirmDelivery, user(d, "SELLER", { orderId, code: fresh }));
    expect((await order(orderId)).status).toBe("COMPLETED");
  });
});

describe("financial stress tests", () => {
  it("K285,000 purchase: 29 installments, exact total, one receipt each", async () => {
    const d = await dealer("Big"), b = await buyer("Big");
    const v = await listCar(d, 285_000);
    const { q, orderId } = await buy(b, v);
    expect(q.payments).toBe(29);
    const code = await fundAndAccept(b, d, orderId);
    const o = await order(orderId);
    expect(o).toMatchObject({ receivedMinor: K(285_000), paymentsConfirmed: 29 });
    expect((await db.collection("receipts").where("refId", "==", orderId).get()).size).toBe(29);
    await call(C.auto_confirmDelivery, user(d, "SELLER", { orderId, code }));
    expect(await earnings(d)).toBe(K(285_000) - K(8_550) - K(100));
  });
  it("concurrent buyers: exactly one reserves the car", async () => {
    const d = await dealer("Race");
    const v = await listCar(d, 50_000);
    const buyers = await Promise.all([1, 2, 3, 4, 5].map((i) => buyer(`Race${i}`)));
    const quotes = await Promise.all(buyers.map((b) => call(C.auto_quote, user(b, "BUYER", { vehicleId: v }))));
    const results = await Promise.allSettled(buyers.map((b, i) => call(C.auto_buy, user(b, "BUYER", { quoteId: quotes[i].quoteId }))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await db.collection("vehicleOrders").where("vehicleId", "==", v).get()).size).toBe(1);
  });
  it("delayed callback after a timeout, plus overpayment: credited once, excess refunded", async () => {
    const d = await dealer("Late"), b = await buyer("LatePay");
    const v = await listCar(d, 24_000);
    const { orderId } = await buy(b, v);
    await pay(b, orderId); await pay(b, orderId);              // K20,000 received
    const slow = await pay(b, orderId, null);                   // K4,000 awaiting approval…
    await db.doc(`vehicleOrders/${orderId}/payments/${slow.ref}`).update({ createdAtMs: Date.now() - 3 * 3_600_000 });
    const tick = await C.autoTick(Date.now());                  // …status check can't confirm → timed out, unblocked
    expect(tick.paymentsTimedOut).toBeGreaterThanOrEqual(1);
    const again = await pay(b, orderId);                        // buyer pays the K4,000 again → funded
    expect(again.amountMinor).toBe(K(4_000));
    expect((await order(orderId)).status).toBe("FUNDED");
    await E.processLipilaEvent(slow.ref, "Successful", "ok", {}); // the delayed approval arrives
    const o = await order(orderId);
    expect(o).toMatchObject({ receivedMinor: K(24_000), refundedMinor: K(4_000) });
    expect((await db.doc(`payouts/SELO-REF-${slow.ref}`).get()).get("amountNgwee")).toBe(K(4_000));
    await E.processLipilaEvent(slow.ref, "Successful", "ok", {}); // and again: nothing more
    expect((await order(orderId)).refundedMinor).toBe(K(4_000));
  });
  it("reservation expiry: unpaid → expired and relisted; part paid → overdue, dealer releases → refunded", async () => {
    const d = await dealer("Expiry"), b1 = await buyer("Exp1"), b2 = await buyer("Exp2");
    const v1 = await listCar(d, 24_000), v2 = await listCar(d, 24_000);
    const o1 = (await buy(b1, v1)).orderId, o2 = (await buy(b2, v2)).orderId;
    await pay(b2, o2);
    expect((await errOf(call(C.auto_releaseReservation, user(d, "SELLER", { orderId: o2 }))))?.message).toMatch(/run out/);
    await C.autoTick(Date.now() + 80 * 3_600_000);
    expect((await order(o1)).status).toBe("EXPIRED");
    expect((await vehicle(v1)).status).toBe("AVAILABLE");
    expect((await order(o2)).status).toBe("PAYMENT_OVERDUE");
    await call(C.auto_releaseReservation, user(d, "SELLER", { orderId: o2 }));
    expect(await order(o2)).toMatchObject({ status: "REFUNDED", receivedMinor: 0 });
    expect((await vehicle(v2)).status).toBe("AVAILABLE");
    expect((await db.collection("payouts").where("vehicleOrderId", "==", o2).get()).docs.reduce((s, x) => s + x.get("amountNgwee"), 0)).toBe(K(10_000));
  });
  it("settlement retries: concurrent code entries settle once", async () => {
    const d = await dealer("Twice"), b = await buyer("Twice");
    const v = await listCar(d, 24_000);
    const { orderId } = await buy(b, v);
    const code = await fundAndAccept(b, d, orderId);
    const rs = await Promise.allSettled([1, 2, 3].map(() => call(C.auto_confirmDelivery, user(d, "SELLER", { orderId, code }))));
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await earnings(d)).toBe(K(24_000) - K(720) - K(100));
    expect((await errOf(call(AD.admin_auto_disputeDecide, as("finance", { disputeId: "none", decision: "RELEASE", note: "should not apply" }))))).not.toBeNull();
  });
  it("a car with an active purchase can't be archived or edited", async () => {
    const d = await dealer("Lockd"), b = await buyer("Lockd");
    const v = await listCar(d, 24_000);
    const { orderId } = await buy(b, v);
    expect((await errOf(call(M.auto_vehicleStatus, user(d, "SELLER", { vehicleId: v, action: "archive" }))))?.message).toMatch(/active purchase/);
    await fundAndAccept(b, d, orderId);
    expect((await errOf(call(M.auto_vehicleSave, user(d, "SELLER", { id: v, priceMinor: K(1_000) }))))?.message).toMatch(/paid order/);
  });
});

describe("25. Super Admin reports reconcile with the underlying transactions", () => {
  it("reconciliation finds no mismatches; the report totals match the orders", async () => {
    const r = await call(AD.admin_auto_reconcile, as("finance"));
    expect(r.checked).toBeGreaterThan(5);
    expect(r.mismatches).toEqual([]);
    const rep = await call(AD.admin_auto_report, as("finance", { countryCode: "ZM", fromMs: Date.now() - 3_600_000, toMs: Date.now() + 1000 }));
    const os = (await db.collection("vehicleOrders").where("countryCode", "==", "ZM").get()).docs.map((d) => d.data()).filter((o) => o.createdAtMs >= Date.now() - 3_600_000);
    expect(rep.totals.total).toBe(os.reduce((s, o) => s + o.totalMinor, 0));
    expect(rep.totals.net).toBe(os.reduce((s, o) => s + (o.settlement?.netMinor ?? 0), 0));
    expect(rep.csv.split("\n").length).toBe(rep.count + 1);
    const ov = await call(AD.admin_auto_overview, as("analyst"));
    expect(ov.money.ZMW.revenue).toBeGreaterThan(0);
    expect((await errOf(call(AD.admin_auto_dealer, as("analyst", { uid: "x" }))))?.code).toBe("permission-denied");
  });
});

describe("Selo AI Studio video ad on a car", () => {
  it("only the dealer can attach it; buyers see it labelled apart from the walkaround video; it can be removed", async () => {
    const d = await dealer(`promo${n++}`);
    const other = await dealer(`promoX${n++}`);
    const id = await listCar(d, 150_000);
    const [video, poster] = await upload(d, 2);
    // Someone else's uploads, or another dealer, are refused.
    expect((await errOf(call(M.auto_vehiclePromo, user(other, "SELLER", { vehicleId: id, videoPath: video, posterPath: poster }))))?.code).toBe("permission-denied");
    const [ov, op] = await upload(other, 2);
    expect((await errOf(call(M.auto_vehiclePromo, user(d, "SELLER", { vehicleId: id, videoPath: ov, posterPath: op }))))?.code).toBe("invalid-argument");
    const r = await call(M.auto_vehiclePromo, user(d, "SELLER", { vehicleId: id, videoPath: video, posterPath: poster, design: JSON.stringify({ text: { layout: "showroom" } }) }));
    expect(r.ok).toBe(true);
    const v = await vehicle(id);
    expect(v.media.promo.videoPath).toMatch(new RegExp(`^listing-media/vehicles/${id}/promo-\\d+\\.mp4$`));
    expect(v.media.videoPath ?? null).toBeNull();   // the seller's own walkaround slot is untouched
    const b = await buyer(`promoB${n++}`);
    const view = await call(M.auto_vehicle, user(b, "BUYER", { id }));
    expect(view.media.promo.url).toContain(encodeURIComponent(v.media.promo.videoPath));
    expect(view.media.promo.label).toMatch(/video ad/i);
    expect(view.media.video).toBeNull();
    await call(M.auto_vehiclePromo, user(d, "SELLER", { vehicleId: id, remove: true }));
    expect((await call(M.auto_vehicle, user(b, "BUYER", { id }))).media.promo).toBeNull();
  });
});
