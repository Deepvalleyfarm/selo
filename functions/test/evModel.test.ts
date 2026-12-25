import { describe, expect, it } from "vitest";
import { cleanConnectors, shownStatus, speedLabel, chargeShortfall } from "../src/ev/model";
import { suggestedCharges } from "../src/hire/model";
describe("electrification rules", () => {
  const N = 1_800_000_000_000;
  it("connectors validated; speed labels", () => {
    expect(cleanConnectors([{ type: "CCS2", powerKw: 60, count: 2 }])).toEqual([{ type: "CCS2", powerKw: 60, count: 2 }]);
    expect(cleanConnectors([{ type: "Magic", powerKw: 1 }])).toMatch(/connector type/); expect(cleanConnectors([])).toMatch(/at least one/);
    expect(speedLabel(60)).toBe("Rapid DC"); expect(speedLabel(22)).toBe("Fast"); expect(speedLabel(7)).toBe("Standard AC");
  });
  it("status older than 7 days shows as unknown, never as live", () => {
    expect(shownStatus({ status: "OPERATIONAL", reportedAtMs: N - 86_400_000 }, N)).toEqual({ status: "OPERATIONAL", stale: false });
    expect(shownStatus({ status: "OPERATIONAL", reportedAtMs: N - 8 * 86_400_000 }, N)).toEqual({ status: "UNKNOWN", stale: true });
  });
  it("EV hire: charge below the agreed level is suggested at return", () => {
    expect(chargeShortfall(8, 4, 80, 200)).toEqual({ shortPct: 30, amountMinor: 6000 });
    expect(chargeShortfall(8, 8, 80, 200)).toBeNull();
    const ins = (fuel: number) => ({ odometerKm: 0, fuel, marks: [], checklist: {}, photos: [] });
    expect(suggestedCharges({ startMs: 0, endMs: 1, terms: { mileageKmPerDay: null, excessPerKmMinor: null, lateReturnPerHourMinor: null }, ev: { minReturnPct: 80, chargePerPctMinor: 200 } }, ins(8), ins(4), 0, 60))
      .toEqual([{ kind: "fuel", label: "Battery below the agreed level (30%)", amountMinor: 6000 }]);
  });
});
