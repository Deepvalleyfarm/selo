/** Restaurant Phases 3–4: modifiers, availability, branch choice, kitchen workflow, dashboard figures. */
import { describe, expect, it } from "vitest";
import { branchOpen, chooseBranch, cleanMenuFields, dashboard, kitchenCan, lusaka, openStations, priceModifiers, readyProblem, unavailableReason, type Branch } from "../src/restaurants/kitchen";

const groups = cleanMenuFields({ station: "Grill", modifierGroups: [
  { id: "size", name: "Size", required: true, max: 1, options: [{ id: "reg", name: "Regular", priceNgwee: 0 }, { id: "lg", name: "Large", priceNgwee: 1500 }] },
  { id: "extras", name: "Extras", required: false, max: 2, options: [{ id: "cheese", name: "Extra cheese", priceNgwee: 500 }, { id: "sauce", name: "Sauce", priceNgwee: 300 }, { id: "noonion", name: "No onions", priceNgwee: 0 }] },
] }, "org_1", ["Grill", "Fryer", "Packing"]).modifierGroups!;
// 2026-12-02 is a Wednesday. 10:00 UTC = 12:00 Lusaka.
const WED_NOON = Date.UTC(2026, 11, 2, 10, 0);

describe("modifiers", () => {
  it("prices picks on the server and labels them", () => {
    const r = priceModifiers(groups, { size: ["lg"], extras: ["cheese", "noonion"] });
    expect(r).toMatchObject({ ok: true, extraNgwee: 2000, labels: ["Large (+K15.00)", "Extra cheese (+K5.00)", "No onions"] });
  });
  it("enforces required, max, unknown and unavailable options", () => {
    expect(priceModifiers(groups, {})).toMatchObject({ ok: false });
    expect((priceModifiers(groups, {}) as any).error).toMatch(/Size/);
    expect((priceModifiers(groups, { size: ["reg"], extras: ["cheese", "sauce", "noonion"] }) as any).error).toMatch(/at most 2/);
    expect((priceModifiers(groups, { size: ["xl"] }) as any).error).toMatch(/no longer/);
    expect((priceModifiers(groups, { size: ["reg"], hack: ["x"] }) as any).error).toMatch(/no longer/);
    const off = groups.map((g) => g.id === "size" ? { ...g, options: g.options.map((o) => o.id === "lg" ? { ...o, available: false } : o) } : g);
    expect((priceModifiers(off, { size: ["lg"] }) as any).error).toMatch(/not available/);
    expect(priceModifiers([], {})).toMatchObject({ ok: true, extraNgwee: 0 });
  });
  it("rejects broken menus and unknown stations", () => {
    expect(() => cleanMenuFields({ modifierGroups: [{ name: "", options: [] }] }, "o", [])).toThrow(/needs a name/);
    expect(() => cleanMenuFields({ station: "Wok" }, "o", ["Grill"])).toThrow(/Unknown station/);
  });
});

describe("availability", () => {
  it("honours state, branch overrides, time windows and daily limits", () => {
    expect(unavailableReason(undefined, null, WED_NOON)).toBeNull();
    expect(unavailableReason({ orgId: "o", availability: "sold_out" }, null, WED_NOON)).toBe("sold out");
    expect(unavailableReason({ orgId: "o", branchAvailability: { b2: "unavailable" } }, "b2", WED_NOON)).toBe("not available right now");
    expect(unavailableReason({ orgId: "o", branchAvailability: { b2: "unavailable" } }, "b1", WED_NOON)).toBeNull();
    const breakfast = { orgId: "o", windows: [{ days: ["mon", "tue", "wed"], from: "06:00", to: "11:00" }] };
    expect(unavailableReason(breakfast, null, WED_NOON)).toBe("not served at this time");
    expect(unavailableReason(breakfast, null, Date.UTC(2026, 11, 2, 7, 0))).toBeNull(); // 09:00 Lusaka
    expect(unavailableReason({ orgId: "o", windows: [{ days: ["wed"], from: "22:00", to: "02:00" }] }, null, Date.UTC(2026, 11, 2, 21, 30))).toBeNull(); // 23:30 overnight
    expect(unavailableReason({ orgId: "o", dailyLimit: 10 }, null, WED_NOON, 8, 2)).toBeNull();
    expect(unavailableReason({ orgId: "o", dailyLimit: 10 }, null, WED_NOON, 9, 2)).toBe("only 1 left today");
    expect(unavailableReason({ orgId: "o", dailyLimit: 10 }, null, WED_NOON, 10, 1)).toBe("sold out for today");
  });
  it("uses Lusaka time", () => { expect(lusaka(WED_NOON)).toEqual({ day: "wed", hhmm: "12:00", date: "2026-12-02" }); });
});

describe("branch choice", () => {
  const hours = { wed: { open: "08:00", close: "22:00" } } as any;
  const b = (id: string, lat: number, modes = ["delivery", "collection"], extra: Partial<Branch> = {}): Branch =>
    ({ id, name: id, status: "active", serviceModes: modes, hours, lat, lng: 28.3, ...extra });
  const all = [b("cbd", -15.42), b("woodlands", -15.44, ["delivery"]), b("closed", -15.43, ["delivery"], { status: "closed" })];
  it("picks the nearest open branch that can make everything", () => {
    expect((chooseBranch(all, { at: WED_NOON, mode: "delivery", point: { lat: -15.445, lng: 28.3 }, canMake: () => true }) as any).branch.id).toBe("woodlands");
    expect((chooseBranch(all, { at: WED_NOON, mode: "delivery", point: { lat: -15.445, lng: 28.3 }, canMake: (id) => id !== "woodlands" }) as any).branch.id).toBe("cbd");
    expect((chooseBranch(all, { at: WED_NOON, mode: "collection", point: { lat: -15.445, lng: 28.3 }, canMake: () => true }) as any).branch.id).toBe("cbd");
  });
  it("respects the buyer's branch only when it qualifies, and explains refusals", () => {
    expect((chooseBranch(all, { at: WED_NOON, mode: "delivery", requested: "cbd", point: { lat: -15.445, lng: 28.3 }, canMake: () => true }) as any).branch.id).toBe("cbd");
    expect((chooseBranch(all, { at: WED_NOON, mode: "delivery", requested: "closed", point: null, canMake: () => true }) as any).branch.id).not.toBe("closed");
    expect(chooseBranch(all, { at: Date.UTC(2026, 11, 2, 22, 0), mode: "delivery", canMake: () => true })).toEqual({ branch: null, reason: "The restaurant is closed right now." });
    expect((chooseBranch(all, { at: WED_NOON, mode: "delivery", canMake: () => false }) as any).reason).toMatch(/isn't available/);
    expect(branchOpen(b("x", 0), Date.UTC(2026, 11, 3, 10, 0))).toBe(false); // Thursday: no hours
  });
});

describe("kitchen workflow", () => {
  it("only allows the defined moves", () => {
    expect(kitchenCan("awaiting_acceptance", "accepted")).toBe(true);
    expect(kitchenCan("awaiting_acceptance", "ready")).toBe(false);
    expect(kitchenCan("preparing", "ready")).toBe(true);
    expect(kitchenCan("ready", "preparing")).toBe(false);
    expect(kitchenCan("collected", "cancelled")).toBe(false);
  });
  it("is ready only when every station is done and packing is checked", () => {
    const items = [{ idx: 0, title: "Burger", qty: 2, mods: [], station: "Grill", done: true }, { idx: 1, title: "Chips", qty: 1, mods: [], station: "Fryer", done: false }];
    expect(readyProblem(items, true)).toMatch(/Fryer/);
    expect(openStations(items)).toEqual(["Fryer"]);
    expect(readyProblem(items.map((i) => ({ ...i, done: true })), false)).toMatch(/packing/);
    expect(readyProblem(items.map((i) => ({ ...i, done: true })), true)).toBeNull();
  });
});

describe("dashboard", () => {
  it("counts and averages from the order records", () => {
    const t = 1_800_000_000_000;
    const d = dashboard([
      { state: "COMPLETED", kitchenStatus: "handed_over", goodsNgwee: 10000, totalNgwee: 12000, createdMs: t, paidMs: t, acceptedMs: t + 60_000, readyMs: t + 16 * 60_000 },
      { state: "DELIVERED", kitchenStatus: "collected", goodsNgwee: 5000, totalNgwee: 5500, createdMs: t, paidMs: t, acceptedMs: t + 120_000, readyMs: t + 12 * 60_000 },
      { state: "REFUNDED", kitchenStatus: "rejected", goodsNgwee: 3000, totalNgwee: 3500, createdMs: t },
      { state: "ESCROW_LOCKED", kitchenStatus: "awaiting_acceptance", goodsNgwee: 2000, totalNgwee: 2600, createdMs: t },
      { state: "INITIATED", kitchenStatus: "awaiting_payment", goodsNgwee: 900, totalNgwee: 1000, createdMs: t },
    ]);
    expect(d).toMatchObject({ received: 4, awaitingAcceptance: 1, completed: 2, cancelled: 1, grossPaidNgwee: 17000, completedFoodNgwee: 15000,
      avgAcceptSec: 90, avgPrepMin: 13, cancellationRatePct: 33.3 });
  });
});
