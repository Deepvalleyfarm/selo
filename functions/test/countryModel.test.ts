import { describe, expect, it } from "vitest";
import {
  activationChecklist, consolidate, convertMinor, countryForMsisdn, destinationAllowed, gatewayOrder, limitProblem, missingFor, paymentConfigProblems,
  rateAt, renderOverride, segments, smsConfigProblems, withinLimits, type Gateway, type PaymentCountryConfig, type SmsCountryConfig,
} from "../src/country/model";

const sms = (o: Partial<SmsCountryConfig> = {}): SmsCountryConfig => ({
  enabled: true, primary: "p1", backup: "p2", autoFailover: true, senderId: "Selo", destinations: { prefixes: ["97", "88"], lengths: [9] },
  pricing: { perSegmentMinor: 30, currency: "MWK" }, retry: { maxAttempts: 2 }, limits: { dailyMessages: 0, monthlySpendCapMinor: 0 },
  templateOverrides: {}, deliveryReports: true, ...o,
});
const gw = (o: Partial<Gateway> = {}): Gateway => ({ providerId: "g1", priority: 1, mode: "production", enabled: true, currencies: ["MWK"], minMinor: 100, maxMinor: 1_000_000,
  feePct: 1.5, feeFixedMinor: 0, settlementAccountHint: "", ...o });

describe("numbers → country", () => {
  const dials = [{ code: "ZM", callingCode: "260" }, { code: "MW", callingCode: "265" }, { code: "X1", callingCode: "2" }];
  it("longest calling code wins and the national part is returned", () => {
    expect(countryForMsisdn("+265 99 123 4567", dials)).toEqual({ code: "MW", national: "991234567" });
    expect(countryForMsisdn("260977001001", dials)).toEqual({ code: "ZM", national: "977001001" });
    expect(countryForMsisdn("+1 555", dials)).toBeNull();
  });
  it("destinations need an allowed prefix and length; empty lists allow nothing", () => {
    expect(destinationAllowed("971234567", ["97"], [9])).toBe(true);
    expect(destinationAllowed("971234567", ["88"], [9])).toBe(false);
    expect(destinationAllowed("97123456", ["97"], [9])).toBe(false);
    expect(destinationAllowed("971234567", [], [9])).toBe(false);
  });
});

describe("SMS configuration", () => {
  it("accepts a complete setup and lists every problem in a broken one", () => {
    expect(smsConfigProblems(sms())).toEqual([]);
    const p = smsConfigProblems(sms({ primary: null, backup: null, senderId: "x", destinations: { prefixes: [], lengths: [3] }, retry: { maxAttempts: 5 } }));
    expect(p.join(" ")).toMatch(/primary/); expect(p.join(" ")).toMatch(/Sender ID/); expect(p.join(" ")).toMatch(/prefixes/); expect(p.join(" ")).toMatch(/lengths/); expect(p.join(" ")).toMatch(/Attempts/);
    expect(smsConfigProblems(sms({ backup: "p1" }))).toContain("The backup must be a different provider.");
  });
  it("counts GSM and Unicode segments", () => {
    expect(segments("a".repeat(160))).toBe(1); expect(segments("a".repeat(161))).toBe(2); expect(segments("a".repeat(306))).toBe(2); expect(segments("a".repeat(307))).toBe(3);
    expect(segments("ü".repeat(70))).toBe(1); expect(segments("ż".repeat(70))).toBe(1); expect(segments("ż".repeat(71))).toBe(2);
  });
  it("daily limit and monthly spend cap (0 = no limit)", () => {
    expect(limitProblem({ dayMessages: 1000, monthSpendMinor: 1e9 }, sms(), 1)).toBeNull();
    expect(limitProblem({ dayMessages: 2, monthSpendMinor: 0 }, sms({ limits: { dailyMessages: 3, monthlySpendCapMinor: 0 } }), 1)).toBeNull();
    expect(limitProblem({ dayMessages: 3, monthSpendMinor: 0 }, sms({ limits: { dailyMessages: 3, monthlySpendCapMinor: 0 } }), 1)).toBe("daily_limit");
    expect(limitProblem({ dayMessages: 0, monthSpendMinor: 950 }, sms({ limits: { dailyMessages: 0, monthlySpendCapMinor: 1000 } }), 2)).toBe("monthly_cap");
    expect(limitProblem({ dayMessages: 0, monthSpendMinor: 940 }, sms({ limits: { dailyMessages: 0, monthlySpendCapMinor: 1000 } }), 2)).toBeNull();
  });
  it("template overrides fill {n} with the template's arguments; a missing argument falls back to the default text", () => {
    expect(renderOverride("Oda {1} kuchokera ku {2}", ["A1", "Shop"])).toBe("Oda A1 kuchokera ku Shop");
    expect(renderOverride("Oda {3}", ["A1"])).toBeNull();
    expect(renderOverride(undefined, [])).toBeNull();
  });
});

describe("payment gateways", () => {
  const cfg = (o: Partial<PaymentCountryConfig> = {}): PaymentCountryConfig => ({ routingEnabled: true, autoFailover: true, gateways: [gw(), gw({ providerId: "g2", priority: 2 })], ...o });
  it("validates currency, limits, fees, duplicates and production mode for live routing", () => {
    expect(paymentConfigProblems(cfg(), "MWK")).toEqual([]);
    expect(paymentConfigProblems(cfg(), "ZWG").join(" ")).toMatch(/must support ZWG/);
    expect(paymentConfigProblems(cfg({ gateways: [gw({ maxMinor: 50 })] }), "MWK").join(" ")).toMatch(/maximum/);
    expect(paymentConfigProblems(cfg({ gateways: [gw({ feePct: 40 })] }), "MWK").join(" ")).toMatch(/fees/);
    expect(paymentConfigProblems(cfg({ gateways: [gw(), gw()] }), "MWK").join(" ")).toMatch(/once/);
    expect(paymentConfigProblems(cfg({ gateways: [gw({ mode: "test" })] }), "MWK").join(" ")).toMatch(/production/);
    expect(paymentConfigProblems(cfg({ routingEnabled: false, gateways: [gw({ mode: "test" })] }), "MWK")).toEqual([]);
  });
  it("orders enabled gateways by priority and checks amount limits", () => {
    const c = cfg({ gateways: [gw({ providerId: "b", priority: 2 }), gw({ providerId: "a", priority: 1 }), gw({ providerId: "off", priority: 0, enabled: false })] });
    expect(gatewayOrder(c).map((g) => g.providerId)).toEqual(["a", "b"]);
    expect(withinLimits(gw(), 100)).toBe(true); expect(withinLimits(gw(), 99)).toBe(false); expect(withinLimits(gw(), 1_000_001)).toBe(false);
  });
});

describe("activation checklist", () => {
  const country = { currency: "MWK", callingCode: "265", timezone: "Africa/Blantyre", language: "en", tax: { mode: "exclusive" } };
  const pay: PaymentCountryConfig = { routingEnabled: true, autoFailover: true, gateways: [gw()] };
  const none = { smsFallsBackToDeployment: false, paymentsFallBackToDeployment: false };
  it("pilot needs profile, tax, SMS and payments; active also needs KYC, legal, terms and settlement", () => {
    expect(missingFor(activationChecklist({ ...country, tax: { mode: "not_configured" } }, null, null, none), "pilot").map((i) => i.key)).toEqual(["tax", "sms", "payments"]);
    const ready = activationChecklist(country, sms(), pay, none);
    expect(missingFor(ready, "pilot")).toEqual([]);
    expect(missingFor(ready, "active").map((i) => i.key)).toEqual(["kyc", "legal", "terms", "settlement", "commerce"]);
    const full = activationChecklist({ ...country, compliance: { kycDocuments: ["National ID"], legalReview: { status: "approved" } },
      policies: { termsUrl: "https://t", privacyUrl: "https://p", refundPolicyUrl: "https://r" }, settlement: { currency: "MWK" } }, sms(), pay, { ...none, commerceOk: true });
    expect(missingFor(full, "active")).toEqual([]);
    expect(missingFor(activationChecklist(country, null, null, none), "planning")).toEqual([]);
  });
  it("routing switched off, or a disabled SMS setup, doesn't count — unless the home country keeps its deployment providers", () => {
    expect(missingFor(activationChecklist(country, sms({ enabled: false }), { ...pay, routingEnabled: false }, none), "pilot").map((i) => i.key)).toEqual(["sms", "payments"]);
    expect(missingFor(activationChecklist(country, null, null, { smsFallsBackToDeployment: true, paymentsFallBackToDeployment: true }), "pilot")).toEqual([]);
  });
});

describe("FX and consolidated reporting", () => {
  const rates = [
    { id: "r1", base: "MWK", quote: "ZMW", rate: 0.016, source: "RBM", asOfMs: 1000 },
    { id: "r2", base: "MWK", quote: "ZMW", rate: 0.015, source: "RBM", asOfMs: 5000 },
  ];
  it("uses the latest rate on or before the transaction, never a later one", () => {
    expect(rateAt(rates, "MWK", "ZMW", 999)).toBeNull();
    expect(rateAt(rates, "MWK", "ZMW", 4999)?.id).toBe("r1");
    expect(rateAt(rates, "MWK", "ZMW", 5000)?.id).toBe("r2");
    expect(rateAt(rates, "ZMW", "ZMW", 1)?.rate).toBe(1);
  });
  it("converts minor units across precisions with one rounding", () => {
    expect(convertMinor(100_000, 2, 2, 0.016)).toBe(1600);
    expect(convertMinor(12_345, 0, 2, 0.016)).toBe(19_752);
    expect(convertMinor(-333, 2, 2, 0.5)).toBe(-167);
  });
  it("keeps originals per country, converts copies at each event's rate and reports events without a rate", () => {
    const events = [
      { id: "e1", countryCode: "ZM", currency: "ZMW", amountMinor: 1000, atMs: 2000 },
      { id: "e2", countryCode: "MW", currency: "MWK", amountMinor: 100_000, atMs: 2000 },
      { id: "e3", countryCode: "MW", currency: "MWK", amountMinor: 100_000, atMs: 6000 },
      { id: "e4", countryCode: "MW", currency: "MWK", amountMinor: 50_000, atMs: 500 },
    ];
    const before = JSON.stringify(events);
    const r = consolidate(events, rates, { currency: "ZMW", precision: 2 }, [{ code: "ZM", currency: "ZMW", precision: 2 }, { code: "MW", currency: "MWK", precision: 2 }]);
    expect(JSON.stringify(events)).toBe(before);
    const mw = r.countries.find((c) => c.code === "MW")!;
    expect(mw).toMatchObject({ currency: "MWK", originalMinor: 250_000, convertedMinor: 1600 + 1500, unconverted: 1, unconvertedMinor: 50_000, events: 3 });
    expect(mw.ratesUsed.sort()).toEqual(["r1", "r2"]);
    expect(r.totalConvertedMinor).toBe(1000 + 3100);
    expect(r.eventsWithoutRate).toBe(1);
  });
});
