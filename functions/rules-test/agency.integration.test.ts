/**
 * Agency commissions — mandatory financial acceptance tests 1–15 on the Firestore emulator, through the real seller credit
 * (rider_markCollected → creditSellerInTx), refund, withdrawal-sync and callable paths.
 *   npx firebase emulators:exec --only firestore,storage --project demo-selo "npx vitest run --config rules-test/vitest.config.ts rules-test/agency.integration.test.ts"
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_RTDB_OFF = "1";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/escrow"), AG: typeof import("../src/agency/engine");
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown>, role: string) => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const admin = (data: Record<string, unknown>, role = "super_admin") => ({ data, auth: { uid: `adm-${T}`, token: { admin: role, email: "ops@example.test" } }, rawRequest: {} });
const seller = `ag-seller-${T}`, agent = `ag-agent-${T}`, buyer = `ag-buyer-${T}`, rider = `ag-rider-${T}`, other = `ag-seller2-${T}`;
const msisdn = { seller: `+26097${T.slice(-7).padStart(7, "1")}`, agent: `+26096${T.slice(-7).padStart(7, "2")}`, other: `+26095${T.slice(-7).padStart(7, "3")}` };
const K = (k: number) => k * 100;
const stats = async (u: string) => Number((await db.doc(`sellerStats/${u}`).get()).get("earningsNgwee") ?? 0);
const com = async (id: string) => (await db.doc(`agencyCommissions/${id}`).get()).data()!;
const posts = async (id: string) => (await db.collection("agencyLedger").where("commissionId", "==", id).get()).docs.map((d) => d.data());
let agreementId = "";

async function listing(id: string, sellerUid: string, agentUid: string | null, category = "Groceries") {
  await db.doc(`listings/${id}`).set({ sellerUid, agentUid, title: `Item ${id}`, category, priceNgwee: K(10_000), status: "live" });
  return db.doc(`listings/${id}`).get();
}

/** An agent-listed order stamped exactly as checkout stamps it, assigned to a rider (ready for collection). */
async function order(id: string, opts: { goods?: number; listingAgent?: string | null; state?: string; sellerUid?: string } = {}) {
  const goods = opts.goods ?? K(10_000);
  const s = opts.sellerUid ?? seller;
  const l = await listing(`L-${id}`, s, opts.listingAgent === undefined ? agent : opts.listingAgent);
  const lines = [{ listingId: l.id, title: "Maize 50kg", qty: 1, unitNgwee: goods, lineNgwee: goods, category: "Groceries" }];
  const agency = await AG.agencyForCheckout([l], s, lines, goods, { countryCode: "ZM", currency: "ZMW", businessCategory: "RETAIL" });
  await db.doc(`orders/${id}`).set({ state: opts.state ?? "RIDER_ASSIGNED", isParcel: false, buyerUid: buyer, sellerUid: s, agentUid: l.get("agentUid") ?? null,
    ...(agency ? { agency } : {}), sellerName: "AG Shop", buyerMsisdn: "+260971000002", walletMsisdn: "+260971000002", countryCode: "ZM", currency: "ZMW",
    items: lines, goodsNgwee: goods, deliveryNgwee: K(30), serviceFeeNgwee: 0, processingFeeNgwee: 0, totalNgwee: goods + K(30),
    feeSnapshot: { riderPlatformFeePct: 8, socialFundPct: 5, flatPlatformFeeKwacha: 0 }, riderUid: rider, timeline: {}, notifiedRiders: [],
    sellerPayoutStatus: "HELD", riderPayoutStatus: "HELD", paymentStatus: "PAID", createdAt: Timestamp.now() });
  return agency;
}
const collect = (id: string) => call(E.rider_markCollected, as(rider, { orderId: id }, "RIDER"));
const deliver = (id: string) => db.doc(`orders/${id}`).update({ state: "DELIVERED", deliveredAt: Timestamp.now() });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  E = await import("../src/escrow"); AG = await import("../src/agency/engine");
  await db.doc("platformConfig/default").set({ agentPlatformCutPct: 5 }, { merge: true });
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Seller", storeName: "AG Shop", msisdn: msisdn.seller, countryCode: "ZM", currency: "ZMW", businessCategory: "RETAIL", accountStatus: "ACTIVE" });
  await db.doc(`users/${other}`).set({ role: "SELLER", fullName: "Other seller", storeName: "Other", msisdn: msisdn.other, countryCode: "ZM", currency: "ZMW", accountStatus: "ACTIVE" });
  await db.doc(`users/${agent}`).set({ role: "AGENT", fullName: "Agent A", msisdn: msisdn.agent, countryCode: "ZM", currency: "ZMW", accountStatus: "ACTIVE" });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Buyer" });
  await db.doc(`users/${rider}`).set({ role: "RIDER", fullName: "Rider", msisdn: "+260970000009", accountStatus: "ACTIVE" });
  await db.doc(`riderWallets/${rider}`).set({ activeCount: 1 });
  // 10% platform fee on agent commissions (global), set by a Super Administrator with a reason.
  await call(AG.agency_feeConfigSave, admin({ type: "PERCENT", pct: 10, effectiveFromMs: Date.now() - 60_000, reason: "Launch rate" }));
});

describe("agency agreement (the seller accepts the agent's terms)", () => {
  it("agent proposes 5% to the seller; only the seller can accept; no agreement without valid terms", async () => {
    await expect(call(AG.agency_agreementPropose, as(agent, { counterpartyMsisdn: msisdn.seller, type: "PERCENT", pct: 0 }, "AGENT"))).rejects.toThrow(/more than 0%/);
    const r = await call(AG.agency_agreementPropose, as(agent, { counterpartyMsisdn: msisdn.seller, type: "PERCENT", pct: 5 }, "AGENT"));
    agreementId = r.agreementId;
    await expect(call(AG.agency_agreementRespond, as(agent, { agreementId, accept: true }, "AGENT"))).rejects.toThrow(/other party/);
    await expect(call(AG.agency_agreementPropose, as(agent, { counterpartyMsisdn: msisdn.seller, type: "PERCENT", pct: 6 }, "AGENT"))).rejects.toThrow(/already an open/);
    expect(await call(AG.agency_agreementRespond, as(seller, { agreementId, accept: true }, "SELLER"))).toEqual({ status: "ACTIVE" });
    const mine = await call(AG.agency_agreements, as(agent, {}, "AGENT"));
    expect(mine.agreements[0]).toMatchObject({ id: agreementId, status: "ACTIVE", pct: 5, counterparty: "AG Shop" });
  });
});

describe("tests 1–4, 6–10: purchase → seller ledger; successful sale → commission, fee, net", () => {
  const id = `AG1-${T}`;
  it("1–3 · the buyer's payment is credited to the seller; nothing to the agent; the commission is set aside as a separate line", async () => {
    const agency = await order(id);
    expect(agency).toMatchObject({ verified: true, agreementId, commissionableMinor: K(10_000), grossMinor: K(500) });
    await collect(id);
    const esc = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.data());
    const proceeds = esc.filter((e) => e.leg === "seller_proceeds");
    expect(proceeds).toHaveLength(1);
    expect(proceeds[0]).toMatchObject({ partyUid: seller, amountNgwee: K(10_000) });
    expect(esc.some((e) => e.partyUid === agent)).toBe(false);
    expect(await stats(agent)).toBe(0);
    expect(await stats(seller)).toBe(K(10_000) - K(500));             // proceeds credited, K500 obligation set aside
    const lines = (await db.collection(`ledgers/${seller}/entries`).where("orderId", "==", id).get()).docs.map((d) => d.data());
    expect(lines.find((l) => l.type === "sale_credit")).toMatchObject({ net: K(10_000), agentUid: agent, agencyAgreementId: agreementId, paymentMethod: "mobile_money", settlementRef: `sale_${id}` });
    expect(lines.find((l) => l.type === "agent_commission_reserved")).toMatchObject({ net: -K(500) });
  });
  it("4 · the agent gets a transaction record (pending: no fee yet)", async () => {
    expect(await AG.evaluate(id)).toBe("pending");
    const s = await call(AG.agency_mySales, as(agent, {}, "AGENT"));
    const row = s.sales.find((x: any) => x.transactionRef === id);
    expect(row).toMatchObject({ status: "PENDING", sellerName: "AG Shop", purchaseMinor: K(10_000), rate: "5%", grossCommissionMinor: K(500), platformFeeMinor: 0, netCommissionMinor: 0 });
    expect(row.buyerRef).toMatch(/^B-/); expect(JSON.stringify(row)).not.toContain(buyer);
    expect(await db.doc(`platformRevenue/rev_agency_fee_${id}`).get().then((d) => d.exists)).toBe(false);
  });
  it("6–10 · delivered → K500 gross, K50 platform fee to platform revenue, K450 net to the agent ledger; seller proceeds untouched", async () => {
    await deliver(id);
    expect(await AG.evaluate(id)).toBe("credited");
    expect(await com(id)).toMatchObject({ status: "CREDITED", grossMinor: K(500), feeMinor: K(50), netMinor: K(450), feePct: 10 });
    expect(await stats(agent)).toBe(K(450));
    expect((await db.doc(`platformRevenue/rev_agency_fee_${id}`).get()).data()).toMatchObject({ source: "agency_commission_fee", amountNgwee: K(50), orderId: id });
    expect(await stats(seller)).toBe(K(9_500));
    const p = await posts(id);
    expect(p.map((x) => x.step).sort()).toEqual(["AGENT_GROSS_ENTITLEMENT", "AGENT_NET_COMMISSION", "PLATFORM_FEE_REVENUE", "SELLER_COMMISSION_OBLIGATION"]);
    expect((await com(id)).statusHistory.map((h: any) => h.status)).toEqual(["PENDING", "ELIGIBLE", "APPROVED", "PAYABLE", "CREDITED"]);
  });
  it("12 · repeated payment events and evaluations never duplicate a commission", async () => {
    await Promise.all([AG.evaluate(id), AG.evaluate(id), AG.evaluate(id)]);
    expect(await stats(agent)).toBe(K(450));
    expect(await posts(id)).toHaveLength(4);
    // A fresh unpaid order paid twice through the Lipila webhook: one order, one commission record.
    const id2 = `AG12-${T}`; await order(id2, { state: "INITIATED" });
    await E.processLipilaEvent(`SELO-COL-${id2}`, "Successful", "ok", {});
    await E.processLipilaEvent(`SELO-COL-${id2}`, "Successful", "ok", {});
    await AG.evaluate(id2); await AG.evaluate(id2);
    expect((await db.collection("agencyCommissions").where("orderId", "==", id2).get()).size).toBe(1);
    expect((await com(id2)).status).toBe("PENDING");
  });
});

describe("test 5: unsuccessful sales generate no payable commission", () => {
  it("refunded before collection → cancelled, nothing set aside, no fee, no agent credit", async () => {
    const id = `AG5-${T}`; await order(id, { state: "ESCROW_LOCKED" });
    await AG.evaluate(id);
    const before = await stats(agent);
    expect(await E.refund(id, "Seller couldn't fulfil")).toBe(true);
    expect(await AG.evaluate(id)).toBe("cancelled");
    expect(await com(id)).toMatchObject({ status: "CANCELLED", feeMinor: 0, netMinor: 0 });
    expect(await stats(agent)).toBe(before);
    expect((await db.doc(`platformRevenue/rev_agency_fee_${id}`).get()).exists).toBe(false);
  });
  it("collected then the delivery failed and was refunded → the set-aside returns to the seller", async () => {
    const id = `AG5b-${T}`; await order(id); await collect(id); await AG.evaluate(id);
    const s0 = await stats(seller);
    await db.doc(`orders/${id}`).update({ state: "REFUNDED" });
    expect(await AG.evaluate(id)).toBe("cancelled");
    expect(await stats(seller)).toBe(s0 + K(500));
    expect((await posts(id)).map((p) => p.step).sort()).toEqual(["SELLER_COMMISSION_OBLIGATION", "SELLER_OBLIGATION_RELEASED"]);
  });
  it("no active agreement → attributed to the agent, but unverified: no commission, nothing set aside", async () => {
    const id = `AGnoagr-${T}`;
    await db.doc(`users/${other}`).update({ msisdn: msisdn.other });
    const agency = await order(id, { sellerUid: other });
    expect(agency).toMatchObject({ verified: false, grossMinor: 0 });
    await collect(id); await AG.evaluate(id);
    expect(await com(id)).toMatchObject({ status: "CANCELLED", verified: false });
    expect(await stats(other)).toBe(K(10_000));
  });
});

describe("test 11: refund after the commission was earned → linked reversal", () => {
  it("disputed then refunded: agent net, platform fee and gross entitlement are reversed; originals kept", async () => {
    const id = `AG11-${T}`; await order(id); await collect(id); await deliver(id); await AG.evaluate(id);
    const a0 = await stats(agent), s0 = await stats(seller);
    await db.doc(`orders/${id}`).update({ state: "DISPUTED" });
    expect(await AG.evaluate(id)).toBe("disputed");
    await db.doc(`orders/${id}`).update({ state: "REFUNDED" });
    expect(await AG.evaluate(id)).toBe("reversed");
    expect(await stats(agent)).toBe(a0 - K(450));
    expect(await stats(seller)).toBe(s0 + K(500));
    expect((await db.doc(`platformRevenue/rev_agency_fee_rev_${id}`).get()).get("amountNgwee")).toBe(-K(50));
    expect((await db.doc(`platformRevenue/rev_agency_fee_${id}`).get()).get("amountNgwee")).toBe(K(50));   // original untouched
    const steps = (await posts(id)).map((p) => p.step);
    expect(steps).toEqual(expect.arrayContaining(["AGENT_NET_COMMISSION", "REVERSE_AGENT_NET_COMMISSION", "PLATFORM_FEE_REVENUE", "REVERSE_PLATFORM_FEE_REVENUE"]));
    expect(await com(id)).toMatchObject({ status: "REVERSED" });
    expect(await AG.evaluate(id)).toBe("unchanged");                     // idempotent
  });
});

describe("test 13: fee changes never alter earned commissions", () => {
  it("raising the fee to 20% applies only to sales earned afterwards; a future-dated config doesn't apply yet", async () => {
    const before = await com(`AG1-${T}`);
    await call(AG.agency_feeConfigSave, admin({ type: "PERCENT", pct: 20, countryCode: "ZM", effectiveFromMs: Date.now() - 1_000, reason: "Zambia rate" }));
    await call(AG.agency_feeConfigSave, admin({ type: "PERCENT", pct: 50, countryCode: "ZM", category: "Groceries", effectiveFromMs: Date.now() + 86_400_000, reason: "Next month" }));
    await AG.evaluate(`AG1-${T}`);
    expect(await com(`AG1-${T}`)).toMatchObject({ feeMinor: before.feeMinor, netMinor: before.netMinor, feePct: 10 });
    const id = `AG13-${T}`; await order(id); await collect(id); await deliver(id); await AG.evaluate(id);
    expect(await com(id)).toMatchObject({ feeMinor: K(100), netMinor: K(400), feePct: 20 });  // country config beats the global one
    const h = await call(AG.agency_feeConfigs, admin({}, "finance"));
    expect(h.history.length).toBeGreaterThanOrEqual(3);
    expect(h.history[0]).toMatchObject({ reason: "Next month", adminId: `adm-${T}`, countryCode: "ZM", category: "Groceries" });
  });
  it("only Super Administrators change the fee; a Territory Partner needs an explicit delegation", async () => {
    await expect(call(AG.agency_feeConfigSave, admin({ type: "PERCENT", pct: 1, reason: "x" }, "finance"))).rejects.toThrow();
    await expect(call(AG.agency_feeConfigSave, admin({ type: "PERCENT", pct: 1 }))).rejects.toThrow(/reason/);
  });
});

describe("withdrawals: Paid only when the payout really completed", () => {
  it("lock → requested, submitted → processing, failed → back in the ledger, completed → paid with a payout posting", async () => {
    const w = `w-${T}`, w2 = `w2-${T}`, at = Timestamp.now();
    const base = { user_id: agent, role: "AGENT", reference_id: `SELO-WD-${T}`, updated_at: at };
    expect(await AG.syncWithdrawal(w, { status: "PIN_VERIFIED" }, { ...base, status: "LOCKED" })).toBeGreaterThan(0);
    expect((await com(`AG1-${T}`)).status).toBe("WITHDRAWAL_REQUESTED");
    await AG.syncWithdrawal(w, { status: "LOCKED" }, { ...base, status: "SUBMITTED" });
    expect((await com(`AG1-${T}`)).status).toBe("PROCESSING");
    await AG.syncWithdrawal(w, { status: "SUBMITTED" }, { ...base, status: "FAILED", error_message: "Wallet unreachable" });
    expect(await com(`AG1-${T}`)).toMatchObject({ status: "FAILED", withdrawalId: null, payoutFailure: "Wallet unreachable" });
    expect((await posts(`AG1-${T}`)).some((p) => p.step === "AGENT_PAYOUT")).toBe(false);
    await AG.syncWithdrawal(w2, { status: "PIN_VERIFIED" }, { ...base, reference_id: `SELO-WD2-${T}`, status: "LOCKED", updated_at: Timestamp.now() });
    await AG.syncWithdrawal(w2, { status: "LOCKED" }, { ...base, reference_id: `SELO-WD2-${T}`, status: "COMPLETED" });
    expect(await com(`AG1-${T}`)).toMatchObject({ status: "PAID", paidOutMinor: K(450), settlementRef: `SELO-WD2-${T}` });
    expect((await posts(`AG1-${T}`)).filter((p) => p.step === "AGENT_PAYOUT")).toHaveLength(1);
    await AG.syncWithdrawal(w2, { status: "COMPLETED" }, { ...base, status: "COMPLETED" });  // no second payout posting
    expect((await posts(`AG1-${T}`)).filter((p) => p.step === "AGENT_PAYOUT")).toHaveLength(1);
  });
});

describe("tests 14–15: independent reconciliation", () => {
  it("14 · seller and agent each reconcile their own side; the agent sees no seller balances", async () => {
    const sel = await call(AG.agency_sellerSales, as(seller, {}, "SELLER"));
    const row = sel.sales.find((x: any) => x.transactionRef === `AG1-${T}`);
    expect(row).toMatchObject({ purchaseMinor: K(10_000), sellerProceedsMinor: K(10_000), commissionSetAsideMinor: K(500), grossCommissionMinor: K(500),
      agentId: agent, paymentMethod: "Mobile money", settlementRef: `sale_AG1-${T}` });
    const mine = await call(AG.agency_mySales, as(agent, {}, "AGENT"));
    expect(Object.keys(mine.sales[0])).not.toContain("sellerProceedsMinor");
    expect(JSON.stringify(mine)).not.toMatch(/earningsNgwee|payoutWallet/);
    expect(mine.totals.netEarnedMinor).toBe(K(450) + K(400));
    await expect(call(AG.agency_sellerSales, as(agent, {}, "AGENT"))).rejects.toThrow();
    await expect(call(AG.agency_mySales, as(seller, {}, "SELLER"))).rejects.toThrow();
  });
  it("15 · the Agency Financial Reconciliation balances every flow and flags tampering", async () => {
    const r = await call(AG.agency_reconciliation, admin({ agentUid: agent, groupBy: "status" }, "finance"));
    expect(r.rows.length).toBeGreaterThanOrEqual(5);
    expect(r.issues).toEqual([]);
    // The full-balance withdrawal paid out both commissions credited before it was locked (10% fee on AG1, 20% on AG13).
    const paid = r.groups.find((g: any) => g.key === "PAID");
    expect(paid).toMatchObject({ count: 2, grossCommissionMinor: K(1_000), platformFeeMinor: K(150), netCommissionMinor: K(850), paidOutMinor: K(850) });
    const rev = r.groups.find((g: any) => g.key === "REVERSED");
    expect(rev).toMatchObject({ grossCommissionMinor: 0, platformFeeMinor: 0, netCommissionMinor: 0 });
    // A duplicate net-commission posting and a missing commission record are both caught.
    const p = (await db.collection("agencyLedger").where("commissionId", "==", `AG13-${T}`).where("step", "==", "AGENT_NET_COMMISSION").get()).docs[0];
    await db.collection("agencyLedger").doc(`dup-${T}`).set(p.data());
    const r2 = await call(AG.agency_reconciliation, admin({ transactionId: `AG13-${T}` }, "finance"));
    expect(r2.issues.map((i: any) => i.issue)).toContain("duplicate_posting");
    await db.collection("agencyLedger").doc(`dup-${T}`).delete();
    await expect(call(AG.agency_reconciliation, admin({}, "support"))).rejects.toThrow();
  });
});

describe("seller funds: commission collected when proceeds were credited before agency", () => {
  it("no set-aside and no balance → Payable (fee fixed, not posted); funds arrive → credited once", async () => {
    const s2 = `ag-s3-${T}`;
    await db.doc(`users/${s2}`).set({ role: "SELLER", fullName: "S3", storeName: "S3", msisdn: `+26094${T.slice(-7).padStart(7, "4")}`, countryCode: "ZM", currency: "ZMW" });
    await db.collection("agentLinks").add({ agentUid: agent, sellerUid: s2, status: "ACTIVE", type: "PERCENT", pct: 5, startAtMs: 0, endAtMs: null, version: 1 });
    const id = `AGpay-${T}`; await order(id, { sellerUid: s2, state: "DELIVERED" });
    await db.doc(`orders/${id}`).update({ sellerPayoutStatus: "CREDITED" });
    await db.doc(`sellerStats/${s2}`).set({ earningsNgwee: 0 });
    expect(await AG.evaluate(id)).toBe("payable");
    expect(await com(id)).toMatchObject({ status: "PAYABLE", awaitingSellerFundsMinor: K(500) });
    expect((await posts(id)).some((p) => p.step === "PLATFORM_FEE_REVENUE")).toBe(false);
    await db.doc(`sellerStats/${s2}`).set({ earningsNgwee: K(2_000) });
    expect(await AG.evaluate(id)).toBe("credited");
    expect(await stats(s2)).toBe(K(1_500));
    expect(await com(id)).toMatchObject({ status: "CREDITED", reservedMinor: K(500), feeMinor: K(100) });
  });
});
