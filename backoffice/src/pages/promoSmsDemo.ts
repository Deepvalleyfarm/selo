/** Demo stand-ins for promotional SMS (illustrative; nothing is sent). */
const now = Date.now();
let settings: any = { startHour: 8, endHour: 20, dailyLimit: 1000, weeklyPerCustomer: 2, costPerPartNgwee: 25 };
let page: any = { open: false, perNumberPerDay: 3, perNumberPerMonth: 6, perAddressPerDay: 30, perDay: 500 };
const campaigns: any[] = [{ id: "demoCampaign01", name: "Weekend groceries", text: "SeloNaChipa: free delivery on groceries this weekend in Lusaka.", parts: 1, length: 99, audience: { mode: "group", province: "Lusaka", network: null, role: "BUYER" }, status: "paused",
  gateway: "SMSala", counts: { recipients: 420, accepted: 150, refused: 2, unconfirmed: 0, skipped: 5 }, note: null, test: { ok: true, atMs: now - 3_600_000, to: "…456", error: null }, createdAtMs: now - 7_200_000, createdBy: "demo", startedAtMs: now - 3_000_000, doneAtMs: null }];
const find = (id: string) => { const c = campaigns.find((x) => x.id === id); if (!c) throw new Error("Campaign not found."); return c; };
export const promoSmsDemoFns: Record<string, (d: any) => unknown> = {
  admin_sms_overview: () => ({ settings, withinHours: true, sentToday: 150, consentRecords: 460, optOuts: 12, sources: ["paper_form", "online_form", "in_person", "phone_call", "sms_or_whatsapp", "event"], gateway: "Airtel → Beem, MTN → SMSala, Zamtel → SMSala", campaigns: campaigns.map((c) => ({ ...c })) }),
  admin_sms_campaign: (d) => ({ ...find(d.id), delivery: { reported: 150, delivered: 141, failed: 3 } }),
  admin_sms_settings: (d) => { settings = { ...settings, ...d }; return { ok: true }; },
  admin_sms_consent: (d) => ({ saved: String(d.numbers).split(/[\n,;]+/).filter((x) => x.trim()).length, alreadyNewer: 0, stillOptedOut: 0, invalid: 0 }),
  admin_sms_consents: () => ({ page, totals: [{ source: "paper_form", agreed: 410 }, { source: "web_page", agreed: 50 }], days: [{ day: "2026-12-30", source: "web_page", agreed: 31, stopped: 1 }, { day: "2026-12-29", source: "web_page", agreed: 19, stopped: 0 }], partial: false }),
  admin_sms_consentLookup: (d) => ({ msisdn: d.msisdn, agreed: true, consent: { atMs: now - 86_400_000, source: "web_page", wording: "Send me offers and news from SeloNaChipa by SMS. You can stop at any time.", wordingVersion: "1" }, optedOutAtMs: null }),
  admin_sms_consentRemove: () => ({ ok: true }),
  admin_sms_consentPage: (d) => { const { reason, ...x } = d; void reason; page = x; return { ok: true }; },
  admin_sms_optOut: () => ({ ok: true }),
  admin_sms_preview: (d) => { const filtered = !!(d.audience?.province || d.audience?.role), recipients = d.audience?.mode === "one" ? 1 : 420, outside = filtered || recipients === 1 ? 0 : 38, length = String(d.text ?? "").length + 36, parts = length <= 160 ? 1 : Math.ceil(length / 153);
    return { recipients, withAccount: recipients - outside, withoutAccount: outside, leftOut: { noConsent: 0, optedOut: 12, blocked: 1, otherGroup: 2, noAccount: filtered ? 38 : 0 }, length, parts, totalParts: recipients * parts, costNgwee: settings.costPerPartNgwee == null ? null : recipients * parts * settings.costPerPartNgwee, confirm: `SEND ${recipients}`, text: d.text, gateway: "Airtel → Beem, MTN → SMSala, Zamtel → SMSala", days: 1 }; },
  admin_sms_save: (d) => { const id = d.id ?? `demo${Date.now()}`, old = campaigns.find((c) => c.id === id);
    const c = { id, name: d.name, text: d.text, parts: 1, length: String(d.text).length + 36, audience: d.audience, status: "draft", gateway: null, counts: { recipients: 0, accepted: 0, refused: 0, unconfirmed: 0, skipped: 0 }, note: null, test: null, createdAtMs: Date.now(), createdBy: "demo", startedAtMs: null, doneAtMs: null };
    if (old) Object.assign(old, c); else campaigns.unshift(c); return { id }; },
  admin_sms_test: (d) => { find(d.id).test = { ok: true, atMs: Date.now(), to: `…${String(d.msisdn).slice(-3)}`, error: null }; return { ok: true }; },
  admin_sms_start: (d) => { const c = find(d.id); c.status = "running"; c.gateway = "SMSala"; c.startedAtMs = Date.now(); c.counts.recipients = Number(String(d.confirm).replace(/\D/g, "")); return { recipients: c.counts.recipients }; },
  admin_sms_control: (d) => { const s = ({ pause: "paused", resume: "running", cancel: "cancelled" } as any)[d.action]; find(d.id).status = s; return { status: s }; },
};
