/**
 * Free publishing for Real Estate. Sellers and agents list and renew at no cost in every country: nothing here asks for
 * money, reads a fee from the configuration or starts a payment. A submitted listing goes straight to the moderation
 * outcome (review, or live where the low-risk rule allows). Paid boosting is separate and only for a live listing
 * (seller.ts, re_chargePay).
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { notify } from "../util";
import { cleanSpecs, countryCfg, listingDays, type CountryRe, type ReConfig } from "./core";
import { R, countryOn, now, reConfig } from "./store";
import { db } from "../config";

const DAY = 86_400_000;
/** Statuses a seller can submit from. PENDING_PAYMENT exists only on listings started before listing became free. */
export const SUBMITTABLE = ["DRAFT", "PENDING_PAYMENT", "REJECTED", "EXPIRED"];
const FREE = "Listing is free: nothing was charged.";
const REVIEW_TEXT = "It goes live after a quick check, usually within a day.";

/** What the seller still has to add before the listing can be submitted. */
export async function publishProblems(id: string, l: any): Promise<string[]> {
  const p: string[] = [];
  if (!l.title || l.title.length < 8) p.push("Add a title.");
  if (!(l.priceMinor > 0)) p.push("Enter the price.");
  if (!(l.media?.photos ?? l["media.photos"] ?? []).length) p.push("Add at least one photo.");
  if (!l.town) p.push("Add the town or city.");
  if (!(await R.listingPrivate(id).get()).get("gps")) p.push("Set the property's location on the map (drop a pin, or tap \"I'm at the property\").");
  if (!l.description || l.description.length < 40) p.push("Write a description (or use the assistant and approve it).");
  if (!l.interest) p.push("Say what your interest in the property is.");
  p.push(...cleanSpecs(l.category, l.specs ?? {}).problems);
  if (["AGENT_MANDATE", "REPRESENTATIVE", "MANAGER"].includes(l.interest) && !(l.docKeys ?? []).includes("mandate")) p.push("Upload your authority to market this property.");
  if (l.purpose === "RENT" && !l.rent) p.push("Add the rental terms.");
  return p;
}

/** The moderation outcome of a submission: live where the low-risk rule allows it, otherwise waiting for review. */
export function submissionUpdate(l: any, sellerStatus: string | undefined, cfg: ReConfig, c: CountryRe, by: string, forceReview = false) {
  const live = !forceReview && cfg.autoApproveLowRisk && !(l.flags ?? []).length && sellerStatus === "APPROVED";
  const t = now(), status = live ? "ACTIVE" : "PENDING_REVIEW";
  return { live, status, upd: { status, submittedAtMs: t, updatedAtMs: t, statusHistory: FieldValue.arrayUnion({ status, atMs: t, by, action: "submit" }),
    ...(live ? { publishedAtMs: l.publishedAtMs ?? t, expiresAtMs: t + listingDays(c, l.purpose) * DAY, lastVerifiedAtMs: t } : {}) } as Record<string, unknown> };
}

/** Moves a listing on once: a repeat finds it already submitted and changes nothing (no second review or notification). */
async function moveOn(id: string, from: string[], by: string, forceReview = false) {
  const cfg = await reConfig();
  const out = await db.runTransaction(async (tx) => {
    const ls = await tx.get(R.listing(id));
    const l = ls.data();
    if (!l) throw new HttpsError("not-found", "Listing not found.");
    if (!from.includes(l.status)) return { changed: false, live: false, status: String(l.status), l };
    const s = await tx.get(R.seller(l.sellerUid));
    const r = submissionUpdate(l, s.get("status"), cfg, countryCfg(cfg, l.countryCode), by, forceReview);
    tx.update(ls.ref, r.upd);
    return { changed: true, live: r.live, status: r.status, l };
  });
  if (out.changed) {
    if (out.live) await (await import("./listings")).afterPublish(id).catch((e) => logger.warn("re afterPublish", String(e)));
    await notify(out.l.sellerUid, out.live ? "Listing is live" : "Listing submitted", out.live ? `${out.l.title} is now visible to buyers. ${FREE}` : `${out.l.title}: ${REVIEW_TEXT} ${FREE}`,
      "RE_LISTING", `selo://property/listing/${id}`).catch(() => undefined);
  }
  return out;
}

export type Submitted = { ok: true; status: string; already: boolean; message: string };
const stateText = (status: string) => (status === "ACTIVE" ? "Your listing is live." : status === "PENDING_REVIEW" ? `Your listing is submitted. ${REVIEW_TEXT}` : "Your changes are saved.");

/** Submit a listing for free. Checks (seller approval, details, documents) are the same as always. */
export async function submitListing(id: string, uid: string): Promise<Submitted> {
  const L = await import("./listings");
  const s = await L.sellerFor(uid);
  const l = (await R.listing(id).get()).data();
  if (!l || l.sellerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
  if (!SUBMITTABLE.includes(l.status)) {
    if (["SUSPENDED", "ARCHIVED"].includes(l.status)) throw new HttpsError("failed-precondition", `A ${String(l.status).toLowerCase()} listing can't be submitted.`);
    return { ok: true, status: l.status, already: true, message: `${stateText(l.status)} ${FREE}` };
  }
  await countryOn(String(l.countryCode ?? s.countryCode ?? "ZM"));
  if (s.status !== "APPROVED") throw new HttpsError("failed-precondition", s.status === "PENDING" ? "You can draft listings while compliance reviews your profile; you can publish once you're approved." : "Your seller account must be approved before you publish.");
  const p = await publishProblems(id, l);
  if (p.length) throw new HttpsError("failed-precondition", p.join(" "));
  // The fraud scan runs before the outcome is decided; if it can't run, a moderator looks at the listing.
  const scanned = await L.scanListing(id).then(() => true, (e) => { logger.warn("re scan", String(e)); return false; });
  const out = await moveOn(id, SUBMITTABLE, uid, !scanned);
  return { ok: true, status: out.status, already: !out.changed, message: `${stateText(out.status)} ${FREE}` };
}

/** A renewed listing runs a full period from today. Renewing again doesn't add up, so unattended listings still expire. */
export const renewedUntil = (expiresAtMs: number | null | undefined, days: number, t: number) => Math.max(Number(expiresAtMs ?? 0), t + days * DAY);

/** Renew for free: a live or paused listing gets a full period from today; an expired one goes back through moderation. */
export async function renewListing(id: string, uid: string): Promise<Submitted & { expiresAtMs: number | null }> {
  await (await import("./listings")).sellerFor(uid);
  const cfg = await reConfig();
  const r = await db.runTransaction(async (tx) => {
    const ls = await tx.get(R.listing(id));
    const l = ls.data();
    if (!l || l.sellerUid !== uid) throw new HttpsError("not-found", "Listing not found.");
    if (!["ACTIVE", "PAUSED"].includes(l.status)) return { status: String(l.status), until: null, countryCode: l.countryCode };
    const until = renewedUntil(l.expiresAtMs, listingDays(countryCfg(cfg, l.countryCode), l.purpose), now());
    tx.update(ls.ref, { expiresAtMs: until, renewedAtMs: now(), updatedAtMs: now() });
    return { status: String(l.status), until, countryCode: l.countryCode };
  });
  if (r.until) return { ok: true, status: r.status, already: false, expiresAtMs: r.until, message: `Renewed until ${new Date(r.until).toISOString().slice(0, 10)}. Renewing is free: nothing was charged.` };
  if (r.status === "PENDING_REVIEW") return { ok: true, status: r.status, already: true, expiresAtMs: null, message: `${stateText(r.status)} Renewing is free: nothing was charged.` };
  if (r.status !== "EXPIRED") throw new HttpsError("failed-precondition", "Only live, paused or expired listings can be renewed.");
  await countryOn(String(r.countryCode ?? "ZM"));
  const out = await moveOn(id, ["EXPIRED"], uid);
  return { ok: true, status: out.status, already: !out.changed, expiresAtMs: null, message: `${stateText(out.status)} Renewing is free: nothing was charged.` };
}

/**
 * Listings left at PENDING_PAYMENT from when listing had a fee: the seller had already submitted them, so they go to
 * review (never straight to live: they may be old). One that can no longer be submitted returns to draft with the reason.
 * Safe to run any number of times and alongside a late payment: each listing moves once.
 */
export async function releaseUnpaidListings(limit = 200) {
  const cfg = await reConfig();
  const q = await R.listings().where("status", "==", "PENDING_PAYMENT").limit(limit).get();
  let released = 0, returned = 0;
  for (const d of q.docs) {
    try {
      const l = d.data();
      const seller = (await R.seller(l.sellerUid).get()).get("status");
      if (!countryCfg(cfg, l.countryCode).enabled) continue; // waits until the country is open
      const why = seller !== "APPROVED" ? "Your seller account must be approved before you publish."
        : (await publishProblems(d.id, l)).join(" ");
      if (!why) { if ((await moveOn(d.id, ["PENDING_PAYMENT"], "system", true)).changed) released++; continue; }
      const back = await db.runTransaction(async (tx) => {
        if ((await tx.get(d.ref)).get("status") !== "PENDING_PAYMENT") return false;
        tx.update(d.ref, { status: "DRAFT", updatedAtMs: now(), statusHistory: FieldValue.arrayUnion({ status: "DRAFT", atMs: now(), by: "system", action: "listing_now_free", note: why }) });
        return true;
      });
      if (!back) continue;
      returned++;
      await notify(l.sellerUid, "Listing is now free", `${l.title ?? "Your property"} is saved as a draft and you can submit it without paying. First: ${why}`, "RE_LISTING", `selo://property/listing/${d.id}`).catch(() => undefined);
    } catch (e) { logger.warn("re release unpaid listing", { id: d.id, error: String(e) }); }
  }
  return { released, returned };
}
