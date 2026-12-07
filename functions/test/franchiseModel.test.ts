import { describe, expect, it } from "vitest";
import { applyTax, computeStatus, DEFAULT_FEE_PARTIES, dueReminder, feePartyProblems, hasOperatingAccess, nextTerm, priceTerritories, recommendedFee, ruleAt, ruleProblems,
  type FeeRule, type Territory } from "../src/franchise/model";

const DAY = 86_400_000, NOW = Date.parse("2027-01-10T10:00:00Z");
const rule = (x: Partial<FeeRule> = {}): FeeRule => ({ id: "r1", countryCode: "ZM", currency: "ZMW", effectiveFromMs: 0, effectiveToMs: null, status: "active",
  fixedByType: { city: 1_500_000, province: 5_000_000, country: 20_000_000, zone: 300_000 }, byMarketCategory: {}, territoryOverrides: {}, bundles: [], renewalDiscountPct: 0, promo: null,
  parties: DEFAULT_FEE_PARTIES, ...x });
const terr = (id: string, x: Partial<Territory> = {}): Territory => ({ id, name: id, type: "city", countryCode: "ZM", areaIds: [`city:${id}`], parentTerritoryId: null,
  subordinatePolicy: "included_in_parent", exclusive: true, marketCategory: null, status: "active", ...x });

describe("1. fixed annual fees by city, province, region and country", () => {
  it("prices each territory type from the rule", () => {
    const p = priceTerritories([terr("lusaka"), terr("cb", { type: "province" }), terr("zm", { type: "country" })], rule(), { atMs: NOW });
    expect(p.lines.map((l) => l.amount)).toEqual([1_500_000, 5_000_000, 20_000_000]);
    expect(p.total).toBe(26_500_000);
    expect(p.problems).toEqual([]);
  });
  it("a territory type with no price is flagged, not priced at zero silently", () => {
    const p = priceTerritories([terr("x", { type: "custom" })], rule(), { atMs: NOW });
    expect(p.problems[0]).toMatch(/No price/);
  });
  it("uses the rule in force on the date; none in force → problem", () => {
    const old = rule({ id: "old", effectiveFromMs: 0, effectiveToMs: NOW - DAY }), cur = rule({ id: "cur", effectiveFromMs: NOW - DAY });
    expect(ruleAt([old, cur], "ZM", NOW)?.id).toBe("cur");
    expect(ruleAt([old, cur], "ZM", NOW - 2 * DAY)?.id).toBe("old");
    expect(priceTerritories([terr("a")], ruleAt([cur], "KE", NOW), { atMs: NOW }).problems[0]).toMatch(/No fee rule/);
  });
});

describe("2. market-size pricing", () => {
  it("market category price beats the fixed type price", () => {
    const p = priceTerritories([terr("kitwe", { marketCategory: "L" })], rule({ byMarketCategory: { L: 2_200_000 } }), { atMs: NOW });
    expect(p.lines[0]).toMatchObject({ basis: "market_size", amount: 2_200_000 });
  });
  it("indicator formula gives a clamped recommendation only", () => {
    const r = rule({ indicatorWeights: { population: 2, merchants: 1000 }, indicatorMin: 500_000, indicatorMax: 3_000_000 });
    expect(recommendedFee({ indicators: { population: 400_000, merchants: 300 } }, r)).toBe(1_100_000);
    expect(recommendedFee({ indicators: { population: 4_000_000 } }, r)).toBe(3_000_000);
    expect(recommendedFee({ indicators: {} }, r)).toBeNull();
  });
});

describe("3. manual territory overrides", () => {
  it("an override wins over market size and type", () => {
    const p = priceTerritories([terr("lusaka", { marketCategory: "XL" })], rule({ byMarketCategory: { XL: 9_000_000 }, territoryOverrides: { lusaka: 7_777_700 } }), { atMs: NOW });
    expect(p.lines[0]).toMatchObject({ basis: "override", amount: 7_777_700 });
  });
});

describe("4. multiple territories", () => {
  it("bundle discount applies to the largest qualifying tier; renewal and promotion stack after it", () => {
    const r = rule({ bundles: [{ minTerritories: 2, discountPct: 5 }, { minTerritories: 3, discountPct: 10 }], renewalDiscountPct: 5,
      promo: { pct: 10, fromMs: NOW - DAY, toMs: NOW + DAY, label: "Launch" } });
    const p = priceTerritories([terr("a"), terr("b"), terr("c")], r, { atMs: NOW, renewal: true });
    expect(p.listTotal).toBe(4_500_000);
    expect(p.discounts.map((d) => d.amount)).toEqual([450_000, 202_500, 384_750]);
    expect(p.total).toBe(3_462_750);
  });
  it("a territory listed twice is refused", () => {
    expect(priceTerritories([terr("a"), terr("a")], rule(), { atMs: NOW }).problems).toContain("A territory appears twice.");
  });
});

describe("5. parent and subordinate territories are not charged twice", () => {
  const prov = terr("lp", { type: "province" });
  it("included in parent → zero line", () => {
    const p = priceTerritories([prov, terr("kafue", { parentTerritoryId: "lp" })], rule(), { atMs: NOW });
    expect(p.lines[1]).toMatchObject({ basis: "included_in_parent", amount: 0 });
    expect(p.total).toBe(5_000_000);
  });
  it("combined fee → configured share; charged separately → full; parent not in the set → full", () => {
    expect(priceTerritories([prov, terr("k", { parentTerritoryId: "lp", subordinatePolicy: "combined_fee", subordinateFeePct: 40 })], rule(), { atMs: NOW }).lines[1].amount).toBe(600_000);
    expect(priceTerritories([prov, terr("k", { parentTerritoryId: "lp", subordinatePolicy: "charged_separately" })], rule(), { atMs: NOW }).lines[1].amount).toBe(1_500_000);
    expect(priceTerritories([terr("k", { parentTerritoryId: "lp" })], rule(), { atMs: NOW }).lines[0].amount).toBe(1_500_000);
  });
  it("an included subordinate doesn't count towards a bundle", () => {
    const p = priceTerritories([prov, terr("k", { parentTerritoryId: "lp" })], rule({ bundles: [{ minTerritories: 2, discountPct: 10 }] }), { atMs: NOW });
    expect(p.discounts).toEqual([]);
  });
});

describe("6. fee liability, charged party, collector, remitter and recipient", () => {
  it("are separate fields; the partner pays and the platform receives", () => {
    expect(feePartyProblems(DEFAULT_FEE_PARTIES)).toEqual([]);
    expect(feePartyProblems({ ...DEFAULT_FEE_PARTIES, collector: "territory_partner", remitter: "territory_partner" })).toEqual([]);
    expect(feePartyProblems({ ...DEFAULT_FEE_PARTIES, charged: "buyer" }).length).toBeGreaterThan(0);
    expect(feePartyProblems({ ...DEFAULT_FEE_PARTIES, liable: "seller" }).length).toBeGreaterThan(0);
    expect(feePartyProblems({ ...DEFAULT_FEE_PARTIES, remitter: "rider" }).length).toBeGreaterThan(0);
  });
  it("rule validation", () => {
    expect(ruleProblems(rule())).toEqual([]);
    expect(ruleProblems(rule({ currency: "kwacha" as any, fixedByType: { city: 1.5 } }))).toHaveLength(2);
  });
});

describe("tax", () => {
  it("inclusive, exclusive, none; not configured blocks invoicing", () => {
    expect(applyTax(1_160_000, { mode: "inclusive", ratePct: 16, label: "VAT" })).toEqual({ net: 1_000_000, tax: 160_000, gross: 1_160_000 });
    expect(applyTax(1_000_000, { mode: "exclusive", ratePct: 16, label: "VAT" })).toEqual({ net: 1_000_000, tax: 160_000, gross: 1_160_000 });
    expect(applyTax(1_000_000, { mode: "none", ratePct: 16, label: "" }).tax).toBe(0);
    expect(() => applyTax(1, { mode: "not_configured", ratePct: 0, label: "" })).toThrow(/isn't configured/);
  });
});

describe("8–10. subscription states, reminders, grace and access", () => {
  const exp = NOW + 100 * DAY;
  const st = (x: any = {}) => ({ status: "ACTIVE" as const, startMs: exp - 365 * DAY, expiresMs: exp, renewalInvoice: null, manual: null, ...x });
  it("pending until first payment; active; renewal due; overdue; grace; expired", () => {
    expect(computeStatus(st({ startMs: null, expiresMs: null }), NOW)).toBe("PENDING");
    expect(computeStatus(st(), NOW)).toBe("ACTIVE");
    expect(computeStatus(st(), exp - 10 * DAY)).toBe("RENEWAL_DUE");
    expect(computeStatus(st({ renewalInvoice: { dueMs: exp - 5 * DAY, outstanding: 100 } }), exp - 2 * DAY)).toBe("OVERDUE");
    expect(computeStatus(st(), exp + 3 * DAY)).toBe("GRACE_PERIOD");
    expect(computeStatus(st(), exp + 15 * DAY)).toBe("EXPIRED");
    expect(computeStatus(st({ manual: "SUSPENDED" }), NOW)).toBe("SUSPENDED");
  });
  it("operating access: yes until grace ends (configurable), no when expired, suspended, terminated or pending", () => {
    expect(["ACTIVE", "RENEWAL_DUE", "OVERDUE", "GRACE_PERIOD"].every((s) => hasOperatingAccess(s as any))).toBe(true);
    expect(["EXPIRED", "SUSPENDED", "TERMINATED", "PENDING"].some((s) => hasOperatingAccess(s as any))).toBe(false);
    expect(hasOperatingAccess("GRACE_PERIOD", { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [], accessDuringGrace: false })).toBe(false);
  });
  it("reminders: one per threshold, a late run sends only the nearest, then the grace reminder", () => {
    expect(dueReminder(exp, exp - 59 * DAY, [])).toBe("d60");
    expect(dueReminder(exp, exp - 59 * DAY, ["d60"])).toBeNull();
    expect(dueReminder(exp, exp - 6 * DAY, ["d60"])).toBe("d7");
    expect(dueReminder(exp, exp + DAY, ["d60", "d30", "d14", "d7", "d1"])).toBe("grace");
    expect(dueReminder(exp, exp + 20 * DAY, [])).toBeNull();
  });
  it("renewal paid early or in grace continues the term; after expiry it starts on payment", () => {
    expect(nextTerm(exp, exp - DAY).startMs).toBe(exp);
    expect(nextTerm(exp, exp + 3 * DAY).startMs).toBe(exp);
    expect(nextTerm(exp, exp + 30 * DAY).startMs).toBe(exp + 30 * DAY);
    expect(nextTerm(null, NOW)).toEqual({ startMs: NOW, expiresMs: Date.parse("2028-01-10T10:00:00Z") });
  });
});
