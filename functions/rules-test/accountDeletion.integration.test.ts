/**
 * Account deletion against the Firestore emulator. Sign-in, files and SMS codes are stand-ins, so the tests can prove
 * what is never touched: Mabala logins, other people's data, and money records.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_SMS_SINK = "1";

import bcrypt from "bcryptjs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ users: new Map<string, any>() }));
const files = vi.hoisted(() => ({ prefixes: [] as string[] }));
vi.mock("firebase-admin/auth", () => ({ getAuth: () => ({
  getUser: async (uid: string) => { const u = auth.users.get(uid); if (!u) throw Object.assign(new Error("none"), { code: "auth/user-not-found" }); return u; },
  createUser: async (u: any) => { auth.users.set(u.uid, { uid: u.uid, providerData: [], customClaims: {} }); },
  updateUser: async () => undefined, revokeRefreshTokens: async () => undefined,
  deleteUser: async (uid: string) => { auth.users.delete(uid); },
  setCustomUserClaims: async (uid: string, c: any) => { auth.users.get(uid).customClaims = c; },
  createCustomToken: async (uid: string) => `token-${uid}`,
}) }));
vi.mock("firebase-admin/storage", () => ({ getStorage: () => ({ bucket: () => ({ deleteFiles: async (o: any) => { files.prefixes.push(o.prefix); } }) }) }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ sendEachForMulticast: async () => ({ responses: [] }) }) }));

let D: typeof import("../src/accountDeletion");
let A: typeof import("../src/auth");
let otp: typeof import("../src/beem");
let db: FirebaseFirestore.Firestore;
let n = 0;
const PIN = "24680";
const DAY = 86_400_000;

beforeAll(async () => {
  D = await import("../src/accountDeletion"); A = await import("../src/auth"); otp = await import("../src/beem"); db = (await import("../src/config")).db;
});
beforeEach(() => { files.prefixes = []; });

async function account(role = "BUYER", extra: Record<string, unknown> = {}) {
  const i = ++n, uid = `deletion-test-${Date.now()}-${i}`, msisdn = `+26097${String(Date.now() % 100_000).padStart(5, "0")}${String(i).padStart(2, "0")}`;
  await db.doc(`users/${uid}`).set({ role, msisdn, fullName: "Test Person", firstName: "Test", accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW", ...extra });
  await db.doc(`users/${uid}/private/security`).set({ pinHash: await bcrypt.hash(PIN, 4), failedPinAttempts: 0, pinLockedUntil: null });
  await db.doc(`users/${uid}/private/kyc`).set({ idType: "NRC", idNumber: "test-id" });
  await db.doc(`users/${uid}/guardianContacts/c1`).set({ name: "Someone" });
  await db.doc(`msisdnIndex/${msisdn}`).set({ uid, role });
  await db.doc(`idIndex/test-${uid}`).set({ uid });
  auth.users.set(uid, { uid, providerData: [], customClaims: { role } });
  return { uid, msisdn, role };
}
const call = (data: any, who?: { uid: string; role: string }, ip = `10.0.${n}.${Math.floor(Math.random() * 250)}`) => (D.account_deletion as any).run({ data,
  auth: who ? { uid: who.uid, token: { role: who.role } } : undefined, rawRequest: { ip, headers: {} } });
const get = async (p: string) => (await db.doc(p).get()).data();
const status = async (uid: string) => (await get(`users/${uid}`))?.accountStatus;

describe("in the app", () => {
  it("deletes a buyer with the PIN: sign-in, number, contacts and profile go; orders and a kept copy stay", async () => {
    const a = await account();
    await db.doc(`orders/o-${a.uid}`).set({ buyerUid: a.uid, sellerUid: "s", state: "COMPLETED", totalNgwee: 100 });
    await db.doc(`notifications/${a.uid}/items/x`).set({ title: "hi" });
    await db.doc(`vehicleSaves/${a.uid}_car1`).set({ at: 1 });
    await db.doc(`smsMarketing/${a.msisdn.slice(1)}`).set({ consent: { atMs: 5, source: "web_page" }, consentAtMs: 5, optedOutAtMs: 3, token: "t" });
    expect(await call({ action: "check" }, a)).toMatchObject({ blockers: [], balanceNgwee: 0, scheduledForMs: null, retainDays: 365 });
    expect(await call({ action: "delete", pin: PIN }, a)).toEqual({ status: "DELETED" });
    expect(auth.users.has(a.uid)).toBe(false);
    for (const p of [`msisdnIndex/${a.msisdn}`, `idIndex/test-${a.uid}`, `users/${a.uid}/private/security`, `users/${a.uid}/private/kyc`, `users/${a.uid}/guardianContacts/c1`,
      `notifications/${a.uid}/items/x`, `vehicleSaves/${a.uid}_car1`]) expect(await get(p), p).toBeUndefined();
    expect(JSON.stringify(await get(`users/${a.uid}`))).not.toContain("Test Person");
    expect(await get(`orders/o-${a.uid}`)).toMatchObject({ totalNgwee: 100 });
    const kept = (await get(`closedAccounts/${a.uid}`))!;
    expect(kept).toMatchObject({ profile: { fullName: "Test Person" }, kyc: { idNumber: "test-id" } });
    expect(JSON.stringify(kept)).not.toContain("pinHash");
    expect(await get(`smsMarketing/${a.msisdn.slice(1)}`)).toMatchObject({ consent: null, consentAtMs: null, optedOutAtMs: 3 }); // no more promotional SMS
    expect(files.prefixes.length).toBeGreaterThan(0);
    for (const p of files.prefixes) expect(p).toContain(`/${a.uid}/`);
    expect(files.prefixes.some((p) => p.startsWith("kyc/"))).toBe(false);
  });
  it("a wrong PIN deletes nothing and locks like logging in does", async () => {
    const a = await account();
    await expect(call({ action: "delete", pin: "11111" }, a)).rejects.toThrow(/Incorrect PIN/);
    for (let i = 0; i < 12; i++) await call({ action: "delete", pin: "11111" }, a).catch(() => undefined);
    await expect(call({ action: "delete", pin: PIN }, a)).rejects.toThrow(/Too many attempts/);
    expect(await status(a.uid)).toBe("ACTIVE");
  });
  it("open work and money stop it, and nothing changes", async () => {
    const a = await account("SELLER");
    await db.doc(`orders/o-${a.uid}`).set({ buyerUid: "b", sellerUid: a.uid, state: "ESCROW_LOCKED" });
    await db.doc(`sellerStats/${a.uid}`).set({ earningsNgwee: 50_000 });
    const r = await call({ action: "delete", pin: PIN }, a);
    expect(r.status).toBe("BLOCKED");
    expect(r.blockers.map((b: any) => b.code).sort()).toEqual(["orders", "withdraw_first"]);
    expect(await status(a.uid)).toBe("ACTIVE");
    expect(await get(`msisdnIndex/${a.msisdn}`)).toBeTruthy();
  });
  it("a balance too small to withdraw needs a clear yes and is written down", async () => {
    const a = await account("RIDER");
    await db.doc(`riderWallets/${a.uid}`).set({ availableNgwee: 150 });
    expect(await call({ action: "delete", pin: PIN }, a)).toEqual({ status: "SMALL_BALANCE", balanceNgwee: 150 });
    expect(await status(a.uid)).toBe("ACTIVE");
    expect((await call({ action: "delete", pin: PIN, acceptSmallBalance: true }, a)).status).toBe("DELETED");
    expect(await get(`accountDeletions/${a.uid}`)).toMatchObject({ status: "DELETED", unclaimedNgwee: 150 });
    expect(await get(`riderWallets/${a.uid}`)).toMatchObject({ availableNgwee: 150 });
  });
  it("a seller's listings and shop go, another seller's stay", async () => {
    const a = await account("SELLER");
    await db.doc(`listings/mine-${a.uid}`).set({ sellerUid: a.uid, status: "live" });
    await db.doc(`listings/other-${a.uid}`).set({ sellerUid: "other-seller", status: "live" });
    await db.doc(`stores/${a.uid}`).set({ name: "Shop" });
    await db.doc(`fashionDrafts/mine-${a.uid}`).set({ drafts: "x" });
    expect((await call({ action: "delete", pin: PIN }, a)).status).toBe("DELETED");
    expect(await get(`listings/mine-${a.uid}`)).toBeUndefined(); expect(await get(`stores/${a.uid}`)).toBeUndefined(); expect(await get(`fashionDrafts/mine-${a.uid}`)).toBeUndefined();
    expect(await get(`listings/other-${a.uid}`)).toMatchObject({ status: "live" });
    expect(files.prefixes).toContain(`listing-media/mine-${a.uid}/`);
  });
  it("keeps a sign-in shared with Mabala and only takes our role off", async () => {
    const a = await account();
    auth.users.set(a.uid, { uid: a.uid, email: "x@example.com", providerData: [{}], customClaims: { role: "BUYER", tenantId: "farm" } });
    expect((await call({ action: "delete", pin: PIN }, a)).status).toBe("DELETED");
    expect(auth.users.get(a.uid).customClaims).toEqual({ tenantId: "farm" });
  });
  it("staff and suspended accounts are refused; no sign-in is refused", async () => {
    const staff = await account(); auth.users.get(staff.uid).customClaims.admin = "support";
    await expect(call({ action: "delete", pin: PIN }, staff)).rejects.toThrow(/staff account/);
    await expect(call({ action: "delete", pin: PIN }, await account("BUYER", { accountStatus: "SUSPENDED" }))).rejects.toThrow(/suspended/);
    await expect(call({ action: "delete", pin: PIN })).rejects.toThrow(/log in/);
  });
  it("a deleted account can't log in, and the number can be used again", async () => {
    const a = await account();
    await call({ action: "delete", pin: PIN }, a);
    await expect((A.auth_loginWithPin as any).run({ data: { msisdn: a.msisdn, pin: PIN }, rawRequest: { ip: "1.1.1.1" } })).rejects.toThrow(/Incorrect number or PIN/);
    await db.doc(`msisdnIndex/${a.msisdn}`).set({ uid: "someone-new-1234", role: "BUYER" });
    await D.runDeletions(Date.now() + 3 * 3_600_000);
    expect(await get(`msisdnIndex/${a.msisdn}`)).toMatchObject({ uid: "someone-new-1234" });
  });
});

describe("on the web", () => {
  async function start(a: { msisdn: string }) {
    const spy = vi.spyOn(otp.otpService, "request").mockResolvedValue({ success: true, pinId: "pin-1" } as any);
    const r = await call({ action: "web_start", msisdn: a.msisdn });
    const sent = spy.mock.calls.length; spy.mockRestore();
    return { r, sent };
  }
  async function session(a: { msisdn: string }, appContext = "account_deletion") {
    const spy = vi.spyOn(otp.otpService, "verify").mockResolvedValue({ success: true, msisdn: a.msisdn.slice(1), appContext } as any);
    try { return await call({ action: "web_verify", msisdn: a.msisdn, pinId: "pin-1", code: "123456" }); } finally { spy.mockRestore(); }
  }
  it("answers the same for a number with and without an account, and texts only the first", async () => {
    const a = await account(), known = await start(a), unknown = await start({ msisdn: "+260979999901" });
    expect(known.sent).toBe(1); expect(unknown.sent).toBe(0);
    expect(Object.keys(known.r)).toEqual(Object.keys(unknown.r)); expect(known.r.message).toBe(unknown.r.message);
  });
  it("limits requests per number, with or without an account", async () => {
    for (let i = 0; i < 4; i++) await start({ msisdn: "+260979999902" });
    await expect(start({ msisdn: "+260979999902" })).rejects.toThrow(/Too many requests/);
  });
  it("code and PIN delete straight away", async () => {
    const a = await account(), s = await session(a);
    await expect(call({ action: "web_confirm", token: s.token, pin: "11111" })).rejects.toThrow(/Incorrect PIN/);
    expect(await call({ action: "web_confirm", token: s.token, pin: PIN })).toEqual({ status: "DELETED" });
    await expect(call({ action: "web_confirm", token: s.token, pin: PIN })).rejects.toThrow(/expired/);
  });
  it("a code asked for something else, or a made-up token, is refused", async () => {
    const a = await account();
    await expect(session(a, "signup")).rejects.toThrow(/isn't right/);
    await expect(call({ action: "web_confirm", token: "guess", pin: PIN })).rejects.toThrow(/expired/);
    expect(await status(a.uid)).toBe("ACTIVE");
  });
  it("without the PIN it waits; logging in keeps the account", async () => {
    const a = await account(), s = await session(a);
    const r = await call({ action: "web_confirm", token: s.token, forgotPin: true });
    expect(r.status).toBe("SCHEDULED"); expect(r.scheduledForMs).toBeGreaterThan(Date.now() + 13 * DAY);
    expect(await status(a.uid)).toBe("ACTIVE");
    await D.runDeletions(Date.now() + DAY);
    expect(await status(a.uid)).toBe("ACTIVE");
    await (A.auth_loginWithPin as any).run({ data: { msisdn: a.msisdn, pin: PIN }, rawRequest: { ip: "1.1.1.1" } });
    expect(await get(`accountDeletions/${a.uid}`)).toMatchObject({ status: "CANCELLED", cancelledBy: "login" });
    await D.runDeletions(Date.now() + 20 * DAY);
    expect(await status(a.uid)).toBe("ACTIVE");
  });
  it("after the wait it is deleted, or waits longer while an order is open", async () => {
    const a = await account(), b = await account();
    await db.doc(`orders/o-${b.uid}`).set({ buyerUid: b.uid, state: "ESCROW_LOCKED" });
    for (const x of [a, b]) await call({ action: "web_confirm", token: (await session(x)).token, forgotPin: true });
    await D.runDeletions(Date.now() + 15 * DAY);
    expect(await status(a.uid)).toBe("DELETED"); expect(await status(b.uid)).toBe("ACTIVE");
    expect(await get(`accountDeletions/${b.uid}`)).toMatchObject({ status: "WAITING", waitingFor: ["orders"] });
    expect(await call({ action: "cancel" }, b)).toMatchObject({ cancelled: true });
  });
});

describe("afterwards", () => {
  it("a second pass clears what an old session wrote, and the kept copy goes when its time is up", async () => {
    const a = await account();
    await call({ action: "delete", pin: PIN }, a);
    await db.doc(`notifications/${a.uid}/items/late`).set({ title: "late" });
    await D.runDeletions(Date.now() + 3 * 3_600_000);
    expect(await get(`notifications/${a.uid}/items/late`)).toBeUndefined();
    expect(await get(`closedAccounts/${a.uid}`)).toMatchObject({ profile: { fullName: "Test Person" } });
    files.prefixes = [];
    await D.runDeletions(Date.now() + 366 * DAY);
    expect(await get(`closedAccounts/${a.uid}`)).toBeUndefined();
    expect(files.prefixes).toContain(`kyc/${a.uid}/`);
  });
  it("a run that stopped half-way is finished", async () => {
    const a = await account();
    await db.doc(`users/${a.uid}`).update({ accountStatus: "DELETING" });
    await db.doc(`accountDeletions/${a.uid}`).set({ uid: a.uid, status: "DELETING", startedAtMs: Date.now() - DAY, prevAccountStatus: "ACTIVE" });
    await D.runDeletions();
    expect(await status(a.uid)).toBe("DELETED");
  });
});
