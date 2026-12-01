/** SeloNav: learning streets from rider trails and routing on them. */
import { describe, expect, it } from "vitest";
import { buildGraph, cleanTrail, learnedRoute, tileUpdates, tilesFor, trailToGraph, type Fix, type Tile } from "../src/nav/selonav-core";

// A rider driving east along one street then north along another (Lusaka), a fix every ~25 m at ~30 km/h.
function drive(from: { lat: number; lng: number }, dLat: number, dLng: number, n: number, t0 = 0): Fix[] {
  return Array.from({ length: n }, (_, i) => ({ lat: from.lat + dLat * i, lng: from.lng + dLng * i, t: t0 + i * 3000, acc: 8 }));
}
const A = { lat: -15.42, lng: 28.28 };
const east = drive(A, 0, 0.00023, 80);                 // ~2 km east
const corner = east[east.length - 1];
const north = drive(corner, 0.00023, 0, 60, 240_000);    // ~1.5 km north

function learn(trails: Fix[][]): Tile[] {
  const tiles = new Map<string, Tile>();
  for (const tr of trails) {
    const { edges, nodes } = trailToGraph(cleanTrail(tr));
    for (const [k, t] of tileUpdates(edges, nodes)) {
      const cur = tiles.get(k) ?? { n: {}, e: {} };
      for (const [c, x] of Object.entries(t.n!)) { const y = cur.n![c] ?? { c: 0, la: 0, lo: 0 }; cur.n![c] = { c: y.c + x.c, la: y.la + x.la, lo: y.lo + x.lo }; }
      for (const [c, x] of Object.entries(t.e!)) { const y = cur.e![c] ?? { c: 0, m: 0, s: 0 }; cur.e![c] = { c: y.c + x.c, m: y.m + x.m, s: y.s + x.s }; }
      tiles.set(k, cur);
    }
  }
  return [...tiles.values()];
}

describe("SeloNav learning", () => {
  it("drops inaccurate fixes, duplicates and GPS jumps", () => {
    const t = cleanTrail([{ lat: -15.42, lng: 28.28, t: 0, acc: 5 }, { lat: -15.42, lng: 28.28, t: 1000, acc: 5 }, { lat: -15.5, lng: 28.4, t: 2000, acc: 5 },
      { lat: -15.4202, lng: 28.2802, t: 6000, acc: 80 }, { lat: -15.4203, lng: 28.2803, t: 8000, acc: 6 }]);
    expect(t).toHaveLength(2);
  });
  it("turns a trail into connected street cells with lengths and times", () => {
    const { edges, nodes } = trailToGraph(cleanTrail(east));
    expect(edges.length).toBeGreaterThan(10);
    const metres = edges.reduce((s, e) => s + e.m, 0);
    expect(metres).toBeGreaterThan(1700); expect(metres).toBeLessThan(2300);
    expect(nodes.length).toBe(edges.length + 1);
  });
  it("routes along streets riders have driven, with their real travel time", () => {
    const g = buildGraph(learn([east, north, east, north, east, north]));
    const to = north[north.length - 1];
    const r = learnedRoute(g, A, to)!;
    expect(r).not.toBeNull();
    expect(r.distanceM).toBeGreaterThan(3200); expect(r.distanceM).toBeLessThan(4200); // L-shaped: ~2 km + ~1.5 km, not the 2.5 km diagonal
    expect(r.durationS).toBeGreaterThan(300); expect(r.durationS).toBeLessThan(700);  // observed ~30 km/h
    expect(r.confidence).toBeGreaterThan(0.9);
  });
  it("doesn't guess where riders have never been", () => {
    const g = buildGraph(learn([east]));
    expect(learnedRoute(g, A, { lat: -15.38, lng: 28.33 })).toBeNull();
  });
  it("a city trip needs only a few tiles", () => {
    expect(tilesFor(A, { lat: -15.38, lng: 28.33 }).length).toBeLessThanOrEqual(30);
  });
});
