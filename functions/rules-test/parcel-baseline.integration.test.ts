/**
 * Logistics Enterprise Phase 1 — regression baseline for the EXISTING parcel workflow, end to end through the real
 * functions (no seeded shortcuts): book → pay (Lipila confirmation) → eligible rider offered → accept → pickup PIN →
 * in transit → delivery code to the receiver → delivered → escrow released → tracking page → timeline history.
 * Also: a failed payment keeps the parcel out of dispatch, a repeated payment callback is refunded and never
 * re-dispatches, other roles can't book, and the tracking page never shows phone numbers.
 * Keep this file passing after every Logistics change.
 */
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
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

async function bookAndPay(extra: Record<string, unknown> = {}) {
  const r = await call(P.parcel_create, sender, "SELLER", booking(extra));
  const p = (await db.doc(`parcels/${r.parcelId}`).get()).data()!;
  await P.onParcelCollection(p.lipilaRef, true, "Successful");
  return { id: r.parcelId as string, total: r.totalNgwee as number, lipilaRef: p.lipilaRef as string };
}

describe("baseline: the existing parcel workflow end to end", () => {
  let id = "";
  it("a registered seller books; the quote is saved; payment is requested, not assumed", async () => {
    const q = await call(P.parcel_quote, sender, "SELLER", { pickup: PICKUP, dropoff: DROP });
    expect(q.totalNgwee).toBeGreaterThan(0); expect(q.cityName).toBe("Lusaka");
    lipila = [];
    const r = await call(P.parcel_create, sender, "SELLER", booking());
    id = r.parcelId;
    expect(id).toMatch(/^PCL-[0-9A-Z]{7}$/);
    const p = (await db.doc(`parcels/${id}`).get()).data()!;
    expect(p).toMatchObject({ status: "PENDING_PAYMENT", paymentStatus: "PENDING", senderUid: sender, cityId: "lusaka", receiver: { name: "Mutale Phiri", msisdn: "+260955120210" } });
    expect(p.fees.totalNgwee).toBe(r.totalNgwee);
    expect(lipila.some((u) => u.includes("collect"))).toBe(true);
    expect((await db.doc(`parcels/${id}/private/pickup`).get()).get("pin")).toMatch(/^\d{4}$/);
  });
  it("Lipila confirmation → awaiting rider, money held in escrow, eligible riders offered", async () => {
    const ref = (await db.doc(`parcels/${id}`).get()).get("lipilaRef");
    await P.onParcelCollection(ref, true, "Successful");
    const p = (await db.doc(`parcels/${id}`).get()).data()!;
    expect(p).toMatchObject({ status: "AWAITING_RIDER", paymentStatus: "PAID", escrowStatus: "HELD", paidRef: ref });
    expect(p.notifiedRiders).toEqual(expect.arrayContaining([rider]));
    const held = (await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "HELD").get()).docs.reduce((a, d) => a + d.get("amountNgwee"), 0);
    expect(held).toBe(p.fees.totalNgwee);
  });
  it("a repeated payment callback changes nothing", async () => {
    const before = (await db.doc(`parcels/${id}`).get()).data()!;
    await P.onParcelCollection(before.lipilaRef, true, "Successful");
    const after = (await db.doc(`parcels/${id}`).get()).data()!;
    expect(after.status).toBe("AWAITING_RIDER"); expect(after.broadcastRound).toBe(before.broadcastRound);
  });
  it("only one rider can accept; the wrong pickup PIN is refused; the right one starts the trip", async () => {
    await call(P.rider_acceptParcel, rider, "RIDER", { parcelId: id });
    await expect(call(P.rider_acceptParcel, rider2, "RIDER", { parcelId: id })).rejects.toThrow();
    expect((await db.doc(`parcels/${id}`).get()).data()).toMatchObject({ status: "RIDER_ASSIGNED", riderUid: rider });
    const pin = (await db.doc(`parcels/${id}/private/pickup`).get()).get("pin");
    const wrong = await call(P.rider_confirmPickup, rider, "RIDER", { parcelId: id, pin: pin === "0000" ? "1111" : "0000" }).catch((e) => e);
    expect((await db.doc(`parcels/${id}`).get()).get("status")).toBe("RIDER_ASSIGNED");
    expect(String(wrong?.message ?? JSON.stringify(wrong))).toMatch(/PIN|left|wrong|Incorrect/i);
    await call(P.rider_confirmPickup, rider, "RIDER", { parcelId: id, pin });
    expect((await db.doc(`parcels/${id}`).get()).get("status")).toBe("IN_TRANSIT");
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
    const p = (await db.doc(`parcels/${id}`).get()).data()!;
    expect(p).toMatchObject({ status: "DELIVERED", escrowStatus: "RELEASED" });
    const l = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs;
    const sum = (t: string) => l.filter((d) => d.get("type") === t).reduce((a, d) => a + d.get("amountNgwee"), 0);
    expect(sum("RELEASED")).toBeLessThanOrEqual(sum("HELD"));
    expect(await dc.verifyDeliveryCodeCore({ kind: "parcel", id, riderUid: rider, code }, deps).catch((e) => e)).toBeTruthy();
    const l2 = (await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "RELEASED").get()).size;
    expect(l2).toBe(l.filter((d) => d.get("type") === "RELEASED").length); // no second release
  });
  it("the sender can track by link; the page shows status but no phone numbers; the history is complete", async () => {
    const p = (await db.doc(`parcels/${id}`).get()).data()!;
    let body = "", status = 200;
    const res: any = { set: () => res, status: (s: number) => { status = s; return res; }, send: (b: string) => { body = b; return res; } };
    await (P.parcel_track as any)({ path: `/t/${p.trackingToken}`, method: "GET", headers: {}, header: () => undefined }, res);
    expect(status).toBe(200); expect(body).toContain(id); expect(body).not.toMatch(/\+?260\d{9}|0955120210|0971300001/);
    const events = (await db.collection(`parcels/${id}/timeline`).get()).docs.map((d) => d.get("event"));
    expect(events).toEqual(expect.arrayContaining(["CREATED", "PAYMENT_CONFIRMED", "RIDER_ACCEPTED", "PICKED_UP"]));
  });
});

describe("baseline: refusals and failures", () => {
  // Changed on purpose in Logistics Phase 2 (approved): every registered user may send, up to 30 kg by vehicle —
  // see logistics-phase2.integration.test.ts. Unknown weights and other cities are still refused.
  it("unknown weights and addresses outside the city are refused", async () => {
    await expect(call(P.parcel_create, sender, "SELLER", booking({ weightBand: "10 kg" }))).rejects.toThrow(/kg/);
    await expect(call(P.parcel_create, sender, "SELLER", booking({ dropoff: { lat: -12.97, lng: 28.64, label: "Ndola" } }))).rejects.toThrow(/same-city|outside/);
  });
  it("a failed payment keeps the parcel out of dispatch", async () => {
    const r = await call(P.parcel_create, sender, "SELLER", booking());
    const ref = (await db.doc(`parcels/${r.parcelId}`).get()).get("lipilaRef");
    await P.onParcelCollection(ref, false, "Failed", "Insufficient balance");
    expect((await db.doc(`parcels/${r.parcelId}`).get()).data()).toMatchObject({ status: "PENDING_PAYMENT", paymentStatus: "FAILED", notifiedRiders: [] });
  });
  it("a late duplicate payment on a paid parcel is refunded, not double-dispatched", async () => {
    const { id } = await bookAndPay();
    lipila = [];
    await P.onParcelCollection(`SELO-COL-${id}-R1`, true, "Successful");
    expect(lipila.some((u) => u.includes("disburse"))).toBe(true);
    expect((await db.doc(`parcels/${id}`).get()).get("status")).toBe("AWAITING_RIDER");
  });
});
