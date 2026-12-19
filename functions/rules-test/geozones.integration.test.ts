/** Geo hierarchy, rider ingestion, offline sweeper and live map API against the Firestore emulator. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
process.env.SELO_RTDB_OFF = "1";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let S: typeof import("../src/geozones/seed"), ST: typeof import("../src/geozones/store"), I: typeof import("../src/geozones/ingest"),
  A: typeof import("../src/geozones/admin"), P: typeof import("../src/parcels");
const T = Date.now().toString(36);
const rider = (uid: string, data: Record<string, unknown>) => ({ data, auth: { uid, token: { role: "RIDER" } }, rawRequest: {} });
const admin = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `adm-${role}`, token: { admin: role } }, rawRequest: { ip: "1.1.1.1" } });
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const sq = (lat: number, lng: number, d: number) => ({ type: "Polygon", coordinates: [[[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]] });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  S = await import("../src/geozones/seed"); ST = await import("../src/geozones/store"); I = await import("../src/geozones/ingest");
  A = await import("../src/geozones/admin"); P = await import("../src/parcels");
  // An existing rider delivery zone (the pre-hierarchy seed used id "cbd"): the seed must reuse it, not duplicate it.
  await db.doc("zones/cbd").set({ name: "Lusaka CBD", city: "Lusaka", province: "Lusaka", centre: { lat: -15.416, lng: 28.283 }, radiusKm: 2.5, isActive: true });
  await db.doc("zones/soweto").set({ name: "Soweto Market", city: "Lusaka", province: "Lusaka", centre: { lat: -15.424, lng: 28.268 }, radiusKm: 2.5, isActive: true });
});

describe("seed", () => {
  it("creates the hierarchy, reuses existing zone docs, and is idempotent", async () => {
    const first = await S.seedGeoHierarchy(db, "test");
    expect(first.provinces).toBe(6); expect(first.cities).toBe(7);
    expect(first.zonesCreated.length + first.zonesUpdated.length).toBe(45); // 43 supplied + Kafue + Chongwe
    expect(first.zonesUpdated).toContain("lusaka-cbd");
    expect(first.legacyLinked).toContain("soweto");
    expect((await db.doc("zones/lusaka-cbd").get()).exists).toBe(false); // the existing "cbd" doc was reused
    expect((await db.doc("zones/cbd").get()).data()).toMatchObject({ slug: "lusaka-cbd", cityId: "lusaka", type: "CBD", radiusM: 1500, radiusKm: 1.5, boundarySource: "centroid_radius" });
    expect((await db.doc("zones/kanyama").get()).data()).toMatchObject({ cityId: "lusaka", type: "compound", radiusM: 2000, deliveryFeeTier: "C", coordinatesApproximate: true });
    expect((await db.doc("geoCities/kasama").get()).data()).toMatchObject({ isActive: false, provinceId: "northern-province" });
    const count = (await db.collection("zones").where("cityId", "==", "lusaka").get()).size;
    const second = await S.seedGeoHierarchy(db, "test");
    expect(second.zonesCreated).toEqual([]); expect(second.zonesUpdated).toEqual([]); expect(second.zonesUnchanged).toBe(45);
    expect((await db.collection("zones").where("cityId", "==", "lusaka").get()).size).toBe(count);
    ST._resetGeoCache();
  });
});

describe("boundary import", () => {
  it("matches by normalised name, validates, reports unmatched/rejected and never inserts", async () => {
    const before = (await db.collection("zones").get()).size;
    const fc = { type: "FeatureCollection", features: [
      { type: "Feature", properties: { name: "Kanyama Compound" }, geometry: sq(-15.455, 28.24, 0.012) },
      { type: "Feature", properties: { name: "NG’OMBE" }, geometry: sq(-15.40, 28.35, 0.008) },
      { type: "Feature", properties: { name: "Chawama" }, geometry: { type: "Polygon", coordinates: [[[28.26, -15.46], [28.28, -15.46], [28.28, -15.48]]] } },
      { type: "Feature", properties: { name: "Garden" }, geometry: sq(-12.80, 28.21, 0.01) },
      { type: "Feature", properties: { name: "Unknownville" }, geometry: sq(-15.30, 28.10, 0.01) },
      { type: "Feature", properties: { name: "Lilanda" }, geometry: { type: "Point", coordinates: [28.245, -15.405] } },
    ] };
    const dry = await S.importBoundaries(db, fc, { dryRun: true });
    expect(dry.matched.map((m) => m.zone).sort()).toEqual(["kanyama", "ng-ombe"]);
    expect((await db.doc("zones/kanyama").get()).get("boundarySource")).toBe("centroid_radius");
    const rep = await S.importBoundaries(db, fc, { source: "osm" });
    expect(rep.matched).toHaveLength(2);
    expect(rep.rejected.map((r) => r.zone)).toEqual(["chawama", "garden"]);
    expect(rep.rejected[1].reason).toMatch(/km from the zone/);
    expect(rep.unmatched.map((u) => u.feature)).toEqual(["Unknownville"]);
    expect(rep.centroidHints[0]).toMatchObject({ zone: "lilanda", lat: -15.405, lng: 28.245 });
    expect((await db.collection("zones").get()).size).toBe(before);
    expect((await db.doc("zones/kanyama").get()).data()).toMatchObject({ boundarySource: "osm", coordinatesApproximate: false });
    // Re-seeding keeps the imported boundary.
    await S.seedGeoHierarchy(db, "test");
    expect((await db.doc("zones/kanyama").get()).get("boundarySource")).toBe("osm");
    ST._resetGeoCache();
    expect(await ST.resolveZoneAt(-15.452, 28.236)).toMatchObject({ zoneId: "kanyama", method: "polygon" });
  });
});

describe("ingestion, sweeper and map", () => {
  const r1 = `rk${T}`, r2 = `rw${T}`, r3 = `roff${T}`;
  beforeAll(async () => {
    for (const [u, name] of [[r1, "Kanyama Rider"], [r2, "Woodlands Rider"], [r3, "Off Duty"]] as const)
      await db.doc(`users/${u}`).set({ role: "RIDER", fullName: name, msisdn: "+260961665483", vehicle: "motorbike" });
    await db.doc(`riderPresence/${r1}`).set({ isOnline: true, zoneIds: ["kanyama"] });
    await db.doc(`riderPresence/${r2}`).set({ isOnline: true, zoneIds: ["woodlands"] });
    await db.doc(`riderPresence/${r3}`).set({ isOnline: false });
    ST._resetGeoCache();
  });

  it("a rider pinging from Kanyama lands in the Kanyama zone; excess, inaccurate and off-duty pings are dropped", async () => {
    const ok = await call(P.rider_ping, rider(r1, { lat: -15.455, lng: 28.24, accuracy: 12, heading: 90 }));
    expect(ok).toMatchObject({ ok: true, accepted: true, zoneId: "kanyama", cityId: "lusaka" });
    const loc = (await db.doc(`riderLocations/${r1}`).get()).data()!;
    expect(loc).toMatchObject({ status: "online", zoneId: "kanyama", lastOnlineZoneId: "kanyama", lastOnlineLat: -15.455, card: { name: "Kanyama Rider", phoneMasked: "0961 ••• 483" } });
    expect(await call(P.rider_ping, rider(r1, { lat: -15.456, lng: 28.241, accuracy: 10 }))).toMatchObject({ accepted: false, reason: "throttled" });
    expect((await db.doc(`riderLocations/${r1}`).get()).get("lat")).toBe(-15.455);
    await db.doc(`riderLocations/${r1}`).update({ lastAcceptedAt: Date.now() - 60_000 });
    expect(await call(P.rider_ping, rider(r1, { lat: -15.30, lng: 28.30, accuracy: 350 }))).toMatchObject({ accepted: false, reason: "low_accuracy" });
    expect(await call(P.rider_ping, rider(r3, { lat: -15.44, lng: 28.30, accuracy: 10 }))).toMatchObject({ accepted: false, reason: "off_duty" });
    expect((await db.doc(`riderLocations/${r3}`).get()).exists).toBe(false); // off-shift position never stored
    expect((await db.collection("riderLocationHistory").where("riderId", "==", r1).get()).size).toBe(1);
  });

  it("on a delivery the throttle is 10 s", async () => {
    const now = Date.now();
    await db.doc(`riderLocations/${r1}`).update({ lastAcceptedAt: now - 12_000 });
    expect(await I.ingestPing(r1, { lat: -15.454, lng: 28.241, accuracyM: 8, heading: null, speed: 4 }, "on_delivery", now)).toMatchObject({ accepted: true, status: "on_delivery" });
    expect(await I.ingestPing(r1, { lat: -15.453, lng: 28.242, accuracyM: 8, heading: null, speed: 4 }, "on_delivery", now + 5_000)).toEqual({ accepted: false, reason: "throttled" });
    expect(await I.ingestPing(r1, { lat: -15.453, lng: 28.242, accuracyM: 8, heading: null, speed: 4 }, "on_delivery", now + 10_000)).toMatchObject({ accepted: true });
    expect((await db.collection("riderLocationHistory").where("riderId", "==", r1).get()).size).toBe(3); // every on-delivery ping kept
  });

  it("the sweeper turns silent riders who are no longer online offline without touching last_online_*; the map shows them grey at the last position", async () => {
    // Riders who are online stay online however long they are silent (until they tap Go offline): see riderOnline test.
    await db.doc(`riderPresence/${r1}`).set({ isOnline: false }, { merge: true });
    await I.ingestPing(r2, { lat: -15.44, lng: 28.315, accuracyM: 5, heading: null, speed: null }, "online", Date.now());
    const before = (await db.doc(`riderLocations/${r1}`).get()).data()!;
    await db.doc(`riderLocations/${r1}`).update({ lastSeenAt: (await import("firebase-admin/firestore")).Timestamp.fromMillis(Date.now() - 125_000) });
    const r = await I.sweepRiderLocations();
    expect(r.offline).toBeGreaterThanOrEqual(1);
    const after = (await db.doc(`riderLocations/${r1}`).get()).data()!;
    expect(after.status).toBe("offline"); expect(after.offlineReason).toBe("no_ping");
    for (const k of ["lastOnlineLat", "lastOnlineLng", "lastOnlineZoneId", "lat", "lng"]) expect(after[k]).toEqual(before[k]);
    expect(after.lastOnlineAt.toMillis()).toBe(before.lastOnlineAt.toMillis());
    expect((await db.doc(`riderLocations/${r2}`).get()).get("status")).toBe("online"); // still pinging

    const map = await call(A.admin_mapCity, admin("dispatcher", { cityId: "lusaka", status: "all" }));
    const a = map.riders.find((x: any) => x.rider_id === r1), b = map.riders.find((x: any) => x.rider_id === r2);
    expect(a).toMatchObject({ status: "offline", is_last_known: true, zone_id: "kanyama", lat: before.lastOnlineLat, lng: before.lastOnlineLng, name: "Kanyama Rider", phone_masked: "0961 ••• 483" });
    expect(a.last_online_at).toBe(before.lastOnlineAt.toDate().toISOString());
    expect(b).toMatchObject({ status: "online", is_last_known: false, zone_id: "woodlands", stale: false });
    expect(map.zones.find((z: any) => z.id === "kanyama")).toMatchObject({ rider_counts: { inactive: 1 }, boundary_geojson: { type: "Polygon" } });
    expect(JSON.stringify(map)).not.toContain("+260961665483"); // phone masked in the payload
    const act = await call(A.admin_mapCity, admin("operations", { cityId: "lusaka", status: "active" }));
    expect(act.riders.map((x: any) => x.rider_id)).toContain(r2);
    expect(act.riders.map((x: any) => x.rider_id)).not.toContain(r1);
    const inact = await call(A.admin_mapCity, admin("operations", { cityId: "lusaka", status: "inactive", zoneId: "kanyama" }));
    expect(inact.riders.map((x: any) => x.rider_id)).toEqual([r1]);

    // Explicit offline toggle keeps the position too; going online again re-activates on the next ping.
    await call((await import("../src/escrow")).rider_setPresence, rider(r2, { online: false })).catch(() => undefined);
    await I.markRiderOffline(r2, "toggle");
    expect((await db.doc(`riderLocations/${r2}`).get()).data()).toMatchObject({ status: "offline", lastOnlineZoneId: "woodlands", lat: -15.44 });
  });

  it("country view: clusters by default, individual riders in a bbox at zoom ≥ 10; hierarchy with counts", async () => {
    const c = await call(A.admin_mapCountry, admin("operations", { zoom: 6 }));
    expect(c.mode).toBe("clusters");
    expect(c.cities.find((x: any) => x.id === "lusaka").rider_counts.inactive).toBeGreaterThanOrEqual(2);
    expect(c.clusters.reduce((s: number, x: any) => s + x.count, 0)).toBeGreaterThanOrEqual(2);
    const z = await call(A.admin_mapCountry, admin("operations", { zoom: 12, bbox: "-15.5,28.2,-15.4,28.35" }));
    expect(z.mode).toBe("riders");
    expect(z.riders.map((x: any) => x.rider_id)).toEqual(expect.arrayContaining([r1, r2]));
    const h = await call(A.admin_geoHierarchy, admin("dispatcher"));
    const lusaka = h.provinces.find((p: any) => p.id === "lusaka-province").cities.find((x: any) => x.id === "lusaka");
    expect(lusaka.zones.length).toBeGreaterThanOrEqual(45);
    expect(lusaka.zones.find((x: any) => x.id === "kanyama").rider_counts.inactive).toBeGreaterThanOrEqual(1);
    const trail = await call(A.admin_riderTrail, admin("dispatcher", { riderId: r1, to: new Date(Date.now() + 60_000).toISOString() }));
    expect(trail.points.length).toBe(3); expect(trail.points[0]).toHaveLength(5);
  });

  it("only admins and dispatchers see locations; phone reveal is audited", async () => {
    await expect(call(A.admin_mapCity, { data: { cityId: "lusaka" }, auth: { uid: r1, token: { role: "RIDER" } }, rawRequest: {} })).rejects.toThrow(/Admin access/);
    await expect(call(A.admin_mapCity, admin("finance", { cityId: "lusaka" }))).rejects.toThrow(/can't do this/);
    const r = await call(A.admin_revealRiderPhone, admin("dispatcher", { riderId: r1 }));
    expect(r.msisdn).toBe("+260961665483");
    const logs = await db.collection("auditLogs").where("target", "==", `users/${r1}`).where("action", "==", "rider.phone_reveal").get();
    expect(logs.size).toBe(1);
  });

  it("zone edits: unique (city, slug), validated boundary", async () => {
    await expect(call(A.admin_geoSaveZone, admin("operations", { cityId: "lusaka", name: "Kanyama", type: "compound", lat: -15.46, lng: 28.24 }))).rejects.toThrow(/already has a zone/);
    // A centre outside Zambia is not refused: the zone gets an approximate point in Lusaka instead.
    const off = await call(A.admin_geoSaveZone, admin("operations", { cityId: "lusaka", name: "Nairobi", lat: -1.29, lng: 36.82, isActive: false }));
    expect(off).toMatchObject({ placed: "city_area", approximate: true });
    expect(off.centroid.lat).toBeGreaterThan(-16); expect(off.centroid.lat).toBeLessThan(-15); await db.doc(`zones/${off.id}`).delete();
    // Swapped latitude/longitude are corrected; a known Lusaka zone name with no centre uses the seed point.
    const sw = await call(A.admin_geoSaveZone, admin("operations", { cityId: "lusaka", name: "Swapped", lat: 28.3, lng: -15.4, isActive: false }));
    expect(sw).toMatchObject({ placed: "corrected", centroid: { lat: -15.4, lng: 28.3 } }); await db.doc(`zones/${sw.id}`).delete();
    const { id } = await call(A.admin_geoSaveZone, admin("operations", { cityId: "lusaka", name: "Mutendere East", type: "compound", lat: -15.43, lng: 28.37, radiusM: 1500 }));
    expect((await db.doc(`zones/${id}`).get()).data()).toMatchObject({ slug: "mutendere-east", radiusKm: 1.5, boundarySource: "centroid_radius", cityId: "lusaka" });
  });

  it("city view stays fast with 500 riders", async () => {
    const { Timestamp } = await import("firebase-admin/firestore");
    for (let i = 0; i < 500; i += 250) {
      const b = db.batch();
      for (let j = i; j < i + 250; j++) b.set(db.doc(`riderLocations/perf${T}_${j}`), { status: j % 3 ? "online" : "offline", cityId: "lusaka", zoneId: "kanyama",
        lat: -15.45 + (j % 50) / 1000, lng: 28.24, lastOnlineLat: -15.45, lastOnlineLng: 28.24, lastOnlineZoneId: "kanyama", lastSeenAt: Timestamp.now(), lastOnlineAt: Timestamp.now(), card: { name: `R${j}` } });
      await b.commit();
    }
    await call(A.admin_mapCity, admin("operations", { cityId: "lusaka" })); // warm the zone cache
    const t = performance.now();
    const m = await call(A.admin_mapCity, admin("operations", { cityId: "lusaka" }));
    const ms = performance.now() - t;
    expect(m.riders.length).toBeGreaterThanOrEqual(500);
    expect(ms).toBeLessThan(1500); // emulator; production target 500 ms (one indexed query, cached zones, no per-rider lookups)
    console.log(`admin_mapCity: ${m.riders.length} riders in ${ms.toFixed(0)} ms, payload ${(JSON.stringify(m).length / 1024).toFixed(0)} KB`);
  });
});
