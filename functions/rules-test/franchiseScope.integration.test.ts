/**
 * Franchise Phase 3 — geographic admin scopes, tested with direct API calls (not the UI):
 *   - a Super Admin grants an area-limited role; the scope is validated, stored, audited and set as a claim;
 *   - an area-limited admin is refused by every endpoint that doesn't filter by area (default-deny);
 *   - scope-aware endpoints (live map, rider trail/phone, demand, delivery economics) only return the admin's area;
 *   - Firestore rules refuse their direct client reads;
 *   - a global admin of the same role is unaffected.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { Timestamp } from "firebase-admin/firestore";

vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, get: async () => ({ val: () => null }) }) }) }));

let db: FirebaseFirestore.Firestore;
let env: RulesTestEnvironment;
const T = Date.now().toString(36);
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const SUPER = { uid: `sa-${T}`, token: { admin: "super_admin", email: "sa@test" } };
const scopedUid = `kafue-ops-${T}`;
const scoped = (data: Record<string, unknown> = {}) => ({ data, auth: { uid: scopedUid, token: { admin: "operations", email: "kafue@test", adminScoped: true } }, rawRequest: {} });
const globalOps = (data: Record<string, unknown> = {}) => ({ data, auth: { uid: `ops-${T}`, token: { admin: "operations", email: "ops@test" } }, rawRequest: {} });
const riderIn = `rIn-${T}`, riderOut = `rOut-${T}`;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  // A small hierarchy: Lusaka province with Lusaka and Kafue; Copperbelt with Ndola.
  await db.doc("geoProvinces/t-lusaka-province").set({ name: "Lusaka Province", slug: "t-lusaka-province", countryCode: "ZM", centroid: { lat: -15.4, lng: 28.3 }, isActive: true });
  await db.doc("geoProvinces/t-copperbelt").set({ name: "Copperbelt", slug: "t-copperbelt", countryCode: "ZM", centroid: { lat: -12.9, lng: 28.6 }, isActive: true });
  for (const [id, p, lat, lng] of [["t-kafue", "t-lusaka-province", -15.77, 28.18], ["t-ndola", "t-copperbelt", -12.96, 28.64]] as const)
    await db.doc(`geoCities/${id}`).set({ provinceId: p, name: id, slug: id, centroid: { lat, lng }, radiusM: 15000, defaultZoom: 12, isActive: true });
  await db.doc("zones/t-kafue-town").set({ cityId: "t-kafue", provinceId: "t-lusaka-province", name: "Kafue Town", slug: "t-kafue-town", type: "suburb",
    centroid: { lat: -15.77, lng: 28.18 }, centre: { lat: -15.77, lng: 28.18 }, radiusM: 4000, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  const now = Timestamp.now();
  await db.doc(`riderLocations/${riderIn}`).set({ lat: -15.771, lng: 28.181, status: "online", cityId: "t-kafue", zoneId: "t-kafue-town", updatedAt: now, lastSeenAt: now });
  await db.doc(`riderLocations/${riderOut}`).set({ lat: -12.961, lng: 28.641, status: "online", cityId: "t-ndola", zoneId: null, updatedAt: now, lastSeenAt: now });
  for (const u of [riderIn, riderOut]) await db.doc(`users/${u}`).set({ role: "RIDER", fullName: u, msisdn: "+260970000000", accountStatus: "ACTIVE" });
  env = await initializeTestEnvironment({ projectId: "demo-selo", firestore: { rules: readFileSync("../firebase/firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 } });
});
afterAll(async () => { await env?.cleanup(); });

describe("granting an area-limited role", () => {
  it("only a Super Admin grants it; unknown areas and a scoped Super Admin are refused", async () => {
    const A = await import("../src/admin");
    const req = (auth: any, data: any) => ({ data, auth, rawRequest: {} });
    const email = `kafue-${T}@test`;
    expect((await errOf(call(A.admin_setRole, req({ uid: "x", token: { admin: "operations" } }, { email, role: "operations", scope: ["city:t-kafue"] }))))?.code).toBe("permission-denied");
    expect((await errOf(call(A.admin_setRole, req(SUPER, { email, role: "operations", scope: ["city:atlantis"] }))))?.code).toBe("invalid-argument");
    expect((await errOf(call(A.admin_setRole, req(SUPER, { email, role: "super_admin", scope: ["city:t-kafue"] }))))?.code).toBe("invalid-argument");
    await call(A.admin_setRole, req(SUPER, { email, role: "operations", scope: ["city:t-kafue"] }));
    const { getAuth } = await import("firebase-admin/auth");
    const u = await getAuth().getUserByEmail(email);
    expect(u.customClaims).toMatchObject({ admin: "operations", adminScoped: true });
    expect((await db.doc(`admins/${u.uid}`).get()).get("scope")).toEqual(["city:t-kafue"]);
    const audit = await db.collection("auditLogs").where("action", "==", "admin.set_role").where("target", "==", `admins/${u.uid}`).get();
    expect(audit.size).toBeGreaterThanOrEqual(1);
    // removing the limit clears the claim
    await call(A.admin_setRole, req(SUPER, { email, role: "operations" }));
    expect((await getAuth().getUser(u.uid)).customClaims?.adminScoped).toBeUndefined();
    await db.doc(`admins/${scopedUid}`).set({ email: "kafue@test", role: "operations", scope: ["city:t-kafue"] });
  });
});

describe("default-deny: endpoints that don't filter by area refuse area-limited admins", () => {
  it("config, tariffs, broadcasts and role changes are refused; the same role without a scope is allowed", async () => {
    const A = await import("../src/admin");
    const Tf = await import("../src/tariffs-admin");
    for (const [fn, data] of [[A.admin_updateConfig, { changes: { deliveryBaseFee: 99 } }], [Tf.admin_tariffs, {}], [A.admin_broadcasts, {}]] as const)
      expect((await errOf(call(fn, scoped(data as any))))?.code).toBe("permission-denied");
    expect((await errOf(call(Tf.admin_tariffs, globalOps())))).toBeNull();
  });
});

describe("scope-aware endpoints return only the admin's area", () => {
  it("hierarchy lists only Kafue", async () => {
    const G = await import("../src/geozones/admin");
    const h = await call(G.admin_geoHierarchy, scoped());
    const cities = h.provinces.flatMap((p: any) => p.cities.map((c: any) => c.id));
    expect(cities).toContain("t-kafue");
    expect(cities).not.toContain("t-ndola");
    const all = await call(G.admin_geoHierarchy, globalOps());
    expect(all.provinces.flatMap((p: any) => p.cities.map((c: any) => c.id))).toContain("t-ndola");
  });
  it("city map: own city works, another city is refused", async () => {
    const G = await import("../src/geozones/admin");
    const r = await call(G.admin_mapCity, scoped({ cityId: "t-kafue", status: "all" }));
    expect(r.riders.map((x: any) => x.id ?? x.rider_id)).toContain(riderIn);
    expect((await errOf(call(G.admin_mapCity, scoped({ cityId: "t-ndola" }))))?.code).toBe("permission-denied");
  });
  it("rider trail and phone reveal: in-area rider allowed, out-of-area rider refused", async () => {
    const G = await import("../src/geozones/admin");
    expect((await call(G.admin_revealRiderPhone, scoped({ riderId: riderIn }))).msisdn).toBe("+260970000000");
    expect((await errOf(call(G.admin_revealRiderPhone, scoped({ riderId: riderOut }))))?.code).toBe("permission-denied");
    expect((await errOf(call(G.admin_riderTrail, scoped({ riderId: riderOut }))))?.code).toBe("permission-denied");
    expect(await errOf(call(G.admin_riderTrail, scoped({ riderId: riderIn })))).toBeNull();
  });
  it("a claim without a scope on record sees nothing", async () => {
    const G = await import("../src/geozones/admin");
    const ghost = { data: { cityId: "t-kafue" }, auth: { uid: `ghost-${T}`, token: { admin: "operations", adminScoped: true } }, rawRequest: {} };
    expect((await errOf(call(G.admin_mapCity, ghost)))?.code).toBe("permission-denied");
  });
  it("delivery economics is filtered to the area", async () => {
    const Tf = await import("../src/tariffs-admin");
    const r = await call(Tf.admin_deliveryEconomics, scoped({}));
    expect(r.cities.every((c: string) => c === "t-kafue")).toBe(true);
  });
});

describe("Firestore rules", () => {
  it("an area-limited admin can't read collections directly; a global admin can", async () => {
    await env.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(`orders/scope-${T}`).set({ buyerUid: "b", sellerUid: "s" }); });
    const lim = env.authenticatedContext(scopedUid, { admin: "operations", adminScoped: true }).firestore();
    const glob = env.authenticatedContext(`g-${T}`, { admin: "operations" }).firestore();
    await assertFails(lim.doc(`orders/scope-${T}`).get());
    await assertSucceeds(glob.doc(`orders/scope-${T}`).get());
  });
});
