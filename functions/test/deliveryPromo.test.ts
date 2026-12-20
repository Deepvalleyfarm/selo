import { describe, expect, it } from "vitest";
import { applyFixedDelivery, cleanPromo, normalisePromoCode, promoFeeSnapshot, promoProblem, reconcile, SELOTEST1 } from "../src/deliveryPromo-rules";
import { split } from "../src/domain";

const ctx = { currency: "ZMW", countryCode: "ZM", collection: false, buyerUses: 0 };
const live = { ...SELOTEST1, redemptions: 0 };

describe("delivery promotion rules", () => {
  it("codes are case- and space-insensitive", () => {
    expect(normalisePromoCode(" selotest1 ")).toBe("SELOTEST1");
    expect(normalisePromoCode("x")).toBeNull(); expect(normalisePromoCode("SELO-TEST")).toBeNull();
  });
  it("SELOTEST1: K1 for the buyer, K1 for the rider, no expiry, no caps", () => {
    expect(SELOTEST1).toMatchObject({ customerDeliveryNgwee: 100, riderCreditNgwee: 100, expiresAt: null, maxRedemptions: null, maxPerBuyer: null, active: true });
  });
  it("the rider credit always equals the buyer's delivery payment, and expiry is refused", () => {
    expect(cleanPromo({ code: "ABCD1", name: "Test", customerDeliveryNgwee: 250, riderCreditNgwee: 999 }).riderCreditNgwee).toBe(250);
    expect(() => cleanPromo({ code: "ABCD1", name: "Test", customerDeliveryNgwee: 100, expiresAt: 1 })).toThrow(/don't expire/);
    expect(() => cleanPromo({ code: "ABCD1", name: "Test", customerDeliveryNgwee: 100, maxRedemptions: 0 })).toThrow(/at least 1/);
  });
  it("who can use it", () => {
    expect(promoProblem(live, ctx)).toBeNull();
    expect(promoProblem(undefined, ctx)).toMatch(/isn't valid/);
    expect(promoProblem({ ...live, active: false }, ctx)).toMatch(/no longer active/);
    expect(promoProblem(live, { ...ctx, collection: true })).toMatch(/delivery orders/);
    expect(promoProblem(live, { ...ctx, currency: "MWK", countryCode: "MW" })).toMatch(/country/);
    expect(promoProblem({ ...live, maxRedemptions: 3, redemptions: 3 }, ctx)).toMatch(/fully used/);
    expect(promoProblem({ ...live, maxPerBuyer: 1 }, { ...ctx, buyerUses: 1 })).toMatch(/maximum/);
  });
  it("replaces the delivery fee whatever the distance and recomputes only the processing fee", () => {
    for (const delivery of [1_100, 4_850, 23_000]) {
      const q = { goodsNgwee: 10_000, deliveryNgwee: delivery, serviceFeeNgwee: 0, insurancePremiumNgwee: 0, processingFeeNgwee: Math.round((10_000 + delivery) * 0.02), totalNgwee: 0 };
      q.totalNgwee = q.goodsNgwee + q.deliveryNgwee + q.processingFeeNgwee;
      const p = applyFixedDelivery(q, 100, 2);
      expect(p.deliveryNgwee).toBe(100); expect(p.normalDeliveryNgwee).toBe(delivery);
      expect(p.processingFeeNgwee).toBe(Math.round(10_100 * 0.02)); expect(p.totalNgwee).toBe(10_000 + 100 + p.processingFeeNgwee);
    }
  });
  it("with the promo fee snapshot the rider's share is the whole K1; the seller's share is unchanged", () => {
    const base = { flatPlatformFeeKwacha: 5, riderPlatformFeePct: 8, socialFundPct: 5, buyerServiceFeePct: 0 } as any;
    const promo = promoFeeSnapshot(base);
    expect(split(10_000, 100, promo).riderNetNgwee).toBe(100);
    expect(split(10_000, 100, promo).sellerNetNgwee).toBe(split(10_000, 1_100, base).sellerNetNgwee);
  });
  it("reconciliation", () => {
    expect(reconcile(100, 100, true).status).toBe("BALANCED");
    expect(reconcile(100, 0, false).status).toBe("OPEN");
    expect(reconcile(100, 200, true)).toMatchObject({ status: "MISMATCH", differenceNgwee: -100 });
  });
});
