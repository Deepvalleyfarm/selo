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
  // Women: trouser and jeans waist, bras
  { id: "women_waist", label: "Women · Trousers & jeans waist (inches)", kind: "waist", audiences: ["women"], sizes: range(24, 40, 1, (n) => `W${n}`) },
  { id: "bra_uk", label: "Bras · UK / US (band + cup)", kind: "chest", audiences: ["women", "girls"],
    sizes: range(28, 46, 2).flatMap((b) => ["AA", "A", "B", "C", "D", "DD", "E", "F", "FF", "G", "GG", "H"].map((c) => `${b}${c}`)) },
  { id: "bra_eu", label: "Bras · EU (band + cup)", kind: "chest", audiences: ["women", "girls"],
    sizes: range(60, 110, 5).flatMap((b) => ["AA", "A", "B", "C", "D", "E", "F", "G", "H"].map((c) => `${b}${c}`)) },
  // Children: letter sizes as printed on most children's clothing
  { id: "kids_alpha", label: "Children · Letter sizes (XS–XXL)", kind: "alpha", audiences: ["children", "boys", "girls"],
    sizes: ["XS (4-5 yrs)", "S (6-7 yrs)", "M (8-9 yrs)", "L (10-11 yrs)", "XL (12-13 yrs)", "XXL (14-15 yrs)"] },
  // Accessories
  { id: "hat_alpha", label: "Hats & caps · S–XL", kind: "alpha", audiences: [], sizes: ["XS", "S", "M", "L", "XL", "XXL", "S/M", "L/XL", "Adjustable"] },
  { id: "hat_cm", label: "Hats · Head size (cm)", kind: "numeric", audiences: [], sizes: range(44, 64, 1) },
  { id: "belt_cm", label: "Belts · Length (cm)", kind: "waist", audiences: [], sizes: range(65, 140, 5) },
  { id: "belt_in", label: "Belts · Waist (inches)", kind: "waist", audiences: [], sizes: range(26, 54, 2) },
  { id: "socks_adult", label: "Socks · Adult (UK shoe size)", kind: "shoe", audiences: ["men", "women", "unisex"], sizes: ["UK 3-5", "UK 4-7", "UK 6-8", "UK 7-11", "UK 9-12", "UK 12-14"] },
  { id: "socks_kids", label: "Socks · Children (UK shoe size)", kind: "shoe", audiences: ["children", "boys", "girls", "babies"],
    sizes: ["0-6M", "6-12M", "UK 3-5.5 child", "UK 6-8.5 child", "UK 9-12 child", "UK 12.5-3.5"] },
  { id: "ring_us", label: "Rings · US / Canada", kind: "numeric", audiences: [], sizes: range(3, 14, 0.5, half) },
  { id: "ring_uk", label: "Rings · UK / Australia", kind: "numeric", audiences: [],
    sizes: ["F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z"] },
];

/**
 * Size systems to offer first for each product type (in order). The app shows the ones that fit who the product is
 * for (a "Dresses" listing for girls gets the children's systems), and keeps every other system one tap away.
 */
const SHOES_ADULT = ["shoe_uk_adult", "shoe_eu_adult", "shoe_us_men", "shoe_us_women"], SHOES_KIDS = ["shoe_uk_kids", "shoe_eu_kids", "shoe_us_kids"];
const KIDS = ["kids_age", "kids_alpha", "kids_cm", "toddler", "baby_months"];
export const TYPE_SYSTEMS: Record<string, string[]> = {
  "T-shirts & tops": ["alpha", "women_uk", "women_us", ...KIDS],
  "Shirts & blouses": ["alpha", "men_collar", "men_collar_cm", "women_uk", "women_us", "women_eu", ...KIDS],
  "Dresses": ["women_uk", "women_us", "women_eu", "alpha", "women_plus", "women_petite", ...KIDS],
  "Skirts": ["women_uk", "women_us", "women_eu", "alpha", "women_waist", ...KIDS],
  "Trousers & pants": ["men_waist", "men_waist_inseam", "women_waist", "women_uk", "women_us", "alpha", ...KIDS],
  "Jeans & denim": ["men_waist_inseam", "men_waist", "women_waist", "women_uk", "women_us", "alpha", ...KIDS],
  "Shorts": ["alpha", "men_waist", "women_uk", "women_waist", ...KIDS],
  "Jackets & coats": ["alpha", "men_chest", "men_suit", "women_uk", "women_us", "women_eu", ...KIDS],
  "Hoodies & sweaters": ["alpha", "women_uk", ...KIDS],
  "Suits & formal wear": ["men_suit", "men_suit_eu", "men_chest", "men_collar", "women_uk", "women_us", "women_eu", ...KIDS],
  "Tracksuits & sportswear": ["alpha", "women_uk", ...KIDS],
  "Leggings": ["alpha", "women_uk", "women_us", ...KIDS],
  "Underwear & lingerie": ["alpha", "bra_uk", "bra_eu", "men_waist", "women_uk", ...KIDS],
  "Nightwear & pyjamas": ["alpha", "women_uk", ...KIDS, "baby_cm"],
  "Swimwear": ["alpha", "women_uk", "women_us", "bra_uk", ...KIDS],
  "Traditional & cultural clothing": ["alpha", "women_uk", "women_us", "men_chest", "one_size", "custom", ...KIDS],
  "School uniforms": ["kids_age", "kids_cm", "kids_alpha", "men_collar", "men_waist", "alpha"],
  "Workwear & protective clothing": ["alpha", "men_chest", "men_waist", "women_uk"],
  "Maternity clothing": ["women_uk", "women_us", "women_eu", "alpha"],
  "Baby clothing": ["baby_months", "baby_cm", "toddler"],
  "Clothing sets & matching outfits": ["alpha", "women_uk", ...KIDS, "baby_cm"],
  "Sneakers": [...SHOES_ADULT, ...SHOES_KIDS], "Sports shoes": [...SHOES_ADULT, ...SHOES_KIDS], "Running shoes": [...SHOES_ADULT, ...SHOES_KIDS],
  "Formal shoes": [...SHOES_ADULT, ...SHOES_KIDS], "Casual shoes": [...SHOES_ADULT, ...SHOES_KIDS], "Sandals": [...SHOES_ADULT, ...SHOES_KIDS, "shoe_infant"],
  "Slippers": [...SHOES_ADULT, ...SHOES_KIDS, "alpha"], "Boots": [...SHOES_ADULT, ...SHOES_KIDS], "High heels": ["shoe_uk_adult", "shoe_eu_adult", "shoe_us_women"],
  "Flats": ["shoe_uk_adult", "shoe_eu_adult", "shoe_us_women", ...SHOES_KIDS], "Loafers": [...SHOES_ADULT, ...SHOES_KIDS],
  "School shoes": [...SHOES_KIDS, "shoe_uk_adult", "shoe_eu_adult"], "Baby shoes": ["shoe_infant", ...SHOES_KIDS], "Children's shoes": [...SHOES_KIDS, "shoe_infant"],
  "Safety footwear": ["shoe_uk_adult", "shoe_eu_adult", "shoe_us_men"],
  "Belts": ["belt_cm", "belt_in", "alpha", "one_size"], "Hats & caps": ["hat_alpha", "hat_cm", "one_size"], "Socks": ["socks_adult", "socks_kids", "one_size"],
  "Jewellery": ["one_size", "ring_us", "ring_uk"], "Watches": ["one_size"], "Handbags": ["one_size"], "Backpacks": ["one_size", "custom"], "Wallets": ["one_size"],
  "Sunglasses": ["one_size"], "Scarves": ["one_size"], "Other accessories": ["one_size", "custom"],
};
const SHOE_KIND = new Set(["shoe"]);
/** Size systems for a product type and who it's for, best first (pure). Falls back by department. */
export function suggestSystems(systems: SizeSystem[], productType: string | null, audience: string | null, department: string | null): string[] {
  const fits = (s: SizeSystem) => !audience || !s.audiences.length || s.audiences.includes(audience as Audience) || (audience === "unisex" && s.audiences.some((a) => a === "men" || a === "women"));
  const byId = new Map(systems.map((s) => [s.id, s]));
  const fallback = department === "footwear" ? systems.filter((s) => SHOE_KIND.has(s.kind)).map((s) => s.id) : department === "accessories" ? ["one_size", "custom"] : ["alpha", ...KIDS, "one_size"];
  const ids = (productType && TYPE_SYSTEMS[productType]) || fallback;
  return [...new Set(ids)].filter((id) => byId.has(id) && fits(byId.get(id)!));
}

/** Preset colours sellers tick when listing (name → swatch). Sellers can still type any other colour. */
export const COLOUR_PALETTE: { name: string; hex: string | null }[] = [
  { name: "Black", hex: "#111111" }, { name: "White", hex: "#F7F7F5" }, { name: "Off white", hex: "#F2EFE6" }, { name: "Cream", hex: "#F1E6CF" }, { name: "Ivory", hex: "#F4EEDC" },
  { name: "Beige", hex: "#D9C7A7" }, { name: "Nude", hex: "#D8B49A" }, { name: "Camel", hex: "#B8875A" }, { name: "Tan", hex: "#C19A6B" }, { name: "Brown", hex: "#6B4426" },
  { name: "Chocolate", hex: "#4A2C1A" }, { name: "Khaki", hex: "#B5A475" }, { name: "Olive", hex: "#6B6B2E" }, { name: "Grey", hex: "#8A8A8A" }, { name: "Light grey", hex: "#C9C9C9" },
  { name: "Charcoal", hex: "#36383B" }, { name: "Silver", hex: "#C0C0C0" }, { name: "Gold", hex: "#C9A227" }, { name: "Red", hex: "#C1121F" }, { name: "Maroon", hex: "#6D1A2A" },
  { name: "Burgundy", hex: "#6E1F2F" }, { name: "Wine", hex: "#6A1B2D" }, { name: "Pink", hex: "#F2A1B6" }, { name: "Hot pink", hex: "#E2417A" }, { name: "Fuchsia", hex: "#C21E86" },
  { name: "Coral", hex: "#F27360" }, { name: "Peach", hex: "#F6B99A" }, { name: "Orange", hex: "#E8772E" }, { name: "Mustard", hex: "#D2A21C" }, { name: "Yellow", hex: "#F2CF1D" },
  { name: "Lime", hex: "#A4C639" }, { name: "Green", hex: "#2E8B47" }, { name: "Forest green", hex: "#1F4D2B" }, { name: "Emerald", hex: "#11845B" }, { name: "Mint", hex: "#9ED9BE" },
  { name: "Sage", hex: "#9CAF88" }, { name: "Teal", hex: "#0E7C7B" }, { name: "Turquoise", hex: "#2EC4C0" }, { name: "Sky blue", hex: "#87C4E8" }, { name: "Light blue", hex: "#A9CCE8" },
  { name: "Blue", hex: "#1E5AA8" }, { name: "Royal blue", hex: "#2340A8" }, { name: "Navy", hex: "#1B2A4A" }, { name: "Denim", hex: "#3B5A7F" }, { name: "Lilac", hex: "#C3A6D8" },
  { name: "Lavender", hex: "#B9A7DA" }, { name: "Purple", hex: "#6A3D9A" }, { name: "Plum", hex: "#5E2B52" },
  // Patterns and mixes (no single swatch)
  { name: "Multicolour", hex: null }, { name: "Printed", hex: null }, { name: "Floral", hex: null }, { name: "Striped", hex: null }, { name: "Checked", hex: null },
  { name: "Polka dot", hex: null }, { name: "Animal print", hex: null }, { name: "Camouflage", hex: null }, { name: "Chitenge print", hex: null }, { name: "Tie-dye", hex: null },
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
