/** Gemini model retirement handling. */
import { describe, expect, it } from "vitest";
import { isRetired, isTransient, suggestedModel } from "../src/gemini";

const retired = '{"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.8-flash for the latest features and improvements.","status":"NOT_FOUND"}}';
describe("gemini", () => {
  it("recognises a retired model and reads the replacement Google names", () => {
    expect(isRetired(new Error(retired))).toBe(true);
    expect(suggestedModel(new Error(retired))).toBe("gemini-3.8-flash");
    expect(isTransient(new Error(retired))).toBe(false);
  });
  it("retries overload and rate limits only", () => {
    expect(isTransient(new Error('{"error":{"code":503,"message":"The model is overloaded","status":"UNAVAILABLE"}}'))).toBe(true);
    expect(isTransient(new Error("429 RESOURCE_EXHAUSTED"))).toBe(true);
    expect(isTransient(new Error("400 API key not valid"))).toBe(false);
    expect(suggestedModel(new Error("400 API key not valid"))).toBeNull();
  });
});
