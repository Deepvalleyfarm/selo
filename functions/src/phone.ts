/**
 * Phone numbers outside Zambia (sign-up in the launch countries). Zambian numbers keep their own rules in
 * domain.ts (local forms like 097… always mean Zambia); every other country must be entered in international form
 * and is checked against Google's libphonenumber metadata (a valid mobile number for that country).
 *
 * LAUNCH_COUNTRIES is reference data only (currency, calling code, timezone, language). It never opens a country:
 * sign-up, SMS and payments in a country open only when a Super Admin configures it and moves it to pilot or active.
 */
import { parsePhoneNumberFromString } from "libphonenumber-js/max";

export type LaunchCountry = { code: string; name: string; currency: string; precision: number; callingCode: string; timezone: string; language: string; supportedCurrencies?: string[] };
export const LAUNCH_COUNTRIES: LaunchCountry[] = [
  { code: "MW", name: "Malawi", currency: "MWK", precision: 2, callingCode: "+265", timezone: "Africa/Blantyre", language: "en" },
  { code: "BW", name: "Botswana", currency: "BWP", precision: 2, callingCode: "+267", timezone: "Africa/Gaborone", language: "en" },
  { code: "ZW", name: "Zimbabwe", currency: "ZWG", precision: 2, callingCode: "+263", timezone: "Africa/Harare", language: "en", supportedCurrencies: ["ZWG", "USD"] },
  { code: "NA", name: "Namibia", currency: "NAD", precision: 2, callingCode: "+264", timezone: "Africa/Windhoek", language: "en" },
  { code: "MZ", name: "Mozambique", currency: "MZN", precision: 2, callingCode: "+258", timezone: "Africa/Maputo", language: "pt" },
  { code: "TZ", name: "Tanzania", currency: "TZS", precision: 2, callingCode: "+255", timezone: "Africa/Dar_es_Salaam", language: "sw" },
  { code: "ZA", name: "South Africa", currency: "ZAR", precision: 2, callingCode: "+27", timezone: "Africa/Johannesburg", language: "en" },
  { code: "KE", name: "Kenya", currency: "KES", precision: 2, callingCode: "+254", timezone: "Africa/Nairobi", language: "en" },
  { code: "UG", name: "Uganda", currency: "UGX", precision: 0, callingCode: "+256", timezone: "Africa/Kampala", language: "en" },
  { code: "AO", name: "Angola", currency: "AOA", precision: 2, callingCode: "+244", timezone: "Africa/Luanda", language: "pt" },
  { code: "NG", name: "Nigeria", currency: "NGN", precision: 2, callingCode: "+234", timezone: "Africa/Lagos", language: "en" },
];
const SUPPORTED = new Set(["ZM", ...LAUNCH_COUNTRIES.map((c) => c.code)]);

/** An international mobile number from a supported country, in E.164 (+…), with its country. null = not valid. */
export function parseInternationalMobile(raw: string): { e164: string; country: string } | null {
  const t = raw.trim();
  const d = t.replace(/\D/g, "").replace(/^00/, "");
  if (d.length < 8 || d.length > 15) return null;
  const p = parsePhoneNumberFromString(`+${d}`);
  if (!p?.country || !SUPPORTED.has(p.country) || !p.isValid()) return null;
  const type = p.getType();
  if (type !== "MOBILE" && type !== "FIXED_LINE_OR_MOBILE") return null;
  return { e164: p.number, country: p.country };
}

/** National number length(s) and an example, for the app's country picker. */
export function dialInfo(code: string): { nationalLengths: number[]; example: string } {
  const ex: Record<string, string> = { ZM: "+260971234567", MW: "+265991234567", BW: "+26771234567", ZW: "+263771234567", NA: "+264811234567", MZ: "+258841234567",
    TZ: "+255712345678", ZA: "+27821234567", KE: "+254712345678", UG: "+256771234567", AO: "+244923123456", NG: "+2348031234567" };
  const p = ex[code] ? parsePhoneNumberFromString(ex[code]) : undefined;
  const nat = p?.nationalNumber ?? "";
  return { nationalLengths: nat ? (code === "NG" ? [10] : [nat.length]) : [], example: p?.formatNational() ?? "" };
}
