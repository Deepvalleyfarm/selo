/** Demo-mode stand-ins for the banner studio callables, using the server's own validation (functions/src/banners/rules.ts). */
import { demo, demoAudit, demoChanged, demoPatch } from "../lib/demo";
import { checkBanner } from "../lib/banners";

const FAKE_UPLOAD = "https://firebasestorage.googleapis.com/v0/b/demo/o/content%2Fbanners%2Fdemo.jpg";
const local = (u: unknown) => typeof u === "string" && (u.startsWith("blob:") || u.startsWith("data:"));

export const bannerDemoFns: Record<string, (d: any) => unknown> = {
  admin_bannerSave: (d) => {
    const target = d.link?.id ? (demo.listings ?? []).find((l) => l.id === d.link.id) : null;
    if (d.link?.kind === "listing" && d.link.id && (!target || target.status !== "live")) return { ok: false, problems: ["That product isn't live, so buyers couldn't open it. Pick another."] };
    const { problems, doc } = checkBanner({ ...d, imageUrl: local(d.imageUrl) ? FAKE_UPLOAD : d.imageUrl }, Date.now(), d.imageFrom === "target" ? d.imageUrl : null);
    if (!doc) return { ok: false, problems };
    const saved = { ...doc, imageUrl: local(d.imageUrl) || d.imageFrom === "target" ? d.imageUrl : doc.imageUrl, updatedBy: "you (demo)" };
    demoPatch("contentBlocks", `advert-${doc.slot}`, saved);
    demoAudit("banner.save", `contentBlocks/advert-${doc.slot}`, null, saved);
    return { ok: true, problems: [], id: `advert-${doc.slot}`, banner: saved };
  },
  admin_bannerRemove: (d) => {
    demo.contentBlocks = (demo.contentBlocks ?? []).filter((r) => r.id !== `advert-${d.slot}`);
    demoChanged(); demoAudit("banner.remove", `contentBlocks/advert-${d.slot}`, null, null);
    return { ok: true };
  },
  admin_bannerTargets: (d) => {
    if (d.kind !== "listing") return { items: [] };
    const q = String(d.q ?? "").toLowerCase();
    return { items: (demo.listings ?? []).filter((l) => l.status === "live" && (!q || `${l.title} ${l.sellerName}`.toLowerCase().includes(q)))
      .map((l) => ({ id: l.id, title: l.title, seller: l.sellerName, priceText: `K${(Number(l.priceNgwee) / 100).toLocaleString("en-ZM")}`, imageUrl: null })) };
  },
};
