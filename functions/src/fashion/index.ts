/**
 * Fashion (Phase 1): size systems, variant inventory on listings, and the Fashion switch.
 *
 *   platformConfig/fashion          { enabled, sizeSystems[] }  (Super Admin; off until switched on)
 *   listings/{id}.variants[]        colour × size stock lines (see variants.ts)
 *   listings/{id}.fashion           audience, product type, brand, material… (seller-confirmed)
 *   listings/{id}/inventoryLog/{id} every variant or stock change (who, before, after)
 *
 * Checkout (escrow.ts) prices and checks each line against its variant; stock moves per variant on payment and refund
 * (listings.adjustStock), the same rule as products without sizes.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { audit, requireAdmin, requireUser, str } from "../util";
import { cleanSizeSystem, sizeSystems, type Audience } from "./sizes";
import { cleanVariants, variantSummary } from "./variants";

const CFG = "platformConfig/fashion";
export const TEMPLATE_IDS = ["fx_premium_catalogue", "fx_luxury", "fx_mens", "fx_womens", "fx_kids", "fx_baby", "fx_sneakers", "fx_office", "fx_street", "fx_active",
  "fx_african", "fx_occasion", "fx_seasonal", "fx_sale", "fx_sets"];
const DEPTS = ["clothing", "footwear", "accessories"] as const;

export async function fashionConfig() {
  const d = (await db.doc(CFG).get()).data() ?? {};
  const extraTypes = (d.productTypes ?? {}) as Record<string, string[]>;
  const { FASHION_TYPES } = await import("./ai-rules");
  return { enabled: d.enabled === true, systems: sizeSystems(d.sizeSystems), extra: Array.isArray(d.sizeSystems) ? d.sizeSystems : [],
    aiDailyLimit: Math.max(1, Math.min(500, Number(d.aiDailyLimit ?? 30))), maxPhotos: Math.max(1, Math.min(10, Number(d.maxPhotos ?? 8))),
    extraTypes: Object.fromEntries(DEPTS.map((k) => [k, Array.isArray(extraTypes[k]) ? extraTypes[k] : []])) as Record<string, string[]>,
    productTypes: Object.fromEntries(DEPTS.map((k) => [k, [...new Set([...FASHION_TYPES[k], ...(Array.isArray(extraTypes[k]) ? extraTypes[k] : [])])]])) as Record<string, string[]>,
    disabledTemplates: (Array.isArray(d.disabledTemplates) ? d.disabledTemplates : []).filter((t: unknown) => TEMPLATE_IDS.includes(String(t))) as string[] };
}

const AUDIENCES: Audience[] = ["men", "women", "unisex", "boys", "girls", "children", "babies", "newborns"];
const DEPARTMENTS = ["clothing", "footwear", "accessories"];
const txt = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "") || null;

/** Fashion attributes the seller confirmed. Brand and material are only stored as the seller entered or confirmed them. */
export function cleanFashion(raw: any) {
  const audience = AUDIENCES.includes(raw?.audience) ? raw.audience : null;
  const department = DEPARTMENTS.includes(raw?.department) ? raw.department : null;
  const list = (v: unknown, max: number) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).trim().toLowerCase().slice(0, 30)).filter(Boolean))].slice(0, max);
  return { audience, department, productType: txt(raw?.productType, 60), brand: txt(raw?.brand, 40), material: txt(raw?.material, 60),
    style: list(raw?.style, 6), occasion: list(raw?.occasion, 6), fit: txt(raw?.fit, 30),
    sizeChart: Array.isArray(raw?.sizeChart) ? raw.sizeChart.slice(0, 40).map((r: any) => ({ size: String(r?.size ?? "").slice(0, 20),
      measurements: Object.fromEntries(Object.entries(r?.measurements ?? {}).slice(0, 10).map(([k, v]) => [String(k).slice(0, 24), String(v).slice(0, 24)])) })) : [] };
}

/** Size systems (built-in plus admin-added) and whether Fashion is switched on. Any signed-in user. */
export const fashion_sizeSystems = onCall(async (req) => {
  const { uid, role } = requireUser(req) as { uid: string; role?: string };
  // Sellers opening the studio: get their drafts written while they choose photos and options (prepare.ts).
  const opened = role === "SELLER" ? import("./prepare").then((m) => m.studioOpened(uid)).catch(() => undefined) : null;
  const [c] = await Promise.all([fashionConfig(), opened]);
  const { COLOUR_PALETTE, suggestSystems } = await import("./sizes");
  // Suggested size systems per product type and audience, so the app can offer the right ones first.
  const typeSystems: Record<string, Record<string, string[]>> = {};
  for (const [dept, types] of Object.entries(c.productTypes)) for (const t of types)
    typeSystems[t] = Object.fromEntries(["", ...AUDIENCES].map((a) => [a || "any", suggestSystems(c.systems, t, a || null, dept)]));
  return { enabled: c.enabled, systems: c.systems, productTypes: c.productTypes, disabledTemplates: c.disabledTemplates, maxPhotos: c.maxPhotos, colours: COLOUR_PALETTE, typeSystems };
});

/** Seller (or the listing's agent) sets the sizes, colours, stock, SKUs and prices, and the fashion attributes. */
export const seller_listingVariants_save = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const id = str(req.data?.listingId, "listing");
  const cfg = await fashionConfig();
  if (!cfg.enabled) throw new HttpsError("failed-precondition", "Sizes and colours aren't switched on yet.");
  let variants;
  try { variants = cleanVariants(req.data?.variants, cfg.systems); } catch (e) { throw new HttpsError("invalid-argument", (e as Error).message); }
  const fashion = req.data?.fashion ? cleanFashion(req.data.fashion) : undefined;
  const ref = db.doc(`listings/${id}`);
  const before = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    if (!cur || (cur.sellerUid !== uid && cur.agentUid !== uid)) throw new HttpsError("not-found", "Listing not found.");
    if (cur.origin) throw new HttpsError("failed-precondition", "Partner products keep the sizes their platform sends.");
    const sum = variantSummary(variants);
    tx.update(ref, { variants, ...sum, ...(fashion ? { fashion, category: "Fashion" } : {}), updatedAt: FieldValue.serverTimestamp() });
    tx.set(ref.collection("inventoryLog").doc(), { by: uid, action: "variants.save", before: cur.variants ?? null, after: variants,
      stockBefore: cur.stock ?? null, stockAfter: sum.stock, at: FieldValue.serverTimestamp() });
    return cur;
  });
  return { ok: true, variants, ...variantSummary(variants), had: Array.isArray(before.variants) ? before.variants.length : 0 };
});

/** Back office: switch Fashion on/off and add size systems (Super Admin, audited). */
export const admin_fashionConfig_save = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const cur = await fashionConfig();
  const next: Record<string, unknown> = {};
  if (typeof req.data?.enabled === "boolean") next.enabled = req.data.enabled;
  if (req.data?.aiDailyLimit !== undefined) {
    const n = Math.round(Number(req.data.aiDailyLimit));
    if (!Number.isFinite(n) || n < 1 || n > 500) throw new HttpsError("invalid-argument", "The daily AI limit must be between 1 and 500.");
    next.aiDailyLimit = n;
  }
  if (req.data?.maxPhotos !== undefined) {
    const n = Math.round(Number(req.data.maxPhotos));
    if (!Number.isFinite(n) || n < 1 || n > 10) throw new HttpsError("invalid-argument", "Photos per listing must be between 1 and 10.");
    next.maxPhotos = n;
  }
  if (req.data?.productTypes && typeof req.data.productTypes === "object") {
    next.productTypes = Object.fromEntries(DEPTS.map((k) => [k, [...new Set((Array.isArray(req.data.productTypes[k]) ? req.data.productTypes[k] : [])
      .map((t: unknown) => String(t).trim().replace(/\s+/g, " ").slice(0, 40)).filter(Boolean))].slice(0, 40)]));
  }
  if (Array.isArray(req.data?.disabledTemplates)) {
    const bad = req.data.disabledTemplates.find((t: unknown) => !TEMPLATE_IDS.includes(String(t)));
    if (bad) throw new HttpsError("invalid-argument", `Unknown template ${bad}.`);
    if (req.data.disabledTemplates.length >= TEMPLATE_IDS.length) throw new HttpsError("invalid-argument", "Keep at least one fashion template on.");
    next.disabledTemplates = [...new Set(req.data.disabledTemplates.map(String))];
  }
  if (Array.isArray(req.data?.sizeSystems)) {
    const cleaned = req.data.sizeSystems.map(cleanSizeSystem);
    const bad = cleaned.findIndex((s: unknown) => !s);
    if (bad >= 0) throw new HttpsError("invalid-argument", `Size system ${bad + 1} needs an id, a name and its sizes.`);
    next.sizeSystems = cleaned;
  }
  await db.doc(CFG).set({ ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email }, { merge: true });
  await audit(a, "fashion.config", CFG, { enabled: cur.enabled, sizeSystems: cur.extra }, next, req.rawRequest?.ip);
  return { ok: true, ...(await fashionConfig()) };
});

/**
 * Back office: Fashion at a glance — live fashion listings, sizes/stock, sales in the last 30 days, AI usage and
 * failures, stock shortfalls and the newest listings for moderation (admin_moderateListing pauses/removes them).
 */
export const admin_fashionOverview = onCall(async (req) => {
  requireAdmin(req, "operations", "moderator", "finance");
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [live, runs, fails, shorts, orders] = await Promise.all([
    db.collection("listings").where("status", "==", "live").where("category", "==", "Fashion").orderBy("publishedAt", "desc").limit(500).get(),
    db.collection("fashionAiRuns").where("at", ">=", since).limit(5000).get(),
    db.collection("fashionAiRuns").where("ok", "==", false).orderBy("at", "desc").limit(30).get(),
    db.collection("stockShortfalls").orderBy("at", "desc").limit(30).get(),
    db.collection("orders").where("createdAt", ">=", since).limit(5000).get(),
  ]);
  const ls = live.docs.map((d) => d.data());
  const paid = orders.docs.filter((o) => !["INITIATED", "CANCELLED", "REFUNDED"].includes(o.get("state")));
  let units = 0, salesNgwee = 0;
  for (const o of paid) for (const it of (o.get("items") ?? []) as any[]) if (it.category === "Fashion") { units += Number(it.qty ?? 0); salesNgwee += Number(it.lineNgwee ?? 0); }
  const cfg = await fashionConfig();
  const byKind = (k: string) => { const r = runs.docs.filter((d) => d.get("kind") === k); return { total: r.length, failed: r.filter((d) => d.get("ok") === false).length }; };
  return {
    config: { enabled: cfg.enabled, aiDailyLimit: cfg.aiDailyLimit, maxPhotos: cfg.maxPhotos, extraTypes: cfg.extraTypes, disabledTemplates: cfg.disabledTemplates,
      customSystems: cfg.extra, builtInSystems: cfg.systems.filter((x) => !cfg.extra.some((e: any) => e?.id === x.id)).map((x) => ({ id: x.id, label: x.label, kind: x.kind, sizes: x.sizes.length })) },
    listings: { live: ls.length, withSizes: ls.filter((l) => Array.isArray(l.variants) && l.variants.length).length, unitsInStock: ls.reduce((s, l) => s + (Array.isArray(l.variants) ? l.variants.reduce((a: number, v: any) => a + Number(v.stock ?? 0), 0) : 0), 0),
      aiApproved: ls.filter((l) => l.aiApprovedAt).length },
    sales30d: { orders: paid.filter((o) => ((o.get("items") ?? []) as any[]).some((it) => it.category === "Fashion")).length, units, salesNgwee },
    ai30d: { analyse: byKind("analyse"), enhance: byKind("enhance") },
    failures: fails.docs.map((d) => ({ id: d.id, kind: d.get("kind"), uid: String(d.get("uid") ?? "").slice(0, 10), listingId: d.get("listingId"), error: d.get("error"), at: d.get("at")?.toMillis?.() ?? null })),
    shortfalls: shorts.docs.map((d) => ({ id: d.id, ...d.data(), at: d.get("at")?.toMillis?.() ?? null })),
    recent: live.docs.slice(0, 40).map((d) => ({ id: d.id, title: d.get("title"), sellerName: d.get("sellerName") ?? "", priceNgwee: d.get("priceNgwee"), audience: d.get("fashion.audience") ?? null,
      productType: d.get("fashion.productType") ?? null, sizes: (d.get("variants") ?? []).length, stock: d.get("stock") ?? null, aiApproved: !!d.get("aiApprovedAt"), status: d.get("status") })),
  };
});

/* ------------------------------------------------------------------ collections */

/**
 * Seller collections ("Summer Collection", "Men's Office Wear"): a named group of the seller's own listings, shown
 * together to buyers and used for one advert. Each product keeps its own price, sizes and stock.
 *   sellerCollections/{id}  { sellerUid, sellerName, name, listingIds, countryCode, updatedAt }
 */
export const seller_collection_save = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const name = String(req.data?.name ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  if (name.length < 3) throw new HttpsError("invalid-argument", "Give the collection a name (e.g. Summer Collection).");
  const ids = [...new Set((Array.isArray(req.data?.listingIds) ? req.data.listingIds : []).map(String))].slice(0, 60) as string[];
  if (!ids.length) throw new HttpsError("invalid-argument", "Choose at least one product.");
  const docs = await db.getAll(...ids.map((i) => db.doc(`listings/${i}`)));
  if (docs.some((d) => !d.exists || (d.get("sellerUid") !== uid && d.get("agentUid") !== uid))) throw new HttpsError("permission-denied", "A collection can only hold your own products.");
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const id = typeof req.data?.id === "string" && req.data.id ? req.data.id : null;
  const ref = id ? db.doc(`sellerCollections/${id}`) : db.collection("sellerCollections").doc();
  if (id) { const cur = (await ref.get()).data(); if (!cur || cur.sellerUid !== uid) throw new HttpsError("not-found", "Collection not found."); }
  await ref.set({ sellerUid: uid, sellerName: u.storeName ?? u.fullName ?? "", name, listingIds: ids, countryCode: String(u.countryCode ?? "ZM"), updatedAt: FieldValue.serverTimestamp(),
    ...(id ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
  return { id: ref.id, name, listingIds: ids };
});

export const seller_collection_delete = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const ref = db.doc(`sellerCollections/${str(req.data?.id, "collection")}`);
  const cur = (await ref.get()).data();
  if (!cur || cur.sellerUid !== uid) throw new HttpsError("not-found", "Collection not found.");
  await ref.delete();
  return { ok: true };
});

/** The seller's own collections (seller app). */
export const seller_collections = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const s = await db.collection("sellerCollections").where("sellerUid", "==", uid).limit(50).get();
  return { collections: s.docs.map((d) => ({ id: d.id, name: d.get("name"), listingIds: d.get("listingIds") ?? [] })) };
});

/** Buyers: newest collections in their country that still have live products (for the Fashion hub). */
export const fashion_collections = onCall(async (req) => {
  const { uid } = requireUser(req);
  const cc = String((await db.doc(`users/${uid}`).get()).get("countryCode") ?? "ZM");
  const s = await db.collection("sellerCollections").where("countryCode", "==", cc).orderBy("updatedAt", "desc").limit(20).get();
  return { collections: s.docs.map((d) => ({ id: d.id, name: d.get("name"), sellerName: d.get("sellerName") ?? "", count: (d.get("listingIds") ?? []).length })) };
});
