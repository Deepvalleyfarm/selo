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
const approved = (type: number, o = {}) => ({ SenderId: "Selo", CountryName: "Zambia", MessageTypeId: type, MessageTypeName: "x", StatusName: "Approved", ...o });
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
const cfg = { batchSize: 5, ratePerSecond: 20 };
const save = (o: any = {}) => as(A.admin_railsProviderSave, { id: id || undefined, kind: "sms", type: "smsala", name: "SMSala", config: cfg, secrets: {}, reason: "Second gateway", ...o });
const route = (active: string, b: string | null = null, autoFailover = true, role = "super_admin", o: any = {}) => as(A.admin_railsSetRoute, { kind: "sms", active, backup: b, autoFailover, reason: "Switching gateway", ...o }, role);
const ALL = ["otp", "transactional", "promotional"];
const ready = async (network: string, confirmed = true, types = ALL, role = "super_admin") => { for (const type of types) await promo("admin_sms_networkReady", { network, type, confirmed, reason: "SMSala support said so" }, role); };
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
    await ready("mtn"); // only what is confirmed on a network that moves is checked
    senders = [approved(1), approved(2, { StatusName: "Pending" }), approved(3, { CountryName: "Kenya" })];
    const m = await err(route(id)); expect(m).toMatch(/transactional/); expect(m).toMatch(/OTP/); expect(m).not.toMatch(/promotional/); expect(m).toMatch(/No test SMS/);
    expect((await db.doc("railsConfig/sms").get()).get("active")).toBeUndefined();
    senders = [approved(1), approved(2, { SenderId: "selo" }), approved(3, { SenderId: "Mabala" })]; const near = await err(route(id)); expect(near).toMatch(/transactional/); expect(near).toMatch(/OTP/); // never another sender
    senders = null as any; expect(await err(route(id))).toMatch(/couldn't be checked/); // a failed lookup is not approval
    senders = [approved(1), approved(2), approved(3)];
    expect(await err(route(id))).toMatch(/No test SMS/);
    expect(await as(A.admin_railsTest, { id, test: "senders" })).toMatchObject({ ok: true });
    mode = "reject"; expect((await as(A.admin_railsTest, { id, test: "sms", msisdn: "0977001001" })).ok).toBe(false); expect(await err(route(id))).toMatch(/No test SMS/);
    mode = "ok"; expect((await as(A.admin_railsTest, { id, test: "sms", msisdn: "0977001001", messageType: "3" })).ok).toBe(true); expect(sends.at(-1).messageType).toBe("3");
    expect(JSON.stringify(await as(A.admin_railsTest, { id, test: "preview" }))).not.toContain(TOKEN);
    await db.doc(`railProviders/${id}`).update({ "lastTest.acceptedAtMs": Date.now() - 25 * 3_600_000 }); expect(await err(route(id))).toMatch(/24 hours/);
    await as(A.admin_railsTest, { id, test: "sms", msisdn: "0977001001" });
    expect(await err(ready("mtn", true, ALL, "operations"))).toMatch(/admin role/); expect(await err(ready("mtn", true, ["sms"]))).toMatch(/Choose OTP/); await ready("mtn", false);
    await route(id); expect((await as(A.admin_railsOverview, {})).sms.ready.mtn.otp.confirmed).toBe(false); // nothing is confirmed in advance
    expect(await ST.smsRoutingByType()).toEqual(Object.fromEntries(ALL.map((t) => [t, { airtel: "env", mtn: "env", zamtel: "env", other: "env" }]))); // so everything stays on Beem
    senders = [approved(3)]; expect(await err(ready("mtn", true, ["transactional"]))).toMatch(/transactional/); senders = [approved(1), approved(2), approved(3)]; // SMSala is chosen, so confirming starts sending
    for (const n of ["airtel", "mtn", "zamtel"]) await ready(n);
    expect((await db.collection("auditLogs").where("action", "==", "rails.sms.networkReady").get()).docs.some((d) => d.get("after.type") === "transactional" && d.get("after.network") === "zamtel")).toBe(true);
    const log = (await db.collection("auditLogs").where("action", "==", "rails.route.sms").get()).docs.map((d) => d.data()); expect(log.some((x) => x.after.active === id && x.before.active === "env" && x.actorEmail === "boss@selo.test")).toBe(true);
    expect(JSON.stringify((await db.collection("auditLogs").where("target", "==", `railProviders/${id}`).get()).docs.map((d) => d.data()))).not.toContain(TOKEN);
  });
  it("the live gateway can't be broken by an edit", async () => {
    expect(await err((senders = [approved(1), approved(2)], save()))).toMatch(/wasn't changed/); senders = [approved(1), approved(2), approved(3)];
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
    expect(r.success).toBe(true); expect(sends[0]).toMatchObject({ messageType: "3", destinationAddress: "260977001010", sourceAddress: "Selo" });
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

describe("routing by network", () => {
  const SIX = [["97", "airtel"], ["77", "airtel"], ["96", "mtn"], ["76", "mtn"], ["95", "zamtel"], ["75", "zamtel"]];
  const split = (b: string | null = null, o: any = {}) => route("env", b, true, "super_admin", { networks: { mtn: id, zamtel: id }, ...o });
  const age = async (n: string, s: number) => { const { beemStore } = await import("../src/beem"); const x = (await beemStore.getSession(n))!; await beemStore.saveSession({ ...x, requestedAt: x.requestedAt - s * 1000, lastSentAt: (x.lastSentAt ?? x.requestedAt) - s * 1000 }); };
  beforeAll(async () => { await route("env"); await ready("airtel", false); });
  afterAll(async () => { await ready("airtel"); await route(id); });
  it("nothing saved keeps every network on Beem", async () => { expect(await ST.smsRoutingMap("otp")).toEqual({ airtel: "env", mtn: "env", zamtel: "env", other: "env" }); for (const [p] of SIX) expect((await ST.smsRouteFor(`+260${p}1234567`, "OTP_REQUESTED")).active).toBe("env"); });
  it("a pending Airtel doesn't block MTN and Zamtel; Super Admin only; audited", async () => {
    expect(await err(split(null, {}).then(() => route("env", null, true, "finance")))).toMatch(/admin role/);
    expect(await ST.smsRoutingMap("promotional")).toEqual({ airtel: "env", mtn: id, zamtel: id, other: "env" });
    await route("env", null, true, "super_admin", { networks: { airtel: id, mtn: id, zamtel: id } }); expect((await ST.smsRoutingMap("otp")).airtel).toBe("env"); await split(); // chosen but not confirmed: still Beem
    expect((await as(A.admin_railsOverview, {})).sms).toMatchObject({ routing: { otp: { airtel: "env", mtn: id } }, ready: { airtel: { otp: { confirmed: false } }, mtn: { otp: { confirmed: true } } } });
    expect((await db.collection("auditLogs").where("action", "==", "rails.route.sms").get()).docs.some((d) => d.get("after.networks.mtn") === id)).toBe(true);
    expect(await err(as(A.admin_railsProviderStatus, { id, enabled: false, reason: "Pause it" }))).toMatch(/network is routed/);
  });
  it("all six prefixes, in every format, go to their network's gateway", async () => {
    for (const [p, net] of SIX) for (const n of [`0${p}7654321`, `${p}7654321`, `260${p}7654321`, `+260${p}7654321`]) {
      const a = (await ST.smsRouteFor(n, "OTP_REQUESTED")).active; expect(a === "env" ? "env" : a.id, n).toBe(net === "airtel" ? "env" : id);
    }
  });
  it("order updates and codes follow the number: Airtel through Beem, MTN and Zamtel through SMSala as Selo", async () => {
    for (const [p, net] of SIX) { sends.length = 0; other.length = 0; await SMS.sendSms(`+260${p}7654321`, "SeloNaChipa: code 00417", { eventType: "DELIVERY_CODE" });
      expect(sends.length, p).toBe(net === "airtel" ? 0 : 1); if (sends[0]) { expect(sends[0]).toMatchObject({ sourceAddress: "Selo", messageText: "SeloNaChipa: code 00417" }); expect(other).toEqual([]); } }
  });
  it("sign-up and Resend: MTN and Zamtel stay on SMSala with the same code; Airtel keeps Beem and its code service", async () => {
    for (const n of ["260967001020", "260957001020"]) { sends.length = 0; other.length = 0; const a: any = await O.requestOtp(n, "signup", {}); await age(n, 61); const b: any = await O.requestOtp(n, "signup", {});
      expect([a.success, b.pinId]).toEqual([true, a.pinId]); expect(sends).toHaveLength(2); expect(sends[1].messageText).toBe(sends[0].messageText); expect(other).toEqual([]); }
    expect(await S.beemRole("+260977001020")).toEqual({ active: true, allowed: true }); expect(await S.beemRole("+260967001020")).toEqual({ active: false, allowed: false });
    delete process.env.BEEM_ALT_SENDER_IDS; expect((await S.smsRoutes("260977001020")).some((x) => x.id.startsWith("env:"))).toBe(false); // no second Beem sender
    expect((await S.smsRoutes("260967001020")).map((x) => x.id)).toEqual([id]); expect((await S.smsRoutes("260977001020")).map((x) => x.id)).not.toContain(id);
  });
  it("an unconfirmed Airtel never fails over to SMSala; a confirmed one may; a country setup can't get round it or change the sender", async () => {
    await split(id); sends.length = 0; expect((await SMS.sendSms("+260977001020", "SeloNaChipa: update")).ok).toBe(false); expect(sends).toEqual([]);
    expect((await S.smsRoutes("260977001020")).map((x) => x.id)).not.toContain(id);
    const p = (await ST.getProvider(id))!, m = { to: "+260977001020", text: "SeloNaChipa: update" };
    expect(await S.viaProvider(p, m, "Mabala", "260")).toMatchObject({ ok: false, error: expect.stringMatching(/isn't confirmed/) }); expect(sends).toEqual([]);
    await S.viaProvider(p, { ...m, to: "+260967001020" }, "Mabala", "260"); expect(sends[0].sourceAddress).toBe("Selo");
    await ready("airtel"); sends.length = 0; expect((await S.railSendSms(m))!.ok).toBe(true); expect(sends).toHaveLength(1); await ready("airtel", false);
  });
  it("OTP and promotional ready, transactional not: sign-up codes use SMSala, delivery codes and order updates stay on Beem", async () => {
    await split(); for (const n of ["mtn", "zamtel"]) await ready(n, false, ["transactional"]);
    expect(await ST.smsRoutingByType()).toMatchObject({ otp: { mtn: id, zamtel: id }, transactional: { airtel: "env", mtn: "env", zamtel: "env" }, promotional: { mtn: id } });
    for (const n of ["+260967001030", "+260957001030"]) {
      for (const ev of ["DELIVERY_CODE", "HUB_COLLECTION", "ORDER_READY_FOR_COLLECTION", "auto_handover_code", "property_release_code", "NOTICE", undefined]) { expect((await ST.smsRouteFor(n, ev)).active, String(ev)).toBe("env"); await SMS.sendSms(n, "SeloNaChipa: code 00417", { eventType: ev }); }
      expect(sends).toEqual([]); // never relabelled as OTP, never tried on SMSala
      expect(((await O.requestOtp(n.slice(1), "signup", {})) as any).success).toBe(true); expect(sends.map((x) => x.messageType)).toEqual(["3"]); sends.length = 0;
    }
    await route(id, null, true); expect(await S.railSendSms({ to: "+260967001030", text: "x", eventType: "DELIVERY_CODE" })).toBeNull(); // SMSala as the main gateway changes nothing
    await route("env", id); expect((await ST.smsRouteFor("+260967001030", "DELIVERY_CODE")).backup).toBeNull(); expect((await ST.smsRouteFor("+260967001030", "OTP_REQUESTED")).backup).not.toBeNull(); // nor as the backup
    await route(id, backup); other.length = 0; expect(await SMS.sendSms("+260967001030", "Code 00417", { eventType: "DELIVERY_CODE" })).toMatchObject({ ok: true, provider: "Backup" }); expect(sends).toEqual([]); // Beem first, then the backup
    await split(); for (const n of ["mtn", "zamtel"]) await ready(n, true, ["transactional"]); expect((await S.railSendSms({ to: "+260967001030", text: "x", eventType: "DELIVERY_CODE" }))!.ok).toBe(true); expect(sends[0].messageType).toBe("2");
  });
  it("a Zambia country setup on SMSala keeps unconfirmed messages on Beem too", async () => {
    const R = await import("../src/country/routing"), text = "SeloNaChipa: code 00417";
    await db.doc("countrySms/ZM").set({ enabled: true, primary: id, backup: null, senderId: "Mabala", destinations: { prefixes: ["9", "7"], lengths: [9] }, limits: {}, retry: { maxAttempts: 1 }, pricing: {} }); R.clearCountryCache();
    const x = await R.countrySendSms("+260977001031", text, { eventType: "DELIVERY_CODE", sensitive: true }); expect(x?.providerId).toBe("env"); expect(sends).toEqual([]);
    const y = await R.countrySendSms("+260967001031", text, { eventType: "DELIVERY_CODE", sensitive: true }); expect(y).toMatchObject({ ok: true, providerId: id }); expect(sends[0].sourceAddress).toBe("Selo");
    await db.doc("countrySms/ZM").delete(); R.clearCountryCache();
  });
  it("friend invitations never use SMSala", async () => {
    await route(id); expect((await ST.smsRouteFor("+260967001032", "FRIEND_INVITE")).active).toBe("env"); await SMS.sendSms("+260967001032", "Mary invited you to SeloNaChipa", { eventType: "FRIEND_INVITE" });
    expect(await S.sendWith((await ST.getProvider(id))!, { to: "+260967001032", text: "x", eventType: "FRIEND_INVITE" })).toMatchObject({ ok: false }); expect(sends).toEqual([]); await split();
  });
  it("MTN refused by SMSala goes to Beem only if Beem is the chosen backup", async () => {
    mode = "reject"; await split(); other.length = 0; await SMS.sendSms("+260967001021", "SeloNaChipa: update"); expect(other).toEqual([]);
    await split("env"); const r = (await S.railSendSms({ to: "+260967001021", text: "SeloNaChipa: update" }))!; expect(r.tried).toEqual([id, "env"]);
  });
  it("the backup can be the main gateway only when a network uses another one", async () => { expect(await err(route("env", "env"))).toMatch(/different provider/); });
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
    await promo("admin_sms_test", { id: c, msisdn: "0977001001" }); expect(sends.at(-1)).toMatchObject({ messageType: "1", messageText: expect.stringMatching(/^SeloNaChipa: Free delivery this weekend\nStop: selonachipa\.com\/o\/\w{11}$/) });
    expect(await err(promo("admin_sms_start", { id: c, confirm: "SEND 11" }))).toMatch(/12 people/);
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
  it("a mixed campaign uses each network's gateway, and keeps it when the routing changes", async () => {
    clock += 14 * 86_400_000; const air = [0, 1, 2].map((i) => `2609770${T.slice(-2).split("").map((c) => c.charCodeAt(0) % 10).join("")}90${i}`);
    await Promise.all(air.map((m, i) => db.doc(`users/promo-air-${T}-${i}`).set({ msisdn: `+${m}`, role: "BUYER", province: "Lusaka", accountStatus: "ACTIVE" }))); await consent(air);
    await route(backup, null, true, "super_admin", { networks: { mtn: id, zamtel: id } }); // Airtel through the other gateway
    const c = await start({ audience: { mode: "group", province: "Lusaka", role: "BUYER" } }); other.length = 0; sends.length = 0;
    expect((await get(c)).routing).toMatchObject({ airtel: backup, mtn: id }); expect((await get(c)).gateway).toBe("Airtel → Backup, MTN → SMSala, Zamtel → SMSala");
    await route("env"); await run();
    expect(other).toHaveLength(3); expect(sends.map((x) => x.destinationAddress).some((n) => air.includes(n))).toBe(false); expect(sends).toHaveLength(11);
    expect(await get(c)).toMatchObject({ status: "done", counts: { recipients: 14, accepted: 14 } }); expect(await C.campaignDelivery(c)).toMatchObject({ reported: 11 }); await route(id);
  });
  describe("people without an account", () => {
    const Z = Array.from({ length: 8 }, (_, i) => `26095770${String(1000 + i)}`), aud = { mode: "group", network: "zamtel" }, user = (k: string, n: string, o = {}) => db.doc(`users/z-${T}-${k}`).set({ msisdn: `+${n}`, role: "BUYER", province: "Lusaka", accountStatus: "ACTIVE", ...o });
    const look = (o = {}) => promo("admin_sms_preview", { text: "Free delivery this weekend", audience: { ...aud, ...o } });
    const got = () => sends.map((s) => s.destinationAddress).sort();
    beforeAll(async () => {
      clock += 14 * 86_400_000; await limits(); await consent(Z.slice(0, 7)); // Z[7] never agreed
      await user("a", Z[1]); await user("a2", Z[1], { role: "SELLER", province: "Southern" }); // two accounts, one number
      await user("s", Z[2], { accountStatus: "SUSPENDED" }); await user("s2", Z[2]); // a suspended account beside an active one
      await user("o", Z[3], { role: "SELLER" }); await user("o2", Z[3]); await db.doc(`growthProfiles/z-${T}-o`).set({ promoOptOut: true }); // turned promotions off in the app
      await db.doc(`msisdnIndex/+${Z[4]}`).set({ uid: `gone-${T}` }); // registered, but the account is gone
      await user("p", Z[5], { role: "SELLER", accountStatus: "PENDING_KYC" }); // waiting for approval isn't blocked
      await user("n", Z[7]);
    });
    it("only consent lets a number in; suspended, closed and opted-out accounts stay out; the split is shown", async () => {
      expect(await look()).toMatchObject({ recipients: 4, withAccount: 2, withoutAccount: 2, confirm: "SEND 4", leftOut: { optedOut: 1, blocked: 2, otherGroup: 0, noAccount: 0 } }); // Z0, Z1, Z5, Z6
      expect(await look({ province: "Lusaka" })).toMatchObject({ recipients: 2, withoutAccount: 0, leftOut: { optedOut: 1, blocked: 2, noAccount: 2 } });
      expect(await look({ role: "SELLER", province: "Southern" })).toMatchObject({ recipients: 1, leftOut: { otherGroup: 1, noAccount: 2, optedOut: 1 } });
      expect(await look({ mode: "one", msisdn: Z[0] })).toMatchObject({ recipients: 1, withoutAccount: 1 });
      expect(await look({ mode: "one", msisdn: Z[7] })).toMatchObject({ recipients: 0, leftOut: { noConsent: 1 } });
    });
    it("each number gets it once, with the Stop link, through its network's gateway, inside the hours and limits", async () => {
      const c = await start({ audience: aud }), at = clock; clock = Date.parse("2027-01-04T21:00:00+02:00"); await run(); expect(sends).toEqual([]); clock = at;
      await run(); await run(); expect(got()).toEqual([Z[0], Z[1], Z[5], Z[6]].sort()); expect(sends.every((s) => /\nStop: selonachipa\.com\/o\/\w{11}$/.test(s.messageText) && s.sourceAddress === "Selo")).toBe(true);
      expect(await get(c)).toMatchObject({ status: "done", counts: { recipients: 4, accepted: 4 } }); expect((await db.doc(`smsCampaigns/${c}/recipients/${Z[0]}`).get()).get("uid")).toBeNull();
      const d = await start({ audience: aud }); mode = "drop"; await run(); const once = got(); mode = "ok"; await run(); expect(got()).toEqual(once); expect((await get(d)).counts).toMatchObject({ unconfirmed: 4, accepted: 0 }); // never sent again
      const e = await start({ audience: aud }); await run(); expect(sends).toEqual([]); expect((await get(e)).counts.skipped).toBe(4); // two each this week already
      clock += 14 * 86_400_000; await limits({ dailyLimit: 3 }); await start({ audience: aud }); await run(); expect(sends).toHaveLength(3); clock += 86_400_000; await run(); expect(sends).toHaveLength(4); await limits();
    });
    it("everything is checked again just before sending: Stop, sign-up, suspension and closing", async () => {
      clock += 14 * 86_400_000; const c = await start({ audience: aud });
      expect((await http("POST", `/o/${await K.tokenFor(Z[0])}`)).status).toBe(200); // no account, pressed Stop
      await db.doc(`users/z-${T}-a`).update({ accountStatus: "SUSPENDED" }); // blocked after the start
      await user("new", Z[6], { accountStatus: "SUSPENDED" }); // had no account at the start
      await run(); expect(got()).toEqual([Z[5]]); expect((await get(c)).counts).toMatchObject({ recipients: 4, accepted: 1, skipped: 3 });
      expect((await db.doc(`smsCampaigns/${c}/recipients/${Z[6]}`).get()).get("reason")).toBe("account suspended or closed");
    });
    it("signing up later keeps the consent, once, and agrees to nothing else", async () => {
      const n = "260957702001"; clock += 14 * 86_400_000; await consent([n]); const before = await db.doc(`smsMarketing/${n}`).get(), one = { mode: "one", msisdn: n };
      expect(await look(one)).toMatchObject({ recipients: 1, withoutAccount: 1 }); const c = await start({ audience: one }); // signs up while the campaign is waiting
      await db.doc(`msisdnIndex/+${n}`).set({ uid: `z-${T}-late` }); await user("late", n); const acct = (await db.doc(`users/z-${T}-late`).get()).data();
      await run(); await run(); expect(got()).toEqual([n]); expect((await get(c)).counts.accepted).toBe(1);
      expect(await look(one)).toMatchObject({ recipients: 1, withAccount: 1, withoutAccount: 0 }); expect((await db.doc(`smsMarketing/${n}`).get()).get("consent")).toEqual(before.get("consent"));
      expect((await db.doc(`users/z-${T}-late`).get()).data()).toEqual(acct); expect((await db.doc(`growthProfiles/z-${T}-late`).get()).exists).toBe(false);
    });
    it("a name placeholder is refused, because nothing fills it in", async () => {
      for (const t of ["Hello {name}, free delivery", "Hello [First name], free delivery", "Hello <customer_name>, free delivery"]) expect(await err(promo("admin_sms_preview", { text: t, audience: aud }))).toMatch(/person's name/);
      expect((await promo("admin_sms_preview", { text: "Name your price this weekend", audience: aud })).text).toBe("SeloNaChipa: Name your price this weekend");
    });
  });
  it("an opt-out by phone number is recorded", async () => { await promo("admin_sms_optOut", { msisdn: "0967009999", reason: "Asked support" }); expect(await K.optedOut("+260967009999")).toBe(true); });
});

describe("codes kept for a resend", () => {
  it("are deleted when used, locked or expired, never while valid", async () => {
    const { beemStore } = await import("../src/beem"), { dropExpiredCodes, expireCopy } = await import("../src/codeCopies"), enc = async (n: string) => (await beemStore.getSession(n))!.codeEnc;
    const [a, b, c] = ["260967001040", "260967001041", "260967001042"]; sends.length = 0;
    const r: any = await O.requestOtp(a, "signup", {}); expect(await enc(a)).toBeTruthy(); await dropExpiredCodes(); expect(await enc(a)).toBeTruthy();
    await O.verifyOtp(r.pinId, /code is (\d{6})/.exec(sends[0].messageText)![1], a, {}); expect(await enc(a)).toBeNull();
    const w: any = await O.requestOtp(b, "signup", {}), good = /code is (\d{6})/.exec(sends[1].messageText)![1], bad = good === "111111" ? "222222" : "111111";
    for (let i = 0; i < 3; i++) { expect(await enc(b)).toBeTruthy(); await O.verifyOtp(w.pinId, bad, b, {}); } expect(await enc(b)).toBeNull();
    await O.requestOtp(c, "signup", {}); await dropExpiredCodes(Date.now() + 9 * 60_000); expect(await enc(c)).toBeTruthy(); await dropExpiredCodes(Date.now() + 11 * 60_000); expect(await enc(c)).toBeUndefined();
    const ref = db.doc(`codeCopyTest/${T}`), put = async (at: number) => { const x = db.batch(); x.set(ref, { enc: "sealed", other: 1 }); expireCopy(x, ref, at); await x.commit(); };
    await put(1_000); await put(5_000); await dropExpiredCodes(2_000); expect((await ref.get()).get("enc")).toBe("sealed"); // sent again: the later time counts
    await dropExpiredCodes(6_000); expect((await ref.get()).data()).toEqual({ other: 1 });
  });
});

describe("the page where people agree (selonachipa.com/sms)", () => {
  let W: typeof import("../src/smsPromo/consentPage"), ip = 0;
  const LIMITS = { open: true, perNumberPerDay: 3, perNumberPerMonth: 6, perAddressPerDay: 30, perDay: 500 };
  const page = (o = {}) => promo("admin_sms_consentPage", { ...LIMITS, reason: "Setting the page", ...o });
  const call = (step: string, body: any, o: { method?: string; ip?: string; origin?: string } = {}) => new Promise<{ status: number; body: any }>((done, bad) => { let status = 200;
    const res: any = { status: (s: number) => { status = s; return res; }, set: () => res, type: () => res, json: (x: any) => { done({ status, body: x }); return res; }, setHeader: () => res, getHeader: () => undefined, on: () => undefined };
    Promise.resolve(api({ method: o.method ?? "POST", path: `/api/sms/consent${step && `/${step}`}`, body, query: {}, headers: { "x-forwarded-for": o.ip ?? `10.0.0.${++ip}` }, get: (h: string) => h === "origin" ? o.origin : undefined, header: () => undefined, on: () => undefined }, res)).catch(bad); });
  const ask = (msisdn: string, o: any = {}, c = {}) => call("request", { msisdn, agree: true, wording: "1", ...o }, c);
  const code = () => /SeloNaChipa: (\d{6}) is your code to agree to get offers/.exec(sends.at(-1).messageText)![1];
  const check = (msisdn: string, pinId: string, pin: string) => call("verify", { msisdn, pinId, pin });
  const rec = async (n: string) => (await db.doc(`smsMarketing/${n}`).get()).data();
  const session = (n: string) => db.doc(`otpConsentSessions/${n}`);
  const older = async (n: string, s: number) => { const x = (await session(n).get()).data()!; await session(n).update({ requestedAt: x.requestedAt - s * 1000 }); };
  const today = async () => (await db.collection("smsConsentDays").get()).docs.reduce((t, d) => t + d.get("codes"), 0);
  const agree = async (n: string) => { const r = await ask(n); return check(n, r.body.pinId, code()); };
  beforeAll(async () => { W = await import("../src/smsPromo/consentPage"); await db.doc("config/smsConsentPage").delete(); await route(id); });
  afterAll(async () => { await db.doc("config/smsConsentPage").delete(); });

  it("is closed until a Super Admin opens it", async () => {
    expect((await call("", undefined, { method: "GET" })).body).toEqual({ open: false });
    expect((await ask("0977002001"))).toMatchObject({ status: 503, body: { reason: "closed" } }); expect(sends).toEqual([]);
    for (const f of ["admin_sms_consentPage", "admin_sms_consents", "admin_sms_consentLookup", "admin_sms_consentRemove"]) expect(await err(promo(f, { ...LIMITS, msisdn: "0977002001", reason: "Trying it" }, "operations"))).toMatch(/admin role/);
    expect(await err(page({ perDay: 0 }))).toMatch(/whole number/); await page();
    expect((await call("", undefined, { method: "GET" })).body).toEqual({ open: true });
  });
  it("the words on the page are the words that are saved, and the SMS is one part", async () => {
    const html = (await import("node:fs")).readFileSync(new URL("../../backoffice/public/sms.html", import.meta.url), "utf8"), t = await import("../src/smsala/text");
    expect(/id="wording">([^<]+)</.exec(html)![1]).toBe(W.WORDINGS[W.CURRENT_WORDING]); expect(/data-wording="([^"]+)"/.exec(html)![1]).toBe(W.CURRENT_WORDING); expect(/<input id="agree"[^>]*>/.exec(html)![0]).not.toMatch(/checked/);
    expect(t.gsmParts(W.consentCodeText("000482"))).toBe(1); expect(W.consentCodeText("000482")).toContain("000482");
  });
  it("works for all six prefixes, as OTP, with no account, saving only what is needed", async () => {
    for (const p of ["97", "77", "96", "76", "95", "75"]) {
      const n = `260${p}7002010`, r = await ask(`0${p}7002010`); expect(r.status).toBe(200); expect(sends.at(-1)).toMatchObject({ messageType: "3", destinationAddress: n, sourceAddress: "Selo" }); expect(JSON.stringify(r.body)).not.toContain(code());
      expect(await rec(n)).toBeUndefined(); // nothing is saved before the right code
      expect((await check(`0${p}7002010`, r.body.pinId, code())).body).toEqual({ success: true });
      const m = (await rec(n))!; expect(Object.keys(m).sort()).toEqual(["consent", "consentAtMs"]); expect(m.consent).toEqual({ atMs: expect.any(Number), source: "web_page", wording: W.WORDINGS["1"], wordingVersion: "1" });
      expect((await db.doc(`otp/+${n}`).get()).exists).toBe(false); expect((await db.collection("users").where("msisdn", "==", `+${n}`).get()).empty).toBe(true);
    }
    for (const bad of ["0557002010", "0211234567", "12", "", null]) expect((await ask(bad as any)).body.reason).toBe("invalid_number");
  });
  it("sends nothing unless the box is ticked, the words are current and the request comes from the site", async () => {
    for (const o of [{ agree: false }, { agree: undefined }, { agree: "true" }]) expect((await ask("0977002020", o)).body.reason).toBe("not_agreed");
    expect((await ask("0977002020", { wording: "0" })).status).toBe(409);
    expect((await ask("0977002020", {}, { origin: "https://example.com" })).status).toBe(403); expect(sends).toEqual([]);
    expect((await ask("0977002020", {}, { origin: "https://selonachipa.com" })).status).toBe(200);
  });
  it("a wrong, used-up or expired code saves nothing", async () => {
    const n = "260977002021", r = await ask(n), right = code(), wrong = right === "111111" ? "222222" : "111111";
    for (let i = 0; i < 3; i++) expect((await check(n, r.body.pinId, wrong)).status).toBe(400);
    expect((await check(n, r.body.pinId, right)).body.reason).toBe("beem_116"); expect(await rec(n)).toBeUndefined();
    const n2 = "260977002022", r2 = await ask(n2); await session(n2).update({ codeExpiresAt: Date.now() - 1 });
    expect((await check(n2, r2.body.pinId, code())).body.reason).toBe("beem_115"); expect(await rec(n2)).toBeUndefined();
  });
  it("a sign-up in progress is untouched, and neither code works for the other", async () => {
    const n = "260977002030", up: any = await O.requestOtp(n, "signup", {}), upCode = /code is (\d{6})/.exec(sends.at(-1).messageText)![1], before = (await db.doc(`otp_sessions/${n}`).get()).data();
    const r = await ask(n), c = code(); expect((await db.doc(`otp_sessions/${n}`).get()).data()).toEqual(before);
    expect((await check(n, up.pinId, upCode)).body.reason).toBe("session_mismatch"); if (upCode !== c) expect((await check(n, r.body.pinId, upCode)).status).toBe(400);
    expect((await O.verifyOtp(r.body.pinId, c, n, {})).success).toBe(false); expect(await rec(n)).toBeUndefined();
    expect((await check(n, r.body.pinId, c)).status).toBe(200); expect((await db.doc(`otp/+${n}`).get()).exists).toBe(false);
    expect((await O.verifyOtp(up.pinId, upCode, n, {}))).toMatchObject({ success: true, otpToken: expect.any(String) });
  });
  it("asking again within a minute sends nothing; later the same code goes out", async () => {
    const n = "260967002031", r = await ask(n), c = code(), used = await today();
    expect((await ask(n)).body.pinId).toBe(r.body.pinId); expect(sends).toHaveLength(1); expect(await today()).toBe(used);
    await older(n, 61); expect((await ask(n)).body.pinId).toBe(r.body.pinId); expect(sends).toHaveLength(2); expect(code()).toBe(c); expect(await today()).toBe(used + 1);
  });
  it("limits per number, per address and per day; a code that couldn't be sent doesn't count", async () => {
    const n = "260967002040"; await page({ perNumberPerDay: 2 });
    const used = await today(); mode = "reject"; expect((await ask(n)).status).toBe(503); expect(await today()).toBe(used); mode = "ok"; sends.length = 0;
    for (let i = 0; i < 2; i++) { expect((await ask(n)).status).toBe(200); await older(n, 61); } expect((await ask(n)).status).toBe(429); expect(sends).toHaveLength(2);
    await page({ perAddressPerDay: 2 }); for (const [x, s] of [["1", 200], ["2", 200], ["3", 429]] as const) expect((await ask(`26096700205${x}`, {}, { ip: "10.9.9.9" })).status).toBe(s);
    await page({ perDay: await today() + 1 }); const got = await Promise.all(["1", "2", "3", "4"].map((x) => ask(`26095700206${x}`))); expect(got.map((g) => g.status).sort()).toEqual([200, 429, 429, 429]);
    await page(); const logs = JSON.stringify((await db.collection("otp_logs").where("app_context", "==", "sms_consent/1").get()).docs.map((d) => d.data())); expect(logs).not.toContain("10.9.9.9");
  });
  it("answers are the same with an account and after agreeing; agreeing twice changes nothing", async () => {
    const n = "260957002070"; await db.doc(`msisdnIndex/+${n}`).set({ uid: "someone" }); const keys = ["expiresInSeconds", "pinId", "resendAfterSeconds", "success"];
    const a = await ask(n); expect(Object.keys(a.body).sort()).toEqual(keys); const c = code(); await check(n, a.body.pinId, c); const first = await rec(n);
    expect((await check(n, a.body.pinId, c)).status).toBe(200); // the first answer got lost on a slow connection
    const b = await ask(n); expect(Object.keys(b.body).sort()).toEqual(keys); expect((await check(n, b.body.pinId, code())).body).toEqual({ success: true }); expect(await rec(n)).toEqual(first);
  });
  it("the stop link wins after agreeing; agreeing again later works and the link still stops it", async () => {
    const n = "260977002080"; await agree(n); expect(K.hasConsent(await rec(n))).toBe(true); const link = await K.tokenFor(n);
    expect((await http("POST", `/o/${link}`)).status).toBe(200); expect(K.hasConsent(await rec(n))).toBe(false); expect(await K.optedOut(`+${n}`)).toBe(true);
    expect((await agree(n)).status).toBe(200); expect(K.hasConsent(await rec(n))).toBe(true); expect(await K.tokenFor(n)).toBe(link);
    await http("POST", `/o/${link}`); expect(K.hasConsent(await rec(n))).toBe(false);
  });
  it("a Super Admin sees counts, finds a number and removes its consent, all audited", async () => {
    const n = "260977002010", o = await promo("admin_sms_consents"); expect(o.totals.find((x: any) => x.source === "web_page").agreed).toBeGreaterThanOrEqual(8); expect(o.days.filter((x: any) => x.source === "web_page").reduce((t: number, x: any) => t + x.agreed, 0)).toBeGreaterThanOrEqual(8); expect(JSON.stringify(o)).not.toContain("0020");
    expect(await promo("admin_sms_consentLookup", { msisdn: "0977002010" })).toMatchObject({ agreed: true, consent: { source: "web_page", wordingVersion: "1" } });
    expect(await err(promo("admin_sms_consentRemove", { msisdn: n }))).toMatch(/reason/); await promo("admin_sms_consentRemove", { msisdn: n, reason: "Asked support" });
    expect(K.hasConsent(await rec(n))).toBe(false); expect(await promo("admin_sms_consentLookup", { msisdn: n })).toMatchObject({ agreed: false, consent: null });
    for (const action of ["sms.promo.consentView", "sms.promo.consentRemove", "sms.promo.consentPage"]) { const s = JSON.stringify((await db.collection("auditLogs").where("action", "==", action).get()).docs.map((d) => d.data())); expect(s.length, action).toBeGreaterThan(2); expect(s).not.toContain(n); }
  });
});
