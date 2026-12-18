/**
 * Territory Partner application fees on the Firestore emulator: quotes priced from the Global Franchise Control Centre
 * fee rule (components, duration, category, tax), dedupe, versioning after a rule change, expiry and recalculation,
 * payment (application fee + refundable deposit, separate ledger lines), tampered amounts ignored, duplicate payments,
 * partial approval with refunds, pending territories, deposit applied when the partner proceeds, decline, reject, reconcile.
 * Uses its own test country (XF).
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
let Q: typeof import("../src/franchise/quotes");
const T = Date.now().toString(36);
const CC = "XF";
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const as = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const SA = (data: Record<string, unknown> = {}) => as("super_admin", data);
const user = (uid: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000) - 10 } }, rawRequest: { ip: "10.0.0.2", headers: {} } });
const num = (k: number) => `+26096${String(Date.now() % 1e6).padStart(6, "0")}${k}`;
const tid = (k: string) => `ter_xf${k}-${T}`;
const U = { a: `fa_${T}`, b: `fb_${T}`, c: `fc_${T}` };
const NAMES: Record<string, string> = { a: "Chanda Phiri", b: "Bupe Zulu", c: "Mapalo Tembo" };
const MS: Record<string, string> = {};
const S: Record<string, any> = {};
const sent: any[] = [];
const collects = () => sent.filter((b) => String(b.referenceId ?? "").startsWith("SELO-FAP-"));
const app = (who: "a" | "b" | "c", extra: Record<string, unknown>) => ({
  personal: { fullName: NAMES[who], nationalId: `11111${who}/10/1` }, business: { legalName: `XF ${who} ${T} Ltd`, registrationNumber: "120240009", tpin: "1001234500", address: "Plot 9" },
  kyc: { idDocument: `kyc/${U[who]}/id.jpg`, businessCertificate: `kyc/${U[who]}/pacra.jpg` },
  operatingPlan: "Recruit riders and sellers across the territory in the first quarter, with a support desk and weekly onboarding days.", staffing: { staffCount: 4 }, ...extra });
const verify = async (appId: string) => {
  for (const c of ["identity", "business"]) await call(PT.admin_partnerApplication_check, as("compliance", { applicationId: appId, check: c, result: "verified" }));
  await call(PT.admin_partnerApplication_check, as("operations", { applicationId: appId, check: "suitability", result: "verified" }));
};
const RULE = { countryCode: CC, fixedByType: { city: 1_000_000, zone: 300_000 }, bundles: [{ minTerritories: 3, discountPct: 10 }],
  components: [{ id: "parcels", label: "Parcels & courier", price: { mode: "fixed", amount: 200_000 }, streams: ["parcel", "courier"] },
    { id: "rides", label: "Rides", price: { mode: "pct_of_territory", pct: 10 }, streams: ["delivery"] }],
  componentBundles: [{ minComponents: 2, discountPct: 5 }], durations: [{ months: 12, label: "1 year", discountPct: 0 }, { months: 24, label: "2 years", discountPct: 5 }],
  partnerCategories: [{ id: "company", label: "Company", adjustmentPct: 0 }, { id: "coop", label: "Cooperative", adjustmentPct: -10 }],
  quoteValidityDays: 7, applicationFeeMinor: 25_000, collectAtApplication: true };
const ledger = async (appId: string) => (await db.collection("franchiseLedger").where("applicationId", "==", appId).get()).docs.map((d) => ({ id: d.id, ...d.data() } as any));
const settlePayouts = async (appId: string) => { for (const r of (await db.collection("franchiseRefunds").where("applicationId", "==", appId).get()).docs) await db.doc(`payouts/${r.id}`).update({ status: "DISBURSED" }); };

beforeAll(async () => {
  db = (await import("../src/config")).db;
  F = await import("../src/franchise/admin");
  PT = await import("../src/franchise/partners");
  Q = await import("../src/franchise/quotes");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (_u: any, init: any) => { sent.push(JSON.parse(String(init?.body ?? "{}"))); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-P" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  let k = 0;
  for (const [key, uid] of Object.entries(U)) { MS[key] = num(k++); await db.doc(`users/${uid}`).set({ fullName: NAMES[key], msisdn: MS[key], role: "BUYER" }); }
  await call(F.admin_country_save, SA({ code: CC, name: "XF-land", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "exclusive", ratePct: 16, label: "VAT" },
    policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [30, 7] } }));
  S.rule1 = (await call(F.admin_feeRule_save, SA({ ...RULE, effectiveFromMs: Date.now() - 60_000 }))).id;
  const KS = ["a", "b", "c", "d", "e"];
  await db.doc(`geoProvinces/xfp${T}`).set({ name: "P", slug: `xfp${T}`, countryCode: CC, centroid: { lat: -45, lng: -25 }, isActive: true });
  for (const k2 of KS) await db.doc(`geoCities/xfc${k2}${T}`).set({ provinceId: `xfp${T}`, name: `C${k2}`, slug: `xfc${k2}${T}`, centroid: { lat: -45, lng: -25 }, radiusM: 9000, defaultZoom: 12, isActive: true });
  await db.doc(`zones/xfz${T}`).set({ cityId: `xfca${T}`, name: "Zone A", slug: `xfz${T}`, type: "suburb", centroid: { lat: -45, lng: -25 }, radiusM: 2000, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  for (const k2 of KS) {
    const c = `xfc${k2}${T}`;
    await call(F.admin_territory_save, SA({ name: `XF${k2}-${T}`, slug: `xf${k2}-${T}`, type: "city", countryCode: CC, areaIds: [`city:${c}`], exclusive: true, published: true }));
  }
  S.tpl = (await call(PT.admin_agreementTemplate_create, SA({ countryCode: CC, standard: true }))).id;
  await call(PT.admin_agreementTemplate_submit, SA({ id: S.tpl }));
  await call(PT.admin_agreementTemplate_approve, SA({ id: S.tpl, counselName: "Test Counsel", reviewedOn: "2026-12-01" }));
});

describe("quotes come from the Global Franchise Control Centre rule", () => {
  it("applicants see the configured components, durations, categories and fees", async () => {
    const pub = await call(PT.partner_publicTerritories, { data: {} });
    const o = pub.quoteOptions[CC];
    expect(o.components.map((c: any) => c.id)).toEqual(["parcels", "rides"]);
    expect(o.durations.map((d: any) => d.months)).toEqual([12, 24]);
    expect(o.applicationFeeMinor).toBe(25_000);
    expect(o.collectAtApplication).toBe(true);
  });
  it("itemised quote per territory and component; amounts sent by the browser are ignored; repeat requests reuse the quote", async () => {
    const input = { territoryIds: [tid("a"), tid("b"), tid("c")], componentIds: ["parcels", "rides"], durationMonths: 24, categoryId: "coop", total: 1, amount: 1, lines: [] };
    const r = await call(Q.partner_quote, user(U.a, input));
    const q = r.quote;
    expect(r.problems).toEqual([]);
    expect(q.lines).toHaveLength(9);
    expect(q.lines.slice(0, 3).map((l: any) => [l.componentLabel, l.listAmount])).toEqual([["Territory rights", 2_000_000], ["Parcels & courier", 400_000], ["Rides", 200_000]]);
    // 3 territories × 2.6m for two years; −10% territories, −5% components, −5% two years, −10% cooperative; +16% VAT
    let net = 7_800_000; for (const p of [10, 5, 5, 10]) net -= Math.round((net * p) / 100);
    expect(q.netTotal).toBe(net);
    expect(q.total).toBe(net + Math.round(net * 0.16));
    expect(q.lines.reduce((a: number, l: any) => a + l.total, 0)).toBe(q.total);
    expect(q.applicationFee).toEqual({ amount: 25_000, tax: 4_000, total: 29_000, refundable: false });
    expect(q.payableNow).toBe(29_000 + q.total);
    expect(q.ruleVersion.ruleId).toBe(S.rule1);
    expect(q.expiresMs - q.createdAtMs).toBe(7 * 86_400_000);
    expect((await call(Q.partner_quote, user(U.a, input))).quote.ref).toBe(q.ref);
    S.q1 = q;
  });
  it("a later rule change gives new quotes a new version but never changes the stored quote", async () => {
    S.rule2 = (await call(F.admin_feeRule_save, SA({ ...RULE, fixedByType: { city: 1_200_000 }, effectiveFromMs: Date.now() - 1000 }))).id;
    const r = await call(Q.partner_quote, user(U.a, { territoryIds: [tid("a"), tid("b"), tid("c")], componentIds: ["parcels", "rides"], durationMonths: 24, categoryId: "coop" }));
    expect(r.quote.ref).not.toBe(S.q1.ref);
    expect(r.quote.ruleVersion.ruleId).toBe(S.rule2);
    expect(r.quote.total).toBeGreaterThan(S.q1.total);
    expect((await db.doc(`franchiseQuotes/${S.q1.ref}`).get()).get("total")).toBe(S.q1.total);
  });
  it("a missing category is a problem, not a price", async () => {
    const r = await call(Q.partner_quote, user(U.a, { territoryIds: [tid("a")] }));
    expect(r.quote).toBeNull();
    expect(r.problems.join()).toMatch(/category/);
  });
});

describe("applying and paying on the quote", () => {
  it("submitting on a live quote locks its amounts, even after the rule changed", async () => {
    const r = await call(PT.partner_applicationSubmit, user(U.a, app("a", { territoryIds: [tid("a"), tid("b"), tid("c")], componentIds: ["parcels", "rides"], durationMonths: 24,
      categoryId: "coop", quoteRef: S.q1.ref, totalNgwee: 5 })));
    S.appA = r.applicationId;
    expect(r.quoteRef).toBe(S.q1.ref);
    expect(r.paymentDue).toBe(S.q1.payableNow);
    const q = (await db.doc(`franchiseQuotes/${S.q1.ref}`).get()).data()!;
    expect(q).toMatchObject({ status: "LOCKED", applicationId: S.appA });
  });
  it("approval waits for the money due with the application", async () => {
    await verify(S.appA);
    expect((await errOf(call(PT.admin_partnerApplication_approve, SA({ applicationId: S.appA, templateId: S.tpl }))))?.message).toMatch(/hasn't paid/);
  });
  it("pays the quoted amount only; the confirmed quote must match; a second tap doesn't charge twice", async () => {
    expect((await errOf(call(Q.partner_applicationPay, user(U.a, { applicationId: S.appA, quoteRef: "FQ-other", walletMsisdn: MS.a }))))?.message).toMatch(/quote has changed/);
    const before = collects().length;
    const p = await call(Q.partner_applicationPay, user(U.a, { applicationId: S.appA, quoteRef: S.q1.ref, walletMsisdn: MS.a, amountNgwee: 100 }));
    expect(p.amountNgwee).toBe(S.q1.payableNow);
    const again = await call(Q.partner_applicationPay, user(U.a, { applicationId: S.appA, quoteRef: S.q1.ref, walletMsisdn: MS.a }));
    expect(again).toMatchObject({ reference: p.reference, alreadyRequested: true });
    expect(collects().length).toBe(before + 1);
    expect(collects().at(-1).amount).toBe(S.q1.payableNow / 100);
    S.payA = p.reference;
  });
  it("the callback records the application fee and the refundable deposit separately, once", async () => {
    expect(await Q.onApplicationPayment(S.payA, true)).toBe("paid");
    expect(await Q.onApplicationPayment(S.payA, true)).toBe("duplicate");
    const a = (await db.doc(`franchiseApplications/${S.appA}`).get()).data()!;
    expect(a.fees).toMatchObject({ status: "PAID", paid: S.q1.payableNow, applicationFeePaid: 29_000, depositPaid: S.q1.total, depositHeld: S.q1.total });
    const led = await ledger(S.appA);
    expect(led.find((l) => l.type === "application_fee")).toMatchObject({ amountNgwee: 29_000, refundable: false, quoteRef: S.q1.ref });
    expect(led.find((l) => l.type === "subscription_deposit")).toMatchObject({ amountNgwee: S.q1.total, refundable: true });
    expect((await db.doc(`franchiseQuotes/${S.q1.ref}`).get()).get("status")).toBe("PAID");
  });
});

describe("partial approval, pending territories, refunds and proceeding", () => {
  it("approves some selections, refunds the rejected ones against the quote and payment, keeps pending separate", async () => {
    const r = await call(PT.admin_partnerApplication_approve, SA({ applicationId: S.appA, templateId: S.tpl, decisions: { [tid("b")]: "rejected", [tid("c")]: "pending", [`${tid("a")}~rides`]: "rejected" } }));
    Object.assign(S, { org: r.orgId, sub: r.subscriptionId, agr: r.agreementId });
    const line = (id: string) => S.q1.lines.find((l: any) => l.lineId === id);
    const approvedTotal = line(tid("a")).total + line(`${tid("a")}~parcels`).total;
    expect(r.invoiceTotalNgwee).toBe(approvedTotal);
    const rejected = [tid("b"), `${tid("b")}~parcels`, `${tid("b")}~rides`, `${tid("a")}~rides`].reduce((s, id) => s + line(id).total, 0);
    expect(r.refund.amountNgwee).toBe(rejected);
    const ref = (await db.doc(`franchiseRefunds/${r.refund.reference}`).get()).data()!;
    expect(ref).toMatchObject({ quoteRef: S.q1.ref, paymentReferences: [S.payA], kind: "unsuccessful" });
    expect((await db.doc(`payouts/${r.refund.reference}`).get()).get("amountNgwee")).toBe(rejected);
    const inv = (await db.doc(`franchiseSubscriptions/${S.sub}/invoices/${(await db.doc(`franchiseSubscriptions/${S.sub}`).get()).get("currentInvoiceId")}`).get()).data()!;
    expect(inv).toMatchObject({ quoteRef: S.q1.ref, termMonths: 24, totalNgwee: approvedTotal });
    const a = (await db.doc(`franchiseApplications/${S.appA}`).get()).data()!;
    expect(a.fees.depositHeld).toBe(S.q1.total - rejected);
    expect(a.approvedTerritoryIds).toEqual([tid("a")]);
    expect((await db.doc(`territoryReservations/${tid("b")}`).get()).exists).toBe(false);
    expect((await db.doc(`territoryReservations/${tid("c")}`).get()).get("applicationId")).toBe(S.appA);
  });
  it("activation waits for the pending territory; rejecting it refunds its share", async () => {
    expect((await errOf(call(PT.admin_partner_activate, SA({ applicationId: S.appA, paymentArrangement: "Agreed by finance on call" }))))).not.toBeNull();
    const r = await call(PT.admin_partnerApplication_decidePending, SA({ applicationId: S.appA, territoryId: tid("c"), decision: "rejected", reason: "Capacity in this city" }));
    const cTotal = S.q1.lines.filter((l: any) => l.territoryId === tid("c")).reduce((s: number, l: any) => s + l.total, 0);
    expect(r.refund.amountNgwee).toBe(cTotal);
    expect((await call(PT.admin_partnerApplication_decidePending, SA({ applicationId: S.appA, territoryId: tid("c"), decision: "rejected", reason: "Again please" })).catch((e: any) => e.code))).toBe("failed-precondition");
  });
  it("proceeding (accepting the agreement) applies the approved share to the first invoice; activation then needs no arrangement", async () => {
    const agr = (await db.doc(`franchiseAgreements/${S.agr}`).get()).data()!;
    await call(PT.partner_agreementAccept, user(U.a, { orgId: S.org, agreementId: S.agr, contentHash: agr.contentHash, confirm: true, fullName: NAMES.a }));
    const s = (await db.doc(`franchiseSubscriptions/${S.sub}`).get()).data()!;
    const inv = (await db.doc(`franchiseSubscriptions/${S.sub}/invoices/${s.currentInvoiceId}`).get()).data()!;
    expect(inv.status).toBe("PAID");
    expect(s.status).toBe("ACTIVE");
    expect(new Date(s.expiresMs).getUTCFullYear() - new Date(s.startMs).getUTCFullYear()).toBe(2);
    const a = (await db.doc(`franchiseApplications/${S.appA}`).get()).data()!;
    expect(a.fees).toMatchObject({ depositHeld: 0, depositApplied: inv.totalNgwee });
    const pay = (await db.doc(`franchiseSubscriptions/${S.sub}/payments/SELO-FAP-${S.appA}-APPLIED`).get()).data()!;
    expect(pay).toMatchObject({ source: "application_deposit", quoteRef: S.q1.ref, amountNgwee: inv.totalNgwee });
    expect((await db.doc(`franchiseLedger/SELO-FAP-${S.appA}-APPLIED`).get()).get("type")).toBe("subscription_payment");
    expect(await Q.applyDeposit(S.appA)).toBeNull();
    const act = await call(PT.admin_partner_activate, SA({ applicationId: S.appA }));
    expect(act.operatingAccessStartsOnPayment).toBe(false);
    expect((await F.partnerOperatingAccess(S.org, tid("a"))).allowed).toBe(true);
    expect((await F.partnerOperatingAccess(S.org, tid("b"))).allowed).toBe(false);
  });
  it("business components control operating access per stream in each territory", async () => {
    const acc = await F.partnerOperatingAccess(S.org, tid("a"));
    expect(acc.streams).toEqual(["marketplace", "restaurant", "restaurant_ops", "parcel", "courier", "mobility", "automotive", "advertising", "property"]);
    expect((await F.partnerOperatingAccess(S.org, tid("a"), Date.now(), "parcel")).allowed).toBe(true);
    expect((await F.partnerOperatingAccess(S.org, tid("a"), Date.now(), "marketplace")).allowed).toBe(true);
    const rides = await F.partnerOperatingAccess(S.org, tid("a"), Date.now(), "delivery");
    expect(rides).toMatchObject({ allowed: false, reason: "component_not_subscribed:delivery" });
    const ov = await call(PT.partner_overview, user(U.a, { orgId: S.org }));
    expect(ov.territories[0].streams).not.toContain("delivery");
  });
  it("and commissions: the partner earns on parcels and the marketplace, not on delivery it didn't subscribe to", async () => {
    const C = await import("../src/franchise/commissions");
    await call(C.admin_commissionSchedule_save, SA({ countryCode: CC, useRecommended: true }));
    await db.doc(`orders/xfo${T}`).set({ state: "COMPLETED", pickupGeo: { lat: -45, lng: -25 }, totalNgwee: 50_000 });
    await db.doc(`parcels/xfp${T}`).set({ status: "DELIVERED", pickup: { lat: -45, lng: -25 } });
    const rev = async (id: string, data: Record<string, unknown>) => { await db.doc(`platformRevenue/${id}`).set(data); return C.processRevenue(id, data); };
    expect(await rev(`xfr1${T}`, { source: "order_rider_fees", orderId: `xfo${T}`, amountNgwee: 10_000, breakdown: { seller_platform_fee: 4_000 } })).toBe("earned");
    const lines = (await db.collection("franchiseCommissions").where("revenueId", "==", `xfr1${T}`).get()).docs.map((d) => d.data());
    expect(lines.map((l) => [l.stream, l.orgId, l.amountNgwee])).toEqual([["marketplace", S.org, 800]]);
    const ev = (await db.doc(`franchiseRevenueEvents/xfr1${T}`).get()).data()!;
    expect(ev).toMatchObject({ territoryId: tid("a"), reason: "ok", notSubscribedStreams: ["delivery"] });
    expect(await rev(`xfr2${T}`, { source: "parcel_fees", kind: "parcel", orderId: `xfp${T}`, amountNgwee: 5_000 })).toBe("earned");
    expect((await db.doc(`franchiseCommissions/xfr2${T}_t_parcel`).get()).get("amountNgwee")).toBe(1_000);
    expect(await rev(`xfr3${T}`, { source: "order_rider_fees", orderId: `xfo${T}`, amountNgwee: 6_000, breakdown: { seller_platform_fee: 0 } })).toBe("stamped");
    expect((await db.doc(`franchiseRevenueEvents/xfr3${T}`).get()).get("reason")).toBe("component_not_subscribed");
  });
});

describe("expiry, decline, rejection and reconciliation", () => {
  it("an unpaid quote that expired is recalculated at the current rule before any payment", async () => {
    const r = await call(PT.partner_applicationSubmit, user(U.b, app("b", { territoryIds: [tid("d")], categoryId: "company" })));
    S.appB = r.applicationId;
    expect(r.quote.ruleVersion.ruleId).toBe(S.rule2);
    await db.doc(`franchiseQuotes/${r.quoteRef}`).update({ expiresMs: Date.now() - 1 });
    const p = await call(Q.partner_applicationPay, user(U.b, { applicationId: S.appB, quoteRef: r.quoteRef, walletMsisdn: MS.b }));
    expect(p.requoted).toBe(true);
    expect(p.quote.supersedes).toBe(r.quoteRef);
    expect((await db.doc(`franchiseQuotes/${r.quoteRef}`).get()).get("status")).toBe("SUPERSEDED");
    expect((await errOf(call(Q.partner_applicationPay, user(U.b, { applicationId: S.appB, quoteRef: r.quoteRef, walletMsisdn: MS.b }))))?.message).toMatch(/changed/);
    const ok = await call(Q.partner_applicationPay, user(U.b, { applicationId: S.appB, quoteRef: p.quote.ref, walletMsisdn: MS.b }));
    expect(ok.amountNgwee).toBe(p.quote.payableNow);
    expect(await Q.onApplicationPayment(ok.reference, true)).toBe("paid");
  });
  it("declining after approval in principle refunds the whole subscription fee and keeps the processing fee", async () => {
    await verify(S.appB);
    const ap = await call(PT.admin_partnerApplication_approve, SA({ applicationId: S.appB, templateId: S.tpl }));
    const r = await call(PT.partner_applicationDecline, user(U.b, { applicationId: S.appB }));
    const a = (await db.doc(`franchiseApplications/${S.appB}`).get()).data()!;
    expect(a.status).toBe("DECLINED");
    expect(r.refund.amountNgwee).toBe(a.fees.depositPaid);
    expect(a.fees).toMatchObject({ depositHeld: 0, applicationFeePaid: 29_000 });
    expect((await db.doc(`franchiseSubscriptions/${ap.subscriptionId}`).get()).get("status")).toBe("TERMINATED");
  });
  it("an unsuccessful application is refunded in full (deposit), never the processing fee; a late second payment is returned", async () => {
    const r = await call(PT.partner_applicationSubmit, user(U.c, app("c", { territoryIds: [tid("e")], categoryId: "company", componentIds: ["parcels"] })));
    S.appC = r.applicationId;
    const p1 = await call(Q.partner_applicationPay, user(U.c, { applicationId: S.appC, quoteRef: r.quoteRef, walletMsisdn: MS.c }));
    await db.doc(`franchiseApplications/${S.appC}`).update({ [`fees.pending.1.atMs`]: Date.now() - 11 * 60_000 });
    const p2 = await call(Q.partner_applicationPay, user(U.c, { applicationId: S.appC, quoteRef: r.quoteRef, walletMsisdn: MS.c }));
    expect(p2.reference).not.toBe(p1.reference);
    expect(await Q.onApplicationPayment(p1.reference, true)).toBe("paid");
    expect(await Q.onApplicationPayment(p2.reference, true)).toBe("paid_with_refund");
    const dup = (await db.collection("franchiseRefunds").where("applicationId", "==", S.appC).get()).docs.map((d) => d.data());
    expect(dup).toEqual([expect.objectContaining({ kind: "duplicate", amountNgwee: r.paymentDue, paymentReferences: [p2.reference] })]);
    const rej = await call(PT.admin_partnerApplication_reject, SA({ applicationId: S.appC, reason: "Did not meet suitability" }));
    expect(rej.refund.amountNgwee).toBe(r.quote.total);
    const a = (await db.doc(`franchiseApplications/${S.appC}`).get()).data()!;
    expect(a.fees).toMatchObject({ depositHeld: 0, depositRefunded: r.quote.total, applicationFeePaid: 29_000 });
  });
  it("reconciliation: payments, ledger, held deposits, refunds and quotes agree", async () => {
    for (const id of [S.appA, S.appB, S.appC]) await settlePayouts(id);
    const r = await call(Q.admin_franchise_applicationReconcile, as("finance"));
    expect(r.issues.filter((i: any) => [S.appA, S.appB, S.appC].includes(i.applicationId))).toEqual([]);
    const subs = await F.reconcileSubscriptions();
    expect(subs.issues.filter((i: any) => i.subscriptionId === S.sub)).toEqual([]);
  });
  it("applicants and the public can't read quotes or payments directly", async () => {
    expect((await errOf(call(Q.admin_franchise_quotes, user(U.a))))?.code).toBeDefined();
    const list = await call(Q.admin_franchise_quotes, as("finance"));
    expect(list.quotes.some((q: any) => q.ref === S.q1.ref)).toBe(true);
  });
});
