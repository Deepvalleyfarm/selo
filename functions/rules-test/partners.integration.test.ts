/**
 * Franchise Phases 5–6 on the Firestore emulator — acceptance tests 53–63.
 * 53 application, KYC paths, reservation, checks, approval in principle; 54 templates (outline → counsel text → review → pilot);
 * 55 electronic acceptance evidence, no edits, variations; 56 counsel approval, pilot limit; activation (payment or arrangement);
 * 57–58 partner staff isolation and role limits; 59 territory commission + parent override; 60 only platform revenue earns;
 * 61 holds and proportional reversals; 62 approvals, payouts via Lipila, idempotent callbacks; 63 platformRevenue never changes,
 * commission reconciliation independent of the subscription ledger.
 * Uses its own test country (XT) so it can run alongside the Phase 4 suite.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let F: typeof import("../src/franchise/admin");
let PT: typeof import("../src/franchise/partners");
let C: typeof import("../src/franchise/commissions");
const T = Date.now().toString(36);
const DAY = 86_400_000;
const CC = "XT";
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const as = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const SA = (data: Record<string, unknown> = {}) => as("super_admin", data);
const user = (uid: string, data: Record<string, unknown> = {}, authAgeS = 10) =>
  ({ data, auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000) - authAgeS } }, rawRequest: { ip: "10.0.0.2", headers: { "user-agent": "vitest" } } });
const num = (k: number) => `+26097${String(Date.now() % 1e6).padStart(6, "0")}${k}`;
const P = `xp${T}`, CITY = `xc${T}`, ZONE = `xz${T}`;
const tCity = `ter_xcity-${T}`, tZone = `ter_xzone-${T}`;
const U = { applicant: `app_${T}`, rival: `rival_${T}`, mgr: `mgr_${T}`, agent: `agent_${T}`, fin: `fin_${T}`, owner2: `own2_${T}` };
const MS: Record<string, string> = {};
const S: Record<string, any> = {};
const sent: any[] = [];
const goodApp = (extra: Record<string, unknown> = {}) => ({ territoryIds: [tCity], personal: { fullName: "Mwila  Banda", nationalId: "123456/10/1" },
  business: { legalName: `Copperbelt Territory ${T} Ltd`, registrationNumber: "120240001", tpin: "1001234567", address: "Plot 1, Test Road" },
  kyc: { idDocument: `kyc/${U.applicant}/id.jpg`, selfie: `kyc/${U.applicant}/selfie.jpg`, businessCertificate: `kyc/${U.applicant}/pacra.jpg` },
  operatingPlan: "We will recruit 20 riders and 40 sellers in the first quarter, run a support desk and onboarding days at the markets.", staffing: { staffCount: 6 }, ...extra });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  F = await import("../src/franchise/admin");
  PT = await import("../src/franchise/partners");
  C = await import("../src/franchise/commissions");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (_u: any, init: any) => { sent.push(JSON.parse(String(init?.body ?? "{}"))); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-P" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  await db.doc(`geoProvinces/${P}`).set({ name: "Test Province", slug: P, countryCode: CC, centroid: { lat: -44.5, lng: -24.5 }, isActive: true });
  await db.doc(`geoCities/${CITY}`).set({ provinceId: P, name: "Test City", slug: CITY, centroid: { lat: -44.5, lng: -24.5 }, radiusM: 15000, defaultZoom: 12, isActive: true });
  await db.doc(`zones/${ZONE}`).set({ cityId: CITY, name: "Test Zone", slug: ZONE, type: "suburb", centroid: { lat: -44.5, lng: -24.5 }, radiusM: 2000, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  let k = 0;
  for (const [key, uid] of Object.entries(U)) { MS[key] = num(k++); await db.doc(`users/${uid}`).set({ fullName: key === "applicant" ? "Mwila Banda" : `User ${key}`, msisdn: MS[key], role: "BUYER" }); }
  await call(F.admin_country_save, SA({ code: CC, name: "Testland", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "exclusive", ratePct: 16, label: "VAT" },
    policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 7] } }));
  await call(F.admin_feeRule_save, SA({ countryCode: CC, effectiveFromMs: Date.now() - 1000, fixedByType: { city: 1_500_000, zone: 300_000, province: 6_000_000, country: 15_000_000 },
    byMarketCategory: { S: 1_500_000, M: 3_000_000, L: 6_000_000, XL: 15_000_000 }, bundles: [{ minTerritories: 3, discountPct: 10 }], renewalDiscountPct: 5 }));
  await call(F.admin_territory_save, SA({ name: `XCity-${T}`, slug: `xcity-${T}`, type: "city", countryCode: CC, areaIds: [`city:${CITY}`], marketCategory: "M", exclusive: true, published: true, publishFee: true }));
  await call(F.admin_territory_save, SA({ name: `XZone-${T}`, slug: `xzone-${T}`, type: "zone", countryCode: CC, areaIds: [`zone:${ZONE}`], parentTerritoryId: tCity,
    subordinatePolicy: "charged_separately", exclusive: true, published: true }));
  await call(PT.admin_franchiseSettings_save, SA({ reservationDays: 14, pilotLimit: 1 }));
});

describe("53. application, KYC and approval in principle", () => {
  it("published territories show with the indicative fee; documents must come from the applicant's own folder", async () => {
    const pub = await call(PT.partner_publicTerritories, { data: {} });
    expect(pub.territories.find((t: any) => t.id === tCity)).toMatchObject({ exclusive: true });
    const e = await errOf(call(PT.partner_applicationSubmit, user(U.applicant, goodApp({ kyc: { idDocument: `kyc/${U.rival}/id.jpg`, businessCertificate: `kyc/${U.applicant}/c.jpg` } }))));
    expect(e?.code).toBe("invalid-argument");
    expect((await errOf(call(PT.partner_applicationSubmit, user(U.applicant, goodApp({ operatingPlan: "short" })))))?.message).toMatch(/operating plan/);
  });
  it("submitting reserves the exclusive territory; a second applicant can't take it", async () => {
    const r = await call(PT.partner_applicationSubmit, user(U.applicant, goodApp()));
    S.app = r.applicationId;
    expect((await db.doc(`territoryReservations/${tCity}`).get()).get("applicationId")).toBe(S.app);
    const e = await errOf(call(PT.partner_applicationSubmit, user(U.rival, { ...goodApp(), kyc: { idDocument: `kyc/${U.rival}/id.jpg`, businessCertificate: `kyc/${U.rival}/c.jpg` } })));
    expect(e).not.toBeNull();
    expect((await errOf(call(PT.partner_applicationSubmit, user(U.applicant, goodApp()))))?.code).toBe("already-exists");
  });
  it("checks belong to the right team; approval needs every check verified", async () => {
    expect((await errOf(call(PT.admin_partnerApplication_check, as("operations", { applicationId: S.app, check: "identity", result: "verified" }))))?.code).toBe("permission-denied");
    expect((await errOf(call(PT.admin_partnerApplication_check, as("compliance", { applicationId: S.app, check: "suitability", result: "verified" }))))?.code).toBe("permission-denied");
    await call(PT.admin_partnerApplication_requestInfo, as("compliance", { applicationId: S.app, message: "Please send your PACRA printout." }));
    const mine = await call(PT.partner_applicationMine, user(U.applicant));
    const ir = mine.applications[0].infoRequests[0];
    await call(PT.partner_applicationRespond, user(U.applicant, { applicationId: S.app, infoRequestId: ir.id, response: "Uploaded.", files: [`kyc/${U.applicant}/pacra2.jpg`] }));
    await call(PT.admin_partnerApplication_check, as("compliance", { applicationId: S.app, check: "identity", result: "verified" }));
    await call(PT.admin_partnerApplication_check, as("compliance", { applicationId: S.app, check: "business", result: "verified" }));
    expect((await errOf(call(PT.admin_partnerApplication_approve, SA({ applicationId: S.app, templateId: "x" }))))?.message).toMatch(/suitability/);
    await call(PT.admin_partnerApplication_check, as("operations", { applicationId: S.app, check: "suitability", result: "verified" }));
  });
});

describe("54. agreement templates", () => {
  it("a new template never collides with an existing one (a draft kept at v2 after v1 was removed)", async () => {
    const C2 = "XQ";
    await db.doc(`franchiseAgreementTemplates/${C2.toLowerCase()}_v2`).set({ countryCode: C2, version: `${C2}-2`, title: "Old", sections: [], status: "draft", createdAtMs: 1 });
    const r = await call(PT.admin_agreementTemplate_create, SA({ countryCode: C2 }));
    expect(r.id).toBe(`${C2.toLowerCase()}_v3`);
    expect((await call(PT.admin_agreementTemplate_create, SA({ countryCode: C2 }))).id).toBe(`${C2.toLowerCase()}_v4`);
  });
  it("an outline with counsel placeholders can't be sent for review or issued", async () => {
    S.tpl = (await call(PT.admin_agreementTemplate_create, SA({ countryCode: CC }))).id;
    expect((await errOf(call(PT.admin_agreementTemplate_submit, SA({ id: S.tpl }))))?.code).toBe("failed-precondition");
    expect((await errOf(call(PT.admin_partnerApplication_approve, SA({ applicationId: S.app, templateId: S.tpl }))))?.message).toMatch(/approved template/);
  });
  it("complete text locks on submission; a template in legal review can be issued to the pilot only", async () => {
    const t = (await call(PT.admin_agreementTemplates, SA())).templates.find((x: any) => x.id === S.tpl);
    const sections = t.sections.map((s: any) => ({ ...s, body: `Draft clause for ${s.heading}, prepared for counsel's review.` }));
    expect((await call(PT.admin_agreementTemplate_save, SA({ id: S.tpl, sections }))).problems).toEqual([]);
    await call(PT.admin_agreementTemplate_submit, SA({ id: S.tpl }));
    expect((await errOf(call(PT.admin_agreementTemplate_save, SA({ id: S.tpl, sections }))))?.code).toBe("failed-precondition");
    const r = await call(PT.admin_partnerApplication_approve, SA({ applicationId: S.app, templateId: S.tpl }));
    Object.assign(S, { org: r.orgId, sub: r.subscriptionId, agr: r.agreementId });
    expect(r.pilot).toBe(true);
    const a = (await db.doc(`franchiseAgreements/${S.agr}`).get()).data()!;
    expect(a.text).toMatch(/PENDING LEGAL REVIEW/);
    expect(a.text).toMatch(/refund/i);
    expect(a.status).toBe("ISSUED");
    expect((await db.doc(`orgs/${S.org}`).get()).get("status")).toBe("onboarding");
    expect((await F.partnerOperatingAccess(S.org, tCity)).allowed).toBe(false);
  });
  it("the standard draft starts complete and can go straight to legal review", async () => {
    const id = (await call(PT.admin_agreementTemplate_create, SA({ countryCode: "XR", standard: true }))).id;
    const t = (await db.doc(`franchiseAgreementTemplates/${id}`).get()).data()!;
    expect(t.source).toBe("standard_draft");
    expect(t.sections.length).toBeGreaterThan(10);
    await call(PT.admin_agreementTemplate_submit, SA({ id }));
    expect((await db.doc(`franchiseAgreementTemplates/${id}`).get()).get("status")).toBe("pending_legal_review");
  });
  it("Word copies: the exact issued text with its fingerprint; a partner only gets its own", async () => {
    const r = await call(PT.admin_agreement_docx, SA({ agreementId: S.agr }));
    expect(r.filename).toMatch(/\.docx$/);
    const bytes = Buffer.from(r.base64, "base64");
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    const { agreementParagraphs } = await import("../src/franchise/agreementDocx");
    const a = (await db.doc(`franchiseAgreements/${S.agr}`).get()).data()!;
    expect(agreementParagraphs(a.text).length).toBeGreaterThan(5);
    const tpl = await call(PT.admin_agreement_docx, SA({ templateId: S.tpl }));
    expect(tpl.filename).toMatch(/template/);
    expect((await errOf(call(PT.admin_agreement_docx, as("analyst", { agreementId: S.agr }))))?.code).toBe("permission-denied");
    expect((await errOf(call(PT.partner_agreement_docx, user(U.rival, { orgId: S.org, agreementId: S.agr }))))).not.toBeNull();
    const own = await call(PT.partner_agreement_docx, user(U.applicant, { orgId: S.org, agreementId: S.agr }));
    expect(own.base64).toBe(r.base64);
  });
  it("emailing needs an email provider; each attempt is logged on the agreement", async () => {
    expect((await errOf(call(PT.admin_agreement_email, SA({ agreementId: S.agr, to: ["not-an-address"] }))))?.code).toBe("invalid-argument");
    const e = await errOf(call(PT.admin_agreement_email, SA({ agreementId: S.agr, to: ["partner@example.com"] })));
    expect(e?.message).toMatch(/Email isn't set up/);
    const log = await db.collection(`franchiseAgreements/${S.agr}/emails`).get();
    expect(log.docs.map((d) => d.data())).toEqual([expect.objectContaining({ to: ["p•••@example.com"], ok: false })]);
  });
  it("the subscription invoice carries VAT on top", async () => {
    const s = (await db.doc(`franchiseSubscriptions/${S.sub}`).get()).data()!;
    const inv = (await db.doc(`franchiseSubscriptions/${S.sub}/invoices/${s.currentInvoiceId}`).get()).data()!;
    S.inv = s.currentInvoiceId;
    expect(inv.netNgwee).toBe(3_000_000);
    expect(inv.taxNgwee).toBe(480_000);
    expect(inv.totalNgwee).toBe(3_480_000);
  });
});

describe("55. electronic acceptance", () => {
  it("can't pay before accepting; wrong name, stale sign-in or changed text are refused", async () => {
    expect((await errOf(call(PT.partner_payInvoice, user(U.applicant, { orgId: S.org, subscriptionId: S.sub, invoiceId: S.inv, walletMsisdn: MS.applicant }))))?.message).toMatch(/Accept the agreement/);
    const a = (await db.doc(`franchiseAgreements/${S.agr}`).get()).data()!;
    S.hash = a.contentHash;
    const base = { orgId: S.org, agreementId: S.agr, contentHash: S.hash, confirm: true };
    expect((await errOf(call(PT.partner_agreementAccept, user(U.applicant, { ...base, fullName: "Someone Else" }))))?.code).toBe("invalid-argument");
    expect((await errOf(call(PT.partner_agreementAccept, user(U.applicant, { ...base, fullName: "Mwila Banda" }, 3600))))?.code).toBe("unauthenticated");
    expect((await errOf(call(PT.partner_agreementAccept, user(U.applicant, { ...base, fullName: "Mwila Banda", contentHash: "0".repeat(64) }))))?.code).toBe("failed-precondition");
  });
  it("acceptance stores create-only evidence; agreements are never edited", async () => {
    await call(PT.partner_agreementAccept, user(U.applicant, { orgId: S.org, agreementId: S.agr, contentHash: S.hash, confirm: true, fullName: "mwila banda" }));
    const ev = (await db.doc(`franchiseAgreements/${S.agr}/evidence/acceptance`).get()).data()!;
    expect(ev).toMatchObject({ contentHash: S.hash, uid: U.applicant, ip: "10.0.0.2", userAgent: "vitest" });
    expect((await errOf(call(PT.partner_agreementAccept, user(U.applicant, { orgId: S.org, agreementId: S.agr, contentHash: S.hash, confirm: true, fullName: "Mwila Banda" }))))?.code).toBe("failed-precondition");
    expect((await errOf(call(PT.admin_agreement_edit, SA({ agreementId: S.agr }))))?.code).toBe("failed-precondition");
    expect((await call(PT.admin_agreement, as("compliance", { agreementId: S.agr }))).hashMatches).toBe(true);
    expect((await db.doc(`franchiseApplications/${S.app}`).get()).get("status")).toBe("AGREEMENT_ACCEPTED");
  });
});

describe("56. counsel approval, pilot limit and activation", () => {
  it("the pilot is limited; counsel approval needs a name and date", async () => {
    const r = await call(PT.admin_partnerOrg_create, SA({ name: `Zone Ops ${T}`, ownerMsisdn: MS.owner2, countryCode: CC }));
    S.org2 = r.orgId;
    expect((await errOf(call(PT.admin_agreement_issue, SA({ orgId: S.org2, territoryIds: [tZone], templateId: S.tpl }))))?.message).toMatch(/pilot is full/);
    expect((await errOf(call(PT.admin_agreementTemplate_approve, SA({ id: S.tpl, counselName: "" }))))?.code).toBe("invalid-argument");
    await call(PT.admin_agreementTemplate_approve, SA({ id: S.tpl, counselName: "A. Counsel", counselFirm: "Test & Co", reviewedOn: "2026-12-01" }));
    S.agr2 = (await call(PT.admin_agreement_issue, SA({ orgId: S.org2, territoryIds: [tZone], templateId: S.tpl }))).id;
    const a2 = (await db.doc(`franchiseAgreements/${S.agr2}`).get()).data()!;
    expect(a2.pilot).toBe(false);
    expect(a2.text).not.toMatch(/PENDING LEGAL REVIEW/);
  });
  it("activation needs payment or a recorded arrangement; then the partner operates the territory", async () => {
    expect((await errOf(call(PT.admin_partner_activate, SA({ applicationId: S.app }))))?.message).toMatch(/isn't paid/);
    const pay = await call(PT.partner_payInvoice, user(U.applicant, { orgId: S.org, subscriptionId: S.sub, invoiceId: S.inv, walletMsisdn: MS.applicant }));
    expect(await F.onFranchisePayment(pay.reference, true)).toBe("paid");
    await call(PT.admin_partner_activate, SA({ applicationId: S.app }));
    expect((await db.doc(`orgs/${S.org}`).get()).get("status")).toBe("active");
    expect((await db.doc(`franchiseAgreements/${S.agr}`).get()).get("status")).toBe("ACTIVE");
    expect((await F.partnerOperatingAccess(S.org, tCity)).allowed).toBe(true);
    expect((await db.doc(`territoryReservations/${tCity}`).get()).exists).toBe(false);
  });
  it("second partner (interim) runs the zone inside the city", async () => {
    await call(PT.partner_agreementAccept, user(U.owner2, { orgId: S.org2, agreementId: S.agr2, contentHash: (await db.doc(`franchiseAgreements/${S.agr2}`).get()).get("contentHash"), confirm: true, fullName: "User owner2" }));
    await F.assignTerritory("test", tZone, "partner", S.org2, "Interim partner");
    await db.doc(`franchiseSubscriptions/sub2_${T}`).set({ partnerOrgId: S.org2, territoryIds: [tZone], countryCode: CC, status: "ACTIVE", annualNgwee: 348_000, paidNgwee: 348_000 });
    expect((await F.partnerOperatingAccess(S.org2, tZone)).allowed).toBe(true);
  });
});

describe("57–58. partner staff", () => {
  it("owner adds staff; nobody grants above their own role or outside their territories", async () => {
    await call(PT.partner_teamSave, user(U.applicant, { orgId: S.org, msisdn: MS.mgr, role: "manager", territoryIds: [tCity] }));
    await call(PT.partner_teamSave, user(U.applicant, { orgId: S.org, msisdn: MS.fin, role: "finance", territoryIds: [tCity] }));
    expect((await errOf(call(PT.partner_teamSave, user(U.mgr, { orgId: S.org, msisdn: MS.agent, role: "manager", territoryIds: [tCity] }))))?.code).toBe("permission-denied");
    expect((await errOf(call(PT.partner_teamSave, user(U.mgr, { orgId: S.org, msisdn: MS.agent, role: "field_agent", territoryIds: [tZone] }))))?.message).toMatch(/territories you hold/);
    await call(PT.partner_teamSave, user(U.mgr, { orgId: S.org, msisdn: MS.agent, role: "field_agent", territoryIds: [tCity] }));
    expect((await errOf(call(PT.partner_teamRemove, user(U.mgr, { orgId: S.org, uid: U.applicant }))))?.code).toBe("permission-denied");
  });
  it("each person sees only their own organisation and their role's functions", async () => {
    expect((await errOf(call(PT.partner_overview, user(U.owner2, { orgId: S.org }))))?.code).toBe("permission-denied");
    expect((await errOf(call(C.partner_earnings, user(U.agent, { orgId: S.org }))))?.code).toBe("permission-denied");
    expect((await errOf(call(PT.partner_team, user(U.fin, { orgId: S.org }))))?.code).toBe("permission-denied");
    const o = await call(PT.partner_overview, user(U.agent, { orgId: S.org }));
    expect(o.earnings).toBeUndefined();
    expect(o.territories.map((t: any) => t.id)).toEqual([tCity]);
  });
});

const order = async (id: string, state = "COMPLETED") => db.doc(`orders/${id}`).set({ state, pickupGeo: { lat: -44.5, lng: -24.5 }, totalNgwee: 50_000 });
const rev = async (id: string, data: Record<string, unknown>) => { await db.doc(`platformRevenue/${id}`).set(data); return (await db.doc(`platformRevenue/${id}`).get()).data()!; };
const earnings = async (org: string) => (await db.doc(`partnerEarnings/${org}`).get()).data() ?? {};

describe("59–60. commissions and overrides from platform revenue only", () => {
  it("no schedule, no commission; the recommended schedule applies with one click", async () => {
    expect((await errOf(call(C.admin_commissionSchedule_save, as("finance", { countryCode: CC, useRecommended: true }))))?.code).toBe("permission-denied");
    S.sched = (await call(C.admin_commissionSchedule_save, SA({ countryCode: CC, useRecommended: true }))).id;
    const s = await C.currentSchedule(CC);
    expect(s).toMatchObject({ id: S.sched, holdDays: 14, parentOverridePct: 10 });
    expect(s!.ratesPct.marketplace).toBe(20);
  });
  it("the zone partner earns 20%; the city partner earns a 10% override paid by the platform; re-processing is a no-op", async () => {
    await order(`o1_${T}`);
    const r = await rev(`rev_o1_${T}`, { source: "order_fees", orderId: `o1_${T}`, amountNgwee: 10_000 });
    expect(await C.processRevenue(`rev_o1_${T}`, r)).toBe("earned");
    expect(await C.processRevenue(`rev_o1_${T}`, r)).toBe("duplicate");
    const lines = (await db.collection("franchiseCommissions").where("revenueId", "==", `rev_o1_${T}`).get()).docs.map((d) => d.data());
    expect(lines.map((l) => [l.kind, l.orgId, l.amountNgwee]).sort()).toEqual([["parent_override", S.org, 1000], ["territory", S.org2, 2000]]);
    expect((await earnings(S.org2)).pendingNgwee).toBe(2000);
    expect((await earnings(S.org)).pendingNgwee).toBe(1000);
    const ev = (await db.doc(`franchiseRevenueEvents/rev_o1_${T}`).get()).data()!;
    expect(ev).toMatchObject({ territoryId: tZone, operatorOrgId: S.org2, reason: "ok" });
  });
  it("platform costs and pass-through amounts earn nothing; subscription money never appears", async () => {
    const r = await rev(`rev_tb_${T}`, { source: "rider_target_bonus", riderUid: "r1", amountNgwee: -5000 });
    await C.processRevenue(`rev_tb_${T}`, r);
    expect((await db.collection("franchiseCommissions").where("revenueId", "==", `rev_tb_${T}`).get()).size).toBe(0);
    const subLines = (await db.collection("franchiseCommissions").where("orgId", "==", S.org).get()).docs.filter((d) => String(d.get("sourceId")).includes(S.sub));
    expect(subLines).toHaveLength(0);
  });
});

describe("61. holds and reversals", () => {
  it("a dispute holds earnings and closing it releases them", async () => {
    await order(`o2_${T}`);
    await C.processRevenue(`rev_o2_${T}`, await rev(`rev_o2_${T}`, { source: "order_fees", orderId: `o2_${T}`, amountNgwee: 5_000 }));
    await C.franchiseStatusChange("order", `o2_${T}`, "COMPLETED", "DISPUTED");
    expect((await earnings(S.org2)).heldNgwee).toBe(1000);
    await C.franchiseStatusChange("order", `o2_${T}`, "DISPUTED", "COMPLETED");
    expect((await earnings(S.org2)).heldNgwee).toBe(0);
    expect((await earnings(S.org2)).pendingNgwee).toBe(3000);
  });
  it("partial refunds reverse proportionately and never more than was earned", async () => {
    await order(`o3_${T}`);
    await C.processRevenue(`rev_o3_${T}`, await rev(`rev_o3_${T}`, { source: "order_fees", orderId: `o3_${T}`, amountNgwee: 10_000 }));
    await C.reverseSource(`o3_${T}`, 0.5, "Half refunded", `ref1_${T}`);
    await C.reverseSource(`o3_${T}`, 0.5, "Half refunded", `ref1_${T}`); // same refund again: no-op
    const line = (await db.doc(`franchiseCommissions/rev_o3_${T}_t_marketplace`).get()).data()!;
    expect(line.reversedNgwee).toBe(1000);
    await C.franchiseStatusChange("order", `o3_${T}`, "COMPLETED", "REFUNDED");
    const after = (await db.doc(`franchiseCommissions/rev_o3_${T}_t_marketplace`).get()).data()!;
    expect(after).toMatchObject({ reversedNgwee: 2000, status: "reversed" });
    expect((await earnings(S.org2)).reversedNgwee).toBe(2000);
  });
});

describe("62. approvals and payouts", () => {
  it("earnings become withdrawable after the hold period", async () => {
    await C.runCommissionApprovals(Date.now() + 15 * DAY);
    expect((await earnings(S.org)).withdrawableNgwee).toBe(1000 + 500 + 0);
    expect((await earnings(S.org2)).withdrawableNgwee).toBe(3000);
  });
  it("only owner/finance request payouts, above the minimum, to the registered wallet", async () => {
    expect((await errOf(call(C.partner_payoutRequest, user(U.agent, { orgId: S.org }))))?.code).toBe("permission-denied");
    expect((await errOf(call(C.partner_payoutRequest, user(U.fin, { orgId: S.org }))))?.message).toMatch(/minimum payout/);
    await call(C.admin_commissionSchedule_save, SA({ countryCode: CC, ratesPct: { marketplace: 20, restaurant: 20, delivery: 20, parcel: 20, courier: 20, advertising: 20 }, minPayoutNgwee: 1000, withholdingTaxPct: 15 }));
    const r = await call(C.partner_payoutRequest, user(U.fin, { orgId: S.org }));
    expect(r).toMatchObject({ amountNgwee: 1500, withholdingNgwee: 225, netNgwee: 1275 });
    S.payout = r.id;
    expect((await db.doc(`partnerPayouts/${S.payout}`).get()).get("wallet")).toBe(MS.applicant);
    expect((await errOf(call(C.partner_payoutRequest, user(U.applicant, { orgId: S.org }))))?.message).toMatch(/in progress|withdraw up to/);
  });
  it("finance approves, Lipila disburses the net amount, the callback is idempotent; area-limited admins are refused", async () => {
    await db.doc(`admins/scoped-${T}`).set({ role: "finance", scope: [`city:${CITY}`] });
    const scoped = { ...as("finance", { id: S.payout, approve: true }), auth: { uid: `scoped-${T}`, token: { admin: "finance", email: "s@test", adminScoped: true } } };
    expect((await errOf(call(C.admin_payout_decide, scoped)))?.code).toBe("permission-denied");
    const before = sent.length;
    const d = await call(C.admin_payout_decide, as("finance", { id: S.payout, approve: true }));
    expect(d.status).toBe("PROCESSING");
    expect(sent.slice(before).some((b) => b.referenceId === d.reference && b.amount === 12.75)).toBe(true);
    expect(await C.onPartnerPayout(d.reference, true)).toBe("paid");
    expect(await C.onPartnerPayout(d.reference, true)).toBe("duplicate");
    const e = await earnings(S.org);
    expect(e).toMatchObject({ paidNgwee: 1500, requestedNgwee: 0, withdrawableNgwee: 0 });
  });
  it("statements list lines and payouts; CSV only for roles with export", async () => {
    const month = new Date().toISOString().slice(0, 7);
    const st = await call(C.partner_statement, user(U.applicant, { orgId: S.org, month }));
    expect(st.summary).toMatchObject({ earnedNgwee: 2500, reversedNgwee: 1000, netNgwee: 1500 });
    expect(st.summary.paidNgwee).toBe(1500);
    const csv = await call(C.partner_statement, user(U.fin, { orgId: S.org, month, format: "csv" }));
    expect(csv.csv.split("\n")[0]).toMatch(/^date,type,stream/);
  });
});

describe("63. records and reconciliation", () => {
  it("platformRevenue records are never changed by the commission engine", async () => {
    await order(`o4_${T}`);
    const r = await rev(`rev_o4_${T}`, { source: "order_rider_fees", orderId: `o4_${T}`, amountNgwee: 4000, breakdown: { seller_platform_fee: 1000, rider_platform_fee: 3000 } });
    await C.processRevenue(`rev_o4_${T}`, r);
    expect((await db.doc(`platformRevenue/rev_o4_${T}`).get()).data()).toEqual(r);
  });
  it("commission books reconcile from commission records alone", async () => {
    const rec = await C.reconcileCommissions();
    expect(rec.mismatches.filter((m: any) => [S.org, S.org2].includes(m.orgId))).toEqual([]);
  });
});
