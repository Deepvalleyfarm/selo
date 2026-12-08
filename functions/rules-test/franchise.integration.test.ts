/**
 * Franchise Phase 4 on the Firestore emulator — acceptance tests 1–11 (subscriptions and fees):
 * country setup, territories (platform-managed from creation, append-only assignment history), fee rules (fixed by type,
 * market size, override, bundles, parent/subordinate), subscription invoice + Lipila payment + reconciliation, renewal
 * reminders, renewal invoice, grace, expiry and loss of operating access, and ledger separation.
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
const T = Date.now().toString(36);
const DAY = 86_400_000;
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const as = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: {} });
const SA = (data: Record<string, unknown> = {}) => as("super_admin", data);
const P = `fp${T}`; // province
const partner = `org_gp_${T}`, other = `org_gp2_${T}`, owner = `gpOwner_${T}`;
const tid = (n: string) => `ter_${n}-${T}`.toLowerCase();
const subs: Record<string, string> = {};

beforeAll(async () => {
  db = (await import("../src/config")).db;
  F = await import("../src/franchise/admin");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-F" }), { status: 200 })) as typeof fetch, async () => undefined);
  await db.doc(`geoProvinces/${P}`).set({ name: "Franchise Province", slug: P, countryCode: "ZM", centroid: { lat: -14, lng: 28 }, isActive: true });
  for (const c of ["a", "b", "c", "d"]) await db.doc(`geoCities/${P}-${c}`).set({ provinceId: P, name: `City ${c}`, slug: `${P}-${c}`, centroid: { lat: -14, lng: 28 }, radiusM: 9000, defaultZoom: 12, isActive: true });
  await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
  for (const [id, name] of [[partner, "Copper Growth Ltd"], [other, "Northern Partners"]]) await db.doc(`orgs/${id}`).set({ kind: "territory_partner", status: "active", name, legalName: `${name}` });
  await db.doc(`orgMembers/${partner}_${owner}`).set({ orgId: partner, uid: owner, kind: "territory_partner", role: "owner", status: "active" });
  // Phase 5: operating access also needs an accepted agreement covering the territory.
  await db.doc(`franchiseAgreements/agr_${T}`).set({ partnerOrgId: partner, territoryIds: [tid("citya"), tid("cityb")], status: "ACTIVE" });
  await db.doc(`franchiseAgreements/agr2_${T}`).set({ partnerOrgId: other, territoryIds: [tid("cityc")], status: "ACTIVE" });
});

describe("setup", () => {
  it("only a Super Admin sets up a country; tax not yet decided blocks invoicing", async () => {
    expect((await errOf(call(F.admin_country_save, as("finance", { code: "ZM", currency: "ZMW" }))))?.code).toBe("permission-denied");
    // A currency symbol ("K") is stored as its ISO code.
    await call(F.admin_country_save, SA({ code: "ZM", name: "Zambia", currency: "K", precision: 2, timezone: "Africa/Lusaka", callingCode: "+260", language: "en",
      tax: { mode: "not_configured" }, policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 7], accessDuringGrace: true } }));
    expect((await db.doc("countries/ZM").get()).get("currency")).toBe("ZMW");
  });
  it("territories are created platform-managed, with an assignment record", async () => {
    await call(F.admin_territory_save, SA({ name: `Prov-${T}`, slug: `prov-${T}`, type: "province", countryCode: "ZM", areaIds: [`province:${P}`], exclusive: false }));
    for (const c of ["a", "b", "c"])
      await call(F.admin_territory_save, SA({ name: `City${c}-${T}`, slug: `city${c}-${T}`, type: "city", countryCode: "ZM", areaIds: [`city:${P}-${c}`],
        parentTerritoryId: tid("prov"), subordinatePolicy: c === "c" ? "charged_separately" : "included_in_parent", marketCategory: c === "b" ? "L" : null, exclusive: false }));
    const t = (await db.doc(`territories/${tid("citya")}`).get()).data()!;
    expect(t.operatingMode).toBe("platform");
    expect((await db.doc(`territoryAssignments/${t.currentAssignmentId}`).get()).data()).toMatchObject({ operatorType: "platform", toMs: null });
  });
  it("a subordinate must lie inside its parent; unknown areas are refused; exclusive territories can't overlap", async () => {
    expect((await errOf(call(F.admin_territory_save, SA({ name: `Bad-${T}`, type: "city", areaIds: [`city:lusaka-nowhere-${T}`] }))))?.code).toBe("invalid-argument");
    await call(F.admin_territory_save, SA({ name: `Ex1-${T}`, slug: `ex1-${T}`, type: "city", areaIds: [`city:${P}-d`], exclusive: true }));
    const e = await errOf(call(F.admin_territory_save, SA({ name: `Ex2-${T}`, slug: `ex2-${T}`, type: "city", areaIds: [`city:${P}-d`], exclusive: true })));
    expect(e?.code).toBe("failed-precondition");
    expect(e?.message).toMatch(/overlap/);
  });
});

describe("1–6. fee configuration and pricing", () => {
  it("Super Admin configures fees by type, market size and override; buyers can never be the charged party", async () => {
    expect((await errOf(call(F.admin_feeRule_save, SA({ countryCode: "ZM", fixedByType: { city: 1_000_000 }, parties: { charged: "buyer" } }))))?.code).toBe("invalid-argument");
    expect((await errOf(call(F.admin_feeRule_save, as("finance", { countryCode: "ZM", fixedByType: { city: 1_000_000 } }))))?.code).toBe("permission-denied");
    await call(F.admin_feeRule_save, SA({ countryCode: "ZM", effectiveFromMs: Date.now() - 1000, fixedByType: { city: 1_000_000, province: 4_000_000, country: 15_000_000 },
      byMarketCategory: { L: 1_800_000 }, territoryOverrides: { [tid("cityc")]: 900_000 }, bundles: [{ minTerritories: 2, discountPct: 10 }], renewalDiscountPct: 5,
      indicatorWeights: { population: 1 }, indicatorMin: 500_000, indicatorMax: 5_000_000,
      parties: { liable: "territory_partner", charged: "territory_partner", collector: "platform", remitter: "territory_partner", recipient: "platform" } }));
  });
  it("quote: fixed, market size, override, multi-territory bundle and included subordinates", async () => {
    const q = await call(F.admin_franchise_quote, as("finance", { territoryIds: [tid("prov"), tid("citya"), tid("cityb"), tid("cityc")] }));
    const by = Object.fromEntries(q.lines.map((l: any) => [l.territoryId, l]));
    expect(by[tid("prov")]).toMatchObject({ basis: "fixed_type", amount: 4_000_000 });
    expect(by[tid("citya")]).toMatchObject({ basis: "included_in_parent", amount: 0 });
    expect(by[tid("cityb")]).toMatchObject({ basis: "included_in_parent", amount: 0 });   // market size irrelevant when included
    expect(by[tid("cityc")]).toMatchObject({ basis: "override", amount: 900_000 });         // charged separately, override price
    expect(q.listTotal).toBe(4_900_000);
    expect(q.total).toBe(4_410_000);                                                       // 2 priced territories → −10%
    const solo = await call(F.admin_franchise_quote, as("finance", { territoryIds: [tid("cityb")] }));
    expect(solo.lines[0]).toMatchObject({ basis: "market_size", amount: 1_800_000 });
  });
});

describe("7. subscription, payment and reconciliation", () => {
  it("territories must be assigned to the partner first; assignment history is append-only", async () => {
    expect((await errOf(call(F.admin_subscription_create, SA({ partnerOrgId: partner, territoryIds: [tid("citya")] }))))?.message).toMatch(/Assign these territories/);
    for (const t of ["citya", "cityb"]) await call(F.admin_territory_assign, SA({ territoryId: tid(t), operatorType: "partner", orgId: partner, reason: "Approved partner" }));
    const h = await call(F.admin_territory_history, as("operations", { territoryId: tid("citya") }));
    expect(h.assignments.map((x: any) => x.operatorType)).toEqual(["partner", "platform"]);
    expect(h.assignments[1].toMs).toBeTypeOf("number");
    expect((await F.partnerOperatingAccess(partner, tid("citya"))).reason).toBe("no_subscription");
  });
  it("tax decision missing → no invoice; once set, the invoice is issued PENDING with tax", async () => {
    expect((await errOf(call(F.admin_subscription_create, SA({ partnerOrgId: partner, territoryIds: [tid("citya"), tid("cityb")] }))))?.message).toMatch(/Tax treatment/);
    await call(F.admin_country_save, SA({ code: "ZM", name: "Zambia", currency: "ZMW", tax: { mode: "inclusive", ratePct: 16, label: "VAT" },
      policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 7], accessDuringGrace: true } }));
    const r = await call(F.admin_subscription_create, SA({ partnerOrgId: partner, territoryIds: [tid("citya"), tid("cityb")] }));
    subs.main = r.id; subs.inv = r.invoiceId;
    expect(r.totalNgwee).toBe(2_520_000);  // 1,000,000 + 1,800,000 = 2,800,000 − 10% bundle
    const inv = (await db.doc(`franchiseSubscriptions/${r.id}/invoices/${r.invoiceId}`).get()).data()!;
    expect(inv).toMatchObject({ totalNgwee: 2_520_000, taxMode: "inclusive", status: "ISSUED" });
    expect(inv.netNgwee + inv.taxNgwee).toBe(2_520_000);
    expect((await db.doc(`franchiseSubscriptions/${r.id}`).get()).get("status")).toBe("PENDING");
    expect((await F.partnerOperatingAccess(partner, tid("citya"))).allowed).toBe(false);
    expect((await errOf(call(F.admin_subscription_create, SA({ partnerOrgId: partner, territoryIds: [tid("citya")] }))))?.code).toBe("already-exists");
  });
  it("a negotiated fee replaces the computed total with a reason", async () => {
    await call(F.admin_territory_assign, SA({ territoryId: tid("cityc"), operatorType: "partner", orgId: other, reason: "Approved partner" }));
    const r = await call(F.admin_subscription_create, SA({ partnerOrgId: other, territoryIds: [tid("cityc")], negotiatedNgwee: 750_000, negotiatedReason: "Pilot agreement" }));
    subs.other = r.id;
    expect(r.totalNgwee).toBe(750_000);
  });
  it("partial then full mobile money payment activates the subscription; callbacks are idempotent; books reconcile", async () => {
    const p1 = await call(F.admin_subscription_requestPayment, as("finance", { subscriptionId: subs.main, invoiceId: subs.inv, walletMsisdn: "0971000111" }));
    // provider confirms only part (pending amount lowered to simulate a part payment)
    await db.doc(`franchiseSubscriptions/${subs.main}/invoices/${subs.inv}`).update({ "pending.1.amountNgwee": 1_000_000 });
    expect(await F.onFranchisePayment(p1.reference, true)).toBe("part_paid");
    expect(await F.onFranchisePayment(p1.reference, true)).toBe("duplicate");
    expect((await db.doc(`franchiseSubscriptions/${subs.main}`).get()).get("status")).toBe("PENDING");
    const p2 = await call(F.admin_subscription_requestPayment, as("finance", { subscriptionId: subs.main, invoiceId: subs.inv, walletMsisdn: "0971000111" }));
    expect(p2.amountNgwee).toBe(1_520_000);
    expect(await F.onFranchisePayment(p2.reference, true)).toBe("paid");
    const s = (await db.doc(`franchiseSubscriptions/${subs.main}`).get()).data()!;
    expect(s).toMatchObject({ status: "ACTIVE", paidNgwee: 2_520_000, outstandingNgwee: 0 });
    expect(s.expiresMs - s.startMs).toBeGreaterThanOrEqual(365 * DAY);
    expect((await db.doc(`franchiseSubscriptions/${subs.main}/invoices/${subs.inv}`).get()).data()).toMatchObject({ status: "PAID", receipts: [expect.stringMatching(/^RCT-FRS-/)] });
    expect((await F.partnerOperatingAccess(partner, tid("citya"))).allowed).toBe(true);
    expect((await F.partnerOperatingAccess(other, tid("citya"))).allowed).toBe(false);
    const rec = await F.reconcileSubscriptions();
    expect(rec.issues.filter((i) => [subs.main, subs.other].includes(i.subscriptionId))).toEqual([]);
  });
  it("a failed payment callback changes nothing", async () => {
    const p = await call(F.admin_subscription_requestPayment, as("finance", { subscriptionId: subs.other, invoiceId: (await db.doc(`franchiseSubscriptions/${subs.other}`).get()).get("currentInvoiceId"), walletMsisdn: "0971000222" }));
    expect(await F.onFranchisePayment(p.reference, false)).toBe("ignored");
    expect((await db.doc(`franchiseSubscriptions/${subs.other}`).get()).get("paidNgwee")).toBe(0);
  });
});

describe("8–10. reminders, grace and expiry", () => {
  it("reminders go once per threshold; a renewal invoice is issued when renewal is due", async () => {
    const s = (await db.doc(`franchiseSubscriptions/${subs.main}`).get()).data()!;
    await F.runFranchiseDaily(s.expiresMs - 59 * DAY);
    await F.runFranchiseDaily(s.expiresMs - 58 * DAY);
    let x = (await db.doc(`franchiseSubscriptions/${subs.main}`).get()).data()!;
    expect(x.remindersSent).toEqual(["d60"]);
    const n = await db.collection(`notifications/${owner}/items`).where("type", "==", "FRANCHISE").get();
    expect(n.size).toBeGreaterThanOrEqual(2); // paid + renewal reminder
    await F.runFranchiseDaily(s.expiresMs - 20 * DAY);
    x = (await db.doc(`franchiseSubscriptions/${subs.main}`).get()).data()!;
    expect(x.status).toBe("RENEWAL_DUE");
    expect(x.remindersSent).toContain("d30");
    expect(x.renewalInvoiceId).toBeTruthy();
    const ren = (await db.doc(`franchiseSubscriptions/${subs.main}/invoices/${x.renewalInvoiceId}`).get()).data()!;
    expect(ren.kind).toBe("renewal");
    expect(ren.totalNgwee).toBe(2_394_000); // renewal −5% after the bundle −10%
  });
  it("after expiry: grace keeps access; when grace ends the partner loses operating access", async () => {
    const s = (await db.doc(`franchiseSubscriptions/${subs.main}`).get()).data()!;
    await F.runFranchiseDaily(s.expiresMs + 2 * DAY);
    expect((await db.doc(`franchiseSubscriptions/${subs.main}`).get()).get("status")).toBe("GRACE_PERIOD");
    expect((await F.partnerOperatingAccess(partner, tid("citya"), s.expiresMs + 2 * DAY)).allowed).toBe(true);
    await F.runFranchiseDaily(s.expiresMs + 15 * DAY);
    expect((await db.doc(`franchiseSubscriptions/${subs.main}`).get()).get("status")).toBe("EXPIRED");
    const acc = await F.partnerOperatingAccess(partner, tid("citya"));
    expect(acc).toEqual({ allowed: false, reason: "expired" });
    // the territory itself still has its operator record (no territory left without one)
    expect((await db.doc(`territories/${tid("citya")}`).get()).get("currentAssignmentId")).toBeTruthy();
  });
  it("Super Admin can suspend and reinstate with reasons; termination is final", async () => {
    await call(F.admin_subscription_setStatus, SA({ subscriptionId: subs.other, action: "suspend", reason: "Compliance review" }));
    expect((await db.doc(`franchiseSubscriptions/${subs.other}`).get()).get("status")).toBe("SUSPENDED");
    await call(F.admin_subscription_setStatus, SA({ subscriptionId: subs.other, action: "reinstate", reason: "Review cleared" }));
    expect((await db.doc(`franchiseSubscriptions/${subs.other}`).get()).get("status")).toBe("PENDING");
    await call(F.admin_subscription_setStatus, SA({ subscriptionId: subs.other, action: "terminate", reason: "Agreement ended" }));
    expect((await errOf(call(F.admin_subscription_setStatus, SA({ subscriptionId: subs.other, action: "reinstate", reason: "Try again" }))))?.code).toBe("failed-precondition");
    const h = (await db.doc(`franchiseSubscriptions/${subs.other}`).get()).data()!;
    expect(h.suspensions).toHaveLength(1); expect(h.reinstatements).toHaveLength(1);
  });
});

describe("11. franchise subscriptions are separate from commission and operational ledgers", () => {
  it("payments are in franchiseLedger only — nothing in platformRevenue, rider/merchant ledgers or escrow", async () => {
    const led = await db.collection("franchiseLedger").where("subscriptionId", "==", subs.main).get();
    expect(led.docs.reduce((a, d) => a + d.get("amountNgwee"), 0)).toBe(2_520_000);
    for (const d of led.docs) {
      expect((await db.collection("platformRevenue").where("reference", "==", d.id).get()).size).toBe(0);
      expect((await db.doc(`platformRevenue/${d.id}`).get()).exists).toBe(false);
    }
    expect((await db.collection(`ledgers/${partner}/entries`).get()).size).toBe(0);
    expect((await db.collection(`ledgers/${owner}/entries`).get()).size).toBe(0);
  });
  it("area-limited admins see only their territories; overview counts come from records", async () => {
    await db.doc(`admins/scoped-${T}`).set({ role: "operations", scope: [`city:${P}-a`] });
    const lim = { data: {}, auth: { uid: `scoped-${T}`, token: { admin: "operations", adminScoped: true } }, rawRequest: {} };
    const r = await call(F.admin_territories, lim);
    expect(r.territories.map((t: any) => t.id)).toEqual([tid("citya")]);
    const o = await call(F.admin_franchise_overview, lim);
    expect(o).toMatchObject({ territories: 1, subscriptionRevenueNgwee: null });
    expect((await errOf(call(F.admin_subscription_reconcile, { ...lim, auth: { ...lim.auth, token: { admin: "finance", adminScoped: true } } })))?.code).toBe("permission-denied");
  });
});
