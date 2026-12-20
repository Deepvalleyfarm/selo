/**
 * Product variants for fashion listings (pure rules, unit-tested): each colour × size is its own stock line with its
 * own SKU and optional price. A listing with variants must be bought with a variant chosen; only variants in stock can
 * be bought. Listings without variants work exactly as before.
 *
 * Stored on the listing:
 *   variants[]       { id, colour, sizeSystem, size, sku, priceNgwee|null, stock }
 *   variantSizes[]   sizes with stock (for filters and product cards)
 *   variantColours[] colours with stock
 *   stock            total of all variants; stockTracked true
 */
import type { SizeSystem } from "./sizes";

export interface Variant { id: string; colour: string; sizeSystem: string; size: string; sku: string; priceNgwee: number | null; stock: number }

export const MAX_VARIANTS = 300;
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** Stable id for a colour + size + system, so the same combination always has the same id (carts, orders, edits). */
export const variantId = (colour: string, sizeSystem: string, size: string) => [slug(colour) || "any", slug(sizeSystem), slug(size) || "one"].join("_");

/** "Black / M" or "UK 8" or "Red / 9-12M" — what the buyer and seller see. */
export function variantLabel(v: Pick<Variant, "colour" | "size">, systems?: SizeSystem[], sizeSystem?: string): string {
  const sys = systems?.find((s) => s.id === sizeSystem);
  const prefix = sys && sys.kind === "shoe" ? sys.label.replace(/^Shoes · /, "").replace(/ \(adult\)$/, "") + " " : "";
  const size = v.size === "One size" ? "One size" : `${prefix}${v.size}`;
  return v.colour ? `${v.colour} / ${size}` : size;
}

/**
 * Cleans what the seller sends. Throws a readable message (shown to the seller) when something can't work:
 * unknown size system, a size not in the system, duplicate combinations or SKUs, negative or silly stock.
 */
export function cleanVariants(raw: unknown, systems: SizeSystem[]): Variant[] {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > MAX_VARIANTS) throw new Error(`Up to ${MAX_VARIANTS} size and colour combinations per product.`);
  const out: Variant[] = [];
  const ids = new Set<string>(), skus = new Set<string>();
  for (const [i, r] of list.entries()) {
    const n = i + 1;
    const colour = String(r?.colour ?? "").trim().replace(/\s+/g, " ").slice(0, 30);
    const sizeSystem = String(r?.sizeSystem ?? "").trim();
    const sys = systems.find((s) => s.id === sizeSystem);
    if (!sys) throw new Error(`Line ${n}: choose a size system.`);
    const size = String(r?.size ?? "").trim().slice(0, 20) || (sys.kind === "one_size" ? "One size" : "");
    if (!size) throw new Error(`Line ${n}: choose a size.`);
    if (sys.kind !== "custom" && !sys.sizes.includes(size)) throw new Error(`Line ${n}: ${size} isn't a ${sys.label} size.`);
    const stock = Math.round(Number(r?.stock));
    if (!Number.isFinite(stock) || stock < 0 || stock > 100_000) throw new Error(`Line ${n} (${colour ? colour + " / " : ""}${size}): stock must be 0 or more.`);
    const p = r?.priceNgwee;
    const priceNgwee = p === null || p === undefined || p === "" ? null : Math.round(Number(p));
    if (priceNgwee !== null && (!Number.isFinite(priceNgwee) || priceNgwee <= 0 || priceNgwee > 100_000_000)) throw new Error(`Line ${n}: enter a valid price, or leave it empty to use the product price.`);
    const id = variantId(colour, sizeSystem, size);
    if (ids.has(id)) throw new Error(`${colour ? colour + " / " : ""}${size} is listed twice.`);
    ids.add(id);
    const sku = String(r?.sku ?? "").trim().toUpperCase().replace(/\s+/g, "-").slice(0, 40) || id.toUpperCase();
    if (skus.has(sku)) throw new Error(`SKU ${sku} is used twice.`);
    skus.add(sku);
    out.push({ id, colour, sizeSystem, size, sku, priceNgwee, stock });
  }
  return out;
}

/** The listing fields kept in step with the variants (filters, cards, the existing stock checks). */
export function variantSummary(vs: Variant[]) {
  const inStock = vs.filter((v) => v.stock > 0);
  return { variantSizes: [...new Set(inStock.map((v) => v.size))], variantColours: [...new Set(inStock.map((v) => v.colour).filter(Boolean))],
    stock: vs.reduce((s, v) => s + v.stock, 0), stockTracked: true, hasVariants: vs.length > 0 };
}

/**
 * Checks a buyer's choice. Returns the variant and its unit price, or the message to show. A listing without variants
 * never takes a variant; a listing with variants always needs one.
 */
export function chooseVariant(listing: { title?: string; priceNgwee?: number; variants?: Variant[] }, variantIdRaw: unknown, qty: number):
  { ok: true; variant: Variant | null; unitNgwee: number } | { ok: false; problem: string } {
  const vs = Array.isArray(listing.variants) ? listing.variants : [];
  const id = typeof variantIdRaw === "string" && variantIdRaw ? variantIdRaw : null;
  const title = listing.title ?? "This product";
  if (!vs.length) return id ? { ok: false, problem: `${title} doesn't come in sizes or colours. Remove it and add it again.` } : { ok: true, variant: null, unitNgwee: Number(listing.priceNgwee ?? 0) };
  if (!id) return { ok: false, problem: `Choose a size${vs.some((v) => v.colour) ? " and colour" : ""} for ${title}.` };
  const v = vs.find((x) => x.id === id);
  if (!v) return { ok: false, problem: `That size of ${title} is no longer available. Choose another.` };
  if (v.stock <= 0) return { ok: false, problem: `${title} in ${variantLabel(v)} is sold out. Choose another size or colour.` };
  if (qty > v.stock) return { ok: false, problem: `Only ${v.stock} of ${title} in ${variantLabel(v)} left.` };
  return { ok: true, variant: v, unitNgwee: v.priceNgwee ?? Number(listing.priceNgwee ?? 0) };
}

/** Stock change on one variant (payment −, refund +). Never below 0; reports a shortfall when there wasn't enough. */
export function moveVariantStock(vs: Variant[], id: string, delta: number): { variants: Variant[]; found: boolean; shortfall: number } {
  let found = false, shortfall = 0;
  const variants = vs.map((v) => {
    if (v.id !== id) return v;
    found = true;
    const next = v.stock + delta;
    if (next < 0) shortfall = -next;
    return { ...v, stock: Math.max(0, next) };
  });
  return { variants, found, shortfall };
}
