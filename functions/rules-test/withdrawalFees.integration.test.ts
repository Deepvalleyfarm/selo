/**
 * Centralised seller withdrawal fees on the emulator (docs/WITHDRAWAL_FEES.md), acceptance tests 1–10:
 * the real credit paths (verified delivery, vehicle and property settlement), the real withdrawal state machine with
 * Lipila mocked at its HTTP transport, the provider callback, the statement and the double-entry journal.
 *
 * Runs on its own (rules-test/vitest.config.ts EXCLUSIVE): it switches withdrawalFeeSettings/main on, which changes how
 * every seller credit behaves. All fee rates here are illustrative values configured by the test, not real tariffs.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { Timestamp } from "firebase-admin/firestore";
import type { Deps } from "../src/deliveryConfirmation";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let W: typeof import("../src/payments/withdrawals");
let E: typeof import("../src/escrow");
let F: typeof import("../src/payouts/withdrawalFees");
let dc: typeof import("../src/deliveryConfirmation");
let domain: typeof import("../src/domain-defaults");
let sink: { to: string; text: string }[];
let calls: { url: string; body: any }[] = [];
let respond: () => { status: number; json: unknown } = () => ({ status: 200, json: { status: "Pending", identifier: "LIP-WF" } });

const T = Date.now().toString(36);
let n = 0;
const DROP = { lat: -15.43, lng: 28.328 };
const AT_DOOR = { lat: -15.4301, lng: 28.3281 };
const disburses = () => calls.filter((c) => c.url.includes("/disbursements/"));
const earnings = async (uid: string) => Number((await db.doc(`sellerStats/${uid}`).get()).get("earningsNgwee") ?? 0);
const reqDoc = async (id: string) => (await db.doc(`withdrawal_requests/${id}`).get()).data()!;
const accruals = async (uid: string) => (await db.collection("sellerFeeAccruals").where("sellerUid", "==", uid).get()).docs.map((d) => ({ id: d.id, ...d.data() }) as any);

async function setMode(enabled: boolean) { await db.doc("withdrawalFeeSettings/main").set({ enabled }); }
async function setRules(rules: Record<string, Record<string, unknown>>) {
  for (const d of (await db.collection("withdrawalFeeRules").get()).docs) await d.ref.delete();
  for (const [id, r] of Object.entries(rules)) await db.doc(`withdrawalFeeRules/${id}`).set({ enabled: true, effectiveFromMs: 0, ...r });
}
// Illustrative configuration: commission = what accrued per sale (default), withdrawal fee 1%, gateway transfer fee K2.50.
const STANDARD = {
  wfee: { component: "WITHDRAWAL_FEE", type: "PERCENT", pct: 1 },
  gw: { component: "GATEWAY_FEE", type: "FIXED", fixedMinor: 250, countryCode: "ZM", gateway: "lipila" },
};

async function account(prefix: string, role: string, balance = 0, extra: Record<string, unknown> = {}) {
  const uid = `${prefix}_${++n}_${T}`;
  await db.doc(`users/${uid}`).set({ role, fullName: "Test Person", payoutWallet: "+260971234514", countryCode: "ZM", currency: "ZMW", ...extra });
  await db.doc(`users/${uid}/private/security`).set({ pinHash: await bcrypt.hash("24680", 4) });
  if (role === "RIDER") await db.doc(`riderWallets/${uid}`).set({ availableNgwee: balance });
  else if (balance) await db.doc(`sellerStats/${uid}`).set({ earningsNgwee: balance });
  return uid;
}

function deps(o: Partial<Deps> = {}): Deps {
  return { ...dc.liveDeps, cfg: async () => ({ ...domain.DEFAULT_CONFIG }), pushCode: async () => false, waitForAck: async () => false, ...o };
}
const lastCode = () => /\b(\d{5})\b/.exec(sink.filter((s) => /delivery code is/.test(s.text)).at(-1)?.text ?? "")?.[1] ?? "";

/** A marketplace order delivered and verified with the buyer's code: the real release path (seller held until delivery). */
async function deliver(sellerUid: string, goodsNgwee = 20_000, fee: Record<string, unknown> = {}) {
  const id = `WF-${++n}-${T}`;
  const rider = `wf-rider-${n}-${T}`;
  await db.doc(`orders/${id}`).set({ buyerUid: `wf-buyer-${n}`, buyerMsisdn: "+260971234512", buyerName: "Mwila", sellerUid, riderUid: rider, state: "IN_TRANSIT",
    goodsNgwee, deliveryNgwee: 4_000, totalNgwee: goodsNgwee + 4_000, dropoffGeo: DROP, sellerPayoutStatus: "HELD", isParcel: false, items: [{ title: "Tomatoes", qty: 2 }],
    feeSnapshot: { ...domain.DEFAULT_CONFIG, ...fee } });
  await db.doc(`riderWallets/${rider}`).set({ availableNgwee: 0, pendingNgwee: 3_480, activeCount: 1 });
  await db.doc(`riderLocations/${rider}`).set({ ...AT_DOOR, at: Timestamp.now() });
  await dc.requestDeliveryCodeCore({ kind: "order", id, riderUid: rider }, deps());
  expect((await dc.verifyDeliveryCodeCore({ kind: "order", id, riderUid: rider, code: lastCode() }, deps())).result).toBe("verified");
  return { id, rider };
}

async function withdraw(uid: string, role = "SELLER", key?: string) {
  return W.requestWithdrawal(uid, role, "24680", role === "RIDER" ? "rider" : role === "AGENT" ? "agent" : "seller", null, key ?? null);
}
async function callback(withdrawalId: string, status: "Successful" | "Failed") {
  const ref = (await reqDoc(withdrawalId)).reference_id;
  await E.processLipilaEvent(ref, status, status === "Failed" ? "Insufficient float" : "Transaction successful", { referenceId: ref, status });
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  W = await import("../src/payments/withdrawals");
  E = await import("../src/escrow");
  F = await import("../src/payouts/withdrawalFees");
  dc = await import("../src/deliveryConfirmation");
  domain = await import("../src/domain-defaults");
  sink = (await import("../src/sms")).smsTestSink!;
  (await import("../src/lipila"))._setLipilaTransport((async (url: any, init: any) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : undefined });
    const r = respond();
    return new Response(JSON.stringify(r.json), { status: r.status });
  }) as typeof fetch, async () => undefined);
});
beforeEach(async () => { calls = []; sink.length = 0; respond = () => ({ status: 200, json: { status: "Pending", identifier: "LIP-WF" } }); await setMode(true); await setRules(STANDARD); });
afterAll(async () => { await setMode(false); await setRules({}); });

describe("1 · seller receives 100% of eligible proceeds; nothing is deducted at sale time", () => {
  it("verified delivery credits the full goods value and records the commission as an open accrual", async () => {
    const s = await account("wf_seller", "SELLER");
    const { id } = await deliver(s, 20_000);
    expect(await earnings(s)).toBe(20_000);
    const legs = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.data());
    expect(legs.find((l) => l.leg === "seller_proceeds")?.amountNgwee).toBe(20_000);
    expect(legs.filter((l) => l.leg === "platform_fee").map((l) => l.note)).toEqual(["rider leg"]); // the rider-side fee is unchanged; no seller fee at sale time
    expect((await db.doc(`platformRevenue/seller_fee_order_${id}`).get()).exists).toBe(false);
    const [a] = await accruals(s);
    expect(a).toMatchObject({ kind: "order", orderId: id, status: "OPEN", grossMinor: 20_000, accruedMinor: 500 }); // the K5 flat fee of DEFAULT_CONFIG
    const line = (await db.collection(`ledgers/${s}/entries`).get()).docs.map((d) => d.data()).find((e) => e.orderId === id)!;
    expect(line).toMatchObject({ net: 20_000, balanceDelta: 20_000, commissionDeferredMinor: 500 });
  });
});

describe("2, 3, 8 · withdrawal deducts once; the response has no breakdown; the statement and journal do", () => {
  it("prices at lock, disburses the net, collects on success and reconciles", async () => {
    const s = await account("wf_seller", "SELLER");
    const { id: orderId } = await deliver(s, 20_000);
    const r = await withdraw(s, "SELLER", `key-${n}-${T}`);
    // 3: what the app shows: amount, status, reference — no fee breakdown in the request/confirmation response.
    expect(Object.keys(r).sort()).toEqual(expect.not.arrayContaining(["fee", "commissionMinor", "withdrawalFeeMinor", "gatewayFeeMinor", "netMinor"]));
    expect(JSON.stringify(r)).not.toMatch(/commission|gateway|withdrawalFee/i);
    expect(r).toMatchObject({ status: "PENDING", amountNgwee: 20_000 });
    // gross 200.00 = commission 5.00 + withdrawal fee 2.00 (1%) + gateway 2.50 + net 190.50
    expect(disburses()).toHaveLength(1);
    expect(disburses()[0].body.amount).toBe(190.5);
    const w = await reqDoc(r.withdrawalId);
    expect(w.fee).toMatchObject({ grossMinor: 20_000, commissionMinor: 500, withdrawalFeeMinor: 200, gatewayFeeMinor: 250, totalDeductionsMinor: 950, netMinor: 19_050 });
    expect((await accruals(s))[0]).toMatchObject({ status: "RESERVED", withdrawalId: r.withdrawalId });
    expect((await db.doc(`platformRevenue/rev_wdfee_${r.withdrawalId}`).get()).exists).toBe(false); // nothing recognised before success

    await callback(r.withdrawalId, "Successful");
    await callback(r.withdrawalId, "Successful"); // duplicate callback
    expect((await reqDoc(r.withdrawalId)).status).toBe("COMPLETED");
    expect(await earnings(s)).toBe(0);
    expect((await accruals(s))[0]).toMatchObject({ status: "COLLECTED", collectedMinor: 500 });
    // Revenue recognised on success only; the original revenue record (Territory Partner attribution) carries the commission.
    expect((await db.doc(`platformRevenue/rev_wd_${r.withdrawalId}_seller_fee_order_${orderId}`).get()).data()).toMatchObject({ source: "order_fees", orderId, amountNgwee: 500 });
    expect((await db.doc(`platformRevenue/rev_wdfee_${r.withdrawalId}`).get()).get("amountNgwee")).toBe(200);
    // Gateway charge: recorded separately, never platform revenue.
    expect((await db.doc(`gatewayCharges/${r.withdrawalId}`).get()).get("amountMinor")).toBe(250);
    expect((await db.collection("platformRevenue").where("collectedAtWithdrawal", "==", r.withdrawalId).get()).docs.map((d) => d.get("source"))).not.toContain("gateway");
    // 8: double entry, balanced, written once.
    const j = (await db.collection("withdrawalJournal").where("withdrawalId", "==", r.withdrawalId).get()).docs.map((d) => d.data());
    expect(j).toHaveLength(4 + 1);
    expect(j.reduce((a, l) => a + l.debitMinor, 0)).toBe(20_000);
    expect(j.reduce((a, l) => a + l.creditMinor, 0)).toBe(20_000);
    // 2: the statement line carries the full breakdown.
    const st = await F.buildStatement(s, Date.now() - 3_600_000, Date.now() + 60_000);
    const wl = st.lines.find((l) => l.type === "withdrawal")!;
    expect(wl).toMatchObject({ grossWithdrawalMinor: 20_000, commissionMinor: 500, withdrawalFeeMinor: 200, gatewayFeeMinor: 250, totalDeductionsMinor: 950, netPaidMinor: 19_050,
      destination: expect.stringContaining("4514"), status: "COMPLETED" });
    expect(wl.grossWithdrawalMinor).toBe(wl.commissionMinor! + wl.withdrawalFeeMinor! + wl.gatewayFeeMinor! + wl.netPaidMinor!);
    expect(st).toMatchObject({ openingMinor: 0, closingMinor: 0, totals: { salesProceedsMinor: 20_000, grossWithdrawalsMinor: 20_000, netPaidMinor: 19_050 } });
    const csv = F.statementCsv(st);
    expect(csv).toContain("Platform withdrawal fee");
    expect(csv).toContain("190.50");
  });
});

describe("4 · riders are not affected", () => {
  it("a rider withdrawal has no seller deductions", async () => {
    const r0 = await account("wf_rider", "RIDER", 50_000);
    const r = await withdraw(r0, "RIDER");
    expect(disburses()[0].body.amount).toBe(500);
    expect((await reqDoc(r.withdrawalId)).fee).toMatchObject({ totalDeductionsMinor: 0, netMinor: 50_000 });
  });
  it("the rider leg of a delivery is paid in full as before", async () => {
    const s = await account("wf_seller", "SELLER");
    const { rider } = await deliver(s);
    expect((await db.doc(`riderWallets/${rider}`).get()).get("availableNgwee")).toBe(3_480);
  });
});

describe("5 · failed withdrawal", () => {
  it("restores the full balance, reopens the accruals and records no revenue", async () => {
    const s = await account("wf_seller", "SELLER");
    await deliver(s, 20_000);
    const r = await withdraw(s);
    await callback(r.withdrawalId, "Failed");
    expect((await reqDoc(r.withdrawalId)).status).toBe("FAILED");
    expect(await earnings(s)).toBe(20_000);
    expect((await accruals(s))[0]).toMatchObject({ status: "OPEN", withdrawalId: null });
    expect((await db.doc(`platformRevenue/rev_wdfee_${r.withdrawalId}`).get()).exists).toBe(false);
    expect((await db.doc(`gatewayCharges/${r.withdrawalId}`).get()).exists).toBe(false);
    expect((await db.collection("withdrawalJournal").where("withdrawalId", "==", r.withdrawalId).get()).size).toBe(0);
    // and the retry is priced again from the reopened accruals
    const again = await withdraw(s);
    expect((await reqDoc(again.withdrawalId)).fee).toMatchObject({ commissionMinor: 500 });
  });
});

describe("6 · idempotency", () => {
  it("the same key never locks or pays twice", async () => {
    const s = await account("wf_seller", "SELLER", 30_000);
    const key = `idem-${n}-${T}`;
    const a = await withdraw(s, "SELLER", key);
    const b = await withdraw(s, "SELLER", key);
    expect(b.withdrawalId).toBe(a.withdrawalId);
    expect(disburses()).toHaveLength(1);
    await callback(a.withdrawalId, "Successful");
    const c = await withdraw(s, "SELLER", key);
    expect(c).toMatchObject({ withdrawalId: a.withdrawalId, status: "COMPLETED" });
    expect(disburses()).toHaveLength(1);
  });
});

describe("7 · every seller category goes through the same service", () => {
  it("restaurant (contract commission) by delivery", async () => {
    const s = await account("wf_rest", "SELLER", 0, { businessCategory: "RESTAURANT" });
    const { id } = await deliver(s, 50_000, { restaurant: { commissionPct: 10, restaurantProcessingNgwee: 100 } });
    expect(await earnings(s)).toBe(50_000);
    const [a] = await accruals(s);
    expect(a.accruedMinor).toBeGreaterThan(0);
    expect(a.revenues[0].data.source).toBe("order_collection_fees");
    const r = await withdraw(s);
    expect((await reqDoc(r.withdrawalId)).fee.commissionMinor).toBe(a.accruedMinor);
    await callback(r.withdrawalId, "Successful");
    expect((await db.doc(`platformRevenue/rev_wd_${r.withdrawalId}_seller_fee_order_${id}`).get()).get("source")).toBe("order_collection_fees");
  });

  it("car dealer: vehicle settlement credits the full amount; commission + platform fee accrue", async () => {
    const dealer = await account("wf_dealer", "SELLER", 0, { businessCategory: "CAR_DEALER" });
    const id = `VO-WF-${++n}-${T}`, vid = `V-WF-${n}-${T}`;
    await db.doc(`vehicles/${vid}`).set({ dealerUid: dealer, status: "RESERVED" });
    await db.doc(`vehicleOrders/${id}`).set({ number: id, dealerUid: dealer, buyerUid: "wf-buyer", buyerName: "Bwalya", vehicleId: vid, vehicleTitle: "Test car", status: "FUNDED",
      escrowStatus: "LOCKED", receivedMinor: 5_000_000, totalMinor: 5_000_000, currency: "ZMW", countryCode: "ZM",
      lines: [{ kind: "vehicle", label: "Vehicle", amountMinor: 5_000_000, payee: "DEALER" }], feeSnapshot: { commissionPct: 2, platformFeeMinor: 10_000, serviceCommissionPct: {} } });
    const s = await (await import("../src/auto/commerce")).adminRelease(id, "admin-test", "test release");
    expect(await earnings(dealer)).toBe(5_000_000);
    expect(s).toMatchObject({ netMinor: 5_000_000, commissionDeferredMinor: 110_000 });
    expect((await db.doc(`platformRevenue/rev_release_vehicle_${id}`).get()).exists).toBe(false);
    expect((await accruals(dealer))[0]).toMatchObject({ kind: "vehicle", accruedMinor: 110_000, grossMinor: 5_000_000 });
  });

  it("real estate: a property sale settles the full price to the seller; commission accrues with its Territory Partner share", async () => {
    await db.doc("reConfig/main").set({ countries: { ZM: { escrow: { confirmed: true } } } });
    (await import("../src/realestate/store")).clearReCache();
    const seller = await account("wf_prop", "SELLER", 0, { businessCategory: "REAL_ESTATE" });
    const id = `PT-WF-${++n}-${T}`;
    await db.doc(`propertyTxns/${id}`).set({ kind: "SALE", status: "FULLY_PAID", sellerUid: seller, buyerUid: "wf-buyer", buyerName: "Bwalya", listingId: `none-${n}`, listingTitle: "Test house",
      priceMinor: 10_000_000, receivedMinor: 10_000_000, currency: "ZMW", countryCode: "ZM", commission: { pct: 2, fixedMinor: 0, growthPartnerPct: 10, buyerReferrerPct: 0, servicePct: 0 } });
    await db.doc(`propertySellers/${seller}`).set({ status: "APPROVED" }, { merge: true });
    const r = await (await import("../src/realestate/deals")).settleTxn(id, "admin-test", { force: true });
    expect(await earnings(seller)).toBe(10_000_000);
    expect(r.sellerNetMinor).toBe(10_000_000);
    expect((await db.doc(`platformRevenue/rev_release_property_${id}`).get()).exists).toBe(false);
    const [a] = await accruals(seller);
    expect(a).toMatchObject({ kind: "property", accruedMinor: 200_000 });
    expect(a.revenues.find((x: any) => x.id === `rev_release_property_${id}`).data).toMatchObject({ source: "property_sales", partnerSharePct: 10, amountNgwee: 200_000 });
  });
});

describe("9 · legacy balances and the switch", () => {
  it("a balance from before the switch is never charged commission", async () => {
    const s = await account("wf_legacy", "SELLER", 40_000);
    const r = await withdraw(s);
    expect((await reqDoc(r.withdrawalId)).fee).toMatchObject({ commissionMinor: 0, commissionableMinor: 0 });
  });
  it("switched off: sales are charged at sale time exactly as before and withdrawals carry no new fees", async () => {
    await setMode(false);
    const s = await account("wf_off", "SELLER");
    const { id } = await deliver(s, 20_000);
    expect(await earnings(s)).toBe(19_500);
    expect(await accruals(s)).toHaveLength(0);
    expect((await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.get("note"))).toContain("seller flat fee");
    const r = await withdraw(s);
    expect((await reqDoc(r.withdrawalId)).fee).toMatchObject({ totalDeductionsMinor: 0, netMinor: 19_500 });
    expect(disburses()[0].body.amount).toBe(195);
  });
  it("commission accrued while on is still collected once after switching off (never lost, never doubled)", async () => {
    const s = await account("wf_switch", "SELLER");
    await deliver(s, 20_000);
    await setMode(false);
    const r = await withdraw(s);
    expect((await reqDoc(r.withdrawalId)).fee).toMatchObject({ commissionMinor: 500, withdrawalFeeMinor: 0, gatewayFeeMinor: 0, netMinor: 19_500 });
  });
});

describe("10 · agents", () => {
  it("an agent's commission ledger is never charged seller commission or seller withdrawal fees", async () => {
    const a = await account("wf_agent", "AGENT", 25_000);
    const r = await withdraw(a, "AGENT");
    expect((await reqDoc(r.withdrawalId)).fee).toMatchObject({ commissionMinor: 0, withdrawalFeeMinor: 0, gatewayFeeMinor: 0, netMinor: 25_000 });
    expect(disburses()[0].body.amount).toBe(250);
  });
});

describe("gateway that deducts its own charge", () => {
  it("sends net + charge so the seller receives exactly the net (never charged twice)", async () => {
    await setRules({ gw: { ...STANDARD.gw, deductedByGateway: true } });
    const s = await account("wf_gwself", "SELLER", 10_000);
    const r = await withdraw(s);
    expect((await reqDoc(r.withdrawalId)).fee).toMatchObject({ gatewayFeeMinor: 250, netMinor: 9_750, disburseMinor: 10_000 });
    expect(disburses()[0].body.amount).toBe(100);
  });
});
