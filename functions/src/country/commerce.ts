/**
 * Local-currency commerce (follows franchise Phase 8 sign-up outside Zambia).
 *
 * Marketplace orders are priced, collected, held, released and refunded in the SELLER's country currency:
 *   - every listing is stamped with the seller's countryCode and currency when it is saved;
 *   - buyer, seller and the buyer's wallet must be in the same country (no cross-border orders);
 *   - outside Zambia the delivery and platform fees come from `countryCommerce/{cc}` (amounts in that currency's minor
 *     units), set by a Super Admin; until it is set and enabled, buying and selling there stays closed;
 *   - Zambia is unchanged: it keeps the platform config, vehicle tariffs, restaurant contracts, pickup SMS and Growth credits.
 *
 * Amount fields keep their historical "Ngwee" names; outside Zambia they hold minor units of the order's `currency`.
 */
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import type { FeeConfig } from "../domain";
import { HOME_COUNTRY } from "./routing";

export type CountryCommerce = {
  enabled: boolean; currency: string;
  /** Delivery fee = max(base + km × perKm, minimum), all in minor units of `currency`. */
  deliveryBaseMinor: number; deliveryPerKmMinor: number; deliveryMinMinor: number;
  /** Flat platform fee taken from the seller per order (capped at the goods value). */
  sellerPlatformFeeMinor: number;
  /** Percentages (same meaning as the Zambian config). */
  buyerServiceFeePct: number; riderPlatformFeePct: number; socialFundPct: number; paymentProcessingPct: number;
  /** Minimum order value (goods) in minor units; 0 = none. */
  minOrderMinor: number;
  /** Most one mobile money payment can be (0 = no limit set: every order is one payment), and lower limits per network. */
  maxPaymentMinor?: number; maxPaymentByProvider?: Record<string, number>;
};

export const COMMERCE_DEFAULT_PCTS = { buyerServiceFeePct: 0, riderPlatformFeePct: 8, socialFundPct: 5, paymentProcessingPct: 0 };

/** Validation for the back office form. Returns the cleaned config or the problems found. */
export function commerceProblems(c: Partial<CountryCommerce>, countryCurrency: string): string[] {
  const p: string[] = [];
  if (c.currency !== countryCurrency) p.push(`Prices must be in the country's currency (${countryCurrency}).`);
  const ints = ["deliveryBaseMinor", "deliveryPerKmMinor", "deliveryMinMinor", "sellerPlatformFeeMinor", "minOrderMinor"] as const;
  for (const k of ints) if (!Number.isInteger(c[k]) || (c[k] as number) < 0) p.push(`${k} must be a whole number of minor units, 0 or more.`);
  const pcts = ["buyerServiceFeePct", "riderPlatformFeePct", "socialFundPct", "paymentProcessingPct"] as const;
  for (const k of pcts) if (typeof c[k] !== "number" || !Number.isFinite(c[k]) || (c[k] as number) < 0 || (c[k] as number) > 30) p.push(`${k} must be between 0 and 30%.`);
  if ((c.riderPlatformFeePct ?? 0) + (c.socialFundPct ?? 0) >= 100) p.push("Rider platform fee and Social Fund together must leave the rider a share.");
  if (c.maxPaymentMinor !== undefined && (!Number.isInteger(c.maxPaymentMinor) || c.maxPaymentMinor < 0)) p.push("The mobile money limit must be a whole number of minor units, 0 for none.");
  for (const [k, v] of Object.entries(c.maxPaymentByProvider ?? {})) if (!/^[a-z]{2,20}$/.test(k) || !Number.isInteger(v) || v <= 0) p.push(`The limit for "${k}" isn't valid.`);
  if (c.enabled && (c.deliveryBaseMinor ?? 0) + (c.deliveryMinMinor ?? 0) <= 0) p.push("Set a delivery base fee or minimum before turning commerce on.");
  return p;
}

/**
 * The FeeConfig quote()/split() read, built from a country's commerce settings. FeeConfig money fields are "major units ×100"
 * (kwachaToNgwee multiplies by 100), so minor units are divided by 100 here: quote() then yields exact minor units for any
 * precision (UGX has none: 5,000 UGX → 50 "major" → 5,000 minor).
 */
export function feeConfigForCountry(c: CountryCommerce): FeeConfig & { deliveryMinFee: number; deliverySurchargeNgwee: number } {
  return {
    flatPlatformFeeKwacha: c.sellerPlatformFeeMinor / 100, buyerServiceFeePct: c.buyerServiceFeePct, riderPlatformFeePct: c.riderPlatformFeePct,
    socialFundPct: c.socialFundPct, deliveryFeePerKm: c.deliveryPerKmMinor / 100, deliveryBaseFee: c.deliveryBaseMinor / 100,
    deliveryMinFee: c.deliveryMinMinor / 100, deliverySurchargeNgwee: 0,
    insurancePremiumPct: 0, insuranceMaxDeclaredValue: 0, agentPlatformCutPct: 5, paymentProcessingPct: c.paymentProcessingPct, restaurant: null,
  };
}

/** "MWK 1,234.56"; kwacha keeps "K 1,234.56"; digits follow the currency (UGX none). */
export function formatMoney(minor: number, currency = "ZMW") {
  if (currency === "ZMW") return `K${(minor / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  let digits = 2;
  try { digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* unknown */ }
  return `${currency} ${(minor / 10 ** digits).toLocaleString("en", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export const countryOf = (u: Record<string, any> | undefined | null) => String(u?.countryCode ?? HOME_COUNTRY);
export const currencyOf = (u: Record<string, any> | undefined | null) => String(u?.currency ?? "ZMW");

/** Pure: may these parties trade, and in which currency? Throws a user-facing reason otherwise. */
export function tradeProblem(buyerCountry: string, sellerCountry: string, walletCountry: string | null, sellerCountryName = sellerCountry): string | null {
  if (buyerCountry !== sellerCountry) return `This seller is in ${sellerCountryName}. Orders across borders aren't available yet.`;
  if (walletCountry && walletCountry !== sellerCountry) return `Pay with a mobile money number from ${sellerCountryName}.`;
  return null;
}

export type CommerceContext = { countryCode: string; currency: string; home: boolean; feeCfg: FeeConfig | null; minOrderMinor: number };

/** The pricing context for a seller's country. Zambia → home (existing config). Elsewhere it must be operating and enabled. */
export async function commerceContext(countryCode: string): Promise<CommerceContext> {
  if (countryCode === HOME_COUNTRY) return { countryCode, currency: "ZMW", home: true, feeCfg: null, minOrderMinor: 0 };
  const { db } = await import("../config");
  const [c, m] = await Promise.all([db.doc(`countries/${countryCode}`).get(), db.doc(`countryCommerce/${countryCode}`).get()]);
  const name = String(c.get("name") ?? countryCode);
  const operating = ["pilot", "active"].includes(String(c.get("operatingStatus") ?? ""));
  const cfg = m.data() as CountryCommerce | undefined;
  if (!c.exists || !operating || !cfg?.enabled || cfg.currency !== c.get("currency"))
    throw new HttpsError("failed-precondition", `Buying and selling in ${name} isn't open yet.`, { reason: "commerce_not_open", country: countryCode });
  return { countryCode, currency: cfg.currency, home: false, feeCfg: feeConfigForCountry(cfg), minOrderMinor: cfg.minOrderMinor ?? 0 };
}

/* ------------------------------------------------------------------ back office */

export const admin_countryCommerce_save = onCall(async (req: CallableRequest) => {
  const { requireScopedAdmin } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const { db } = await import("../config");
  const { audit } = await import("../util");
  const cc = String(req.data?.code ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) throw new HttpsError("invalid-argument", "Use the 2-letter country code.");
  if (cc === HOME_COUNTRY) throw new HttpsError("failed-precondition", "Zambia's fees are set under Fees & config and Vehicle tariffs.");
  const country = (await db.doc(`countries/${cc}`).get()).data();
  if (!country) throw new HttpsError("not-found", `Country ${cc} isn't set up.`);
  const d = req.data ?? {};
  const int = (v: unknown) => (v === "" || v === null || v === undefined ? NaN : Number(v));
  const pct = (v: unknown, k: keyof typeof COMMERCE_DEFAULT_PCTS) => (v === "" || v === undefined || v === null ? COMMERCE_DEFAULT_PCTS[k] : Number(v));
  const cfg: CountryCommerce = {
    enabled: d.enabled === true, currency: String(country.currency),
    deliveryBaseMinor: int(d.deliveryBaseMinor), deliveryPerKmMinor: int(d.deliveryPerKmMinor), deliveryMinMinor: int(d.deliveryMinMinor ?? 0),
    sellerPlatformFeeMinor: int(d.sellerPlatformFeeMinor), minOrderMinor: int(d.minOrderMinor ?? 0),
    maxPaymentMinor: int(d.maxPaymentMinor || 0), maxPaymentByProvider: d.maxPaymentByProvider && typeof d.maxPaymentByProvider === "object" ? Object.fromEntries(Object.entries(d.maxPaymentByProvider).slice(0, 10).map(([k, v]) => [k.toLowerCase(), Number(v)])) : {},
    buyerServiceFeePct: pct(d.buyerServiceFeePct, "buyerServiceFeePct"), riderPlatformFeePct: pct(d.riderPlatformFeePct, "riderPlatformFeePct"),
    socialFundPct: pct(d.socialFundPct, "socialFundPct"), paymentProcessingPct: pct(d.paymentProcessingPct, "paymentProcessingPct"),
  };
  const problems = commerceProblems(cfg, String(country.currency));
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const reason = String(d.reason ?? "").trim();
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason (kept in the audit log).");
  const ref = db.doc(`countryCommerce/${cc}`), before = (await ref.get()).data() ?? null;
  // Opening or closing commerce changes where real money is taken: same explicit confirmation as payment routing.
  if (!!before?.enabled !== cfg.enabled && d.confirmProductionChange !== true)
    throw new HttpsError("failed-precondition", "Turning buying and selling on or off changes real payments in this country. Confirm the production change to continue.");
  await ref.set({ ...cfg, country: cc, updatedBy: a.email, updatedAtMs: Date.now() }, { mergeFields: [...Object.keys(cfg), "country", "updatedBy", "updatedAtMs"] }); // keeps parcels, tariffs and extras; removed network limits really go
  await audit(a, "country.commerce_save", ref.path, before, { ...cfg, reason }, req.rawRequest?.ip);
  return { ok: true };
});
