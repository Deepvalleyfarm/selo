/**
 * Country details for the Territorial Franchise Agreement: the values behind each {{token}} in the template text.
 *
 * Zambia's values are the exact wording of the ZM-1 draft. For any other country the platform does not invent laws:
 * a Super Admin enters each value in the Global Franchise Control Centre (stored on countries/{cc}.agreementLaw), and
 * anything not entered renders as "[Counsel to confirm: …]" so counsel can see what is still open.
 */

export interface AgreementLawField { key: string; label: string; hint: string }

/** Every country-specific token in the agreement, in the order a Super Admin fills them in. */
export const AGREEMENT_LAW_FIELDS: AgreementLawField[] = [
  { key: "countryFormal", label: "Formal country name", hint: "e.g. Republic of Zambia" },
  { key: "law.data", label: "Data protection law", hint: "e.g. the Data Protection Act No. 3 of 2021" },
  { key: "law.dataTransfer", label: "Data storage and cross-border transfer provisions", hint: "e.g. sections 70 and 71 of the Data Protection Act" },
  { key: "regulator.data", label: "Data protection regulator", hint: "e.g. Data Protection Commissioner" },
  { key: "law.electronic", label: "Electronic transactions / e-signature law", hint: "e.g. the Electronic Communications and Transactions Act No. 4 of 2021" },
  { key: "law.cyber", label: "Cyber security and cyber crime laws", hint: "" },
  { key: "law.consumer", label: "Consumer protection law", hint: "" },
  { key: "law.competition", label: "Competition law (including any regional rules)", hint: "" },
  { key: "regulator.competition", label: "Competition / consumer regulator", hint: "" },
  { key: "law.employment", label: "Employment, social security and health insurance laws", hint: "" },
  { key: "law.payments", label: "Payment systems law and central bank requirements", hint: "" },
  { key: "law.antiCorruption", label: "Anti-corruption and anti-money-laundering laws", hint: "" },
  { key: "law.insolvency", label: "Insolvency law", hint: "" },
  { key: "law.arbitration", label: "Arbitration law", hint: "" },
  { key: "arbitration.appointer", label: "Body that appoints the arbitrator", hint: "" },
  { key: "arbitration.seat", label: "Seat of arbitration (city)", hint: "" },
  { key: "tax.idName", label: "Taxpayer number name", hint: "e.g. TPIN, TIN, KRA PIN" },
  { key: "tax.invoice", label: "Tax invoice requirement", hint: "e.g. a ZRA-compliant tax invoice" },
  { key: "tax.invoiceRef", label: "Electronic invoice reference name", hint: "e.g. Smart Invoice reference" },
];

/** Zambia: exactly as written in the ZM-1 draft. */
export const ZM_AGREEMENT_LAW: Record<string, string> = {
  countryFormal: "Republic of Zambia",
  "law.data": "the Data Protection Act No. 3 of 2021",
  "law.dataTransfer": "sections 70 and 71 of the Data Protection Act",
  "regulator.data": "Data Protection Commissioner",
  "law.electronic": "the Electronic Communications and Transactions Act No. 4 of 2021",
  "law.cyber": "the Cyber Security Act No. 3 of 2025 and the Cyber Crimes Act No. 4 of 2025",
  "law.consumer": "the Competition and Consumer Protection Act No. 24 of 2010, as amended",
  "law.competition": "the Competition and Consumer Protection Act No. 24 of 2010, as amended (including by Act No. 21 of 2023 and Act No. 48 of 2026), and any applicable COMESA competition rules",
  "regulator.competition": "Competition and Consumer Protection Commission",
  "law.employment": "the Employment Code Act No. 3 of 2019, social security (NAPSA), health insurance (NHIMA)",
  "law.payments": "the National Payment System Act No. 5 of 2026 (to the extent in force) and Bank of Zambia requirements",
  "law.antiCorruption": "the Anti-Corruption Act No. 3 of 2012, the Financial Intelligence Centre Act No. 46 of 2010",
  "law.insolvency": "the Corporate Insolvency Act No. 9 of 2017",
  "law.arbitration": "the Arbitration Act No. 19 of 2000",
  "arbitration.appointer": "the Zambia branch of the Chartered Institute of Arbitrators",
  "arbitration.seat": "Lusaka",
  "tax.idName": "TPIN",
  "tax.invoice": "a ZRA-compliant tax invoice",
  "tax.invoiceRef": "Smart Invoice reference",
};

const CURRENCY_NAMES: Record<string, string> = {
  ZMW: "Zambian Kwacha", MWK: "Malawian Kwacha", BWP: "Botswana Pula", NAD: "Namibian Dollars", ZAR: "South African Rand", MZN: "Mozambican Meticais",
  TZS: "Tanzanian Shillings", KES: "Kenyan Shillings", UGX: "Ugandan Shillings", AOA: "Angolan Kwanza", NGN: "Nigerian Naira", ZWG: "Zimbabwe Gold", USD: "United States Dollars",
};

export const confirm = (label: string, country: string) => `[Counsel to confirm: ${label} for ${country}]`;

/**
 * The token values for one country. `country` is the countries/{cc} record from the Global Franchise Control Centre
 * (name, currency, agreementLaw). Zambia falls back to the draft's own wording; other countries to "[Counsel to confirm …]".
 */
export function agreementVars(cc: string, country: { name?: string; currency?: string; agreementLaw?: Record<string, unknown> } | null | undefined): Record<string, string> {
  const code = String(cc || "ZM").toUpperCase();
  const name = String(country?.name || (code === "ZM" ? "Zambia" : code));
  const currency = String(country?.currency || (code === "ZM" ? "ZMW" : "")).toUpperCase();
  const entered = Object.fromEntries(Object.entries(country?.agreementLaw ?? {}).map(([k, v]) => [k, String(v ?? "").trim()]).filter(([, v]) => v));
  const base = code === "ZM" ? ZM_AGREEMENT_LAW : {};
  const vars: Record<string, string> = { country: name, countryCode: code, currency: currency || confirm("currency", name),
    currencyName: CURRENCY_NAMES[currency] ?? (currency ? currency : confirm("currency", name)) };
  for (const f of AGREEMENT_LAW_FIELDS) vars[f.key] = entered[f.key] || base[f.key] || (f.key === "countryFormal" ? name : confirm(f.label.toLowerCase(), name));
  return vars;
}

/** Replace {{tokens}}; an unknown token is shown for counsel rather than silently dropped. */
export function fillTokens(text: string, vars: Record<string, string>): string {
  return String(text ?? "").replace(/\{\{([\w.]+)\}\}/g, (m, k: string) => (k in vars ? vars[k] : `[Counsel to confirm: ${k}]`));
}

/** Which fields are still open (not entered and no Zambian default) for a country. */
export const openAgreementFields = (cc: string, country: { agreementLaw?: Record<string, unknown> } | null | undefined) =>
  String(cc).toUpperCase() === "ZM" ? AGREEMENT_LAW_FIELDS.filter((f) => !ZM_AGREEMENT_LAW[f.key] && !String(country?.agreementLaw?.[f.key] ?? "").trim())
    : AGREEMENT_LAW_FIELDS.filter((f) => f.key !== "countryFormal" && !String(country?.agreementLaw?.[f.key] ?? "").trim());
