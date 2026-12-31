/**
 * Logistics Phases 5–6 against the emulators, through the real functions and the real gateway (handle()):
 * Corporate Logistics API — enable, credentials (create, rotate, revoke), OAuth, organisation scopes, booking on
 * account with external-ref de-duplication, bulk, tracking history, cancellation reversal, sandbox isolation, tenant
 * isolation, webhooks for shipments and invoices, portal test console and logs.
 * Inter-town — configuration only until switched on; hubs, operator, route; booking through the shared core; first
 * mile → origin hub scan (first-mile rider paid once) → manifest (never double-loaded) → depart → arrive → destination
 * scan → last mile by the existing delivery code; hub collection by code; manifest close releases line-haul once;
 * missing parcel exception; escrow HELD = RELEASED to the ngwee.
 */
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
process.env.OPEN_API_JWT_SECRET = "it-jwt-secret-0123456789abcdef";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
import { reachOff } from "./reachOff";
import { Timestamp } from "firebase-admin/firestore";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let O: typeof import("../src/logistics/orgs");
let AC: typeof import("../src/logistics/accounts");
let API: typeof import("../src/logistics/api");
let IT: typeof import("../src/logistics/intertown");
let P: typeof import("../src/parcels");
let gw: typeof import("../src/open/gateway");
let OE: typeof import("../src/open/orgEvents");
let sink: { to: string; text: string; eventType?: string }[];
const run = Date.now().toString(36);
const call = <T = any>(fn: any, uid: string, data: unknown, role = "BUYER"): Promise<T> => fn.run({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1" } });
const admin = (fn: any, role: string, data: unknown) => fn.run({ data, auth: { uid: `adm_${role}`, token: { admin: role, email: `${role}@selo.test` } }, rawRequest: {} });
const u = { owner: `apiOwn_${run}`, officer: `apiOff_${run}`, owner2: `apiOwn2_${run}`, staffA: `hubA_${run}`, staffB: `hubB_${run}`, sender: `itSend_${run}`,
  rL: `itRL_${run}`, rN: `itRN_${run}` };
const phone = (n: number) => `+26096${String(Number.parseInt(run.slice(-5), 36) % 10000).padStart(4, "0")}${String(n).padStart(3, "0")}`;
const SITE = { name: "Cairo Road HQ", lat: -15.4167, lng: 28.2833, address: "Cairo Road" };
const DROP = { lat: -15.43, lng: 28.328, label: "Woodlands" };
const NDOLA_DROP = { lat: -12.975, lng: 28.645, label: "Northrise, Ndola" };
const shipment = (extra: Record<string, unknown> = {}) => ({ dropoff: DROP, receiver: { name: "Mutale", phone: "0955500001" }, weightBand: "Under 1 kg", description: "Statements", ...extra });

function req(method: string, path: string, body: any = {}, headers: Record<string, string> = {}) {
  const [p, qs] = path.split("?");
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, path: `/api/v1${p}`, body, query: Object.fromEntries(new URLSearchParams(qs ?? "")), ip: "127.0.0.1", headers: h, get: (k: string) => h[k.toLowerCase()] } as any;
}
const tokenFor = async (clientId: string, clientSecret: string) => gw.handle(req("POST", "/oauth/token", { grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }));
let n = 0;
const api = (tok: string, method: string, path: string, body?: any, key: string | null = `k-${run}-${++n}`) =>
  gw.handle(req(method, path, body, { authorization: `Bearer ${tok}`, ...(key ? { "idempotency-key": key } : {}) }));
const ledger = async (id: string, type: string) => (await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", type).get()).docs;
const sum = (docs: FirebaseFirestore.QueryDocumentSnapshot[]) => docs.reduce((s, d) => s + d.get("amountNgwee"), 0);

let orgId = "", siteId = "", org2 = "", live = "", sbx = "", liveSecret = "", tok = "", sbxTok = "";

beforeAll(async () => {
  db = (await import("../src/config")).db;
  await reachOff(db);
  O = await import("../src/logistics/orgs"); AC = await import("../src/logistics/accounts"); API = await import("../src/logistics/api"); IT = await import("../src/logistics/intertown");
  P = await import("../src/parcels"); await import("../src/open"); gw = await import("../src/open/gateway"); OE = await import("../src/open/orgEvents");
  sink = (await import("../src/sms")).smsTestSink!;
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 })) as typeof fetch, async () => undefined);
  let i = 0;
  for (const id of Object.values(u)) {
    const k = ++i, role = id.startsWith("itR") ? "RIDER" : "BUYER";
    await db.doc(`users/${id}`).set({ role, fullName: `Person ${k}`, msisdn: phone(k), accountStatus: "ACTIVE", payoutWallet: phone(k), ...(role === "RIDER" ? { vehicle: "Motorbike" } : {}) });
    await db.doc(`msisdnIndex/${phone(k)}`).set({ uid: id, role });
    if (role === "RIDER") {
      await db.doc(`riderPresence/${id}`).set({ isOnline: true, activeCount: 0 });
      await db.doc(`riderAreas/${id}`).set({ cityId: id === u.rN ? "ndola" : "lusaka", wholeCity: true, neighbourhoods: [] });
      await db.doc(`riderWallets/${id}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, completedDeliveries: 1, tier: "Starter" });
    }
  }
  const apply = async (uid: string, name: string) => (await call(O.logistics_apply, uid, { kind: "corporate", details: { name, phone: "0977000000", contactName: "Chanda Mwila" } })).orgId as string;
  orgId = await apply(u.owner, `Copperbelt Traders ${run}`); org2 = await apply(u.owner2, `Other Corp ${run}`);
  for (const o of [orgId, org2]) await admin(O.admin_reviewLogistics, "compliance", { orgId: o, decision: "approve" });
  siteId = (await call(O.logistics_siteUpsert, u.owner, { orgId, site: SITE })).id;
  await call(AC.postpaid_apply, u.owner, { orgId, requestedLimitNgwee: 50_000 });
  await admin(AC.admin_postpaidAction, "finance", { accountId: orgId, action: "approve", creditLimitNgwee: 50_000, reason: "Trading 5 years" });
  const inv = await call(O.logistics_invite, u.owner, { orgId, msisdn: phone(2), role: "booking_officer", siteIds: [siteId] });
  await call(O.logistics_acceptInvite, u.officer, { inviteId: inv.inviteId });
});

describe("Corporate Logistics API: enable and credentials", () => {
  it("only the account owner (api.manage) can turn the API on; the integration is an org-linked partner", async () => {
    await expect(call(API.logistics_apiEnable, u.officer, { orgId })).rejects.toThrow(/role can't/);
    expect((await call(API.logistics_apiStatus, u.owner, { orgId })).enabled).toBe(false);
    await call(API.logistics_apiEnable, u.owner, { orgId });
    const p = (await db.doc(`openPartners/${API.orgPartnerId(orgId)}`).get()).data()!;
    expect(p).toMatchObject({ orgId, status: "ACTIVE", services: { logistics: true, commerce: false } });
    expect((await db.doc(`orgs/${orgId}`).get()).get("apiPartnerId")).toBe(API.orgPartnerId(orgId));
    await expect(call(API.logistics_apiCredentials, u.owner, { orgId, action: "create" })).resolves.toBeTruthy(); // sandbox
  });
  it("credentials: secret shown once and hashed; rotate stops the old secret; revoke stops tokens", async () => {
    const c = await call(API.logistics_apiCredentials, u.owner, { orgId, action: "create", env: "production" });
    live = c.clientId; liveSecret = c.clientSecret;
    expect(JSON.stringify((await db.doc(`openClients/${live}`).get()).data())).not.toContain(liveSecret);
    expect((await tokenFor(live, liveSecret)).status).toBe(200);
    const r = await call(API.logistics_apiCredentials, u.owner, { orgId, action: "rotate", clientId: live });
    expect((await tokenFor(live, liveSecret)).status).toBe(401);
    liveSecret = r.clientSecret;
    tok = ((await tokenFor(live, liveSecret)).body as any).access_token;
    const s = await call(API.logistics_apiCredentials, u.owner, { orgId, action: "create", env: "sandbox" });
    sbx = s.clientId; sbxTok = ((await tokenFor(sbx, s.clientSecret)).body as any).access_token;
    const extra = await call(API.logistics_apiCredentials, u.owner, { orgId, action: "create", env: "production" });
    await call(API.logistics_apiCredentials, u.owner, { orgId, action: "revoke", clientId: extra.clientId });
    expect((await tokenFor(extra.clientId, extra.clientSecret)).status).toBe(403);
  });
  it("partner-platform endpoints are not organisation scopes and vice versa", async () => {
    expect((await api(tok, "POST", "/deliveries", {})).status).toBe(403);
    expect((await api(tok, "GET", "/org")).status).toBe(200);
  });
});

describe("Corporate Logistics API: shipments", () => {
  let first = "";
  it("books on account from a site: same engine, account charged, escrow held, pickup PIN once", async () => {
    const r = await api(tok, "POST", "/shipments", shipment({ siteId, externalRef: "SO-1", reference: "PO-9" }));
    expect(r.status).toBe(201);
    const b = r.body as any; first = b.shipment.shipmentId;
    expect(b.shipment).toMatchObject({ externalRef: "SO-1", reference: "PO-9", status: "AWAITING_RIDER", payment: { mode: "account", status: "ACCOUNT" }, environment: "production" });
    expect(b.pickupPin).toMatch(/^\d{4}$/);
    const p = (await db.doc(`parcels/${first}`).get()).data()!;
    expect(p).toMatchObject({ orgId, siteId, bookedBy: `api:${API.orgPartnerId(orgId)}`, apiPartnerId: API.orgPartnerId(orgId), escrowStatus: "HELD" });
    expect(sum(await ledger(first, "HELD"))).toBe(p.fees.totalNgwee);
    expect((await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee")).toBe(p.fees.totalNgwee);
  });
  it("the same externalRef never books twice, even with a new Idempotency-Key", async () => {
    const before = (await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee");
    const r = await api(tok, "POST", "/shipments", shipment({ siteId, externalRef: "SO-1" }));
    expect(r.status).toBe(200); expect((r.body as any)).toMatchObject({ duplicate: true, pickupPin: null, shipment: { shipmentId: first } });
    expect((await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee")).toBe(before);
  });
  it("quotes match the booked price; validation errors are 422", async () => {
    const q = await api(tok, "POST", "/shipments/quotes", shipment({ siteId }), null);
    expect((q.body as any).totalNgwee).toBe((await db.doc(`parcels/${first}`).get()).get("fees.totalNgwee"));
    expect((await api(tok, "POST", "/shipments", shipment({ siteId, receiver: { name: "X", phone: "123" } }))).status).toBe(422);
  });
  it("bulk: valid rows booked, invalid rows reported, duplicate externalRef in a batch refused", async () => {
    expect((await api(tok, "POST", "/shipments/bulk", { shipments: [shipment({ siteId, externalRef: "D" }), shipment({ siteId, externalRef: "D" })] })).status).toBe(422);
    const r = await api(tok, "POST", "/shipments/bulk", { shipments: [shipment({ siteId, externalRef: "B-1" }), shipment({ siteId, externalRef: "B-2", receiver: { name: "Bad", phone: "1" } }), shipment({ siteId, externalRef: "B-3" })] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ booked: 2, failed: 1 });
    expect((r.body as any).results[1]).toMatchObject({ ok: false, externalRef: "B-2" });
  });
  it("tracking: list by externalRef, detail with history; another organisation can't see it", async () => {
    const l = await api(tok, "GET", "/shipments?externalRef=SO-1");
    expect((l.body as any).shipments.map((s: any) => s.shipmentId)).toEqual([first]);
    const d = await api(tok, "GET", `/shipments/${first}`);
    expect((d.body as any).history.map((h: any) => h.event)).toEqual(expect.arrayContaining(["CREATED", "PAYMENT_CONFIRMED"]));
    await call(API.logistics_apiEnable, u.owner2, { orgId: org2 });
    const c2 = await call(API.logistics_apiCredentials, u.owner2, { orgId: org2, action: "create", env: "production" });
    const t2 = ((await tokenFor(c2.clientId, c2.clientSecret)).body as any).access_token;
    expect((await api(t2, "GET", `/shipments/${first}`)).status).toBe(404);
    expect((await api(t2, "POST", `/shipments/${first}/cancel`, {})).status).toBe(404);
    expect((await api(t2, "GET", "/shipments")).body).toEqual({ shipments: [] });
  });
  it("cancel before a rider: account charge reversed, escrow refunded", async () => {
    const before = (await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee");
    const total = (await db.doc(`parcels/${first}`).get()).get("fees.totalNgwee");
    const r = await api(tok, "POST", `/shipments/${first}/cancel`, { reason: "Order cancelled" });
    expect(r.status).toBe(200); expect((r.body as any).shipment.status).toBe("CANCELLED");
    expect((await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee")).toBe(before - total);
    expect((await api(tok, "POST", `/shipments/${first}/cancel`, {})).status).toBe(409);
  });
  it("sandbox: simulated, never charged, never in production lists or reports", async () => {
    const before = (await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee");
    const r = await api(sbxTok, "POST", "/shipments", shipment({ siteId, externalRef: "SBX-1" }));
    expect(r.status).toBe(201);
    const id = (r.body as any).shipment.shipmentId;
    expect((await db.doc(`parcels/${id}`).get()).data()).toMatchObject({ env: "sandbox", sandboxOrgId: orgId, paymentStatus: "SANDBOX" });
    expect((await db.doc(`parcels/${id}`).get()).get("orgId")).toBeUndefined();
    expect((await db.doc(`postpaidAccounts/${orgId}`).get()).get("outstandingNgwee")).toBe(before);
    expect((await api(tok, "GET", `/shipments/${id}`)).status).toBe(404);
    expect(((await api(sbxTok, "GET", "/shipments")).body as any).shipments.map((s: any) => s.shipmentId)).toEqual([id]);
  });
  it("organisation webhooks: shipment and invoice events go to the org's integration, once", async () => {
    const pid = API.orgPartnerId(orgId);
    const p = (await db.doc(`parcels/${first}`).get()).data()!;
    const ev = (b: any, a: any) => (OE.onOrgParcelWrite as any).run({ params: { id: first }, data: { before: { data: () => b }, after: { data: () => a } } });
    await ev(undefined, { ...p, status: "AWAITING_RIDER" });
    await ev({ ...p, status: "RIDER_ASSIGNED" }, { ...p, status: "IN_TRANSIT" });
    await ev({ ...p, status: "RIDER_ASSIGNED" }, { ...p, status: "IN_TRANSIT" }); // re-run: no duplicates
    const evs = (await db.collection("openEvents").where("pid", "==", pid).where("subject", "==", first).get()).docs.map((d) => d.get("type")).sort();
    expect(evs).toEqual(["shipment.booked", "shipment.collected", "shipment.out_for_delivery"]);
    const st = await call(API.logistics_apiStatus, u.owner, { orgId });
    expect(st.deliveries.length).toBeGreaterThan(0); expect(st.requests.some((r: any) => r.path === "/shipments")).toBe(true);
    // invoice.generated from the billing run (charges dated last month)
    const lastMonth = new Date(); lastMonth.setUTCDate(1); lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
    const e = await db.collection(`postpaidAccounts/${orgId}/entries`).where("invoiceId", "==", null).get();
    for (const d of e.docs) await d.ref.update({ at: Timestamp.fromDate(lastMonth) });
    await AC.invoiceAccount(orgId, Date.now());
    expect((await db.collection("openEvents").where("pid", "==", pid).where("type", "==", "invoice.generated").get()).size).toBe(1);
    expect(((await api(tok, "GET", "/invoices")).body as any).invoices.length).toBe(1);
  });
  it("portal test console runs through the real gateway in sandbox; disabling stops every token", async () => {
    const t = await call(API.logistics_apiTest, u.owner, { orgId, test: "booking", body: shipment({ siteId, externalRef: `console-${run}` }) });
    expect(t.status).toBe(201); expect(t.body.shipment.environment).toBe("sandbox");
    await call(API.logistics_apiDisable, u.owner, { orgId });
    expect((await api(tok, "GET", "/org")).status).toBe(403);
    await call(API.logistics_apiEnable, u.owner, { orgId });
    expect((await api(tok, "GET", "/org")).status).toBe(200);
  });
});

/* ===================================================================== inter-town */

const HUB_L = { name: `Lusaka Hub ${run}`, lat: -15.42, lng: 28.29, address: "Lumumba Road" };
const HUB_N = { name: `Ndola Hub ${run}`, lat: -12.965, lng: 28.635, address: "Broadway, Ndola" };
let hubL = "", hubN = "", op = "", routeId = "", door = "", collect = "", manifest = "";

const accept = async (rider: string, id: string) => {
  await db.doc(`parcels/${id}`).update({ notifiedRiders: [rider] });
  await call(P.rider_acceptParcel, rider, { parcelId: id }, "RIDER");
  await call(P.rider_confirmPickup, rider, { parcelId: id, pin: (await db.doc(`parcels/${id}/private/pickup`).get()).get("pin") }, "RIDER");
};

describe("inter-town: configuration only until switched on", () => {
  it("admin sets up hubs, an operator and a draft route; nothing is bookable yet", async () => {
    hubL = (await admin(IT.admin_hubSave, "operations", { ...HUB_L, staffUids: [u.staffA], status: "active" })).hubId;
    hubN = (await admin(IT.admin_hubSave, "operations", { ...HUB_N, staffUids: [u.staffB], status: "active" })).hubId;
    op = (await admin(IT.admin_operatorSave, "operations", { name: `Copperbelt Haulage ${run}`, phone: "0977111222", status: "pending" })).operatorId;
    routeId = (await admin(IT.admin_routeSave, "operations", { originHubId: hubL, destHubId: hubN, operatorId: op, baseNgwee: 6_000, perKgNgwee: 300, operatorSharePct: 75, transitHours: 5 })).routeId;
    expect((await db.doc(`linehaulRoutes/${routeId}`).get()).get("status")).toBe("draft");
    await expect(admin(IT.admin_routeSave, "operations", { routeId, originHubId: hubL, destHubId: hubN, operatorId: op, baseNgwee: 6_000, perKgNgwee: 300, operatorSharePct: 75, transitHours: 5, status: "active" }))
      .rejects.toThrow(/operator/);
    await expect(admin(IT.admin_intertownToggle, "operations", { enabled: true })).rejects.toThrow(/Activate/);
    expect((await call(IT.intertown_routes, u.sender, {})).routes).toEqual([]);
    await expect(call(IT.intertown_quote, u.sender, { routeId, pickup: SITE, dropoff: NDOLA_DROP, weightBand: "1–2 kg" })).rejects.toThrow(/isn't available yet/);
  });
  it("operator activated with a payout wallet, route activated, service switched on", async () => {
    await expect(admin(IT.admin_operatorSave, "operations", { operatorId: op, name: `Copperbelt Haulage ${run}`, phone: "0977111222", status: "active" })).rejects.toThrow(/payout wallet/);
    await admin(IT.admin_operatorSave, "operations", { operatorId: op, name: `Copperbelt Haulage ${run}`, phone: "0977111222", payoutWallet: "0977111222", status: "active" });
    await admin(IT.admin_routeSave, "operations", { routeId, originHubId: hubL, destHubId: hubN, operatorId: op, baseNgwee: 6_000, perKgNgwee: 300, operatorSharePct: 75, transitHours: 5, status: "active" });
    expect(await admin(IT.admin_intertownToggle, "operations", { enabled: true })).toEqual({ enabled: true });
    expect((await call(IT.intertown_routes, u.sender, {})).routes.map((r: any) => r.routeId)).toContain(routeId);
  });
});

describe("inter-town: one parcel record end to end", () => {
  it("books door-to-door: price = first mile + line-haul + last mile + fees; every leg held in escrow", async () => {
    const q = await call(IT.intertown_quote, u.sender, { routeId, pickup: SITE, dropoff: NDOLA_DROP, weightBand: "1–2 kg", mode: "door" });
    expect(q.linehaulNgwee).toBe(6_000 + 300 * 2);
    const r = await call(P.parcel_create, u.sender, { pickup: SITE, dropoff: NDOLA_DROP, weightBand: "1–2 kg", description: "Spare part", receiver: { name: "Bwalya", msisdn: "0955500002" },
      walletMsisdn: phone(6), intertown: { routeId, mode: "door" } });
    door = r.parcelId;
    expect(r.totalNgwee).toBe(q.totalNgwee);
    await P.onParcelCollection((await db.doc(`parcels/${door}`).get()).get("lipilaRef"), true, "Successful");
    const p = (await db.doc(`parcels/${door}`).get()).data()!;
    expect(p).toMatchObject({ status: "AWAITING_RIDER", leg: "first_mile", cityId: "lusaka", intertown: { routeId, originHubId: hubL, destHubId: hubN, mode: "door" } });
    expect(p.dropoff.label).toBe(HUB_L.name); expect(p.finalDropoff.label).toBe(NDOLA_DROP.label);
    expect(sum(await ledger(door, "HELD"))).toBe(q.totalNgwee);
  });
  it("first mile: the rider can't ask the receiver for a code; the origin hub scan pays the rider once", async () => {
    await accept(u.rL, door);
    const dc = await import("../src/deliveryConfirmation");
    await expect(dc.requestDeliveryCodeCore({ kind: "parcel", id: door, riderUid: u.rL })).rejects.toThrow(/hub/i);
    const fee = (await db.doc(`parcels/${door}`).get()).get("fees");
    await expect(call(IT.hub_scan, u.staffB, { hubId: hubL, code: door })).rejects.toThrow(/don't work at this hub/);
    const s = await call(IT.hub_scan, u.staffA, { hubId: hubL, code: `https://x.test/t/?n=${door}` });
    expect(s).toMatchObject({ action: "receive_first_mile", status: "AT_ORIGIN_HUB", releasedNgwee: fee.riderEarningsNgwee });
    await expect(IT.receiveFirstMile(door, hubL, u.staffA)).rejects.toThrow();
    expect((await db.doc(`riderWallets/${u.rL}`).get()).get("availableNgwee")).toBe(fee.riderEarningsNgwee);
    const p = (await db.doc(`parcels/${door}`).get()).data()!;
    expect(p).toMatchObject({ leg: "linehaul", riderUid: null });
    expect(p.fees.riderEarningsNgwee).toBe(fee.intertown.lastMile.riderEarningsNgwee); // the current leg is now the last mile
  });
  it("manifest: loaded once, departs, arrives; a parcel can't be on two manifests", async () => {
    await expect(call(IT.manifest_create, u.sender, { routeId, vehiclePlate: "ABC 1234", driverName: "Mwape", driverPhone: "0977333444" })).rejects.toThrow(/origin hub or the operator/);
    manifest = (await call(IT.manifest_create, u.staffA, { routeId, vehiclePlate: "ABC 1234", driverName: "Mwape", driverPhone: "0977333444" })).manifestId;
    const other = (await call(IT.manifest_create, u.staffA, { routeId, vehiclePlate: "XYZ 9", driverName: "Banda", driverPhone: "0977333445" })).manifestId;
    expect((await call(IT.manifest_load, u.staffA, { manifestId: manifest, code: door })).count).toBe(1);
    expect((await call(IT.manifest_load, u.staffA, { manifestId: manifest, code: door })).already).toBe(true);
    await expect(call(IT.manifest_load, u.staffA, { manifestId: other, code: door })).rejects.toThrow(/already on a manifest/);
    expect((await call(IT.manifest_depart, u.staffA, { manifestId: manifest })).parcels).toBe(1);
    expect((await db.doc(`parcels/${door}`).get()).get("status")).toBe("IN_TRANSIT_INTERTOWN");
    expect((await call(IT.manifest_load, u.staffA, { manifestId: manifest, code: door })).already).toBe(true); // re-scan after departure is harmless
    await expect(call(IT.manifest_load, u.staffA, { manifestId: manifest, code: door, unload: true })).rejects.toThrow(/open manifest/);
    await call(IT.manifest_arrive, u.staffB, { manifestId: manifest });
  });
  it("destination scan → last mile dispatched from the hub with a new pickup PIN; delivered by the existing code", async () => {
    const s = await call(IT.hub_scan, u.staffB, { hubId: hubN, code: door });
    expect(s).toMatchObject({ action: "receive_linehaul", status: "AWAITING_RIDER" });
    let p = (await db.doc(`parcels/${door}`).get()).data()!;
    expect(p).toMatchObject({ status: "AWAITING_RIDER", leg: "last_mile", cityId: "ndola" });
    expect(p.pickup.label).toBe(HUB_N.name); expect(p.dropoff.label).toBe(NDOLA_DROP.label);
    const board = await call(IT.hub_board, u.staffB, { hubId: hubN });
    expect(board.lastMile.find((x: any) => x.parcelId === door)?.pickupPin).toMatch(/^\d{4}$/);
    await accept(u.rN, door);
    await db.doc(`riderLocations/${u.rN}`).set({ ...NDOLA_DROP, at: Timestamp.now() });
    const dc = await import("../src/deliveryConfirmation"), domain = await import("../src/domain-defaults");
    const deps = { ...dc.liveDeps, cfg: async () => ({ ...domain.DEFAULT_CONFIG }), pushCode: async () => false, waitForAck: async () => false };
    sink.length = 0;
    await dc.requestDeliveryCodeCore({ kind: "parcel", id: door, riderUid: u.rN }, deps);
    const code = /\b(\d{5})\b/.exec(sink.filter((x) => /delivery code is/.test(x.text)).at(-1)?.text ?? "")?.[1] ?? "";
    expect(await dc.verifyDeliveryCodeCore({ kind: "parcel", id: door, riderUid: u.rN, code }, deps)).toMatchObject({ result: "verified" });
    p = (await db.doc(`parcels/${door}`).get()).data()!;
    expect((await db.doc(`riderWallets/${u.rN}`).get()).get("availableNgwee")).toBe(p.fees.intertown.lastMile.riderEarningsNgwee);
  });
  it("closing the manifest releases line-haul once (operator payout + margin); HELD = RELEASED to the ngwee", async () => {
    const r = await call(IT.manifest_close, u.staffB, { manifestId: manifest });
    const it_ = (await db.doc(`parcels/${door}`).get()).get("fees.intertown");
    expect(r).toMatchObject({ received: [door], missing: [], linehaulReleasedNgwee: it_.operatorNgwee });
    expect(await IT.releaseLinehaul(door, op, "again")).toBe(0);
    expect((await db.doc(`transportOperators/${op}`).get()).get("balanceNgwee")).toBe(it_.operatorNgwee);
    expect(sum(await ledger(door, "RELEASED"))).toBe(sum(await ledger(door, "HELD")));
    const legs = (await ledger(door, "RELEASED")).map((d) => d.get("leg"));
    expect(legs).toEqual(expect.arrayContaining(["operator_payout", "linehaul_fee", "rider_earnings", "sending_fee"]));
    expect(legs.filter((l) => l === "rider_earnings")).toHaveLength(2); // first-mile and last-mile riders
  });
  it("hub collection: code by SMS to the receiver, wrong code refused, right code completes and releases the fees", async () => {
    const r = await call(P.parcel_create, u.sender, { pickup: SITE, weightBand: "Under 1 kg", description: "Letter", receiver: { name: "Chileshe", msisdn: "0955500003" },
      walletMsisdn: phone(6), intertown: { routeId, mode: "hub_collect" } });
    collect = r.parcelId;
    await P.onParcelCollection((await db.doc(`parcels/${collect}`).get()).get("lipilaRef"), true, "Successful");
    await accept(u.rL, collect);
    await call(IT.hub_scan, u.staffA, { hubId: hubL, code: collect });
    const m = (await call(IT.manifest_create, u.staffA, { routeId, vehiclePlate: "ABC 1234", driverName: "Mwape", driverPhone: "0977333444" })).manifestId;
    await call(IT.manifest_load, u.staffA, { manifestId: m, code: collect });
    await call(IT.manifest_depart, u.staffA, { manifestId: m });
    sink.length = 0;
    expect(await call(IT.hub_scan, u.staffB, { hubId: hubN, code: collect })).toMatchObject({ status: "AT_DESTINATION_HUB" });
    const sms = sink.find((x) => x.text.includes(collect))!;
    expect(sms.to).toBe("+260955500003");
    const code = /code (\d{5})/.exec(sms.text)![1];
    await expect(call(IT.hub_collect, u.staffB, { hubId: hubN, parcelId: collect, code: code === "00000" ? "11111" : "00000" })).rejects.toThrow(/Wrong code/);
    sink.length = 0; await call(IT.hub_collect, u.staffB, { hubId: hubN, parcelId: collect, resend: true });
    expect(sink.find((x) => x.text.includes(collect))!.text).toContain(code); // a resend repeats the same code
    expect(await call(IT.hub_collect, u.staffB, { hubId: hubN, parcelId: collect, code })).toEqual({ status: "COMPLETED" });
    await call(IT.manifest_close, u.staffB, { manifestId: m });
    expect(sum(await ledger(collect, "RELEASED"))).toBe(sum(await ledger(collect, "HELD")));
  });
  it("a parcel missing at close is flagged and alerted, not paid to the operator; admin resolves it as found", async () => {
    const r = await call(P.parcel_create, u.sender, { pickup: SITE, dropoff: NDOLA_DROP, weightBand: "Under 1 kg", description: "Box", receiver: { name: "Zulu", msisdn: "0955500004" },
      walletMsisdn: phone(6), intertown: { routeId, mode: "door" } });
    await P.onParcelCollection((await db.doc(`parcels/${r.parcelId}`).get()).get("lipilaRef"), true, "Successful");
    await accept(u.rL, r.parcelId);
    await call(IT.hub_scan, u.staffA, { hubId: hubL, code: r.parcelId });
    const m = (await call(IT.manifest_create, u.staffA, { routeId, vehiclePlate: "ABC 1234", driverName: "Mwape", driverPhone: "0977333444" })).manifestId;
    await call(IT.manifest_load, u.staffA, { manifestId: m, code: r.parcelId });
    await call(IT.manifest_depart, u.staffA, { manifestId: m });
    await call(IT.manifest_arrive, u.staffB, { manifestId: m });
    const balance = (await db.doc(`transportOperators/${op}`).get()).get("balanceNgwee");
    const c = await call(IT.manifest_close, u.staffB, { manifestId: m });
    expect(c).toMatchObject({ missing: [r.parcelId], linehaulReleasedNgwee: 0 });
    expect((await db.doc(`parcels/${r.parcelId}`).get()).get("intertown.exception")).toBe("missing");
    expect((await db.doc(`transportOperators/${op}`).get()).get("balanceNgwee")).toBe(balance);
    expect((await admin(IT.admin_intertownOverview, "operations", {})).exceptions.map((x: any) => x.parcelId)).toContain(r.parcelId);
    await admin(IT.admin_intertownResolve, "operations", { parcelId: r.parcelId, outcome: "found", reason: "Found in the truck's second bay" });
    const p = (await db.doc(`parcels/${r.parcelId}`).get()).data()!;
    expect(p).toMatchObject({ status: "AWAITING_RIDER", leg: "last_mile" });
    expect(p.intertown.exception).toBeNull();
    expect((await db.doc(`transportOperators/${op}`).get()).get("balanceNgwee")).toBe(balance + p.fees.intertown.operatorNgwee);
  });
  it("finance pays the operator's balance to its wallet", async () => {
    const bal = (await db.doc(`transportOperators/${op}`).get()).get("balanceNgwee");
    const r = await admin(IT.admin_operatorPayout, "finance", { operatorId: op });
    expect(r.amount).toBe(bal);
    expect((await db.doc(`transportOperators/${op}`).get()).get("balanceNgwee")).toBe(0);
    expect((await db.doc(`payouts/${r.reference}`).get()).data()).toMatchObject({ leg: "operator_payout", amountNgwee: bal });
  });
});
