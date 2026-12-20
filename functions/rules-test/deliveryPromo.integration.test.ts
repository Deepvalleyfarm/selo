/**
 * SELOTEST1 — permanent K1 delivery promotion, end to end on the emulator through the real callables:
 * Super Admin creates it → buyer quotes at two distances (K1 both) → order → mobile money approved → seller packs →
 * rider accepts → collects → delivery code verified → rider credited exactly K1 once → reconciliation balanced.
 * Plus: no promo = normal fee, disabled code refused, per-buyer limit, only Super Admin can change it.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_RTDB_OFF = "1";
process.env.SELO_SMS_SINK = "1";
process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/escrow"), P: typeof import("../src/deliveryPromos"), dc: typeof import("../src/deliveryConfirmation"), domain: typeof import("../src/domain-defaults");
let sink: { to: string; text: string }[];
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown>, role: string) => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const admin = (data: Record<string, unknown>, role = "super_admin") => ({ data, auth: { uid: `adm-${T}`, token: { admin: role, email: "ops@example.test" } }, rawRequest: {} });
const seller = `dp-seller-${T}`, buyer = `dp-buyer-${T}`, buyer2 = `dp-buyer2-${T}`, rider = `dp-rider-${T}`;
const SHOP = { lat: -15.4167, lng: 28.2833 };
const NEAR = { lat: -15.43, lng: 28.30 }, FAR = { lat: -15.30, lng: 28.45 };
let listing = "";
const lastCode = () => /\b(\d{5})\b/.exec(sink.filter((s) => /delivery code is/.test(s.text)).at(-1)?.text ?? "")?.[1] ?? "";
const deps = () => ({ ...dc.liveDeps, cfg: async () => ({ ...domain.DEFAULT_CONFIG }), pushCode: async () => false, waitForAck: async () => false });
const order = (u: string, drop: { lat: number; lng: number }, promoCode?: string) =>
  call(E.order_create, as(u, { items: [{ listingId: listing, qty: 1 }], walletMsisdn: "0971000002", dropoff: "Woodlands", dropoffGeo: drop, ...(promoCode ? { promoCode } : {}) }, "BUYER"));

beforeAll(async () => {
  db = (await import("../src/config")).db;
  E = await import("../src/escrow"); P = await import("../src/deliveryPromos"); dc = await import("../src/deliveryConfirmation"); domain = await import("../src/domain-defaults");
  sink = (await import("../src/sms")).smsTestSink!;
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Promo Seller", storeName: "Promo Shop", countryCode: "ZM", msisdn: "+260971000111", storeLocation: { geo: SHOP, area: "Lusaka CBD" } });
  for (const b of [buyer, buyer2]) await db.doc(`users/${b}`).set({ role: "BUYER", fullName: "Buyer", countryCode: "ZM", msisdn: "+260971000002" });
  await db.doc(`users/${rider}`).set({ role: "RIDER", accountStatus: "ACTIVE", fullName: "Mwila Banda", vehicle: "Motorbike", msisdn: "+260970000123", countryCode: "ZM", vehicleDetails: { make: "Honda", model: "CB125", plate: "ABZ 99" } });
  await db.doc(`riderWallets/${rider}`).set({ activeCount: 0, availableNgwee: 0, pendingNgwee: 0, tier: "Gold" });
  const l = await db.collection("listings").add({ sellerUid: seller, title: "Rice 5kg", category: "Groceries", priceNgwee: 10_000, status: "live", stock: 50, currency: "ZMW", countryCode: "ZM" });
  listing = l.id;
});

describe("SELOTEST1 — permanent K1 delivery", () => {
  it("only a Super Admin can create it; it has no expiry", async () => {
    await expect(call(P.admin_deliveryPromo_save, admin({ preset: "SELOTEST1", code: "SELOTEST1" }, "finance"))).rejects.toThrow(/role/);
    await expect(call(P.admin_deliveryPromo_save, admin({ code: "SELOTEST1", name: "x x x", customerDeliveryNgwee: 100, expiresAt: Date.now() + 1 }))).rejects.toThrow(/don't expire/);
    const r = await call(P.admin_deliveryPromo_save, admin({ preset: "SELOTEST1", code: "SELOTEST1" }));
    expect(r.promo).toMatchObject({ code: "SELOTEST1", customerDeliveryNgwee: 100, riderCreditNgwee: 100, active: true, expiresAt: null, maxRedemptions: null });
    expect((await db.collection("auditLogs").where("action", "==", "deliveryPromo.create").where("target", "==", "deliveryPromos/SELOTEST1").get()).size).toBeGreaterThanOrEqual(1);
  });

  it("checkout shows K1.00 delivery at any distance, with the success message; without the code the normal fee", async () => {
    const q = async (drop: typeof NEAR, promoCode?: string) => call(E.order_quote, as(buyer, { items: [{ listingId: listing, qty: 1 }], dropoffGeo: drop, ...(promoCode ? { promoCode } : {}) }, "BUYER"));
    const [n, f, plain] = await Promise.all([q(NEAR, "selotest1"), q(FAR, "SELOTEST1"), q(FAR)]);
    expect(n.deliveryNgwee).toBe(100); expect(f.deliveryNgwee).toBe(100);
    expect(f.promo.message).toBe("Promotion successfully applied. Your delivery fee is K1.00.");
    expect(plain.deliveryNgwee).toBeGreaterThan(100); expect(plain.promo).toBeNull();
    expect(f.promo.normalDeliveryNgwee).toBe(plain.deliveryNgwee);
    expect(f.totalNgwee).toBe(plain.totalNgwee - plain.deliveryNgwee + 100 - plain.processingFeeNgwee + f.processingFeeNgwee);
    const bad = await q(NEAR, "NOPE1234");
    expect(bad.promoProblem).toMatch(/isn't valid/); expect(bad.deliveryNgwee).toBe((await q(NEAR)).deliveryNgwee);
  });

  let id = "";
  it("order → paid → packed → accepted → collected → code verified: rider gets exactly K1 once, seller unchanged", async () => {
    const r = await order(buyer, FAR, "SELOTEST1");
    id = r.orderId;
    let o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o.deliveryNgwee).toBe(100);
    expect(o.deliveryPromo).toMatchObject({ code: "SELOTEST1", deliveryNgwee: 100, riderCreditNgwee: 100 });
    expect(o.feeSnapshot).toMatchObject({ riderPlatformFeePct: 0, socialFundPct: 0, heroBonusPct: 0 });
    expect((await db.doc(`deliveryPromos/SELOTEST1/redemptions/${id}`).get()).exists).toBe(true);

    await E.processLipilaEvent(`SELO-COL-${id}`, "Successful", "ok", {});
    await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"));
    await call(E.rider_acceptOrder, as(rider, { orderId: id }, "RIDER"));
    o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o.state).toBe("RIDER_ASSIGNED");
    expect((await db.doc(`riderWallets/${rider}`).get()).get("pendingNgwee")).toBe(100); // pending, not available: nothing paid at accept
    expect((await db.doc(`riderWallets/${rider}`).get()).get("availableNgwee")).toBe(0);
    await call(E.rider_markCollected, as(rider, { orderId: id }, "RIDER"));
    expect((await db.doc(`riderWallets/${rider}`).get()).get("availableNgwee")).toBe(0); // nothing paid at collection either
    const sellerCredit = (await db.collection("escrow_ledger").where("orderId", "==", id).where("leg", "==", "seller_proceeds").get()).docs.reduce((s, d) => s + d.get("amountNgwee"), 0);

    await db.doc(`riderLocations/${rider}`).set({ ...FAR, at: Timestamp.now() });
    const rq = await dc.requestDeliveryCodeCore({ kind: "order", id, riderUid: rider }, deps());
    expect(rq.state).toBe("sent");
    const v = await dc.verifyDeliveryCodeCore({ kind: "order", id, riderUid: rider, code: lastCode() }, deps());
    expect(v.result).toBe("verified");
    // A repeated confirmation is harmless.
    await dc.verifyDeliveryCodeCore({ kind: "order", id, riderUid: rider, code: lastCode() }, deps()).catch(() => undefined);

    const w = (await db.doc(`riderWallets/${rider}`).get()).data()!;
    expect(w.availableNgwee).toBe(100); expect(w.pendingNgwee).toBe(0);
    const credits = (await db.collection("escrow_ledger").where("orderId", "==", id).where("leg", "==", "rider_earnings").get()).docs;
    expect(credits.length).toBe(1); expect(credits[0].get("amountNgwee")).toBe(100); expect(credits[0].get("partyUid")).toBe(rider);
    const extra = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.filter((d) => ["hero_bonus", "social_fund"].includes(d.get("leg")) || (d.get("leg") === "platform_fee" && d.get("note") === "rider leg"));
    expect(extra.filter((d) => d.get("amountNgwee") > 0)).toEqual([]); // no platform top-up, no Social Fund, no rider platform fee
    // Seller: same proceeds as without the promotion (goods minus the usual flat fee).
    const { split } = await import("../src/domain");
    expect(sellerCredit).toBe(split(10_000, 0, o.feeSnapshot).sellerNetNgwee);
  });

  it("reconciliation: K1 paid for delivery = K1 credited to the rider; CSV export", async () => {
    const r = await call(P.admin_deliveryPromo_report, admin({ code: "SELOTEST1" }, "finance"));
    const row = r.rows.find((x: any) => x.orderId === id);
    expect(row).toMatchObject({ deliveryPaidNgwee: 100, riderCreditedNgwee: 100, differenceNgwee: 0, status: "BALANCED", riderCredits: 1, riderUid: rider });
    expect(r.totals.mismatches).toBe(0);
    expect(r.csv.split("\n")[0]).toMatch(/^orderId,state/);
    expect(r.csv).toContain(`${id},`);
  });

  it("an order without the code keeps the normal distance-based fee and the usual rider deductions", async () => {
    const r = await order(buyer, FAR);
    const o = (await db.doc(`orders/${r.orderId}`).get()).data()!;
    expect(o.deliveryNgwee).toBeGreaterThan(100); expect(o.deliveryPromo).toBeUndefined();
    expect(o.feeSnapshot.riderPlatformFeePct).toBeGreaterThan(0);
  });

  it("per-buyer limit and switching off are enforced on the server; the change is audited", async () => {
    await call(P.admin_deliveryPromo_save, admin({ code: "SELOTEST1", maxPerBuyer: 1 }));
    await expect(order(buyer, NEAR, "SELOTEST1")).rejects.toThrow(/maximum number of times/);
    await call(P.admin_deliveryPromo_save, admin({ code: "SELOTEST1", active: false, maxPerBuyer: null }));
    await expect(order(buyer2, NEAR, "SELOTEST1")).rejects.toThrow(/no longer active.*normal delivery fee/);
    const list = await call(P.admin_deliveryPromos, admin({}));
    expect(list.failures.some((f: any) => f.code === "SELOTEST1" && /no longer active/.test(f.reason))).toBe(true);
    await call(P.admin_deliveryPromo_save, admin({ code: "SELOTEST1", active: true }));
    const back = await order(buyer2, NEAR, "SELOTEST1");
    expect((await db.doc(`orders/${back.orderId}`).get()).get("deliveryNgwee")).toBe(100);
    expect((await db.doc("deliveryPromos/SELOTEST1").get()).get("redemptions")).toBe(2);
    expect((await db.collection("auditLogs").where("action", "in", ["deliveryPromo.deactivate", "deliveryPromo.activate"]).where("target", "==", "deliveryPromos/SELOTEST1").get()).size).toBe(2);
  });
});
