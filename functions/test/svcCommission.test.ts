import { describe, expect, it } from "vitest";
import { applyPolicy } from "../src/hire/model";
import { buildSvcQuote, commissionTerms, DEFAULT_SERVICE_COMMISSION, settleSvc, type SvcQuote } from "../src/svc/model";
import { autoConfigProblems, autoWithDefaults, COUNTRY_DEFAULTS, countryCfg, settlement, type QuoteLine } from "../src/auto/core";
import { capShares, revenueStreams } from "../src/franchise/partnerModel";
import { applyPrecedence, payerOf } from "../src/franchise/modules";
import { serviceSource } from "../src/growth/engine";

const quote = (amountMinor: number, taxPct = 0, terms = DEFAULT_SERVICE_COMMISSION) => buildSvcQuote({ lines: [{ kind: "labour", label: "Work", amountMinor }], taxPct }, null, terms, applyPolicy) as SvcQuote;
const policy = (pct: number) => ({ fixedMinor: 0, pct, minMinor: null, maxMinor: null });

describe("car services: the 10%", () => {
  it("is 10% of the price before tax, from the provider's share, whatever the size", () => {
    expect(quote(100_000)).toMatchObject({ payableMinor: 100_000, commissionPreviewMinor: 10_000, providerNetPreviewMinor: 90_000 });
    expect(quote(100_000, 16)).toMatchObject({ payableMinor: 116_000, commissionPreviewMinor: 10_000, providerNetPreviewMinor: 106_000 });
    for (const n of [1, 5, 99, 101, 333_333, 123_456_789]) { const q = quote(n); expect(q.commissionPreviewMinor).toBe(Math.round(n / 10)); expect(q.commissionPreviewMinor + q.providerNetPreviewMinor).toBe(q.totalMinor); }
  });
  it("no policy = 10%; an approved policy wins, 0% included", () => {
    expect(commissionTerms(null, null)).toEqual(DEFAULT_SERVICE_COMMISSION);
    expect(commissionTerms(policy(0), null)!.pct).toBe(0); expect(commissionTerms(policy(12), null)!.pct).toBe(12);
  });
  it("extra work keeps the job's terms; a job from before the 10% rule stays without it", () => {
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
  it("10% on the dealer's services, none on third-party services, car commission unchanged", () => {
    const s = settlement(lines, COUNTRY_DEFAULTS);
    expect(s).toMatchObject({ commissionMinor: 72_000, serviceCommissionMinor: 15_000, platformFeeMinor: 10_000, thirdPartyMinor: 80_000, netMinor: 2_400_000 + 150_000 - 72_000 - 15_000 - 10_000 });
    expect(s.netMinor + s.platformMinor + s.thirdPartyMinor).toBe(s.totalMinor);
  });
  it("orders made before the change keep no service commission; saved empty tables become 10%; saved rates stay", () => {
    expect(settlement(lines, { ...COUNTRY_DEFAULTS, serviceCommissionPct: {} }).serviceCommissionMinor).toBe(0);
    const c = (t: unknown) => countryCfg(autoWithDefaults({ countries: { ZM: { serviceCommissionPct: t } } }), "ZM").serviceCommissionPct;
    expect(c({})).toEqual({ default: 10 }); expect(c(undefined)).toEqual({ default: 10 }); expect(c({ delivery: 0 })).toEqual({ default: 10, delivery: 0 });
    expect(settlement(lines, { ...COUNTRY_DEFAULTS, serviceCommissionPct: c({ delivery: 0 }) }).serviceCommissionMinor).toBe(0);
    expect(autoConfigProblems(autoWithDefaults({ countries: { ZM: { serviceCommissionPct: { default: 60 } } } })).join()).toMatch(/service commission/);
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
  it("referrers: one source per job or car sale, only from service commission", () => {
    const r = { source: "service_commission", jobId: "SJ1", providerUid: "p", customerUid: "c", amountNgwee: 10_000, grossNgwee: 100_000, countryCode: "ZM", currency: "ZMW" };
    expect(serviceSource(r)).toMatchObject({ calcId: "service_SJ1", sourceKind: "service", revenueNgwee: 10_000 });
    expect(serviceSource({ ...r, jobId: undefined, orderId: "VO1" })).toMatchObject({ calcId: "service_VO1", sourceKind: "vehicle" });
    expect(serviceSource({ ...r, source: "vehicle_sales" })).toBeNull(); expect(serviceSource({ ...r, amountNgwee: 0 })).toBeNull();
  });
});
