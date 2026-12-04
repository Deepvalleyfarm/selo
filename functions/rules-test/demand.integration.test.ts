/**
 * Delivery Demand Intelligence end to end on the Firestore emulator: real order and parcel records of every type →
 * zone counts (once per delivery), rider map with category filters and vehicle eligibility, no private data, busy-zone
 * alerts with deduplication, admin dashboard with history.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_RTDB_OFF = "1";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ sendEachForMulticast: async (m: any) => ({ successCount: m.tokens.length, failureCount: 0, responses: m.tokens.map(() => ({ success: true })) }), send: async () => "id" }) }));
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let D: typeof import("../src/demand");
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown>, role = "RIDER") => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const admin = (data: Record<string, unknown>) => ({ data, auth: { uid: `adm-${T}`, token: { admin: "operations" } }, rawRequest: {} });
// Unique, out-of-the-way coordinates so other test files' records never fall in these zones.
const A = { lat: -13.6400, lng: 32.6400 }, B = { lat: -13.6000, lng: 32.6800 };
const zA = `dm-a-${T}`, zB = `dm-b-${T}`, city = `dm-city-${T}`;
const minAgo = (m: number) => Timestamp.fromMillis(Date.now() - m * 60_000);
const rBike = `dm-bike-${T}`, rBusy = `dm-busy-${T}`, rParcels = `dm-par-${T}`;

const order = (id: string, x: Record<string, unknown>) => db.doc(`orders/${id}`).set({ state: "BROADCASTING", isParcel: false, buyerUid: `b-${T}`, sellerUid: `s-${T}`,
  buyerName: "Private Buyer", buyerMsisdn: "+260971234567", pickupGeo: A, dropoffGeo: B, riderUid: null, packedAt: minAgo(3), createdAt: minAgo(5),
  items: [{ listingId: `l-${T}`, title: "Item", qty: 1, category: "Fast food" }], ...x });
const parcel = (id: string, x: Record<string, unknown>) => db.doc(`parcels/${id}`).set({ status: "AWAITING_RIDER", senderUid: `ps-${T}`, senderRole: "BUYER",
  senderName: "Secret Sender", senderMsisdn: "+260977777777", receiver: { name: "Secret Receiver", msisdn: "+260966666666" },
  pickup: { ...A, address: "Plot 9 Hidden Lane" }, dropoff: { ...B, address: "House 4 Private Close" }, weightBand: "Under 1 kg", riderUid: null, createdAt: minAgo(8), ...x });
async function rider(u: string, presence: Record<string, unknown>, vehicle: string, prefs?: Record<string, unknown>) {
  await db.doc(`users/${u}`).set({ role: "RIDER", accountStatus: "ACTIVE", fullName: u, vehicle, ...(prefs ? { riderSettings: { demandAlerts: prefs } } : {}) });
  await db.doc(`riderZones/${u}`).set({ activeZoneIds: [zA] });
  await db.doc(`riderPresence/${u}`).set({ isOnline: true, activeCount: 0, zoneIds: [zA], lastPingAt: Timestamp.now(), ...presence });
}
const alerts = async (u: string) => (await db.collection(`notifications/${u}/items`).where("type", "==", "DEMAND_ALERT").get()).docs.map((d) => d.get("body") as string);
const zoneOf = (snap: any, id: string) => snap.zones.find((z: any) => z.zoneId === id);
const MIDDAY = { quietStartHour: 0, quietEndHour: 0 }; // no quiet hours whatever time the suite runs

beforeAll(async () => {
  db = (await import("../src/config")).db;
  D = await import("../src/demand");
  await db.doc(`zones/${zA}`).set({ name: "Demand Zone A", centre: A, radiusKm: 2, isActive: true, cityId: city });
  await db.doc(`zones/${zB}`).set({ name: "Demand Zone B", centre: B, radiusKm: 2, isActive: true, cityId: city });
  (await import("../src/geozones/store"))._resetGeoCache();
  await db.doc(`listings/old-${T}`).set({ title: "Old phone", category: "Electronics" });
  // Marketplace orders of every kind
  await order(`dm-food1-${T}`, { items: [{ listingId: "x", title: "Burger", qty: 3, category: "Fast food" }, { listingId: "y", title: "Chips", qty: 2, category: "Fast food" }] });
  for (let i = 2; i <= 6; i++) await order(`dm-food${i}-${T}`, {});
  await order(`dm-groc-${T}`, { items: [{ listingId: "g", title: "Rice", qty: 1, category: "Groceries" }], createdAt: minAgo(25) });
  await order(`dm-old-${T}`, { items: [{ listingId: `old-${T}`, title: "Old phone", qty: 1 }], createdAt: minAgo(45) });            // no line category: looked up
  await order(`dm-rest-${T}`, { orgId: "org1", items: [{ listingId: "m", title: "Meal", qty: 1 }], state: "ESCROW_LOCKED", kitchen: { status: "preparing" }, packedAt: null });
  await order(`dm-fash-${T}`, { state: "RIDER_ASSIGNED", riderUid: rBusy, items: [{ listingId: "f", title: "Dress", qty: 1, category: "Fashion" }] });
  // Not eligible
  await order(`dm-coll-${T}`, { orgId: "org1", fulfilment: "collection", state: "ESCROW_LOCKED" });
  await order(`dm-done-${T}`, { state: "DELIVERED" });
  await order(`dm-refd-${T}`, { state: "REFUNDED" });
  await order(`dm-unpaid-${T}`, { state: "INITIATED" });
  await order(`dm-stale-${T}`, { state: "ESCROW_LOCKED", packedAt: null, createdAt: minAgo(70) });
  // Parcels: customer, merchant, partner, heavy, assigned; plus ineligible ones
  await parcel(`dm-p1-${T}`, {});
  await parcel(`dm-p2-${T}`, { senderRole: "SELLER" });
  await parcel(`dm-p3-${T}`, { senderRole: "PARTNER", partnerId: "pp", weightBand: "20–30 kg" });
  await parcel(`dm-p4-${T}`, { status: "RIDER_ASSIGNED", riderUid: `other-${T}` });
  await parcel(`dm-p5-${T}`, { env: "sandbox" });
  await parcel(`dm-p6-${T}`, { status: "PENDING_PAYMENT" });
  await parcel(`dm-p7-${T}`, { status: "COMPLETED" });
  await rider(rBike, { geo: A }, "Bicycle");
  await rider(rBusy, { geo: A, activeCount: 1 }, "Motorbike");
  await rider(rParcels, { geo: A }, "Car", { mode: "parcels" });
});

describe("aggregation from the existing records", () => {
  let snap: any;
  it("counts every eligible delivery once, per category and source, with supply", async () => {
    const r = await D.runDemand(Date.now(), { alerts: false });
    expect(r.deliveries).toBeGreaterThanOrEqual(13);
    snap = (await db.doc("demandMap/current").get()).data();
    const a = zoneOf(snap, zA);
    // 6 food + grocery + electronics + restaurant + fashion (assigned) = 10 orders; 4 parcels (one assigned)
    expect(a.all).toMatchObject({ active: 14, unassigned: 12 });
    expect(a.groups.food).toMatchObject({ active: 7, unassigned: 7 });
    expect(a.groups.groceries.unassigned).toBe(1);
    expect(a.groups.electronics.unassigned).toBe(1);
    expect(a.groups.retail).toMatchObject({ active: 1, unassigned: 0 });
    expect(a.groups.parcels).toMatchObject({ active: 4, unassigned: 3, u30: 1 });
    expect(a.categories["Fast food"].active).toBe(7);
    expect(a.sources).toMatchObject({ marketplace_order: 9, restaurant_order: 1, customer_parcel: 2, merchant_parcel: 1, partner_parcel: 1 });
    expect(a.all.n15).toBeGreaterThanOrEqual(11);
    expect(a.all.n60).toBe(14);
    expect(a.availableRiders).toBe(3);                // the busy rider is below the job limit too
    expect(zoneOf(snap, zB).incomingRiders).toBe(2);  // delivering the fashion order and parcel p4 into B
  });
  it("publishes no private parcel or customer data", () => {
    const json = JSON.stringify(snap);
    for (const s of ["Secret", "Hidden Lane", "Private Close", "+26097", "+26096", "Private Buyer", `dm-p1-${T}`, `dm-food1-${T}`]) expect(json).not.toContain(s);
  });
});

describe("rider demand map", () => {
  it("default ALL CATEGORIES with filters from the taxonomy; colours and breakdown per zone", async () => {
    const r = await call(D.rider_demandMap, as(rBike, {}));
    expect(r.filter).toBe("all");
    expect(r.filters[0]).toMatchObject({ id: "all", label: "All categories" });
    expect(r.filters.map((f: any) => f.id)).toEqual(expect.arrayContaining(["food", "groceries", "electronics", "retail", "parcels"]));
    const a = r.zones.find((z: any) => z.zoneId === zA);
    expect(a).toMatchObject({ unassigned: 12, level: "high", colour: "#F97316", availableRiders: 3 });
    expect(a.breakdown.map((b: any) => b.id)).toEqual(["food", "groceries", "retail", "electronics", "parcels"]);
    // bicycle: the 20–30 kg parcel is not feasible
    expect([a.feasible, a.notFeasible]).toEqual([11, 1]);
    expect(r.best).toBe(zA);
    expect(JSON.stringify(r)).not.toMatch(/Secret|Hidden Lane|\+26097/);
  });
  it("a category filter recalculates counts, level and score for that category only", async () => {
    const all = (await call(D.rider_demandMap, as(rBike, { filter: "all" }))).zones.find((z: any) => z.zoneId === zA);
    const p = (await call(D.rider_demandMap, as(rBike, { filter: "parcels" }))).zones.find((z: any) => z.zoneId === zA);
    expect(p).toMatchObject({ unassigned: 3, feasible: 2, level: "moderate" });
    expect(p.score).toBeLessThan(all.score);
    const e = (await call(D.rider_demandMap, as(rBike, { filter: "Electronics" }))).zones.find((z: any) => z.zoneId === zA);
    expect(e.unassigned).toBe(1);
    expect((await call(D.rider_demandMap, as(rBike, { filter: "nonsense" }))).filter).toBe("all");
  });
  it("only riders can read it", async () => {
    await expect(call(D.rider_demandMap, as(`buyer-${T}`, {}, "BUYER"))).rejects.toThrow();
  });
});

describe("busy-zone alerts", () => {
  it("riders choose categories; alerts are sent once and deduplicated", async () => {
    await expect(call(D.rider_setDemandAlerts, as(rBike, { mode: "custom", groups: [] }))).rejects.toThrow(/at least one/);
    expect(await call(D.rider_setDemandAlerts, as(rBike, { mode: "food" }))).toMatchObject({ ok: true, mode: "food" });
    await D.runDemand(Date.now(), { history: false, alertRules: MIDDAY });
    expect(await alerts(rBike)).toEqual(["7 food deliveries are awaiting riders near Demand Zone A."]);
    expect(await alerts(rBusy)).toEqual([]);         // on a delivery
    expect(await alerts(rParcels)).toEqual([]);      // parcels only: 3 waiting is below the threshold
    await D.runDemand(Date.now(), { history: false, alertRules: MIDDAY });
    expect(await alerts(rBike)).toHaveLength(1);     // no repeat
  });
  it("parcel-only riders get parcel alerts once the threshold is met", async () => {
    await D.runDemand(Date.now(), { history: false, alertRules: { ...MIDDAY, minUnassigned: 3 } });
    expect(await alerts(rParcels)).toEqual(["3 unassigned parcel deliveries near Demand Zone A."]);
  });
});

describe("admin demand intelligence", () => {
  it("demand by category, zone, source and supply, filtered by city and category, with hourly history", async () => {
    await D.runDemand(Date.now(), { alerts: false });
    const r = await call(D.admin_demandIntelligence, admin({ cityId: city, hours: 6 }));
    expect(r.totals).toMatchObject({ active: 14, unassigned: 12, parcels: 4, parcelsUnassigned: 3, availableRiders: 3, incomingRiders: 2 });
    expect(r.zones.map((z: any) => z.zoneId)).toEqual([zA, zB]);
    expect(r.byCategory.find((c: any) => c.name === "Fast food")).toMatchObject({ active: 7, group: "food" });
    expect(r.sources.partner_parcel).toBe(1);
    expect(r.trend).toHaveLength(6);
    expect(r.trend[5].avgUnassigned).toBeGreaterThan(0);
    expect(r.trend.reduce((n: number, h: any) => n + h.newDeliveries, 0)).toBeGreaterThanOrEqual(14); // each in the hour it was placed
    const f = await call(D.admin_demandIntelligence, admin({ cityId: city, filter: "parcels", hours: 1 }));
    expect(f.totals.unassigned).toBe(3);
    await expect(call(D.admin_demandIntelligence, { data: {}, auth: { uid: "x", token: { role: "RIDER" } }, rawRequest: {} })).rejects.toThrow(/Admin/);
  });
});
