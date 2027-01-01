import { describe, expect, it } from "vitest";
import { SERVICE_CATEGORIES, buildSvcQuote, canMoveJob, nearestProviders, settleSvc } from "../src/svc/model";
import { applyPolicy, distanceKm } from "../src/hire/model";

describe("services marketplace rules", () => {
  it("21 core categories + 2 EV categories, unique", () => { expect(SERVICE_CATEGORIES).toHaveLength(23); expect(new Set(SERVICE_CATEGORIES.map(([id]) => id)).size).toBe(23); });
  it("quotes are built on the server; commission from policy; nothing invented without a policy", () => {
    const q = buildSvcQuote({ lines: [{ kind: "labour", label: "Brake pads fit", amountMinor: 30_000 }, { kind: "parts", label: "Pads", amountMinor: 45_000 }], taxPct: 16, warrantyDays: 90 },
      null, { fixedMinor: 0, pct: 10, minMinor: null, maxMinor: null }, applyPolicy);
    if (typeof q === "string") throw new Error(q);
    expect(q).toMatchObject({ subtotalMinor: 75_000, taxMinor: 12_000, totalMinor: 87_000, payableMinor: 87_000, commissionPreviewMinor: 8_700, providerNetPreviewMinor: 78_300, warrantyDays: 90 });
    // a rate set under Automotive commission is on the price before tax
    expect(buildSvcQuote({ lines: [{ kind: "labour", label: "Work", amountMinor: 75_000 }], taxPct: 16 }, null, { fixedMinor: 0, pct: 10, minMinor: null, maxMinor: null, beforeTax: true }, applyPolicy)).toMatchObject({ commissionPreviewMinor: 7_500, providerNetPreviewMinor: 79_500 });
    expect((buildSvcQuote({ lines: [{ kind: "labour", label: "x", amountMinor: 100 }] }, null, null, applyPolicy) as any).commissionPreviewMinor).toBe(0);
    expect(buildSvcQuote({ lines: [] }, null, null, applyPolicy)).toMatch(/at least one line/);
    expect(buildSvcQuote({ lines: [{ kind: "magic", label: "x", amountMinor: 1 }] }, null, null, applyPolicy)).toMatch(/Check each line/);
  });
  it("settlement balances, with or without a refund", () => {
    expect(settleSvc({ totalMinor: 100_000, bookingFeeMinor: 0, commissionMinor: 10_000 })).toEqual({ refundMinor: 0, commissionMinor: 10_000, bookingFeeMinor: 0, providerMinor: 90_000, check: true });
    expect(settleSvc({ totalMinor: 100_000, bookingFeeMinor: 0, commissionMinor: 10_000 }, 95_000)).toMatchObject({ refundMinor: 95_000, commissionMinor: 500, providerMinor: 4_500, check: true });
  });
  it("job states: paid jobs can't be quietly cancelled after work starts", () => {
    expect(canMoveJob("PAID", "CANCELLED")).toBe(true); expect(canMoveJob("AWAITING_PAYMENT", "IN_PROGRESS")).toBe(true); expect(canMoveJob("IN_PROGRESS", "CANCELLED")).toBe(false); expect(canMoveJob("COMPLETED_BY_PROVIDER", "SETTLED")).toBe(true);
  });
  it("roadside: nearest providers within their reach", () => {
    const at = { lat: -15.4167, lng: 28.2833 };
    const r = nearestProviders([{ uid: "near", gps: { lat: -15.42, lng: 28.30 }, radiusKm: 20 }, { uid: "far", gps: { lat: -12.97, lng: 28.64 }, radiusKm: 50 }, { uid: "nogps", gps: null }], at, distanceKm, 30);
    expect(r.map((x) => x.uid)).toEqual(["near"]);
  });
});
