/**
 * A Territory Partner's own web address, https://<name>.selonachipa.com: claimed in the shared domains registry when the
 * partner is activated (same registry, Cloudflare Worker and edge resolver as restaurants and business accounts, so a
 * name is never held twice). It opens the partner portal for that partner; the owner and staff sign in there with their
 * own SeloNaChipa number and PIN. Addresses answer once business addresses are switched on (config/logisticsSubdomains).
 */
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../config";
import { slugProblem } from "../restaurants/model";

/** "Copperbelt Ventures Ltd" → "copperbelt-ventures". Pure. */
export function slugFor(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/\b(limited|ltd|plc|inc|llc|company|co)\b\.?/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36).replace(/-+$/, "") || "partner";
}

export async function claimPartnerSlug(orgId: string): Promise<string | null> {
  const ref = db.doc(`orgs/${orgId}`);
  const o = (await ref.get()).data();
  if (!o) return null;
  if (o.slug) return o.slug;
  const base = slugFor(String(o.tradingName || o.name || "partner"));
  const protectedNames = ((await db.doc("config/restaurants").get()).get("protectedSlugs") as string[] | undefined) ?? [];
  for (let i = 0; i < 20; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    if (slugProblem(slug, protectedNames)) continue;
    const ok = await db.runTransaction(async (tx) => {
      const d = db.doc(`domains/${slug}`);
      if ((await tx.get(d)).exists) return false;
      tx.set(d, { orgId, kind: "business", status: "active", redirectTo: null, until: null, claimedAt: FieldValue.serverTimestamp() });
      tx.update(ref, { slug });
      return true;
    });
    if (ok) return slug;
  }
  return null;
}
