/**
 * Business portal addresses: an active corporate or courier organisation can have https://<name>.selonachipa.com, like a
 * restaurant headquarters. Same registry (domains/{slug}), same Cloudflare Worker and edge resolver (merchant_edge
 * answers kind "business" for these), so a name can never be held by two organisations of any kind.
 * OFF until a Super Admin switches it on (config/logisticsSubdomains.enabled) once selonachipa.com, its wildcard DNS
 * record and the Worker are live — before that, nothing would route to the address.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { defineString } from "firebase-functions/params";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { slugProblem } from "../restaurants/model";
import { audit, requireAdmin } from "../util";
import { lgAudit, requireLogistics } from "./orgs";

const BASE = defineString("MERCHANT_BASE_DOMAIN", { default: "selonachipa.com" });
const baseDomain = () => { try { return BASE.value() || "selonachipa.com"; } catch { return process.env.MERCHANT_BASE_DOMAIN || "selonachipa.com"; } };
const REDIRECT_DAYS = 90;
const settings = async () => (await db.doc("config/logisticsSubdomains").get()).data() ?? {};
const protectedNames = async () => ((await db.doc("config/restaurants").get()).get("protectedSlugs") as string[] | undefined) ?? [];

/** The organisation's address and whether addresses are switched on. */
export const logistics_domain = onCall(async (req) => {
  const { orgId } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const o = (await db.doc(`orgs/${orgId}`).get()).data() ?? {};
  const on = (await settings()).enabled === true;
  return { enabled: on, base: baseDomain(), slug: o.slug ?? null, url: on && o.slug ? `https://${o.slug}.${baseDomain()}` : null };
});

/** Choose or change the address (account owner / settings managers; the organisation must be active). */
export const logistics_domainSet = onCall(async (req) => {
  const { uid, orgId } = await requireLogistics(req, req.data?.orgId, "settings.manage", false);
  if ((await settings()).enabled !== true) throw new HttpsError("failed-precondition", "Business portal addresses aren't switched on yet.");
  const slug = String(req.data?.slug ?? "").toLowerCase().trim();
  const problem = slugProblem(slug, await protectedNames());
  if (problem) throw new HttpsError("invalid-argument", problem);
  const ref = db.doc(`orgs/${orgId}`);
  const out = await db.runTransaction(async (tx) => {
    const o = (await tx.get(ref)).data();
    if (!o || o.status !== "active") throw new HttpsError("failed-precondition", "Your organisation must be active first.");
    if (o.slug === slug) return { slug, before: slug };
    const d = db.doc(`domains/${slug}`), cur = (await tx.get(d)).data();
    const expired = cur?.status === "redirect" && (cur.until as Timestamp)?.toMillis() < Date.now();
    if (cur && !expired && cur.orgId !== orgId) throw new HttpsError("already-exists", `${slug} is taken. Choose another name.`);
    tx.set(d, { orgId, kind: "business", status: "active", redirectTo: null, until: null, claimedAt: FieldValue.serverTimestamp() });
    if (o.slug) tx.set(db.doc(`domains/${o.slug}`), { orgId, kind: "business", status: "redirect", redirectTo: slug, until: Timestamp.fromMillis(Date.now() + REDIRECT_DAYS * 864e5) });
    tx.update(ref, { slug, updatedAt: FieldValue.serverTimestamp() });
    return { slug, before: o.slug ?? null };
  });
  await lgAudit(orgId, uid, "domain.set", { slug: out.before }, { slug: out.slug });
  return { slug: out.slug, url: `https://${out.slug}.${baseDomain()}` };
});

/** Switch business addresses on or off (Super Admin, audited). Turn on only once the domain, DNS and Worker are live. */
export const admin_logisticsSubdomains = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const before = await settings();
  if (req.data?.enabled === undefined) return { enabled: before.enabled === true, base: baseDomain() };
  const reason = String(req.data?.reason ?? "").trim();
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason (kept in the audit log).");
  const enabled = req.data.enabled === true;
  if (enabled && req.data?.confirmDomainLive !== true) throw new HttpsError("failed-precondition", `Confirm that ${baseDomain()}, its wildcard DNS record and the Cloudflare Worker are live.`);
  await db.doc("config/logisticsSubdomains").set({ enabled, updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(a, "logistics.subdomains", "config/logisticsSubdomains", { enabled: before.enabled === true }, { enabled, reason }, req.rawRequest?.ip);
  return { enabled, base: baseDomain() };
});
