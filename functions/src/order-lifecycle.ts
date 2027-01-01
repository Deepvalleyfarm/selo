/**
 * Order lifecycle rules shared by the callables, the payment webhook and the scheduled jobs (pure, unit-tested).
 *
 * Seller confirmation is recorded as `sellerConfirmedAt` + `packedAt` and the move ESCROW_LOCKED → BROADCASTING in one
 * transaction. Once an order is confirmed it can only move forward (rider accept, pickup, delivery) or be refunded by an
 * explicit action (seller reject, dispute), never back to "awaiting confirmation" and never by the 60-minute auto-cancel.
 */
import { canTransition, haversineKm, type OrderState } from "./domain";

type Ts = { toMillis(): number } | null | undefined;
export type OrderLike = {
  state?: string; packedAt?: unknown; sellerConfirmedAt?: unknown; orgId?: string | null; isParcel?: boolean;
  createdAt?: Ts; /** Paid in parts: when the last part arrived. */ fundedAt?: Ts; fulfilment?: string | null; payPlan?: { receivedMinor?: number } | null; riderUid?: string | null; zoneId?: string | null; pickupGeo?: { lat: number; lng: number } | null;
  declinedBy?: string[]; notifiedRiders?: string[]; dispatchDiag?: { inZone?: number; nearby?: number } | null;
  /** Local-currency commerce: riders only see orders in their own country (absent = Zambia). */
  countryCode?: string | null;
};

/** States in which the seller has nothing left to confirm. */
const AFTER_CONFIRM = new Set(["BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE", "DELIVERED", "COMPLETED", "PAYOUT_PENDING_RETRY",
  "DELIVERY_FAILED", "DISPUTED"]);

/** True once the seller tapped Confirm & pack (or the order is already past that step). */
export function isSellerConfirmed(o: OrderLike): boolean {
  return Boolean(o.packedAt || o.sellerConfirmedAt) || AFTER_CONFIRM.has(String(o.state));
}

/** Throws when a move is not in the state machine, or when the stored state is not the one the caller read. */
export function assertTransition(current: string | undefined, from: OrderState, to: OrderState) {
  if (current !== from) throw new Error(`stale_state: order is ${current ?? "missing"}, expected ${from} for ${from} → ${to}`);
  if (!canTransition(from, to)) throw new Error(`invalid_transition: ${from} → ${to}`);
}

/** A write that moves an order backwards out of a confirmed state (the regression Defect 1 described). */
export function isRegression(before: string | undefined, after: string | undefined): boolean {
  if (!before || !after || before === after) return false;
  return !canTransition(before as OrderState, after as OrderState);
}

export type ConfirmPlan =
  | { action: "release" }                // ESCROW_LOCKED → BROADCASTING and call riders
  | { action: "rebroadcast" }            // already broadcasting, no rider yet: offer it again
  | { action: "mark_packed" }            // rider already assigned / later: just record packedAt
  | { action: "already" }                // confirmed before; nothing to change
  | { action: "refuse"; message: string };

/** What Confirm & pack does for an order in a given state. Identical for every client (app, web, agent). */
export function confirmPlan(o: OrderLike): ConfirmPlan {
  switch (o.state) {
    case "ESCROW_LOCKED": return o.orgId ? { action: "refuse", message: "Restaurant orders are confirmed from the kitchen screen." } : { action: "release" };
    case "BROADCASTING": return o.riderUid ? { action: "already" } : { action: "rebroadcast" };
    case "RIDER_ASSIGNED": return o.packedAt ? { action: "already" } : { action: "mark_packed" };
    case "INITIATED": return { action: "refuse", message: (o.payPlan?.receivedMinor ?? 0) > 0 ? "The buyer has paid part of this order. Wait until it's fully paid before you pack it." : "This order isn't paid yet." };
    case "REFUNDED": case "CANCELLED": return { action: "refuse", message: "This order was cancelled and the buyer refunded." };
    default: return { action: "already" };
  }
}

/** Minutes after placement an unconfirmed paid order is cancelled and refunded. */
export const DEFAULT_UNCONFIRMED_CANCEL_MIN = 60;

/**
 * The 60-minute rule. Only a paid (ESCROW_LOCKED) marketplace order the seller has not confirmed, placed at least
 * `cancelMin` minutes ago. Restaurant orders follow the kitchen's own timeout; parcels have no seller step.
 */
export function shouldAutoCancel(o: OrderLike, nowMs: number, cancelMin = DEFAULT_UNCONFIRMED_CANCEL_MIN): boolean {
  if (o.state !== "ESCROW_LOCKED" || o.orgId || o.isParcel || o.fulfilment === "handover" || isSellerConfirmed(o)) return false;
  const placed = (o.fundedAt ?? o.createdAt)?.toMillis?.(); // paid in parts: the hour starts when the order is fully paid
  if (!placed) return false;
  return nowMs - placed >= cancelMin * 60_000;
}

export type RiderLike = {
  uid: string; online: boolean; accountActive: boolean; fleetExclusive: boolean; withinHours: boolean; activeCount: number;
  zoneIds: string[]; geo?: { lat: number; lng: number } | null; countryCode?: string | null;
};

/**
 * May this rider see an unassigned, ready order (pull list / coming online)? Same area rule as the live broadcast: the
 * rider activated a zone at the pickup, or is within `nearbyKm` of it, or nobody in the area was available when it was
 * broadcast (then every online rider is offered it).
 */
export function riderMaySee(o: OrderLike, r: RiderLike, opts: { maxConcurrent: number; nearbyKm: number; pickupZoneIds?: string[] }): boolean {
  if (o.state !== "BROADCASTING" || o.riderUid) return false;
  if (!r.online || !r.accountActive || r.fleetExclusive || !r.withinHours || r.activeCount >= opts.maxConcurrent) return false;
  if ((o.declinedBy ?? []).includes(r.uid)) return false;
  if ((o.countryCode ?? "ZM") !== (r.countryCode ?? "ZM")) return false;
  const zones = new Set([...(opts.pickupZoneIds ?? []), ...(o.zoneId ? [o.zoneId] : [])]);
  if (r.zoneIds.some((z) => zones.has(z))) return true;
  if (o.pickupGeo && r.geo && Number.isFinite(r.geo.lat) && haversineKm(o.pickupGeo, r.geo) <= opts.nearbyKm) return true;
  const d = o.dispatchDiag;
  return Boolean(d && (d.inZone ?? 0) === 0 && (d.nearby ?? 0) === 0);
}
