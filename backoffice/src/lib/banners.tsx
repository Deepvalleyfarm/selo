/**
 * Banner studio: the template catalogue and the live preview. The catalogue and the validation are the server's own
 * (functions/src/banners), so the preview, the demo and the published banner always agree.
 */
import type { CSSProperties } from "react";
import { argb, checkBanner, CTAS, LAYOUTS, TEMPLATES, TYPES, typeById, templateById, type Layout, type LinkKind, type Template } from "../../../functions/src/banners/rules";

export { argb, checkBanner, CTAS, LAYOUTS, TEMPLATES, TYPES, typeById, templateById };
export type { Layout, LinkKind, Template };

export const TYPE_EMOJI: Record<string, string> = { food: "🍲", groceries: "🥬", clothing: "👗", cars: "🚗", realestate: "🏠", electronics: "📱", beauty: "💄",
  home: "🛋️", solar: "☀️", hardware: "🔨", services: "🎟️" };
export const LINK_LABEL: Record<LinkKind, string> = { listing: "A product", car: "A car", property: "A property", shop: "A shop", url: "A web page (outside the app)", none: "Nothing (no button)" };
/** Old banners (before the studio) used a theme name. */
const LEGACY_TYPE: Record<string, string> = { produce: "groceries", electronics: "electronics", food: "food", solar: "solar", fashion: "clothing" };

export type Banner = {
  slot: number; templateId: string; title: string; seller: string; priceText: string; badge: string; cta: string;
  imageUrl: string | null; imageFrom?: "target" | null; link: { kind: LinkKind; id: string | null; url: string | null; label?: string };
  placements: ("welcome" | "home")[]; active: boolean; endsAtMs: number | null;
};

const hex = (n: unknown, fallback: string) => typeof n === "number" ? `#${(n & 0xffffff).toString(16).padStart(6, "0")}` : fallback;

/** A stored contentBlocks advert (studio or older) → editable banner. */
export function fromDoc(slot: number, d: any | undefined): Banner {
  const type = d?.businessType ?? LEGACY_TYPE[d?.category] ?? "electronics";
  // Older banners (no template) are drawn as "split" in the app, so preview them that way.
  const t = templateById(d?.templateId) ?? TEMPLATES.find((x) => x.type === type && x.layout === "split") ?? TEMPLATES.find((x) => x.type === type)!;
  const priceText = d?.priceText ?? (d?.priceNgwee ? `K${(d.priceNgwee / 100).toLocaleString("en-ZM")}` : "");
  const link = d?.link ?? (d?.listingId ? { kind: "listing", id: d.listingId, url: null } : { kind: "none", id: null, url: null });
  return { slot, templateId: t.id, title: d?.title ?? "", seller: d?.seller ?? "", priceText, badge: d?.badge ?? "", cta: d?.cta ?? typeById(t.type)!.cta,
    imageUrl: d?.imageUrl ?? null, link, placements: d?.placements ?? ["welcome", "home"], active: d?.active ?? true, endsAtMs: d?.endsAtMs ?? null };
}

/** Colours of a stored banner win (they were frozen at publish time); otherwise the template's. */
function colours(b: Banner, doc?: any) {
  const t = templateById(b.templateId)!;
  const own = doc && (!doc.templateId ? b.templateId === fromDoc(b.slot, doc).templateId : doc.templateId === b.templateId);
  return { layout: t.layout as Layout, a: own ? hex(doc.colorA, t.colorA) : t.colorA, b: own ? hex(doc.colorB, t.colorB) : t.colorB,
    ink: t.ink, accent: t.accent, accentInk: t.accentInk, type: t.type };
}

/** The banner as the app draws it (Android AdvertCarousel), 328 × 196 at scale 1. */
export function BannerPreview({ b, doc, label, scale = 1, dim }: { b: Banner; doc?: any; label?: string; scale?: number; dim?: boolean }) {
  const c = colours(b, doc);
  const layout: Layout = c.layout;
  const W = 328, H = 196;
  const showCta = b.link.kind !== "none" && b.cta;
  const chip: CSSProperties = { fontSize: 10, fontWeight: 800, background: "rgba(0,0,0,.28)", color: "#fff", padding: "3px 8px", borderRadius: 6, letterSpacing: .2 };
  const badge = b.badge ? <span style={{ fontSize: 11, fontWeight: 900, background: c.accent, color: c.accentInk, padding: "4px 9px", borderRadius: 99, boxShadow: "0 2px 6px rgba(0,0,0,.2)" }}>{b.badge}</span> : null;
  const cta = showCta ? <span style={{ background: c.accent, color: c.accentInk, borderRadius: 99, padding: "7px 14px", fontSize: 12, fontWeight: 800, whiteSpace: "nowrap" }}>{b.cta}</span> : null;
  const ink = layout === "photo" ? "#fff" : c.ink;
  const words = <div style={{ display: "grid", gap: 2, maxWidth: layout === "photo" ? "100%" : "62%" }}>
    <b style={{ fontSize: 18, lineHeight: "21px", color: ink, fontWeight: 900, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{b.title || "Your headline"}</b>
    {b.seller && <span style={{ fontSize: 11.5, color: ink, opacity: .9, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{b.seller}</span>}
  </div>;
  const bottom = <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
    <b style={{ flex: 1, fontSize: layout === "deal" ? 22 : 17, color: ink, fontWeight: 900 }}>{b.priceText}</b>{cta}
  </div>;
  const img = (style: CSSProperties) => b.imageUrl
    ? <img src={b.imageUrl} alt="" style={{ objectFit: "cover", ...style }} />
    : <div style={{ display: "grid", placeItems: "center", fontSize: 44, background: "rgba(255,255,255,.18)", ...style }}>{TYPE_EMOJI[c.type] ?? "🛍️"}</div>;
  const frame: CSSProperties = { position: "relative", width: W, height: H, borderRadius: 18, overflow: "hidden", fontFamily: "inherit", opacity: dim ? .45 : 1,
    background: `linear-gradient(135deg, ${c.a}, ${c.b})` };
  let body;
  if (layout === "photo") body = <>
    {b.imageUrl ? img({ position: "absolute", inset: 0, width: "100%", height: "100%" })
      : <div style={{ position: "absolute", right: -10, top: -20, fontSize: 150, opacity: .35 }} title="Full photo design: add a photo">{TYPE_EMOJI[c.type] ?? "🛍️"}</div>}
    <div style={{ position: "absolute", inset: 0, background: `linear-gradient(180deg, rgba(0,0,0,.05) 25%, ${c.a}ee 100%)` }} />
    <div style={{ position: "absolute", top: 14, right: 14 }}>{badge}</div>
    <div style={{ position: "absolute", left: 16, right: 16, bottom: 14 }}>{words}{bottom}</div>
  </>;
  else if (layout === "card") body = <>
    {img({ position: "absolute", right: 0, top: 0, width: "40%", height: "100%", borderRadius: "40px 0 0 40px" })}
    <div style={{ position: "absolute", left: 16, top: 34, right: "42%", display: "grid", gap: 4, justifyItems: "start" }}>{badge}{words}
      <b style={{ fontSize: 16, color: ink, fontWeight: 900, whiteSpace: "nowrap" }}>{b.priceText}</b></div>
    {cta && <div style={{ position: "absolute", left: 16, bottom: 14 }}>{cta}</div>}
  </>;
  else if (layout === "deal") body = <>
    {img({ position: "absolute", right: 14, bottom: 52, width: 96, height: 96, borderRadius: 16, border: "3px solid rgba(255,255,255,.7)" })}
    {b.badge && <div style={{ position: "absolute", right: 10, top: 8, width: 70, height: 70, borderRadius: "50%", background: c.accent, color: c.accentInk, display: "grid", placeItems: "center",
      textAlign: "center", fontWeight: 900, fontSize: b.badge.length > 6 ? 11 : 17, lineHeight: 1.05, padding: 6, transform: "rotate(-10deg)", boxShadow: "0 4px 12px rgba(0,0,0,.25)", zIndex: 1 }}>{b.badge}</div>}
    <div style={{ position: "absolute", left: 16, top: 36 }}>{words}</div>
    <div style={{ position: "absolute", left: 16, right: 16, bottom: 14 }}>{bottom}</div>
  </>;
  else body = <>
    {img({ position: "absolute", right: 16, top: 30, width: 96, height: 96, borderRadius: "50%", border: "3px solid rgba(255,255,255,.55)" })}
    <div style={{ position: "absolute", right: 12, top: 26 }}>{badge}</div>
    <div style={{ position: "absolute", left: 16, right: 16, bottom: 14 }}>{words}{bottom}</div>
  </>;
  return <div style={{ width: W * scale, height: H * scale, flex: "none" }}>
    <div style={{ ...frame, transform: `scale(${scale})`, transformOrigin: "top left" }}>
      {body}
      <span style={{ ...chip, position: "absolute", left: 14, top: 12 }}>{label ?? "SPONSORED"}</span>
    </div>
  </div>;
}

/** A template card in the gallery, filled with the admin's words or the business type's sample. */
export function sampleFor(t: Template, b?: Banner): Banner {
  const s = typeById(t.type)!.sample;
  return { slot: 0, templateId: t.id, title: b?.title || s.title, seller: b?.seller || s.seller, priceText: b?.priceText || s.priceText, badge: b?.badge || s.badge,
    cta: b?.cta || typeById(t.type)!.cta, imageUrl: b?.imageUrl ?? null, link: { kind: "listing", id: null, url: null }, placements: ["home"], active: true, endsAtMs: null };
}
