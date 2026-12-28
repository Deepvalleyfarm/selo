/**
 * Real Estate — Phase 2 (listings and discovery) and the buyer journey up to the offer:
 * category-dependent listing form with up to five genuine photos and an optional walk-around video, approximate
 * location until a viewing is approved, property documents kept private, services priced separately, moderation and
 * fraud signals, the vertical (swipe) feed, search with plain-language queries and a map, detail pages, saved
 * properties and searches with alerts, comparison with a data-only summary, viewings, messaging and reports.
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { GEMINI_API_KEY, SMS_SECRETS, db } from "../config";
import { notify, requireUser } from "../util";
import {
  CATEGORIES, CATEGORY_LABEL, FACILITIES, FURNISHING, INTERESTS, LAND_UNITS, MAX_PHOTOS, PLAN_PRESETS, PRICING, PURPOSES, SERVICE_DISCLAIMER, SERVICE_KINDS, SERVICE_LABEL,
  SPEC_FIELDS, TENURES, areaBreakdown, areaText, affordability, belowAsking, cleanSpecs, countryCfg, fraudSignals, honestyProblems, investment, km, matches, parseQuery, serviceProblems,
  sizeM2, templateDescription, verifiedTick, isLatLng, pinState, type LatLng, type Category, type Filters, type Purpose, type SearchDoc, type Service,
} from "./core";
import { withCover } from "../media/publicUrl";
import { R, card, countryOn, cover, photosOf, videoOf, publicPin, currencyFor, docStatus, idOf, interestLabel, money, now, publicUrl, reConfig, sellerPublic, servicesView, shortName, text, txnSummary } from "./store";

const ownsUpload = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`listing-uploads/${uid}/`);
const ownsKyc = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`kyc/${uid}/`);
async function userOf(uid: string) { return (await db.doc(`users/${uid}`).get()).data() ?? {}; }

/** The price before the latest change, when the history has it and it was higher (for "new price" ads). */
function prevPrice(l: any): number | null {
  const h = (l.priceHistory ?? []) as { priceMinor: number }[];
  const p = h.length >= 2 ? Number(h[h.length - 2].priceMinor) : null;
  return p && l.priceMinor && p > l.priceMinor ? p : null;
}

async function sellerFor(uid: string) {
  const s = (await R.seller(uid).get()).data();
  if (!s) throw new HttpsError("failed-precondition", "Set up your Real Estate seller profile first (Seller profile → Real Estate).");
  if (["SUSPENDED", "RESTRICTED"].includes(s.status)) throw new HttpsError("permission-denied", "Your real estate profile is suspended.");
  return s;
}

/* ================================================================== seller: listings */

/**
 * Create or update a listing (saved as a draft as the seller goes). Photos: at most five originals, in the seller's
 * order (first is the cover), never AI-generated; AI visualisations must be labelled. Material changes are blocked
 * while a transaction is active, so agreed terms can't change silently.
 */
export const re_listingSave = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const d = req.data ?? {};
  const s = await sellerFor(uid);
  const cc = String(s.countryCode ?? "ZM");
  const { c } = await countryOn(cc);
  const currency = await currencyFor(cc);
  const id = d.id ? idOf(d.id, "listing") : R.listings().doc().id;
  const ref = R.listing(id);
  const cur = (await ref.get()).data();
  if (cur && cur.sellerUid !== uid) throw new HttpsError("permission-denied", "That isn't your listing.");
  const locked = cur?.activeTxnId && ["UNDER_OFFER", "RESERVED"].includes(cur.status);
  if (locked && (d.priceMinor !== undefined || d.specs || d.category || d.purpose || d.rent))
    throw new HttpsError("failed-precondition", "This property has an accepted offer. Price, terms and details can't change while the transaction is active.");
  const upd: Record<string, any> = { sellerUid: uid, sellerName: s.businessName || s.displayName || s.legalName || "Seller", sellerKinds: s.kinds ?? [], countryCode: cc, currency, updatedAtMs: now() };
  const problems: string[] = [];
  const purpose = (d.purpose ?? cur?.purpose ?? "SALE") as Purpose;
  const category = (d.category ?? cur?.category ?? "RESIDENTIAL") as Category;
  if (!(PURPOSES as readonly string[]).includes(purpose) || !(CATEGORIES as readonly string[]).includes(category)) throw new HttpsError("invalid-argument", "Choose sale or rent and a property category.");
  upd.purpose = purpose; upd.category = category;
  if (d.title !== undefined) upd.title = text(d.title, 80);
  if (d.description !== undefined) { upd.description = text(d.description, 3000); upd["ai.approved"] = d.aiApproved === true; }
  if (d.specs) { const x = cleanSpecs(category, d.specs); upd.specs = x.specs; problems.push(...x.problems); }
  if (Array.isArray(d.facilities)) upd.facilities = (d.facilities as unknown[]).map(String).filter((f) => (FACILITIES as readonly string[]).includes(f)).slice(0, 20);
  if (d.priceMinor !== undefined) {
    const p = Math.round(Number(d.priceMinor));
    if (!(p > 0)) problems.push(purpose === "SALE" ? "Enter the asking price." : "Enter the rent.");
    else { upd.priceMinor = p; if (cur && cur.status !== "DRAFT" && cur.priceMinor !== p) upd.priceHistory = FieldValue.arrayUnion({ priceMinor: p, atMs: now() }); }
  }
  if (d.acceptOffers !== undefined) upd.acceptOffers = d.acceptOffers !== false;
  if (d.buyNow !== undefined) upd.buyNow = d.buyNow !== false;
  if (d.availableFromMs !== undefined) upd.availableFromMs = Number(d.availableFromMs) || null;
  if (d.rent && purpose === "RENT") {
    const r = d.rent;
    upd.rent = { period: ["MONTH", "WEEK", "DAY"].includes(r.period) ? r.period : "MONTH", depositMinor: Math.max(0, Math.round(Number(r.depositMinor ?? 0))),
      advanceMonths: Math.max(0, Math.min(12, Math.round(Number(r.advanceMonths ?? 0)))), minMonths: Math.max(0, Math.min(120, Math.round(Number(r.minMonths ?? 0)))),
      maxMonths: r.maxMonths ? Math.max(1, Math.min(240, Math.round(Number(r.maxMonths)))) : null, utilitiesIncluded: text(r.utilitiesIncluded, 120),
      furnishing: (FURNISHING as readonly string[]).includes(r.furnishing) ? r.furnishing : null, pets: text(r.pets, 80), conditions: text(r.conditions, 800),
      occupancy: text(r.occupancy, 120), viewing: text(r.viewing, 200) };
  }
  // Location: buyers see the area; the exact address stays private until a viewing is approved.
  for (const k of ["province", "town", "suburb"] as const) if (d[k] !== undefined) upd[k] = text(d[k], 60);
  if (d.areaDescription !== undefined) upd.areaDescription = text(d.areaDescription, 160);
  const priv: Record<string, unknown> = {};
  if (d.exactAddress !== undefined) priv.exactAddress = text(d.exactAddress, 240);
  // Map pin: the seller can drop an exact pin; buyers see it (with distance, directions and the aerial view) only while
  // the seller has the Verified tick. Otherwise the public position is the ~1 km area.
  const verified = verifiedTick(String(s.status ?? ""), s.subscription, c.verified.graceDays).tick;
  upd.sellerVerified = verified;
  if (d.approximate !== undefined) upd.approximate = d.approximate !== false;
  let gps: LatLng | null = null;
  if (d.gps !== undefined && d.gps !== null) {
    if (!isLatLng(d.gps)) throw new HttpsError("invalid-argument", "Drop the pin on the map to set the property's location.");
    const g = { lat: Number(d.gps.lat), lng: Number(d.gps.lng) };
    priv.gps = g; gps = g;
    upd.geoKey = `${Math.round(g.lat * 2000)}_${Math.round(g.lng * 2000)}`; // ~50 m cell for duplicate-property checks
  }
  const wantsExact = (upd.approximate ?? cur?.approximate ?? true) === false;
  if (gps || d.approximate !== undefined || (cur && (cur.pinned === true) !== (wantsExact && verified))) {
    gps ??= ((await R.listingPrivate(id).get()).get("gps") as LatLng | undefined) ?? null;
    const p = pinState(gps, wantsExact, verified);
    upd.pinned = p.pinned;
    if (p.gpsPublic) upd.gpsPublic = p.gpsPublic;
  }
  const pinNote = wantsExact && !verified ? "Your exact pin is saved. Buyers see it once you have the Verified tick; until then they see the approximate area." : null;
  // Ownership and authority (private): nature of interest, owner, document references.
  if (d.interest !== undefined) { if (!(INTERESTS as readonly string[]).includes(d.interest)) throw new HttpsError("invalid-argument", "Say what your interest in the property is."); upd.interest = d.interest; }
  if (d.ownerName !== undefined) priv.ownerName = text(d.ownerName, 120);
  if (d.tenure !== undefined) upd.tenure = (TENURES as readonly string[]).includes(d.tenure) ? d.tenure : null;
  if (d.docs && typeof d.docs === "object") {
    const docs: Record<string, string> = { ...((await R.listingPrivate(id).get()).get("docs") ?? {}) };
    for (const [k, p] of Object.entries(d.docs as Record<string, unknown>)) {
      if (!/^[a-z_]{2,40}$/.test(k)) continue;
      if (p === null) { delete docs[k]; continue; }
      if (typeof p !== "string" || !ownsKyc(uid, p)) throw new HttpsError("invalid-argument", "Documents must be uploaded from your own account.");
      docs[k] = p.replace(/^\//, "");
    }
    priv.docs = docs;
    upd.docKeys = Object.keys(docs);
    if (cur?.docReview?.status === "REVIEWED") upd.docReview = { ...cur.docReview, status: "REQUESTED", note: "documents changed after review" }; // a new document needs a new review
  }
  if (d.requestDocReview === true) upd.docReview = { status: "REQUESTED", requestedAtMs: now() };
  if (d.developmentName !== undefined) { upd.developmentName = text(d.developmentName, 80) || null; upd.developmentKey = upd.developmentName ? `${uid}_${String(upd.developmentName).toLowerCase().replace(/\W+/g, "-")}` : null; }
  // Media: genuine photographs only; the order is the seller's, first is the cover.
  if (Array.isArray(d.photos)) {
    if (d.photos.length > MAX_PHOTOS) throw new HttpsError("invalid-argument", `Up to ${MAX_PHOTOS} photos per property. Remove one to add another.`);
    if (locked) throw new HttpsError("failed-precondition", "Photos can't be replaced while a transaction is active.");
    const bucket = getStorage().bucket();
    // Earlier saves may have stored photos under a literal "media.photos" key (see nestDots below): read both.
    const curPhotos: any[] = photosOf(cur);
    const existing = new Map<string, any>();
    curPhotos.forEach((m: any) => { existing.set(m.path, m); if (m.src) existing.set(m.src, m); });
    const photos: { path: string; src?: string; md5: string | null; visualisation: boolean }[] = [];
    for (const p of d.photos as { path: string; visualisation?: boolean }[]) {
      const known = existing.get(String(p.path).replace(/^\//, "")) ?? existing.get(p.path);
      if (known) { if (!photos.some((x) => x.path === known.path)) photos.push({ ...known, visualisation: p.visualisation === true }); continue; }
      if (!ownsUpload(uid, String(p.path))) throw new HttpsError("permission-denied", "Invalid photo.");
      const dest = `listing-media/properties/${id}/photo-${now()}-${photos.length}.jpg`;
      try { await bucket.file(String(p.path).replace(/^\//, "")).copy(bucket.file(dest)); } catch { throw new HttpsError("failed-precondition", "A photo is still uploading. Try again in a moment."); }
      const [meta] = await bucket.file(dest).getMetadata().catch(() => [{} as any]);
      photos.push({ path: dest, src: String(p.path).replace(/^\//, ""), md5: (meta as any)?.md5Hash ?? null, visualisation: p.visualisation === true });
    }
    upd["media.photos"] = photos;
    upd.photoHashes = photos.map((x) => x.md5).filter(Boolean);
    if (cur && ["ACTIVE", "PAUSED"].includes(cur.status)) upd.mediaChangedAtMs = now();
  }
  if (d.videoPath !== undefined) {
    if (d.videoPath === null) upd["media.videoPath"] = null;
    else {
      if (!ownsUpload(uid, String(d.videoPath))) throw new HttpsError("permission-denied", "Invalid video.");
      const dest = `listing-media/properties/${id}/walkaround-${now()}.mp4`;
      await getStorage().bucket().file(String(d.videoPath).replace(/^\//, "")).copy(getStorage().bucket().file(dest)).catch(() => { throw new HttpsError("failed-precondition", "The video is still uploading."); });
      upd["media.videoPath"] = dest;
    }
  }
  if (Array.isArray(d.services)) {
    const out: Service[] = [];
    for (const x of (d.services as Partial<Service>[]).slice(0, 20)) {
      const svc: Service = { id: /^[a-z0-9_]{2,30}$/.test(String(x.id)) ? String(x.id) : `svc_${out.length + 1}_${Math.random().toString(36).slice(2, 6)}`, kind: x.kind as any,
        name: text(x.name ?? (x.kind ? SERVICE_LABEL[x.kind as keyof typeof SERVICE_LABEL] : ""), 60), pricing: (x.pricing ?? "FIXED") as any, priceMinor: Math.max(0, Math.round(Number(x.priceMinor ?? 0))),
        provider: text(x.provider, 80), licence: text(x.licence, 60), payee: x.payee === "THIRD_PARTY" ? "THIRD_PARTY" : "SELLER", days: Math.max(0, Math.min(365, Math.round(Number(x.days ?? 0)))), active: x.active !== false };
      const sp = serviceProblems(svc);
      if (sp.length) throw new HttpsError("invalid-argument", `${svc.name || "Service"}: ${sp[0]}`);
      out.push(svc);
    }
    upd.services = out;
  }
  if (!cur) Object.assign(upd, { status: "DRAFT", createdAtMs: now(), views: 0, saves: 0, enquiries: 0, offersCount: 0, feeCycle: 0, approximate: upd.approximate ?? true,
    media: { photos: upd["media.photos"] ?? [], videoPath: upd["media.videoPath"] ?? null }, docReview: upd.docReview ?? { status: "NONE" }, acceptOffers: upd.acceptOffers ?? false }); // offers only when the seller switches them on
  if (!cur) { delete upd["media.photos"]; delete upd["media.videoPath"]; }
  upd.searchText = [upd.title ?? cur?.title, upd.town ?? cur?.town, upd.suburb ?? cur?.suburb].filter(Boolean).join(" ").toLowerCase();
  const batch = db.batch();
  // set(..., { merge }) does not read "a.b" keys as paths (only update() does): nest them, so media.photos, media.videoPath
  // and ai.approved land inside their maps. Listings saved before this fix get the stray literal keys removed.
  const out = nestDots(upd);
  if (cur) for (const k of ["media.photos", "media.videoPath", "ai.approved"]) if (k in cur) out[k] = FieldValue.delete();
  if (cur && !("media" in out && (out.media as any).photos) && cur["media.photos"] && !cur.media?.photos?.length) out.media = { ...(out.media as object ?? {}), photos: cur["media.photos"] };
  if (cur && cur["media.videoPath"] !== undefined && !(out.media as any)?.videoPath && !cur.media?.videoPath) out.media = { ...(out.media as object ?? {}), videoPath: cur["media.videoPath"] };
  batch.set(ref, out, { merge: true });
  if (Object.keys(priv).length) batch.set(R.listingPrivate(id), { ...priv, sellerUid: uid, updatedAtMs: now() }, { merge: true });
  await batch.commit();
  // A material change while offers are open is announced to those buyers (their offers keep their own terms).
  if (cur && upd.priceMinor && upd.priceMinor !== cur.priceMinor && cur.status !== "DRAFT") await priceChanged(id, cur, upd.priceMinor);
  return { id, problems, pinned: upd.pinned ?? cur?.pinned === true, canPin: verified, pinNote };
});

/**
 * Selo AI Studio video ad for a property: the owner's own ad (made on the phone from the listing's photos) is stored
 * apart from the genuine photographs and shown to buyers with a label. remove: true takes it down.
 */
export const re_listingPromo = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.listingId, "listing");
  const ref = R.listing(id);
  const cur = (await ref.get()).data();
  if (!cur || cur.sellerUid !== uid) throw new HttpsError("permission-denied", "That isn't your listing.");
  if (req.data?.remove === true) { await ref.update({ "media.promo": null, updatedAtMs: now() }); return { ok: true, removed: true }; }
  if (["ARCHIVED", "SUSPENDED"].includes(cur.status)) throw new HttpsError("failed-precondition", "This listing can't be changed now.");
  const videoPath = String(req.data?.videoPath ?? ""), posterPath = String(req.data?.posterPath ?? "");
  if (!ownsUpload(uid, videoPath) || !ownsUpload(uid, posterPath)) throw new HttpsError("invalid-argument", "Upload the ad first.");
  const design = typeof req.data?.design === "string" ? req.data.design.slice(0, 20_000) : null;
  const bucket = getStorage().bucket();
  const stamp = now();
  const copy = async (src: string, dest: string) => {
    await bucket.file(src.replace(/^\//, "")).copy(bucket.file(dest)).catch(() => { throw new HttpsError("failed-precondition", "The ad is still uploading. Try again in a moment."); });
    return dest;
  };
  const [video, poster] = await Promise.all([copy(videoPath, `listing-media/properties/${id}/promo-${stamp}.mp4`), copy(posterPath, `listing-media/properties/${id}/promo-${stamp}.jpg`)]);
  await ref.update({ "media.promo": { videoPath: video, posterPath: poster, atMs: stamp }, adDesign: design, updatedAtMs: now() });
  return { ok: true, video: publicUrl(video), poster: publicUrl(poster) };
});

/** {"media.photos": x, title: y} → {media: {photos: x}, title: y}, for set(..., { merge: true }). */
export function nestDots(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(o)) {
    if (!k.includes(".")) { out[k] = v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" ? { ...out[k], ...(v as object) } : v; continue; }
    const parts = k.split(".");
    let at = out;
    for (const p of parts.slice(0, -1)) { if (!at[p] || typeof at[p] !== "object" || Array.isArray(at[p])) at[p] = {}; at = at[p]; }
    at[parts[parts.length - 1]] = v;
  }
  return out;
}

/** Checks before paying the listing fee: required details, photos, location and the seller's approval. */
export const re_listingSubmit = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.id, "listing");
  const s = await sellerFor(uid);
  const l = (await R.listing(id).get()).data();
  if (!l || l.sellerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
  if (s.status !== "APPROVED") throw new HttpsError("failed-precondition", s.status === "PENDING" ? "You can draft listings while compliance reviews your profile; you can publish once you're approved." : "Your seller account must be approved before you publish.");
  const p: string[] = [];
  if (!l.title || l.title.length < 8) p.push("Add a title.");
  if (!(l.priceMinor > 0)) p.push("Enter the price.");
  if (!photosOf(l).length) p.push("Add at least one photo.");
  if (!l.town) p.push("Add the town or city.");
  if (!(await R.listingPrivate(id).get()).get("gps")) p.push("Set the property's location on the map (drop a pin, or tap \"I'm at the property\").");
  if (!l.description || l.description.length < 40) p.push("Write a description (or use the assistant and approve it).");
  if (!l.interest) p.push("Say what your interest in the property is.");
  const sp = cleanSpecs(l.category, l.specs ?? {});
  p.push(...sp.problems);
  if (["AGENT_MANDATE", "REPRESENTATIVE", "MANAGER"].includes(l.interest) && !(l.docKeys ?? []).includes("mandate")) p.push("Upload your authority to market this property.");
  if (l.purpose === "RENT" && !l.rent) p.push("Add the rental terms.");
  if (p.length) throw new HttpsError("failed-precondition", p.join(" "));
  await R.listing(id).update({ status: l.status === "DRAFT" || l.status === "REJECTED" ? "PENDING_PAYMENT" : l.status, updatedAtMs: now() });
  await scanListing(id).catch((e) => logger.warn("re scan", String(e)));
  return { ok: true, next: "PAY" };
});

/** Pause, reactivate, mark sold or rented (off-platform), archive, change availability. Never during an active transaction. */
export const re_listingStatus = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.id, "listing");
  const action = String(req.data?.action ?? "");
  const out = await db.runTransaction(async (tx) => {
    const s = await tx.get(R.listing(id));
    const l = s.data();
    if (!l || l.sellerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
    if (l.activeTxnId && !["availability"].includes(action)) throw new HttpsError("failed-precondition", "This property has an active transaction. Manage it from Offers.");
    const map: Record<string, [string[], string]> = { pause: [["ACTIVE"], "PAUSED"], reactivate: [["PAUSED"], "ACTIVE"], sold: [["ACTIVE", "PAUSED", "EXPIRED"], "SOLD"],
      rented: [["ACTIVE", "PAUSED", "EXPIRED"], "RENTED"], archive: [["DRAFT", "ACTIVE", "PAUSED", "SOLD", "RENTED", "EXPIRED", "REJECTED", "PENDING_PAYMENT"], "ARCHIVED"] };
    if (action === "availability") { tx.update(s.ref, { availableFromMs: Number(req.data?.availableFromMs) || null, updatedAtMs: now() }); return l.status; }
    const m = map[action];
    if (!m) throw new HttpsError("invalid-argument", "Unknown action.");
    if (!m[0].includes(l.status)) throw new HttpsError("failed-precondition", `A ${String(l.status).toLowerCase().replace(/_/g, " ")} listing can't be changed that way.`);
    if (action === "reactivate" && (l.expiresAtMs ?? 0) < now()) throw new HttpsError("failed-precondition", "This listing has expired. Renew it to reactivate.");
    tx.update(s.ref, { status: m[1], updatedAtMs: now(), statusHistory: FieldValue.arrayUnion({ status: m[1], atMs: now(), by: uid, action }), ...(["sold", "rented"].includes(action) ? { offPlatform: true } : {}) });
    return m[1];
  });
  if (out === "ACTIVE") await alertSavers(id, "available").catch(() => undefined);
  return { status: out };
});

/** The seller's own listings with private fields. */
export const re_myListings = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const ls = await R.listings().where("sellerUid", "==", uid).orderBy("updatedAtMs", "desc").limit(300).get();
  const [privs, sd, cfg] = await Promise.all([Promise.all(ls.docs.map((d) => R.listingPrivate(d.id).get())), R.seller(uid).get(), reConfig()]);
  const s = sd.data();
  // The exact map pin (distance, directions, aerial view for buyers) is for verified sellers.
  const canPin = !!s && verifiedTick(String(s.status ?? ""), s.subscription, countryCfg(cfg, String(s.countryCode ?? "ZM")).verified.graceDays).tick;
  return { canPin, listings: ls.docs.map((d, i) => ({ ...card(d.id, d.data()), raw: { ...d.data(), media: { ...(d.get("media") ?? {}), photos: photosOf(d.data()), videoPath: videoOf(d.data()) }, id: d.id }, private: privs[i].data() ?? {}, flags: (d.get("flags") ?? []).length,
    expiresAtMs: d.get("expiresAtMs") ?? null, docReview: docStatus(d.data()), offersCount: d.get("offersCount") ?? 0, enquiries: d.get("enquiries") ?? 0 })) };
});

/**
 * Listing assistant: a description, headline and tags from the details the seller entered (Gemini when available,
 * else a factual template). Numbers and claims are checked against the listing; the seller approves before it's used.
 */
export const re_aiDescribe = onCall({ secrets: [...SMS_SECRETS, GEMINI_API_KEY], timeoutSeconds: 60 }, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.id, "listing");
  const l = (await R.listing(id).get()).data();
  if (!l || l.sellerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
  const tpl = templateDescription({ purpose: l.purpose, category: l.category, specs: l.specs ?? {}, town: l.town, suburb: l.suburb, facilities: l.facilities ?? [] });
  const nums: (number | string)[] = [l.priceMinor / 100, ...Object.values(l.specs ?? {}).flatMap((v: any) => (v && typeof v === "object" ? [v.value, v.m2] : [v])).filter((v) => typeof v === "number"),
    ...(String(l.specs?.dimensions ?? "").match(/\d+(\.\d+)?/g) ?? []), l.rent?.depositMinor ? l.rent.depositMinor / 100 : null, l.rent?.minMonths ?? null].filter((x) => x != null) as (number | string)[];
  const missing = SPEC_FIELDS[l.category as Category].filter((f) => !f.required && (l.specs?.[f.key] === undefined)).slice(0, 6).map((f) => f.label);
  let ai: any = null, note: string | null = null;
  try {
    const { adQuota } = await import("../adgen");
    if (!(await adQuota(`re_${uid}`, 30))) throw new Error("quota");
    const r = await (await import("../gemini")).generate({ config: { responseMimeType: "application/json", temperature: 0.4 }, contents: [{ role: "user", parts: [{ text:
      `You write honest property listings for SeloNaChipa. Use ONLY these facts (JSON): ${JSON.stringify({ purpose: l.purpose, category: l.category, specs: l.specs, facilities: l.facilities, town: l.town, suburb: l.suburb, rent: l.rent ? { period: l.rent.period, furnishing: l.rent.furnishing } : null })}.
Never invent features, sizes, distances, title status, approvals, valuations or returns. Don't say verified, guaranteed, certified or "best investment". Plain English.
Return JSON only: {"headline": "max 60 chars", "description": "70-130 words", "tags": ["3-6 short tags"], "translationNote": ""}` }] }] });
    ai = JSON.parse(r.text ?? "{}");
  } catch (e) { note = "The writing assistant isn't available right now, so here's a factual description from your details."; logger.info("re ai", String((e as Error)?.message ?? e).slice(0, 120)); }
  const headline = text(ai?.headline || l.title || `${CATEGORY_LABEL[l.category as Category]} in ${l.town ?? ""}`, 60);
  const description = text(ai?.description || tpl, 1500);
  const probs = honestyProblems(`${headline}\n${description}`, nums);
  const useTpl = probs.length > 0;
  return { headline: useTpl ? text(l.title || headline, 60) : headline, description: useTpl ? tpl : description, tags: (Array.isArray(ai?.tags) && !useTpl ? ai.tags : [CATEGORY_LABEL[l.category as Category], l.town].filter(Boolean)).slice(0, 6).map((t: unknown) => text(t, 30)),
    source: ai && !useTpl ? "AI" : "TEMPLATE", rejected: probs, note: useTpl && ai ? "The assistant's text included something not in your listing, so a factual version is shown." : note,
    missing, reminder: "Review and edit before you approve it. Only you can approve the description." };
});

/* ------------------------------------------------------------------ moderation signals and alerts */

export async function scanListing(id: string) {
  const l = (await R.listing(id).get()).data();
  if (!l) return;
  const dupOwners = new Set<string>();
  for (const h of (l.photoHashes ?? []).slice(0, 5)) {
    const q = await R.listings().where("photoHashes", "array-contains", h).limit(10).get();
    q.docs.filter((x) => x.id !== id && x.get("sellerUid") !== l.sellerUid).forEach((x) => dupOwners.add(x.get("sellerUid")));
  }
  let sameAddr = 0;
  if (l.geoKey) { const q = await R.listings().where("geoKey", "==", l.geoKey).limit(10).get(); sameAddr = new Set(q.docs.filter((x) => x.id !== id && x.get("sellerUid") !== l.sellerUid).map((x) => x.get("sellerUid"))).size; }
  const size = sizeM2(l.category, l.specs ?? {});
  let medianPerM2: number | null = null;
  if (size && l.town) {
    const pool = await R.listings().where("countryCode", "==", l.countryCode).where("town", "==", l.town).where("category", "==", l.category).where("purpose", "==", l.purpose).limit(200).get();
    const vals = pool.docs.filter((x) => x.id !== id && ["ACTIVE", "UNDER_OFFER", "RESERVED", "SOLD", "RENTED"].includes(x.get("status")))
      .map((x) => { const m = sizeM2(x.get("category"), x.get("specs") ?? {}); return m ? x.get("priceMinor") / m : null; }).filter((v): v is number => !!v).sort((a, b) => a - b);
    if (vals.length >= 3) medianPerM2 = vals[Math.floor(vals.length / 2)];
  }
  const s = (await R.seller(l.sellerUid).get()).data();
  const flags = fraudSignals({ priceMinor: l.priceMinor, medianPerM2, sizeM2: size, text: `${l.title} ${l.description}`, photoHashes: l.photoHashes ?? [] },
    { duplicatePhotoOwners: dupOwners.size, sameAddressOtherSellers: sameAddr, sellerNew: !s?.approvedAtMs || now() - s.approvedAtMs < 30 * 86_400_000 });
  await R.listing(id).update({ flags: flags.map((f) => ({ ...f, atMs: now() })), flagged: flags.length > 0, medianPerM2, scannedAtMs: now() });
}

/** Saved searches that match a newly published listing get an alert (the existing notification system). */
export async function afterPublish(id: string) {
  const l = (await R.listing(id).get()).data();
  if (!l) return;
  const alerts = await R.alerts().where("countryCode", "==", l.countryCode).where("active", "==", true).limit(500).get();
  for (const a of alerts.docs) {
    if (a.get("uid") === l.sellerUid) continue;
    if (!matches(searchDoc(l), { ...(a.get("filters") ?? {}), countryCode: l.countryCode })) continue;
    await notify(a.get("uid"), "New property matches your search", `${l.title} · ${money(l.priceMinor, l.currency)} · ${l.town ?? ""}`, "RE_ALERT", `selo://property/listing/${id}`).catch(() => undefined);
    await a.ref.update({ lastMatchAtMs: now(), matches: FieldValue.increment(1) });
  }
}
async function priceChanged(id: string, before: any, newPrice: number) {
  if (newPrice < before.priceMinor) await alertSavers(id, "price", newPrice, before);
  const offers = await R.offers().where("listingId", "==", id).where("status", "==", "OPEN").limit(50).get();
  for (const o of offers.docs) await notify(o.get("buyerUid"), "The asking price changed", `${before.title}: now ${money(newPrice, before.currency)}. Your open offer keeps its own terms.`, "RE_OFFER", `selo://property/offer/${o.id}`).catch(() => undefined);
}
export async function alertSavers(id: string, why: "price" | "available", newPrice?: number, before?: any) {
  const l = before ?? (await R.listing(id).get()).data();
  if (!l) return;
  const s = await R.saves().where("listingId", "==", id).limit(500).get();
  await Promise.all(s.docs.map((d) => notify(d.get("uid"), why === "price" ? "Price reduced on a saved property" : "Available again",
    why === "price" ? `${l.title} is now ${money(newPrice!, l.currency)} (was ${money(l.priceMinor, l.currency)}).` : `${l.title} is available again.`, "RE_ALERT", `selo://property/listing/${id}`).catch(() => undefined)));
}

/* ================================================================== buyer discovery */

export function searchDoc(l: any): SearchDoc {
  return { countryCode: l.countryCode, province: l.province, town: l.town, suburb: l.suburb, purpose: l.purpose, category: l.category, priceMinor: l.priceMinor, specs: l.specs ?? {},
    sellerVerified: l.sellerVerified === true, docsReviewed: l.docReview?.status === "REVIEWED", status: l.status, facilities: l.facilities ?? [], sellerUid: l.sellerUid,
    title: l.title ?? "", keywords: l.tags ?? [], ...((p) => ({ gps: p.gps, pinned: p.pinned }))(publicPin(l)) };
}
const ccOf = (v: unknown) => (/^[A-Z]{2}$/.test(String(v ?? "")) ? String(v) : "ZM");
async function discoverable(cc: string, limit = 800) {
  return (await R.listings().where("countryCode", "==", cc).where("status", "in", ["ACTIVE", "UNDER_OFFER", "RESERVED"]).limit(limit).get()).docs;
}
function rank(a: FirebaseFirestore.QueryDocumentSnapshot, b: FirebaseFirestore.QueryDocumentSnapshot, sort: string) {
  const g = (d: FirebaseFirestore.QueryDocumentSnapshot, k: string) => Number(d.get(k) ?? 0);
  if (sort === "price_asc") return g(a, "priceMinor") - g(b, "priceMinor");
  if (sort === "price_desc") return g(b, "priceMinor") - g(a, "priceMinor");
  const feat = (d: FirebaseFirestore.QueryDocumentSnapshot) => (g(d, "featuredUntilMs") > now() ? 1 : 0);
  if (sort === "newest") return g(b, "publishedAtMs") - g(a, "publishedAtMs");
  // Best: featured first (labelled as featured), then available before reserved, then newest. Paid placement never changes reviews.
  return feat(b) - feat(a) || (a.get("status") === "ACTIVE" ? 0 : 1) - (b.get("status") === "ACTIVE" ? 0 : 1) || g(b, "publishedAtMs") - g(a, "publishedAtMs");
}

/** Nearest first by the public position (exact pins, else the ~1 km area); properties without a location go last. */
function nearestFirst(docs: FirebaseFirestore.QueryDocumentSnapshot[], from: LatLng) {
  const dist = (x: FirebaseFirestore.QueryDocumentSnapshot) => { const g = publicPin(x.data()).gps; return g ? km(from, g) : Infinity; };
  return docs.map((x) => ({ x, k: dist(x) })).sort((a, b) => a.k - b.k).map((e) => e.x);
}

/** Towns, regions and popular locations from the country's activated geography (never a hard-coded list). */
export const re_locations = onCall(async (req) => {
  const cc = ccOf(req.data?.countryCode);
  const { geoData } = await import("../geozones/store");
  const g = await geoData();
  let provinces = g.provinces.filter((p) => p.countryCode === cc && p.isActive !== false)
    .map((p) => ({ id: p.id, name: p.name, towns: g.cities.filter((c) => c.provinceId === p.id && c.isActive).map((c) => c.name).sort() })).filter((p) => p.towns.length);
  if (!provinces.length) { const { serviceCities } = await import("../country/local"); const t = (await serviceCities(cc)).map((c) => c.name).sort(); if (t.length) provinces = [{ id: "all", name: "All regions", towns: t }]; }
  const cfg = await reConfig();
  const c = countryCfg(cfg, cc);
  const live = c.enabled ? await discoverable(cc, 2000) : [];
  const counts = new Map<string, number>();
  live.forEach((d) => { const t = d.get("town"); if (t) counts.set(t, (counts.get(t) ?? 0) + 1); });
  return { countryCode: cc, enabled: c.enabled, currency: c.enabled ? await currencyFor(cc).catch(() => null) : null, provinces,
    popular: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([town, n]) => ({ town, count: n })),
    vocab: { categories: CATEGORIES.map((k) => ({ id: k, label: CATEGORY_LABEL[k] })), facilities: FACILITIES, furnishing: FURNISHING, tenures: TENURES, interests: INTERESTS.map((k) => ({ id: k, label: interestLabel(k) })),
      units: LAND_UNITS, areaUnit: c.areaUnit, landUnit: c.landUnit, serviceKinds: SERVICE_KINDS.map((k) => ({ id: k, label: SERVICE_LABEL[k] })), pricing: PRICING,
      specFields: Object.fromEntries(CATEGORIES.map((k) => [k, SPEC_FIELDS[k]])), offerHours: c.offerHours, planPresets: PLAN_PRESETS,
      documents: c.docTypes.filter((d) => d.scope === "PROPERTY").map((d) => ({ key: d.key, name: d.name, mandatory: d.mandatory, appliesTo: d.appliesTo, note: d.note })) } };
});

/**
 * The vertical swipe feed: one property per screen, cover photo or walk-around video, price, badges and the actions
 * (Book viewing, Make offer, Buy now / Apply to rent, Save, Share). Filters as in search. Paged by cursor index.
 */
export const re_feed = onCall(async (req) => {
  const d = req.data ?? {};
  const cc = ccOf(d.countryCode);
  const cfg = await reConfig();
  const c = countryCfg(cfg, cc);
  if (!c.enabled) return { enabled: false, countryCode: cc, items: [], next: null };
  const f: Filters = { ...(d.filters ?? {}), purpose: d.purpose === "RENT" ? "RENT" : d.purpose === "SALE" ? "SALE" : d.filters?.purpose, countryCode: cc };
  const docs = (await discoverable(cc)).filter((x) => matches(searchDoc(x.data()), f)).sort((a, b) => rank(a, b, "best"));
  const uid = req.auth?.uid ?? null;
  const start = Math.max(0, Math.round(Number(d.cursor ?? 0)));
  const page = docs.slice(start, start + 10);
  const saved = uid && page.length ? new Set((await db.getAll(...page.map((x) => R.save(uid, x.id)))).filter((s) => s.exists).map((s) => s.id.split("_").slice(1).join("_"))) : new Set<string>();
  return { enabled: true, countryCode: cc, total: docs.length, next: start + 10 < docs.length ? start + 10 : null,
    items: page.map((x) => ({ ...card(x.id, x.data()), saved: saved.has(x.id), description: String(x.get("description") ?? "").slice(0, 220), paymentsEnabled: c.paymentsEnabled,
      cta: x.get("purpose") === "RENT" ? ["VIEWING", "APPLY"] : [...(x.get("acceptOffers") !== false ? ["OFFER"] : []), "VIEWING", ...(x.get("buyNow") !== false ? ["BUY_NOW"] : [])] })) };
});

/** Search with filters and/or a plain-language query; list or map. */
export const re_search = onCall(async (req) => {
  const d = req.data ?? {};
  const cc = ccOf(d.countryCode);
  const cfg = await reConfig();
  if (!countryCfg(cfg, cc).enabled) return { enabled: false, countryCode: cc, listings: [], total: 0, filters: {} };
  let towns: string[] = [];
  if (typeof d.text === "string" && d.text.trim()) { const { serviceCities } = await import("../country/local"); towns = (await serviceCities(cc)).map((x) => x.name); }
  const parsed: Filters = typeof d.text === "string" && d.text.trim() ? parseQuery(d.text.slice(0, 200), towns, cc === "ZM" ? "K" : "") : {};
  const f: Filters = { ...parsed, ...(d.filters ?? {}), countryCode: cc };
  const from = isLatLng(d.from) ? { lat: Number(d.from.lat), lng: Number(d.from.lng) } : null;
  const sort = String(d.sort ?? "best");
  let hits = (await discoverable(cc)).filter((x) => matches(searchDoc(x.data()), f));
  if (sort === "nearest" && from) hits = nearestFirst(hits, from);
  else hits.sort((a, b) => rank(a, b, sort === "nearest" ? "best" : sort));
  const page = Math.max(0, Math.round(Number(d.page ?? 0)));
  const list = d.mode === "map" ? hits.slice(0, 300) : hits.slice(page * 30, page * 30 + 30);
  return { enabled: true, countryCode: cc, total: hits.length, filters: f, listings: list.map((x) => card(x.id, x.data(), from)),
    note: d.mode === "map" ? "Verified sellers' properties show their exact pin. Other pins show the approximate area; the exact address is shared after a viewing is approved." : null };
});

/** Landing page: featured, newly listed, verified sellers, popular locations. */
export const re_home = onCall(async (req) => {
  const cc = ccOf(req.data?.countryCode);
  const cfg = await reConfig();
  const c = countryCfg(cfg, cc);
  if (!c.enabled) return { enabled: false, countryCode: cc };
  const purpose = req.data?.purpose === "RENT" ? "RENT" : "SALE";
  const docs = (await discoverable(cc)).filter((x) => x.get("purpose") === purpose);
  const featured = docs.filter((x) => (x.get("featuredUntilMs") ?? 0) > now()).sort((a, b) => rank(a, b, "best")).slice(0, 10);
  const newest = docs.slice().sort((a, b) => rank(a, b, "newest")).slice(0, 10);
  const sellerIds = [...new Set(docs.filter((x) => x.get("sellerVerified") === true).map((x) => x.get("sellerUid") as string))].slice(0, 10);
  const sellers = sellerIds.length ? await db.getAll(...sellerIds.map((u) => R.seller(u))) : [];
  const counts = new Map<string, number>();
  docs.forEach((x) => { const t = x.get("town"); if (t) counts.set(t, (counts.get(t) ?? 0) + 1); });
  return { enabled: true, countryCode: cc, currency: await currencyFor(cc), purpose, featured: (featured.length ? featured : newest.slice(0, 5)).map((x) => card(x.id, x.data())),
    newest: newest.map((x) => card(x.id, x.data())), verifiedSellers: sellers.filter((s) => s.exists).map((s) => sellerPublic(s.id, s.data(), cfg)),
    popular: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([town, n]) => ({ town, count: n })),
    safety: "Only pay through SeloNaChipa so your money stays protected. Never share your PIN or OTP." };
});

/** Listing detail. Private documents, ID data and the exact address are never sent unless the caller is entitled to them. */
export const re_listing = onCall(async (req) => {
  const id = idOf(req.data?.id, "listing");
  const uid = req.auth?.uid ?? null;
  const [s, cfg] = await Promise.all([R.listing(id).get(), reConfig()]);
  const l = s.data();
  if (!l) throw new HttpsError("not-found", "This property is no longer listed.");
  const owner = uid === l.sellerUid;
  if (!owner && !["ACTIVE", "UNDER_OFFER", "RESERVED", "SOLD", "RENTED"].includes(l.status)) throw new HttpsError("not-found", "This property is no longer listed.");
  const [seller, priv, saved, offer, txn, viewing, revs, similar] = await Promise.all([
    R.seller(l.sellerUid).get(), R.listingPrivate(id).get(), uid ? R.save(uid, id).get() : null,
    uid && !owner ? R.offers().where("listingId", "==", id).where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(1).get() : null,
    uid && !owner ? R.txns().where("listingId", "==", id).where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(1).get() : null,
    uid && !owner ? R.viewings().where("listingId", "==", id).where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(1).get() : null,
    R.reviews().where("sellerUid", "==", l.sellerUid).orderBy("atMs", "desc").limit(5).get(),
    R.listings().where("countryCode", "==", l.countryCode).where("category", "==", l.category).where("purpose", "==", l.purpose).where("status", "==", "ACTIVE").limit(12).get(),
  ]);
  if (uid && !owner) { s.ref.update({ views: FieldValue.increment(1) }).catch(() => undefined); db.doc(`users/${uid}/recentProperties/${id}`).set({ listingId: id, atMs: now() }).catch(() => undefined); }
  const myViewing = viewing?.docs[0]?.data();
  const myTxn = txn?.docs[0];
  const entitled = owner || myViewing?.status === "CONFIRMED" || (myTxn && !["CANCELLED", "REFUNDED"].includes(myTxn.get("status")));
  const c = countryCfg(cfg, l.countryCode);
  const fields = SPEC_FIELDS[l.category as Category] ?? [];
  const specs = fields.filter((f) => l.specs?.[f.key] !== undefined).map((f) => {
    const v = l.specs[f.key];
    // Areas: the seller's figure, the dimensions when given, and the same area in m², acres and hectares.
    return { key: f.key, label: f.label, value: f.type === "area" ? [v.dims?.text, areaText(v.value, v.unit)].filter(Boolean).join(" = ") : f.type === "bool" ? (v ? "Yes" : "No") : String(v),
      ...(f.type === "area" && v?.m2 ? { breakdown: areaBreakdown(v.m2).text } : {}) };
  });
  const o = offer?.docs[0];
  const from = isLatLng(req.data?.from) ? { lat: Number(req.data.from.lat), lng: Number(req.data.from.lng) } : null;
  const sd = seller.data();
  return {
    ...card(id, l, from), description: l.description ?? "", descriptionAiWritten: l.ai?.source === "AI", specs, areaDescription: l.areaDescription ?? null,
    approximate: l.approximate !== false, exactAddress: entitled ? priv.get("exactAddress") ?? null : null, exactGps: entitled ? priv.get("gps") ?? null : null,
    rent: l.rent ?? null, availableFromMs: l.availableFromMs ?? null, interest: interestLabel(l.interest), tenure: l.tenure ?? l.specs?.tenure ?? null,
    media: { photos: photosOf(l).map((p, i) => ({ url: publicUrl(p.path), label: p.visualisation ? "Visualisation (AI staging)" : `${i + 1} / ${photosOf(l).length}`, visualisation: p.visualisation === true })),
      video: videoOf(l) ? { url: publicUrl(videoOf(l)), label: "Walk-around video" } : null,
      promo: l.media?.promo?.videoPath ? { url: publicUrl(l.media.promo.videoPath), poster: l.media.promo.posterPath ? publicUrl(l.media.promo.posterPath) : null,
        label: "Seller's video ad (made with Selo AI Studio from the listing photos)" } : null },
    previousPriceMinor: prevPrice(l), rawSpecs: owner ? l.specs ?? {} : undefined,
    seller: sellerPublic(l.sellerUid, sd, cfg), documents: docStatus(l), services: servicesView(l), servicesNote: SERVICE_DISCLAIMER,
    publishedAtMs: l.publishedAtMs ?? null, lastVerifiedAtMs: l.lastVerifiedAtMs ?? null, priceHistory: (l.priceHistory ?? []).slice(-6), saved: saved?.exists === true,
    myOffer: o ? { id: o.id, status: o.get("status"), amountMinor: o.get("amountMinor"), by: o.get("by"), expiresAtMs: o.get("expiresAtMs") } : null,
    myTxn: myTxn ? txnSummary(myTxn.id, myTxn.data()) : null, myViewing: myViewing ? { id: viewing!.docs[0].id, status: myViewing.status, atMs: myViewing.confirmedAtMs ?? myViewing.slots?.[0] ?? null } : null,
    reviews: revs.docs.map((r) => ({ ...r.data(), buyerUid: undefined })), similar: similar.docs.filter((x) => x.id !== id).slice(0, 6).map((x) => card(x.id, x.data())),
    paymentsEnabled: c.paymentsEnabled, escrowPartner: c.escrow.confirmed ? c.escrow.partnerName : null, offerHours: c.offerHours, maxInstalments: c.maxInstalments,
    safety: ["Only pay through SeloNaChipa so your money stays protected.", "Never share your PIN or OTP.", "An online listing doesn't prove ownership: check the documents independently.",
      "Don't accept unofficial title-transfer promises; use a qualified conveyancer."],
    owner, flags: owner ? l.flags ?? [] : undefined, status: l.status,
    canPin: owner ? verifiedTick(String(sd?.status ?? ""), sd?.subscription, c.verified.graceDays).tick : undefined,
    mapNote: publicPin(l).pinned ? null : "The map shows the approximate area. Exact pins, distance and directions are shown for verified sellers' properties.",
  };
});

/** Save / unsave a property (price-reduction and back-on-market alerts go to savers). */
export const re_save = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "listing");
  const on = req.data?.on !== false;
  const out = await db.runTransaction(async (tx) => {
    const [s, l] = await Promise.all([tx.get(R.save(uid, id)), tx.get(R.listing(id))]);
    if (!l.exists) throw new HttpsError("not-found", "Property not found.");
    if (on && !s.exists) { tx.set(s.ref, { uid, listingId: id, atMs: now(), priceAtSave: l.get("priceMinor") }); tx.update(l.ref, { saves: FieldValue.increment(1) }); }
    if (!on && s.exists) { tx.delete(s.ref); tx.update(l.ref, { saves: FieldValue.increment(-1) }); }
    return on;
  });
  return { saved: out };
});

/** Up to four properties side by side, with a summary built only from listing data. */
export const re_compare = onCall(async (req) => {
  const ids = ((req.data?.ids ?? []) as unknown[]).slice(0, 4).map((x) => idOf(x, "listing"));
  if (ids.length < 2) throw new HttpsError("invalid-argument", "Pick at least two properties to compare.");
  const snaps = await db.getAll(...ids.map((i) => R.listing(i)));
  const ls = snaps.filter((s) => s.exists && !["DRAFT", "SUSPENDED", "ARCHIVED"].includes(s.get("status"))).map((s) => ({ id: s.id, l: s.data()! }));
  const size = (l: any) => { const m = sizeM2(l.category, l.specs ?? {}); return m ? `${m.toLocaleString("en-GB")} m²` : "—"; };
  const rows: [string, (l: any) => string][] = [["Price", (l) => money(l.priceMinor, l.currency)], ["Area", (l) => [l.suburb, l.town].filter(Boolean).join(", ") || "—"],
    ["Size", size], ["Beds · baths", (l) => (l.specs?.bedrooms != null ? `${l.specs.bedrooms} · ${l.specs.bathrooms ?? "—"}` : "—")],
    ["Plot", (l) => (l.specs?.plotSize ? areaText(l.specs.plotSize.value, l.specs.plotSize.unit) : l.specs?.landArea ? areaText(l.specs.landArea.value, l.specs.landArea.unit) : "—")],
    ["Facilities", (l) => (l.facilities ?? []).slice(0, 4).join(", ") || "—"], ["Seller", (l) => (l.sellerVerified ? "Verified" : "Not verified")],
    ["Documents", (l) => (l.docReview?.status === "REVIEWED" ? "Reviewed" : "Not yet")], ["Services", (l) => ((l.services ?? []).filter((s: Service) => s.active).map((s: Service) => SERVICE_LABEL[s.kind]).join(", ") || "None")],
    ["Status", (l) => ({ ACTIVE: "Available", UNDER_OFFER: "Under offer", RESERVED: "Reserved" } as Record<string, string>)[l.status] ?? l.status]];
  const table = rows.map(([label, fn]) => { const values = ls.map(({ l }) => fn(l)); return { label, values, differs: new Set(values).size > 1 }; });
  // Summary from data only: price per m², document status and availability. No opinions, no invented facts.
  const sum: string[] = [];
  const perM2 = ls.map(({ id, l }) => ({ id, l, v: sizeM2(l.category, l.specs ?? {}) ? l.priceMinor / sizeM2(l.category, l.specs ?? {})! : null })).filter((x) => x.v);
  if (perM2.length >= 2) { const best = perM2.sort((a, b) => a.v! - b.v!)[0]; sum.push(`${best.l.title} gives the most space for the price.`); }
  const reviewed = ls.filter(({ l }) => l.docReview?.status === "REVIEWED");
  if (reviewed.length && reviewed.length < ls.length) sum.push(`${reviewed.map(({ l }) => l.title).join(" and ")} ${reviewed.length === 1 ? "is the only one" : "are the ones"} with documents reviewed.`);
  ls.filter(({ l }) => l.status === "RESERVED").forEach(({ l }) => sum.push(`${l.title} is reserved${l.reservation?.untilMs ? ` until ${new Date(l.reservation.untilMs).toISOString().slice(0, 10)}` : ""}.`));
  return { properties: ls.map(({ id, l }) => card(id, l)), table, summary: sum, note: "Based on listing data only; get independent legal and valuation advice." };
});

/** Saved searches with alerts (new match, price reduction, back on the market). */
export const re_alertSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cc = ccOf(req.data?.countryCode);
  const textQ = text(req.data?.text, 200);
  let filters: Filters = { ...(req.data?.filters ?? {}) };
  if (textQ) { const { serviceCities } = await import("../country/local"); filters = { ...parseQuery(textQ, (await serviceCities(cc)).map((x) => x.name), cc === "ZM" ? "K" : ""), ...filters }; }
  const open = await R.alerts().where("uid", "==", uid).where("active", "==", true).count().get();
  if (open.data().count >= 10) throw new HttpsError("resource-exhausted", "You have 10 saved searches. Delete one first.");
  const ref = R.alerts().doc();
  await ref.set({ uid, countryCode: cc, text: textQ, filters: JSON.parse(JSON.stringify({ ...filters, countryCode: cc })), name: text(req.data?.name, 60) || textQ || "Saved search", active: true, createdAtMs: now(), matches: 0 });
  return { id: ref.id, filters };
});
export const re_alerts = onCall(async (req) => {
  const { uid } = requireUser(req);
  if (req.data?.deleteId) { const r = R.alert(idOf(req.data.deleteId, "alert")); if ((await r.get()).get("uid") === uid) await r.update({ active: false }); }
  const q = await R.alerts().where("uid", "==", uid).where("active", "==", true).orderBy("createdAtMs", "desc").limit(20).get();
  return { alerts: q.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

/**
 * Property assistant: understands requests such as "3-bed under K2.5m in Lusaka" or "warehouse to rent in Kitwe with
 * loading bay", and "compare my saved properties". Answers only from live listing data; never legal or valuation advice.
 */
export const re_assistant = onCall(async (req) => {
  const uid = req.auth?.uid ?? null;
  const cc = ccOf(req.data?.countryCode);
  const q = text(req.data?.text, 300);
  if (q.length < 3) throw new HttpsError("invalid-argument", "Ask about a kind of property, a place or a budget.");
  const cfg = await reConfig();
  if (!countryCfg(cfg, cc).enabled) return { answer: "Real estate isn't open in this country yet.", listings: [] };
  if (/\bcompare\b.*\bsaved\b|\bmy saved\b/i.test(q)) {
    if (!uid) return { answer: "Sign in to compare your saved properties.", listings: [] };
    const saved = await R.saves().where("uid", "==", uid).orderBy("atMs", "desc").limit(4).get();
    if (saved.size < 2) return { answer: "Save at least two properties to compare them.", listings: [] };
    return { answer: "Here's a comparison of your saved properties.", compareIds: saved.docs.map((d) => d.get("listingId")), listings: [] };
  }
  const { serviceCities } = await import("../country/local");
  const f = { ...parseQuery(q, (await serviceCities(cc)).map((x) => x.name), cc === "ZM" ? "K" : ""), countryCode: cc };
  const hits = (await discoverable(cc)).filter((x) => matches(searchDoc(x.data()), f)).sort((a, b) => rank(a, b, "best")).slice(0, 10);
  const bits = [f.purpose === "RENT" ? "to rent" : f.purpose === "SALE" ? "for sale" : null, f.category ? CATEGORY_LABEL[f.category].toLowerCase() : null,
    f.bedroomsMin ? `${f.bedroomsMin}+ bedrooms` : null, f.town ? `in ${f.town}` : null, f.priceMax ? `up to ${money(f.priceMax, await currencyFor(cc))}` : null,
    f.docsReviewed ? "with documents reviewed" : null, f.facilities?.length ? `with ${f.facilities.join(", ").toLowerCase()}` : null].filter(Boolean).join(" ");
  return { filters: f, listings: hits.map((x) => card(x.id, x.data())),
    answer: hits.length ? `I found ${hits.length} listing${hits.length === 1 ? "" : "s"}${bits ? ` ${bits}` : ""}. These are listings on SeloNaChipa, not a valuation or legal advice.`
      : `No live listings match${bits ? ` ${bits}` : ""} right now. Save this search and we'll tell you when one is listed.`, canSave: true };
});

/** Investment and affordability estimates (all assumptions visible; never guaranteed returns or a credit offer). */
export const re_calc = onCall(async (req) => {
  const d = req.data ?? {};
  const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
  if (d.kind === "affordability") return affordability(n(d.priceMinor), n(d.depositMinor), n(d.monthlyMinor), Math.min(120, n(d.maxMonths) || 60));
  return investment({ priceMinor: n(d.priceMinor), transferCostPct: Math.min(30, Number(d.transferCostPct) || 0), professionalMinor: n(d.professionalMinor), monthlyRentMinor: n(d.monthlyRentMinor),
    vacancyPct: Math.min(100, Number(d.vacancyPct) || 0), maintenancePct: Math.min(100, Number(d.maintenancePct) || 0), otherAnnualMinor: n(d.otherAnnualMinor) });
});

/** Public seller page: identity, badges, reputation and live listings. */
export const re_sellerPublic = onCall(async (req) => {
  const uid = idOf(req.data?.uid, "seller");
  const [s, ls, revs, cfg] = await Promise.all([R.seller(uid).get(), R.listings().where("sellerUid", "==", uid).where("status", "in", ["ACTIVE", "UNDER_OFFER", "RESERVED"]).limit(60).get(),
    R.reviews().where("sellerUid", "==", uid).orderBy("atMs", "desc").limit(20).get(), reConfig()]);
  if (!s.exists) throw new HttpsError("not-found", "Seller not found.");
  return { seller: sellerPublic(uid, s.data(), cfg), listings: ls.docs.map((x) => card(x.id, x.data())), reviews: revs.docs.map((r) => ({ ...r.data(), buyerUid: undefined })) };
});

/** Report a listing (fraud, misleading, duplicate, off-platform payment request). Goes to moderation. */
export const re_report = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "listing");
  const reason = String(req.data?.reason ?? "");
  if (!["fraud", "misleading", "duplicate", "off_platform", "wrong_photos", "unavailable", "other"].includes(reason)) throw new HttpsError("invalid-argument", "Choose a reason.");
  const l = (await R.listing(id).get()).data();
  if (!l) throw new HttpsError("not-found", "Property not found.");
  await R.report(`${id}_${uid}`).set({ listingId: id, listingTitle: l.title, sellerUid: l.sellerUid, uid, reason, note: text(req.data?.note, 600), status: "OPEN", countryCode: l.countryCode, atMs: now() });
  await R.listing(id).update({ reports: FieldValue.increment(1), flagged: true, flags: FieldValue.arrayUnion({ type: `reported_${reason}`, level: reason === "fraud" || reason === "off_platform" ? "high" : "medium", detail: "Reported by a user", atMs: now() }) });
  return { ok: true, message: "Thanks. Our moderation team will review this listing." };
});

/* ================================================================== viewings */

/** Ask for a physical or virtual viewing (up to three proposed times). The exact address is shared once the seller confirms. */
export const re_viewingRequest = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.listingId, "listing");
  const l = (await R.listing(id).get()).data();
  if (!l || !["ACTIVE", "UNDER_OFFER", "RESERVED"].includes(l.status)) throw new HttpsError("failed-precondition", "This property isn't open for viewings.");
  if (l.sellerUid === uid) throw new HttpsError("failed-precondition", "That's your own listing.");
  const slots = ((req.data?.slots ?? []) as unknown[]).map(Number).filter((t) => t > now() && t < now() + 90 * 86_400_000).slice(0, 3);
  if (!slots.length) throw new HttpsError("invalid-argument", "Choose at least one time in the future.");
  const open = await R.viewings().where("listingId", "==", id).where("buyerUid", "==", uid).where("status", "in", ["REQUESTED", "CONFIRMED"]).limit(1).get();
  if (!open.empty) throw new HttpsError("already-exists", "You already have a viewing for this property.");
  const u = await userOf(uid);
  const ref = R.viewings().doc();
  await ref.set({ listingId: id, listingTitle: l.title, sellerUid: l.sellerUid, buyerUid: uid, buyerName: shortName(u.fullName), type: req.data?.type === "VIRTUAL" ? "VIRTUAL" : "IN_PERSON",
    slots, note: text(req.data?.note, 300), status: "REQUESTED", countryCode: l.countryCode, createdAtMs: now() });
  await R.listing(id).update({ enquiries: FieldValue.increment(1) });
  await notify(l.sellerUid, "Viewing requested", `${shortName(u.fullName)} would like to view ${l.title}.`, "RE_VIEWING", "selo://property/seller/viewings").catch(() => undefined);
  return { id: ref.id };
});

/** Seller confirms one of the times (or proposes another), declines; either side can cancel; seller marks it done. */
export const re_viewingRespond = onCall(async (req) => {
  const { uid } = requireUser(req);
  const ref = R.viewing(idOf(req.data?.id, "viewing"));
  const action = String(req.data?.action ?? "");
  const v = (await ref.get()).data();
  if (!v || (v.sellerUid !== uid && v.buyerUid !== uid)) throw new HttpsError("not-found", "Viewing not found.");
  const seller = v.sellerUid === uid;
  const upd: Record<string, unknown> = { updatedAtMs: now() };
  let to = "", msg = "";
  if (action === "confirm" && seller) {
    const at = Number(req.data?.atMs ?? v.slots?.[0]);
    if (!(at > now())) throw new HttpsError("invalid-argument", "Choose a time in the future.");
    Object.assign(upd, { status: "CONFIRMED", confirmedAtMs: at, meetingNote: text(req.data?.note, 300), link: v.type === "VIRTUAL" ? text(req.data?.link, 200) || null : null });
    to = v.buyerUid; msg = `Viewing confirmed for ${new Date(at).toUTCString().slice(0, 22)}. The exact address is now in the listing.`;
  } else if (action === "decline" && seller && v.status === "REQUESTED") { Object.assign(upd, { status: "DECLINED", reason: text(req.data?.note, 200) }); to = v.buyerUid; msg = "The seller couldn't do those times. Try other times."; }
  else if (action === "cancel" && ["REQUESTED", "CONFIRMED"].includes(v.status)) { Object.assign(upd, { status: "CANCELLED", cancelledBy: seller ? "SELLER" : "BUYER" }); to = seller ? v.buyerUid : v.sellerUid; msg = `The viewing of ${v.listingTitle} was cancelled.`; }
  else if (action === "done" && seller && v.status === "CONFIRMED") { upd.status = "DONE"; }
  else throw new HttpsError("failed-precondition", "That can't be done now.");
  await ref.update(upd);
  if (seller && v.status === "REQUESTED") await recordResponse(v.sellerUid, v.createdAtMs);
  if (to) await notify(to, "Viewing update", msg, "RE_VIEWING", `selo://property/listing/${v.listingId}`).catch(() => undefined);
  return { ok: true };
});
async function recordResponse(sellerUid: string, sinceMs: number) {
  const mins = Math.max(1, Math.round((now() - sinceMs) / 60_000));
  await R.seller(sellerUid).set({ stats: { responseMinsSum: FieldValue.increment(Math.min(mins, 7 * 1440)), responseCount: FieldValue.increment(1) } }, { merge: true }).catch(() => undefined);
}
export const re_viewings = onCall(async (req) => {
  const { uid } = requireUser(req);
  const as = req.data?.as === "SELLER" ? "sellerUid" : "buyerUid";
  const q = await R.viewings().where(as, "==", uid).orderBy("createdAtMs", "desc").limit(100).get();
  return { viewings: q.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

/* ================================================================== messaging */

/** Conversation about a property without exposing phone numbers; payment-redirect attempts get a warning. */
export const re_message = onCall(async (req) => {
  const { uid } = requireUser(req);
  const body = text(req.data?.text, 1000);
  if (!body) throw new HttpsError("invalid-argument", "Write a message.");
  let id = req.data?.threadId ? String(req.data.threadId).slice(0, 140) : null;
  if (!id) {
    const lid = idOf(req.data?.listingId, "listing");
    const l = (await R.listing(lid).get()).data();
    if (!l || !["ACTIVE", "UNDER_OFFER", "RESERVED"].includes(l.status)) throw new HttpsError("failed-precondition", "This property isn't taking enquiries.");
    if (l.sellerUid === uid) throw new HttpsError("failed-precondition", "That's your own listing.");
    id = `${lid}_${uid}`;
    const u = await userOf(uid);
    const ref = R.thread(id);
    if (!(await ref.get()).exists) {
      await ref.set({ listingId: lid, listingTitle: l.title, buyerUid: uid, sellerUid: l.sellerUid, buyerName: shortName(u.fullName), sellerName: l.sellerName, coverUrl: cover(l),
        unreadBuyer: 0, unreadSeller: 0, createdAtMs: now(), updatedAtMs: now() });
      await R.listing(lid).update({ enquiries: FieldValue.increment(1) });
    }
  }
  const ref = R.thread(id);
  const t = (await ref.get()).data();
  if (!t || (t.buyerUid !== uid && t.sellerUid !== uid)) throw new HttpsError("not-found", "Conversation not found.");
  const as = t.buyerUid === uid ? "BUYER" : "SELLER";
  const risky = /(\+?\d[\d\s-]{8,}\d)|send (the )?(money|deposit)|pay (me )?direct|bank details|my number|outside (the )?app/i.test(body);
  const batch = db.batch();
  batch.set(ref.collection("messages").doc(), { by: as, uid, text: body, atMs: now(), warning: risky ? "Never pay outside SeloNaChipa. Only payments in the app are protected." : null });
  batch.update(ref, { lastMessage: body.slice(0, 120), updatedAtMs: now(), ...(as === "BUYER" ? { unreadSeller: FieldValue.increment(1) } : { unreadBuyer: FieldValue.increment(1) }) });
  await batch.commit();
  if (as === "SELLER" && !t.firstReplyAtMs) { await ref.update({ firstReplyAtMs: now() }); await recordResponse(t.sellerUid, t.createdAtMs); }
  if (risky) await ref.update({ riskFlags: FieldValue.increment(1) });
  await notify(as === "BUYER" ? t.sellerUid : t.buyerUid, as === "BUYER" ? `Enquiry · ${t.listingTitle}` : `${t.sellerName} replied`, body.slice(0, 120), "RE_MESSAGE", `selo://property/thread/${id}`).catch(() => undefined);
  return { threadId: id };
});
export const re_thread = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = String(req.data?.threadId ?? "").slice(0, 140);
  const s = await R.thread(id).get();
  const t = s.data();
  if (!t || (t.buyerUid !== uid && t.sellerUid !== uid)) throw new HttpsError("not-found", "Conversation not found.");
  const as = t.buyerUid === uid ? "BUYER" : "SELLER";
  const msgs = await s.ref.collection("messages").orderBy("atMs", "asc").limit(300).get();
  await s.ref.update(as === "BUYER" ? { unreadBuyer: 0 } : { unreadSeller: 0 }).catch(() => undefined);
  return { thread: { id, ...withCover(t) }, as, messages: msgs.docs.map((m) => ({ id: m.id, ...m.data() })) };
});
export const re_threads = onCall(async (req) => {
  const { uid } = requireUser(req);
  const as = req.data?.as === "SELLER" ? "sellerUid" : "buyerUid";
  const q = await R.threads().where(as, "==", uid).orderBy("updatedAtMs", "desc").limit(100).get();
  return { threads: q.docs.map((d) => ({ id: d.id, ...withCover(d.data()) })) };
});

void createHash; void belowAsking; void km; void money;
