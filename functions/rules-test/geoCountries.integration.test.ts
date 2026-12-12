/** Zones & cities set-up per country: Country › main cities › zones, against the Firestore emulator. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
process.env.SELO_RTDB_OFF = "1";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let C: typeof import("../src/geozones/countries"), A: typeof import("../src/geozones/admin"), ST: typeof import("../src/geozones/store"),
  L: typeof import("../src/country/local");
const T = Date.now().toString(36);
const XG = "XG";
const admin = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `adm-${role}`, token: { admin: role } }, rawRequest: { ip: "1.1.1.1" } });
const call = (fn: unknown, req: unknown) => (fn as any).run(req);

beforeAll(async () => {
  db = (await import("../src/config")).db;
  C = await import("../src/geozones/countries"); A = await import("../src/geozones/admin"); ST = await import("../src/geozones/store");
  L = await import("../src/country/local");
  // Countries come from the Global Franchise Control Centre; a planning launch country and a test country with no catalogue.
  await db.doc("countries/NA").set({ code: "NA", name: "Namibia", currency: "NAD", precision: 2, callingCode: "+264", timezone: "Africa/Windhoek", language: "en", operatingStatus: "planning" }, { merge: true });
  await db.doc(`countries/${XG}`).set({ code: XG, name: "XG-land", currency: "ZMW", precision: 2, operatingStatus: "planning" }, { merge: true });
  // Anything stored (another suite, or this marker) means the gazetteer stand-in is no longer used.
  await db.doc(`geoProvinces/xg-marker-${T}`).set({ name: "Marker", slug: `xg-marker-${T}`, countryCode: XG, centroid: { lat: -40, lng: -20 }, isActive: false });
  await db.doc(`geoCities/xg-marker-${T}`).set({ provinceId: `xg-marker-${T}`, name: `Marker ${T}`, slug: `xg-marker-${T}`, centroid: { lat: -40, lng: -20 }, radiusM: 5000, isActive: false });
  ST._resetGeoCache();
});

describe("Country › City › Zone", () => {
  it("lists Zambia first, then the countries set up in the GFCC", async () => {
    const r = await call(C.admin_geoCountries, admin("dispatcher"));
    expect(r.countries[0]).toMatchObject({ code: "ZM", name: "Zambia", main_cities: 20 });
    expect(r.countries.find((c: any) => c.code === "NA")).toMatchObject({ name: "Namibia", operating_status: "planning", main_cities: 7, cities_listed: 7 });
    expect(r.countries.some((c: any) => c.code === XG)).toBe(true);
  });

  it("pre-populates a country's main cities without writing anything", async () => {
    const r = await call(C.admin_geoCountry, admin("dispatcher", { countryCode: "NA" }));
    expect(r.country).toMatchObject({ code: "NA", name: "Namibia" });
    expect(r.cities.map((c: any) => c.name).slice(0, 3)).toEqual(["Windhoek", "Walvis Bay", "Swakopmund"]);
    expect(r.cities[0]).toMatchObject({ id: null, key: "na-windhoek", set_up: false, is_active: false, zones: [] });
    expect((await db.doc("geoCities/na-windhoek").get()).exists).toBe(false);
    const zm = await call(C.admin_geoCountry, admin("dispatcher", { countryCode: "ZM" }));
    expect(zm.cities.map((c: any) => c.name)).toEqual(expect.arrayContaining(["Lusaka", "Kitwe", "Solwezi", "Mkushi"]));
    expect(zm.cities.find((c: any) => c.name === "Solwezi").suggestions).toContain("Kabitaka");
    await expect(call(C.admin_geoCountry, admin("dispatcher", { countryCode: "QQ" }))).rejects.toThrow(/Countries & tax/);
  });

  it("adds a main city (inactive), then zones; the city goes live with its first active zone", async () => {
    await expect(call(C.admin_geoCityAdd, admin("dispatcher", { countryCode: "NA", key: "na-windhoek" }))).rejects.toThrow(/can't do this/);
    const add = await call(C.admin_geoCityAdd, admin("operations", { countryCode: "NA", key: "na-windhoek" }));
    expect(add).toMatchObject({ id: "na-windhoek", created: true, name: "Windhoek" });
    expect(await call(C.admin_geoCityAdd, admin("operations", { countryCode: "NA", name: "windhoek" }))).toMatchObject({ id: "na-windhoek", created: false });
    expect((await db.doc("geoCities/na-windhoek").get()).data()).toMatchObject({ provinceId: "na-khomas", countryCode: "NA", isActive: false, source: "catalogue", radiusM: 14_000 });
    expect((await db.doc("geoProvinces/na-khomas").get()).data()).toMatchObject({ countryCode: "NA", name: "Khomas", isActive: false });

    // No centre typed and Maps is off in the emulator: a point in Windhoek's area is picked and the zone is activated.
    const auto = await call(A.admin_geoSaveZone, admin("operations", { cityId: "na-windhoek", name: "Olympia", type: "suburb" }));
    expect(auto).toMatchObject({ placed: "city_area", approximate: true });
    const windhoek = { centroid: (await db.doc("geoCities/na-windhoek").get()).get("centroid"), radiusM: 14_000 };
    expect(C.nearCity(auto.centroid, windhoek)).toBe(true);
    expect((await db.doc(`zones/${auto.id}`).get()).data()).toMatchObject({ isActive: true, centreApproximate: true });
    // A typed centre far from the city is replaced by a point in the city, never refused.
    const far = await call(A.admin_geoSaveZone, admin("operations", { cityId: "na-windhoek", name: "Far away", lat: -22.95, lng: 14.5 }));
    expect(far.placed).toBe("city_area"); expect(far.note).toMatch(/isn't in Windhoek/); expect(C.nearCity(far.centroid, windhoek)).toBe(true);
    // A missing minus sign is fixed.
    const slip = await call(A.admin_geoSaveZone, admin("operations", { cityId: "na-windhoek", name: "Eros", lat: 22.56, lng: 17.09 }));
    expect(slip).toMatchObject({ placed: "corrected", centroid: { lat: -22.56, lng: 17.09 } });
    for (const id of [auto.id, far.id, slip.id]) await db.doc(`zones/${id}`).delete();
    const z = await call(A.admin_geoSaveZone, admin("operations", { cityId: "na-windhoek", name: "Klein Windhoek", type: "suburb", lat: -22.57, lng: 17.10 }));
    expect(z.found).toBe(false);
    expect((await db.doc(`zones/${z.id}`).get()).data()).toMatchObject({ cityId: "na-windhoek", provinceId: "na-khomas", isActive: true, centreApproximate: false });
    expect((await db.doc("geoCities/na-windhoek").get()).get("isActive")).toBe(true);
    expect((await db.doc("geoProvinces/na-khomas").get()).get("isActive")).toBe(true);

    const view = await call(C.admin_geoCountry, admin("dispatcher", { countryCode: "NA" }));
    expect(view.cities[0]).toMatchObject({ id: "na-windhoek", set_up: true, is_active: true });
    expect(view.cities[0].zones.map((x: any) => x.name)).toEqual(["Klein Windhoek"]);
    // Riders & live map: picking Namibia lists Namibia's cities only, Windhoek activated, exactly as on Zones & cities.
    const h = await call(A.admin_geoHierarchy, admin("dispatcher", { countryCode: "NA" }));
    const hc = h.provinces.flatMap((p: any) => p.cities);
    expect(h.country).toMatchObject({ code: "NA", name: "Namibia" });
    expect(hc.every((c: any) => c.country_code === "NA")).toBe(true);
    expect(hc.find((c: any) => c.id === "na-windhoek")).toMatchObject({ is_active: true });
    expect(hc.some((c: any) => c.id === "lusaka")).toBe(false);
    // The city is now a service city of Namibia (parcels, logistics), with the zone as its neighbourhood.
    ST._resetGeoCache();
    expect((await L.serviceCities("NA")).find((c) => c.id === "na-windhoek")?.neighbourhoods).toEqual(["Klein Windhoek"]);

    // Deactivating the last active zone takes the city (and its region) out of service again.
    await call(A.admin_geoSaveZone, admin("operations", { id: z.id, cityId: "na-windhoek", name: "Klein Windhoek", type: "suburb", lat: -22.57, lng: 17.10, isActive: false }));
    expect((await db.doc("geoCities/na-windhoek").get()).get("isActive")).toBe(false);
    expect((await db.doc("geoProvinces/na-khomas").get()).get("isActive")).toBe(false);
  });

  it("adds a city that isn't in the catalogue, with its centre", async () => {
    await expect(call(C.admin_geoCityAdd, admin("operations", { countryCode: XG, name: `Newtown ${T}` }))).rejects.toThrow(/Enter its centre/);
    const r = await call(C.admin_geoCityAdd, admin("operations", { countryCode: XG, name: `Newtown ${T}`, region: "North", lat: -41, lng: -21, radiusKm: 6 }));
    expect(r.id).toBe(`xg-newtown-${T}`);
    expect((await db.doc(`geoCities/${r.id}`).get()).data()).toMatchObject({ provinceId: "xg-north", radiusM: 6000, source: "manual" });
    const view = await call(C.admin_geoCountry, admin("operations", { countryCode: XG }));
    expect(view.cities.map((c: any) => c.name)).toContain(`Newtown ${T}`);
    const logs = await db.collection("auditLogs").where("target", "==", `geoCities/${r.id}`).get();
    expect(logs.docs.map((d) => d.get("action"))).toEqual(["geo.city_add"]);
  });

  it("area-limited admins see only their country", async () => {
    await db.doc("admins/adm-scoped-na").set({ role: "operations", scope: ["country:NA"] });
    const scoped = (data: Record<string, unknown> = {}) => ({ data, auth: { uid: "adm-scoped-na", token: { admin: "operations", adminScoped: true } }, rawRequest: {} });
    const r = await call(C.admin_geoCountries, scoped());
    expect(r.countries.map((c: any) => c.code)).toEqual(["NA"]);
    await expect(call(C.admin_geoCountry, scoped({ countryCode: XG }))).rejects.toThrow(/access/);
  });

  it("pick lists: any admin role gets the platform's countries, cities and zones; area-limited admins only theirs", async () => {
    const r = await call(C.admin_geoOptions, admin("finance"));
    expect(r.countries[0]).toMatchObject({ code: "ZM", name: "Zambia", currency: "ZMW" });
    expect(r.countries.find((c: any) => c.code === "NA")).toMatchObject({ name: "Namibia", currency: "NAD" });
    expect(r.cities.find((c: any) => c.name === `Marker ${T}`)).toMatchObject({ country_code: XG, is_active: false, zones: [] });
    const scoped = { data: {}, auth: { uid: "adm-scoped-na", token: { admin: "compliance", adminScoped: true } }, rawRequest: {} };
    await db.doc("admins/adm-scoped-na").set({ role: "compliance", scope: ["country:NA"] });
    const s = await call(C.admin_geoOptions, scoped);
    expect(s.cities.every((c: any) => c.country_code === "NA")).toBe(true);
    expect(s.countries.every((c: any) => c.code === "NA")).toBe(true);
    await expect(call(C.admin_geoOptions, { data: {}, auth: { uid: "u1", token: {} }, rawRequest: {} })).rejects.toThrow(/Admin/);
  });
});
