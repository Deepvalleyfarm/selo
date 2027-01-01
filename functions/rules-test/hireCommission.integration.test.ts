/** Car hire revenue (listing subscription, rental commission, booking fee) earns the territory partner its Automotive share. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore; let F: typeof import("../src/franchise/admin"); let C: typeof import("../src/franchise/commissions");
const T = Date.now().toString(36), CC = "XH";
const call = (fn: unknown, req: unknown): Promise<any> => (fn as any).run(req);
const SA = (data: any = {}) => ({ data, auth: { uid: `sa-${T}`, token: { admin: "super_admin", email: "sa@test" } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const ORG = `hp_${T}`, CITY = `hc${T}`, TOWN = `Hiretown${T}`;
const S: Record<string, string> = {};

beforeAll(async () => {
  db = (await import("../src/config")).db; F = await import("../src/franchise/admin"); C = await import("../src/franchise/commissions");
  const P = `hpv${T}`;
  await db.doc(`geoProvinces/${P}`).set({ name: "H Province", slug: P, countryCode: CC, centroid: { lat: -48.5, lng: -28.5 }, isActive: true });
  await db.doc(`geoCities/${CITY}`).set({ provinceId: P, name: TOWN, slug: CITY, centroid: { lat: -48.5, lng: -28.5 }, radiusM: 15000, defaultZoom: 12, isActive: true });
  await db.doc(`zones/hz${T}`).set({ cityId: CITY, name: "H Zone", slug: `hz${T}`, type: "suburb", centroid: { lat: -48.5, lng: -28.5 }, radiusM: 3000, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  await call(F.admin_country_save, SA({ code: CC, name: "Hland", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "exclusive", ratePct: 16, label: "VAT" },
    policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 7] } }));
  await call(F.admin_territory_save, SA({ name: `Hcity-${T}`, slug: `hcity-${T}`, type: "city", countryCode: CC, areaIds: [`city:${CITY}`], exclusive: true, published: true }));
  S.t = (await db.collection("territories").where("countryCode", "==", CC).get()).docs[0].id;
  await call(C.admin_commissionSchedule_save, SA({ countryCode: CC, useRecommended: true }));
  const now = Date.now();
  await db.doc(`orgs/${ORG}`).set({ kind: "territory_partner", name: "Hire Partners", status: "active", countryCode: CC, modules: ["automotive"], streams: null });
  await F.assignTerritory("sa@test", S.t, "partner", ORG, "Test partner");
  await db.doc(`franchiseAgreements/hagr_${T}`).set({ partnerOrgId: ORG, territoryIds: [S.t], status: "ACCEPTED" });
  await db.doc(`franchiseSubscriptions/hsub_${T}`).set({ partnerOrgId: ORG, territoryIds: [S.t], status: "ACTIVE" });
  // A car hire operator, a vehicle in that town (no geofence), and a completed rental.
  await db.doc(`hireOperators/op_${T}`).set({ uid: `op_${T}`, town: TOWN, countryCode: CC });
  await db.doc(`fleetVehicles/veh_${T}`).set({ ownerUid: `op_${T}`, town: TOWN, countryCode: CC });
  await db.doc(`rentals/ren_${T}`).set({ vehicleId: `veh_${T}`, operatorUid: `op_${T}`, customerUid: `cust_${T}`, state: "COMPLETED", currency: "ZMW" });
});

describe("car hire revenue in a partner's territory", () => {
  it("rental commission, booking fee and listing subscription each earn the partner's Automotive share", async () => {
    const revs: [string, Record<string, unknown>][] = [
      [`rev_hirerental_commission_${T}`, { source: "rental_commission", kind: "rental_commission", rentalId: `ren_${T}`, operatorUid: `op_${T}`, currency: "ZMW", amountNgwee: 18_000 }],
      [`rev_hirebooking_fee_${T}`, { source: "booking_fee", kind: "booking_fee", rentalId: `ren_${T}`, operatorUid: `op_${T}`, currency: "ZMW", amountNgwee: 2_000 }],
      [`rev_hiresub_${T}`, { source: "vehicle_subscription", kind: "vehicle_subscription", vehicleId: `veh_${T}`, ownerUid: `op_${T}`, currency: "ZMW", amountNgwee: 30_000 }],
    ];
    for (const [id, r] of revs) { await db.doc(`platformRevenue/${id}`).set(r); await C.processRevenue(id, r); }
    for (const [id] of revs) {
      const ev = (await db.doc(`franchiseRevenueEvents/${id}`).get()).data()!;
      expect(ev).toMatchObject({ territoryId: S.t, operatorOrgId: ORG, operatorHasAccess: true });
      expect(Object.keys(ev.streams)).toEqual(["automotive"]);
    }
    const lines = (await db.collection("franchiseCommissions").where("orgId", "==", ORG).get()).docs.map((d) => d.data());
    expect(lines.map((l) => l.stream)).toEqual(["automotive", "automotive", "automotive"]);
    expect(lines.every((l) => l.amountNgwee > 0)).toBe(true);
    const sub = lines.find((l) => l.revenueId === `rev_hiresub_${T}`)!;
    expect(sub.amountNgwee).toBe(Math.floor(sub.qualifyingNgwee * sub.ratePct / 100));
  });
  it("without the Automotive module the partner earns nothing on car hire", async () => {
    await db.doc(`franchiseSubscriptions/hsub_${T}`).update({ grantedStreams: { [S.t]: ["delivery"] } });
    const id = `rev_hirerental_commission2_${T}`, r = { source: "rental_commission", kind: "rental_commission", rentalId: `ren_${T}`, operatorUid: `op_${T}`, currency: "ZMW", amountNgwee: 9_000 };
    await db.doc(`platformRevenue/${id}`).set(r); await C.processRevenue(id, r);
    expect((await db.collection("franchiseCommissions").where("revenueId", "==", id).get()).size).toBe(0);
  });
});
