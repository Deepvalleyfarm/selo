/** Exact points for riders: parcel stops carry unit/road/landmark + directions; "send from" lists pinned shop, own spot, branches. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_SMS_SINK = "1";
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "k"; process.env.LIPILA_CALLBACK_URL = "https://x.test/cb"; process.env.LIPILA_WEBHOOK_SECRET = "s";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore; let P: typeof import("../src/parcels");
const run = Date.now().toString(36), uid = `pin_${run}`;
const call = (fn: any, data: unknown, role = "SELLER") => fn.run({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1" } });
beforeAll(async () => {
  db = (await import("../src/config")).db; P = await import("../src/parcels");
  (await import("../src/lipila"))._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending" }), { status: 200 })) as typeof fetch, async () => undefined);
  await db.doc(`users/${uid}`).set({ role: "SELLER", fullName: "Mwila", storeName: "Mwila Hardware", msisdn: "+260977123123", accountStatus: "ACTIVE",
    storeLocation: { area: "Kabwata Market", standNo: "14", road: "Burma Road", landmark: "Shoprite Kabwata", geo: { lat: -15.4361, lng: 28.2985 } },
    location: { address: "Burma Rd, Lusaka", latitude: -15.4361, longitude: 28.2985 } });
  await db.doc(`orgs/org_${run}`).set({ name: "Nshima Hub", kind: "restaurant", status: "active" });
  await db.doc(`orgs/org_${run}/branches/b1`).set({ name: "Cairo Road", address: "Cairo Road, Lusaka", lat: -15.4167, lng: 28.2833 });
  await db.doc(`orgMembers/org_${run}_${uid}`).set({ orgId: `org_${run}`, uid, role: "manager", status: "active" });
});
describe("pinned places and exact points", () => {
  it("send from: the pinned shop with its directions, and restaurant branches", async () => {
    const r = await call(P.parcel_myPlaces, {});
    const shop = r.places.find((p: any) => p.kind === "shop");
    expect(shop).toMatchObject({ label: "Kabwata Market, Stand 14", directions: "Kabwata Market, Stand 14 · on Burma Road · near Shoprite Kabwata" });
    expect(r.places.some((p: any) => p.kind === "branch" && p.label === "Nshima Hub · Cairo Road")).toBe(true);
  });
  it("a parcel's collection and delivery points carry the words a rider follows", async () => {
    const r = await call(P.parcel_create, { pickup: { lat: -15.4361, lng: 28.2985, label: "Kabwata Market, Stand 14", address: "Burma Rd, Lusaka", unit: "Stand 14", road: "Burma Road", landmark: "Shoprite Kabwata" },
      dropoff: { lat: -15.43, lng: 28.328, label: "Woodlands", address: "Plot 9 Alick Nkhata Rd, Lusaka", unit: "Plot 9", landmark: "Blue gate next to the clinic" },
      weightBand: "Under 1 kg", description: "Documents", receiver: { name: "Mutale", msisdn: "0955500001" }, walletMsisdn: "0977123123" });
    const p = (await db.doc(`parcels/${r.parcelId}`).get()).data()!;
    expect(p.pickup.directions).toBe("Kabwata Market, Stand 14 · on Burma Road · near Shoprite Kabwata");
    expect(p.dropoff).toMatchObject({ unit: "Plot 9", road: "Alick Nkhata Rd", directions: "Woodlands, Plot 9 · on Alick Nkhata Rd · near Blue gate next to the clinic" });
  });
});
