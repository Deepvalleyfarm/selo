/**
 * Partners managing the customers who joined with their referral code: list by type with live status, KYC decisions,
 * suspend/reactivate, module and territory limits, isolation between partners, and the platform/partner revenue split.
 * Own test country (XM) with a partner set up directly (its onboarding is covered by the other franchise suites).
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let PM: typeof import("../src/franchise/partnerManage");
let PO: typeof import("../src/franchise/partnerOnboarding");
let C: typeof import("../src/franchise/commissions");
const T = Date.now().toString(36);
const CC = "XM";
const ORG = `pmA_${T}`, ORGB = `pmB_${T}`, TER = `ter_pm_${T}`;
const U = { owner: `pmo_${T}`, support: `pms_${T}`, agent: `pma_${T}`, finance: `pmf_${T}`, ownerB: `pmob_${T}`,
  rider: `pmr_${T}`, seller: `pmsel_${T}`, buyer: `pmbuy_${T}`, rest: `pmrest_${T}`, riderB: `pmrb_${T}` };
const as = (uid: string, data: Record<string, unknown> = {}) => ({ data: { orgId: ORG, ...data }, auth: { uid, token: {} }, rawRequest: { ip: "10.0.0.9", headers: {} } }) as any;
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const fn = (name: string) => (PM.PARTNER_FNS as any)[name] as (r: any) => Promise<any>;
const list = (uid: string, data: Record<string, unknown> = {}) => (PO.partner_customers as any).run(as(uid, data));

beforeAll(async () => {
  db = (await import("../src/config")).db;
  PM = await import("../src/franchise/partnerManage");
  PO = await import("../src/franchise/partnerOnboarding");
  C = await import("../src/franchise/commissions");
  const now = Date.now();
  await db.doc(`countries/${CC}`).set({ code: CC, name: "Mland", currency: "ZMW", policy: { graceDays: 14 } });
  await db.doc(`territories/${TER}`).set({ name: "M City", type: "city", countryCode: CC, published: true });
  await db.doc(`territoryAssignments/asg_${T}`).set({ territoryId: TER, orgId: ORG, status: "active", operatorType: "partner", fromMs: now - 86_400_000, toMs: null });
  await db.doc(`franchiseAgreements/agr_${T}`).set({ partnerOrgId: ORG, territoryIds: [TER], status: "ACCEPTED" });
  await db.doc(`franchiseSubscriptions/sub_${T}`).set({ partnerOrgId: ORG, territoryIds: [TER], status: "ACTIVE" });
  await db.doc(`orgs/${ORG}`).set({ kind: "territory_partner", name: "Copperbelt Partners", status: "active", countryCode: CC, ownerUid: U.owner, modules: ["logistics"], streams: null });
  await db.doc(`orgs/${ORGB}`).set({ kind: "territory_partner", name: "Other Partner", status: "active", countryCode: CC, ownerUid: U.ownerB, modules: ["logistics"], streams: null });
  for (const [uid, role, org, terr] of [[U.owner, "owner", ORG, []], [U.support, "support", ORG, [TER]], [U.agent, "field_agent", ORG, [TER]], [U.finance, "finance", ORG, [TER]], [U.ownerB, "owner", ORGB, []]] as const)
    await db.doc(`orgMembers/${org}_${uid}`).set({ orgId: org, uid, kind: "territory_partner", role, territoryIds: terr, status: "active" });
  for (const uid of [U.owner, U.support, U.agent, U.finance, U.ownerB]) await db.doc(`users/${uid}`).set({ fullName: `Staff ${uid.split("_")[0]}`, role: "BUYER", countryCode: CC });
  const cust = async (uid: string, role: string, org: string, staffUid: string | null, extra: Record<string, unknown> = {}) => {
    await db.doc(`users/${uid}`).set({ fullName: `Person ${uid.split("_")[0]}`, msisdn: `+26097${String(now).slice(-7)}`, role, countryCode: CC, kycStatus: role === "BUYER" ? "NOT_REQUIRED" : "SUBMITTED", accountStatus: role === "BUYER" ? "ACTIVE" : "PENDING", ...extra });
    await db.doc(`users/${uid}/private/kyc`).set({ idType: "NRC", idNumber: "123456/10/1", documents: { front: `kyc/${uid}/front.jpg` } });
    await db.doc(`partnerCustomers/${uid}`).set({ orgId: org, role, status: "active", name: `Person ${uid.split("_")[0]}`, msisdn: `+26097${String(now).slice(-7)}`, staffUid, method: "code", sinceMs: now, createdAtMs: now });
  };
  await cust(U.rider, "RIDER", ORG, U.agent);
  await cust(U.seller, "SELLER", ORG, null);
  await cust(U.buyer, "BUYER", ORG, null);
  await cust(U.rest, "RESTAURANT", ORG, null);
  await cust(U.riderB, "RIDER", ORGB, null);
});

describe("partner customer list", () => {
  it("counts customers by type and shows live verification and account status", async () => {
    const r = await list(U.owner);
    expect(r.total).toBe(4);
    expect(r.bySegment).toMatchObject({ rider: 1, seller: 1, buyer: 1, restaurant: 1, agent: 0 });
    const riders = await list(U.owner, { segment: "rider" });
    expect(riders.customers.map((c: any) => c.uid)).toEqual([U.rider]);
    expect(riders.customers[0]).toMatchObject({ kycStatus: "SUBMITTED", accountStatus: "PENDING" });
    expect(riders.customers[0].phone).not.toContain(String(Date.now()).slice(-7, -3));
  });
  it("a field agent sees only the customers they signed up; another partner sees none of ours", async () => {
    expect((await list(U.agent)).customers.map((c: any) => c.uid)).toEqual([U.rider]);
    expect((await errOf(fn("partner_manage_detail")(as(U.ownerB, { uid: U.rider }))))?.code).toBe("permission-denied");
    expect((await errOf(fn("partner_manage_detail")(as(U.ownerB, { orgId: ORGB, uid: U.rider }))))?.code).toBe("not-found");
  });
});

describe("KYC and account actions", () => {
  it("nothing can change while the country switch is off", async () => {
    const d = await fn("partner_manage_detail")(as(U.owner, { uid: U.rider }));
    expect(d.actions).toEqual([]); expect(d.reason).toMatch(/isn't switched on/);
    expect((await errOf(fn("partner_manage_kyc")(as(U.owner, { uid: U.rider, action: "approve" }))))?.code).toBe("permission-denied");
    await db.doc(`franchiseConfig/partnerProgramme_${CC}`).set({ attributionEnabled: true, partnerManageEnabled: true });
  });
  it("the owner sees masked ID and documents, and approves a rider (Logistics module)", async () => {
    const d = await fn("partner_manage_detail")(as(U.owner, { uid: U.rider }));
    expect(d.id).toEqual({ type: "NRC", number: expect.stringMatching(/^•+0\/1$/) });
    expect(d.documents.map((x: any) => x.name)).toEqual(["front"]);
    expect(d.actions).toEqual(expect.arrayContaining(["kyc_approve", "kyc_reject", "kyc_request_documents", "suspend"]));
    await fn("partner_manage_kyc")(as(U.owner, { uid: U.rider, action: "approve" }));
    const u = (await db.doc(`users/${U.rider}`).get()).data()!;
    expect(u).toMatchObject({ kycStatus: "VERIFIED", accountStatus: "ACTIVE", kycDecidedByPartnerOrgId: ORG });
    expect((await db.doc(`kycQueue/${U.rider}`).get()).data()).toMatchObject({ status: "APPROVED", decidedByPartnerOrgId: ORG });
    const log = await db.collection("auditLogs").where("target", "==", `users/${U.rider}`).where("action", "==", "partner.kyc_approve").get();
    expect(log.size).toBe(1);
  });
  it("support only asks for documents and can't see ID documents; field agents and finance can't act", async () => {
    const d = await fn("partner_manage_detail")(as(U.support, { uid: U.seller }));
    expect(d.documents).toEqual([]); expect(d.id).toBeNull();
    expect(d.actions).toEqual(["kyc_request_documents"]);
    expect((await errOf(fn("partner_manage_kyc")(as(U.support, { uid: U.seller, action: "request_documents", reason: "ok" }))))?.message).toMatch(/at least 5/);
    await fn("partner_manage_kyc")(as(U.support, { uid: U.seller, action: "request_documents", reason: "Please upload a clear photo of your NRC." }));
    expect((await db.doc(`users/${U.seller}`).get()).get("kycStatus")).toBe("DOCUMENTS_REQUESTED");
    expect((await errOf(fn("partner_manage_kyc")(as(U.support, { uid: U.seller, action: "approve" }))))?.code).toBe("permission-denied");
    expect((await errOf(fn("partner_manage_account")(as(U.agent, { uid: U.rider, reason: "bad behaviour" }))))?.code).toBe("permission-denied");
    expect((await errOf(fn("partner_manage_detail")(as(U.finance, { uid: U.rider }))))).toBeNull();
    expect((await fn("partner_manage_detail")(as(U.finance, { uid: U.rider }))).actions).toEqual([]);
  });
  it("restaurants need the Restaurants module, which this partner doesn't hold", async () => {
    const d = await fn("partner_manage_detail")(as(U.owner, { uid: U.rest }));
    expect(d.actions).toEqual([]); expect(d.reason).toMatch(/Restaurants module/);
  });
  it("suspend and reactivate its own suspension; never undo SeloNaChipa's", async () => {
    expect((await errOf(fn("partner_manage_account")(as(U.owner, { uid: U.buyer, reason: "x" }))))?.message).toMatch(/at least 5/);
    await fn("partner_manage_account")(as(U.owner, { uid: U.buyer, reason: "Reported for fraud at the market." }));
    expect((await db.doc(`users/${U.buyer}`).get()).data()).toMatchObject({ accountStatus: "SUSPENDED", suspendedByPartnerOrgId: ORG });
    await fn("partner_manage_account")(as(U.owner, { uid: U.buyer, suspend: false }));
    expect((await db.doc(`users/${U.buyer}`).get()).get("accountStatus")).toBe("ACTIVE");
    await db.doc(`users/${U.buyer}`).update({ accountStatus: "SUSPENDED" });
    const d = await fn("partner_manage_detail")(as(U.owner, { uid: U.buyer }));
    expect(d.actions).not.toContain("reactivate"); expect(d.reason).toMatch(/only SeloNaChipa/);
  });
  it("a compliance decision locks partner KYC actions", async () => {
    await db.doc(`users/${U.seller}`).update({ kycStatus: "REJECTED", kycDecidedBy: "compliance@selonachipa.com", kycDecidedByPartnerOrgId: null });
    const d = await fn("partner_manage_detail")(as(U.owner, { uid: U.seller }));
    expect(d.actions).toEqual(["suspend"]);
    expect((await errOf(fn("partner_manage_kyc")(as(U.owner, { uid: U.seller, action: "approve" }))))?.message).toMatch(/compliance decided/);
  });
  it("without operating access (subscription lapsed) the partner can only look", async () => {
    await db.doc(`franchiseSubscriptions/sub_${T}`).update({ status: "EXPIRED" });
    const d = await fn("partner_manage_detail")(as(U.owner, { uid: U.rider }));
    expect(d.actions).toEqual([]); expect(d.reason).toMatch(/subscription/);
    await db.doc(`franchiseSubscriptions/sub_${T}`).update({ status: "ACTIVE" });
  });
});

describe("earnings: partner share and platform share", () => {
  it("shows the platform revenue behind the partner's commission and what the platform keeps", async () => {
    const now = Date.now();
    await db.doc(`partnerEarnings/${ORG}`).set({ pendingNgwee: 2500 });
    await db.doc(`franchiseCommissions/pm1_${T}`).set({ orgId: ORG, kind: "territory", revenueId: `rv1_${T}`, stream: "delivery", qualifyingNgwee: 10_000, amountNgwee: 2_000, status: "pending", createdAtMs: now });
    await db.doc(`franchiseCommissions/pm2_${T}`).set({ orgId: ORG, kind: "referral", revenueId: `rv1_${T}`, stream: "delivery", qualifyingNgwee: 10_000, amountNgwee: 500, status: "pending", createdAtMs: now });
    const r = await (C.partner_earnings as any).run(as(U.owner));
    expect(r.share30d).toMatchObject({ transactions: 1, platformRevenueNgwee: 10_000, partnerShareNgwee: 2_500, platformShareNgwee: 7_500 });
    const st = await (C.partner_statement as any).run(as(U.owner, { month: new Date(now).toISOString().slice(0, 7) }));
    expect(st.summary.share).toMatchObject({ platformRevenueNgwee: 10_000, partnerShareNgwee: 2_500, platformShareNgwee: 7_500 });
  });
});
