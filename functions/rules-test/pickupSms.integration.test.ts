/**
 * Pickup SMS + coupons against the Firestore emulator: single send per pickup, failure recording, admin-only coupon
 * issue, 30-day expiry and single redemption, SMS-fee waiver, status reporting and the single 10-day reminder.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let m: typeof import("../src/pickupSms");
const run = Date.now().toString(36);
const DAY = 86_400_000;
type Sent = { template: string; to: string; args: unknown[] };
function deps(ok = true, at = Date.now()) {
  const sent: Sent[] = [];
  return { sent, d: { now: () => at, send: (async (template: string, to: string, args: unknown[]) => { sent.push({ template, to, args }); return ok ? { ok: true, provider: "test" } : { ok: false, provider: "test", error: "Beem 101" }; }) as any } };
}
async function order(id: string, optIn: boolean, extra: Record<string, unknown> = {}) {
  await db.doc(`orders/${id}`).set({ buyerUid: `buyer_${run}`, buyerMsisdn: "+260971234567", buyerName: "Mwila", sellerName: "Mama Bupe's Veg", riderName: "Chanda",
    riderUid: "r1", etaMinutes: 25, state: "IN_TRANSIT",
    pickupSms: optIn ? { optIn: true, feeNgwee: 150, discountNgwee: 0, couponCode: null, status: "PENDING" } : { optIn: false, feeNgwee: 0, discountNgwee: 0, couponCode: null, status: null }, ...extra });
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  m = await import("../src/pickupSms");
});

describe("pickup SMS", () => {
  it("opted in: sends the exact text with the ETA, once, even when the pickup is retried", async () => {
    const id = `O1_${run}`; await order(id, true);
    const at = Date.UTC(2026, 10, 30, 12, 0); const { sent, d } = deps(true, at);
    const results = await Promise.all([m.sendPickupSms("order", id, d), m.sendPickupSms("order", id, d), m.sendPickupSms("order", id, d)]);
    expect(results.filter((r) => r === "sent")).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ template: "ORDER_PICKED_UP", to: "+260971234567", args: ["Mama Bupe's Veg", "Chanda", "14:25"] }); // 12:00 UTC + 25 min = 14:25 Lusaka
    expect((await db.doc(`orders/${id}`).get()).get("pickupSms.status")).toBe("SENT");
  });
  it("opted out: no message", async () => {
    const id = `O2_${run}`; await order(id, false);
    const { sent, d } = deps();
    expect(await m.sendPickupSms("order", id, d)).toBe("skipped");
    expect(sent).toHaveLength(0);
  });
  it("no estimate on the order: ETA from the rider's location to the drop-off", async () => {
    const id = `O3_${run}`; await order(id, true, { etaMinutes: null, riderGeo: { lat: -15.4167, lng: 28.2833 }, dropoffGeo: { lat: -15.43, lng: 28.30 } });
    const { sent, d } = deps(true, Date.UTC(2026, 10, 30, 12, 0));
    await m.sendPickupSms("order", id, d);
    expect(String(sent[0].args[2])).toMatch(/^14:\d\d$/);
  });
  it("parcel: the recipient is texted with the sender's name", async () => {
    const id = `P1_${run}`;
    await db.doc(`parcels/${id}`).set({ senderUid: `sender_${run}`, senderName: "Bupe Mwanza", senderMsisdn: "+260961111111", riderName: "Chanda", etaMin: 15,
      receiver: { name: "Mutale", msisdn: "+260955222222" }, pickupSms: { optIn: true, feeNgwee: 150, discountNgwee: 0, couponCode: null, status: "PENDING" } });
    const { sent, d } = deps(true, Date.UTC(2026, 10, 30, 6, 50));
    await m.sendPickupSms("parcel", id, d);
    expect(sent[0]).toEqual({ template: "PARCEL_PICKED_UP", to: "+260955222222", args: ["Bupe Mwanza", "Chanda", "09:05"] });
  });
  it("a failed charged SMS is recorded with order, recipient, amount, reason and time — and doesn't throw", async () => {
    const id = `O4_${run}`; await order(id, true);
    const at = Date.UTC(2026, 10, 30, 12, 0); const { d } = deps(false, at);
    expect(await m.sendPickupSms("order", id, d)).toBe("failed");
    const f = (await db.doc(`smsFailures/order_${id}`).get()).data()!;
    expect(f).toMatchObject({ kind: "order", refId: id, recipientMsisdn: "+260971234567", chargedNgwee: 150, reason: "Beem 101", at, payerUid: `buyer_${run}` });
    expect((await db.doc(`orders/${id}`).get()).get("pickupSms.status")).toBe("FAILED");
  });
  it("a free (coupon) SMS that fails is not a charged failure", async () => {
    const id = `O5_${run}`; await order(id, true, { pickupSms: { optIn: true, feeNgwee: 150, discountNgwee: 150, couponCode: "SMS-X", status: "PENDING" } });
    await m.sendPickupSms("order", id, deps(false).d);
    expect((await db.doc(`smsFailures/order_${id}`).get()).exists).toBe(false);
  });
});

describe("coupons", () => {
  const failId = () => `order_O4_${run}`;
  it("only finance / support / super admins can issue one", async () => {
    const call = (token: Record<string, unknown>) => (m.admin_issueSmsCoupon as any).run({ auth: { uid: "a1", token }, data: { failureId: failId() }, rawRequest: { ip: "1.1.1.1" } });
    await expect(call({})).rejects.toMatchObject({ code: "permission-denied" });
    await expect(call({ admin: "moderator", email: "mod@x" })).rejects.toMatchObject({ code: "permission-denied" });
  });
  let code = "";
  it("issues one coupon per failure, for the charged amount, valid 30 days, and texts it", async () => {
    const at = new Date().setUTCHours(12, 0, 0, 0); const { sent, d } = deps(true, at);
    const r = await m.issueCoupon(failId(), "finance@selo", d);
    code = r.code;
    const again = await m.issueCoupon(failId(), "finance@selo", d);
    expect(again.code).toBe(code);
    const c = (await db.doc(`smsCoupons/${code}`).get()).data()!;
    expect(c).toMatchObject({ buyerUid: `buyer_${run}`, amountNgwee: 150, status: "SENT", sentStatus: "SENT", issuedAt: at, expiresAt: at + 30 * DAY, sourceKind: "order" });
    expect(sent[0].template).toBe("SMS_COUPON"); expect(sent[0].to).toBe("+260971234567");
    expect((await db.doc(`smsFailures/${failId()}`).get()).get("couponCode")).toBe(code);
  });
  it("redeems once against an order, then is refused", async () => {
    const who = { uid: `buyer_${run}` };
    await db.runTransaction(async (tx) => { await m.redeemCouponTx(tx, code, who, "order", `NEXT_${run}`); });
    const c = (await db.doc(`smsCoupons/${code}`).get()).data()!;
    expect(c).toMatchObject({ status: "REDEEMED", redeemedKind: "order", redeemedRef: `NEXT_${run}` });
    expect(typeof c.redeemedAt).toBe("number");
    await expect(db.runTransaction(async (tx) => { await m.redeemCouponTx(tx, code, who, "order", `OTHER_${run}`); })).rejects.toThrow(/already been used/);
  });
  it("an unpaid order gives the coupon back", async () => {
    await m.releaseCoupon(code, `NEXT_${run}`);
    expect((await db.doc(`smsCoupons/${code}`).get()).get("status")).toBe("SENT");
  });
  it("expired coupons can't be redeemed and are reported as EXPIRED", async () => {
    const old = `SMS-OLD${run.slice(-3).toUpperCase()}`;
    await db.doc(`smsCoupons/${old}`).set({ code: old, buyerUid: `buyer_${run}`, buyerMsisdn: "+260971234567", amountNgwee: 150, status: "SENT", issuedAt: Date.now() - 31 * DAY, expiresAt: Date.now() - DAY, reminderAt: null });
    await expect(db.runTransaction(async (tx) => { await m.redeemCouponTx(tx, old, { uid: `buyer_${run}` }, "order", "X"); })).rejects.toThrow(/expired/);
    await m.runCouponJob(deps().d);
    expect((await db.doc(`smsCoupons/${old}`).get()).get("status")).toBe("EXPIRED");
  });
  it("sends exactly one reminder 10 days before expiry, even when the job runs repeatedly", async () => {
    const soon = `SMS-REM${run.slice(-3).toUpperCase()}`;
    const now = Date.now();
    await db.doc(`smsCoupons/${soon}`).set({ code: soon, buyerUid: `buyer_${run}`, buyerMsisdn: "+260971234567", amountNgwee: 150, status: "SENT", issuedAt: now - 21 * DAY, expiresAt: now + 9 * DAY, reminderAt: null, reminderStatus: null });
    const { sent, d } = deps(true, now);
    await Promise.all([m.runCouponJob(d), m.runCouponJob(d)]);
    await m.runCouponJob(d);
    const mine = sent.filter((s) => s.template === "SMS_COUPON_REMINDER" && (s.args[0] as string) === soon);
    expect(mine).toHaveLength(1);
    expect((await db.doc(`smsCoupons/${soon}`).get()).get("reminderStatus")).toBe("SENT");
  });
});
