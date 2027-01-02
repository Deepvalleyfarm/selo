import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rows: [] as any[], updates: [] as any[], byPlace: vi.fn(), byPin: vi.fn(), ac: vi.fn() }));
vi.mock("../src/config", async (orig) => {
  const snap = (r: any) => ({ id: r.id, get: (k: string) => r[k], data: () => r, ref: { update: async (u: any) => { h.updates.push(u); } } });
  const query = (f: [string, any][]): any => ({
    where: (k: string, _o: string, v: any) => query([...f, [k, v]]), orderBy: () => query(f), limit: () => query(f),
    get: async () => ({ docs: h.rows.filter((r) => f.every(([k, v]) => (Array.isArray(r[k]) ? r[k].includes(v) : r[k] === v))).map(snap) }) });
  return { ...(await orig<any>()), loadConfig: async () => ({}), db: { collection: () => query([]), doc: () => ({ get: async () => ({ exists: false, get: () => undefined, data: () => undefined }), set: async () => undefined }) } };
});
vi.mock("../src/maps/usage", async (orig) => ({ ...(await orig<any>()), userWithinLimit: async () => true }));
vi.mock("../src/maps/client", async (orig) => ({ ...(await orig<any>()), geocodePlaceId: h.byPlace, reverseGeocode: h.byPin, placesAutocomplete: h.ac }));

import { autocomplete, details, googleId, parseGoogleId, reverse, saveAddress } from "../src/geo";
import { cleanAddress, isPlaceName, pinName } from "../src/maps/client";

const at = { lat: -15.4101, lng: 28.2101 };
const ADDR = "M new, Plot 7053 Mumbwa Rd, Lusaka 10101, Zambia";
const row = (o: any) => ({ id: "a1", address: ADDR, lat: at.lat, lng: at.lng, cell: `${at.lat.toFixed(3)},${at.lng.toFixed(3)}`, placeId: "P1", ...o });
beforeEach(() => { h.rows = []; h.updates = []; h.byPlace.mockReset().mockResolvedValue({ placeId: "P1", address: ADDR, latitude: at.lat, longitude: at.lng });
  h.byPin.mockReset().mockResolvedValue(null); h.ac.mockReset().mockResolvedValue([{ placeId: "P1", primary: "Konzani Gardens", secondary: "M new, Mumbwa Road, Lusaka" }]); });

describe("a chosen place keeps the name shown in the search", () => {
  it("search → select gives the same name, with the full address below", async () => {
    const s = (await autocomplete("konzani", "u1", null, at)).suggestions[0];
    expect(s.label).toBe("Konzani Gardens");
    const p = await details(s.id, "u1");
    expect(p).toMatchObject({ label: "Konzani Gardens", address: ADDR, placeId: "P1", id: "g:P1" });
    expect(h.byPlace).toHaveBeenCalledWith("P1", expect.anything());
  });
  it("also when the place was saved earlier under another name", async () => {
    h.rows = [row({ label: "M new" })];
    expect((await details(googleId("P1", "Konzani Gardens"), "u1")).label).toBe("Konzani Gardens");
    expect(h.byPlace).not.toHaveBeenCalled();
  });
  it("ids already cached on phones (no name) still work", async () => { expect((await details("g:P1", "u1")).label).toBe("M new"); });
  it("names survive the id, accents included; broken ones are ignored", () => {
    expect(parseGoogleId(googleId("ChIJ_a-b", "Café Zambezi | Lusaka"))).toEqual({ placeId: "ChIJ_a-b", name: "Café Zambezi | Lusaka" });
    expect(parseGoogleId("g:P1|")).toEqual({ placeId: "P1", name: null });
    expect(googleId("P1", "H7QV+X7X")).toBe("g:P1");
  });
  it("saving it renames the stored copy, but never replaces a real name", async () => {
    h.rows = [row({ label: "M new" })];
    await saveAddress("u1", { label: "Konzani Gardens", address: ADDR, ...at, placeId: "P1" });
    expect(h.updates[0].label).toBe("Konzani Gardens");
    h.rows = [row({ label: "Konzani Gardens" })];
    await saveAddress("u1", { label: "My place", address: ADDR, ...at, placeId: "P1" });
    expect(h.updates[1].label).toBeUndefined();
  });
});

describe("the pickup is never called by a plus code", () => {
  const res = (types: string[], address: string, d = 0, comps: any[] = []) => ({ types, formatted_address: address, geometry: { location: { lat: at.lat + d / 111_195, lng: at.lng } }, address_components: comps });
  const comp = (long_name: string, ...types: string[]) => ({ long_name, types });
  const plus = res(["premise"], "H7QV+X7X, Lusaka, Zambia", 1, [comp("H7QV+X7X", "plus_code"), comp("Lusaka", "locality")]);
  it("recognises plus codes", () => {
    for (const n of ["H7QV+X7X", "H7QV+X7X Lusaka", "Unnamed Road", "7053", ""]) expect(isPlaceName(n)).toBe(false);
    for (const n of ["Konzani Gardens", "M new", "Plot 7053 Mumbwa Rd", "C+C Stores"]) expect(isPlaceName(n)).toBe(true);
    expect(cleanAddress("H7QV+X7X, Lusaka, Zambia")).toBe("Lusaka, Zambia"); expect(cleanAddress(ADDR)).toBe(ADDR);
  });
  it("place on the pin, then one close by, then the street, then the area", () => {
    const shop = (d: number) => res(["establishment"], "Cairo Mall, Lusaka", d, [comp("Cairo Mall", "establishment")]);
    const road = res(["route"], "Mumbwa Rd, Lusaka", 30, [comp("Mumbwa Road", "route")]);
    expect(pinName({ results: [plus, shop(5)] }, at)).toBe("Cairo Mall");
    expect(pinName({ results: [plus, shop(40), road] }, at)).toBe("Near Cairo Mall");
    expect(pinName({ results: [plus, shop(200), road] }, at)).toBe("Mumbwa Road");
    expect(pinName({ results: [plus, res(["neighborhood"], "Kabwata, Lusaka", 300, [comp("Kabwata", "neighborhood")])] }, at)).toBe("Kabwata");
    expect(pinName({ results: [plus] }, at)).toBeNull();
  });
  it("GPS pickup: neighbourhood when Google has only a plus code, and plus-code entries in our store are skipped", async () => {
    h.rows = [row({ label: "H7QV+X7X" })];
    h.byPin.mockResolvedValue({ placeId: "X", address: "H7QV+X7X, Lusaka, Zambia", latitude: at.lat, longitude: at.lng, landmark: null, name: null });
    const p = await reverse(at);
    expect(p.label).toMatch(/^Near /); expect(p.address).toBe("Lusaka, Zambia");
  });
  it("GPS pickup at a known place uses its name", async () => { h.rows = [row({ label: "Konzani Gardens" })]; expect((await reverse(at)).label).toBe("Konzani Gardens"); });
});
