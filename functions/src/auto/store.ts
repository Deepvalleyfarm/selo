/**
 * Automotive module — Firestore references, configuration loading and the public/private views of each record.
 *
 * Collections (all server-only in firestore.rules; the app reads through callables so private fields never leave):
 *   autoConfig/main (+ /versions/{n})       countries, limits, commission, fees, timers (versioned, audited)
 *   dealers/{uid}                            Car Dealer / private seller profile and verification
 *   vehicles/{id}  (+ /private/main)         listing, media, advert, services · private: minimum price, VIN, plate
 *   vehicleThreads/{vehicleId}_{buyerUid}    enquiry + negotiation (+ /messages)
 *   vehicleQuotes/{id}                       purchase quotation (price lock, optional services)
 *   vehicleOrders/{id}                       parent purchase order (+ /payments/{reference}, /private/code, /acceptance/main)
 *   vehicleDisputes/{id} · vehicleReviews/{orderId} · vehicleInspections/{id} · vehicleRequests/{id} · vehicleSaves/{uid}_{vehicleId}
 *   vehicleServicePayables/{orderId}_{serviceId}   third-party service money owed after release (finance pays the provider)
 * Money uses the existing rails: escrow_ledger (HELD/RELEASED/REFUNDED), escrow_releases guards, sellerStats + ledgers
 * (Selo Ledger), payouts (refunds), platformRevenue, receipts.
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../config";
import { formatMoney } from "../country/commerce";
import { AUTO_DEFAULTS, autoWithDefaults, countryCfg, discountOf, LISTED, PHOTO_LABEL, SOURCE_LABEL, titleOf, type AutoConfig, type Source } from "./core";

export const A = {
  config: () => db.doc("autoConfig/main"),
  version: (n: number) => db.doc(`autoConfig/main/versions/${n}`),
  dealer: (uid: string) => db.doc(`dealers/${uid}`),
  dealers: () => db.collection("dealers"),
  vehicle: (id: string) => db.doc(`vehicles/${id}`),
  vehiclePrivate: (id: string) => db.doc(`vehicles/${id}/private/main`),
  vehicles: () => db.collection("vehicles"),
  thread: (id: string) => db.doc(`vehicleThreads/${id}`),
  threads: () => db.collection("vehicleThreads"),
  quote: (id: string) => db.doc(`vehicleQuotes/${id}`),
  order: (id: string) => db.doc(`vehicleOrders/${id}`),
  orders: () => db.collection("vehicleOrders"),
  payment: (orderId: string, ref: string) => db.doc(`vehicleOrders/${orderId}/payments/${ref}`),
  payments: (orderId: string) => db.collection(`vehicleOrders/${orderId}/payments`),
  code: (orderId: string) => db.doc(`vehicleOrders/${orderId}/private/code`),
  acceptance: (orderId: string) => db.doc(`vehicleOrders/${orderId}/acceptance/main`),
  dispute: (id: string) => db.doc(`vehicleDisputes/${id}`),
  disputes: () => db.collection("vehicleDisputes"),
  review: (orderId: string) => db.doc(`vehicleReviews/${orderId}`),
  reviews: () => db.collection("vehicleReviews"),
  inspection: (id: string) => db.doc(`vehicleInspections/${id}`),
  inspections: () => db.collection("vehicleInspections"),
  request: (id: string) => db.doc(`vehicleRequests/${id}`),
  requests: () => db.collection("vehicleRequests"),
  save: (uid: string, vehicleId: string) => db.doc(`vehicleSaves/${uid}_${vehicleId}`),
  saves: () => db.collection("vehicleSaves"),
  payable: (orderId: string, serviceId: string) => db.doc(`vehicleServicePayables/${orderId}_${serviceId}`),
};

let cache: { at: number; v: AutoConfig } | null = null;
export async function autoConfig(force = false): Promise<AutoConfig> {
  if (!force && cache && Date.now() - cache.at < 30_000) return cache.v;
  const s = await A.config().get();
  const v = autoWithDefaults(s.exists ? s.data() : AUTO_DEFAULTS);
  cache = { at: Date.now(), v };
  return v;
}
export const clearAutoCache = () => { cache = null; };

/** The country's currency: Zambia ZMW; elsewhere the activated country's local-commerce currency. */
export async function currencyFor(cc: string): Promise<string> {
  if (cc === "ZM") return "ZMW";
  const ctx = await (await import("../country/local")).localContext(cc);
  if (!ctx) throw new HttpsError("failed-precondition", "SeloNaChipa isn't open for car sales in this country yet.");
  return ctx.currency;
}
/** Listings and discovery switched on for the country. */
export async function countryOn(cc: string) {
  const c = await autoConfig();
  const x = countryCfg(c, cc);
  if (!x.enabled) throw new HttpsError("failed-precondition", "Car sales aren't open in this country yet.");
  return { cfg: c, country: x };
}

export const money = (minor: number, currency: string) => formatMoney(Math.round(minor), currency);
export const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
export function idOf(v: unknown, what = "id"): string {
  const s = String(v ?? "");
  if (!ID_RE.test(s)) throw new HttpsError("invalid-argument", `Invalid ${what}.`);
  return s;
}
export const text = (v: unknown, max = 500) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, max);
/** Short order id usable in payment references (no hyphens): VO + 8 characters. */
export const newOrderId = () => `VO${Array.from({ length: 8 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("")}`;
export const shortName = (full: unknown) => { const p = String(full ?? "").trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0] || "Buyer"; };

export function timeline(tx: Transaction | FirebaseFirestore.WriteBatch, orderId: string, event: string, by: string, extra: Record<string, unknown> = {}) {
  (tx as Transaction).set(db.collection(`vehicleOrders/${orderId}/timeline`).doc(), { event, by, ...extra, atMs: Date.now(), at: FieldValue.serverTimestamp() });
}

/** Public URL for a published file (listing-media is public-read; everything else is never exposed by URL). */
export function publicUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//.test(path)) return path;
  const bucket = process.env.STORAGE_BUCKET || process.env.FIREBASE_STORAGE_BUCKET || `${process.env.GCLOUD_PROJECT ?? "mabala-f2d65"}.appspot.com`;
  return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path.replace(/^\//, ""))}?alt=media`;
}

/* ------------------------------------------------------------------ views */

export function dealerBadge(d: any): { label: string; tone: "verified" | "individual" | "pending" | "none" } {
  if (!d) return { label: "", tone: "none" };
  if (d.status === "VERIFIED") return d.kind === "PRIVATE" ? { label: "Individual seller", tone: "individual" } : { label: "Verified dealer", tone: "verified" };
  if (d.status === "PENDING") return { label: "Verification pending", tone: "pending" };
  return { label: d.kind === "PRIVATE" ? "Individual seller" : "Unverified dealer", tone: "none" };
}
/** What any buyer may see about a seller (no documents, no owner ID numbers, no private phone if the seller hid it). */
export function dealerPublic(uid: string, d: any) {
  if (!d) return null;
  const r = d.rating ?? {};
  return { uid, name: d.businessName ?? d.contactName ?? "Seller", kind: d.kind, status: d.status, badge: dealerBadge(d), town: d.town ?? null, province: d.province ?? null,
    countryCode: d.countryCode, logoUrl: publicUrl(d.logoPath), coverUrl: publicUrl(d.coverPath), description: d.description ?? "", hours: d.hours ?? "", address: d.address ?? "",
    gps: d.gps ?? null, phone: d.showPhone === false ? null : d.phone ?? null, whatsapp: d.showPhone === false ? null : d.whatsapp ?? d.phone ?? null,
    rating: r.count ? { avg: Math.round((r.sum / r.count) * 10) / 10, count: r.count } : null, verifiedAtMs: d.verifiedAtMs ?? null,
    verificationNote: d.status === "VERIFIED" ? "Business documents checked by SeloNaChipa. This isn't a check of any car's mechanical condition." : null };
}

export const coverOf = (v: any): { url: string | null; enhanced: boolean } => {
  const e = v.ad?.status === "APPROVED" ? (v.media?.enhanced ?? []).find((x: any) => x?.url) : null;
  if (e) return { url: e.url, enhanced: true };
  const o = (v.media?.originals ?? [])[0];
  return { url: o ? publicUrl(o.path) : null, enhanced: false };
};

/** Search card. */
export function card(id: string, v: any, cfg: AutoConfig) {
  const c = countryCfg(cfg, v.countryCode);
  const d = discountOf(v.originalMinor, v.priceMinor, c.maxDiscountPct);
  const cov = coverOf(v);
  return { id, title: titleOf(v.specs), priceMinor: v.priceMinor, originalMinor: d.show ? v.originalMinor : null, discountPct: d.show ? d.pct : 0, currency: v.currency,
    priceText: money(v.priceMinor, v.currency), originalText: d.show ? money(v.originalMinor, v.currency) : null,
    summary: [v.specs.transmission === "Automatic" ? "Auto" : "Manual", v.specs.fuel, v.specs.engineCc ? `${(v.specs.engineCc / 1000).toFixed(1)} L` : null,
      `${Number(v.specs.mileageKm).toLocaleString("en-GB")} km`, v.specs.drivetrain].filter(Boolean).join(" · "),
    town: v.town, province: v.province, countryCode: v.countryCode, dealer: { uid: v.dealerUid, name: v.dealerName, verified: v.dealerVerified === true, kind: v.dealerKind },
    coverUrl: cov.url, coverEnhanced: cov.enhanced, photoCount: (v.media?.originals ?? []).length, priceLabel: v.priceIntel?.label ?? "INSUFFICIENT_DATA",
    negotiable: v.negotiable === true, status: v.status, publishedAtMs: v.publishedAtMs ?? null, specs: { year: v.specs.year, make: v.specs.make, model: v.specs.model, body: v.specs.body } };
}

/** Every fact with where it came from, for the detail page. */
export function facts(v: any) {
  const s = v.specs ?? {}, src = (v.sources ?? {}) as Record<string, Source>;
  const f = (key: string, label: string, value: unknown, fallback: Source = "SELLER") => {
    const has = value !== null && value !== undefined && value !== "";
    const source: Source = has ? (src[key] ?? fallback) : "NOT_PROVIDED";
    return { key, label, value: has ? String(value) : null, source, sourceLabel: SOURCE_LABEL[source] };
  };
  return [
    f("serviceHistory", "Service history", s.serviceHistory), f("accidentHistory", "Accident history", s.accidentHistory),
    f("previousOwners", "Previous owners", s.previousOwners), f("importCountry", "Imported from", [s.importCountry, s.importYear].filter(Boolean).join(" · ") || null),
    f("customs", "Customs clearance", s.customs), f("fitness", "Road fitness", s.fitness), f("insurance", "Insurance", s.insurance),
    f("defects", "Known defects (disclosed by seller)", s.defects), f("warranty", "Warranty", s.warranty),
  ];
}

export function mediaView(v: any) {
  return {
    originals: (v.media?.originals ?? []).map((m: any, i: number) => ({ url: publicUrl(m.path), path: m.path, slot: m.slot, label: `${i + 1} · ${PHOTO_LABEL[m.slot] ?? "Photo"}`, kind: "ORIGINAL" })),
    enhanced: v.ad?.status === "APPROVED" ? (v.media?.enhanced ?? []).filter((m: any) => m?.url).map((m: any) => ({ url: m.url, slot: m.slot, label: "AI-enhanced", kind: "AI_ENHANCED" })) : [],
    creatives: v.ad?.status === "APPROVED" ? v.ad?.creatives ?? null : null,
    video: v.media?.videoPath ? { url: publicUrl(v.media.videoPath), label: "Walkaround video (seller's own)" } : null,
    promo: v.media?.promo?.videoPath ? { url: publicUrl(v.media.promo.videoPath), poster: v.media.promo.posterPath ? publicUrl(v.media.promo.posterPath) : null,
      label: "Dealer's video ad (made with Selo AI Studio from the dealer's photos)" } : null,
  };
}

/** VIN shown to buyers only as its last 6 characters until they have an order; the full VIN only with an order. */
export const maskVin = (vin: string | null | undefined, full: boolean) => !vin ? null : full ? vin : `•••••••••••${vin.slice(-6)}`;

export const isListed = (s: string) => (LISTED as string[]).includes(s);
