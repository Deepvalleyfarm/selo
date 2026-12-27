/**
 * Colour and size previews for fashion listings (pure rules, unit-tested).
 *
 * Colour: each colour of a product can have its own photos and video, either the seller's own or an AI recolour of the
 * main photo/video that the seller approved. AI ones stay labelled as AI previews to buyers, so nobody mistakes a
 * simulated colour for a photo of the real item.
 *
 * Size: the seller says which size the photos show (shownSize). When a buyer picks a size, the preview compares it with
 * that size: from the seller's own size chart when it has numbers for both sizes, otherwise from the size order (one
 * size up ≈ 4% bigger), and then it is marked approximate.
 *
 * Stored on the listing:
 *   variantMedia { [colourKey]: { colour, images: [{ url, cutoutUrl, source: "SELLER"|"AI" }], video: { url, posterUrl, source } | null } }
 *   fashion.shownSize   the size worn/shown in the main photos and videos
 */

export type MediaSource = "SELLER" | "AI";
export interface PreviewImage { url: string; cutoutUrl: string | null; source: MediaSource }
export interface PreviewVideo { url: string; posterUrl: string | null; source: MediaSource }
export interface ColourMedia { colour: string; images: PreviewImage[]; video: PreviewVideo | null }

export const MAX_COLOURWAYS_PER_JOB = 6;
export const MAX_IMAGES_PER_COLOUR = 4;

export const colourKey = (c: string) => c.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "any";

/** Common colour names → hex, so prompts can say "deep forest green (#1F4D2B)" and land close. Unknown names go by name only. */
const COLOURS: Record<string, string> = {
  black: "#111111", white: "#F7F7F5", "off white": "#F2EFE6", cream: "#F1E6CF", ivory: "#F4EEDC", beige: "#D9C7A7", nude: "#D8B49A", camel: "#B8875A",
  brown: "#6B4426", chocolate: "#4A2C1A", tan: "#C19A6B", khaki: "#B5A475", olive: "#6B6B2E", grey: "#8A8A8A", gray: "#8A8A8A", "light grey": "#C9C9C9",
  charcoal: "#36383B", silver: "#C0C0C0", gold: "#C9A227", red: "#C1121F", maroon: "#6D1A2A", burgundy: "#6E1F2F", wine: "#6A1B2D", pink: "#F2A1B6",
  "hot pink": "#E2417A", fuchsia: "#C21E86", coral: "#F27360", peach: "#F6B99A", orange: "#E8772E", mustard: "#D2A21C", yellow: "#F2CF1D",
  lime: "#A4C639", green: "#2E8B47", "forest green": "#1F4D2B", "dark green": "#1F4D2B", "emerald": "#11845B", mint: "#9ED9BE", sage: "#9CAF88",
  teal: "#0E7C7B", turquoise: "#2EC4C0", "sky blue": "#87C4E8", "light blue": "#A9CCE8", blue: "#1E5AA8", "royal blue": "#2340A8", cobalt: "#1F4FBF",
  navy: "#1B2A4A", "navy blue": "#1B2A4A", denim: "#3B5A7F", lilac: "#C3A6D8", lavender: "#B9A7DA", purple: "#6A3D9A", plum: "#5E2B52",
};
export function colourHex(name: string): string | null {
  const n = name.trim().toLowerCase().replace(/\s+/g, " ");
  return COLOURS[n] ?? COLOURS[n.replace(/^(dark|deep|light|pale|bright) /, "")] ?? null;
}
const colourWords = (name: string) => { const h = colourHex(name); return h ? `${name.trim()} (${h})` : name.trim(); };

/**
 * Recolour prompt for a still: ask for one change and keep everything else, repeating what must stay
 * (the garment's shape, fabric, folds, print layout, the person, the pose, the light and the background).
 */
export function recolourImagePrompt(product: string, colour: string): string {
  const p = product.trim() || "garment";
  return [`Keep this picture exactly as it is and change only the colour of the ${p} to ${colourWords(colour)}.`,
    `Keep the ${p}'s exact shape, cut, length, fabric texture, folds, stitching, buttons, trims and any print layout; only the main fabric colour changes.`,
    "Keep the person, their skin, hair and pose, the background, the light and the shadows exactly the same.",
    "Photorealistic, the same camera and framing as the original. No added text, logos or watermarks."].join(" ");
}

/** Recolour prompt for a video (video-to-video): same clip, same motion, only the garment's colour changes. */
export function recolourVideoPrompt(product: string, colour: string): string {
  const p = product.trim() || "garment";
  return [`The same video, frame for frame, with only the colour of the ${p} changed to ${colourWords(colour)}.`,
    `The ${p} keeps its exact shape, fabric, folds and how it moves; the colour stays the same in every frame and under every light.`,
    "Everything else stays exactly as filmed: the person, the face, the movement, the camera, the background and the light. No added text or watermarks."]
    .join(" ").slice(0, 950);
}

/** Midpoint of a chart value: "96", "96-101", "96–101 cm" → 96 / 98.5. Null when there is no number. */
export function measureOf(v: unknown): number | null {
  const nums = String(v ?? "").replace(",", ".").match(/\d+(\.\d+)?/g)?.map(Number).filter((n) => n > 0 && n < 400) ?? [];
  if (!nums.length) return null;
  return nums.length >= 2 ? (nums[0] + nums[1]) / 2 : nums[0];
}

/** Which measurement best shows fit for the product: chest/bust for tops and dresses, waist for trousers and skirts, foot for shoes. */
const MEASURE_ORDER = ["chest", "bust", "waist", "hips", "hip", "length", "foot", "foot length", "shoulder", "inseam"];
function primaryMeasure(chartRows: { size: string; measurements: Record<string, string> }[], a: string, b: string): { name: string; a: number; b: number } | null {
  const ra = chartRows.find((r) => r.size.toLowerCase() === a.toLowerCase()), rb = chartRows.find((r) => r.size.toLowerCase() === b.toLowerCase());
  if (!ra || !rb) return null;
  const keys = [...new Set([...Object.keys(ra.measurements), ...Object.keys(rb.measurements)])]
    .sort((x, y) => (MEASURE_ORDER.indexOf(x.toLowerCase()) + 99) % 99 - (MEASURE_ORDER.indexOf(y.toLowerCase()) + 99) % 99);
  for (const k of keys) {
    const va = measureOf(ra.measurements[k]), vb = measureOf(rb.measurements[k]);
    if (va && vb) return { name: k, a: va, b: vb };
  }
  return null;
}

export interface FitComparison {
  shownSize: string | null; selectedSize: string;
  steps: number | null;           // + larger, − smaller than the size in the photos
  scale: number;                  // how much bigger/smaller to draw the garment (1 = as shown)
  approximate: boolean;           // true when based on the size order, not the seller's chart
  measure: { name: string; shownCm: number; selectedCm: number; diffCm: number } | null;
  label: string;                  // one plain line for the buyer
}

const ordinal = (n: number) => (n === 1 ? "one size" : n === 2 ? "two sizes" : `${n} sizes`);

/**
 * Compares the size the buyer picked with the size in the photos. Uses the seller's chart when it has a number for both
 * sizes; otherwise the size order (about 4% per size, held to 0.8×–1.3×) and says so.
 */
export function fitComparison(o: { shownSize?: string | null; selectedSize: string; sizes: string[]; chart?: { size: string; measurements: Record<string, string> }[];
  footCm?: Record<string, number> }): FitComparison {
  const sel = o.selectedSize, shown = o.shownSize?.trim() || null;
  if (!shown || sel === "One size") {
    return { shownSize: shown, selectedSize: sel, steps: null, scale: 1, approximate: true, measure: null,
      label: sel === "One size" ? "One size" : `Size ${sel} · the seller hasn't said which size the photos show` };
  }
  if (shown.toLowerCase() === sel.toLowerCase()) {
    return { shownSize: shown, selectedSize: sel, steps: 0, scale: 1, approximate: false, measure: null, label: `Size ${sel} · the size shown in the photos` };
  }
  const i = o.sizes.findIndex((s) => s.toLowerCase() === sel.toLowerCase()), j = o.sizes.findIndex((s) => s.toLowerCase() === shown.toLowerCase());
  const steps = i >= 0 && j >= 0 ? i - j : null;
  const chartM = primaryMeasure(o.chart ?? [], shown, sel);
  const footA = o.footCm?.[shown], footB = o.footCm?.[sel];
  const m = chartM ?? (footA && footB ? { name: "foot length", a: footA, b: footB } : null);
  const dir = (n: number) => (n > 0 ? "up from" : "down from");
  if (m) {
    const scale = Math.min(1.4, Math.max(0.7, m.b / m.a));
    const diff = Math.round((m.b - m.a) * 10) / 10;
    const rel = steps ? `${ordinal(Math.abs(steps))} ${dir(steps)} the ${shown} in the photos` : `compared with the ${shown} in the photos`;
    const cm = diff === 0 ? `the same ${m.name}` : `${Math.abs(diff)} cm ${diff > 0 ? "more" : "less"} at the ${m.name.toLowerCase()}`;
    return { shownSize: shown, selectedSize: sel, steps, scale: Math.round(scale * 1000) / 1000, approximate: false,
      measure: { name: m.name, shownCm: m.a, selectedCm: m.b, diffCm: diff }, label: `Size ${sel} · ${rel} · ${cm}` };
  }
  if (steps === null) return { shownSize: shown, selectedSize: sel, steps: null, scale: 1, approximate: true, measure: null, label: `Size ${sel} · the photos show ${shown}` };
  const scale = Math.min(1.3, Math.max(0.8, 1 + 0.04 * steps));
  return { shownSize: shown, selectedSize: sel, steps, scale: Math.round(scale * 1000) / 1000, approximate: true, measure: null,
    label: `Size ${sel} · ${ordinal(Math.abs(steps))} ${dir(steps)} the ${shown} in the photos (approximate)` };
}

const HTTPS_OWN = /^https:\/\/(firebasestorage\.googleapis\.com|storage\.googleapis\.com|res\.cloudinary\.com)\//;
const urlOk = (u: unknown): u is string => typeof u === "string" && u.length < 2000 && HTTPS_OWN.test(u);

/** Cleans one colour's media before it is stored. Only our own storage and image service URLs are kept. */
export function cleanColourMedia(colour: string, raw: any): ColourMedia {
  const images = (Array.isArray(raw?.images) ? raw.images : []).filter((x: any) => urlOk(x?.url)).slice(0, MAX_IMAGES_PER_COLOUR)
    .map((x: any) => ({ url: x.url, cutoutUrl: urlOk(x.cutoutUrl) ? x.cutoutUrl : null, source: x.source === "AI" ? "AI" : "SELLER" } as PreviewImage));
  const v = raw?.video;
  const video = v && urlOk(v.url) ? { url: v.url, posterUrl: urlOk(v.posterUrl) ? v.posterUrl : null, source: v.source === "AI" ? "AI" : "SELLER" } as PreviewVideo : null;
  return { colour: colour.trim().slice(0, 40), images, video };
}

/** What the buyer sees for a colour + size: that colour's own media when there is any, else the main media; plus the fit line. */
export function buyerPreview(l: { photoUrls?: string[]; videoUrl?: string | null; variantMedia?: Record<string, ColourMedia>; fashion?: { shownSize?: string | null; sizeChart?: any[] } },
  colour: string | null, size: string | null, sizes: string[], footCm?: Record<string, number>) {
  const cm = colour ? l.variantMedia?.[colourKey(colour)] : undefined;
  const own = !!cm && (cm.images.length > 0 || !!cm.video);
  return {
    colour, images: own && cm!.images.length ? cm!.images : (l.photoUrls ?? []).map((url) => ({ url, cutoutUrl: null, source: "SELLER" as MediaSource })),
    video: own ? cm!.video : l.videoUrl ? { url: l.videoUrl, posterUrl: null, source: "SELLER" as MediaSource } : null,
    colourShown: own ? colour : null,                       // null = the main photos (may be another colour)
    aiColour: own && (cm!.images.some((i) => i.source === "AI") || cm!.video?.source === "AI"),
    fit: size ? fitComparison({ shownSize: l.fashion?.shownSize ?? null, selectedSize: size, sizes, chart: l.fashion?.sizeChart ?? [], footCm }) : null,
  };
}

/** Cloudinary cut-out (background removed, transparent PNG) of an image hosted on our Cloudinary account, for the size comparison. */
export function cutoutUrl(secureUrl: string): string | null {
  if (!/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(secureUrl)) return null;
  return secureUrl.replace("/image/upload/", "/image/upload/e_background_removal/c_limit,w_900/f_png/").replace(/\.(jpe?g|webp|png)$/i, ".png");
}
