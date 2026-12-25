/**
 * Car Hire Phase 3 — tracking on the renter's phone (no GPS hardware). Only during an active hire, only after the
 * customer agrees (versioned consent), stoppable by the customer at any time (the operator is told). The phone sends
 * batches, including points buffered while offline, with their original times. Status is honest: live / delayed /
 * offline / permission revoked / stopped. Geofence and overdue alerts go to the operator. Points are kept for a limited
 * time after the hire and are visible only to the operator and staff. SOS uses the existing Guardian SOS.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { audit, notify, requireAdmin, requireUser } from "../util";
import { TRACK_CONSENT_VERSION, TRACK_LABEL, cleanGeofence, cleanPoints, outside, trackStatus } from "./model";
import { H, hireConfig, idOf, now } from "./store";

const ACTIVE = ["ACTIVE", "RETURN_OVERDUE"];
const link = (id: string) => `selo://hire/booking/${id}`;

/** Customer agrees to (or stops) tracking for this hire. */
export const hire_trackConsent = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const accept = req.data?.accept === true;
  const out = await db.runTransaction(async (tx) => {
    const ref = H.rental(id);
    const r = (await tx.get(ref)).data();
    if (!r || r.customerUid !== uid) throw new HttpsError("not-found", "Booking not found.");
    if (!["READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE"].includes(r.state)) throw new HttpsError("failed-precondition", "Tracking is only for the hire period.");
    const t = r.tracking ?? {};
    if (accept && req.data?.version !== TRACK_CONSENT_VERSION) throw new HttpsError("failed-precondition", "Read the current tracking notice first.", { version: TRACK_CONSENT_VERSION });
    tx.update(ref, { tracking: { ...t, consent: accept, revoked: !accept && t.consent === true, consentVersion: accept ? TRACK_CONSENT_VERSION : t.consentVersion ?? null,
      [accept ? "consentAtMs" : "revokedAtMs"]: now() }, updatedAtMs: now() });
    tx.set(db.collection(`rentals/${id}/timeline`).doc(), { event: accept ? "TRACKING_ON" : "TRACKING_OFF", by: uid, atMs: now() });
    return { r, wasOn: t.consent === true };
  });
  if (!accept && out.wasOn) await notify(out.r.operatorUid, "Tracking stopped by the customer", `${out.r.vehicleTitle}: the customer turned off location sharing.`, "HIRE", link(id)).catch(() => undefined);
  return { consent: accept, version: TRACK_CONSENT_VERSION };
});

/** The phone uploads a batch of points (live or buffered). Geofence alerts at most once an hour. */
export const hire_track = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const ref = H.rental(id);
  const r = (await ref.get()).data();
  if (!r || r.customerUid !== uid) throw new HttpsError("not-found", "Booking not found.");
  if (!ACTIVE.includes(r.state)) return { stop: true, status: "STOPPED" };
  if (r.tracking?.consent !== true) return { stop: true, status: r.tracking?.revoked ? "PERMISSION_REVOKED" : "NOT_CONSENTED" };
  const t = now();
  const pts = cleanPoints(req.data?.points, r.startMs, t);
  if (req.data?.permission === "denied") {
    await ref.update({ "tracking.permissionDenied": true, "tracking.permissionAtMs": t });
    if (r.tracking?.permissionDenied !== true) await notify(r.operatorUid, "Customer's location permission is off", `${r.vehicleTitle}: the phone stopped sharing location.`, "HIRE", link(id)).catch(() => undefined);
  }
  if (!pts.length) return { accepted: 0, status: trackStatus({ ...r.tracking, lastTs: r.tracking?.lastTs }, true, t) };
  const v = (await H.vehicle(r.vehicleId).get()).data() ?? {};
  const last = pts[pts.length - 1];
  const isOut = outside(v.geofence, last);
  const b = db.batch();
  for (let i = 0; i < pts.length; i += 100) b.set(ref.collection("track").doc(`${pts[i].ts}`), { pts: pts.slice(i, i + 100), atMs: t, from: pts[i].ts, to: pts[Math.min(i + 99, pts.length - 1)].ts });
  const newer = !r.tracking?.lastTs || last.ts > r.tracking.lastTs;
  const upd: Record<string, unknown> = { "tracking.receivedAtMs": t, "tracking.permissionDenied": false };
  if (newer) Object.assign(upd, { "tracking.lastTs": last.ts, "tracking.last": last });
  const alertDue = isOut && (!r.tracking?.geofenceAlertAtMs || t - r.tracking.geofenceAlertAtMs > 3_600_000);
  upd["tracking.outside"] = isOut;
  if (alertDue) upd["tracking.geofenceAlertAtMs"] = t;
  b.update(ref, upd);
  await b.commit();
  if (alertDue) await notify(r.operatorUid, "Car outside the allowed area", `${r.vehicleTitle} was reported outside the area you set (${v.geofence.radiusKm} km).`, "HIRE", link(id)).catch(() => undefined);
  return { accepted: pts.length, status: trackStatus({ ...r.tracking, lastTs: newer ? last.ts : r.tracking?.lastTs }, true, t) };
});

/** Operator (or staff) view: status, last point, recent path. The customer sees their own status only. */
async function view(id: string, r: any, withPath: boolean) {
  const t = now();
  const tr = r.tracking ?? {};
  const st = trackStatus({ ...tr, revoked: tr.revoked || tr.permissionDenied }, ACTIVE.includes(r.state), t);
  const out: any = { status: st, label: TRACK_LABEL[st], consent: tr.consent === true, lastTs: tr.lastTs ?? null, outside: tr.outside === true };
  if (withPath) {
    out.last = tr.last ?? null;
    const s = await H.rental(id).collection("track").orderBy("from", "desc").limit(10).get();
    out.path = s.docs.flatMap((d) => d.get("pts") as any[]).sort((a, b) => a.ts - b.ts).slice(-400).map((p) => ({ lat: p.lat, lng: p.lng, ts: p.ts }));
    out.note = "Location comes from the customer's phone. It stops when the phone is off, offline, or location is turned off; the last known point is shown with its time.";
  }
  return out;
}
export const hire_trackView = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const r = (await H.rental(id).get()).data();
  if (!r || (r.customerUid !== uid && r.operatorUid !== uid)) throw new HttpsError("not-found", "Booking not found.");
  return { tracking: await view(id, r, r.operatorUid === uid), consentVersion: TRACK_CONSENT_VERSION,
    notice: "While your hire is active, SeloNaChipa shares your phone's location with the operator so they can find the car if it's lost, stolen or overdue. Sharing stops automatically when the hire ends. You can stop it at any time; the operator is told. Location history is deleted after the retention period." };
});
export const admin_hire_trackView = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "dispatcher");
  const id = idOf(req.data?.id, "booking");
  const r = (await H.rental(id).get()).data();
  if (!r) throw new HttpsError("not-found", "Booking not found.");
  await audit(a, "hire.track.view", `rentals/${id}`, null, null, req.rawRequest?.ip);
  return { tracking: await view(id, r, true) };
});

/** Operator sets (or clears) the area a vehicle may be driven in. */
export const hire_geofenceSet = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.vehicleId, "vehicle");
  const g = cleanGeofence(req.data?.geofence);
  if (typeof g === "string") throw new HttpsError("invalid-argument", g);
  const ref = H.vehicle(id);
  const v = (await ref.get()).data();
  if (!v || v.ownerUid !== uid) throw new HttpsError("not-found", "Vehicle not found.");
  await ref.update({ geofence: g, trackingRequired: req.data?.trackingRequired === true, updatedAtMs: now() });
  return { geofence: g };
});

/** Delete location history once the retention period after the hire has passed. */
export async function purgeTracks(nowMs = now()) {
  const c = await hireConfig(true);
  const cutoff = nowMs - c.trackRetentionDays * 86_400_000;
  let n = 0;
  for (const state of ["COMPLETED", "CANCELLED"]) {
    const s = await H.rentals().where("state", "==", state).where("updatedAtMs", "<", cutoff).where("tracking.consent", "in", [true, false]).limit(50).get();
    for (const d of s.docs) {
      if (d.get("tracking.purgedAtMs")) continue;
      const pts = await d.ref.collection("track").limit(500).get();
      const b = db.batch(); pts.docs.forEach((p) => b.delete(p.ref)); b.update(d.ref, { "tracking.purgedAtMs": nowMs, "tracking.last": FieldValue.delete() }); await b.commit(); n += pts.size;
    }
  }
  return n;
}
