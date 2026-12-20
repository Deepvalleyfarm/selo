/**
 * Fashion hub for buyers (Phase 4): live Fashion listings in the buyer's country, filtered by department/audience,
 * product type, size and colour in stock, brand, price, material, style, occasion, location, availability and deals,
 * with facet counts for the filter sheet. The match rules are pure (unit-tested); the callable reads the newest
 * Fashion listings (index: status + category + publishedAt) and filters in memory.
 */
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { publicListing } from "../discovery";
import { requireUser } from "../util";

export const SECTIONS: Record<string, { audiences?: string[]; department?: string; label: string }> = {
  men: { audiences: ["men", "unisex"], label: "Men's Fashion" },
  women: { audiences: ["women", "unisex"], label: "Women's Fashion" },
  boys: { audiences: ["boys", "children"], label: "Boys' Fashion" },
  girls: { audiences: ["girls", "children"], label: "Girls' Fashion" },
  children: { audiences: ["children", "boys", "girls"], label: "Children's Fashion" },
  baby: { audiences: ["babies", "newborns"], label: "Baby Fashion" },
  footwear: { department: "footwear", label: "Shoes & Footwear" },
  accessories: { department: "accessories", label: "Fashion Accessories" },
};

export interface FashionFilters {
  section?: string; productType?: string; size?: string; colour?: string; brand?: string; material?: string; style?: string; occasion?: string;
  minPrice?: number; maxPrice?: number; province?: string; district?: string; inStock?: boolean; discounted?: boolean;
  sort?: "newest" | "price_asc" | "price_desc";
}

const lc = (v: unknown) => String(v ?? "").trim().toLowerCase();

/** The lowest price a buyer can pay now: the cheapest in-stock size (or the product price), after the listing's discount. */
export function effectivePrice(l: any): number {
  const vs: any[] = Array.isArray(l.variants) ? l.variants.filter((v: any) => Number(v.stock) > 0) : [];
  const base = vs.length ? Math.min(...vs.map((v) => Number(v.priceNgwee ?? l.priceNgwee ?? 0))) : Number(l.priceNgwee ?? 0);
  if (Number(l.discountNgwee) > 0) return Math.max(0, base - Number(l.discountNgwee));
  if (Number(l.discountPct) > 0) return Math.round(base * (1 - Math.min(90, Number(l.discountPct)) / 100));
  return base;
}

export function matchFashion(l: any, f: FashionFilters): boolean {
  const fx = l.fashion ?? {};
  const sec = f.section ? SECTIONS[f.section] : undefined;
  if (sec?.audiences && !sec.audiences.includes(fx.audience)) return false;
  if (sec?.department && fx.department !== sec.department) return false;
  if (f.productType && lc(fx.productType) !== lc(f.productType)) return false;
  if (f.size && !(l.variantSizes ?? []).map(lc).includes(lc(f.size))) return false;
  if (f.colour && !(l.variantColours ?? []).map(lc).includes(lc(f.colour))) return false;
  // Size and colour together: that exact combination must be in stock (not black in M and red in L).
  if (f.size && f.colour && Array.isArray(l.variants) && !l.variants.some((v: any) => Number(v.stock) > 0 && lc(v.size) === lc(f.size) && lc(v.colour) === lc(f.colour))) return false;
  if (f.brand && lc(fx.brand) !== lc(f.brand)) return false;
  if (f.material && !lc(fx.material).includes(lc(f.material))) return false;
  const words = [...(fx.style ?? []), ...(fx.occasion ?? []), ...(l.tags ?? [])].map(lc);
  if (f.style && !words.includes(lc(f.style))) return false;
  if (f.occasion && !words.includes(lc(f.occasion))) return false;
  const price = effectivePrice(l);
  if (f.minPrice != null && price < f.minPrice) return false;
  if (f.maxPrice != null && price > f.maxPrice) return false;
  if (f.province && lc(l.province) !== lc(f.province)) return false;
  if (f.district && lc(l.district) !== lc(f.district)) return false;
  if (f.inStock && !(Number(l.stock ?? 99) > 0 && l.availability !== "Sold out")) return false;
  if (f.discounted && !(Number(l.discountPct) > 0 || Number(l.discountNgwee) > 0 || (l.promo && (l.promo.endsAt == null || l.promo.endsAt > Date.now())))) return false;
  return true;
}

/** Counts for the filter sheet, from the listings matching everything except the facet itself would be ideal; kept simple: from the section. */
export function facets(ls: any[]) {
  const count = (vals: string[][]) => {
    const m = new Map<string, number>();
    for (const vs of vals) for (const v of new Set(vs.filter(Boolean))) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([value, n]) => ({ value, n }));
  };
  return {
    sizes: count(ls.map((l) => l.variantSizes ?? [])), colours: count(ls.map((l) => l.variantColours ?? [])),
    productTypes: count(ls.map((l) => [l.fashion?.productType ?? ""])), brands: count(ls.map((l) => [l.fashion?.brand ?? ""])),
    materials: count(ls.map((l) => [l.fashion?.material ?? ""])),
    prices: ls.length ? { min: Math.min(...ls.map(effectivePrice)), max: Math.max(...ls.map(effectivePrice)) } : null,
  };
}

export function cleanFilters(raw: any): FashionFilters {
  const s = (v: unknown, n = 40) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);
  const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? undefined : Math.max(0, Math.round(Number(v))));
  const section = s(raw?.section, 20);
  return { section: section && SECTIONS[section] ? section : undefined, productType: s(raw?.productType, 60), size: s(raw?.size, 20), colour: s(raw?.colour, 30),
    brand: s(raw?.brand), material: s(raw?.material, 60), style: s(raw?.style, 30), occasion: s(raw?.occasion, 30), minPrice: num(raw?.minPrice), maxPrice: num(raw?.maxPrice),
    province: s(raw?.province), district: s(raw?.district), inStock: raw?.inStock === true, discounted: raw?.discounted === true,
    sort: ["newest", "price_asc", "price_desc"].includes(raw?.sort) ? raw.sort : "newest" };
}

const SCAN = 400, PAGE = 24;

/** Buyers: the Fashion hub page. Returns cards (public fields), facet counts and the next page offset. */
export const fashion_browse = onCall(async (req) => {
  const { uid } = requireUser(req);
  const f = cleanFilters(req.data ?? {});
  const offset = Math.max(0, Math.min(SCAN, Math.round(Number(req.data?.offset ?? 0)) || 0));
  const cc = String((await db.doc(`users/${uid}`).get()).get("countryCode") ?? "ZM");
  // A seller collection: exactly its products (still live, same country), in the seller's order.
  const collectionId = typeof req.data?.collectionId === "string" && req.data.collectionId ? req.data.collectionId : null;
  let docs: FirebaseFirestore.DocumentSnapshot[];
  if (collectionId) {
    const c = (await db.doc(`sellerCollections/${collectionId}`).get()).data();
    if (!c) throw new HttpsError("not-found", "That collection is no longer available.");
    docs = (await db.getAll(...(c.listingIds as string[]).slice(0, 60).map((i) => db.doc(`listings/${i}`)))).filter((d) => d.exists && d.get("status") === "live");
  } else {
    docs = (await db.collection("listings").where("status", "==", "live").where("category", "==", "Fashion").orderBy("publishedAt", "desc").limit(SCAN).get()
      .catch(() => { throw new HttpsError("unavailable", "Couldn't load fashion right now. Try again."); })).docs;
  }
  const all = docs.filter((d) => String(d.get("countryCode") ?? "ZM") === cc && !d.get("origin"));
  const inSection = all.filter((d) => matchFashion(d.data()!, { section: f.section }));
  const matched = all.filter((d) => matchFashion(d.data()!, f));
  if (f.sort === "price_asc") matched.sort((a, b) => effectivePrice(a.data()!) - effectivePrice(b.data()!));
  if (f.sort === "price_desc") matched.sort((a, b) => effectivePrice(b.data()!) - effectivePrice(a.data()!));
  const page = matched.slice(offset, offset + PAGE);
  return { items: page.map((d) => ({ ...publicListing(d), fromNgwee: effectivePrice(d.data()!) })), total: matched.length,
    nextOffset: offset + PAGE < matched.length ? offset + PAGE : null, facets: facets(inSection.map((d) => d.data()!)),
    sections: Object.entries(SECTIONS).map(([id, s]) => ({ id, label: s.label })) };
});
