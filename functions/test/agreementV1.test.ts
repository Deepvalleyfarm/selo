import { describe, expect, it } from "vitest";
import { AGREEMENT_V1_SECTIONS, AGREEMENT_V1_TITLE } from "../src/franchise/agreementV1";
import { agreementVars, fillTokens, openAgreementFields, ZM_AGREEMENT_LAW } from "../src/franchise/agreementCountry";
import { renderAgreement, REQUIRED_PROVISIONS, templateProblems } from "../src/franchise/partnerModel";
import { agreementParagraphs } from "../src/franchise/agreementDocx";

const render = (cc: string, country: any) => renderAgreement({ title: AGREEMENT_V1_TITLE, version: `${cc}-1`, legalEntity: "Acme Ltd", territories: ["Kabulonga"],
  sections: AGREEMENT_V1_SECTIONS, subscription: "SUBSCRIPTION LINES", commission: "COMMISSION LINES", pilot: false, vars: agreementVars(cc, country) });

describe("Territorial Franchise Agreement v1 (ZM-1 draft) as a template", () => {
  it("covers every required provision and numbers clauses 1–28 in the draft's order", () => {
    expect(templateProblems(AGREEMENT_V1_SECTIONS)).toEqual([]);
    const numbered = AGREEMENT_V1_SECTIONS.filter((s) => s.numbered !== false);
    expect(numbered).toHaveLength(28);
    REQUIRED_PROVISIONS.forEach((p, i) => expect(numbered[i]).toMatchObject({ heading: p.title, provisions: [p.key] }));
    const text = render("ZM", { name: "Zambia", currency: "ZMW" });
    expect(text).toMatch(/\n1\. The partner recruits and onboards users on behalf of SeloNaChipa\n1\.1 The Company appoints/);
    expect(text).toMatch(/\n28\. Notices, electronic acceptance, variation and general terms\n/);
    expect(text).toMatch(/\nParties\nSeloNaChipa \(also SeloExpress\)/);
  });

  it("Zambia renders with the draft's own wording and the live schedules in place", () => {
    const text = render("ZM", { name: "Zambia", currency: "ZMW" });
    expect(text).not.toMatch(/\{\{|Counsel to confirm/);
    // (The invoice reference only appeared in the Schedule A rows now filled from the live invoice.)
    for (const [k, v] of Object.entries(ZM_AGREEMENT_LAW)) if (k !== "tax.invoiceRef") expect(text).toContain(v);
    expect(text).toContain("Payment is in Zambian Kwacha");
    expect(text).toContain("The seat is Lusaka");
    expect(text).toContain("Country of operation: Zambia");
    expect(text).toMatch(/Schedule A — Annual subscription\n[^\n]+\nSUBSCRIPTION LINES/);
    expect(text).toMatch(/Schedule B — Commission\n[^\n]+\nCOMMISSION LINES/);
    expect(text.match(/SUBSCRIPTION LINES/g)).toHaveLength(1); // not appended again at the end
  });

  it("another country adjusts: its name and currency, its entered laws, and counsel placeholders instead of invented ones", () => {
    const bare = render("MW", { name: "Malawi", currency: "MWK" });
    expect(bare).toContain("Payment is in Malawian Kwacha");
    expect(bare).toContain("governed by the laws of the Malawi");
    expect(bare).toContain("[Counsel to confirm: data protection law for Malawi]");
    expect(bare).toContain("[Counsel to confirm: seat of arbitration (city) for Malawi]");
    // Zambian statutes, regulators and places appear only in the Company's own registration details.
    const rest = bare.replace(/\(1\) DEEP VALLEY FARMS LIMITED[^\n]*/, "");
    expect(rest).not.toMatch(/Zambia|ZRA|Kwacha \(ZMW|ZMW|NAPSA|Lusaka|Act No\./);
    const filled = render("MW", { name: "Malawi", currency: "MWK", agreementLaw: { countryFormal: "Republic of Malawi", "law.data": "the Data Protection Act, 2024", "arbitration.seat": "Lilongwe" } });
    expect(filled).toContain("governed by the laws of the Republic of Malawi");
    expect(filled).toContain("the Data Protection Act, 2024");
    expect(filled).toContain("The seat is Lilongwe");
    expect(openAgreementFields("MW", { agreementLaw: { "law.data": "x" } }).map((f) => f.key)).not.toContain("law.data");
    expect(openAgreementFields("ZM", null)).toEqual([]);
  });

  it("unknown tokens are shown for counsel, and the Word copy has headings for the unnumbered parts", () => {
    expect(fillTokens("x {{nope}} y", {})).toBe("x [Counsel to confirm: nope] y");
    const xml = agreementParagraphs(render("ZM", null)).join("");
    for (const h of ["Parties", "Background", "Execution", "Part A — Definitions and interpretation", "Schedule G — Principal’s guarantee and restraint undertaking"])
      expect(xml).toContain(`<w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${h}</w:t>`);
    expect(xml).toContain(`<w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">A1. Definitions</w:t>`);
    expect(xml).not.toContain(`<w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">Version`);
  });
});
