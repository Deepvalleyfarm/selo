/**
 * Reference data the back office offers when a country is set up (nothing is saved until a Super Admin saves):
 *   - profile: currency, calling code, timezone and language (ZM + the launch countries in phone.ts);
 *   - kyc: the documents the platform's own verification flows already collect (ID, business certificate,
 *     tax number, proof of address, driving licence for riders and drivers), named for the country;
 *   - policies: SeloNaChipa's published Terms of Use, Privacy Policy and refund page on the platform site.
 * None of it is a legal opinion: the country's legal review stays a separate, recorded step.
 */
import { LAUNCH_COUNTRIES } from "../phone";

export type ReferenceProfile = { currency: string; precision: number; callingCode: string; timezone: string; language: string };

const ZM: ReferenceProfile = { currency: "ZMW", precision: 2, callingCode: "+260", timezone: "Africa/Lusaka", language: "en" };

export function referenceProfile(cc: string): ReferenceProfile | null {
  if (cc === "ZM") return ZM;
  const l = LAUNCH_COUNTRIES.find((c) => c.code === cc);
  return l ? { currency: l.currency, precision: l.precision, callingCode: l.callingCode, timezone: l.timezone, language: l.language } : null;
}

/** What the platform's verification flows collect today, in the country's own terms where we know them. */
export function suggestedKyc(cc: string): string[] {
  const tax = cc === "ZM" ? "TPIN certificate (ZRA)" : "Tax registration certificate";
  const biz = cc === "ZM" ? "Certificate of incorporation or business registration (PACRA)" : "Certificate of incorporation or business registration";
  const id = cc === "ZM" ? "National Registration Card (NRC) or passport" : "National ID or passport";
  return [id, "Representative's ID (companies)", biz, tax, "Proof of address", "Driving licence and vehicle documents (riders and drivers)"];
}

export const POLICY_BASE = "https://mabala-f2d65.web.app/legal";
export const STANDARD_POLICIES = {
  termsUrl: `${POLICY_BASE}/terms.html`,
  privacyUrl: `${POLICY_BASE}/privacy.html`,
  refundPolicyUrl: `${POLICY_BASE}/refunds.html`,
};
