/**
 * WhatsApp "Buy now" (advert listing plan, item 7).
 *
 *  - listing_shareLink: a tracked link per share — https://<host>/l/{listingId}?buy=1&s={shareId} — and the WhatsApp text.
 *    shareLinks/{shareId} records who shared it (seller, agent or buyer), clicks and orders, for attribution.
 *  - The link opens the app directly when it's installed (verified App Link: /.well-known/assetlinks.json below), and the
 *    app goes straight to checkout for that listing, after log in or sign-up if needed.
 *  - Without the app, listing_preview (discovery.ts) shows the product with "Buy now in the app", which opens the app via an
 *    Android intent link or, if it isn't installed, the Play Store with an install referrer carrying the listing and share id.
 *  - Checkout always happens in the app (order_create records shareId); the web page never takes payment.
 */
import { randomBytes } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { defineString } from "firebase-functions/params";
import { HttpsError, onRequest } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { TRACKING_BASE_URL, db } from "./config";
import { requireUser, str } from "./util";
import { escrowPromise } from "./payments/partPay";

export const PACKAGE = "selo.Nachipa01";
/** SHA-256 fingerprints of the app's signing certificates (comma-separated), published for App Link verification. */
const ANDROID_CERT_SHA256 = defineString("ANDROID_CERT_SHA256", { default: "" });

const read = (p: { value(): string }, env: string) => { try { return p.value() || process.env[env] || ""; } catch { return process.env[env] || ""; } };
export const publicBase = () => { let t = ""; try { t = TRACKING_BASE_URL.value(); } catch { t = process.env.TRACKING_BASE_URL ?? ""; } return (t || "https://selonachipa.com/t/").replace(/\/t\/?$/, ""); };

export const buyLink = (base: string, listingId: string, shareId: string) => `${base}/l/${encodeURIComponent(listingId)}?buy=1&s=${encodeURIComponent(shareId)}`;
export const shareText = (title: string, priceNgwee: number, url: string, promise = "your money is held until a rider collects your order") =>
  `${title} — K${(priceNgwee / 100).toFixed(2)} on SeloNaChipa\n🛡️ Pay safely with Selo Escrow: ${promise}. No app needed.\n🛒 Buy now: ${url}`;
/** What the Play Store passes to the app after install, so it can open this listing's checkout. */
export const installReferrer = (listingId: string, shareId: string | null) => `listing=${listingId}${shareId ? `&s=${shareId}` : ""}&buy=1`;
export const playStoreUrl = (listingId: string, shareId: string | null) =>
  `https://play.google.com/store/apps/details?id=${PACKAGE}&referrer=${encodeURIComponent(installReferrer(listingId, shareId))}`;
/** Opens the app on Android when installed; otherwise Chrome follows the fallback (Play Store with the referrer). */
export const androidIntentUrl = (listingId: string, shareId: string | null) =>
  `intent://listing/${listingId}?buy=1${shareId ? `&s=${shareId}` : ""}#Intent;scheme=selonachipa;package=${PACKAGE};S.browser_fallback_url=${encodeURIComponent(playStoreUrl(listingId, shareId))};end`;
export const assetLinks = (fingerprints: string[]) => [{ relation: ["delegate_permission/common.handle_all_urls"],
  target: { namespace: "android_app", package_name: PACKAGE, sha256_cert_fingerprints: fingerprints } }];
export const cleanShareId = (v: unknown) => { const s = String(v ?? ""); return /^[A-Za-z0-9_-]{6,40}$/.test(s) ? s : null; };

export const listing_shareLink = onCall(async (req) => {
  const { uid, role } = requireUser(req);
  const listingId = str(req.data?.listingId, "listing", 80);
  const l = await db.doc(`listings/${listingId}`).get();
  if (!l.exists || l.get("status") !== "live") throw new HttpsError("failed-precondition", "Only live listings can be shared.");
  if (l.get("origin")) throw new HttpsError("failed-precondition", "This product is sold on another platform; share it from there.");
  const shareId = randomBytes(9).toString("base64url");
  const channel = ["whatsapp", "facebook", "other"].includes(req.data?.channel) ? req.data.channel : "whatsapp";
  await db.doc(`shareLinks/${shareId}`).set({ listingId, sharerUid: uid, sharerRole: role, sellerUid: l.get("sellerUid") ?? null, agentUid: l.get("agentUid") ?? null,
    channel, clicks: 0, installs: 0, orders: 0, createdAt: FieldValue.serverTimestamp() });
  const url = buyLink(publicBase(), listingId, shareId);
  return { shareId, url, text: shareText(String(l.get("title") ?? ""), Number(l.get("priceNgwee") ?? 0), url, escrowPromise(l.data() ?? {})) };
});

/** /.well-known/assetlinks.json — lets Android verify that /l/ links belong to the app (Hosting skips dot-folders, so a function serves it). */
export const well_known = onRequest(async (req, res) => {
  if (!req.path.endsWith("/assetlinks.json")) { res.status(404).send("Not found"); return; }
  const fps = read(ANDROID_CERT_SHA256, "ANDROID_CERT_SHA256").split(",").map((s) => s.trim().toUpperCase()).filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));
  res.set("Content-Type", "application/json").set("Cache-Control", "public, max-age=3600").send(JSON.stringify(assetLinks(fps)));
});
