/**
 * Logistics Phase 7 (emulator): contract pricing lowers only SeloNaChipa's service fee; recurring collections book on
 * the postpaid account, once per slot, and pause after repeated failures; returns book back to the collection point once;
 * claims are capped, reviewed, approved and settled (account credit) with audit, never twice.
 */
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook"; process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { Timestamp } from "firebase-admin/firestore";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let O: typeof import("../src/logistics/orgs"); let AC: typeof import("../src/logistics/accounts");
let S: typeof import("../src/logistics/shipments"); let L7: typeof import("../src/logistics/phase7");
const run = Date.now().toString(36);
const call = <T = any>(fn: any, uid: string, data: unknown): Promise<T> => fn.run({ data, auth: { uid, token: { role: "BUYER" } }, rawRequest: { ip: "1.1.1.1" } });
const admin = (fn: any, role: string, data: unknown) => fn.run({ data, auth: { uid: `adm_${role}`, token: { admin: role, email: `${role}@selo.test` } }, rawRequest: {} });
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const u = { owner: `p7Own_${run}`, other: `p7Oth_${run}` };
const phone = (n: number) => `+26097${String(Number.parseInt(run.slice(-5), 36) % 10000).padStart(4, "0")}${String(n).padStart(3, "0")}`;
const SITE = { name: "Kafue Road Depot", lat: -15.4167, lng: 28.2833, address: "Kafue Road", contactPhone: "0977123456" };
const DROP = { lat: -15.43, lng: 28.328, label: "Woodlands" };
const shipment = (x: Record<string, unknown> = {}) => ({ siteId, dropoff: DROP, receiver: { name: "Mutale", msisdn: "0955500001" }, weightBand: "Under 1 kg", description: "Statements", payment: "account", ...x });
let orgId = "", siteId = "", otherOrg = "";

beforeAll(async () => {
  db = (await import("../src/config")).db;
  O = await import("../src/logistics/orgs"); AC = await import("../src/logistics/accounts"); S = await import("../src/logistics/shipments"); L7 = await import("../src/logistics/phase7");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-7" }), { status: 200 })) as typeof fetch, async () => undefined);
  let i = 0;
  for (const id of Object.values(u)) { const k = ++i; await db.doc(`users/${id}`).set({ role: "BUYER", fullName: `Person ${k}`, msisdn: phone(k), accountStatus: "ACTIVE" }); }
  const apply = async (uid: string, name: string) => (await call(O.logistics_apply, uid, { kind: "corporate", details: { name, phone: "0977000000", contactName: "Chanda Mwila" } })).orgId as string;
  orgId = await apply(u.owner, `Phase7 Traders ${run}`); otherOrg = await apply(u.other, `Phase7 Other ${run}`);
  for (const o of [orgId, otherOrg]) await admin(O.admin_reviewLogistics, "compliance", { orgId: o, decision: "approve" });
  siteId = (await call(O.logistics_siteUpsert, u.owner, { orgId, site: SITE })).id;
  await call(AC.postpaid_apply, u.owner, { orgId, requestedLimitNgwee: 500_000 });
  await admin(AC.admin_postpaidAction, "finance", { accountId: orgId, action: "approve", creditLimitNgwee: 500_000, reason: "Trading 5 years" });
});

describe("contract pricing", () => {
  let standard: any;
  it("only finance sets a contract; it is validated and audited", async () => {
    standard = await call(S.logistics_quote, u.owner, { orgId, shipment: shipment() });
    expect((await errOf(admin(L7.admin_logisticsContract_save, "operations", { orgId })))?.code).toBe("permission-denied");
    expect((await errOf(admin(L7.admin_logisticsContract_save, "finance", { orgId, sendingDiscountPct: 120, validFromMs: Date.now(), reference: "C-1", reason: "Signed contract" })))?.message).toMatch(/between 0 and 100/);
    expect((await errOf(admin(L7.admin_logisticsContract_save, "finance", { orgId, sendingDiscountPct: 50, validFromMs: Date.now(), reference: "", reason: "Signed contract" })))?.message).toMatch(/reference/);
    await admin(L7.admin_logisticsContract_save, "finance", { orgId, sendingDiscountPct: 50, validFromMs: Date.now() - 1000, reference: `C-${run}`, reason: "Signed contract 2027" });
    expect((await db.collection("auditLogs").where("action", "==", "logistics.contract_save").where("target", "==", `logisticsContracts/${orgId}`).get()).size).toBe(1);
  });
  it("halves the service fee; delivery (rider pay) and insurance unchanged; the booking records it", async () => {
    const q = await call(S.logistics_quote, u.owner, { orgId, shipment: shipment() });
    expect(q.deliveryFeeNgwee).toBe(standard.deliveryFeeNgwee);
    expect(q.serviceFeeNgwee).toBe(Math.round(standard.serviceFeeNgwee * 0.5));
    expect(q.totalNgwee).toBe(standard.totalNgwee - q.contractSavingNgwee);
    const b = await call(S.logistics_book, u.owner, { orgId, shipment: shipment(), idempotencyKey: `c-${run}` });
    const p = (await db.doc(`parcels/${b.parcelId}`).get()).data()!;
    expect(p.fees).toMatchObject({ deliveryNgwee: standard.deliveryFeeNgwee, sendingNgwee: q.serviceFeeNgwee, totalNgwee: q.totalNgwee, contractSavingNgwee: q.contractSavingNgwee });
    expect(p.fees.riderEarningsNgwee).toBe(standard.deliveryFeeNgwee - p.fees.platformFeeNgwee - p.fees.socialFundNgwee);
  });
  it("another organisation pays the standard price", async () => {
    const s2 = (await call(O.logistics_siteUpsert, u.other, { orgId: otherOrg, site: SITE })).id;
    const q = await call(S.logistics_quote, u.other, { orgId: otherOrg, shipment: shipment({ siteId: s2 }) });
    expect(q.totalNgwee).toBe(standard.totalNgwee);
    expect(q.contractSavingNgwee).toBe(0);
  });
});

describe("recurring collections", () => {
  let id = "";
  it("needs a postpaid account and a valid cadence", async () => {
    expect((await errOf(call(L7.logistics_recurringSave, u.other, { orgId: otherOrg, shipment: shipment(), cadence: { type: "daily", time: "09:00" } })))?.message).toMatch(/postpaid account/);
    expect((await errOf(call(L7.logistics_recurringSave, u.owner, { orgId, shipment: shipment(), cadence: { type: "weekly", time: "09:00", days: [] } })))?.message).toMatch(/day of the week/);
    const r = await call(L7.logistics_recurringSave, u.owner, { orgId, label: "Daily statements", shipment: shipment(), cadence: { type: "daily", time: "09:00" } });
    id = r.id;
    expect(r.nextRunAtMs).toBeGreaterThan(Date.now() + 29 * 60_000);
    expect((await call(L7.logistics_recurringList, u.owner, { orgId })).schedules.map((s: any) => s.id)).toContain(id);
    expect((await call(L7.logistics_recurringList, u.other, { orgId: otherOrg })).schedules).toHaveLength(0);
  });
  it("books once per slot on the account, at the contract price, and moves to the next slot", async () => {
    const ref = db.doc(`recurringCollections/${id}`);
    const slot = Date.now() - 60_000;
    await ref.update({ nextRunAtMs: slot });
    const r = await L7.runRecurring(id) as any;
    expect(r.parcelId).toMatch(/^PCL-/);
    const p = (await db.doc(`parcels/${r.parcelId}`).get()).data()!;
    expect(p).toMatchObject({ orgId, recurringId: id, payment: { mode: "account", accountId: orgId } });
    expect(p.fees.contractSavingNgwee).toBeGreaterThan(0);
    const after = (await ref.get()).data()!;
    expect(after.nextRunAtMs).toBeGreaterThan(Date.now());
    expect(after.runs).toBe(1);
    // the same slot again (a retried job) books nothing new
    await ref.update({ nextRunAtMs: slot });
    const again = await L7.runRecurring(id) as any;
    expect(again).toMatchObject({ parcelId: r.parcelId, duplicate: true });
    expect((await ref.get()).get("runs")).toBe(1);
    expect((await L7.runRecurring(id)).skipped).toBe(true); // not due
  });
  it("pauses itself after 3 failed runs in a row", async () => {
    const ref = db.doc(`recurringCollections/${id}`);
    await db.doc(`postpaidAccounts/${orgId}`).update({ status: "suspended" });
    for (let k = 0; k < 3; k++) { await ref.update({ nextRunAtMs: Date.now() - 1000 - k }); await L7.runRecurring(id); }
    expect((await ref.get()).data()).toMatchObject({ status: "paused", failures: 3 });
    await db.doc(`postpaidAccounts/${orgId}`).update({ status: "active" });
    await call(L7.logistics_recurringSetStatus, u.owner, { orgId, id, status: "active" });
    expect((await ref.get()).data()).toMatchObject({ status: "active", failures: 0 });
  });
});

describe("returns and claims", () => {
  let parcelId = "";
  beforeAll(async () => {
    parcelId = (await call(S.logistics_book, u.owner, { orgId, shipment: shipment({ declaredValueNgwee: 100_000, description: "Laptop" }), idempotencyKey: `rc-${run}` })).parcelId;
  });
  it("a return can't be booked before delivery; after delivery it goes back to the collection point, once", async () => {
    expect((await errOf(call(L7.logistics_requestReturn, u.owner, { orgId, parcelId })))?.message).toMatch(/once the shipment is delivered/);
    await db.doc(`parcels/${parcelId}`).update({ status: "DELIVERED", "timeline.DELIVERED": Timestamp.now() });
    const r = await call(L7.logistics_requestReturn, u.owner, { orgId, parcelId, reason: "Wrong model" });
    const ret = (await db.doc(`parcels/${r.parcelId}`).get()).data()!;
    expect(ret).toMatchObject({ returnOf: parcelId, orgId });
    expect(ret.dropoff.lat).toBeCloseTo(SITE.lat, 3);
    expect((await errOf(call(L7.logistics_requestReturn, u.owner, { orgId, parcelId })))?.message).toMatch(/already been booked/);
    expect((await errOf(call(L7.logistics_requestReturn, u.other, { orgId: otherOrg, parcelId })))?.message).toBe("Shipment not found.");
  });
  it("claims are capped, one per type, and settle once as an account credit", async () => {
    const p = (await db.doc(`parcels/${parcelId}`).get()).data()!;
    const cap = p.fees.totalNgwee + 100_000;
    expect((await errOf(call(L7.logistics_claimSubmit, u.owner, { orgId, parcelId, type: "lost", amountNgwee: 1000, description: "Never arrived at all." })))?.message).toMatch(/report damage instead/);
    expect((await errOf(call(L7.logistics_claimSubmit, u.owner, { orgId, parcelId, type: "damaged", amountNgwee: cap + 1, description: "Screen cracked on arrival." })))?.message).toMatch(/most this claim can pay/);
    const c = await call(L7.logistics_claimSubmit, u.owner, { orgId, parcelId, type: "damaged", amountNgwee: 60_000, description: "Screen cracked on arrival." });
    expect(c.capNgwee).toBe(cap);
    // Evidence photos: stored by the server, listed as short-lived links, refused once the claim is decided.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64").toString("base64");
    expect((await errOf(call(L7.logistics_claimPhotoUpload, u.owner, { orgId, claimId: c.id, contentType: "application/pdf", base64: png })))?.message).toMatch(/JPEG, PNG or WebP/);
    expect(await call(L7.logistics_claimPhotoUpload, u.owner, { orgId, claimId: c.id, contentType: "image/png", base64: png })).toMatchObject({ ok: true, photos: 1 });
    const photos = (await db.doc(`logisticsClaims/${c.id}`).get()).get("photos");
    expect(photos).toHaveLength(1);
    expect(photos[0].path).toMatch(new RegExp(`^claimPhotos/${c.id}/`));
    expect((await errOf(call(L7.logistics_claimSubmit, u.owner, { orgId, parcelId, type: "damaged", amountNgwee: 60_000, description: "Screen cracked on arrival." })))?.code).toBe("already-exists");
    expect((await errOf(admin(L7.admin_logisticsClaimDecide, "operations", { id: c.id, action: "approve", note: "Photos checked" })))?.message).toMatch(/can't be approved/);
    await admin(L7.admin_logisticsClaimDecide, "operations", { id: c.id, action: "review" });
    expect((await errOf(admin(L7.admin_logisticsClaimDecide, "operations", { id: c.id, action: "approve", approvedNgwee: cap + 1, note: "Photos checked" })))?.message).toMatch(/Approve up to K/);
    await admin(L7.admin_logisticsClaimDecide, "operations", { id: c.id, action: "approve", approvedNgwee: 50_000, note: "Photos checked" });
    expect((await errOf(admin(L7.admin_logisticsClaimDecide, "operations", { id: c.id, action: "settle" })))?.code).toBe("permission-denied");
    const before = (await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee");
    await admin(L7.admin_logisticsClaimDecide, "finance", { id: c.id, action: "settle", method: "account_credit" });
    expect((await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee")).toBe(before - 50_000);
    expect((await errOf(admin(L7.admin_logisticsClaimDecide, "finance", { id: c.id, action: "settle", method: "account_credit" })))?.message).toMatch(/paid claim/);
    expect((await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee")).toBe(before - 50_000);
    const claim = (await db.doc(`logisticsClaims/${c.id}`).get()).data()!;
    expect(claim).toMatchObject({ status: "paid", approvedNgwee: 50_000, settlementMethod: "account_credit" });
    expect(claim.history.map((h: any) => h.to)).toEqual(["submitted", "under_review", "approved", "paid"]);
    expect((await call(L7.logistics_claims, u.other, { orgId: otherOrg })).claims).toHaveLength(0);
  });
});
