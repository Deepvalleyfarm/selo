/** SeloNav against the Firestore emulator: rider trails become road tiles, pricing uses them, delivered doors are learned. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { describe, expect, it } from "vitest";

const drive = (lat: number, lng: number, dLat: number, dLng: number, n: number, t0: number) =>
  Array.from({ length: n }, (_, i) => ({ lat: lat + dLat * i, lng: lng + dLng * i, t: t0 + i * 3000, acc: 8 }));

describe("SeloNav", () => {
  it("learns streets from job trails and routes on them before calling Google", async () => {
    const N = await import("../src/nav/selonav");
    const base = { lat: -15.401 + Math.random() * 0.002, lng: 28.311 };
    const east = drive(base.lat, base.lng, 0, 0.00023, 70, 0), corner = east[east.length - 1];
    const north = drive(corner.lat, corner.lng, 0.00023, 0, 50, 210_000);
    for (let i = 0; i < 3; i++) { expect(await N.ingestTrail(east)).toBeGreaterThan(0); expect(await N.ingestTrail(north)).toBeGreaterThan(0); }
    const to = north[north.length - 1];
    const r = await N.learnedRouteBetween(base, to);
    expect(r).not.toBeNull();
    expect(r!.distanceM).toBeGreaterThan(2500); expect(r!.distanceM).toBeLessThan(3600);
    const { routeDistance } = await import("../src/geo");
    const d = await routeDistance(base, to);
    expect(d).toMatchObject({ source: "selonav", approximate: false });
  });
  it("a delivered door goes into the shared address store, and repeat deliveries verify it", async () => {
    const N = await import("../src/nav/selonav");
    const { db } = await import("../src/config");
    const at = { lat: -15.4312 + Math.random() * 0.0005, lng: 28.3005 };
    const id = await N.learnPlace(at, "delivered", "Plot 9 Kabwata", "Plot 9, Kabwata, Lusaka");
    const again = await N.learnPlace({ lat: at.lat + 0.00005, lng: at.lng }, "delivered", "Plot 9 Kabwata", "Plot 9, Kabwata, Lusaka");
    expect(again).toBe(id);
    const a = (await db.doc(`addresses/${id}`).get()).data()!;
    expect(a).toMatchObject({ source: "delivered", verified: { delivered: 2, n: 2 } });
    const { autocomplete } = await import("../src/geo");
    const s = await autocomplete("Plot 9 Kab", "test", "lusaka");
    expect(s.suggestions.some((x) => x.id === `addr:${id}`)).toBe(true);
  });
});
