/** Switching payment and SMS providers from the back office (emulator): routing, failover, payouts, webhooks. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "k"; process.env.LIPILA_CALLBACK_URL = "https://x.test/cb"; process.env.LIPILA_WEBHOOK_SECRET = "whsec_dGVzdA==";
import { createHmac } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore; let A: typeof import("../src/rails/admin"); let R: typeof import("../src/rails/payments"); let S: typeof import("../src/rails/sms");
let L: typeof import("../src/lipila"); let ST: typeof import("../src/rails/store");
const admin = (fn: any, data: unknown, role = "super_admin") => fn.run({ data, auth: { uid: "adm", token: { admin: role, email: "boss@selo.test" } }, rawRequest: {} });
const calls: { url: string; body: any; headers: any }[] = [];
let jabuDown = false, lipilaDown = false;
const transport = (async (url: any, init: any) => {
  const u = String(url); const body = init?.body ? JSON.parse(init.body) : null; calls.push({ url: u, body, headers: init?.headers });
  if (u.startsWith("https://api.jabu.test")) {
    if (jabuDown) throw new TypeError("fetch failed");
    if (u.includes("/sms")) return new Response(JSON.stringify({ sent: true }), { status: 200 });
    if (u.includes("/lookup")) return new Response(JSON.stringify({ holder: { name: "MWILA BANDA" } }), { status: 200 });
    return new Response(JSON.stringify({ result: { status: "PENDING", txId: "J-1" } }), { status: 200 });
  }
  if (lipilaDown) return new Response("{}", { status: 503 });
  return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 });
}) as typeof fetch;
let jabu = "", sms2 = "";

beforeAll(async () => {
  db = (await import("../src/config")).db;
  A = await import("../src/rails/admin"); R = await import("../src/rails/payments"); S = await import("../src/rails/sms"); L = await import("../src/lipila"); ST = await import("../src/rails/store");
  R._setRailsTransport(transport); S._setSmsRailTransport(transport); L._setLipilaTransport(transport, async () => undefined);
});

describe("payment providers", () => {
  it("adds Jabu Wallet as a generic provider; secrets are stored encrypted and only a hint is shown", async () => {
    await expect(admin(A.admin_railsProviderSave, { kind: "payments", type: "generic_rest", name: "Jabu Wallet", config: { baseUrl: "https://api.jabu.test/v1" }, reason: "Adding Jabu" }))
      .rejects.toThrow(/collection endpoint/);
    await expect(admin(A.admin_railsProviderSave, { kind: "payments", type: "generic_rest", name: "Jabu", config: { baseUrl: "https://api.jabu.test", ops: { collect: { path: "/c" } } }, reason: "x" }, "operations"))
      .rejects.toThrow();
    jabu = (await admin(A.admin_railsProviderSave, { kind: "payments", type: "generic_rest", name: "Jabu Wallet", reason: "Second payment rail",
      config: { baseUrl: "https://api.jabu.test/v1", auth: { type: "bearer" }, msisdnFormat: "0", amountUnit: "kwacha", variables: { walletId: "MERCH-42" },
        statusMap: { success: ["SUCCESS"], failed: ["FAILED"] },
        ops: { collect: { path: "/collections", body: { ref: "{{reference}}", amount: "{{amount}}", phone: "{{msisdn}}", wallet: "{{var.walletId}}", callback: "{{callbackUrl}}" }, statusPath: "result.status", idPath: "result.txId" },
          disburse: { path: "/payouts", body: { ref: "{{reference}}", amount: "{{amount}}", phone: "{{msisdn}}" }, statusPath: "result.status" },
          lookup: { path: "/lookup", body: { phone: "{{msisdn}}" }, namePath: "holder.name" } },
        webhook: { referencePath: "payment.ref", statusPath: "payment.state", identifierPath: "payment.id", signature: { type: "hmac_sha256_hex", header: "x-jabu-signature" } } },
      secrets: { apiKey: "jabu_live_ABCDEF123456", webhookSecret: "hooksecret" } })).id;
    const d = (await db.doc(`railProviders/${jabu}`).get()).data()!;
    expect(JSON.stringify(d)).not.toContain("jabu_live_ABCDEF123456");
    expect(d.secretHints.apiKey).toBe("jabu…3456");
    const o = await admin(A.admin_railsOverview, {}, "operations");
    expect(o.routes.payments.active).toBe("env");
    expect(o.providers.find((p: any) => p.id === jabu).webhookUrl).toContain(`/payments_webhook/${jabu}`);
  });
  it("one active provider at a time: switching to Jabu sends collections there, in Jabu's format", async () => {
    await expect(admin(A.admin_railsSetRoute, { kind: "payments", active: jabu, backup: jabu, reason: "switching" })).rejects.toThrow(/different provider/);
    await admin(A.admin_railsSetRoute, { kind: "payments", active: jabu, backup: "env", reason: "Move to Jabu, Lipila as backup" });
    calls.length = 0;
    const r = await L.lipila.collect("SELO-COL-ord1", 2550, "+260977001001", "Order ord1");
    expect(r).toMatchObject({ ok: true, identifier: "J-1" });
    expect(calls[0].url).toBe("https://api.jabu.test/v1/collections");
    expect(calls[0].body).toEqual({ ref: "SELO-COL-ord1", amount: 25.5, phone: "0977001001", wallet: "MERCH-42", callback: expect.stringContaining(`/payments_webhook/${jabu}`) });
    expect(calls[0].headers.authorization).toBe("Bearer jabu_live_ABCDEF123456");
    expect((await db.doc("railsTx/SELO-COL-ord1").get()).get("providerId")).toBe(jabu);
    expect((await L.lipila.lookupDetailed("0977001001")).name).toBe("MWILA BANDA");
  });
  it("collections fail over to the backup when the active provider is down; payouts never do", async () => {
    jabuDown = true; calls.length = 0;
    const c = await L.lipila.collect("SELO-COL-ord2", 1000, "+260977001001", "Order ord2");
    expect(c.ok).toBe(true); expect(calls.map((x) => x.url)).toEqual(["https://api.jabu.test/v1/collections", "https://lipila.test/api/v1/collections/mobile-money"]);
    calls.length = 0;
    const d = await L.lipila.disburse("SELO-WD-w1", 1000, "+260977001001", "Payout");
    expect(d.ok).toBe(false); expect(calls).toHaveLength(1); // no second provider for money going out
    expect((await db.doc(`railHealth/${jabu}`).get()).get("fail")).toBeGreaterThanOrEqual(2);
    jabuDown = false;
  });
  it("Jabu's signed webhook joins the same payment pipeline; bad signatures are refused; repeats are ignored", async () => {
    const body = JSON.stringify({ payment: { ref: "SELO-COL-ord1", state: "SUCCESS", id: "J-1" } });
    const sig = createHmac("sha256", "hooksecret").update(body).digest("hex");
    const call = async (s: string) => { let code = 0; const res: any = { status: (c: number) => { code = c; return res; }, send: () => res };
      await (R.payments_webhook as any)({ method: "POST", path: `/${jabu}`, query: {}, rawBody: Buffer.from(body), body: JSON.parse(body), headers: { "x-jabu-signature": s }, get: (k: string) => (k === "x-jabu-signature" ? s : undefined), ip: "1.1.1.1" }, res); return code; };
    expect(await call("bad")).toBe(401);
    expect(await call(sig)).toBe(200);
    expect(await call(sig)).toBe(200); // duplicate acknowledged
    const ev = await db.collection("lipila_webhook_events").where("providerId", "==", jabu).get();
    expect(ev.size).toBe(1);
    expect(ev.docs[0].data()).toMatchObject({ referenceId: "SELO-COL-ord1", status: "Successful", identifier: "J-1", providerName: "Jabu Wallet" });
  });
  it("the active provider can't be disabled; switching back to Lipila is one change", async () => {
    await expect(admin(A.admin_railsProviderStatus, { id: jabu, enabled: false, reason: "pause" })).rejects.toThrow(/active provider/);
    await admin(A.admin_railsSetRoute, { kind: "payments", active: "env", backup: jabu, reason: "Back to Lipila" });
    calls.length = 0;
    await L.lipila.collect("SELO-COL-ord3", 500, "+260977001001", "x");
    expect(calls[0].url).toContain("lipila.test");
    ST.clearRailsCache();
  });
});

describe("SMS providers", () => {
  it("a second SMS gateway can be made active (its format and key are used); switching back to Beem is one change", async () => {
    sms2 = (await admin(A.admin_railsProviderSave, { kind: "sms", type: "generic_rest", name: "Jabu SMS", reason: "Backup SMS",
      config: { baseUrl: "https://api.jabu.test", senderId: "Mabala", auth: { type: "header", header: "x-api-key" }, ops: { send: { path: "/sms", body: { to: "{{to}}", text: "{{message}}", from: "{{senderId}}" }, okPath: "sent", okValues: ["true"] } } },
      secrets: { apiKey: "smskey" } })).id;
    await admin(A.admin_railsSetRoute, { kind: "sms", active: sms2, backup: null, reason: "Use Jabu SMS" });
    calls.length = 0;
    const r = await S.railSendSms({ to: "+260977001001", text: "Hello" });
    expect(r).toMatchObject({ ok: true, provider: "Jabu SMS" });
    expect(calls[0].headers["x-api-key"]).toBe("smskey"); expect(calls[0].body).toEqual({ to: "260977001001", text: "Hello", from: "Mabala" });
    expect(await S.smsRailActive()).toBe(true);
    await admin(A.admin_railsSetRoute, { kind: "sms", active: "env", backup: null, reason: "Back to Beem" });
    expect(await S.railSendSms({ to: "+260977001001", text: "Hello" })).toBeNull(); // deployment Beem handles it as before
  });
});
