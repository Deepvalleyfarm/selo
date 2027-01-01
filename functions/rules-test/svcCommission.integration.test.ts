/** Car services: 10% to SeloNaChipa at settlement, shared with a territory partner, a referral partner, both or neither, and with a Growth referrer. */
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "test-key"; process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook"; process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore; let F: typeof import("../src/franchise/admin"); let C: typeof import("../src/franchise/commissions"); let V: typeof import("../src/svc"); let G: typeof import("../src/growth/engine");
const T = Date.now().toString(36), CC = "XJ";
const call = (fn: unknown, req: unknown): Promise<any> => (fn as any).run(req);
const SA = (data: any = {}) => ({ data, auth: { uid: `sa-${T}`, token: { admin: "super_admin", email: "sa@test" } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const as = (uid: string, data: any = {}) => ({ data, auth: { uid, token: { role: "BUYER" } }, rawRequest: { ip: "10.0.0.2", headers: {} } });
const ORG = `sp_${T}`, REF = `sr_${T}`, CITY = `sc${T}`, TOWN = `Svctown${T}`, prov = `prov_${T}`, linked = `lprov_${T}`, cust = `scust_${T}`, sponsor = `sspon_${T}`;
let tid = "", n = 0, growthBefore: any = null;
const balanced = (j: any) => j.lines.reduce((s: number, l: any) => s + l.debitMinor - l.creditMinor, 0) === 0;

/** A finished, paid job, ready to settle. Commission as the server quoted it. */
async function job(o: { provider?: string; totalMinor?: number; location?: any; commissionMinor?: number } = {}) {
  const id = `SJ${T.toUpperCase()}${n++}`, total = o.totalMinor ?? 100_000;
  await db.doc(`svcJobs/${id}`).set({ state: "COMPLETED_BY_PROVIDER", category: "brakes", mode: "WORKSHOP", countryCode: CC, currency: "ZMW", customerUid: cust, customerPhone: "+260971700009", providerUid: o.provider ?? prov,
    location: o.location ?? null, paid: { totalMinor: total, bookingFeeMinor: 0, commissionMinor: o.commissionMinor ?? total / 10, refs: [] }, timeline: [], createdAtMs: Date.now() });
  return id;
}
async function settle(id: string, refund = 0) {
  const s = await V.settleJob(id, refund, "test", "Test");
  const r = (await db.doc(`platformRevenue/rev_svccom_${id}`).get()).data();
  if (r) { await C.processRevenue(`rev_svccom_${id}`, r); await C.processRevenue(`rev_svccom_${id}`, r); } // delivered twice
  expect(balanced((await db.doc(`ledger_journal/sst_${id}`).get()).data())).toBe(true);
  const out = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.reduce((a, d) => a + Number(d.get("amountNgwee")), 0);
  expect(out).toBe(Number((await db.doc(`svcJobs/${id}`).get()).get("paid.totalMinor"))); // every ngwee held leaves escrow once
  return { s: s!, r, lines: (await db.collection("franchiseCommissions").where("sourceId", "==", id).get()).docs.map((d) => d.data()) };
}

beforeAll(async () => {
  db = (await import("../src/config")).db; F = await import("../src/franchise/admin"); C = await import("../src/franchise/commissions"); V = await import("../src/svc"); G = await import("../src/growth/engine");
  const L = await import("../src/lipila"); L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "L" }), { status: 200 })) as any, async () => undefined);
  const P = `spv${T}`, at = { lat: -49.5, lng: -29.5 };
  await db.doc(`geoProvinces/${P}`).set({ name: "S Province", slug: P, countryCode: CC, centroid: at, isActive: true });
  await db.doc(`geoCities/${CITY}`).set({ provinceId: P, name: TOWN, slug: CITY, centroid: at, radiusM: 15000, defaultZoom: 12, isActive: true });
  await db.doc(`zones/sz${T}`).set({ cityId: CITY, name: "S Zone", slug: `sz${T}`, type: "suburb", centroid: at, radiusM: 3000, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  await call(F.admin_country_save, SA({ code: CC, name: "Sland", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "exclusive", ratePct: 16, label: "VAT" }, policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 7] } }));
  await call(F.admin_territory_save, SA({ name: `Scity-${T}`, slug: `scity-${T}`, type: "city", countryCode: CC, areaIds: [`city:${CITY}`], exclusive: true, published: true }));
  tid = (await db.collection("territories").where("countryCode", "==", CC).get()).docs[0].id;
  await call(C.admin_commissionSchedule_save, SA({ countryCode: CC, useRecommended: true }));
  for (const [org, terr] of [[ORG, [tid]], [REF, []]] as const) {
    await db.doc(`orgs/${org}`).set({ kind: "territory_partner", name: org, status: "active", countryCode: CC, modules: ["automotive"], streams: null });
    await db.doc(`franchiseSubscriptions/sub_${org}`).set({ partnerOrgId: org, territoryIds: terr, status: "ACTIVE" });
  }
  await F.assignTerritory("sa@test", tid, "partner", ORG, "Test partner");
  await db.doc(`franchiseAgreements/agr_${ORG}`).set({ partnerOrgId: ORG, territoryIds: [tid], status: "ACCEPTED" });
  await db.doc(`franchiseConfig/partnerProgramme_${CC}`).set({ attributionEnabled: true, commissionEnabled: true });
  await db.doc(`partnerCustomers/${linked}`).set({ orgId: REF, status: "active", sinceMs: Date.now() - 1000 });
  for (const u of [prov, linked]) { await db.doc(`users/${u}`).set({ fullName: u, role: "SELLER", accountStatus: "ACTIVE", countryCode: CC, currency: "ZMW", msisdn: `+26097${String(1e6 + n++)}` }); await db.doc(`svcProviders/${u}`).set({ town: TOWN, countryCode: CC, currency: "ZMW", status: "VERIFIED" }); }
  for (const u of [cust, sponsor]) await db.doc(`users/${u}`).set({ fullName: u, role: "BUYER", accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW" });
  growthBefore = (await db.doc("growthConfig/main").get()).data() ?? null;
});
afterAll(async () => { if (growthBefore) await db.doc("growthConfig/main").set(growthBefore); else await db.doc("growthConfig/main").delete(); (await import("../src/growth/store")).clearGrowthCache(); });

describe("the 10% and who shares it", () => {
  it("partner only: K1,000 job → provider K900, partner 20% of K100, SeloNaChipa keeps the rest", async () => {
    const { s, r, lines } = await settle(await job());
    expect(s).toMatchObject({ providerMinor: 90_000, commissionMinor: 10_000, refundMinor: 0 });
    expect(r).toMatchObject({ source: "service_commission", amountNgwee: 10_000, countryCode: CC, providerUid: prov, customerUid: cust, grossNgwee: 100_000 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "territory", orgId: ORG, stream: "automotive", amountNgwee: 2_000, status: "pending" });
  });
  it("partner and referral partner: only the referral partner is paid", async () => {
    const { lines } = await settle(await job({ provider: linked }));
    expect(lines).toHaveLength(1); expect(lines[0]).toMatchObject({ kind: "referral", orgId: REF, amountNgwee: 2_000 });
  });
  it("referral partner only: the job was outside any territory", async () => {
    const { s, lines } = await settle(await job({ provider: linked, location: { lat: -35.1, lng: -15.1 } }));
    expect(s.providerMinor).toBe(90_000); expect(lines.map((l) => [l.kind, l.orgId, l.amountNgwee])).toEqual([["referral", REF, 2_000]]);
  });
  it("neither: SeloNaChipa keeps the full 10%", async () => {
    const { s, r, lines } = await settle(await job({ location: { lat: -35.1, lng: -15.1 } }));
    expect(s.providerMinor).toBe(90_000); expect(r!.amountNgwee).toBe(10_000); expect(lines).toEqual([]);
  });
  it("part refund: commission and the partner's share fall together; full refund: none", async () => {
    const a = await settle(await job(), 40_000);
    expect(a.s).toMatchObject({ refundMinor: 40_000, commissionMinor: 6_000, providerMinor: 54_000 }); expect(a.lines[0].amountNgwee).toBe(1_200);
    const b = await settle(await job(), 100_000);
    expect(b.s).toMatchObject({ commissionMinor: 0, providerMinor: 0 }); expect(b.r).toBeUndefined(); expect(b.lines).toEqual([]);
  });
  it("settling twice pays once", async () => {
    const id = await job(); await Promise.allSettled([V.settleJob(id, 0, "a", "x"), V.settleJob(id, 0, "b", "x")]);
    expect((await db.collection("escrow_ledger").where("orderId", "==", id).get()).size).toBe(2); expect(await V.settleJob(id, 0, "c", "x")).toBeNull();
  });
  it("rates set to 100% still can't pay out more than the commission", async () => {
    await db.doc(`commissionSchedules/${CC}_c1`).update({ "ratesPct.automotive": 100, referralRatesPct: { automotive: 100 }, territoryShareWhenReferredPct: 100, deductibleCostPct: 0 });
    const { s, lines } = await settle(await job({ provider: linked }));
    await db.doc(`commissionSchedules/${CC}_c1`).update({ "ratesPct.automotive": 20, referralRatesPct: {}, territoryShareWhenReferredPct: 0 });
    expect(lines).toHaveLength(2); expect(lines.reduce((a, l) => a + l.amountNgwee, 0)).toBeLessThanOrEqual(8_000); // 10,000 less Growth's 20% ceiling
    expect(s.providerMinor).toBe(90_000);
  });
  it("a Growth referrer is paid from the commission, once, on top of a partner's share", async () => {
    const st = await import("../src/growth/store"), U = await import("../src/growth/user");
    await db.doc("growthConfig/main").set({ accrualEnabled: true, settlementDelayHours: 0 }, { merge: true }); st.clearGrowthCache();
    await call(U.growth_enrol, as(sponsor, { accept: true, termsVersion: (await st.growthConfig(true)).termsVersion }));
    await st.ensureProfile(cust); await db.doc(`growthProfiles/${cust}`).set({ sponsorUid: sponsor, ancestors: [sponsor] }, { merge: true });
    const { r, lines } = await settle(await job()); const src = G.serviceSource(r!)!;
    const cfg = await st.growthConfig(true);
    const res = [await G.accrue({ ...src, countryCode: "ZM" }, cfg), await G.accrue({ ...src, countryCode: "ZM" }, cfg)];
    expect(res.map((x) => x.status)).toEqual(["accrued", "duplicate"]);
    const got = (await db.collection("growthCommissions").where("calcId", "==", src.calcId).get()).docs.map((d) => d.data());
    expect(got).toHaveLength(1); expect(got[0]).toMatchObject({ beneficiaryUid: sponsor, category: "service" });
    // K100 − 16.5/116.5 tax − 2.5% of K1,000 − K0.50 = K60.34 eligible; 5% = K3.01
    expect(got[0].amountNgwee).toBe(301);
    expect(got[0].amountNgwee + lines.reduce((a, l) => a + l.amountNgwee, 0)).toBeLessThan(10_000);
  });
});
