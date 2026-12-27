/**
 * Colour and size previews: the seller's side (served through ads_api, see adsApi.ts).
 *
 *   fashionPreview_get     colours and sizes of a listing, its colour media, the size shown, recent AI colour jobs
 *   colourways_start       AI recolour of the main photo (and video) into chosen colours → a motionJobs "colourway" job
 *   colourways_status      progress of that job
 *   variantMedia_approve   put an AI colour (photo and/or video) on the listing, labelled as an AI preview
 *   variantMedia_save      the seller's own photos / video of a colour (uploaded to listing-uploads/{uid}/…)
 *   variantMedia_remove    take a colour's media off
 *   fit_save               which size the photos show (the base for the buyer's size comparison)
 *   motion_pick            choose one still per shot before the video is made (Motion Studio)
 *
 * Nothing AI-made reaches buyers until the seller approves it.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../config";
import { requireUser } from "../util";
import { fashionConfig } from "./index";
import { MAX_COLOURWAYS_PER_JOB, MAX_IMAGES_PER_COLOUR, cleanColourMedia, colourKey, cutoutUrl, type ColourMedia } from "./preview";

type Req = { auth?: { uid: string; token?: Record<string, unknown> }; data?: any; rawRequest?: any };

async function owned(uid: string, listingId: unknown) {
  if (typeof listingId !== "string" || !listingId || listingId.includes("/")) throw new HttpsError("invalid-argument", "Choose a listing.");
  const ref = db.doc(`listings/${listingId}`);
  const l = (await ref.get()).data();
  if (!l || (l.sellerUid !== uid && l.agentUid !== uid)) throw new HttpsError("not-found", "Listing not found.");
  return { ref, l, id: listingId };
}
const coloursOf = (l: any): string[] => [...new Set(((l.variants ?? []) as any[]).map((v) => String(v.colour ?? "").trim()).filter(Boolean))];
const sizesOf = (l: any): string[] => [...new Set(((l.variants ?? []) as any[]).map((v) => String(v.size ?? "")).filter(Boolean))];
const seller = (req: Req) => requireUser(req as any, "SELLER", "AGENT").uid;

async function enabled() {
  if (!(await fashionConfig()).enabled) throw new HttpsError("failed-precondition", "The Fashion Studio isn't switched on yet.");
}

/** A colour's media as stored, with the colour's display name. */
function current(l: any, colour: string): ColourMedia {
  return cleanColourMedia(colour, l.variantMedia?.[colourKey(colour)] ?? {});
}

async function fashionPreview_get(req: Req) {
  const uid = seller(req);
  const { l, id } = await owned(uid, req.data?.listingId);
  const jobs = await db.collection("motionJobs").where("listingId", "==", id).limit(30).get();
  const { colourwayView } = await import("../motion/motion");
  return {
    colours: coloursOf(l), sizes: sizesOf(l), shownSize: l.fashion?.shownSize ?? null, variantMedia: l.variantMedia ?? {},
    hasPhoto: !!(l.originalMedia?.photoUrls?.[0] ?? l.photoUrls?.[0]), hasVideo: !!(l.originalMedia?.videoUrl ?? l.videoUrl),
    jobs: jobs.docs.filter((d) => d.get("kind") === "colourway" && d.get("owner.uid") === uid)
      .sort((a, b) => (b.get("createdAt")?.toMillis?.() ?? 0) - (a.get("createdAt")?.toMillis?.() ?? 0)).slice(0, 5).map((d) => colourwayView(d.id, d.data())),
  };
}

async function colourways_start(req: Req) {
  const uid = seller(req);
  await enabled();
  const { l, id } = await owned(uid, req.data?.listingId);
  const all = coloursOf(l);
  if (!all.length) throw new HttpsError("failed-precondition", "Add the product's colours (sizes and colours) first.");
  const want = [...new Set((Array.isArray(req.data?.colours) ? req.data.colours : []).map((c: unknown) => String(c).trim()))] as string[];
  if (!want.length) throw new HttpsError("invalid-argument", "Choose at least one colour.");
  if (want.length > MAX_COLOURWAYS_PER_JOB) throw new HttpsError("invalid-argument", `Up to ${MAX_COLOURWAYS_PER_JOB} colours at a time.`);
  const unknown = want.filter((c) => !all.includes(c));
  if (unknown.length) throw new HttpsError("invalid-argument", `${unknown.join(", ")} isn't one of this product's colours.`);
  const photo = (l.originalMedia?.photoUrls?.[0] ?? l.photoUrls?.[0] ?? null) as string | null;
  const video = req.data?.video === true ? ((l.originalMedia?.videoUrl ?? l.videoUrl ?? null) as string | null) : null;
  if (!photo && !video) throw new HttpsError("failed-precondition", "Add a photo of the product first.");
  const { startColourways } = await import("../motion/motion");
  return { jobId: await startColourways(uid, id, l, want, { photo, video }) };
}

async function colourways_status(req: Req) {
  const uid = seller(req);
  const s = await db.doc(`motionJobs/${String(req.data?.jobId ?? "x").replace(/\//g, "")}`).get();
  if (!s.exists || s.get("owner.uid") !== uid || s.get("kind") !== "colourway") throw new HttpsError("not-found", "Not found.");
  const { colourwayView } = await import("../motion/motion");
  return colourwayView(s.id, s.data()!);
}

async function variantMedia_approve(req: Req) {
  const uid = seller(req);
  const s = await db.doc(`motionJobs/${String(req.data?.jobId ?? "x").replace(/\//g, "")}`).get();
  const j = s.data();
  if (!j || j.owner?.uid !== uid || j.kind !== "colourway") throw new HttpsError("not-found", "Not found.");
  const colour = String(req.data?.colour ?? "");
  const r = j.results?.[colourKey(colour)];
  if (!r || (!r.imageUrl && !r.videoUrl)) throw new HttpsError("failed-precondition", "That colour has no preview to approve.");
  const { ref, l } = await owned(uid, j.listingId);
  if (!coloursOf(l).includes(r.colour)) throw new HttpsError("failed-precondition", "That colour isn't on the product any more.");
  const cur = current(l, r.colour);
  const notes: string[] = [];
  if (req.data?.image !== false && r.imageUrl) {
    cur.images = [...cur.images.filter((i) => i.url !== r.imageUrl), { url: r.imageUrl, cutoutUrl: r.cutoutUrl ?? cutoutUrl(r.imageUrl), source: "AI" as const }].slice(-MAX_IMAGES_PER_COLOUR);
  }
  if (req.data?.video !== false && r.videoUrl) {
    if (cur.video?.source === "SELLER") notes.push("Your own video of this colour is kept; the AI video wasn't used.");
    else cur.video = { url: r.videoUrl, posterUrl: r.posterUrl ?? null, source: "AI" };
  }
  await ref.update({ [`variantMedia.${colourKey(r.colour)}`]: cleanColourMedia(r.colour, cur), updatedAt: FieldValue.serverTimestamp() });
  await ref.collection("aiLog").add({ kind: "colour_preview_approved", colour: r.colour, jobId: s.id, by: uid, at: FieldValue.serverTimestamp() }).catch(() => undefined);
  return { ok: true, notes, media: cleanColourMedia(r.colour, cur) };
}

/** Copies the seller's upload into the listing's media and hosts a copy on the image service for the size comparison cut-out. */
async function hostUpload(uid: string, listingId: string, path: string, kind: "image" | "video") {
  const p = path.replace(/^\//, "");
  if (!p.startsWith(`listing-uploads/${uid}/`)) throw new HttpsError("invalid-argument", "Upload the photo or video first.");
  const { getStorage } = await import("firebase-admin/storage");
  const bucket = getStorage().bucket();
  const dest = `listing-media/${listingId}/colours/${Date.now()}-${p.split("/").pop()}`;
  await bucket.file(p).copy(bucket.file(dest)).catch(() => { throw new HttpsError("failed-precondition", "The upload is still in progress. Try again in a moment."); });
  const url = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(dest)}?alt=media`;
  let cut: string | null = null, poster: string | null = null;
  try {
    const { cloudinaryUpload } = await import("../studio/providers");
    const up = await cloudinaryUpload(url, { publicId: `colours/${listingId}/${dest.split("/").pop()!.replace(/\.[^.]+$/, "")}`, resourceType: kind });
    if (kind === "image") cut = cutoutUrl(up.secureUrl);
    else poster = up.secureUrl.replace(/\/upload\//, "/upload/so_1/").replace(/\.[^.\/]+$/, ".jpg");
  } catch { /* the cut-out is optional: the size comparison falls back to the plain photo */ }
  return { url, cutoutUrl: cut, posterUrl: poster };
}

async function variantMedia_save(req: Req) {
  const uid = seller(req);
  const { ref, l, id } = await owned(uid, req.data?.listingId);
  const colour = String(req.data?.colour ?? "").trim();
  if (!coloursOf(l).includes(colour)) throw new HttpsError("invalid-argument", "Choose one of the product's colours.");
  const images = (Array.isArray(req.data?.imagePaths) ? req.data.imagePaths : []).slice(0, MAX_IMAGES_PER_COLOUR) as string[];
  const videoPath = typeof req.data?.videoPath === "string" ? req.data.videoPath : null;
  if (!images.length && !videoPath) throw new HttpsError("invalid-argument", "Add a photo or a video of this colour.");
  const cur = current(l, colour);
  for (const p of images) { const h = await hostUpload(uid, id, p, "image"); cur.images = [...cur.images.filter((i) => i.source === "SELLER"), { url: h.url, cutoutUrl: h.cutoutUrl, source: "SELLER" as const }]; }
  // The seller's own photos replace AI previews of that colour; a real photo is always better than a simulated one.
  if (images.length) cur.images = cur.images.filter((i) => i.source === "SELLER").slice(-MAX_IMAGES_PER_COLOUR);
  if (videoPath) { const h = await hostUpload(uid, id, videoPath, "video"); cur.video = { url: h.url, posterUrl: h.posterUrl, source: "SELLER" }; }
  const media = cleanColourMedia(colour, cur);
  await ref.update({ [`variantMedia.${colourKey(colour)}`]: media, updatedAt: FieldValue.serverTimestamp() });
  return { ok: true, media };
}

async function variantMedia_remove(req: Req) {
  const uid = seller(req);
  const { ref, l } = await owned(uid, req.data?.listingId);
  const colour = String(req.data?.colour ?? "").trim();
  const key = colourKey(colour);
  if (!l.variantMedia?.[key]) return { ok: true };
  const what = String(req.data?.what ?? "all");
  if (what === "all") { await ref.update({ [`variantMedia.${key}`]: FieldValue.delete() }); return { ok: true }; }
  const cur = current(l, colour);
  if (what === "video") cur.video = null; else cur.images = cur.images.filter((i) => i.url !== what);
  await ref.update({ [`variantMedia.${key}`]: cleanColourMedia(colour, cur) });
  return { ok: true };
}

async function fit_save(req: Req) {
  const uid = seller(req);
  const { ref, l } = await owned(uid, req.data?.listingId);
  const size = String(req.data?.shownSize ?? "").trim();
  if (size && !sizesOf(l).includes(size)) throw new HttpsError("invalid-argument", "Choose one of the product's sizes.");
  await ref.update({ "fashion.shownSize": size || null, updatedAt: FieldValue.serverTimestamp() });
  return { ok: true, shownSize: size || null };
}

async function motion_pick(req: Req) {
  const uid = seller(req);
  const picks = (Array.isArray(req.data?.picks) ? req.data.picks : []).slice(0, 6)
    .map((p: any) => ({ shot: Number(p?.shot), option: Number(p?.option) })).filter((p: any) => Number.isInteger(p.shot) && Number.isInteger(p.option));
  if (!picks.length) throw new HttpsError("invalid-argument", "Choose a picture for each shot.");
  const { pickVariation } = await import("../motion/motion");
  return pickVariation(uid, String(req.data?.jobId ?? "").replace(/\//g, ""), picks);
}

export const ADS_FNS: Record<string, (req: Req) => Promise<unknown>> = {
  fashionPreview_get, colourways_start, colourways_status, variantMedia_approve, variantMedia_save, variantMedia_remove, fit_save, motion_pick,
};
