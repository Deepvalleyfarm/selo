/**
 * Cars & Property discovery feed: one vertical (TikTok-style) feed of listed cars and properties, including land,
 * ranked per buyer by marketRank.ts. Each item carries its own call-to-action buttons. Countries where car sales or
 * Real Estate are off contribute nothing. Interests are stored on the buyer's own profile (buyerProfiles/{uid}.market).
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { audit, requireAdmin, requireUser } from "../util";
import { guardrailState } from "../algorithm";
import { loadGuardrails } from "../discovery";
import { autoConfig, card as carCard, mediaView } from "../auto/store";
import { countryCfg as autoCountry } from "../auto/core";
import { reConfig, card as propCard, money } from "../realestate/store";
import { countryCfg as reCountry } from "../realestate/core";
import {
  DEFAULT_MARKET_WEIGHTS, MARKET_EVENTS, SEGMENTS, SEGMENT_LABEL, applyEvents, emptyProfile, isColdStart, marketWeights, propertySegment, rankMarket,
  type MarketEvent, type MarketItem, type MarketProfile, type MarketWeights, type Segment,
} from "./marketRank";

const PAGE = 8;
const KEY = /^(CAR|PROPERTY):[A-Za-z0-9_-]{1,80}$/;
const lusakaDate = (ms: number) => new Date(ms + 2 * 3_600_000).toISOString().slice(0, 10);

let wCache: { at: number; w: MarketWeights } | null = null;
export async function loadMarketWeights(force = false): Promise<MarketWeights> {
  if (!force && wCache && Date.now() - wCache.at < 60_000) return wCache.w;
  const w = marketWeights((await db.doc("discoverConfig/market").get()).get("weights"));
  wCache = { at: Date.now(), w };
  return w;
}

export function profileOf(raw: any): MarketProfile {
  const p = emptyProfile();
  if (!raw || typeof raw !== "object") return p;
  for (const k of ["seg", "cat", "place", "price", "shownAt", "hidden", "hiddenSellers"] as const) if (raw[k] && typeof raw[k] === "object") (p as any)[k] = raw[k];
  p.updatedAtMs = Number(raw.updatedAtMs ?? 0); p.events = Number(raw.events ?? 0);
  return p;
}

/* ------------------------------------------------------------------ listings → feed items */

function carItem(id: string, v: any): MarketItem {
  return { key: `CAR:${id}`, type: "CAR", segment: "CAR", category: String(v.specs?.body ?? "Car"), priceMinor: Number(v.priceMinor ?? 0), currency: v.currency,
    town: v.town ?? null, province: v.province ?? null, sellerUid: v.dealerUid, verified: v.dealerVerified === true, docsReviewed: false,
    photoCount: (v.media?.originals ?? []).length, hasVideo: !!v.media?.videoPath, publishedAtMs: Number(v.publishedAtMs ?? v.createdAtMs ?? 0), featured: false,
    views: Number(v.views ?? 0), saves: Number(v.saves ?? 0), available: v.status === "AVAILABLE" };
}
function propItem(id: string, l: any): MarketItem {
  return { key: `PROPERTY:${id}`, type: "PROPERTY", segment: propertySegment(l.category, l.purpose), category: String(l.category), priceMinor: Number(l.priceMinor ?? 0),
    currency: l.currency, town: l.town ?? null, province: l.province ?? null, sellerUid: l.sellerUid, verified: l.sellerVerified === true,
    docsReviewed: l.docReview?.status === "REVIEWED", photoCount: (l.media?.photos ?? []).length, hasVideo: !!l.media?.videoPath,
    publishedAtMs: Number(l.publishedAtMs ?? 0), featured: Number(l.featuredUntilMs ?? 0) > Date.now(), views: Number(l.views ?? 0), saves: Number(l.saves ?? 0),
    available: l.status === "ACTIVE" };
}

function carView(id: string, v: any, cfg: any, paymentsEnabled: boolean) {
  const c = carCard(id, v, cfg);
  const m = mediaView(v);
  const photos = [...m.enhanced.map((x: any) => x.url), ...m.originals.map((x: any) => x.url)].filter(Boolean).slice(0, 8);
  const cta = [v.negotiable === true ? "OFFER" : "MESSAGE", ...(paymentsEnabled && v.status === "AVAILABLE" ? ["BUY_NOW"] : [])];
  return { key: `CAR:${id}`, type: "CAR", id, segment: "CAR", segmentLabel: v.specs?.body ? `Car · ${v.specs.body}` : "Car", title: c.title, priceText: c.priceText,
    priceMinor: c.priceMinor, currency: c.currency, pricePeriod: null, originalText: c.originalText, discountPct: c.discountPct, summary: c.summary,
    place: [c.town, c.province].filter(Boolean).join(", "), photos: photos.length ? photos : [c.coverUrl].filter(Boolean), videoUrl: m.video?.url ?? null,
    seller: { uid: c.dealer.uid, name: c.dealer.name, verified: c.dealer.verified }, docsReviewed: false, featured: false, status: v.status,
    badges: [c.dealer.verified ? "Verified dealer" : null, c.priceLabel === "BELOW_MARKET" ? "Below market" : c.priceLabel === "FAIR" ? "Fair price" : null,
      m.enhanced.length ? "AI-enhanced photos" : null, "Escrow protected"].filter(Boolean), cta, negotiable: v.negotiable === true };
}
function propView(id: string, l: any, paymentsEnabled: boolean) {
  const c = propCard(id, l);
  const cta = l.purpose === "RENT" ? ["VIEWING", "APPLY"] : [...(l.acceptOffers !== false ? ["OFFER"] : []), "VIEWING", ...(l.buyNow !== false && paymentsEnabled ? ["BUY_NOW"] : [])];
  const seg = propertySegment(l.category, l.purpose);
  return { key: `PROPERTY:${id}`, type: "PROPERTY", id, segment: seg, segmentLabel: `${c.categoryLabel} · ${l.purpose === "RENT" ? "to rent" : "for sale"}`,
    title: c.title, priceText: c.priceText, priceMinor: c.priceMinor, currency: c.currency, pricePeriod: c.pricePeriod, originalText: null, discountPct: 0,
    summary: c.summary, place: [c.suburb, c.town].filter(Boolean).join(", "), photos: c.photos.length ? c.photos : [c.coverUrl].filter(Boolean), videoUrl: c.videoUrl,
    seller: c.seller, docsReviewed: c.docsReviewed, featured: c.featured, status: c.status, purpose: l.purpose,
    badges: [c.seller.verified ? "Verified seller" : null, c.docsReviewed ? "Documents reviewed" : null, c.featured ? "Featured" : null, "Protected payment"].filter(Boolean), cta };
}

/* ------------------------------------------------------------------ the feed */

export const market_feed = onCall(async (req) => {
  const uid = req.auth?.uid ?? null;
  const d = req.data ?? {};
  const segment: Segment | "ALL" = (SEGMENTS as readonly string[]).includes(d.segment) ? d.segment : "ALL";
  const exclude = new Set(((Array.isArray(d.exclude) ? d.exclude : []) as unknown[]).slice(0, 400).map(String));
  const seed = String(d.seed ?? "").replace(/[^\w-]/g, "").slice(0, 40) || `${uid ?? "anon"}_${lusakaDate(Date.now())}`;
  const now = Date.now();
  const [user, prof, acfg, rcfg, w, guard] = await Promise.all([uid ? db.doc(`users/${uid}`).get() : null, uid ? db.doc(`buyerProfiles/${uid}`).get() : null,
    autoConfig(), reConfig(), loadMarketWeights(), loadGuardrails()]);
  const cc = /^[A-Z]{2}$/.test(String(d.countryCode ?? "")) ? String(d.countryCode) : String(user?.get("countryCode") ?? "ZM");
  const ac = autoCountry(acfg, cc), rc = reCountry(rcfg, cc);
  const carsOn = ac.enabled === true, propsOn = rc.enabled === true;
  if (!carsOn && !propsOn) return { enabled: false, countryCode: cc, cars: false, property: false, items: [], more: false, segments: [] };

  const [vs, ps] = await Promise.all([
    carsOn && (segment === "ALL" || segment === "CAR") ? db.collection("vehicles").where("countryCode", "==", cc).where("status", "in", ["AVAILABLE", "RESERVED"]).limit(400).get() : null,
    propsOn && segment !== "CAR" ? db.collection("properties").where("countryCode", "==", cc).where("status", "in", ["ACTIVE", "UNDER_OFFER", "RESERVED"]).limit(400).get() : null,
  ]);
  const raw = new Map<string, { type: "CAR" | "PROPERTY"; id: string; data: any }>();
  const items: MarketItem[] = [];
  // Only car dealers' vehicles and Real Estate sellers' properties (never general Shop listings).
  for (const x of (vs?.docs ?? []).filter((v) => v.get("dealerUid"))) { const it = carItem(x.id, x.data()); items.push(it); raw.set(it.key, { type: "CAR", id: x.id, data: x.data() }); }
  for (const x of (ps?.docs ?? []).filter((v) => v.get("sellerUid"))) { const it = propItem(x.id, x.data()); items.push(it); raw.set(it.key, { type: "PROPERTY", id: x.id, data: x.data() }); }
  const pool = items.filter((it) => !exclude.has(it.key) && (segment === "ALL" || it.segment === segment));

  const p = profileOf(prof?.get("market"));
  const minutesToday = Number(prof?.get(`dailyMinutes.${lusakaDate(now)}`) ?? 0);
  const optimise = guardrailState(guard, minutesToday, [0, 0, 0, 0]).optimise;
  const homeTown = (user?.get("district") ?? user?.get("town") ?? prof?.get("district") ?? null) as string | null;
  const ranked = optimise
    ? rankMarket(pool, p, { now, seed, homeTown, count: PAGE, viewerUid: uid }, w)
    : pool.filter((it) => !p.hidden[it.key] && it.sellerUid !== uid).sort((a, b) => b.publishedAtMs - a.publishedAtMs).slice(0, PAGE).map((item) => ({ item, score: 0, parts: {}, reason: null }));

  const savedRefs = uid ? ranked.map((r) => { const x = raw.get(r.item.key)!; return db.doc(x.type === "CAR" ? `vehicleSaves/${uid}_${x.id}` : `propertySaves/${uid}_${x.id}`); }) : [];
  const saved = savedRefs.length ? new Set((await db.getAll(...savedRefs)).filter((s) => s.exists).map((s) => s.ref.path)) : new Set<string>();
  const out = ranked.map((r) => {
    const x = raw.get(r.item.key)!;
    const view = x.type === "CAR" ? carView(x.id, x.data, acfg, ac.paymentsEnabled === true) : propView(x.id, x.data, rc.paymentsEnabled === true);
    return { ...view, saved: saved.has(x.type === "CAR" ? `vehicleSaves/${uid}_${x.id}` : `propertySaves/${uid}_${x.id}`), reason: r.reason };
  });
  const segs = [...new Set(items.map((i) => i.segment))];
  return { enabled: true, countryCode: cc, cars: carsOn, property: propsOn, seed, items: out, more: pool.length > out.length,
    personalised: optimise && !isColdStart(p), segments: (SEGMENTS as readonly Segment[]).filter((s) => segs.includes(s)).map((s) => ({ id: s, label: SEGMENT_LABEL[s] })),
    note: optimise ? null : "You've reached today's browsing limit, so this feed shows the newest listings and isn't personalised." };
});

/** What the buyer did in the feed (batched by the app). Updates their interest profile and the listing view counts. */
export const market_event = onCall(async (req) => {
  const { uid } = requireUser(req);
  const list = ((Array.isArray(req.data?.events) ? req.data.events : []) as any[]).slice(0, 25)
    .filter((e) => e && KEY.test(String(e.key)) && (MARKET_EVENTS as readonly string[]).includes(String(e.type)))
    .map((e) => ({ key: String(e.key), type: e.type, dwellMs: Math.max(0, Math.min(600_000, Math.round(Number(e.dwellMs ?? 0)))) }) as MarketEvent);
  if (!list.length) return { ok: true, applied: 0 };
  const keys = [...new Set(list.map((e) => e.key))];
  const refs = keys.map((k) => { const [t, id] = k.split(":"); return db.doc(t === "CAR" ? `vehicles/${id}` : `properties/${id}`); });
  const w = await loadMarketWeights();
  const snaps = await db.getAll(...refs);
  const items = new Map<string, MarketItem>();
  snaps.forEach((s, i) => { if (s.exists) items.set(keys[i], keys[i].startsWith("CAR:") ? carItem(s.id, s.data()) : propItem(s.id, s.data())); });
  const now = Date.now();
  await db.runTransaction(async (tx) => {
    const ref = db.doc(`buyerProfiles/${uid}`);
    const p = profileOf((await tx.get(ref)).get("market"));
    tx.set(ref, { market: applyEvents(p, list, items, now, w) }, { merge: true });
  });
  // Views count once per item per batch, never for the seller's own listings.
  const viewed = new Set(list.filter((e) => e.type === "VIEW").map((e) => e.key));
  await Promise.all(keys.map((k, i) => viewed.has(k) && items.get(k) && items.get(k)!.sellerUid !== uid ? refs[i].update({ views: FieldValue.increment(1) }).catch(() => undefined) : null));
  return { ok: true, applied: list.filter((e) => items.has(e.key)).length };
});

/** "Why am I seeing this?" and reset: the buyer can see and clear what the feed has learnt. */
export const market_profile = onCall(async (req) => {
  const { uid } = requireUser(req);
  if (req.data?.reset === true) { await db.doc(`buyerProfiles/${uid}`).set({ market: FieldValue.delete() }, { merge: true }); return { reset: true }; }
  const p = profileOf((await db.doc(`buyerProfiles/${uid}`).get()).get("market"));
  const top = (m: Record<string, number>, n: number) => Object.entries(m).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
  return { segments: top(p.seg, 3).map((s) => SEGMENT_LABEL[s as Segment] ?? s), places: top(p.place, 3), categories: top(p.cat, 4).map((c) => c.split(":")[1]),
    priceLevels: Object.entries(p.price).filter(([, v]) => v.n >= 2).map(([cur, v]) => money(Math.round(Math.pow(10, v.mean)), cur)), hidden: Object.keys(p.hidden).length, events: p.events };
});

/* ------------------------------------------------------------------ admin: feed weights (Super Admin, audited) */

export const admin_market_config = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin", "analyst", "operations");
  if (req.data?.weights === undefined) return { weights: await loadMarketWeights(true), defaults: DEFAULT_MARKET_WEIGHTS };
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change the feed weights.");
  const before = await loadMarketWeights(true);
  const next = marketWeights(req.data.weights);
  await db.doc("discoverConfig/market").set({ weights: next, updatedBy: a.uid, updatedAtMs: Date.now() }, { merge: true });
  wCache = null;
  await audit(a, "market_feed_weights_changed", "discoverConfig/market", before, next);
  return { weights: next };
});
