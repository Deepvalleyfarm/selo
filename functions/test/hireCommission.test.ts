import { describe, expect, it } from "vitest";
import { revenueStreams } from "../src/franchise/partnerModel";
import { payerOf } from "../src/franchise/modules";

describe("car hire earns partner commission (Automotive)", () => {
  it("listing subscriptions, rental commission, booking and cancellation fees are Automotive revenue", () => {
    expect(revenueStreams({ source: "vehicle_subscription", amountNgwee: 30_000 }, false)).toEqual({ automotive: 30_000 });
    expect(revenueStreams({ source: "rental_commission", amountNgwee: 18_000 }, false)).toEqual({ automotive: 18_000 });
    expect(revenueStreams({ source: "booking_fee", amountNgwee: 2_000 }, false)).toEqual({ automotive: 2_000 });
    expect(revenueStreams({ source: "cancellation", amountNgwee: 5_000, rentalId: "r1" } as any, false)).toEqual({ automotive: 5_000 });
    expect(revenueStreams({ source: "cancellation", amountNgwee: 5_000 }, false)).toEqual({});
  });
  it("the operator pays the listing fee and commission; the renter the booking and cancellation fees", () => {
    expect(payerOf("vehicle_subscription", "automotive")).toBe("seller");
    expect(payerOf("rental_commission", "automotive")).toBe("seller");
    expect(payerOf("booking_fee", "automotive")).toBe("buyer");
    expect(payerOf("cancellation", "automotive")).toBe("buyer");
  });
});
