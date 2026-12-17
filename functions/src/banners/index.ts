/**
 * Banner studio callables (back office, moderator role). See rules.ts and docs/BANNER_STUDIO.md.
 *   admin_bannerSave    validate a banner against its template and publish it to contentBlocks/advert-{slot}
 *   admin_bannerRemove  take a slot down
 *   admin_bannerTargets find the product, car, property or shop a button opens (prefills words, price and photo)
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { formatMoney } from "../country/commerce";
import { audit, requireAdmin } from "../util";
import { titleOf } from "../auto/core";
import { coverOf } from "../auto/store";
import { cover } from "../realestate/store";
import { businessName } from "../shops";
import { checkBanner, LINK_KINDS, MAX_SLOTS, targetIsLive, type LinkKind } from "./rules";

const price = (minor: unknown, currency: unknown) => (typeof minor === "number" && minor > 0 ? formatMoney(Math.round(minor), String(currency ?? "ZMW")).replace(/\.00$/, "") : "");
const COLL: Record<string, string> = { listing: "listings", car: "vehicles", property: "properties", shop: "users" };

/** What the studio shows for a linked item (and the photo it can reuse). */
export function describeTarget(kind: LinkKind, id: string, d: Record<string, any>) {
  if (kind === "listing") return { id, title: String(d.title ?? ""), seller: String(d.sellerName ?? ""), priceText: price(d.priceNgwee, d.currency), imageUrl: d.thumbUrl ?? d.photoUrls?.[0] ?? null };
  if (kind === "car") return { id, title: titleOf(d.specs ?? {}), seller: [d.dealerName, d.town].filter(Boolean).join(" · "), priceText: price(d.priceMinor, d.currency), imageUrl: coverOf(d).url };
  if (kind === "property") return { id, title: String(d.title ?? ""), seller: [d.sellerName, d.suburb ?? d.town].filter(Boolean).join(" · "), priceText: price(d.priceMinor, d.currency), imageUrl: cover(d) };
  return { id, title: businessName(d), seller: String(d.district ?? d.zone ?? ""), priceText: "", imageUrl: d.photoUrl ?? null };
}

async function loadTarget(kind: LinkKind, id: string) {
  const s = await db.collection(COLL[kind]).doc(id).get();
  return s.exists ? (s.data() as Record<string, any>) : undefined;
}

export const admin_bannerSave = onCall(async (req) => {
  const a = requireAdmin(req, "moderator");
  const input = req.data ?? {};
  const kind = input.link?.kind as LinkKind;
  let targetImage: string | null = null;
  if (["listing", "car", "property", "shop"].includes(kind) && typeof input.link?.id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(input.link.id)) {
    const d = await loadTarget(kind, input.link.id);
    if (!targetIsLive(kind, d)) return { ok: false, problems: [`That ${kind === "listing" ? "product" : kind} isn't live, so buyers couldn't open it. Pick another.`] };
    targetImage = describeTarget(kind, input.link.id, d!).imageUrl ?? null;
  }
  const { problems, doc } = checkBanner(input, Date.now(), targetImage);
  if (!doc) return { ok: false, problems };
  const ref = db.doc(`contentBlocks/advert-${doc.slot}`);
  const before = (await ref.get()).data() ?? null;
  await ref.set({ ...doc, updatedBy: a.uid, updatedAt: FieldValue.serverTimestamp(), updatedAtMs: Date.now() });
  await audit(a, "banner.save", ref.path, before, doc, req.rawRequest?.ip);
  return { ok: true, problems: [], id: ref.id, banner: doc };
});

export const admin_bannerRemove = onCall(async (req) => {
  const a = requireAdmin(req, "moderator");
  const slot = Number(req.data?.slot);
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_SLOTS) throw new HttpsError("invalid-argument", "Unknown slot.");
  const ref = db.doc(`contentBlocks/advert-${slot}`);
  const before = (await ref.get()).data() ?? null;
  await ref.delete();
  await audit(a, "banner.remove", ref.path, before, null, req.rawRequest?.ip);
  return { ok: true };
});

export const admin_bannerTargets = onCall(async (req) => {
  requireAdmin(req, "moderator");
  const kind = req.data?.kind as LinkKind;
  if (!LINK_KINDS.includes(kind) || kind === "url" || kind === "none") throw new HttpsError("invalid-argument", "Choose a product, car, property or shop.");
  const raw = String(req.data?.q ?? "").trim(), q = raw.toLowerCase().slice(0, 60);
  if (/^[A-Za-z0-9_-]{6,128}$/.test(raw)) { // a pasted ID
    const d = await loadTarget(kind, raw);
    if (d && targetIsLive(kind, d)) return { items: [describeTarget(kind, raw, d)] };
  }
  const c = db.collection(COLL[kind]);
  const snap = await (kind === "listing" ? c.where("status", "==", "live").orderBy("publishedAt", "desc").limit(400)
    : kind === "car" ? c.where("status", "==", "AVAILABLE").limit(400)
    : kind === "property" ? c.where("status", "==", "ACTIVE").limit(400)
    : c.where("role", "==", "SELLER").limit(400)).get();
  const items = snap.docs.filter((s) => targetIsLive(kind, s.data())).map((s) => describeTarget(kind, s.id, s.data()))
    .filter((t) => !q || `${t.title} ${t.seller}`.toLowerCase().includes(q)).slice(0, 12);
  return { items };
});
