import { describe, expect, it } from "vitest";
import { assertTransition, confirmPlan, isRegression, isSellerConfirmed, riderMaySee, shouldAutoCancel, type RiderLike } from "../src/order-lifecycle";

const ts = (ms: number) => ({ toMillis: () => ms });
const NOW = 1_800_000_000_000;
const minAgo = (m: number) => ts(NOW - m * 60_000);

describe("seller confirmation & transitions (Defect 1)", () => {
  it("a confirmed order stays confirmed: packedAt / sellerConfirmedAt / later states", () => {
    expect(isSellerConfirmed({ state: "ESCROW_LOCKED" })).toBe(false);
    expect(isSellerConfirmed({ state: "ESCROW_LOCKED", packedAt: ts(NOW) })).toBe(true);
    expect(isSellerConfirmed({ state: "ESCROW_LOCKED", sellerConfirmedAt: ts(NOW) })).toBe(true);
    for (const s of ["BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "DELIVERED"]) expect(isSellerConfirmed({ state: s })).toBe(true);
  });
  it("backwards moves are regressions; forward moves are not", () => {
    expect(isRegression("BROADCASTING", "ESCROW_LOCKED")).toBe(true);
    expect(isRegression("RIDER_ASSIGNED", "ESCROW_LOCKED")).toBe(true);
    expect(isRegression("REFUNDED", "BROADCASTING")).toBe(true);
    expect(isRegression("ESCROW_LOCKED", "BROADCASTING")).toBe(false);
    expect(isRegression("RIDER_ASSIGNED", "BROADCASTING")).toBe(false); // rider released the job: back to riders, still confirmed
  });
  it("assertTransition rejects stale reads and moves outside the state machine", () => {
    expect(() => assertTransition("ESCROW_LOCKED", "ESCROW_LOCKED", "BROADCASTING")).not.toThrow();
    expect(() => assertTransition("BROADCASTING", "ESCROW_LOCKED", "REFUNDED")).toThrow(/stale_state/);
    expect(() => assertTransition("BROADCASTING", "BROADCASTING", "ESCROW_LOCKED" as any)).toThrow(/invalid_transition/);
  });
  it("Confirm & pack plan is the same for every client and idempotent", () => {
    expect(confirmPlan({ state: "ESCROW_LOCKED" })).toEqual({ action: "release" });
    expect(confirmPlan({ state: "ESCROW_LOCKED", orgId: "r1" }).action).toBe("refuse");
    expect(confirmPlan({ state: "BROADCASTING" })).toEqual({ action: "rebroadcast" });
    expect(confirmPlan({ state: "RIDER_ASSIGNED" })).toEqual({ action: "mark_packed" });
    expect(confirmPlan({ state: "RIDER_ASSIGNED", packedAt: ts(NOW) })).toEqual({ action: "already" });
    expect(confirmPlan({ state: "REFUNDED" }).action).toBe("refuse");
    expect(confirmPlan({ state: "INITIATED" }).action).toBe("refuse");
  });
});

describe("60-minute auto-cancel (Defect 5)", () => {
  const paid = (createdMinAgo: number, extra = {}) => ({ state: "ESCROW_LOCKED", createdAt: minAgo(createdMinAgo), ...extra });
  it("cancels only unconfirmed paid orders placed 60+ minutes ago", () => {
    expect(shouldAutoCancel(paid(59), NOW)).toBe(false);
    expect(shouldAutoCancel(paid(60), NOW)).toBe(true);
    expect(shouldAutoCancel(paid(61), NOW)).toBe(true);
  });
  it("seller confirmed at minute 59 → never cancelled (checked at 61 and later)", () => {
    const o = paid(61, { packedAt: minAgo(2), sellerConfirmedAt: minAgo(2) });
    expect(shouldAutoCancel(o, NOW)).toBe(false);
    expect(shouldAutoCancel({ ...o, state: "BROADCASTING" }, NOW + 10 * 3_600_000)).toBe(false);
  });
  it("never cancels restaurant orders, parcels, unpaid or already closed orders", () => {
    expect(shouldAutoCancel(paid(90, { orgId: "r1" }), NOW)).toBe(false);
    expect(shouldAutoCancel(paid(90, { isParcel: true }), NOW)).toBe(false);
    expect(shouldAutoCancel({ ...paid(90), state: "INITIATED" }, NOW)).toBe(false);
    expect(shouldAutoCancel({ ...paid(90), state: "REFUNDED" }, NOW)).toBe(false);
    expect(shouldAutoCancel({ state: "ESCROW_LOCKED" }, NOW)).toBe(false); // no placement time: never guessed
  });
  it("respects a configured window", () => expect(shouldAutoCancel(paid(31), NOW, 30)).toBe(true));
});

describe("riders who were offline see open orders (Defect 3)", () => {
  const rider = (x: Partial<RiderLike> = {}): RiderLike => ({ uid: "r1", online: true, accountActive: true, fleetExclusive: false, withinHours: true, activeCount: 0,
    zoneIds: ["z1"], geo: null, ...x });
  const open = { state: "BROADCASTING", riderUid: null, zoneId: "z1", pickupGeo: { lat: -15.405, lng: 28.245 }, packedAt: ts(NOW) };
  const opts = { maxConcurrent: 4, nearbyKm: 10 };
  it("zone or nearby riders see unassigned packed orders", () => {
    expect(riderMaySee(open, rider(), opts)).toBe(true);
    expect(riderMaySee(open, rider({ zoneIds: ["other"], geo: { lat: -15.43, lng: 28.27 } }), opts)).toBe(true);
    expect(riderMaySee({ ...open, zoneId: null }, rider({ zoneIds: ["z2"] }), { ...opts, pickupZoneIds: ["z2"] })).toBe(true);
  });
  it("orders accepted by another rider are excluded", () => {
    expect(riderMaySee({ ...open, riderUid: "other" }, rider(), opts)).toBe(false);
    expect(riderMaySee({ ...open, state: "RIDER_ASSIGNED", riderUid: "other" }, rider(), opts)).toBe(false);
  });
  it("offline, unverified, busy, fleet, off-hours, far or declined riders don't", () => {
    for (const r of [rider({ online: false }), rider({ accountActive: false }), rider({ activeCount: 4 }), rider({ fleetExclusive: true }), rider({ withinHours: false }),
      rider({ zoneIds: ["other"], geo: { lat: -12.8, lng: 28.2 } })]) expect(riderMaySee(open, r, opts)).toBe(false);
    expect(riderMaySee({ ...open, declinedBy: ["r1"] }, rider(), opts)).toBe(false);
  });
  it("when nobody was in the area at broadcast, any online rider may take it", () => {
    expect(riderMaySee({ ...open, zoneId: null, dispatchDiag: { inZone: 0, nearby: 0 } }, rider({ zoneIds: ["other"] }), opts)).toBe(true);
  });
});
