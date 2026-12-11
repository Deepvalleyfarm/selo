/**
 * Business rides (PRD §12.1) on the existing corporate accounts (logistics/orgs): authorised bookers are the account's
 * members who may book (shipments.book), each ride carries the account's booking reference, the account sets limits
 * per trip and per month, and finance gets a monthly ride statement. Rides are paid by mobile money at boarding like
 * any ride (by the booker or the passenger). Postpaid billing for rides is not enabled.
 */
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { cleanOrgMobility, monthKey } from "./modes";

/** Get or set the account's ride rules (account owners and admins). */
export const org_mobilitySettings = onCall(async (req) => {
  const { requireLogistics, orgRef, lgAudit } = await import("../logistics/orgs");
  const set = req.data?.set;
  const { uid, orgId, org } = await requireLogistics(req, req.data?.orgId, set ? "settings.manage" : "reports.view", false);
  if (org.kind !== "corporate") throw new HttpsError("failed-precondition", "Business rides are for corporate accounts.");
  if (!set) return { mobility: cleanOrgMobility(org.mobility) };
  const next = cleanOrgMobility(set);
  await orgRef(orgId).update({ mobility: next });
  await lgAudit(orgId, uid, "mobility.settings", org.mobility ?? null, next);
  return { mobility: next };
});

/** Monthly statement: every ride booked on the account, who travelled, the reference and what was paid. */
export const org_rideStatement = onCall(async (req) => {
  const { requireLogistics } = await import("../logistics/orgs");
  const { orgId, org } = await requireLogistics(req, req.data?.orgId, "billing.view", false);
  const month = /^\d{6}$/.test(String(req.data?.month ?? "")) ? String(req.data.month) : monthKey(Date.now());
  const from = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4)) - 1, 1), to = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4)), 1);
  const snap = await db.collection("trips").where("orgId", "==", orgId).where("createdAt", ">=", new Date(from)).where("createdAt", "<", new Date(to)).limit(1000).get();
  const rows = snap.docs.map((d) => {
    const t = d.data();
    const paid = t.escrowStatus === "HELD" || t.escrowStatus === "RELEASED";
    return { id: d.id, atMs: t.createdAt?.toMillis?.() ?? null, status: t.status, booker: t.bookerName ?? "", passenger: t.passengerName ?? "", reference: t.businessRef ?? "",
      pickup: t.pickup?.label, dropoff: t.dropoff?.label, distanceKm: t.distanceKm, fareNgwee: t.fees?.fareNgwee ?? 0, paid, refunded: t.escrowStatus === "REFUNDED" };
  }).sort((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0));
  const spend = (await db.doc(`orgRideSpend/${orgId}_${month}`).get()).data();
  return { orgName: org.tradingName ?? org.legalName ?? "", month, currency: snap.docs[0]?.get("currency") ?? "ZMW", rides: rows,
    totals: { rides: rows.filter((r) => r.paid).length, paidNgwee: rows.filter((r) => r.paid).reduce((s, r) => s + r.fareNgwee, 0), countedNgwee: Number(spend?.spentNgwee ?? 0) },
    limits: cleanOrgMobility(org.mobility) };
});
