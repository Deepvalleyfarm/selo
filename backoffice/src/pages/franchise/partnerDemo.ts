/** Demo-mode stand-ins for the Phase 5–6 franchise callables (functions/src/franchise/partners.ts, commissions.ts). Illustrative data only. */
const DAY = 86_400_000;
const now = Date.now();
const PROV = ["identity_and_parties", "territory_grant", "exclusivity", "term_and_renewal", "fees_and_payment", "commission", "brand_and_ip", "data_protection", "standards_and_kpis",
  "non_solicitation_24m", "termination_and_succession", "dispute_resolution", "governing_law"];
const err = (m: string) => { throw new Error(m); };
const sections = (draft: boolean) => PROV.map((k) => ({ heading: k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), provisions: [k],
  body: draft ? `[Counsel to draft: ${k.replace(/_/g, " ")}.]` : `Illustrative clause on ${k.replace(/_/g, " ")} for the demo. The real text is written by counsel.` }));
const st = {
  apps: [
    { id: "app_1", status: "UNDER_REVIEW", applicant: "Mwila Banda", business: "Kafue Valley Partners Ltd", territoryNames: ["Kafue"], createdAtMs: now - 3 * DAY,
      checks: { identity: "verified", business: "pending", suitability: "pending" }, reservation: { expiresMs: now + 11 * DAY } },
    { id: "app_2", status: "AGREEMENT_ACCEPTED", applicant: "Chanda Phiri", business: "Copperbelt Territory Partners Ltd", territoryNames: ["Copperbelt Province", "Ndola"], createdAtMs: now - 40 * DAY,
      checks: { identity: "verified", business: "verified", suitability: "verified" }, reservation: { expiresMs: now + 4 * DAY } },
  ] as any[],
  templates: [
    { id: "zm_v1", countryCode: "ZM", version: "ZM-1", title: "Territorial Franchise and Platform Operating Agreement", status: "pending_legal_review", sections: sections(false), legalReview: null, createdAtMs: now - 20 * DAY, problems: [] },
    { id: "zm_v2", countryCode: "ZM", version: "ZM-2", title: "Territorial Franchise and Platform Operating Agreement", status: "draft", sections: sections(true), legalReview: null, createdAtMs: now - 2 * DAY, problems: ["Some sections still need counsel's text."] },
  ] as any[],
  agreements: [{ id: "agr_1", kind: "original", partnerOrgId: "org_cbgp", legalEntity: "Copperbelt Territory Partners Ltd", territoryNames: ["Copperbelt Province", "Ndola"], templateVersion: "ZM-1", pilot: true,
    status: "ACCEPTED", issuedAtMs: now - 10 * DAY, acceptedAtMs: now - 8 * DAY, text: "TERRITORIAL FRANCHISE AND PLATFORM OPERATING AGREEMENT (ZM-1)\nPENDING LEGAL REVIEW — pilot\n\n(Illustrative demo text.)", contentHash: "9f2c".repeat(16) }] as any[],
  orgs: [{ id: "org_cbgp", name: "Copperbelt Territory Partners Ltd", legalName: "Copperbelt Territory Partners Ltd", status: "active", interim: false, support: { phone: "+260977000111", email: "help@cbtp.zm" },
    pendingSupport: { phone: "+260977000222", email: "support@cbtp.zm" } }] as any[],
  schedules: [] as any[],
  payouts: [{ id: "po_1", orgId: "org_cbgp", orgName: "Copperbelt Territory Partners Ltd", amountNgwee: 452_000, withholdingNgwee: 0, netNgwee: 452_000, wallet: "+260977000111", status: "REQUESTED", requestedAtMs: now - DAY }] as any[],
};
const RECOMMENDED = { countryCode: "ZM", effectiveToMs: null, status: "active", ratesPct: { marketplace: 20, restaurant: 20, delivery: 20, parcel: 20, courier: 20, advertising: 20 },
  deductibleCostPct: 0, parentOverridePct: 10, parentOverrideEnabled: true, holdDays: 14, minPayoutNgwee: 10_000, withholdingTaxPct: 0 };

export const partnerDemoFns: Record<string, (d: any) => unknown> = {
  admin_partnerApplications: () => ({ applications: st.apps }),
  admin_partnerApplication: (d) => {
    const a = st.apps.find((x) => x.id === d.applicationId) ?? err("Application not found.");
    return { application: { ...a, personal: { fullName: a.applicant, nationalId: "123456/10/1", msisdn: "+260977000111", email: "" },
      business: { legalName: a.business, registrationNumber: "120240001", tpin: "1001234567", address: "Plot 12, Independence Ave" },
      kyc: { idDocument: "kyc/demo/id.jpg", businessCertificate: "kyc/demo/pacra.jpg" }, operatingPlan: "Recruit 30 sellers and 15 riders in the first quarter; weekly onboarding days at the main markets; a two-person support desk.",
      staffing: { staffCount: 5, officeAddress: "Kafue town centre", supportCapacity: "Mon–Sat 08:00–17:00" },
      checks: Object.fromEntries(Object.entries(a.checks).map(([k, v]) => [k, { result: v, by: v === "pending" ? null : "compliance@selonachipa.zm", atMs: now - DAY }])),
      infoRequests: [], history: [{ status: "SUBMITTED", atMs: a.createdAtMs, by: "applicant", note: "Application submitted" }] },
      agreement: a.status === "AGREEMENT_ACCEPTED" ? { id: "agr_1", status: "ACCEPTED", pilot: true, templateVersion: "ZM-1" } : null };
  },
  admin_partnerApplication_check: (d) => { const a = st.apps.find((x) => x.id === d.applicationId)!; if (d.result === "failed" && (d.note ?? "").length < 5) err("Say why the check failed."); a.checks[d.check] = d.result; a.status = "UNDER_REVIEW"; return { ok: true }; },
  admin_partnerApplication_requestInfo: (d) => { st.apps.find((x) => x.id === d.applicationId)!.status = "INFO_REQUESTED"; return { ok: true }; },
  admin_partnerApplication_reject: (d) => { st.apps.find((x) => x.id === d.applicationId)!.status = "REJECTED"; return { ok: true }; },
  admin_partnerApplication_approve: (d) => {
    const a = st.apps.find((x) => x.id === d.applicationId)!;
    const missing = Object.entries(a.checks).filter(([, v]) => v !== "verified").map(([k]) => k);
    if (missing.length) err(`Verify ${missing.join(", ")} first.`);
    a.status = "APPROVED_IN_PRINCIPLE"; return { ok: true };
  },
  admin_partner_activate: (d) => { const a = st.apps.find((x) => x.id === d.applicationId)!; if (a.status !== "AGREEMENT_ACCEPTED") err("The partner must accept the agreement before activation."); a.status = "ACTIVATED"; return { ok: true }; },
  admin_partnerOrgs: () => ({ orgs: st.orgs }),
  admin_partnerOrg_create: (d) => { if ((d.name ?? "").length < 3 || !d.ownerMsisdn) err("Give the organisation's name and the owner's SeloNaChipa number."); st.orgs.push({ id: `org_${st.orgs.length + 1}`, name: d.name, legalName: d.legalName || d.name, status: "active", interim: true, support: null, pendingSupport: null }); return { ok: true }; },
  admin_partnerProfile_approve: (d) => { const o = st.orgs.find((x) => x.id === d.orgId)!; if (d.approve) o.support = o.pendingSupport; o.pendingSupport = null; return { ok: true }; },
  admin_partnerPayoutWallet_set: (d) => { if ((d.reason ?? "").length < 5) err("Give a reason (for example, verified with the owner by phone)."); return { ok: true }; },
  admin_agreementTemplates: () => ({ templates: st.templates, provisions: PROV.map((key) => ({ key, title: key })) }),
  admin_agreementTemplate_create: (d) => { const n = st.templates.length + 1; const copy = st.templates.find((x) => x.id === d.copyOf);
    const cc = d.countryCode || "ZM"; st.templates.unshift({ id: `${cc.toLowerCase()}_v${n}`, countryCode: cc, version: `${cc}-${n}`, source: copy ? "copy" : d.from ?? (d.standard ? "standard_draft" : "outline"), title: copy?.title ?? "Territorial Franchise and Platform Operating Agreement", status: "draft", sections: copy?.sections ?? sections(true), legalReview: null, createdAtMs: Date.now(), problems: copy ? [] : ["Some sections still need counsel's text."] }); return { ok: true }; },
  admin_agreementCountry: (d) => { const cc = d.countryCode || "ZM", zm = cc === "ZM", name = zm ? "Zambia" : cc === "MW" ? "Malawi" : cc;
    const F: [string, string, string][] = [["countryFormal", "Formal country name", "Republic of Zambia"], ["law.data", "Data protection law", "the Data Protection Act No. 3 of 2021"],
      ["regulator.data", "Data protection regulator", "Data Protection Commissioner"], ["law.arbitration", "Arbitration law", "the Arbitration Act No. 19 of 2000"], ["arbitration.seat", "Seat of arbitration (city)", "Lusaka"], ["tax.idName", "Taxpayer number name", "TPIN"]];
    const saved = (st as any).law?.[cc] ?? {};
    const fields = F.map(([key, label, def]) => ({ key, label, hint: "", entered: saved[key] ?? "", default: zm ? def : "", renders: saved[key] || (zm ? def : key === "countryFormal" ? name : `[Counsel to confirm: ${label.toLowerCase()} for ${name}]`) }));
    return { countryCode: cc, name, currency: zm ? "ZMW" : "MWK", currencyName: zm ? "Zambian Kwacha" : "Malawian Kwacha", fields, open: zm ? [] : fields.filter((f) => f.key !== "countryFormal" && !f.entered).map((f) => f.key) }; },
  admin_agreementCountry_save: (d) => { ((st as any).law ??= {})[d.countryCode] = Object.fromEntries(Object.entries(d.values ?? {}).filter(([, v]) => v)); return { ok: true, open: [] }; },
  admin_agreementTemplate_save: (d) => { const x = st.templates.find((t) => t.id === d.id)!; x.sections = d.sections; x.title = d.title;
    x.problems = d.sections.some((s: any) => s.body.includes("[Counsel to draft") || s.body.trim().length < 20) ? ["Some sections still need counsel's text."] : []; return { ok: true, problems: x.problems }; },
  admin_agreementTemplate_submit: (d) => { const x = st.templates.find((t) => t.id === d.id)!; if (x.problems.length) err(x.problems.join(" ")); x.status = "pending_legal_review"; return { ok: true }; },
  admin_agreementTemplate_approve: (d) => { if ((d.counselName ?? "").length < 3 || !/^\d{4}-\d{2}-\d{2}$/.test(d.reviewedOn ?? "")) err("Record the reviewing counsel and the review date.");
    const x = st.templates.find((t) => t.id === d.id)!; x.status = "approved"; x.legalReview = { counsel: d.counselName, firm: d.counselFirm, reviewedOn: d.reviewedOn }; return { ok: true }; },
  admin_agreementTemplate_retire: (d) => { st.templates.find((t) => t.id === d.id)!.status = "retired"; return { ok: true }; },
  admin_agreements: () => ({ agreements: st.agreements.map(({ text, ...x }) => x) }),
  admin_agreement: (d) => { const a = st.agreements.find((x) => x.id === d.agreementId) ?? err("Agreement not found.");
    return { agreement: a, hashMatches: true, evidence: a.acceptedAtMs ? { typedName: "Chanda Phiri", acceptedAtMs: a.acceptedAtMs, msisdn: "+260977000111", ip: "41.72.0.10", method: "typed name + confirmation, signed in with number and PIN", contentHash: a.contentHash, identityRef: "chk_identity_demo" } : null }; },
  admin_agreement_issue: () => ({ ok: true, id: "agr_demo", pilot: false }),
  admin_agreement_issueVariation: () => ({ ok: true, id: "agr_var_demo" }),
  admin_commissionSchedules: () => ({ schedules: st.schedules, current: st.schedules.find((s) => s.status === "active" && !s.effectiveToMs)?.id ?? null, recommended: RECOMMENDED }),
  admin_commissionSchedule_save: (d) => { for (const s of st.schedules) if (!s.effectiveToMs) s.effectiveToMs = Date.now();
    st.schedules.unshift({ ...(d.useRecommended ? RECOMMENDED : { ...RECOMMENDED, ...d }), id: `ZM_c${st.schedules.length + 1}`, effectiveFromMs: Date.now(), effectiveToMs: null, status: "active" }); return { ok: true }; },
  admin_commissionOverview: () => ({ totals: { accruedNgwee: 1_284_000, pendingNgwee: 318_000, heldNgwee: 12_000, withdrawableNgwee: 452_000, requestedNgwee: 452_000, paidNgwee: 480_000, reversedNgwee: 22_000 },
    partners: [{ orgId: "org_cbgp", name: "Copperbelt Territory Partners Ltd", accruedNgwee: 1_284_000, pendingNgwee: 318_000, heldNgwee: 12_000, withdrawableNgwee: 0, requestedNgwee: 452_000, paidNgwee: 480_000, reversedNgwee: 22_000 }], openPayouts: 1 }),
  admin_partnerEarnings: () => ({ earnings: {}, lines: [
    { id: "l1", kind: "territory", stream: "delivery", sourceKind: "order", sourceId: "ORD-1042", ratePct: 20, qualifyingNgwee: 2_400, amountNgwee: 480, status: "pending", createdAtMs: now - 2 * DAY },
    { id: "l2", kind: "parent_override", stream: "marketplace", sourceKind: "order", sourceId: "ORD-1040", ratePct: 10, qualifyingNgwee: 1_500, amountNgwee: 150, status: "approved", createdAtMs: now - 20 * DAY }] }),
  admin_payouts: () => ({ payouts: st.payouts, largePayoutNgwee: 5_000_000 }),
  admin_payout_decide: (d) => { const p = st.payouts.find((x) => x.id === d.id)!; if (!d.approve && (d.reason ?? "").length < 5) err("Give a reason for rejecting."); p.status = d.approve ? "PROCESSING" : "REJECTED"; return { status: p.status }; },
  admin_commissionReconcile: () => ({ partners: 1, lines: 214, payouts: 3, mismatches: [], ok: true }),
  admin_franchiseSettings_save: () => ({ ok: true }),
};
