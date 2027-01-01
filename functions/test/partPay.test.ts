import { describe, expect, it } from "vitest";
import { AUTO_DEFAULTS, buildQuote, countryCfg, nextPayment, planPayments, type Service } from "../src/auto/core";
import { countryCfg as reCountry, RE_DEFAULTS } from "../src/realestate/core";
import { DEFAULT_CONFIG } from "../src/domain-defaults";
import { confirmPlan, shouldAutoCancel } from "../src/order-lifecycle";
import { handoverOf, legsFor, nextPart, paymentLimit, planPreview, refundByWallet } from "../src/payments/partPay";

const K = (k: number) => Math.round(k * 100);
const LIM = K(10_000);

describe("amounts around K10,000", () => {
  it("K9,999.99 and exactly K10,000 stay one payment; one ngwee more becomes two payable payments", () => {
    expect(planPreview(LIM - 1, LIM)).toMatchObject({ multiple: false, payments: 1, firstMinor: LIM - 1 });
    expect(planPreview(LIM, LIM)).toMatchObject({ multiple: false, payments: 1 });
    expect(planPreview(LIM + 1, LIM)).toMatchObject({ multiple: true, payments: 2, parts: [K(9_900.01), K(100)] });
  });
  it("K24,000 → 10,000 + 10,000 + 4,000; K20,050 never ends with K50", () => {
    expect(planPayments(K(24_000), LIM)).toEqual([K(10_000), K(10_000), K(4_000)]);
    expect(planPayments(K(20_050), LIM)).toEqual([K(10_000), K(9_950), K(100)]);
  });
  it("any total, limit and mix of buyer amounts: exact total, never over the limit or balance, never an unpayable rest", () => {
    let r = 7; const rnd = (n: number) => (r = (r * 48271) % 2147483647) % n;
    for (let i = 0; i < 3000; i++) {
      const total = 1 + rnd(K(60_000)), lim = [LIM, K(5_000), K(777.77), K(250)][rnd(4)];
      let paid = 0, n = 0;
      while (paid < total) {
        const asked = rnd(3) === 0 ? 1 + rnd(K(12_000)) : null;
        const a = nextPayment(total, paid, lim, asked), left = total - paid - a;
        expect(a).toBeGreaterThan(0); expect(a).toBeLessThanOrEqual(lim); expect(left).toBeGreaterThanOrEqual(0);
        if (left > 0) { expect(left).toBeGreaterThanOrEqual(K(100)); expect(a).toBeGreaterThanOrEqual(K(100)); }
        paid += a; if (++n > 2000) throw new Error("does not finish");
      }
      expect(paid).toBe(total);
    }
  });
  it("the buyer may pay less, never more; nothing after the total", () => {
    expect(nextPart(K(24_000), 0, LIM, K(3_000))).toBe(K(3_000));
    expect(nextPart(K(24_000), 0, LIM, K(50_000))).toBe(LIM);
    expect(nextPart(K(24_000), K(20_000), LIM, K(50_000))).toBe(K(4_000));
    expect(nextPart(K(24_000), K(24_000), LIM)).toBe(0);
  });
});

describe("limits by country and network", () => {
  it("Zambia: K10,000 by default; a network can only lower it", () => {
    expect(paymentLimit("ZM", "airtel", DEFAULT_CONFIG)).toBe(LIM);
    expect(paymentLimit("ZM", "MTN", { maxPaymentKwacha: 10_000, maxPaymentMtnKwacha: 5_000 })).toBe(K(5_000));
    expect(paymentLimit("ZM", "airtel", { maxPaymentKwacha: 10_000, maxPaymentAirtelKwacha: 20_000 })).toBe(LIM);
    expect(paymentLimit("ZM", null, {})).toBe(LIM);
  });
  it("other countries: their own setting, or none", () => {
    expect(paymentLimit("MW", "tnm", DEFAULT_CONFIG, { maxPaymentMinor: 75_000_000, maxPaymentByProvider: { tnm: 50_000_000 } })).toBe(50_000_000);
    expect(paymentLimit("MW", "tnm", DEFAULT_CONFIG, {})).toBeNull();
    expect(planPreview(99_000_000, null)).toMatchObject({ multiple: false, payments: 1 });
  });
  it("property and car payments use the K10,000 limit too", () => {
    expect(reCountry(RE_DEFAULTS, "ZM").maxTxnMinor).toBe(LIM);
    expect(countryCfg(AUTO_DEFAULTS, "ZM").maxTxnMinor).toBe(LIM);
  });
});

describe("cars and property are handed over, not delivered", () => {
  const car = { id: "a", title: "2017 Toyota Fortuner", category: "Cars", priceNgwee: K(350_000) };
  const house = { id: "b", title: "3 bedroom house in Chalala", category: "Property", priceNgwee: K(900_000) };
  const part = { id: "c", title: "Toyota brake pads", category: "Auto Parts", priceNgwee: K(650) };
  it("car and property are recognised; car parts and other goods are ordinary products", () => {
    expect(handoverOf([car], [1])).toEqual({ kind: "car", problem: null });
    expect(handoverOf([house], [1])).toEqual({ kind: "property", problem: null });
    expect(handoverOf([part], [2])).toEqual({ kind: null, problem: null });
  });
  it("a mixed cart or several of one car is refused with what to do", () => {
    expect(handoverOf([car, part], [1, 1]).problem).toMatch(/bought on its own.*Remove "2017 Toyota Fortuner"/);
    expect(handoverOf([car], [2]).problem).toMatch(/one at a time/);
  });
  it("a dealer's transport service is never added unless the buyer picks it", () => {
    const s = (id: string, kind: string, mandatory: boolean) => ({ id, kind, name: id, description: "", priceMinor: K(500), provider: "", payee: "DEALER", mandatory, days: 1, active: true }) as Service;
    const sv = [s("move", "delivery", true), s("check", "inspection", true)];
    expect(buildQuote({ label: "Car", priceMinor: K(100_000) }, sv, []).lines.map((l) => l.kind)).toEqual(["vehicle", "inspection"]);
    expect(buildQuote({ label: "Car", priceMinor: K(100_000) }, sv, ["move"]).servicesMinor).toBe(K(1_000));
  });
});

describe("escrow legs and refunds", () => {
  const o = { goodsNgwee: K(24_000), deliveryNgwee: K(80), serviceFeeNgwee: K(5), processingFeeNgwee: K(3), pickupSmsFeeNgwee: 100, smsCouponDiscountNgwee: 0 };
  it("payments together hold exactly the order's legs", () => {
    const total = K(24_089), sum = new Map<string, number>(); let held = 0;
    for (const a of planPayments(total, LIM)) { for (const [l, x] of legsFor(o, held, a)) sum.set(l, (sum.get(l) ?? 0) + x); held += a; }
    expect(Object.fromEntries(sum)).toEqual({ goods: K(24_000), delivery_fee: K(80), service_fee: K(5), processing_fee: K(3), sms_fee: 100 });
    expect(() => legsFor(o, total, 1)).toThrow();
  });
  it("a refund goes back to the wallets it came from", () => {
    const pays = [{ seq: 1, msisdn: "A", appliedMinor: 100 }, { seq: 2, msisdn: "B", appliedMinor: 60 }];
    expect(refundByWallet(160, pays)).toEqual([["B", 60], ["A", 100]]);
    expect(refundByWallet(70, pays)).toEqual([["B", 60], ["A", 10]]);
    expect(() => refundByWallet(161, pays)).toThrow();
  });
});

describe("part-paid orders in the order rules", () => {
  const ts = (ms: number) => ({ toMillis: () => ms }) as any;
  it("can't be packed, with a clear message", () => expect(confirmPlan({ state: "INITIATED", payPlan: { receivedMinor: 1 } } as any)).toMatchObject({ action: "refuse", message: expect.stringMatching(/part of this order/) }));
  it("the 60-minute rule starts at full payment and never applies to a handover", () => {
    const t = Date.now(), h = 3_600_000, base = { state: "ESCROW_LOCKED", createdAt: ts(t - 48 * h) } as any;
    expect(shouldAutoCancel({ ...base, fundedAt: ts(t - 10 * 60_000) }, t, 60)).toBe(false);
    expect(shouldAutoCancel({ ...base, fundedAt: ts(t - 2 * h) }, t, 60)).toBe(true);
    expect(shouldAutoCancel({ ...base, fulfilment: "handover" }, t, 60)).toBe(false);
  });
});
