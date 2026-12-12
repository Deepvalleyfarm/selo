/**
 * Blue tick (paid Verified Seller badge), end to end on the emulator:
 * closed → legacy NRC/TPIN tick; Super Admin opens with a fee (legacy ticks cleared); enhanced KYC; non-refundable fee by
 * mobile money; vetting (more information → free resubmission; approve → tick on; reject → fee kept); duplicate payment
 * returned; expiry, reminders and revocation.
 */
process.env.SELO_SMS_SINK = "1";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let S: typeof import("../src/sellerBadge");
let shops: typeof import("../src/shops");
let calls: { url: string; body: any }[] = [];
const run = Date.now().toString(36);
const seller = `bS_${run}`, biz = `bB_${run}`, other = `bO_${run}`;
const call = <T = any>(fn: any, uid: string, token: Record<string, unknown>, data: unknown): Promise<T> => fn.run({ data, auth: { uid, token }, rawRequest: { ip: "1.1.1.1" } });
const SELLER = { role: "SELLER" };
const SUPER = { admin: "super_admin", email: "super@test" };
const COMP = { admin: "compliance", email: "comp@test" };
const collects = () => calls.filter((c) => c.url.includes("collect"));
const app = async (uid: string) => (await db.doc(`sellerBadges/${uid}`).get()).data()!;
const kyc = (uid: string, n: string) => `kyc/${uid}/${n}-x.jpg`;
const individual = (uid: string) => ({ entity: "INDIVIDUAL", legalName: "Bupe Mwanza", idType: "NRC", idNumber: "123456/10/1", physicalAddress: "Stand 12, Soweto Market", town: "Lusaka",
  licenceNotApplicable: true, docs: { idFront: kyc(uid, "idf"), selfie: kyc(uid, "selfie"), proofOfAddress: kyc(uid, "poa") } });
const lastRef = async (uid: string) => (await db.doc(`sellerBadgePayments/${(await app(uid)).payKey}`).get()).get("pendingRef") as string;
let listingId = "";
let before: any = null;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  S = await import("../src/sellerBadge"); shops = await import("../src/shops");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any, init: any) => { calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null }); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  before = (await db.doc("config/sellerBadge").get()).data() ?? null;
  await db.doc("config/sellerBadge").delete(); S._clearBadgeCache();
  for (const [u, name] of [[seller, "Bupe Mwanza"], [biz, "Tembo Electronics"], [other, "Other Seller"]] as const)
    await db.doc(`users/${u}`).set({ role: "SELLER", fullName: name, storeName: name, msisdn: "+260971400001", accountStatus: "ACTIVE", kycStatus: "VERIFIED", countryCode: "ZM" });
  listingId = `lst_badge_${run}`;
  await db.doc(`listings/${listingId}`).set({ sellerUid: seller, sellerVerified: true, countryCode: "ZM", status: "live", title: "Tomatoes", priceNgwee: 2000 });
});
afterAll(async () => {
  if (before) await db.doc("config/sellerBadge").set(before); else await db.doc("config/sellerBadge").delete();
  S._clearBadgeCache();
});

describe("blue tick: closed programme", () => {
  it("sellers keep the old NRC/TPIN tick and can't pay yet", async () => {
    const g = await call(S.badge_get, seller, SELLER, {});
    expect(g).toMatchObject({ open: false, tick: { on: true, legacy: true } });
    expect(await S.sellerTick((await db.doc(`users/${seller}`).get()).data())).toBe(true);
    await call(S.badge_save, seller, SELLER, individual(seller));
    await expect(call(S.badge_submit, seller, SELLER, { acceptNonRefundable: true })).rejects.toThrow(/isn't open/);
  });
  it("only a Super Admin opens it, with a fee and the typed confirmation; legacy ticks are cleared", async () => {
    await expect(call(S.admin_badge_config, "c1", COMP, { countryCode: "ZM", open: true, feeMinor: 50000, confirm: "OPEN" })).rejects.toThrow(/role/);
    await expect(call(S.admin_badge_config, "s1", SUPER, { countryCode: "ZM", open: true, feeMinor: 0, confirm: "OPEN" })).rejects.toThrow(/fee/);
    await expect(call(S.admin_badge_config, "s1", SUPER, { countryCode: "ZM", open: true, feeMinor: 50000 })).rejects.toThrow(/OPEN/);
    const r = await call(S.admin_badge_config, "s1", SUPER, { countryCode: "ZM", open: true, feeMinor: 50000, confirm: "OPEN" });
    expect(r.legacyTicksCleared).toBeGreaterThanOrEqual(1);
    expect((await db.doc(`listings/${listingId}`).get()).get("sellerVerified")).toBe(false);
    expect(await S.sellerTick((await db.doc(`users/${seller}`).get()).data())).toBe(false);
    const g = await call(S.badge_get, seller, SELLER, {});
    expect(g).toMatchObject({ open: true, feeMinor: 50000, validityDays: 365, reviewText: "1 to 7 days", tick: { on: false } });
    expect(g.nonRefundable).toMatch(/non-refundable/);
  });
});

describe("blue tick: apply, pay, vet", () => {
  it("documents must be the seller's own uploads; missing items are listed", async () => {
    await expect(call(S.badge_save, seller, SELLER, { docs: { idFront: `kyc/${other}/id.jpg` } })).rejects.toThrow(/Upload/);
    const r = await call(S.badge_save, other, SELLER, { entity: "INDIVIDUAL", legalName: "Other Seller" });
    expect(r.missing.join()).toMatch(/proof of address/);
    await expect(call(S.badge_submit, other, SELLER, { acceptNonRefundable: true })).rejects.toThrow(/Still needed/);
  });
  it("paying needs the non-refundable confirmation; one mobile money prompt for the configured fee", async () => {
    await expect(call(S.badge_submit, seller, SELLER, {})).rejects.toThrow(/non-refundable/);
    calls = [];
    const r = await call(S.badge_submit, seller, SELLER, { acceptNonRefundable: true, msisdn: "0971400001" });
    expect(r.status).toBe("PAYMENT_PENDING");
    expect(collects().length).toBe(1);
    expect(JSON.stringify(collects()[0].body)).toMatch(/SELO-VBG-/);
    expect(JSON.stringify(collects()[0].body)).toMatch(/500/);
    expect((await app(seller)).status).toBe("PAYMENT_PENDING");
    // a second tap while the prompt is open doesn't send another prompt
    await call(S.badge_submit, seller, SELLER, { acceptNonRefundable: true });
    expect(collects().length).toBe(1);
  });
  it("a failed payment can be retried; success starts vetting but doesn't switch the tick on", async () => {
    await S.onBadgePayment(await lastRef(seller), false, "Failed", "Insufficient balance");
    expect(await app(seller)).toMatchObject({ status: "PAYMENT_FAILED", paymentFailure: "Insufficient balance" });
    calls = [];
    await call(S.badge_submit, seller, SELLER, { acceptNonRefundable: true });
    expect(collects().length).toBe(1);
    const ref = await lastRef(seller);
    expect(ref).toMatch(/-2$/);
    await S.onBadgePayment(ref, true, "Successful");
    const a = await app(seller);
    expect(a).toMatchObject({ status: "IN_REVIEW", paidCycle: 1 });
    expect(a.reviewDueByMs - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    const rev = (await db.doc(`platformRevenue/rev_bluetick_${a.payKey}`).get()).data()!;
    expect(rev).toMatchObject({ source: "blue_tick_fee", amountNgwee: 50000, refundable: false });
    expect((await db.doc(`users/${seller}`).get()).get("blueTick")).toBeUndefined();
    expect((await db.doc(`listings/${listingId}`).get()).get("sellerVerified")).toBe(false);
    await expect(call(S.badge_save, seller, SELLER, { town: "Ndola" })).rejects.toThrow(/vetted/);
  });
  it("a duplicate approval of the same fee is returned, never charged twice", async () => {
    calls = [];
    const a = await app(seller);
    await S.onBadgePayment(`SELO-VBG-${a.payKey}-1`, true, "Successful");
    expect(calls.filter((c) => c.url.includes("disburse")).length).toBe(1);
    expect((await app(seller)).status).toBe("IN_REVIEW");
  });
  it("vetting: only compliance decides; more information → free resubmission; approval switches the tick on for a year", async () => {
    await expect(call(S.admin_badge_decide, "x1", { admin: "support", email: "s@test" }, { uid: seller, decision: "APPROVE" })).rejects.toThrow(/role/);
    const q = await call(S.admin_badge_queue, "c1", COMP, {});
    expect(q.rows.map((r: any) => r.uid)).toContain(seller);
    const g = await call(S.admin_badge_get, "c1", COMP, { uid: seller });
    expect(g.idNumber).toBe("123456/10/1");
    await expect(call(S.admin_badge_decide, "c1", COMP, { uid: seller, decision: "REQUEST_INFO" })).rejects.toThrow(/why/);
    await call(S.admin_badge_decide, "c1", COMP, { uid: seller, decision: "REQUEST_INFO", reason: "The proof of address is older than 3 months." });
    expect((await app(seller)).status).toBe("INFO_REQUIRED");
    await call(S.badge_save, seller, SELLER, { docs: { proofOfAddress: kyc(seller, "poa2") } });
    calls = [];
    const r = await call(S.badge_submit, seller, SELLER, {});
    expect(r.status).toBe("IN_REVIEW");
    expect(collects().length).toBe(0); // no new fee in the same cycle
    await call(S.admin_badge_decide, "c1", COMP, { uid: seller, decision: "APPROVE" });
    const t = (await db.doc(`users/${seller}`).get()).get("blueTick");
    expect(t.untilMs - Date.now()).toBeGreaterThan(364 * 86_400_000);
    expect((await app(seller)).status).toBe("APPROVED");
    expect((await db.doc(`listings/${listingId}`).get()).get("sellerVerified")).toBe(true);
    const shop = await call(shops.shop_profile, other, { role: "BUYER" }, { sellerUid: seller });
    expect(shop.verified).toBe(true);
    await expect(call(S.badge_save, seller, SELLER, { town: "Ndola" })).rejects.toThrow(/renew/);
  });
  it("a business needs directors and their IDs; rejection keeps the fee (non-refundable)", async () => {
    const r = await call(S.badge_save, biz, SELLER, { ...individual(biz), entity: "BUSINESS", legalName: "Tembo Electronics Ltd" });
    expect(r.missing.join()).toMatch(/directors/);
    await call(S.badge_save, biz, SELLER, { registrationNumber: "120190012345", docs: { registration: kyc(biz, "reg") },
      directors: [{ name: "Bashi Tembo", idNumber: "222222/11/1", idDoc: kyc(biz, "d1") }, { name: "Mary Tembo", idNumber: "333333/11/1", idDoc: kyc(biz, "d2") }] });
    await call(S.badge_submit, biz, SELLER, { acceptNonRefundable: true });
    await S.onBadgePayment(await lastRef(biz), true, "Successful");
    const g = await call(S.admin_badge_get, "c1", COMP, { uid: biz });
    expect(g.directors.map((d: any) => d.name)).toEqual(["Bashi Tembo", "Mary Tembo"]);
    expect(g.directors[1].idNumber).toBe("333333/11/1");
    calls = [];
    await call(S.admin_badge_decide, "c1", COMP, { uid: biz, decision: "REJECT", reason: "The registration certificate doesn't match the business name." });
    expect((await app(biz)).status).toBe("REJECTED");
    expect(calls.length).toBe(0); // nothing refunded
    expect((await db.doc(`users/${biz}`).get()).get("blueTick")).toBeUndefined();
    // Applying again is a new cycle with a new fee.
    await call(S.badge_save, biz, SELLER, { legalName: "Tembo Electronics Limited" });
    expect(await app(biz)).toMatchObject({ status: "DRAFT", cycle: 2 });
    calls = [];
    await call(S.badge_submit, biz, SELLER, { acceptNonRefundable: true });
    expect(collects().length).toBe(1);
  });
});

describe("blue tick: expiry, reminders, revocation", () => {
  it("reminds 7 days before expiry once, then expires and removes the tick", async () => {
    await db.doc(`users/${seller}`).update({ "blueTick.untilMs": Date.now() + 5 * 86_400_000, "blueTick.remindersSent": [30] });
    await S.badgeTick();
    expect((await db.doc(`users/${seller}`).get()).get("blueTick.remindersSent")).toEqual([30, 7]);
    await S.badgeTick();
    expect((await db.doc(`users/${seller}`).get()).get("blueTick.remindersSent")).toEqual([30, 7]);
    // in the renewal window the seller can start renewing while the tick stays on
    await call(S.badge_save, seller, SELLER, { town: "Lusaka" });
    expect(await app(seller)).toMatchObject({ status: "DRAFT", cycle: 2 });
    expect(await S.sellerTick((await db.doc(`users/${seller}`).get()).data())).toBe(true);
    await db.doc(`users/${seller}`).update({ "blueTick.untilMs": Date.now() - 1000 });
    await S.badgeTick();
    expect((await db.doc(`users/${seller}`).get()).get("blueTick")).toBeUndefined();
    expect((await db.doc(`listings/${listingId}`).get()).get("sellerVerified")).toBe(false);
  });
  it("compliance can revoke a live tick", async () => {
    await db.doc(`users/${other}`).update({ blueTick: { untilMs: Date.now() + 200 * 86_400_000 } });
    await call(S.admin_badge_revoke, "c1", COMP, { uid: other, reason: "Forged proof of address." });
    expect((await db.doc(`users/${other}`).get()).get("blueTick")).toBeUndefined();
    expect((await app(other)).status).toBe("REVOKED");
  });
});
