import { describe, expect, it } from "vitest";
import {
  AUTO_DEFAULTS, autoConfigProblems, buildQuote, canMove, cleanSpecs, countryCfg, discountOf, fraudSignals, honestyProblems, isTrivialCode6, matches, nextInstallment,
  offerProblems, parseQuery, partialOutcome, paymentProgress, priceIntel, pricingProblems, releaseProblems, serviceProblems, settlement, splitInstallments, suggestCounter,
  templateAd, txnLimit, vehicleStatusFor, type Service, type SearchDoc,
} from "../src/auto/core";

const K = (kwacha: number) => kwacha * 100;
const fortuner = { make: "Toyota", model: "Fortuner", year: 2017, body: "SUV", transmission: "Automatic", fuel: "Diesel", engineCc: 2800, mileageKm: 98_000,
  drivetrain: "4WD", steering: "Right-hand", colour: "White", condition: "Used", registration: "Registered", trim: "2.8 GD-6" };

describe("installments (per-transaction cap)", () => {
  it("K24,000 at a K10,000 cap → K10,000 + K10,000 + K4,000", () => {
    expect(splitInstallments(K(24_000), K(10_000))).toEqual([K(10_000), K(10_000), K(4_000)]);
  });
  it("screen example: K279,700 → 28 × K10,000 + K9,700 = 28 payments… total always exact", () => {
    const p = splitInstallments(K(279_700), K(10_000));
    expect(p.reduce((a, b) => a + b, 0)).toBe(K(279_700));
    expect(p.length).toBe(28);
    expect(Math.max(...p)).toBeLessThanOrEqual(K(10_000));
  });
  it("next payment is the cap or the balance, never more", () => {
    expect(nextInstallment(K(24_000), K(20_000), K(10_000))).toBe(K(4_000));
    expect(nextInstallment(K(24_000), K(24_000), K(10_000))).toBe(0);
  });
  it("provider-specific limit and gateway limit lower the cap", () => {
    const c = { ...countryCfg(AUTO_DEFAULTS, "ZM"), maxTxnByProvider: { mtn: K(5_000) } };
    expect(txnLimit(c, "airtel")).toBe(K(10_000));
    expect(txnLimit(c, "MTN")).toBe(K(5_000));
    expect(txnLimit(c, "airtel", K(8_000))).toBe(K(8_000));
  });
  it("only confirmed payments count; excess is reported", () => {
    const r = paymentProgress(K(24_000), [{ amountMinor: K(10_000), status: "CONFIRMED" }, { amountMinor: K(10_000), status: "PENDING" }, { amountMinor: K(10_000), status: "FAILED" }]);
    expect(r).toMatchObject({ receivedMinor: K(10_000), balanceMinor: K(14_000), funded: false });
    const over = paymentProgress(K(24_000), [{ amountMinor: K(20_000), status: "CONFIRMED" }, { amountMinor: K(10_000), status: "CONFIRMED" }]);
    expect(over).toMatchObject({ receivedMinor: K(24_000), excessMinor: K(6_000), funded: true });
  });
});

describe("pricing and discounts", () => {
  it("discount is computed from the two prices and rounded down", () => {
    expect(discountOf(K(295_000), K(275_000), 30)).toMatchObject({ show: true, pct: 6, amountMinor: K(20_000) });
  });
  it("no discount when original ≤ price, or above the country maximum", () => {
    expect(discountOf(K(275_000), K(275_000), 30).show).toBe(false);
    expect(discountOf(K(500_000), K(200_000), 30).show).toBe(false);
  });
  it("private minimum must not exceed the asking price", () => {
    expect(pricingProblems({ priceMinor: K(100_000), minPriceMinor: K(120_000), negotiable: true }, 30).length).toBeGreaterThan(0);
    expect(pricingProblems({ priceMinor: K(100_000), originalMinor: K(110_000), minPriceMinor: K(90_000), negotiable: true }, 30)).toEqual([]);
  });
});

describe("quotation and settlement", () => {
  const svc: Service[] = [
    { id: "own", kind: "ownership", name: "Change of ownership", description: "", priceMinor: K(1_500), provider: "Dealer", payee: "DEALER", mandatory: false, days: 5, active: true },
    { id: "ins", kind: "insurance", name: "Comprehensive insurance", description: "", priceMinor: K(3_200), provider: "Insurer Ltd", payee: "THIRD_PARTY", mandatory: false, days: 1, active: true },
    { id: "fit", kind: "fitness", name: "Road fitness", description: "", priceMinor: K(500), provider: "Dealer", payee: "DEALER", mandatory: true, days: 2, active: true },
  ];
  it("mandatory services are always included; others only when ticked", () => {
    const q = buildQuote({ label: "Fortuner", priceMinor: K(275_000) }, svc, ["ins"]);
    expect(q.lines.map((l) => l.kind)).toEqual(["vehicle", "insurance", "fitness"]);
    expect(q.totalMinor).toBe(K(278_700));
    expect(q.thirdPartyMinor).toBe(K(3_200));
  });
  it("screen settlement: K275,000 + K4,700 services − 3% − K100 fee = K271,350 to the dealer (insurance to the insurer)", () => {
    const q = buildQuote({ label: "Fortuner", priceMinor: K(275_000) }, [{ ...svc[0] }, { ...svc[1] }], ["own", "ins"]);
    const s = settlement(q.lines, { commissionPct: 3, platformFeeMinor: K(100), serviceCommissionPct: {} });
    expect(s.commissionMinor).toBe(K(8_250));
    expect(s.netMinor).toBe(K(275_000) + K(1_500) - K(8_250) - K(100));
    expect(s.thirdParty).toEqual([{ label: "Comprehensive insurance", provider: "Insurer Ltd", amountMinor: K(3_200), serviceId: "ins" }]);
    expect(s.netMinor + s.platformMinor + s.thirdPartyMinor).toBe(q.totalMinor); // every ngwee accounted for once
  });
  it("service validation", () => {
    expect(serviceProblems({ kind: "insurance", name: "Ins", priceMinor: 0, payee: "THIRD_PARTY", provider: "" }).length).toBeGreaterThan(0);
  });
  it("partial outcome splits the held amount", () => {
    expect(partialOutcome(K(100), K(30))).toMatchObject({ refundMinor: K(30), releaseMinor: K(70) });
    expect(() => partialOutcome(K(100), K(101))).toThrow();
  });
});

describe("escrow release conditions", () => {
  const ok = { status: "ACCEPTED" as const, receivedMinor: 100, totalMinor: 100, handoverStartedAtMs: 1, acceptedAtMs: 2, disputeOpen: false, hold: null, escrowStatus: "LOCKED" };
  it("all conditions met → no problems", () => expect(releaseProblems(ok)).toEqual([]));
  it("each missing condition blocks release", () => {
    expect(releaseProblems({ ...ok, receivedMinor: 99 })).toContain("not_fully_paid");
    expect(releaseProblems({ ...ok, handoverStartedAtMs: null })).toContain("handover_not_started");
    expect(releaseProblems({ ...ok, acceptedAtMs: null })).toContain("buyer_not_accepted");
    expect(releaseProblems({ ...ok, disputeOpen: true })).toContain("dispute_open");
    expect(releaseProblems({ ...ok, hold: "review" })).toContain("on_hold");
    expect(releaseProblems({ ...ok, status: "DISPUTED" })).toContain("dispute_open");
  });
  it("trivial 6-digit codes are rejected", () => {
    for (const c of ["000000", "123456", "654321", "121212", "123123", "12345"]) expect(isTrivialCode6(c)).toBe(true);
    expect(isTrivialCode6("482915")).toBe(false);
  });
  it("order state machine", () => {
    expect(canMove("FUNDED", "HANDOVER_STARTED")).toBe(true);
    expect(canMove("FUNDED", "COMPLETED")).toBe(false);
    expect(canMove("COMPLETED", "REFUNDED")).toBe(false);
    expect(vehicleStatusFor("PART_PAID")).toBe("RESERVED");
    expect(vehicleStatusFor("FUNDED")).toBe("PAID");
    expect(vehicleStatusFor("REFUNDED")).toBe("AVAILABLE");
  });
});

describe("negotiation", () => {
  it("fixed price, above-asking and lowball offers are refused", () => {
    expect(offerProblems(K(250_000), K(275_000), false, "BUYER")).toMatch(/fixed/);
    expect(offerProblems(K(300_000), K(275_000), true, "BUYER")).toMatch(/above/);
    expect(offerProblems(K(100_000), K(275_000), true, "BUYER")).toMatch(/half/);
    expect(offerProblems(K(255_000), K(275_000), true, "BUYER")).toBeNull();
  });
  it("suggested counter is between offer and asking and never below the private minimum", () => {
    const s = suggestCounter(K(275_000), K(255_000), K(268_000));
    expect(s).toBeGreaterThanOrEqual(K(268_000));
    expect(s).toBeLessThanOrEqual(K(275_000));
  });
});

describe("price intelligence (indicative)", () => {
  const pool = [260, 270, 280, 290, 300].map((p, i) => ({ id: `c${i}`, make: "Toyota", model: "Fortuner", year: 2017, mileageKm: 100_000, condition: "Used", priceMinor: K(p * 1000) }));
  it("labels relative to the median of comparables", () => {
    expect(priceIntel({ ...pool[0], id: "t", priceMinor: K(200_000) }, pool).label).toBe("BELOW_MARKET");
    expect(priceIntel({ ...pool[0], id: "t", priceMinor: K(280_000) }, pool).label).toBe("FAIR");
    expect(priceIntel({ ...pool[0], id: "t", priceMinor: K(350_000) }, pool).label).toBe("ABOVE_MARKET");
  });
  it("too few comparables → not enough data", () => {
    expect(priceIntel({ ...pool[0], id: "t" }, pool.slice(0, 2)).label).toBe("INSUFFICIENT_DATA");
  });
});

describe("search", () => {
  it("parses natural language into filters", () => {
    const f = parseQuery("Toyota SUV under K300,000 in Lusaka", ["Lusaka", "Ndola"]);
    expect(f).toMatchObject({ make: "Toyota", body: "SUV", priceMax: K(300_000), town: "Lusaka" });
    const g = parseQuery("automatic SUVs with less than 100,000 km");
    expect(g).toMatchObject({ transmission: "Automatic", body: "SUV", mileageMax: 100_000 });
    expect(parseQuery("Toyota Harrier 2019 or newer")).toMatchObject({ make: "Toyota", model: "Harrier", yearMin: 2019 });
    expect(parseQuery("4x4 diesel pickup")).toMatchObject({ drivetrain: "4WD", fuel: "Diesel", body: "Pickup" });
  });
  it("matches filters against a listing", () => {
    const d: SearchDoc = { countryCode: "ZM", town: "Lusaka", make: "Toyota", model: "Fortuner", year: 2017, priceMinor: K(275_000), body: "SUV", transmission: "Automatic", fuel: "Diesel",
      engineCc: 2800, mileageKm: 98_000, condition: "Used", drivetrain: "4WD", registration: "Registered", negotiable: true, dealerVerified: true, status: "AVAILABLE" };
    expect(matches(d, parseQuery("Toyota SUV under K300,000 in Lusaka", ["Lusaka"]))).toBe(true);
    expect(matches(d, { priceMax: K(250_000) })).toBe(false);
    expect(matches(d, { town: "Ndola" })).toBe(false);
    expect(matches(d, { countryCode: "KE" })).toBe(false);
  });
});

describe("specifications and AI advert honesty", () => {
  it("cleans valid specs and reports missing ones", () => {
    expect(cleanSpecs(fortuner, 2026).problems).toEqual([]);
    expect(cleanSpecs({ make: "Toyota" }, 2026).problems.length).toBeGreaterThan(5);
    expect(cleanSpecs({ ...fortuner, condition: "Brand new" }, 2026).problems.join(" ")).toMatch(/500 km/);
  });
  const specs = cleanSpecs(fortuner, 2026).specs;
  it("the factual template passes its own honesty check", () => {
    const t = templateAd(specs, "Lusaka", true);
    expect(honestyProblems(`${t.headline}\n${t.description}`, specs, K(275_000))).toEqual([]);
  });
  it("invented numbers and unsupported claims are refused", () => {
    expect(honestyProblems("Only 45,000 km!", specs, K(275_000)).join(" ")).toMatch(/45,000/);
    expect(honestyProblems("Accident-free with full service history and warranty", specs, K(275_000)).length).toBe(3);
    expect(honestyProblems("Certified and inspected", specs, K(275_000)).length).toBe(1);
    expect(honestyProblems("Better than any Nissan", specs, K(275_000)).join(" ")).toMatch(/Nissan/);
  });
  it("fraud signals for duplicate photos and implausible mileage", () => {
    const f = fraudSignals({ priceMinor: K(100_000), mileageKm: 5_000, year: 2015, photoHashes: ["x"] },
      { duplicatePhotoOwners: ["other"], intel: { label: "BELOW_MARKET", medianMinor: K(280_000) }, dealerNew: true, nowYear: 2026 });
    expect(f.map((x) => x.type).sort()).toEqual(["duplicate_photos", "mileage_implausibly_low", "price_far_below_market"]);
  });
});

describe("configuration", () => {
  it("defaults are valid and countries start switched off", () => {
    expect(autoConfigProblems(AUTO_DEFAULTS)).toEqual([]);
    expect(countryCfg(AUTO_DEFAULTS, "ZM")).toMatchObject({ enabled: false, paymentsEnabled: false, maxTxnMinor: K(10_000), commissionPct: 3, platformFeeMinor: K(100) });
  });
});
