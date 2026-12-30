/**
 * AI Ad Generator. The seller uploads one product photo; SeloNaChipa returns:
 *  - a promotional image in two sizes: 9:16 for WhatsApp Status / TikTok and 1:1 for Facebook. It's built by Cloudinary
 *    around the seller's real photo (brand gradient, headline, price badge, "Order on SeloNaChipa"), so the product is
 *    never redrawn or changed by AI;
 *  - a product description;
 *  - short ad copy for WhatsApp Status, Facebook and TikTok (with hashtags), written by Gemini from the photo.
 * Gemini sees the photo plus whatever the seller typed (name, price, offer). It's told never to invent prices,
 * guarantees or features it can't see.
 */
import { createHash } from "node:crypto";
import { getStorage } from "firebase-admin/storage";
import { FieldValue } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { GEMINI_API_KEY, db, SMS_SECRETS } from "./config";
import { CLOUDINARY_URL, cloudinaryCreds, cloudinaryUpload } from "./studio/providers";
import { writeChecked } from "./aiwriter";
import { adFallback } from "./describe";
import { Facts, fit, imageMime, imagePart, keepTrue, untrue } from "./truth";
import { requireUser } from "./util";

export interface AdCopy { productName: string; headline: string; description: string; whatsapp: string; facebook: string; tiktok: string; hashtags: string[] }

/** Cloudinary text layers need commas and slashes double-escaped. Emoji are left out: the font can't draw them. */
export const layerText = (t: string) => encodeURIComponent(fit(t.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F1E6}-\u{1F1FF}]/gu, " "), 60)).replace(/%2C/g, "%252C").replace(/%2F/g, "%252F");

/** Lines a bold Arial text takes at [size] px in [width] px (average letter ≈ 0.6 of the size). */
export const textLines = (t: string, size: number, width: number) => Math.max(1, Math.ceil((t.length * size * 0.6) / width));

/** Delivery URL for the composed ad around the uploaded product photo. */
export function adImageUrl(cloud: string, publicId: string, o: { w: number; h: number; headline: string; price: string | null; offer: string | null; cta?: string }) {
  const big = o.h > o.w; const hs = big ? 78 : 60, ps = big ? 84 : 64;
  // The offer goes below the headline however many lines the headline needs.
  const top = big ? 150 : 50, offerY = Math.max(big ? 330 : 150, top + textLines(o.headline, hs, o.w - 120) * Math.round(hs * 1.25) + 30);
  const t = [
    `w_${o.w},h_${o.h},c_pad,b_auto:predominant_gradient:2:diagonal_desc,q_auto,f_jpg`,
    `l_text:Arial_${hs}_bold:${layerText(o.headline)},co_rgb:FFFFFF,b_rgb:00000099,w_${o.w - 120},c_fit/fl_layer_apply,g_north,y_${top}`,
    ...(o.offer ? [`l_text:Arial_${Math.round(hs * 0.7)}_bold:${layerText(o.offer)},co_rgb:111111,b_rgb:FFD54F,w_${o.w - 200},c_fit/fl_layer_apply,g_north,y_${offerY}`] : []),
    ...(o.price ? [`l_text:Arial_${ps}_bold:${layerText(o.price)},co_rgb:FFFFFF,b_rgb:C8102E/fl_layer_apply,g_south_east,x_50,y_${big ? 300 : 130}`] : []),
    `l_text:Arial_${big ? 46 : 36}_bold:${layerText(`${o.cta ?? "Order on SeloNaChipa"} · Pay with Mobile Money`)},co_rgb:FFFFFF,b_rgb:C8102E,w_${o.w},c_fit/fl_layer_apply,g_south,y_${big ? 120 : 30}`,
  ].join("/");
  return `https://res.cloudinary.com/${cloud}/image/upload/${t}/${publicId}`;
}

const clip = (s: unknown, n: number) => fit(s, n);
export function cleanCopy(j: any, fallbackName: string): AdCopy {
  const tags = (Array.isArray(j?.hashtags) ? j.hashtags : []).map((h: unknown) => `#${String(h).replace(/[^\p{L}\p{N}_]/gu, "")}`).filter((h: string) => h.length > 2).slice(0, 8);
  return { productName: clip(j?.productName || fallbackName, 60), headline: clip(j?.headline, 40), description: clip(j?.description, 700),
    whatsapp: clip(j?.whatsapp, 300), facebook: fit(j?.facebook, 900, true), tiktok: clip(j?.tiktok, 220), hashtags: tags };
}
/** What the copy may say: the seller's name, price and offer, the shop, and words printed on the product. Paying by mobile money and delivery to the door are the platform's. */
export const adFacts = (o: { name: string; price: string | null; offer: string; shop: string; cta: string }, answer?: any): Facts => ({
  said: [o.name, o.price, o.offer, o.shop, o.cta, ...(Array.isArray(answer?.printedOnIt) ? answer.printedOnIt.filter((x: unknown) => typeof x === "string").slice(0, 20) : [])].filter(Boolean).join(" . "),
  prices: [o.price ? Number(o.price.replace(/[^\d.]/g, "")) : null] });
/** Copy with every unsupported sentence taken out; a text left empty is replaced by a factual one. */
export function honestCopy(answer: any, o: { name: string; price: string | null; offer: string; shop: string; cta: string }): AdCopy {
  const c = cleanCopy(answer, o.name), f = adFacts(o, answer);
  const name = clip(keepTrue(c.productName, f), 60) || o.name || "New in store";
  const plain = adFallback({ name, price: o.price, offer: o.offer || null, cta: o.cta });
  const t = (k: "headline" | "description" | "whatsapp" | "facebook" | "tiktok", min: number) => { const kept = keepTrue(c[k], f); return kept.length >= min ? kept : plain[k]; };
  return { productName: name, headline: clip(t("headline", 3), 40), description: t("description", 40), whatsapp: t("whatsapp", 20), facebook: t("facebook", 40), tiktok: t("tiktok", 10),
    hashtags: c.hashtags.filter((h) => !untrue(h.slice(1).replace(/([a-z])([A-Z])/g, "$1 $2"), f).length) };
}

export interface AdInput { bytes: Buffer; productName?: string; priceNgwee?: number; offer?: string; shop: string; ownerKey: string; sourceRef: string;
  /** Closing line on the image and in the copy (partners name their own platform). */ cta?: string; extra?: Record<string, unknown> }
export interface AdResult extends AdCopy { id: string; storyUrl: string; squareUrl: string; price: string | null }

/** Makes the image service draw the ad now, so the seller never opens a broken picture. Only a refused design fails; a slow network doesn't. */
async function drawn(url: string): Promise<boolean> {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(30_000) }); if (r.ok) return true; logger.error("ad image refused", { status: r.status, why: r.headers.get("x-cld-error") }); return r.status >= 500; }
  catch (e) { logger.warn("ad image not checked", String(e).slice(0, 160)); return true; }
}

/** Shared by the seller app (ad_generate) and the partner API (POST /ads). Throws HttpsError with a buyer-readable message. */
export async function generateAd(a: AdInput): Promise<AdResult> {
  const name = clip(a.productName, 60), offer = clip(a.offer, 40);
  const priceNgwee = Math.max(0, Math.round(Number(a.priceNgwee) || 0));
  const price = priceNgwee > 0 ? `K ${(priceNgwee / 100).toLocaleString("en-ZM", { maximumFractionDigits: 2 })}` : null;
  const cta = clip(a.cta || "Order on SeloNaChipa", 40);
  if (a.bytes.length > 10 * 1024 * 1024) throw new HttpsError("invalid-argument", "That photo is too large (10 MB max).");
  const shop = clip(a.shop, 50);

  const prompt = `You write short, honest adverts for small Zambian sellers (mobile-money payments and door-to-door rider delivery).
Look at the product photo. Seller's details — product name: "${name || "(not given)"}", price: "${price ?? "(not given)"}", offer: "${offer || "(none)"}", shop: "${shop}".
Rules: describe only what you can plainly see, what is printed on the product, or what the seller gave. Never invent prices, discounts, brands, sizes, materials, stock levels, warranties, free delivery or health claims.
Never say genuine, original, guaranteed, best or cheapest unless the seller's details say so. ${price ? `The only price you may write is ${price}.` : "Don't write any price."} ${offer ? "" : "Don't mention any discount, sale or limited time."}
Use simple English a Zambian buyer uses every day; a little Bemba/Nyanja flavour is fine ("Shani!", "Muli bwanji") but keep it clear. You may mention paying with mobile money and delivery to the door (never "free" delivery).
Return JSON only:
{"productName": "short product name", "headline": "max 5 words, catchy, no emoji", "description": "60-90 words product description for the listing",
 "whatsapp": "WhatsApp Status text, max 180 characters, 1-3 emojis, include the price if given and '${cta}'",
 "facebook": "Facebook post, 2 short paragraphs, max 600 characters, ends with a call to action",
 "tiktok": "TikTok caption, max 150 characters, punchy", "hashtags": ["5 to 8 hashtags without #, e.g. Lusaka, ZambiaBusiness"], "printedOnIt": ["words and sizes you can read on the product, exactly"]}`;
  const told = { name, price, offer, shop, cta };
  let copy: AdCopy;
  try {
    const r = await writeChecked({ feature: "adgen", parts: [imagePart(a.bytes)], prompt, temperature: 0.5, budgetMs: 45_000,
      check: (j) => [...["headline", "description", "whatsapp", "facebook", "tiktok"].filter((k) => !String(j?.[k] ?? "").trim()).map((k) => `"${k}" is empty.`),
        ...untrue([j?.productName, j?.headline, j?.description, j?.whatsapp, j?.facebook, j?.tiktok].join("\n"), adFacts(told, j))] });
    copy = honestCopy(r.answer, told);
  } catch (e) {
    logger.warn("ad copy failed", String((e as Error)?.message ?? e).slice(0, 200));
    // With a product name there's enough for a plain, true advert; without one the seller is asked to try again.
    if (!name) throw new HttpsError("unavailable", "The AI writer is busy. Type the product name, or try again in a minute.");
    copy = honestCopy({}, told);
  }

  const creds = cloudinaryCreds();
  if (!creds) throw new HttpsError("failed-precondition", "Image service isn't configured yet.");
  const publicId = `selo/adgen/${a.ownerKey.replace(/[^\w-]/g, "_")}/${createHash("sha256").update(a.sourceRef).digest("hex").slice(0, 16)}`;
  await cloudinaryUpload(`data:${imageMime(a.bytes)};base64,${a.bytes.toString("base64")}`, { publicId, resourceType: "image", overwrite: true });
  const story = adImageUrl(creds.cloud, publicId, { w: 1080, h: 1920, headline: copy.headline, price, offer: offer || null, cta });
  const square = adImageUrl(creds.cloud, publicId, { w: 1080, h: 1080, headline: copy.headline, price, offer: offer || null, cta });

  const ok = await Promise.all([drawn(story), drawn(square)]);
  if (ok.includes(false)) throw new HttpsError("unavailable", "We couldn't design the image this time. Please try again, or use a different photo.");

  const ref = await db.collection("adCreatives").add({ uid: a.ownerKey, sourcePath: a.sourceRef, ...copy, price, offer: offer || null, storyUrl: story, squareUrl: square,
    ...(a.extra ?? {}), createdAt: FieldValue.serverTimestamp() });
  return { id: ref.id, storyUrl: story, squareUrl: square, price, ...copy };
}

/** Fair-use counter: returns false once [key] reached [cap] today. */
export async function adQuota(key: string, cap: number) {
  const day = new Date().toISOString().slice(0, 10);
  const usage = db.doc(`adgenUsage/${key.replace(/\//g, "_")}_${day}`);
  const used = await db.runTransaction(async (tx) => { const n = ((await tx.get(usage)).get("n") ?? 0) as number; if (n >= cap) return n; tx.set(usage, { n: n + 1, uid: key, day }, { merge: true }); return n; });
  return used < cap;
}

/** Gives a try back when the work failed: a failure on our side never uses up the seller's day. */
export async function adQuotaReturn(key: string) {
  await db.doc(`adgenUsage/${key.replace(/\//g, "_")}_${new Date().toISOString().slice(0, 10)}`).update({ n: FieldValue.increment(-1) }).catch(() => undefined);
}

export const ad_generate = onCall({ secrets: [...SMS_SECRETS, GEMINI_API_KEY, CLOUDINARY_URL], timeoutSeconds: 120, memory: "512MiB" }, async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const path = String(req.data?.photoPath ?? "");
  if (!path.startsWith(`adgen/${uid}/`)) throw new HttpsError("invalid-argument", "Upload a product photo first.");
  // Fair use: 20 ads per seller per day.
  if (!(await adQuota(uid, 20))) throw new HttpsError("resource-exhausted", "You've made 20 ads today. Try again tomorrow.");
  try {
  const [bytes] = await getStorage().bucket().file(path).download().catch(() => { throw new HttpsError("not-found", "We couldn't read that photo. Upload it again."); });
  const seller = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const { price: _p, ...res } = await generateAd({ bytes, productName: req.data?.productName, priceNgwee: req.data?.priceNgwee, offer: req.data?.offer,
    shop: seller.storeName ?? seller.fullName ?? "", ownerKey: uid, sourceRef: path });
  return res;
  } catch (e) { await adQuotaReturn(uid); throw e; }
});
