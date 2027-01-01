/**
 * Selo AI Ad Studio — promo templates delivered from the server (no app update needed).
 *
 * The installed app asks `motion_localDesign` for a starting design when the seller has no saved draft. For food & drink
 * listings with no saved design we answer with one of these templates, filled from the listing (title, price, photos,
 * shop name). The JSON matches the app's AdDesign.toJson() exactly, and uses only ids the app's renderer knows.
 *
 * The templates follow common quick-service promo patterns (buy-one-get-one, day deals, menu board). They never add an
 * offer, free item, stock level or service of their own: a deal headline is used only when the seller's listing has that deal.
 * Food & drink plus building/hardware (price list, new-stock offer). They are deliberately unbranded: no third-party names, logos, mascots or photos.
 */

export type AdTemplate = {
  id: string; label: string; group: "food" | "hardware";
  scene: string; c1: string; c2: string; effects: string[]; cameras: string[]; transition: string; look: string;
  layout: "poster" | "lower_third" | "promo" | "minimal" | "split"; font: string; brandColour: string; textColour: string; anim: string;
  /** Copy; {title} is replaced with a short product name. */
  headline: string; description?: string; details: string; cta: string;
  /** Seconds per shot and max shots (menu board shows more photos, faster). */
  shotSec?: number; maxShots?: number;
};

export const AD_TEMPLATES: AdTemplate[] = [
  { id: "bogo_black_friday", group: "food", label: "Black Friday · Buy one get one", scene: "spotlight", c1: "#2B2B2E", c2: "#0B0B0C", effects: ["god_rays", "sparkle"],
    cameras: ["push_in", "dolly_in", "arc_left"], transition: "flash", look: "cinematic", layout: "poster", font: "condensed", brandColour: "#FACC15",
    textColour: "#FFFFFF", anim: "pop", headline: "Buy one, get one free", details: "Black Friday", cta: "Order now" },
  { id: "day_bogo", group: "food", label: "Day deal · Buy 1 Get 1 Free", scene: "spotlight", c1: "#141414", c2: "#000000", effects: ["embers"],
    cameras: ["dolly_in", "float"], transition: "dip", look: "moody", layout: "poster", font: "condensed", brandColour: "#FFFFFF",
    textColour: "#FFFFFF", anim: "rise", headline: "Buy 1 Get 1 Free", details: "Order on SeloNaChipa", cta: "Order now" },
  { id: "saving_spree", group: "food", label: "Bold deal poster", scene: "poster", c1: "#B3121F", c2: "#1A0505", effects: ["sparkle", "confetti"],
    cameras: ["push_in", "float", "arc_right"], transition: "flash", look: "vivid", layout: "promo", font: "bold", brandColour: "#FFFFFF",
    textColour: "#FFFFFF", anim: "pop", headline: "{title}", details: "Order on SeloNaChipa", cta: "Order now" },
  { id: "combo_sunset", group: "food", label: "Sunset poster", scene: "gradient", c1: "#6D28D9", c2: "#F97316", effects: ["bubbles", "sparkle"],
    cameras: ["float", "dolly_in"], transition: "zoom", look: "vivid", layout: "poster", font: "rounded", brandColour: "#FACC15",
    textColour: "#FFFFFF", anim: "pop", headline: "{title}", details: "Order on SeloNaChipa", cta: "Order now" },
  { id: "menu_board", group: "food", label: "Menu board · Your favourite?", scene: "studio", c1: "#FFF7ED", c2: "#FDE68A", effects: ["light_leaks"],
    cameras: ["dolly_in", "pan_left", "pan_right", "push_in"], transition: "slide_left", look: "bright", layout: "split", font: "bold", brandColour: "#B3121F",
    textColour: "#111827", anim: "slide", headline: "What's your favourite?", description: "Tell us in the comments", details: "", cta: "Order now",
    shotSec: 2.4, maxShots: 6 },
  // Building & hardware: a size/price-list poster (navy, bold condensed) and a "new stock · limited offer" product hero.
  { id: "price_list", group: "hardware", label: "Price list · Sizes", scene: "gradient", c1: "#1E3A8A", c2: "#0B1B45", effects: ["god_rays"],
    cameras: ["push_in", "pan_left", "pan_right", "dolly_in"], transition: "slide_up", look: "vivid", layout: "poster", font: "condensed", brandColour: "#FFFFFF",
    textColour: "#FFFFFF", anim: "slide", headline: "{title}", details: "Ask us about sizes and delivery",
    cta: "Order now", shotSec: 2.4, maxShots: 6 },
  { id: "new_stock_offer", group: "hardware", label: "Product hero", scene: "studio", c1: "#F1F5F9", c2: "#94A3B8", effects: ["light_leaks"],
    cameras: ["dolly_in", "orbit", "crane_down"], transition: "wipe", look: "natural", layout: "lower_third", font: "bold", brandColour: "#B3121F",
    textColour: "#FFFFFF", anim: "rise", headline: "{title}", details: "Ask us about delivery", cta: "Buy now" },
];

export type TemplateListing = {
  id?: string; title?: string; description?: string; category?: string; sellerName?: string; locationLabel?: string; promoLabel?: string;
  priceNgwee?: number; discountPct?: number; discountNgwee?: number; photoUrls?: string[]; thumbUrl?: string;
};

const FOOD = /fast food|food|chicken|burger|pizza|chips|grill|braai|meat|sausage|nshima|salad|bread|cake|snack|restaurant|wrap|combo|meal|drink|juice|soda|takeaway|bakery/i;
const HARDWARE = /hardware|building|construction|nail|cement|roof|pipe|liner|tank|plumb|tool|paint|timber|steel|iron sheet|brick|tile|wire|fenc|solar|irrigation/i;
const BOGO = /buy\s*(1|one)\s*get\s*(1|one)|bogo|2\s*for\s*1|black friday/i;

const BUY_ONE = /buy\s*(1|one)\s*get\s*(1|one)|bogo|2\s*for\s*1/i;

/** "K1,249.00" — same as the app's Fees.formatK without the space. */
export function formatK(ngwee: number): string {
  const n = Math.max(0, Math.round(ngwee));
  return `K${Math.floor(n / 100).toLocaleString("en-US")}.${String(n % 100).padStart(2, "0")}`;
}

/** Same rule as the app's Listing.offerPriceNgwee. */
export function offerPriceNgwee(l: TemplateListing): number {
  const p = Number(l.priceNgwee ?? 0), dn = Number(l.discountNgwee ?? 0), dp = Number(l.discountPct ?? 0);
  if (dn > 0) return Math.max(0, p - dn);
  if (dp > 0) return Math.trunc(p * (1 - dp / 100));
  return p;
}

/** Short product name (max ~3 words), like SeloAiDirector.headline. */
export function shortTitle(title: string, category = ""): string {
  const skip = new Set(["for", "with", "and", "the", "of", "a", "in", "on", "fresh", "new", "brand", "sale", "selling", "available"]);
  const words = title.replace(/[^\p{L}\p{N} &'-]/gu, " ").split(/\s+/).filter((w) => w.length > 1 && !skip.has(w.toLowerCase())).slice(0, 3);
  return (words.length ? words.join(" ") : category || "Meal").slice(0, 26);
}

function hash(s: string): number { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }

/** Which template (if any) a listing gets as its server starting design. */
/** Cars and property have their own template families in the app: never start them from a food, promo or hardware template. */
const CAR = /vehicle|\bcars?\b|motor ?vehicle|bakkie|\bsuv\b|pick-?up|hatchback|sedan|toyota|nissan|honda|mazda|bmw|mercedes|isuzu|ford ranger|hilux|land cruiser|prado|fortuner|bumper|tyres?|car parts?|spare parts?/i;
const PROPERTY = /real estate|property|house for|apartment|\bflat\b|townhouse|bedroom|\bplot\b|\bland\b|office space|to let|for rent/i;
export const isCarOrProperty = (l: { category?: string; title?: string }) => CAR.test(`${l.category ?? ""} ${l.title ?? ""}`) || PROPERTY.test(`${l.category ?? ""} ${l.title ?? ""}`);

export function pickTemplate(l: TemplateListing, sellerProfile?: string | null): AdTemplate | null {
  if (sellerProfile === "CAR" || sellerProfile === "PROPERTY" || isCarOrProperty(l)) return null;
  const text = `${l.category ?? ""} ${l.title ?? ""}`;
  const promo = `${l.promoLabel ?? ""} ${l.title ?? ""} ${l.description ?? ""}`;
  if (BOGO.test(promo)) return AD_TEMPLATES[/black friday/i.test(promo) ? 0 : 1];
  const group = FOOD.test(text) ? "food" : HARDWARE.test(text) ? "hardware" : null;
  if (!group) return null;
  const list = AD_TEMPLATES.filter((t) => t.group === group);
  return list[hash(String(l.id ?? l.title ?? "")) % list.length];
}

/** A design JSON object in the exact shape of the app's AdDesign.toJson(). */
export function buildTemplateDesign(t: AdTemplate, l: TemplateListing) {
  const name = shortTitle(String(l.title ?? ""), String(l.category ?? ""));
  const fill = (s: string) => s.replace(/\{title\}/g, name);
  const photos = (l.photoUrls?.length ? l.photoUrls : l.thumbUrl ? [l.thumbUrl] : []).slice(0, 6);
  const n = Math.max(1, Math.min(photos.length || 1, t.maxShots ?? 4));
  const secs = t.shotSec ?? (n === 1 ? 6 : Math.min(4.5, Math.max(2.8, 9 / n)));
  const offer = offerPriceNgwee(l), full = Number(l.priceNgwee ?? 0);
  return {
    aspect: "9:16", scene: t.scene, sceneColour: t.c1, sceneColour2: t.c2, effects: t.effects, transition: t.transition, look: t.look,
    endCard: true, intensity: 1, name: t.label,
    shots: Array.from({ length: n }, (_, i) => ({ source: i, camera: t.cameras[i % t.cameras.length], effects: [] as string[], scene: null, seconds: secs })),
    text: {
      brand: String(l.sellerName ?? "").slice(0, 28), headline: (t.id === "bogo_black_friday" && !BUY_ONE.test(`${l.promoLabel ?? ""} ${l.title ?? ""} ${l.description ?? ""}`) ? name : fill(t.headline)).slice(0, 40),
      description: fill(t.description ?? String(l.title ?? "")).slice(0, 90),
      price: full > 0 ? formatK(offer) : "", oldPrice: full > 0 && offer < full ? formatK(full) : "",
      // The app's promo ribbon appends " OFF" to the offer, so only a percentage goes here; deal wording lives in the headline.
      offer: Number(l.discountPct ?? 0) > 0 ? `${Math.round(Number(l.discountPct))}%` : "",
      cta: t.cta, details: fill(t.details).slice(0, 60), layout: t.layout, font: t.font, anim: t.anim,
      brandColour: t.brandColour, textColour: t.textColour, showPrice: full > 0, showButton: true,
    },
  };
}

/** Server starting design for a listing, or null when no template applies. */
export function templateDesignFor(l: TemplateListing, sellerProfile?: string | null): { templateId: string; design: string } | null {
  const t = pickTemplate(l, sellerProfile);
  return t ? { templateId: t.id, design: JSON.stringify(buildTemplateDesign(t, l)) } : null;
}
