/**
 * Fashion Creation Studio — AI rules (pure, unit-tested).
 *
 * The AI looks at the seller's own photos and writes a draft: title, description, features, colours, style, keywords
 * and social copy. It must not invent facts. Anything it can't see for certain — brand, material, fabric content,
 * authenticity, sizes, certifications — is never written as a fact: brand and material come back only as suggestions
 * the seller must confirm, sizes are never suggested, and wording that claims what a photo can't prove is removed.
 * Nothing is published until the seller applies the draft.
 */

import { fit, keepTrue } from "../truth";

export const FASHION_TYPES: Record<string, string[]> = {
  clothing: ["T-shirts & tops", "Shirts & blouses", "Dresses", "Skirts", "Trousers & pants", "Jeans & denim", "Shorts", "Jackets & coats", "Hoodies & sweaters",
    "Suits & formal wear", "Tracksuits & sportswear", "Leggings", "Underwear & lingerie", "Nightwear & pyjamas", "Swimwear", "Traditional & cultural clothing",
    "School uniforms", "Workwear & protective clothing", "Maternity clothing", "Baby clothing", "Clothing sets & matching outfits"],
  footwear: ["Sneakers", "Sports shoes", "Running shoes", "Formal shoes", "Casual shoes", "Sandals", "Slippers", "Boots", "High heels", "Flats", "Loafers",
    "School shoes", "Baby shoes", "Children's shoes", "Safety footwear"],
  accessories: ["Handbags", "Backpacks", "Wallets", "Belts", "Hats & caps", "Sunglasses", "Watches", "Jewellery", "Scarves", "Socks", "Other accessories"],
};
export const AUDIENCES = ["men", "women", "unisex", "boys", "girls", "children", "babies", "newborns"] as const;

export interface FashionDraft {
  title: string; description: string; features: string[]; colours: string[]; patterns: string[];
  department: string | null; productType: string | null; audience: string | null; style: string[]; occasion: string[];
  keywords: string[]; tags: string[]; social: { whatsapp: string; facebook: string; tiktok: string; hashtags: string[] };
  /** Seen in the photos but not provable — shown with "Please confirm"; never saved unless the seller confirms. */
  suggestions: { brand: string | null; material: string | null };
  /** Claims taken out of the AI's text because a photo can't prove them. */
  removed: string[];
}

/** Words a photo can't prove. Removed from AI text (the seller may type them in themselves if true). */
const UNPROVABLE = [
  /\b(100\s?%|pure|genuine|real)\s+(cotton|leather|silk|wool|linen|cashmere|suede|gold|silver)\b/gi,
  /\b(authentic|original|genuine|certified|official|licensed|designer|branded|guaranteed)\b/gi,
  /\b(waterproof|water[- ]resistant|hypoallergenic|organic|eco[- ]friendly|anti[- ]?bacterial|non[- ]slip)\b/gi,
  /\b(fits (all|everyone)|true to size|one size fits all|size\s+(xs|s|m|l|xl|\d+))\b/gi,
];

/** Short phrases (titles): the claim words are taken out. */
export function stripClaims(text: string, removed: Set<string>): string {
  let t = text;
  for (const rx of UNPROVABLE) t = t.replace(rx, (m) => { removed.add(m.toLowerCase()); return ""; });
  return t.replace(/\s{2,}/g, " ").replace(/\s+([,.!?])/g, "$1").replace(/^[\s,.-]+/, "").trim();
}

/** Sentences (descriptions, posts, features): a sentence that makes an unprovable claim is left out whole. */
export function dropClaimSentences(text: string, removed: Set<string>): string {
  const keep = text.split(/(?<=[.!?])\s+/).filter((sentence) => {
    let hit = false;
    for (const rx of UNPROVABLE) for (const m of sentence.matchAll(new RegExp(rx.source, "gi"))) { removed.add(m[0].toLowerCase()); hit = true; }
    return !hit;
  });
  return keep.join(" ").replace(/\s{2,}/g, " ").trim();
}

const s = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (v: unknown, max: number, len = 40) => [...new Set((Array.isArray(v) ? v : []).map((x) => s(x, len)).filter(Boolean))].slice(0, max);

/**
 * Builds the prompt. The seller's choices (audience, type, instruction such as "premium advert with 15% off") steer the
 * copy; the photos are the source of truth for what the product is.
 */
export function fashionPrompt(o: { audience?: string | null; productType?: string | null; instruction?: string | null; title?: string | null; shop?: string | null }) {
  const types = Object.entries(FASHION_TYPES).map(([d, t]) => `${d}: ${t.join(", ")}`).join("\n");
  return `You are the fashion copywriter for SeloNaChipa, a Zambian marketplace (mobile-money payment, door-to-door rider delivery).
Look carefully at the seller's product photos. They are the only source of truth.
Seller's choices — audience: "${s(o.audience, 20) || "(not given)"}", product type: "${s(o.productType, 60) || "(not given)"}", current title: "${s(o.title, 80) || "(none)"}", shop: "${s(o.shop, 50)}".
Seller's instruction: "${s(o.instruction, 200) || "(none)"}" — follow it for tone and offers ONLY if it doesn't ask you to invent facts. Mention a discount only if the instruction states one.
Strict rules:
- Describe only what is visible: garment type, colours, patterns, cut, visible details (buttons, zips, collars, pockets, sole, straps, prints).
- NEVER state brand, fabric content, authenticity, certifications, waterproofing or sizes as facts. If a brand name or label is clearly visible, put it ONLY in "brandSeen"; if the material looks like something, put your best guess ONLY in "materialGuess". Otherwise null.
- Don't use the words genuine, original, authentic, designer, 100%, guaranteed.
- Simple, warm English for Zambian shoppers.
Product types:
${types}
Return JSON only:
{"department": "clothing|footwear|accessories", "productType": "one product type from the list", "audience": "men|women|unisex|boys|girls|children|babies|newborns",
 "title": "max 70 characters, attractive, e.g. Elegant Women's Floral Summer Dress", "description": "70-110 words, what it looks like and when to wear it",
 "features": ["3-6 short visible features"], "colours": ["visible colours"], "patterns": ["e.g. floral, striped, plain"], "style": ["e.g. casual, formal, streetwear"],
 "occasion": ["e.g. office, weddings, everyday"], "keywords": ["6-10 search keywords"], "tags": ["4-8 short tags"],
 "whatsapp": "max 180 characters, 1-3 emojis", "facebook": "2 short paragraphs, max 600 characters", "tiktok": "max 150 characters", "hashtags": ["5-8 without #"],
 "brandSeen": null, "materialGuess": null}`;
}

/** Cleans the AI's answer into a draft the seller edits. Unknown types/audiences are dropped, claims removed. */
export function cleanFashionDraft(raw: any, fallbackTitle = "", said = ""): FashionDraft {
  const removed = new Set<string>();
  const dept = ["clothing", "footwear", "accessories"].includes(raw?.department) ? raw.department : null;
  const allTypes = Object.values(FASHION_TYPES).flat();
  const productType = allTypes.find((t) => t.toLowerCase() === s(raw?.productType, 60).toLowerCase()) ?? null;
  const audience = (AUDIENCES as readonly string[]).includes(raw?.audience) ? raw.audience : null;
  // Prices, discounts, free delivery and the like need the seller's own words (the instruction or title).
  const wrong: string[] = [], facts = { said: `${said} . ${fallbackTitle}` };
  const clean = (v: unknown, max: number) => keepTrue(dropClaimSentences(fit(v, max), removed), facts, wrong);
  const title = fit(keepTrue(stripClaims(s(raw?.title, 90), removed), facts, wrong), 70) || s(fallbackTitle, 70);
  return {
    title, description: clean(raw?.description, 900), features: list(raw?.features, 6, 80).map((f) => dropClaimSentences(f, removed)).filter(Boolean),
    colours: list(raw?.colours, 6, 24), patterns: list(raw?.patterns, 4, 24), department: dept ?? (productType ? Object.entries(FASHION_TYPES).find(([, t]) => t.includes(productType))![0] : null),
    productType, audience, style: list(raw?.style, 5, 24).map((x) => x.toLowerCase()), occasion: list(raw?.occasion, 5, 24).map((x) => x.toLowerCase()),
    keywords: list(raw?.keywords, 10, 30).map((x) => x.toLowerCase()), tags: list(raw?.tags, 8, 30).map((x) => x.toLowerCase().replace(/^#/, "")),
    social: { whatsapp: clean(raw?.whatsapp, 180), facebook: clean(raw?.facebook, 600), tiktok: clean(raw?.tiktok, 150),
      hashtags: list(raw?.hashtags, 8, 30).map((x) => x.replace(/^#/, "").replace(/\s+/g, "")) },
    suggestions: { brand: s(raw?.brandSeen, 40) || null, material: s(raw?.materialGuess, 60) || null },
    removed: [...new Set([...removed, ...wrong.map((w) => (/"([^"]+)"/.exec(w)?.[1] ?? w).toLowerCase())])],
  };
}

/** Fills whatever the checks left empty with plain facts from the draft itself, so the seller never gets a blank box. */
export function fillDraft(d: FashionDraft): FashionDraft {
  const what = d.title || [d.colours[0], d.productType].filter(Boolean).join(" ") || "Fashion item";
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] ?? "").toLowerCase();
  const who = d.audience ? ({ men: "men", women: "women", unisex: "men and women", boys: "boys", girls: "girls", children: "children", babies: "babies", newborns: "newborns" } as Record<string, string>)[d.audience] : null;
  const facts = [`${what}${who && !new RegExp(`\\b${who.split(" ")[0]}`, "i").test(what) ? ` for ${who}` : ""}.`, d.colours.length ? `Colour: ${list(d.colours)}.` : "", d.features.length ? `Details: ${list(d.features)}.` : "", "Check the sizes on this listing or ask us before you order."].filter(Boolean).join(" ");
  const line = `${what} on SeloNaChipa. Message us for sizes.`;
  return { ...d, title: d.title || fit(what, 70), description: d.description.length >= 40 ? d.description : facts,
    social: { ...d.social, whatsapp: d.social.whatsapp || fit(line, 180), facebook: d.social.facebook || fit(facts, 600), tiktok: d.social.tiktok || fit(line, 150) } };
}

/**
 * Catalogue-style versions of a photo, built by the image service from the seller's original (which is kept).
 * No colour filters: only cropping, padding, background and sharpening, so the product keeps its real colour.
 */
export function enhancedVariants(cloud: string, publicId: string) {
  const base = `https://res.cloudinary.com/${cloud}/image/upload`;
  return [
    { id: "catalogue_white", label: "Clean catalogue (white)", url: `${base}/e_background_removal/b_white,c_pad,w_1080,h_1350/e_sharpen:50/q_auto,f_jpg/${publicId}` },
    { id: "studio_grey", label: "Studio (soft grey)", url: `${base}/e_background_removal/b_rgb:EEEDEB,c_pad,w_1080,h_1350/e_shadow:40,x_0,y_18/e_sharpen:50/q_auto,f_jpg/${publicId}` },
    { id: "square_white", label: "Square (white)", url: `${base}/e_background_removal/b_white,c_pad,w_1080,h_1080/e_sharpen:50/q_auto,f_jpg/${publicId}` },
    { id: "sharpened", label: "Sharper original", url: `${base}/c_limit,w_1600/e_sharpen:60/q_auto,f_jpg/${publicId}` },
  ];
}
