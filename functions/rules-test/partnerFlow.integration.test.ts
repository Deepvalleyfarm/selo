/**
 * Simplified partner onboarding on the emulator: apply (website) or register (Super Admin) → verify documents → approve
 * some modules and territories → payment link → paid by mobile money (Lipila callback) or recorded manually → partner set
 * up (account with temporary PIN, organisation, paid subscription, territories, modules, agreement) → welcome email with
 * login details → temporary PIN works only on the dashboard and only to set a new PIN.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
process.env.OPEN_API_ENC_KEY = process.env.OPEN_API_ENC_KEY || "it-enc-key-0123456789";
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook"; process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let FL: typeof import("../src/site/partnerFlow"); let ST: typeof import("../src/site/partnerSite");
let F: typeof import("../src/franchise/admin"); let PT: typeof import("../src/franchise/partners"); let AU: typeof import("../src/auth");
const sent: any[] = [], collects: any[] = [];
const T = Date.now().toString(36), CC = "XP", seq = Date.now() % 100_000;
const call = (fn: unknown, req: unknown): Promise<any> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const as = (role: string, data: any = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const SA = (data: any = {}) => as("super_admin", data);
const pub = (data: any) => ({ data, auth: null, rawRequest: { ip: `10.9.${seq % 200}.${Math.floor(Math.random() * 200)}`, headers: {} } });
const fn = (name: string) => ({ ...ST.SITE_FNS, ...FL.FLOW_FNS } as any)[name] as (r: any) => Promise<any>;
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]).toString("base64");
const PDF = Buffer.from("%PDF-1.4 test").toString("base64");
const phone = (n: number) => `+26096${String(seq * 10 + n).padStart(7, "0").slice(-7)}`;
const TA = `ter_pfa-${T}`, TB = `ter_pfb-${T}`;
const S: Record<string, any> = {};
const appBy = async (ref: string) => (await db.collection("franchiseApplications").where("webRef", "==", ref).get()).docs[0];

beforeAll(async () => {
  db = (await import("../src/config")).db;
  FL = await import("../src/site/partnerFlow"); ST = await import("../src/site/partnerSite");
  F = await import("../src/franchise/admin"); PT = await import("../src/franchise/partners"); AU = await import("../src/auth");
  (await import("../src/rails/email"))._setEmailTransport((async (_u: any, init: any) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: "m" }), { status: 200 }); }) as typeof fetch);
  await db.doc("railProviders/test_email").set({ kind: "email", type: "generic_rest", name: "Test mail", status: "active",
    config: { baseUrl: "https://mail.test", from: "noreply@provider.test", fromName: "Provider", ops: { send: { path: "/send" } } }, secretsEnc: {} });
  await db.doc("railsConfig/email").set({ active: "test_email", backup: null, autoFailover: false });
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (_u: any, init: any) => { collects.push(JSON.parse(init.body)); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  await call(F.admin_country_save, SA({ code: CC, name: "Pland", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "inclusive", ratePct: 16, label: "VAT" },
    policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 7] } }));
  const { moduleComponents } = await import("../src/franchise/modules");
  await call(F.admin_feeRule_save, SA({ countryCode: CC, effectiveFromMs: Date.now() - 1000, fixedByType: { city: 1_000_000 }, byMarketCategory: {}, bundles: [], renewalDiscountPct: 0,
    applicationFeeMinor: 50_000, components: moduleComponents().map((c) => ({ ...c, price: { mode: "fixed", amount: 200_000 } })) }));
  const P = `pp${T}`;
  await db.doc(`geoProvinces/${P}`).set({ name: "P Province", slug: P, countryCode: CC, centroid: { lat: -47.5, lng: -27.5 }, isActive: true });
  for (const [i, c] of [`pca${T}`, `pcb${T}`, `pcc${T}`].entries()) await db.doc(`geoCities/${c}`).set({ provinceId: P, name: `PC${i}`, slug: c, centroid: { lat: -47.5 - i, lng: -27.5 }, radiusM: 15000, defaultZoom: 12, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  for (const [id, name, city] of [[TA, `Pcity-${T}`, `pca${T}`], [TB, `Ptown-${T}`, `pcb${T}`], [`ter_pfc-${T}`, `Pvillage-${T}`, `pcc${T}`]]) {
    await call(F.admin_territory_save, SA({ name, slug: id.replace("ter_", ""), type: "city", countryCode: CC, areaIds: [`city:${city}`], marketCategory: null, exclusive: true, published: true }));
  }
  const ts = (await db.collection("territories").where("countryCode", "==", CC).get()).docs;
  S.tA = ts.find((d) => d.get("name") === `Pcity-${T}`)!.id; S.tC = ts.find((d) => d.get("name") === `Pvillage-${T}`)!.id; S.tB = ts.find((d) => d.get("name") === `Ptown-${T}`)!.id;
  S.tpl = (await call(PT.admin_agreementTemplate_create, SA({ countryCode: CC, standard: true }))).id;
  await call(PT.admin_agreementTemplate_submit, SA({ id: S.tpl }));
  await call(PT.admin_agreementTemplate_approve, SA({ id: S.tpl, counselName: "A. Counsel", counselFirm: "Test & Co", reviewedOn: "2026-12-01" }));
});

describe("1. review: documents, then approve some modules and territories", () => {
  it("an online application is received with its documents", async () => {
    const r = await fn("site_apply")(pub({ fullName: "Mutale Phiri", email: "mutale@example.com", phone: phone(1), modules: ["logistics", "restaurants", "automotive"], countryCode: CC,
      cities: [`Pcity-${T}`, `Ptown-${T}`], businessName: "Phiri Logistics", idFile: JPG, registrationFile: PDF }));
    S.ref = r.ref; S.id = (await appBy(r.ref)).id;
    const o = await fn("admin_webApplication_options")(as("compliance", { applicationId: S.id }));
    expect(o.documents.map((d: any) => d.key)).toEqual(["idDocument", "businessCertificate"]);
    expect(o.territories.filter((t: any) => t.requested).map((t: any) => t.id).sort()).toEqual([S.tA, S.tB].sort());
  });
  it("approval waits until every submitted document is verified", async () => {
    expect((await errOf(fn("admin_webApplication_decide")(SA({ applicationId: S.id, decision: "approve", modules: ["logistics"], territoryIds: [S.tA] }))))?.message).toMatch(/Verify the documents/);
    expect((await errOf(fn("admin_webApplication_verifyDoc")(as("compliance", { applicationId: S.id, document: "idDocument", result: "rejected" }))))?.message).toMatch(/what is wrong/);
    await fn("admin_webApplication_verifyDoc")(as("compliance", { applicationId: S.id, document: "idDocument", result: "verified" }));
    expect((await errOf(fn("admin_webApplication_decide")(SA({ applicationId: S.id, decision: "approve", modules: ["logistics"], territoryIds: [S.tA] }))))?.message).toMatch(/company registration/);
    await fn("admin_webApplication_verifyDoc")(as("compliance", { applicationId: S.id, document: "businessCertificate", result: "verified" }));
  });
  it("only modules applied for; the fee preview comes from the fee rule", async () => {
    expect((await errOf(fn("admin_webApplication_decide")(SA({ applicationId: S.id, decision: "approve", modules: ["real_estate"], territoryIds: [S.tA] }))))?.message).toMatch(/applied for/);
    const q = await fn("admin_webApplication_quote")(as("compliance", { applicationId: S.id, modules: ["logistics"], territoryIds: [S.tA] }));
    expect(q).toMatchObject({ applicationFeeNgwee: 50_000, subscriptionNgwee: 1_200_000, totalNgwee: 1_250_000 });
  });
  it("approving Logistics in one territory emails the fees and a personal payment link", async () => {
    const before = sent.length;
    const r = await fn("admin_webApplication_decide")(as("compliance", { applicationId: S.id, decision: "approve", modules: ["logistics"], territoryIds: [S.tA] }));
    expect(r).toMatchObject({ ok: true, emailed: true, totalNgwee: 1_250_000 });
    S.token = new URL(r.payUrl).searchParams.get("t");
    const m = sent.slice(before)[0];
    expect(m).toMatchObject({ to: "mutale@example.com", from: "SeloNaChipa Partnership Team <admin@selonachipa.com>" });
    expect(m.text).toContain("Business modules: Logistics.");
    expect(m.text).toMatch(/Not approved at this time: Restaurants, Automotive, Ptown/);
    expect(m.text).toContain("Total to pay: ZMW 12,500.00");
    expect(m.text).toContain(r.payUrl);
    expect((await db.doc(`franchiseApplications/${S.id}`).get()).data()).toMatchObject({ status: "WEB_APPROVED", approvedModules: ["logistics"], approvedTerritoryIds: [S.tA] });
  });
});

describe("2. payment by link, then the partner is set up", () => {
  it("the link shows what is due; a wrong token doesn't", async () => {
    expect((await errOf(fn("site_pay_info")(pub({ ref: S.ref, t: "nope" }))))?.code).toBe("not-found");
    const i = await fn("site_pay_info")(pub({ ref: S.ref, t: S.token }));
    expect(i).toMatchObject({ status: "AWAITING", totalNgwee: 1_250_000, modules: ["Logistics"] });
  });
  it("pays by mobile money; the callback activates the partner and sends the login details", async () => {
    const r = await fn("site_pay_start")(pub({ ref: S.ref, t: S.token, wallet: "0977000111" }));
    expect(r.reference).toMatch(new RegExp(`^SELO-WAP-${S.id}-1$`));
    expect((await fn("site_pay_start")(pub({ ref: S.ref, t: S.token, wallet: "0977000111" }))).alreadyRequested).toBe(true);
    const before = sent.length;
    expect(await FL.onWebApplicationPayment(r.reference, true)).toBe("paid");
    expect(await FL.onWebApplicationPayment(r.reference, true)).toBe("duplicate");
    const app = (await db.doc(`franchiseApplications/${S.id}`).get()).data()!;
    expect(app.status).toBe("WEB_ACTIVATED");
    const act = app.activation;
    S.uid = act.uid; S.orgId = act.orgId;
    expect(act).toMatchObject({ accountCreated: true, modules: ["logistics"], welcomeSent: true });
    expect(act.agreementId).toBeTruthy();
    const org = (await db.doc(`orgs/${S.orgId}`).get()).data()!;
    expect(org).toMatchObject({ kind: "territory_partner", status: "active", ownerUid: S.uid, modules: ["logistics"] });
    const sub = (await db.doc(`franchiseSubscriptions/${act.subscriptionId}`).get()).data()!;
    expect(sub).toMatchObject({ status: "ACTIVE", paidNgwee: 1_200_000, territoryIds: [S.tA] });
    expect((await db.doc(`territories/${S.tA}`).get()).get("operatingMode")).toBe("partner");
    expect((await db.doc(`franchiseLedger/WAP-${S.id}-AF`).get()).get("amountNgwee")).toBe(50_000);
    const w = sent.slice(before).find((x) => x.to === "mutale@example.com");
    expect(w.subject).toMatch(/Welcome to SeloNaChipa: payment received/);
    expect(w.text).toContain("Amount received: ZMW 12,500.00");
    expect(w.text).toContain(`Login (phone number): ${phone(1)}`);
    S.pin = /Temporary PIN: (\d{5})/.exec(w.text)![1];
    const team = sent.slice(before).find((x) => x.to === "admin@selonachipa.com");
    expect(team.text).not.toContain(S.pin);
    expect(w.attachments?.[0]).toMatchObject({ filename: "SeloNaChipa-Partner-Onboarding-Pack.pdf", type: "application/pdf" });
    const pdf = Buffer.from(w.attachments[0].content, "base64").toString("latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("Configure your staff"); expect(pdf).toContain("Onboard your customers with your referral code"); expect(pdf).toContain("admin@selonachipa.com");
  });
  it("the temporary PIN signs in only on the dashboard, only to set a new PIN", async () => {
    const login = (pin: string, surface?: string) => call(AU.auth_loginWithPin, { data: { msisdn: phone(1), pin, surface }, auth: null, rawRequest: { ip: "10.3.3.3", headers: {} } });
    expect((await errOf(login(S.pin)))?.message).toMatch(/selonachipa.com\/business/);
    const r = await login(S.pin, "business_web");
    expect(r.mustChangePin).toBe(true);
    const tokenAuth = { uid: S.uid, token: { pinReset: true, role: "BUYER", auth_time: Math.floor(Date.now() / 1000) } };
    expect((await errOf(call(PT.partner_mine, { data: {}, auth: tokenAuth })))?.message).toMatch(/own PIN/);
    expect((await errOf(call(AU.auth_changePin, { data: { currentPin: S.pin, newPin: S.pin }, auth: tokenAuth })))?.message).toMatch(/different/);
    await call(AU.auth_changePin, { data: { currentPin: S.pin, newPin: "48263" }, auth: tokenAuth });
    const again = await login("48263", "business_web");
    expect(again.mustChangePin).toBeUndefined();
    const mine = await call(PT.partner_mine, { data: {}, auth: { uid: S.uid, token: { role: "BUYER" } } });
    expect(mine.orgs.map((o: any) => o.orgId)).toEqual([S.orgId]);
  });
});

describe("2b. Partners screen: payments", () => {
  it("lists approved partners as awaiting payment or paid; only a Super Admin sends a payment request", async () => {
    const data = { fullName: "Natasha Zulu", email: "natasha@example.com", phone: phone(5), modules: ["logistics"], countryCode: CC, cities: [`Ptown-${T}`], idFile: JPG };
    const r = await fn("admin_webApplication_register")(SA(data));
    await fn("admin_webApplication_verifyDoc")(SA({ applicationId: r.id, document: "idDocument", result: "verified" }));
    await fn("admin_webApplication_decide")(SA({ applicationId: r.id, decision: "approve", modules: ["logistics"], territoryIds: [S.tB] }));
    const list = await fn("admin_webApplication_payments")(as("finance"));
    expect(list.rows.find((x: any) => x.id === r.id)).toMatchObject({ paymentStatus: "AWAITING_PAYMENT", totalNgwee: 1_250_000, territories: [`Ptown-${T}`] });
    expect(list.rows.find((x: any) => x.id === S.id)).toMatchObject({ paymentStatus: "PAID", welcomeSent: true });
    expect((await errOf(fn("admin_webApplication_requestPayment")(as("finance", { applicationId: r.id, wallet: "0977000222" }))))?.code).toBe("permission-denied");
    const before = collects.length;
    const q = await fn("admin_webApplication_requestPayment")(SA({ applicationId: r.id, wallet: "0977000222" }));
    expect(q.reference).toMatch(new RegExp(`^SELO-WAP-${r.id}-1$`));
    expect(collects.length).toBe(before + 1);
    expect((await fn("admin_webApplication_payments")(SA())).rows.find((x: any) => x.id === r.id).pendingRequest).toBe(true);
    // Cancel this one so Ptown stays free for the manual-payment tests below.
    await fn("admin_webApplication_decide")(SA({ applicationId: r.id, decision: "reject", note: "Test application withdrawn." }));
  });
  it("the partner downloads their onboarding pack from the dashboard", async () => {
    const r = await (FL.FLOW_FNS as any).partner_manage_pack({ data: { orgId: S.orgId }, auth: { uid: S.uid, token: { role: "BUYER" } } });
    expect(Buffer.from(r.base64, "base64").toString("latin1")).toContain("Your first days: checklist");
  });
});

describe("3. registered by a Super Admin, paid manually", () => {
  it("only a Super Admin registers; the same review applies", async () => {
    const data = { fullName: "Chileshe Banda", email: "chileshe@example.com", phone: phone(2), modules: ["logistics"], countryCode: CC, cities: [`Ptown-${T}`], idFile: JPG };
    expect((await errOf(fn("admin_webApplication_register")(as("operations", data))))?.code).toBe("permission-denied");
    const r = await fn("admin_webApplication_register")(SA(data));
    S.id2 = r.id;
    const a = (await db.doc(`franchiseApplications/${r.id}`).get()).data()!;
    expect(a).toMatchObject({ status: "WEB_RECEIVED", source: "admin", createdBy: "super_admin@test" });
    await fn("admin_webApplication_verifyDoc")(SA({ applicationId: r.id, document: "idDocument", result: "verified" }));
    await fn("admin_webApplication_decide")(SA({ applicationId: r.id, decision: "approve", modules: ["logistics"], territoryIds: [S.tB] }));
  });
  it("only a Super Admin records a payment, for the full amount; the partner is then set up", async () => {
    expect((await errOf(fn("admin_webApplication_recordPayment")(as("finance", { applicationId: S.id2, amountNgwee: 1_250_000, method: "cash", reference: "RCPT-1" }))))?.code).toBe("permission-denied");
    expect((await errOf(fn("admin_webApplication_recordPayment")(SA({ applicationId: S.id2, amountNgwee: 100, method: "cash", reference: "RCPT-1" }))))?.message).toMatch(/full amount/);
    const r = await fn("admin_webApplication_recordPayment")(SA({ applicationId: S.id2, amountNgwee: 1_250_000, method: "bank_transfer", reference: "ZANACO-778899", note: "Deposited at Cairo Road" }));
    expect(r.activation).toMatchObject({ ok: true, welcomeSent: true });
    const a = (await db.doc(`franchiseApplications/${S.id2}`).get()).data()!;
    expect(a.status).toBe("WEB_ACTIVATED");
    expect(a.payment.paid).toMatchObject({ method: "bank_transfer", by: "super_admin@test" });
    expect((await db.doc(`franchiseApplicationPayments/MAN-${S.id2}`).get()).get("externalReference")).toBe("ZANACO-778899");
  });
  it("a city run by a partner is no longer offered", async () => {
    expect((await errOf(fn("admin_webApplication_register")(SA({ fullName: "Late Comer", email: "late@example.com", phone: phone(4), modules: ["logistics"], countryCode: CC, cities: [`Pcity-${T}`], idFile: JPG }))))
      ?.message).toMatch(/cities from the list/);
  });
  it("an existing SeloNaChipa account keeps its PIN (no temporary PIN by email)", async () => {
    const uid = `existing-${T}`, msisdn = phone(3);
    await db.doc(`msisdnIndex/${msisdn}`).set({ uid, role: "SELLER" });
    await db.doc(`users/${uid}`).set({ fullName: "Existing Seller", msisdn, role: "SELLER" });
    await db.doc(`users/${uid}/private/security`).set({ pinHash: "keep-me" });
    const r = await fn("admin_webApplication_register")(SA({ fullName: "Existing Seller", email: "existing@example.com", phone: msisdn, modules: ["logistics"], countryCode: CC, cities: [`Pvillage-${T}`], idFile: JPG }));
    await fn("admin_webApplication_verifyDoc")(SA({ applicationId: r.id, document: "idDocument", result: "verified" }));
    await fn("admin_webApplication_decide")(SA({ applicationId: r.id, decision: "approve", modules: ["logistics"], territoryIds: [S.tC] }));
    const before = sent.length;
    const p = await fn("admin_webApplication_recordPayment")(SA({ applicationId: r.id, amountNgwee: 1_250_000, method: "cash", reference: "RCPT-77" }));
    expect(p.activation.ok).toBe(true);
    expect((await db.doc(`franchiseApplications/${r.id}`).get()).get("activation")).toMatchObject({ uid, accountCreated: false });
    expect((await db.doc(`users/${uid}/private/security`).get()).get("pinHash")).toBe("keep-me");
    const w = sent.slice(before).find((x) => x.to === "existing@example.com");
    expect(w.text).toContain("PIN: Your existing SeloNaChipa PIN");
    expect(w.text).not.toMatch(/Temporary PIN/);
  });
});
