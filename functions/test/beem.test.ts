import { beforeEach, describe, expect, it } from "vitest";
import { authHeader, cleanMsisdn, maskMsisdn, type BeemConfig } from "../src/beem/beem.config";
import { _setTransport } from "../src/beem/beem.http";
import { BeemOtpService } from "../src/beem/beem-otp.service";
import { BeemSmsService } from "../src/beem/beem-sms.service";
import { checkBeemHealth } from "../src/beem/beem-health.service";
import { memoryStore } from "../src/beem/beem.store";
import { SMS_TEMPLATES } from "../src/beem/sms-templates";

const cfg: BeemConfig = { apiKey: "k", secretKey: "s", appId: 226405, senderId: "Mabala", appName: "Selonachipa", application: "selonachipa",
  otpBaseUrl: "https://apiotp.beem.africa/v1", smsBaseUrl: "https://apisms.beem.africa/v1", balanceUrl: "https://apisms.beem.africa/public/v1/vendors/balance",
  countryCodes: ["260"], healthMode: "probe", healthMsisdn: "", otpPrimary: "otp" }; // these tests cover the Beem OTP route; SMS-first is tested below
type Call = { url: string; body: any; auth: string };
let calls: Call[] = [];
function transport(responder: (url: string, body: any) => { status: number; json?: unknown } | "network") {
  calls = [];
  _setTransport((async (url: any, init: any) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), body, auth: init.headers.Authorization });
    const r = responder(String(url), body);
    if (r === "network") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status });
  }) as typeof fetch, async () => undefined);
}

describe("number handling", () => {
  it("cleans and validates Zambian numbers", () => {
    expect(cleanMsisdn("+260 977-001 001")).toBe("260977001001");
    expect(cleanMsisdn("0977001001")).toBe("260977001001");
    expect(cleanMsisdn("260955123456")).toBe("260955123456");
    expect(cleanMsisdn("260211123456")).toBeNull(); // landline
    expect(cleanMsisdn("26097700100")).toBeNull();  // 11 digits
    expect(cleanMsisdn("abc")).toBeNull();
  });
  it("masks first 6 and last 3 digits", () => { expect(maskMsisdn("260977001001")).toBe("260977***001"); });
  it("builds Basic auth from key:secret", () => { expect(authHeader({ apiKey: "a", secretKey: "b" })).toBe(`Basic ${Buffer.from("a:b").toString("base64")}`); });
});

describe("OTP request / verify", () => {
  let store: ReturnType<typeof memoryStore>; let svc: BeemOtpService;
  beforeEach(() => { store = memoryStore(); svc = new BeemOtpService(store, () => cfg); });

  it("sends {appId, msisdn} and returns pinId (never the PIN)", async () => {
    transport(() => ({ status: 200, json: { data: { pinId: "pin-1", message: { code: 100, message: "SMS sent successfully" } } } }));
    const r = await svc.request("0977 001 001", "signup", { ip: "1.2.3.4" });
    expect(r).toEqual({ success: true, pinId: "pin-1", expiresInSeconds: 300, resendAfterSeconds: 60, msisdn: "260977001001" });
    expect(calls[0].url).toBe("https://apiotp.beem.africa/v1/request");
    expect(calls[0].body).toEqual({ appId: 226405, msisdn: "260977001001" });
    expect(calls[0].auth).toBe(authHeader(cfg));
    expect(store.otp[0]).toMatchObject({ event_type: "OTP_REQUESTED", success: true, pin_id: "pin-1", app_context: "signup", ip_address: "1.2.3.4" });
  });
  it("rejects invalid numbers before calling Beem", async () => {
    transport(() => ({ status: 200 }));
    const r = await svc.request("12345", "signup");
    expect(r.success).toBe(false); expect(calls).toHaveLength(0);
    if (!r.success) expect(r.message).toBe("That number is not valid. Please check and try again.");
  });
  /** Moves the stored code past the 60-second resend window, as if the user waited before tapping Resend. */
  const age = (m: string, seconds: number) => { const x = store.sessions.get(m); if (x) x.requestedAt -= seconds * 1000; };
  it("allows 3 SMS per number per 10 minutes and says how long to wait", async () => {
    let n = 0; transport(() => ({ status: 200, json: { data: { pinId: `p${++n}`, message: { code: 100 } } } }));
    for (let i = 0; i < 3; i++) { expect((await svc.request("260977001001", "signup")).success).toBe(true); age("260977001001", 61); }
    const r = await svc.request("260977001001", "signup");
    expect(r.success).toBe(false); if (!r.success) { expect(r.reason).toBe("rate_limited"); expect(r.message).toMatch(/Try again in \d+ minutes?\./); expect(r.retryAfterSeconds).toBeGreaterThan(0); }
    expect(calls).toHaveLength(3);
  });
  it("opening the screen again within 60 s reuses the code instead of sending another SMS", async () => {
    transport(() => ({ status: 200, json: { data: { pinId: "p1", message: { code: 100 } } } }));
    const a = await svc.request("260977001001", "signup");
    const b = await svc.request("260977001001", "signup");
    const c = await svc.request("260977001001", "signup");
    expect(calls).toHaveLength(1);
    expect(b.success && b.pinId).toBe("p1"); expect(b.success && b.reused).toBe(true); expect(c.success && c.resendAfterSeconds).toBeLessThanOrEqual(60); expect(c.success && c.expiresInSeconds).toBeGreaterThan(200);
    expect(a.success && a.reused).toBeFalsy();
  });
  it("sends a fresh SMS once the resend window has passed", async () => {
    let n = 0; transport(() => ({ status: 200, json: { data: { pinId: `p${++n}`, message: { code: 100 } } } }));
    await svc.request("260977001001", "signup"); age("260977001001", 61);
    const r = await svc.request("260977001001", "signup");
    // a resend switches route: Beem OTP first time → our own code by Beem SMS now
    expect(r.success && r.pinId).toMatch(/^local-/); expect(calls).toHaveLength(2); expect(calls[1].url).toContain("apisms");
  });
  it("failed sends don't use up the number's allowance", async () => {
    transport(() => ({ status: 200, json: { data: { message: { code: 101, message: "Failed to send SMS" } } } }));
    for (let i = 0; i < 5; i++) expect((await svc.request("260977001001", "signup")).success).toBe(false);
    transport(() => ({ status: 200, json: { data: { pinId: "ok", message: { code: 100 } } } }));
    const r = await svc.request("260977001001", "signup");
    expect(r.success).toBe(true);
  });
  it("maps Beem error codes to user messages", async () => {
    transport(() => ({ status: 200, json: { data: { message: { code: 101, message: "Failed to send SMS" } } } }));
    const r = await svc.request("260977001001", "signup");
    expect(r.success).toBe(false); if (!r.success) { expect(r.beemCode).toBe(101); expect(r.message).toMatch(/couldn't send an SMS/); }
  });
  it("retries once on network failure, never on auth errors", async () => {
    transport(() => "network");
    expect((await svc.request("260977001001", "signup")).success).toBe(false);
    expect(calls.filter((c) => c.url.endsWith("/request"))).toHaveLength(2); // retried once (the SMS fallback also tried, and also failed)
    transport(() => ({ status: 401, json: {} }));
    const r = await svc.request("260966001001", "signup");
    expect(calls).toHaveLength(1); if (!r.success) expect(r.reason).toBe("auth");
  });
  it("verifies only the pinId issued to that number, then 117 marks it verified", async () => {
    transport(() => ({ status: 200, json: { data: { pinId: "pin-A", message: { code: 100 } } } }));
    await svc.request("260977001001", "signup");
    transport(() => ({ status: 200, json: { data: { message: { code: 117, message: "Valid Pin" } } } }));
    const hijack = await svc.verify("pin-OTHER", "241663", "260977001001");
    expect(hijack.success).toBe(false); expect(calls).toHaveLength(0);
    const ok = await svc.verify("pin-A", "241663", "0977001001");
    expect(ok.success).toBe(true);
    expect(calls[0].body).toEqual({ pinId: "pin-A", pin: "241663" });
    expect(store.sessions.get("260977001001")?.verified).toBe(true);
    expect(store.otp.at(-1)).toMatchObject({ event_type: "OTP_VERIFIED", beem_code: 117, success: true });
    expect(JSON.stringify(store.otp)).not.toContain("241663");
  });
  it.each([[114, /incorrect/], [115, /expired/], [116, /Too many/], [113, /restart/], [118, /already been used/]])("code %i → clear message", async (code, re) => {
    transport(() => ({ status: 200, json: { data: { pinId: "p", message: { code: 100 } } } }));
    await svc.request("260977001001", "signup");
    transport(() => ({ status: 200, json: { data: { message: { code } } } }));
    const r = await svc.verify("p", "111111", "260977001001");
    expect(r.success).toBe(false); if (!r.success) expect(r.message).toMatch(re);
  });
});

describe("transactional SMS", () => {
  it("posts Beem's send body and logs it", async () => {
    const store = memoryStore(); const sms = new BeemSmsService(store, () => cfg);
    transport(() => ({ status: 200, json: { successful: true, code: 100, message: "Message Submitted Successfully" } }));
    const r = await sms.sendTemplate("PARCEL_COLLECTED", "+260977001001", ["Chanda", "PCL-1"], "PCL-1");
    expect(r.success).toBe(true);
    expect(calls[0].url).toBe("https://apisms.beem.africa/v1/send");
    expect(calls[0].body).toEqual({ source_addr: "Mabala", schedule_time: "", encoding: 0, message: SMS_TEMPLATES.PARCEL_COLLECTED("Chanda", "PCL-1"),
      recipients: [{ recipient_id: 1, dest_addr: "260977001001" }] });
    expect(store.sms[0]).toMatchObject({ event_type: "PARCEL_COLLECTED", reference_id: "PCL-1", application: "selonachipa", success: true, beem_code: 100 });
  });
  it("masks delivery codes in sms_logs", async () => {
    const store = memoryStore(); const sms = new BeemSmsService(store, () => cfg);
    transport(() => ({ status: 200, json: { successful: true, code: 100 } }));
    await sms.send({ to: "260977001001", message: SMS_TEMPLATES.DELIVERY_CODE("48213", "parcel PCL-1", 15), eventType: "DELIVERY_CODE" });
    expect(store.sms[0].message_body).not.toContain("48213");
  });
});

describe("fallback: Beem OTP can't send, so the code goes through Beem SMS", () => {
  let store: ReturnType<typeof memoryStore>, svc: BeemOtpService, texts: { to: string; text: string }[];
  beforeEach(() => {
    store = memoryStore(); texts = [];
    svc = new BeemOtpService(store, () => ({ ...cfg, appHash: "iG9m3JgxsP3" }), async (to, text) => { texts.push({ to, text }); return { success: true }; });
  });
  const code = () => /code is (\d{6})/.exec(texts.at(-1)!.text)![1];
  it.each([[{ status: 403, json: { data: { message: { code: 101, message: "Failed to send SMS" } } } }, "101"],
    [{ status: 200, json: { data: { message: { code: 100 } } } }, "100 without a pinId"],
    [{ status: 403, json: { data: { message: { code: 106 } } } }, "106 application not found"],
    ["network", "network"]] as const)("%s (%s) → code sent by SMS, ending with the app hash", async (reply) => {
    transport(() => reply as any);
    const r = await svc.request("260977001001", "signup");
    expect(r.success).toBe(true); if (r.success) { expect(r.pinId).toMatch(/^local-/); expect(r.expiresInSeconds).toBe(600); expect(r.resendAfterSeconds).toBe(60); }
    expect(texts).toHaveLength(1); expect(texts[0].to).toBe("260977001001");
    expect(texts[0].text).toMatch(/^Your Selonachipa verification code is \d{6}\. It expires in 10 minutes\./);
    expect(texts[0].text.endsWith("\n\niG9m3JgxsP3")).toBe(true);
    expect(JSON.stringify(store.otp)).not.toContain(code());
    expect(store.otp.at(-1)).toMatchObject({ success: true, beem_message: "Sent via Beem SMS" });
  });
  it("invalid numbers and bad keys don't fall back", async () => {
    transport(() => ({ status: 403, json: { data: { message: { code: 102 } } } }));
    expect((await svc.request("260977001001", "signup")).success).toBe(false);
    transport(() => ({ status: 401, json: {} }));
    expect((await svc.request("260966001001", "signup")).success).toBe(false);
    expect(texts).toHaveLength(0);
  });
  it("the fallback code verifies; wrong codes count; 3 wrong attempts lock it", async () => {
    transport(() => ({ status: 403, json: { data: { message: { code: 101 } } } }));
    const r = await svc.request("260977001001", "signup"); const pinId = r.success ? r.pinId : "";
    const good = code(), bad = good === "000000" ? "111111" : "000000";
    expect((await svc.verify(pinId, bad, "260977001001")).success).toBe(false);
    const ok = await svc.verify(pinId, good, "260977001001");
    expect(ok.success).toBe(true);
    const again = await svc.verify(pinId, good, "260977001001");
    expect(again.success).toBe(false); if (!again.success) expect(again.message).toMatch(/already been used/);
    await svc.request("260966001001", "signup"); const p2 = store.sessions.get("260966001001")!.pinId;
    const g2 = code(), b2 = g2 === "000000" ? "111111" : "000000";
    await svc.verify(p2, b2, "260966001001"); await svc.verify(p2, b2, "260966001001");
    const locked = await svc.verify(p2, b2, "260966001001");
    expect(locked.success).toBe(false); if (!locked.success) expect(locked.message).toMatch(/Too many/);
    const late = await svc.verify(p2, g2, "260966001001");
    expect(late.success).toBe(false);
  });
  it("an expired fallback code is refused", async () => {
    transport(() => ({ status: 403, json: { data: { message: { code: 101 } } } }));
    await svc.request("260977001001", "signup");
    const s = store.sessions.get("260977001001")!; s.codeExpiresAt = Date.now() - 1;
    const r = await svc.verify(s.pinId, code(), "260977001001");
    expect(r.success).toBe(false); if (!r.success) expect(r.message).toMatch(/expired/);
  });
  it("the code survives a store that stamps its own TTL on expiresAt (as Firestore does)", async () => {
    const mem = memoryStore();
    const ttlStore = { ...mem, async saveSession(x: any) { await mem.saveSession({ ...x, expiresAt: { seconds: 1, nanoseconds: 0 } }); } } as typeof mem;
    const sms: string[] = [];
    const s2 = new BeemOtpService(ttlStore, () => cfg, async (_to, text) => { sms.push(text); return { success: true }; });
    transport(() => ({ status: 403, json: { data: { message: { code: 101 } } } }));
    const r = await s2.request("260977001001", "signup");
    const pin = /code is (\d{6})/.exec(sms[0])![1];
    const ok = await s2.verify(r.success ? r.pinId : "", pin, "260977001001");
    expect(ok.success).toBe(true);
  });
  it("if the SMS also fails, the user gets a clear retry message and the attempt doesn't count", async () => {
    const failing = new BeemOtpService(store, () => cfg, async () => ({ success: false, error: "rejected" }));
    transport(() => ({ status: 403, json: { data: { message: { code: 101 } } } }));
    for (let i = 0; i < 4; i++) { const r = await failing.request("260977001001", "signup"); expect(r.success).toBe(false); if (!r.success) expect(r.reason).toBe("sms_failed"); }
    expect(store.otp.at(-1)?.error_detail).toMatch(/OTP service fallback.*SMS failed: rejected/);
  });
});
describe("Beem answer codes arrive with HTTP 403 (as production does)", () => {
  let store: ReturnType<typeof memoryStore>, svc: BeemOtpService;
  beforeEach(() => { store = memoryStore(); svc = new BeemOtpService(store, () => cfg); });
  it("request: 403 + code 102 → invalid number message, not 'unavailable'", async () => {
    transport(() => ({ status: 403, json: { data: { message: { code: 102, message: "Invalid phone number" } } } }));
    const r = await svc.request("260977001001", "signup");
    expect(r.success).toBe(false); if (!r.success) { expect(r.reason).toBe("beem_102"); expect(r.message).toMatch(/not valid/); }
  });
  it.each([[114, /incorrect/], [115, /expired/], [116, /Too many/]])("verify: 403 + code %i → the PIN message", async (code, re) => {
    transport(() => ({ status: 200, json: { data: { pinId: "p", message: { code: 100 } } } }));
    await svc.request("260977001001", "signup");
    transport(() => ({ status: 403, json: { data: { message: { code } } } }));
    const r = await svc.verify("p", "111111", "260977001001");
    expect(r.success).toBe(false); if (!r.success) { expect(r.reason).toBe(`beem_${code}`); expect(r.message).toMatch(re); }
  });
  it("403 with no Beem code is still a credentials problem", async () => {
    transport(() => ({ status: 403, json: { error: "Forbidden" } }));
    const r = await svc.request("260977001001", "signup");
    expect(r.success).toBe(false); if (!r.success) expect(r.reason).toBe("auth");
  });
  it("health probe: 403 + 102 → LIVE; 403 + 106 → Application not found", async () => {
    transport((url) => url.includes("balance") ? { status: 200, json: { data: { credit_balance: 846 } } } : { status: 403, json: { data: { message: { code: 102 } } } });
    const h = await checkBeemHealth(() => cfg);
    expect(h.state).toBe("LIVE"); expect(h.credentials.ok).toBe(true);
    transport((url) => url.includes("balance") ? { status: 200, json: { data: { credit_balance: 846 } } } : { status: 403, json: { data: { message: { code: 106 } } } });
    const g = await checkBeemHealth(() => cfg);
    expect(g.state).toBe("CONFIG_ERROR"); expect(g.otp.detail).toMatch(/^Application not found/);
  });
});
describe("health check", () => {
  it("probe mode: 102 on a dummy number + balance OK → LIVE, no SMS sent", async () => {
    transport((url) => url.includes("balance") ? { status: 200, json: { data: { credit_balance: 950 } } } : { status: 200, json: { data: { message: { code: 102 } } } });
    const h = await checkBeemHealth(() => cfg);
    expect(h.state).toBe("LIVE"); expect(h.balance).toBe(950);
    expect(calls.find((c) => c.url.endsWith("/request"))?.body.msisdn).toBe("260000000000");
  });
  it("401 → CONFIG ERROR, 107 → CONFIG ERROR, network → OFFLINE", async () => {
    transport(() => ({ status: 401, json: {} }));
    expect((await checkBeemHealth(() => cfg)).state).toBe("CONFIG_ERROR");
    transport((url) => url.includes("balance") ? { status: 200, json: { data: { credit_balance: 5 } } } : { status: 200, json: { data: { message: { code: 107 } } } });
    const h = await checkBeemHealth(() => cfg); expect(h.state).toBe("CONFIG_ERROR"); expect(h.otp.detail).toBe("Application inactive");
    transport(() => "network");
    expect((await checkBeemHealth(() => cfg)).state).toBe("OFFLINE");
  });
});

import { appHashes, localOtpText } from "../src/beem/beem-otp.service";
describe("SMS auto-read hashes across signing keys", () => {
  it("puts both hashes on the last line and stays one SMS", () => {
    expect(appHashes("e27Mp0YhnTV, iG9m3JgxsP3")).toEqual(["e27Mp0YhnTV", "iG9m3JgxsP3"]);
    expect(appHashes("bad,")).toEqual([]);
    const t = localOtpText("123456", "e27Mp0YhnTV,iG9m3JgxsP3");
    expect(t.endsWith("\n\ne27Mp0YhnTV iG9m3JgxsP3")).toBe(true);
    expect(t.length).toBeLessThanOrEqual(160);
  });
});

describe("OTP routes: SMS first, resend switches route", () => {
  const smsCfg = { ...cfg, otpPrimary: "sms" as const, appHash: "e27Mp0YhnTV" };
  it("the first code goes by Beem SMS with the app hash; Beem's OTP service isn't called", async () => {
    const store = memoryStore(); const texts: { to: string; text: string }[] = [];
    transport(() => ({ status: 200, json: { data: { pinId: "p-1", message: { code: 100 } } } }));
    const svc = new BeemOtpService(store, () => smsCfg, async (to, text) => { texts.push({ to, text }); return { success: true }; });
    const r = await svc.request("0961665483", "signup");
    expect(r.success).toBe(true);
    expect(texts).toHaveLength(1);
    expect(texts[0].to).toBe("260961665483");
    expect(texts[0].text).toMatch(/verification code is \d{6}/); expect(texts[0].text).toMatch(/e27Mp0YhnTV$/);
    expect(calls.filter((c) => c.url.includes("apiotp"))).toHaveLength(0);
    const code = /code is (\d{6})/.exec(texts[0].text)![1];
    expect((await svc.verify((r as any).pinId, code, "0961665483")).success).toBe(true);
  });
  it("resend after a minute uses Beem's OTP service; the next resend goes back to SMS", async () => {
    const store = memoryStore(); const texts: string[] = [];
    transport(() => ({ status: 200, json: { data: { pinId: "p-otp", message: { code: 100 } } } }));
    const svc = new BeemOtpService(store, () => smsCfg, async (_to, text) => { texts.push(text); return { success: true }; });
    await svc.request("0961665483", "signup");
    const s1 = await store.getSession("260961665483"); await store.saveSession({ ...s1!, requestedAt: Date.now() - 61_000 });
    const r2 = await svc.request("0961665483", "signup");
    expect((r2 as any).pinId).toBe("p-otp"); expect(calls.some((c) => c.url.includes("apiotp"))).toBe(true); expect(texts).toHaveLength(1);
    const s2 = await store.getSession("260961665483"); await store.saveSession({ ...s2!, requestedAt: Date.now() - 61_000 });
    const r3 = await svc.request("0961665483", "signup");
    expect(String((r3 as any).pinId)).toMatch(/^local-/); expect(texts).toHaveLength(2);
  });
  it("if SMS fails, Beem's OTP service still sends a code", async () => {
    const store = memoryStore();
    transport(() => ({ status: 200, json: { data: { pinId: "p-2", message: { code: 100 } } } }));
    const svc = new BeemOtpService(store, () => smsCfg, async () => ({ success: false, error: "rejected" }));
    const r = await svc.request("0977001001", "signup");
    expect(r).toMatchObject({ success: true, pinId: "p-2" });
  });
});

describe("delivery check: an SMS code the network didn't deliver is followed by a backup through Beem OTP", () => {
  let store: ReturnType<typeof memoryStore>, svc: BeemOtpService, texts: string[];
  const smsCfg = { ...cfg, otpPrimary: "sms" as const, dlrUrl: "https://dlrapi.beem.africa/public/v1/delivery-reports" };
  beforeEach(() => {
    store = memoryStore(); texts = [];
    svc = new BeemOtpService(store, () => smsCfg, async (_to, text) => { texts.push(text); return { success: true, requestId: "9001", provider: "beem" }; }, { routes: async () => [] });
  });
  const later = (s: number) => Date.now() + s * 1000;
  const dlr = (status: string) => (url: string) => url.includes("delivery-reports") ? { status: 200, json: [{ dest_addr: "260961665483", request_id: 9001, status }] }
    : url.endsWith("/request") ? { status: 200, json: { data: { pinId: "beem-pin-7", message: { code: 100, message: "SMS sent successfully" } } } }
    : url.endsWith("/verify") ? { status: 200, json: { data: { message: { code: 117, message: "Valid Pin" } } } } : { status: 404 };

  it("undelivered → backup code by Beem OTP; the app's pinId accepts the backup code", async () => {
    transport(dlr("UNDELIVERED"));
    const r = await svc.request("0961665483", "rider"); const pinId = r.success ? r.pinId : "";
    expect(store.sessions.get("260961665483")).toMatchObject({ watch: true, smsRequestId: "9001", sentVia: "beem" });
    expect(await svc.checkDelivery(later(10))).toMatchObject({ checked: 0 }); // too early to ask
    expect(await svc.checkDelivery(later(40))).toMatchObject({ checked: 1, backups: 1 });
    expect(calls.map((c) => c.url.split("?")[0].split("/").at(-1))).toEqual(["delivery-reports", "request"]);
    expect(calls[0].url).toContain("request_id=9001");
    expect(calls[1].body).toEqual({ appId: 226405, msisdn: "260961665483" });
    expect(store.sessions.get("260961665483")).toMatchObject({ backupPinId: "beem-pin-7", watch: false, delivery: "failed", pinId });
    const v = await svc.verify(pinId, "482913", "260961665483");
    expect(v.success).toBe(true);
    expect(calls.at(-1)!.body).toEqual({ pinId: "beem-pin-7", pin: "482913" });
    expect(await svc.checkDelivery(later(120))).toMatchObject({ checked: 0, backups: 0 }); // nothing more to watch
  });
  it("delivered → no backup; the SMS code still verifies without calling Beem", async () => {
    transport(dlr("DELIVERED"));
    const r = await svc.request("0961665483", "rider"); const pinId = r.success ? r.pinId : "";
    expect(await svc.checkDelivery(later(40))).toMatchObject({ delivered: 1, backups: 0 });
    expect(store.sessions.get("260961665483")).toMatchObject({ watch: false, delivery: "delivered", backupPinId: null });
    const n = calls.length;
    expect((await svc.verify(pinId, /code is (\d{6})/.exec(texts[0])![1], "260961665483")).success).toBe(true);
    expect(calls.length).toBe(n);
  });
  it("no report yet → waits, then sends the backup after 90 s; the original SMS code keeps working too", async () => {
    transport(dlr("PENDING"));
    const r = await svc.request("0961665483", "rider"); const pinId = r.success ? r.pinId : "";
    expect(await svc.checkDelivery(later(45))).toMatchObject({ backups: 0 });
    expect(store.sessions.get("260961665483")!.watch).toBe(true);
    expect(await svc.checkDelivery(later(95))).toMatchObject({ backups: 1 });
    expect(store.otp.at(-1)).toMatchObject({ success: true, error_detail: expect.stringMatching(/no delivery confirmation/) });
    expect((await svc.verify(pinId, /code is (\d{6})/.exec(texts[0])![1], "260961665483")).success).toBe(true);
  });
  it("a code already entered is never followed by a backup", async () => {
    transport(dlr("PENDING"));
    const r = await svc.request("0961665483", "rider"); const pinId = r.success ? r.pinId : "";
    await svc.verify(pinId, /code is (\d{6})/.exec(texts[0])![1], "260961665483");
    expect(await svc.checkDelivery(later(200))).toMatchObject({ backups: 0 });
    expect(calls.some((c) => c.url.endsWith("/request"))).toBe(false);
  });
  it("wrong codes are still refused when a backup exists", async () => {
    transport((url) => url.endsWith("/verify") ? { status: 403, json: { data: { message: { code: 114, message: "Incorrect Pin" } } } } : dlr("UNDELIVERED")(url));
    const r = await svc.request("0961665483", "rider"); const pinId = r.success ? r.pinId : "";
    await svc.checkDelivery(later(40));
    const good = /code is (\d{6})/.exec(texts[0])![1], bad = good === "000000" ? "111111" : "000000";
    const v = await svc.verify(pinId, bad, "260961665483");
    expect(v.success).toBe(false); if (!v.success) expect(v.message).toMatch(/incorrect/i);
  });
  it("maps Beem delivery statuses", async () => {
    const { dlrState } = await import("../src/beem/beem-otp.service");
    expect(["DELIVERED", "Delivered", "DELIVRD"].map(dlrState)).toEqual(["delivered", "delivered", "delivered"]);
    expect(["UNDELIVERED", "REJECTED", "EXPIRED", "FAILED"].map(dlrState)).toEqual(["failed", "failed", "failed", "failed"]);
    expect(["PENDING", "", "SENT", "ACCEPTED"].map(dlrState)).toEqual(["pending", "pending", "pending", "pending"]);
  });
});

describe("an undelivered code is re-sent unchanged through the next SMS route before falling back to Beem OTP", () => {
  let store: ReturnType<typeof memoryStore>, svc: BeemOtpService, texts: string[], sent: { route: string; text: string }[], failRoute: string | null;
  const smsCfg = { ...cfg, otpPrimary: "sms" as const, dlrUrl: "https://dlrapi.beem.africa/public/v1/delivery-reports", appHash: "iG9m3JgxsP3" };
  const route = (id: string, label: string) => ({ id, label, send: async (_to: string, text: string) => { sent.push({ route: id, text }); return id === failRoute ? { ok: false, error: "HTTP 500" } : { ok: true, requestId: `${id}-req` }; } });
  beforeEach(() => {
    store = memoryStore(); texts = []; sent = []; failRoute = null;
    svc = new BeemOtpService(store, () => smsCfg, async (_to, text) => { texts.push(text); return { success: true, requestId: "9001", provider: "beem", routeId: "env" }; },
      { routes: async () => [route("env", "Beem"), route("zamtel", "Zamtel Bulk SMS"), route("env:INFO", "Beem (INFO)")], seal: (x) => `sealed:${[...x].reverse().join("")}`, open: (x) => [...x.slice(7)].reverse().join("") });
    transport((url) => url.includes("delivery-reports") ? { status: 200, json: [{ dest_addr: "260964558430", status: "UNDELIVERED" }] }
      : url.endsWith("/request") ? { status: 400, json: { data: { message: { code: 101, message: "Failed to send SMS" } } } } : { status: 404 });
  });
  const later = (s: number) => Date.now() + s * 1000;
  const first = () => /code is (\d{6})/.exec(texts[0])![1];

  it("same code (with the auto-fill hash) goes through the other provider; the code is never stored in clear", async () => {
    const r = await svc.request("0964558430", "rider"); const pinId = r.success ? r.pinId : "";
    const sess = store.sessions.get("260964558430")!;
    expect(sess.codeEnc).toMatch(/^sealed:/); expect(JSON.stringify(sess)).not.toContain(first());
    expect(await svc.checkDelivery(later(35))).toMatchObject({ resends: 1, backups: 0 });
    expect(sent).toEqual([{ route: "zamtel", text: texts[0] }]); // Beem (already used) skipped
    expect(sent[0].text.endsWith("iG9m3JgxsP3")).toBe(true);
    expect(store.sessions.get("260964558430")).toMatchObject({ sentVia: "Zamtel Bulk SMS", smsRequestId: "zamtel-req", watch: true, routesTried: ["env", "zamtel"] });
    expect(store.otp.at(-1)).toMatchObject({ success: true, beem_message: "Same code re-sent via Zamtel Bulk SMS (request zamtel-req)" });
    expect((await svc.verify(pinId, first(), "260964558430")).success).toBe(true);
  });
  it("walks the routes (a failing one is skipped), then Beem OTP; the user's code stays the same throughout", async () => {
    failRoute = "zamtel";
    await svc.request("0964558430", "rider");
    expect(await svc.checkDelivery(later(35))).toMatchObject({ resends: 1 });
    expect(sent.map((x) => x.route)).toEqual(["zamtel", "env:INFO"]);
    expect(new Set(sent.map((x) => /code is (\d{6})/.exec(x.text)![1]))).toEqual(new Set([first()]));
    // INFO route also undelivered 35 s later → nothing left by SMS → Beem OTP (which fails 101 here, and is logged)
    expect(await svc.checkDelivery(later(75))).toMatchObject({ resends: 0, backups: 0 });
    expect(calls.filter((c) => c.url.endsWith("/request"))).toHaveLength(1);
    expect(store.otp.at(-1)!.error_detail).toMatch(/backup via Beem OTP failed .*Beem \(INFO\)/);
    expect(store.sessions.get("260964558430")!.watch).toBe(false);
  });
});
