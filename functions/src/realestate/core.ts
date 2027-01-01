/**
 * Real Estate Seller — pure rules (no I/O), unit-tested in test/realestate.test.ts.
 *
 * Real Estate is another seller type on the same SeloNaChipa account (same login, PIN, Selo Ledger, notifications,
 * escrow ledger, payment rails and Growth Network). Amounts are integer minor units of the property's currency.
 * Nothing here talks to Firestore or a provider, so the same numbers appear in the app, the back office and the tests.
 */

/* ------------------------------------------------------------------ vocabularies */

export const CATEGORIES = ["LAND", "RESIDENTIAL", "COMMERCIAL", "DEVELOPMENT", "INDUSTRIAL", "AGRICULTURAL"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = { LAND: "Land", RESIDENTIAL: "Residential", COMMERCIAL: "Commercial", DEVELOPMENT: "Development",
  INDUSTRIAL: "Industrial", AGRICULTURAL: "Agricultural" };
export const PURPOSES = ["SALE", "RENT"] as const;
export type Purpose = (typeof PURPOSES)[number];

export const SELLER_KINDS = ["OWNER", "AGENT", "AGENCY", "DEVELOPER", "INVESTMENT", "COMMERCIAL_OWNER", "LANDOWNER", "MANAGER", "REPRESENTATIVE"] as const;
export type SellerKind = (typeof SELLER_KINDS)[number];
export const SELLER_KIND_LABEL: Record<SellerKind, string> = { OWNER: "Property owner", AGENT: "Agent", AGENCY: "Agency", DEVELOPER: "Developer", INVESTMENT: "Investment co.",
  COMMERCIAL_OWNER: "Commercial owner", LANDOWNER: "Landowner", MANAGER: "Property manager", REPRESENTATIVE: "Authorised rep" };
/** Kinds that register as a company (company documents, corporate verified-tick price). */
export const CORPORATE_KINDS: SellerKind[] = ["AGENCY", "DEVELOPER", "INVESTMENT", "MANAGER"];
export const entityOf = (kinds: string[]): "COMPANY" | "INDIVIDUAL" => kinds.some((k) => (CORPORATE_KINDS as string[]).includes(k)) ? "COMPANY" : "INDIVIDUAL";

export const SELLER_STATUSES = ["DRAFT", "PENDING", "INFO_REQUIRED", "APPROVED", "REJECTED", "SUSPENDED", "EXPIRED", "RESTRICTED"] as const;
export type SellerStatus = (typeof SELLER_STATUSES)[number];
export const SELLER_STATUS_LABEL: Record<SellerStatus, string> = { DRAFT: "Draft", PENDING: "Verification pending", INFO_REQUIRED: "Additional information required",
  APPROVED: "Approved", REJECTED: "Rejected", SUSPENDED: "Suspended", EXPIRED: "Expired", RESTRICTED: "Restricted" };

export const LISTING_STATUSES = ["DRAFT", "PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE", "PAUSED", "UNDER_OFFER", "RESERVED", "SOLD", "RENTED", "EXPIRED", "REJECTED", "SUSPENDED", "ARCHIVED"] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];
/** What buyers can find in search. Under-offer and reserved listings stay visible with their status. */
export const DISCOVERABLE: ListingStatus[] = ["ACTIVE", "UNDER_OFFER", "RESERVED"];

export const FACILITIES = ["Borehole", "Solar backup", "Wall & gate", "Garden", "Pool", "Fibre", "Garage", "Generator", "Staff quarters", "24h security", "Electric fence",
  "Air conditioning", "Lift", "Loading bay", "Three-phase power", "Water tank", "Paved road", "Furnished kitchen"] as const;
export const FURNISHING = ["Unfurnished", "Semi-furnished", "Furnished"] as const;
export const TENURES = ["Title deed (freehold)", "Leasehold", "Certificate of title", "Occupancy licence", "Customary tenure", "Offer letter", "Other recognised interest"] as const;
export const SURVEY = ["Surveyed", "Survey in progress", "Not surveyed"] as const;
export const LAND_USE = ["Residential", "Commercial", "Agricultural", "Industrial", "Mixed use"] as const;
export const INTERESTS = ["OWNER", "AGENT_MANDATE", "DEVELOPER", "MANAGER", "REPRESENTATIVE"] as const;
export const INTEREST_LABEL: Record<string, string> = { OWNER: "Registered owner", AGENT_MANDATE: "Agent with owner mandate", DEVELOPER: "Developer",
  MANAGER: "Property manager with authority", REPRESENTATIVE: "Authorised representative" };

export const MAX_PHOTOS = 5;

/* ------------------------------------------------------------------ measurement */

export const AREA_UNITS = ["m2", "ft2"] as const;
export const LAND_UNITS = ["m2", "acre", "hectare", "ft2"] as const;
export type LandUnit = (typeof LAND_UNITS)[number];
const TO_M2: Record<LandUnit, number> = { m2: 1, ft2: 0.09290304, acre: 4046.8564224, hectare: 10_000 };
export const UNIT_LABEL: Record<LandUnit, string> = { m2: "m²", ft2: "ft²", acre: "acre", hectare: "ha" };
/** Converts for search and comparison; the seller's own figure and unit are always kept and shown as entered. */
export const toM2 = (v: number, unit: LandUnit) => Math.round(v * (TO_M2[unit] ?? 1));
export const areaText = (v: number, unit: LandUnit) => `${Number(v).toLocaleString("en-GB", { maximumFractionDigits: 2 })} ${UNIT_LABEL[unit] ?? unit}`;

/**
 * Plot dimensions: "70mx50m", "70 x 50", "70m by 50m", "70 × 50 m", "100ft x 50ft" → length and width in metres and the
 * area. Metres unless the text says feet (ft, feet, '). Null when it isn't two positive numbers.
 */
export function parseDimensions(raw: unknown): { lengthM: number; widthM: number; m2: number; text: string } | null {
  const t = String(raw ?? "").toLowerCase().replace(/,/g, ".").replace(/\s+/g, " ").trim();
  const m = /^(\d+(?:\.\d+)?)\s*(m|metres?|meters?|ft|feet|')?\s*(?:x|×|\*|by)\s*(\d+(?:\.\d+)?)\s*(m|metres?|meters?|ft|feet|')?$/.exec(t);
  if (!m) return null;
  const feet = [m[2], m[4]].some((u) => u === "ft" || u === "feet" || u === "'");
  const k = feet ? 0.3048 : 1;
  const a = Number(m[1]) * k, b = Number(m[3]) * k;
  if (!(a > 0 && b > 0 && a < 100_000 && b < 100_000)) return null;
  const r = (x: number) => Math.round(x * 100) / 100;
  const lengthM = r(Math.max(a, b)), widthM = r(Math.min(a, b));
  return { lengthM, widthM, m2: Math.round(a * b * 100) / 100, text: `${fmtN(r(a))} m × ${fmtN(r(b))} m` };
}
const fmtN = (n: number) => Number(n).toLocaleString("en-GB", { maximumFractionDigits: 2 });

/** One area in every unit buyers use: "3,500 m² · 0.86 acres · 0.35 ha". */
export function areaBreakdown(m2: number) {
  const acres = m2 / TO_M2.acre, ha = m2 / TO_M2.hectare;
  return { m2: Math.round(m2 * 100) / 100, acres: Math.round(acres * 1000) / 1000, hectares: Math.round(ha * 1000) / 1000, ft2: Math.round(m2 / TO_M2.ft2),
    text: `${fmtN(Math.round(m2 * 100) / 100)} m² · ${fmtN(Math.round(acres * 100) / 100)} acre${Math.abs(acres - 1) < 0.005 ? "" : "s"} · ${fmtN(Math.round(ha * 1000) / 1000)} ha` };
}

/* ------------------------------------------------------------------ dynamic specifications per category */

type Field = { key: string; label: string; type: "int" | "area" | "text" | "choice" | "bool"; options?: readonly string[]; required?: boolean; max?: number };
const RES: Field[] = [
  { key: "bedrooms", label: "Bedrooms", type: "int", required: true, max: 60 }, { key: "bathrooms", label: "Bathrooms", type: "int", required: true, max: 60 },
  { key: "toilets", label: "Toilets", type: "int", max: 60 }, { key: "kitchens", label: "Kitchens", type: "int", max: 20 }, { key: "livingRooms", label: "Living rooms", type: "int", max: 20 },
  { key: "floorArea", label: "Floor area", type: "area" }, { key: "plotSize", label: "Plot size", type: "area" }, { key: "floors", label: "Floors", type: "int", max: 100 },
  { key: "parking", label: "Parking", type: "int", max: 500 }, { key: "furnishing", label: "Furnishing", type: "choice", options: FURNISHING },
  { key: "electricity", label: "Electricity", type: "text" }, { key: "water", label: "Water supply", type: "text" }, { key: "internet", label: "Internet", type: "text" },
  { key: "security", label: "Security", type: "text" }, { key: "roadAccess", label: "Road access", type: "text" },
];
const COM: Field[] = [
  { key: "propertyUse", label: "Property use", type: "text", required: true }, { key: "buildingSize", label: "Building size", type: "area", required: true },
  { key: "landSize", label: "Land size", type: "area" }, { key: "floors", label: "Floors", type: "int", max: 200 }, { key: "units", label: "Offices or units", type: "int", max: 5000 },
  { key: "parking", label: "Parking", type: "int", max: 5000 }, { key: "storage", label: "Warehouse / storage capacity", type: "text" }, { key: "loading", label: "Loading facilities", type: "text" },
  { key: "electricityCapacity", label: "Electricity capacity", type: "text" }, { key: "water", label: "Water and sanitation", type: "text" }, { key: "accessibility", label: "Accessibility", type: "text" },
  { key: "zoning", label: "Zoning / permitted use (documented)", type: "text" }, { key: "tenancy", label: "Existing tenancy", type: "text" }, { key: "suitableFor", label: "Suitable for", type: "text" },
];
const LAND: Field[] = [
  { key: "landArea", label: "Total land area", type: "area", required: true }, { key: "dimensions", label: "Plot dimensions", type: "text" },
  { key: "landUse", label: "Land use", type: "choice", options: LAND_USE, required: true }, { key: "tenure", label: "Title or tenure", type: "choice", options: TENURES, required: true },
  { key: "survey", label: "Survey status", type: "choice", options: SURVEY }, { key: "roadFrontage", label: "Access and road frontage", type: "text" },
  { key: "electricity", label: "Electricity", type: "text" }, { key: "water", label: "Water", type: "text" }, { key: "neighbouring", label: "Neighbouring developments", type: "text" },
  { key: "restrictions", label: "Development restrictions (known)", type: "text" }, { key: "subdivision", label: "Subdivision status", type: "text" },
  { key: "titleDocs", label: "Title / tenure documents available", type: "bool" },
];
const DEV: Field[] = [
  { key: "developmentName", label: "Development name", type: "text", required: true }, { key: "units", label: "Units in this listing", type: "int", required: true, max: 10_000 },
  { key: "bedrooms", label: "Bedrooms per unit", type: "int", max: 60 }, { key: "floorArea", label: "Unit floor area", type: "area" },
  { key: "completion", label: "Completion stage / date", type: "text", required: true }, { key: "offPlan", label: "Off-plan", type: "bool" },
  { key: "approvals", label: "Planning approvals (documented)", type: "text" }, { key: "parking", label: "Parking", type: "int", max: 5000 },
];
export const SPEC_FIELDS: Record<Category, Field[]> = { RESIDENTIAL: RES, COMMERCIAL: COM, INDUSTRIAL: COM, LAND, AGRICULTURAL: LAND, DEVELOPMENT: DEV };

export type AreaValue = { value: number; unit: LandUnit; m2: number; dims?: { lengthM: number; widthM: number; text: string } };
/** Validates the specification for the chosen category; fields of other categories are dropped (smart, category-dependent forms). */
export function cleanSpecs(category: Category, raw: Record<string, unknown>): { specs: Record<string, unknown>; problems: string[] } {
  const p: string[] = [];
  const out: Record<string, unknown> = {};
  for (const f of SPEC_FIELDS[category] ?? []) {
    const v = raw?.[f.key];
    const empty = v === undefined || v === null || v === "";
    if (empty) { if (f.required) p.push(`Enter ${f.label.toLowerCase()}.`); continue; }
    if (f.type === "int") {
      const n = Math.round(Number(v));
      if (!(n >= 0 && n <= (f.max ?? 1_000_000))) { p.push(`${f.label}: enter a number from 0 to ${f.max}.`); continue; }
      out[f.key] = n;
    } else if (f.type === "area") {
      const a = { ...(v as object) } as { value?: unknown; unit?: unknown; dims?: unknown };
      const unit = String(a?.unit ?? "m2") as LandUnit;
      if (!(LAND_UNITS as readonly string[]).includes(unit)) { p.push(`${f.label}: choose the unit.`); continue; }
      // Dimensions ("70mx50m") give the area: shown in the chosen unit, and the dimensions are kept for buyers.
      // Stored values carry dims as { lengthM, widthM }; the app sends the seller's text ("70mx50m").
      if (a?.dims && typeof a.dims === "object") { const o = a.dims as { lengthM?: unknown; widthM?: unknown }; a.dims = `${o.lengthM}x${o.widthM}`; }
      const d = a?.dims !== undefined && a?.dims !== "" ? parseDimensions(a.dims) : null;
      if (a?.dims !== undefined && a?.dims !== "" && !d) { p.push(`${f.label}: write the dimensions like 70m x 50m.`); continue; }
      const n = d ? d.m2 / (TO_M2[unit] ?? 1) : Number(a?.value);
      if (!(n > 0 && n < 1e9)) { p.push(`${f.label}: enter the size and unit.`); continue; }
      out[f.key] = { value: Math.round(n * 100) / 100, unit, m2: d ? Math.round(d.m2) : toM2(n, unit), ...(d ? { dims: { lengthM: d.lengthM, widthM: d.widthM, text: d.text } } : {}) } satisfies AreaValue;
    } else if (f.type === "choice") {
      const c = (f.options ?? []).find((o) => o.toLowerCase() === String(v).trim().toLowerCase());
      if (!c) { p.push(`Choose ${f.label.toLowerCase()}.`); continue; }
      out[f.key] = c;
    } else if (f.type === "bool") out[f.key] = v === true;
    else out[f.key] = String(v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 160);
  }
  // Land: "Plot dimensions" filled in but no area → the area comes from the dimensions.
  if (typeof out.dimensions === "string" && !out.landArea && (SPEC_FIELDS[category] ?? []).some((f) => f.key === "landArea")) {
    const d = parseDimensions(out.dimensions);
    if (d) { out.landArea = { value: d.m2, unit: "m2", m2: Math.round(d.m2), dims: { lengthM: d.lengthM, widthM: d.widthM, text: d.text } } satisfies AreaValue; const i = p.indexOf("Enter total land area."); if (i >= 0) p.splice(i, 1); }
  }
  return { specs: out, problems: p };
}

/** Short facts for cards: "3 bd · 2 ba · 240 m² · 0.5 acre" / "1 acre · title deed" / "Office · 800 m²". */
export function specSummary(category: Category, s: Record<string, any>): string {
  const a = (x: AreaValue | undefined) => (x ? areaText(x.value, x.unit) : null);
  if (category === "RESIDENTIAL") return [s.bedrooms != null && `${s.bedrooms} bd`, s.bathrooms != null && `${s.bathrooms} ba`, a(s.floorArea), a(s.plotSize)].filter(Boolean).join(" · ");
  if (category === "LAND" || category === "AGRICULTURAL") return [a(s.landArea), s.landUse, s.tenure ? String(s.tenure).split(" (")[0].toLowerCase() : null].filter(Boolean).join(" · ");
  if (category === "DEVELOPMENT") return [s.developmentName, s.units ? `${s.units} units` : null, s.offPlan ? "off-plan" : s.completion].filter(Boolean).join(" · ");
  return [s.propertyUse, a(s.buildingSize), a(s.landSize)].filter(Boolean).join(" · ");
}
/** Size in m² used for "price per m²" comparisons (building for built property, land otherwise). */
export function sizeM2(category: Category, s: Record<string, any>): number | null {
  const x = (s.floorArea ?? s.buildingSize ?? s.landArea ?? s.plotSize ?? s.landSize) as AreaValue | undefined;
  return x?.m2 ?? null;
}

/* ------------------------------------------------------------------ configuration (per country, versioned) */

export type DocType = { key: string; name: string; scope: "SELLER" | "PROPERTY"; issuer: string; mandatory: boolean; appliesTo: "SALE" | "RENT" | "BOTH";
  entity: "INDIVIDUAL" | "COMPANY" | "BOTH"; professional: boolean; expiryMonths: number | null; note: string };

export type CountryRe = {
  enabled: boolean;                 // listings and discovery in this country
  paymentsEnabled: boolean;         // purchase/rental payments into the escrow ledger (needs the escrow arrangement confirmed)
  escrow: { partnerName: string; arrangementRef: string; confirmed: boolean; confirmedBy: string | null; confirmedAtMs: number | null };
  areaUnit: "m2" | "ft2"; landUnit: LandUnit;
  listingFee: { saleDays: number; rentDays: number }; // how long a listing stays live; listing and renewing are always free
  featured: { feeMinor: number; days: number };
  verified: { individualMinor: number; corporateMinor: number; graceDays: number; reminderDays: number[]; promoPct: number; validityDays: number };
  commission: { salePct: number; saleFixedMinor: number; bands: { upToMinor: number; pct: number }[]; rentalPct: number; rentalBasis: "FIRST_MONTH" | "EACH_PAYMENT"; servicePct: number };
  share: { growthPartnerPct: number; buyerReferrerPct: number };
  maxTxnMinor: number; maxTxnByProvider: Record<string, number>;
  offerHours: number[]; maxInstalments: number; graceDays: number; missedToCancel: number; reservationMaxDays: number;
  docTypes: DocType[];
};
export type ReConfig = { version: number; countries: Record<string, CountryRe>; autoApproveLowRisk: boolean };

const D = (key: string, name: string, scope: DocType["scope"], o: Partial<DocType> = {}): DocType =>
  ({ key, name, scope, issuer: "", mandatory: true, appliesTo: "BOTH", entity: "BOTH", professional: false, expiryMonths: null, note: "", ...o });
export const ZM_DOCS: DocType[] = [
  D("id", "National ID or passport", "SELLER", { issuer: "Department of National Registration / Immigration", entity: "INDIVIDUAL" }),
  D("rep_id", "Representative's ID", "SELLER", { entity: "COMPANY" }),
  D("proof_of_address", "Proof of address", "SELLER", { mandatory: false }),
  D("incorporation", "Certificate of incorporation", "SELLER", { issuer: "PACRA", entity: "COMPANY", note: "Directors and beneficial owners" }),
  D("estate_agent_licence", "Estate agent licence", "SELLER", { mandatory: false, entity: "COMPANY", note: "Where local law requires it" }),
  D("title_deed", "Certificate of title / title deed", "PROPERTY", { issuer: "Ministry of Lands", appliesTo: "SALE", professional: true }),
  D("lease_or_offer", "Lease, offer letter or occupancy licence", "PROPERTY", { mandatory: false, issuer: "Ministry of Lands / council" }),
  D("customary", "Customary tenure documentation", "PROPERTY", { mandatory: false, issuer: "Traditional authority", professional: true }),
  D("mandate", "Authority to market", "PROPERTY", { note: "Mandate signed by the owner, per property (agents and representatives)" }),
  D("survey_diagram", "Survey diagram", "PROPERTY", { mandatory: false, issuer: "Surveyor General", appliesTo: "SALE", professional: true }),
];
export const COUNTRY_DEFAULTS: CountryRe = {
  enabled: false, paymentsEnabled: false,
  escrow: { partnerName: "", arrangementRef: "", confirmed: false, confirmedBy: null, confirmedAtMs: null },
  areaUnit: "m2", landUnit: "acre",
  listingFee: { saleDays: 90, rentDays: 60 },
  featured: { feeMinor: 20_000, days: 14 },
  verified: { individualMinor: 240_000, corporateMinor: 600_000, graceDays: 14, reminderDays: [30, 7, 1], promoPct: 0, validityDays: 365 },
  commission: { salePct: 2, saleFixedMinor: 0, bands: [], rentalPct: 5, rentalBasis: "FIRST_MONTH", servicePct: 10 },
  share: { growthPartnerPct: 25, buyerReferrerPct: 15 },
  maxTxnMinor: 1_000_000, maxTxnByProvider: {}, // K10,000: the usual mobile money limit; change it per country and network in the back office
 
  offerHours: [24, 48, 72], maxInstalments: 12, graceDays: 7, missedToCancel: 2, reservationMaxDays: 30,
  docTypes: [],
};
export const RE_DEFAULTS: ReConfig = { version: 1, countries: { ZM: { ...COUNTRY_DEFAULTS, docTypes: ZM_DOCS } }, autoApproveLowRisk: false };
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
/** Only the days are read: settings saved when listing had a fee may still hold amounts, and those are never used. */
const listingPeriod = (v: unknown): CountryRe["listingFee"] => { const x = isObj(v) ? v : {}; return { saleDays: x.saleDays ?? COUNTRY_DEFAULTS.listingFee.saleDays, rentDays: x.rentDays ?? COUNTRY_DEFAULTS.listingFee.rentDays }; };
export function reWithDefaults(raw: unknown): ReConfig {
  const s = isObj(raw) ? raw : {};
  const countries: Record<string, CountryRe> = {};
  for (const [cc, v] of Object.entries(isObj(s.countries) ? s.countries : RE_DEFAULTS.countries)) {
    const x = isObj(v) ? v : {};
    countries[cc] = { ...COUNTRY_DEFAULTS, ...x,
      escrow: { ...COUNTRY_DEFAULTS.escrow, ...(isObj(x.escrow) ? x.escrow : {}) }, listingFee: listingPeriod(x.listingFee),
      featured: { ...COUNTRY_DEFAULTS.featured, ...(isObj(x.featured) ? x.featured : {}) }, verified: { ...COUNTRY_DEFAULTS.verified, ...(isObj(x.verified) ? x.verified : {}) },
      commission: { ...COUNTRY_DEFAULTS.commission, ...(isObj(x.commission) ? x.commission : {}) }, share: { ...COUNTRY_DEFAULTS.share, ...(isObj(x.share) ? x.share : {}) },
      docTypes: Array.isArray(x.docTypes) ? x.docTypes : cc === "ZM" ? ZM_DOCS : [] };
  }
  return { ...RE_DEFAULTS, ...s, countries };
}
export const countryCfg = (c: ReConfig, cc: string): CountryRe => c.countries[cc] ?? { ...COUNTRY_DEFAULTS };

export function configProblems(c: ReConfig): string[] {
  const p: string[] = [];
  for (const [cc, x] of Object.entries(c.countries)) {
    if (!/^[A-Z]{2}$/.test(cc)) p.push(`${cc}: not a country code.`);
    const nn = (v: number, label: string) => { if (!(Number.isInteger(v) && v >= 0)) p.push(`${cc}: ${label} must be a whole amount, zero or more.`); };
    nn(x.featured.feeMinor, "featured fee");
    nn(x.verified.individualMinor, "individual verified fee"); nn(x.verified.corporateMinor, "company verified fee"); nn(x.commission.saleFixedMinor, "fixed commission");
    if (x.listingFee.saleDays < 1 || x.listingFee.saleDays > 365 || x.listingFee.rentDays < 1 || x.listingFee.rentDays > 365) p.push(`${cc}: listings must last 1–365 days.`);
    if (x.verified.graceDays < 0 || x.verified.graceDays > 60) p.push(`${cc}: the verified grace period must be 0–60 days.`);
    if (x.commission.salePct < 0 || x.commission.salePct > 10) p.push(`${cc}: sale commission must be 0–10%.`);
    if (x.commission.rentalPct < 0 || x.commission.rentalPct > 20) p.push(`${cc}: rental commission must be 0–20%.`);
    if (x.commission.servicePct < 0 || x.commission.servicePct > 50) p.push(`${cc}: service commission must be 0–50%.`);
    for (const b of x.commission.bands ?? []) if (!(b.upToMinor > 0 && b.pct >= 0 && b.pct <= 10)) p.push(`${cc}: each commission band needs an upper amount and a rate of 0–10%.`);
    if (x.share.growthPartnerPct < 0 || x.share.buyerReferrerPct < 0 || x.share.growthPartnerPct + x.share.buyerReferrerPct > 80)
      p.push(`${cc}: Growth Network shares must be zero or more and together at most 80% of the commission.`);
    if (!(x.maxTxnMinor > 0)) p.push(`${cc}: the per-payment limit must be above zero.`);
    if (!x.offerHours.length || x.offerHours.some((h) => !(h >= 1 && h <= 336))) p.push(`${cc}: offer validity options must be 1–336 hours.`);
    if (x.maxInstalments < 1 || x.maxInstalments > 60) p.push(`${cc}: instalments must be 1–60.`);
    if (x.graceDays < 0 || x.graceDays > 60) p.push(`${cc}: instalment grace must be 0–60 days.`);
    if (x.reservationMaxDays < 1 || x.reservationMaxDays > 90) p.push(`${cc}: reservations must be 1–90 days.`);
    if (x.paymentsEnabled && !x.escrow.confirmed) p.push(`${cc}: payments can't be switched on until the authorised escrow arrangement is confirmed.`);
    if (x.paymentsEnabled && !x.enabled) p.push(`${cc}: open real estate in this country before taking payments.`);
    for (const d of x.docTypes ?? []) if (!/^[a-z_]{2,40}$/.test(d.key) || !d.name) p.push(`${cc}: every document type needs a key and a name.`);
  }
  return p;
}

/* ------------------------------------------------------------------ fees */

export type FeeLine = { kind: "listing" | "renewal" | "featured" | "verified"; label: string; amountMinor: number };
export const listingDays = (c: CountryRe, purpose: Purpose) => (purpose === "SALE" ? c.listingFee.saleDays : c.listingFee.rentDays);
/** Listing and renewing are free for every seller, purpose, category and country, whatever a saved configuration says. */
export const listingLine = (c: CountryRe, purpose: Purpose, renewal = false): FeeLine =>
  ({ kind: renewal ? "renewal" : "listing", label: `Free ${renewal ? "renewal" : "listing"} · ${purpose === "SALE" ? "sale" : "rental"} · live for ${listingDays(c, purpose)} days`, amountMinor: 0 });
/** Paid boosting ("featured"): optional, and only for a listing that is already live. */
export const boostLine = (c: CountryRe): FeeLine => ({ kind: "featured", label: `Feature on Real Estate home · ${c.featured.days} days`, amountMinor: c.featured.feeMinor });
/** The annual Verified tick: a separate product, never part of listing. */
export const tickLine = (c: CountryRe, entity: "INDIVIDUAL" | "COMPANY"): FeeLine => ({ kind: "verified", label: `SeloNaChipa Verified tick · ${entity === "COMPANY" ? "company" : "individual"} · annual`,
  amountMinor: Math.max(0, Math.round((entity === "COMPANY" ? c.verified.corporateMinor : c.verified.individualMinor) * (100 - Math.min(100, Math.max(0, c.verified.promoPct))) / 100)) });
/** Only a live listing that hasn't run out can be boosted. */
export const canBoost = (l: { status?: string; expiresAtMs?: number | null }, nowMs = Date.now()) => l.status === "ACTIVE" && Number(l.expiresAtMs ?? Infinity) > nowMs;

/** Commission rate on a sale price: the value band it falls in, else the country rate (fixed amount added on top). */
export function saleCommission(c: CountryRe["commission"], priceMinor: number) {
  const band = [...(c.bands ?? [])].sort((a, b) => a.upToMinor - b.upToMinor).find((b) => priceMinor <= b.upToMinor);
  const pct = band ? band.pct : c.salePct;
  return { pct, fixedMinor: c.saleFixedMinor, amountMinor: Math.round((priceMinor * pct) / 100) + c.saleFixedMinor };
}

/* ------------------------------------------------------------------ verified tick */

export type Subscription = { status: "NONE" | "ACTIVE" | "EXPIRED"; paidUntilMs: number | null; entity?: string };
/**
 * The tick needs: an approved seller, a paid subscription (inside its validity or grace period) and no suspension.
 * It is never self-assigned and it confirms identity or business status, not any property's title.
 */
export function verifiedTick(status: string, sub: Subscription | null | undefined, graceDays: number, nowMs = Date.now()) {
  if (status !== "APPROVED") return { tick: false, state: "NOT_APPROVED" as const, daysLeft: 0 };
  const until = Number(sub?.paidUntilMs ?? 0);
  if (!until) return { tick: false, state: "NO_SUBSCRIPTION" as const, daysLeft: 0 };
  const daysLeft = Math.ceil((until - nowMs) / 86_400_000);
  if (until > nowMs) return { tick: true, state: "ACTIVE" as const, daysLeft };
  if (until + graceDays * 86_400_000 > nowMs) return { tick: true, state: "GRACE" as const, daysLeft };
  return { tick: false, state: "EXPIRED" as const, daysLeft };
}
/** New paid-until after a renewal: from the later of now and the current end (paying early never loses days). */
export const renewUntil = (currentUntilMs: number | null | undefined, validityDays: number, nowMs = Date.now()) => Math.max(nowMs, Number(currentUntilMs ?? 0)) + validityDays * 86_400_000;

/* ------------------------------------------------------------------ offers and payment plans */

export type Part = { n: number; label: string; pct: number; amountMinor: number; dueAtMs: number | null };
/**
 * A payment plan: percentages that add to 100 → amounts that add exactly to the price (rounding goes to the last part).
 * The first part is the deposit, due on agreement.
 */
export function buildPlan(priceMinor: number, pcts: number[], dueAtMs: (number | null)[] = []): Part[] {
  if (!Number.isInteger(priceMinor) || priceMinor <= 0) throw new Error("price must be a positive integer");
  if (!pcts.length || pcts.some((p) => !(p > 0)) || Math.abs(pcts.reduce((a, b) => a + b, 0) - 100) > 0.001) throw new Error("parts must be positive and add to 100%");
  let given = 0;
  return pcts.map((pct, i) => {
    const amount = i === pcts.length - 1 ? priceMinor - given : Math.round((priceMinor * pct) / 100);
    given += amount;
    return { n: i + 1, label: i === 0 ? (pcts.length === 1 ? "Full payment" : "Deposit") : i === pcts.length - 1 ? "Final payment" : `Payment ${i + 1}`, pct, amountMinor: amount, dueAtMs: dueAtMs[i] ?? null };
  });
}
export const PLAN_PRESETS: Record<string, number[]> = { FULL: [100], TWO: [50, 50], FOUR: [20, 30, 30, 20] };

export function planProblems(parts: Part[], priceMinor: number, c: Pick<CountryRe, "maxInstalments">, nowMs = Date.now()): string[] {
  const p: string[] = [];
  if (parts.length > c.maxInstalments) p.push(`At most ${c.maxInstalments} payments.`);
  if (parts.reduce((s, x) => s + x.amountMinor, 0) !== priceMinor) p.push("The payments must add up to the price.");
  let last = 0;
  for (const x of parts.slice(1)) {
    if (!x.dueAtMs || x.dueAtMs < nowMs) { p.push(`Give ${x.label.toLowerCase()} a due date in the future.`); continue; }
    if (x.dueAtMs <= last) p.push("Due dates must be in order.");
    last = x.dueAtMs;
  }
  return [...new Set(p)];
}

export function offerProblems(amountMinor: number, askingMinor: number, acceptOffers: boolean, by: "BUYER" | "SELLER"): string | null {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) return "Enter an amount.";
  if (!acceptOffers && by === "BUYER" && amountMinor !== askingMinor) return "This property isn't open to offers. You can buy at the asking price.";
  if (by === "BUYER" && amountMinor < Math.round(askingMinor * 0.4)) return "Offers below 40% of the asking price aren't sent to the seller.";
  if (amountMinor > askingMinor * 2) return "That amount is far above the asking price. Check the number.";
  return null;
}
export const belowAsking = (amountMinor: number, askingMinor: number) => ({ pct: askingMinor > 0 ? Math.floor(((askingMinor - amountMinor) / askingMinor) * 100) : 0, minor: askingMinor - amountMinor });

/* ------------------------------------------------------------------ payments against a schedule */

export type Instalment = Part & { paidMinor: number; status: "UPCOMING" | "DUE" | "IN_PROGRESS" | "CONFIRMED" | "OVERDUE" | "WAIVED" };
/**
 * Applies confirmed receipts to the instalments in order (a partial payment goes toward the earliest unpaid one).
 * Only CONFIRMED receipts count: pending or failed attempts never reduce a balance.
 */
export function applySchedule(parts: Part[], confirmedMinor: number, nowMs = Date.now(), graceDays = 7): { schedule: Instalment[]; balanceMinor: number; missed: number; nextIndex: number } {
  let left = confirmedMinor;
  let missed = 0, nextIndex = -1;
  const schedule = parts.map((x, i) => {
    const paid = Math.min(x.amountMinor, Math.max(0, left));
    left -= paid;
    let status: Instalment["status"];
    if (paid >= x.amountMinor) status = "CONFIRMED";
    else {
      if (nextIndex < 0) nextIndex = i;
      const due = x.dueAtMs ?? 0;
      if (due && due + graceDays * 86_400_000 < nowMs) { status = "OVERDUE"; missed++; }
      else if (paid > 0) status = "IN_PROGRESS";
      else if (!due || due - 7 * 86_400_000 <= nowMs) status = "DUE";
      else status = "UPCOMING";
    }
    return { ...x, paidMinor: paid, status };
  });
  const total = parts.reduce((s, x) => s + x.amountMinor, 0);
  return { schedule, balanceMinor: Math.max(0, total - confirmedMinor), missed, nextIndex };
}

/** The per-payment cap for a wallet: the provider limit if set, else the country limit, whichever is lower. */
export function txnLimit(c: Pick<CountryRe, "maxTxnMinor" | "maxTxnByProvider">, provider?: string | null) {
  const p = provider ? Number(c.maxTxnByProvider?.[provider.toLowerCase()]) : NaN;
  return p > 0 ? Math.min(p, c.maxTxnMinor) : c.maxTxnMinor;
}

/* ------------------------------------------------------------------ transaction state machine */

export const TXN_STATUSES = ["AGREED", "RESERVED", "PART_PAID", "FULLY_PAID", "COMPLETION_PENDING", "BUYER_CONFIRMED", "RELEASE_ELIGIBLE", "SETTLED",
  "DISPUTED", "CANCELLED", "REFUNDED", "PARTLY_REFUNDED", "ACTIVE_TENANCY", "ENDED"] as const;
export type TxnStatus = (typeof TXN_STATUSES)[number];
export const TXN_TRANSITIONS: Record<TxnStatus, TxnStatus[]> = {
  AGREED: ["RESERVED", "PART_PAID", "FULLY_PAID", "CANCELLED", "DISPUTED"],
  RESERVED: ["PART_PAID", "FULLY_PAID", "CANCELLED", "REFUNDED", "DISPUTED"],
  PART_PAID: ["FULLY_PAID", "CANCELLED", "REFUNDED", "DISPUTED"],
  FULLY_PAID: ["COMPLETION_PENDING", "BUYER_CONFIRMED", "DISPUTED", "REFUNDED", "ACTIVE_TENANCY"],
  COMPLETION_PENDING: ["BUYER_CONFIRMED", "DISPUTED"],
  BUYER_CONFIRMED: ["RELEASE_ELIGIBLE", "DISPUTED"],
  RELEASE_ELIGIBLE: ["SETTLED", "DISPUTED"],
  DISPUTED: ["SETTLED", "REFUNDED", "PARTLY_REFUNDED", "PART_PAID", "FULLY_PAID", "COMPLETION_PENDING", "RESERVED", "AGREED", "ACTIVE_TENANCY", "CANCELLED"],
  ACTIVE_TENANCY: ["ENDED", "DISPUTED"],
  SETTLED: [], CANCELLED: [], REFUNDED: [], PARTLY_REFUNDED: [], ENDED: [],
};
export const canMove = (from: TxnStatus, to: TxnStatus) => from === to || (TXN_TRANSITIONS[from]?.includes(to) ?? false);
/** Statuses in which money may be held for the transaction. */
export const HOLDING: TxnStatus[] = ["AGREED", "RESERVED", "PART_PAID", "FULLY_PAID", "COMPLETION_PENDING", "BUYER_CONFIRMED", "RELEASE_ELIGIBLE", "DISPUTED", "ACTIVE_TENANCY"];
export const PAYABLE: TxnStatus[] = ["AGREED", "RESERVED", "PART_PAID"];
export const TXN_HELP: Record<TxnStatus, string> = {
  AGREED: "Offer accepted. Read the agreement and make your first payment.", RESERVED: "Reserved for you. Other buyers can't reserve it while the reservation is valid.",
  PART_PAID: "Part paid. Every confirmed payment is held against this transaction.", FULLY_PAID: "Fully paid and held. The seller now completes the transfer obligations.",
  COMPLETION_PENDING: "The seller says the transfer obligations are done. Check, then confirm completion or report a problem.",
  BUYER_CONFIRMED: "You confirmed completion. SeloNaChipa is checking balances, disputes and compliance before release.",
  RELEASE_ELIGIBLE: "Eligible for release. Funds are released only after two separate SeloNaChipa finance approvals.",
  SETTLED: "Settled. The seller has been paid, less only the agreed and disclosed charges.", DISPUTED: "Under review. The disputed amount is frozen and nothing can be released.",
  CANCELLED: "Cancelled. Payment history is kept.", REFUNDED: "Refunded to the buyer.", PARTLY_REFUNDED: "Settled in part after review: part refunded, part released.",
  ACTIVE_TENANCY: "Tenancy active. Monthly rent is paid in the app; the deposit is held separately.", ENDED: "Tenancy ended. Deposit settled.",
};

/** Every condition for release of a sale. Used by the automatic review and again by each finance approval. */
export type ReleaseState = { status: TxnStatus; receivedMinor: number; priceMinor: number; disputeOpen?: boolean; hold?: string | null; buyerConfirmedAtMs?: number | null;
  escrowConfirmed: boolean; sellerStatus: string; kind: "SALE" | "RENTAL" | "SERVICE" };
export function releaseProblems(s: ReleaseState): string[] {
  const p: string[] = [];
  if (s.receivedMinor < s.priceMinor) p.push("not_fully_paid");
  if (!s.buyerConfirmedAtMs) p.push("buyer_not_confirmed");
  if (s.disputeOpen || s.status === "DISPUTED") p.push("dispute_open");
  if (s.hold) p.push("on_hold");
  if (!s.escrowConfirmed) p.push("escrow_arrangement_not_confirmed");
  if (["SUSPENDED", "RESTRICTED"].includes(s.sellerStatus)) p.push("seller_restricted");
  if (!["BUYER_CONFIRMED", "RELEASE_ELIGIBLE"].includes(s.status)) p.push("wrong_status");
  return p;
}
export const RELEASE_HELP: Record<string, string> = { not_fully_paid: "The full agreed price hasn't been received and confirmed.", buyer_not_confirmed: "The buyer hasn't confirmed completion.",
  dispute_open: "There's an open dispute.", on_hold: "The transaction is on hold.", escrow_arrangement_not_confirmed: "The escrow arrangement for this country isn't confirmed.",
  seller_restricted: "The seller's account is suspended or restricted.", wrong_status: "The transaction isn't at the release stage." };

/* ------------------------------------------------------------------ settlement and commission */

/**
 * What leaves escrow on a settled sale: commission (rate locked when the offer was accepted) on the confirmed price,
 * then the commission pool's Growth Network shares (Territory Partner and buyer's referrer, if any — otherwise they stay
 * with the platform), and the seller's proceeds. Every minor unit is accounted for once.
 */
export function settleSale(priceMinor: number, snap: { pct: number; fixedMinor: number; growthPartnerPct: number; buyerReferrerPct: number },
  who: { hasTerritoryPartner: boolean; hasBuyerReferrer: boolean }) {
  const commissionMinor = Math.min(priceMinor, Math.round((priceMinor * snap.pct) / 100) + snap.fixedMinor);
  const growthPartnerMinor = who.hasTerritoryPartner ? Math.floor((commissionMinor * snap.growthPartnerPct) / 100) : 0;
  const buyerReferrerMinor = who.hasBuyerReferrer ? Math.floor((commissionMinor * snap.buyerReferrerPct) / 100) : 0;
  return { priceMinor, commissionMinor, growthPartnerMinor, buyerReferrerMinor, platformRetainedMinor: commissionMinor - growthPartnerMinor - buyerReferrerMinor,
    sellerNetMinor: priceMinor - commissionMinor };
}
/** Illustration used on the Fees screen and in the Growth Network: "K2,500,000 at 2% = K50,000 → 60/25/15". */
export const shareExample = (priceMinor: number, pct: number, gp: number, br: number) => settleSale(priceMinor, { pct, fixedMinor: 0, growthPartnerPct: gp, buyerReferrerPct: br }, { hasTerritoryPartner: true, hasBuyerReferrer: true });

/** A split outcome: refund part to the buyer, release the rest (commission only on what's released). */
export function partialOutcome(heldMinor: number, refundMinor: number) {
  if (!Number.isInteger(refundMinor) || refundMinor <= 0 || refundMinor >= heldMinor) throw new Error("refund must be more than zero and less than the amount held");
  return { refundMinor, releaseMinor: heldMinor - refundMinor };
}

/** Cancellation under the agreement: a seller cancellation refunds everything; a buyer withdrawal leaves the reservation fee with the seller (if that was agreed). */
export function cancellationSplit(receivedMinor: number, reservationFeeMinor: number, reservationPaid: boolean, by: "BUYER" | "SELLER", buyerForfeitsFee: boolean) {
  const keep = by === "BUYER" && reservationPaid && buyerForfeitsFee ? Math.min(reservationFeeMinor, receivedMinor) : 0;
  return { toSellerMinor: keep, refundMinor: receivedMinor - keep };
}

/* ------------------------------------------------------------------ rentals */

/** Move-in charges: refundable deposit kept apart from earned rent. */
export function moveInCharges(rentMinor: number, depositMinor: number, advanceMonths: number) {
  const lines = [
    { key: "deposit", label: "Security deposit", amountMinor: depositMinor, refundable: true },
    { key: "first_rent", label: "First month's rent", amountMinor: rentMinor, refundable: false },
    ...(advanceMonths > 0 ? [{ key: "advance_rent", label: `Advance rent, ${advanceMonths} month${advanceMonths === 1 ? "" : "s"}`, amountMinor: rentMinor * advanceMonths, refundable: false }] : []),
  ].filter((l) => l.amountMinor > 0);
  return { lines, totalMinor: lines.reduce((s, l) => s + l.amountMinor, 0), depositMinor, rentMinor: rentMinor * (1 + advanceMonths) };
}
export function rentalCommission(c: CountryRe["commission"], rentMinor: number) { return Math.round((rentMinor * c.rentalPct) / 100); }
/** Deposit at the end of a tenancy: agreed deductions to the landlord, the rest back to the tenant. */
export function depositReturn(depositMinor: number, deductionsMinor: number) {
  const d = Math.max(0, Math.min(depositMinor, Math.round(deductionsMinor)));
  return { toLandlordMinor: d, toTenantMinor: depositMinor - d };
}

/* ------------------------------------------------------------------ services */

export const SERVICE_KINDS = ["valuation", "title_transfer", "title_documents", "survey", "inspection", "legal", "land_verification", "title_search", "transfer_tax",
  "architectural", "property_management", "rental_management", "financing_referral", "insurance_referral", "photography", "construction", "utilities", "other"] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];
export const SERVICE_LABEL: Record<ServiceKind, string> = { valuation: "Property valuation", title_transfer: "Title transfer assistance", title_documents: "Title deed and documentation",
  survey: "Boundary survey", inspection: "Building inspection", legal: "Legal and conveyancing", land_verification: "Land verification assistance", title_search: "Title search",
  transfer_tax: "Transfer duty and tax assistance", architectural: "Architectural drawings", property_management: "Property management", rental_management: "Rental management",
  financing_referral: "Mortgage or financing referral", insurance_referral: "Property insurance referral", photography: "Property photography", construction: "Construction and renovation referral",
  utilities: "Utility connection assistance", other: "Other service" };
/** Services that only appropriately authorised professionals may perform. */
export const REGULATED: ServiceKind[] = ["valuation", "title_transfer", "title_documents", "survey", "legal", "title_search", "transfer_tax"];
export const PRICING = ["FIXED", "FROM", "PER_SIZE", "BY_LOCATION", "QUOTE", "CONSULTATION", "THIRD_PARTY"] as const;
export type Pricing = (typeof PRICING)[number];
export type Service = { id: string; kind: ServiceKind; name: string; pricing: Pricing; priceMinor: number; provider: string; licence: string; payee: "SELLER" | "THIRD_PARTY"; days: number; active: boolean };
export function serviceProblems(s: Partial<Service>): string[] {
  const p: string[] = [];
  if (!s.kind || !(SERVICE_KINDS as readonly string[]).includes(s.kind)) p.push("Choose the type of service.");
  if (!s.pricing || !(PRICING as readonly string[]).includes(s.pricing)) p.push("Choose how the service is priced.");
  if (s.pricing !== "QUOTE" && !(Number.isInteger(s.priceMinor) && (s.priceMinor ?? -1) >= 0)) p.push("Enter the price.");
  if (s.kind && REGULATED.includes(s.kind as ServiceKind) && (!s.provider || !s.licence)) p.push("Regulated services need the professional's name and licence or registration number.");
  if (s.payee !== "SELLER" && s.payee !== "THIRD_PARTY") p.push("Say who is paid for the service.");
  return p;
}
/** "K4,500" / "From K8,000" / "Quote" — the number is only ever an amount the seller set. */
export function servicePriceText(s: Service, fmt: (m: number) => string) {
  return s.pricing === "QUOTE" ? "Quote" : s.pricing === "FROM" ? `From ${fmt(s.priceMinor)}` : s.pricing === "PER_SIZE" ? `${fmt(s.priceMinor)} per unit size`
    : s.pricing === "CONSULTATION" ? `${fmt(s.priceMinor)} consultation` : fmt(s.priceMinor);
}
export const SERVICE_DISCLAIMER = "Priced separately from the property. Done by the named professionals; buying a service doesn't guarantee a title deed or any government approval.";

/* ------------------------------------------------------------------ search */

export type Filters = { countryCode?: string; province?: string; town?: string; suburb?: string; purpose?: Purpose; category?: Category; priceMin?: number; priceMax?: number;
  bedroomsMin?: number; bathroomsMin?: number; sizeMinM2?: number; sizeMaxM2?: number; verifiedOnly?: boolean; docsReviewed?: boolean; availableOnly?: boolean;
  furnishing?: string; facilities?: string[]; sellerUid?: string; q?: string; nearLat?: number; nearLng?: number; radiusKm?: number; pinnedOnly?: boolean };
export type SearchDoc = { countryCode: string; province?: string; town?: string; suburb?: string; purpose: Purpose; category: Category; priceMinor: number;
  specs: Record<string, any>; sellerVerified: boolean; docsReviewed: boolean; status: string; facilities: string[]; sellerUid: string; title: string; keywords?: string[];
  gps?: { lat: number; lng: number } | null; pinned?: boolean };
const eqi = (a?: string, b?: string) => !b || (a ?? "").toLowerCase() === b.toLowerCase();
export function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371, dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/* ------------------------------------------------------------------ map pin (verified sellers only) */

export type LatLng = { lat: number; lng: number };
export const isLatLng = (g: any): g is LatLng => !!g && Number.isFinite(Number(g.lat)) && Number.isFinite(Number(g.lng)) &&
  Math.abs(Number(g.lat)) <= 90 && Math.abs(Number(g.lng)) <= 180 && !(Number(g.lat) === 0 && Number(g.lng) === 0);
/** About 1 km: what buyers see when the exact pin isn't shown. */
export const roundToArea = (g: LatLng): LatLng => ({ lat: Math.round(g.lat * 100) / 100, lng: Math.round(g.lng * 100) / 100 });
/**
 * Where the property shows on the map. The exact pin (with distance, directions and the aerial view) is shown only when
 * the seller dropped one, chose to show it, and has the Verified tick; otherwise buyers see the ~1 km area.
 */
export function pinState(gps: LatLng | null | undefined, wantsExact: boolean, verified: boolean): { pinned: boolean; gpsPublic: LatLng | null } {
  if (!isLatLng(gps)) return { pinned: false, gpsPublic: null };
  const pinned = wantsExact && verified;
  return { pinned, gpsPublic: pinned ? { lat: Number(gps.lat), lng: Number(gps.lng) } : roundToArea(gps) };
}
/** "This property is 34 km from your current location." */
export function distanceText(kmAway: number): string {
  if (!Number.isFinite(kmAway)) return "";
  const v = kmAway < 1 ? `${Math.max(10, Math.round((kmAway * 1000) / 10) * 10)} m` : kmAway < 10 ? `${(Math.round(kmAway * 10) / 10).toString()} km` : `${Math.round(kmAway)} km`;
  return `This property is ${v} from your current location`;
}

export function matches(v: SearchDoc, f: Filters): boolean {
  if (f.countryCode && v.countryCode !== f.countryCode) return false;
  if (!eqi(v.province, f.province) || !eqi(v.town, f.town) || !eqi(v.suburb, f.suburb)) return false;
  if (f.purpose && v.purpose !== f.purpose) return false;
  if (f.category && v.category !== f.category) return false;
  if (f.priceMin && v.priceMinor < f.priceMin) return false;
  if (f.priceMax && v.priceMinor > f.priceMax) return false;
  if (f.bedroomsMin && !(Number(v.specs?.bedrooms ?? 0) >= f.bedroomsMin)) return false;
  if (f.bathroomsMin && !(Number(v.specs?.bathrooms ?? 0) >= f.bathroomsMin)) return false;
  const size = sizeM2(v.category, v.specs ?? {});
  if (f.sizeMinM2 && !(size && size >= f.sizeMinM2)) return false;
  if (f.sizeMaxM2 && !(size && size <= f.sizeMaxM2)) return false;
  if (f.verifiedOnly && !v.sellerVerified) return false;
  if (f.docsReviewed && !v.docsReviewed) return false;
  if (f.availableOnly && v.status !== "ACTIVE") return false;
  if (f.furnishing && !eqi(v.specs?.furnishing, f.furnishing)) return false;
  if (f.facilities?.length && !f.facilities.every((x) => v.facilities.map((y) => y.toLowerCase()).includes(x.toLowerCase()))) return false;
  if (f.sellerUid && v.sellerUid !== f.sellerUid) return false;
  if (f.pinnedOnly && !v.pinned) return false;
  if (f.nearLat != null && f.nearLng != null && f.radiusKm) { if (!v.gps || km(v.gps, { lat: f.nearLat, lng: f.nearLng }) > f.radiusKm) return false; }
  if (f.q) {
    const hay = [v.title, v.town, v.suburb, v.province, v.category, v.specs?.propertyUse, v.specs?.landUse, v.specs?.tenure, ...v.facilities, ...(v.keywords ?? [])].join(" ").toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).filter((w) => w.length > 2).every((w) => hay.includes(w))) return false;
  }
  return true;
}

/**
 * Natural-language search ("3-bed under K2.5m in Lusaka", "warehouse to rent in Kitwe with loading bay",
 * "land with title deed in Ndola"). Deterministic: works with no AI provider and never invents anything.
 */
export function parseQuery(text: string, towns: string[] = [], currencyPrefix = "K"): Filters {
  const f: Filters = {};
  let t = ` ${text.toLowerCase().replace(/,/g, "")} `;
  const money = (s: string) => { const m = /([\d.]+)\s*(k|m|million)?\b/.exec(s); if (!m) return null; let v = Number(m[1]); if (m[2] === "k") v *= 1_000; if (m[2] === "m" || m[2] === "million") v *= 1_000_000; return Math.round(v * 100); };
  const cur = currencyPrefix.toLowerCase();
  const under = new RegExp(`(?:under|below|less than|max|up to|within|budget of|<)\\s*(?:${cur}\\s*)?([\\d.]+\\s*(?:k|m|million)?)`).exec(t);
  if (under) { f.priceMax = money(under[1]) ?? undefined; t = t.replace(under[0], " "); }
  const over = new RegExp(`(?:over|above|more than|from|min)\\s*(?:${cur}\\s*)?([\\d.]+\\s*(?:k|m|million)?)`).exec(t);
  if (over) { f.priceMin = money(over[1]) ?? undefined; t = t.replace(over[0], " "); }
  const beds = /(\d+)\s*[- ]?(?:bed(?:room)?s?|bd)\b/.exec(t);
  if (beds) { f.bedroomsMin = Number(beds[1]); f.category = "RESIDENTIAL"; t = t.replace(beds[0], " "); }
  if (/\b(to rent|for rent|rent(al)?s?|to let|lease)\b/.test(t)) { f.purpose = "RENT"; t = t.replace(/\b(to rent|for rent|rent(al)?s?|to let|lease)\b/g, " "); }
  else if (/\b(to buy|for sale|buy|purchase)\b/.test(t)) { f.purpose = "SALE"; t = t.replace(/\b(to buy|for sale|buy|purchase)\b/g, " "); }
  const cats: [RegExp, Category, string?][] = [[/\b(plots?|land|stands?|acres?)\b/, "LAND"], [/\b(farms?|agricultural)\b/, "AGRICULTURAL"],
    [/\b(warehouses?|factor(y|ies)|industrial)\b/, "INDUSTRIAL"], [/\b(offices?|shops?|retail|commercial|supermarket)\b/, "COMMERCIAL"],
    [/\b(developments?|off-?plan|estates?)\b/, "DEVELOPMENT"], [/\b(houses?|homes?|flats?|apartments?|townhouses?|bungalows?|rooms?)\b/, "RESIDENTIAL"]];
  for (const [re, c] of cats) if (re.test(t)) { f.category = f.category ?? c; t = t.replace(re, " "); break; }
  if (/\b(title( deed)?|documents? reviewed|with documentation)\b/.test(t)) { f.docsReviewed = true; t = t.replace(/\b(title( deed)?|documents? reviewed|with documentation)\b/, " "); }
  if (/\bverified( sellers?)?\b/.test(t)) { f.verifiedOnly = true; t = t.replace(/\bverified( sellers?)?\b/, " "); }
  if (/\bfurnished\b/.test(t)) { f.furnishing = /\bsemi-?furnished\b/.test(t) ? "Semi-furnished" : /\bunfurnished\b/.test(t) ? "Unfurnished" : "Furnished"; t = t.replace(/\b(semi-?|un)?furnished\b/, " "); }
  const fac: string[] = [];
  for (const x of FACILITIES) if (t.includes(x.toLowerCase())) { fac.push(x); t = t.replace(x.toLowerCase(), " "); }
  if (fac.length) f.facilities = fac;
  for (const town of [...towns].sort((a, b) => b.length - a.length)) if (t.includes(` ${town.toLowerCase()} `)) { f.town = town; t = t.replace(` ${town.toLowerCase()} `, " "); break; }
  const rest = t.replace(/\b(in|a|an|the|with|for|show|me|find|properties|property|i|need|want|looking|of|or|and|suitable|near|my|budget|compare|available|that|has|have|bay|at|to|is)\b/g, " ")
    .replace(/[^a-z0-9\- ]/g, " ").replace(/\s+/g, " ").trim();
  if (rest) f.q = rest;
  return f;
}

/* ------------------------------------------------------------------ fraud signals and listing honesty */

export type FraudFlag = { type: string; level: "high" | "medium" | "low"; detail: string };
/** Signals for the moderation queue; none blocks a listing alone — a person reviews them. */
export function fraudSignals(l: { priceMinor: number; medianPerM2?: number | null; sizeM2?: number | null; text: string; photoHashes: string[] },
  ctx: { duplicatePhotoOwners: number; sameAddressOtherSellers: number; sellerNew: boolean }): FraudFlag[] {
  const f: FraudFlag[] = [];
  if (ctx.duplicatePhotoOwners) f.push({ type: "reused_photos", level: "high", detail: `The same photo is on ${ctx.duplicatePhotoOwners} other seller's listing(s).` });
  if (ctx.sameAddressOtherSellers) f.push({ type: "duplicate_property", level: "high", detail: `${ctx.sameAddressOtherSellers} other seller(s) advertise a property at the same location.` });
  if (l.medianPerM2 && l.sizeM2 && l.priceMinor / l.sizeM2 < l.medianPerM2 * 0.5)
    f.push({ type: "price_far_below_area", level: ctx.sellerNew ? "high" : "medium", detail: "Priced far below similar listings in the area." });
  if (/(whats ?app me|call me on|send (the )?(money|deposit)|pay (me )?direct|outside (the )?app|bank details|\+?\d[\d\s-]{8,}\d)/i.test(l.text))
    f.push({ type: "off_platform_payment", level: "high", detail: "The listing text asks buyers to contact or pay outside SeloNaChipa." });
  return f;
}
const NUM = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
/** AI-written descriptions may only use numbers from the listing, and may not claim verification, guarantees or title. */
export function honestyProblems(text: string, allowedNumbers: (number | string | null | undefined)[]): string[] {
  const p: string[] = [];
  const allowed = new Set<string>();
  for (const n of allowedNumbers) { if (n == null || n === "") continue; const s = String(n).replace(/,/g, ""); allowed.add(s); allowed.add(String(Math.round(Number(s)))); }
  for (const m of text.match(NUM) ?? []) { const n = m.replace(/,/g, "").replace(/\.0+$/, ""); if (!allowed.has(n) && !/^[1-9]$/.test(n)) p.push(`The number "${m}" isn't in your listing.`); }
  const lower = text.toLowerCase();
  if (/(guaranteed|certified|government approved|title guaranteed|verified title|legally verified)/.test(lower)) p.push("The description claims a guarantee or verification the platform can't give.");
  if (/(best investment|guaranteed returns?|will (double|appreciate))/.test(lower)) p.push("The description promises returns.");
  return [...new Set(p)];
}
/** Factual description from the entered details — used without AI and as the fallback. */
export function templateDescription(l: { purpose: Purpose; category: Category; specs: Record<string, any>; town?: string; suburb?: string; facilities: string[] }) {
  const where = [l.suburb, l.town].filter(Boolean).join(", ");
  const what = specSummary(l.category, l.specs);
  const fac = l.facilities.length ? ` Facilities: ${l.facilities.join(", ").toLowerCase()}.` : "";
  return `${CATEGORY_LABEL[l.category]} property ${l.purpose === "SALE" ? "for sale" : "to rent"}${where ? ` in ${where}` : ""}. ${what ? `${what}.` : ""}${fac} Viewing by appointment through SeloNaChipa.`.replace(/\s+/g, " ").trim();
}

/* ------------------------------------------------------------------ calculators (estimates only) */

/** Indicative investment figures with every assumption visible. Never a guaranteed return or a valuation. */
export function investment(i: { priceMinor: number; transferCostPct: number; professionalMinor: number; monthlyRentMinor: number; vacancyPct: number; maintenancePct: number; otherAnnualMinor: number }) {
  const acquisition = i.priceMinor + Math.round((i.priceMinor * i.transferCostPct) / 100) + i.professionalMinor;
  const grossAnnual = i.monthlyRentMinor * 12;
  const effective = Math.round(grossAnnual * (1 - i.vacancyPct / 100));
  const maintenance = Math.round((effective * i.maintenancePct) / 100);
  const noi = effective - maintenance - i.otherAnnualMinor;
  const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10_000) / 100 : 0);
  return { acquisitionMinor: acquisition, grossAnnualMinor: grossAnnual, effectiveAnnualMinor: effective, maintenanceMinor: maintenance, noiMinor: noi,
    grossYieldPct: pct(grossAnnual, acquisition), netYieldPct: pct(noi, acquisition), monthlyYieldPct: pct(noi / 12, acquisition),
    note: "Estimate from the figures you entered. Not a valuation or a guaranteed return; get independent advice." };
}
/** A possible schedule for discussion with the seller — not a credit or financing offer. */
export function affordability(priceMinor: number, depositMinor: number, monthlyMinor: number, maxMonths = 60) {
  if (depositMinor >= priceMinor) return { months: 0, parts: [{ label: "Full payment", amountMinor: priceMinor }], feasible: true, note: "" };
  const rest = priceMinor - depositMinor;
  const months = monthlyMinor > 0 ? Math.ceil(rest / monthlyMinor) : Infinity;
  const feasible = months <= maxMonths;
  const parts = [{ label: "Deposit", amountMinor: depositMinor }, ...(feasible ? Array.from({ length: months }, (_, k) => ({ label: `Month ${k + 1}`, amountMinor: k === months - 1 ? rest - monthlyMinor * (months - 1) : monthlyMinor })) : [])];
  return { months: feasible ? months : null, parts, feasible, note: "A schedule to discuss with the seller. It isn't a loan or financing approval." };
}
