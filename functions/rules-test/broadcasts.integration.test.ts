/** Back office broadcasts: every matching user gets an inbox item; their phones get a push with sound; counts recorded. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it, vi } from "vitest";
const sent: any[] = [];
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({
  sendEachForMulticast: async (m: any) => { sent.push(m); return { successCount: m.tokens.filter((t: string) => !t.startsWith("dead")).length, failureCount: m.tokens.filter((t: string) => t.startsWith("dead")).length,
    responses: m.tokens.map((t: string) => t.startsWith("dead") ? { success: false, error: { code: "messaging/registration-token-not-registered" } } : { success: true }) }; },
  send: async () => "id" }) }));
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore; let B: typeof import("../src/broadcasts");
const T = Date.now().toString(36);
const users = { buyer: `bc-b-${T}`, seller: `bc-s-${T}`, rider: `bc-r-${T}`, ndola: `bc-n-${T}` };

beforeAll(async () => {
  db = (await import("../src/config")).db; B = await import("../src/broadcasts");
  await db.doc(`users/${users.buyer}`).set({ role: "BUYER", district: "Lusaka" });
  await db.doc(`users/${users.seller}`).set({ role: "SELLER", district: "lusaka" });
  await db.doc(`users/${users.rider}`).set({ role: "RIDER", city: "Lusaka" });
  await db.doc(`users/${users.ndola}`).set({ role: "BUYER", district: "Ndola" });
  await db.doc(`users/${users.buyer}/private/devices`).set({ fcmTokens: [`tok-b-${T}`, `dead-b-${T}`] });
  await db.doc(`users/${users.seller}/private/devices`).set({ fcmTokens: [`tok-shared-${T}`] });
  await db.doc(`users/${users.rider}/private/devices`).set({ fcmTokens: [`tok-shared-${T}`, `tok-r-${T}`] }); // shared phone
});

async function send(audience: Record<string, unknown>) {
  const ref = db.collection("broadcasts").doc();
  await ref.set({ title: "Growth Network", body: "Invite someone and earn.", audience: B.cleanAudience(audience), status: "QUEUED", createdAt: Timestamp.now() });
  sent.length = 0;
  const r = await B.runBroadcast(ref.id);
  return { id: ref.id, r };
}

describe("broadcasts", () => {
  it("city + role audience: inbox items for matching users only; push with sound, one per phone; dead tokens removed", async () => {
    const { id, r } = await send({ city: "Lusaka" });
    const mine = [users.buyer, users.seller, users.rider];
    for (const u of mine) expect((await db.doc(`notifications/${u}/items/bc_${id}`).get()).data()).toMatchObject({ type: "BROADCAST", title: "Growth Network", readAt: null });
    expect((await db.doc(`notifications/${users.ndola}/items/bc_${id}`).get()).exists).toBe(false);
    const tokens = sent.flatMap((m) => m.tokens);
    expect(tokens.filter((t: string) => t === `tok-shared-${T}`)).toHaveLength(1);
    expect(sent[0].android.notification).toMatchObject({ channelId: "orders", sound: "default", defaultSound: true });
    expect(sent[0].notification).toEqual({ title: "Growth Network", body: "Invite someone and earn." });
    expect(r).toMatchObject({ status: "SENT", failed: 1, staleDevicesRemoved: 1 });
    expect(r!.users).toBeGreaterThanOrEqual(3);
    expect((await db.doc(`users/${users.buyer}/private/devices`).get()).get("fcmTokens")).toEqual([`tok-b-${T}`]);
    expect((await db.doc(`broadcasts/${id}`).get()).get("status")).toBe("SENT");
    // Re-running the same broadcast sends nothing again.
    sent.length = 0;
    expect(await B.runBroadcast(id)).toBeNull(); expect(sent).toHaveLength(0);
  });
  it("role filter and single user", async () => {
    const { id } = await send({ role: "rider", city: "Lusaka" });
    expect((await db.doc(`notifications/${users.rider}/items/bc_${id}`).get()).exists).toBe(true);
    expect((await db.doc(`notifications/${users.buyer}/items/bc_${id}`).get()).exists).toBe(false);
    const one = await send({ uid: users.ndola, role: "RIDER" });
    expect(one.r).toMatchObject({ users: 1, devices: 0 });
    expect((await db.doc(`notifications/${users.ndola}/items/bc_${one.id}`).get()).exists).toBe(true);
  });
  it("cleans the audience", () => {
    expect(B.cleanAudience({ role: "everyone" })).toEqual({});
    expect(B.cleanAudience({ role: "seller", city: " Lusaka " })).toEqual({ role: "SELLER", city: "Lusaka" });
    expect(B.audienceLabel({})).toBe("everyone");
  });
});
