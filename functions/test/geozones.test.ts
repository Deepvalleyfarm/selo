import { describe, expect, it } from "vitest";
import { acceptPing, buildIndex, clusterPoints, looseName, mapStatus, normaliseName, parseBbox, pointInGeometry, resolveZone, validateGeometry,
  type GeoCity, type GeoZone, type Geometry } from "../src/geozones/core";

const square = (lat: number, lng: number, d: number): Geometry => ({ type: "Polygon", coordinates: [[[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]] });
const zone = (id: string, lat: number, lng: number, extra: Partial<GeoZone> = {}): GeoZone =>
  ({ id, cityId: "lusaka", name: id, slug: id, type: "compound", centroid: { lat, lng }, radiusM: 2000, boundary: null, boundarySource: "centroid_radius", isActive: true, ...extra });
const lusaka: GeoCity = { id: "lusaka", provinceId: "lusaka-province", name: "Lusaka", slug: "lusaka", centroid: { lat: -15.4167, lng: 28.2833 }, radiusM: 18_000, defaultZoom: 12, isActive: true };

describe("resolveZone", () => {
  const idx = buildIndex([
    zone("kanyama", -15.46, 28.24),
    zone("chawama", -15.47, 28.27),
    zone("big", -15.40, 28.30, { boundary: square(-15.40, 28.30, 0.03), boundarySource: "osm" }),
    zone("small", -15.40, 28.30, { boundary: square(-15.40, 28.30, 0.01), boundarySource: "osm" }),
    zone("off", -15.50, 28.20, { isActive: false }),
  ], [lusaka]);

  it("inside a polygon; overlapping polygons → the smallest", () => {
    expect(resolveZone(idx, -15.40, 28.30)).toEqual({ zoneId: "small", cityId: "lusaka", method: "polygon" });
    expect(resolveZone(idx, -15.42, 28.32)).toEqual({ zoneId: "big", cityId: "lusaka", method: "polygon" });
  });
  it("a point exactly on a boundary edge belongs to the zone", () => {
    expect(resolveZone(idx, -15.37, 28.30)?.zoneId).toBe("big"); // top edge of "big"
    expect(pointInGeometry({ lat: -15.41, lng: 28.31 }, square(-15.40, 28.30, 0.01))).toBe(true); // corner
  });
  it("centroid fallback: nearest centroid within its radius (a rider pinging from Kanyama)", () => {
    expect(resolveZone(idx, -15.462, 28.243)).toEqual({ zoneId: "kanyama", cityId: "lusaka", method: "radius" });
    expect(resolveZone(idx, -15.466, 28.262)?.zoneId).toBe("chawama"); // between the two, nearer Chawama
  });
  it("inside the city but in no zone → city only; inactive zones are ignored", () => {
    expect(resolveZone(idx, -15.50, 28.20)).toEqual({ zoneId: null, cityId: "lusaka", method: "city" });
  });
  it("outside every city → null (Outside service area)", () => {
    expect(resolveZone(idx, -12.8, 28.2)).toBeNull();
  });
});

describe("polygon validation", () => {
  it("accepts a closed square inside Zambia", () => { expect(validateGeometry(square(-15.4, 28.3, 0.01)).ok).toBe(true); });
  it("rejects open rings, bow-ties, tiny rings, points outside Zambia and non-polygons", () => {
    const open = { type: "Polygon", coordinates: [[[28.3, -15.4], [28.31, -15.4], [28.31, -15.41], [28.3, -15.41]]] };
    const bowtie = { type: "Polygon", coordinates: [[[28.3, -15.4], [28.32, -15.42], [28.32, -15.4], [28.3, -15.42], [28.3, -15.4]]] };
    const tri = { type: "Polygon", coordinates: [[[28.3, -15.4], [28.31, -15.4], [28.3, -15.4]]] };
    const reasons = [open, bowtie, tri, square(-1.29, 36.82, 0.01), { type: "Point", coordinates: [28.3, -15.4] }].map((g) => (validateGeometry(g) as any).reason);
    expect(reasons).toEqual(["ring is not closed", "ring intersects itself", "ring has fewer than 4 positions", expect.stringMatching(/outside Zambia/), "not a Polygon or MultiPolygon"]);
  });
});

describe("names, pings, clusters", () => {
  it("normalises names for matching", () => {
    expect(normaliseName("Ng'ombe")).toBe("ngombe"); expect(normaliseName("NG’OMBE")).toBe("ngombe");
    expect(looseName("Kanyama Compound")).toBe(looseName("Kanyama")); expect(looseName("Rhodes Park")).toBe("rhodespark");
  });
  it("throttles: 10 s on a delivery, 30 s online (with a few seconds' grace for jitter)", () => {
    const t = 1_000_000;
    expect(acceptPing(null, t, "online")).toBe(true);
    expect(acceptPing(t, t + 20_000, "online")).toBe(false);
    expect(acceptPing(t, t + 28_000, "online")).toBe(true);
    expect(acceptPing(t, t + 5_000, "on_delivery")).toBe(false);
    expect(acceptPing(t, t + 8_000, "on_delivery")).toBe(true);
  });
  it("status from presence", () => {
    expect([mapStatus({ isOnline: true, activeCount: 1 }), mapStatus({ isOnline: true }), mapStatus({ isOnline: false }), mapStatus(undefined)]).toEqual(["on_delivery", "online", "offline", "offline"]);
  });
  it("clusters by zoom with status counts", () => {
    const pts = [{ id: "a", lat: -15.41, lng: 28.28, status: "online" as const }, { id: "b", lat: -15.412, lng: 28.281, status: "offline" as const }, { id: "c", lat: -12.8, lng: 28.2, status: "on_delivery" as const }];
    const low = clusterPoints(pts, 6);
    expect(low).toHaveLength(2);
    expect(low.find((c) => c.count === 2)).toMatchObject({ active: 1, inactive: 1, on_delivery: 0 });
    expect(clusterPoints(pts, 17)).toHaveLength(3);
    expect(parseBbox("-15.5,28.1,-15.3,28.4")).toEqual({ south: -15.5, west: 28.1, north: -15.3, east: 28.4 });
    expect(parseBbox("1,2,3")).toBeNull();
  });
});
