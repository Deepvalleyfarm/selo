/**
 * Cars & Property discovery algorithm. Pure functions only (no Firebase), so every rule is unit tested.
 *
 * One vertical feed mixes listed cars and properties (homes, land, commercial, rentals). Each buyer has a small interest
 * profile (segments, categories, places, price level) learnt from what they do in the feed: long views, opening details,
 * saving, sharing, messaging, offers, viewings; skips and "not interested" push the other way. Interests fade over
 * about a month. The ranking blends that personal fit with listing quality, real engagement, freshness and a little
 * exploration, then spreads the page out so one kind of listing or one seller never dominates.
 *
 * Featured (paid) listings get a small, capped lift and are always labelled; paid placement never changes reviews,
 * verification or document status. Past the daily browsing cap the feed stops personalising (newest first).
 */

export type MarketType = "CAR" | "PROPERTY";
/** What the buyer filters by in the feed. HOME = residential and development; LAND = land and agricultural plots. */
export const SEGMENTS = ["CAR", "HOME", "LAND", "COMMERCIAL", "RENT"] as const;
export type Segment = (typeof SEGMENTS)[number];
export const SEGMENT_LABEL: Record<Segment, string> = { CAR: "Cars", HOME: "Homes", LAND: "Land", COMMERCIAL: "Commercial", RENT: "To rent" };

export interface MarketItem {
  key: string;                // "CAR:{id}" or "PROPERTY:{id}"
  type: MarketType;
  segment: Segment;
  category: string;           // car body type, or property category
  priceMinor: number;
  currency: string;
  town: string | null;
  province: string | null;
  sellerUid: string;
  verified: boolean;          // seller / dealer verification
  docsReviewed: boolean;      // property documents reviewed (cars: false)
  photoCount: number;
  hasVideo: boolean;
  publishedAtMs: number;
  featured: boolean;          // labelled in the app
  views: number;
  saves: number;
  available: boolean;         // false when reserved / under offer (still shown, lower)
}

/** The buyer's interest profile (stored on buyerProfiles/{uid}.market). */
export interface MarketProfile {
  seg: Record<string, number>;
  cat: Record<string, number>;
  place: Record<string, number>;
  price: Record<string, { mean: number; n: number }>; // mean of log10(price) per currency, from positive actions
  shownAt: Record<string, number>;
  hidden: Record<string, number>;
  hiddenSellers: Record<string, number>; // seller uid → listings hidden
  updatedAtMs: number;
  events: number;
}
export const emptyProfile = (): MarketProfile => ({ seg: {}, cat: {}, place: {}, price: {}, shownAt: {}, hidden: {}, hiddenSellers: {}, updatedAtMs: 0, events: 0 });

export interface MarketWeights {
  affinity: number; quality: number; engagement: number; freshness: number; featured: number; explore: number; seenPenalty: number;
  freshnessDays: number; halfLifeDays: number; sameSegmentRun: number; sellerGap: number; exploreEvery: number;
}
export const DEFAULT_MARKET_WEIGHTS: MarketWeights = {
  affinity: 0.45, quality: 0.2, engagement: 0.15, freshness: 0.12, featured: 0.06, explore: 0.08, seenPenalty: 0.6,
  freshnessDays: 14, halfLifeDays: 30, sameSegmentRun: 2, sellerGap: 3, exploreEvery: 5,
};
/** Admin-supplied weights are clamped so a bad value can't break the feed. */
export function marketWeights(raw: unknown): MarketWeights {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const n = (k: keyof MarketWeights, lo: number, hi: number) => { const v = Number(r[k]); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : DEFAULT_MARKET_WEIGHTS[k]; };
  return { affinity: n("affinity", 0, 1), quality: n("quality", 0, 1), engagement: n("engagement", 0, 1), freshness: n("freshness", 0, 1), featured: n("featured", 0, 0.15),
    explore: n("explore", 0, 0.3), seenPenalty: n("seenPenalty", 0, 1), freshnessDays: n("freshnessDays", 1, 90), halfLifeDays: n("halfLifeDays", 3, 180),
    sameSegmentRun: Math.round(n("sameSegmentRun", 1, 5)), sellerGap: Math.round(n("sellerGap", 0, 8)), exploreEvery: Math.round(n("exploreEvery", 0, 20)) };
}

/* ------------------------------------------------------------------ events → profile */

export const MARKET_EVENTS = ["VIEW", "DETAILS", "SAVE", "UNSAVE", "SHARE", "MESSAGE", "OFFER", "VIEWING", "BUY", "APPLY", "HIDE"] as const;
export type MarketEventType = (typeof MARKET_EVENTS)[number];
export interface MarketEvent { key: string; type: MarketEventType; dwellMs?: number; atMs?: number }

/** How much an action says about interest. A view is judged by dwell time: a quick swipe away is a mild negative. */
export function eventWeight(e: MarketEvent): number {
  switch (e.type) {
    case "VIEW": { const d = Number(e.dwellMs ?? 0); return d >= 8_000 ? 1.5 : d >= 3_000 ? 0.8 : d < 1_200 ? -0.4 : 0.1; }
    case "DETAILS": return 2; case "SAVE": return 4; case "UNSAVE": return -2; case "SHARE": return 3; case "MESSAGE": return 5;
    case "VIEWING": case "APPLY": return 6; case "OFFER": case "BUY": return 7; case "HIDE": return -6;
  }
  return 0;
}

const decayAll = (m: Record<string, number>, f: number) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v * f]).filter(([, v]) => Math.abs(v as number) >= 0.05)) as Record<string, number>;
const bump = (m: Record<string, number>, k: string | null | undefined, w: number) => { if (k) m[k] = Math.max(-20, Math.min(50, (m[k] ?? 0) + w)); };
/** Keep the largest entries only, so a profile stays small. */
const cap = (m: Record<string, number>, n: number) => Object.fromEntries(Object.entries(m).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, n));

/** Apply one batch of events (with the items they refer to) to a profile. Interests fade with the half-life. */
export function applyEvents(p0: MarketProfile, events: MarketEvent[], items: Map<string, MarketItem>, now: number, w: MarketWeights = DEFAULT_MARKET_WEIGHTS): MarketProfile {
  const f = p0.updatedAtMs ? Math.pow(0.5, Math.max(0, now - p0.updatedAtMs) / (w.halfLifeDays * 86_400_000)) : 1;
  const p: MarketProfile = { ...p0, seg: decayAll(p0.seg, f), cat: decayAll(p0.cat, f), place: decayAll(p0.place, f), price: { ...p0.price },
    hidden: { ...p0.hidden }, hiddenSellers: { ...p0.hiddenSellers }, shownAt: { ...p0.shownAt } };
  for (const e of events) {
    const it = items.get(e.key);
    if (!it) continue;
    const wt = eventWeight(e);
    bump(p.seg, it.segment, wt);
    bump(p.cat, `${it.type}:${it.category}`, wt);
    bump(p.place, it.town ?? it.province, wt * 0.7);
    if (wt >= 2 && it.priceMinor > 0) {
      const lg = Math.log10(it.priceMinor);
      const cur = p.price[it.currency] ?? { mean: lg, n: 0 };
      const n = Math.min(cur.n + 1, 20);
      p.price[it.currency] = { mean: cur.mean + (lg - cur.mean) / n, n };
    }
    // "Not interested" hides the listing; hiding two from the same seller hides that seller.
    if (e.type === "HIDE" && !p.hidden[e.key]) { p.hidden[e.key] = now; p.hiddenSellers[it.sellerUid] = (p.hiddenSellers[it.sellerUid] ?? 0) + 1; }
    if (e.type === "VIEW") p.shownAt[e.key] = now;
    p.events += 1;
  }
  // Seen marks older than 3 days are dropped; hidden items are kept for 90 days.
  p.shownAt = Object.fromEntries(Object.entries(p.shownAt).filter(([, t]) => now - t < 3 * 86_400_000).slice(-400));
  p.hidden = Object.fromEntries(Object.entries(p.hidden).filter(([, t]) => now - t < 90 * 86_400_000).slice(-300));
  p.seg = cap(p.seg, 10); p.cat = cap(p.cat, 30); p.place = cap(p.place, 30);
  p.updatedAtMs = now;
  return p;
}

/* ------------------------------------------------------------------ scoring */

/** Share of the buyer's positive interest that this value holds (0..1). */
function share(m: Record<string, number>, k: string | null | undefined): number {
  const pos = Object.values(m).filter((v) => v > 0);
  const total = pos.reduce((s, v) => s + v, 0);
  if (!k || total <= 0) return 0;
  const v = m[k] ?? 0;
  return v >= 0 ? v / total : Math.max(-1, v / 10);
}
export function priceFit(p: MarketProfile, it: MarketItem): number {
  const pr = p.price[it.currency];
  if (!pr || pr.n < 2 || it.priceMinor <= 0) return 0.5;
  const d = Math.log10(it.priceMinor) - pr.mean;            // in orders of magnitude
  return Math.exp(-(d * d) / (2 * 0.35 * 0.35));
}
/** Deterministic 0..1 noise per buyer, page seed and item, so exploration is stable while scrolling. */
export function jitter(seed: string, key: string): number {
  let h = 2166136261;
  for (const ch of `${seed}|${key}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10_000) / 10_000;
}
export const isColdStart = (p: MarketProfile) => p.events < 3 || Object.values(p.seg).every((v) => v <= 0);

export interface Scored { item: MarketItem; score: number; parts: Record<string, number>; reason: string | null }

export function scoreItem(it: MarketItem, p: MarketProfile, ctx: { now: number; seed: string; homeTown?: string | null }, w: MarketWeights = DEFAULT_MARKET_WEIGHTS): Scored {
  const cold = isColdStart(p);
  const seg = share(p.seg, it.segment), cat = share(p.cat, `${it.type}:${it.category}`), place = share(p.place, it.town ?? it.province);
  const local = ctx.homeTown && it.town && ctx.homeTown.toLowerCase() === it.town.toLowerCase() ? 1 : 0;
  const affinity = cold ? 0.5 * local + 0.25
    : Math.max(-1, 0.4 * seg + 0.25 * cat + 0.15 * Math.max(place, local * 0.5) + 0.2 * priceFit(p, it));
  const quality = 0.5 * Math.min(it.photoCount, 5) / 5 + 0.2 * (it.hasVideo ? 1 : 0) + 0.2 * (it.verified ? 1 : 0) + 0.1 * (it.docsReviewed ? 1 : 0);
  const engagement = Math.min(1, (it.saves * 3) / (it.views + 20));
  const ageDays = Math.max(0, ctx.now - (it.publishedAtMs || ctx.now)) / 86_400_000;
  const freshness = Math.exp(-ageDays / w.freshnessDays);
  const seen = p.shownAt[it.key] ? 1 : 0;
  // A cold profile leans on quality, real engagement and newness instead of personal fit.
  const wa = cold ? w.affinity * 0.4 : w.affinity;
  const score = wa * affinity + w.quality * quality + w.engagement * engagement * (cold ? 1.5 : 1) + w.freshness * freshness
    + (it.featured ? w.featured : 0) + w.explore * jitter(ctx.seed, it.key) - w.seenPenalty * seen - (it.available ? 0 : 0.1);
  const reason = !cold && seg > 0.3 && place > 0.2 ? `Because you've been looking at ${SEGMENT_LABEL[it.segment].toLowerCase()} in ${it.town ?? it.province}`
    : !cold && cat > 0.25 ? `Similar to what you've saved and opened`
    : local ? `Near you in ${it.town}` : freshness > 0.8 ? "Newly listed" : null;
  return { item: it, score, parts: { affinity, quality, engagement, freshness, seen }, reason };
}

/**
 * Rank and diversify. Greedy: take the best remaining item unless it would make a run of more than
 * `sameSegmentRun` of one segment, or repeat a seller within `sellerGap` places. Every `exploreEvery`-th slot goes to the best
 * item from a segment the buyer hasn't shown interest in yet, so the feed keeps discovering.
 */
export function rankMarket(items: MarketItem[], p: MarketProfile, ctx: { now: number; seed: string; homeTown?: string | null; count: number; viewerUid?: string | null },
  w: MarketWeights = DEFAULT_MARKET_WEIGHTS): Scored[] {
  const pool = items.filter((it) => !p.hidden[it.key] && (p.hiddenSellers[it.sellerUid] ?? 0) < 2 && it.sellerUid !== ctx.viewerUid)
    .map((it) => scoreItem(it, p, ctx, w)).sort((a, b) => b.score - a.score || a.item.key.localeCompare(b.item.key));
  const out: Scored[] = [];
  const liked = new Set(Object.entries(p.seg).filter(([, v]) => v > 1).map(([k]) => k));
  while (out.length < ctx.count && pool.length) {
    const slot = out.length + 1;
    let idx = -1, explored = false;
    if (w.exploreEvery > 0 && slot % w.exploreEvery === 0 && liked.size) { idx = pool.findIndex((s) => !liked.has(s.item.segment)); explored = idx >= 0; }
    if (idx < 0) idx = pool.findIndex((s) => {
      const run = out.slice(-w.sameSegmentRun);
      const tooMany = run.length === w.sameSegmentRun && run.every((r) => r.item.segment === s.item.segment);
      const sameSeller = out.slice(-w.sellerGap).some((r) => r.item.sellerUid === s.item.sellerUid);
      return !tooMany && !sameSeller;
    });
    if (idx < 0) idx = 0; // nothing else fits: allow it rather than end the page
    const [s] = pool.splice(idx, 1);
    if (explored) s.reason = s.reason ?? "Something different to explore";
    out.push(s);
  }
  return out;
}

/** Map a property's category and purpose to a feed segment. */
export function propertySegment(category: string, purpose: string): Segment {
  if (purpose === "RENT") return "RENT";
  if (category === "LAND" || category === "AGRICULTURAL") return "LAND";
  if (category === "COMMERCIAL" || category === "INDUSTRIAL") return "COMMERCIAL";
  return "HOME";
}
