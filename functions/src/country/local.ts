/**
 * Operating outside Zambia: parcels and logistics, vehicle tariffs, restaurants and the optional extras (pickup SMS,
 * coupons, Growth credits) per country. Everything here reads `countryCommerce/{cc}`, which a Super Admin fills in from
 * the back office. Zambia never goes through this module's settings: it keeps the platform config.
 *
 * Money in `countryCommerce` is in MINOR units of the country's currency (UGX has none). The fee engines read
 * "major ×100" values (kwachaToNgwee multiplies by 100), so minor units are divided by 100 before they're handed over:
 * the engines then produce exact minor units for any precision.
 */
import { HttpsError } from "firebase-functions/v2/https";
import type { ParcelConfig } from "../parcel-rules";
import type { TariffSet } from "../tariffs";
import { HOME_COUNTRY } from "./routing";

/* ------------------------------------------------------------------ settings shape */

/** Parcel prices for a country (minor units / percentages). */
export type CountryParcels = {
  enabled: boolean;
  baseMinor: number; perKmMinor: number; minMinor: number;
  sendingFeePct: number; sendingFeeCapPct: number; minSendingMinor: number;
  riderPlatformFeePct: number; socialFundPct: number; heavyPerKgMinor: number;
  insurancePct: number; insuranceMaxDeclaredMinor: number; insuranceMinMinor: number;
};
export const PARCEL_DEFAULT_PCTS = { sendingFeePct: 15, sendingFeeCapPct: 50, riderPlatformFeePct: 10, socialFundPct: 1, insurancePct: 2 };

/** The optional extras a country can switch on (all off until a Super Admin turns them on). */
export type CountryExtras = {
  restaurants: boolean;
  pickupSms: boolean; pickupSmsFeeMinor: number;
  coupons: boolean;
  growth: boolean;
  /** Growth Rewards limits in this currency (the programme's kwacha budgets never cover other currencies). */
  growthMonthlyBudgetMinor?: number; growthTotalBudgetMinor?: number; growthMaxPerUserMonthMinor?: number; growthMinRewardMinor?: number;
};
export const NO_EXTRAS: CountryExtras = { restaurants: false, pickupSms: false, pickupSmsFeeMinor: 0, coupons: false, growth: false };

export function parcelProblems(p: Partial<CountryParcels>): string[] {
  const out: string[] = [];
  for (const k of ["baseMinor", "perKmMinor", "minMinor", "minSendingMinor", "heavyPerKgMinor", "insuranceMaxDeclaredMinor", "insuranceMinMinor"] as const)
    if (!Number.isInteger(p[k]) || (p[k] as number) < 0) out.push(`${k} must be a whole number of minor units, 0 or more.`);
  for (const k of ["sendingFeePct", "sendingFeeCapPct", "riderPlatformFeePct", "socialFundPct", "insurancePct"] as const)
    if (typeof p[k] !== "number" || !Number.isFinite(p[k]) || (p[k] as number) < 0 || (p[k] as number) > 100) out.push(`${k} must be between 0 and 100%.`);
  if ((p.riderPlatformFeePct ?? 0) + (p.socialFundPct ?? 0) >= 100) out.push("Rider platform fee and Social Fund together must leave the rider a share.");
  if (p.enabled && (p.baseMinor ?? 0) + (p.minMinor ?? 0) <= 0) out.push("Set a parcel base fee or minimum before turning parcels on.");
  return out;
}

/** ParcelConfig overrides for quoteParcel/riderSplit from a country's parcel prices. */
export function parcelOverrides(p: CountryParcels): Partial<ParcelConfig> {
  return {
    parcelBaseFee: p.baseMinor / 100, parcelPerKmRate: p.perKmMinor / 100, parcelMinFee: p.minMinor / 100,
    sendingFeeRate: p.sendingFeePct, sendingFeeCapPct: p.sendingFeeCapPct, minSendingFee: p.minSendingMinor / 100,
    parcelPlatformFeePct: p.riderPlatformFeePct, parcelSocialFundPct: p.socialFundPct, parcelHeavyPerKgFee: p.heavyPerKgMinor / 100,
    parcelInsurancePct: p.insurancePct, parcelInsuranceMaxDeclared: p.insuranceMaxDeclaredMinor / 100, parcelInsuranceMin: p.insuranceMinMinor / 100,
  };
}

/* ------------------------------------------------------------------ currencies and tariffs */

/** Minor-unit digits of an ISO currency (ZMW 2, UGX 0). */
export function currencyDigits(code: string): number {
  if (code === "ZMW") return 2;
  try { return new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}

const MONEY_SURCHARGES = ["extendedPerKm", "difficultAccessFee", "heavyPerKg", "additionalStopFee", "waitingPerMin", "loadingFee"] as const;
/**
 * A country's tariff set is entered in its MAJOR units (e.g. MWK 1,500 base). The engines treat amounts as "×100 = minor",
 * which is right for 2-decimal currencies; for others the money fields are rescaled (UGX 5,000 → 50, i.e. 5,000 minor).
 */
export function scaleTariffSet<T extends Partial<TariffSet> | null | undefined>(s: T, currency: string): T {
  if (!s || !Array.isArray(s.categories)) return s;
  const f = 10 ** currencyDigits(currency) / 100;
  if (f === 1) return s;
  return {
    ...s,
    categories: s.categories.map((c) => ({ ...c, baseFee: c.baseFee * f, perKm: c.perKm * f, minFee: c.minFee * f })),
    surcharges: s.surcharges ? Object.fromEntries(Object.entries(s.surcharges).map(([k, v]) => [k, (MONEY_SURCHARGES as readonly string[]).includes(k) ? Number(v) * f : v])) as any : s.surcharges,
  } as T;
}

/** The tariff fields the shared tariff code reads (activeSet/resolveDelivery), for a country's own published sets. */
export function countryTariffCfg(com: Record<string, any> | undefined, currency: string) {
  return { vehicleTariffs: scaleTariffSet(com?.vehicleTariffs ?? null, currency) ?? undefined, vehicleTariffsNext: scaleTariffSet(com?.vehicleTariffsNext ?? null, currency) ?? undefined };
}

/* ------------------------------------------------------------------ the context for a country */

export type LocalContext = {
  countryCode: string; currency: string; home: boolean; timezone: string; name: string;
  /** Parcel overrides (null in Zambia, which keeps the platform config). */
  parcels: Partial<ParcelConfig> | null;
  /** Country vehicle tariffs, already scaled for the engines (empty in Zambia). */
  tariffs: { vehicleTariffs?: TariffSet; vehicleTariffsNext?: TariffSet };
  extras: CountryExtras;
};

const HOME_CTX: LocalContext = { countryCode: HOME_COUNTRY, currency: "ZMW", home: true, timezone: "Africa/Lusaka", name: "Zambia", parcels: null, tariffs: {},
  extras: { restaurants: true, pickupSms: true, pickupSmsFeeMinor: 0, coupons: true, growth: true } };

const cache = new Map<string, { at: number; v: LocalContext | null }>();
export const _clearLocalCache = () => cache.clear();

/** The country's settings, or null when it isn't operating (planning, suspended) or not set up. Cached 30 s. */
export async function localContext(cc: string): Promise<LocalContext | null> {
  if (!cc || cc === HOME_COUNTRY) return HOME_CTX;
  const hit = cache.get(cc);
  if (hit && Date.now() - hit.at < 30_000) return hit.v;
  const { db } = await import("../config");
  const [c, m] = await Promise.all([db.doc(`countries/${cc}`).get(), db.doc(`countryCommerce/${cc}`).get()]);
  let v: LocalContext | null = null;
  if (c.exists && ["pilot", "active"].includes(String(c.get("operatingStatus") ?? "")) && m.exists && m.get("currency") === c.get("currency")) {
    const com = m.data()!;
    const currency = String(com.currency);
    v = { countryCode: cc, currency, home: false, timezone: String(c.get("timezone") ?? "UTC"), name: String(c.get("name") ?? cc),
      parcels: com.parcels?.enabled ? parcelOverrides(com.parcels as CountryParcels) : null,
      tariffs: countryTariffCfg(com, currency), extras: { ...NO_EXTRAS, ...(com.extras ?? {}) } };
  }
  cache.set(cc, { at: Date.now(), v });
  return v;
}

/** Parcels for a country: Zambia always; elsewhere only when parcel prices are set and turned on. */
export async function parcelContext(cc: string): Promise<LocalContext> {
  const ctx = await localContext(cc);
  if (!ctx || (!ctx.home && !ctx.parcels))
    throw new HttpsError("failed-precondition", `Parcel delivery in ${ctx?.name ?? cc} isn't open yet.`, { reason: "parcels_not_open", country: cc });
  return ctx;
}

/** Whether an optional extra is on for a country (always on in Zambia). */
export async function extraOn(cc: string | null | undefined, k: "restaurants" | "pickupSms" | "coupons" | "growth"): Promise<boolean> {
  const ctx = await localContext(cc || HOME_COUNTRY);
  return !!ctx && (ctx.home || ctx.extras[k] === true);
}

/* ------------------------------------------------------------------ cities (Zones & cities set-up) */

export type ServiceCity = { id: string; name: string; lat: number; lng: number; radiusKm: number; neighbourhoods: string[]; countryCode: string };

/** Active cities of a country from the back office's Zones & cities hierarchy, with their zone names as neighbourhoods. */
export async function serviceCities(cc: string): Promise<ServiceCity[]> {
  const { geoData } = await import("../geozones/store");
  const g = await geoData();
  const provinces = new Set(g.provinces.filter((p) => p.countryCode === cc && p.isActive !== false).map((p) => p.id));
  return g.cities.filter((c) => provinces.has(c.provinceId) && c.isActive).map((c) => ({
    id: c.id, name: c.name, lat: c.centroid.lat, lng: c.centroid.lng, radiusKm: c.radiusM / 1000, countryCode: cc,
    neighbourhoods: g.zones.filter((z) => z.cityId === c.id && z.isActive).map((z) => z.name).sort(),
  }));
}

const R = 6371;
const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** The service city containing a point (nearest centre within its radius), and the nearest neighbourhood (zone). */
export async function serviceCityAt(at: { lat: number; lng: number }, cc: string): Promise<{ city: ServiceCity; neighbourhood: string } | null> {
  const cities = (await serviceCities(cc)).filter((c) => km(at, c) <= c.radiusKm).sort((a, b) => km(at, a) - km(at, b));
  const city = cities[0];
  if (!city) return null;
  const { geoData } = await import("../geozones/store");
  const zones = (await geoData()).zones.filter((z) => z.cityId === city.id && z.isActive).sort((a, b) => km(at, a.centroid) - km(at, b.centroid));
  return { city, neighbourhood: zones[0]?.name ?? city.name };
}

/* ------------------------------------------------------------------ phone numbers and time */

/** A receiver's number typed in the sender's country's own format ("0712 345 678") or international form. */
export async function msisdnIn(raw: unknown, cc: string): Promise<string | null> {
  const { normaliseMsisdn } = await import("../domain");
  if (cc === HOME_COUNTRY) return normaliseMsisdn(raw);
  if (typeof raw !== "string") return null;
  const d = raw.replace(/[^\d+]/g, "");
  const { LAUNCH_COUNTRIES, parseInternationalMobile } = await import("../phone");
  const lc = LAUNCH_COUNTRIES.find((c) => c.code === cc);
  const intl = d.startsWith("+") || d.startsWith("00") ? d.replace(/^00/, "+") : lc ? `${lc.callingCode}${d.replace(/^0/, "")}` : null;
  const parsed = intl ? parseInternationalMobile(intl) : null;
  return parsed && parsed.country === cc ? parsed.e164 : null;
}

/** Offset (ms) of an IANA timezone from UTC at a moment (no daylight saving in the launch countries, but handled). */
export function tzOffsetMs(timezone: string, atMs: number): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(atMs)).reduce<Record<string, string>>((m, p) => ({ ...m, [p.type]: p.value }), {});
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
    return asUtc - Math.floor(atMs / 1000) * 1000;
  } catch { return 2 * 3_600_000; }
}
