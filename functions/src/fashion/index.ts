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
export async function fashionConfig() {
  const d = (await db.doc(CFG).get()).data() ?? {};
  return { enabled: d.enabled === true, systems: sizeSystems(d.sizeSystems), extra: Array.isArray(d.sizeSystems) ? d.sizeSystems : [] };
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
  requireUser(req);
  const c = await fashionConfig();
  return { enabled: c.enabled, systems: c.systems };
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
