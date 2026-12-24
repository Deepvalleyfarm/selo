/**
 * Logistics Enterprise Phases 3–4 against the emulators, through the real functions:
 * corporate application → approval → sites, invitations, scoped roles, approval limits; prepaid and postpaid
 * bookings on the existing parcel engine; credit limits, cancellation reversal, invoicing, partial mobile money +
 * bank payments, duplicate protection, overdue hold; bulk CSV (validation, duplicates, idempotent confirm, one batch
 * payment); courier customers, pricing, own fleet scoping, customer portal with courier margin in escrow and payout
 * on delivery; tenant isolation (corporate ↔ corporate, courier ↔ courier, logistics ↔ restaurant).
 */
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { reachOff } from "./reachOff";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let O: typeof import("../src/logistics/orgs");
let A: typeof import("../src/logistics/accounts");
let S: typeof import("../src/logistics/shipments");
let C: typeof import("../src/logistics/courier");
let P: typeof import("../src/parcels");
let E: typeof import("../src/escrow");
const run = Date.now().toString(36);
let lipila: string[] = [];
const call = <T = any>(fn: any, uid: string, data: unknown, role = "BUYER"): Promise<T> => fn.run({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1" } });
const admin = (fn: any, role: string, data: unknown) => fn.run({ data, auth: { uid: `adm_${role}`, token: { admin: role, email: `${role}@selo.test` } }, rawRequest: {} });
const u = { owner: `lgOwn_${run}`, officer: `lgOff_${run}`, manager: `lgMgr_${run}`, other: `lgOther_${run}`, cOwner: `crOwn_${run}`, c2: `crTwo_${run}`, cust: `crCust_${run}`,
  r1: `lgR1_${run}`, r2: `lgR2_${run}` };
const phone = (n: number) => `+26097${String(Number.parseInt(run.slice(-5), 36) % 10000).padStart(4, "0")}${String(n).padStart(3, "0")}`;
const SITE = { name: "Cairo Road HQ", lat: -15.4167, lng: 28.2833, address: "Cairo Road" };
const DROP = { lat: -15.43, lng: 28.328, label: "Woodlands" };
const ship = (extra: Record<string, unknown> = {}) => ({ dropoff: DROP, receiver: { name: "Mutale", msisdn: "0955500001" }, weightBand: "Under 1 kg", description: "Statements", ...extra });
let orgId = "", siteId = "", site2 = "", courierId = "", courier2 = "";

beforeAll(async () => {
  db = (await import("../src/config")).db;
  await reachOff(db);
  O = await import("../src/logistics/orgs"); A = await import("../src/logistics/accounts"); S = await import("../src/logistics/shipments"); C = await import("../src/logistics/courier");
  P = await import("../src/parcels"); E = await import("../src/escrow");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any) => { lipila.push(String(url)); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  let i = 0;
  for (const id of Object.values(u)) {
    const n = ++i, role = id.startsWith("lgR") ? "RIDER" : "BUYER";
    await db.doc(`users/${id}`).set({ role, fullName: `Person ${n}`, msisdn: phone(n), accountStatus: "ACTIVE", payoutWallet: phone(n), ...(role === "RIDER" ? { vehicle: "Motorbike" } : {}) });
    await db.doc(`msisdnIndex/${phone(n)}`).set({ uid: id, role });
    if (role === "RIDER") {
      await db.doc(`riderPresence/${id}`).set({ isOnline: true, activeCount: 0 });
      await db.doc(`riderAreas/${id}`).set({ cityId: "lusaka", wholeCity: true, neighbourhoods: [] });
      await db.doc(`riderWallets/${id}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, completedDeliveries: 1, tier: "Starter" });
    }
  }
});
const apply = async (uid: string, kind: string, name: string) => (await call(O.logistics_apply, uid, { kind, details: { name, phone: "0977000000", contactName: "Chanda Mwila" } })).orgId as string;
const pay = async (parcelId: string) => P.onParcelCollection((await db.doc(`parcels/${parcelId}`).get()).get("lipilaRef"), true, "Successful");

describe("corporate account: application, approval, sites, team", () => {
  it("applies, can't book until approved; compliance approves", async () => {
    orgId = await apply(u.owner, "corporate", "Zambezi Bank");
    await expect(call(S.logistics_quote, u.owner, { orgId, shipment: ship() })).rejects.toThrow(/waiting for SeloNaChipa's approval/);
    await expect(admin(O.admin_reviewLogistics, "support", { orgId, decision: "approve" })).rejects.toThrow(/role/);
    expect(await admin(O.admin_reviewLogistics, "compliance", { orgId, decision: "approve" })).toEqual({ status: "active" });
    siteId = (await call(O.logistics_siteUpsert, u.owner, { orgId, site: SITE })).id;
    site2 = (await call(O.logistics_siteUpsert, u.owner, { orgId, site: { ...SITE, name: "Ndola Branch", lat: -12.97, lng: 28.64 } })).id;
  });
  it("invites a booking officer (limit K100) and a site manager; only the invited number can accept", async () => {
    const inv = await call(O.logistics_invite, u.owner, { orgId, msisdn: phone(2), role: "booking_officer", siteIds: [siteId], limitNgwee: 10_000 });
    await expect(call(O.logistics_acceptInvite, u.manager, { inviteId: inv.inviteId })).rejects.toThrow(/isn't for this account/);
    await call(O.logistics_acceptInvite, u.officer, { inviteId: inv.inviteId });
    const inv2 = await call(O.logistics_invite, u.owner, { orgId, msisdn: phone(3), role: "site_manager", siteIds: [siteId] });
    await call(O.logistics_acceptInvite, u.manager, { inviteId: inv2.inviteId });
    await expect(call(O.logistics_invite, u.officer, { orgId, msisdn: phone(4), role: "account_admin" })).rejects.toThrow(/role can't/);
    const me = await call(O.logistics_get, u.officer, { orgId });
    expect(me.sites.map((s: any) => s.id)).toEqual([siteId]); // scoped roles see their sites only
  });
});

describe("corporate booking on the existing parcel engine", () => {
  let small = "";
  it("officer books within the limit by mobile money; payment → dispatch; idempotent", async () => {
    const q = await call(S.logistics_quote, u.officer, { orgId, shipment: ship({ siteId }) });
    expect(q.needsApproval).toBe(false);
    const r = await call(S.logistics_book, u.officer, { orgId, idempotencyKey: "k1", shipment: ship({ siteId, payment: "mobile_money", walletMsisdn: phone(2), reference: "INV-77" }) });
    small = r.parcelId;
    expect((await call(S.logistics_book, u.officer, { orgId, idempotencyKey: "k1", shipment: ship({ siteId, payment: "mobile_money", walletMsisdn: phone(2) }) })).parcelId).toBe(small);
    let p = (await db.doc(`parcels/${small}`).get()).data()!;
    expect(p).toMatchObject({ status: "PENDING_PAYMENT", orgId, siteId, bookedBy: u.officer, reference: "INV-77", senderRole: "CORPORATE" });
    await pay(small);
    p = (await db.doc(`parcels/${small}`).get()).data()!;
    expect(p).toMatchObject({ status: "AWAITING_RIDER", escrowStatus: "HELD" });
    expect(p.notifiedRiders.length).toBeGreaterThan(0);
  });
  it("officer is outside a site they don't belong to", async () => {
    await expect(call(S.logistics_book, u.officer, { orgId, shipment: ship({ siteId: site2, payment: "mobile_money", walletMsisdn: phone(2) }) })).rejects.toThrow(/your sites/);
  });
  it("over the limit → approval request; the site manager approves; the officer can't approve their own", async () => {
    const r = await call(S.logistics_book, u.officer, { orgId, shipment: ship({ siteId, weightBand: "20–30 kg", payment: "mobile_money", walletMsisdn: phone(2) }) });
    expect(r).toMatchObject({ pendingApproval: true });
    await expect(call(S.logistics_decide, u.officer, { orgId, requestId: r.requestId, approve: true })).rejects.toThrow(/can't approve/);
    const list = await call(S.logistics_approvals, u.manager, { orgId });
    expect(list.requests.find((x: any) => x.id === r.requestId)).toMatchObject({ canDecide: true });
    const ok = await call(S.logistics_decide, u.manager, { orgId, requestId: r.requestId, approve: true });
    expect(ok).toMatchObject({ status: "approved" });
    expect((await db.doc(`parcels/${ok.parcelId}`).get()).get("bookedBy")).toBe(u.officer);
  });
  it("visibility: officer sees own; manager sees the site; another organisation sees nothing", async () => {
    const own = await call(S.logistics_shipments, u.officer, { orgId });
    expect(own.shipments.every((s: any) => s.bookedBy === u.officer)).toBe(true);
    expect((await call(S.logistics_shipments, u.manager, { orgId })).shipments.length).toBeGreaterThanOrEqual(2);
    const d = await call(S.logistics_shipment, u.officer, { orgId, parcelId: small });
    expect(d.shipment.pickupPin).toMatch(/^\d{4}$/); expect(d.timeline.length).toBeGreaterThan(0);
    const otherOrg = await apply(u.other, "corporate", "Other Ltd");
    await admin(O.admin_reviewLogistics, "operations", { orgId: otherOrg, decision: "approve" });
    await expect(call(S.logistics_shipments, u.other, { orgId })).rejects.toThrow(/access to this organisation/);
    await expect(call(S.logistics_shipment, u.other, { orgId: otherOrg, parcelId: small })).rejects.toThrow(/not found/);
  });
  it("restaurant functions refuse logistics members, and vice versa", async () => {
    const R = await import("../src/restaurants/orgs");
    await expect(call((await import("../src/restaurants/orders")).merchant_menu, u.owner, { orgId })).rejects.toThrow(/access to this restaurant/);
    expect((await call(R.restaurant_mine, u.owner, {})).orgs).toEqual([]);
  });
});

describe("postpaid account", () => {
  let onAccount = "";
  it("apply → finance approves a K150 limit → booking on account goes straight to dispatch with escrow held", async () => {
    await call(A.postpaid_apply, u.owner, { orgId, requestedLimitNgwee: 15_000 });
    await expect(call(S.logistics_book, u.owner, { orgId, shipment: ship({ siteId, payment: "account" }) })).rejects.toThrow(/isn't approved/);
    await expect(admin(A.admin_postpaidAction, "finance", { accountId: orgId, action: "approve", creditLimitNgwee: 15_000 })).rejects.toThrow(/reason/);
    await admin(A.admin_postpaidAction, "finance", { accountId: orgId, action: "approve", creditLimitNgwee: 15_000, reason: "Bank, 3 years trading" });
    const r = await call(S.logistics_book, u.owner, { orgId, shipment: ship({ siteId, payment: "account" }) });
    onAccount = r.parcelId;
    const p = (await db.doc(`parcels/${onAccount}`).get()).data()!;
    expect(p).toMatchObject({ status: "AWAITING_RIDER", paymentStatus: "ACCOUNT", escrowStatus: "HELD", payment: { mode: "account", accountId: orgId } });
    const acc = (await call(A.postpaid_account, u.owner, { orgId })).account;
    expect(acc.outstandingNgwee).toBe(p.fees.totalNgwee); expect(acc.availableNgwee).toBe(15_000 - p.fees.totalNgwee);
    const held = (await db.collection("escrow_ledger").where("orderId", "==", onAccount).where("type", "==", "HELD").get()).docs.reduce((s, d) => s + d.get("amountNgwee"), 0);
    expect(held).toBe(p.fees.totalNgwee);
  });
  it("a booking over the available credit is refused; cancelling reverses the charge once", async () => {
    // Independent of prices (tariffs.integration changes platformConfig while suites run in parallel): leave 1 ngwee of credit.
    const out = (await call(A.postpaid_account, u.owner, { orgId })).account.outstandingNgwee;
    await admin(A.admin_postpaidAction, "finance", { accountId: orgId, action: "set_limit", creditLimitNgwee: out + 1, reason: "Test: almost no credit left" });
    await expect(call(S.logistics_book, u.owner, { orgId, shipment: ship({ siteId, weightBand: "20–30 kg", payment: "account" }) })).rejects.toThrow(/Not enough credit/);
    await admin(A.admin_postpaidAction, "finance", { accountId: orgId, action: "set_limit", creditLimitNgwee: 1_000_000, reason: "Test: limit raised for the invoicing steps" });
    const before = (await call(A.postpaid_account, u.owner, { orgId })).account.outstandingNgwee;
    await call(S.logistics_cancel, u.owner, { orgId, parcelId: onAccount });
    const acc = (await call(A.postpaid_account, u.owner, { orgId })).account;
    expect(acc.outstandingNgwee).toBe(before - (await db.doc(`parcels/${onAccount}`).get()).get("fees.totalNgwee"));
    await A.reverseCharge(orgId, onAccount, 99_999, "again");
    expect((await call(A.postpaid_account, u.owner, { orgId })).account.outstandingNgwee).toBe(acc.outstandingNgwee);
    expect((await db.doc(`parcels/${onAccount}`).get()).get("status")).toBe("CANCELLED");
    expect(lipila.some((x) => x.includes("disburse") && x.includes(onAccount))).toBe(false); // no money moved
  });
  it("invoices the closed period; partial mobile money + bank payment; duplicates ignored; overdue holds booking", async () => {
    const r = await call(S.logistics_book, u.owner, { orgId, shipment: ship({ siteId, payment: "account" }) });
    const charge = (await db.doc(`parcels/${r.parcelId}`).get()).get("fees.totalNgwee");
    const t = new Date(); const later = Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 2, 10); // period closed, not yet due
    await A.invoiceAccount(orgId, later);
    const inv = (await call(A.postpaid_account, u.owner, { orgId })).invoices[0];
    expect(inv).toMatchObject({ status: "open" }); expect(inv.totalNgwee).toBe(charge);
    expect((await A.invoiceAccount(orgId, later)).invoices).toBe(0); // no second invoice
    const pr = await call(A.postpaid_payInvoice, u.owner, { orgId, invoiceId: inv.id, walletMsisdn: phone(1), amountNgwee: 1_000 });
    await A.onInvoicePayment(pr.reference, true); await A.onInvoicePayment(pr.reference, true);
    let after = (await call(A.postpaid_account, u.owner, { orgId })).invoices[0];
    expect(after).toMatchObject({ paidNgwee: 1_000, status: "partially_paid" });
    await expect(admin(A.admin_recordInvoicePayment, "finance", { invoiceId: inv.id, bankReference: "ZB-1", amountNgwee: charge })).rejects.toThrow(/more than is owed/);
    await admin(A.admin_recordInvoicePayment, "finance", { invoiceId: inv.id, bankReference: "ZB-1", amountNgwee: charge - 1_000 });
    after = (await call(A.postpaid_account, u.owner, { orgId })).invoices[0];
    expect(after.status).toBe("paid");
    // overdue: a new charge, invoiced, never paid, well past due + grace
    const r2 = await call(S.logistics_book, u.owner, { orgId, shipment: ship({ siteId, payment: "account" }) });
    await db.doc(`postpaidAccounts/${orgId}/entries/CHARGE_${r2.parcelId}`).update({ at: (await import("firebase-admin/firestore")).Timestamp.fromMillis(later + 40 * 86_400_000) });
    const res = await A.invoiceAccount(orgId, later + 120 * 86_400_000);
    expect(res.overdue).toBe(true);
    await expect(call(S.logistics_book, u.owner, { orgId, shipment: ship({ siteId, payment: "account" }) })).rejects.toThrow(/overdue/);
  });
});

describe("bulk booking", () => {
  it("validates, flags duplicates, books valid rows once, and one payment confirms the whole batch", async () => {
    const csv = "receiver_name,receiver_phone,address,neighbourhood,city,lat,lng,weight_band,description,reference\n" +
      "Bupe,0955600001,Plot 1,Kabulonga,Lusaka,,,1–2 kg,Docs,R1\nBupe,0955600001,Plot 1,Kabulonga,Lusaka,,,1–2 kg,Docs,R1\nNo Phone,12,,,,-15.43,28.33,1–2 kg,Docs,R3\nChanda,0966600004,,,,-15.43,28.33,Under 1 kg,Card,R4";
    const pv = await call(S.logistics_bulkPreview, u.manager, { orgId, csv, siteId });
    expect(pv).toMatchObject({ valid: 3, invalid: 1, duplicates: 1 });
    expect(pv.rows.find((x: any) => x.line === 4).issues[0]).toMatch(/phone/);
    const c1 = await call(S.logistics_bulkConfirm, u.manager, { orgId, batchId: pv.batchId, payment: "mobile_money", walletMsisdn: phone(3) });
    expect(c1.booked).toBe(2); // duplicate row skipped
    const ids = c1.results.map((x: any) => x.parcelId);
    const again = await call(S.logistics_bulkConfirm, u.manager, { orgId, batchId: pv.batchId, payment: "mobile_money", walletMsisdn: phone(3) }).catch((e) => e);
    expect((await db.collection("parcels").where("batchId", "==", pv.batchId).get()).size).toBe(2);
    void again;
    for (const id of ids) expect((await db.doc(`parcels/${id}`).get()).get("status")).toBe("PENDING_PAYMENT");
    await E.processLipilaEvent(c1.reference, "Successful", "ok", {});
    for (const id of ids) expect((await db.doc(`parcels/${id}`).get()).data()).toMatchObject({ status: "AWAITING_RIDER", paymentStatus: "PAID", escrowStatus: "HELD" });
  });
});

describe("courier company", () => {
  let cid = "";
  it("applies, approved; customers with pricing; another courier can't see them", async () => {
    courierId = await apply(u.cOwner, "courier", "Kwacha Express");
    await admin(O.admin_reviewLogistics, "operations", { orgId: courierId, decision: "approve" });
    await call(C.courier_tariff, u.cOwner, { orgId: courierId, tariff: { markupPct: 25, minMarginNgwee: 500 } });
    cid = (await call(C.courier_customerUpsert, u.cOwner, { orgId: courierId, customer: { name: "Pharmacy Plus", phone: phone(7), portalAccess: true, pricing: { mode: "discount_pct", value: 10 },
      addresses: [{ label: "Shop", address: "Cairo Rd", lat: -15.4167, lng: 28.2833 }] } })).id;
    courier2 = await apply(u.c2, "courier", "Other Couriers");
    await admin(O.admin_reviewLogistics, "operations", { orgId: courier2, decision: "approve" });
    await expect(call(C.courier_customers, u.c2, { orgId: courierId })).rejects.toThrow(/access/);
    expect((await call(C.courier_customers, u.c2, { orgId: courier2 })).customers).toEqual([]);
  });
  it("own fleet: invited rider only gets this courier's jobs; never public parcels or restaurant orders", async () => {
    const inv = await call(C.courier_fleetInvite, u.cOwner, { orgId: courierId, msisdn: phone(8) });
    expect((await call(C.fleet_mine, u.r1, {}, "RIDER")).invites[0].inviteId).toBe(inv.inviteId);
    await call(C.fleet_respond, u.r1, { inviteId: inv.inviteId, accept: true }, "RIDER");
    const own = await call(C.courier_book, u.cOwner, { orgId: courierId, shipment: ship({ customerId: cid, fleetMode: "own", payment: "mobile_money", walletMsisdn: phone(5) }) });
    await pay(own.parcelId);
    const p = (await db.doc(`parcels/${own.parcelId}`).get()).data()!;
    expect(p.notifiedRiders).toEqual([u.r1]);
    await expect(call(P.rider_acceptParcel, u.r2, { parcelId: own.parcelId }, "RIDER")).rejects.toThrow(/fleet/);
    const pub = await call(S.logistics_book, u.manager, { orgId, shipment: ship({ siteId, payment: "mobile_money", walletMsisdn: phone(3) }) });
    await pay(pub.parcelId);
    expect((await db.doc(`parcels/${pub.parcelId}`).get()).get("notifiedRiders")).not.toContain(u.r1);
    await expect(call(E.rider_acceptOrder, u.r1, { orderId: "anything" }, "RIDER")).rejects.toThrow(/courier company's fleet/);
    const stmt = await call(C.courier_customerStatement, u.cOwner, { orgId: courierId, customerId: cid });
    expect(stmt.customer.balanceNgwee).toBe(own.customerPriceNgwee);
  });
  it("customer portal: price with margin, margin held separately, paid to the courier on delivery once", async () => {
    const home = await call(C.portal_customerHome, u.cust, { orgId: courierId });
    expect(home.courier.name).toBe("Kwacha Express");
    await expect(call(C.portal_customerHome, u.other, { orgId: courierId })).rejects.toThrow(/portal access/);
    const q = await call(C.portal_customerQuote, u.cust, { orgId: courierId, shipment: ship() });
    const b = await call(C.portal_customerBook, u.cust, { orgId: courierId, shipment: ship({ walletMsisdn: phone(7) }) });
    expect(b.totalNgwee).toBe(q.totalNgwee);
    await pay(b.parcelId);
    const p = (await db.doc(`parcels/${b.parcelId}`).get()).data()!;
    expect(p.fees.courierMarginNgwee).toBe(q.totalNgwee - p.fees.totalNgwee);
    const legs = (await db.collection("escrow_ledger").where("orderId", "==", b.parcelId).where("type", "==", "HELD").get()).docs;
    expect(legs.find((d) => d.get("leg") === "courier_margin")?.get("amountNgwee")).toBe(p.fees.courierMarginNgwee);
    expect(legs.reduce((s, d) => s + d.get("amountNgwee"), 0)).toBe(q.totalNgwee);
    const after = { ...p, status: "DELIVERED" };
    await db.doc(`parcels/${b.parcelId}`).update({ status: "DELIVERED" });
    for (let i = 0; i < 2; i++) await (C.onCourierShipmentUpdate as any).run({ params: { id: b.parcelId }, data: { before: { data: () => p }, after: { data: () => after } } });
    const rel = (await db.collection("escrow_ledger").where("orderId", "==", b.parcelId).where("leg", "==", "courier_margin").where("type", "==", "RELEASED").get()).docs;
    expect(rel).toHaveLength(1);
    expect((await db.doc(`payouts/SELO-CRM-${b.parcelId}`).get()).data()).toMatchObject({ leg: "courier_margin", amountNgwee: p.fees.courierMarginNgwee });
    const mine = await call(C.portal_customerShipments, u.cust, { orgId: courierId });
    expect(mine.shipments.map((s: any) => s.parcelId)).toContain(b.parcelId);
  });
  it("a cancelled customer booking refunds SeloNaChipa's charge and the margin together", async () => {
    const b = await call(C.portal_customerBook, u.cust, { orgId: courierId, shipment: ship({ walletMsisdn: phone(7) }) });
    await pay(b.parcelId);
    lipila = [];
    const amt = await P.refundParcel(b.parcelId, "Customer cancelled", "test");
    expect(amt).toBe(b.totalNgwee);
  });
});
