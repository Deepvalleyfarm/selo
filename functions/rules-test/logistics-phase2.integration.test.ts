/**
 * Logistics Enterprise Phase 2 — universal parcel access on the existing parcel engine:
 * every registered role can send; parcels up to 30 kg go only to riders whose vehicle can carry them; ≤ 5 kg prices
 * are unchanged; nobody delivers their own parcel; tracking by number + phone ending without an account; history for
 * senders and receivers (money only for the sender).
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
let P: typeof import("../src/parcels");
let R: typeof import("../src/parcel-rules");
const run = Date.now().toString(36);
const call = <T = any>(fn: any, uid: string, role: string, data: unknown): Promise<T> => fn.run({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1" } });
const PICKUP = { lat: -15.4167, lng: 28.2833, label: "Cairo Road" }, DROP = { lat: -15.43, lng: 28.328, label: "Woodlands" };
const u = { rider: `p2Rider_${run}`, bike: `p2Bike_${run}`, car: `p2Car_${run}`, moto: `p2Moto_${run}`, van: `p2Van_${run}`, receiver: `p2Recv_${run}` };
const book = (weightBand = "1–2 kg", wallet = "0971400001") => ({ pickup: PICKUP, dropoff: DROP, weightBand, description: "Office printer", receiver: { name: "Bupe", msisdn: "0955400002" }, walletMsisdn: wallet });

beforeAll(async () => {
  db = (await import("../src/config")).db; P = await import("../src/parcels"); R = await import("../src/parcel-rules");
  await reachOff(db);
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 })) as typeof fetch, async () => undefined);
  await db.doc(`users/${u.receiver}`).set({ role: "BUYER", fullName: "Bupe Receiver", msisdn: "+260955400002", accountStatus: "ACTIVE" });
  for (const [id, vehicle] of [[u.rider, "Motorbike"], [u.bike, "Bicycle"], [u.car, "Car"], [u.moto, "Motorbike"], [u.van, "Van"]] as const) {
    await db.doc(`users/${id}`).set({ role: "RIDER", fullName: id, msisdn: "+260971400009", accountStatus: "ACTIVE", vehicle, vehicleDetails: { plate: "X" } });
    await db.doc(`riderPresence/${id}`).set({ isOnline: true, activeCount: 0 });
    await db.doc(`riderAreas/${id}`).set({ cityId: "lusaka", wholeCity: true, neighbourhoods: [] });
    await db.doc(`riderWallets/${id}`).set({ availableNgwee: 0, pendingNgwee: 0, activeCount: 0, completedDeliveries: 5, tier: "Starter" });
  }
});
/** Booked: pay at pickup, so the job goes to riders straight away (nothing charged yet). */
async function paid(uid: string, role: string, band = "1–2 kg") {
  const r = await call(P.parcel_create, uid, role, book(band));
  const ref = (await db.doc(`parcels/${r.parcelId}`).get()).get("lipilaRef");
  if (ref) await P.onParcelCollection(ref, true, "Successful");
  return { id: r.parcelId as string, total: r.totalNgwee as number };
}

describe("every registered user can send; vehicles decide who carries heavy parcels", () => {
  it("a rider can send a parcel, is never offered it and can't accept it", async () => {
    const { id } = await paid(u.rider, "RIDER");
    const p = (await db.doc(`parcels/${id}`).get()).data()!;
    expect(p.status).toBe("AWAITING_RIDER"); expect(p.notifiedRiders).not.toContain(u.rider);
    await expect(call(P.rider_acceptParcel, u.rider, "RIDER", { parcelId: id })).rejects.toThrow(/own parcel/);
  });
  it("≤ 5 kg price is exactly today's; heavier adds the per-kg surcharge", async () => {
    const light = await call(P.parcel_quote, u.receiver, "BUYER", { pickup: PICKUP, dropoff: DROP, weightBand: "4–5 kg" });
    const none = await call(P.parcel_quote, u.receiver, "BUYER", { pickup: PICKUP, dropoff: DROP });
    expect(light.totalNgwee).toBe(none.totalNgwee);
    const heavy = await call(P.parcel_quote, u.receiver, "BUYER", { pickup: PICKUP, dropoff: DROP, weightBand: "10–15 kg" });
    expect(heavy.deliveryFeeNgwee - light.deliveryFeeNgwee).toBe(10 * 300);
    expect(R.quoteParcel(5, 10, 0, R.PARCEL_DEFAULTS, "Under 1 kg").totalNgwee).toBe(R.quoteParcel(5, 10, 0, R.PARCEL_DEFAULTS).totalNgwee);
  });
  it("a 20–30 kg parcel is offered only to vans; bicycles, cars and motorbikes can't accept it (parcels: motorbike, van or truck)", async () => {
    const { id } = await paid(u.receiver, "BUYER", "20–30 kg");
    const p = (await db.doc(`parcels/${id}`).get()).data()!;
    expect(p.notifiedRiders).toContain(u.van);
    for (const r of [u.bike, u.moto, u.car]) expect(p.notifiedRiders).not.toContain(r);
    await expect(call(P.rider_acceptParcel, u.bike, "RIDER", { parcelId: id })).rejects.toThrow(/can't carry|motorbike, van or truck/);
    await expect(call(P.rider_acceptParcel, u.car, "RIDER", { parcelId: id })).rejects.toThrow(/motorbike, van or truck/);
    await call(P.rider_acceptParcel, u.van, "RIDER", { parcelId: id });
    expect((await db.doc(`parcels/${id}`).get()).get("riderUid")).toBe(u.van);
  });
  it("a light parcel is never offered to a bicycle or a car", async () => {
    const { id } = await paid(u.receiver, "BUYER", "1–2 kg");
    const p = (await db.doc(`parcels/${id}`).get()).data()!;
    expect(p.notifiedRiders).toContain(u.moto);
    for (const r of [u.bike, u.car]) expect(p.notifiedRiders).not.toContain(r);
    await expect(call(P.rider_acceptParcel, u.bike, "RIDER", { parcelId: id })).rejects.toThrow(/can't take it/);
  });
  it("a motorbike may take 10–15 kg; a weight that is not a listed band is refused", async () => {
    const { id } = await paid(u.receiver, "BUYER", "10–15 kg");
    expect((await db.doc(`parcels/${id}`).get()).get("notifiedRiders")).toEqual(expect.arrayContaining([u.moto]));
    await expect(call(P.parcel_create, u.receiver, "BUYER", book("40 kg"))).rejects.toThrow(/small parcels up to 30 kg, or cargo/);
  });
});

describe("tracking and history", () => {
  const page = async (query: Record<string, string>, ip = "9.9.9.9") => {
    let body = "", status = 200;
    const res: any = { set: () => res, status: (s: number) => { status = s; return res; }, send: (b: string) => { body = b; return res; } };
    await (P.parcel_track as any)({ path: "/t/", query, ip, method: "GET", headers: {} }, res);
    return { status, body };
  };
  it("tracking number + phone ending shows status and history, never phones or names; wrong ending reveals nothing", async () => {
    const { id } = await paid(u.receiver, "BUYER");
    expect((await page({})).body).toContain("Tracking number");
    const bad = await page({ n: id, p: "0000" });
    expect(bad.status).toBe(404); expect(bad.body).not.toContain("Woodlands");
    const ok = await page({ n: id.toLowerCase(), p: "0002" }); // receiver's phone ends in 0002
    expect(ok.status).toBe(200); expect(ok.body).toContain("Booked");
    expect(ok.body).not.toMatch(/Bupe|\\+?260\\d{9}/);
  });
  it("lookups are limited per address", async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await page({ n: "PCL-AAAAAAA", p: "1234" }, `7.7.7.${run.length}`)).status;
    expect(last).toBe(429);
  });
  it("history: the sender sees price and receipt; the receiver sees the parcel without the price", async () => {
    const { id } = await paid(u.rider, "RIDER");
    const sent = (await call(P.parcel_history, u.rider, "RIDER", {})).parcels.find((x: any) => x.parcelId === id);
    expect(sent).toMatchObject({ direction: "sent", paymentStatus: "NOT_DUE" }); // pay at pickup expect(sent.totalNgwee).toBeGreaterThan(0);
    const got = (await call(P.parcel_history, u.receiver, "BUYER", {})).parcels.find((x: any) => x.parcelId === id);
    expect(got).toMatchObject({ direction: "received" }); expect(got.totalNgwee).toBeUndefined();
  });
});
