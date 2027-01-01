/**
 * Large orders paid in parts, and cars or property bought through the marketplace, end to end on the emulator:
 * every payment held, nothing moves early, one credit to the seller by the buyer's code, refunds, and a balanced ledger.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.SELO_RTDB_OFF = "1";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/escrow"), P: typeof import("../src/payments/orderPlan"), DC: typeof import("../src/deliveryConfirmation"), PC: typeof import("../src/parcels"), AD: typeof import("../src/admin"), X: typeof import("../src/escrowLinks");
let journalProblem: typeof import("../src/ledger").journalProblem, sink: { to: string; text: string }[];
const T = Date.now().toString(36), K = (k: number) => Math.round(k * 100), LIM = K(10_000), H = 3_600_000;
const seller = `ppS_${T}`, buyer = `ppB_${T}`, other = `ppO_${T}`, rider = `ppR_${T}`;
const W1 = "+260971300001", W2 = "+260961300002";
const requests: { path: string; body: any }[] = [];
const as = (uid: string, data: Record<string, unknown>, role = "BUYER") => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const call = <R = any>(fn: unknown, req: unknown): Promise<R> => (fn as any).run(req);
const api = (uid: string, action: string, orderId: string, d: Record<string, unknown> = {}, role = "BUYER") => call(P.order_api, as(uid, { action, orderId, ...d }, role));
const get = async (id: string) => (await db.doc(`orders/${id}`).get()).data()!;
const listing = async (id: string) => (await db.doc(`listings/${id}`).get()).data()!;
const ok = (ref: string) => E.processLipilaEvent(ref, "Successful", "ok", {});
const bad = (ref: string) => E.processLipilaEvent(ref, "Failed", "insufficient funds", {});
const where = { dropoff: "Woodlands, Lusaka", dropoffGeo: { lat: -15.44, lng: 28.32 } };
const earnings = async () => Number((await db.doc(`sellerStats/${seller}`).get()).get("earningsNgwee") ?? 0);
const payouts = async (id: string) => (await db.collection("payouts").where("orderId", "==", id).get()).docs.map((d) => d.data());
let n = 0;
async function product(priceKwacha: number, extra: Record<string, unknown> = {}) {
  const id = `ppL${++n}_${T}`;
  await db.doc(`listings/${id}`).set({ sellerUid: seller, sellerName: "Part Shop", title: "Industrial generator", description: "50 kVA diesel generator", priceNgwee: K(priceKwacha), status: "live", stock: 3, stockTracked: true,
    category: "Electronics", district: "Lusaka", province: "Lusaka", ...extra });
  return id;
}
const car = (p = 24_000, extra = {}) => product(p, { title: "2012 Toyota Vitz", description: "Clean car", category: "Cars", stockTracked: false, stock: 99, ...extra });
const buy = (lst: string, d: Record<string, unknown> = {}, uid = buyer) => call(E.order_create, as(uid, { items: [{ listingId: lst, qty: 1 }], walletMsisdn: W1, partPay: true, ...where, ...d }));
async function payAll(id: string, wallet = W1) {
  for (let i = 0; i < 20; i++) {
    const o = await get(id);
    if (o.state !== "INITIATED") return o;
    if (!o.payPlan.pending) await api(o.buyerUid, "pay", id, { walletMsisdn: wallet });
    await ok((await get(id)).payPlan.pending.ref);
  }
  throw new Error("never paid");
}
/** Everything received for an order is accounted for, in both ledgers. */
async function balanced(id: string, closed: boolean) {
  const o = await get(id);
  const led = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.data());
  const s = (f: (x: any) => boolean) => led.filter(f).reduce((a, x) => a + x.amountNgwee, 0);
  const held = s((x) => x.type === "HELD"), out = s((x) => x.type !== "HELD" && x.leg !== "hero_bonus");
  const bonus = s((x) => x.leg === "hero_bonus");
  const j = (await db.collection("ledger_journal").where("ref", "==", id).get()).docs;
  for (const d of j) expect(journalProblem(d.get("lines"))).toBeNull();
  const escrow = j.flatMap((d) => d.get("lines")).filter((l: any) => l.account === "liability:escrow:order").reduce((a: number, l: any) => a + l.creditMinor - l.debitMinor, 0);
  if (closed) { expect(out - bonus).toBe(held); expect(escrow).toBe(0); }
  else { expect(out).toBe(0); expect(escrow).toBe(o.payPlan.receivedMinor); expect(held).toBe(o.payPlan.receivedMinor); }
}
const releaseCode = () => /release code for order \S+ is (\d{6})/.exec(sink.filter((s) => /release code/.test(s.text)).at(-1)?.text ?? "")?.[1] ?? "";

beforeAll(async () => {
  db = (await import("../src/config")).db;
  E = await import("../src/escrow"); P = await import("../src/payments/orderPlan"); DC = await import("../src/deliveryConfirmation"); PC = await import("../src/parcels"); AD = await import("../src/admin"); X = await import("../src/escrowLinks");
  journalProblem = (await import("../src/ledger")).journalProblem;
  sink = (await import("../src/sms")).smsTestSink!;
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any, init: any) => { requests.push({ path: String(url), body: init?.body ? JSON.parse(init.body) : null }); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-P" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Seller", storeName: "Part Shop", msisdn: "+260971300009", accountStatus: "ACTIVE", geo: { lat: -15.4167, lng: 28.2833 } });
  for (const u of [buyer, other]) await db.doc(`users/${u}`).set({ role: "BUYER", fullName: "Large Buyer", msisdn: u === buyer ? W1 : "+260971300003", accountStatus: "ACTIVE" });
  await db.doc(`users/${rider}`).set({ role: "RIDER", accountStatus: "ACTIVE", fullName: "Rider" });
  await db.doc(`riderWallets/${rider}`).set({ availableNgwee: 0, activeCount: 1, completedDeliveries: 1, tier: "Starter" });
});

describe("the K10,000 boundary", () => {
  it("K10,000 to collect: today's single payment. One ngwee more: parts", async () => {
    const probe = await product(9_000);
    const q0 = await call(E.order_quote, as(buyer, { items: [{ listingId: probe, qty: 1 }], ...where }));
    const fees = q0.totalNgwee - q0.goodsNgwee;
    expect(q0.payment).toMatchObject({ multiple: false, limitMinor: LIM });
    const at = await product((LIM - fees) / 100), over = await product((LIM - fees + 1) / 100);
    const a = await buy(at, { partPay: undefined });
    const oa = await get(a.orderId);
    expect(oa.totalNgwee).toBe(LIM); expect(oa.payPlan).toBeUndefined(); expect(oa.releaseRule).toBeUndefined();
    expect(oa.lipilaCollectionRef).toBe(`SELO-COL-${a.orderId}`);
    const b = await buy(over);
    expect(b).toMatchObject({ partPay: true, payingNowNgwee: K(9_900.01) });
    expect((await get(b.orderId)).payPlan).toMatchObject({ totalMinor: LIM + 1, payments: 2, limitMinor: LIM });
  });
  it("an installed app without part payments: a clear message, nothing charged or reserved", async () => {
    const l = await product(24_000), before = requests.length;
    await expect(buy(l, { partPay: undefined })).rejects.toThrow(/Update the SeloNaChipa app.*Nothing has been charged/);
    expect(requests.length).toBe(before); expect((await listing(l)).stock).toBe(3);
  });
});

describe("delivered goods paid in parts", () => {
  it("K24,000 generator: held payment by payment, no dispatch until paid, one door code pays rider and seller", async () => {
    const l = await product(24_000), start = await earnings();
    const { orderId: id } = await buy(l);
    let o = await get(id);
    expect(o.deliveryNgwee).toBeGreaterThan(0); // normal goods keep the delivery fee, and it is part of what is collected
    expect(o.payPlan.totalMinor).toBe(o.totalNgwee);
    expect((await listing(l)).stock).toBe(2); // reserved
    // two payments at once: the second is refused while the first waits
    await expect(api(buyer, "pay", id, { walletMsisdn: W2 })).rejects.toThrow(/Approve the payment/);
    const first = o.payPlan.pending.ref;
    await ok(first); await Promise.all([ok(first), ok(first)]); // the same callback again and again
    o = await get(id);
    expect(o).toMatchObject({ state: "INITIATED", paymentStatus: "PART_PAID" });
    expect(o.payPlan).toMatchObject({ receivedMinor: LIM, confirmed: 1, pending: null });
    await balanced(id, false);
    // nobody can move a part-paid order
    expect(await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).toMatchObject({ ok: false, message: expect.stringMatching(/part of this order/) });
    await expect(api(seller, "startHandover", id, {}, "SELLER")).rejects.toThrow();
    await expect(PC.delivery_reportIssue ? call(PC.delivery_reportIssue, as(buyer, { kind: "order", orderId: id, issueType: "x", description: "y" })) : Promise.reject(new Error())).rejects.toThrow();
    expect(await earnings()).toBe(start);
    expect(JSON.stringify(o.payPlan)).not.toContain("+26"); // the seller can read the order: no wallet numbers in the plan
    // two taps at the same moment start one payment
    const two = await Promise.allSettled([api(buyer, "pay", id, { walletMsisdn: W2 }), api(buyer, "pay", id, { walletMsisdn: W2 })]);
    expect(two.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    await bad((await get(id)).payPlan.pending.ref);
    expect(await get(id)).toMatchObject({ paymentStatus: "FAILED", state: "INITIATED" });
    // an older app's Try again pays the next part only
    const before = requests.length;
    expect(await call(E.order_retryPayment, as(buyer, { orderId: id, walletMsisdn: W1 }))).toMatchObject({ ok: true, payingNowNgwee: LIM });
    expect(requests.slice(before).filter((r) => /collections/.test(r.path)).every((r) => r.body.amount <= 10_000)).toBe(true);
    await payAll(id);
    o = await get(id);
    expect(o).toMatchObject({ state: "ESCROW_LOCKED", paymentStatus: "PAID", releaseRule: "BUYER_CODE", sellerPayoutStatus: "HELD" });
    expect(o.payPlan).toMatchObject({ status: "PAID", remainingMinor: 0, nextMinor: 0 });
    expect(o.payPlan.history.reduce((a: number, x: any) => a + x.amountMinor, 0)).toBe(o.totalNgwee);
    expect((await listing(l)).stock).toBe(2); // not taken twice
    await balanced(id, false);
    // pack → rider → pickup: the seller is not paid yet
    await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"));
    expect((await get(id)).state).toBe("BROADCASTING");
    await db.doc(`orders/${id}`).update({ state: "RIDER_ASSIGNED", riderUid: rider });
    await call(E.rider_markCollected, as(rider, { orderId: id }, "RIDER"));
    expect(await earnings()).toBe(start);
    expect((await get(id)).sellerPayoutStatus).toBe("HELD");
    await db.doc(`riderLocations/${rider}`).set({ ...where.dropoffGeo, at: Timestamp.now() });
    const deps = { ...DC.liveDeps, pushCode: async () => false, waitForAck: async () => false };
    await DC.requestDeliveryCodeCore({ kind: "order", id, riderUid: rider }, deps);
    const code = /\b(\d{5})\b/.exec(sink.filter((s) => /delivery code is/.test(s.text)).at(-1)?.text ?? "")![1];
    expect(await DC.verifyDeliveryCodeCore({ kind: "order", id, riderUid: rider, code: code === "11111" ? "22222" : "11111" }, deps)).toMatchObject({ result: "wrong" });
    expect(await earnings()).toBe(start);
    await DC.verifyDeliveryCodeCore({ kind: "order", id, riderUid: rider, code }, deps);
    o = await get(id);
    expect(o).toMatchObject({ state: "DELIVERED", sellerPayoutStatus: "CREDITED" });
    expect(await earnings()).toBe(start + o.sellerCreditNgwee);
    expect(Number((await db.doc(`riderWallets/${rider}`).get()).get("availableNgwee"))).toBeGreaterThan(0);
    await balanced(id, true);
  });

  it("late, extra and out-of-order results: credited once, any excess goes back", async () => {
    const { orderId: id } = await buy(await product(15_000));
    const r1 = (await get(id)).payPlan.pending.ref;
    await db.doc(`orders/${id}/payments/${r1}`).update({ createdAtMs: Date.now() - 3 * H }); // no answer for hours
    await P.orderPlanTick();
    expect((await get(id)).payPlan.pending).toBeNull();
    await payAll(id); // paid with other payments
    const total = (await get(id)).totalNgwee;
    await ok(r1); await ok(r1); // the first one succeeds after all
    const o = await get(id);
    expect(o.payPlan.receivedMinor).toBe(total);
    const back = (await payouts(id)).filter((p) => p.leg === "duplicate_refund");
    expect(back).toHaveLength(1); expect(back[0]).toMatchObject({ amountNgwee: LIM, msisdn: W1 });
  });

  it("the buyer cancels: every wallet gets its money back, stock returns, a late payment is returned too", async () => {
    const l = await product(24_000); const { orderId: id } = await buy(l);
    await ok((await get(id)).payPlan.pending.ref);
    await api(buyer, "pay", id, { walletMsisdn: W2, amountNgwee: K(3_000) });
    await expect(api(buyer, "cancel", id)).rejects.toThrow(/in progress/);
    const r2 = (await get(id)).payPlan.pending.ref;
    await ok(r2);
    await expect(api(other, "cancel", id)).rejects.toThrow(/not found/i);
    await api(buyer, "pay", id, { walletMsisdn: W1 });
    const r3 = (await get(id)).payPlan.pending.ref;
    await db.doc(`orders/${id}`).update({ "payPlan.pending.atMs": Date.now() - 11 * 60_000 });
    const c = await Promise.allSettled([api(buyer, "cancel", id), api(seller, "cancel", id, {}, "SELLER")]);
    expect(c.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const o = await get(id);
    expect(o).toMatchObject({ state: "CANCELLED", paymentStatus: "REFUNDED" }); expect((await listing(l)).stock).toBe(3);
    const by = (await payouts(id)).map((p) => [p.msisdn, p.amountNgwee]).sort();
    expect(by).toEqual([[W1, LIM], [W2, K(3_000)]].sort());
    await balanced(id, true);
    await ok(r3);
    expect((await get(id)).state).toBe("CANCELLED");
    expect((await payouts(id)).filter((p) => p.leg === "duplicate_refund")).toHaveLength(1);
    await expect(api(buyer, "pay", id, { walletMsisdn: W1 })).rejects.toThrow(/closed/);
  });

  it("time to finish: 72 hours for goods, 7 days for cars, and the back office can change both for new orders", async () => {
    const hours = async (lst: string) => { const p = (await get((await buy(lst)).orderId)).payPlan; expect(Math.round((p.deadlineMs - Date.now()) / H)).toBe(p.hours); return p.hours; };
    expect(await hours(await product(24_000))).toBe(72); expect(await hours(await car())).toBe(168);
    const { planHours } = P, { DEFAULT_CONFIG } = await import("../src/config") as any;
    const cfg = { ...DEFAULT_CONFIG, partPayHours: 48, partPayHandoverHours: 240 };
    expect([planHours(cfg, null), planHours(cfg, "car"), planHours(cfg, "property")]).toEqual([48, 240, 240]);
    expect([planHours({ ...cfg, partPayHours: 0, partPayHandoverHours: undefined }, null), planHours({ ...cfg, partPayHandoverHours: undefined }, "property")]).toEqual([72, 168]); // never an instant deadline
  });

  it("deadline: reminder, overdue, more time from the seller, then closed with a full refund", async () => {
    const l = await product(24_000); const { orderId: id } = await buy(l);
    await ok((await get(id)).payPlan.pending.ref);
    const setDue = (ms: number) => db.doc(`orders/${id}`).update({ "payPlan.deadlineMs": ms, "payPlan.openUntilMs": ms });
    await setDue(Date.now() + 5 * H); await P.orderPlanTick(); await P.orderPlanTick();
    expect((await db.collection(`notifications/${buyer}/items`).where("type", "==", "ORDER_PAY_REMINDER").get()).size).toBe(1);
    await setDue(Date.now() - H); await P.orderPlanTick();
    expect((await get(id)).payPlan.status).toBe("OVERDUE");
    await expect(api(buyer, "extend", id, { hours: 24 })).rejects.toThrow();
    await api(seller, "extend", id, { hours: 24 }, "SELLER");
    expect((await get(id)).payPlan).toMatchObject({ status: "OPEN" });
    await setDue(Date.now() - 25 * H); await P.orderPlanTick();
    expect(await get(id)).toMatchObject({ state: "CANCELLED", cancelCode: "PART_PAYMENT_EXPIRED" });
    expect((await payouts(id)).reduce((a, p) => a + p.amountNgwee, 0)).toBe(LIM);
    expect((await listing(l)).stock).toBe(3);
  });

  it("the unpaid-order job never closes a part-paid order; one nobody paid is closed and its stock returned", async () => {
    const SC = await import("../src/scheduled");
    const l1 = await product(24_000), l2 = await product(24_000);
    const a = await buy(l1), b = await buy(l2);
    await ok((await get(a.orderId)).payPlan.pending.ref); await bad((await get(b.orderId)).payPlan.pending.ref);
    for (const x of [a, b]) await db.doc(`orders/${x.orderId}`).update({ createdAt: Timestamp.fromMillis(Date.now() - 5 * H) });
    await (SC.scheduled_cancelUnpaid as any).run({});
    expect((await get(a.orderId)).state).toBe("INITIATED"); expect((await get(b.orderId)).state).toBe("CANCELLED");
    expect((await listing(l1)).stock).toBe(2); expect((await listing(l2)).stock).toBe(3);
    expect(await payouts(b.orderId)).toHaveLength(0);
  });

  it("the last item is held for the buyer who is paying; fully paid orders refund all parts", async () => {
    const l = await product(12_000, { stock: 1 });
    const { orderId: id } = await buy(l);
    await expect(buy(l, {}, other)).rejects.toThrow(/stock/);
    await payAll(id);
    expect(await E.refund(id, "Seller can't supply")).toBeTruthy();
    expect(await E.refund(id, "again")).toBeFalsy();
    const o = await get(id);
    expect((await payouts(id)).reduce((a, p) => a + p.amountNgwee, 0)).toBe(o.totalNgwee);
    expect((await payouts(id)).every((p) => p.amountNgwee <= LIM)).toBe(true);
    expect((await listing(l)).stock).toBe(1);
    await balanced(id, true);
  });
});

describe("a car or property bought through the marketplace", () => {
  it("no delivery fee, address or rider on any route, whatever the client sends", async () => {
    const l = await car(9_500);
    const q = await call(E.order_quote, as(buyer, { items: [{ listingId: l, qty: 1 }], ...where, fulfilment: "delivery" }));
    expect(q).toMatchObject({ handover: "car", deliveryNgwee: 0 });
    expect(await call(E.order_quote, as(buyer, { items: [{ listingId: l, qty: 1 }] }))).toMatchObject({ handover: "car", deliveryNgwee: 0 }); // no address asked for
    // shared link / web checkout
    expect(await call(X.escrow_listing, { data: { listingId: l }, rawRequest: { headers: {} } })).toMatchObject({ handover: "car", inStock: true });
    // an installed app sends an address, a vehicle type and a delivery price
    const { orderId: id } = await buy(l, { partPay: undefined, vehicleType: "truck", pickupSms: true });
    const o = await get(id);
    expect(o).toMatchObject({ deliveryNgwee: 0, fulfilment: "handover", riderPayoutStatus: "NONE", dropoffGeo: null });
    expect(o.pickupSmsFeeNgwee ?? 0).toBe(0); expect(o.dropoff).not.toMatch(/Woodlands/);
    expect(await call(X.escrow_listing, { data: { listingId: l }, rawRequest: { headers: {} } })).toMatchObject({ inStock: false });
    await expect(buy(l, {}, other)).rejects.toThrow(/Another buyer is paying/);
    // car parts are ordinary goods
    const part = await product(650, { title: "Toyota brake pads", category: "Auto Parts" });
    expect((await call(E.order_quote, as(buyer, { items: [{ listingId: part, qty: 1 }], ...where }))).deliveryNgwee).toBeGreaterThan(0);
    await expect(call(E.order_create, as(buyer, { items: [{ listingId: await car(), qty: 1 }, { listingId: part, qty: 1 }], walletMsisdn: W1, partPay: true, ...where }))).rejects.toThrow(/bought on its own/);
  });

  it("property keeps its legal gate: no money until the escrow partner is confirmed", async () => {
    const St = await import("../src/realestate/store"), was = (await db.doc("reConfig/main").get()).data();
    await db.doc("reConfig/main").delete(); St.clearReCache(); // as shipped: payments off, no escrow partner
    const l = await product(50_000, { title: "3 bedroom house in Chalala", description: "House for sale", category: "Property", stockTracked: false });
    const before = requests.length;
    const q = await call(E.order_quote, as(buyer, { items: [{ listingId: l, qty: 1 }] }));
    expect(q).toMatchObject({ handover: "property", deliveryNgwee: 0, handoverProblem: expect.stringMatching(/can't be paid for/) });
    await expect(buy(l)).rejects.toThrow(/Property can't be paid for/);
    expect(requests.length).toBe(before);
    // once a country's escrow partner is confirmed and payments are approved, the same purchase works, still without delivery
    const { RE_DEFAULTS } = await import("../src/realestate/core");
    const ZM = { ...(RE_DEFAULTS.countries as any)?.ZM, enabled: true, paymentsEnabled: true, escrow: { confirmed: true, partnerName: "Test Escrow Bank", arrangementRef: "T-1" } };
    await db.doc("reConfig/main").set({ ...RE_DEFAULTS, countries: { ZM } }); St.clearReCache();
    try {
      const { orderId } = await buy(l);
      expect(await get(orderId)).toMatchObject({ deliveryNgwee: 0, fulfilment: "handover", handover: { kind: "property" }, payPlan: { payments: 5 } });
    } finally { if (was) await db.doc("reConfig/main").set(was); else await db.doc("reConfig/main").delete(); St.clearReCache(); }
  });

  it("K24,000 car: code only after full payment; wrong, locked and expired codes release nothing; the right one pays once", async () => {
    const l = await car(), start = await earnings();
    const { orderId: id } = await buy(l);
    await ok((await get(id)).payPlan.pending.ref);
    await expect(api(seller, "startHandover", id, {}, "SELLER")).rejects.toThrow(/hasn't paid in full/);
    await expect(api(seller, "release", id, { code: "123456" }, "SELLER")).rejects.toThrow(/hasn't paid in full/);
    await payAll(id);
    let o = await get(id);
    expect(o.state).toBe("ESCROW_LOCKED"); expect(o.totalNgwee).toBe(o.goodsNgwee + (o.serviceFeeNgwee ?? 0) + (o.processingFeeNgwee ?? 0));
    // an older seller app's Confirm & pack never calls a rider
    expect(await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).toMatchObject({ ok: true, state: "ESCROW_LOCKED" });
    expect(await E.releaseForPickup(id, seller)).toBeFalsy();
    const r = await api(seller, "startHandover", id, {}, "SELLER");
    const code = releaseCode(); expect(code).toMatch(/^\d{6}$/);
    expect(JSON.stringify(r)).not.toContain(code);
    // asking again while the code is valid repeats it, and its encrypted copy is scheduled for deletion
    await api(buyer, "newCode", id); expect(releaseCode()).toBe(code);
    expect((await db.collection("codeCopies").where("path", "==", `orders/${id}/releaseCode/current`).get()).docs.map((d) => d.data())).toMatchObject([{ fields: ["enc", "iv", "tag"] }]);
    // the code is nowhere the seller, an admin or a log can read it
    const stored = JSON.stringify([(await db.doc(`orders/${id}`).get()).data(), (await db.doc(`orders/${id}/releaseCode/current`).get()).data(), (await db.collection(`notifications/${seller}/items`).get()).docs.map((d) => d.data()), (await db.collection(`notifications/${buyer}/items`).get()).docs.map((d) => d.data())]);
    expect(stored).not.toContain(code);
    await expect(api(seller, "code", id, {}, "SELLER")).rejects.toThrow(/not found/i);
    expect(await api(buyer, "code", id)).toMatchObject({ code, state: "active" });
    const wrong = code === "482915" ? "482916" : "482915";
    for (let i = 0; i < 3; i++) await expect(api(seller, "release", id, { code: wrong }, "SELLER")).rejects.toThrow(/Wrong code/);
    await expect(api(seller, "release", id, { code }, "SELLER")).rejects.toThrow(/locked/);
    await expect(api(seller, "startHandover", id, {}, "SELLER")).rejects.toThrow(/locked/);
    await api(buyer, "newCode", id); const code2 = releaseCode();
    if (code2 !== code) await expect(api(seller, "release", id, { code }, "SELLER")).rejects.toThrow(/Wrong code/);
    await db.doc(`orders/${id}/releaseCode/current`).update({ expiresAtMs: Date.now() - 1 });
    await expect(api(seller, "release", id, { code: code2 }, "SELLER")).rejects.toThrow(/expired/);
    expect(await earnings()).toBe(start);
    await api(seller, "startHandover", id, {}, "SELLER"); const code3 = releaseCode();
    await expect(api(other, "release", id, { code: code3 }, "SELLER")).rejects.toThrow(/not found/i);
    await Promise.all([api(seller, "release", id, { code: code3 }, "SELLER"), api(seller, "release", id, { code: code3 }, "SELLER")]);
    o = await get(id);
    expect(o).toMatchObject({ state: "DELIVERED", sellerPayoutStatus: "CREDITED", escrowStatus: "RELEASED" });
    expect(await earnings()).toBe(start + o.sellerCreditNgwee);
    expect((await listing(l)).status).toBe("sold");
    await balanced(id, true);
  });

  it("a dispute freezes the money: split returns part and releases the rest; refund returns it all and frees the car", async () => {
    const admin = (d: Record<string, unknown>) => ({ data: d, auth: { uid: `ppA_${T}`, token: { admin: "finance", email: "finance@example.test" } }, rawRequest: { ip: "127.0.0.1" } });
    for (const outcome of ["split", "refund"] as const) {
      const l = await car(), start = await earnings();
      const { orderId: id } = await buy(l); await payAll(id);
      await api(seller, "startHandover", id, {}, "SELLER"); const code = releaseCode();
      await call(PC.delivery_reportIssue, as(buyer, { kind: "order", id, orderId: id, type: "not_as_described", issueType: "not_as_described", description: "Engine is not the one advertised", detail: "Engine", reason: "Engine is not the one advertised" }));
      const o1 = await get(id); expect(o1.state).toBe("DISPUTED");
      await expect(api(seller, "release", id, { code }, "SELLER")).rejects.toThrow(/isn't waiting/);
      await call(AD.admin_resolveDispute, admin({ disputeId: o1.disputeId, outcome, buyerShareNgwee: K(4_000), notes: "Decision after inspection", note: "Decision after inspection" }));
      const o = await get(id), back = (await payouts(id)).reduce((a, p) => a + p.amountNgwee, 0);
      if (outcome === "split") { expect(o.state).toBe("COMPLETED"); expect(back).toBe(K(4_000)); expect(await earnings()).toBe(start + o.sellerCreditNgwee); }
      else { expect(o.state).toBe("REFUNDED"); expect(back).toBe(o.totalNgwee); expect(await earnings()).toBe(start); expect((await listing(l)).escrowHold).toBeNull(); }
      await balanced(id, true);
    }
  });
});
