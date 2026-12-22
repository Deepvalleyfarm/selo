/** Activation checklist fixes on the emulator: profile fields filled and saved, KYC list and policy links from reference data. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let CA: typeof import("../src/country/admin"); let R: typeof import("../src/country/reference");
const T = Date.now().toString(36);
const CC = "XQ";
const as = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const call = <X = any>(fn: unknown, role: string, data: Record<string, unknown> = {}): Promise<X> => (fn as any).run(as(role, data));
const item = (cl: any[], k: string) => cl.find((i) => i.key === k)?.ok;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  CA = await import("../src/country/admin"); R = await import("../src/country/reference");
  // As a country added under Countries & tax with the calling code left blank (the screenshot's state).
  await db.doc(`countries/${CC}`).set({ code: CC, name: "Testland", currency: "XQD", precision: 2, timezone: "", callingCode: "", language: "", tax: { mode: "none", ratePct: 0, label: "" }, operatingStatus: "planning" });
});

describe("activation checklist: profile, KYC and policies", () => {
  it("reference data exists for Zambia and the launch countries", () => {
    expect(R.referenceProfile("ZM")).toMatchObject({ currency: "ZMW", callingCode: "+260", timezone: "Africa/Lusaka", language: "en" });
    expect(R.referenceProfile("MW")).toMatchObject({ callingCode: "+265" });
    expect(R.referenceProfile("XQ")).toBeNull();
    expect(R.suggestedKyc("ZM").join(" ")).toMatch(/NRC.*PACRA.*TPIN/);
    expect(R.STANDARD_POLICIES.privacyUrl).toMatch(/^https:\/\/.+\/legal\/privacy\.html$/);
  });

  it("a blank profile is refused until filled, then the four items pass and are audited", async () => {
    let cfg = await call(CA.admin_countryConfig, "super_admin", { code: CC });
    expect(item(cfg.checklist, "profile")).toBe(false);
    expect(item(cfg.checklist, "kyc")).toBe(false); expect(item(cfg.checklist, "terms")).toBe(false);
    await expect(call(CA.admin_countryProfile_save, "super_admin", { code: CC })).rejects.toThrow(/calling code/);
    await expect(call(CA.admin_countryProfile_save, "super_admin", { code: CC, currency: "USD", callingCode: "+999", timezone: "Africa/Lusaka", language: "en" })).rejects.toThrow(/Countries & tax/);
    await call(CA.admin_countryProfile_save, "super_admin", { code: CC, callingCode: "999", timezone: "Africa/Lusaka", language: "EN",
      compliance: { kycDocuments: R.suggestedKyc(CC) }, policies: R.STANDARD_POLICIES });
    const c = (await db.doc(`countries/${CC}`).get()).data()!;
    expect(c).toMatchObject({ currency: "XQD", callingCode: "+999", timezone: "Africa/Lusaka", language: "en" });
    cfg = await call(CA.admin_countryConfig, "super_admin", { code: CC });
    expect(item(cfg.checklist, "profile")).toBe(true); expect(item(cfg.checklist, "kyc")).toBe(true);
    expect(item(cfg.checklist, "terms")).toBe(true); expect(item(cfg.checklist, "settlement")).toBe(true);
    expect(item(cfg.checklist, "legal")).toBe(false); // only a recorded counsel approval passes this one
    expect(cfg.reference.kyc.length).toBeGreaterThan(3);
    const logs = await db.collection("auditLogs").where("action", "==", "country.profile_save").where("target", "==", `countries/${CC}`).get();
    expect(logs.docs.some((d) => d.get("before")?.callingCode === "")).toBe(true);
  });
});
