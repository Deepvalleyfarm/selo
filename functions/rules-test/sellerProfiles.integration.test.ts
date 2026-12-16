/** One account, several seller profiles: list, add (car / real estate, individual or corporate), switch. Real callables. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let P: typeof import("../src/sellerProfiles");
let A: typeof import("../src/auto/market");
let R: typeof import("../src/realestate/seller");
const T = Date.now().toString(36);
const me = `spS_${T}`, buyer = `spB_${T}`;
const call = <X = any>(fn: any, uid: string, role: string, data: unknown): Promise<X> => fn.run({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.1.1.1" } });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  P = await import("../src/sellerProfiles"); A = await import("../src/auto/market"); R = await import("../src/realestate/seller");
  await db.doc(`users/${me}`).set({ role: "SELLER", fullName: "Bupe Mwanza", storeName: "Bupe General Store", countryCode: "ZM", accountStatus: "ACTIVE" });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Buyer", countryCode: "ZM" });
  await db.doc(`listings/spL_${T}`).set({ sellerUid: me, status: "live", title: "Rice" });
});

describe("seller profiles", () => {
  it("starts with the shop only and offers car and real estate profiles, individual or corporate", async () => {
    const r = await call(P.seller_profiles, me, "SELLER", {});
    expect(r.active).toBe("GENERAL");
    expect(r.profiles).toHaveLength(1);
    expect(r.profiles[0]).toMatchObject({ id: "GENERAL", name: "Bupe General Store", listings: 1 });
    expect(r.canAdd.map((x: any) => x.id)).toEqual(["CAR", "PROPERTY"]);
    expect(r.canAdd[0].options.map((o: any) => o.entity)).toEqual(["INDIVIDUAL", "CORPORATE"]);
    await expect(call(P.seller_profiles, buyer, "BUYER", {})).rejects.toThrow();
    await expect(call(P.seller_profileSwitch, me, "SELLER", { profile: "CAR" })).rejects.toThrow(/Add a car/);
  });

  it("adding a dealership and a real estate profile keeps the shop; each is listed separately", async () => {
    await call(A.auto_dealerSave, me, "SELLER", { kind: "DEALERSHIP", businessName: "Bupe Motors", repName: "Bupe Mwanza", phone: "+260971000001" });
    await call(R.re_sellerSave, me, "SELLER", { kinds: ["AGENCY"], businessName: "Bupe Realty" });
    const r = await call(P.seller_profiles, me, "SELLER", {});
    expect(r.profiles.map((p: any) => p.id)).toEqual(["GENERAL", "CAR", "PROPERTY"]);
    expect(r.profiles[1]).toMatchObject({ entity: "CORPORATE", name: "Bupe Motors", route: "dealerHome" });
    expect(r.profiles[2]).toMatchObject({ entity: "CORPORATE", route: "propertySeller/home" });
    expect(r.canAdd).toEqual([]);
    expect((await db.doc(`users/${me}`).get()).get("storeName")).toBe("Bupe General Store"); // shop untouched
  });

  it("switches between profiles and remembers the choice; unknown profiles are refused", async () => {
    expect((await call(P.seller_profileSwitch, me, "SELLER", { profile: "CAR" })).active).toBe("CAR");
    expect((await call(P.seller_profiles, me, "SELLER", {})).active).toBe("CAR");
    expect((await call(P.seller_profileSwitch, me, "SELLER", { profile: "PROPERTY" })).profile.postRoute).toBe("propertyEdit/new");
    expect((await call(P.seller_profileSwitch, me, "SELLER", { profile: "GENERAL" })).active).toBe("GENERAL");
    await expect(call(P.seller_profileSwitch, me, "SELLER", { profile: "BOATS" })).rejects.toThrow(/Choose/);
  });
});
