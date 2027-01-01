/** Automotive commission screen: who may change the rates, history, what keeps its old rate, and who shares car sales and hire. */
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "test-key"; process.env.LIPILA_WEBHOOK_SECRET = "whsec-test"; process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore, C: typeof import("../src/auto/commission"), AD: typeof import("../src/auto/admin"), CO: typeof import("../src/auto/commerce"), MK: typeof import("../src/auto/market"), HA: typeof import("../src/hire/admin"), HB: typeof import("../src/hire/bookings"), HO: typeof import("../src/hire/ops"), F: typeof import("../src/franchise/commissions"), API: typeof import("../src/autoApi");
const T = Date.now().toString(36), K = (k: number) => Math.round(k * 100), dealer = `acD_${T}`, buyer = `acB_${T}`, op = `acO_${T}`, cust = `acC_${T}`;
const call = <R = any>(fn: unknown, req: unknown): Promise<R> => (fn as any).run(req);
const ad = (uid: string, admin: string, data: any = {}) => ({ data, auth: { uid: `${uid}_${T}`, token: { admin, email: `${uid}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const S1 = (d: any = {}) => ad("sup1", "super_admin", d), S2 = (d: any = {}) => ad("sup2", "super_admin", d), FIN = (d: any = {}) => ad("fin", "finance", d);
const us = (uid: string, data: any = {}, role = "BUYER") => ({ data, auth: { uid, token: { role } }, rawRequest: { ip: "10.0.0.2", headers: {} } });
const view = (cc = "ZM") => call(C.admin_auto_commission, FIN({ countryCode: cc }));
const rate = async (k: string) => (await view()).rates.find((r: any) => r.kind === k);
const set = async (kind: string, pct: number, x: any = {}, who = S1) => call(C.admin_auto_commissionSave, who({ countryCode: "ZM", kind, pct, reason: "Test change", confirm: `SET ${pct}%`, expected: (await rate(kind)).text, ...x }));
const lines = async (id: string) => (await db.collection("franchiseCommissions").where("sourceId", "==", id).get()).docs.map((d) => d.data());
let keep: Record<string, any> = {}, n = 0;

async function car(price = 185_000, extra: any = {}) {
  const id = `acV${++n}_${T}`;
  await db.doc(`vehicles/${id}`).set({ dealerUid: dealer, dealerName: "AC Motors", dealerVerified: true, status: "AVAILABLE", countryCode: "ZM", currency: "ZMW", priceMinor: K(price), negotiable: true, town: "Nowhere", province: "X",
    specs: { make: "Toyota", model: "Hilux", year: 2018, body: "Pickup" }, media: {}, services: [], updatedAtMs: Date.now(), createdAtMs: Date.now(), ...extra });
  return id;
}
const hire = async (id: string) => db.doc(`rentals/${id}`).set({ state: "PENDING_OPERATOR", vehicleId: "none", vehicleTitle: "Hilux", operatorUid: op, operatorName: "Op", customerUid: cust, customerName: "C", countryCode: "ZM", currency: "ZMW",
  startMs: Date.now() + 86_400_000, endMs: Date.now() + 4 * 86_400_000, unit: "DAY", rates: { DAY: 100_000 }, categoryId: "suv", days: [], confirmByMs: Date.now() + 3_600_000, createdAtMs: Date.now(), updatedAtMs: Date.now() });
const order = async (id: string) => (await db.doc(`vehicleOrders/${id}`).get()).data()!;
/** Pays in full (server side), accepts, and releases with the code. */
async function complete(id: string) {
  const o = await order(id);
  await db.doc(`vehicleOrders/${id}`).update({ status: "FUNDED", escrowStatus: "LOCKED", receivedMinor: o.totalMinor });
  const sink = (await import("../src/sms")).smsTestSink!;
  await call(CO.auto_startHandover, us(dealer, { orderId: id }, "SELLER"));
  const code = /(\d{6})/.exec(sink.filter((s) => /handover code/.test(s.text)).at(-1)!.text)![1];
  await call(CO.auto_accept, us(buyer, { orderId: id, acknowledge: true, checklist: {} }));
  return call(CO.auto_confirmDelivery, us(dealer, { orderId: id, code }, "SELLER"));
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  C = await import("../src/auto/commission"); AD = await import("../src/auto/admin"); CO = await import("../src/auto/commerce"); MK = await import("../src/auto/market"); HA = await import("../src/hire/admin"); HB = await import("../src/hire/bookings"); HO = await import("../src/hire/ops"); F = await import("../src/franchise/commissions"); API = await import("../src/autoApi");
  const L = await import("../src/lipila"); L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "L" }), { status: 200 })) as any, async () => undefined);
  for (const p of ["autoConfig/main", "hireConfig/main"]) { keep[p] = (await db.doc(p).get()).data() ?? null; await db.doc(p).delete(); }
  for (const d of (await db.collection("commercialPolicies").where("status", "in", ["ACTIVE", "PENDING_APPROVAL"]).get()).docs) await d.ref.update({ status: "RETIRED" });
  (await import("../src/auto/store")).clearAutoCache(); (await import("../src/hire/store")).clearHireCache();
  for (const [u, role] of [[dealer, "SELLER"], [buyer, "BUYER"], [op, "SELLER"], [cust, "BUYER"]]) await db.doc(`users/${u}`).set({ role, fullName: u, accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW", msisdn: `+26097${1_000_000 + ++n}` });
  await db.doc(`dealers/${dealer}`).set({ status: "VERIFIED", kind: "DEALERSHIP", businessName: "AC Motors", countryCode: "ZM", town: "Nowhere" });
});
afterAll(async () => {
  for (const [p, v] of Object.entries(keep)) if (v) await db.doc(p).set(v); else await db.doc(p).delete();
  for (const d of (await db.collection("commercialPolicies").where("status", "in", ["ACTIVE", "PENDING_APPROVAL"]).get()).docs) await d.ref.update({ status: "RETIRED" });
  (await import("../src/auto/store")).clearAutoCache(); (await import("../src/hire/store")).clearHireCache();
});

/** One line per rate that SeloNaChipa charges now, from real quotations: car sale, a dealer's own service, hire, car service. */
async function charges() {
  const v = await car(100_000, { services: [{ id: "s1", kind: "delivery", label: "Transport", priceMinor: K(1_000), payee: "DEALER", mode: "OPTIONAL", status: "ACTIVE" }] });
  const { quoteId } = await call(CO.auto_quote, us(buyer, { vehicleId: v })), q = (await (await import("../src/auto/store")).A.quote(quoteId).get()).data()!;
  const hid = `HRCH${++n}${T}`.toUpperCase(); await hire(hid); const h = (await call(HB.hire_quote, us(op, { id: hid, quote: {} }))).quote;
  const { commissionTerms, buildSvcQuote } = await import("../src/svc/model"), { policyFor } = await import("../src/hire/store"), { applyPolicy } = await import("../src/hire/model");
  const s = buildSvcQuote({ lines: [{ kind: "labour", label: "Work", amountMinor: 100_000 }], taxPct: 16 }, null, commissionTerms(await policyFor("service_commission", "ZM", "ZMW", "brakes", null, Date.now(), true), null), applyPolicy) as any;
  return { sale: q.saleTerms, dealerServices: q.serviceCommissionPct, hire: h.commissionPreviewMinor, service: s.commissionPreviewMinor };
}
const openSales = async (x: any = {}) => { await db.doc("autoConfig/main").set({ countries: { ZM: { enabled: true, paymentsEnabled: true, ...x } } }); (await import("../src/auto/store")).clearAutoCache(); };
const pol = async (stream: string, x: any) => { await db.doc(`commercialPolicies/${stream}_${T}`).set({ stream, countryCode: "ZM", currency: "ZMW", categoryId: null, period: null, fixedMinor: 0, minMinor: null, maxMinor: null, effectiveFromMs: 1, effectiveToMs: null, status: "ACTIVE", version: 1, createdBy: "fin", ...x }); (await import("../src/hire/store")).clearHireCache(); };

describe("deploying changes no rate", () => {
  it("nothing saved: car sales 3% + K100, and nothing on dealer services, hire or car services", async () => {
    await openSales();
    expect(await charges()).toEqual({ sale: { commissionPct: 3, platformFeeMinor: K(100) }, dealerServices: {}, hire: 0, service: 0 });
    expect((await call(MK.auto_dealerGet, us(dealer, {}, "SELLER"))).fees.note).toMatch(/3% of the car price plus .*100.*179,350/);
    expect((await call(HB.hire_booking, us(op, { id: (await db.collection("rentals").where("operatorUid", "==", op).limit(1).get()).docs[0].id }))).booking.feeNote).toBeNull();
  });
  it("rates saved before this release stay as they were, tax rule and dealer services included", async () => {
    await openSales({ commissionPct: 4.5, platformFeeMinor: K(20), serviceCommissionPct: { delivery: 5 } });
    await pol("rental_commission", { pct: 7 }); await pol("service_commission", { pct: 8 });
    const before = { sale: { commissionPct: 4.5, platformFeeMinor: K(20) }, dealerServices: { delivery: 5 }, hire: 21_000, service: 9_280 }; // 8% of K1,160 including tax
    expect(await charges()).toEqual(before);
    // saving the Automotive settings page changes none of them either
    const cfg = (await call(AD.admin_auto_config, FIN())).config;
    await call(AD.admin_auto_configSave, S1({ config: { ...cfg, countries: { ZM: { ...cfg.countries.ZM, commissionPct: 10, platformFeeMinor: 0, serviceCommissionPct: { delivery: 10 } } } }, note: "unrelated" }));
    expect(await charges()).toEqual(before);
  });
  it("a Super Admin's change, once approved, applies to new quotations", async () => {
    await set("sales", 10); for (const k of ["hire", "services"]) { const { id } = await set(k, 10); await call(HA.admin_hire_policyDecide, S2({ id, decision: "approve" })); }
    expect(await charges()).toEqual({ sale: { commissionPct: 10, platformFeeMinor: 0 }, dealerServices: { default: 10 }, hire: 30_000, service: 10_000 });
  });
});

describe("the screen", () => {
  it("shows the three rates, and is reachable through the back office router", async () => {
    const v = await call(API.admin_auto_api, FIN({ fn: "admin_auto_commission", data: { countryCode: "ZM" } }));
    expect(v.rates.map((r: any) => [r.kind, r.pct, r.feeMinor, r.source])).toEqual([["sales", 10, 0, "saved"], ["hire", 10, null, "saved"], ["services", 10, null, "saved"]]);
    expect(v.canEdit).toBe(false);
  });
  it("only a Super Admin changes a rate, whichever endpoint is used; others may look", async () => {
    for (const role of ["finance", "operations", "compliance", "support", "analyst"]) for (const kind of ["sales", "hire", "services"])
      await expect(set(kind, 5, {}, (d: any = {}) => ad("x", role, d))).rejects.toMatchObject({ code: "permission-denied" });
    await expect(call(C.admin_auto_commissionSave, us(buyer, {}))).rejects.toMatchObject({ code: "permission-denied" });
    await expect(call(C.admin_auto_commission, us(buyer, {}))).rejects.toMatchObject({ code: "permission-denied" });
    await expect(call(HA.admin_hire_policySave, FIN({ stream: "service_commission", countryCode: "ZM", currency: "ZMW", pct: 1 }))).rejects.toThrow(/Super Admin/);
  });
  it("checks the range, the reason, the typed confirmation and that the page was up to date", async () => {
    await expect(set("sales", 20.5)).rejects.toThrow(/between 0% and 20%/); await expect(set("hire", 31)).rejects.toThrow(/30%/); await expect(set("sales", -1)).rejects.toThrow(/between/);
    await expect(set("sales", 5, { pct: "" })).rejects.toThrow(/between/); await expect(set("sales", 5, { reason: "x" })).rejects.toThrow(/reason/);
    await expect(set("sales", 5, { confirm: "yes" })).rejects.toThrow(/Type SET 5%/); await expect(set("sales", 5, { expected: "4%" })).rejects.toThrow(/Refresh/);
    await expect(set("sales", 5, { platformFeeMinor: -1 })).rejects.toThrow(/fee/);
    expect((await rate("sales")).pct).toBe(10);
  });
  it("hire and services wait for a second person; finance can be that person; each change keeps who, when, old and new", async () => {
    const { id, status } = await set("hire", 12);
    expect(status).toBe("PENDING_APPROVAL"); expect((await rate("hire")).pct).toBe(10); expect((await rate("hire")).pending).toMatchObject({ id, text: "12%", mine: false });
    await expect(set("hire", 9)).rejects.toThrow(/waiting for approval/);
    await expect(call(HA.admin_hire_policyDecide, S1({ id, decision: "approve" }))).rejects.toThrow(/second admin/);
    await call(HA.admin_hire_policyDecide, FIN({ id, decision: "approve" }));
    expect(await rate("hire")).toMatchObject({ pct: 12, pending: null });
    const s = await set("services", 8); await call(HA.admin_hire_policyDecide, S2({ id: s.id, decision: "reject", note: "no" })); expect((await rate("services")).pct).toBe(10);
    const h = (await view()).history;
    expect(h.find((x: any) => x.kind === "hire")).toMatchObject({ before: "10%", after: "12%", by: "sup1@test", approvedBy: "fin@test", reason: "Test change", status: "ACTIVE" });
    expect(h.find((x: any) => x.kind === "services")).toMatchObject({ after: "8%", status: "REJECTED" });
    await expect(call(HA.admin_hire_policyRetire, S1({ id }))).rejects.toThrow(/Automotive commission/); await expect(call(HA.admin_hire_policyRetire, FIN({ id }))).rejects.toThrow(/Super Admin/);
    const audits = await db.collection("auditLogs").where("target", "==", `commercialPolicies/${id}`).get(); expect(audits.size).toBe(2);
  });
  it("a commission drafted by finance before this change needs a Super Admin's approval", async () => {
    const ref = db.collection("commercialPolicies").doc(`old_${T}`);
    await ref.set({ stream: "service_commission", countryCode: "ZM", currency: "ZMW", categoryId: null, period: null, fixedMinor: 0, pct: 4, minMinor: null, maxMinor: null, effectiveFromMs: 1, effectiveToMs: null, status: "PENDING_APPROVAL", version: 1, createdBy: "someone" });
    await expect(call(HA.admin_hire_policyDecide, FIN({ id: ref.id, decision: "approve" }))).rejects.toThrow(/Super Admin/);
    await call(HA.admin_hire_policyDecide, S2({ id: ref.id, decision: "reject" }));
  });
});

describe("car sales", () => {
  let agreed = "", quoted = "";
  it("K185,000 at 10%: K18,500 and K166,500, and both ledgers balance", async () => {
    await openSales({ commissionPct: 10, platformFeeMinor: 0 });
    expect((await call(MK.auto_dealerGet, us(dealer, {}, "SELLER"))).fees.note).toMatch(/10% of the car price when.*185,000.*166,500/);
    const v = await car(), q = await call(CO.auto_quote, us(buyer, { vehicleId: v }));
    expect(JSON.stringify(q)).not.toMatch(/commission/i); // the buyer isn't shown, or charged, the seller's commission
    const { orderId } = await call(CO.auto_buy, us(buyer, { quoteId: q.quoteId }));
    const r = await complete(orderId);
    expect(r.settlement).toMatchObject({ commissionMinor: K(18_500), platformFeeMinor: 0, netMinor: K(166_500) });
    const led = (await db.collection("escrow_ledger").where("orderId", "==", orderId).where("type", "==", "RELEASED").get()).docs.reduce((a, d) => a + d.get("amountNgwee"), 0);
    expect(led).toBe(K(185_000));
    expect((await db.doc(`platformRevenue/rev_release_vehicle_${orderId}`).get()).data()).toMatchObject({ amountNgwee: K(18_500), providerUid: dealer, customerUid: buyer });
  }, 30_000);
  it("a new rate leaves accepted offers, open quotations and part-paid orders alone", async () => {
    const v1 = await car(100_000), v2 = await car(100_000), v3 = await car(100_000);
    const { threadId } = await call(MK.auto_offer, us(buyer, { vehicleId: v1, action: "offer", amountMinor: K(90_000) }));
    expect((await call(MK.auto_thread, us(dealer, { threadId }, "SELLER"))).payout).toMatchObject({ commissionPct: 10, netMinor: K(81_000) });
    await call(MK.auto_offer, us(dealer, { threadId, action: "accept" }, "SELLER"));
    const b = await call(MK.auto_thread, us(buyer, { threadId })); expect(b.payout).toBeNull(); expect(JSON.stringify(b)).not.toMatch(/commissionPct/);
    const q2 = await call(CO.auto_quote, us(buyer, { vehicleId: v2 })), q3 = await call(CO.auto_quote, us(buyer, { vehicleId: v3 }));
    const o3 = (await call(CO.auto_buy, us(buyer, { quoteId: q3.quoteId }))).orderId; await db.doc(`vehicleOrders/${o3}`).update({ status: "PART_PAID", receivedMinor: K(10_000) });
    await set("sales", 15, { platformFeeMinor: K(50) });
    expect(await rate("sales")).toMatchObject({ pct: 15, feeMinor: K(50), text: expect.stringMatching(/^15% \+ /) });
    expect((await view()).history[0]).toMatchObject({ kind: "sales", before: "10%", by: "sup1@test" });
    const o2 = (await call(CO.auto_buy, us(buyer, { quoteId: q2.quoteId }))).orderId;
    const q1 = await call(CO.auto_quote, us(buyer, { vehicleId: v1 })), o1 = (await call(CO.auto_buy, us(buyer, { quoteId: q1.quoteId }))).orderId;
    for (const o of [o1, o2, o3]) expect((await order(o)).feeSnapshot).toMatchObject({ commissionPct: 10, platformFeeMinor: 0, serviceCommissionPct: { default: 10 } });
    for (const o of [o1, o2, o3]) await db.doc(`vehicleOrders/${o}`).update({ status: "CANCELLED" });
    const q = await call(CO.auto_quote, us(buyer, { vehicleId: await car(100_000) })); agreed = (await call(CO.auto_buy, us(buyer, { quoteId: q.quoteId }))).orderId;
    expect((await order(agreed)).feeSnapshot).toMatchObject({ commissionPct: 15, platformFeeMinor: K(50) });
    expect((await complete(agreed)).settlement).toMatchObject({ commissionMinor: K(15_000), platformFeeMinor: K(50), netMinor: K(84_950) });
  }, 30_000);
  it("part refund: the commission falls with the price; a referrer is paid from it, once", async () => {
    const q = await call(CO.auto_quote, us(buyer, { vehicleId: await car(185_000) })), id = (await call(CO.auto_buy, us(buyer, { quoteId: q.quoteId }))).orderId, x = await order(id);
    await db.doc(`vehicleOrders/${id}`).update({ status: "DISPUTED", escrowStatus: "LOCKED", receivedMinor: x.totalMinor, walletMsisdn: "+260971000000", feeSnapshot: { commissionPct: 10, platformFeeMinor: 0, serviceCommissionPct: { default: 10 } } });
    await CO.adminPartial(id, K(35_000), "staff", "Agreed price cut after inspection");
    const rev = (await db.doc(`platformRevenue/rev_release_vehicle_${id}`).get()).data()!;
    expect(rev).toMatchObject({ amountNgwee: K(15_000), grossNgwee: K(150_000) });
    const led = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.data()).filter((l) => ["RELEASED", "REFUNDED"].includes(l.type));
    expect(led.reduce((a, l) => a + l.amountNgwee, 0)).toBe(K(185_000));
    expect((await db.doc(`ledgers/${dealer}/entries/vehicle_${id}`).get()).data()).toMatchObject({ net: K(135_000) });
    const E = await import("../src/growth/engine"), st = await import("../src/growth/store"), U = await import("../src/growth/user"), sponsor = `acG_${T}`, before = (await db.doc("growthConfig/main").get()).data() ?? null;
    await db.doc(`users/${sponsor}`).set({ role: "BUYER", fullName: "S", accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW", kycStatus: "VERIFIED" });
    await db.doc("growthConfig/main").set({ accrualEnabled: true, settlementDelayHours: 0 }, { merge: true }); st.clearGrowthCache();
    await call(U.growth_enrol, us(sponsor, { accept: true, termsVersion: (await st.growthConfig(true)).termsVersion }));
    await st.ensureProfile(buyer); await db.doc(`growthProfiles/${buyer}`).set({ sponsorUid: sponsor, ancestors: [sponsor] }, { merge: true });
    const src = E.serviceSource(rev)!, cfg = await st.growthConfig(true);
    expect((await E.accrue(src, cfg)).status).toBe("accrued"); expect((await E.accrue(src, cfg)).status).toBe("duplicate");
    const got = (await db.collection("growthCommissions").where("calcId", "==", `carsale_${id}`).get()).docs.map((d) => d.data());
    expect(got).toHaveLength(1); expect(got[0]).toMatchObject({ beneficiaryUid: sponsor, sourceKind: "vehicle" });
    expect(got[0].amountNgwee).toBeGreaterThan(0); expect(got[0].amountNgwee).toBeLessThanOrEqual(K(750)); // 5% of what is left of K15,000 after tax and costs
    if (before) await db.doc("growthConfig/main").set(before); else await db.doc("growthConfig/main").delete(); st.clearGrowthCache();
  }, 30_000);
  it("a quotation from before this change, with no terms saved, keeps the old 3% and K100", async () => {
    await db.doc("autoConfig/main").set({ countries: { ZM: { enabled: true, paymentsEnabled: true } } }); (await import("../src/auto/store")).clearAutoCache();
    const v = await car(100_000); quoted = (await call(CO.auto_quote, us(buyer, { vehicleId: v }))).quoteId;
    const { FieldValue } = await import("firebase-admin/firestore"), { A } = await import("../src/auto/store");
    await A.quote(quoted).update({ saleTerms: FieldValue.delete(), serviceCommissionPct: FieldValue.delete() });
    const { orderId } = await call(CO.auto_buy, us(buyer, { quoteId: quoted }));
    expect((await order(orderId)).feeSnapshot).toEqual({ commissionPct: 3, platformFeeMinor: K(100), serviceCommissionPct: {} });
  });
  it("the Automotive settings page can't change the commission", async () => {
    const cfg = (await call(AD.admin_auto_config, FIN())).config;
    await call(AD.admin_auto_configSave, S1({ config: { ...cfg, countries: { ZM: { ...cfg.countries.ZM, commissionPct: 1, platformFeeMinor: 1 } } }, note: "unrelated" }));
    expect(await rate("sales")).toMatchObject({ pct: 3, feeMinor: K(100) });
  });
});

describe("car hire", () => {
  it("a quotation keeps the rate it was made with; K3,000 at 12% pays the operator K2,640", async () => {
    const id = `HRAC${T}`.toUpperCase(); await hire(id);
    expect((await call(HB.hire_booking, us(op, { id }))).booking.feeNote).toMatch(/12%.*3,000.*2,640/); expect((await call(HB.hire_booking, us(cust, { id }))).booking.feeNote).toBeNull();
    const { quote } = await call(HB.hire_quote, us(op, { id, quote: {} }));
    expect(quote).toMatchObject({ rentalTotalMinor: 300_000, payableMinor: 300_000, commissionPreviewMinor: 36_000, operatorNetPreviewMinor: 264_000 }); // the customer pays the hire price only
    const c = await set("hire", 10); await call(HA.admin_hire_policyDecide, S2({ id: c.id, decision: "approve" }));
    await db.doc(`rentals/${id}`).update({ state: "RETURN_INSPECTION" });
    const s = await (HO as any).settleHire(id, 0, "test", "Test");
    expect(s?.s ?? s).toMatchObject({ commissionMinor: 36_000, operatorMinor: 264_000 });
    const j = (await db.doc(`ledger_journal/hst_${id}`).get()).get("lines"); expect(j.reduce((a: number, l: any) => a + l.debitMinor - l.creditMinor, 0)).toBe(0);
    // With 16% tax the customer pays K3,480; the commission stays 10% of K3,000, and the operator gets the tax in full.
    const id3 = `${id}T`; await hire(id3); const t = (await call(HB.hire_quote, us(op, { id: id3, quote: { taxPct: 16 } }))).quote;
    expect(t).toMatchObject({ rentalTotalMinor: 348_000, taxMinor: 48_000, commissionPreviewMinor: 30_000, operatorNetPreviewMinor: 318_000 });
    await db.doc(`rentals/${id3}`).update({ state: "RETURN_INSPECTION" }); await HO.settleHire(id3, 0, "test", "Test");
    const j3 = (await db.doc(`ledger_journal/hst_${id3}`).get()).get("lines"); expect(j3.reduce((a: number, l: any) => a + l.debitMinor - l.creditMinor, 0)).toBe(0);
    expect((await db.doc(`platformRevenue/rev_hirerental_commission_${id3}`).get()).get("amountNgwee")).toBe(30_000);
    const id2 = `${id}B`; await hire(id2); expect((await call(HB.hire_quote, us(op, { id: id2, quote: {} }))).quote.commissionPreviewMinor).toBe(30_000);
  });
});

describe("who shares it", () => {
  const CC = "XK", TOWN = `Actown${T}`, ORG = `acp_${T}`, REF = `acr_${T}`, linked = `acL_${T}`, plain = `acP_${T}`;
  const G = { admin: null as unknown as typeof import("../src/franchise/admin") };
  const sale = async (dealerUid: string, com: number) => { const id = `VOAC${++n}${T}`.toUpperCase(), rid = `rev_release_vehicle_${id}`;
    await db.doc(`vehicleOrders/${id}`).set({ dealerUid, buyerUid: buyer, status: "COMPLETED" });
    const r = { source: "vehicle_sales", kind: "vehicle", orderId: id, countryCode: CC, currency: "ZMW", providerUid: dealerUid, customerUid: buyer, amountNgwee: com, grossNgwee: com * 10 };
    await F.processRevenue(rid, r); await F.processRevenue(rid, r); return lines(id); };
  beforeAll(async () => {
    G.admin = await import("../src/franchise/admin"); const at = { lat: -47.2, lng: -21.2 }, P = `acpv${T}`, CITY = `acc${T}`;
    await db.doc(`geoProvinces/${P}`).set({ name: "AC", slug: P, countryCode: CC, centroid: at, isActive: true });
    await db.doc(`geoCities/${CITY}`).set({ provinceId: P, name: TOWN, slug: CITY, centroid: at, radiusM: 15000, defaultZoom: 12, isActive: true });
    await db.doc(`zones/acz${T}`).set({ cityId: CITY, name: "AC Zone", slug: `acz${T}`, type: "suburb", centroid: at, radiusM: 3000, isActive: true });
    await db.doc("geoMeta/state").set({ version: Date.now() }, { merge: true });
    await call(G.admin.admin_country_save, S1({ code: CC, name: "ACland", currency: "ZMW", timezone: "Africa/Lusaka", tax: { mode: "exclusive", ratePct: 16, label: "VAT" }, policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 7] } }));
    await call(G.admin.admin_territory_save, S1({ name: `Accity-${T}`, slug: `accity-${T}`, type: "city", countryCode: CC, areaIds: [`city:${CITY}`], exclusive: true, published: true }));
    const tid = (await db.collection("territories").where("countryCode", "==", CC).get()).docs[0].id;
    await call(F.admin_commissionSchedule_save, S1({ countryCode: CC, useRecommended: true }));
    for (const [o, t] of [[ORG, [tid]], [REF, []]] as const) { await db.doc(`orgs/${o}`).set({ kind: "territory_partner", name: o, status: "active", countryCode: CC, modules: ["automotive"], streams: null });
      await db.doc(`franchiseSubscriptions/sub_${o}`).set({ partnerOrgId: o, territoryIds: t, status: "ACTIVE" }); }
    await G.admin.assignTerritory("sup@test", tid, "partner", ORG, "Test partner"); await db.doc(`franchiseAgreements/agr_${ORG}`).set({ partnerOrgId: ORG, territoryIds: [tid], status: "ACCEPTED" });
    await db.doc(`franchiseConfig/partnerProgramme_${CC}`).set({ attributionEnabled: true, commissionEnabled: true });
    for (const [u, town] of [[linked, TOWN], [plain, TOWN], [`${linked}x`, "Nowhere"], [`${plain}x`, "Nowhere"]]) { await db.doc(`users/${u}`).set({ role: "SELLER", fullName: u, accountStatus: "ACTIVE", countryCode: CC, currency: "ZMW" });
      await db.doc(`dealers/${u}`).set({ town, countryCode: CC }); if (u.startsWith(linked)) await db.doc(`partnerCustomers/${u}`).set({ orgId: REF, status: "active", sinceMs: Date.now() - 1000 }); }
  });
  it("K185,000 car: the partner's 20% of K18,500 is K3,700; a referral partner comes first; nobody means SeloNaChipa keeps it all", async () => {
    expect((await sale(plain, K(18_500))).map((l) => [l.kind, l.orgId, l.amountNgwee])).toEqual([["territory", ORG, K(3_700)]]);
    expect((await sale(linked, K(18_500))).map((l) => [l.kind, l.orgId, l.amountNgwee])).toEqual([["referral", REF, K(3_700)]]);
    expect((await sale(`${linked}x`, K(18_500))).map((l) => [l.kind, l.amountNgwee])).toEqual([["referral", K(3_700)]]);
    expect(await sale(`${plain}x`, K(18_500))).toEqual([]);
  });
  it("shares set to 100% each still stay inside the commission, for sales and hire", async () => {
    await db.doc(`commissionSchedules/${CC}_c1`).update({ "ratesPct.automotive": 100, referralRatesPct: { automotive: 100 }, territoryShareWhenReferredPct: 100, deductibleCostPct: 0 });
    const a = await sale(linked, K(1_000)); expect(a.reduce((x, l) => x + l.amountNgwee, 0)).toBeLessThanOrEqual(K(800));
    const id = `HRX${T}`; await db.doc(`rentals/${id}`).set({ operatorUid: linked, customerUid: cust, vehicleId: `acfv_${T}`, state: "COMPLETED" }); await db.doc(`fleetVehicles/acfv_${T}`).set({ ownerUid: linked, town: TOWN });
    await F.processRevenue(`rev_hirerental_commission_${id}`, { source: "rental_commission", kind: "rental_commission", rentalId: id, operatorUid: linked, countryCode: CC, currency: "ZMW", amountNgwee: K(300) });
    const h = await lines(id); expect(h.length).toBe(2); expect(h.reduce((x, l) => x + l.amountNgwee, 0)).toBeLessThanOrEqual(K(240));
  });
});
