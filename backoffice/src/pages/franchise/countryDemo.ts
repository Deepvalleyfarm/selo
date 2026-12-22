/** Demo-mode stand-ins for the Phase 8 country callables (functions/src/country/admin.ts). Illustrative data only. */
const DAY = 86_400_000;
const now = Date.now();
const checklist = (c: any, smsOk: boolean, payOk: boolean) => [
  { key: "profile", label: "Currency, calling code, timezone and language set", ok: !!(c.currency && c.callingCode && c.timezone && c.language), requiredFor: "pilot" },
  { key: "tax", label: "Tax configured (or confirmed as none)", ok: !!c.tax?.mode && c.tax.mode !== "not_configured", requiredFor: "pilot" },
  { key: "sms", label: "SMS provider configured for this country", ok: smsOk, requiredFor: "pilot" },
  { key: "payments", label: "Payment gateway configured and routing on", ok: payOk, requiredFor: "pilot" },
  { key: "kyc", label: "KYC documents required in this country listed", ok: (c.compliance?.kycDocuments ?? []).length > 0, requiredFor: "active" },
  { key: "legal", label: "Local legal and regulatory review recorded as approved", ok: c.compliance?.legalReview?.status === "approved", requiredFor: "active" },
  { key: "terms", label: "Country terms, privacy and refund policies linked", ok: !!(c.policies?.termsUrl && c.policies?.privacyUrl && c.policies?.refundPolicyUrl), requiredFor: "active" },
  { key: "settlement", label: "Settlement currency and payout timing set", ok: !!c.settlement?.currency, requiredFor: "active" },
  { key: "commerce", label: "Local prices set: delivery and platform fees in the country's currency", ok: c.code === "ZM", requiredFor: "active" },
];
const zm = { code: "ZM", name: "Zambia", currency: "ZMW", precision: 2, timezone: "Africa/Lusaka", callingCode: "+260", language: "en", tax: { mode: "exclusive", ratePct: 16, label: "VAT" },
  operatingStatus: "active", supportedCurrencies: ["ZMW"], settlement: { currency: "ZMW", payoutDelayDays: 0 }, delivery: { enabled: true, distanceUnit: "km" },
  compliance: { kycDocuments: ["NRC", "PACRA certificate", "TPIN"], legalReview: { status: "not_started" } } };
const demoOnly = () => { throw new Error("Demo mode: changes are not saved. Connect the back office to Firebase to configure countries."); };
export const countryDemoFns: Record<string, (d: any) => unknown> = {
  admin_countryConfig: (d) => {
    const c = { ...zm, code: d.code ?? "ZM" };
    return { country: c, sms: null, payments: null, commerce: null, checklist: checklist(c, true, true),
      smsUsage: { messages: 1284, segments: 1390, spendMinor: 0, failures: 11 }, recentSmsErrors: [{ atMs: now - DAY / 3, to: "•••••••••001", providerId: "env", attempt: 1, error: "HTTP 503" }],
      providers: { sms: [{ id: "env", name: "Beem (deployment settings)", type: "beem", status: "enabled" }], payments: [{ id: "env", name: "Lipila (deployment settings)", type: "lipila", status: "enabled" }] },
      health: { sms: { ok: 1273, fail: 11 }, payments: { ok: 402, fail: 2 }, byProvider: {} },
      reference: { profile: { currency: "ZMW", callingCode: "+260", timezone: "Africa/Lusaka", language: "en" },
        kyc: ["National Registration Card (NRC) or passport", "Representative's ID (companies)", "Certificate of incorporation or business registration (PACRA)", "TPIN certificate (ZRA)", "Proof of address", "Driving licence and vehicle documents (riders and drivers)"],
        policies: { termsUrl: "https://mabala-f2d65.web.app/legal/terms.html", privacyUrl: "https://mabala-f2d65.web.app/legal/privacy.html", refundPolicyUrl: "https://mabala-f2d65.web.app/legal/refunds.html" } } };
  },
  admin_fxRates: () => ({ rates: [] }),
  admin_consolidatedReport: () => ({ id: "demo", reportingCurrency: "ZMW", totalConvertedMinor: 412_000, eventsWithoutRate: 0, truncated: false,
    countries: [{ code: "ZM", currency: "ZMW", originalMinor: 412_000, convertedMinor: 412_000, events: 96, unconverted: 0, unconvertedMinor: 0, ratesUsed: ["identity"] }] }),
  admin_countryProfile_save: demoOnly, admin_country_seedLaunchSet: demoOnly, admin_country_setOperatingStatus: demoOnly, admin_countrySms_save: demoOnly, admin_countrySms_test: demoOnly,
  admin_countryPayments_save: demoOnly, admin_fxRate_add: demoOnly, admin_countryCommerce_save: demoOnly, admin_countryParcels_save: demoOnly, admin_countryExtras_save: demoOnly,
};
