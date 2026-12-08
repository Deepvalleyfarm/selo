/** Integration rails: templates, paths, statuses, signatures (pure). */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { formatMsisdn, getPath, mapStatus, readWebhook, renderBody, urlProblem, verifySignature } from "../src/rails/rails-core";

describe("rails core", () => {
  it("renders request templates, keeping numbers as numbers", () => {
    const b = renderBody('{"ref":"{{reference}}","amount":"{{amount}}","wallet":"{{var.walletId}}","note":"Order {{reference}}","to":{"msisdn":"{{msisdn}}"}}',
      { reference: "SELO-COL-1", amount: 25.5, "var.walletId": "W-9", msisdn: "260977001001" });
    expect(b).toEqual({ ref: "SELO-COL-1", amount: 25.5, wallet: "W-9", note: "Order SELO-COL-1", to: { msisdn: "260977001001" } });
  });
  it("reads JSON paths", () => {
    expect(getPath({ data: { tx: [{ status: "OK" }] } }, "data.tx[0].status")).toBe("OK");
    expect(getPath({ a: 1 }, "$.a")).toBe(1);
    expect(getPath({ a: 1 }, "b.c")).toBeUndefined();
  });
  it("formats numbers per provider", () => {
    expect(formatMsisdn("+260977001001", "0")).toBe("0977001001");
    expect(formatMsisdn("0977001001", "260")).toBe("260977001001");
    // Another country's calling code (Phase 8); Zambia stays the default.
    expect(formatMsisdn("+265991234567", "0", "265")).toBe("0991234567");
    expect(formatMsisdn("+265991234567", "+260", "265")).toBe("+265991234567");
    expect(formatMsisdn("+265991234567", undefined, "265")).toBe("265991234567");
    expect(formatMsisdn("260977001001", "+260")).toBe("+260977001001");
  });
  it("maps provider statuses; unknown is never treated as paid", () => {
    expect(mapStatus("COMPLETED", undefined)).toBe("Successful");
    expect(mapStatus("00", { success: ["00"], failed: ["05"] })).toBe("Successful");
    expect(mapStatus("05", { success: ["00"], failed: ["05"] })).toBe("Failed");
    expect(mapStatus("PROCESSING", undefined)).toBe("Pending");
  });
  it("verifies HMAC and standard webhook signatures", () => {
    const body = '{"ref":"SELO-COL-1","status":"SUCCESS"}';
    const hex = createHmac("sha256", "s3cret").update(body).digest("hex");
    expect(verifySignature("hmac_sha256_hex", "s3cret", body, { "x-signature": hex }, "x-signature")).toBe(true);
    expect(verifySignature("hmac_sha256_hex", "s3cret", body, { "x-signature": "bad" }, "x-signature")).toBe(false);
    const ts = String(Math.floor(Date.now() / 1000)), sig = createHmac("sha256", "s3cret").update(`m1.${ts}.${body}`).digest("base64");
    expect(verifySignature("standard", "s3cret", body, { "webhook-id": "m1", "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` })).toBe(true);
    expect(verifySignature("none", null, body, {})).toBe(true);
  });
  it("reads a webhook with the provider's paths", () => {
    const e = readWebhook({ payment: { ref: "SELO-COL-1", state: "SUCCESS", id: "J-77", amt: 25.5 } },
      { referencePath: "payment.ref", statusPath: "payment.state", identifierPath: "payment.id", amountPath: "payment.amt" });
    expect(e).toMatchObject({ referenceId: "SELO-COL-1", status: "Successful", identifier: "J-77", amount: 25.5 });
  });
  it("refuses non-https and internal URLs", () => {
    expect(urlProblem("http://api.jabu.co")).toMatch(/https/);
    expect(urlProblem("https://10.0.0.5/api")).toMatch(/Internal/);
    expect(urlProblem("https://api.jabu.co/v1")).toBeNull();
  });
});
