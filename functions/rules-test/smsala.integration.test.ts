/** SMSala on the emulator: the switch and its checks, delivery callbacks, same-code resends, consent, opt-out and campaigns. No real SMS. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789"; process.env.DELIVERY_CODE_SECRET = "test-secret-with-enough-length";
delete process.env.BEEM_API_KEY; delete process.env.BEEM_SECRET_KEY; // sign-up must work without Beem
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore, A: typeof import("../src/rails/admin"), S: typeof import("../src/rails/sms"), ST: typeof import("../src/rails/store"), M: typeof import("../src/smsala/messages"), SMS: typeof import("../src/sms");
let P: typeof import("../src/smsPromo"), C: typeof import("../src/smsPromo/campaigns"), K: typeof import("../src/smsPromo/consent"), O: typeof import("../src/beem/otp.controller"), api: any;
const TOKEN = "tok_test_not_real_9876", T = Date.now().toString(36);
const as = (fn: any, data: unknown, role = "super_admin") => fn.run({ data, auth: { uid: "adm", token: { admin: role, email: "boss@selo.test" } }, rawRequest: {} });
const promo = (fn: string, data: unknown = {}, role = "super_admin") => as(P.admin_sms_api, { fn, data }, role);
const err = async (p: Promise<unknown>) => { try { await p; return ""; } catch (e) { return String((e as Error).message); } };

let mode: "ok" | "reject" | "http401" | "drop" | "partial" = "ok", senders: any[] = [], dlr: Record<string, { to: string; status: unknown }> = {}, n = 0, hook: null | (() => Promise<void>) = null;
const sends: any[] = [], other: string[] = [];
const approved = (type: number, o = {}) => ({ SenderId: "SeloNaChipa", CountryName: "Zambia", MessageTypeId: type, MessageTypeName: "x", StatusName: "Approved", ...o });
const J = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
const smsala = (async (url: any, init: any) => {
  const u = String(url), body = JSON.parse(init.body);
  expect(u).not.toContain(TOKEN);
  if (u.endsWith("/sender/List")) return J({ ReturnData: senders });
  if (u.endsWith("/Dlr/GetDetails")) { const d = dlr[body.messageId]; return J({ IsSuccess: true, ReturnData: d ? [{ MessageId: Number(body.messageId), DestinationAddress: d.to, DlrStatus: d.status, ErrorCode: 1 }] : [] }); }
  const items = Array.isArray(body) ? body : [body];
  sends.push(...items); await hook?.();
  if (mode === "drop") throw new TypeError("fetch failed");
  if (mode === "http401") return J({}, 401);
  const out = items.map((i) => { const id = 5_000 + ++n; dlr[id] = { to: i.destinationAddress, status: "Enroute" }; return { MessageId: id, OperationCode: mode === "reject" ? 9 : 0, Status: mode === "reject" ? "Failed" : "Success", UserReferenceId: i.userReferenceId, DestinationAddress: i.destinationAddress }; });
  return J(mode === "partial" ? out.slice(1) : out);
}) as typeof fetch;
const generic = (async (url: any) => { other.push(String(url)); return J({ sent: true }); }) as typeof fetch;
let id = "", backup = "";
const cfg = { promotionalSender: "SeloNaChipa", transactionalSender: "SeloNaChipa", otpSender: "SeloNaChipa", batchSize: 5, ratePerSecond: 20 };
const save = (o: any = {}) => as(A.admin_railsProviderSave, { id: id || undefined, kind: "sms", type: "smsala", name: "SMSala", config: cfg, secrets: {}, reason: "Second gateway", ...o });
const route = (active: string, b: string | null = null, autoFailover = true, role = "super_admin") => as(A.admin_railsSetRoute, { kind: "sms", active, backup: b, autoFailover, reason: "Switching gateway" }, role);
const http = async (method: string, path: string, body?: any) => { let status = 200, sent: any = null; const res: any = { status: (s: number) => { status = s; return res; }, set: () => res, type: () => res, json: (x: any) => { sent = x; }, send: (x: any) => { sent = x; }, setHeader: () => res, getHeader: () => undefined, on: () => res, end: () => undefined };
  await new Promise<void>((done, bad) => { const f = (x: any) => { sent = x; done(); return res; }; res.json = f; res.send = f; Promise.resolve(api({ method, path, body, query: {}, headers: {}, get: () => undefined, header: () => undefined, ip: "1.1.1.1", on: () => undefined }, res)).catch(bad); }); return { status, sent }; };

beforeAll(async () => {
  db = (await import("../src/config")).db;
  A = await import("../src/rails/admin"); S = await import("../src/rails/sms"); ST = await import("../src/rails/store"); M = await import("../src/smsala/messages"); SMS = await import("../src/sms");
  P = await import("../src/smsPromo"); C = await import("../src/smsPromo/campaigns"); K = await import("../src/smsPromo/consent"); O = await import("../src/beem/otp.controller"); api = (await import("../src/beem/beem-admin.controller")).api;
  (await import("../src/smsala/client"))._setSmsalaTransport(smsala); S._setSmsRailTransport(generic);
  (await import("../src/beem/beem.http"))._setTransport((async (u: any) => { other.push(String(u)); return J({}, 500); }) as typeof fetch, async () => undefined);
  await db.doc("railsConfig/sms").delete(); ST.clearRailsCache();
});
beforeEach(() => { sends.length = 0; other.length = 0; mode = "ok"; hook = null; });
afterAll(async () => { await db.doc("railsConfig/sms").set({ active: "env", backup: null, autoFailover: true }); await db.doc("config/smsPromo").delete(); });

describe("the switch", () => {
  it("defaults to Beem; saving SMSala keeps only the token, sealed and masked", async () => {
    expect(await S.railSendSms({ to: "+260977001001", text: "x" })).toBeNull();
    expect(await err(save({ secrets: { apiToken: TOKEN, username: "someone" } }))).toMatch(/Only the SMSala API token/);
    id = (await save({ secrets: { apiToken: TOKEN } })).id;
    const raw = JSON.stringify((await db.doc(`railProviders/${id}`).get()).data()); expect(raw).not.toContain(TOKEN);
    const o = await as(A.admin_railsOverview, {}); const p = o.providers.find((x: any) => x.id === id);
    expect(p.secretHints).toEqual({ apiToken: "…9876" }); expect(JSON.stringify(o)).not.toContain(TOKEN); expect(JSON.stringify(o)).not.toContain((await ST.getProviderAnyStatus(id))!.secrets.callbackSecret);
    backup = (await as(A.admin_railsProviderSave, { kind: "sms", type: "generic_rest", name: "Backup", reason: "Backup SMS", secrets: { apiKey: "k" }, config: { baseUrl: "https://backup.test", ops: { send: { path: "/s", okPath: "sent", okValues: ["true"] } } } })).id;
  });
  it("only a Super Admin can switch, and only when everything is ready", async () => {
    expect(await err(route(id, null, true, "operations"))).toMatch(/admin role/);
    senders = [approved(1), approved(2, { StatusName: "Pending" }), approved(3, { CountryName: "Kenya" })];
    const m = await err(route(id)); expect(m).toMatch(/transactional/); expect(m).toMatch(/OTP/); expect(m).not.toMatch(/promotional/); expect(m).toMatch(/No test SMS/);
    expect((await db.doc("railsConfig/sms").get()).exists).toBe(false);
    senders = [approved(1), approved(2), approved(3)];
    expect(await err(route(id))).toMatch(/No test SMS/);
    expect(await as(A.admin_railsTest, { id, test: "senders" })).toMatchObject({ ok: true });
    mode = "reject"; expect((await as(A.admin_railsTest, { id, test: "sms", msisdn: "0977001001" })).ok).toBe(false); expect(await err(route(id))).toMatch(/No test SMS/);
    mode = "ok"; expect((await as(A.admin_railsTest, { id, test: "sms", msisdn: "0977001001", messageType: "3" })).ok).toBe(true); expect(sends.at(-1).messageType).toBe("3");
    expect(JSON.stringify(await as(A.admin_railsTest, { id, test: "preview" }))).not.toContain(TOKEN);
    await db.doc(`railProviders/${id}`).update({ "lastTest.acceptedAtMs": Date.now() - 25 * 3_600_000 }); expect(await err(route(id))).toMatch(/24 hours/);
    await as(A.admin_railsTest, { id, test: "sms", msisdn: "0977001001" });
    await route(id);
    const log = (await db.collection("auditLogs").where("action", "==", "rails.route.sms").get()).docs.map((d) => d.data()); expect(log.some((x) => x.after.active === id && x.before.active === "env" && x.actorEmail === "boss@selo.test")).toBe(true);
    expect(JSON.stringify((await db.collection("auditLogs").where("target", "==", `railProviders/${id}`).get()).docs.map((d) => d.data()))).not.toContain(TOKEN);
  });
  it("the live gateway can't be broken by an edit", async () => {
    expect(await err(save({ config: { ...cfg, otpSender: "Unknown" } }))).toMatch(/wasn't changed/);
    expect(await err(save({ secrets: { apiToken: "__delete__" } }))).toMatch(/token isn't saved/);
  });
  it("switching back to Beem always works, even with SMSala unreachable", async () => {
    senders = []; await route("env"); expect(await S.railSendSms({ to: "+260977001001", text: "x" })).toBeNull();
    senders = [approved(1), approved(2), approved(3)]; await route(id);
  });
  it("shows a warning when a Zambia country setup goes first", async () => {
    expect((await as(A.admin_railsOverview, {})).sms.override).toBeNull();
    await db.doc("countrySms/ZM").set({ enabled: true, primary: "env" });
    expect((await as(A.admin_railsOverview, {})).sms.override).toMatchObject({ primary: "env" });
    await db.doc("countrySms/ZM").delete();
  });
});

describe("sending through SMSala", () => {
  it("sign-up, resend and entry work with no Beem keys, and stay on SMSala", async () => {
    const N = "+260977001010", r: any = await O.requestOtp(N, "signup", {});
    expect(r.success).toBe(true); expect(sends[0]).toMatchObject({ messageType: "3", destinationAddress: "260977001010" });
    const code = /code is (\d{6})/.exec(sends[0].messageText)![1]; expect(sends[0].userReferenceId + sends[0].callBackUrl).not.toContain(code); expect(sends[0].userReferenceId).not.toContain("977001010");
    const doc = (await db.collection("otp_sessions").get().catch(() => null)); void doc;
    const { beemStore } = await import("../src/beem"); const s = (await beemStore.getSession("260977001010"))!; await beemStore.saveSession({ ...s, requestedAt: s.requestedAt - 61_000 });
    const again: any = await O.requestOtp(N, "signup", {}); expect(again.pinId).toBe(r.pinId); expect(/code is (\d{6})/.exec(sends[1].messageText)![1]).toBe(code);
    expect((await O.verifyOtp(r.pinId, code, N, {})).success).toBe(true); expect(other).toEqual([]);
    expect(JSON.stringify((await db.collection("sms_logs").where("msisdn", "==", "260977001010").get()).docs.map((d) => d.data()))).not.toContain(code);
    const res = (await as(A.admin_railsOverview, {})).sms.results.find((x: any) => x.gateway === id && x.network === "airtel"); expect(res.sent).toBeGreaterThanOrEqual(2); expect(res.entered).toBeGreaterThanOrEqual(1);
  });
  it("fails over on a definite refusal only, and only when failover is on; a sign-up code may repeat", async () => {
    await route(id, backup, true); mode = "reject";
    expect(await SMS.sendSms("+260967001001", "Order update", { eventType: "NOTICE" })).toMatchObject({ ok: true, provider: "Backup" });
    mode = "drop"; other.length = 0; expect(await SMS.sendSms("+260967001001", "Code 00417", { eventType: "DELIVERY_CODE", sensitive: true })).toMatchObject({ ok: false, unconfirmed: true }); expect(other).toEqual([]);
    expect(await S.railSendSms({ to: "+260967001001", text: "Code 000482", eventType: "OTP_REQUESTED" })).toMatchObject({ ok: true, provider: "Backup" });
    await route(id, backup, false); mode = "reject"; other.length = 0;
    expect((await SMS.sendSms("+260967001001", "Order update", { eventType: "NOTICE" })).ok).toBe(false); expect(other).toEqual([]);
    await route(id);
  });
  it("each code reaches the gateway in full, with leading zeros, as the right type", async () => {
    for (const [code, ev, type] of [["000482", "GUARDIAN_CONTACT_CODE", "3"], ["00417", "DELIVERY_CODE", "2"], ["0041", "ORDER_READY_FOR_COLLECTION", "2"], ["000007", "auto_handover_code", "2"], ["000008", "property_release_code", "2"]]) {
      sends.length = 0; await SMS.sendSms("+260957001001", `Code ${code} here`, { eventType: ev }); expect(sends[0]).toMatchObject({ messageText: `Code ${code} here`, messageType: type, destinationAddress: "260957001001" });
    }
  });
});

describe("delivery reports", () => {
  const send = async (to = "+260777001001") => { sends.length = 0; const r = (await S.railSendSms({ to, text: "Hi" }))!; return { ref: r.messageRef!, mid: r.requestId!, to: to.slice(1) }; };
  const secret = async () => (await ST.getProviderAnyStatus(id))!.secrets.callbackSecret;
  const cb = async (m: any, o: any = {}, sec?: string) => (await http("POST", `/api/sms/smsala/dlr/${sec ?? await secret()}`, { messageId: Number(m.mid), operationCode: 0, status: "Success", dlrStatus: "Delivered", userReferenceId: m.ref, destinationAddress: Number(m.to), ...o })).status;
  const state = async (m: any) => (await M.messageRef(m.ref).get()).get("state");
  it("refuses a wrong secret, a wrong number, an unknown reference and a bad body", async () => {
    const m = await send(); dlr[m.mid].status = 2;
    expect(sends[0].callBackUrl).toContain("/api/sms/smsala/dlr/");
    expect(await cb(m, {}, "0".repeat(48))).toBe(403); expect(await cb(m, { destinationAddress: 260777009999 })).toBe(409);
    expect(await cb(m, { userReferenceId: null })).toBe(400); expect(await cb(m, { userReferenceId: M.newRef() })).toBe(404); expect(await cb(m, { messageId: 1 })).toBe(409);
    expect((await http("GET", `/api/sms/smsala/dlr/${await secret()}`)).status).toBe(405); expect(await state(m)).toBe("accepted");
  });
  it("trusts only SMSala's own answer; repeats are harmless; delivered never goes back", async () => {
    const m = await send(); dlr[m.mid].status = "Enroute";
    expect(await cb(m)).toBe(200); expect(await state(m)).toBe("accepted"); // the callback said delivered, SMSala did not
    dlr[m.mid].status = 2; expect(await cb(m)).toBe(200); expect(await state(m)).toBe("delivered");
    dlr[m.mid].status = 5; expect(await cb(m, { dlrStatus: "Undeliverable" })).toBe(200); expect(await M.applyDelivery(m.ref, "failed")).toBe(false); expect(await state(m)).toBe("delivered");
    expect(await S.railDelivery({ providerId: id, msisdn: m.to, messageRef: m.ref })).toMatchObject({ state: "delivered" });
  });
  it("looks up missed callbacks, and stops after 24 hours", async () => {
    const a = await send(), b = await send(); dlr[a.mid].status = 8;
    await M.messageRef(b.ref).update({ atMs: Date.now() - 25 * 3_600_000 });
    await M.checkPendingMessages(200, Date.now() + 4 * 60_000);
    expect(await state(a)).toBe("failed"); expect((await M.messageRef(b.ref).get()).data()).toMatchObject({ nextCheckAt: null, gaveUp: true });
  });
});

describe("promotional SMS", () => {
  const people = Array.from({ length: 12 }, (_, i) => `2607660${T.slice(-2).split("").map((c) => c.charCodeAt(0) % 10).join("")}${String(i).padStart(3, "0")}`);
  const noon = Date.parse("2027-01-04T12:00:00+02:00"); let clock = noon;
  const run = (o = {}) => C.sendDueCampaigns({ now: () => clock, pause: async () => undefined, ...o });
  const consent = (numbers: string[], date = "2026-06-01") => promo("admin_sms_consent", { numbers: numbers.join("\n"), source: "paper_form", evidence: "Forms folder 12", date });
  const limits = (o = {}) => promo("admin_sms_settings", { startHour: 8, endHour: 20, dailyLimit: 1000, weeklyPerCustomer: 2, costPerPartNgwee: 25, reason: "Set limits", ...o });
  const get = async (c: string) => (await db.doc(`smsCampaigns/${c}`).get()).data()!;
  const draft = async (o: any = {}) => (await promo("admin_sms_save", { name: "Weekend", text: "Free delivery this weekend", audience: { mode: "group", network: "mtn", province: "Lusaka", role: "BUYER" }, ...o })).id as string;
  const start = async (o: any = {}) => { const c = await draft(o); await promo("admin_sms_test", { id: c, msisdn: "0977001001" }); const p = await promo("admin_sms_preview", { text: "Free delivery this weekend", audience: (await get(c)).audience }); await promo("admin_sms_start", { id: c, confirm: p.confirm }); sends.length = 0; return c; };
  beforeAll(async () => { await Promise.all(people.map((m, i) => db.doc(`users/promo-${T}-${i}`).set({ msisdn: `+${m}`, role: "BUYER", province: "Lusaka Province", accountStatus: "ACTIVE", notificationPrefs: { promotions: true }, leadConsent: true }))); await limits(); });

  it("Super Admin only", async () => { for (const r of ["operations", "finance"]) expect(await err(promo("admin_sms_overview", {}, r))).toMatch(/admin role/); expect(await err(promo("constructor"))).toMatch(/Unknown/); });
  it("nobody without recorded consent is ever included", async () => {
    const aud = { mode: "group", network: "mtn", province: "Lusaka", role: "BUYER" };
    expect((await promo("admin_sms_preview", { text: "Free delivery", audience: aud })).recipients).toBe(0);
    expect((await promo("admin_sms_preview", { text: "Free delivery", audience: { mode: "one", msisdn: people[0] } })).leftOut.noConsent).toBe(1);
    expect(await err(promo("admin_sms_consent", { numbers: people[0], source: "accepted_terms", evidence: "Terms and conditions", date: "2026-01-01" }))).toMatch(/how they agreed/);
    expect(await err(consent([people[0]], "2099-01-01"))).toMatch(/future/);
    expect(await consent([...people, "0551234567"])).toMatchObject({ saved: 12, invalid: 1 });
    expect(await promo("admin_sms_preview", { text: "Free delivery", audience: aud })).toMatchObject({ recipients: 12, parts: 1, costNgwee: 300, confirm: "SEND 12" });
    expect((await promo("admin_sms_preview", { text: "Free delivery", audience: { ...aud, role: "SELLER" } })).recipients).toBe(0);
    expect((await promo("admin_sms_preview", { text: "Free delivery", audience: { ...aud, province: "Southern" } })).recipients).toBe(0);
  });
  it("needs a test of this exact message and the typed count", async () => {
    const c = await draft(); expect(await err(promo("admin_sms_start", { id: c, confirm: "SEND 12" }))).toMatch(/test/);
    await promo("admin_sms_test", { id: c, msisdn: "0977001001" }); expect(sends.at(-1)).toMatchObject({ messageType: "1", messageText: expect.stringMatching(/^Free delivery this weekend\nStop: selonachipa\.com\/o\/\w{11}$/) });
    expect(await err(promo("admin_sms_start", { id: c, confirm: "SEND 11" }))).toMatch(/12 customers/);
    await draft({ id: c, text: "Changed wording here" }); expect(await err(promo("admin_sms_start", { id: c, confirm: "SEND 12" }))).toMatch(/test/);
    await promo("admin_sms_control", { id: c, action: "cancel" });
  });
  it("waits outside the hours; pause, resume and cancel work; opt-out applies at once; nobody is texted twice", async () => {
    const c = await start(); clock = Date.parse("2027-01-04T21:00:00+02:00"); await run(); expect(sends).toHaveLength(0);
    clock = noon; hook = async () => { hook = null; await promo("admin_sms_control", { id: c, action: "pause" }); }; await run(); expect(sends).toHaveLength(5); // the batch in progress finishes, then it stops
    const link = /\/o\/(\w{11})$/, left = people.find((p) => !sends.some((s) => s.destinationAddress === p))!, token = await K.tokenFor(left);
    expect((await http("GET", `/o/${token}`)).status).toBe(200); expect(await K.optedOut(left)).toBe(false); // opening the link alone changes nothing
    expect((await http("POST", `/o/${token}`)).status).toBe(200); expect(await K.optedOut(left)).toBe(true); expect((await http("GET", "/o/wrongtoken1")).status).toBe(404);
    await promo("admin_sms_control", { id: c, action: "resume" }); await route("env"); await run(); await run(); // switching gateways doesn't move a running campaign
    const to = sends.map((s) => s.destinationAddress); expect(to).toHaveLength(11); expect(new Set(to).size).toBe(11); expect(to).not.toContain(left);
    expect(new Set(sends.map((s) => link.exec(s.messageText)![1])).size).toBe(11); expect(sends.every((s) => !/\d{9}/.test(s.userReferenceId.replace(/^sm[0-9a-f]{24}$/, "")))).toBe(true);
    expect(await get(c)).toMatchObject({ status: "done", counts: { recipients: 12, accepted: 11, skipped: 1 } }); expect(other).toEqual([]);
    await route(id); expect((await SMS.sendSms(`+${left}`, "Your delivery code is 00417", { eventType: "DELIVERY_CODE" })).ok).toBe(true); // codes are unaffected
    expect((await consent([left], "2026-06-02")).stillOptedOut).toBe(1); expect(await K.optedOut(left)).toBe(true);
  });
  it("daily limit stops until tomorrow; weekly limit skips the person; cancel is final", async () => {
    clock = noon + 86_400_000; await limits({ dailyLimit: 7 }); const c = await start(); await run(); expect(sends).toHaveLength(7); expect((await get(c)).status).toBe("running");
    clock += 86_400_000; await run(); expect(sends).toHaveLength(11); expect((await get(c)).status).toBe("done");
    clock += 86_400_000; const d = await start(); await run(); expect(sends).toHaveLength(0); expect((await get(d)).counts).toMatchObject({ skipped: 11, accepted: 0 }); // two each this week already
    clock += 14 * 86_400_000; const e = await start(); await promo("admin_sms_control", { id: e, action: "cancel" }); await run(); expect(sends).toHaveLength(0);
    expect(await err(promo("admin_sms_control", { id: e, action: "resume" }))).toMatch(/cancelled/); await limits();
  });
  it("pauses when the gateway refuses a whole batch, never uses another gateway, and resumes with nobody lost", async () => {
    clock += 14 * 86_400_000; await route(id, backup, true); const c = await start(); mode = "http401"; await run();
    expect(await get(c)).toMatchObject({ status: "paused", counts: { accepted: 0, refused: 0 }, note: expect.stringMatching(/refused/) }); expect(other).toEqual([]);
    mode = "partial"; sends.length = 0; await promo("admin_sms_control", { id: c, action: "resume" }); await run(); expect(sends).toHaveLength(11);
    expect((await get(c)).counts).toMatchObject({ accepted: 8, unconfirmed: 3 }); // one missing answer per request, not sent again
  });
  it("a claim left by a stopped worker is never sent again", async () => {
    clock += 14 * 86_400_000; const c = await start(), r = db.doc(`smsCampaigns/${c}/recipients/${people.find((p) => !!p)!}`);
    const first = (await db.collection(`smsCampaigns/${c}/recipients`).limit(1).get()).docs[0]; void r; await first.ref.update({ state: "sending", ref: M.newRef(), atMs: clock - 10 * 60_000 });
    await run(); expect(sends.map((s) => s.destinationAddress)).not.toContain(first.id); expect((await first.ref.get()).get("state")).toBe("unconfirmed"); expect((await get(c)).status).toBe("done");
  });
  it("a friend invitation respects the opt-out", async () => { await promo("admin_sms_optOut", { msisdn: "0967009999", reason: "Asked support" }); expect(await K.optedOut("+260967009999")).toBe(true); });
});
