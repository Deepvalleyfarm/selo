import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Links customers are sent: /t/ (parcel tracking) and /r/ (shared trips and receipts). */
const rows: Record<string, Record<string, any>[]> = {};
vi.mock("../src/config", async (orig) => ({ ...(await orig<object>()), db: {
  collection: (c: string) => ({ where: (k: string, _op: string, v: unknown) => ({ limit: () => ({ get: async () => {
    const docs = (rows[c] ?? []).filter((r) => r[k] === v).map((r) => ({ id: r.id, data: () => r })); return { docs, empty: !docs.length };
  } }) }) }),
  doc: () => ({ get: async () => ({ exists: false, data: () => undefined, get: () => undefined }) }),
} }));

const rewrites = JSON.parse(readFileSync(join(__dirname, "../../firebase.json"), "utf8")).hosting.rewrites as { source: string; function?: { functionId: string } }[];
async function open(fn: any, path: string) {
  const out = { code: 200, body: "", headers: {} as Record<string, string> };
  const res: any = { status: (c: number) => { out.code = c; return res; }, set: (k: string, v: string) => { out.headers[k] = v; return res; }, send: (b: string) => { out.body = b; return res; } };
  await fn.run?.({ path, query: {} }, res) ?? await fn({ path, query: {}, headers: {}, method: "GET", on() {} }, Object.assign(res, { on() {}, getHeader() {}, setHeader() {} }));
  return out;
}
const trip = (o = {}) => ({ id: "T1", shareToken: "tripTokenAAAAAAA", status: "IN_PROGRESS", passengerName: "Test Passenger", pickup: { label: "Manda Hill" }, dropoff: { label: "Arcades" }, countryCode: "ZM", timeline: {}, ...o });

describe("public links", () => {
  beforeEach(() => {
    rows.trips = [trip()];
    rows.receipts = [{ id: "r1", token: "rcptTokenAAAAAAA", number: "SNC-R-TEST", issuerNote: "", lines: [], totalNgwee: 1000, currency: "ZMW" }];
  });
  it("no two pages claim the same address, and tracking links reach the tracking page", () => {
    const src = rewrites.map((r) => r.source);
    expect(src.filter((s, i) => src.indexOf(s) !== i)).toEqual([]);
    expect(rewrites.find((r) => r.source === "/t{,/**}")?.function?.functionId).toBe("parcel_track");
    expect(rewrites.find((r) => r.source === "/r/**")?.function?.functionId).toBe("trip_view");
    expect(src.at(-1)).toBe("**");
  });
  it("/r/ opens a shared trip, a receipt, or says the link isn't valid", async () => {
    const { trip_view } = await import("../src/trips");
    const t = await open(trip_view, "/r/tripTokenAAAAAAA");
    expect([t.code, t.body.includes("Test Passenger")]).toEqual([200, true]);
    const r = await open(trip_view, "/r/rcptTokenAAAAAAA");
    expect([r.code, r.body.includes("Receipt SNC-R-TEST")]).toEqual([200, true]);
    expect((await open(trip_view, "/r/nothing")).code).toBe(404);
    expect((await open(trip_view, "/r/")).code).toBe(404);
  });
  it("a trip that ended more than 6 hours ago stays closed", async () => {
    rows.trips = [trip({ status: "COMPLETED", timeline: { COMPLETED: { toMillis: () => Date.now() - 7 * 3_600_000 } } })];
    const { trip_view } = await import("../src/trips");
    const t = await open(trip_view, "/r/tripTokenAAAAAAA");
    expect([t.code, t.body.includes("Test Passenger")]).toEqual([404, false]);
  });
}, 60_000);
