import { describe, expect, it } from "vitest";
import { commerceProblems, feeConfigForCountry, formatMoney, tradeProblem, type CountryCommerce } from "../src/country/commerce";
import { quote, split } from "../src/domain";
import { riderMaySee } from "../src/order-lifecycle";

const ug: CountryCommerce = { enabled: true, currency: "UGX", deliveryBaseMinor: 3_000, deliveryPerKmMinor: 500, deliveryMinMinor: 5_000, sellerPlatformFeeMinor: 1_000,
  buyerServiceFeePct: 0, riderPlatformFeePct: 8, socialFundPct: 5, paymentProcessingPct: 0, minOrderMinor: 0 };

describe("local-currency commerce", () => {
  it("prices in the country's minor units, whatever its precision (UGX has none)", () => {
    const c = feeConfigForCountry(ug);
    expect(quote(20_000, 6, c)).toMatchObject({ deliveryNgwee: 6_000, totalNgwee: 26_000 }); // max(3,000 + 6×500, 5,000)
    expect(quote(20_000, 1, c).deliveryNgwee).toBe(5_000); // minimum applies
    expect(split(20_000, 6_000, c)).toMatchObject({ sellerNetNgwee: 19_000, platformFeeNgwee: 1_000, riderPlatformFeeNgwee: 480, socialFundNgwee: 300, riderNetNgwee: 5_220 });
  });
  it("validates the back office settings", () => {
    expect(commerceProblems(ug, "UGX")).toEqual([]);
    expect(commerceProblems({ ...ug, currency: "ZMW" }, "UGX")[0]).toMatch(/UGX/);
    expect(commerceProblems({ ...ug, deliveryPerKmMinor: 2.5 }, "UGX")[0]).toMatch(/whole number/);
    expect(commerceProblems({ ...ug, deliveryBaseMinor: 0, deliveryMinMinor: 0 }, "UGX")[0]).toMatch(/base fee or minimum/);
  });
  it("same country for buyer, seller and wallet", () => {
    expect(tradeProblem("KE", "KE", "KE")).toBeNull();
    expect(tradeProblem("ZM", "KE", null, "Kenya")).toMatch(/across borders/);
    expect(tradeProblem("KE", "KE", "ZM", "Kenya")).toBe("Pay with a mobile money number from Kenya.");
  });
  it("formats money per currency, kwacha unchanged", () => {
    expect(formatMoney(1_250)).toBe("K12.50");
    expect(formatMoney(125_000, "KES")).toBe("KES 1,250.00");
    expect(formatMoney(5_000, "UGX")).toBe("UGX 5,000");
  });
  it("riders only see orders from their own country", () => {
    const o = { state: "BROADCASTING", riderUid: null, countryCode: "KE", pickupGeo: { lat: 0, lng: 0 }, dispatchDiag: { inZone: 0, nearby: 0 } };
    const r = { uid: "r", online: true, accountActive: true, fleetExclusive: false, withinHours: true, activeCount: 0, zoneIds: [], geo: { lat: 0, lng: 0 } };
    expect(riderMaySee(o, { ...r, countryCode: "KE" }, { maxConcurrent: 3, nearbyKm: 10 })).toBe(true);
    expect(riderMaySee(o, r, { maxConcurrent: 3, nearbyKm: 10 })).toBe(false); // a Zambian rider
    expect(riderMaySee({ ...o, countryCode: undefined }, r, { maxConcurrent: 3, nearbyKm: 10 })).toBe(true); // Zambian order, Zambian rider
  });
});
