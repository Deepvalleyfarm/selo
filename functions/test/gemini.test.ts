/** Gemini model retirement handling. */
import { describe, expect, it, vi } from "vitest";
vi.mock("@google/genai", () => ({ GoogleGenAI: class { models = { generateContent: () => new Promise(() => undefined) }; } }));
import { generate, isRetired, isTransient, suggestedModel } from "../src/gemini";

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

describe("gemini time limit", () => {
  it("a request that never answers ends within its budget, so no button waits for ever", async () => {
    const t = Date.now();
    await expect(generate({ contents: "x" }, { budgetMs: 1200 })).rejects.toThrow(/timed out/);
    expect(Date.now() - t).toBeLessThan(3000);
  });
});
