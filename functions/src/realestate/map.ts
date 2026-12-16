/**
 * Real Estate map pin: turn-by-turn directions to a property and keeping the exact pin in step with the seller's
 * Verified tick. The exact pin, the distance from the buyer, directions and the aerial view are for verified sellers'
 * properties only; every other property shows its ~1 km area.
 */
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { MAPS_API_KEY, SMS_SECRETS, db, loadConfig } from "../config";
import { computeRoute } from "../maps/client";
import { userWithinLimit } from "../maps/usage";
import { requireUser } from "../util";
import { countryCfg, isLatLng, pinState, verifiedTick, type LatLng } from "./core";
import { R, publicPin, reConfig } from "./store";

/** Directions requests per buyer per hour (each one can be a Routes API call). */
export const DIRECTIONS_PER_HOUR = 20;
const VISIBLE = ["ACTIVE", "UNDER_OFFER", "RESERVED"];

/**
 * Driving directions from the buyer's current location to a verified seller's pinned property.
 * Body: { listingId, from: { lat, lng } }. Same response shape as the rider's route_directions.
 */
export const re_directions = onCall({ secrets: [...SMS_SECRETS, MAPS_API_KEY] }, async (req) => {
  const { uid } = requireUser(req);
  const id = String(req.data?.listingId ?? "");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new HttpsError("invalid-argument", "Choose a property.");
  if (!isLatLng(req.data?.from)) throw new HttpsError("invalid-argument", "Turn on location to get directions from where you are.");
  const from: LatLng = { lat: Number(req.data.from.lat), lng: Number(req.data.from.lng) };
  const l = (await R.listing(id).get()).data();
  if (!l || (l.sellerUid !== uid && !VISIBLE.includes(l.status))) throw new HttpsError("not-found", "This property is no longer listed.");
  const pin = publicPin(l);
  if (!pin.pinned || !pin.gps) throw new HttpsError("failed-precondition", "Directions are available for verified sellers' properties with an exact map pin.");
  if (!(await userWithinLimit(uid, "routes_compute", DIRECTIONS_PER_HOUR))) throw new HttpsError("resource-exhausted", "Too many direction requests. Try again in a little while.");
  const routeKey = `property:${id}`;
  const r = await computeRoute([from, pin.gps], await loadConfig(), ["DRIVE"]);
  const { shapeRoute, selonavDirections } = await import("../routes");
  if (r) return { ...shapeRoute(r, routeKey), destination: pin.gps, title: l.title ?? "" };
  const own = await selonavDirections([from, pin.gps], routeKey).catch(() => null);
  if (own) return { ...own, destination: pin.gps, title: l.title ?? "" };
  throw new HttpsError("unavailable", "Road directions are unavailable right now. You can still open the pin in your maps app.");
});

/**
 * The seller's Verified tick changed: show or hide the exact pin on their listings that have one. With no `verified`
 * the tick is worked out from the seller profile (after a payment); false when it lapses after the grace period.
 */
export async function syncPins(sellerUid: string, verified?: boolean) {
  if (verified === undefined) {
    const s = (await R.seller(sellerUid).get()).data();
    const cc = String(s?.countryCode ?? "ZM");
    verified = !!s && verifiedTick(String(s.status ?? ""), s.subscription, countryCfg(await reConfig(), cc).verified.graceDays).tick;
  }
  const ls = await R.listings().where("sellerUid", "==", sellerUid).limit(300).get();
  if (ls.empty) return 0;
  const privs = await db.getAll(...ls.docs.map((d) => R.listingPrivate(d.id)));
  const b = db.batch();
  let n = 0;
  ls.docs.forEach((d, i) => {
    const p = pinState(privs[i].get("gps") ?? null, d.get("approximate") === false, verified);
    const upd: Record<string, unknown> = { pinned: p.pinned };
    if (p.gpsPublic) upd.gpsPublic = p.gpsPublic;
    b.update(d.ref, upd); n++;
  });
  await b.commit();
  return n;
}
