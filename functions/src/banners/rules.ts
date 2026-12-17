/**
 * Banner studio rules (pure). Sponsored banners on the app's welcome and home screens are built from a design template
 * (templates.json: one set per business type), a photo, words, an optional price and badge, and a call-to-action button
 * that opens a product, car, property, shop or an external https page.
 *
 * Stored as contentBlocks/advert-{slot} (type "advert") so apps before 7.42.0 keep showing them with their old design.
 */
import CATALOGUE from "./templates.json";

export type LinkKind = "listing" | "car" | "property" | "shop" | "url" | "none";
export type Layout = "split" | "photo" | "card" | "deal";
export type Template = { id: string; type: string; name: string; layout: Layout; colorA: string; colorB: string; ink: string; accent: string; accentInk: string };
export type BusinessType = { id: string; label: string; legacyCategory: string; cta: string; link: LinkKind; sample: { title: string; seller: string; priceText: string; badge: string } };

export const TEMPLATES = CATALOGUE.templates as Template[];
export const TYPES = CATALOGUE.types as BusinessType[];
export const CTAS = CATALOGUE.ctas as string[];
export const LAYOUTS = Object.keys(CATALOGUE.layouts) as Layout[];
export const LINK_KINDS: LinkKind[] = ["listing", "car", "property", "shop", "url", "none"];
export const PLACEMENTS = ["welcome", "home"] as const;
export const MAX_SLOTS = 10;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const templateById = (id: unknown) => TEMPLATES.find((t) => t.id === id) ?? null;
export const typeById = (id: unknown) => TYPES.find((t) => t.id === id) ?? null;
/** "#RRGGBB" → opaque ARGB number, the colour format the Android app reads. */
export const argb = (hex: string) => 0xff000000 + parseInt(hex.slice(1), 16);

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max + 1) : "");

/** External links: https only, a real host, no user:password@, no spaces. Returns a problem or null. */
export function checkExternalUrl(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return "Add the web address the button opens.";
  if (s.length > 500) return "The web address is too long (500 characters at most).";
  let u: URL;
  try { u = new URL(s); } catch { return "That web address isn't valid. It must start with https://"; }
  if (u.protocol !== "https:") return "Only secure https:// web addresses are allowed.";
  if (u.username || u.password) return "The web address must not contain a user name or password.";
  if (!u.hostname.includes(".") || /^[\d.]+$/.test(u.hostname) || u.hostname === "localhost") return "Use a public web address (a domain name, not an IP address).";
  return null;
}

/** Photos uploaded in the banner studio: Firebase Storage download URLs under content/banners/ only. */
export function isUploadedBannerImage(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.length > 2000) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname === "firebasestorage.googleapis.com" && /^\/v0\/b\/[^/]+\/o\/content%2Fbanners%2F[^/]+$/.test(u.pathname);
  } catch { return false; }
}

/** "K2,450" / "ZMW 2450.50" → 245000 ngwee for apps before 7.42.0 (they show a K amount); anything else → 0. */
export function legacyNgwee(priceText: string): number {
  const m = /^\s*(?:K|ZMW)\s*([\d,]+(?:\.\d{1,2})?)\s*$/i.exec(priceText);
  if (!m) return 0;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export type BannerInput = {
  slot?: unknown; templateId?: unknown; title?: unknown; seller?: unknown; priceText?: unknown; badge?: unknown; cta?: unknown;
  imageUrl?: unknown; imageFrom?: unknown; link?: { kind?: unknown; id?: unknown; url?: unknown } | null; placements?: unknown;
  active?: unknown; endsAtMs?: unknown;
};

/**
 * Checks a banner and builds the stored document. `targetImageUrl` is the linked item's own photo, looked up by the
 * server, used when the admin picks "Use the product's photo".
 */
export function checkBanner(input: BannerInput, nowMs: number, targetImageUrl: string | null = null) {
  const problems: string[] = [];
  const slot = Number(input.slot);
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_SLOTS) problems.push(`Pick a slot from 1 to ${MAX_SLOTS}.`);
  const t = templateById(input.templateId);
  if (!t) problems.push("Pick a design template.");
  const type = t ? typeById(t.type) : null;

  const title = str(input.title, 48), seller = str(input.seller, 60), priceText = str(input.priceText, 24), badge = str(input.badge, 14), cta = str(input.cta, 16);
  if (title.length < 3) problems.push("Type a headline (at least 3 characters).");
  if (title.length > 48) problems.push("Keep the headline to 48 characters so it fits on small phones.");
  if (seller.length > 60) problems.push("Keep the advertiser line to 60 characters.");
  if (priceText.length > 24) problems.push("Keep the price to 24 characters.");
  if (badge.length > 14) problems.push("Keep the badge to 14 characters.");
  if (cta.length > 16) problems.push("Keep the button text to 16 characters.");

  const kind = (LINK_KINDS as unknown[]).includes(input.link?.kind) ? (input.link!.kind as LinkKind) : null;
  if (!kind) problems.push("Choose what the button opens.");
  let link: { kind: LinkKind; id: string | null; url: string | null } = { kind: kind ?? "none", id: null, url: null };
  if (kind === "url") {
    const p = checkExternalUrl(input.link?.url);
    if (p) problems.push(p); else link = { kind, id: null, url: String(input.link!.url).trim() };
  } else if (kind && kind !== "none") {
    const id = typeof input.link?.id === "string" ? input.link.id.trim() : "";
    if (!ID.test(id)) problems.push(`Choose the ${kind === "listing" ? "product" : kind} the button opens.`); else link = { kind, id, url: null };
  }
  if (kind && kind !== "none" && cta.length < 2) problems.push("Type the button text, for example Shop now.");

  let imageUrl: string | null = null;
  if (input.imageFrom === "target") {
    if (!targetImageUrl) problems.push("The linked item has no photo. Upload one instead.");
    else imageUrl = targetImageUrl;
  } else if (input.imageUrl != null && input.imageUrl !== "") {
    if (!isUploadedBannerImage(input.imageUrl)) problems.push("Upload the photo in the banner studio (other image links aren't allowed).");
    else imageUrl = String(input.imageUrl);
  }
  if (t?.layout === "photo" && !imageUrl) problems.push(`The ${t.name} template is a full photo design: add a photo or pick another template.`);

  const placements = Array.isArray(input.placements) ? PLACEMENTS.filter((p) => (input.placements as unknown[]).includes(p)) : [];
  if (!placements.length) problems.push("Show it on the welcome screen, the home screen or both.");

  let endsAtMs: number | null = null;
  if (input.endsAtMs != null && input.endsAtMs !== "") {
    const e = Number(input.endsAtMs);
    if (!Number.isFinite(e) || e <= nowMs) problems.push("The end date must be in the future."); else endsAtMs = Math.round(e);
  }
  if (problems.length || !t) return { problems, doc: null };

  return {
    problems,
    doc: {
      type: "advert", slot, active: input.active !== false, templateId: t.id, businessType: t.type, layout: t.layout,
      colorA: argb(t.colorA), colorB: argb(t.colorB), ink: argb(t.ink), accent: argb(t.accent), accentInk: argb(t.accentInk),
      title, seller, priceText, badge, cta: link.kind === "none" ? "" : cta, imageUrl, link, placements: [...placements], endsAtMs,
      // Read by apps before 7.42.0
      category: type?.legacyCategory ?? "produce", priceNgwee: legacyNgwee(priceText), listingId: link.kind === "listing" ? link.id : null,
    },
  };
}

/** Is a linked item one buyers can open? */
export function targetIsLive(kind: LinkKind, d: Record<string, any> | undefined): boolean {
  if (!d) return false;
  if (kind === "listing") return d.status === "live";
  if (kind === "car") return ["AVAILABLE", "RESERVED"].includes(d.status);
  if (kind === "property") return ["ACTIVE", "UNDER_OFFER", "RESERVED"].includes(d.status);
  if (kind === "shop") return d.role === "SELLER" && d.disabled !== true;
  return true;
}
