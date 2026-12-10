/**
 * Growth Network — Territory Partner Acquisition on the Firestore emulator (acceptance scenarios A–L).
 * Real paths: partner application with a referral code, the Lipila franchise-payment callback (onFranchisePayment),
 * refunds through the franchise ledger, maturities, payout request → finance approval → Lipila disbursement callback.
 * Approval/activation of partner organisations is set up directly (the Phase 5 suite covers those flows) and then
 * reported through the same stage hook the real approve/activate callables use.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let TP: typeof import("../src/growth/tpReferral");
let F: typeof import("../src/franchise/admin");
let PT: typeof import("../src/franchise/partners");
let GS: typeof import("../src/growth/store");
const T = Date.now().toString(36);
const DAY = 86_400_000;
const CC = "XV";
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const as = (role: string, data: Record<string, unknown> = {}, uid = `${role}-${T}`) => ({ data, auth: { uid, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const SA = (data: Record<string, unknown> = {}) => as("super_admin", data);
const user = (uid: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000) - 10 } }, rawRequest: { ip: "10.0.0.2", headers: {} } });
let seq = 0;
const msisdn = () => `+26096${String((Date.now() + seq++) % 1e7).padStart(7, "0")}`;
const sent: any[] = [];
const tCity = `ter_xvcity-${T}`;
const P = `xvp${T}`, CITY = `xvc${T}`;

/** A referrer of a given role who has accepted the partner referral terms; returns uid and code. */
async function referrer(role: string, name: string) {
  const uid = `ref_${role.toLowerCase()}_${name}_${T}`;
  await db.doc(`users/${uid}`).set({ fullName: `${name} Phiri`, msisdn: msisdn(), role, accountStatus: "ACTIVE", payoutWallet: msisdn() });
  const prof = await GS.ensureProfile(uid);
  const cfg = await TP.tpConfig(true);
  await call(TP.growth_tpAcceptTerms, user(uid, { accept: true, termsVersion: cfg.termsVersion }));
  return { uid, code: prof.code as string };
}

/** A prospective partner who applies with a referral code (application doc set up directly). */
async function applicant(name: string, code: string | null, extra: Record<string, unknown> = {}) {
  const uid = `app_${name}_${T}`;
  await db.doc(`users/${uid}`).set({ fullName: `${name} Mulenga`, msisdn: (extra.msisdn as string) ?? msisdn(), role: "BUYER", accountStatus: "ACTIVE" });
  const appRef = db.collection("franchiseApplications").doc(`fa_${name}_${T}`);
  await appRef.set({ applicantUid: uid, status: "SUBMITTED", territoryIds: [tCity], territoryNames: [`XVCity-${T}`], countryCode: CC, personal: { nationalId: extra.nationalId ?? `N-${name}` } });
  const st = code ? await TP.tpAttribute(uid, code, { applicationId: appRef.id, source: "code", nationalId: (extra.nationalId as string) ?? `N-${name}`, countryCode: CC, territoryNames: [`XVCity-${T}`] }) : null;
  return { uid, appId: appRef.id, status: st };
}

/** Approve and activate: organisation, owner membership, subscription with an initial invoice (VAT 16% exclusive). */
async function approveAndActivate(a: { uid: string; appId: string }, netMinor = 1_000_000, opts: { activate?: boolean } = {}) {
  const orgId = `org${a.uid.replace(/[^a-z0-9]/gi, "")}`, subId = `sub${a.uid.replace(/[^a-z0-9]/gi, "")}`, invId = "inv1";
  await db.doc(`orgs/${orgId}`).set({ kind: "territory_partner", name: `${a.uid} Ltd`, ownerUid: a.uid, countryCode: CC, status: "onboarding", applicationId: a.appId });
  await db.doc(`orgMembers/${orgId}_${a.uid}`).set({ orgId, uid: a.uid, kind: "territory_partner", role: "owner", status: "active" });
  await newSubscription(orgId, subId, a.appId, netMinor);
  await db.doc(`franchiseApplications/${a.appId}`).update({ status: "APPROVED_IN_PRINCIPLE", orgId, subscriptionId: subId });
  await TP.tpStageChanged(a.uid, "APPROVED", { orgId, subscriptionId: subId });
  if (opts.activate !== false) await activate(a, orgId);
  return { orgId, subId, invId };
}
async function activate(a: { uid: string; appId: string }, orgId: string) {
  await db.doc(`orgs/${orgId}`).update({ status: "active", activatedAtMs: Date.now() });
  await db.doc(`franchiseApplications/${a.appId}`).update({ status: "ACTIVATED" });
  await TP.tpStageChanged(a.uid, "ACTIVATED", { orgId });
}
async function newSubscription(orgId: string, subId: string, appId: string | null, netMinor: number, invId = "inv1", kind = "initial") {
  await db.doc(`franchiseSubscriptions/${subId}`).set({ partnerOrgId: orgId, countryCode: CC, currency: "ZMW", territoryIds: [tCity], status: "PENDING", graceDays: 14, manual: null,
    applicationId: appId, paidNgwee: 0, outstandingNgwee: Math.round(netMinor * 1.16), annualNgwee: Math.round(netMinor * 1.16), statusHistory: [] }, { merge: true });
  await invoice(subId, invId, netMinor, kind);
}
async function invoice(subId: string, invId: string, netMinor: number, kind = "initial") {
  await db.doc(`franchiseSubscriptions/${subId}/invoices/${invId}`).set({ number: `FRS-${subId}-${invId}`, kind, currency: "ZMW", netNgwee: netMinor, taxNgwee: Math.round(netMinor * 0.16),
    totalNgwee: Math.round(netMinor * 1.16), paidNgwee: 0, status: "ISSUED", receipts: [] });
}
/** The Lipila collection callback for an invoice (the real franchise payment path). */
async function pay(subId: string, invId: string, n = 1, paidAtMs = Date.now(), amountMinor?: number) {
  const inv = (await db.doc(`franchiseSubscriptions/${subId}/invoices/${invId}`).get()).data()!;
  await db.doc(`franchiseSubscriptions/${subId}/invoices/${invId}`).update({ [`pending.${n}`]: { amountNgwee: amountMinor ?? inv.totalNgwee - inv.paidNgwee, wallet: "+260970000000" } });
  const reference = `SELO-FRS-${subId}-${invId}-${n}`;
  await F.onFranchisePayment(reference, true, paidAtMs);
  return reference;
}
const com = async (ref: string) => (await db.doc(`tpCommissions/${ref}`).get()).data();
const wallet = async (uid: string) => ((await db.doc(`growthWallets/${uid}`).get()).get("tp") ?? {}).ZMW ?? {};

beforeAll(async () => {
  db = (await import("../src/config")).db;
  TP = await import("../src/growth/tpReferral");
  F = await import("../src/franchise/admin");
  PT = await import("../src/franchise/partners");
  GS = await import("../src/growth/store");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (_u: any, init: any) => { sent.push(JSON.parse(String(init?.body ?? "{}"))); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-T" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  // A published territory so one applicant can go through the real application callable.
  await db.doc(`geoProvinces/${P}`).set({ name: "XV Province", slug: P, countryCode: CC, centroid: { lat: -45.5, lng: -25.5 }, isActive: true });
  await db.doc(`geoCities/${CITY}`).set({ provinceId: P, name: "XV City", slug: CITY, centroid: { lat: -45.5, lng: -25.5 }, radiusM: 15000, defaultZoom: 12, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  await call(F.admin_country_save, SA({ code: CC, name: "XV-land", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "exclusive", ratePct: 16, label: "VAT" },
    policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [30, 7] } }));
  await call(F.admin_feeRule_save, SA({ countryCode: CC, effectiveFromMs: Date.now() - 1000, fixedByType: { city: 1_000_000, zone: 300_000, province: 3_000_000, country: 9_000_000 },
    byMarketCategory: { S: 1_000_000, M: 1_000_000, L: 3_000_000, XL: 9_000_000 }, bundles: [], renewalDiscountPct: 0 }));
  await call(F.admin_territory_save, SA({ name: `XVCity-${T}`, slug: `xvcity-${T}`, type: "city", countryCode: CC, areaIds: [`city:${CITY}`], marketCategory: "M", exclusive: false, published: true, publishFee: true }));
  await db.doc("tpConfig/main").delete();
  TP.clearTpCache();
});

describe("configuration and switch-on", () => {
  it("ships disabled; switching on needs sign-offs, ENABLE and a Super Admin; versions are kept", async () => {
    expect((await call(TP.admin_tpReferral_config, as("finance"))).config.enabled).toBe(false);
    expect((await errOf(call(TP.admin_tpReferral_configSave, as("finance", { config: { ratePct: 8 }, reason: "test change" }))))?.code).toBe("permission-denied");
    expect((await errOf(call(TP.admin_tpReferral_configSave, SA({ config: { ratePct: 25 }, reason: "too high" }))))?.message).toMatch(/0% and 20%/);
    expect((await errOf(call(TP.admin_tpReferral_configSave, SA({ config: { enabled: true }, reason: "switch on", confirm: "ENABLE" }))))?.message).toMatch(/sign-off/);
    const signed = { legalApproved: true, financeApproved: true, complianceApproved: true, note: "Counsel memo 2026-12" };
    expect((await errOf(call(TP.admin_tpReferral_configSave, SA({ config: { enabled: true, compliance: signed }, reason: "switch on" }))))?.message).toMatch(/ENABLE/);
    const r = await call(TP.admin_tpReferral_configSave, SA({ config: { enabled: true, compliance: signed, allowExtraAcquisition: true }, reason: "approved by board", confirm: "ENABLE" }));
    expect(r.version).toBe(2);
    const cfg = await call(TP.admin_tpReferral_config, SA());
    expect(cfg.config).toMatchObject({ enabled: true, ratePct: 10, version: 2 });
    expect(cfg.versions[0]).toMatchObject({ version: 2, reason: "approved by board" });
  });
});

describe("A. a buyer refers a Territory Partner (real application and payment callback)", () => {
  const S: Record<string, any> = {};
  it("the referrer gets a partner link after accepting the terms", async () => {
    const uid = `ref_buyer_A_${T}`;
    await db.doc(`users/${uid}`).set({ fullName: "Bwalya Phiri", msisdn: msisdn(), role: "BUYER", accountStatus: "ACTIVE" });
    let o = await call(TP.growth_tpReferral, user(uid));
    expect(o.share).toBeNull();
    await call(TP.growth_tpAcceptTerms, user(uid, { accept: true, termsVersion: o.programme.termsVersion }));
    o = await call(TP.growth_tpReferral, user(uid));
    expect(o.share.link).toContain(`tpref=${o.share.code}`);
    expect((await call(TP.tp_linkVisit, { data: { code: o.share.code } })).ok).toBe(true);
    Object.assign(S, { referrer: uid, code: o.share.code });
  });
  it("the applicant's referral is recorded once, at registration, and can't be overwritten", async () => {
    const uid = `app_A_${T}`;
    await db.doc(`users/${uid}`).set({ fullName: "Mutale Banda", msisdn: msisdn(), role: "BUYER", accountStatus: "ACTIVE" });
    const r = await call(PT.partner_applicationSubmit, user(uid, { territoryIds: [tCity], referralCode: S.code, personal: { fullName: "Mutale Banda", nationalId: "222222/10/1" },
      business: { legalName: `Mutale Territory ${T}`, registrationNumber: "1202400A", tpin: "1001", address: "Plot 9" },
      kyc: { idDocument: `kyc/${uid}/id.jpg`, businessCertificate: `kyc/${uid}/c.jpg` }, operatingPlan: "Recruit sellers and riders across the city, run weekly onboarding and a support desk." }));
    expect(r.referralRecorded).toBe(true);
    const ref = (await db.doc(`tpReferrals/${uid}`).get()).data()!;
    expect(ref).toMatchObject({ referrerUid: S.referrer, referrerCategory: "BUYER", campaign: "tp_acquisition", status: "ACTIVE", applicationId: r.applicationId });
    const other = await referrer("SELLER", "Aother");
    expect(await TP.tpAttribute(uid, other.code, { applicationId: r.applicationId, source: "code" })).toBe("exists");
    expect((await db.doc(`tpReferrals/${uid}`).get()).get("referrerUid")).toBe(S.referrer);
    Object.assign(S, { partner: { uid, appId: r.applicationId } });
  });
  it("a referrer who is an admin can't verify or approve their own referred partner", async () => {
    const e = await errOf(call(PT.admin_partnerApplication_check, as("compliance", { applicationId: S.partner.appId, check: "identity", result: "verified" }, S.referrer)));
    expect(e?.message).toMatch(/you referred this partner/i);
  });
  it("registration and approval earn nothing; the first invoice paid before activation waits; activation releases K1,000 pending", async () => {
    const { subId, invId, orgId } = await approveAndActivate(S.partner, 1_000_000, { activate: false });
    expect((await db.collection("tpCommissions").where("partnerUid", "==", S.partner.uid).get()).size).toBe(0);
    const ref = await pay(subId, invId);
    expect((await com(ref))?.status).toBe("AWAITING_ACTIVATION");
    expect((await wallet(S.referrer)).pendingMinor ?? 0).toBe(0);
    await activate(S.partner, orgId);
    const c = (await com(ref))!;
    expect(c).toMatchObject({ status: "PENDING", amountMinor: 100_000, currency: "ZMW", referrerCategory: "BUYER", subscriptionId: subId });
    expect(c.calc).toMatchObject({ eligibleNetMinor: 1_000_000, rateBps: 1000 });
    expect((await wallet(S.referrer)).pendingMinor).toBe(100_000);
    const r = (await db.doc(`tpReferrals/${S.partner.uid}`).get()).data()!;
    expect(r.earned.ZMW).toBe(100_000);
    expect(r.feesCollected.ZMW).toBe(1_000_000);
    Object.assign(S, { ref, subId });
  });
  it("after 30 days it's payable; payout → finance approval → Lipila → paid; the wallet reconciles", async () => {
    expect(await TP.runTpMaturities(Date.now() + 10 * DAY)).toBe(0);
    await TP.runTpMaturities(Date.now() + 31 * DAY);
    expect((await com(S.ref))?.status).toBe("PAYABLE");
    expect((await wallet(S.referrer)).payableMinor).toBe(100_000);
    const p = await call(TP.growth_tpPayoutRequest, user(S.referrer, { currency: "ZMW" }));
    expect(p).toMatchObject({ amountMinor: 100_000, netMinor: 100_000 });
    expect((await errOf(call(TP.growth_tpPayoutRequest, user(S.referrer)))) ?.message).toMatch(/in progress/);
    expect((await errOf(call(TP.admin_tpPayout_decide, as("compliance", { id: p.id, approve: true }))))?.code).toBe("permission-denied");
    const d = await call(TP.admin_tpPayout_decide, as("finance", { id: p.id, approve: true }));
    expect(d.status).toBe("PROCESSING");
    expect(sent.some((b) => String(b.referenceId ?? b.reference ?? "").startsWith("SELO-TPR-") || JSON.stringify(b).includes("SELO-TPR-"))).toBe(true);
    expect(await TP.onTpPayout(d.reference, true)).toBe("paid");
    expect(await TP.onTpPayout(d.reference, true)).toBe("duplicate");
    expect((await com(S.ref))?.status).toBe("PAID");
    expect(await wallet(S.referrer)).toMatchObject({ pendingMinor: 0, payableMinor: 0, requestedMinor: 0, paidMinor: 100_000 });
    const rec = await TP.tpReconcile();
    expect(rec.differences.filter((x: any) => x.key.startsWith(S.referrer))).toEqual([]);
    const o = await call(TP.growth_tpReferral, user(S.referrer));
    expect(o.stats).toMatchObject({ referred: 1, approved: 1, activated: 1, paying: 1 });
    expect(o.referrals[0]).toMatchObject({ partner: "Mutale B.", activated: true });
    expect(JSON.stringify(o.referrals[0])).not.toMatch(/222222|nationalId|msisdn/);
  });
});

describe("B. sellers, agents and riders use the same engine", () => {
  for (const role of ["SELLER", "AGENT", "RIDER"]) it(`${role.toLowerCase()} earns 10% of the cleared fee`, async () => {
    const r = await referrer(role, `B${role}`);
    const a = await applicant(`B${role}`, r.code);
    expect(a.status).toBe("ACTIVE");
    const { subId, invId } = await approveAndActivate(a, 2_000_000);
    const ref = await pay(subId, invId);
    expect(await com(ref)).toMatchObject({ status: "PENDING", amountMinor: 200_000, referrerCategory: role });
    expect((await wallet(r.uid)).pendingMinor).toBe(200_000);
  });
});

describe("C, D. unpaid and rejected partners", () => {
  it("C: approved and activated but never pays → no commission", async () => {
    const r = await referrer("BUYER", "C");
    const a = await applicant("C", r.code);
    await approveAndActivate(a);
    expect((await db.collection("tpCommissions").where("partnerUid", "==", a.uid).get()).size).toBe(0);
    expect((await db.doc(`tpReferrals/${a.uid}`).get()).get("earned")).toEqual({});
  });
  it("D: rejected → no commission, referrer told", async () => {
    const r = await referrer("BUYER", "D");
    const a = await applicant("D", r.code);
    await TP.tpStageChanged(a.uid, "REJECTED");
    expect((await db.doc(`tpReferrals/${a.uid}`).get()).get("stage")).toBe("REJECTED");
    expect((await db.collection("tpCommissions").where("partnerUid", "==", a.uid).get()).size).toBe(0);
  });
});

describe("E, F. duplicate callbacks and refunds", () => {
  const S: Record<string, any> = {};
  it("E: the same payment callback three times → one commission", async () => {
    const r = await referrer("BUYER", "E");
    const a = await applicant("E", r.code);
    const { subId, invId } = await approveAndActivate(a);
    const ref = await pay(subId, invId);
    await F.onFranchisePayment(ref, true);
    expect(await TP.tpOnPayment(ref)).toBe("duplicate");
    expect((await db.collection("tpCommissions").where("partnerUid", "==", a.uid).get()).size).toBe(1);
    expect((await wallet(r.uid)).pendingMinor).toBe(100_000);
    Object.assign(S, { r, a, ref, subId });
  });
  it("F: a K2,000 net refund reverses K200 with a full audit trail; refunding the rest reverses all of it", async () => {
    expect((await errOf(call(TP.admin_franchisePayment_refund, as("compliance", { reference: S.ref, amountMinor: 232_000, reason: "Partner refund" }))))?.code).toBe("permission-denied");
    const x = await call(TP.admin_franchisePayment_refund, as("finance", { reference: S.ref, amountMinor: 232_000, reason: "Territory reduced" }));
    expect(x).toMatchObject({ refundedNetMinor: 200_000, commissionReversedMinor: 20_000 });
    let c = (await com(S.ref))!;
    expect(c).toMatchObject({ status: "PENDING", reversedMinor: 20_000, partiallyReversed: true, amountMinor: 100_000 });
    expect(c.history.at(-1)).toMatchObject({ status: "PARTIALLY_REVERSED", amountMinor: 20_000 });
    expect((await db.doc(`franchiseLedger/${S.ref}_refund_1`).get()).get("amountNgwee")).toBe(-232_000);
    expect(await wallet(S.r.uid)).toMatchObject({ pendingMinor: 80_000, reversedMinor: 20_000 });
    await call(TP.admin_franchisePayment_refund, as("finance", { reference: S.ref, amountMinor: 928_000, reason: "Full refund", kind: "chargeback" }));
    c = (await com(S.ref))!;
    expect(c).toMatchObject({ status: "REVERSED", reversedMinor: 100_000 });
    expect(await wallet(S.r.uid)).toMatchObject({ pendingMinor: 0, reversedMinor: 100_000 });
    expect((await errOf(call(TP.admin_franchisePayment_refund, as("finance", { reference: S.ref, amountMinor: 1, reason: "Too much" }))))?.code).toBe("invalid-argument");
    expect((await db.doc(`tpReferrals/${S.a.uid}`).get()).get("earned").ZMW).toBe(0);
  });
  it("F: a refund after payout becomes debt, offset against the next commission", async () => {
    const r = await referrer("RIDER", "F2");
    const a1 = await applicant("F2a", r.code), a2 = await applicant("F2b", r.code);
    const s1 = await approveAndActivate(a1);
    const ref1 = await pay(s1.subId, s1.invId);
    await TP.runTpMaturities(Date.now() + 31 * DAY);
    const p = await call(TP.growth_tpPayoutRequest, user(r.uid));
    const d = await call(TP.admin_tpPayout_decide, as("finance", { id: p.id, approve: true }));
    await TP.onTpPayout(d.reference, true);
    await call(TP.admin_franchisePayment_refund, as("finance", { reference: ref1, amountMinor: 580_000, reason: "Half refunded" }));
    expect(await com(ref1)).toMatchObject({ status: "PAID", reversedMinor: 50_000 });
    expect(await wallet(r.uid)).toMatchObject({ paidMinor: 100_000, debtMinor: 50_000 });
    const s2 = await approveAndActivate(a2);
    const ref2 = await pay(s2.subId, s2.invId);
    await TP.runTpMaturities(Date.now() + 31 * DAY);
    expect(await com(ref2)).toMatchObject({ status: "PAYABLE", debtOffsetMinor: 50_000 });
    expect(await wallet(r.uid)).toMatchObject({ debtMinor: 0, payableMinor: 50_000 });
    expect((await TP.tpReconcile()).differences.filter((x: any) => x.key.startsWith(r.uid))).toEqual([]);
  });
});

describe("G, H. self-referral and extra territories", () => {
  it("G: referring yourself is blocked and never earns; so is the same phone or ID under another account", async () => {
    const r = await referrer("SELLER", "G");
    const self = await applicant("Gself", null);
    expect(await TP.tpAttribute(r.uid, r.code, { applicationId: self.appId, source: "code" })).toBe("BLOCKED");
    const ru = (await db.doc(`users/${r.uid}`).get()).data()!;
    const twin = await applicant("Gtwin", r.code, { msisdn: ru.msisdn });
    expect(twin.status).toBe("BLOCKED");
    const { subId, invId } = await approveAndActivate(twin);
    const ref = await pay(subId, invId);
    expect(await com(ref)).toMatchObject({ status: "NOT_ELIGIBLE", reason: "referral_blocked", amountMinor: 0 });
    expect((await db.doc(`growthRisk/${r.uid}`).get()).get("reasons")).toContain("tp_self_referral");
  });
  it("G: a referrer who turns out to be a member of the partner organisation is blocked at payment", async () => {
    const r = await referrer("AGENT", "G2");
    const a = await applicant("G2", r.code);
    const s = await approveAndActivate(a);
    await db.doc(`orgMembers/${s.orgId}_${r.uid}`).set({ orgId: s.orgId, uid: r.uid, kind: "territory_partner", role: "finance", status: "active" });
    const ref = await pay(s.subId, s.invId);
    expect(await com(ref)).toMatchObject({ status: "NOT_ELIGIBLE", reason: "referral_blocked" });
    expect((await db.doc(`tpReferrals/${a.uid}`).get()).get("status")).toBe("BLOCKED");
  });
  it("G: an existing partner can't be referred again as a new acquisition", async () => {
    const r = await referrer("BUYER", "Gold");
    const a = await applicant("Gold", null);
    await db.doc(`orgMembers/oldorg_${a.uid}`).set({ orgId: `oldorg${T}`, uid: a.uid, kind: "territory_partner", role: "owner", status: "active" });
    const app2 = db.collection("franchiseApplications").doc(`fa_Gold2_${T}`);
    await app2.set({ applicantUid: a.uid, status: "SUBMITTED", territoryIds: [tCity], countryCode: CC });
    expect(await TP.tpAttribute(a.uid, r.code, { applicationId: app2.id, source: "code" })).toBe("NOT_NEW");
  });
  it("H: another subscription for more territories earns nothing, unless a Super Admin approves a separate acquisition", async () => {
    const r = await referrer("BUYER", "H");
    const a = await applicant("H", r.code);
    const s = await approveAndActivate(a);
    await pay(s.subId, s.invId);
    const sub2 = `sub2${a.uid.replace(/[^a-z0-9]/gi, "")}`;
    await newSubscription(s.orgId, sub2, null, 1_000_000);
    const ref2 = await pay(sub2, "inv1");
    expect(await com(ref2)).toMatchObject({ status: "NOT_ELIGIBLE", reason: "other_subscription" });
    expect((await errOf(call(TP.admin_tpReferral_setStatus, as("finance", { partnerUid: a.uid, action: "approve_extra_acquisition", subscriptionId: sub2, reason: "Genuine new business" }))))?.code).toBe("permission-denied");
    await call(TP.admin_tpReferral_setStatus, SA({ partnerUid: a.uid, action: "approve_extra_acquisition", subscriptionId: sub2, reason: "Genuine separate acquisition" }));
    await invoice(sub2, "inv2", 1_000_000);
    expect(await com(await pay(sub2, "inv2"))).toMatchObject({ status: "PENDING", amountMinor: 100_000 });
  });
});

describe("I, J, K. window, cap and margin protection", () => {
  it("I: a renewal paid after the 12-month window earns nothing", async () => {
    const r = await referrer("BUYER", "I");
    const a = await applicant("I", r.code);
    const s = await approveAndActivate(a);
    await pay(s.subId, s.invId);
    await invoice(s.subId, "ren1", 1_000_000, "renewal");
    const ref = await pay(s.subId, "ren1", 1, Date.now() + 366 * DAY);
    expect(await com(ref)).toMatchObject({ status: "EXPIRED", amountMinor: 0, reason: "window_expired" });
    await invoice(s.subId, "ren0", 1_000_000, "renewal");
    expect(await com(await pay(s.subId, "ren0", 1, Date.now() + 200 * DAY))).toMatchObject({ status: "PENDING", amountMinor: 100_000 });
  });
  it("J: the K10,000 cap per partner stops further commissions", async () => {
    const r = await referrer("SELLER", "J");
    const a = await applicant("J", r.code);
    const s = await approveAndActivate(a, 6_000_000);
    const ref1 = await pay(s.subId, s.invId);
    expect(await com(ref1)).toMatchObject({ amountMinor: 600_000, status: "HELD_REVIEW", reason: "large_amount" });
    await invoice(s.subId, "ren1", 6_000_000, "renewal");
    expect(await com(await pay(s.subId, "ren1", 1, Date.now() + 100 * DAY))).toMatchObject({ amountMinor: 400_000, calc: expect.objectContaining({ capped: true }) });
    await invoice(s.subId, "ren2", 1_000_000, "renewal");
    expect(await com(await pay(s.subId, "ren2", 1, Date.now() + 150 * DAY))).toMatchObject({ amountMinor: 0, status: "NOT_ELIGIBLE", reason: "cap_reached" });
    expect((await db.doc(`tpReferrals/${a.uid}`).get()).get("earned").ZMW).toBe(1_000_000);
  });
  it("J: held commissions need an admin (not the referrer) to approve; then they mature", async () => {
    const q = await db.collection("tpCommissions").where("status", "==", "HELD_REVIEW").limit(1).get();
    const c = q.docs[0];
    expect((await errOf(call(TP.admin_tpCommission_decide, as("finance", { id: c.id, action: "approve", reason: "Approving my own referral" }, c.get("referrerUid")))))?.code).toBe("permission-denied");
    await call(TP.admin_tpCommission_decide, as("compliance", { id: c.id, action: "approve", reason: "Checked the partner's payment" }));
    expect((await com(c.id))?.status).toBe("APPROVED");
    await TP.runTpMaturities(Date.now() + 31 * DAY);
    expect((await com(c.id))?.status).toBe("PAYABLE");
  });
  it("K: other incentives on the same fee can't push total payouts past 20%", async () => {
    const r = await referrer("RIDER", "K");
    const a = await applicant("K", r.code);
    const s = await approveAndActivate(a);
    await pay(s.subId, s.invId);
    const ref = `SELO-FRS-${s.subId}-ren1-1`;
    await db.doc(`franchiseSubscriptions/${s.subId}/invoices/ren1`).set({ kind: "renewal", currency: "ZMW", netNgwee: 1_000_000, totalNgwee: 1_160_000 });
    await db.doc(`franchiseLedger/${ref}`).set({ type: "subscription_payment", subscriptionId: s.subId, invoiceId: "ren1", partnerOrgId: s.orgId, countryCode: CC, currency: "ZMW",
      amountNgwee: 1_160_000, netNgwee: 1_000_000, taxNgwee: 160_000, incentivesNgwee: 150_000, reference: ref, atMs: Date.now() + 50 * DAY });
    await TP.tpOnPayment(ref);
    expect(await com(ref)).toMatchObject({ amountMinor: 50_000, calc: expect.objectContaining({ marginLimited: true }) });
  });
});

describe("fraud controls, admin attribution and reports", () => {
  it("withhold and reverse; suspending a referral stops new commissions", async () => {
    const r = await referrer("BUYER", "W");
    const a = await applicant("W", r.code);
    const s = await approveAndActivate(a);
    const ref = await pay(s.subId, s.invId);
    await call(TP.admin_tpCommission_decide, as("compliance", { id: ref, action: "withhold", reason: "Investigating link" }));
    expect(await wallet(r.uid)).toMatchObject({ pendingMinor: 0, withheldMinor: 100_000 });
    await call(TP.admin_tpCommission_decide, as("compliance", { id: ref, action: "reverse", reason: "Confirmed collusion" }));
    expect(await com(ref)).toMatchObject({ status: "REVERSED", reversedMinor: 100_000 });
    expect(await wallet(r.uid)).toMatchObject({ withheldMinor: 0, reversedMinor: 100_000 });
    await call(TP.admin_tpReferral_setStatus, as("compliance", { partnerUid: a.uid, action: "suspend", reason: "Collusion" }));
    await invoice(s.subId, "ren1", 1_000_000, "renewal");
    expect(await com(await pay(s.subId, "ren1", 1, Date.now() + 60 * DAY))).toMatchObject({ status: "NOT_ELIGIBLE", reason: "referral_suspended" });
  });
  it("admin attribution for a partner registered without a code is audited; changing it needs a Super Admin", async () => {
    const r = await referrer("SELLER", "X"), r2 = await referrer("SELLER", "X2");
    const a = await applicant("X", null);
    expect((await errOf(call(TP.admin_tpReferral_attribute, as("finance", { partnerUid: a.uid, code: r.code, reason: "short" }))))?.code).toBe("invalid-argument");
    expect((await call(TP.admin_tpReferral_attribute, as("finance", { partnerUid: a.uid, code: r.code, reason: "Introduced at the Lusaka partner day" }))).status).toBe("ACTIVE");
    expect((await errOf(call(TP.admin_tpReferral_attribute, as("finance", { partnerUid: a.uid, code: r2.code, reason: "Correction requested by both" }))))?.code).toBe("permission-denied");
    await call(TP.admin_tpReferral_attribute, SA({ partnerUid: a.uid, code: r2.code, reason: "Correction requested by both" }));
    expect((await db.doc(`tpReferrals/${a.uid}`).get()).get("referrerUid")).toBe(r2.uid);
    expect((await db.collection("tpReferralCorrections").where("partnerUid", "==", a.uid).get()).size).toBe(1);
    expect((await db.collection("growthAudit").where("action", "==", "tp.referral_attribute").where("target", "==", `tpReferrals/${a.uid}`).get()).size).toBe(2);
  });
  it("reports: funnel, money, categories, CSV; never counts registrations as paying", async () => {
    const rep = await call(TP.admin_tpReferral_report, as("finance", {}));
    expect(rep.funnel.registered).toBeGreaterThan(rep.funnel.paying);
    expect(rep.funnel.paying).toBeGreaterThan(0);
    expect(rep.financial.commissionsPaidMinor).toBeGreaterThanOrEqual(150_000);
    expect(rep.byCategory.map((x: any) => x.key)).toEqual(["BUYER", "SELLER", "AGENT", "RIDER"]);
    expect(rep.business.referralRevenueMultiple).toBeGreaterThan(1);
    const csv = await call(TP.admin_tpReferral_report, as("finance", { format: "csv" }));
    expect(csv.csv.split("\n")[0]).toMatch(/^commission,referrerUid,category/);
    expect((await errOf(call(TP.admin_tpReferral_report, as("operations")))) ?.code).toBe("permission-denied");
  });
  it("the whole ledger reconciles", async () => {
    const r = await TP.tpReconcile();
    expect(r.differences).toEqual([]);
  });
});

describe("L. existing Growth Network untouched", () => {
  it("marketplace credit balances aren't affected by partner-referral money", async () => {
    const q = await db.collection("growthWallets").where("tp.ZMW.paidMinor", ">", 0).limit(5).get();
    expect(q.size).toBeGreaterThan(0);
    for (const w of q.docs) expect(Number(w.get("availableNgwee") ?? 0)).toBe(0);
    const tx = await db.collection("growthWalletTx").where("category", "==", "tp_referral").limit(50).get();
    expect(tx.docs.every((d) => Object.keys(d.get("delta")).every((k) => ["pending", "withheld", "payable", "requested", "paid", "reversed", "debt"].includes(k)))).toBe(true);
  });
});
