/**
 * Regression baseline for the app parcel workflow, end to end through the real functions (no seeded shortcuts).
 * Pay at pickup (like rides): book (nothing charged) → eligible riders offered → accept → pickup PIN → the sender's
 * payment prompt → Lipila confirmation (escrow held) → in transit → delivery code to the receiver → delivered →
 * escrow released → tracking page → timeline history.
 * Also: no rider / sender cancels / payment not approved in time → released with nothing charged and nothing refunded;
 * a failed payment can be retried; a late or duplicate payment is refunded and never re-dispatches; the tracking page
 * never shows phone numbers.
 * Keep this file passing after every Logistics change.
 */
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { reachOff } from "./reachOff";
import { Timestamp } from "firebase-admin/firestore";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let P: typeof import("../src/parcels");
let dc: typeof import("../src/deliveryConfirmation");
let domain: typeof import("../src/domain-defaults");
let sink: { to: string; text: string }[];
let lipila: string[] = [];
const run = Date.now().toString(36);
const sender = `pS_${run}`, rider = `pR_${run}`, rider2 = `pR2_${run}`;
const call = <T = any>(fn: any, uid: string, role: string, data: unknown): Promise<T> => fn.run({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1" } });
const PICKUP = { lat: -15.4167, lng: 28.2833, label: "Cairo Road", address: "Cairo Road, Lusaka" };
const DROP = { lat: -15.4300, lng: 28.3280, label: "Woodlands", address: "Woodlands, Lusaka" };
const booking = (extra: Record<string, unknown> = {}) => ({ pickup: PICKUP, dropoff: DROP, weightBand: "1–2 kg", description: "Signed contract documents",
  receiver: { name: "Mutale Phiri", msisdn: "0955120210" }, walletMsisdn: "0971300001", ...extra });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  await reachOff(db);
  P = await import("../src/parcels"); dc = await import("../src/deliveryConfirmation"); domain = await import("../src/domain-defaults");
  sink = (await import("../src/sms")).smsTestSink!;
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any) => { lipila.push(String(url)); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  await db.doc(`users/${sender}`).set({ role: "SELLER", fullName: "Chileshe Sender", msisdn: "+260971300001", accountStatus: "ACTIVE" });
  for (const r of [rider, rider2]) {
    await db.doc(`users/${r}`).set({ role: "RIDER", fullName: `Rider ${r}`, msisdn: "+260971300009", accountStatus: "ACTIVE", vehicleDetails: { plate: "ABC 123" } });
    await db.doc(`riderPresence/${r}`).set({ isOnline: true, activeCount: 0, geo: PICKUP });
    await db.doc(`riderAreas/${r}`).set({ cityId: "lusaka", wholeCity: true, neighbourhoods: [] });
    await db.doc(`riderWallets/${r}`).set({ availableNgwee: 0, pendingNgwee: 0, socialFundNgwee: 0, activeCount: 0, completedDeliveries: 20, tier: "Starter" });
  }
});

/** Book, a rider accepts and checks the pickup PIN, the sender's payment is confirmed: the parcel is on its way. */
async function bookAndPay(extra: Record<string, unknown> = {}, by = rider) {
  const r = await call(P.parcel_create, sender, "SELLER", booking(extra));
  await call(P.rider_acceptParcel, by, "RIDER", { parcelId: r.parcelId });
  const pin = (await db.doc(`parcels/${r.parcelId}/private/pickup`).get()).get("pin");
  await call(P.rider_confirmPickup, by, "RIDER", { parcelId: r.parcelId, pin });
  const p = (await db.doc(`parcels/${r.parcelId}`).get()).data()!;
  await P.onParcelCollection(p.lipilaRef, true, "Successful");
  await db.doc(`riderPresence/${by}`).set({ activeCount: 0 }, { merge: true });
  return { id: r.parcelId as string, total: r.totalNgwee as number, lipilaRef: p.lipilaRef as string };
}
const parcel = async (id: string) => (await db.doc(`parcels/${id}`).get()).data()!;
const ledger = async (id: string) => (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.data());

describe("baseline: pay at pickup, end to end", () => {
  let id = "";
  it("a registered seller books; nothing is charged; eligible riders are offered the job straight away", async () => {
    const q = await call(P.parcel_quote, sender, "SELLER", { pickup: PICKUP, dropoff: DROP });
    expect(q.totalNgwee).toBeGreaterThan(0); expect(q.cityName).toBe("Lusaka");
    lipila = [];
    const r = await call(P.parcel_create, sender, "SELLER", booking());
    id = r.parcelId;
    expect(id).toMatch(/^PCL-[0-9A-Z]{7}$/);
    expect(r).toMatchObject({ payAt: "PICKUP", paid: false });
    const p = await parcel(id);
    expect(p).toMatchObject({ status: "AWAITING_RIDER", paymentStatus: "NOT_DUE", payAt: "PICKUP", senderUid: sender, cityId: "lusaka", receiver: { name: "Mutale Phiri", msisdn: "+260955120210" } });
    expect(p.fees.totalNgwee).toBe(r.totalNgwee);
    expect(p.notifiedRiders).toEqual(expect.arrayContaining([rider]));
    expect(lipila.some((u) => u.includes("collect"))).toBe(false); // no payment prompt at booking
    expect(await ledger(id)).toEqual([]);
    expect((await db.doc(`parcels/${id}/private/pickup`).get()).get("pin")).toMatch(/^\d{4}$/);
  });
  it("only one rider can accept; the wrong PIN is refused; the right PIN sends the sender the payment prompt", async () => {
    await call(P.rider_acceptParcel, rider, "RIDER", { parcelId: id });
    await expect(call(P.rider_acceptParcel, rider2, "RIDER", { parcelId: id })).rejects.toThrow();
    expect(await parcel(id)).toMatchObject({ status: "RIDER_ASSIGNED", riderUid: rider });
    const pin = (await db.doc(`parcels/${id}/private/pickup`).get()).get("pin");
    const wrong = await call(P.rider_confirmPickup, rider, "RIDER", { parcelId: id, pin: pin === "0000" ? "1111" : "0000" }).catch((e) => e);
    expect((await parcel(id)).status).toBe("RIDER_ASSIGNED");
    expect(String(wrong?.message ?? JSON.stringify(wrong))).toMatch(/PIN|left|wrong|Incorrect/i);
    lipila = [];
    const ok = await call(P.rider_confirmPickup, rider, "RIDER", { parcelId: id, pin });
    expect(ok).toMatchObject({ ok: true, status: "AWAITING_PAYMENT" });
    const p = await parcel(id);
    expect(p).toMatchObject({ status: "AWAITING_PAYMENT", paymentStatus: "PENDING", walletMsisdn: "+260971300001" });
    expect(p.payDueByMs).toBeGreaterThan(Date.now());
    expect(lipila.filter((u) => u.includes("collect")).length).toBe(1);
    expect(await ledger(id)).toEqual([]); // nothing held until the money arrives
    // the delivery can't start before the payment
    await db.doc(`riderLocations/${rider}`).set({ ...DROP, at: Timestamp.now() });
    const deps = { ...dc.liveDeps, cfg: async () => ({ ...domain.DEFAULT_CONFIG }), pushCode: async () => false, waitForAck: async () => false };
    expect(await dc.requestDeliveryCodeCore({ kind: "parcel", id, riderUid: rider }, deps).catch((e) => e)).toBeInstanceOf(Error);
  });
  it("the payment starts the delivery: money held in escrow, in transit; a repeated callback changes nothing", async () => {
    const ref = (await parcel(id)).lipilaRef;
    await P.onParcelCollection(ref, true, "Successful");
    const p = await parcel(id);
    expect(p).toMatchObject({ status: "IN_TRANSIT", paymentStatus: "PAID", escrowStatus: "HELD", paidRef: ref });
    const held = (await ledger(id)).filter((l) => l.type === "HELD").reduce((a, l) => a + l.amountNgwee, 0);
    expect(held).toBe(p.fees.totalNgwee);
    lipila = [];
    await P.onParcelCollection(ref, true, "Successful");
    expect((await parcel(id)).status).toBe("IN_TRANSIT");
    expect(lipila.some((u) => u.includes("disburse"))).toBe(false);
  });
  it("the receiver gets the delivery code; the rider never sees it; verification delivers and releases escrow once", async () => {
    await db.doc(`riderLocations/${rider}`).set({ ...DROP, at: Timestamp.now() });
    sink.length = 0;
    const deps = { ...dc.liveDeps, cfg: async () => ({ ...domain.DEFAULT_CONFIG }), pushCode: async () => false, waitForAck: async () => false };
    const r = await dc.requestDeliveryCodeCore({ kind: "parcel", id, riderUid: rider }, deps);
    expect(r.state).toBe("sent");
    const code = /\b(\d{5})\b/.exec(sink.filter((s) => /delivery code is/.test(s.text)).at(-1)?.text ?? "")?.[1] ?? "";
    expect(sink.at(-1)!.to).toBe("+260955120210"); expect(JSON.stringify(r)).not.toContain(code);
    expect(await dc.verifyDeliveryCodeCore({ kind: "parcel", id, riderUid: rider, code }, deps)).toMatchObject({ result: "verified" });
    const p = await parcel(id);
    expect(p).toMatchObject({ status: "DELIVERED", escrowStatus: "RELEASED" });
    const l = await ledger(id);
    const sum = (t: string) => l.filter((d) => d.type === t).reduce((a, d) => a + d.amountNgwee, 0);
    expect(sum("RELEASED")).toBeLessThanOrEqual(sum("HELD"));
    expect(await dc.verifyDeliveryCodeCore({ kind: "parcel", id, riderUid: rider, code }, deps).catch((e) => e)).toBeTruthy();
    expect((await ledger(id)).filter((d) => d.type === "RELEASED").length).toBe(l.filter((d) => d.type === "RELEASED").length); // no second release
  });
  it("the sender can track by link; the page shows status but no phone numbers; the history is complete", async () => {
    const p = await parcel(id);
    let body = "", status = 200;
    const res: any = { set: () => res, status: (s: number) => { status = s; return res; }, send: (b: string) => { body = b; return res; } };
    await (P.parcel_track as any)({ path: `/t/${p.trackingToken}`, method: "GET", headers: {}, header: () => undefined }, res);
    expect(status).toBe(200); expect(body).toContain(id); expect(body).not.toMatch(/\+?260\d{9}|0955120210|0971300001/);
    const events = (await db.collection(`parcels/${id}/timeline`).get()).docs.map((d) => d.get("event"));
    expect(events).toEqual(expect.arrayContaining(["CREATED", "RIDER_ACCEPTED", "PICKUP_PIN_OK", "PAYMENT_CONFIRMED"]));
  });
});

describe("baseline: nothing charged means nothing to refund", () => {
  it("unknown weights and addresses outside the city are refused", async () => {
    await expect(call(P.parcel_create, sender, "SELLER", booking({ weightBand: "10 kg" }))).rejects.toThrow(/kg/);
    await expect(call(P.parcel_create, sender, "SELLER", booking({ dropoff: { lat: -12.97, lng: 28.64, label: "Ndola" } }))).rejects.toThrow(/same-city|outside/);
  });
  it("no rider within the search time: the booking is released, nothing charged or refunded, the sender is told", async () => {
    const r = await call(P.parcel_create, sender, "SELLER", booking());
    await db.doc(`parcels/${r.parcelId}`).update({ createdAt: Timestamp.fromMillis(Date.now() - 61 * 60_000) });
    lipila = [];
    await P.parcelDispatchTick(Date.now(), [r.parcelId]);
    expect(await parcel(r.parcelId)).toMatchObject({ status: "CANCELLED", cancelReason: "No rider was available" });
    expect(lipila.some((u) => u.includes("disburse") || u.includes("collect"))).toBe(false);
    expect(await ledger(r.parcelId)).toEqual([]);
    const n = (await db.collection(`notifications/${sender}/items`).where("type", "==", "PARCEL_RELEASED").get()).docs.map((d) => d.get("body"));
    expect(n.some((b) => /You weren't charged/.test(b))).toBe(true);
  });
  it("the sender cancels before collection: no charge, no refund", async () => {
    const r = await call(P.parcel_create, sender, "SELLER", booking());
    lipila = [];
    expect(await call(P.parcel_cancel, sender, "SELLER", { parcelId: r.parcelId })).toMatchObject({ refundedNgwee: 0 });
    expect((await parcel(r.parcelId)).status).toBe("CANCELLED");
    expect(lipila.length).toBe(0);
  });
  it("the sender cancels after a rider accepted but before collection: no charge, rider freed", async () => {
    const r = await call(P.parcel_create, sender, "SELLER", booking());
    await call(P.rider_acceptParcel, rider2, "RIDER", { parcelId: r.parcelId });
    lipila = [];
    expect(await call(P.parcel_cancel, sender, "SELLER", { parcelId: r.parcelId })).toMatchObject({ refundedNgwee: 0 });
    expect((await parcel(r.parcelId)).status).toBe("CANCELLED");
    expect(lipila.length).toBe(0);
  });
  it("a failed payment at pickup can be retried; the parcel waits with the rider, out of dispatch", async () => {
    const r = await call(P.parcel_create, sender, "SELLER", booking());
    await call(P.rider_acceptParcel, rider2, "RIDER", { parcelId: r.parcelId });
    await call(P.rider_confirmPickup, rider2, "RIDER", { parcelId: r.parcelId, pin: (await db.doc(`parcels/${r.parcelId}/private/pickup`).get()).get("pin") });
    await P.onParcelCollection((await parcel(r.parcelId)).lipilaRef, false, "Failed", "Insufficient balance");
    expect(await parcel(r.parcelId)).toMatchObject({ status: "AWAITING_PAYMENT", paymentStatus: "FAILED" });
    lipila = [];
    await call(P.parcel_retryPayment, sender, "SELLER", { parcelId: r.parcelId, walletMsisdn: "0961300002" });
    const p = await parcel(r.parcelId);
    expect(p).toMatchObject({ status: "AWAITING_PAYMENT", paymentStatus: "PENDING", walletMsisdn: "+260961300002" });
    expect(lipila.filter((u) => u.includes("collect")).length).toBe(1);
    await P.onParcelCollection(p.lipilaRef, true, "Successful");
    expect((await parcel(r.parcelId)).status).toBe("IN_TRANSIT");
    await db.doc(`riderPresence/${rider2}`).set({ activeCount: 0 }, { merge: true });
  });
  it("payment not approved in time: released, the rider is free again, a late payment is refunded", async () => {
    const r = await call(P.parcel_create, sender, "SELLER", booking());
    await call(P.rider_acceptParcel, rider2, "RIDER", { parcelId: r.parcelId });
    const w0 = (await db.doc(`riderWallets/${rider2}`).get()).data()!;
    await call(P.rider_confirmPickup, rider2, "RIDER", { parcelId: r.parcelId, pin: (await db.doc(`parcels/${r.parcelId}/private/pickup`).get()).get("pin") });
    const ref = (await parcel(r.parcelId)).lipilaRef;
    await P.parcelDispatchTick(Date.now(), [r.parcelId]); // still inside the window
    expect((await parcel(r.parcelId)).status).toBe("AWAITING_PAYMENT");
    await db.doc(`parcels/${r.parcelId}`).update({ payDueByMs: Date.now() - 5 * 60_000 });
    lipila = [];
    await P.parcelDispatchTick(Date.now(), [r.parcelId]);
    expect(await parcel(r.parcelId)).toMatchObject({ status: "CANCELLED", cancelReason: "The payment wasn't approved in time" });
    expect(lipila.length).toBe(0);
    const w1 = (await db.doc(`riderWallets/${rider2}`).get()).data()!;
    expect(w1.activeCount).toBe(w0.activeCount - 1);
    expect(w1.pendingNgwee).toBe(w0.pendingNgwee - (await parcel(r.parcelId)).fees.riderEarningsNgwee);
    // the sender approves after the booking was released: the money goes straight back
    await P.onParcelCollection(ref, true, "Successful");
    expect(lipila.some((u) => u.includes("disburse"))).toBe(true);
    expect((await parcel(r.parcelId)).status).toBe("CANCELLED");
  });
  it("a late duplicate payment on a paid parcel is refunded, not double-dispatched", async () => {
    const { id } = await bookAndPay();
    lipila = [];
    await P.onParcelCollection(`SELO-COL-${id}-R1`, true, "Successful");
    expect(lipila.some((u) => u.includes("disburse"))).toBe(true);
    expect((await parcel(id)).status).toBe("IN_TRANSIT");
  });
});
