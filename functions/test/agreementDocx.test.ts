import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { agreementDocx, agreementParagraphs, crc32, docxName } from "../src/franchise/agreementDocx";
import { renderAgreement, REQUIRED_PROVISIONS, templateProblems } from "../src/franchise/partnerModel";
import { STANDARD_AGREEMENT_SECTIONS, STANDARD_AGREEMENT_TITLE } from "../src/franchise/standardAgreement";
import { emailRequest } from "../src/rails/email";

/** Read a zip produced by our writer back into { name → text } (deflate entries only). */
function unzip(b: Buffer) {
  const out: Record<string, string> = {};
  let p = 0;
  while (b.readUInt32LE(p) === 0x04034b50) {
    const size = b.readUInt32LE(p + 18), raw = b.readUInt32LE(p + 22), n = b.readUInt16LE(p + 26), x = b.readUInt16LE(p + 28), crc = b.readUInt32LE(p + 14);
    const name = b.subarray(p + 30, p + 30 + n).toString("utf8");
    const data = inflateRawSync(b.subarray(p + 30 + n + x, p + 30 + n + x + size));
    expect(data.length).toBe(raw);
    expect(crc32(data)).toBe(crc);
    out[name] = data.toString("utf8");
    p += 30 + n + x + size;
  }
  expect(b.readUInt32LE(b.length - 22)).toBe(0x06054b50);
  return out;
}

const text = renderAgreement({ title: STANDARD_AGREEMENT_TITLE, version: "ZM-3", legalEntity: "Kabwe Growth Ltd", territories: ["Kabwe"], sections: STANDARD_AGREEMENT_SECTIONS,
  subscription: "Kabwe: K30,000.00", commission: "marketplace: 20% of qualifying platform revenue", pilot: true, refundPromise: "Refund promise." });

describe("standard agreement draft", () => {
  it("covers every required provision with complete text, so it can be sent for legal review", () => {
    expect(templateProblems(STANDARD_AGREEMENT_SECTIONS)).toEqual([]);
    const covered = new Set(STANDARD_AGREEMENT_SECTIONS.flatMap((s) => s.provisions));
    for (const p of REQUIRED_PROVISIONS) expect(covered.has(p.key)).toBe(true);
  });
  it("numbers clauses to match their section", () => {
    STANDARD_AGREEMENT_SECTIONS.forEach((s, i) => {
      for (const m of s.body.matchAll(/^(\d+)\.\d+ /gm)) expect(Number(m[1])).toBe(i + 1);
    });
  });
});

describe("agreement Word file", () => {
  it("is a valid .docx package with the agreement text, styles and footer", () => {
    const files = unzip(agreementDocx(text, { footer: "ZM-3 · ISSUED · fingerprint abc" }));
    expect(Object.keys(files).sort()).toEqual(["[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "word/_rels/document.xml.rels", "word/document.xml", "word/footer1.xml", "word/styles.xml"]);
    const doc = files["word/document.xml"];
    expect(doc).toContain("Kabwe Growth Ltd");
    expect(doc).toContain("Succession and platform takeover");
    expect(doc).toContain('<w:footerReference w:type="default" r:id="rIdFooter"/>');
    expect(files["word/footer1.xml"]).toContain("fingerprint abc");
    expect(files["docProps/core.xml"]).toContain("<dc:title>Territorial Franchise and Platform Operating Agreement</dc:title>");
  });
  it("maps headings, clauses, lists and the pilot warning", () => {
    const ps = agreementParagraphs(text);
    expect(ps[0]).toContain('<w:pStyle w:val="Title"/>');
    expect(ps.find((p) => p.includes("2. Nature of the arrangement"))).toContain('w:val="Heading1"');
    expect(ps.find((p) => p.includes("Schedule A — Annual subscription"))).toContain('w:val="Heading1"');
    expect(ps.find((p) => p.includes("PENDING LEGAL REVIEW"))).toContain('<w:color w:val="B42318"/>');
    expect(ps.find((p) => p.includes(">2.1  <"))).toContain("<w:b/>");
    expect(ps.find((p) => p.includes("(a) serve, market to"))).toContain('<w:ind w:left="567"');
  });
  it("escapes XML and drops forbidden control characters", () => {
    const ps = agreementParagraphs("T\nA & B <c> \u0001ok");
    expect(ps[1]).toContain("A &amp; B &lt;c&gt; ok");
  });
  it("leaves no footer part when none is asked for", () => {
    const files = unzip(agreementDocx("Title\nBody"));
    expect(files["word/footer1.xml"]).toBeUndefined();
    expect(files["word/document.xml"]).not.toContain("footerReference");
  });
  it("makes safe file names", () => expect(docxName("Territorial Franchise / Kabwe Growth Ltd — ZM-3")).toBe("Territorial-Franchise-Kabwe-Growth-Ltd-ZM-3.docx"));
});

describe("email attachments", () => {
  const p: any = { id: "rp_email_x", kind: "email", type: "generic_rest", name: "Mail", status: "active", secrets: { apiKey: "k" },
    config: { baseUrl: "https://mail.example", from: "no-reply@selo.test", auth: { type: "bearer" }, ops: { send: { method: "POST", path: "/emails" } } } };
  const att = [{ filename: "a.docx", contentType: "application/x", base64: "QUJD" }];
  it("the default body carries the files", () => {
    const r = emailRequest(p, { to: [], subject: "S", text: "T", attachments: att }, ["a@x.co"]);
    expect(r.attached).toBe(true);
    expect(r.body.attachments).toEqual([{ filename: "a.docx", content: "QUJD", type: "application/x" }]);
  });
  it("a custom body places them where {{attachments}} is", () => {
    const q = { ...p, config: { ...p.config, ops: { send: { path: "/m", body: { to: "{{toList}}", files: "{{attachments}}" } } } } };
    const r = emailRequest(q, { to: [], subject: "S", text: "T", attachments: att }, ["a@x.co"]);
    expect(r.body).toEqual({ to: ["a@x.co"], files: [{ filename: "a.docx", content: "QUJD", type: "application/x" }] });
  });
  it("reports when a custom body has no place for files", () => {
    const q = { ...p, config: { ...p.config, ops: { send: { path: "/m", body: { to: "{{toList}}" } } } } };
    expect(emailRequest(q, { to: [], subject: "S", text: "T", attachments: att }, ["a@x.co"]).attached).toBe(false);
  });
  it("no attachments: the default body is unchanged", () => {
    const r = emailRequest(p, { to: [], subject: "S", text: "T" }, ["a@x.co"]);
    expect(r.body.attachments).toBeUndefined();
    expect(r.attached).toBe(false);
  });
});
