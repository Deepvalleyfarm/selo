/** SMSala: text, numbers, the HTTP client, sign-up codes with SMSala active, and the length of every code message. No real SMS. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gsmParts, messageTypeFor, networkOf, nonGsm, plainText, smsName, smsalaDlr, zambianMsisdn } from "../src/smsala/text";
import { _setSmsalaTransport, smsalaDetails, smsalaSend, smsalaSenders, type SmsalaItem } from "../src/smsala/client";
import { cleanSmsalaConfig } from "../src/smsala/admin";
import { cleanAudience, cleanSettings, promoMessage, withinHours } from "../src/smsPromo/campaigns";
import { OPT_OUT_LENGTH, hasConsent, optOutText } from "../src/smsPromo/consent";
import { BeemOtpService, localOtpText, type OtpExtras } from "../src/beem/beem-otp.service";
import { _setTransport } from "../src/beem/beem.http";
import { memoryStore } from "../src/beem/beem.store";
import { beemConfig, type BeemConfig } from "../src/beem/beem.config";
import { SMS_TEMPLATES, redactBody } from "../src/beem/sms-templates";
import * as Guardian from "../src/guardian/model";

const TOKEN = "tok_test_not_real_9876";
const acct = { baseUrl: "https://api2.smsala.com", token: TOKEN };
const item = (n: number, o: Partial<SmsalaItem> = {}): SmsalaItem => ({ ref: `sm${String(n).padStart(24, "0")}`, to: `26097700100${n}`, text: `Hello ${n}`, sender: "SeloNaChipa", type: "2", ...o });
const good = (i: SmsalaItem, o = {}) => ({ MessageId: 1000 + Number(i.ref.slice(2)), OperationCode: 0, Status: "Success", DlrStatus: null, UserReferenceId: i.ref, DestinationAddress: i.to, Remarks: null, CallBackUrl: null, ...o });
let sent: { url: string; init: any; body: any }[] = [];
const answer = (f: (body: any, url: string) => Response | Promise<Response>) => { sent = []; _setSmsalaTransport((async (url: any, init: any) => { const body = JSON.parse(init.body); sent.push({ url: String(url), init, body }); return f(body, String(url)); }) as typeof fetch); };
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });

describe("numbers and text", () => {
  it("accepts all six prefixes in every format and sends 260XXXXXXXXX", () => {
    for (const [p, net] of [["97", "airtel"], ["77", "airtel"], ["96", "mtn"], ["76", "mtn"], ["95", "zamtel"], ["75", "zamtel"]]) for (const f of [`0${p}1234567`, `${p}1234567`, `260${p}1234567`, `+260${p}1234567`, `+260 ${p} 123-4567`]) {
      expect(zambianMsisdn(f), f).toBe(`260${p}1234567`); expect(networkOf(f)).toBe(net);
    }
    expect(zambianMsisdn(260971234567)).toBe("260971234567"); // callbacks send a number
    for (const bad of ["0551234567", "0561234567", "0571234567", "0211123456", "097123456", "09712345678", "+27821234567", "", null, "abc"]) expect(zambianMsisdn(bad), String(bad)).toBeNull();
  });
  it("makes text plain, and finds what SMS can't carry", () => {
    expect(plainText("\u201CHi\u201D \u2013 it\u2019s\u2026")).toBe('"Hi" - it\'s...');
    expect(nonGsm("K50 off @ Shop €")).toEqual([]); expect(nonGsm("Sale 🎉 ŵ")).toEqual(["🎉", "ŵ"]);
    expect(gsmParts("a".repeat(160))).toBe(1); expect(gsmParts("a".repeat(161))).toBe(2); expect(gsmParts("a".repeat(459))).toBe(3); expect(gsmParts("€".repeat(81))).toBe(2);
    expect(smsName("Mama’s 🎉 Shop with a very long name", 16)).toBe("Mama's Shop wi..");
  });
  it("message type follows the event; delivery status follows the documented codes", () => {
    expect(["OTP_REQUESTED", "GUARDIAN_CONTACT_CODE"].map(messageTypeFor)).toEqual(["3", "3"]);
    expect(["DELIVERY_CODE", "HUB_COLLECTION", "ORDER_READY_FOR_COLLECTION", "auto_handover_code", "property_release_code", undefined].map(messageTypeFor)).toEqual(["2", "2", "2", "2", "2", "2"]);
    expect(["SMS_PROMO", "FRIEND_INVITE"].map(messageTypeFor)).toEqual(["1", "1"]);
    expect([2, "2", "Delivered"].map(smsalaDlr)).toEqual(["delivered", "delivered", "delivered"]);
    expect([3, 4, 5, 8, "Rejected", "Undeliverable"].map(smsalaDlr)).toEqual(Array(6).fill("failed"));
    expect([0, 1, 6, 7, "Accepted", null, "new word"].map(smsalaDlr)).toEqual(Array(7).fill("pending"));
  });
});

describe("SendSmsV2", () => {
  it("POSTs JSON strings only, for each message type; the token is never in the URL", async () => {
    for (const type of ["1", "2", "3"] as const) {
      const i = item(1, { type, callbackUrl: "https://selonachipa.com/api/sms/smsala/dlr/x" });
      answer(() => json([good(i)]));
      expect((await smsalaSend(acct, [i])).get(i.ref)).toEqual({ state: "accepted", messageId: "1001" });
      expect(sent[0].url).toBe("https://api2.smsala.com/SendSmsV2"); expect(sent[0].init).toMatchObject({ method: "POST", redirect: "manual" });
      expect(sent[0].body).toEqual({ apiToken: TOKEN, messageType: type, messageEncoding: "1", destinationAddress: "260977001001", sourceAddress: "SeloNaChipa", messageText: "Hello 1", callBackUrl: i.callbackUrl, userReferenceId: i.ref });
      expect(Object.values(sent[0].body).every((v) => typeof v === "string")).toBe(true);
    }
  });
  it("matches answers by reference or number, never by position; a missing one is unconfirmed", async () => {
    const [a, b, c, d] = [item(1), item(2), item(3), item(4)];
    answer(() => json([good(c, { OperationCode: 5, Status: "Failed", Remarks: `bad sender ${TOKEN}` }), good(b, { UserReferenceId: null }), good(a)]));
    const r = await smsalaSend(acct, [a, b, c, d]);
    expect(r.get(a.ref)?.state).toBe("accepted"); expect(r.get(b.ref)).toEqual({ state: "accepted", messageId: "1002" });
    expect(r.get(c.ref)?.state).toBe("rejected"); expect(r.get(c.ref)?.error).not.toContain(TOKEN);
    expect(r.get(d.ref)?.state).toBe("unconfirmed");
  });
  it("accepted needs both OperationCode 0 and Success", async () => {
    const i = item(1);
    for (const [o, want] of [[{ OperationCode: 0, Status: "Failed" }, "rejected"], [{ OperationCode: 7, Status: "Success" }, "rejected"], [{ OperationCode: null, Status: null }, "unconfirmed"]] as const) { answer(() => json([good(i, o)])); expect((await smsalaSend(acct, [i])).get(i.ref)?.state).toBe(want); }
  });
  it("timeouts, dropped connections, unreadable answers and 5xx are unconfirmed; definite refusals aren't", async () => {
    const i = item(1), state = async () => (await smsalaSend(acct, [i])).get(i.ref)!;
    answer(() => { throw new DOMException("aborted", "AbortError"); }); expect((await state()).state).toBe("unconfirmed");
    answer(() => { throw new TypeError(`fetch failed ${TOKEN}`); }); const e = await state(); expect(e.state).toBe("unconfirmed"); expect(e.error).not.toContain(TOKEN);
    answer(() => new Response("<html>ok</html>", { status: 200 })); expect((await state()).state).toBe("unconfirmed");
    answer(() => json({ hello: 1 })); expect((await state()).state).toBe("unconfirmed");
    answer(() => json({}, 500)); expect((await state()).state).toBe("unconfirmed");
    answer(() => json({}, 401)); expect((await state()).state).toBe("rejected");
    answer(() => json({}, 429)); expect((await state()).state).toBe("rejected");
    answer(() => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); }); expect((await state()).state).toBe("rejected");
    sent = []; expect((await smsalaSend({ ...acct, token: "" }, [i])).get(i.ref)?.state).toBe("rejected"); expect(sent).toHaveLength(0);
  });
  it("reads delivery (inner ErrorCode 1 is not a failure) and the sender list", async () => {
    answer(() => json({ IsSuccess: true, ErrorCode: 0, ReturnData: [{ MessageId: 77, DestinationAddress: "260977001001", DlrStatus: "Delivered", ErrorCode: 1, CustomerCost: 0.02 }] }));
    expect(await smsalaDetails(acct, "77")).toMatchObject({ found: true, status: "Delivered", destination: "260977001001" }); expect(sent[0].body).toEqual({ apiToken: TOKEN, messageId: "77" });
    expect((await smsalaDetails(acct, "78")).found).toBe(false);
    answer(() => json({ ReturnData: [{ SenderId: "SeloNaChipa", CountryName: "Zambia", MessageTypeId: 3, MessageTypeName: "OTP", StatusName: "Approved" }] }));
    expect(await smsalaSenders(acct)).toMatchObject({ ok: true, senders: [{ senderId: "SeloNaChipa", type: "3", status: "Approved" }] });
  });
  it("settings: only SMSala's own https address and sensible pacing; other sender IDs are never kept", () => {
    expect(cleanSmsalaConfig({ otpSender: "Mabala", promotionalSender: "ENVOYS", senderId: "x" })).toEqual({ baseUrl: "https://api2.smsala.com", batchSize: 50, ratePerSecond: 2 });
    for (const baseUrl of ["http://api2.smsala.com", "https://smsala.com.evil.test", "https://evil.test/smsala.com", "https://u:p@api2.smsala.com"]) expect(() => cleanSmsalaConfig({ baseUrl }), baseUrl).toThrow(/smsala\.com/);
    expect(() => cleanSmsalaConfig({ batchSize: 5000 })).toThrow(/Batch size/);
  });
});

describe("sign-up codes with SMSala active and no Beem keys", () => {
  const noBeem = { apiKey: "", secretKey: "", appId: 0, senderId: "", appName: "Selonachipa", application: "selonachipa", otpBaseUrl: "https://otp.beem.test", smsBaseUrl: "https://sms.beem.test", balanceUrl: "", dlrUrl: "https://dlr.beem.test",
    countryCodes: ["260"], healthMode: "probe", healthMsisdn: "", otpPrimary: "otp", appHash: "AbCdEfGhIjK" } as BeemConfig;
  const N = "260977001001";
  let store: ReturnType<typeof memoryStore>, sms: { via: string; text: string; ref: string }[], beem: string[], report: any, first: any;
  const make = (o: { allowed?: boolean; routes?: string[]; cfg?: BeemConfig } = {}) => {
    const extras: OtpExtras = { role: async () => ({ active: false, allowed: o.allowed ?? false }), delivery: async () => report, seal: (x) => `sealed(${x})`, open: (x) => x.slice(7, -1),
      routes: async () => (o.routes ?? ["rp_smsala"]).map((id) => ({ id, label: id, send: async (_t: string, text: string, ref: string) => { sms.push({ via: id, text, ref }); return { ok: true, requestId: "r2" }; } })) };
    return new BeemOtpService(store, () => o.cfg ?? noBeem, async (_t, text, ref) => { sms.push({ via: "rp_smsala", text, ref }); return { success: true, provider: "SMSala", routeId: "rp_smsala", requestId: "m1", messageRef: "smref", ...first }; }, extras);
  };
  const code = (t: string) => /code is (\d{6})\./.exec(t)![1];
  const later = (s: number) => { const x = store.sessions.get(N)!; x.requestedAt -= s * 1000; x.lastSentAt! -= s * 1000; };
  beforeEach(() => { store = memoryStore(); sms = []; beem = []; report = null; first = {}; _setTransport((async (u: any) => { beem.push(String(u)); return new Response("{}", { status: 200 }); }) as typeof fetch, async () => undefined); });

  it("sends, verifies and never touches Beem", async () => {
    const svc = make(), r = await svc.request("0977 001 001", "signup");
    expect(r).toMatchObject({ success: true, msisdn: N }); if (!r.success) return;
    expect(sms[0].text).toBe(localOtpText(code(sms[0].text), "AbCdEfGhIjK")); expect(sms[0].text.endsWith("\n\nAbCdEfGhIjK")).toBe(true);
    expect(sms[0].ref).not.toContain(code(sms[0].text)); expect(JSON.stringify(store.otp)).not.toContain(code(sms[0].text));
    expect(await svc.verify(r.pinId, code(sms[0].text), N)).toMatchObject({ success: true }); expect(beem).toEqual([]);
    expect(store.stats).toEqual(["rp_smsala:airtel:sent", "rp_smsala:airtel:delivered", "rp_smsala:airtel:entered"]);
  });
  it("Resend stays on SMSala and repeats the same code; wrong tries still count", async () => {
    const svc = make(), a = await svc.request(N, "signup"); if (!a.success) throw new Error();
    await svc.verify(a.pinId, "000001", N); later(61);
    const b = await svc.request(N, "signup"); if (!b.success) throw new Error();
    expect(sms).toHaveLength(2); expect(code(sms[1].text)).toBe(code(sms[0].text)); expect(b.pinId).toBe(a.pinId);
    expect(store.sessions.get(N)!.attempts).toBe(1); expect(beem).toEqual([]);
    later(61); await svc.request(N, "signup"); later(61);
    expect(await svc.request(N, "signup")).toMatchObject({ success: false, reason: "rate_limited" }); // still 3 per 10 minutes
  });
  it("a delivered SMSala code is not sent again after 90 seconds", async () => {
    const svc = make({ routes: ["rp_smsala", "env"], allowed: true }); await svc.request(N, "signup"); later(100);
    report = { state: "delivered", raw: "Delivered" };
    expect(await svc.checkDelivery()).toMatchObject({ checked: 1, delivered: 1, resends: 0, backups: 0 }); expect(sms).toHaveLength(1);
    expect(await svc.checkDelivery()).toMatchObject({ checked: 0 });
  });
  it("a failed code goes to the backup only when the backup is allowed", async () => {
    let svc = make({ routes: ["rp_smsala"] }); await svc.request(N, "signup"); later(40); report = { state: "failed", raw: "Rejected" };
    await svc.checkDelivery(); expect(sms.every((x) => x.via === "rp_smsala")).toBe(true); expect(beem).toEqual([]);
    store = memoryStore(); sms = []; svc = make({ routes: ["rp_smsala", "env"], allowed: true }); await svc.request(N, "signup"); later(40);
    await svc.checkDelivery(); expect(sms.map((x) => x.via)).toEqual(["rp_smsala", "env"]); expect(code(sms[1].text)).toBe(code(sms[0].text));
  });
  it("an unconfirmed send still gives the user a working code", async () => {
    first = { success: false, unconfirmed: true, error: "SMSala: no answer within 15 seconds" };
    const svc = make(), r = await svc.request(N, "signup"); if (!r.success) throw new Error(r.message);
    expect(await svc.verify(r.pinId, code(sms[0].text), N)).toMatchObject({ success: true });
  });
});

describe("every code fits, with leading zeros", () => {
  const long = "A very long shop or property name that goes on and on 🎉 with “quotes” ".repeat(4);
  const guardian = Object.values(Guardian as Record<string, unknown>).filter((f): f is (...a: string[]) => string => typeof f === "function").map((f) => { try { return f(long, "260977001001", "000482"); } catch { return ""; } })
    .filter((t) => typeof t === "string" && /give them this code/.test(t));
  const messages: [string, string, string, number][] = [
    ["sign-up", localOtpText("000482", "AbCdEfGhIjK,LmNoPqRsTuV"), "000482", 1],
    ["guardian", guardian[0] ?? "", "000482", 1],
    ["restaurant pickup", (SMS_TEMPLATES.ORDER_READY_FOR_COLLECTION as any)(...(SMS_TEMPLATES.ORDER_READY_FOR_COLLECTION.length === 2 ? [long, "0041"] : [long, long, "0041"])), "0041", 1],
    ["delivery", SMS_TEMPLATES.DELIVERY_CODE("00417", long, 30), "00417", 1],
  ];
  it.each(messages)("%s", (_n, text, code, parts) => {
    expect(text).toMatch(/selonachipa/i); expect(text).toMatch(new RegExp(`(^|\\D)${code}(\\D|$)`)); expect(nonGsm(plainText(text))).toEqual([]); expect(gsmParts(plainText(text))).toBe(parts);
  });
  it("codes are hidden in logs", () => { for (const c of ["000482", "00417", "0041"]) expect(redactBody(`Your code is ${c}.`)).not.toContain(c); });
});

describe("promotional rules", () => {
  it("counts the opt-out link, and refuses rather than cuts", () => {
    expect(optOutText("a".repeat(11))).toMatch(/Stop: selonachipa\.com\/o\/a{11}$/);
    const m = promoMessage("Free delivery this weekend"); expect(m.text).toBe("SeloNaChipa: Free delivery this weekend"); expect(m.length).toBe(39 + OPT_OUT_LENGTH); expect(promoMessage("Selo NaChipa offers today").text).toBe("Selo NaChipa offers today"); expect(m.parts).toBe(1);
    expect(promoMessage("a".repeat(446 - OPT_OUT_LENGTH)).parts).toBe(3); expect(() => promoMessage("a".repeat(447 - OPT_OUT_LENGTH))).toThrow(/1 characters too long/);
    expect(() => promoMessage("Sale 🎉")).toThrow(/🎉/);
  });
  it("hours are Zambian; limits are checked", () => {
    const s = { startHour: 8, endHour: 20, dailyLimit: 1, weeklyPerCustomer: 1, costPerPartNgwee: null };
    const at = (t: string) => withinHours(s, Date.parse(`2027-01-04T${t}:00+02:00`));
    expect([at("07:59"), at("08:00"), at("19:59"), at("20:00")]).toEqual([false, true, true, false]);
    expect(() => cleanSettings({ ...s, startHour: 20, endHour: 8 })).toThrow(/after the start/); expect(() => cleanSettings({ ...s, dailyLimit: "" })).toThrow(/Daily limit/);
  });
  it("no record is no consent; an opt-out beats earlier consent; newer consent beats an opt-out", () => {
    const consent = { atMs: 100, source: "paper_form", evidence: "x" };
    expect([hasConsent(undefined), hasConsent({}), hasConsent({ consent }), hasConsent({ consent, optedOutAtMs: 100 }), hasConsent({ consent, optedOutAtMs: 50 })]).toEqual([false, false, true, false, true]);
    expect(() => cleanAudience({ mode: "one", msisdn: "0551234567" })).toThrow(); expect(() => cleanAudience({ mode: "everyone" })).toThrow();
  });
});

describe("Beem has one sender ID", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("the deployment settings name Mabala and no other sender; empty really means none", () => {
    const file = readFileSync(new URL("../.env.mabala-f2d65", import.meta.url), "utf8"), value = (k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(file)?.[1];
    expect(value("BEEM_SENDER_ID")).toBe("Mabala"); expect(value("BEEM_ALT_SENDER_IDS")).toBe("");
    vi.stubEnv("BEEM_ALT_SENDER_IDS", "INFO"); expect(beemConfig().altSenderIds).toEqual(["INFO"]);
    vi.stubEnv("BEEM_ALT_SENDER_IDS", value("BEEM_ALT_SENDER_IDS")!); expect(beemConfig().altSenderIds).toEqual([]);
  });
  it("an undelivered code goes to Beem's code service at the first check, not after waiting on a second sender", async () => {
    const cfg = { apiKey: "k", secretKey: "s", appId: 1, senderId: "Mabala", appName: "Selo", application: "selo", otpBaseUrl: "https://otp.test/v1", smsBaseUrl: "https://sms.test/v1", balanceUrl: "", countryCodes: ["260"], healthMode: "probe", healthMsisdn: "", appHash: "", otpPrimary: "sms", dlrUrl: "https://dlr.test/v1" } as BeemConfig;
    const backupAt = async (alternates: string[]) => {
      _setTransport((async (u: any) => new Response(JSON.stringify(String(u).includes("dlr.test") ? [{ dest_addr: "260977001001", status: String(u).includes("alt") ? "PENDING" : "UNDELIVERED" }] : { data: { pinId: "p-9", message: { code: 100, message: "ok" } } }), { status: 200 })) as typeof fetch, async () => undefined);
      const route = (id: string) => ({ id, label: id, send: async () => ({ ok: true, requestId: "alt" }) });
      const svc = new BeemOtpService(memoryStore(), () => cfg, async () => ({ success: true, requestId: "1", provider: "beem", routeId: "env" }), { routes: async () => ["env", ...alternates].map(route), role: async () => ({ active: true, allowed: true }), delivery: async () => "beem", seal: (x) => x, open: (x) => x });
      const t0 = Date.now(); expect((await svc.request("0977001001", "signup")).success).toBe(true);
      for (let s = 30; s <= 600; s += 10) if ((await svc.checkDelivery(t0 + s * 1000 + 500)).backups) return s;
      return null;
    };
    expect(await backupAt([])).toBe(30); expect(await backupAt(["env:INFO"])).toBeGreaterThanOrEqual(120);
  });
});
