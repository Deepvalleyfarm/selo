import { describe, expect, it } from "vitest";
import { commissionLines, DEFAULT_SCHEDULE, type CommissionSchedule } from "../src/franchise/partnerModel";
import { allocate, baseStreams, decideLines, grantsFor, DEFAULT_FEE_PARTIES, priceSubscription, priceTerritories, ruleProblems, type FeeRule, type TaxConfig, type Territory } from "../src/franchise/model";

const NOW = Date.parse("2027-01-10T10:00:00Z");
const VAT: TaxConfig = { mode: "exclusive", ratePct: 16, label: "VAT" };
const rule = (x: Partial<FeeRule> = {}): FeeRule => ({ id: "r1", countryCode: "ZM", currency: "ZMW", effectiveFromMs: 0, effectiveToMs: null, status: "active",
  fixedByType: { city: 1_500_000, province: 5_000_000, zone: 300_000 }, byMarketCategory: {}, territoryOverrides: {}, bundles: [], renewalDiscountPct: 0, promo: null,
  parties: DEFAULT_FEE_PARTIES, ...x });
const terr = (id: string, x: Partial<Territory> = {}): Territory => ({ id, name: id, type: "city", countryCode: "ZM", areaIds: [`city:${id}`], parentTerritoryId: null,
  subordinatePolicy: "included_in_parent", exclusive: true, marketCategory: null, status: "active", ...x });
const COMPONENTS: FeeRule["components"] = [
  { id: "parcels", label: "Parcels", price: { mode: "fixed", amount: 400_000 }, active: true, streams: ["parcel", "courier"] },
  { id: "rides", label: "Rides", price: { mode: "pct_of_territory", pct: 20 }, active: true, streams: ["delivery"] },
  { id: "food", label: "Restaurants", price: { mode: "by_type", byType: { city: 250_000 } }, active: true, streams: ["restaurant"] },
  { id: "old", label: "Retired", price: { mode: "fixed", amount: 1 }, active: false, streams: ["advertising"] },
];
const sumOf = (q: ReturnType<typeof priceSubscription>) => q.lines.reduce((a, l) => a + l.total, 0);

describe("allocation", () => {
  it("splits exactly, including negative totals and zero weights", () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(-100, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(-100);
    expect(allocate(7, [0, 0])).toEqual([7, 0]);
    for (let t = -50; t <= 50; t += 7) expect(allocate(t, [3, 5, 0, 11]).reduce((a, b) => a + b, 0)).toBe(t);
  });
});

describe("priceSubscription from the Global Franchise Control Centre rule", () => {
  it("without components, 12 months and no category it equals priceTerritories (existing invoices unchanged)", () => {
    const r = rule({ bundles: [{ minTerritories: 2, discountPct: 10 }], promo: { pct: 5, fromMs: 0, toMs: NOW * 2, label: "Launch" } });
    const ts = [terr("a"), terr("b", { type: "province" })];
    const base = priceTerritories(ts, r, { atMs: NOW });
    const q = priceSubscription(ts, r, { atMs: NOW, tax: { mode: "none", ratePct: 0, label: "" } });
    expect(q.total).toBe(base.total);
    expect(q.adjustments.map((a) => -a.amount)).toEqual(base.discounts.map((d) => d.amount));
    expect(q.problems).toEqual([]);
  });

  it("prices each component per territory, separately, and the lines add up to the total with tax", () => {
    const q = priceSubscription([terr("lusaka"), terr("kabwe")], rule({ components: COMPONENTS }), { atMs: NOW, componentIds: ["parcels", "rides", "food"], tax: VAT });
    expect(q.lines).toHaveLength(8);
    const lus = q.lines.filter((l) => l.territoryId === "lusaka").map((l) => [l.componentLabel, l.listAmount]);
    expect(lus).toEqual([["Territory rights", 1_500_000], ["Parcels", 400_000], ["Rides", 300_000], ["Restaurants", 250_000]]);
    expect(q.listTotal).toBe(2 * 2_450_000);
    expect(q.taxTotal).toBe(Math.round(q.listTotal * 0.16));
    expect(q.total).toBe(q.listTotal + q.taxTotal);
    expect(sumOf(q)).toBe(q.total);
  });

  it("applies territory and component bundles, duration and category, shared across lines", () => {
    const r = rule({ components: COMPONENTS, bundles: [{ minTerritories: 2, discountPct: 10 }], componentBundles: [{ minComponents: 2, discountPct: 5 }],
      durations: [{ months: 12, label: "1 year", discountPct: 0 }, { months: 24, label: "2 years", discountPct: 8 }],
      partnerCategories: [{ id: "company", label: "Company", adjustmentPct: 0 }, { id: "coop", label: "Cooperative", adjustmentPct: -15 }, { id: "intl", label: "International", adjustmentPct: 20 }] });
    const q = priceSubscription([terr("a"), terr("b")], r, { atMs: NOW, componentIds: ["parcels", "rides"], durationMonths: 24, categoryId: "coop", tax: VAT });
    expect(q.problems).toEqual([]);
    expect(q.listTotal).toBe(2 * 2 * (1_500_000 + 400_000 + 300_000));
    expect(q.adjustments.map((a) => a.label)).toEqual([expect.stringMatching(/Combined territories/), expect.stringMatching(/Combined components/), expect.stringMatching(/2 years/), expect.stringMatching(/Cooperative/)]);
    let run = q.listTotal; for (const p of [10, 5, 8, 15]) run -= Math.round((run * p) / 100);
    expect(q.netTotal).toBe(run);
    expect(q.lines.reduce((a, l) => a + l.adjustment, 0)).toBe(q.adjustmentTotal);
    expect(sumOf(q)).toBe(q.total);
    const sur = priceSubscription([terr("a")], r, { atMs: NOW, componentIds: [], durationMonths: 12, categoryId: "intl", tax: VAT });
    expect(sur.adjustments[0]).toMatchObject({ amount: 300_000 });
    expect(sur.netTotal).toBe(1_800_000);
  });

  it("inclusive tax: totals equal the fee, tax shown inside it", () => {
    const q = priceSubscription([terr("a"), terr("b")], rule({ components: COMPONENTS }), { atMs: NOW, componentIds: ["parcels"], tax: { mode: "inclusive", ratePct: 16, label: "VAT" } });
    expect(q.total).toBe(q.listTotal);
    expect(q.lines.every((l) => l.total === l.listAmount + l.adjustment)).toBe(true);
    expect(q.lines.reduce((a, l) => a + l.tax, 0)).toBe(q.taxTotal);
  });

  it("refuses to quote what isn't configured: unknown or retired components, missing category, no duration, no tax set-up", () => {
    const r = rule({ components: COMPONENTS, partnerCategories: [{ id: "company", label: "Company", adjustmentPct: 0 }] });
    expect(priceSubscription([terr("a")], r, { atMs: NOW, componentIds: ["old"], categoryId: "company", tax: VAT }).problems[0]).toMatch(/aren't offered/);
    expect(priceSubscription([terr("a")], r, { atMs: NOW, tax: VAT }).problems.join()).toMatch(/category/);
    expect(priceSubscription([terr("a")], rule(), { atMs: NOW, durationMonths: 6, tax: VAT }).problems.join()).toMatch(/duration/);
    expect(priceSubscription([terr("a")], rule(), { atMs: NOW, tax: { mode: "not_configured", ratePct: 0, label: "" } }).problems.join()).toMatch(/Tax treatment/);
    expect(priceSubscription([terr("a", { type: "province" })], rule({ components: COMPONENTS }), { atMs: NOW, componentIds: ["food"], tax: VAT }).problems.join()).toMatch(/no price for a province/);
  });

  it("the application fee is separate, non-refundable and only collected with the subscription when the rule says so", () => {
    const q = priceSubscription([terr("a")], rule({ applicationFeeMinor: 50_000 }), { atMs: NOW, tax: VAT });
    expect(q.applicationFee).toEqual({ amount: 50_000, tax: 8_000, total: 58_000, refundable: false });
    expect(q.payableNow).toBe(58_000);
    const c = priceSubscription([terr("a")], rule({ applicationFeeMinor: 50_000, collectAtApplication: true }), { atMs: NOW, tax: VAT });
    expect(c.payableNow).toBe(58_000 + c.total);
    expect(q.lines.some((l) => l.componentLabel.match(/application/i))).toBe(false);
  });

  it("validates the new rule fields", () => {
    expect(ruleProblems(rule({ components: [{ id: "A B", label: "", price: { mode: "fixed", amount: -1 }, active: true, streams: [] }] })).length).toBeGreaterThan(1);
    expect(ruleProblems(rule({ components: [{ id: "a1", label: "A", price: { mode: "fixed", amount: 1 }, active: true, streams: [] }] })).join()).toMatch(/revenue streams/);
    expect(ruleProblems(rule({ components: [{ id: "a1", label: "A", price: { mode: "fixed", amount: 1 }, active: true, streams: ["parcel"] },
      { id: "a2", label: "B", price: { mode: "fixed", amount: 1 }, active: true, streams: ["parcel"] }] })).join()).toMatch(/one component/);
    expect(ruleProblems(rule({ durations: [{ months: 12, label: "", discountPct: 0 }, { months: 12, label: "", discountPct: 0 }] })).join()).toMatch(/unique/);
    expect(ruleProblems(rule({ partnerCategories: [{ id: "x1", label: "X", adjustmentPct: -95 }] })).join()).toMatch(/adjustment/);
    expect(ruleProblems(rule({ quoteValidityDays: 0 })).join()).toMatch(/valid/);
    expect(ruleProblems(rule({ components: COMPONENTS, durations: [{ months: 24, label: "2y", discountPct: 5 }], applicationFeeMinor: 10_000 }))).toEqual([]);
  });
});

describe("partial approval decisions", () => {
  const q = priceSubscription([terr("a"), terr("b"), terr("c")], rule({ components: COMPONENTS }), { atMs: NOW, componentIds: ["parcels"], tax: VAT });
  it("defaults to approved; a territory decision carries its components; components approve or reject inside an approved territory", () => {
    const d = decideLines(q.lines, { b: "rejected", c: "pending", "a~parcels": "rejected" });
    expect(d.approved).toEqual(["a"]);
    expect(d.rejected.sort()).toEqual(["a~parcels", "b", "b~parcels"]);
    expect(d.pending).toEqual(["c", "c~parcels"]);
    expect(d.approvedTerritories).toEqual(["a"]);
    expect(() => decideLines(q.lines, { a: "rejected", b: "rejected", c: "pending" })).toThrow(/at least one/);
    expect(() => decideLines(q.lines, { "a~parcels": "pending" })).toThrow(/component/);
  });
  it("approved + rejected + pending line totals add back to the quote total", () => {
    const d = decideLines(q.lines, { b: "rejected", c: "pending" });
    const t = (ids: string[]) => q.lines.filter((l) => ids.includes(l.lineId)).reduce((a, l) => a + l.total, 0);
    expect(t(d.approved) + t(d.rejected) + t(d.pending)).toBe(q.total);
  });
});

describe("business components control operating access and commissions per stream", () => {
  const SCHED: CommissionSchedule = { ...DEFAULT_SCHEDULE, id: "s1", effectiveFromMs: 0, countryCode: "ZM" };
  it("territory rights carry only the streams no component sells; components add theirs; retired components never fall back to base", () => {
    expect(baseStreams(COMPONENTS)).toEqual(["marketplace", "restaurant_ops", "mobility", "automotive", "property"]);
    expect(baseStreams([])).toEqual(["marketplace", "restaurant", "restaurant_ops", "delivery", "parcel", "courier", "mobility", "automotive", "advertising", "property"]);
    const q = priceSubscription([terr("a"), terr("b")], rule({ components: COMPONENTS }), { atMs: NOW, componentIds: ["parcels", "rides"], tax: VAT });
    const g = ["marketplace", "restaurant_ops", "delivery", "parcel", "courier", "mobility", "automotive", "property"];
    expect(q.grantedStreams).toEqual({ a: g, b: g });
    const d = decideLines(q.lines, { "a~rides": "rejected", b: "rejected" });
    expect(grantsFor(d.approvedLines, q.baseStreams, q.streamsByComponent)).toEqual({ a: ["marketplace", "restaurant_ops", "parcel", "courier", "mobility", "automotive", "property"] });
  });
  it("without components every stream is granted (existing partners unchanged)", () => {
    expect(priceSubscription([terr("a")], rule(), { atMs: NOW, tax: VAT }).grantedStreams.a).toHaveLength(10);
  });
  it("the partner earns only on covered streams; the parent's override also needs the stream", () => {
    const revenue = { marketplace: 10_000, delivery: 10_000, parcel: 10_000 };
    const op = { orgId: "p1", territoryId: "z", hasAccess: true, streams: ["marketplace", "parcel"] as any };
    const parent = { orgId: "p2", territoryId: "c", hasAccess: true, streams: ["parcel"] as any };
    const l = commissionLines(revenue, SCHED, op, parent);
    expect(l.filter((x) => x.kind === "territory").map((x) => x.stream).sort()).toEqual(["marketplace", "parcel"]);
    expect(l.filter((x) => x.kind === "parent_override").map((x) => x.stream)).toEqual(["parcel"]);
    expect(commissionLines(revenue, SCHED, { ...op, streams: null }, null)).toHaveLength(3);
  });
});
