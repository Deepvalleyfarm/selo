/**
 * Seller profiles on one account. A seller registers once (one mobile number, one PIN, one Selo Ledger) and can run
 * several independent profiles: the general shop, a car profile (private seller = individual, dealership = corporate)
 * and a real estate profile (owner/agent = individual, agency/developer/company = corporate). Each profile keeps its own
 * details, verification, listings and offers in its own collection (users, dealers, propertySellers); this module only
 * lists them and remembers which one the seller is working in.
 */
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { db } from "./config";
import { requireUser } from "./util";
import { entityOf } from "./realestate/core";

export const PROFILE_IDS = ["GENERAL", "CAR", "PROPERTY"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export interface SellerProfile {
  id: ProfileId; label: string; name: string; entity: "INDIVIDUAL" | "CORPORATE"; entityLabel: string; status: string;
  listings: number; route: string; postRoute: string;
}

/** Pure: build the profile list from the three documents (null = profile not created). */
export function profilesOf(user: Record<string, any>, dealer: Record<string, any> | null, propertySeller: Record<string, any> | null,
  counts: { general: number; car: number; property: number }): SellerProfile[] {
  const out: SellerProfile[] = [{
    id: "GENERAL", label: "Shop", name: String(user.storeName ?? user.fullName ?? "My shop"),
    entity: user.businessType === "COMPANY" || user.entityType === "COMPANY" ? "CORPORATE" : "INDIVIDUAL",
    entityLabel: "General products and services", status: String(user.accountStatus ?? "ACTIVE"), listings: counts.general, route: "sellerHome", postRoute: "addListing",
  }];
  if (dealer) {
    const corp = dealer.kind !== "PRIVATE";
    out.push({ id: "CAR", label: "Car sales", name: String(dealer.businessName || dealer.contactName || dealer.repName || "Car sales"),
      entity: corp ? "CORPORATE" : "INDIVIDUAL", entityLabel: corp ? "Car dealer · company" : "Private car seller · individual",
      status: String(dealer.status ?? "UNVERIFIED"), listings: counts.car, route: "dealerHome", postRoute: "dealerVehicle/new" });
  }
  if (propertySeller) {
    const corp = entityOf(propertySeller.kinds ?? []) === "COMPANY";
    out.push({ id: "PROPERTY", label: "Real estate", name: String(propertySeller.businessName || propertySeller.displayName || propertySeller.legalName || "Real estate"),
      entity: corp ? "CORPORATE" : "INDIVIDUAL", entityLabel: corp ? "Real estate · company" : "Real estate · individual",
      status: String(propertySeller.status ?? "DRAFT"), listings: counts.property, route: "propertySeller/home", postRoute: "propertyEdit/new" });
  }
  return out;
}

/** The active profile, falling back to the shop when the remembered one no longer exists. */
export const activeOf = (wanted: unknown, profiles: SellerProfile[]): ProfileId =>
  profiles.some((p) => p.id === wanted) ? (wanted as ProfileId) : "GENERAL";

async function load(uid: string) {
  const [u, d, p, g, c, r] = await Promise.all([
    db.doc(`users/${uid}`).get(), db.doc(`dealers/${uid}`).get(), db.doc(`propertySellers/${uid}`).get(),
    db.collection("listings").where("sellerUid", "==", uid).where("status", "in", ["live", "pending_review", "draft", "paused"]).count().get().catch(() => null),
    db.collection("vehicles").where("dealerUid", "==", uid).where("status", "in", ["DRAFT", "AVAILABLE", "PAUSED", "RESERVED", "PAID", "AWAITING_DELIVERY"]).count().get().catch(() => null),
    db.collection("properties").where("sellerUid", "==", uid).where("status", "in", ["DRAFT", "PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE", "PAUSED", "UNDER_OFFER", "RESERVED"]).count().get().catch(() => null),
  ]);
  const user = u.data() ?? {};
  const profiles = profilesOf(user, d.exists ? d.data()! : null, p.exists ? p.data()! : null,
    { general: g?.data().count ?? 0, car: c?.data().count ?? 0, property: r?.data().count ?? 0 });
  return { user, profiles, active: activeOf(user.activeSellerProfile, profiles) };
}

/** My seller profiles and the one I'm working in. */
export const seller_profiles = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const { profiles, active } = await load(uid);
  const has = new Set(profiles.map((p) => p.id));
  return {
    profiles, active,
    canAdd: [
      ...(has.has("CAR") ? [] : [{ id: "CAR", label: "Car sales", options: [
        { entity: "INDIVIDUAL", label: "Private car seller", note: "Sell your own car", route: "dealerOnboard/PRIVATE" },
        { entity: "CORPORATE", label: "Car dealer", note: "Dealership or car yard", route: "dealerOnboard/DEALERSHIP" }] }]),
      ...(has.has("PROPERTY") ? [] : [{ id: "PROPERTY", label: "Real estate", options: [
        { entity: "INDIVIDUAL", label: "Individual", note: "Owner, landlord or agent", route: "propertySetup" },
        { entity: "CORPORATE", label: "Company", note: "Agency, developer or property company", route: "propertySetup" }] }]),
    ],
    note: "One login, PIN and Selo Ledger. Each profile has its own details, verification, listings and offers.",
  };
});

/** Switch the profile I'm working in. It must exist on this account. */
export const seller_profileSwitch = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const want = String(req.data?.profile ?? "");
  if (!(PROFILE_IDS as readonly string[]).includes(want)) throw new HttpsError("invalid-argument", "Choose a profile.");
  const { profiles } = await load(uid);
  const p = profiles.find((x) => x.id === want);
  if (!p) throw new HttpsError("failed-precondition", want === "CAR" ? "Add a car sales profile first." : "Add a real estate profile first.");
  await db.doc(`users/${uid}`).set({ activeSellerProfile: want }, { merge: true });
  return { ok: true, active: want, profile: p };
});
