import { describe, expect, it } from "vitest";
import { DEFAULT_COMMISSION_PCT, applyPolicy, cleanPolicy } from "../src/hire/model";
import { buildSvcQuote, commissionTerms, DEFAULT_SERVICE_COMMISSION, settleSvc, type CommissionTerms, type SvcQuote } from "../src/svc/model";
import { autoConfigProblems, autoWithDefaults, COUNTRY_DEFAULTS, countryCfg, saleSplit, settlement, type QuoteLine } from "../src/auto/core";
import { ratePctProblem } from "../src/auto/commission";
import { capShares, revenueStreams } from "../src/franchise/partnerModel";
import { applyPrecedence, payerOf } from "../src/franchise/modules";
import { serviceSource } from "../src/growth/engine";

const TEN: CommissionTerms = { fixedMinor: 0, pct: 10, minMinor: null, maxMinor: null, beforeTax: true }, TEN_SALES = { commissionPct: 10, platformFeeMinor: 0 };
const quote = (amountMinor: number, taxPct = 0, terms: CommissionTerms = TEN) => buildSvcQuote({ lines: [{ kind: "labour", label: "Work", amountMinor }], taxPct }, null, terms, applyPolicy) as SvcQuote;
const policy = (pct: number) => ({ fixedMinor: 0, pct, minMinor: null, maxMinor: null });

describe("today's rates stay until a Super Admin changes them", () => {
  it("car sales 3% and K100; hire and services nothing without an approved rate", () => {
    expect(COUNTRY_DEFAULTS).toMatchObject({ commissionPct: 3, platformFeeMinor: 10_000 }); expect(COUNTRY_DEFAULTS.serviceCommissionPct ?? {}).toEqual({});
    expect(saleSplit(18_500_000, COUNTRY_DEFAULTS)).toMatchObject({ commissionMinor: 555_000, platformFeeMinor: 10_000, netMinor: 17_935_000 });
    expect(DEFAULT_COMMISSION_PCT).toBe(0); expect(quote(100_000, 16, commissionTerms(null, null)!)).toMatchObject({ commissionPreviewMinor: 0, providerNetPreviewMinor: 116_000 });
  });
  it("a services rate approved before this screen stays on the price including tax", () => {
    expect(quote(100_000, 16, commissionTerms(policy(8), null)!)).toMatchObject({ commissionPreviewMinor: 9_280, providerNetPreviewMinor: 106_720 });
  });
});

describe("car services at 10%", () => {
  it("is 10% of the price before tax, from the provider's share, whatever the size", () => {
    expect(quote(100_000)).toMatchObject({ payableMinor: 100_000, commissionPreviewMinor: 10_000, providerNetPreviewMinor: 90_000 });
    expect(quote(100_000, 16)).toMatchObject({ payableMinor: 116_000, commissionPreviewMinor: 10_000, providerNetPreviewMinor: 106_000 });
    for (const n of [1, 5, 99, 101, 333_333, 123_456_789]) { const q = quote(n); expect(q.commissionPreviewMinor).toBe(Math.round(n / 10)); expect(q.commissionPreviewMinor + q.providerNetPreviewMinor).toBe(q.totalMinor); }
  });
  it("no policy = no commission; an approved policy wins, 0% included", () => {
    expect(commissionTerms(null, null)).toEqual(DEFAULT_SERVICE_COMMISSION);
    expect(commissionTerms(policy(0), null)!.pct).toBe(0); expect(commissionTerms(policy(12), null)!.pct).toBe(12);
  });
  it("extra work keeps the job's terms; a job quoted without saved terms follows the policy, or none", () => {
    expect(commissionTerms(policy(15), { terms: policy(10) })!.pct).toBe(10);
    expect(commissionTerms(null, { terms: null })).toBeNull();
    expect(commissionTerms(policy(8), { terms: undefined })!.pct).toBe(8);
  });
  it("a refund cuts it in proportion and always balances", () => {
    expect(settleSvc({ totalMinor: 100_000, bookingFeeMinor: 0, commissionMinor: 10_000 }, 40_000)).toMatchObject({ commissionMinor: 6_000, providerMinor: 54_000, check: true });
    expect(settleSvc({ totalMinor: 100_000, bookingFeeMinor: 0, commissionMinor: 10_000 }, 100_000)).toMatchObject({ commissionMinor: 0, providerMinor: 0, check: true });
    for (let r = 0; r <= 1_001; r += 7) expect(settleSvc({ totalMinor: 1_001, bookingFeeMinor: 0, commissionMinor: 100 }, r).check).toBe(true);
  });
});

describe("services a dealer provides with a car", () => {
  const lines: QuoteLine[] = [{ kind: "vehicle", label: "Car", amountMinor: 2_400_000, payee: "DEALER" }, { kind: "delivery", label: "Transport", amountMinor: 150_000, payee: "DEALER" },
    { kind: "insurance", label: "Insurance", amountMinor: 80_000, payee: "THIRD_PARTY", provider: "Insurer" }] as QuoteLine[];
  const ten = { default: 10 };
  it("10% on the car and on the dealer's services, none on third-party services", () => {
    const s = settlement(lines, { ...TEN_SALES, serviceCommissionPct: ten });
    expect(s).toMatchObject({ commissionMinor: 240_000, serviceCommissionMinor: 15_000, platformFeeMinor: 0, thirdPartyMinor: 80_000, netMinor: 2_160_000 + 135_000 });
    expect(s.netMinor + s.platformMinor + s.thirdPartyMinor).toBe(s.totalMinor);
  });
  it("orders made before the change keep their own terms", () => {
    expect(settlement(lines, { commissionPct: 3, platformFeeMinor: 10_000, serviceCommissionPct: {} })).toMatchObject({ commissionMinor: 72_000, serviceCommissionMinor: 0, platformFeeMinor: 10_000 });
    expect(settlement(lines, { commissionPct: 3, platformFeeMinor: 10_000, serviceCommissionPct: { delivery: 5 } }).serviceCommissionMinor).toBe(7_500);
  });
});

describe("Automotive commission: rates", () => {
  it("K185,000 car at 10%: K18,500 to SeloNaChipa, K166,500 to the seller", () => {
    expect(saleSplit(18_500_000, TEN_SALES)).toMatchObject({ commissionMinor: 1_850_000, platformMinor: 1_850_000, netMinor: 16_650_000 });
  });
  it("every price and rate splits to the last ngwee; a fee never takes the seller below zero", () => {
    for (const price of [1, 5, 99, 101, 333_333, 18_500_001]) for (const commissionPct of [0, 2.5, 3, 10, 12.75, 20]) for (const platformFeeMinor of [0, 10_000]) {
      const s = saleSplit(price, { commissionPct, platformFeeMinor }); expect(s.netMinor + s.platformMinor).toBe(price); expect(s.netMinor).toBeGreaterThanOrEqual(0); }
  });
  it("a saved country keeps its rate; the range is checked", () => {
    expect(countryCfg(autoWithDefaults({ countries: { ZM: { commissionPct: 3, platformFeeMinor: 10_000 } } }), "ZM")).toMatchObject({ commissionPct: 3, platformFeeMinor: 10_000 });
    expect(countryCfg(autoWithDefaults({ countries: { ZM: {} } }), "ZM")).toMatchObject({ commissionPct: 3, platformFeeMinor: 10_000 });
    expect(autoConfigProblems(autoWithDefaults({ countries: { ZM: { commissionPct: 21 } } })).join()).toMatch(/20%/);
    expect([0, 10, 12.5, 20].map((p) => ratePctProblem("sales", p))).toEqual([null, null, null, null]);
    for (const p of [-1, 20.01, NaN]) expect(ratePctProblem("sales", p)).toMatch(/between 0% and 20%/);
    expect(ratePctProblem("hire", 30)).toBeNull(); expect(ratePctProblem("services", 31)).toMatch(/30%/); expect(ratePctProblem("sales", 10.123)).toMatch(/two decimals/);
    expect(cleanPolicy({ stream: "rental_commission", countryCode: "ZM", currency: "ZMW", period: "DAY", pct: 40 }, 1)).toMatch(/at most 30%/);
    expect(cleanPolicy({ stream: "rental_commission", countryCode: "ZM", currency: "ZMW", period: "DAY", pct: 0 }, 1)).toMatchObject({ pct: 0 });
  });
});

describe("sharing the 10%", () => {
  it("is Automotive revenue, paid by the provider", () => {
    expect(revenueStreams({ source: "service_commission", amountNgwee: 10_000 }, false)).toEqual({ automotive: 10_000 });
    expect(payerOf("service_commission", "automotive")).toBe("seller");
  });
  it("one partner share: the referral partner before the territory partner", () => {
    const t = [{ kind: "territory" as const, stream: "automotive" as const, orgId: "T", territoryId: "t", qualifyingNgwee: 10_000, ratePct: 20, amountNgwee: 2_000 }];
    const r = [{ kind: "referral" as const, stream: "automotive" as const, orgId: "R", territoryId: null, customerUid: "p", payer: "seller" as const, qualifyingNgwee: 10_000, ratePct: 20, amountNgwee: 2_000 }];
    expect(applyPrecedence(t, r, 0)).toEqual([]);
    expect(applyPrecedence(t, r, 50)[0].amountNgwee).toBe(1_000);
  });
  it("shares never add up to more than the limit, however high the rates are set", () => {
    const l = [{ amountNgwee: 10_000 }, { amountNgwee: 10_000 }, { amountNgwee: 5_000 }];
    expect(capShares(l, 8_000).reduce((a, x) => a + x.amountNgwee, 0)).toBeLessThanOrEqual(8_000);
    expect(capShares(l, 25_000)).toBe(l); expect(capShares(l, 0)).toEqual([]);
  });
  it("referrers: one source per job, hire or car sale, only from the commission", () => {
    const r = { source: "service_commission", jobId: "SJ1", providerUid: "p", customerUid: "c", amountNgwee: 10_000, grossNgwee: 100_000, countryCode: "ZM", currency: "ZMW" };
    expect(serviceSource(r)).toMatchObject({ calcId: "service_SJ1", sourceKind: "service", revenueNgwee: 10_000 });
    expect(serviceSource({ ...r, jobId: undefined, orderId: "VO1" })).toMatchObject({ calcId: "service_VO1", sourceKind: "vehicle" });
    expect(serviceSource({ ...r, source: "vehicle_sales", jobId: undefined, orderId: "VO1" })).toMatchObject({ calcId: "carsale_VO1", sourceKind: "vehicle" });
    expect(serviceSource({ ...r, source: "rental_commission", jobId: undefined, rentalId: "HR1" })).toMatchObject({ calcId: "hire_HR1", sourceKind: "hire" });
    expect(serviceSource({ ...r, source: "booking_fee" })).toBeNull(); expect(serviceSource({ ...r, amountNgwee: 0 })).toBeNull();
  });
});
