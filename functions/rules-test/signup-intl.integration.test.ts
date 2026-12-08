/**
 * Sign-up outside Zambia (emulator): launch countries are added in planning; a country opens for sign-up only in
 * pilot/active; accounts carry their country and currency; seller fees are charged in the country's currency and never
 * through Zambian Lipila; a kwacha amount is never charged through another country's gateway. Zambia is unchanged.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook"; process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let A: typeof import("../src/auth"); let CA: typeof import("../src/country/admin"); let SU: typeof import("../src/country/signup");
let RT: typeof import("../src/country/routing"); let OC: typeof import("../src/beem/otp.controller");
const run = Date.now() % 1_000_000;
let n = 0;
const mw = () => `+26599${String(run * 10 + ++n).padStart(7, "0").slice(-7)}`;
const call = <T = any>(fn: any, data: unknown, auth?: unknown): Promise<T> => fn.run({ data, auth, rawRequest: { ip: "1.2.3.4", headers: {} } });
const SA = { uid: "sa", token: { admin: "super_admin", email: "sa@test" } };
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message), details: e.details }; } };
let lipila: { url: string; body: any }[] = [];
async function otpFor(m: string) {
  const token = randomBytes(16).toString("hex");
  const { Timestamp } = await import("firebase-admin/firestore");
  await db.doc(`otp/${m}`).set({ verified: true, tokenHash: createHash("sha256").update(token).digest("hex"), tokenExpiresAt: Timestamp.fromMillis(Date.now() + 3_600_000) });
  return token;
}
const qs = [{ questionId: "q_mother_maiden_name", answer: "mango" }, { questionId: "q_first_school", answer: "zomba" }, { questionId: "q_favourite_dish", answer: "nsima" }];
const buyer = (m: string, t: string, extra: Record<string, unknown> = {}) => ({ role: "BUYER", msisdn: m, pin: "24680", otpToken: t, questions: qs,
  profile: { fullName: "Chikondi Phiri", idType: "Passport", idNumber: `MA${run}${n}` }, ...extra });
const seller = (m: string, t: string) => ({ role: "SELLER", msisdn: m, pin: "24680", otpToken: t, questions: qs,
  profile: { storeName: "Zomba Greens", fullName: "Chikondi Banda", idType: "Passport", idNumber: `MS${run}${n}`, businessType: "Individual" }, payoutWallet: m });
const setMW = async (patch: Record<string, unknown>) => { await db.doc("countries/MW").set(patch, { merge: true }); RT.clearCountryCache(); };

beforeAll(async () => {
  db = (await import("../src/config")).db;
  A = await import("../src/auth"); CA = await import("../src/country/admin"); SU = await import("../src/country/signup");
  RT = await import("../src/country/routing"); OC = await import("../src/beem/otp.controller");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any, init: any) => { lipila.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
});

describe("launch countries", () => {
  it("are added once, in planning, with reference data only; existing countries are untouched", async () => {
    await db.doc("countries/ZM").set({ code: "ZM", name: "Zambia", currency: "ZMW", callingCode: "+260", status: "active" }, { merge: true });
    expect((await errOf(call(CA.admin_country_seedLaunchSet, {}, { uid: "o", token: { admin: "operations" } })))?.code).toBe("permission-denied");
    const r = await call(CA.admin_country_seedLaunchSet, {}, SA);
    expect([...r.created, ...r.skipped].sort()).toEqual(["AO", "BW", "KE", "MW", "MZ", "NA", "NG", "TZ", "UG", "ZA", "ZW"]);
    const again = await call(CA.admin_country_seedLaunchSet, {}, SA);
    expect(again.created).toEqual([]);
    const m = (await db.doc("countries/MW").get()).data()!;
    expect(m).toMatchObject({ name: "Malawi", currency: "MWK", callingCode: "+265", timezone: "Africa/Blantyre", operatingStatus: "planning", tax: { mode: "not_configured" }, registrationFeeMinor: null });
    expect((await db.doc("countries/UG").get()).get("precision")).toBe(0);
    expect((await db.doc("countries/ZM").get()).get("operatingStatus")).toBeUndefined();
    expect(await RT.countrySendSms(mw(), "hello", { eventType: "NOTICE", referenceId: "x" })).toMatchObject({ ok: false });
  });
});

describe("sign-up in a country that isn't operating", () => {
  it("refuses the SMS code and the registration with a clear message; only Zambia is offered", async () => {
    const m = mw();
    const otp = await OC.requestOtp(m, "signup", {});
    expect(otp).toMatchObject({ success: false, reason: "country_not_open" });
    expect(otp.success ? "" : otp.message).toMatch(/isn't open for sign-up in Malawi/);
    const e = await errOf(call(A.auth_register, buyer(m, await otpFor(m))));
    expect(e?.code).toBe("failed-precondition"); expect(e?.message).toMatch(/Malawi/);
    const codes = (await call(SU.public_signupCountries, {})).countries.map((c: any) => c.code);
    expect(codes[0]).toBe("ZM"); expect(codes).not.toContain("MW");
  });
});

describe("sign-up once the country is in pilot", () => {
  it("is offered in the app's list with its calling code and number length", async () => {
    await setMW({ operatingStatus: "pilot" });
    const list = (await call(SU.public_signupCountries, {})).countries;
    expect(list[0].code).toBe("ZM"); expect(list.map((c: any) => c.code)).toContain("MW");
    expect(list.find((c: any) => c.code === "MW")).toMatchObject({ name: "Malawi", callingCode: "+265", nationalLengths: [9] });
  });
  it("creates a buyer account in Malawi, with its country and currency, who can log in with the international number", async () => {
    const m = mw();
    const r = await call(A.auth_register, buyer(m, await otpFor(m), { payoutWallet: "+260977001001" }));
    expect(r.token).toBeTruthy();
    const u = (await db.doc(`users/${r.uid}`).get()).data()!;
    expect(u).toMatchObject({ msisdn: m, countryCode: "MW", currency: "MWK", payoutWallet: null }); // a Zambian wallet isn't accepted for a Malawi account
    const login = await call(A.auth_loginWithPin, { msisdn: m, pin: "24680" });
    expect(login.token ?? login.customToken ?? login).toBeTruthy();
  });
  it("keeps seller and agent sign-up closed until the country's fee is set", async () => {
    const m = mw();
    const e = await errOf(call(A.auth_register, seller(m, await otpFor(m))));
    expect(e?.message).toMatch(/Seller and agent sign-up isn't open in MW/);
  });
  it("charges the fee in the country's currency and never through Zambian Lipila", async () => {
    await setMW({ registrationFeeMinor: 500_000 });
    const m = mw();
    lipila = [];
    const r = await call(A.auth_register, seller(m, await otpFor(m)));
    expect(r).toMatchObject({ pending: true, amountNgwee: 500_000, currency: "MWK", status: "PAYMENT_FAILED" });
    expect(lipila).toHaveLength(0); // no Malawi gateway yet: refused, not sent to Lipila
    expect((await db.doc(`pendingRegistrations/${r.regId}`).get()).get("currency")).toBe("MWK");
  });
  it("closes again when sign-up is paused, even in pilot", async () => {
    await setMW({ signupOpen: false });
    const m = mw();
    expect((await errOf(call(A.auth_register, buyer(m, await otpFor(m)))))?.message).toMatch(/isn't open/);
    expect((await call(SU.public_signupCountries, {})).countries.map((c: any) => c.code)).not.toContain("MW");
    await setMW({ signupOpen: true });
  });
  it("is removed from the list as soon as the country is suspended, and offered again only when re-activated", async () => {
    const codes = async () => (await call(SU.public_signupCountries, {})).countries.map((c: any) => c.code);
    await setMW({ operatingStatus: "suspended" });
    expect(await codes()).not.toContain("MW");
    const m = mw();
    expect((await errOf(call(A.auth_register, buyer(m, await otpFor(m)))))?.message).toMatch(/isn't open/);
    await setMW({ operatingStatus: "planning" });
    expect(await codes()).not.toContain("MW");
    await setMW({ operatingStatus: "pilot" });
    expect(await codes()).toContain("MW");
  });
});

describe("currency guard on payments", () => {
  it("a kwacha (ZMW) amount is never charged through a Malawi gateway; MWK is", async () => {
    await db.doc("countryPayments/MW").set({ routingEnabled: true, autoFailover: true, gateways: [{ providerId: "p_mw", priority: 1, mode: "production", enabled: true,
      currencies: ["MWK"], minMinor: 100, maxMinor: 10_000_000, feePct: 0, feeFixedMinor: 0, settlementAccountHint: "" }] });
    RT.clearCountryCache();
    expect(await RT.paymentRouteFor(mw(), 1000, "ZMW")).toMatchObject({ use: "refuse", reason: expect.stringMatching(/ZMW/) });
    expect(await RT.paymentRouteFor(mw(), 1000, "MWK")).toMatchObject({ use: "country", country: "MW" });
    expect(await RT.paymentRouteFor("+260977001001", 1000, "MWK")).toMatchObject({ use: "refuse" });
    expect(await RT.paymentRouteFor("+260977001001", 1000)).toEqual({ use: "global" });
    await db.doc("countryPayments/MW").delete(); RT.clearCountryCache();
  });
});

describe("Zambia unchanged", () => {
  it("local and international Zambian numbers still register as before, as ZM accounts", async () => {
    const m = `+26097${String(run * 10 + 9).padStart(7, "0").slice(-7)}`;
    const r = await call(A.auth_register, buyer(`0${m.slice(4)}`, await otpFor(m)));
    expect((await db.doc(`users/${r.uid}`).get()).data()).toMatchObject({ msisdn: m, countryCode: "ZM", currency: "ZMW" });
  });
});
