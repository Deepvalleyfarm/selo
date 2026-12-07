import { describe, expect, it } from "vitest";
import {
  can, canManage, commissionLines, DEFAULT_SCHEDULE, PLACEHOLDER, renderAgreement, REQUIRED_PROVISIONS, reversalAmount, revenueStreams, scheduleAt, scheduleProblems,
  staffChangeProblem, templateOutline, templateProblems, territoryFor, type CommissionSchedule,
} from "../src/franchise/partnerModel";

const sched = (x: Partial<CommissionSchedule> = {}): CommissionSchedule => ({ ...DEFAULT_SCHEDULE, id: "ZM_c1", effectiveFromMs: 0, ...x });

describe("partner roles (tests 57–58)", () => {
  it("owner can do everything, field agent only views territories", () => {
    expect(can("owner", "request_payout")).toBe(true);
    expect(can("field_agent", "view_earnings")).toBe(false);
    expect(can("manager", "request_payout")).toBe(false);
    expect(can("nobody", "view_territories")).toBe(false);
  });
  it("only manages strictly lower ranks", () => {
    expect(canManage("owner", "manager")).toBe(true);
    expect(canManage("manager", "manager")).toBe(false);
    expect(canManage("manager", "owner")).toBe(false);
    expect(canManage("finance", "field_agent")).toBe(false); // finance can't manage the team
  });
  it("can't grant a higher role, more permissions, or territories you don't hold", () => {
    const mgr = { role: "manager", territoryIds: ["t1"] };
    expect(staffChangeProblem(mgr, { role: "owner", territoryIds: ["t1"] })).toMatch(/below your own/);
    expect(staffChangeProblem(mgr, { role: "finance", territoryIds: ["t1"] })).toMatch(/permissions you don't have/);
    expect(staffChangeProblem(mgr, { role: "support", territoryIds: ["t2"] })).toMatch(/territories you hold/);
    expect(staffChangeProblem(mgr, { role: "support", territoryIds: [] })).toMatch(/at least one/);
    expect(staffChangeProblem(mgr, { role: "field_agent", territoryIds: ["t1"] }, { role: "manager" })).toMatch(/at or above/);
    expect(staffChangeProblem(mgr, { role: "field_agent", territoryIds: ["t1"] })).toBeNull();
  });
});

describe("agreement templates (tests 53–56)", () => {
  it("the outline covers every provision but can't be approved with placeholders", () => {
    const o = templateOutline();
    expect(o).toHaveLength(REQUIRED_PROVISIONS.length);
    expect(REQUIRED_PROVISIONS.map((p) => p.key)).toContain("non_solicitation_24m");
    expect(templateProblems(o).join(" ")).toMatch(/placeholder|Counsel/i);
  });
  it("reports missing provisions", () => {
    const o = templateOutline().slice(1).map((s) => ({ ...s, body: "Agreed text approved by counsel." }));
    expect(templateProblems(o).length).toBeGreaterThan(0);
    const full = templateOutline().map((s) => ({ ...s, body: "Agreed text approved by counsel." }));
    expect(templateProblems(full)).toEqual([]);
  });
  it("a pilot agreement says pending legal review and carries the refund promise", () => {
    const sections = templateOutline().map((s) => ({ ...s, body: "Text approved by counsel for use." }));
    const t = renderAgreement({ title: "T", version: "v1", legalEntity: "Acme Ltd", territories: ["Lusaka"], sections, subscription: "S", commission: "C", pilot: true, refundPromise: "We refund." });
    expect(t).toMatch(/PENDING LEGAL REVIEW/);
    expect(t).toMatch(/We refund\./);
    const f = renderAgreement({ title: "T", version: "v1", legalEntity: "Acme Ltd", territories: ["Lusaka"], sections, subscription: "S", commission: "C", pilot: false });
    expect(f).not.toMatch(/PENDING LEGAL REVIEW/);
    expect(f).not.toContain(PLACEHOLDER);
  });
});

describe("commission schedules", () => {
  it("recommended schedule: 20% per stream, 10% override, 14-day hold, valid", () => {
    expect(DEFAULT_SCHEDULE.ratesPct.marketplace).toBe(20);
    expect(DEFAULT_SCHEDULE.parentOverridePct).toBe(10);
    expect(DEFAULT_SCHEDULE.holdDays).toBe(14);
    expect(scheduleProblems(sched())).toEqual([]);
  });
  it("rejects out-of-range values", () => {
    expect(scheduleProblems(sched({ ratesPct: { ...DEFAULT_SCHEDULE.ratesPct, delivery: 70 } })).length).toBeGreaterThan(0);
    expect(scheduleProblems(sched({ parentOverridePct: 25 })).length).toBeGreaterThan(0);
    expect(scheduleProblems(sched({ holdDays: -1 })).length).toBeGreaterThan(0);
  });
  it("picks the latest active version in force", () => {
    const all = [sched({ id: "a", effectiveFromMs: 0, effectiveToMs: 100 }), sched({ id: "b", effectiveFromMs: 100 }), sched({ id: "c", effectiveFromMs: 50, status: "retired" })];
    expect(scheduleAt(all, "ZM", 60)?.id).toBe("a");
    expect(scheduleAt(all, "ZM", 150)?.id).toBe("b");
    expect(scheduleAt(all, "MW", 150)).toBeNull();
  });
});

describe("revenue streams (test 60: only platform revenue)", () => {
  it("splits rider fees into seller platform fee and delivery", () => {
    expect(revenueStreams({ source: "order_rider_fees", amountNgwee: 1000, breakdown: { seller_platform_fee: 300 } }, false)).toEqual({ marketplace: 300, delivery: 700 });
    expect(revenueStreams({ source: "order_fees", amountNgwee: 500 }, true)).toEqual({ restaurant: 500 });
  });
  it("insurance is pass-through and bonuses earn nothing", () => {
    expect(revenueStreams({ source: "parcel_fees", amountNgwee: 1000, breakdown: { insurance: 200 } }, false)).toEqual({ parcel: 800 });
    expect(revenueStreams({ source: "rider_target_bonus", amountNgwee: -500 }, false)).toEqual({});
    expect(revenueStreams({ source: "franchise_subscription", amountNgwee: 1000 }, false)).toEqual({});
  });
});

describe("commission lines and parent override (test 59)", () => {
  const op = { orgId: "p1", territoryId: "zone1", hasAccess: true };
  it("operating partner earns its rate of qualifying revenue", () => {
    const l = commissionLines({ marketplace: 1000 }, sched({ deductibleCostPct: 10 }), op, null);
    expect(l).toEqual([{ kind: "territory", stream: "marketplace", orgId: "p1", territoryId: "zone1", qualifyingNgwee: 900, ratePct: 20, amountNgwee: 180 }]);
  });
  it("no access, no commission; platform-managed earns nothing", () => {
    expect(commissionLines({ marketplace: 1000 }, sched(), { ...op, hasAccess: false }, null)).toEqual([]);
    expect(commissionLines({ marketplace: 1000 }, sched(), { ...op, orgId: null }, null)).toEqual([]);
  });
  it("a different parent partner earns the override from the platform share", () => {
    const l = commissionLines({ delivery: 1000 }, sched(), op, { orgId: "p2", territoryId: "city1", hasAccess: true });
    expect(l.map((x) => [x.kind, x.orgId, x.amountNgwee])).toEqual([["territory", "p1", 200], ["parent_override", "p2", 100]]);
  });
  it("no override to the same partner, a parent without access, or when disabled", () => {
    expect(commissionLines({ delivery: 1000 }, sched(), op, { orgId: "p1", territoryId: "city1", hasAccess: true })).toHaveLength(1);
    expect(commissionLines({ delivery: 1000 }, sched(), op, { orgId: "p2", territoryId: "city1", hasAccess: false })).toHaveLength(1);
    expect(commissionLines({ delivery: 1000 }, sched({ parentOverrideEnabled: false }), op, { orgId: "p2", territoryId: "city1", hasAccess: true })).toHaveLength(1);
  });
});

describe("reversals (test 61)", () => {
  it("is proportional and never exceeds what was earned", () => {
    expect(reversalAmount(200, 0, 0.5)).toBe(100);
    expect(reversalAmount(200, 100, 0.75)).toBe(100);
    expect(reversalAmount(200, 150, 1)).toBe(50);
    expect(reversalAmount(200, 200, 1)).toBe(0);
    expect(reversalAmount(200, 0, 3)).toBe(200);
  });
});

describe("territory resolution", () => {
  const ts = [
    { id: "city", type: "city", areaIds: ["city:lsk"], status: "active", parentTerritoryId: null },
    { id: "zone", type: "zone", areaIds: ["zone:z1"], status: "active", parentTerritoryId: "city" },
    { id: "old", type: "zone", areaIds: ["zone:z2"], status: "retired", parentTerritoryId: null },
  ];
  it("most specific active territory wins", () => {
    expect(territoryFor(["zone:z1", "city:lsk", "country:ZM"], ts)?.id).toBe("zone");
    expect(territoryFor(["zone:z2", "city:lsk", "country:ZM"], ts)?.id).toBe("city");
    expect(territoryFor(["city:ndl", "country:ZM"], ts)).toBeNull();
  });
});
