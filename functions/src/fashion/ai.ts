/**
 * Fashion Creation Studio (Phase 3): AI analysis of the seller's photos, catalogue-style photo versions, and applying
 * the seller-approved result to the listing. Nothing here publishes on its own: analyse and enhance return drafts;
 * only fashion_applyDetails (the seller's "Apply") changes the listing, and the originals are always kept.
 *
 *   fashionAiRuns/{id}   every AI call (who, what, ok/failed, time) for usage and failure review in the back office
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { GEMINI_API_KEY, SMS_SECRETS, db } from "../config";
import { CLOUDINARY_URL, cloudinaryCreds, cloudinaryUpload, imageReady } from "../studio/providers";
import { requireUser, str } from "../util";
import { cleanFashionDraft, fillDraft, enhancedVariants, fashionPrompt, stripClaims } from "./ai-rules";
import { MAX_BYTES, askAi, logRun, photoBytes, photosFor } from "./draft";
import { cleanFashion, fashionConfig } from "./index";
import { MAX_PHOTOS, listingPhotos, pickPrepared } from "./prepare-rules";

async function ownedListing(uid: string, id: string) {
  const ref = db.doc(`listings/${id}`);
  const l = (await ref.get()).data();
  if (!l || (l.sellerUid !== uid && l.agentUid !== uid)) throw new HttpsError("not-found", "Listing not found.");
  return { ref, l };
}

async function quota(uid: string, cap: number) {
  const { adQuota } = await import("../adgen");
  if (!(await adQuota(`fashion_${uid}`, cap))) throw new HttpsError("resource-exhausted", `You've used the Fashion Studio ${cap} times today. Try again tomorrow.`);
}

/**
 * AI draft from the seller's photos (up to 4): what the product is, copy, keywords and social posts. Edited before use.
 * Normally answered at once from the draft prepared when the photos were added (prepare.ts); written live for the
 * seller's own instruction, other photos, a different audience or type, or "Create again".
 * One instance stays warm, because starting a new one takes longer than the whole look-up. Whole-CPU instances serve
 * several sellers at once, so 5 of them reserve less of the shared CPU quota than the default 10 fractional ones.
 */
export const fashion_analyze = onCall({ secrets: [...SMS_SECRETS, GEMINI_API_KEY], timeoutSeconds: 120, memory: "1GiB",
  cpu: 1, concurrency: 8, minInstances: 1, maxInstances: 5 }, async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const t0 = Date.now();
  const listingId = typeof req.data?.listingId === "string" && req.data.listingId ? req.data.listingId : null;
  const [cfg, owned, prep] = await Promise.all([fashionConfig(), listingId ? ownedListing(uid, listingId).catch((e) => e as Error) : null,
    listingId ? db.doc(`fashionDrafts/${listingId}`).get().catch(() => null) : null]);
  if (!cfg.enabled) throw new HttpsError("failed-precondition", "The Fashion Studio isn't switched on yet.");
  if (owned instanceof Error) throw owned;
  const l = owned?.l ?? null;
  const sources = (Array.isArray(req.data?.photos) && req.data.photos.length ? req.data.photos : listingPhotos(l))
    .filter((x: unknown): x is string => typeof x === "string" && !!x).filter((x: string, i: number, a: string[]) => a.indexOf(x) === i).slice(0, MAX_PHOTOS);
  if (!sources.length) throw new HttpsError("invalid-argument", "Add at least one photo of the product.");

  const hit = pickPrepared(prep?.data(), { photos: sources, instruction: req.data?.instruction, audience: req.data?.audience, productType: req.data?.productType });
  if (hit) {
    await Promise.all([prep!.ref.update({ [`served.${hit.version}`]: Date.now() }).catch(() => undefined), logRun(uid, "analyse", listingId, true, Date.now() - t0, undefined, true)]);
    return { draft: hit.draft, photosUsed: sources.length };
  }

  await quota(uid, cfg.aiDailyLimit);
  const { adQuotaReturn } = await import("../adgen");
  try {
    const [images, seller] = await Promise.all([photosFor(uid, sources), db.doc(`users/${uid}`).get()]);
    const prompt = fashionPrompt({ audience: req.data?.audience, productType: req.data?.productType, instruction: req.data?.instruction, title: l?.title, shop: seller.get("storeName") ?? seller.get("fullName") });
    // The app stops waiting at 70 seconds: answer or say "busy" well before that.
    const draft = fillDraft(cleanFashionDraft(await askAi(images, prompt, { timeoutMs: 25_000, budgetMs: 40_000, retries: 1 }), l?.title ?? "", String(req.data?.instruction ?? "").slice(0, 200)));
    // The seller's own choices win over the AI's guess.
    if (typeof req.data?.audience === "string" && req.data.audience) draft.audience = req.data.audience;
    if (typeof req.data?.productType === "string" && req.data.productType) draft.productType = req.data.productType;
    await logRun(uid, "analyse", listingId, true, Date.now() - t0);
    return { draft, photosUsed: sources.length };
  } catch (e) {
    await adQuotaReturn(`fashion_${uid}`);
    await logRun(uid, "analyse", listingId, false, Date.now() - t0, String((e as Error)?.message ?? e).slice(0, 300));
    if (e instanceof HttpsError) throw e;
    throw new HttpsError("unavailable", "The AI is busy. Try again in a minute.");
  }
});

/** Catalogue-style versions of one photo (white, studio grey, square, sharper). The original stays as it is. */
export const fashion_enhance = onCall({ secrets: [...SMS_SECRETS, CLOUDINARY_URL], timeoutSeconds: 120, memory: "512MiB" }, async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const cfg = await fashionConfig();
  if (!cfg.enabled) throw new HttpsError("failed-precondition", "The Fashion Studio isn't switched on yet.");
  const listingId = typeof req.data?.listingId === "string" ? req.data.listingId : null;
  if (listingId) await ownedListing(uid, listingId);
  const src = str(req.data?.photo, "photo", 2000);
  await quota(uid, cfg.aiDailyLimit);
  const creds = cloudinaryCreds();
  if (!creds) throw new HttpsError("failed-precondition", "The image service isn't configured yet.");
  const t0 = Date.now();
  try {
    const bytes = await photoBytes(uid, src);
    if (bytes.length > MAX_BYTES) throw new HttpsError("invalid-argument", "That photo is too large (8 MB max).");
    const publicId = `selo/fashion/${uid.replace(/[^\w-]/g, "_")}/${createHash("sha256").update(bytes).digest("hex").slice(0, 20)}`;
    await cloudinaryUpload(`data:image/jpeg;base64,${bytes.toString("base64")}`, { publicId, resourceType: "image", overwrite: false });
    // Background removal takes the service a while the first time: only versions that can be shown are offered.
    const variants = enhancedVariants(creds.cloud, publicId);
    const state = await Promise.all(variants.map((v) => imageReady(v.url, 60_000)));
    const usable = variants.filter((_, i) => state[i] !== "refused");
    if (!usable.length) throw new HttpsError("unavailable", "We couldn't improve this photo. Try another one with the product on a plain background.");
    await logRun(uid, "enhance", listingId, true, Date.now() - t0);
    return { original: src, variants: usable };
  } catch (e) {
    await (await import("../adgen")).adQuotaReturn(`fashion_${uid}`);
    await logRun(uid, "enhance", listingId, false, Date.now() - t0, String((e as Error)?.message ?? e).slice(0, 300));
    if (e instanceof HttpsError) throw e;
    throw new HttpsError("unavailable", "Photo enhancement is busy. Try again in a minute.");
  }
});

/**
 * The seller's "Apply": the edited title, description, tags and fashion details, and optionally an enhanced photo as
 * the main photo (originals kept in originalPhotoUrls). Brand and material are saved only when the seller confirmed
 * them. Logged in listings/{id}/aiLog.
 */
export const fashion_applyDetails = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const id = str(req.data?.listingId, "listing");
  const { ref, l } = await ownedListing(uid, id);
  const title = stripClaims(String(req.data?.title ?? "").replace(/\s+/g, " ").trim(), new Set()).slice(0, 80) || l.title;
  const description = String(req.data?.description ?? "").trim().slice(0, 1200);
  // The seller may write their own facts in the description; the AI's unprovable wording was already removed from the draft.
  const tags = (Array.isArray(req.data?.tags) ? req.data.tags : []).map((t: unknown) => String(t).toLowerCase().replace(/^#/, "").trim().slice(0, 30)).filter(Boolean).slice(0, 8);
  const f = req.data?.fashion ?? {};
  const fashion = cleanFashion({ ...(l.fashion ?? {}), ...f, brand: req.data?.brandConfirmed === true ? f.brand : (l.fashion?.brand ?? null),
    material: req.data?.materialConfirmed === true ? f.material : (l.fashion?.material ?? null) });
  const upd: Record<string, unknown> = { title, ...(description ? { description } : {}), ...(tags.length ? { tags } : {}), fashion, category: "Fashion",
    aiApprovedAt: FieldValue.serverTimestamp(), aiApprovedBy: uid, updatedAt: FieldValue.serverTimestamp() };
  const photo = typeof req.data?.mainPhotoUrl === "string" ? req.data.mainPhotoUrl : null;
  if (photo) {
    const creds = cloudinaryCreds();
    const mine = creds && photo.startsWith(`https://res.cloudinary.com/${creds.cloud}/image/upload/`) && photo.includes(`/selo/fashion/${uid.replace(/[^\w-]/g, "_")}/`);
    if (!mine) throw new HttpsError("invalid-argument", "Use a photo made in the Fashion Studio for this product.");
    const originals: string[] = Array.isArray(l.originalPhotoUrls) ? l.originalPhotoUrls : (l.photoUrls ?? []);
    const maxPhotos = (await fashionConfig()).maxPhotos; // back office upload limit
    Object.assign(upd, { originalPhotoUrls: originals, photoUrls: [photo, ...originals.filter((u) => u !== photo)].slice(0, maxPhotos), thumbUrl: photo, aiEnhanced: true });
  }
  if (req.data?.restoreOriginals === true && Array.isArray(l.originalPhotoUrls)) Object.assign(upd, { photoUrls: l.originalPhotoUrls, thumbUrl: l.originalPhotoUrls[0] ?? l.thumbUrl ?? null });
  await ref.update(upd);
  await ref.collection("aiLog").add({ by: uid, action: "fashion.apply", before: { title: l.title, description: l.description ?? null, tags: l.tags ?? [], fashion: l.fashion ?? null, thumbUrl: l.thumbUrl ?? null },
    after: { title, description, tags, fashion, mainPhotoUrl: photo }, at: FieldValue.serverTimestamp() });
  return { ok: true, title, fashion, mainPhotoUrl: photo };
});
