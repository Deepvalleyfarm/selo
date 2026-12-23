/**
 * Places on the map: the first request for an area fetches OpenStreetMap data once and caches it; later requests use
 * the cache; if Overpass fails the cached copy is still returned; the daily cap stops fetching; it can be switched off.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let db: FirebaseFirestore.Firestore;
let P: typeof import("../src/places");
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const user = (data: Record<string, unknown>) => ({ data, auth: { uid: "placesUser", token: {} }, rawRequest: { headers: {} } });
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return e.code; } };
const OSM = { elements: [
  { type: "node", id: 11, lat: -12.81, lon: 28.21, tags: { amenity: "fuel", name: "Test Fuel" } },
  { type: "node", id: 12, lat: -12.82, lon: 28.22, tags: { tourism: "guest_house", name: "Test Lodge" } },
  { type: "node", id: 13, lat: -12.83, lon: 28.23, tags: { amenity: "restaurant", name: "Test Grill" } },
] };
let fetches = 0; let fail = false;
const fakeFetch = vi.fn(async (_u: string, init: any) => {
  fetches++;
  expect(String(init.body)).toContain("data=");
  if (fail) return new Response("busy", { status: 429 });
  return new Response(JSON.stringify(OSM), { status: 200 });
});

beforeAll(async () => {
  db = (await import("../src/config")).db;
  P = await import("../src/places");
  globalThis.fetch = fakeFetch as any;
});
beforeEach(async () => { fetches = 0; fail = false; await db.doc("config/places").delete(); });

describe("places_nearby", () => {
  it("needs a signed-in user and a valid point", async () => {
    expect(await errOf(call(P.places_nearby, { data: { lat: -12.8, lng: 28.2 }, rawRequest: { headers: {} } }))).toBe("unauthenticated");
    expect(await errOf(call(P.places_nearby, user({ lat: 200, lng: 28.2 })))).toBe("invalid-argument");
  });

  it("fetches an area once, then serves the cache; falls back to the cache when Overpass fails", async () => {
    const pt = { lat: -12.8123, lng: 28.2101 };
    const a = await call(P.places_nearby, user(pt));
    expect(fetches).toBe(1);
    expect(a.places.map((p: any) => p.cat).sort()).toEqual(["food", "fuel", "lodging"]);
    expect(a.attribution).toContain("OpenStreetMap");
    const b = await call(P.places_nearby, user({ lat: -12.8130, lng: 28.2110 }));
    expect(fetches).toBe(1);
    expect(b.places).toHaveLength(3);
    // cache expired + Overpass down → last copy, marked stale
    const key = (await import("../src/places-rules")).cellOf(pt.lat, pt.lng).key;
    await db.doc(`placesCells/${key}`).update({ fetchedAtMs: 0 });
    fail = true;
    const c = await call(P.places_nearby, user(pt));
    expect(fetches).toBe(1 + 1);
    expect(c.places).toHaveLength(3); expect(c.stale).toBe(true);
  });

  it("stops fetching at the daily cap and can be switched off", async () => {
    await db.doc("config/places").set({ dailyFetchCap: 0 });
    const r = await call(P.places_nearby, user({ lat: 10.5, lng: 10.5 }));
    expect(fetches).toBe(0); expect(r.places).toEqual([]); expect(r.unavailable).toBe(true);
    await db.doc("config/places").set({ enabled: false });
    const off = await call(P.places_nearby, user({ lat: 10.5, lng: 10.5 }));
    expect(off.off).toBe(true); expect(fetches).toBe(0);
  });
});
