/**
 * International size systems for fashion listings (pure data). A size label only means something together with its
 * system: "8" is a UK women's dress size, a US men's shoe size or an age. Admins can add systems from the back office
 * (platformConfig/fashion.sizeSystems); these are the built-in ones.
 *
 * Conversions between systems are approximate and differ by brand; the seller's own chart takes priority.
 */

export type SizeKind = "alpha" | "numeric" | "waist" | "collar" | "chest" | "suit" | "age" | "baby" | "shoe" | "one_size" | "custom";
export type Audience = "men" | "women" | "unisex" | "boys" | "girls" | "children" | "babies" | "newborns";

export interface SizeSystem {
  id: string;
  label: string;
  kind: SizeKind;
  /** Who it's for; empty = anyone. */
  audiences: Audience[];
  /** The sizes, in display order. Empty for "custom" (the seller types their own labels). */
  sizes: string[];
  /** Footwear: foot length in cm per size (for the size guide), where a standard table exists. */
  footCm?: Record<string, number>;
  note?: string;
}

const range = (from: number, to: number, step = 1, fmt: (n: number) => string = (n) => String(n)) => {
  const out: string[] = [];
  for (let n = from; n <= to + 1e-9; n = Math.round((n + step) * 10) / 10) out.push(fmt(n));
  return out;
};
const half = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const ALPHA = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "3XL", "4XL", "5XL", "6XL", "7XL", "8XL"];
const ALPHA_RANGES = ["XS/S", "S/M", "M/L", "L/XL", "XL/XXL"];
const ADULT: Audience[] = ["men", "women", "unisex"];

/** Adult shoes: approximate foot length (cm) for UK sizes, used for the size guide only. */
const ukAdultCm = (uk: number) => Math.round((uk * 0.847 + 18.4) * 10) / 10;

export const DEFAULT_SIZE_SYSTEMS: SizeSystem[] = [
  { id: "alpha", label: "International (XXS–8XL)", kind: "alpha", audiences: ADULT, sizes: [...ALPHA, ...ALPHA_RANGES] },
  { id: "one_size", label: "One size", kind: "one_size", audiences: [], sizes: ["One size"] },
  { id: "custom", label: "Manufacturer's own sizes", kind: "custom", audiences: [], sizes: [], note: "Type the labels exactly as on the product." },
  // Women's clothing
  { id: "women_us", label: "Women · US", kind: "numeric", audiences: ["women"], sizes: ["00", "0", ...range(2, 30, 2)] },
  { id: "women_uk", label: "Women · UK", kind: "numeric", audiences: ["women"], sizes: range(4, 32, 2) },
  { id: "women_eu", label: "Women · EU", kind: "numeric", audiences: ["women"], sizes: range(30, 58, 2) },
  { id: "women_it", label: "Women · Italy", kind: "numeric", audiences: ["women"], sizes: range(36, 64, 2) },
  { id: "women_fr", label: "Women · France", kind: "numeric", audiences: ["women"], sizes: range(32, 60, 2) },
  { id: "women_petite", label: "Women · Petite (US)", kind: "numeric", audiences: ["women"], sizes: ["00P", "0P", ...range(2, 16, 2, (n) => `${n}P`)] },
  { id: "women_plus", label: "Women · Plus (US)", kind: "numeric", audiences: ["women"], sizes: ["0X", "1X", "2X", "3X", "4X", "5X", "6X", ...range(14, 32, 2, (n) => `${n}W`)] },
  // Men's clothing
  { id: "men_waist", label: "Men · Trousers waist (inches)", kind: "waist", audiences: ["men"], sizes: range(26, 54, 1) },
  { id: "men_waist_inseam", label: "Men · Waist × inseam (inches)", kind: "waist", audiences: ["men"],
    sizes: range(28, 44, 2).flatMap((w) => ["30", "32", "34"].map((l) => `${w}x${l}`)) },
  { id: "men_collar", label: "Men · Shirt collar (inches)", kind: "collar", audiences: ["men"], sizes: range(14, 20, 0.5, half) },
  { id: "men_collar_cm", label: "Men · Shirt collar (cm)", kind: "collar", audiences: ["men"], sizes: range(36, 50, 1) },
  { id: "men_chest", label: "Men · Chest (inches)", kind: "chest", audiences: ["men"], sizes: range(34, 60, 2) },
  { id: "men_suit", label: "Men · Suit jacket (UK/US)", kind: "suit", audiences: ["men"],
    sizes: range(34, 56, 2).flatMap((n) => [`${n}S`, `${n}R`, `${n}L`]) },
  { id: "men_suit_eu", label: "Men · Suit jacket (EU)", kind: "suit", audiences: ["men"], sizes: range(44, 66, 2) },
  // Children and babies
  { id: "baby_months", label: "Baby (preemie–24 months)", kind: "baby", audiences: ["babies", "newborns", "children"],
    sizes: ["Preemie", "Newborn", "0-3M", "3-6M", "6-9M", "9-12M", "12-18M", "18-24M"] },
  { id: "baby_cm", label: "Baby · Height (cm)", kind: "baby", audiences: ["babies", "newborns"], sizes: ["44", "50", "56", "62", "68", "74", "80", "86", "92"] },
  { id: "toddler", label: "Toddler (2T–5T)", kind: "age", audiences: ["children", "boys", "girls"], sizes: ["2T", "3T", "4T", "5T"] },
  { id: "kids_age", label: "Children · Age (2–16 years)", kind: "age", audiences: ["children", "boys", "girls"], sizes: range(2, 16, 1, (n) => `${n} yrs`) },
  { id: "kids_cm", label: "Children · Height (cm, EU)", kind: "age", audiences: ["children", "boys", "girls"], sizes: range(92, 176, 6) },
  // Footwear — separate tables for men, women, children and infants (never one table for everyone).
  { id: "shoe_uk_adult", label: "Shoes · UK (adult)", kind: "shoe", audiences: ADULT, sizes: range(2, 15, 0.5, half),
    footCm: Object.fromEntries(range(2, 15, 0.5).map((n) => [half(Number(n)), ukAdultCm(Number(n))])) },
  { id: "shoe_us_men", label: "Shoes · US men", kind: "shoe", audiences: ["men", "unisex"], sizes: range(4, 16, 0.5, half) },
  { id: "shoe_us_women", label: "Shoes · US women", kind: "shoe", audiences: ["women", "unisex"], sizes: range(4, 13, 0.5, half) },
  { id: "shoe_eu_adult", label: "Shoes · EU (adult)", kind: "shoe", audiences: ADULT, sizes: range(34, 50, 0.5, half) },
  { id: "shoe_jp_cm", label: "Shoes · Japan / cm", kind: "shoe", audiences: [], sizes: range(10, 32, 0.5, half) },
  { id: "shoe_mondopoint", label: "Shoes · Mondopoint (mm)", kind: "shoe", audiences: [], sizes: range(100, 320, 5) },
  { id: "shoe_uk_kids", label: "Shoes · UK children", kind: "shoe", audiences: ["children", "boys", "girls"], sizes: [...range(4, 13.5, 0.5, (n) => `${half(n)} child`), ...range(1, 6, 0.5, (n) => `${half(n)} youth`)] },
  { id: "shoe_us_kids", label: "Shoes · US children", kind: "shoe", audiences: ["children", "boys", "girls"], sizes: [...range(5, 13.5, 0.5, (n) => `${half(n)}C`), ...range(1, 7, 0.5, (n) => `${half(n)}Y`)] },
  { id: "shoe_eu_kids", label: "Shoes · EU children", kind: "shoe", audiences: ["children", "boys", "girls"], sizes: range(20, 39, 1) },
  { id: "shoe_infant", label: "Shoes · Infant / baby", kind: "shoe", audiences: ["babies", "newborns"],
    sizes: ["0-3M", "3-6M", "6-12M", "12-18M", "18-24M", ...range(0, 7, 0.5, (n) => `UK ${half(n)} infant`)] },
];

/** Built-in systems plus the ones an admin added (same id replaces; an admin can't remove "custom" or "one_size"). */
export function sizeSystems(extra: unknown): SizeSystem[] {
  const out = new Map(DEFAULT_SIZE_SYSTEMS.map((s) => [s.id, s]));
  for (const s of Array.isArray(extra) ? extra : []) {
    const c = cleanSizeSystem(s);
    if (c && c.id !== "custom" && c.id !== "one_size") out.set(c.id, c);
  }
  return [...out.values()];
}

/** Admin-supplied system: id, label, kind and sizes, cleaned. Returns null when unusable. */
export function cleanSizeSystem(raw: any): SizeSystem | null {
  const id = String(raw?.id ?? "").trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40);
  const label = String(raw?.label ?? "").trim().slice(0, 60);
  const sizes = [...new Set((Array.isArray(raw?.sizes) ? raw.sizes : []).map((x: unknown) => String(x).trim().slice(0, 20)).filter(Boolean))].slice(0, 200) as string[];
  const kinds: SizeKind[] = ["alpha", "numeric", "waist", "collar", "chest", "suit", "age", "baby", "shoe", "one_size", "custom"];
  const kind = kinds.includes(raw?.kind) ? raw.kind as SizeKind : "custom";
  if (!id || !label || (kind !== "custom" && !sizes.length)) return null;
  const aud: Audience[] = ["men", "women", "unisex", "boys", "girls", "children", "babies", "newborns"];
  return { id, label, kind, sizes, audiences: (Array.isArray(raw?.audiences) ? raw.audiences : []).filter((a: any) => aud.includes(a)) };
}
