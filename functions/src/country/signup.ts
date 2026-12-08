/**
 * Sign-up outside Zambia (franchise Phase 8). A number from a launch country can open an account only when that
 * country is operating (pilot or active) and its sign-up isn't paused. Zambia is always open, as before.
 * Sellers and agents pay the one-time registration fee in their own country's currency; until a Super Admin sets
 * that fee for a country, seller and agent sign-up there stays closed (buyers and riders can still join).
 */
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { db } from "../config";
import { dialInfo, LAUNCH_COUNTRIES, parseInternationalMobile } from "../phone";
import { HOME_COUNTRY } from "./routing";

export type SignupCountry = { code: string; name: string; currency: string; precision: number; callingCode: string; registrationFeeMinor: number | null };

const nameOf = (code: string) => LAUNCH_COUNTRIES.find((c) => c.code === code)?.name ?? code;
const isOpen = (c: Record<string, any> | undefined) => !!c && ["pilot", "active"].includes(String(c.operatingStatus ?? "")) && c.signupOpen !== false;

/** The country a new account would belong to, or why sign-up isn't possible for this number. */
export async function signupCountryFor(msisdn: string): Promise<SignupCountry> {
  if (msisdn.startsWith("+260")) return { code: HOME_COUNTRY, name: "Zambia", currency: "ZMW", precision: 2, callingCode: "+260", registrationFeeMinor: null };
  const p = parseInternationalMobile(msisdn);
  if (!p) throw new HttpsError("invalid-argument", "Enter a valid mobile number, including the country code.");
  const c = (await db.doc(`countries/${p.country}`).get()).data();
  if (!isOpen(c)) throw new HttpsError("failed-precondition", `SeloNaChipa isn't open for sign-up in ${c?.name ?? nameOf(p.country)} yet.`, { reason: "country_not_open", country: p.country });
  const fee = c!.registrationFeeMinor;
  return { code: p.country, name: String(c!.name ?? nameOf(p.country)), currency: String(c!.currency), precision: Number(c!.precision ?? 2), callingCode: String(c!.callingCode ?? ""),
    registrationFeeMinor: typeof fee === "number" && fee >= 0 ? Math.round(fee) : null };
}

/** Countries the app's phone field offers: Zambia plus every country open for sign-up. Public (no account needed). */
export const public_signupCountries = onCall({ enforceAppCheck: false }, async () => {
  const s = await db.collection("countries").where("operatingStatus", "in", ["pilot", "active"]).get();
  const open = s.docs.filter((d) => d.id !== HOME_COUNTRY && isOpen(d.data()));
  const row = (code: string, name: string, callingCode: string) => ({ code, name, callingCode: `+${callingCode.replace(/\D/g, "")}`, ...dialInfo(code) });
  return { countries: [row(HOME_COUNTRY, "Zambia", "260"), ...open.map((d) => row(d.id, String(d.get("name") ?? nameOf(d.id)), String(d.get("callingCode") ?? "")))
    .filter((r) => r.callingCode.length > 1).sort((a, b) => a.name.localeCompare(b.name))] };
});
