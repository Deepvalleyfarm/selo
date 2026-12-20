/**
 * One-off, reversible fix for listings whose Listing Studio media was made before the framing fix: their Cloudinary
 * URLs carry the old crop ("c_auto,g_auto" square photos, "c_fill,g_auto" 9:16 videos and posters). The stored
 * originals in Cloudinary were never changed, so we only rewrite the transformation in each URL (see reframeUrl) —
 * no re-upload, no new AI work, nothing deleted. The previous URLs are kept on the listing for rollback.
 *
 *   admin_media_reframe { mode: "dry" | "apply" | "rollback", after?: listingId, limit?: 1–400 }
 *     → { scanned, changed, sample[], next }   (call again with after = next until next is null)
 */
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { reframeUrl } from "../studio/edit";
import { audit, requireAdmin } from "../util";

const FIELDS = ["videoUrl", "thumbUrl", "photoUrls", "studio.videoUrl", "studio.posterUrl", "studio.photoUrls"] as const;

const get = (o: any, path: string) => path.split(".").reduce((v, k) => (v == null ? v : v[k]), o);

/** The fields of one listing that change, as { field: [before, after] }; empty when nothing needs fixing. */
export function reframeListing(l: Record<string, any>): Record<string, [unknown, unknown]> {
  const out: Record<string, [unknown, unknown]> = {};
  for (const f of FIELDS) {
    const v = get(l, f);
    if (typeof v === "string") { const n = reframeUrl(v); if (n !== v) out[f] = [v, n]; }
    else if (Array.isArray(v)) { const n = v.map((x) => (typeof x === "string" ? reframeUrl(x) : x)); if (n.some((x, i) => x !== v[i])) out[f] = [v, n]; }
  }
  return out;
}

export const admin_media_reframe = onCall(async (req) => {
  const actor = requireAdmin(req, "super_admin");
  const mode = ["dry", "apply", "rollback"].includes(String(req.data?.mode)) ? String(req.data.mode) : "dry";
  const limit = Math.max(1, Math.min(400, Math.round(Number(req.data?.limit ?? 300)) || 300));
  let q = db.collection("listings").orderBy(FieldPath.documentId()).limit(limit);
  if (typeof req.data?.after === "string" && req.data.after) q = q.startAfter(req.data.after);
  const snap = await q.get().catch(() => { throw new HttpsError("unavailable", "Couldn't read listings. Try again."); });
  const batch = db.batch();
  let changed = 0;
  const sample: unknown[] = [];
  for (const d of snap.docs) {
    const l = d.data();
    if (mode === "rollback") {
      const prev = l.mediaReframe?.before as Record<string, unknown> | undefined;
      if (!prev) continue;
      batch.update(d.ref, { ...prev, mediaReframe: FieldValue.delete() });
      changed++; if (sample.length < 5) sample.push({ id: d.id, restored: Object.keys(prev) });
      continue;
    }
    const diff = reframeListing(l);
    if (!Object.keys(diff).length) continue;
    changed++;
    if (sample.length < 5) sample.push({ id: d.id, fields: Object.keys(diff) });
    if (mode === "apply") {
      const before = Object.fromEntries(Object.entries(diff).map(([k, [b]]) => [k, b]));
      // Keep the very first "before" if this is run twice (it's idempotent, so a second run changes nothing anyway).
      batch.update(d.ref, { ...Object.fromEntries(Object.entries(diff).map(([k, [, a]]) => [k, a])),
        mediaReframe: { before: l.mediaReframe?.before ?? before, at: FieldValue.serverTimestamp(), by: actor.uid } });
    }
  }
  if (mode !== "dry" && changed) await batch.commit();
  const next = snap.size === limit ? snap.docs[snap.size - 1].id : null;
  if (mode !== "dry") await audit(actor, `media.reframe.${mode}`, `listings(${snap.docs[0]?.id ?? "-"}…${snap.docs[snap.size - 1]?.id ?? "-"})`, null, { scanned: snap.size, changed });
  return { mode, scanned: snap.size, changed, sample, next };
});
