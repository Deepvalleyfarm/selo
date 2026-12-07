import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/domain-defaults";
import { bonusRule, previousWeekId, weekBonus, weekIdOf, weekRange } from "../src/targetBonus";

const rule = bonusRule(DEFAULT_CONFIG as any);
const at = (iso: string) => Date.parse(iso);

describe("weekly target bonus rule", () => {
  it("defaults: 20% above K3,000", () => expect(rule).toEqual({ pct: 20, minTargetNgwee: 300_000 }));
  it("target above K3,000 and reached → 20% of the platform's delivery revenue", () => {
    const r = weekBonus({ targetNgwee: 350_000, earningsNgwee: 360_000, platformRevenueNgwee: 31_000 }, rule);
    expect(r).toMatchObject({ eligible: true, reached: true, bonusNgwee: 6_200 });
  });
  it("exactly K3,000 is not above the threshold", () => {
    expect(weekBonus({ targetNgwee: 300_000, earningsNgwee: 900_000, platformRevenueNgwee: 50_000 }, rule)).toMatchObject({ eligible: false, bonusNgwee: 0 });
  });
  it("K3,000.01 qualifies", () => {
    expect(weekBonus({ targetNgwee: 300_001, earningsNgwee: 300_001, platformRevenueNgwee: 10_000 }, rule).bonusNgwee).toBe(2_000);
  });
  it("target not reached → nothing paid, projection and remaining shown", () => {
    const r = weekBonus({ targetNgwee: 400_000, earningsNgwee: 250_000, platformRevenueNgwee: 20_000 }, rule);
    expect(r).toMatchObject({ eligible: true, reached: false, bonusNgwee: 0, projectedNgwee: 4_000, remainingNgwee: 150_000 });
  });
  it("percentage 0 switches the bonus off", () => {
    expect(weekBonus({ targetNgwee: 500_000, earningsNgwee: 600_000, platformRevenueNgwee: 9_999 }, { pct: 0, minTargetNgwee: 300_000 }).bonusNgwee).toBe(0);
  });
  it("rounds to the ngwee and never goes negative", () => {
    expect(weekBonus({ targetNgwee: 310_000, earningsNgwee: 310_000, platformRevenueNgwee: 12_345 }, rule).bonusNgwee).toBe(2_469);
    expect(weekBonus({ targetNgwee: 310_000, earningsNgwee: 310_000, platformRevenueNgwee: -5 }, rule).bonusNgwee).toBe(0);
  });
});

describe("Lusaka weeks (Monday to Sunday)", () => {
  it("Monday 00:00 Lusaka starts a new week", () => {
    expect(weekIdOf(at("2026-12-06T21:59:59Z"))).toBe("2026-11-30"); // Sunday 23:59:59 Lusaka
    expect(weekIdOf(at("2026-12-06T22:00:00Z"))).toBe("2026-12-07"); // Monday 00:00 Lusaka
    expect(weekIdOf(at("2026-12-13T12:00:00Z"))).toBe("2026-12-07");
  });
  it("range and previous week", () => {
    expect(weekRange("2026-12-07")).toEqual({ startMs: at("2026-12-06T22:00:00Z"), endMs: at("2026-12-13T22:00:00Z") });
    expect(previousWeekId(at("2026-12-06T22:20:00Z"))).toBe("2026-11-30");
  });
});
