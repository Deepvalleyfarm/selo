import { describe, expect, it } from "vitest";
import { applyContract, cadenceProblems, claimCap, claimProblem, contractActive, nextOccurrence, returnProblem, type LogisticsContract } from "../src/logistics/phase7-rules";

const q = { deliveryNgwee: 3_000, sendingNgwee: 1_000, insuranceNgwee: 200, totalNgwee: 4_200 };
const c = (o: Partial<LogisticsContract> = {}): LogisticsContract => ({ status: "active", sendingDiscountPct: 25, fixedSendingNgwee: null, validFromMs: 1_000, validToMs: null, reference: "C-1", ...o });
// 2026-12-08 (Tuesday) 10:00 Lusaka = 08:00 UTC
const TUE_10 = Date.UTC(2026, 11, 8, 8, 0);

describe("Logistics Phase 7 rules", () => {
  it("contract: % off or a fixed fee (never above standard), only the service fee, only while valid", () => {
    expect(applyContract(q, c(), 2_000)).toMatchObject({ deliveryNgwee: 3_000, insuranceNgwee: 200, sendingNgwee: 750, totalNgwee: 3_950, contractSavingNgwee: 250 });
    expect(applyContract(q, c({ fixedSendingNgwee: 400 }), 2_000)).toMatchObject({ sendingNgwee: 400, contractSavingNgwee: 600 });
    expect(applyContract(q, c({ fixedSendingNgwee: 5_000 }), 2_000)).toMatchObject({ sendingNgwee: 1_000, contractSavingNgwee: 0 });
    expect(applyContract(q, c({ validToMs: 1_500 }), 2_000).contractSavingNgwee).toBe(0);
    expect(contractActive(c({ status: "ended" }), 2_000)).toBe(false);
    expect(contractActive(c(), 500)).toBe(false);
  });
  it("recurring: next daily / weekly slot in Lusaka time, strictly after now", () => {
    expect(new Date(nextOccurrence({ type: "daily", time: "09:00" }, TUE_10)).toISOString()).toBe("2026-12-09T07:00:00.000Z"); // Wed 09:00
    expect(new Date(nextOccurrence({ type: "daily", time: "11:30" }, TUE_10)).toISOString()).toBe("2026-12-08T09:30:00.000Z"); // today 11:30
    expect(new Date(nextOccurrence({ type: "weekly", days: [1, 5], time: "08:00" }, TUE_10)).toISOString()).toBe("2026-12-11T06:00:00.000Z"); // Fri
    expect(new Date(nextOccurrence({ type: "weekly", days: [2], time: "10:00" }, TUE_10)).toISOString()).toBe("2026-12-15T08:00:00.000Z"); // next Tue
    expect(cadenceProblems({ type: "daily", time: "25:00" })[0]).toMatch(/HH:MM/);
  });
  it("returns: delivered or failed, within 14 days, once, own organisation", () => {
    const p = { status: "DELIVERED", orgId: "o1", deliveredAtMs: 0 };
    expect(returnProblem(p, "o1", 5 * 86_400_000)).toBeNull();
    expect(returnProblem(p, "o1", 15 * 86_400_000)).toMatch(/14 days/);
    expect(returnProblem({ ...p, returnParcelId: "PCL-1" }, "o1", 0)).toMatch(/already/);
    expect(returnProblem(p, "o2", 0)).toBe("Shipment not found.");
    expect(returnProblem({ ...p, status: "IN_TRANSIT" }, "o1", 0)).toMatch(/delivered/);
  });
  it("claims: caps by type and insurance; lost only when not delivered", () => {
    const p = { status: "DELIVERED", orgId: "o1", deliveredAtMs: 0, fees: { totalNgwee: 4_000, sendingNgwee: 1_000 }, declaredValueNgwee: 50_000 };
    expect(claimCap(p, "damaged")).toBe(54_000);
    expect(claimCap({ ...p, declaredValueNgwee: 0 }, "damaged")).toBe(4_000);
    expect(claimCap(p, "late")).toBe(1_000);
    expect(claimProblem(p, "o1", "late", 1_000, 1_000)).toBeNull();
    expect(claimProblem(p, "o1", "late", 1_001, 1_000)).toMatch(/K10.00/);
    expect(claimProblem({ ...p, status: "IN_TRANSIT" }, "o1", "lost", 100, 1_000)).toBeNull();
    expect(claimProblem(p, "o1", "damaged", 100, 31 * 86_400_000)).toMatch(/30 days/);
  });
});
