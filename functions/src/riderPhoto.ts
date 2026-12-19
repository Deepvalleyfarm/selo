/**
 * Rider and driver profile pictures "as captured": the selfie a rider takes at sign-up is stored with their private
 * identity documents (kyc/{uid}/…), which nobody else can open. Customers who book a ride or a delivery need to see who
 * is coming, so the captured portrait is copied once to the rider's profile folder with its own download link and set
 * as their profile photo. A photo the rider later sets themselves is never replaced.
 *
 * Also: what a customer sees about the rider on a parcel or a delivery order — name, make and model, plate, photo.
 */
import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { logger } from "firebase-functions/v2";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall } from "./activity";
import { db } from "./config";
import { audit, requireAdmin } from "./util";

const tokenUrl = (bucket: string, path: string, token: string) => `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;

/**
 * The rider's profile photo, created from the captured sign-up portrait when they have none. Returns the photo URL, or
 * null when there is no portrait yet. Never throws: a missing photo must not stop an assignment.
 */
export async function ensureRiderPhoto(uid: string): Promise<string | null> {
  try {
    const ref = db.doc(`users/${uid}`);
    const u = (await ref.get()).data();
    if (!u) return null;
    if (typeof u.photoUrl === "string" && u.photoUrl) return u.photoUrl;
    const docs = ((await db.doc(`users/${uid}/private/kyc`).get()).get("documents") ?? {}) as Record<string, string>;
    const src = (docs.portrait ?? docs.selfie ?? "").replace(/^\//, "");
    if (!src.startsWith(`kyc/${uid}/`)) return null;
    const bucket = getStorage().bucket();
    const dest = `profiles/${uid}/photo-captured-${randomUUID()}.jpg`;
    const token = randomUUID();
    await bucket.file(src).copy(bucket.file(dest));
    await bucket.file(dest).setMetadata({ contentType: "image/jpeg", metadata: { firebaseStorageDownloadTokens: token } });
    const url = tokenUrl(bucket.name, dest, token);
    // Only if nobody set a photo meanwhile.
    return await db.runTransaction(async (tx) => {
      const cur = (await tx.get(ref)).data();
      if (cur?.photoUrl) return String(cur.photoUrl);
      tx.update(ref, { photoUrl: url, photoPath: dest, photoSource: "signup_portrait", photoSetAt: FieldValue.serverTimestamp() });
      return url;
    });
  } catch (e) {
    logger.warn("rider photo", uid, String(e));
    return null;
  }
}

/** "Toyota Corolla", "Honda CB125", or the vehicle type when make and model weren't given. */
export function vehicleLabel(r: Record<string, any> | undefined): string {
  const v = r?.vehicleDetails ?? {};
  const mm = [v.colour, v.make, v.model].map((x: unknown) => String(x ?? "").trim()).filter(Boolean).join(" ");
  return mm || String(r?.vehicle ?? "").trim();
}

/**
 * What the customer sees about the rider on a parcel or a delivery order. `riderName` carries the make and model so
 * apps already installed show them next to the name; the plain name, vehicle, plate and photo are stored separately.
 */
export function riderShown(r: Record<string, any> | undefined, photoUrl: string | null) {
  const name = String(r?.fullName ?? "").trim();
  const vehicle = vehicleLabel(r);
  return { riderName: vehicle ? `${name} · ${vehicle}` : name, riderFullName: name, riderVehicle: vehicle || null,
    riderPlate: String(r?.vehicleDetails?.plate ?? "").trim(), riderPhotoUrl: photoUrl };
}

/** Riders and drivers who signed up before this: give each without a profile photo their captured portrait. */
export async function backfillRiderPhotos(limit = 2000): Promise<{ checked: number; set: number }> {
  const snap = await db.collection("users").where("role", "==", "RIDER").select("photoUrl").limit(limit).get();
  let set = 0;
  const todo = snap.docs.filter((d) => !d.get("photoUrl"));
  for (let i = 0; i < todo.length; i += 10)
    set += (await Promise.all(todo.slice(i, i + 10).map((d) => ensureRiderPhoto(d.id)))).filter(Boolean).length;
  return { checked: snap.size, set };
}

/** Daily, so riders approved from older sign-ups get their photo without waiting for their next job. */
export const scheduled_riderPhotos = onSchedule({ schedule: "every day 05:40", timeZone: "Africa/Lusaka" }, async () => {
  logger.info("rider photos", await backfillRiderPhotos());
});

/** Run the same now (operations or compliance). */
export const admin_riderPhotos_backfill = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "operations");
  const r = await backfillRiderPhotos();
  await audit(a, "riders.photo_backfill", "users", null, r);
  return r;
});
