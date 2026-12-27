import { describe, expect, it } from "vitest";
import { brandedEmail, cleanApplication, receivedEmail, rejectEmail, sniffFile, successEmail, webRef } from "../src/site/partnerSite";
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
  it("the success email lists the fees and how to pay; the rejection gives the reason", () => {
    const s = successEmail({ ref: "SNP-2026-ABCDEF", fullName: "Inonge Imasiku", phone: "+260978070734", currency: "ZMW",
      lines: [["Application fee (one-time)", "ZMW 1,000.00"], ["Territory subscription · 12 months", "ZMW 24,000.00"], ["Total to pay", "ZMW 25,000.00"]] });
    expect(s.text).toMatch(/approved/);
    expect(s.text).toContain("Total to pay: ZMW 25,000.00");
    expect(s.text).toContain("https://selonachipa.com/business");
    expect(s.text).toContain("+260978070734");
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
