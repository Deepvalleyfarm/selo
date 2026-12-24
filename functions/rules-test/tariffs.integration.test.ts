/**
 * Vehicle tariffs on the Firestore emulator: a saved draft is not live; only a Super Admin can publish (with a reason,
 * versioned, audited); a published tariff prices the checkout quote and the order with a snapshot; the buyer can choose a
 * larger vehicle; a stale delivery price is refused; re-publishing never changes an existing order; parcels use the
 * smallest suitable category; a motorbike rider can't take a van order; fuel updates are Super Admin only and change no
 * price; disabling returns checkout to the legacy fee. Mutates platformConfig/default — restored in afterAll.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { reachOff } from "./reachOff";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let A: typeof import("../src/tariffs-admin");
let T: typeof import("../src/tariffs");
let E: typeof import("../src/escrow");
let P: typeof import("../src/parcels");
let savedCfg: Record<string, unknown> | undefined;
const R = Date.now().toString(36);
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const admin = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `adm-${role}-${R}`, token: { admin: role, email: `${role}@test` } }, rawRequest: {} });
const as = (uid: string, data: Record<string, unknown>, role = "BUYER") => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const seller = `trSel_${R}`, buyer = `trBuy_${R}`, listing = `lst_tr_${R}`, moto = `trMoto_${R}`, vanRider = `trVan_${R}`;
const PICK = { lat: -15.4167, lng: 28.2833 }, DROP = { lat: -15.4400, lng: 28.3200 };
const cfgDoc = () => db.doc("platformConfig/default");
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };

async function quoteOrder(extra: Record<string, unknown> = {}) {
  return call(E.order_quote, as(buyer, { items: [{ listingId: listing, qty: 1 }], dropoffGeo: DROP, ...extra }));
}
async function createOrder(extra: Record<string, unknown> = {}) {
  return call<{ orderId: string }>(E.order_create, as(buyer, { items: [{ listingId: listing, qty: 1 }], walletMsisdn: "0971200002", dropoff: "Woodlands", dropoffGeo: DROP, ...extra }));
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  await reachOff(db);
  A = await import("../src/tariffs-admin");
  T = await import("../src/tariffs");
  E = await import("../src/escrow");
  P = await import("../src/parcels");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 })) as typeof fetch, async () => undefined);
  savedCfg = (await cfgDoc().get()).data();
  await db.doc("tariffVersions/draft").delete().catch(() => undefined);
  await cfgDoc().set({ vehicleTariffs: null, vehicleTariffsNext: null }, { merge: true });
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Shop", storeName: "Tariff Shop", msisdn: "+260971200001", accountStatus: "ACTIVE", geo: PICK });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Buyer", msisdn: "+260971200002" });
  await db.doc(`listings/${listing}`).set({ sellerUid: seller, title: "Fridge", priceNgwee: 500_000, status: "live", stock: 5 });
  for (const [uid, vehicle] of [[moto, "Motorbike"], [vanRider, "Van"]] as const) {
    await db.doc(`users/${uid}`).set({ role: "RIDER", fullName: uid, vehicle, accountStatus: "ACTIVE" });
    await db.doc(`riderWallets/${uid}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0 });
  }
});

afterAll(async () => {
  // restore whatever platformConfig held before (vehicle tariffs off unless they were on)
  const keep = savedCfg ?? {};
  await cfgDoc().set({ vehicleTariffs: keep.vehicleTariffs ?? null, vehicleTariffsNext: keep.vehicleTariffsNext ?? null, fuelPrices: keep.fuelPrices ?? null,
    tariffVersionSeq: keep.tariffVersionSeq ?? null }, { merge: true });
});

describe("draft, permissions and publish", () => {
  it("the screen starts from the proposed values, marked as a proposal, with legacy prices still live", async () => {
    const s = await call(A.admin_tariffs, admin("analyst"));
    expect(s.draftIsProposal).toBe(true);
    expect(s.published).toBeNull();
    expect(s.draft.categories.map((c: any) => c.id)).toEqual(T.PROPOSED_CATEGORIES.map((c) => c.id));
    expect(s.canPublish).toBe(false);
  });
  it("support can't read; analyst can't save; operations saves a draft that is not live", async () => {
    expect((await errOf(call(A.admin_tariffs, admin("support"))))?.code).toBe("permission-denied");
    const { draft } = await call(A.admin_tariffs, admin("finance"));
    expect((await errOf(call(A.admin_tariffs_saveDraft, admin("analyst", { draft }))))?.code).toBe("permission-denied");
    expect((await call(A.admin_tariffs_saveDraft, admin("operations", { draft }))).problems).toEqual([]);
    expect((await cfgDoc().get()).get("vehicleTariffs")).toBeFalsy();
    const q = await quoteOrder();
    expect(q.vehicleCategory).toBeNull(); // still legacy
  });
  it("operations and finance can't publish; Super Admin must give a reason", async () => {
    for (const r of ["operations", "finance"]) expect((await errOf(call(A.admin_tariffs_publish, admin(r, { reason: "Board approved" }))))?.code).toBe("permission-denied");
    expect((await errOf(call(A.admin_tariffs_publish, admin("super_admin", { reason: "ok" }))))?.code).toBe("invalid-argument");
  });
  it("Super Admin publishes: version, history with previous values, audit entry", async () => {
    const r = await call(A.admin_tariffs_publish, admin("super_admin", { reason: `Board approved ${R}` }));
    expect(r).toMatchObject({ ok: true, scheduled: false });
    const v = (await db.doc(`tariffVersions/v${r.version}`).get()).data()!;
    expect(v).toMatchObject({ status: "published", reason: `Board approved ${R}` });
    expect(v.previous.kind).toBe("legacy");
    const a = await db.collection("auditLogs").where("action", "==", "tariffs.publish").where("target", "==", `tariffVersions/v${r.version}`).get();
    expect(a.size).toBe(1);
  });
});

describe("checkout with published tariffs", () => {
  let first = { orderId: "", deliveryNgwee: 0 };
  it("the quote uses the smallest suitable category, lists bigger vehicles, and breaks the fee down", async () => {
    const q = await quoteOrder();
    expect(q.vehicleCategory).toBe("motorbike");
    expect(q.vehicleOptions.length).toBeGreaterThan(1);
    expect(q.vehicleOptions[0]).toMatchObject({ categoryId: "motorbike" });
    expect(q.feeBreakdown).toMatchObject({ baseFee: 10, perKm: 3.5, minFee: 20, vehicle: "Motorbike" });
    const expected = Math.max(2_000, Math.round((10 + q.distanceKm * 3.5) * 100));
    expect(q.deliveryNgwee).toBe(expected);
  });
  it("the order stores the tariff snapshot it was sold with", async () => {
    const q = await quoteOrder();
    const { orderId } = await createOrder({ expectedDeliveryNgwee: q.deliveryNgwee });
    const o = (await db.doc(`orders/${orderId}`).get()).data()!;
    expect(o.deliveryNgwee).toBe(q.deliveryNgwee);
    expect(o.deliveryVehicleCategory).toBe("motorbike");
    expect(o.deliveryTariff).toMatchObject({ categoryId: "motorbike", baseFee: 10, perKm: 3.5, minFee: 20, platformPct: 8 });
    expect(o.feeSnapshot).toMatchObject({ deliveryBaseFee: 10, deliveryFeePerKm: 3.5, deliveryMinFee: 20 });
    first = { orderId, deliveryNgwee: q.deliveryNgwee };
  });
  it("the buyer can choose a van; an unknown vehicle is refused", async () => {
    const q = await quoteOrder({ vehicleCategory: "van" });
    expect(q.vehicleCategory).toBe("van");
    expect(q.deliveryNgwee).toBe(Math.max(6_000, Math.round((40 + q.distanceKm * 10) * 100)));
    expect((await errOf(createOrder({ vehicleCategory: "spaceship" })))?.code).toBe("invalid-argument");
    const { orderId } = await createOrder({ vehicleCategory: "van", expectedDeliveryNgwee: q.deliveryNgwee });
    expect((await db.doc(`orders/${orderId}`).get()).get("deliveryVehicleCategory")).toBe("van");
    // dispatch: a motorbike rider can't take it, a van rider can
    await db.doc(`orders/${orderId}`).set({ state: "BROADCASTING" }, { merge: true });
    const e = await errOf(call(E.rider_acceptOrder, as(moto, { orderId }, "RIDER")));
    expect(e?.code).toBe("failed-precondition");
    expect(e?.message).toMatch(/Light van/);
    await call(E.rider_acceptOrder, as(vanRider, { orderId }, "RIDER"));
    expect((await db.doc(`orders/${orderId}`).get()).get("riderUid")).toBe(vanRider);
  });
  it("a stale delivery price is refused with the new price", async () => {
    const q = await quoteOrder();
    const e = await errOf(createOrder({ expectedDeliveryNgwee: q.deliveryNgwee - 100 }));
    expect(e?.code).toBe("failed-precondition");
    expect(e?.message).toContain(`K${(q.deliveryNgwee / 100).toFixed(2)}`);
  });
  it("re-publishing new prices changes new quotes but never an existing order", async () => {
    const { draft } = await call(A.admin_tariffs, admin("finance"));
    draft.categories = draft.categories.map((c: any) => (c.id === "motorbike" ? { ...c, baseFee: 14, perKm: 4 } : c));
    await call(A.admin_tariffs_saveDraft, admin("finance", { draft }));
    const r = await call(A.admin_tariffs_publish, admin("super_admin", { reason: "Fuel price increase" }));
    const prev = (await db.doc(`tariffVersions/v${r.version - 1}`).get()).data()!;
    expect(prev.status).toBe("superseded");
    expect((await db.doc(`tariffVersions/v${r.version}`).get()).get("previous.kind")).toBe("vehicle_tariffs");
    const q = await quoteOrder();
    expect(q.feeBreakdown).toMatchObject({ baseFee: 14, perKm: 4 });
    const o = (await db.doc(`orders/${first.orderId}`).get()).data()!;
    expect(o.deliveryNgwee).toBe(first.deliveryNgwee);
    expect(o.deliveryTariff).toMatchObject({ baseFee: 10, perKm: 3.5 });
    // an old client still showing the old price is stopped
    expect((await errOf(createOrder({ expectedDeliveryNgwee: first.deliveryNgwee })))?.code).toBe("failed-precondition");
  });
  it("parcels: a heavy parcel is priced on the smallest category that can carry it", async () => {
    const stop = (g: { lat: number; lng: number }, a: string) => ({ ...g, address: a, neighbourhood: a });
    const light = await call(P.parcel_quote, as(buyer, { pickup: stop(PICK, "Cairo Road"), dropoff: stop(DROP, "Woodlands") }));
    const s = T.activeSet((await cfgDoc().get()).data()!)!;
    const moto = s.categories.find((c) => c.id === "motorbike")!;
    expect(light.deliveryFeeNgwee).toBeGreaterThanOrEqual(Math.round(moto.minFee * 100));
    const bands = (await call(A.admin_tariffs, admin("analyst"))).weightBands as string[];
    const heavy = await call(P.parcel_quote, as(buyer, { pickup: stop(PICK, "Cairo Road"), dropoff: stop(DROP, "Woodlands"), weightBand: bands.at(-1) }));
    expect(heavy.deliveryFeeNgwee).toBeGreaterThan(light.deliveryFeeNgwee);
  });
  it("small parcels by motorbike or bicycle (the sender chooses); cargo by light van or trucks", async () => {
    const stop = (g: { lat: number; lng: number }, a: string) => ({ ...g, address: a, neighbourhood: a });
    const base = { pickup: stop(PICK, "Cairo Road"), dropoff: stop(DROP, "Woodlands") };
    const q = await call(P.parcel_quote, as(buyer, { ...base, weightBand: "Under 1 kg" }));
    expect(q.size).toBe("small");
    expect(q.vehicleCategory).toBe("motorbike");
    expect(q.vehicleOptions.map((o: any) => o.categoryId)).toEqual(["bicycle", "motorbike"]);
    const bike = await call(P.parcel_quote, as(buyer, { ...base, weightBand: "Under 1 kg", vehicleCategory: "bicycle" }));
    expect(bike).toMatchObject({ vehicleCategory: "bicycle", vehicleChoiceInvalid: false });
    expect(bike.deliveryFeeNgwee).toBeLessThan(q.deliveryFeeNgwee);
    // cars, SUVs and pickups don't carry parcels
    for (const v of ["car", "suv"]) expect((await call(P.parcel_quote, as(buyer, { ...base, weightBand: "Under 1 kg", vehicleCategory: v }))).vehicleChoiceInvalid).toBe(true);
    // a van for a small parcel isn't offered; cargo lists the cargo vehicles
    expect((await errOf(call(P.parcel_create, as(buyer, { ...base, weightBand: "Under 1 kg", description: "Box", category: "Other",
      receiver: { name: "Mwila", msisdn: "0977000111" }, walletMsisdn: "0977000222", vehicleCategory: "van" }))))?.code).toBe("invalid-argument");
    const cargo = await call(P.parcel_quote, as(buyer, { ...base, weightBand: "30–100 kg" }));
    expect(cargo.size).toBe("cargo");
    // Mobility load ranges: trucks start at 100 kg (small), 500 kg (medium) and 1 t (heavy), so a 30–100 kg load goes by van (never a pickup).
    expect(cargo.vehicleOptions.map((o: any) => o.categoryId)).toEqual(["van"]);
    expect((await call(P.parcel_quote, as(buyer, { ...base, weightBand: "100–500 kg" }))).vehicleOptions.map((o: any) => o.categoryId)).toEqual(["van", "small_truck"]);
    expect((await call(P.parcel_quote, as(buyer, { ...base, weightBand: "1–3 t" }))).vehicleOptions.map((o: any) => o.categoryId)).toEqual(["small_truck", "medium_truck", "heavy_truck"]);
    expect((await errOf(call(P.parcel_quote, as(buyer, { ...base, weightBand: "3–8 t" }))))).toBeNull();
    const van = await call(P.parcel_quote, as(buyer, { ...base, weightBand: "30–100 kg", vehicleCategory: "van" }));
    expect(van.vehicleCategory).toBe("van");
    expect(van.deliveryFeeNgwee).toBe(cargo.vehicleOptions.find((o: any) => o.categoryId === "van").deliveryNgwee);
    expect(cargo.vehicleCategory).toBe("van");
    const truck = await call(P.parcel_quote, as(buyer, { ...base, weightBand: "100–500 kg", vehicleCategory: "small_truck" }));
    expect(truck.vehicleCategory).toBe("small_truck");
    expect(truck.deliveryFeeNgwee).toBeGreaterThan((await call(P.parcel_quote, as(buyer, { ...base, weightBand: "100–500 kg" }))).deliveryFeeNgwee);
    const create = (extra: Record<string, unknown>) => call(P.parcel_create, as(buyer, { ...base, weightBand: "30–100 kg", description: "Box of shoes", category: "Other",
      receiver: { name: "Mwila", msisdn: "0977000111" }, walletMsisdn: "0977000222", ...extra }));
    expect((await errOf(create({ vehicleCategory: "spaceship" })))?.code).toBe("invalid-argument");
    expect((await errOf(create({ vehicleCategory: "van", expectedDeliveryNgwee: van.deliveryFeeNgwee - 100 })))?.code).toBe("aborted"); // never more than the price seen
    const { parcelId } = await create({ vehicleCategory: "van", expectedDeliveryNgwee: van.deliveryFeeNgwee });
    const p = (await db.doc(`parcels/${parcelId}`).get()).data()!;
    expect(p.fees.tariff).toMatchObject({ categoryId: "van" });
    expect(p.fees.deliveryNgwee).toBe(van.deliveryFeeNgwee);
  });
});

describe("fuel prices and switching off", () => {
  it("only a Super Admin updates fuel; it changes estimates and history, not prices", async () => {
    expect((await errOf(call(A.admin_fuelPrices_update, admin("finance", { petrol: 40, diesel: 42 }))))?.code).toBe("permission-denied");
    const before = await quoteOrder();
    const r = await call(A.admin_fuelPrices_update, admin("super_admin", { petrol: 40, diesel: 42, reason: "ERB review" }));
    expect(r.previous).toBeTruthy();
    expect((await cfgDoc().get()).get("fuelPrices")).toMatchObject({ petrol: 40, diesel: 42 });
    expect((await quoteOrder()).deliveryNgwee).toBe(before.deliveryNgwee);
    const s = await call(A.admin_tariffs, admin("analyst"));
    expect(s.fuelHistory[0]).toMatchObject({ petrol: 40, diesel: 42 });
  });
  it("Super Admin switches vehicle tariffs off: checkout is back on the legacy fee", async () => {
    expect((await errOf(call(A.admin_tariffs_disable, admin("operations", { reason: "Rollback test" }))))?.code).toBe("permission-denied");
    await call(A.admin_tariffs_disable, admin("super_admin", { reason: "Rollback test" }));
    const q = await quoteOrder();
    expect(q.vehicleCategory).toBeNull();
    expect(q.vehicleOptions).toEqual([]);
  });
});
