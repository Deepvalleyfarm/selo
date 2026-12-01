/**
 * What an order change means for the restaurant: which integration event to send and which notification to raise.
 * Pure (before → after), unit-tested; the order trigger calls it once per write.
 */
import type { EventType } from "./integration-rules";
import type { NotificationType } from "./notifications";

export interface OrderChange { event?: EventType; notify?: { type: NotificationType; title: string; body: string }; key: string }

const ref = (id: string) => `#${id.slice(-6).toUpperCase()}`;

export function orderChanges(id: string, before: any | undefined, after: any): OrderChange[] {
  const out: OrderChange[] = [];
  const kb = before?.kitchen?.status, ka = after?.kitchen?.status;
  const sb = before?.state, sa = after?.state;
  const who = after?.branchName ? ` at ${after.branchName}` : "";
  if (ka && ka !== kb) {
    switch (ka) {
      case "awaiting_acceptance": out.push({ key: "paid", event: "order.paid", notify: { type: "new_order", title: `New order ${ref(id)}`, body: `${after.items?.length ?? 0} item(s)${who}, ${after.fulfilment === "collection" ? "collection" : "delivery"}. Accept it now.` } }); break;
      case "accepted": out.push({ key: "accepted", event: "order.accepted", notify: { type: "order_accepted", title: `Order ${ref(id)} accepted`, body: `Accepted${who}.` } }); break;
      case "preparing": out.push({ key: "preparing", event: "order.preparing" }); break;
      case "ready": out.push({ key: "ready", event: "order.ready", notify: { type: "order_ready", title: `Order ${ref(id)} ready`, body: after.fulfilment === "collection" ? "Waiting for the customer to collect." : after.riderUid ? "The rider can pick it up." : "Waiting for a rider." } }); break;
      case "collected": out.push({ key: "collected", event: "order.collected" }); break;
      case "handed_over": out.push({ key: "handed_over", event: "order.picked_up" }); break;
      case "rejected": out.push({ key: "rejected", event: "order.rejected", notify: { type: "order_cancelled", title: `Order ${ref(id)} rejected`, body: after.kitchen?.rejectReason ?? "Rejected." } }); break;
      case "cancelled": out.push({ key: "cancelled", event: "order.cancelled", notify: { type: "order_cancelled", title: `Order ${ref(id)} cancelled`, body: after.kitchen?.cancelReason ?? "Cancelled." } }); break;
    }
  }
  if (sa && sa !== sb) {
    if (sa === "RIDER_ASSIGNED") out.push({ key: `rider_${after.riderUid ?? ""}`, notify: { type: "rider_assigned", title: `Rider for ${ref(id)}`, body: `${after.riderName ?? "A rider"} is on the way${who}.` } });
    if (sa === "DELIVERED" && after.fulfilment !== "collection") out.push({ key: "delivered", event: "order.delivered", notify: { type: "delivered", title: `Order ${ref(id)} delivered`, body: "The customer confirmed delivery." } });
    if (sa === "REFUNDED") out.push({ key: "refunded", event: "order.refunded" });
    if (sa === "DISPUTED") out.push({ key: "disputed", notify: { type: "refund_request", title: `Refund request on ${ref(id)}`, body: after.disputeReason ?? "The customer opened a dispute. Review it in Orders." } });
  }
  if (after?.paymentStatus === "FAILED" && before?.paymentStatus !== "FAILED")
    out.push({ key: "payment_failed", notify: { type: "payment_failed", title: `Payment failed for ${ref(id)}`, body: "The customer's mobile money payment didn't go through; the order won't reach the kitchen." } });
  return out;
}
