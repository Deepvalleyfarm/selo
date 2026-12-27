import { describe, expect, it } from "vitest";
import { approvalEmail, brandedEmail, cleanApplication, receivedEmail, rejectEmail, sniffFile, webRef, welcomeEmail } from "../src/site/partnerSite";
import { slugFor } from "../src/site/partnerSlug";

const opts = { moduleIds: ["restaurants", "logistics", "automotive"], countries: { ZM: ["Lusaka", "Ndola", "Kitwe"], MW: ["Lilongwe"] } };
const ok = { fullName: "Inonge Imasiku", businessName: "Copperbelt Ventures Ltd", email: "Inonge@Example.com", phone: "0978070734", modules: ["logistics", "nope"], countryCode: "zm", cities: ["Lusaka", "Ndola"] };

describe("partner website form", () => {
  it("cleans a good application", () => {
    const r = cleanApplication(ok, opts);
    expect(r.problems).toEqual([]);
    expect(r.value).toMatchObject({ fullName: "Inonge Imasiku", email: "inonge@example.com", msisdn: "+260978070734", modules: ["logistics"], countryCode: "ZM", cities: ["Lusaka", "Ndola"] });
    expect(cleanApplication({ ...ok, phone: "+265 991 234 567", countryCode: "MW", cities: ["Lilongwe"] }, opts).value?.msisdn).toBe("+265991234567");
  });
  it("lists everything to fix", () => {
    const r = cleanApplication({ fullName: "Inonge", email: "x", phone: "12", modules: [], countryCode: "ZM", cities: ["Paris"] }, opts);
    expect(r.problems).toEqual(expect.arrayContaining([expect.stringMatching(/full names/), expect.stringMatching(/email/), expect.stringMatching(/contact number/),
      expect.stringMatching(/business module/), expect.stringMatching(/cities from the list/)]));
    expect(cleanApplication({ ...ok, countryCode: "FR" }, opts).problems).toContain("Choose a country.");
  });
  it("accepts only JPG, PNG and PDF by their contents", () => {
    expect(sniffFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]))?.ext).toBe("jpg");
    expect(sniffFile(Buffer.from("%PDF-1.7 ..."))?.ext).toBe("pdf");
    expect(sniffFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))?.ext).toBe("png");
    expect(sniffFile(Buffer.from("<html>"))).toBeNull();
  });
});

describe("Partnership Team emails", () => {
  it("are branded and signed by the Partnership Team with contact details", () => {
    const m = receivedEmail({ ref: webRef("abcdef123", Date.UTC(2026, 11, 27)), fullName: "Inonge Imasiku", businessName: "Copperbelt Ventures", countryName: "Zambia", cities: ["Lusaka"], modules: ["Logistics"] });
    expect(m.text).toMatch(/^We've received your application\n\nDear Inonge,/);
    expect(m.text).toContain("SNP-2026-ABCDEF");
    for (const t of [m.text, m.html]) { expect(t).toContain("SeloNaChipa Partnership Team"); expect(t).toContain("admin@selonachipa.com"); expect(t).toContain("+260 978 070 734"); expect(t).toContain("www.selonachipa.com"); }
    expect(m.html).toContain("#CC0023");
  });
  it("the approval email lists what was approved, the fees and the payment link; the welcome email the login; the rejection the reason", () => {
    const s = approvalEmail({ ref: "SNP-2026-ABCDEF", fullName: "Inonge Imasiku", modules: ["Logistics"], territories: ["Lusaka"], notApproved: ["Automotive"],
      lines: [["Application fee (one-time)", "ZMW 1,000.00"], ["Territory subscription · 12 months", "ZMW 24,000.00"], ["Total to pay", "ZMW 25,000.00"]], payUrl: "https://selonachipa.com/?pay=SNP&t=x", expiresOn: "26 January 2027" });
    expect(s.text).toContain("Total to pay: ZMW 25,000.00");
    expect(s.text).toContain("Not approved at this time: Automotive.");
    expect(s.text).toContain("https://selonachipa.com/?pay=SNP&t=x");
    const w = welcomeEmail({ ref: "SNP-1", fullName: "Inonge Imasiku", amount: "ZMW 25,000.00", paymentRef: "SELO-WAP-1", paidOn: "1 January 2027", msisdn: "+260978070734", tempPin: "48263",
      expiresOn: "15 January 2027", dashboard: "https://selonachipa.com/business", address: null, agreementWaiting: true });
    expect(w.text).toContain("Temporary PIN: 48263"); expect(w.text).toMatch(/choose your own 5-digit PIN/); expect(w.text).toMatch(/accept your partner agreement/);
    expect(welcomeEmail({ ref: "SNP-1", fullName: "A B", amount: "x", paymentRef: "y", paidOn: "z", msisdn: "+260", tempPin: null, expiresOn: null, dashboard: "d", address: null, agreementWaiting: false }).text)
      .toContain("PIN: Your existing SeloNaChipa PIN");
    expect(rejectEmail({ ref: "SNP-1", fullName: "Inonge Imasiku", reason: "Lusaka is already taken." }).text).toContain("Reason: Lusaka is already taken.");
  });
  it("escapes what applicants typed", () => {
    expect(brandedEmail({ preheader: "x", title: "t", greeting: "Dear <script>", paragraphs: [] }).html).not.toContain("<script>");
  });
});

describe("greetings", () => {
  it("use the title and surname when a title is given", async () => {
    const { greetName } = await import("../src/site/partnerSite");
    expect(greetName("Dr Eunifridah Simuyaba")).toBe("Dr Simuyaba");
    expect(greetName("Mrs. Mwila Banda")).toBe("Mrs Banda");
    expect(greetName("Inonge Imasiku")).toBe("Inonge");
  });
});

describe("partner web addresses", () => {
  it("are made from the business name", () => {
    expect(slugFor("Copperbelt Ventures Ltd")).toBe("copperbelt-ventures");
    expect(slugFor("Mwale & Sons Company Limited")).toBe("mwale-sons");
    expect(slugFor("!!!")).toBe("partner");
  });
});

describe("simplified onboarding rules", () => {
  it("documents, approvals and temporary PINs", async () => {
    const { documentsToVerify, unverifiedDocuments, approvalProblems, tempPin } = await import("../src/site/partnerFlow");
    const { moduleProblems } = await import("../src/franchise/modules");
    expect(documentsToVerify({ idDocument: "a" })).toEqual(["idDocument"]);
    expect(unverifiedDocuments({ idDocument: "a", businessCertificate: "b" }, { idDocument: { result: "verified" } })).toEqual(["businessCertificate"]);
    expect(approvalProblems(["logistics", "restaurants"], ["logistics"], ["t1"], moduleProblems)).toEqual([]);
    expect(approvalProblems(["logistics"], ["automotive"], [], moduleProblems).join(" ")).toMatch(/applied for.*territory/);
    expect(approvalProblems(["restaurant_ops", "restaurants"], ["restaurant_ops"], ["t1"], moduleProblems).join(" ")).toMatch(/needs the Restaurants module/);
    const seq = [11111, 482];
    expect(tempPin(() => seq.shift()!)).toBe("00482");
  });
});
