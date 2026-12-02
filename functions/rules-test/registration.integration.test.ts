/**
 * Pay-first seller registration against the Firestore emulator: the application is held, the account is created only
 * when Lipila confirms the K10 fee, a declined payment can be retried, the SMS-code pass survives a failed attempt,
 * buyers are still created at once, and a paid application whose number was taken meanwhile is refunded.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let A: typeof import("../src/auth");
let E: typeof import("../src/escrow");
const run = Date.now() % 1_000_000;
let n = 0;
const msisdn = () => `+26097${String(run * 10 + ++n).padStart(7, "0").slice(-7)}`;
const nrc = () => `${String(100000 + ((run * 7 + n) % 899999))}/${String(10 + (n % 89))}/1`;
const call = <T = any>(fn: any, data: unknown): Promise<T> => fn.run({ data, rawRequest: { ip: "1.2.3.4" } });
let lipila: { url: string; body: any }[] = [];

async function otpFor(m: string) {
  const token = randomBytes(16).toString("hex");
  const { Timestamp } = await import("firebase-admin/firestore");
  await db.doc(`otp/${m}`).set({ verified: true, tokenHash: createHash("sha256").update(token).digest("hex"), tokenExpiresAt: Timestamp.fromMillis(Date.now() + 3_600_000) });
  return token;
}
const seller = (m: string, token: string, extra: Record<string, unknown> = {}) => ({ role: "SELLER", msisdn: m, pin: "24680", otpToken: token,
  questions: [{ questionId: "q_mother_maiden_name", answer: "mango" }, { questionId: "q_first_school", answer: "lusaka" }, { questionId: "q_favourite_dish", answer: "nshima" }],
  profile: { storeName: "Mabala Agritech", fullName: "Bwalya Test", idType: "NRC", idNumber: nrc(), businessType: "Individual" }, payoutWallet: m, ...extra });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  A = await import("../src/auth");
  E = await import("../src/escrow");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any, init: any) => { lipila.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
});

describe("seller registration: pay first, account on confirmation", () => {
  it("holds the application and prompts for K10 — no account yet", async () => {
    const m = msisdn(), t = await otpFor(m);
    lipila = [];
    const r = await call(A.auth_register, seller(m, t));
    expect(r).toMatchObject({ pending: true, amountNgwee: 1000, walletMsisdn: m, status: "AWAITING_PAYMENT" });
    expect((await db.doc(`msisdnIndex/${m}`).get()).exists).toBe(false);
    expect(lipila.some((c) => c.body?.referenceId === `SELO-REG-${r.regId}` && c.body?.amount === 10)).toBe(true);
    // the "number verified" pass is not spent until the account exists
    expect((await db.doc(`otp/${m}`).get()).exists).toBe(true);
    await expect(call(A.auth_registrationStatus, { regId: r.regId, pin: "11111" })).rejects.toThrow(/Incorrect PIN/);
    expect((await call(A.auth_registrationStatus, { regId: r.regId, pin: "24680" })).status).toBe("AWAITING_PAYMENT");

    await E.processLipilaEvent(`SELO-REG-${r.regId}`, "Successful", "ok", {});
    const idx = (await db.doc(`msisdnIndex/${m}`).get()).data();
    expect(idx?.role).toBe("SELLER");
    const user = (await db.doc(`users/${idx!.uid}`).get()).data()!;
    expect(user).toMatchObject({ storeName: "Mabala Agritech", accountStatus: "PENDING_KYC", registrationFeeRef: `SELO-REG-${r.regId}` });
    expect((await db.doc(`otp/${m}`).get()).exists).toBe(false);
    const pending = (await db.doc(`pendingRegistrations/${r.regId}`).get()).data()!;
    expect(pending.status).toBe("COMPLETED"); expect(pending.pinHash).toBeUndefined();
    const s = await call(A.auth_registrationStatus, { regId: r.regId, pin: "24680" });
    expect(s.status).toBe("COMPLETED"); expect(s.uid).toBe(idx!.uid); expect(typeof s.token).toBe("string");
    // a second success callback does nothing new
    await E.processLipilaEvent(`SELO-REG-${r.regId}`, "Successful", "ok", {});
    expect((await db.collection("users").where("msisdn", "==", m).get()).size).toBe(1);
  });

  it("a declined payment can be retried, also from another number", async () => {
    const m = msisdn(), t = await otpFor(m);
    const r = await call(A.auth_register, seller(m, t));
    await E.processLipilaEvent(`SELO-REG-${r.regId}`, "Failed", "Insufficient balance", {});
    const s = await call(A.auth_registrationStatus, { regId: r.regId, pin: "24680" });
    expect(s.status).toBe("PAYMENT_FAILED"); expect(s.message).toBeTruthy();
    expect((await db.doc(`msisdnIndex/${m}`).get()).exists).toBe(false);
    const other = msisdn();
    const again = await call(A.auth_retryRegistrationPayment, { regId: r.regId, pin: "24680", walletMsisdn: other });
    expect(again).toMatchObject({ status: "AWAITING_PAYMENT", walletMsisdn: other });
    await E.processLipilaEvent(`SELO-REG-${r.regId}-R1`, "Successful", "ok", {});
    expect((await db.doc(`msisdnIndex/${m}`).get()).exists).toBe(true);
  });

  it("a failed attempt doesn't use up the SMS-code pass", async () => {
    const m = msisdn(), t = await otpFor(m);
    await expect(call(A.auth_register, { ...seller(m, t), questions: [] })).rejects.toThrow(/security questions/);
    const r = await call(A.auth_register, seller(m, t));
    expect(r.pending).toBe(true);
  });

  it("refunds the fee if the number was registered by someone else before payment arrived", async () => {
    const m = msisdn(), t = await otpFor(m);
    const r = await call(A.auth_register, seller(m, t));
    await db.doc(`msisdnIndex/${m}`).set({ uid: "someone-else", role: "BUYER" });
    lipila = [];
    await E.processLipilaEvent(`SELO-REG-${r.regId}`, "Successful", "ok", {});
    const p = (await db.doc(`pendingRegistrations/${r.regId}`).get()).data()!;
    expect(p.status).toBe("FAILED"); expect(p.paymentMessage).toMatch(/refunded/);
    expect((await db.doc(`payouts/SELO-REGREF-SELO-REG-${r.regId}`).get()).get("leg")).toBe("registration_refund");
  });

  it("buyers are still created at once", async () => {
    const m = msisdn(), t = await otpFor(m);
    const r = await call(A.auth_register, { ...seller(m, t), role: "BUYER" });
    expect(typeof r.token).toBe("string");
    expect((await db.doc(`msisdnIndex/${m}`).get()).get("role")).toBe("BUYER");
  });
});

describe("login repairs a half-created account", () => {
  it("a paid seller whose sign-in user is missing can still log in (PENDING_KYC) and upload documents", async () => {
    const m = msisdn(), t = await otpFor(m);
    const r = await call(A.auth_register, seller(m, t));
    await E.processLipilaEvent(`SELO-REG-${r.regId}`, "Successful", "ok", {});
    const uid = (await db.doc(`msisdnIndex/${m}`).get()).get("uid");
    const { getAuth } = await import("firebase-admin/auth");
    await getAuth().deleteUser(uid); // as if creating the sign-in user never completed
    await expect(call(A.auth_loginWithPin, { msisdn: m, pin: "11111" })).rejects.toThrow(/Incorrect/);
    const res = await call(A.auth_loginWithPin, { msisdn: m, pin: "24680" });
    expect(typeof res.token).toBe("string");
    expect((await getAuth().getUser(uid)).customClaims?.role).toBe("SELLER");
    expect((await db.doc(`users/${uid}`).get()).get("accountStatus")).toBe("PENDING_KYC");
    await (A.auth_submitKyc as any).run({ data: { documents: { idFront: `kyc/${uid}/idFront-1.jpg`, idBack: `kyc/${uid}/idBack-1.jpg`, portrait: `kyc/${uid}/portrait-1.jpg` } }, auth: { uid, token: { role: "SELLER" } }, rawRequest: {} });
    expect((await db.doc(`kycQueue/${uid}`).get()).get("status")).toBe("PENDING");
  });
  it("incomplete records give a clear message, not an internal error", async () => {
    const m = msisdn();
    await db.doc(`msisdnIndex/${m}`).set({ uid: `ghost_${run}`, role: "SELLER" });
    await expect(call(A.auth_loginWithPin, { msisdn: m, pin: "24680" })).rejects.toThrow(/setup didn't finish/);
  });
});

describe("KYC: every applicant is reviewable", () => {
  const adm = (role: string, data: unknown) => ({ data, auth: { uid: "adm", token: { admin: role, email: "kyc@selo.test" } }, rawRequest: { ip: "1.1.1.1" } }) as any;
  it("queue entry at creation, documents move it to review, compliance sees the ID, approval activates", async () => {
    const m = msisdn(), t = await otpFor(m);
    const r = await call(A.auth_register, seller(m, t));
    await E.processLipilaEvent(`SELO-REG-${r.regId}`, "Successful", "ok", {});
    const uid = (await db.doc(`msisdnIndex/${m}`).get()).get("uid");
    expect((await db.doc(`kycQueue/${uid}`).get()).data()).toMatchObject({ status: "AWAITING_DOCUMENTS", role: "SELLER" });
    const Adm = await import("../src/admin");
    await expect((Adm.admin_kycDetail as any).run(adm("support", { uid }))).rejects.toThrow(/role/);
    const d = await (Adm.admin_kycDetail as any).run(adm("compliance", { uid }));
    expect(d.idType).toBe("NRC"); expect(d.idNumber).toMatch(/^\d{6}\/\d{2}\/1$/); expect(d.documents).toEqual({});
    await (Adm.admin_requestKycDocuments as any).run(adm("compliance", { uid, message: "Please upload your NRC and a selfie." }));
    expect((await db.doc(`users/${uid}`).get()).get("kycStatus")).toBe("DOCUMENTS_REQUESTED");
    await (A.auth_submitKyc as any).run({ data: { documents: { idFront: `kyc/${uid}/idFront-1.jpg`, portrait: `kyc/${uid}/portrait-1.jpg` } }, auth: { uid, token: { role: "SELLER" } }, rawRequest: {} });
    expect((await db.doc(`kycQueue/${uid}`).get()).data()).toMatchObject({ status: "PENDING", documents: ["idFront", "portrait"] });
    expect((await db.doc(`users/${uid}`).get()).get("kycStatus")).toBe("SUBMITTED");
    await (Adm.admin_setKyc as any).run(adm("super_admin", { uid, approve: true, note: "NRC matches selfie" }));
    expect((await db.doc(`users/${uid}`).get()).data()).toMatchObject({ accountStatus: "ACTIVE", kycStatus: "VERIFIED", kycNote: "NRC matches selfie" });
    const actions = (await db.collection("auditLogs").where("target", "==", `users/${uid}`).get()).docs.map((x) => x.get("action"));
    expect(actions).toEqual(expect.arrayContaining(["kyc.view", "kyc.request_documents", "kyc.approve"]));
  });
});

describe("one phone per account without ending web sessions", () => {
  it("a phone PIN login records a new phone session id and puts it in the token; web logins don't change it", async () => {
    const A = await import("../src/auth");
    const { db } = await import("../src/config");
    const { getAuth } = await import("firebase-admin/auth");
    const uid = `sess_${Date.now().toString(36)}`, msisdn = `+26097${String(Date.now()).slice(-7)}`;
    const bcrypt = (await import("bcryptjs")).default;
    await db.doc(`users/${uid}`).set({ role: "BUYER", fullName: "Session Test", msisdn, accountStatus: "ACTIVE" });
    await db.doc(`users/${uid}/private/security`).set({ pinHash: await bcrypt.hash("482915", 4), failedPinAttempts: 0 });
    await db.doc(`msisdnIndex/${msisdn}`).set({ uid, role: "BUYER" });
    const login = (surface?: string) => (A.auth_loginWithPin as any).run({ data: { msisdn, pin: "482915", ...(surface ? { surface } : {}) }, rawRequest: { ip: "1.1.1.1", headers: {} } });
    await login();
    const before = (await getAuth().getUser(uid)).tokensValidAfterTime;
    const s1 = (await db.doc(`users/${uid}`).get()).get("phoneSession.sid");
    expect(s1).toMatch(/^[A-Za-z0-9_-]{16}$/);
    await login("business_web");
    expect((await db.doc(`users/${uid}`).get()).get("phoneSession.sid")).toBe(s1); // web login doesn't replace the phone
    await login();
    expect((await db.doc(`users/${uid}`).get()).get("phoneSession.sid")).not.toBe(s1); // another phone replaces it
    expect((await getAuth().getUser(uid)).tokensValidAfterTime).toBe(before); // nobody's web session was ended
  });
});
