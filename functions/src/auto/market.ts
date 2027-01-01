/**
 * Automotive module — Phase 1 (foundation) and Phase 4 (marketplace intelligence) callables:
 * Car Dealer seller type and onboarding, free vehicle listings with up to five original photos, AI advert (Gemini text +
 * Cloudinary light/colour enhancement, honesty-checked, dealer-approved), search with natural language, detail page,
 * favourites and price-drop alerts, comparison, enquiries and price negotiation, vehicle requests and inspection requests.
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { GEMINI_API_KEY, SMS_SECRETS, db } from "../config";
import { CLOUDINARY_URL, cloudinaryCreds, cloudinaryUpload } from "../studio/providers";
import { layerText } from "../adgen";
import { carFacts, trustedText } from "../describe";
import { fit, imageMime, imagePart, keepTrue, untrue } from "../truth";
import { notify, requireUser } from "../util";
import {
  BODY_TYPES, CONDITIONS, CUSTOMS, DRIVETRAINS, FITNESS, FUELS, INSURANCE, MAKES, MAX_PHOTOS, PHOTO_SLOTS, REG_STATUSES, SERVICE_KINDS, SERVICE_LABEL, STEERING, TRANSMISSIONS,
  cleanSpecs, countryCfg, discountOf, fraudSignals, honestyProblems, matches, offerProblems, parseQuery, priceIntel, pricingProblems, serviceProblems, suggestCounter,
  templateAd, titleOf, type Comparable, type Filters, type SearchDoc, type Service, type Source,
  saleSplit, type SaleTerms,
} from "./core";
import { legacySaleTerms, sellerFees } from "./commission";
import { A, autoConfig, card, countryOn, currencyFor, dealerBadge, dealerPublic, facts, idOf, isListed, maskVin, mediaView, money, publicUrl, shortName, text } from "./store";

const ownsUpload = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`listing-uploads/${uid}/`);
const ownsKyc = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`kyc/${uid}/`);
const now = () => Date.now();

async function userOf(uid: string) { return (await db.doc(`users/${uid}`).get()).data() ?? {}; }

/* ================================================================== dealer profile */

const DEALER_FIELDS = ["businessName", "repName", "contactName", "phone", "whatsapp", "email", "province", "town", "address", "registrationNumber", "description", "hours"] as const;

/** My dealer profile (creates nothing). */
export const auto_dealerGet = onCall(async (req) => {
  const { uid } = requireUser(req);
  const [d, u, cfg] = await Promise.all([A.dealer(uid).get(), userOf(uid), autoConfig()]);
  const x = d.data();
  const cc = String(x?.countryCode ?? u.countryCode ?? "ZM");
  return { dealer: x ? { ...x, logoUrl: publicUrl(x.logoPath), coverUrl: publicUrl(x.coverPath), badge: dealerBadge(x) } : null, countryCode: cc,
    countryOpen: countryCfg(cfg, cc).enabled, requirements: cfg.verification, fees: await currencyFor(cc).then((cur) => sellerFees(cc, cur, countryCfg(cfg, cc))).catch(() => null),
    sellerType: u.sellerType ?? (u.role === "SELLER" ? "GENERAL" : null), role: u.role ?? null };
});

/**
 * Save the dealer profile (autosaved as the seller types). Choosing Car Dealer or Private car seller sets the seller
 * type on the same account: same login, PIN and Selo Ledger. Existing seller types keep working.
 */
export const auto_dealerSave = onCall(async (req) => {
  const { uid, role } = requireUser(req);
  if (role !== "SELLER") throw new HttpsError("permission-denied", "Switch to a seller account to sell cars.");
  const d = req.data ?? {};
  const u = await userOf(uid);
  const kind = d.kind === "PRIVATE" ? "PRIVATE" : "DEALERSHIP";
  const ref = A.dealer(uid);
  const cur = (await ref.get()).data();
  if (cur?.status === "SUSPENDED") throw new HttpsError("permission-denied", "Your car seller profile is suspended. Contact support.");
  const upd: Record<string, unknown> = { kind, uid, countryCode: cur?.countryCode ?? String(u.countryCode ?? "ZM"), updatedAtMs: now() };
  for (const k of DEALER_FIELDS) if (d[k] !== undefined) upd[k] = text(d[k], k === "description" ? 800 : k === "hours" ? 200 : 120);
  if (d.showPhone !== undefined) upd.showPhone = d.showPhone !== false;
  if (d.gps && Number.isFinite(d.gps.lat) && Number.isFinite(d.gps.lng)) upd.gps = { lat: Number(d.gps.lat), lng: Number(d.gps.lng) };
  // Logo and cover: uploaded privately, copied to the public dealer folder.
  const bucket = getStorage().bucket();
  for (const [field, name] of [["logoPath", "logo"], ["coverPath", "cover"]] as const) {
    const src = d[field];
    if (typeof src === "string" && src) {
      if (!ownsUpload(uid, src)) throw new HttpsError("permission-denied", "Invalid photo.");
      const dest = `listing-media/dealers/${uid}/${name}-${now()}.jpg`;
      await bucket.file(src.replace(/^\//, "")).copy(bucket.file(dest)).catch(() => { throw new HttpsError("failed-precondition", "That photo is still uploading. Try again."); });
      upd[field] = dest;
    }
  }
  // Verification documents stay in the private KYC area (compliance only).
  if (d.docs && typeof d.docs === "object") {
    const docs: Record<string, string> = { ...(cur?.docs ?? {}) };
    for (const [k, p] of Object.entries(d.docs as Record<string, unknown>)) {
      if (!/^[a-z_]{3,40}$/.test(k)) continue;
      if (p === null) { delete docs[k]; continue; }
      if (typeof p !== "string" || !ownsKyc(uid, p)) throw new HttpsError("invalid-argument", "Documents must be uploaded from your own account.");
      docs[k] = p.replace(/^\//, "");
    }
    upd.docs = docs;
  }
  if (!cur) Object.assign(upd, { status: "UNVERIFIED", createdAtMs: now(), rating: { sum: 0, count: 0 }, history: [{ status: "UNVERIFIED", atMs: now(), by: uid }] });
  else if (cur.status === "REJECTED" && d.reapply === true) Object.assign(upd, { status: "UNVERIFIED", history: FieldValue.arrayUnion({ status: "UNVERIFIED", atMs: now(), by: uid, note: "reapplied" }) });
  await ref.set(upd, { merge: true });
  await db.doc(`users/${uid}`).set({ sellerType: kind === "PRIVATE" ? "PRIVATE_CAR" : "CAR_DEALER", carSeller: true }, { merge: true });
  return { ok: true };
});

/** Submit for verification: every required document for the seller's kind must be attached. */
export const auto_dealerSubmit = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const [s, cfg] = await Promise.all([A.dealer(uid).get(), autoConfig()]);
  const d = s.data();
  if (!d) throw new HttpsError("failed-precondition", "Fill in your seller profile first.");
  if (!["UNVERIFIED", "REJECTED"].includes(d.status)) throw new HttpsError("failed-precondition", d.status === "PENDING" ? "Already submitted. We'll review it within 24–48 hours." : "Your profile can't be resubmitted now.");
  const need = cfg.verification[d.kind as "DEALERSHIP" | "PRIVATE"] ?? [];
  const missing = need.filter((k) => !d.docs?.[k]);
  const fieldsMissing = [d.kind === "DEALERSHIP" && !d.businessName && "dealership name", !d.repName && !d.contactName && "authorised representative", !d.phone && "mobile number",
    !d.town && "town", d.kind === "DEALERSHIP" && !d.address && "yard address", d.kind === "DEALERSHIP" && d.countryCode === "ZM" && !d.registrationNumber && "PACRA registration number"].filter(Boolean);
  if (missing.length || fieldsMissing.length) throw new HttpsError("failed-precondition", `Still needed: ${[...fieldsMissing, ...missing.map((m) => m.replace(/_/g, " "))].join(", ")}.`);
  await A.dealer(uid).update({ status: "PENDING", submittedAtMs: now(), history: FieldValue.arrayUnion({ status: "PENDING", atMs: now(), by: uid }) });
  return { ok: true, status: "PENDING" };
});

/** Public dealer page: profile, rating, stock. */
export const auto_dealerPublic = onCall(async (req) => {
  const uid = idOf(req.data?.uid, "seller");
  const [d, stock, revs, cfg] = await Promise.all([A.dealer(uid).get(), A.vehicles().where("dealerUid", "==", uid).where("status", "in", ["AVAILABLE", "RESERVED"]).limit(60).get(),
    A.reviews().where("dealerUid", "==", uid).orderBy("atMs", "desc").limit(20).get(), autoConfig()]);
  if (!d.exists) throw new HttpsError("not-found", "Seller not found.");
  return { dealer: dealerPublic(uid, d.data()), stock: stock.docs.map((x) => card(x.id, x.data(), cfg)),
    reviews: revs.docs.map((r) => ({ ...r.data(), buyerUid: undefined })) };
});

/* ================================================================== vehicles */

async function dealerFor(uid: string) {
  const d = (await A.dealer(uid).get()).data();
  if (!d) throw new HttpsError("failed-precondition", "Set up your car seller profile first (Seller profile → Car Dealer).");
  if (d.status === "SUSPENDED" || d.status === "REJECTED") throw new HttpsError("permission-denied", d.status === "SUSPENDED" ? "Your car seller profile is suspended." : "Your verification was rejected. Update your documents and reapply.");
  return d;
}

/**
 * Create or update a vehicle (free). Photos: at most five originals, each with a slot. Pricing is checked so the
 * discount shown can't mislead. The private minimum, VIN and plate are kept apart from the public listing.
 */
export const auto_vehicleSave = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const d = req.data ?? {};
  const dealer = await dealerFor(uid);
  const cc = String(dealer.countryCode ?? "ZM");
  const { cfg, country } = await countryOn(cc);
  const currency = await currencyFor(cc);
  const id = d.id ? idOf(d.id, "vehicle") : A.vehicles().doc().id;
  const ref = A.vehicle(id);
  const cur = (await ref.get()).data();
  if (cur && cur.dealerUid !== uid) throw new HttpsError("permission-denied", "That isn't your listing.");
  if (cur && ["PAID", "AWAITING_DELIVERY", "SOLD"].includes(cur.status) && (d.specs || d.priceMinor !== undefined))
    throw new HttpsError("failed-precondition", "This car has a paid order; its details and price can't change.");

  const upd: Record<string, any> = { dealerUid: uid, dealerName: dealer.businessName ?? dealer.contactName ?? "Seller", dealerKind: dealer.kind, dealerVerified: dealer.status === "VERIFIED",
    countryCode: cc, currency, updatedAtMs: now() };
  const problems: string[] = [];
  if (d.specs) { const c = cleanSpecs(d.specs); upd.specs = c.specs; problems.push(...c.problems); upd.title = titleOf(c.specs); }
  if (d.province !== undefined) upd.province = text(d.province, 60);
  if (d.town !== undefined) upd.town = text(d.town, 60);
  if (d.sources && typeof d.sources === "object") {
    const ok: Source[] = ["DOCUMENT", "SELLER", "NOT_PROVIDED"];
    upd.sources = Object.fromEntries(Object.entries(d.sources as Record<string, string>).filter(([k, v]) => /^[a-zA-Z]{3,30}$/.test(k) && ok.includes(v as Source)));
  }
  const priv: Record<string, unknown> = {};
  if (d.priceMinor !== undefined || d.originalMinor !== undefined || d.negotiable !== undefined || d.minPriceMinor !== undefined) {
    const price = Math.round(Number(d.priceMinor ?? cur?.priceMinor));
    const original = d.originalMinor === null ? null : d.originalMinor !== undefined ? Math.round(Number(d.originalMinor)) : cur?.originalMinor ?? null;
    // Offers only when the seller switches negotiation on (new cars start at a fixed price).
    const negotiable = d.negotiable !== undefined ? d.negotiable === true : cur?.negotiable === true;
    const min = d.minPriceMinor === null ? null : d.minPriceMinor !== undefined ? Math.round(Number(d.minPriceMinor)) : undefined;
    problems.push(...pricingProblems({ priceMinor: price, originalMinor: original, minPriceMinor: min ?? null, negotiable }, country.maxDiscountPct));
    // The highest price this car was ever listed at backs a "was" price; a fresh "was" price is shown but flagged.
    const maxListed = Math.max(Number(cur?.maxListedMinor ?? 0), cur?.status && cur.status !== "DRAFT" ? Number(cur.priceMinor ?? 0) : 0);
    Object.assign(upd, { priceMinor: price, originalMinor: original && original > price ? original : null, negotiable, discountBacked: !!original && original <= maxListed,
      maxListedMinor: Math.max(maxListed, cur?.status && cur.status !== "DRAFT" ? price : 0) });
    if (min !== undefined) priv.minPriceMinor = min;
    if (cur && cur.status !== "DRAFT" && price !== cur.priceMinor) upd.priceHistory = FieldValue.arrayUnion({ priceMinor: price, atMs: now() });
  }
  if (d.vin !== undefined) priv.vin = text(d.vin, 25).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (d.plate !== undefined) priv.plate = text(d.plate, 15).toUpperCase();
  if (Array.isArray(d.photos)) {
    const photos = (d.photos as { path: string; slot: string }[]).slice(0, MAX_PHOTOS + 1);
    if (photos.length > MAX_PHOTOS) throw new HttpsError("invalid-argument", `Up to ${MAX_PHOTOS} photos per car.`);
    const slots = new Set<string>();
    const bucket = getStorage().bucket();
    const originals: { path: string; slot: string; md5: string | null }[] = [];
    const existing = new Map<string, any>((cur?.media?.originals ?? []).map((m: any) => [m.path, m]));
    for (const p of photos) {
      if (!(PHOTO_SLOTS as readonly string[]).includes(p.slot)) throw new HttpsError("invalid-argument", "Choose what each photo shows.");
      if (slots.has(p.slot)) throw new HttpsError("invalid-argument", "Each photo needs a different position.");
      slots.add(p.slot);
      if (existing.has(p.path)) { originals.push(existing.get(p.path)); continue; }
      if (!ownsUpload(uid, String(p.path))) throw new HttpsError("permission-denied", "Invalid photo.");
      if (cur?.status && cur.status !== "DRAFT" && cur.ad?.status === "APPROVED" && !d.replaceAfterPublish)
        throw new HttpsError("failed-precondition", "Pause the listing to replace photos, then approve a new advert.");
      const dest = `listing-media/vehicles/${id}/original-${p.slot}-${now()}.jpg`;
      try { await bucket.file(String(p.path).replace(/^\//, "")).copy(bucket.file(dest)); }
      catch { throw new HttpsError("failed-precondition", "A photo is still uploading. Try again in a moment."); }
      const [meta] = await bucket.file(dest).getMetadata().catch(() => [{} as any]);
      originals.push({ path: dest, slot: p.slot, md5: (meta as any)?.md5Hash ?? null });
    }
    upd["media.originals"] = originals;
    upd.photoHashes = originals.map((o) => o.md5).filter(Boolean);
    if (cur?.ad?.status === "APPROVED") upd["ad.status"] = "STALE"; // new photos → advert must be regenerated and approved again
  }
  if (d.videoPath !== undefined) {
    if (d.videoPath === null) upd["media.videoPath"] = null;
    else {
      if (!ownsUpload(uid, String(d.videoPath))) throw new HttpsError("permission-denied", "Invalid video.");
      const dest = `listing-media/vehicles/${id}/walkaround-${now()}.mp4`;
      await getStorage().bucket().file(String(d.videoPath).replace(/^\//, "")).copy(getStorage().bucket().file(dest)).catch(() => { throw new HttpsError("failed-precondition", "The video is still uploading."); });
      upd["media.videoPath"] = dest;
    }
  }
  if (Array.isArray(d.services)) {
    const out: Service[] = [];
    for (const s of (d.services as Partial<Service>[]).slice(0, 20)) {
      const svc: Service = { id: /^[a-z0-9_]{2,30}$/.test(String(s.id)) ? String(s.id) : `svc_${out.length + 1}_${Math.random().toString(36).slice(2, 6)}`, kind: s.kind as any,
        name: text(s.name ?? (s.kind ? SERVICE_LABEL[s.kind as keyof typeof SERVICE_LABEL] : ""), 60), description: text(s.description, 200), priceMinor: Math.round(Number(s.priceMinor)),
        provider: text(s.provider, 60), payee: s.payee === "THIRD_PARTY" ? "THIRD_PARTY" : "DEALER", mandatory: s.mandatory === true && s.kind !== "delivery", // transport is always the buyer's choice
        days: Math.round(Number(s.days ?? 0)), active: s.active !== false };
      const sp = serviceProblems(svc);
      if (sp.length) throw new HttpsError("invalid-argument", `${svc.name || "Service"}: ${sp[0]}`);
      out.push(svc);
    }
    upd.services = out;
  }
  if (problems.length && (d.publish || d.strict)) throw new HttpsError("invalid-argument", problems.join(" "));
  if (!cur) Object.assign(upd, { status: "DRAFT", createdAtMs: now(), views: 0, saves: 0, ad: { status: "NONE" }, media: { originals: upd["media.originals"] ?? [], enhanced: [], videoPath: null } });
  if (!cur) { delete upd["media.originals"]; delete upd["media.videoPath"]; }
  const batch = db.batch();
  batch.set(ref, upd, { merge: true });
  if (Object.keys(priv).length) batch.set(A.vehiclePrivate(id), { ...priv, dealerUid: uid }, { merge: true });
  await batch.commit();
  if (cur && isListed(cur.status) && upd.priceMinor && upd.priceMinor < cur.priceMinor) await priceDropAlert(id, cur, upd.priceMinor);
  if (upd.specs || upd.priceMinor) await refreshIntel(id).catch(() => undefined);
  void cfg;
  return { id, problems };
});

/* ------------------------------------------------------------------ AI advert */

const AD_PROMPT = (specs: unknown, place: string, verified: boolean) => `You write honest vehicle adverts for SeloNaChipa, a Zambian marketplace.
The photos are the seller's ORIGINAL photos of one vehicle. The specification below was entered by the seller and is the only source of facts.
SPECIFICATION (JSON): ${JSON.stringify(specs)}
Location: ${place}. ${verified ? "The seller is a verified dealer." : "The seller is not (yet) verified — do not say verified."}
Rules — you must follow all of them:
- Use only facts from the specification. Never invent features, accessories, history, service records, warranty, mileage, condition or ownership details.
- Never say the car is accident-free, inspected, certified, guaranteed, mint or like new unless the specification says exactly that.
- Never hide or soften disclosed defects; mention them plainly if present.
- Plain English for Zambian buyers. No ALL CAPS, max 2 emojis in social posts, none in the description.
Also check the photos: does the vehicle in the photos look like the make and model in the specification, and is the body colour the same?
Return JSON only:
{"headline": "max 60 characters, e.g. '2017 Toyota Fortuner 2.8 GD-6 4x4'", "description": "60-110 words, factual",
 "keywords": ["5-8 search keywords"], "whatsapp": "max 180 characters", "facebook": "max 500 characters", "story": "max 90 characters",
 "photoCheck": {"makeModelMatch": true|false, "colourMatch": true|false, "note": "short reason if false"}}`;

async function cloudinaryEnhanced(id: string, originals: { path: string; slot: string }[], headline: string, priceText: string, offer: string | null) {
  const creds = cloudinaryCreds();
  if (!creds) return { enhanced: [], creatives: null, note: "Image enhancement isn't set up yet: buyers will see your original photos." };
  const bucket = getStorage().bucket();
  const enhanced: { slot: string; url: string; publicId: string }[] = [];
  for (const o of originals) {
    const [buf] = await bucket.file(o.path).download();
    const publicId = `selo/vehicles/${id}/${o.slot}`;
    await cloudinaryUpload(`data:${imageMime(buf)};base64,${buf.toString("base64")}`, { publicId, resourceType: "image", overwrite: true });
    // Light and colour only (no generative fill, no object removal): exposure, colour balance, sharpness.
    enhanced.push({ slot: o.slot, publicId, url: `https://res.cloudinary.com/${creds.cloud}/image/upload/e_improve:outdoor:60/e_auto_color/e_sharpen:60/q_auto,f_jpg,w_1600/${publicId}` });
  }
  const cover = enhanced[0];
  const layout = (w: number, h: number) => cover ? `https://res.cloudinary.com/${creds.cloud}/image/upload/e_improve:outdoor:60/e_auto_color/w_${w},h_${h},c_pad,b_rgb:15151F,q_auto,f_jpg/` +
    `l_text:Arial_${Math.round(w / 20)}_bold:${layerText(headline)},co_rgb:FFFFFF,w_${w - 80},c_fit/fl_layer_apply,g_south_west,x_40,y_${Math.round(h * 0.09) + Math.round((w / 17) * 1.7)}/` +
    `l_text:Arial_${Math.round(w / 17)}_bold:${layerText(priceText)},co_rgb:FFFFFF,b_rgb:C8102E/fl_layer_apply,g_south_east,x_40,y_${Math.round(h * 0.09)}/` +
    (offer ? `l_text:Arial_${Math.round(w / 26)}_bold:${layerText(offer)},co_rgb:FFFFFF,b_rgb:C8102E/fl_layer_apply,g_north_east,x_30,y_30/` : "") +
    `l_text:Arial_${Math.round(w / 34)}_bold:${layerText("AI-ENHANCED")},co_rgb:FFFFFF,b_rgb:7C3AED/fl_layer_apply,g_north_west,x_30,y_30/${cover.publicId}` : null;
  return { enhanced, creatives: cover ? { square: layout(1080, 1080), story: layout(1080, 1920), whatsappStatus: layout(1080, 1920) } : null, note: null };
}

/**
 * Generate the advert: text from Gemini (checked against the specification), enhanced images from Cloudinary (light and
 * colour only). Nothing goes live until the dealer approves. If AI isn't available, a factual template is offered and
 * the listing can still go live with the original photos.
 */
export const auto_generateAd = onCall({ secrets: [...SMS_SECRETS, GEMINI_API_KEY, CLOUDINARY_URL], timeoutSeconds: 180, memory: "1GiB" }, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.vehicleId, "vehicle");
  const v = (await A.vehicle(id).get()).data();
  if (!v || v.dealerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
  if (!v.specs?.make) throw new HttpsError("failed-precondition", "Enter the specifications first.");
  const originals = (v.media?.originals ?? []) as { path: string; slot: string }[];
  if (!originals.length) throw new HttpsError("failed-precondition", "Add at least one photo first.");
  const { adQuota } = await import("../adgen");
  if (!(await adQuota(`auto_${uid}`, 30))) throw new HttpsError("resource-exhausted", "You've made a lot of adverts today. Try again tomorrow, or publish with your original photos.");
  const place = [v.town, v.countryCode === "ZM" ? "Zambia" : v.countryCode].filter(Boolean).join(", ");
  const tpl = templateAd(v.specs, v.town ?? place, v.dealerVerified === true);
  const cfg = await autoConfig();
  const disc = discountOf(v.originalMinor, v.priceMinor, countryCfg(cfg, v.countryCode).maxDiscountPct);

  const facts = carFacts(v.specs, { place, priceMinor: v.priceMinor, originalMinor: disc.show ? v.originalMinor : null });
  const wrong = (t: string) => [...new Set([...untrue(t, facts), ...honestyProblems(t, v.specs, v.priceMinor, disc.show ? v.originalMinor : null)])];
  let ai: any = null, aiNote: string | null = null;
  try {
    const bucket = getStorage().bucket();
    const bufs = await Promise.all(originals.map((o) => bucket.file(o.path).download().then(([b]) => b)));
    ai = (await (await import("../aiwriter")).writeChecked({ feature: "car_ad", parts: bufs.map(imagePart), budgetMs: 60_000, prompt: AD_PROMPT(v.specs, place, v.dealerVerified === true),
      check: (j) => [...["headline", "description", "whatsapp", "facebook", "story"].filter((k) => !String(j?.[k] ?? "").trim()).map((k) => `"${k}" is empty.`), ...wrong([j?.headline, j?.description, j?.whatsapp, j?.facebook, j?.story].join("\n"))] })).answer;
  } catch (e) { aiNote = "The AI writer isn't available right now, so we've written a factual advert from your specifications."; logger.warn("auto ad text", String((e as Error)?.message ?? e).slice(0, 200)); }

  // One wrong sentence is left out rather than losing the whole advert; too little left means the factual version.
  const plainSocial = { whatsapp: fit(`${tpl.headline} · ${money(v.priceMinor, v.currency)} · ${v.town ?? ""}. Pay safely with Selo Escrow on SeloNaChipa.`, 180), facebook: tpl.description, story: tpl.headline };
  const said = (t: unknown, max: number, plain: string, min = 12) => { const k = fit(keepTrue(typeof t === "string" ? t.trim() : "", facts), max, true); return k.length >= min && !wrong(k).length ? k : plain; };
  const headline = said(ai?.headline, 60, tpl.headline);
  const description = trustedText(ai?.description, facts, tpl.description, 900).text;
  const social = { whatsapp: said(ai?.whatsapp, 180, plainSocial.whatsapp), facebook: said(ai?.facebook, 500, plainSocial.facebook), story: said(ai?.story, 90, plainSocial.story) };
  const textProblems = honestyProblems([headline, description, social.whatsapp, social.facebook, social.story].join("\n"), v.specs, v.priceMinor, disc.show ? v.originalMinor : null);
  // If the AI's text breaks a rule, fall back to the factual template rather than publish a claim we can't back.
  const useTpl = textProblems.length > 0 || description === tpl.description;
  const finalDesc = useTpl ? tpl.description : description;
  const finalSocial = useTpl ? plainSocial : social;
  const photoCheck = ai?.photoCheck && typeof ai.photoCheck === "object" ? { makeModelMatch: ai.photoCheck.makeModelMatch !== false, colourMatch: ai.photoCheck.colourMatch !== false, note: text(ai.photoCheck.note, 200) } : null;
  let img: Awaited<ReturnType<typeof cloudinaryEnhanced>> = { enhanced: [], creatives: null, note: null };
  try { img = await cloudinaryEnhanced(id, originals, headline, money(v.priceMinor, v.currency), disc.show ? `${disc.pct}% OFF` : null); }
  catch (e) { img = { enhanced: [], creatives: null, note: "Image enhancement failed this time: buyers will see your original photos." }; logger.warn("auto ad images", String((e as Error)?.message ?? e).slice(0, 200)); }
  const checks = [
    { key: "photos", ok: photoCheck ? photoCheck.makeModelMatch && photoCheck.colourMatch : null, label: photoCheck ? (photoCheck.makeModelMatch && photoCheck.colourMatch ? "Make, model and colour match your photos" : `Photos may not match the specification: ${photoCheck.note || "check make, model and colour"}`) : "Photo check not available (AI offline)" },
    { key: "enhancement", ok: true, label: img.enhanced.length ? "No dents or defects removed, only light and colour" : "Original photos only, no changes" },
    { key: "claims", ok: true, label: useTpl ? "AI text didn't match your specification, so a factual version is used" : "Every claim matches the specifications you entered" },
  ];
  const ad = { status: "DRAFT", headline: useTpl ? tpl.headline : headline, description: finalDesc, keywords: (Array.isArray(ai?.keywords) && !useTpl ? ai.keywords : tpl.keywords).slice(0, 8).map((k: unknown) => text(k, 30)).filter(Boolean),
    social: finalSocial, checks, source: ai && !useTpl ? "AI" : "TEMPLATE", generatedAtMs: now(), creatives: img.creatives, notes: [aiNote, img.note].filter(Boolean), rejectedClaims: textProblems };
  await A.vehicle(id).update({ ad, "media.enhanced": img.enhanced.map(({ slot, url }) => ({ slot, url })), adGenerations: FieldValue.increment(1),
    ...(photoCheck && !(photoCheck.makeModelMatch && photoCheck.colourMatch) ? { flags: FieldValue.arrayUnion({ type: "photo_spec_mismatch", level: "medium", detail: photoCheck.note || "AI photo check failed", atMs: now() }) } : {}) });
  return { ad, enhanced: img.enhanced.map(({ slot, url }) => ({ slot, url })), originals: originals.map((o) => ({ slot: o.slot, url: publicUrl(o.path) })) };
});

/** Dealer edits the advert text; every edit is checked against the specification again. */
export const auto_adSave = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.vehicleId, "vehicle");
  const v = (await A.vehicle(id).get()).data();
  if (!v || v.dealerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
  const headline = text(req.data?.headline ?? v.ad?.headline, 60), description = text(req.data?.description ?? v.ad?.description, 900);
  const keywords = Array.isArray(req.data?.keywords) ? (req.data.keywords as unknown[]).slice(0, 8).map((k) => text(k, 30)).filter(Boolean) : v.ad?.keywords ?? [];
  const cfg = await autoConfig();
  const disc = discountOf(v.originalMinor, v.priceMinor, countryCfg(cfg, v.countryCode).maxDiscountPct);
  const p = honestyProblems(`${headline}\n${description}`, v.specs, v.priceMinor, disc.show ? v.originalMinor : null);
  if (p.length) throw new HttpsError("invalid-argument", p.join(" "));
  if (headline.length < 5 || description.length < 30) throw new HttpsError("invalid-argument", "Write a headline and a description of at least a couple of sentences.");
  await A.vehicle(id).update({ "ad.headline": headline, "ad.description": description, "ad.keywords": keywords, "ad.status": v.ad?.status === "APPROVED" ? "APPROVED" : "DRAFT", "ad.editedAtMs": now() });
  return { ok: true };
});

/**
 * Approve & publish. With an approved advert, buyers see the enhanced images next to the originals; without one
 * (AI unavailable or skipped), the listing goes live with the original photos and the factual description.
 * Listings go live only for verified sellers; before that they wait and go live automatically on verification.
 */
export const auto_publish = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.vehicleId, "vehicle");
  const dealer = await dealerFor(uid);
  const cfg = await autoConfig();
  const v = (await A.vehicle(id).get()).data();
  if (!v || v.dealerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
  if (!["DRAFT", "PAUSED"].includes(v.status)) throw new HttpsError("failed-precondition", "This listing is already live or can't be published now.");
  if (!countryCfg(cfg, v.countryCode).enabled) throw new HttpsError("failed-precondition", "Car sales aren't open in this country yet.");
  const c = cleanSpecs(v.specs ?? {});
  if (c.problems.length) throw new HttpsError("failed-precondition", c.problems.join(" "));
  if (!(v.media?.originals ?? []).length) throw new HttpsError("failed-precondition", "Add at least one photo.");
  if (!(v.priceMinor > 0)) throw new HttpsError("failed-precondition", "Enter the selling price.");
  const withAd = req.data?.withAd !== false && v.ad && ["DRAFT", "APPROVED"].includes(v.ad.status);
  if (withAd && (v.ad.rejectedClaims ?? []).length && v.ad.source === "AI") throw new HttpsError("failed-precondition", "Fix the advert text first.");
  const tpl = templateAd(v.specs, v.town ?? "", v.dealerVerified === true);
  const adUpd = withAd ? { "ad.status": "APPROVED", "ad.approvedAtMs": now(), "ad.approvedBy": uid }
    : { ad: { status: "NONE_ORIGINALS", headline: tpl.headline, description: tpl.description, keywords: tpl.keywords, source: "TEMPLATE" }, "media.enhanced": [] };
  const live = dealer.status === "VERIFIED";
  await A.vehicle(id).update({ ...adUpd, status: live ? "AVAILABLE" : "DRAFT", publishRequested: !live, ...(live ? { publishedAtMs: v.publishedAtMs ?? now(), maxListedMinor: Math.max(Number(v.maxListedMinor ?? 0), v.priceMinor) } : {}),
    searchKeywords: (withAd ? v.ad.keywords ?? [] : tpl.keywords).map((k: string) => k.toLowerCase()) });
  if (live) { await afterPublish(id).catch((e) => logger.warn("afterPublish", String(e))); }
  return { status: live ? "AVAILABLE" : "WAITING_VERIFICATION", message: live ? "Your car is live." : "Saved. It goes live as soon as we verify your profile (usually 24–48 hours)." };
});

/** Fraud checks, price intelligence and buyers' vehicle requests after a listing goes live. */
export async function afterPublish(id: string) {
  await refreshIntel(id);
  const v = (await A.vehicle(id).get()).data()!;
  const dups = new Set<string>();
  for (const h of (v.photoHashes ?? []).slice(0, 5)) {
    const q = await A.vehicles().where("photoHashes", "array-contains", h).limit(10).get();
    q.docs.filter((x) => x.id !== id && x.get("dealerUid") !== v.dealerUid).forEach((x) => dups.add(x.get("dealerUid")));
  }
  const dealer = (await A.dealer(v.dealerUid).get()).data();
  const flags = fraudSignals({ priceMinor: v.priceMinor, originalMinor: v.originalMinor, discountBacked: v.discountBacked, mileageKm: v.specs.mileageKm, year: v.specs.year, photoHashes: v.photoHashes ?? [] },
    { duplicatePhotoOwners: [...dups], intel: { label: v.priceIntel?.label ?? "INSUFFICIENT_DATA", medianMinor: v.priceIntel?.medianMinor ?? null }, dealerNew: !dealer?.verifiedAtMs || now() - dealer.verifiedAtMs < 30 * 86_400_000 });
  if (flags.length) await A.vehicle(id).update({ flags: FieldValue.arrayUnion(...flags.map((f) => ({ ...f, atMs: now() }))), flagged: true });
  // Buyers waiting for a car like this one.
  const reqs = await A.requests().where("countryCode", "==", v.countryCode).where("status", "==", "OPEN").limit(200).get();
  const doc = searchDoc(v);
  for (const r of reqs.docs) {
    if (r.get("expiresAtMs") < now() || !matches(doc, { ...(r.get("filters") ?? {}), countryCode: v.countryCode, q: undefined })) continue;
    await notify(r.get("buyerUid"), "A car matching your request", `${titleOf(v.specs)} · ${money(v.priceMinor, v.currency)} in ${v.town ?? ""}.`, "AUTO_REQUEST_MATCH", `selo://cars/${id}`).catch(() => undefined);
    await r.ref.update({ matches: FieldValue.arrayUnion(id) });
  }
}

/** Indicative price label from comparable live listings (never a valuation). */
export async function refreshIntel(id: string) {
  const v = (await A.vehicle(id).get()).data();
  if (!v?.specs?.make) return;
  const cfg = await autoConfig();
  const pool = await A.vehicles().where("countryCode", "==", v.countryCode).where("specs.make", "==", v.specs.make).where("specs.model", "==", v.specs.model).limit(200).get();
  const comps: Comparable[] = pool.docs.filter((x) => ["AVAILABLE", "RESERVED", "SOLD", "PAID", "AWAITING_DELIVERY"].includes(x.get("status")))
    .map((x) => ({ id: x.id, make: x.get("specs.make"), model: x.get("specs.model"), year: x.get("specs.year"), mileageKm: x.get("specs.mileageKm"), condition: x.get("specs.condition"), priceMinor: x.get("priceMinor") }));
  const r = priceIntel({ id, make: v.specs.make, model: v.specs.model, year: v.specs.year, mileageKm: v.specs.mileageKm, condition: v.specs.condition, priceMinor: v.priceMinor }, comps, cfg.priceIntelMinComparables);
  await A.vehicle(id).update({ priceIntel: { ...r, atMs: now() } });
}

async function priceDropAlert(id: string, before: any, newPrice: number) {
  const s = await A.saves().where("vehicleId", "==", id).limit(500).get();
  await Promise.all(s.docs.map((d) => notify(d.get("uid"), "Price drop on a car you saved", `${titleOf(before.specs)} is now ${money(newPrice, before.currency)} (was ${money(before.priceMinor, before.currency)}).`,
    "AUTO_PRICE_DROP", `selo://cars/${id}`).catch(() => undefined)));
}
export async function availableAgainAlert(id: string) {
  const v = (await A.vehicle(id).get()).data();
  if (!v) return;
  const s = await A.saves().where("vehicleId", "==", id).limit(500).get();
  await Promise.all(s.docs.map((d) => notify(d.get("uid"), "Available again", `${titleOf(v.specs)} is available again.`, "AUTO_AVAILABLE", `selo://cars/${id}`).catch(() => undefined)));
}

/** Pause, reactivate, mark sold elsewhere, archive. A car with an active purchase can't be changed or removed. */
/**
 * The dealer's promotional video ad from Selo AI Studio (made on the phone from the dealer's own photos and details).
 * Kept apart from the walkaround video so buyers always know which is the seller's own footage and which is an ad.
 */
export const auto_vehiclePromo = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.vehicleId, "vehicle");
  const ref = A.vehicle(id);
  const cur = (await ref.get()).data();
  if (!cur || cur.dealerUid !== uid) throw new HttpsError("permission-denied", "That isn't your listing.");
  if (req.data?.remove === true) { await ref.update({ "media.promo": null, updatedAtMs: now() }); return { ok: true, removed: true }; }
  const videoPath = String(req.data?.videoPath ?? ""), posterPath = String(req.data?.posterPath ?? "");
  if (!ownsUpload(uid, videoPath) || !ownsUpload(uid, posterPath)) throw new HttpsError("invalid-argument", "Upload the ad first.");
  const design = typeof req.data?.design === "string" ? req.data.design.slice(0, 20_000) : null;
  const bucket = getStorage().bucket();
  const stamp = now();
  const copy = async (src: string, dest: string) => {
    await bucket.file(src.replace(/^\//, "")).copy(bucket.file(dest)).catch(() => { throw new HttpsError("failed-precondition", "The ad is still uploading. Try again in a moment."); });
    return dest;
  };
  const [video, poster] = await Promise.all([copy(videoPath, `listing-media/vehicles/${id}/promo-${stamp}.mp4`), copy(posterPath, `listing-media/vehicles/${id}/promo-${stamp}.jpg`)]);
  await ref.update({ "media.promo": { videoPath: video, posterPath: poster, atMs: stamp }, adDesign: design, updatedAtMs: now() });
  return { ok: true, video: publicUrl(video), poster: publicUrl(poster) };
});

export const auto_vehicleStatus = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.vehicleId, "vehicle");
  const action = String(req.data?.action ?? "");
  const out = await db.runTransaction(async (tx) => {
    const s = await tx.get(A.vehicle(id));
    const v = s.data();
    if (!v || v.dealerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
    if (v.reservation?.orderId && ["RESERVED", "PAID", "AWAITING_DELIVERY"].includes(v.status)) throw new HttpsError("failed-precondition", "This car has an active purchase. Manage it from Orders.");
    const map: Record<string, [string[], string]> = { pause: [["AVAILABLE"], "PAUSED"], reactivate: [["PAUSED"], "AVAILABLE"], sold_elsewhere: [["AVAILABLE", "PAUSED", "DRAFT"], "SOLD"],
      archive: [["AVAILABLE", "PAUSED", "DRAFT", "SOLD"], "ARCHIVED"] };
    const m = map[action];
    if (!m) throw new HttpsError("invalid-argument", "Unknown action.");
    if (!m[0].includes(v.status)) throw new HttpsError("failed-precondition", `A ${v.status.toLowerCase().replace(/_/g, " ")} listing can't be changed that way.`);
    if (action === "reactivate") { const d = (await tx.get(A.dealer(uid))).data(); if (d?.status !== "VERIFIED") throw new HttpsError("failed-precondition", "Your profile needs to be verified first."); }
    tx.update(s.ref, { status: m[1], updatedAtMs: now(), statusHistory: FieldValue.arrayUnion({ status: m[1], atMs: now(), by: uid, action }), ...(action === "sold_elsewhere" ? { soldOffPlatform: true } : {}) });
    return m[1];
  });
  if (out === "AVAILABLE") await availableAgainAlert(id);
  return { status: out };
});

/** The dealer's own listings with private fields (minimum price, VIN). */
export const auto_myVehicles = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const [vs, cfg] = await Promise.all([A.vehicles().where("dealerUid", "==", uid).orderBy("updatedAtMs", "desc").limit(200).get(), autoConfig()]);
  const privs = await Promise.all(vs.docs.map((d) => A.vehiclePrivate(d.id).get()));
  return { vehicles: vs.docs.map((d, i) => ({ ...card(d.id, d.data(), cfg), adStatus: d.get("ad.status") ?? "NONE", publishRequested: d.get("publishRequested") === true,
    views: d.get("views") ?? 0, saves: d.get("saves") ?? 0, minPriceMinor: privs[i].get("minPriceMinor") ?? null, flags: (d.get("flags") ?? []).length, raw: { ...d.data(), id: d.id }, private: privs[i].data() ?? {} })) };
});

/* ================================================================== buyer discovery */

export function searchDoc(v: any): SearchDoc {
  return { countryCode: v.countryCode, province: v.province, town: v.town, make: v.specs?.make ?? "", model: v.specs?.model ?? "", year: v.specs?.year ?? 0, priceMinor: v.priceMinor,
    originalMinor: v.originalMinor, body: v.specs?.body ?? "", transmission: v.specs?.transmission ?? "", fuel: v.specs?.fuel ?? "", engineCc: v.specs?.engineCc ?? 0,
    mileageKm: v.specs?.mileageKm ?? 0, condition: v.specs?.condition ?? "", drivetrain: v.specs?.drivetrain ?? "", registration: v.specs?.registration ?? "",
    negotiable: v.negotiable === true, dealerVerified: v.dealerVerified === true, status: v.status, discountShown: !!v.originalMinor && v.originalMinor > v.priceMinor, keywords: v.searchKeywords ?? [] };
}

/** Towns and provinces from the country's activated geography (never a hard-coded list). */
export const auto_locations = onCall(async (req) => {
  const cc = /^[A-Z]{2}$/.test(String(req.data?.countryCode ?? "")) ? String(req.data.countryCode) : "ZM";
  const { geoData } = await import("../geozones/store");
  const g = await geoData();
  const provinces = g.provinces.filter((p) => p.countryCode === cc && p.isActive !== false);
  let list = provinces.map((p) => ({ id: p.id, name: p.name, towns: g.cities.filter((c) => c.provinceId === p.id && c.isActive).map((c) => c.name).sort() })).filter((p) => p.towns.length);
  if (!list.length) { const { serviceCities } = await import("../country/local"); const t = (await serviceCities(cc)).map((c) => c.name).sort(); if (t.length) list = [{ id: "all", name: "All provinces", towns: t }]; }
  return { countryCode: cc, provinces: list,
    vocab: { makes: MAKES, bodies: BODY_TYPES, fuels: FUELS, transmissions: TRANSMISSIONS, drivetrains: DRIVETRAINS, steering: STEERING, conditions: CONDITIONS,
      registration: REG_STATUSES, customs: CUSTOMS, fitness: FITNESS, insurance: INSURANCE, photoSlots: PHOTO_SLOTS, serviceKinds: SERVICE_KINDS.map((k) => ({ id: k, label: SERVICE_LABEL[k] })) } };
});

/** Search with filters and/or a natural-language query. */
export const auto_search = onCall(async (req) => {
  const d = req.data ?? {};
  const cc = /^[A-Z]{2}$/.test(String(d.countryCode ?? "")) ? String(d.countryCode) : "ZM";
  const cfg = await autoConfig();
  if (!countryCfg(cfg, cc).enabled) return { enabled: false, countryCode: cc, vehicles: [], total: 0, filters: {} };
  let towns: string[] = [];
  if (typeof d.text === "string" && d.text.trim()) { const { serviceCities } = await import("../country/local"); towns = (await serviceCities(cc)).map((c) => c.name); }
  const parsed: Filters = typeof d.text === "string" && d.text.trim() ? parseQuery(d.text.slice(0, 200), towns, cc === "ZM" ? "K" : "") : {};
  const f: Filters = { ...parsed, ...(d.filters ?? {}), countryCode: cc };
  const snap = await A.vehicles().where("countryCode", "==", cc).where("status", "in", ["AVAILABLE", "RESERVED"]).limit(800).get();
  const hits = snap.docs.filter((x) => matches(searchDoc(x.data()), f));
  const sort = String(d.sort ?? "best");
  const score = (v: any) => v.priceIntel?.medianMinor ? v.priceMinor / v.priceIntel.medianMinor : 1.05;
  hits.sort((a, b) => sort === "price_asc" ? a.get("priceMinor") - b.get("priceMinor") : sort === "price_desc" ? b.get("priceMinor") - a.get("priceMinor")
    : sort === "newest" ? (b.get("publishedAtMs") ?? 0) - (a.get("publishedAtMs") ?? 0) : sort === "mileage" ? a.get("specs.mileageKm") - b.get("specs.mileageKm")
    : (a.get("status") === "AVAILABLE" ? 0 : 1) - (b.get("status") === "AVAILABLE" ? 0 : 1) || score(a.data()) - score(b.data()) || (b.get("dealerVerified") ? 1 : 0) - (a.get("dealerVerified") ? 1 : 0));
  const page = Math.max(0, Math.round(Number(d.page ?? 0)));
  return { enabled: true, countryCode: cc, total: hits.length, filters: f, vehicles: hits.slice(page * 30, page * 30 + 30).map((x) => card(x.id, x.data(), cfg)) };
});

/** The vehicle detail page. Private fields (minimum price, plate, full VIN) never leave; the buyer's own thread and order are linked. */
export const auto_vehicle = onCall(async (req) => {
  const id = idOf(req.data?.id, "vehicle");
  const uid = req.auth?.uid ?? null;
  const [s, cfg] = await Promise.all([A.vehicle(id).get(), autoConfig()]);
  const v = s.data();
  if (!v) throw new HttpsError("not-found", "This car is no longer listed.");
  const owner = uid === v.dealerUid;
  if (!owner && (v.status === "DRAFT" || v.status === "SUSPENDED" || v.status === "ARCHIVED")) throw new HttpsError("not-found", "This car is no longer listed.");
  const [dealer, priv, saved, thread, order, similarQ, revs, insp] = await Promise.all([
    A.dealer(v.dealerUid).get(), A.vehiclePrivate(id).get(), uid ? A.save(uid, id).get() : null, uid ? A.thread(`${id}_${uid}`).get() : null,
    uid ? A.orders().where("vehicleId", "==", id).where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(1).get() : null,
    A.vehicles().where("countryCode", "==", v.countryCode).where("specs.body", "==", v.specs.body).where("status", "==", "AVAILABLE").limit(12).get(),
    A.reviews().where("dealerUid", "==", v.dealerUid).orderBy("atMs", "desc").limit(5).get(),
    uid ? A.inspections().where("vehicleId", "==", id).where("buyerUid", "==", uid).limit(3).get() : null,
  ]);
  const myOrder = order?.docs[0];
  if (uid && !owner) {
    s.ref.update({ views: FieldValue.increment(1) }).catch(() => undefined);
    db.doc(`users/${uid}/recentVehicles/${id}`).set({ vehicleId: id, atMs: now() }).catch(() => undefined);
  }
  const c = countryCfg(cfg, v.countryCode);
  const disc = discountOf(v.originalMinor, v.priceMinor, c.maxDiscountPct);
  return {
    id, title: titleOf(v.specs), status: v.status, specs: v.specs, facts: facts(v), currency: v.currency, countryCode: v.countryCode, province: v.province, town: v.town,
    priceMinor: v.priceMinor, originalMinor: disc.show ? v.originalMinor : null, discountPct: disc.show ? disc.pct : 0, discountNote: disc.show && !v.discountBacked ? "Original price stated by the seller" : null,
    negotiable: v.negotiable === true, priceText: money(v.priceMinor, v.currency), media: mediaView(v),
    ad: v.ad?.status === "APPROVED" || v.ad?.status === "NONE_ORIGINALS" ? { headline: v.ad.headline, description: v.ad.description, keywords: v.ad.keywords ?? [], aiWritten: v.ad.source === "AI" } : null,
    priceIntel: v.priceIntel ? { ...v.priceIntel, note: "Indicative estimate from similar listings on SeloNaChipa, not a valuation." } : null,
    dealer: dealerPublic(v.dealerUid, dealer.data()),
    services: (v.services ?? []).filter((x: Service) => x.active).map((x: Service) => ({ ...x, priceText: money(x.priceMinor, v.currency), kindLabel: SERVICE_LABEL[x.kind] })),
    vin: maskVin(priv.get("vin"), owner || !!myOrder), publishedAtMs: v.publishedAtMs ?? null, saved: saved?.exists === true, saves: v.saves ?? 0,
    myThreadId: thread?.exists ? thread.id : null, myOrder: myOrder ? { id: myOrder.id, status: myOrder.get("status") } : null,
    paymentsEnabled: c.paymentsEnabled, protection: "Your money stays in Selo Escrow until you inspect and accept the car.",
    similar: similarQ.docs.filter((x) => x.id !== id).slice(0, 6).map((x) => card(x.id, x.data(), cfg)),
    reviews: revs.docs.map((r) => ({ ...r.data(), buyerUid: undefined })),
    inspections: insp?.docs.map((x) => ({ id: x.id, ...x.data() })) ?? [],
    fees: owner ? await sellerFees(v.countryCode, v.currency, c) : undefined,
    owner, minPriceMinor: owner ? priv.get("minPriceMinor") ?? null : undefined,
  };
});

/** Save / unsave a car (price-drop and back-in-stock alerts go to savers). */
export const auto_save = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.vehicleId, "vehicle");
  const on = req.data?.on !== false;
  const ref = A.save(uid, id);
  const out = await db.runTransaction(async (tx) => {
    const [s, v] = await Promise.all([tx.get(ref), tx.get(A.vehicle(id))]);
    if (!v.exists) throw new HttpsError("not-found", "Car not found.");
    if (on && !s.exists) { tx.set(ref, { uid, vehicleId: id, atMs: now(), priceAtSave: v.get("priceMinor") }); tx.update(v.ref, { saves: FieldValue.increment(1) }); }
    if (!on && s.exists) { tx.delete(ref); tx.update(v.ref, { saves: FieldValue.increment(-1) }); }
    return on;
  });
  return { saved: out };
});

/** Buyer's garage: saved, recently viewed, enquiries, offers, orders, requests. */
export const auto_buyerHome = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cfg = await autoConfig();
  const [saves, recent, threads, orders, requests, disputes] = await Promise.all([
    A.saves().where("uid", "==", uid).orderBy("atMs", "desc").limit(50).get(), db.collection(`users/${uid}/recentVehicles`).orderBy("atMs", "desc").limit(20).get(),
    A.threads().where("buyerUid", "==", uid).orderBy("updatedAtMs", "desc").limit(50).get(), A.orders().where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(50).get(),
    A.requests().where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(20).get(), A.disputes().where("buyerUid", "==", uid).orderBy("createdAtMs", "desc").limit(20).get(),
  ]);
  const ids = [...new Set([...saves.docs.map((d) => d.get("vehicleId")), ...recent.docs.map((d) => d.id)])].slice(0, 60);
  const vs = ids.length ? await db.getAll(...ids.map((i) => A.vehicle(i))) : [];
  const byId = new Map(vs.filter((v) => v.exists).map((v) => [v.id, card(v.id, v.data(), cfg)]));
  return {
    saved: saves.docs.map((d) => ({ ...byId.get(d.get("vehicleId")), savedAtMs: d.get("atMs"), priceAtSave: d.get("priceAtSave") })).filter((x) => x.id),
    recent: recent.docs.map((d) => byId.get(d.id)).filter(Boolean),
    threads: threads.docs.map((t) => threadSummary(t.id, t.data(), "BUYER")),
    orders: orders.docs.map((o) => orderSummary(o.id, o.data())),
    requests: requests.docs.map((r) => ({ id: r.id, ...r.data() })), disputes: disputes.docs.map((x) => ({ id: x.id, ...x.data() })),
  };
});

export function orderSummary(id: string, o: any) {
  return { id, number: o.number, vehicleId: o.vehicleId, title: o.vehicleTitle, status: o.status, totalMinor: o.totalMinor, receivedMinor: o.receivedMinor ?? 0, currency: o.currency,
    totalText: money(o.totalMinor, o.currency), receivedText: money(o.receivedMinor ?? 0, o.currency), dealerName: o.dealerName, buyerName: o.buyerName, createdAtMs: o.createdAtMs,
    paymentsConfirmed: o.paymentsConfirmed ?? 0, plannedPayments: o.plannedPayments ?? null, reservationUntilMs: o.reservationUntilMs ?? null, disputeOpen: o.disputeOpen === true, hold: o.hold ?? null };
}

/** Side-by-side comparison of up to four cars, with the differences highlighted. */
export const auto_compare = onCall(async (req) => {
  const ids = ((req.data?.ids ?? []) as unknown[]).slice(0, 4).map((x) => idOf(x, "vehicle"));
  if (ids.length < 2) throw new HttpsError("invalid-argument", "Pick at least two cars to compare.");
  const cfg = await autoConfig();
  const snaps = await db.getAll(...ids.map((i) => A.vehicle(i)));
  const vs = snaps.filter((s) => s.exists && s.get("status") !== "DRAFT").map((s) => ({ id: s.id, v: s.data()! }));
  const rows: [string, (v: any) => string | number][] = [["Price", (v) => money(v.priceMinor, v.currency)], ["Year", (v) => v.specs.year], ["Mileage", (v) => `${Number(v.specs.mileageKm).toLocaleString("en-GB")} km`],
    ["Engine", (v) => v.specs.engineCc ? `${v.specs.engineCc} cc` : "—"], ["Fuel", (v) => v.specs.fuel], ["Gearbox", (v) => v.specs.transmission], ["Drive", (v) => v.specs.drivetrain],
    ["Body", (v) => v.specs.body], ["Condition", (v) => v.specs.condition], ["Registration", (v) => v.specs.registration], ["Location", (v) => v.town ?? "—"],
    ["Seller", (v) => `${v.dealerName}${v.dealerVerified ? " ✓" : ""}`], ["Price guide", (v) => ({ BELOW_MARKET: "Below market", FAIR: "Fair", ABOVE_MARKET: "Above market" } as any)[v.priceIntel?.label] ?? "Not enough data"]];
  const table = rows.map(([label, fn]) => { const values = vs.map(({ v }) => String(fn(v))); return { label, values, differs: new Set(values).size > 1 }; });
  const cheapest = vs.slice().sort((a, b) => a.v.priceMinor - b.v.priceMinor)[0];
  const lowestKm = vs.slice().sort((a, b) => a.v.specs.mileageKm - b.v.specs.mileageKm)[0];
  const newest = vs.slice().sort((a, b) => b.v.specs.year - a.v.specs.year)[0];
  return { cars: vs.map(({ id, v }) => card(id, v, cfg)), table,
    highlights: [cheapest && `${titleOf(cheapest.v.specs)} is the cheapest.`, lowestKm && `${titleOf(lowestKm.v.specs)} has the lowest mileage.`, newest && `${titleOf(newest.v.specs)} is the newest.`].filter(Boolean),
    note: "Comparison of seller-declared details. Inspect each car before buying." };
});

/* ================================================================== enquiries and negotiation */

export function threadSummary(id: string, t: any, as: "BUYER" | "DEALER") {
  const offer = t.offer ? { ...t.offer, expired: t.offer.status === "OPEN" && t.offer.expiresAtMs < now() } : null;
  return { id, vehicleId: t.vehicleId, vehicleTitle: t.vehicleTitle, askingMinor: t.askingMinor, currency: t.currency, buyerName: t.buyerName, dealerName: t.dealerName,
    lastMessage: t.lastMessage ?? "", updatedAtMs: t.updatedAtMs, unread: as === "BUYER" ? t.unreadBuyer ?? 0 : t.unreadDealer ?? 0, offer, round: t.round ?? 0,
    accepted: t.accepted ? { amountMinor: t.accepted.amountMinor, lockedUntilMs: t.accepted.lockedUntilMs, atMs: t.accepted.atMs } : null, status: t.status, coverUrl: publicUrl(t.coverUrl) };
}

async function openThread(uid: string, vehicleId: string) {
  const v = (await A.vehicle(vehicleId).get()).data();
  if (!v || !isListed(v.status)) throw new HttpsError("failed-precondition", "This car isn't available for enquiries.");
  if (v.dealerUid === uid) throw new HttpsError("failed-precondition", "That's your own listing.");
  const u = await userOf(uid);
  const id = `${vehicleId}_${uid}`;
  const ref = A.thread(id);
  const s = await ref.get();
  if (!s.exists) await ref.set({ vehicleId, buyerUid: uid, dealerUid: v.dealerUid, buyerName: shortName(u.fullName), dealerName: v.dealerName, vehicleTitle: titleOf(v.specs),
    askingMinor: v.priceMinor, currency: v.currency, negotiable: v.negotiable === true, coverUrl: (v.media?.originals?.[0] ? publicUrl(v.media.originals[0].path) : null),
    status: "OPEN", round: 0, offers: [], unreadBuyer: 0, unreadDealer: 0, createdAtMs: now(), updatedAtMs: now() });
  return { id, ref, v };
}

/** A thread's messages and offers (buyer or the car's dealer only). */
export const auto_thread = onCall(async (req) => {
  const { uid } = requireUser(req);
  let id = req.data?.threadId ? String(req.data.threadId) : null;
  if (!id) id = (await openThread(uid, idOf(req.data?.vehicleId, "vehicle"))).id;
  if (!/^[A-Za-z0-9_-]{4,140}$/.test(id)) throw new HttpsError("invalid-argument", "Invalid conversation.");
  const s = await A.thread(id).get();
  const t = s.data();
  if (!t || (t.buyerUid !== uid && t.dealerUid !== uid)) throw new HttpsError("not-found", "Conversation not found.");
  const as = t.buyerUid === uid ? "BUYER" : "DEALER";
  const msgs = await s.ref.collection("messages").orderBy("atMs", "asc").limit(300).get();
  await s.ref.update(as === "BUYER" ? { unreadBuyer: 0 } : { unreadDealer: 0 }).catch(() => undefined);
  // The dealer sees what they'd receive before accepting: at today's rate, or at the rate saved with an accepted offer.
  let suggestion: number | null = null, payout: Record<string, unknown> | null = null;
  if (as === "DEALER") {
    const cc = String((await A.vehicle(t.vehicleId).get()).get("countryCode") ?? "ZM");
    const terms: SaleTerms = t.accepted ? t.accepted.fees ?? await legacySaleTerms(cc) : countryCfg(await autoConfig(), cc);
    const price = Number(t.accepted?.amountMinor ?? (t.offer?.status === "OPEN" ? t.offer.amountMinor : t.askingMinor)), s = saleSplit(price, terms);
    payout = { priceMinor: price, commissionPct: terms.commissionPct, feesMinor: s.platformMinor, netMinor: s.netMinor, text: `On ${money(price, t.currency)} you receive ${money(s.netMinor, t.currency)} after SeloNaChipa's ${terms.commissionPct}%${terms.platformFeeMinor > 0 ? ` and ${money(terms.platformFeeMinor, t.currency)} fee` : ""}.` };
  }
  if (as === "DEALER" && t.offer?.status === "OPEN" && t.offer.by === "BUYER") {
    const min = (await A.vehiclePrivate(t.vehicleId).get()).get("minPriceMinor") ?? null;
    suggestion = suggestCounter(t.askingMinor, t.offer.amountMinor, min, t.currency === "ZMW" ? 100_000 : 100);
  }
  return { thread: { ...threadSummary(s.id, t, as), offers: t.offers ?? [] }, as, messages: msgs.docs.map((m) => ({ id: m.id, ...m.data() })), payout,
    suggestion: suggestion ? { amountMinor: suggestion, text: money(suggestion, t.currency), note: "Suggestion only. You decide what to offer." } : null };
});

/** Send a message (enquiry). */
export const auto_message = onCall(async (req) => {
  const { uid } = requireUser(req);
  const body = text(req.data?.text, 1000);
  if (body.length < 1) throw new HttpsError("invalid-argument", "Write a message.");
  let id = req.data?.threadId ? String(req.data.threadId) : null;
  if (!id) id = (await openThread(uid, idOf(req.data?.vehicleId, "vehicle"))).id;
  const ref = A.thread(id);
  const t = (await ref.get()).data();
  if (!t || (t.buyerUid !== uid && t.dealerUid !== uid)) throw new HttpsError("not-found", "Conversation not found.");
  const as = t.buyerUid === uid ? "BUYER" : "DEALER";
  // Phone numbers and payment details in chat get a warning: pay only through SeloNaChipa.
  const risky = /(\+?\d[\d\s-]{8,}\d)|send (the )?money|pay (me )?direct|my number|mobile money number/i.test(body);
  const batch = db.batch();
  batch.set(ref.collection("messages").doc(), { by: as, uid, text: body, atMs: now(), warning: risky ? "Never pay outside SeloNaChipa. Only payments made in the app are protected by escrow." : null });
  batch.update(ref, { lastMessage: body.slice(0, 120), updatedAtMs: now(), ...(as === "BUYER" ? { unreadDealer: FieldValue.increment(1) } : { unreadBuyer: FieldValue.increment(1) }) });
  await batch.commit();
  await notify(as === "BUYER" ? t.dealerUid : t.buyerUid, as === "BUYER" ? `Enquiry · ${t.vehicleTitle}` : `${t.dealerName} replied`, body.slice(0, 120), "AUTO_MESSAGE", `selo://cars/thread/${id}`).catch(() => undefined);
  return { threadId: id };
});

/**
 * Offers: the buyer offers, the dealer accepts, rejects or counters, the buyer accepts or counters, for as many rounds
 * as they like. Each offer expires. Accepting locks the price for the configured time and allows a quotation.
 * Nothing is ever accepted automatically — AI only suggests.
 */
export const auto_offer = onCall(async (req) => {
  const { uid } = requireUser(req);
  const action = String(req.data?.action ?? "offer"); // offer | counter | accept | reject | withdraw
  const amount = req.data?.amountMinor !== undefined ? Math.round(Number(req.data.amountMinor)) : 0;
  const note = text(req.data?.note, 200);
  let id = req.data?.threadId ? String(req.data.threadId) : null;
  if (!id) id = (await openThread(uid, idOf(req.data?.vehicleId, "vehicle"))).id;
  const ref = A.thread(id);
  const cfg = await autoConfig(true);
  const res = await db.runTransaction(async (tx) => {
    const t = (await tx.get(ref)).data();
    if (!t || (t.buyerUid !== uid && t.dealerUid !== uid)) throw new HttpsError("not-found", "Conversation not found.");
    const v = (await tx.get(A.vehicle(t.vehicleId))).data();
    if (!v || !isListed(v.status)) throw new HttpsError("failed-precondition", "This car is no longer available.");
    if (v.status === "RESERVED" && action !== "reject" && action !== "withdraw") throw new HttpsError("failed-precondition", "Another buyer is paying for this car right now.");
    const as = t.buyerUid === uid ? "BUYER" : "DEALER";
    const c = countryCfg(cfg, v.countryCode);
    const cur = t.offer;
    const open = cur?.status === "OPEN" && cur.expiresAtMs > now();
    const hist = (status: string) => ({ ...cur, status, closedAtMs: now(), closedBy: as });
    const upd: Record<string, any> = { updatedAtMs: now(), askingMinor: v.priceMinor };
    let notifyText = "";
    if (action === "offer" || action === "counter") {
      if (action === "offer" && as !== "BUYER") throw new HttpsError("permission-denied", "Only the buyer makes the first offer.");
      if (action === "counter" && (!open || cur.by === as)) throw new HttpsError("failed-precondition", "There's no offer to counter.");
      if (action === "offer" && open && cur.by === "BUYER") throw new HttpsError("failed-precondition", "Wait for the dealer to reply to your offer.");
      if (action === "offer" && open && cur.by === "DEALER") throw new HttpsError("failed-precondition", "Reply to the dealer's counter-offer.");
      const p = offerProblems(amount, v.priceMinor, v.negotiable === true, as);
      if (p) throw new HttpsError("invalid-argument", p);
      if (action === "counter" && as === "BUYER" && amount <= cur.amountMinor - 1 && cur.by === "DEALER" && amount < (t.offers ?? []).filter((o: any) => o.by === "BUYER").reduce((m: number, o: any) => Math.max(m, o.amountMinor), 0))
        throw new HttpsError("invalid-argument", "Your new offer can't be lower than your previous one.");
      const offer = { amountMinor: amount, by: as, status: "OPEN", expiresAtMs: now() + c.offerExpiryHours * 3_600_000, round: (t.round ?? 0) + 1, note, atMs: now() };
      upd.offer = offer; upd.round = offer.round;
      if (cur) upd.offers = FieldValue.arrayUnion(hist(open ? "COUNTERED" : cur.status === "OPEN" ? "EXPIRED" : cur.status));
      notifyText = `${as === "BUYER" ? "New offer" : "Counter-offer"}: ${money(amount, v.currency)} for ${t.vehicleTitle}`;
    } else if (action === "accept") {
      if (!open || cur.by === as) throw new HttpsError("failed-precondition", open ? "You can't accept your own offer." : "This offer has expired.");
      const lockedUntilMs = now() + c.quoteLockHours * 3_600_000;
      upd.offer = { ...cur, status: "ACCEPTED", acceptedAtMs: now(), acceptedBy: as };
      upd.accepted = { amountMinor: cur.amountMinor, lockedUntilMs, atMs: now(), fees: { commissionPct: c.commissionPct, platformFeeMinor: c.platformFeeMinor } };
      upd.status = "ACCEPTED";
      notifyText = `Offer accepted: ${money(cur.amountMinor, v.currency)} for ${t.vehicleTitle}. Price locked for ${c.quoteLockHours} h.`;
    } else if (action === "reject" || action === "withdraw") {
      if (!open) throw new HttpsError("failed-precondition", "There's no open offer.");
      if (action === "reject" && cur.by === as) throw new HttpsError("failed-precondition", "Withdraw your own offer instead.");
      if (action === "withdraw" && cur.by !== as) throw new HttpsError("failed-precondition", "You can only withdraw your own offer.");
      upd.offer = { ...cur, status: action === "reject" ? "REJECTED" : "WITHDRAWN", closedAtMs: now() };
      notifyText = `Offer ${action === "reject" ? "declined" : "withdrawn"} for ${t.vehicleTitle}`;
    } else throw new HttpsError("invalid-argument", "Unknown action.");
    upd.lastMessage = notifyText;
    upd[as === "BUYER" ? "unreadDealer" : "unreadBuyer"] = FieldValue.increment(1);
    tx.update(ref, upd);
    tx.set(ref.collection("messages").doc(), { by: as, uid, kind: "OFFER", action, amountMinor: upd.offer?.amountMinor ?? null, text: note || notifyText, atMs: now() });
    return { to: as === "BUYER" ? t.dealerUid : t.buyerUid, notifyText, accepted: upd.accepted ? { amountMinor: upd.accepted.amountMinor, lockedUntilMs: upd.accepted.lockedUntilMs, atMs: upd.accepted.atMs } : null };
  });
  await notify(res.to, "Car negotiation", res.notifyText, "AUTO_OFFER", `selo://cars/thread/${id}`).catch(() => undefined);
  return { threadId: id, accepted: res.accepted };
});

/** The dealer's inbox: enquiries and negotiations on their cars. */
export const auto_dealerInbox = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const t = await A.threads().where("dealerUid", "==", uid).orderBy("updatedAtMs", "desc").limit(100).get();
  return { threads: t.docs.map((x) => threadSummary(x.id, x.data(), "DEALER")) };
});

/* ================================================================== requests and inspections */

/** "Toyota Harrier, 2019 or newer, automatic, below K250,000, Lusaka": saved, matched now and as new cars are listed. */
export const auto_vehicleRequest = onCall(async (req) => {
  const { uid } = requireUser(req);
  const t = text(req.data?.text, 300);
  if (t.length < 6) throw new HttpsError("invalid-argument", "Describe the car you want.");
  const u = await userOf(uid);
  const cc = String(req.data?.countryCode ?? u.countryCode ?? "ZM");
  const { cfg } = await countryOn(cc);
  const { serviceCities } = await import("../country/local");
  const filters = { ...parseQuery(t, (await serviceCities(cc)).map((c) => c.name), cc === "ZM" ? "K" : ""), q: undefined };
  const open = await A.requests().where("buyerUid", "==", uid).where("status", "==", "OPEN").count().get();
  if (open.data().count >= 5) throw new HttpsError("resource-exhausted", "You have 5 open requests. Close one first.");
  const ref = A.requests().doc();
  await ref.set({ buyerUid: uid, buyerName: shortName(u.fullName), text: t, filters: JSON.parse(JSON.stringify(filters)), countryCode: cc, town: filters.town ?? null, status: "OPEN",
    matches: [], createdAtMs: now(), expiresAtMs: now() + 30 * 86_400_000 });
  // Existing matches straight away; verified dealers in the town are told about the demand (no buyer contact details).
  const live = await A.vehicles().where("countryCode", "==", cc).where("status", "==", "AVAILABLE").limit(800).get();
  const hits = live.docs.filter((x) => matches(searchDoc(x.data()), { ...filters, countryCode: cc }));
  const dealersQ = await A.dealers().where("countryCode", "==", cc).where("status", "==", "VERIFIED").limit(200).get();
  const target = dealersQ.docs.filter((d) => !filters.town || d.get("town") === filters.town).slice(0, 50);
  await Promise.all(target.map((d) => notify(d.id, "A buyer is looking for a car", t.slice(0, 120), "AUTO_REQUEST", "selo://dealer/requests").catch(() => undefined)));
  void cfg;
  return { id: ref.id, filters, matches: hits.slice(0, 20).map((x) => card(x.id, x.data(), cfg)) };
});

/** Open requests in the dealer's country (for "Buyers are looking for…"). */
export const auto_dealerRequests = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const d = (await A.dealer(uid).get()).data();
  if (!d) return { requests: [] };
  const q = await A.requests().where("countryCode", "==", d.countryCode).where("status", "==", "OPEN").orderBy("createdAtMs", "desc").limit(50).get();
  return { requests: q.docs.filter((r) => r.get("expiresAtMs") > now()).map((r) => ({ id: r.id, text: r.get("text"), town: r.get("town"), buyerName: r.get("buyerName"), createdAtMs: r.get("createdAtMs"), filters: r.get("filters") })) };
});

/** Close my vehicle request. */
export const auto_vehicleRequestClose = onCall(async (req) => {
  const { uid } = requireUser(req);
  const ref = A.request(idOf(req.data?.id, "request"));
  const r = (await ref.get()).data();
  if (!r || r.buyerUid !== uid) throw new HttpsError("not-found", "Request not found.");
  await ref.update({ status: "CLOSED", closedAtMs: now() });
  return { ok: true };
});

/**
 * Independent inspection request. SeloNaChipa's operations team arranges an independent inspector and records the
 * report; it's shown separately from what the seller declared and never changes the listing.
 */
export const auto_inspectionRequest = onCall(async (req) => {
  const { uid } = requireUser(req);
  const vehicleId = idOf(req.data?.vehicleId, "vehicle");
  const v = (await A.vehicle(vehicleId).get()).data();
  if (!v || v.status === "DRAFT") throw new HttpsError("not-found", "Car not found.");
  if (v.dealerUid === uid) throw new HttpsError("failed-precondition", "Buyers request inspections.");
  const dupe = await A.inspections().where("vehicleId", "==", vehicleId).where("buyerUid", "==", uid).where("status", "in", ["REQUESTED", "SCHEDULED"]).limit(1).get();
  if (!dupe.empty) throw new HttpsError("already-exists", "You already have an inspection request for this car.");
  const u = await userOf(uid);
  const ref = A.inspections().doc();
  await ref.set({ vehicleId, vehicleTitle: titleOf(v.specs), buyerUid: uid, buyerName: shortName(u.fullName), dealerUid: v.dealerUid, orderId: req.data?.orderId ? idOf(req.data.orderId, "order") : null,
    countryCode: v.countryCode, town: v.town, note: text(req.data?.note, 300), status: "REQUESTED", createdAtMs: now() });
  await notify(v.dealerUid, "Inspection requested", `A buyer asked for an independent inspection of your ${titleOf(v.specs)}. We'll contact you to arrange it.`, "AUTO_INSPECTION", `selo://dealer/vehicles/${vehicleId}`).catch(() => undefined);
  return { id: ref.id, message: "Request sent. We'll arrange an independent inspector and tell you the price and time before anything is booked." };
});

void createHash;
