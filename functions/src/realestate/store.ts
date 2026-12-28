/**
 * Real Estate — Firestore references, configuration loading and the public/private views of each record.
 *
 * Collections (server-only in firestore.rules; the app reads through callables so private fields never leave):
 *   reConfig/main (+ /versions/{n}, /drafts/{id})   per-country fees, subscriptions, commission, shares, escrow arrangement, document registry
 *   propertySellers/{uid} (+ /private/main)          the Real Estate seller profile on the same account (ID numbers private)
 *   properties/{id} (+ /private/main)                listing · private: exact address, ownership and document paths
 *   propertyCharges/{id}                             boost (featured) and verified-tick charges, plus listing fees paid before listing was free (one reference per charge)
 *   propertyOffers/{id}                              offers, counters and expiry with a permanent history
 *   propertyTxns/{id} (+ /payments/{ref}, /timeline, /agreements/{v})   sale, rental and service transactions
 *   propertyDisputes · propertyViewings · propertyThreads (+ /messages) · rentalApplications · propertySaves · propertyAlerts
 *   propertyReviews · propertyPayables · propertyReports
 * Money uses the existing rails: Lipila collections, escrow_ledger (HELD/RELEASED/REFUNDED), escrow_releases guards,
 * sellerStats + ledgers (Selo Ledger), payouts (refunds), platformRevenue, receipts, Growth Network and Territory Partner commissions.
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../config";
import { formatMoney } from "../country/commerce";
import { publicUrl } from "../media/publicUrl";
import {
  CATEGORY_LABEL, INTEREST_LABEL, RE_DEFAULTS, SELLER_KIND_LABEL, SERVICE_LABEL, countryCfg, entityOf, reWithDefaults, servicePriceText, specSummary, verifiedTick, distanceText, isLatLng, km, roundToArea,
  type Category, type LatLng, type ReConfig, type Service,
} from "./core";

export const R = {
  config: () => db.doc("reConfig/main"),
  version: (n: number) => db.doc(`reConfig/main/versions/${n}`),
  draft: (id: string) => db.doc(`reConfig/main/drafts/${id}`),
  seller: (uid: string) => db.doc(`propertySellers/${uid}`),
  sellerPrivate: (uid: string) => db.doc(`propertySellers/${uid}/private/main`),
  sellers: () => db.collection("propertySellers"),
  listing: (id: string) => db.doc(`properties/${id}`),
  listingPrivate: (id: string) => db.doc(`properties/${id}/private/main`),
  listings: () => db.collection("properties"),
  charge: (id: string) => db.doc(`propertyCharges/${id}`),
  charges: () => db.collection("propertyCharges"),
  offer: (id: string) => db.doc(`propertyOffers/${id}`),
  offers: () => db.collection("propertyOffers"),
  txn: (id: string) => db.doc(`propertyTxns/${id}`),
  txns: () => db.collection("propertyTxns"),
  payment: (txnId: string, ref: string) => db.doc(`propertyTxns/${txnId}/payments/${ref}`),
  payments: (txnId: string) => db.collection(`propertyTxns/${txnId}/payments`),
  agreement: (txnId: string, v: number) => db.doc(`propertyTxns/${txnId}/agreements/v${v}`),
  dispute: (id: string) => db.doc(`propertyDisputes/${id}`),
  disputes: () => db.collection("propertyDisputes"),
  viewing: (id: string) => db.doc(`propertyViewings/${id}`),
  viewings: () => db.collection("propertyViewings"),
  thread: (id: string) => db.doc(`propertyThreads/${id}`),
  threads: () => db.collection("propertyThreads"),
  application: (id: string) => db.doc(`rentalApplications/${id}`),
  applications: () => db.collection("rentalApplications"),
  save: (uid: string, id: string) => db.doc(`propertySaves/${uid}_${id}`),
  saves: () => db.collection("propertySaves"),
  alert: (id: string) => db.doc(`propertyAlerts/${id}`),
  alerts: () => db.collection("propertyAlerts"),
  review: (txnId: string) => db.doc(`propertyReviews/${txnId}`),
  reviews: () => db.collection("propertyReviews"),
  payable: (id: string) => db.doc(`propertyPayables/${id}`),
  payables: () => db.collection("propertyPayables"),
  report: (id: string) => db.doc(`propertyReports/${id}`),
  reports: () => db.collection("propertyReports"),
};

let cache: { at: number; v: ReConfig } | null = null;
export async function reConfig(force = false): Promise<ReConfig> {
  if (!force && cache && Date.now() - cache.at < 30_000) return cache.v;
  const s = await R.config().get();
  const v = reWithDefaults(s.exists ? s.data() : RE_DEFAULTS);
  cache = { at: Date.now(), v };
  return v;
}
export const clearReCache = () => { cache = null; };
export async function countryOn(cc: string) {
  const cfg = await reConfig();
  const c = countryCfg(cfg, cc);
  if (!c.enabled) throw new HttpsError("failed-precondition", "Real estate isn't open in this country yet.");
  return { cfg, c };
}
/** The country's currency: Zambia ZMW; elsewhere the activated country's local-commerce currency (never assumed). */
export async function currencyFor(cc: string): Promise<string> {
  if (cc === "ZM") return "ZMW";
  const ctx = await (await import("../country/local")).localContext(cc);
  if (!ctx) throw new HttpsError("failed-precondition", "SeloNaChipa isn't open for real estate in this country yet.");
  return ctx.currency;
}

export const money = (minor: number, currency: string) => formatMoney(Math.round(minor), currency);
export const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
export function idOf(v: unknown, what = "id"): string {
  const s = String(v ?? "");
  if (!ID_RE.test(s)) throw new HttpsError("invalid-argument", `Invalid ${what}.`);
  return s;
}
export const text = (v: unknown, max = 500) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, max);
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Short transaction id usable in a payment reference (no hyphens): RE + 8 characters → shown as RE-XXXXXXXX. */
export const newTxnId = () => `RE${Array.from({ length: 8 }, () => ALPHA[Math.floor(Math.random() * 32)]).join("")}`;
export const shortName = (full: unknown) => { const p = String(full ?? "").trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0] || "Buyer"; };
export const now = () => Date.now();

export function timeline(tx: Transaction | FirebaseFirestore.WriteBatch, txnId: string, event: string, by: string, extra: Record<string, unknown> = {}) {
  (tx as Transaction).set(db.collection(`propertyTxns/${txnId}/timeline`).doc(), { event, by, ...extra, atMs: Date.now(), at: FieldValue.serverTimestamp() });
}

export { publicUrl };

/* ------------------------------------------------------------------ views */

/** The seller's public identity: the two verification concepts are always separate. */
export function sellerBadges(s: any, cfg: ReConfig, nowMs = Date.now()) {
  if (!s) return { realEstateSeller: false, verified: false, verifiedState: "NOT_APPROVED", label: "" };
  const v = verifiedTick(s.status, s.subscription, countryCfg(cfg, s.countryCode ?? "ZM").verified.graceDays, nowMs);
  return { realEstateSeller: s.status === "APPROVED", verified: v.tick, verifiedState: v.state,
    label: v.tick ? "SeloNaChipa Verified" : s.status === "APPROVED" ? "Real Estate Seller" : s.status === "PENDING" ? "Verification pending" : "" };
}
export function sellerPublic(uid: string, s: any, cfg: ReConfig) {
  if (!s) return null;
  const r = s.rating ?? {};
  const b = sellerBadges(s, cfg);
  return { uid, name: s.businessName || s.displayName || "Seller", kinds: s.kinds ?? [], kindLabels: (s.kinds ?? []).map((k: string) => SELLER_KIND_LABEL[k as keyof typeof SELLER_KIND_LABEL] ?? k),
    entity: entityOf(s.kinds ?? []), town: s.town ?? null, countryCode: s.countryCode, logoUrl: publicUrl(s.logoPath), status: s.status, badges: b,
    rating: r.count ? { avg: Math.round((r.sum / r.count) * 10) / 10, count: r.count } : null, completedDeals: s.stats?.completedDeals ?? 0,
    responseMins: s.stats?.responseCount ? Math.round(s.stats.responseMinsSum / s.stats.responseCount) : null, approvedAtMs: s.approvedAtMs ?? null,
    verificationNote: b.verified ? "Identity and business details checked by SeloNaChipa, with an active verification subscription. This doesn't confirm the title of any property." : null };
}

/** Property document status — separate from seller verification. */
export function docStatus(l: any) {
  const r = l.docReview ?? {};
  if (r.status === "REVIEWED") return { reviewed: true, label: "Documents reviewed", detail: [r.summary, r.reviewedAtMs ? new Date(r.reviewedAtMs).toISOString().slice(0, 10) : null].filter(Boolean).join(" · "),
    limitations: r.limitations ?? null, reviewedAtMs: r.reviewedAtMs ?? null };
  if (r.status === "REQUESTED") return { reviewed: false, label: "Review requested", detail: "Documents submitted; not yet reviewed", limitations: null, reviewedAtMs: null };
  return { reviewed: false, label: "Not reviewed", detail: "Property documents haven't been reviewed by SeloNaChipa", limitations: null, reviewedAtMs: null };
}

/** A listing's photos in the seller's order. Older saves left them under a literal "media.photos" key: read both. */
export function photosOf(l: any): { path: string; src?: string; md5?: string | null; visualisation?: boolean }[] {
  const p = l?.media?.photos?.length ? l.media.photos : l?.["media.photos"];
  return Array.isArray(p) ? p.filter((x: any) => x?.path) : [];
}
/** The walk-around video, with the same older literal key. */
export const videoOf = (l: any): string | null => l?.media?.videoPath ?? l?.["media.videoPath"] ?? null;
export function cover(l: any): string | null { return publicUrl(photosOf(l)[0]?.path); }

/**
 * Public map position. The exact pin only for a verified seller who chose to show it; anything else (including older
 * listings saved before the pin rule) is rounded to the ~1 km area.
 */
export function publicPin(l: any): { pinned: boolean; gps: LatLng | null } {
  const g = l.gpsPublic;
  if (!isLatLng(g)) return { pinned: false, gps: null };
  const pinned = l.pinned === true && l.sellerVerified === true;
  return { pinned, gps: pinned ? { lat: Number(g.lat), lng: Number(g.lng) } : roundToArea(g) };
}

/** Card for feeds, lists, the map and comparisons. Distance (from the buyer's location) only for an exact pin. */
export function card(id: string, l: any, from?: LatLng | null) {
  const cat = l.category as Category;
  const pin = publicPin(l);
  const away = pin.pinned && from && pin.gps ? Math.round(km(from, pin.gps) * 10) / 10 : null;
  return { id, title: l.title, purpose: l.purpose, category: cat, categoryLabel: CATEGORY_LABEL[cat] ?? cat, priceMinor: l.priceMinor, currency: l.currency,
    priceText: money(l.priceMinor, l.currency), pricePeriod: l.purpose === "RENT" ? (l.rent?.period ?? "MONTH") : null, summary: specSummary(cat, l.specs ?? {}),
    town: l.town ?? null, suburb: l.suburb ?? null, province: l.province ?? null, countryCode: l.countryCode, gps: pin.gps, pinned: pin.pinned,
    distanceKm: away, distanceText: away != null ? distanceText(away) : null,
    coverUrl: cover(l), photos: photosOf(l).map((p) => publicUrl(p.path)), photoCount: photosOf(l).length,
    videoUrl: publicUrl(videoOf(l)), status: l.status, featured: (l.featuredUntilMs ?? 0) > now(),
    seller: { uid: l.sellerUid, name: l.sellerName, verified: l.sellerVerified === true }, docsReviewed: l.docReview?.status === "REVIEWED",
    acceptOffers: l.acceptOffers !== false, buyNow: l.purpose === "SALE" && l.buyNow !== false, publishedAtMs: l.publishedAtMs ?? null,
    bedrooms: l.specs?.bedrooms ?? null, bathrooms: l.specs?.bathrooms ?? null, facilities: l.facilities ?? [], developmentName: l.developmentName ?? null,
    servicesCount: (l.services ?? []).filter((s: Service) => s.active).length, views: l.views ?? 0, saves: l.saves ?? 0 };
}

export function servicesView(l: any) {
  return ((l.services ?? []) as Service[]).filter((s) => s.active).map((s) => ({ ...s, label: SERVICE_LABEL[s.kind] ?? s.name, priceText: servicePriceText(s, (m) => money(m, l.currency)) }));
}

export const interestLabel = (k: string | null | undefined) => (k ? INTEREST_LABEL[k] ?? k : null);

export function txnSummary(id: string, t: any) {
  return { id, number: t.number, kind: t.kind, listingId: t.listingId, title: t.listingTitle, status: t.status, priceMinor: t.priceMinor, receivedMinor: t.receivedMinor ?? 0,
    currency: t.currency, priceText: money(t.priceMinor, t.currency), receivedText: money(t.receivedMinor ?? 0, t.currency), balanceText: money(Math.max(0, t.priceMinor - (t.receivedMinor ?? 0)), t.currency),
    pct: t.priceMinor > 0 ? Math.floor(((t.receivedMinor ?? 0) / t.priceMinor) * 100) : 0, buyerName: t.buyerName, sellerName: t.sellerName, createdAtMs: t.createdAtMs,
    disputeOpen: t.disputeOpen === true, hold: t.hold ?? null, coverUrl: publicUrl(t.coverUrl), countryCode: t.countryCode };
}
