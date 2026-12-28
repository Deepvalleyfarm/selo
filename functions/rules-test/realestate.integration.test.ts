/**
 * Real Estate Seller enhancement on the emulators: the full lifecycle through the real callables, Cloud Storage copies,
 * the payment callback router (processLipilaEvent → onChargePayment / onPropertyPayment), the escrow ledger, Selo Ledger
 * credits, platform revenue, refunds (payouts), rentals, disputes with maker-checker decisions, the scheduler and the
 * versioned configuration. Only the mobile-money provider's HTTP endpoint is stubbed (it answers "Pending");
 * success/failure arrives as the provider's callback would.
 */
process.env.DELIVERY_CODE_SECRET = process.env.DELIVERY_CODE_SECRET || "test-delivery-code-secret-0123456789";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
process.env.SELO_SMS_SINK = "1";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let S: typeof import("../src/realestate/seller");
let L: typeof import("../src/realestate/listings");
let D: typeof import("../src/realestate/deals");
let AD: typeof import("../src/realestate/admin");
let M: typeof import("../src/realestate/map");
let E: typeof import("../src/escrow");
const T = Date.now().toString(36);
const K = (n: number) => n * 100;
const DAY = 86_400_000;
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code as string, message: String(e.message) }; } };
const admin = (role: string, who = role, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${who}-${T}`, token: { admin: role, email: `${who}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const user = (uid: string, role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid, token: { role } }, rawRequest: { ip: "10.0.0.2", headers: {} } });
let n = 0;
const msisdn = () => `+26097${String((Date.now() + n++ * 7919) % 1e7).padStart(7, "0")}`;

async function upload(uid: string, count: number) {
  const { getStorage } = await import("firebase-admin/storage");
  const paths: string[] = [];
  for (let i = 0; i < count; i++) {
    const p = `listing-uploads/${uid}/re${T}/${i}-${n++}.jpg`;
    await getStorage().bucket().file(p).save(Buffer.from(`jpeg-${uid}-${i}-${Math.random()}`), { contentType: "image/jpeg" });
    paths.push(p);
  }
  return paths;
}
const txn = async (id: string) => (await db.doc(`propertyTxns/${id}`).get()).data()!;
const listing = async (id: string) => (await db.doc(`properties/${id}`).get()).data()!;
const ledger = async (id: string) => (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.data()).filter((e) => e.kind === "property");
const balance = (es: any[]) => es.filter((e) => e.type === "HELD").reduce((s, e) => s + e.amountNgwee, 0) - es.filter((e) => e.type !== "HELD").reduce((s, e) => s + e.amountNgwee, 0);
const earnings = async (uid: string) => Number((await db.doc(`sellerStats/${uid}`).get()).get("earningsNgwee") ?? 0);

async function seller(name: string, approve = true) {
  const uid = `res_${name}_${T}`;
  await db.doc(`users/${uid}`).set({ fullName: `${name} Phiri`, msisdn: msisdn(), role: "SELLER", accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW", sellerType: "GENERAL" });
  await call(S.re_sellerSave, user(uid, "SELLER", { kinds: ["OWNER"], legalName: `${name} Phiri`, idNumber: `${n++}12345/10/1`, address: "Plot 5, Kabulonga", town: "Lusaka",
    payoutMsisdn: "0971234567", docs: { id: `kyc/${uid}/nrc.jpg` } }));
  await call(S.re_sellerSubmit, user(uid, "SELLER"));
  if (approve) await call(AD.admin_re_sellerDecide, admin("compliance", "compliance", { uid, action: "approve", docStatus: { id: "VERIFIED" } }));
  return uid;
}
async function buyer(name: string) {
  const uid = `reb_${name}_${T}`;
  await db.doc(`users/${uid}`).set({ fullName: `${name} Mwale`, msisdn: msisdn(), role: "BUYER", accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW" });
  return uid;
}
/** Creates a listing, pays its fee through the callback and has a moderator approve it. */
async function publish(sellerUid: string, o: { acceptOffers?: boolean; purpose?: "SALE" | "RENT"; priceMinor?: number; rent?: Record<string, unknown>; category?: string; specs?: Record<string, unknown> } = {}) {
  const photos = (await upload(sellerUid, 3)).map((path) => ({ path }));
  const purpose = o.purpose ?? "SALE";
  const r = await call(L.re_listingSave, user(sellerUid, "SELLER", { purpose, category: o.category ?? "RESIDENTIAL", title: `Family home ${n++} in Kabulonga`,
    description: "A bright three bedroom family home with a garden, borehole and solar backup, close to schools and shops.",
    specs: o.specs ?? { bedrooms: 3, bathrooms: 2, floorArea: { value: 240, unit: "m2" } }, facilities: ["Borehole", "Garden"], priceMinor: o.priceMinor ?? K(300_000),
    town: "Lusaka", suburb: "Kabulonga", province: "Lusaka", exactAddress: "Plot 99, Kabulonga Rd", gps: { lat: -15.41, lng: 28.33 }, approximate: true, interest: "OWNER", photos, ...("acceptOffers" in o ? {} : { acceptOffers: true }),
    rent: o.rent ?? (purpose === "RENT" ? { period: "MONTH", depositMinor: K(16_000), advanceMonths: 0, minMonths: 6 } : undefined) }));
  await call(L.re_listingSubmit, user(sellerUid, "SELLER", { id: r.id }));
  const ch = await call(S.re_chargePay, user(sellerUid, "SELLER", { listingId: r.id, msisdn: "0971234567" }));
  await E.processLipilaEvent(ch.ref, "Successful", "ok", {});
  await call(AD.admin_re_moderate, admin("moderator", "moderator", { id: r.id, action: "approve" }));
  return r.id as string;
}
/** Starts a payment through the real callable and delivers the provider's callback. */
async function pay(buyerUid: string, txnId: string, outcome: "Successful" | "Failed" | null = "Successful", extra: Record<string, unknown> = {}) {
  const p = await call(D.re_pay, user(buyerUid, "BUYER", { txnId, msisdn: "0977000111", ...extra }));
  if (outcome) await E.processLipilaEvent(p.ref, outcome, outcome === "Failed" ? "Insufficient funds" : "ok", {});
  return p as { ref: string; amountMinor: number };
}
async function payAll(buyerUid: string, txnId: string) {
  for (let i = 0; i < 30 && !["FULLY_PAID"].includes((await txn(txnId)).status); i++) await pay(buyerUid, txnId);
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  S = await import("../src/realestate/seller");
  L = await import("../src/realestate/listings");
  D = await import("../src/realestate/deals");
  AD = await import("../src/realestate/admin");
  M = await import("../src/realestate/map");
  E = await import("../src/escrow");
  const LP = await import("../src/lipila");
  LP._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-RE" }), { status: 200 })) as unknown as typeof fetch, async () => undefined);
  await db.doc("reConfig/main").delete();
  (await import("../src/realestate/store")).clearReCache();
});

describe("configuration: versioned, maker-checker, typed confirmations, escrow before payments", () => {
  it("ships off; an escrow/payments draft needs a different super admin; TURN ON, ESCROW CONFIRMED and ENABLE PAYMENTS are required", async () => {
    const cfg = (await call(AD.admin_re_config, admin("finance"))).config;
    expect(cfg.countries.ZM).toMatchObject({ enabled: false, paymentsEnabled: false });
    expect(cfg.countries.ZM.escrow.confirmed).toBe(false);
    expect(cfg.countries.ZM.maxTxnMinor).toBe(K(10_000)); // one mobile money payment, by default
    // The larger limit keeps the instalment tests below short; "the default K10,000 limit" test puts it back.
    const ZM = { ...cfg.countries.ZM, maxTxnMinor: K(100_000), enabled: true, paymentsEnabled: true, escrow: { ...cfg.countries.ZM.escrow, confirmed: false, partnerName: "Test Escrow Bank", arrangementRef: "TEST-ARR-1" } };
    expect((await errOf(call(AD.admin_re_configDraft, admin("finance", "fin1", { config: { ...cfg, countries: { ZM } } }))))?.message).toMatch(/escrow arrangement/);
    expect((await errOf(call(AD.admin_re_configDraft, admin("moderator", "mod1", { config: cfg }))))?.code).toBe("permission-denied");
    const ok = { ...ZM, escrow: { ...ZM.escrow, confirmed: true } };
    const d = await call(AD.admin_re_configDraft, admin("super_admin", "sa1", { config: { ...cfg, countries: { ZM: ok } }, note: "launch" }));
    expect(d.changes.join(" ")).toMatch(/countries\.ZM\.enabled: false → true/);
    expect((await errOf(call(AD.admin_re_configApprove, admin("super_admin", "sa1", { id: d.id, confirm: "TURN ON, ESCROW CONFIRMED, ENABLE PAYMENTS" }))))?.code).toBe("permission-denied");
    expect((await errOf(call(AD.admin_re_configApprove, admin("super_admin", "sa2", { id: d.id, confirm: "TURN ON" }))))?.message).toMatch(/ESCROW CONFIRMED/);
    expect((await errOf(call(AD.admin_re_configApprove, admin("super_admin", "sa2", { id: d.id, confirm: "TURN ON, ESCROW CONFIRMED" }))))?.message).toMatch(/ENABLE PAYMENTS/);
    const r = await call(AD.admin_re_configApprove, admin("super_admin", "sa2", { id: d.id, confirm: "TURN ON, ESCROW CONFIRMED, ENABLE PAYMENTS" }));
    expect(r.version).toBeGreaterThan(0);
    const after = (await call(AD.admin_re_config, admin("finance"))).config.countries.ZM;
    expect(after.escrow).toMatchObject({ confirmed: true, confirmedBy: `sa2-${T}`, partnerName: "Test Escrow Bank" });
    expect((await db.collection("auditLogs").where("action", "==", "re_config_approved").limit(1).get()).size).toBe(1);
  });
  it("one Super Admin can activate Real Estate for the app and approve feature changes alone; money stays two-person", async () => {
    const home = async () => (await call(L.re_home, user(`re_viewer_${T}`, "BUYER", { countryCode: "ZM" }))).enabled;
    expect(await home()).toBe(true);
    // only a Super Admin can use the switch; closing hides Real Estate in the app and switches payments off
    expect((await errOf(call(AD.admin_re_activate, admin("operations", "ops1", { countryCode: "ZM", enabled: false }))))?.code).toBe("permission-denied");
    expect((await errOf(call(AD.admin_re_activate, admin("finance", "fin1", { countryCode: "ZM", enabled: false }))))?.code).toBe("permission-denied");
    await call(AD.admin_re_activate, admin("super_admin", "sa1", { countryCode: "ZM", enabled: false }));
    expect(await home()).toBe(false);
    let zm = (await call(AD.admin_re_config, admin("finance"))).config.countries.ZM;
    expect(zm).toMatchObject({ enabled: false, paymentsEnabled: false });
    // opening needs the typed TURN ON, from one Super Admin, and leaves payments off
    expect((await errOf(call(AD.admin_re_activate, admin("super_admin", "sa1", { countryCode: "ZM", enabled: true }))))?.message).toMatch(/TURN ON/);
    const r = await call(AD.admin_re_activate, admin("super_admin", "sa1", { countryCode: "ZM", enabled: true, confirm: "turn on" }));
    expect(r.enabled).toBe(true);
    expect(await home()).toBe(true);
    zm = (await call(AD.admin_re_config, admin("finance"))).config.countries.ZM;
    expect(zm).toMatchObject({ enabled: true, paymentsEnabled: false });
    expect((await db.collection("auditLogs").where("action", "==", "re_activated").get()).size).toBeGreaterThanOrEqual(1);
    // a feature change (fees) drafted and approved by the same Super Admin
    let cfg = (await call(AD.admin_re_config, admin("finance"))).config;
    const fee = await call(AD.admin_re_configDraft, admin("super_admin", "sa1", { config: { ...cfg, countries: { ...cfg.countries, ZM: { ...cfg.countries.ZM, featured: { ...cfg.countries.ZM.featured, days: cfg.countries.ZM.featured.days + 1 } } } }, note: "longer featured" }));
    await call(AD.admin_re_configApprove, admin("super_admin", "sa1", { id: fee.id }));
    // switching property payments back on is money: the drafter can't approve it, a different Super Admin can
    cfg = (await call(AD.admin_re_config, admin("finance"))).config;
    const pay = await call(AD.admin_re_configDraft, admin("super_admin", "sa1", { config: { ...cfg, countries: { ...cfg.countries, ZM: { ...cfg.countries.ZM, paymentsEnabled: true } } }, note: "payments back on" }));
    expect((await errOf(call(AD.admin_re_configApprove, admin("super_admin", "sa1", { id: pay.id, confirm: "ENABLE PAYMENTS" }))))?.message).toMatch(/different Super Admin/);
    await call(AD.admin_re_configApprove, admin("super_admin", "sa2", { id: pay.id, confirm: "ENABLE PAYMENTS" }));
    expect((await call(AD.admin_re_config, admin("finance"))).config.countries.ZM).toMatchObject({ enabled: true, paymentsEnabled: true });
  });
});

const X: Record<string, any> = {};

describe("seller on the same account (Phase 1)", () => {
  it("adds Real Estate to an existing seller without touching their other seller type; buyers can't", async () => {
    const uid = `res_same_${T}`;
    await db.doc(`users/${uid}`).set({ fullName: "Mutale Banda", msisdn: msisdn(), role: "SELLER", accountStatus: "ACTIVE", countryCode: "ZM", sellerType: "CAR_DEALER" });
    expect((await errOf(call(S.re_sellerSave, user(uid, "BUYER", { kinds: ["OWNER"] }))))?.code).toBe("permission-denied");
    await call(S.re_sellerSave, user(uid, "SELLER", { kinds: ["OWNER", "AGENT"], legalName: "Mutale Banda" }));
    const u = (await db.doc(`users/${uid}`).get()).data()!;
    expect(u).toMatchObject({ sellerType: "CAR_DEALER", realEstateSeller: true, sellerCategories: ["REAL_ESTATE"] });
    expect((await errOf(call(S.re_sellerSubmit, user(uid, "SELLER"))))?.message).toMatch(/Still needed: .*ID or passport number.*National ID or passport/);
  });
  it("compliance approves only after the mandatory documents are marked verified; a moderator can't decide", async () => {
    const uid = await seller("Pending", false);
    expect((await db.doc(`propertySellers/${uid}`).get()).get("status")).toBe("PENDING");
    expect((await errOf(call(AD.admin_re_sellerDecide, admin("moderator", "moderator", { uid, action: "approve" }))))?.code).toBe("permission-denied");
    expect((await errOf(call(AD.admin_re_sellerDecide, admin("compliance", "compliance", { uid, action: "approve" }))))?.message).toMatch(/verified first: id/);
    await call(AD.admin_re_sellerDecide, admin("compliance", "compliance", { uid, action: "approve", docStatus: { id: "VERIFIED" } }));
    expect((await db.doc(`propertySellers/${uid}`).get()).get("status")).toBe("APPROVED");
    X.seller = uid;
  });
  it("ID numbers stay private and duplicate IDs are flagged for compliance", async () => {
    const pub = (await db.doc(`propertySellers/${X.seller}`).get()).data()!;
    expect(pub.idNumber).toBeUndefined();
    expect(pub.idHash).toBeTruthy();
    const view = await call(AD.admin_re_seller, admin("support", "support", { uid: X.seller }));
    expect(view.private).toBeNull();
  });
});

describe("listing, fee and moderation (Phase 2)", () => {
  it("six photos are refused; five are copied to public media", async () => {
    const six = (await upload(X.seller, 6)).map((path) => ({ path }));
    expect((await errOf(call(L.re_listingSave, user(X.seller, "SELLER", { purpose: "SALE", category: "LAND", photos: six }))))?.message).toMatch(/Up to 5/);
    const five = (await upload(X.seller, 5)).map((path) => ({ path }));
    const r = await call(L.re_listingSave, user(X.seller, "SELLER", { purpose: "SALE", category: "LAND", photos: five, title: "One acre plot in Chongwe",
      specs: { landArea: { value: 1, unit: "acre" }, landUse: "Residential", tenure: "Title deed (freehold)" }, priceMinor: K(150_000), town: "Lusaka" }));
    const l = await listing(r.id);
    expect(l.media.photos).toHaveLength(5);
    expect(l.media.photos[0].path).toMatch(new RegExp(`^listing-media/properties/${r.id}/`));
    expect(l.status).toBe("DRAFT");
    expect((await errOf(call(L.re_listingSubmit, user(X.seller, "SELLER", { id: r.id }))))?.message).toMatch(/description|interest/);
  });
  it("listing fee K350 is paid with one reference; a repeated callback does nothing; moderation publishes it", async () => {
    const fees = await call(S.re_fees, user(X.seller, "SELLER", { purpose: "SALE", category: "RESIDENTIAL", featured: true }));
    expect(fees.lines.map((l: any) => l.amountMinor)).toEqual([K(350), K(200)]);
    const photos = (await upload(X.seller, 3)).map((path) => ({ path }));
    const r = await call(L.re_listingSave, user(X.seller, "SELLER", { purpose: "SALE", category: "RESIDENTIAL", title: "Three bedroom house in Kabulonga",
      description: "A bright three bedroom family home with a garden, borehole and solar backup, close to schools and shops.",
      specs: { bedrooms: 3, bathrooms: 2 }, priceMinor: K(300_000), town: "Lusaka", suburb: "Kabulonga", exactAddress: "Plot 99, Kabulonga Rd", gps: { lat: -15.41, lng: 28.33 }, interest: "OWNER", photos, acceptOffers: true }));
    await call(L.re_listingSubmit, user(X.seller, "SELLER", { id: r.id }));
    expect((await listing(r.id)).status).toBe("PENDING_PAYMENT");
    const ch = await call(S.re_chargePay, user(X.seller, "SELLER", { listingId: r.id, msisdn: "0971234567" }));
    expect(ch).toMatchObject({ status: "PENDING", totalMinor: K(350) });
    expect(ch.ref).toMatch(/^SELO-PRF-PC[A-Z0-9]{12}-1$/);
    const again = await call(S.re_chargePay, user(X.seller, "SELLER", { listingId: r.id, msisdn: "0971234567" }));
    expect(again).toMatchObject({ status: "PENDING", ref: ch.ref });
    await E.processLipilaEvent(ch.ref, "Successful", "ok", {});
    await E.processLipilaEvent(ch.ref, "Successful", "ok", {});
    expect((await listing(r.id)).status).toBe("PENDING_REVIEW");
    const rev = await db.collection("platformRevenue").where("chargeId", "==", ch.chargeId).get();
    expect(rev.docs.map((d) => [d.get("source"), d.get("amountNgwee")])).toEqual([["property_listing_fee", K(350)]]);
    expect((await errOf(call(AD.admin_re_moderate, admin("finance", "finance", { id: r.id, action: "approve" }))))?.code).toBe("permission-denied");
    await call(AD.admin_re_moderate, admin("moderator", "moderator", { id: r.id, action: "approve" }));
    const l = await listing(r.id);
    expect(l.status).toBe("ACTIVE");
    expect(l.expiresAtMs - Date.now()).toBeGreaterThan(89 * DAY);
    X.listing = r.id;
  });
  it("buyers see the swipe feed with actions; the exact address and documents stay private", async () => {
    const feed = await call(L.re_feed, user(`anon_${T}`, "BUYER", { countryCode: "ZM", purpose: "SALE" }));
    const item = feed.items.find((i: any) => i.id === X.listing);
    expect(item).toBeTruthy();
    expect(item.cta).toEqual(["OFFER", "VIEWING", "BUY_NOW"]);
    expect(item.gps).toEqual({ lat: -15.41, lng: 28.33 });
    const det = await call(L.re_listing, user(`anon_${T}`, "BUYER", { id: X.listing }));
    expect(det.exactAddress).toBeNull();
    expect(det.documents.label).toBe("Not reviewed");
    expect(det.seller.badges.label).toBe("Real Estate Seller");
    expect(JSON.stringify(det)).not.toMatch(/kyc\//);
    const mw = await call(L.re_feed, user(`anon_${T}`, "BUYER", { countryCode: "MW" }));
    expect(mw).toMatchObject({ enabled: false, items: [] });
  });
  it("plain-language search and a confirmed viewing that reveals the address", async () => {
    const s = await call(L.re_search, user(`anon_${T}`, "BUYER", { countryCode: "ZM", text: "3 bed house for sale under K400k" }));
    expect(s.listings.map((x: any) => x.id)).toContain(X.listing);
    X.buyer = await buyer("Viewer");
    const v = await call(L.re_viewingRequest, user(X.buyer, "BUYER", { listingId: X.listing, slots: [Date.now() + 2 * DAY] }));
    await call(L.re_viewingRespond, user(X.seller, "SELLER", { id: v.id, action: "confirm" }));
    const det = await call(L.re_listing, user(X.buyer, "BUYER", { id: X.listing }));
    expect(det.exactAddress).toBe("Plot 99, Kabulonga Rd");
  });
  it("messages warn about off-platform payment", async () => {
    const m = await call(L.re_message, user(X.buyer, "BUYER", { listingId: X.listing, text: "Hi, can I pay direct to your bank details?" }));
    const t = await call(L.re_thread, user(X.seller, "SELLER", { threadId: m.threadId }));
    expect(t.messages[0].warning).toMatch(/Never pay outside SeloNaChipa/);
  });
});

describe("map pin: exact location, distance and directions for verified sellers only", () => {
  const exact = { lat: -15.41234, lng: 28.34567 };
  const here = { lat: -15.3875, lng: 28.3228 };
  it("an unverified seller's pin is saved privately and shown as the area; the Verified tick shows it exactly and the lapse hides it", async () => {
    const uid = await seller("Pinner");
    const id = await publish(uid);
    const r = await call(L.re_listingSave, user(uid, "SELLER", { id, gps: exact, approximate: false }));
    expect(r).toMatchObject({ pinned: false, canPin: false });
    expect(r.pinNote).toMatch(/Verified tick/);
    expect((await listing(id)).gpsPublic).toEqual({ lat: -15.41, lng: 28.35 });
    const before = await call(L.re_listing, user(`anon_${T}`, "BUYER", { id, from: here }));
    expect(before).toMatchObject({ pinned: false, gps: { lat: -15.41, lng: 28.35 }, distanceKm: null, distanceText: null, exactGps: null });
    expect(before.mapNote).toMatch(/approximate area/);
    expect((await errOf(call(L.re_listingSave, user(uid, "SELLER", { id, gps: { lat: 200, lng: 0 } }))))?.message).toMatch(/Drop the pin/);
    expect((await errOf(call(M.re_directions, user(`anon_${T}`, "BUYER", { listingId: id, from: here }))))?.code).toBe("failed-precondition");

    // The Verified tick is paid: the exact pin shows, with the distance from the buyer.
    const ch = await call(S.re_chargePay, user(uid, "SELLER", { verified: true, msisdn: "0971234567" }));
    await E.processLipilaEvent(ch.ref, "Successful", "ok", {});
    const l = await listing(id);
    expect(l).toMatchObject({ pinned: true, sellerVerified: true, gpsPublic: exact });
    const det = await call(L.re_listing, user(`anon_${T}`, "BUYER", { id, from: here }));
    expect(det).toMatchObject({ pinned: true, gps: exact, mapNote: null });
    expect(det.distanceKm).toBeGreaterThan(3);
    expect(det.distanceKm).toBeLessThan(4.5);
    expect(det.distanceText).toMatch(/^This property is \d\.\d km from your current location$/);
    expect(det.exactAddress).toBeNull(); // the street address still waits for a confirmed viewing
    const owner = await call(L.re_listing, user(uid, "SELLER", { id }));
    expect(owner.canPin).toBe(true);

    // Filters: property type, location and price with "pinned only", nearest first.
    const s = await call(L.re_search, user(`anon_${T}`, "BUYER", { countryCode: "ZM", from: here, sort: "nearest",
      filters: { pinnedOnly: true, category: "RESIDENTIAL", town: "Lusaka", priceMin: K(100_000), priceMax: K(400_000) } }));
    expect(s.listings.map((x: any) => x.id)).toContain(id);
    expect(s.listings.every((x: any) => x.pinned)).toBe(true);
    const ds = s.listings.map((x: any) => x.distanceKm);
    expect(ds).toEqual([...ds].sort((a, b) => a - b));
    for (const f of [{ category: "LAND" }, { priceMax: K(100_000) }, { town: "Ndola" }]) {
      const miss = await call(L.re_search, user(`anon_${T}`, "BUYER", { countryCode: "ZM", filters: { pinnedOnly: true, ...f } }));
      expect(miss.listings.map((x: any) => x.id)).not.toContain(id);
    }
    const other = await publish(await seller("Unpinned"));
    const all = await call(L.re_search, user(`anon_${T}`, "BUYER", { countryCode: "ZM", from: here, filters: { pinnedOnly: true } }));
    expect(all.listings.map((x: any) => x.id)).not.toContain(other);

    // Directions: signed-in buyers only; with no maps key and no learned streets here it says so plainly.
    expect((await errOf(call(M.re_directions, { data: { listingId: id, from: here }, rawRequest: { ip: "10.0.0.3", headers: {} } })))?.code).toBe("unauthenticated");
    expect((await errOf(call(M.re_directions, user(`anon_${T}`, "BUYER", { listingId: id }))))?.message).toMatch(/Turn on location/);
    const dir = await call(M.re_directions, user(`anon_${T}`, "BUYER", { listingId: id, from: here })).catch((e: any) => ({ err: e.code }));
    if ("err" in dir) expect(dir.err).toBe("unavailable"); else expect(dir).toMatchObject({ destination: exact, routeKey: `property:${id}` });

    // Suspension removes the pin; reinstatement brings it back.
    await call(AD.admin_re_sellerDecide, admin("compliance", "compliance", { uid, action: "suspend", note: "check" }));
    expect((await listing(id)).pinned).toBe(false);
    await call(AD.admin_re_sellerDecide, admin("compliance", "compliance", { uid, action: "reinstate" }));
    expect((await listing(id)).pinned).toBe(true);

    // The tick lapses after its grace period: back to the area, no distance.
    await db.doc(`propertySellers/${uid}`).update({ "subscription.paidUntilMs": Date.now() - 400 * DAY });
    await D.reTick();
    expect(await listing(id)).toMatchObject({ pinned: false, sellerVerified: false, gpsPublic: { lat: -15.41, lng: 28.35 } });
    const after = await call(L.re_listing, user(`anon_${T}`, "BUYER", { id, from: here }));
    expect(after).toMatchObject({ pinned: false, distanceKm: null });
  });
});

describe("Selo AI Studio video ad on a property", () => {
  it("only the owner adds it; it is copied apart from the photos, labelled for buyers and removable; a new price shows the old one", async () => {
    const owner = await seller("Studio");
    const id = await publish(owner, { priceMinor: K(320_000) });
    const [video, poster] = await upload(owner, 2);
    const other = await seller("Intruder");
    const [ov, op] = await upload(other, 2);
    expect((await errOf(call(L.re_listingPromo, user(other, "SELLER", { listingId: id, videoPath: ov, posterPath: op }))))?.code).toBe("permission-denied");
    expect((await errOf(call(L.re_listingPromo, user(owner, "SELLER", { listingId: id, videoPath: ov, posterPath: op }))))?.code).toBe("invalid-argument");
    const r = await call(L.re_listingPromo, user(owner, "SELLER", { listingId: id, videoPath: video, posterPath: poster, design: JSON.stringify({ text: { layout: "gallery" } }) }));
    expect(r.ok).toBe(true);
    const l = await listing(id);
    expect(l.media.promo.videoPath).toMatch(new RegExp(`^listing-media/properties/${id}/promo-\\d+\\.mp4$`));
    expect(l.media.photos).toHaveLength(3);
    expect(l.adDesign).toContain("gallery");
    const { getStorage } = await import("firebase-admin/storage");
    expect((await getStorage().bucket().file(l.media.promo.videoPath).exists())[0]).toBe(true);
    const det = await call(L.re_listing, user(`anon_${T}`, "BUYER", { id }));
    expect(det.media.promo.label).toMatch(/Selo AI Studio/);
    expect(det.media.photos).toHaveLength(3);
    expect(det.rawSpecs).toBeUndefined();
    await call(L.re_listingSave, user(owner, "SELLER", { id, priceMinor: K(300_000) }));
    await call(L.re_listingSave, user(owner, "SELLER", { id, priceMinor: K(290_000) }));
    const mine = await call(L.re_listing, user(owner, "SELLER", { id }));
    expect(mine.previousPriceMinor).toBe(K(300_000));
    expect(mine.rawSpecs.bedrooms).toBe(3);
    await call(L.re_listingPromo, user(owner, "SELLER", { listingId: id, remove: true }));
    expect((await call(L.re_listing, user(`anon_${T}`, "BUYER", { id }))).media.promo).toBeNull();
  });
});

describe("offers, transaction, instalments and escrow (Phases 3–4)", () => {
  it("offers are off unless the seller switches them on when posting", async () => {
    const fixed = await publish(X.seller, { acceptOffers: undefined, priceMinor: K(310_000) });
    expect((await listing(fixed)).acceptOffers).toBe(false);
    expect((await errOf(call(D.re_offer, user(X.buyer, "BUYER", { listingId: fixed, amountMinor: K(290_000) }))))?.message).toMatch(/isn't open to offers/);
  });
  it("offers: too low is refused; counter; accepting creates one transaction and closes other offers", async () => {
    expect((await errOf(call(D.re_offer, user(X.buyer, "BUYER", { listingId: X.listing, amountMinor: K(100_000) }))))?.message).toMatch(/40%/);
    const other = await buyer("Other");
    const o2 = await call(D.re_offer, user(other, "BUYER", { listingId: X.listing, amountMinor: K(260_000), plan: "FULL" }));
    const o = await call(D.re_offer, user(X.buyer, "BUYER", { listingId: X.listing, amountMinor: K(270_000), plan: "FOUR", validityHours: 48, conditions: "Subject to title search" }));
    expect((await errOf(call(D.re_offerRespond, user(X.buyer, "BUYER", { id: o.id, action: "accept" }))))?.message).toMatch(/Wait for the other side/);
    await call(D.re_offerRespond, user(X.seller, "SELLER", { id: o.id, action: "counter", amountMinor: K(285_000) }));
    const view = await call(D.re_offerGet, user(X.buyer, "BUYER", { id: o.id }));
    expect(view.offer).toMatchObject({ amountMinor: K(285_000), by: "SELLER", myTurn: true, round: 2 });
    expect(view.offer.history.map((h: any) => h.action)).toEqual(["OFFER", "COUNTER"]);
    const r = await call(D.re_offerRespond, user(X.buyer, "BUYER", { id: o.id, action: "accept" }));
    X.txn = r.txnId;
    const t = await txn(X.txn);
    expect(t).toMatchObject({ status: "AGREED", priceMinor: K(285_000), kind: "SALE", commission: { pct: 2, growthPartnerPct: 25, buyerReferrerPct: 15 } });
    expect(t.plan.map((p: any) => p.amountMinor)).toEqual([K(57_000), K(85_500), K(85_500), K(57_000)]);
    expect((await listing(X.listing)).status).toBe("UNDER_OFFER");
    expect((await db.doc(`propertyOffers/${o2.id}`).get()).get("status")).toBe("SUPERSEDED");
    expect((await errOf(call(D.re_offer, user(other, "BUYER", { listingId: X.listing, amountMinor: K(290_000) }))))?.message).toMatch(/already has an accepted offer/);
    expect((await db.doc(`propertyTxns/${X.txn}/agreements/v1`).get()).get("lines").join(" ")).toMatch(/held with Test Escrow Bank/);
  });
  it("no payment before the buyer agrees to the terms; failed and pending payments never count; one at a time", async () => {
    expect((await errOf(call(D.re_pay, user(X.buyer, "BUYER", { txnId: X.txn, msisdn: "0977000111" }))))?.message).toMatch(/agree to the terms/);
    await call(D.re_agree, user(X.buyer, "BUYER", { txnId: X.txn, accept: true }));
    await pay(X.buyer, X.txn, "Failed");
    expect((await txn(X.txn)).receivedMinor).toBe(0);
    const p = await pay(X.buyer, X.txn, null);
    expect(p.amountMinor).toBe(K(57_000));
    expect((await errOf(call(D.re_pay, user(X.buyer, "BUYER", { txnId: X.txn, msisdn: "0977000111" }))))?.message).toMatch(/Approve the payment/);
    await E.processLipilaEvent(p.ref, "Successful", "ok", {});
    await E.processLipilaEvent(p.ref, "Successful", "ok", {});
    const t = await txn(X.txn);
    expect(t).toMatchObject({ status: "RESERVED", receivedMinor: K(57_000) });
    expect(t.reservation.untilMs).toBeGreaterThan(Date.now());
    expect((await listing(X.listing)).status).toBe("RESERVED");
    expect((await ledger(X.txn)).filter((e) => e.type === "HELD")).toHaveLength(1);
    const view = await call(D.re_txn, user(X.buyer, "BUYER", { txnId: X.txn }));
    expect(view.schedule.schedule.map((x: any) => x.status)).toEqual(["CONFIRMED", "DUE", "UPCOMING", "UPCOMING"].map((s, i) => (i === 1 ? view.schedule.schedule[1].status : s)));
    expect(view.held.with).toMatch(/Test Escrow Bank/);
  });
  it("partial payment toward an instalment; fully paid locks; release needs completion, confirmation and two different finance approvals", async () => {
    await pay(X.buyer, X.txn, "Successful", { amountMinor: K(20_000) });
    expect((await txn(X.txn))).toMatchObject({ status: "PART_PAID", receivedMinor: K(77_000) });
    await payAll(X.buyer, X.txn);
    const t = await txn(X.txn);
    expect(t).toMatchObject({ status: "FULLY_PAID", receivedMinor: K(285_000) });
    expect((await errOf(call(D.re_confirmComplete, user(X.buyer, "BUYER", { txnId: X.txn, confirm: true }))))?.message).toMatch(/hasn't marked/);
    expect((await errOf(call(D.re_sellerComplete, user(X.seller, "SELLER", { txnId: X.txn, items: ["x"] }))))?.message).toMatch(/Tick what you've done/);
    await call(D.re_sellerComplete, user(X.seller, "SELLER", { txnId: X.txn, items: D.SALE_CHECKLIST }));
    await call(D.re_confirmComplete, user(X.buyer, "BUYER", { txnId: X.txn, confirm: true, checks: D.BUYER_CHECKLIST }));
    expect((await txn(X.txn)).status).toBe("RELEASE_ELIGIBLE");
    expect((await errOf(call(AD.admin_re_decide, admin("moderator", "mod", { txnId: X.txn, outcome: "RELEASE", note: "Completion confirmed by buyer" }))))?.code).toBe("permission-denied");
    await call(AD.admin_re_decide, admin("finance", "finA", { txnId: X.txn, outcome: "RELEASE", note: "Completion confirmed by buyer" }));
    expect((await txn(X.txn)).status).toBe("RELEASE_ELIGIBLE");
    expect((await errOf(call(AD.admin_re_decideConfirm, admin("finance", "finA", { txnId: X.txn, confirm: "RELEASE" }))))?.code).toBe("permission-denied");
    const before = await earnings(X.seller);
    await call(AD.admin_re_decideConfirm, admin("finance", "finB", { txnId: X.txn, confirm: "RELEASE" }));
    const s = await txn(X.txn);
    expect(s.status).toBe("SETTLED");
    expect(s.settlement).toMatchObject({ commissionMinor: K(5_700), sellerNetMinor: K(279_300) });
    expect((await earnings(X.seller)) - before).toBe(K(279_300));
    expect(balance(await ledger(X.txn))).toBe(0);
    const rev = (await db.doc(`platformRevenue/rev_release_property_${X.txn}`).get()).data()!;
    expect(rev).toMatchObject({ source: "property_sales", amountNgwee: K(5_700), partnerSharePct: 25, buyerReferrerPct: 15, kind: "property" });
    expect((await db.doc(`growthCalcs/property_${X.txn}`).get()).exists).toBe(true);
    expect((await listing(X.listing)).status).toBe("SOLD");
    expect((await errOf(D.settleTxn(X.txn, "x"))).code).toBe("already-exists");
    await call(D.re_review, user(X.buyer, "BUYER", { txnId: X.txn, stars: 5, text: "Smooth" }));
    expect((await db.doc(`propertySellers/${X.seller}`).get()).get("rating")).toMatchObject({ sum: 5, count: 1 });
  });
  it("reconciliation finds the settled sale balanced", async () => {
    const r = await call(AD.admin_re_reconcile, admin("finance"));
    expect(r.issues.filter((i: any) => i.id === X.txn)).toEqual([]);
  });
});

describe("release code: seller asks, buyer's code releases (no finance approvals)", () => {
  it("the buyer gets a code when the seller marks the sale done; wrong codes count; the buyer's code releases once", async () => {
    const l = await publish(X.seller, { priceMinor: K(150_000) });
    const b = await buyer("Coder");
    const r = await call(D.re_buyNow, user(b, "BUYER", { listingId: l, plan: "TWO" }));
    await call(D.re_agree, user(b, "BUYER", { txnId: r.txnId, accept: true }));
    await payAll(b, r.txnId);
    expect((await txn(r.txnId)).status).toBe("FULLY_PAID");
    // no code before the seller has done their part
    expect((await errOf(call(D.re_requestReleaseCode, user(X.seller, "SELLER", { txnId: r.txnId }))))?.message).toMatch(/obligations as done/);
    await call(D.re_sellerComplete, user(X.seller, "SELLER", { txnId: r.txnId, items: D.SALE_CHECKLIST }));
    const rc = db.doc(`propertyTxns/${r.txnId}/releaseCode/current`);
    expect((await rc.get()).data()).toMatchObject({ used: false, locked: false, attempts: 0, issues: 1 });
    expect(JSON.stringify((await rc.get()).data())).not.toMatch(/"code"/); // only a hash is stored
    // as if the buyer read "482915" from their SMS: set the hash the server would have stored for it
    const { codeSecret } = await import("../src/deliveryConfirmation"); const { hashCode } = await import("../src/parcel-rules");
    await rc.update({ hash: hashCode(codeSecret(), `property:${r.txnId}`, "482915") });
    expect((await errOf(call(D.re_releaseWithCode, user(b, "BUYER", { txnId: r.txnId, code: "482915" }))))?.code).toBe("permission-denied"); // sellers only
    expect((await errOf(call(D.re_releaseWithCode, user(X.seller, "SELLER", { txnId: r.txnId, code: "111222" }))))?.message).toMatch(/Wrong code\. 4 tries left/);
    expect((await txn(r.txnId)).status).toBe("COMPLETION_PENDING"); // still held
    const before = await earnings(X.seller);
    await call(D.re_releaseWithCode, user(X.seller, "SELLER", { txnId: r.txnId, code: "482915" }));
    const t = await txn(r.txnId);
    expect(t.status).toBe("SETTLED");
    expect(t.buyerConfirmedBy).toBe("release_code");
    expect((await earnings(X.seller)) - before).toBe(t.settlement.sellerNetMinor);
    expect(balance(await ledger(r.txnId))).toBe(0);
    expect((await rc.get()).get("used")).toBe(true);
    expect((await errOf(call(D.re_releaseWithCode, user(X.seller, "SELLER", { txnId: r.txnId, code: "482915" }))))?.message).toMatch(/isn't waiting/);
  });
  it("five wrong codes lock it for review; the money stays in escrow", async () => {
    const l = await publish(X.seller, { priceMinor: K(120_000) });
    const b = await buyer("Locker");
    const r = await call(D.re_buyNow, user(b, "BUYER", { listingId: l, plan: "TWO" }));
    await call(D.re_agree, user(b, "BUYER", { txnId: r.txnId, accept: true }));
    await payAll(b, r.txnId);
    await call(D.re_sellerComplete, user(X.seller, "SELLER", { txnId: r.txnId, items: D.SALE_CHECKLIST }));
    for (let i = 0; i < 4; i++) await errOf(call(D.re_releaseWithCode, user(X.seller, "SELLER", { txnId: r.txnId, code: "135792" })));
    expect((await errOf(call(D.re_releaseWithCode, user(X.seller, "SELLER", { txnId: r.txnId, code: "135792" }))))?.message).toMatch(/now locked/);
    expect((await errOf(call(D.re_requestReleaseCode, user(X.seller, "SELLER", { txnId: r.txnId }))))?.message).toMatch(/locked/);
    expect((await txn(r.txnId)).status).toBe("COMPLETION_PENDING");
    expect((await db.doc(`escrow_releases/property_${r.txnId}`).get()).exists).toBe(false);
  });
});

describe("cancellation, disputes and refunds", () => {
  it("buyer withdraws after paying the reservation: refunded in full (no forfeit agreed); listing available again", async () => {
    const l = await publish(X.seller, { priceMinor: K(200_000) });
    const b = await buyer("Withdraw");
    const r = await call(D.re_buyNow, user(b, "BUYER", { listingId: l, plan: "TWO" }));
    await call(D.re_agree, user(b, "BUYER", { txnId: r.txnId, accept: true }));
    await pay(b, r.txnId);
    expect((await txn(r.txnId)).status).toBe("RESERVED");
    await call(D.re_cancel, user(b, "BUYER", { txnId: r.txnId }));
    const t = await txn(r.txnId);
    expect(t).toMatchObject({ status: "REFUNDED", refundedMinor: K(100_000), forfeitedMinor: 0 });
    expect(balance(await ledger(r.txnId))).toBe(0);
    expect((await db.doc(`payouts/SELO-REF-RE-${r.txnId}-1`).get()).get("amountNgwee")).toBe(K(100_000));
    expect((await listing(l)).status).toBe("ACTIVE");
  });
  it("the default K10,000 limit: a bigger request is capped, and everything stays held until the full price", async () => {
    const setLimit = async (m: number) => {
      const cfg = (await call(AD.admin_re_config, admin("finance"))).config;
      const dr = await call(AD.admin_re_configDraft, admin("super_admin", "sa1", { config: { ...cfg, countries: { ...cfg.countries, ZM: { ...cfg.countries.ZM, maxTxnMinor: m } } }, note: "limit" }));
      await call(AD.admin_re_configApprove, admin("super_admin", "sa2", { id: dr.id }));
      (await import("../src/realestate/store")).clearReCache();
    };
    await setLimit(K(10_000));
    try {
      const l = await publish(X.seller, { priceMinor: K(25_000) }); const b = await buyer("Limit");
      const r = await call(D.re_buyNow, user(b, "BUYER", { listingId: l, plan: "FULL" }));
      const id = r.txnId;
      await call(D.re_agree, user(b, "BUYER", { txnId: id, accept: true }));
      const p = await pay(b, id, "Successful", { amountMinor: K(24_950) });
      expect(p.amountMinor).toBe(K(10_000));
      expect((await pay(b, id, "Successful", { amountMinor: K(9_950) })).amountMinor).toBe(K(9_950));
      expect((await pay(b, id, "Successful")).amountMinor).toBe(K(5_050));
      expect(await txn(id)).toMatchObject({ status: "FULLY_PAID", receivedMinor: K(25_000) });
    } finally { await setLimit(K(100_000)); }
  });
  it("a dispute freezes the money; a payment arriving during it is refunded; a partial decision needs two approvals", async () => {
    const l = await publish(X.seller, { priceMinor: K(180_000) });
    const b = await buyer("Dispute");
    const r = await call(D.re_buyNow, user(b, "BUYER", { listingId: l, plan: "TWO" }));
    await call(D.re_agree, user(b, "BUYER", { txnId: r.txnId, accept: true }));
    await pay(b, r.txnId);
    const late = await pay(b, r.txnId, null);
    const d = await call(D.re_dispute, user(b, "BUYER", { txnId: r.txnId, reason: "documents_problem", detail: "The title deed shown at the viewing has a different plot number." }));
    expect((await txn(r.txnId)).status).toBe("DISPUTED");
    await E.processLipilaEvent(late.ref, "Successful", "ok", {});
    const lp = (await db.doc(`propertyTxns/${r.txnId}/payments/${late.ref}`).get()).data()!;
    expect(lp).toMatchObject({ status: "REFUND_DUE", appliedMinor: 0, excessMinor: K(90_000) });
    expect((await txn(r.txnId)).receivedMinor).toBe(K(90_000));
    expect((await errOf(call(D.re_pay, user(b, "BUYER", { txnId: r.txnId, msisdn: "0977000111" }))))?.message).toMatch(/paused/);
    await call(D.re_disputeRespond, user(X.seller, "SELLER", { disputeId: d.disputeId, text: "The plot was renumbered by the council; letter attached." }));
    await call(AD.admin_re_decide, admin("finance", "finA", { txnId: r.txnId, outcome: "PARTIAL", refundMinor: K(40_000), note: "Seller to correct records; part refund agreed" }));
    await call(AD.admin_re_decideConfirm, admin("super_admin", "saX", { txnId: r.txnId, confirm: "PARTIAL" }));
    const t = await txn(r.txnId);
    expect(t.status).toBe("PARTLY_REFUNDED");
    expect(t.settlement).toMatchObject({ refundMinor: K(40_000), commissionMinor: K(1_000), sellerNetMinor: K(49_000) });
    expect(balance(await ledger(r.txnId))).toBe(0);
    expect((await db.doc(`propertyDisputes/${d.disputeId}`).get()).get("status")).toBe("RESOLVED");
  });
});

describe("rentals", () => {
  it("application with consent → lease transaction → move-in releases rent less commission; deposit held; deposit return at the end", async () => {
    const l = await publish(X.seller, { purpose: "RENT", priceMinor: K(8_000) });
    const t0 = await buyer("Tenant");
    expect((await errOf(call(D.re_apply, user(t0, "BUYER", { listingId: l, months: 12 }))))?.message).toMatch(/consent/);
    expect((await errOf(call(D.re_apply, user(t0, "BUYER", { listingId: l, months: 3, consent: true }))))?.message).toMatch(/minimum lease is 6/);
    const a = await call(D.re_apply, user(t0, "BUYER", { listingId: l, months: 12, consent: true, employment: "Teacher" }));
    const ap = await call(D.re_applicationRespond, user(X.seller, "SELLER", { id: a.id, action: "approve" }));
    const id = ap.txnId;
    expect(await txn(id)).toMatchObject({ kind: "RENTAL", priceMinor: K(24_000), depositMinor: K(16_000), rentMinor: K(8_000) });
    await call(D.re_agree, user(t0, "BUYER", { txnId: id, accept: true }));
    await payAll(t0, id);
    const before = await earnings(X.seller);
    await call(D.re_moveIn, user(t0, "BUYER", { txnId: id, confirm: true }));
    const t = await txn(id);
    expect(t).toMatchObject({ status: "ACTIVE_TENANCY", depositHeldMinor: K(16_000) });
    expect((await earnings(X.seller)) - before).toBe(K(7_600));
    expect((await listing(l)).status).toBe("RENTED");
    expect(balance(await ledger(id))).toBe(K(16_000));
    await call(D.re_tenancyEnd, user(X.seller, "SELLER", { txnId: id, action: "propose", deductionsMinor: K(2_000), reason: "Broken window replaced" }));
    await call(D.re_tenancyEnd, user(t0, "BUYER", { txnId: id, action: "accept" }));
    const e = await txn(id);
    expect(e.status).toBe("ENDED");
    expect(balance(await ledger(id))).toBe(0);
    expect((await db.doc(`payouts/SELO-REF-RE-${id}-DEP`).get()).get("amountNgwee")).toBe(K(14_000));
  });
});

describe("scheduler", () => {
  it("expires offers past their validity and records its run", async () => {
    const l = await publish(X.seller, { priceMinor: K(120_000) });
    const b = await buyer("Late");
    const o = await call(D.re_offer, user(b, "BUYER", { listingId: l, amountMinor: K(110_000) }));
    await db.doc(`propertyOffers/${o.id}`).update({ expiresAtMs: Date.now() - 1000 });
    const out = await D.reTick();
    expect(out.offersExpired).toBeGreaterThanOrEqual(1);
    expect((await db.doc(`propertyOffers/${o.id}`).get()).get("status")).toBe("EXPIRED");
    expect((await db.doc("reStats/scheduler").get()).get("lastRunAtMs")).toBeGreaterThan(0);
  });
});

describe("Add property in the app's order (details first, photos in step 2)", () => {
  it("photos added after the first save count for publishing, and the AI description works", async () => {
    const s = await seller("Stepper");
    const r1 = await call(L.re_listingSave, user(s, "SELLER", { purpose: "SALE", category: "RESIDENTIAL", title: "3 Bedroom house in Makeni, Lusaka", priceMinor: K(950_000),
      specs: { bedrooms: 3, bathrooms: 2 } }));
    const photos = (await upload(s, 2)).map((path) => ({ path }));
    await call(L.re_listingSave, user(s, "SELLER", { id: r1.id, town: "Lusaka", suburb: "Makeni", province: "Lusaka", photos,
      specs: { bedrooms: 3, bathrooms: 2, plotSize: { dims: "70mx50m", unit: "m2" } } }));
    // no map location yet → publishing asks for it
    await call(L.re_listingSave, user(s, "SELLER", { id: r1.id, description: "x".repeat(50), interest: "OWNER" }));
    expect((await errOf(call(L.re_listingSubmit, user(s, "SELLER", { id: r1.id }))))?.message).toMatch(/location on the map/);
    // any seller can save a pin (private; buyers see the approximate area unless the seller is verified and chooses exact)
    await call(L.re_listingSave, user(s, "SELLER", { id: r1.id, gps: { lat: -15.47, lng: 28.25 }, approximate: true }));
    let l = await listing(r1.id);
    expect(l.media.photos).toHaveLength(2);
    expect(l["media.photos"]).toBeUndefined();
    expect(l.specs.plotSize).toMatchObject({ value: 3500, unit: "m2", m2: 3500, dims: { text: "70 m × 50 m" } });
    // saving again with the same upload paths keeps the same copies
    await call(L.re_listingSave, user(s, "SELLER", { id: r1.id, photos }));
    l = await listing(r1.id);
    expect(l.media.photos).toHaveLength(2);
    const ai = await call(L.re_aiDescribe, user(s, "SELLER", { id: r1.id }));
    expect(ai.description.length).toBeGreaterThan(40);
    await call(L.re_listingSave, user(s, "SELLER", { id: r1.id, description: ai.description, aiApproved: true, interest: "OWNER" }));
    l = await listing(r1.id);
    expect(l.ai?.approved).toBe(true);
    expect((await call(L.re_listingSubmit, user(s, "SELLER", { id: r1.id }))).next).toBe("PAY");
  }, 60_000);
});
