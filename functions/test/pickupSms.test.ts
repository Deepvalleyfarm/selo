/** Pickup SMS opt-in, coupon rules and reminder timing (pure logic). */
import { describe, expect, it } from "vitest";
import { SMS_TEMPLATES } from "../src/beem/sms-templates";
import { couponDisplayStatus, couponProblem, lusakaDate, lusakaTime, newCouponCode, normaliseCode, pickupSmsLines, reminderDue } from "../src/pickupSms";

const DAY = 86_400_000;
describe("pickup SMS lines", () => {
  it("opt-out: no charge, no line", () => expect(pickupSmsLines(false, 150, false)).toEqual({ optIn: false, feeNgwee: 0, discountNgwee: 0, netNgwee: 0 }));
  it("opt-in adds K1.50 as its own line", () => expect(pickupSmsLines(true, 150, false)).toEqual({ optIn: true, feeNgwee: 150, discountNgwee: 0, netNgwee: 150 }));
  it("a valid coupon keeps the fee line and cancels it with a discount line", () => expect(pickupSmsLines(true, 150, true)).toEqual({ optIn: true, feeNgwee: 150, discountNgwee: 150, netNgwee: 0 }));
  it("total = quote + K1.50 when opted in", () => { const quoteTotal = 12_345; expect(quoteTotal + pickupSmsLines(true, 150, false).netNgwee).toBe(12_495); });
});

describe("message text", () => {
  it("order pickup SMS, placeholders filled exactly", () =>
    expect(SMS_TEMPLATES.ORDER_PICKED_UP("Mama Bupe's Veg", "Chanda Mulenga", "14:35")).toBe(
      "Your order has been picked from Mama Bupe's Veg by Chanda Mulenga who picked the order and it's on its way to you. The rider should arrive at approximately 14:35."));
  it("parcel pickup SMS to the recipient", () =>
    expect(SMS_TEMPLATES.PARCEL_PICKED_UP("Bupe Mwanza", "Chanda Mulenga", "09:05")).toBe(
      "Your parcel from Bupe Mwanza has been picked up by Chanda Mulenga and is on its way to you. Estimated delivery time: 09:05."));
  it("ETA is a Zambia clock time (UTC+2)", () => {
    expect(lusakaTime(Date.UTC(2026, 10, 30, 12, 35))).toBe("14:35");
    expect(lusakaDate(Date.UTC(2026, 11, 30, 23, 0))).toBe("31/12/2026");
  });
  it("coupon SMS carries the code, amount and expiry", () => {
    const t = SMS_TEMPLATES.SMS_COUPON("SMS-ABC234", "K1.50", "30/12/2026");
    expect(t).toContain("SMS-ABC234"); expect(t).toContain("K1.50"); expect(t).toContain("30/12/2026");
  });
});

describe("coupons", () => {
  const now = Date.UTC(2026, 10, 30);
  const c = { status: "SENT" as const, expiresAt: now + 30 * DAY, buyerUid: "u1", buyerMsisdn: "+260971234567" };
  it("valid for its buyer", () => expect(couponProblem(c, { uid: "u1" }, now)).toBeNull());
  it("matches by phone when the uid isn't set", () => expect(couponProblem({ ...c, buyerUid: null as any }, { uid: "x", msisdn: "+260971234567" }, now)).toBeNull());
  it("rejects another buyer", () => expect(couponProblem(c, { uid: "u2", msisdn: "+260961111111" }, now)).toMatch(/another account/));
  it("rejects after 30 days", () => expect(couponProblem(c, { uid: "u1" }, now + 30 * DAY)).toMatch(/expired on/));
  it("rejects a redeemed coupon", () => expect(couponProblem({ ...c, status: "REDEEMED" }, { uid: "u1" }, now)).toMatch(/already been used/));
  it("rejects an unknown code", () => expect(couponProblem(null, { uid: "u1" }, now)).toMatch(/doesn't exist/));
  it("shows EXPIRED once past expiry, REDEEMED stays REDEEMED", () => {
    expect(couponDisplayStatus(c, now + 31 * DAY)).toBe("EXPIRED");
    expect(couponDisplayStatus({ ...c, status: "REDEEMED" }, now + 31 * DAY)).toBe("REDEEMED");
    expect(couponDisplayStatus(c, now)).toBe("SENT");
  });
  it("reminder only in the last 10 days, once, and never for redeemed/expired coupons", () => {
    const r = { ...c, reminderAt: null };
    expect(reminderDue(r, now + 19 * DAY)).toBe(false);
    expect(reminderDue(r, now + 20 * DAY)).toBe(true);
    expect(reminderDue({ ...r, reminderAt: now + 20 * DAY }, now + 21 * DAY)).toBe(false);
    expect(reminderDue({ ...r, status: "REDEEMED" }, now + 21 * DAY)).toBe(false);
    expect(reminderDue(r, now + 30 * DAY)).toBe(false);
  });
  it("codes are SMS- plus 6 unambiguous characters", () => {
    expect(newCouponCode()).toMatch(/^SMS-[A-HJ-NP-Z2-9]{6}$/);
    expect(normaliseCode(" sms-ab c2 ")).toBe("SMS-ABC2");
  });
});
