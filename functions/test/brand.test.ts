import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { wordmarkPdf, wordmarkSvg } from "../src/brand";
import { receiptHtml } from "../src/payments/receipts";
import { brandedEmail } from "../src/site/partnerSite";

const read = (p: string) => readFileSync(join(__dirname, "../..", p), "utf8");
const path = (s: string) => s.match(/ d="([^"]+)"/)![1];

it("the app, website and server pages draw the same logo", () => {
  const d = path(wordmarkSvg("red"));
  for (const f of ["backoffice/public/brand/selonachipa-red.svg", "backoffice/public/brand/selonachipa-white.svg", "backoffice/src/lib/Wordmark.tsx"]) expect(path(read(f)), f).toBe(d);
  const kt = [...read("android/app/src/main/java/selo/Nachipa01/ui/components/Wordmark.kt").matchAll(/^\s+"(M[^"]+)"/gm)].map((m) => m[1]).join(" ");
  expect(kt).toBe(d);
});

it("is red on white pages and white on red ones", () => {
  expect(wordmarkSvg("red")).toContain('fill="#CC0023"'); expect(wordmarkSvg("white")).toContain('fill="#fff"');
  expect(receiptHtml({ number: "R1", lines: [], totalNgwee: 0, currency: "ZMW" })).toContain('fill="#CC0023"');
  const mail = JSON.stringify(brandedEmail({ preheader: "", title: "", greeting: "", paragraphs: [] }));
  expect(mail).toContain("background:#CC0023;padding:22px 28px"); expect(mail).not.toContain("#FF4D67");
});

it("draws in a PDF without invalid numbers, inside the width asked for", () => {
  const ops = wordmarkPdf(50, 100, 200);
  expect(ops).not.toMatch(/NaN|undefined/);
  const xs = [...ops.matchAll(/([\d.]+) [\d.]+ (?:m|l|c)\b/g)].map((m) => Number(m[1]));
  expect(Math.min(...xs)).toBeGreaterThanOrEqual(49.9); expect(Math.max(...xs)).toBeLessThanOrEqual(250.1);
});
