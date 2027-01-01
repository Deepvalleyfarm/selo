/** Demo stand-ins for the providers page (illustrative; nothing is saved or sent). */
const now = Date.now();
const sms: any = { active: "env", backup: null, autoFailover: true, updatedAt: null, updatedBy: null };
const health = (ok: number, fail: number) => ({ ok, fail, lastOkAt: now - 60_000, lastFailAt: null, lastError: null });
const networks: any = { airtel: null, mtn: null, zamtel: null }, ready: any = Object.fromEntries(["airtel", "mtn", "zamtel"].map((n) => [n, { otp: { confirmed: n !== "airtel" }, transactional: { confirmed: false }, promotional: { confirmed: n !== "airtel" } }]));
const routing = () => Object.fromEntries(["otp", "transactional", "promotional"].map((t) => [t, Object.fromEntries(Object.keys(ready).map((n) => { const g = networks[n] ?? sms.active; return [n, g !== "env" && !ready[n][t].confirmed ? "env" : g]; }))]));
export const providersDemoFns: Record<string, (d: any) => unknown> = {
  admin_railsOverview: () => ({
    routes: { payments: { active: "env", backup: null, autoFailover: true }, sms: { ...sms }, email: { active: "env", backup: null, autoFailover: true } },
    deployment: { payments: { name: "Lipila (deployment settings)", problem: null, health: health(812, 4) }, sms: { name: "Beem (deployment settings, sender Mabala)", problem: null, health: health(2310, 41) }, email: { name: "None (email off)", problem: null, health: null } },
    providers: [{ id: "rp_sms_smsala_demo", kind: "sms", type: "smsala", name: "SMSala", status: "enabled", config: { batchSize: 50, ratePerSecond: 2 }, secretHints: { apiToken: "…demo" }, health: null, webhookUrl: null, lastTest: null, updatedAt: now, updatedBy: "demo" }],
    sms: { cacheSeconds: 30, networks: { ...networks }, ready: JSON.parse(JSON.stringify(ready)), routing: routing(), override: null, results: [["env", "airtel", 420, 398, 12, 371], ["env", "mtn", 388, 341, 30, 322], ["env", "zamtel", 96, 61, 28, 55]].map(([gateway, network, sent, delivered, failed, entered]) => ({ gateway, network, sent, delivered, failed, entered })) },
  }),
  admin_railsSetRoute: (d) => { if (d.kind === "sms") { Object.assign(networks, { airtel: null, mtn: null, zamtel: null }, d.networks); Object.assign(sms, { active: d.active, backup: d.backup, autoFailover: d.autoFailover, updatedAt: Date.now(), updatedBy: "demo" }); } return { ok: true }; },
  admin_sms_networkReady: (d) => { ready[d.network][d.type].confirmed = d.confirmed; return { ok: true }; },
  admin_railsTest: (d) => d.test === "senders" ? { ok: false, checks: [{ type: "promotional", sender: "Selo", approved: false }, { type: "transactional", sender: "Selo", approved: true }, { type: "otp", sender: "Selo", approved: true }], approved: [{ senderId: "Selo", typeName: "OTP", status: "Approved" }] }
    : d.test === "ready" ? { missing: ['Sender "Selo" isn\'t approved for Zambia for promotional SMS.'] } : { ok: true },
};
