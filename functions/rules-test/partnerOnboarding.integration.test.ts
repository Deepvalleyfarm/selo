/**
 * Partner onboarding (GFCC) on the Firestore emulator — the PRD acceptance criteria:
 *  registration and activation (1–5), modules (6–7), attribution (8–13), commissions (14–16), isolation (17–20),
 *  plus transfers, review and a partner's exit. Its own test country (XO) so it runs alongside the other franchise suites;
 *  one end-to-end sign-up in Zambia (auth_register) proves the hook in account creation.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let F: typeof import("../src/franchise/admin");
let PT: typeof import("../src/franchise/partners");
let C: typeof import("../src/franchise/commissions");
let PO: typeof import("../src/franchise/partnerOnboarding");
let SU: typeof import("../src/franchise/succession");
const T = Date.now().toString(36);
const CC = "XO";
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const as = (role: string, data: Record<string, unknown> = {}, id = role) => ({ data, auth: { uid: `${id}-${T}`, token: { admin: role, email: `${id}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const SA = (data: Record<string, unknown> = {}) => as("super_admin", data);
const user = (uid: string, data: Record<string, unknown> = {}, authAgeS = 10) =>
  ({ data, auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000) - authAgeS } }, rawRequest: { ip: "10.0.0.2", headers: { "user-agent": "vitest" } } });
const seq = Date.now() % 100_000;
let k = 0;
const num = () => `+26096${String(seq * 10 + ++k).padStart(7, "0").slice(-7)}`;
const P = `op${T}`, CITY = `oc${T}`, ZONE = `oz${T}`;
const tCity = `ter_ocity-${T}`;
const U = { owner: `own_${T}`, agent: `agt_${T}`, fin: `fin_${T}`, c1: `c1_${T}`, c2: `c2_${T}`, c3: `c3_${T}`, c4: `c4_${T}`, seller: `sel_${T}`, rider: `rid_${T}`,
  dealer: `dea_${T}`, driver: `drv_${T}`, ownerB: `ownB_${T}`, sneaky: `snk_${T}` };
const MS: Record<string, string> = {};
const S: Record<string, any> = {};
const regData = (extra: Record<string, unknown> = {}) => ({ countryCode: CC, ownerMsisdn: MS.owner, territoryIds: [tCity], primaryTerritoryId: tCity, modules: ["logistics", "restaurants"],
  payoutWallet: MS.owner, personal: { fullName: "Chanda Mulenga", nationalId: "222222/10/1", email: "chanda@example.test" },
  business: { legalName: `Northern Partners ${T} Ltd`, tradingName: "Northern Partners", entityType: "company", registrationNumber: `R${T}`, tpin: `9${seq}01`, address: "Plot 9" },
  operatingPlan: "Recruit riders, restaurants and buyers across the city, with a support desk and weekly onboarding days at the markets.", staffing: { staffCount: 5 }, ...extra });
const rev = async (id: string, data: Record<string, unknown>) => { await db.doc(`platformRevenue/${id}`).set(data); return (await db.doc(`platformRevenue/${id}`).get()).data()!; };
const lineOf = async (revId: string) => (await db.collection("franchiseCommissions").where("revenueId", "==", revId).get()).docs.map((d) => d.data())
  .map((l) => [l.kind, l.stream, l.orgId, l.amountNgwee]).sort((a, b) => String(a).localeCompare(String(b)));
const customer = async (uid: string, extra: Record<string, unknown> = {}) => {
  MS[uid] = num();
  await db.doc(`users/${uid}`).set({ fullName: `Customer ${uid.split("_")[0]}`, msisdn: MS[uid], role: "BUYER", countryCode: CC, createdAt: new Date(), ...extra });
};

beforeAll(async () => {
  db = (await import("../src/config")).db;
  F = await import("../src/franchise/admin");
  PT = await import("../src/franchise/partners");
  C = await import("../src/franchise/commissions");
  PO = await import("../src/franchise/partnerOnboarding");
  SU = await import("../src/franchise/succession");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-P" }), { status: 200 })) as typeof fetch, async () => undefined);
  await db.doc(`geoProvinces/${P}`).set({ name: "O Province", slug: P, countryCode: CC, centroid: { lat: -46.5, lng: -26.5 }, isActive: true });
  await db.doc(`geoCities/${CITY}`).set({ provinceId: P, name: "O City", slug: CITY, centroid: { lat: -46.5, lng: -26.5 }, radiusM: 15000, defaultZoom: 12, isActive: true });
  await db.doc(`zones/${ZONE}`).set({ cityId: CITY, name: "O Zone", slug: ZONE, type: "suburb", centroid: { lat: -46.5, lng: -26.5 }, radiusM: 2000, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  for (const key of ["owner", "agent", "fin", "ownerB", "sneaky"] as const) { MS[key] = num(); await db.doc(`users/${U[key]}`).set({ fullName: key === "owner" ? "Chanda Mulenga" : `User ${key}`, msisdn: MS[key], role: "BUYER", countryCode: CC }); }
  for (const [id, scope] of [["cd1", ["country:XO"]], ["cd2", ["country:XO"]], ["cdq", ["country:XQ"]]] as const) await db.doc(`admins/${id}-${T}`).set({ role: "country_director", scope });
  await call(F.admin_country_save, SA({ code: CC, name: "Oland", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "exclusive", ratePct: 16, label: "VAT" },
    policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 7] } }));
  const { moduleComponents } = await import("../src/franchise/modules");
  await call(F.admin_feeRule_save, SA({ countryCode: CC, effectiveFromMs: Date.now() - 1000, fixedByType: { city: 1_500_000, zone: 300_000 }, byMarketCategory: { M: 3_000_000 },
    bundles: [], renewalDiscountPct: 5, components: moduleComponents().map((c) => ({ ...c, price: { mode: "fixed", amount: 250_000 } })) }));
  await call(F.admin_territory_save, SA({ name: `OCity-${T}`, slug: `ocity-${T}`, type: "city", countryCode: CC, areaIds: [`city:${CITY}`], marketCategory: "M", exclusive: true, published: true }));
  await call(PT.admin_franchiseSettings_save, SA({ reservationDays: 14, pilotLimit: 1 }));
  S.tpl = (await call(PT.admin_agreementTemplate_create, SA({ countryCode: CC, standard: true }))).id;
  await call(PT.admin_agreementTemplate_submit, SA({ id: S.tpl }));
  await call(PT.admin_agreementTemplate_approve, SA({ id: S.tpl, counselName: "A. Counsel", counselFirm: "Test & Co", reviewedOn: "2026-12-01" }));
  await call(C.admin_commissionSchedule_save, SA({ countryCode: CC, useRecommended: true }));
  // Partner B: an active partner with a live subscription, created directly (its own onboarding isn't under test here).
  S.orgB = `orgB_${T}`;
  await db.doc(`orgs/${S.orgB}`).set({ kind: "territory_partner", name: "Southern Agents", status: "active", countryCode: CC, ownerUid: U.ownerB, streams: null, modules: null, referral: { code: "PXOBBBBBB" } });
  await db.doc(`orgMembers/${S.orgB}_${U.ownerB}`).set({ orgId: S.orgB, uid: U.ownerB, kind: "territory_partner", role: "owner", territoryIds: [], status: "active" });
  await db.doc(`franchiseSubscriptions/subB_${T}`).set({ partnerOrgId: S.orgB, status: "ACTIVE", territoryIds: [] });
  await db.doc("partnerCodes/PXOBBBBBB").set({ code: "PXOBBBBBB", orgId: S.orgB, staffUid: null, countryCode: CC, status: "active", validUntilMs: null });
});

describe("1–5. GFCC registration, approval and activation", () => {
  it("programme switches default off; only a Super Admin changes them; commission needs attribution", async () => {
    expect((await call(PO.admin_partnerProgramme, as("operations", { countryCode: CC }))).settings).toMatchObject({ attributionEnabled: false, commissionEnabled: false, orphanPolicy: "platform" });
    expect((await errOf(call(PO.admin_partnerProgramme_save, as("operations", { countryCode: CC, settings: { attributionEnabled: true } }))))?.code).toBe("permission-denied");
    expect((await errOf(call(PO.admin_partnerProgramme_save, SA({ countryCode: CC, settings: { commissionEnabled: true } }))))?.message).toMatch(/attribution before/);
    await call(PO.admin_partnerProgramme_save, SA({ countryCode: CC, settings: { attributionEnabled: true, commissionEnabled: true } }));
  });
  it("the owner is picked from active accounts by number or name; their details fill the form (lookup audited)", async () => {
    await db.doc(`users/${U.owner}`).set({ email: "chanda@example.test", location: { address: "Plot 9, Kansenshi" } }, { merge: true });
    await db.doc(`users/${U.owner}/private/kyc`).set({ idType: "NRC", idNumber: "222222/10/1", tpin: null });
    await db.doc(`users/${U.sneaky}`).set({ accountStatus: "SUSPENDED" }, { merge: true });
    const local = `0${MS.owner.slice(4)}`;
    const byNum = await call(PO.admin_partnerOwnerSearch, as("country_director", { q: local.slice(0, 8), countryCode: CC }, "cd1"));
    expect(byNum.users.map((u: any) => u.uid)).toContain(U.owner);
    expect(byNum.users.map((u: any) => u.uid)).not.toContain(U.sneaky);
    expect(JSON.stringify(byNum)).not.toContain("222222");
    expect((await call(PO.admin_partnerOwnerSearch, as("operations", { q: "Chanda Mul", countryCode: CC }))).users[0]).toMatchObject({ uid: U.owner, msisdn: MS.owner });
    expect((await call(PO.admin_partnerOwnerSearch, as("country_director", { q: "Chanda", countryCode: CC }, "cdq"))).users).toEqual([]);
    const o = (await call(PO.admin_partnerOwner, as("country_director", { uid: U.owner }, "cd1"))).owner;
    expect(o).toMatchObject({ msisdn: MS.owner, fullName: "Chanda Mulenga", email: "chanda@example.test", idType: "NRC", idNumber: "222222/10/1", address: "Plot 9, Kansenshi" });
    expect((await errOf(call(PO.admin_partnerOwner, as("country_director", { uid: U.owner }, "cdq"))))?.code).toBe("permission-denied");
    expect((await errOf(call(PO.admin_partnerOwner, as("operations", { uid: U.sneaky }))))?.code).toBe("not-found");
    expect((await errOf(call(PO.admin_partnerOwnerSearch, as("support", { q: "Chanda" }))))?.code).toBe("permission-denied");
    await db.doc(`users/${U.sneaky}`).set({ accountStatus: "ACTIVE" }, { merge: true });
  });
  it("a Country Director registers a draft, then submits; missing fields, bad modules and foreign countries are refused", async () => {
    expect((await errOf(call(PO.admin_partnerRegister, as("country_director", regData(), "cdq"))))?.code).toBe("permission-denied");
    const draft = await call(PO.admin_partnerRegister, as("country_director", regData({ personal: { fullName: "" } }), "cd1"));
    expect(draft.status).toBe("DRAFT");
    S.app = draft.applicationId;
    expect((await errOf(call(PO.admin_partnerRegister, as("country_director", regData({ applicationId: S.app, personal: { fullName: "" }, submit: true }), "cd1"))))?.message).toMatch(/full name/);
    expect((await errOf(call(PO.admin_partnerRegister, as("country_director", regData({ applicationId: S.app, modules: ["restaurant_ops"], submit: true }), "cd1"))))?.message).toMatch(/needs the Restaurants/);
    const r = await call(PO.admin_partnerRegister, as("country_director", regData({ applicationId: S.app, submit: true }), "cd1"));
    expect(r).toMatchObject({ status: "SUBMITTED", applicationId: S.app });
    const app = (await db.doc(`franchiseApplications/${S.app}`).get()).data()!;
    expect(app).toMatchObject({ channel: "gfcc", applicantUid: U.owner, modules: ["logistics", "restaurants"], primaryTerritoryId: tCity });
    expect(app.selection.componentIds.sort()).toEqual(["logistics", "restaurants"]);
    expect((await db.doc(`territoryReservations/${tCity}`).get()).get("applicationId")).toBe(S.app);
  });
  it("the same tax ID can't be registered twice", async () => {
    const e = await errOf(call(PO.admin_partnerRegister, as("country_director", regData({ ownerMsisdn: MS.sneaky, territoryIds: [tCity], submit: true }), "cd2")));
    expect(e?.code).toBe("already-exists");
  });
  it("identity can't be verified until the owner uploads documents from their own account", async () => {
    expect((await errOf(call(PT.admin_partnerApplication_check, as("compliance", { applicationId: S.app, check: "identity", result: "verified" }))))?.message).toMatch(/ID document/);
    expect((await errOf(call(PO.partner_applicationDocuments, user(U.owner, { applicationId: S.app, kyc: { idDocument: `kyc/${U.sneaky}/id.jpg` } }))))?.code).toBe("invalid-argument");
    await call(PO.partner_applicationDocuments, user(U.owner, { applicationId: S.app, kyc: { idDocument: `kyc/${U.owner}/id.jpg`, businessCertificate: `kyc/${U.owner}/pacra.jpg` } }));
    for (const [role, check] of [["compliance", "identity"], ["compliance", "business"], ["operations", "suitability"]])
      await call(PT.admin_partnerApplication_check, as(role, { applicationId: S.app, check, result: "verified" }));
  });
  it("approval in principle: not by whoever registered it, not by another country's director; a Country Director of XO can", async () => {
    expect((await errOf(call(PT.admin_partnerApplication_approve, as("country_director", { applicationId: S.app, templateId: S.tpl }, "cd1"))))?.message).toMatch(/another person/);
    expect((await errOf(call(PT.admin_partnerApplication_approve, as("country_director", { applicationId: S.app, templateId: S.tpl }, "cdq"))))?.message).toMatch(/outside your countries/);
    expect((await errOf(call(PT.admin_partnerApplication_approve, as("operations", { applicationId: S.app, templateId: S.tpl }))))?.code).toBe("permission-denied");
    const r = await call(PT.admin_partnerApplication_approve, as("country_director", { applicationId: S.app, templateId: S.tpl }, "cd2"));
    Object.assign(S, { orgA: r.orgId, agr: r.agreementId });
    const org = (await db.doc(`orgs/${S.orgA}`).get()).data()!;
    expect(org).toMatchObject({ name: "Northern Partners", tradingName: "Northern Partners", payoutMsisdn: MS.owner, status: "onboarding", primaryTerritoryId: tCity });
    const text = (await db.doc(`franchiseAgreements/${S.agr}`).get()).get("text") as string;
    expect(text).toMatch(/Business module licences: Restaurants, Logistics/);
    expect(text).toMatch(/Referral commission:/);
    expect(text).toMatch(/6\.11 Referral commission/);
  });
  it("activation needs the accepted agreement; it locks modules and streams, issues one referral code and is idempotent", async () => {
    expect((await errOf(call(PT.admin_partner_activate, SA({ applicationId: S.app, paymentArrangement: "Agreed to pay on the 30th." }))))?.message).toMatch(/accept the agreement/);
    const hash = (await db.doc(`franchiseAgreements/${S.agr}`).get()).get("contentHash");
    await call(PT.partner_agreementAccept, user(U.owner, { orgId: S.orgA, agreementId: S.agr, contentHash: hash, confirm: true, fullName: "Chanda Mulenga" }));
    const sub = (await db.doc(`franchiseApplications/${S.app}`).get()).get("subscriptionId");
    const inv = (await db.doc(`franchiseSubscriptions/${sub}`).get()).get("currentInvoiceId");
    const pay = await call(PT.partner_payInvoice, user(U.owner, { orgId: S.orgA, subscriptionId: sub, invoiceId: inv, walletMsisdn: MS.owner }));
    expect(await F.onFranchisePayment(pay.reference, true)).toBe("paid");
    const r = await call(PT.admin_partner_activate, SA({ applicationId: S.app }));
    expect((await F.partnerOperatingAccess(S.orgA, tCity)).allowed).toBe(true);
    expect(r.referralCode).toMatch(/^PXO[2-9A-Z]{6}$/);
    expect(r.modules).toEqual(["restaurants", "logistics"]);
    S.codeA = r.referralCode;
    const org = (await db.doc(`orgs/${S.orgA}`).get()).data()!;
    expect(org.streams).toEqual(expect.arrayContaining(["restaurant", "delivery", "parcel", "courier", "mobility", "marketplace", "advertising"]));
    expect(org.streams).not.toContain("automotive");
    expect((await errOf(call(PT.admin_partner_activate, SA({ applicationId: S.app }))))?.code).toBe("failed-precondition");
    const again = await PO.onPartnerActivated(S.orgA, "test");
    expect(again?.code).toBe(S.codeA);
    expect((await db.collection("partnerCodes").where("orgId", "==", S.orgA).get()).size).toBe(1);
    await db.doc(`orgMembers/${S.orgA}_${U.agent}`).set({ orgId: S.orgA, uid: U.agent, kind: "territory_partner", role: "field_agent", territoryIds: [], status: "active" });
    await db.doc(`orgMembers/${S.orgA}_${U.fin}`).set({ orgId: S.orgA, uid: U.fin, kind: "territory_partner", role: "finance", territoryIds: [], status: "active" });
  });
});

describe("8–13. attribution: first touch at account creation, then permanent", () => {
  it("the partner name shows before sign-up; a code links the customer, who sees who supports them", async () => {
    expect(await call(PO.auth_partnerPreview, { data: { code: S.codeA.toLowerCase() } })).toMatchObject({ valid: true, name: "Northern Partners" });
    expect(await call(PO.auth_partnerPreview, { data: { code: "PXOZZZZZZ" } })).toEqual({ valid: false });
    await customer(U.c1);
    expect(await PO.attachPartner(U.c1, { code: S.codeA })).toEqual({ orgId: S.orgA, name: "Northern Partners" });
    expect((await db.doc(`partnerCustomers/${U.c1}`).get()).data()).toMatchObject({ orgId: S.orgA, status: "active", method: "code" });
    expect(await call(PO.me_partner, user(U.c1))).toMatchObject({ linked: true, partner: { name: "Northern Partners" } });
  });
  it("a later code or scan is ignored and logged; the original record never changes", async () => {
    expect(await PO.attachPartner(U.c1, { code: "PXOBBBBBB" })).toBeNull();
    expect((await db.doc(`partnerAttributions/${U.c1}`).get()).get("orgId")).toBe(S.orgA);
    const sig = await db.collection("partnerSignals").where("uid", "==", U.c1).get();
    expect(sig.docs.map((d) => d.get("result"))).toContain("already_linked");
    expect((await errOf(call(PO.me_partnerClaim, user(U.c1, { code: "PXOBBBBBB" }))))?.message).toMatch(/already connected/);
  });
  it("a typed code beats a link opened earlier (from the /p/ page and install referrer)", async () => {
    const res: any = { set() { return res; }, status(c: number) { res.code = c; return res; }, send(b: string) { res.body = b; return res; } };
    await (PO.partner_link as any)({ path: `/p/${S.codeA}`, headers: {}, query: {} }, res);
    expect(res.code).toBe(200);
    expect(res.body).toMatch(/Northern Partners/);
    const token = decodeURIComponent(/referrer=([^"&]+)/.exec(res.body)![1]).match(/gref=(p_[A-Za-z0-9_-]+)/)![1];
    await customer(U.c2);
    expect((await PO.attachPartner(U.c2, { code: "PXOBBBBBB", token }))?.orgId).toBe(S.orgB);
    await customer(U.c3);
    expect((await PO.attachPartner(U.c3, { token }))?.orgId).toBe(S.orgA);
    expect((await db.doc(`partnerClicks/${token}`).get()).get("usedBy")).toBe(U.c3);
  });
  it("the partner's own team, a suspended partner and a switched-off country never link", async () => {
    expect(await PO.attachPartner(U.agent, { code: S.codeA })).toBeNull();
    await db.doc(`orgs/${S.orgB}`).update({ status: "suspended" });
    await customer(U.c4);
    expect(await PO.attachPartner(U.c4, { code: "PXOBBBBBB" })).toBeNull();
    await db.doc(`orgs/${S.orgB}`).update({ status: "active" });
    await call(PO.admin_partnerProgramme_save, SA({ countryCode: CC, settings: { attributionEnabled: false, commissionEnabled: false } }));
    expect(await PO.attachPartner(U.c4, { code: S.codeA })).toBeNull();
    await call(PO.admin_partnerProgramme_save, SA({ countryCode: CC, settings: { attributionEnabled: true, commissionEnabled: true } }));
  });
  it("a late code works inside the window and before a first transaction only", async () => {
    expect(await call(PO.me_partnerClaim, user(U.c4, { code: S.codeA }))).toMatchObject({ ok: true, partner: "Northern Partners" });
    expect((await db.doc(`partnerCustomers/${U.c4}`).get()).get("method")).toBe("late_claim");
    await customer(U.sneaky + "x");
    await db.collection("franchiseRevenueEvents").add({ customerUids: [U.sneaky + "x"], amountNgwee: 1 });
    expect((await errOf(call(PO.me_partnerClaim, user(U.sneaky + "x", { code: S.codeA }))))?.message).toMatch(/first transaction/);
    await customer(`old_${T}`, { createdAt: new Date(Date.now() - 80 * 3_600_000) });
    expect((await errOf(call(PO.me_partnerClaim, user(`old_${T}`, { code: S.codeA }))))?.message).toMatch(/72 hours/);
  });
  it("end to end: a Zambian sign-up with a partner code links the new account", async () => {
    const zm = `ozm_${T}`;
    await db.doc(`orgs/${zm}`).set({ kind: "territory_partner", name: "Lusaka Test Partner", status: "active", countryCode: "ZM", ownerUid: `zmown_${T}`, streams: null });
    await db.doc("partnerCodes/PZM9TESTX").set({ code: "PZM9TESTX", orgId: zm, staffUid: null, countryCode: "ZM", status: "active" });
    const before = (await db.doc("franchiseConfig/partnerProgramme_ZM").get()).data() ?? null;
    await db.doc("franchiseConfig/partnerProgramme_ZM").set({ attributionEnabled: true, commissionEnabled: false });
    try {
      const A = await import("../src/auth");
      const m = num(), token = randomBytes(16).toString("hex");
      const { Timestamp } = await import("firebase-admin/firestore");
      await db.doc(`otp/${m}`).set({ verified: true, tokenHash: createHash("sha256").update(token).digest("hex"), tokenExpiresAt: Timestamp.fromMillis(Date.now() + 3_600_000) });
      const r = await (A.auth_register as any).run({ data: { role: "BUYER", msisdn: m, pin: "24680", otpToken: token, referralCode: "pzm-9testx",
        questions: [{ questionId: "q_mother_maiden_name", answer: "mango" }, { questionId: "q_first_school", answer: "lusaka" }, { questionId: "q_favourite_dish", answer: "nshima" }],
        profile: { fullName: "Partner Buyer", idType: "NRC", idNumber: `${String(300000 + seq).slice(0, 6)}/11/1` } }, rawRequest: { ip: "1.2.3.4", headers: {} } });
      expect((await db.doc(`partnerCustomers/${r.uid}`).get()).get("orgId")).toBe(zm);
    } finally {
      if (before) await db.doc("franchiseConfig/partnerProgramme_ZM").set(before); else await db.doc("franchiseConfig/partnerProgramme_ZM").delete();
    }
  });
});

describe("6–7, 14–16. referral commission: modules, payer, precedence", () => {
  const GEO = { lat: -46.5, lng: -26.5 };
  it("each fee goes to the payer's partner; a referral line replaces the territory line (one share per revenue line)", async () => {
    await customer(U.seller); await customer(U.rider);
    await PO.attachPartner(U.seller, { code: "PXOBBBBBB" });
    await PO.attachPartner(U.rider, { code: S.codeA });
    await db.doc(`orders/o1_${T}`).set({ buyerUid: U.c1, sellerUid: U.seller, riderUid: U.rider, pickupGeo: GEO, state: "COMPLETED" });
    const id = `rev_o1_${T}`;
    expect(await C.processRevenue(id, await rev(id, { source: "order_rider_fees", kind: "order", orderId: `o1_${T}`, countryCode: CC, amountNgwee: 10_000, breakdown: { seller_platform_fee: 4_000 } }))).toBe("earned");
    expect(await lineOf(id)).toEqual([["referral", "delivery", S.orgA, 1200], ["referral", "marketplace", S.orgB, 800]]);
    const ev = (await db.doc(`franchiseRevenueEvents/${id}`).get()).data()!;
    expect(ev.customerUids.sort()).toEqual([U.c1, U.rider, U.seller].sort());
    expect(await C.processRevenue(id, ev)).toBe("duplicate");
  });
  it("the territory partner keeps its configured share of a referred line; referral rates are per stream", async () => {
    await call(C.admin_commissionSchedule_save, SA({ countryCode: CC, useRecommended: false, ratesPct: { marketplace: 20, restaurant: 20, restaurant_ops: 20, delivery: 20, parcel: 20, courier: 20, mobility: 20, automotive: 20, advertising: 20 },
      referralRatesPct: { marketplace: 30 }, territoryShareWhenReferredPct: 50 }));
    await db.doc(`orders/o2_${T}`).set({ buyerUid: U.c1, sellerUid: U.seller, riderUid: null, pickupGeo: GEO, state: "COMPLETED" });
    const id = `rev_o2_${T}`;
    await C.processRevenue(id, await rev(id, { source: "order_rider_fees", kind: "order", orderId: `o2_${T}`, countryCode: CC, amountNgwee: 10_000, breakdown: { seller_platform_fee: 4_000 } }));
    expect(await lineOf(id)).toEqual([["referral", "marketplace", S.orgB, 1200], ["territory", "delivery", S.orgA, 1200], ["territory", "marketplace", S.orgA, 400]]);
    const reduced = (await db.collection("franchiseCommissions").where("revenueId", "==", id).where("kind", "==", "territory").get()).docs.find((d) => d.get("stream") === "marketplace")!;
    expect(reduced.data()).toMatchObject({ reducedFromNgwee: 800, reducedForOrgId: S.orgB });
  });
  it("modules gate referral: rides earn under Logistics, vehicle sales don't without Automotive", async () => {
    await customer(U.driver); await customer(U.dealer);
    await PO.attachPartner(U.driver, { code: S.codeA });
    await PO.attachPartner(U.dealer, { code: S.codeA });
    await db.doc(`trips/t1_${T}`).set({ passengerUid: U.c2, riderUid: U.driver, status: "COMPLETED" });
    await C.processRevenue(`rev_t1_${T}`, await rev(`rev_t1_${T}`, { source: "trip_fees", kind: "trip", orderId: `t1_${T}`, countryCode: CC, amountNgwee: 5_000 }));
    expect(await lineOf(`rev_t1_${T}`)).toEqual([["referral", "mobility", S.orgA, 1000]]);
    await db.doc(`vehicleOrders/v1_${T}`).set({ buyerUid: U.c3, dealerUid: U.dealer, status: "COMPLETED" });
    await C.processRevenue(`rev_v1_${T}`, await rev(`rev_v1_${T}`, { source: "vehicle_sales", kind: "vehicle", orderId: `v1_${T}`, countryCode: CC, amountNgwee: 90_000 }));
    expect(await lineOf(`rev_v1_${T}`)).toEqual([]);
  });
  it("a suspended referral partner earns nothing and nothing is back-paid; the territory line returns", async () => {
    await db.doc(`orgs/${S.orgB}`).update({ status: "suspended" });
    await db.doc(`orders/o3_${T}`).set({ buyerUid: U.c1, sellerUid: U.seller, riderUid: null, pickupGeo: GEO, state: "COMPLETED" });
    await C.processRevenue(`rev_o3_${T}`, await rev(`rev_o3_${T}`, { source: "order_rider_fees", kind: "order", orderId: `o3_${T}`, countryCode: CC, amountNgwee: 10_000, breakdown: { seller_platform_fee: 4_000 } }));
    expect(await lineOf(`rev_o3_${T}`)).toEqual([["territory", "delivery", S.orgA, 1200], ["territory", "marketplace", S.orgA, 800]]);
    await db.doc(`orgs/${S.orgB}`).update({ status: "active" });
  });
  it("referral lines follow the same refund reversal as territory lines", async () => {
    await C.reverseSource(`o1_${T}`, 1, "Refunded", `refund_o1_${T}`);
    const l = (await db.doc(`franchiseCommissions/rev_o1_${T}_r_delivery`).get()).data()!;
    expect(l).toMatchObject({ status: "reversed", reversedNgwee: 1200 });
  });
});

describe("17–20. partner dashboard isolation", () => {
  it("owner sees only its own customers, names with masked phones; no other partner's customer appears", async () => {
    const r = await call(PO.partner_customers, user(U.owner, { orgId: S.orgA }));
    const uids = r.customers.map((c: any) => c.uid);
    expect(uids).toEqual(expect.arrayContaining([U.c1, U.c3, U.c4, U.rider, U.driver, U.dealer]));
    expect(uids).not.toContain(U.c2);
    expect(uids).not.toContain(U.seller);
    expect(r.customers[0].phone).toMatch(/^•+\d{3}$/);
    expect(JSON.stringify(r)).not.toContain(MS[U.c1]);
  });
  it("another partner's id gets nothing; another partner's customer can't be opened", async () => {
    expect((await errOf(call(PO.partner_customers, user(U.owner, { orgId: S.orgB }))))?.code).toBe("permission-denied");
    expect((await errOf(call(PO.partner_customerActivity, user(U.owner, { orgId: S.orgA, uid: U.seller }))))?.code).toBe("not-found");
    const act = await call(PO.partner_customerActivity, user(U.owner, { orgId: S.orgA, uid: U.driver }));
    expect(act.activity[0]).toMatchObject({ stream: "mobility", amountNgwee: 1000 });
  });
  it("finance sees counts only; a field agent sees only customers they onboarded and gets their own sub-code", async () => {
    const fin = await call(PO.partner_customers, user(U.fin, { orgId: S.orgA }));
    expect(fin.customers).toEqual([]);
    expect(fin.total).toBeGreaterThanOrEqual(6);
    const kit = await call(PO.partner_referralKit, user(U.agent, { orgId: S.orgA }));
    expect(kit.mine.code.startsWith(S.codeA)).toBe(true);
    expect(kit.link).toBe(`https://mabala-f2d65.web.app/p/${S.codeA}`);
    await customer(`ag1_${T}`);
    await PO.attachPartner(`ag1_${T}`, { code: kit.mine.code });
    const mine = await call(PO.partner_customers, user(U.agent, { orgId: S.orgA }));
    expect(mine.customers.map((c: any) => c.uid)).toEqual([`ag1_${T}`]);
  });
});

describe("transfers, review and exit", () => {
  it("a fraud correction moves the customer from the effective date and reverses the old partner's unreleased lines", async () => {
    const r = await call(PO.admin_partnerCustomers_transfer, SA({ type: "correction", uids: [U.driver], toOrgId: S.orgB, reason: "Signed up with the wrong partner's code", evidence: "Agent statement", fraud: true }));
    expect(r).toMatchObject({ moved: 1, reversedNgwee: 1000 });
    expect((await db.doc(`partnerCustomers/${U.driver}`).get()).data()).toMatchObject({ orgId: S.orgB, formerOrgIds: [S.orgA] });
    expect((await db.doc(`partnerAttributions/${U.driver}`).get()).get("orgId")).toBe(S.orgA);
    expect((await errOf(call(PO.admin_partnerCustomers_transfer, as("operations", { type: "portfolio", fromOrgId: S.orgA, toOrgId: S.orgB, reason: "Not allowed here" }))))?.code).toBe("permission-denied");
  });
  it("an exited partner's codes stop working and its customers follow the orphan policy (platform)", async () => {
    await call(SU.admin_partnerOrg_setStatus, SA({ orgId: S.orgA, status: "exited", reason: "Partner left the programme by agreement" }));
    expect((await db.doc(`partnerCodes/${S.codeA}`).get()).get("status")).toBe("retired");
    expect((await db.doc(`partnerCustomers/${U.c1}`).get()).data()).toMatchObject({ orgId: null, status: "unassigned" });
    expect(await call(PO.me_partner, user(U.c1))).toMatchObject({ linked: false });
    expect(await call(PO.auth_partnerPreview, { data: { code: S.codeA } })).toEqual({ valid: false });
  });
});
