/**
 * Selo Escrow for every seller: secure payment links.
 *
 * A seller (or anyone) shares a product on WhatsApp or Facebook. The link (/l/{id}?buy=1&s=…) shows the product as
 * posted — photos or video, description, price, sizes and colours in stock, location — and a "Buy securely" button
 * that opens the web checkout (/buy/{id}). Someone without SeloNaChipa confirms their number with an SMS code and gets
 * a buyer profile; the order is then placed with the SAME callables the app uses (order_quote, order_create): mobile
 * money only, money held in escrow, released to the seller only after delivery with the delivery code.
 *
 * Accounts:
 *   - a number with no account → a light buyer profile (lite: true, no PIN). Signing up in the app later with the same
 *     number (after the SMS code) turns it into a full account and keeps its orders (auth.ts).
 *   - a full buyer account → logs in with its PIN on the web (auth_loginWithPin), never by SMS code alone.
 *   - a seller, agent or rider number → buys in the app (the web never signs those accounts in).
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { getAuth } from "firebase-admin/auth";
import { onCall } from "./activity";
import { db } from "./config";
import { normaliseMsisdn } from "./domain";
import { cleanShareId } from "./buyNow";

/** Public product data for the checkout page (no seller ids beyond what the app already shows, no SKUs, no exact stock). */
export const escrow_listing = onCall(async (req) => {
  const id = String(req.data?.listingId ?? "").replace(/[^\w-]/g, "").slice(0, 80);
  if (!id) throw new HttpsError("invalid-argument", "Which product?");
  const d = await db.doc(`listings/${id}`).get();
  if (!d.exists || d.get("status") !== "live") throw new HttpsError("not-found", "This product is no longer available.");
  if (d.get("origin")) throw new HttpsError("failed-precondition", "This product is sold on another platform.");
  const { publicListing } = await import("./discovery");
  const p = publicListing(d) as Record<string, any>;
  const sid = cleanShareId(req.data?.shareId);
  if (sid && req.data?.view === true) await db.doc(`shareLinks/${sid}`).update({ checkoutViews: FieldValue.increment(1) }).catch(() => undefined);
  // A car or property is handed over in person: the page skips the delivery address and shows no delivery fee.
  const { handoverOf } = await import("./payments/partPay");
  const handover = handoverOf([{ id, title: p.title, description: p.description, category: p.category, subcategory: String(d.get("subcategory") ?? ""), priceNgwee: p.priceNgwee }], [1]).kind;
  const variants = (p.variants ?? []).map((v: any) => ({ id: v.id, colour: v.colour, size: v.size, sizeSystem: v.sizeSystem, priceNgwee: v.priceNgwee, inStock: v.stock > 0, few: v.stock > 0 && v.stock <= 3 }));
  const offer = Math.max(0, Math.round(p.priceNgwee * (1 - (p.discountPct ?? 0) / 100) - (p.discountNgwee ?? 0)));
  return { id: p.id, title: p.title, description: p.description, category: p.category, condition: p.condition, priceNgwee: p.priceNgwee, offerNgwee: offer,
    currency: p.currency, countryCode: p.countryCode, sellerName: p.sellerName, sellerVerified: p.sellerVerified, mediaType: p.mediaType, videoUrl: p.videoUrl,
    photoUrls: (p.photoUrls ?? []).filter((u: string) => /^https:\/\//.test(u)), thumbUrl: p.thumbUrl, location: [p.location, p.district, p.province].filter(Boolean).join(", "),
    handover, inStock: d.get("escrowHold.orderId") ? false : p.stockTracked ? p.stock > 0 : true, variants, sizes: p.variantSizes ?? [], colours: p.variantColours ?? [], sizeChart: p.fashion?.sizeChart ?? [], promo: p.promo };
});

/**
 * After the SMS code: the buyer profile for this number and a sign-in token for the web checkout.
 * { msisdn, otpToken (from the "checkout" SMS code), name } → { token } | { needsPin: true } (full buyer account).
 */
export const escrow_guestSession = onCall(async (req) => {
  const msisdn = normaliseMsisdn(req.data?.msisdn);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter a valid mobile number.");
  const name = String(req.data?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const idxRef = db.doc(`msisdnIndex/${msisdn}`);
  const idx = await idxRef.get();
  if (idx.exists && idx.get("lite") !== true) {
    if (idx.get("role") === "BUYER") return { needsPin: true };
    throw new HttpsError("failed-precondition", "This number has a SeloNaChipa seller, agent or rider account. Open the SeloNaChipa app to buy with it, or use another number.");
  }
  const { consumeOtpToken } = await import("./account");
  if (!(await consumeOtpToken(msisdn, req.data?.otpToken))) throw new HttpsError("permission-denied", "Confirm your number with the SMS code first.");
  // Country of the number: Zambia, or a launch country that is open for sign-up.
  const country = await (await import("./country/signup")).signupCountryFor(msisdn);
  let uid: string;
  if (idx.exists) uid = String(idx.get("uid"));
  else {
    uid = db.collection("users").doc().id;
    await db.runTransaction(async (tx) => {
      if ((await tx.get(idxRef)).exists) throw new HttpsError("aborted", "Please try again.");
      tx.create(idxRef, { uid, role: "BUYER", lite: true, createdAt: FieldValue.serverTimestamp() });
      tx.create(db.doc(`users/${uid}`), { role: "BUYER", msisdn, msisdnVerified: true, countryCode: country.code, currency: country.currency,
        fullName: name || "Buyer", firstName: (name || "Buyer").split(" ")[0], accountStatus: "ACTIVE", kycStatus: "NOT_REQUIRED", lite: true, createdVia: "escrow_link",
        referralCode: null, referredBy: null, createdAt: FieldValue.serverTimestamp(), memberSince: new Date().toLocaleString("en-GB", { month: "short", year: "numeric" }) });
    });
  }
  if (name) await db.doc(`users/${uid}`).set({ fullName: name, firstName: name.split(" ")[0] }, { merge: true });
  const { ensureAuthUser } = await import("./auth");
  await ensureAuthUser(uid, "BUYER", name || null, true);
  return { token: await getAuth().createCustomToken(uid, { role: "BUYER", lite: true }), uid };
});
