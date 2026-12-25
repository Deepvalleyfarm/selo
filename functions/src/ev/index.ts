/**
 * Fleet Electrification (Automotive Phase 6): charging station directory. Station owners (or staff) add stations;
 * compliance verifies them; drivers report whether a station is working. Status is shown with who reported it and
 * when; nothing is presented as live. No charging payments: they need a charging provider's live feed (OCPP or API).
 * Firestore (server-only): evStations/{id} (+ /reports/{auto}).
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { audit, requireAdmin, requireUser } from "../util";
import { distanceKm } from "../hire/model";
import { idOf, newId, now, text } from "../hire/store";
import { ACCESS, cleanConnectors, shownStatus, speedLabel } from "./model";

const ST = (id: string) => db.doc(`evStations/${id}`);
function view(id: string, s: any, at?: { lat: number; lng: number } | null) {
  const sh = shownStatus({ status: s.status, reportedAtMs: s.reportedAtMs }, now());
  const maxKw = Math.max(0, ...(s.connectors ?? []).map((c: any) => c.powerKw));
  return { id, name: s.name, operatorName: s.operatorName ?? null, lat: s.lat, lng: s.lng, town: s.town, address: s.address ?? "", connectors: s.connectors ?? [], speed: speedLabel(maxKw), maxKw,
    access: s.access, hours: s.hours ?? "", pricing: s.pricing ?? "", phone: s.phone ?? null, verified: s.verified === true, status: sh.status, stale: sh.stale,
    reportedAtMs: s.reportedAtMs ?? null, reportedBy: s.reportedBy ?? null, km: at ? Math.round(distanceKm(at, s) * 10) / 10 : null,
    note: "Status comes from the station owner or driver reports, with its time. It isn't live." };
}

export const ev_stations = onCall(async (req) => {
  requireUser(req);
  const cc = String(req.data?.countryCode ?? "ZM").toUpperCase();
  const s = await db.collection("evStations").where("countryCode", "==", cc).where("verified", "==", true).limit(500).get();
  const at = req.data?.lat != null ? { lat: Number(req.data.lat), lng: Number(req.data.lng) } : null;
  const conn = req.data?.connector ? String(req.data.connector) : null;
  const maxKm = Number(req.data?.km ?? 0);
  const rows = s.docs.map((d) => view(d.id, d.data(), at)).filter((x) => !conn || x.connectors.some((c: any) => c.type === conn))
    .filter((x) => !maxKm || x.km == null || x.km <= maxKm).filter((x) => req.data?.public !== true || x.access === "PUBLIC");
  return { stations: rows.sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9)).slice(0, 200) };
});

/** A station owner adds or edits their station (goes to review again after edits to location or connectors). */
export const ev_stationSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const id = d.id ? idOf(d.id, "station") : newId("EV");
  const cur = d.id ? (await ST(id).get()).data() : undefined;
  if (d.id && (!cur || cur.ownerUid !== uid)) throw new HttpsError("not-found", "Station not found.");
  const lat = Number(d.lat), lng = Number(d.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new HttpsError("invalid-argument", "Set the station's location.");
  const connectors = cleanConnectors(d.connectors);
  if (typeof connectors === "string") throw new HttpsError("invalid-argument", connectors);
  const access = (ACCESS as readonly string[]).includes(d.access) ? d.access : "PUBLIC";
  const name = text(d.name, 80), town = text(d.town, 60);
  if (name.length < 2 || !town) throw new HttpsError("invalid-argument", "Give the station a name and town.");
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const moved = cur && (cur.lat !== lat || cur.lng !== lng || JSON.stringify(cur.connectors) !== JSON.stringify(connectors));
  await ST(id).set({ ownerUid: uid, countryCode: String(u.countryCode ?? "ZM"), name, operatorName: text(d.operatorName ?? u.fullName ?? "", 80) || null, lat, lng, town,
    address: text(d.address ?? "", 160), connectors, access, hours: text(d.hours ?? "", 120), pricing: text(d.pricing ?? "", 200), phone: text(d.phone ?? u.msisdn ?? "", 20) || null,
    source: "OWNER", updatedAtMs: now(), ...(cur ? {} : { createdAtMs: now(), verified: false, status: "OPERATIONAL", reportedAtMs: now(), reportedBy: "owner" }),
    ...(moved ? { verified: false } : {}) }, { merge: true });
  return { id, verified: cur?.verified === true && !moved };
});

/** Owner updates status, or any driver reports it working / not working (rate-limited per driver and station). */
export const ev_report = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "station");
  const status = String(req.data?.status ?? "");
  if (!["OPERATIONAL", "OUT_OF_ORDER"].includes(status)) throw new HttpsError("invalid-argument", "Report working or not working.");
  const ref = ST(id);
  await db.runTransaction(async (tx) => {
    const s = (await tx.get(ref)).data();
    if (!s || s.verified !== true) throw new HttpsError("not-found", "Station not found.");
    const last = (await tx.get(ref.collection("reports").doc(uid))).data();
    if (last && now() - last.atMs < 30 * 60_000) throw new HttpsError("resource-exhausted", "You reported this station recently.");
    tx.set(ref.collection("reports").doc(uid), { status, note: text(req.data?.note ?? "", 200) || null, atMs: now() });
    tx.update(ref, { status, reportedAtMs: now(), reportedBy: s.ownerUid === uid ? "owner" : "driver", reports: FieldValue.increment(1) });
  });
  return { ok: true };
});

export const ev_myStations = onCall(async (req) => {
  const { uid } = requireUser(req);
  const s = await db.collection("evStations").where("ownerUid", "==", uid).limit(100).get();
  return { stations: s.docs.map((d) => view(d.id, d.data())) };
});

export const admin_ev_stations = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations", "analyst");
  let q: FirebaseFirestore.Query = db.collection("evStations");
  if (req.data?.verified != null) q = q.where("verified", "==", req.data.verified === true);
  const s = await q.limit(500).get();
  return { stations: s.docs.map((d) => ({ ...view(d.id, d.data()), ownerUid: d.get("ownerUid"), countryCode: d.get("countryCode"), reports: d.get("reports") ?? 0 })) };
});
export const admin_ev_stationDecide = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "operations");
  const id = idOf(req.data?.id, "station");
  const ref = ST(id); const s = (await ref.get()).data();
  if (!s) throw new HttpsError("not-found", "Station not found.");
  const verified = req.data?.verified === true;
  await ref.update({ verified, verifiedBy: a.uid, verifiedAtMs: now(), reviewNote: text(req.data?.note ?? "", 200) || null });
  await audit(a, "ev.station.decide", ref.path, { verified: s.verified }, { verified }, req.rawRequest?.ip);
  return { verified };
});
