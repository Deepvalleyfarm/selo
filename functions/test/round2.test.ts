/**
 * Outside-Zambia round 2: per-currency money text, local time zones for schedules and billing, tariff caps per
 * currency, claim photos and the email rail's pure helpers.
 */
import { describe, expect, it } from "vitest";
import { moneyText } from "../src/money";
import { billingPeriod } from "../src/logistics/model";
import { claimPhotoProblem, claimProblem, nextOccurrence, CLAIM_PHOTO_MAX } from "../src/logistics/phase7-rules";
import { proposedSet, validateSet } from "../src/tariffs";
import { cleanRecipients, emailRequest, maskEmail, textToHtml } from "../src/rails/email";
import { localDate, localTime } from "../src/pickupSms";

describe("moneyText", () => {
  it("kwacha", () => expect(moneyText(1250)).toBe("K12.50"));
  it("US dollars (Zimbabwe)", () => expect(moneyText(1250, "USD")).toBe("USD 12.50"));
  it("zero-decimal currency (Uganda)", () => expect(moneyText(5000, "UGX")).toBe("UGX 5,000"));
});

describe("local time zones", () => {
  const H = 3_600_000;
  it("daily collection at 09:00 Nairobi (UTC+3) is 06:00 UTC", () => {
    const after = Date.UTC(2026, 0, 5, 0, 0); // 03:00 in Nairobi
    expect(nextOccurrence({ type: "daily", time: "09:00" }, after, 3 * H)).toBe(Date.UTC(2026, 0, 5, 6, 0));
  });
  it("default stays Lusaka (UTC+2)", () => {
    expect(nextOccurrence({ type: "daily", time: "09:00" }, Date.UTC(2026, 0, 5, 0, 0))).toBe(Date.UTC(2026, 0, 5, 7, 0));
  });
  it("billing month follows the local date", () => {
    const at = Date.UTC(2026, 0, 31, 22, 30); // 31 Jan in UTC, already 1 Feb at UTC+3
    expect(billingPeriod(at, "monthly", 0).key).toBe("M2026-01");
    expect(billingPeriod(at, "monthly", 3 * H).key).toBe("M2026-02");
  });
  it("pickup SMS time in the recipient's zone", () => {
    const at = Date.UTC(2026, 0, 5, 12, 0);
    expect(localTime(at, "Africa/Nairobi")).toBe("15:00");
    expect(localTime(at)).toBe("14:00");
    expect(localTime(at, "Not/AZone")).toBe("14:00");
    expect(localDate(at, "Africa/Harare")).toBe("05/01/2026");
  });
});

describe("tariff per-km sanity cap is kwacha only", () => {
  const set = () => { const s = proposedSet(); s.categories[0].perKm = 300; return s; };
  it("flags K300/km", () => expect(validateSet(set()).join(" ")).toMatch(/looks wrong/));
  it("accepts 300/km in another currency", () => expect(validateSet(set(), "MWK").join(" ")).not.toMatch(/looks wrong/));
});

describe("claims", () => {
  const p = { status: "DELIVERED", orgId: "o1", deliveredAtMs: 1_000, fees: { totalNgwee: 2_000, sendingNgwee: 500 }, insured: false };
  it("cap message in the shipment's currency", () => expect(claimProblem(p, "o1", "damaged", 99_999, 2_000, "USD")).toMatch(/USD 20\.00/));
  it("photos only while open, up to the limit, images only, under 4 MB", () => {
    expect(claimPhotoProblem("submitted", 0, "image/jpeg", 1000)).toBeNull();
    expect(claimPhotoProblem("under_review", CLAIM_PHOTO_MAX - 1, "image/png", 1000)).toBeNull();
    expect(claimPhotoProblem("approved", 0, "image/jpeg", 1000)).toMatch(/reviewed/);
    expect(claimPhotoProblem("submitted", CLAIM_PHOTO_MAX, "image/jpeg", 1000)).toMatch(/up to/);
    expect(claimPhotoProblem("submitted", 0, "application/pdf", 1000)).toMatch(/JPEG/);
    expect(claimPhotoProblem("submitted", 0, "image/jpeg", 0)).toMatch(/empty/);
    expect(claimPhotoProblem("submitted", 0, "image/jpeg", 5 * 1024 * 1024)).toMatch(/4 MB/);
  });
});

describe("email rail", () => {
  it("cleans, de-duplicates and lower-cases recipients", () =>
    expect(cleanRecipients(["A@Example.com", "a@example.com", "bad", "", null as any, "b@x.co"])).toEqual(["a@example.com", "b@x.co"]));
  it("masks addresses for logs", () => expect(maskEmail("jane@example.com")).toBe("j•••@example.com"));
  it("escapes HTML", () => expect(textToHtml("<b>Hi</b>\n\nTwo")).toBe('<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#1b1b1b"><p>&lt;b&gt;Hi&lt;/b&gt;</p><p>Two</p></div>'));
  it("builds the provider request from data, recipients as a list", () => {
    const p: any = { id: "rp_email_x", kind: "email", type: "generic_rest", name: "Mail", status: "active", secrets: { apiKey: "k-123" },
      config: { baseUrl: "https://mail.example/", from: "no-reply@selo.test", fromName: "Selo", auth: { type: "bearer" },
        ops: { send: { method: "POST", path: "/emails", body: { from: "{{fromName}} <{{from}}>", to: "{{toList}}", subject: "{{subject}}", text: "{{text}}" } } } } };
    const r = emailRequest(p, { to: [], subject: "Invoice", text: "Hello" }, ["a@x.co", "b@x.co"]);
    expect(r.url).toBe("https://mail.example/emails");
    expect(r.headers.authorization).toBe("Bearer k-123");
    expect(r.body).toEqual({ from: "Selo <no-reply@selo.test>", to: ["a@x.co", "b@x.co"], subject: "Invoice", text: "Hello" });
  });
});
