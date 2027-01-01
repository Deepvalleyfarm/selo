/**
 * Franchise Phase 8 on the Firestore emulator — multi-country configuration: country profile and activation gate,
 * independent per-country SMS (routing, failover, retries, limits, duplicates, cost, templates), independent payment
 * gateways (routing, limits, production-change confirmation), FX rates and consolidated reports.
 * Uses its own test countries XM (+888) and XN (+889) so it can run alongside the other suites. Zambia must stay unchanged.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let CA: typeof import("../src/country/admin"); let RT: typeof import("../src/country/routing"); let RA: typeof import("../src/rails/admin");
let RP: typeof import("../src/rails/payments"); let RS: typeof import("../src/rails/sms"); let SMS: typeof import("../src/sms");
const T = Date.now().toString(36);
const CC = "XM", CC2 = "XN";
const as = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const call = <X = any>(fn: unknown, role: string, data: Record<string, unknown> = {}): Promise<X> => (fn as any).run(as(role, data));
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };

const calls: { url: string; body: any }[] = [];
let primaryDown: "no" | "network" | "dropped" | "reject" = "no", gwDown = false;
const transport = (async (url: any, init: any) => {
  const u = String(url); const body = init?.body ? JSON.parse(init.body) : null; calls.push({ url: u, body });
  if (u.startsWith("https://sms-a.test")) {
    if (primaryDown === "network") throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); // never connected: nothing was sent
    if (primaryDown === "dropped") throw new TypeError("fetch failed"); // may already have gone
    if (primaryDown === "reject") return new Response(JSON.stringify({ sent: false }), { status: 400 });
    return new Response(JSON.stringify({ sent: true }), { status: 200 });
  }
  if (u.startsWith("https://sms-b.test")) return new Response(JSON.stringify({ sent: true }), { status: 200 });
  if (u.startsWith("https://pay-a.test")) {
    if (gwDown) return new Response("{}", { status: 503 });
    return new Response(JSON.stringify({ result: { status: "PENDING", txId: "PA-1" } }), { status: 200 });
  }
  if (u.startsWith("https://pay-b.test")) return new Response(JSON.stringify({ result: { status: "PENDING", txId: "PB-1" } }), { status: 200 });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const ids: Record<string, string> = {};
const num = (n: string) => `+888${n}`;
const smsCfg = (o: Record<string, unknown> = {}) => ({ code: CC, enabled: true, primary: ids.smsA, backup: ids.smsB, autoFailover: true, senderId: "SeloXM",
  destinations: { prefixes: ["97", "88"], lengths: [9] }, pricing: { perSegmentMinor: 25, currency: "XMC" }, retry: { maxAttempts: 2 },
  limits: { dailyMessages: 0, monthlySpendCapMinor: 0 }, templateOverrides: {}, reason: "Set up XM SMS", ...o });
const gw = (providerId: string, o: Record<string, unknown> = {}) => ({ providerId, priority: 1, mode: "production", enabled: true, currencies: ["XMC"], minMinor: 100, maxMinor: 500_000,
  feePct: 1.5, feeFixedMinor: 0, settlementAccountHint: "001234567890", ...o });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  CA = await import("../src/country/admin"); RT = await import("../src/country/routing"); RA = await import("../src/rails/admin");
  RP = await import("../src/rails/payments"); RS = await import("../src/rails/sms"); SMS = await import("../src/sms");
  RS._setSmsRailTransport(transport); RP._setRailsTransport(transport);
  for (const [cc, cal, cur] of [[CC, "888", "XMC"], [CC2, "889", "XNC"]]) {
    await db.doc(`countries/${cc}`).set({ name: `Test ${cc}`, currency: cur, precision: 2, timezone: "Africa/Lusaka", callingCode: cal, language: "en", status: "active",
      operatingStatus: "planning", tax: { mode: "not_configured", ratePct: 0, label: "" } });
  }
  const smsProv = (name: string, base: string) => ({ kind: "sms", type: "generic_rest", name, reason: "XM SMS provider",
    config: { baseUrl: base, senderId: "Selo", auth: { type: "header", header: "x-api-key" }, ops: { send: { path: "/sms", body: { to: "{{to}}", text: "{{message}}", from: "{{senderId}}" }, okPath: "sent", okValues: ["true"] } } },
    secrets: { apiKey: `key-${name}` } });
  ids.smsA = (await call<any>(RA.admin_railsProviderSave, "super_admin", smsProv(`XM SMS A ${T}`, "https://sms-a.test"))).id;
  ids.smsB = (await call<any>(RA.admin_railsProviderSave, "super_admin", smsProv(`XM SMS B ${T}`, "https://sms-b.test"))).id;
  const payProv = (name: string, base: string) => ({ kind: "payments", type: "generic_rest", name, reason: "XM gateway",
    config: { baseUrl: base, auth: { type: "bearer" }, msisdnFormat: "0", amountUnit: "kwacha", statusMap: { success: ["SUCCESS"], failed: ["FAILED"] },
      ops: { collect: { path: "/collections", body: { ref: "{{reference}}", amount: "{{amount}}", phone: "{{msisdn}}" }, statusPath: "result.status", idPath: "result.txId" },
        disburse: { path: "/payouts", body: { ref: "{{reference}}", amount: "{{amount}}", phone: "{{msisdn}}" }, statusPath: "result.status" } } },
    secrets: { apiKey: `pk-${name}` } });
  ids.payA = (await call<any>(RA.admin_railsProviderSave, "super_admin", payProv(`XM Pay A ${T}`, "https://pay-a.test"))).id;
  ids.payB = (await call<any>(RA.admin_railsProviderSave, "super_admin", payProv(`XM Pay B ${T}`, "https://pay-b.test"))).id;
  RT.clearCountryCache();
});

describe("Zambia is unchanged by default", () => {
  it("no Zambia country setup → SMS and payments use the existing route", async () => {
    expect((await db.doc("countrySms/ZM").get()).exists).toBe(false);
    expect(await RT.countrySendSms("+260977001001", "Hello", { eventType: "NOTICE", referenceId: "zm1" })).toBeNull();
    expect(await RT.paymentRouteFor("+260977001001", 5000)).toEqual({ use: "global" });
    expect(await RT.countryTemplateText("+260977001001", "ORDER_CONFIRMED", ["A1", "Shop"])).toBeNull();
  });
  it("deployment Lipila can't be added as another country's gateway", async () => {
    const e = await errOf(call(CA.admin_countryPayments_save, "super_admin", { code: CC, routingEnabled: false, gateways: [gw("env")], reason: "try env" }));
    expect(e?.message).toMatch(/Zambia only/);
  });
});

describe("country profile and activation", () => {
  it("only a Super Admin saves the profile; https policies; approved legal review needs a reviewer and date", async () => {
    expect((await errOf(call(CA.admin_countryProfile_save, "operations", { code: CC })))?.code).toBe("permission-denied");
    expect((await errOf(call(CA.admin_countryProfile_save, "super_admin", { code: CC, policies: { termsUrl: "http://x" } })))?.message).toMatch(/https/);
    expect((await errOf(call(CA.admin_countryProfile_save, "super_admin", { code: CC, compliance: { legalReview: { status: "approved" } } })))?.message).toMatch(/who approved/);
    expect((await errOf(call(CA.admin_countryProfile_save, "super_admin", { code: CC, supportedCurrencies: ["USD"], settlement: { currency: "EUR" } })))?.message).toMatch(/settlement currency/);
    await call(CA.admin_countryProfile_save, "super_admin", { code: CC, supportedCurrencies: ["USD"], settlement: { currency: "XMC", payoutDelayDays: 3 }, delivery: { enabled: true },
      compliance: { kycDocuments: ["National ID"], legalReview: { status: "in_progress" } } });
    const c = (await db.doc(`countries/${CC}`).get()).data()!;
    expect(c.supportedCurrencies).toEqual(["XMC", "USD"]);
    expect(c.currency).toBe("XMC");
  });
  it("pilot is refused until tax, SMS and payments are set up", async () => {
    const e = await errOf(call(CA.admin_country_setOperatingStatus, "super_admin", { code: CC, status: "pilot", reason: "Start pilot" }));
    expect(e?.code).toBe("failed-precondition");
    expect(e?.message).toMatch(/Tax/); expect(e?.message).toMatch(/SMS/); expect(e?.message).toMatch(/Payment/);
  });
  it("a country that isn't operating sends nothing (test messages excepted)", async () => {
    await call(CA.admin_countrySms_save, "super_admin", smsCfg());
    const r = await RT.countrySendSms(num("971234567"), "Hello", { eventType: "NOTICE", referenceId: "np1" });
    expect(r).toMatchObject({ ok: false, error: "country_not_operating" });
    calls.length = 0;
    const t = await call<any>(CA.admin_countrySms_test, "operations", { code: CC, msisdn: num("971234567") });
    expect(t.ok).toBe(true); expect(calls[0].url).toBe("https://sms-a.test/sms"); expect(calls[0].body.from).toBe("SeloXM");
    expect((await errOf(call(CA.admin_countrySms_test, "operations", { code: CC, msisdn: "+260977001001" })))?.message).toMatch(/isn't a XM number/);
  });
  it("live payment routing needs an explicit production-change confirmation", async () => {
    const data = { code: CC, routingEnabled: true, autoFailover: true, gateways: [gw(ids.payA), gw(ids.payB, { priority: 2 })], reason: "Turn on XM payments" };
    expect((await errOf(call(CA.admin_countryPayments_save, "super_admin", data)))?.message).toMatch(/Confirm the production change/);
    await call(CA.admin_countryPayments_save, "super_admin", { ...data, confirmProductionChange: true });
    const saved = (await db.doc(`countryPayments/${CC}`).get()).data()!;
    expect(saved.gateways[0].settlementAccountHint).toBe("••••••••7890");
    expect(JSON.stringify(saved)).not.toContain("pk-");
  });
  it("with tax set, pilot opens; active still needs legal, terms and settlement", async () => {
    await db.doc(`countries/${CC}`).set({ tax: { mode: "exclusive", ratePct: 16.5, label: "VAT" } }, { merge: true });
    await call(CA.admin_country_setOperatingStatus, "super_admin", { code: CC, status: "pilot", reason: "Start pilot" });
    const e = await errOf(call(CA.admin_country_setOperatingStatus, "super_admin", { code: CC, status: "active", reason: "Go live" }));
    expect(e?.message).toMatch(/legal/i); expect(e?.message).toMatch(/terms/i);
    const c = (await db.doc(`countries/${CC}`).get()).data()!;
    expect(c.operatingStatus).toBe("pilot"); expect(c.operatingStatusHistory.at(-1)).toMatchObject({ from: "planning", to: "pilot", reason: "Start pilot" });
    const cfg = await call<any>(CA.admin_countryConfig, "operations", { code: CC });
    expect(cfg.checklist.filter((i: any) => i.requiredFor === "pilot").every((i: any) => i.ok)).toBe(true);
    expect(cfg.providers.payments.some((p: any) => p.id === "env")).toBe(false);
  });
});

describe("per-country SMS (§11)", () => {
  it("routes by the recipient's country with the country's sender ID; off-network numbers are refused", async () => {
    calls.length = 0;
    const r = await SMS.sendSms(num("971234567"), "Your order is on the way", { eventType: "NOTICE", referenceId: `o1-${T}` });
    expect(r).toMatchObject({ ok: true });
    expect(calls).toHaveLength(1); expect(calls[0].url).toBe("https://sms-a.test/sms");
    expect(calls[0].body).toEqual({ to: "888971234567", text: "Your order is on the way", from: "SeloXM" });
    expect(await SMS.sendSms(num("551234567"), "x", { eventType: "NOTICE", referenceId: "bad" })).toMatchObject({ ok: false, error: "invalid_number" });
    expect(await SMS.sendSms("+889971234567", "x", { eventType: "NOTICE", referenceId: "xn" })).toMatchObject({ ok: false, error: "country_not_configured" });
  });
  it("the same message for the same event isn't sent twice; codes are never suppressed", async () => {
    calls.length = 0;
    const dup = await SMS.sendSms(num("971234567"), "Your order is on the way", { eventType: "NOTICE", referenceId: `o1-${T}` });
    expect(dup).toMatchObject({ ok: true, provider: "duplicate-suppressed" }); expect(calls).toHaveLength(0);
    await SMS.sendSms(num("971234567"), "Code 12345", { eventType: "DELIVERY_CODE", referenceId: `c-${T}` });
    await SMS.sendSms(num("971234567"), "Code 12345", { eventType: "DELIVERY_CODE", referenceId: `c-${T}` });
    expect(calls).toHaveLength(2);
  });
  it("retries a transient error, then fails over to the backup; a rejection isn't retried", async () => {
    primaryDown = "network"; calls.length = 0;
    const r = await SMS.sendSms(num("881234567"), "Failover please", { eventType: "NOTICE", referenceId: `f1-${T}` });
    expect(r.ok).toBe(true);
    expect(calls.map((c) => c.url)).toEqual(["https://sms-a.test/sms", "https://sms-a.test/sms", "https://sms-b.test/sms"]);
    primaryDown = "dropped"; calls.length = 0;
    expect(await SMS.sendSms(num("881234567"), "Dropped once", { eventType: "NOTICE", referenceId: `f3-${T}` })).toMatchObject({ ok: false, unconfirmed: true });
    expect(calls.map((c) => c.url)).toEqual(["https://sms-a.test/sms"]); // not sent twice
    primaryDown = "reject"; calls.length = 0;
    await SMS.sendSms(num("881234567"), "Rejected once", { eventType: "NOTICE", referenceId: `f2-${T}` });
    expect(calls.map((c) => c.url)).toEqual(["https://sms-a.test/sms", "https://sms-b.test/sms"]);
    primaryDown = "no";
    const att = (await db.collection("smsAttempts").where("country", "==", CC).get()).docs.map((d) => d.data());
    expect(att.some((a) => a.providerId === ids.smsB && a.ok && a.costMinor === 25)).toBe(true);
    expect(att.some((a) => a.providerId === ids.smsA && !a.ok)).toBe(true);
    expect(att.every((a) => !String(a.to).includes("971234567") && !String(a.to).includes("881234567"))).toBe(true);
  });
  it("tracks usage and cost per provider; daily limit and monthly spend cap stop sending", async () => {
    const m = new Date().toISOString().slice(0, 7);
    const u = (await db.doc(`smsUsage/${CC}_${m}`).get()).data()!;
    expect(u.messages).toBeGreaterThanOrEqual(5); expect(u.spendMinor).toBe(u.segments * 25);
    expect(u.byProvider[ids.smsB].sent).toBeGreaterThanOrEqual(2); expect(u.byProvider[ids.smsA].failed).toBeGreaterThanOrEqual(3);
    await call(CA.admin_countrySms_save, "super_admin", smsCfg({ limits: { dailyMessages: u.messages, monthlySpendCapMinor: 0 } }));
    expect(await SMS.sendSms(num("971234567"), "over", { eventType: "NOTICE", referenceId: `l1-${T}` })).toMatchObject({ ok: false, error: "daily_limit" });
    await call(CA.admin_countrySms_save, "super_admin", smsCfg({ limits: { dailyMessages: 0, monthlySpendCapMinor: u.spendMinor + 10 } }));
    expect(await SMS.sendSms(num("971234567"), "over", { eventType: "NOTICE", referenceId: `l2-${T}` })).toMatchObject({ ok: false, error: "monthly_cap" });
    await call(CA.admin_countrySms_save, "super_admin", smsCfg());
  });
  it("country template wording; an enabled setup with problems is refused", async () => {
    await call(CA.admin_countrySms_save, "super_admin", smsCfg({ templateOverrides: { ORDER_CONFIRMED: "Oda {1} ya {2} yatsimikizika." } }));
    calls.length = 0;
    await SMS.sendTemplate("ORDER_CONFIRMED", num("971234567"), ["A1", "Shop"] as any, `t1-${T}`);
    expect(calls[0].body.text).toBe("Oda A1 ya Shop yatsimikizika.");
    expect((await errOf(call(CA.admin_countrySms_save, "super_admin", smsCfg({ primary: "nope" }))))?.message).toMatch(/isn't an enabled SMS provider/);
    expect((await errOf(call(CA.admin_countrySms_save, "operations", smsCfg())))?.code).toBe("permission-denied");
  });
});

describe("per-country payment gateways (§12)", () => {
  it("collections use the country's gateways in priority order and fail over; payouts don't", async () => {
    calls.length = 0;
    const c = await RP.railCollect("collect", `SELO-COL-xm1-${T}`, 2500, num("971234567"), "Order xm1", "XMC");
    expect(c.ok).toBe(true); expect(calls[0].url).toBe("https://pay-a.test/collections");
    expect(calls[0].body).toEqual({ ref: `SELO-COL-xm1-${T}`, amount: 25, phone: "0971234567" });
    gwDown = true; calls.length = 0;
    const f = await RP.railCollect("collect", `SELO-COL-xm2-${T}`, 2500, num("971234567"), "Order xm2", "XMC");
    expect(f.ok).toBe(true); expect(calls.map((x) => x.url)).toEqual(["https://pay-a.test/collections", "https://pay-b.test/collections"]);
    calls.length = 0;
    const d = await RP.railCollect("disburse", `SELO-WD-xm1-${T}`, 2500, num("971234567"), "Payout", "XMC");
    expect(d.ok).toBe(false); expect(calls).toHaveLength(1);
    gwDown = false;
  });
  it("amounts outside every gateway's limits, and countries without routing, are refused — never sent to Zambian Lipila", async () => {
    calls.length = 0;
    expect(await RP.railCollect("collect", `SELO-COL-big-${T}`, 900_000, num("971234567"), "Big", "XMC")).toMatchObject({ ok: false, status: 0, message: expect.stringMatching(/limits/) });
    expect(await RP.railCollect("collect", `SELO-COL-xn-${T}`, 2500, "+889971234567", "XN", "XMC")).toMatchObject({ ok: false, status: 0, message: expect.stringMatching(/XN/) });
    expect(calls).toHaveLength(0);
    expect((await RP.railLookup("+889971234567")).status).toBe("unavailable");
  });
  it("turning routing off also needs confirmation, and a suspended country stops payments", async () => {
    const data = { code: CC, routingEnabled: false, gateways: [gw(ids.payA)], reason: "Pause payments" };
    expect((await errOf(call(CA.admin_countryPayments_save, "super_admin", data)))?.message).toMatch(/Confirm/);
    await call(CA.admin_countryPayments_save, "super_admin", { ...data, routingEnabled: true });
    await call(CA.admin_country_setOperatingStatus, "super_admin", { code: CC, status: "suspended", reason: "Regulator pause" });
    expect(await RT.paymentRouteFor(num("971234567"), 2500)).toMatchObject({ use: "refuse" });
    expect(await RT.countrySendSms(num("971234567"), "x", { eventType: "NOTICE", referenceId: `s-${T}` })).toMatchObject({ error: "country_not_operating" });
    await call(CA.admin_country_setOperatingStatus, "super_admin", { code: CC, status: "pilot", reason: "Resume" });
  });
});

describe("FX rates and consolidated reports", () => {
  it("rates are append-only, global finance only, with a source and no future dates", async () => {
    expect((await errOf(call(CA.admin_fxRate_add, "operations", { base: "XMC", quote: "ZMW", rate: 0.5, source: "Test bank" })))?.code).toBe("permission-denied");
    expect((await errOf(call(CA.admin_fxRate_add, "finance", { base: "XMC", quote: "ZMW", rate: 0.5, source: "x" })))?.message).toMatch(/source/);
    expect((await errOf(call(CA.admin_fxRate_add, "finance", { base: "XMC", quote: "ZMW", rate: 0.5, source: "Test bank", asOfMs: Date.now() + 86_400_000 })))?.message).toMatch(/future/);
  });
  it("converts each event at its historical rate, keeps originals, and leaves source records untouched", async () => {
    const t0 = Date.UTC(2020, 0, 1) + (parseInt(T, 36) % 1000) * 60_000;
    await call(CA.admin_fxRate_add, "finance", { base: "XMC", quote: "ZMW", rate: 0.5, source: "Test bank", asOfMs: t0 });
    await call(CA.admin_fxRate_add, "finance", { base: "XMC", quote: "ZMW", rate: 0.25, source: "Test bank", asOfMs: t0 + 10_000 });
    const ev = [{ amountNgwee: 1000, atMs: t0 + 5_000 }, { amountNgwee: 1000, atMs: t0 + 20_000 }, { amountNgwee: 400, atMs: t0 - 1 }];
    const refs = await Promise.all(ev.map((e, i) => db.collection("franchiseRevenueEvents").add({ ...e, countryCode: CC, kind: "test", note: `fx-${T}-${i}` })));
    const before = await Promise.all(refs.map(async (r) => (await r.get()).data()));
    const rep = await call<any>(CA.admin_consolidatedReport, "finance", { fromMs: t0 - 60_000, toMs: t0 + 60_000, reportingCurrency: "ZMW" });
    const xm = rep.countries.find((c: any) => c.code === CC);
    expect(xm).toMatchObject({ currency: "XMC", originalMinor: 2400, convertedMinor: 500 + 250, unconverted: 1, unconvertedMinor: 400 });
    expect(xm.ratesUsed).toHaveLength(2);
    const after = await Promise.all(refs.map(async (r) => (await r.get()).data()));
    expect(after).toEqual(before);
    const saved = (await db.doc(`consolidatedReports/${rep.id}`).get()).data()!;
    expect(saved.note).toMatch(/Original amounts/);
    expect((await errOf(call(CA.admin_consolidatedReport, "operations", { fromMs: t0, toMs: t0 + 1 })))?.code).toBe("permission-denied");
  });
  it("every configuration change is audited", async () => {
    const acts = (await db.collection("auditLogs").where("target", "in", [`countrySms/${CC}`, `countryPayments/${CC}`, `countries/${CC}`]).get()).docs.map((d) => d.get("action"));
    for (const a of ["country.sms_save", "country.sms_test", "country.payments_save", "country.profile_save", "country.operating_status"]) expect(acts).toContain(a);
  });
});
