/** Demo stand-ins for the providers page (illustrative; nothing is saved or sent). */
const now = Date.now();
const sms: any = { active: "env", backup: null, autoFailover: true, updatedAt: null, updatedBy: null };
const health = (ok: number, fail: number) => ({ ok, fail, lastOkAt: now - 60_000, lastFailAt: null, lastError: null });
export const providersDemoFns: Record<string, (d: any) => unknown> = {
  admin_railsOverview: () => ({
    routes: { payments: { active: "env", backup: null, autoFailover: true }, sms: { ...sms }, email: { active: "env", backup: null, autoFailover: true } },
    deployment: { payments: { name: "Lipila (deployment settings)", problem: null, health: health(812, 4) }, sms: { name: "Beem (deployment settings, sender SeloNaChipa)", problem: null, health: health(2310, 41) }, email: { name: "None (email off)", problem: null, health: null } },
    providers: [{ id: "rp_sms_smsala_demo", kind: "sms", type: "smsala", name: "SMSala", status: "enabled", config: { otpSender: "SeloNaChipa", transactionalSender: "SeloNaChipa", promotionalSender: "SeloOffers", batchSize: 50, ratePerSecond: 2 }, secretHints: { apiToken: "…demo" }, health: null, webhookUrl: null, lastTest: null, updatedAt: now, updatedBy: "demo" }],
    sms: { cacheSeconds: 30, override: null, results: [["env", "airtel", 420, 398, 12, 371], ["env", "mtn", 388, 341, 30, 322], ["env", "zamtel", 96, 61, 28, 55]].map(([gateway, network, sent, delivered, failed, entered]) => ({ gateway, network, sent, delivered, failed, entered })) },
  }),
  admin_railsSetRoute: (d) => { if (d.kind === "sms") { if (d.active !== "env") throw new Error("SMSala can't be the production gateway yet. No test SMS was accepted in the last 24 hours. Send one with Test."); Object.assign(sms, { active: d.active, backup: d.backup, autoFailover: d.autoFailover, updatedAt: Date.now(), updatedBy: "demo" }); } return { ok: true }; },
  admin_railsTest: (d) => d.test === "senders" ? { ok: false, checks: [{ type: "promotional", sender: "SeloOffers", approved: false }, { type: "transactional", sender: "SeloNaChipa", approved: true }, { type: "otp", sender: "SeloNaChipa", approved: true }], approved: [{ senderId: "SeloNaChipa", typeName: "OTP", status: "Approved" }] }
    : d.test === "ready" ? { missing: ['Sender "SeloOffers" isn\'t approved for Zambia for promotional SMS.'] } : { ok: true },
};
