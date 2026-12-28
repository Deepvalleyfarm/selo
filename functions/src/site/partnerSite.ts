/**
 * selonachipa.com partner landing page: the public "Become a Territory Partner" form, its branded emails, and the
 * back office decision on website applications.
 *
 * Flow:
 *   1. site_landing    countries configured on the platform (operating ones coloured on the map) with their cities,
 *                      and the business modules.
 *   2. site_apply      the form (no account needed): full name, business name (optional), email, phone, modules,
 *                      country, cities, ID and company registration. Saved as franchiseApplications/{id} with
 *                      channel "website" and status WEB_RECEIVED (it appears in the back office Partner applications
 *                      list), files in Storage under partner-applications/{id}/. The applicant gets a confirmation
 *                      email; the Partnership Team inbox gets a copy.
 *   3. Review, approval (all or some modules and territories), payment link or manual payment, activation and the
 *      welcome email with login details: see partnerFlow.ts.
 *
 * Emails go out from admin@selonachipa.com as "SeloNaChipa Partnership Team" through the active email provider
 * (back office → Payment, SMS & email providers). The provider must allow that sender (verified domain).
 */
import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../config";
import { normaliseMsisdn } from "../domain";
import { audit } from "../util";

export const PARTNERSHIP = {
  from: "admin@selonachipa.com", fromName: "SeloNaChipa Partnership Team", email: "admin@selonachipa.com",
  phone: "+260 978 070 734", web: "www.selonachipa.com", portal: "https://selonachipa.com/business",
};
const HOME = "ZM";
const MAX_FILE = 5 * 1024 * 1024;
type Req = { auth?: { uid: string; token?: Record<string, unknown> } | null; data?: any; rawRequest?: any };
const s = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "");
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

/* ------------------------------------------------------------------ pure helpers (unit-tested) */

/** Detects the file type from its first bytes: only JPEG, PNG and PDF are accepted. */
export function sniffFile(b: Buffer): { ext: "jpg" | "png" | "pdf"; type: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: "png", type: "image/png" };
  if (b.length > 4 && b.subarray(0, 5).toString("latin1") === "%PDF-") return { ext: "pdf", type: "application/pdf" };
  return null;
}

export interface WebApplicationInput {
  fullName: string; businessName: string | null; email: string; msisdn: string; modules: string[]; countryCode: string; cities: string[]; message: string;
}
/** Validates the form. Returns the cleaned values or the list of what to fix (shown to the applicant). */
export function cleanApplication(d: any, opts: { moduleIds: string[]; countries: Record<string, string[]> }): { value?: WebApplicationInput; problems: string[] } {
  const p: string[] = [];
  const fullName = s(d?.fullName, 100), businessName = s(d?.businessName, 120) || null, email = s(d?.email, 120).toLowerCase();
  const countryCode = s(d?.countryCode, 2).toUpperCase();
  const msisdn = normaliseMsisdn(String(d?.phone ?? "")) ?? (/^\+\d{9,15}$/.test(String(d?.phone ?? "").replace(/[\s-]/g, "")) ? String(d.phone).replace(/[\s-]/g, "") : null);
  const modules = [...new Set((Array.isArray(d?.modules) ? d.modules : []).map((m: unknown) => String(m)))].filter((m) => opts.moduleIds.includes(m as string)) as string[];
  const allowedCities = opts.countries[countryCode];
  const cities = [...new Set((Array.isArray(d?.cities) ? d.cities : []).map((c: unknown) => s(c, 60)).filter(Boolean))] as string[];
  if (fullName.split(" ").filter(Boolean).length < 2) p.push("Enter your full names (first and last name).");
  if (!EMAIL.test(email)) p.push("Enter a valid email address.");
  if (!msisdn) p.push("Enter a valid contact number, including the country code (for example +260 97 1234567).");
  if (!modules.length) p.push("Choose at least one business module.");
  if (!allowedCities) p.push("Choose a country.");
  else if (!cities.length) p.push("Choose at least one city.");
  else if (cities.some((c) => !allowedCities.includes(c))) p.push("Choose cities from the list for that country.");
  if (cities.length > 15) p.push("Choose up to 15 cities.");
  if (p.length) return { problems: p };
  return { value: { fullName, businessName, email, msisdn: msisdn!, modules, countryCode, cities, message: s(d?.message, 1500) }, problems: [] };
}

/** Application reference shown to the applicant: SNP-2026-AB12CD. */
export const webRef = (id: string, atMs: number) => `SNP-${new Date(atMs).getUTCFullYear()}-${id.slice(0, 6).toUpperCase()}`;

/** "Dr Eunifridah Simuyaba" → "Dr Simuyaba"; "Inonge Imasiku" → "Inonge". Pure. */
export function greetName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const title = /^(dr|mr|mrs|ms|miss|prof|eng|rev|hon|sir|madam)\.?$/i;
  if (parts.length >= 2 && title.test(parts[0])) return `${parts[0].replace(/\.$/, "")} ${parts[parts.length - 1]}`;
  return parts[0] ?? "";
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** The Partnership Team's signature (text and HTML). */
export const SIGNATURE_TEXT = `Warm regards,\n\nSeloNaChipa Partnership Team\nSeloNaChipa · a Deep Valley Farms Limited company\n${PARTNERSHIP.email} | ${PARTNERSHIP.phone} | ${PARTNERSHIP.web}`;

/**
 * Branded email: SeloNaChipa red header with the wordmark, the message, an optional table (label → value), an optional
 * button, and the Partnership Team signature. Inline styles only (email clients ignore style sheets).
 */
export function brandedEmail(o: { preheader: string; title: string; greeting: string; paragraphs: string[]; table?: [string, string][]; tableTitle?: string; button?: { label: string; url: string }; after?: string[] }) {
  const p = (t: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#1A1A2E">${esc(t)}</p>`;
  const table = o.table?.length ? `${o.tableTitle ? `<p style="margin:18px 0 8px;font-size:13px;font-weight:bold;letter-spacing:.5px;color:#9E001B;text-transform:uppercase">${esc(o.tableTitle)}</p>` : ""}
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin:0 0 18px;font-size:14px">${o.table.map(([k, v], i) =>
    `<tr><td style="padding:9px 12px;border-bottom:1px solid #ECECF0;color:#6B6B78;${i === o.table!.length - 1 && /total/i.test(k) ? "font-weight:bold;color:#1A1A2E;" : ""}">${esc(k)}</td><td style="padding:9px 12px;border-bottom:1px solid #ECECF0;text-align:right;color:#1A1A2E;font-weight:bold">${esc(v)}</td></tr>`).join("")}</table>` : "";
  const button = o.button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 22px"><tr><td style="background:#CC0023;border-radius:24px"><a href="${esc(o.button.url)}" style="display:inline-block;padding:12px 26px;color:#ffffff;font-weight:bold;font-size:15px;text-decoration:none">${esc(o.button.label)}</a></td></tr></table>` : "";
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F4F4F7">
<span style="display:none;max-height:0;overflow:hidden">${esc(o.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F4F7;padding:24px 0"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;font-family:Arial,Helvetica,sans-serif">
<tr><td style="background:#1A1A2E;padding:22px 28px"><span style="font-size:24px;font-weight:bold;color:#ffffff">Selo</span><span style="font-size:24px;font-weight:bold;color:#FF4D67">NaChipa</span>
<div style="color:#FF8A9C;font-size:11px;letter-spacing:2px;margin-top:4px">TERRITORY PARTNERSHIPS</div></td></tr>
<tr><td style="height:5px;background:#CC0023"></td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:21px;color:#1A1A2E">${esc(o.title)}</h1>
${p(o.greeting)}${o.paragraphs.map(p).join("")}${table}${button}${(o.after ?? []).map(p).join("")}
<p style="margin:22px 0 0;font-size:15px;line-height:1.6;color:#1A1A2E">Warm regards,</p>
<p style="margin:10px 0 0;font-size:15px;line-height:1.5;color:#1A1A2E"><b>SeloNaChipa Partnership Team</b><br><span style="color:#6B6B78;font-size:13px">SeloNaChipa · a Deep Valley Farms Limited company</span></p>
<p style="margin:6px 0 0;font-size:13px;color:#6B6B78"><a href="mailto:${PARTNERSHIP.email}" style="color:#CC0023;text-decoration:none">${PARTNERSHIP.email}</a> &nbsp;|&nbsp; ${esc(PARTNERSHIP.phone)} &nbsp;|&nbsp; <a href="https://${PARTNERSHIP.web}" style="color:#CC0023;text-decoration:none">${PARTNERSHIP.web}</a></p>
</td></tr>
<tr><td style="background:#FFF0F2;padding:14px 28px;font-size:11px;color:#6B6B78;line-height:1.5">You are receiving this email because you applied to become a SeloNaChipa Territory Partner at ${PARTNERSHIP.web}. If this wasn't you, reply to this email and we'll remove your details.</td></tr>
</table></td></tr></table></body></html>`;
  const text = [o.title, "", o.greeting, "", ...o.paragraphs.flatMap((x) => [x, ""]),
    ...(o.table?.length ? [o.tableTitle ? o.tableTitle.toUpperCase() : "", ...o.table.map(([k, v]) => `${k}: ${v}`), ""] : []),
    ...(o.button ? [`${o.button.label}: ${o.button.url}`, ""] : []), ...(o.after ?? []).flatMap((x) => [x, ""]), SIGNATURE_TEXT].join("\n");
  return { html, text };
}

export function receivedEmail(a: { ref: string; fullName: string; businessName: string | null; countryName: string; cities: string[]; modules: string[] }) {
  const first = greetName(a.fullName);
  return brandedEmail({
    preheader: `We've received your Territory Partner application ${a.ref}.`,
    title: "We've received your application",
    greeting: `Dear ${first},`,
    paragraphs: [
      "Thank you for applying to become a SeloNaChipa Territory Partner. Your application has been received and is now with our Partnership Team for review.",
      "We'll check your details and documents and get back to you by email, usually within five working days. If we need anything else, we'll contact you on the email address or phone number you gave us.",
    ],
    tableTitle: "Your application", table: [["Reference", a.ref], ...(a.businessName ? [["Business", a.businessName] as [string, string]] : []), ["Country", a.countryName],
      ["Cities", a.cities.join(", ")], ["Business modules", a.modules.join(", ")]],
    after: ["Please keep your reference number for any questions. You can reply to this email or call us on " + PARTNERSHIP.phone + "."],
  });
}

/** Approval: what was approved (and what wasn't), the fees as quoted from the fee rule, and the payment link. */
export function approvalEmail(a: { ref: string; fullName: string; modules: string[]; territories: string[]; notApproved: string[]; lines: [string, string][]; payUrl: string;
  expiresOn: string; note?: string | null }) {
  const first = greetName(a.fullName);
  return brandedEmail({
    preheader: `Good news: your Territory Partner application ${a.ref} has been approved.`,
    title: "Your application has been approved",
    greeting: `Dear ${first},`,
    paragraphs: [
      `Congratulations! We're pleased to tell you that your application to become a SeloNaChipa Territory Partner (${a.ref}) has been approved for:`,
      `Business modules: ${a.modules.join(", ")}.`,
      `Territories: ${a.territories.join(", ")}.`,
      ...(a.notApproved.length ? [`Not approved at this time: ${a.notApproved.join(", ")}.`] : []),
      ...(a.note ? [a.note] : []),
      "To secure your territories, please pay the application fee and the territory subscription below.",
    ],
    tableTitle: "Fees to pay", table: a.lines,
    button: { label: "Pay now by mobile money", url: a.payUrl },
    after: [
      `The payment link is personal to you and works until ${a.expiresOn}. If you'd rather pay by bank transfer or another way, reply to this email or call ${PARTNERSHIP.phone} and we'll record your payment for you.`,
      "As soon as your payment is received we'll email you to confirm, with your login details for your partner dashboard.",
    ],
  });
}

/** Payment received and partnership live: receipt, dashboard address and login details (temporary PIN to reset on first sign-in). */
export function welcomeEmail(a: { ref: string; fullName: string; amount: string; paymentRef: string; paidOn: string; msisdn: string; tempPin: string | null; expiresOn: string | null;
  dashboard: string; address: string | null; agreementWaiting: boolean }) {
  const first = greetName(a.fullName);
  return brandedEmail({
    preheader: `Payment received: welcome to SeloNaChipa, Territory Partner. Your login details are inside.`,
    title: "Welcome, Territory Partner",
    greeting: `Dear ${first},`,
    paragraphs: [
      `Your application (${a.ref}) has been successful and we've received your payment. Welcome to SeloNaChipa as a Territory Partner!`,
      "Your partner dashboard is ready. From it you and your staff manage your territory, your customers, your team and your earnings.",
      "Your onboarding pack is attached (PDF). It shows how to set up your support contacts and your staff, and how to bring buyers, sellers, agents and drivers onto SeloNaChipa with your referral code.",
    ],
    tableTitle: "Payment and login details", table: [["Amount received", a.amount], ["Payment reference", a.paymentRef], ["Date", a.paidOn], ["Partner dashboard", a.dashboard],
      ...(a.address ? [["Your own address", a.address] as [string, string]] : []), ["Login (phone number)", a.msisdn],
      [a.tempPin ? "Temporary PIN" : "PIN", a.tempPin ?? "Your existing SeloNaChipa PIN"]],
    button: { label: "Open your partner dashboard", url: a.dashboard },
    after: [
      ...(a.tempPin ? [`For your security you'll be asked to choose your own 5-digit PIN the first time you sign in. The temporary PIN can only be used to set your new PIN, and it expires on ${a.expiresOn}. Never share your PIN with anyone, including SeloNaChipa staff.`]
        : ["You already have a SeloNaChipa account with this phone number, so sign in with the PIN you already use. If you've forgotten it, use \"Forgot PIN\" in the SeloNaChipa app."]),
      ...(a.agreementWaiting ? ["Your first step after signing in: read and accept your partner agreement (Agreement page). Your territory goes live as soon as it is accepted."] : []),
    ],
  });
}

export function rejectEmail(a: { ref: string; fullName: string; reason: string }) {
  const first = greetName(a.fullName);
  return brandedEmail({
    preheader: `An update on your Territory Partner application ${a.ref}.`,
    title: "An update on your application",
    greeting: `Dear ${first},`,
    paragraphs: [
      `Thank you for your interest in becoming a SeloNaChipa Territory Partner and for the time you took to apply (${a.ref}).`,
      "After careful review, we're unable to approve your application at this time.",
      ...(a.reason ? [`Reason: ${a.reason}`] : []),
      "You're welcome to apply again in future, for example for another territory. If you have any questions, simply reply to this email.",
    ],
  });
}

/* ------------------------------------------------------------------ data */

const nameOf = async (cc: string) => {
  const { LAUNCH_COUNTRIES } = await import("../phone");
  return LAUNCH_COUNTRIES.find((c) => c.code === cc)?.name ?? cc;
};

/**
 * Countries configured on the platform (Zambia plus every country in the back office's Countries list), whether each is
 * operating (pilot or active: red on the map), and the cities applicants can choose: published territories open for
 * applications plus the active cities from Zones & cities.
 */
export async function landingData() {
  const [cs, ts] = await Promise.all([db.collection("countries").get(), db.collection("territories").where("published", "==", true).get()]);
  const { serviceCities } = await import("../country/local");
  const { MODULES } = await import("../franchise/modules");
  const rows: { code: string; name: string; operating: boolean; status: string; cities: { name: string; territoryId: string | null }[] }[] = [];
  const codes = new Map<string, { name: string; status: string }>([[HOME, { name: "Zambia", status: "active" }]]);
  for (const d of cs.docs) codes.set(d.id, { name: String(d.get("name") ?? (await nameOf(d.id))), status: d.id === HOME ? "active" : String(d.get("operatingStatus") ?? "configured") });
  for (const [code, c] of codes) {
    const cities = new Map<string, string | null>();
    for (const t of ts.docs) {
      const x = t.data();
      if (x.countryCode !== code || x.status !== "active" || x.operatingMode === "partner") continue;
      cities.set(String(x.name), t.id);
    }
    for (const sc of await serviceCities(code).catch(() => [])) if (!cities.has(sc.name)) cities.set(sc.name, null);
    rows.push({ code, name: c.name, operating: ["pilot", "active"].includes(c.status), status: c.status,
      cities: [...cities].map(([name, territoryId]) => ({ name, territoryId })).sort((a, b) => a.name.localeCompare(b.name)) });
  }
  return {
    countries: rows.sort((a, b) => (a.code === HOME ? -1 : b.code === HOME ? 1 : a.name.localeCompare(b.name))),
    modules: MODULES.map((m) => ({ id: m.id, label: m.label, summary: m.summary })),
    contact: { email: PARTNERSHIP.email, phone: PARTNERSHIP.phone, web: PARTNERSHIP.web },
  };
}

async function rateLimit(key: string, max: number) {
  const ref = db.doc(`siteRate/${createHash("sha256").update(key).digest("hex").slice(0, 40)}_${new Date().toISOString().slice(0, 10)}`);
  const n = await db.runTransaction(async (tx) => { const c = Number((await tx.get(ref)).get("n") ?? 0); tx.set(ref, { n: c + 1, expireAt: new Date(Date.now() + 2 * 86_400_000) }, { merge: true }); return c + 1; });
  if (n > max) throw new HttpsError("resource-exhausted", "Too many applications from here today. Please try again tomorrow or email " + PARTNERSHIP.email + ".");
}

async function saveFile(appId: string, name: string, b64: unknown, label: string, required: boolean): Promise<string | null> {
  if (typeof b64 !== "string" || !b64) { if (required) throw new HttpsError("invalid-argument", `Attach ${label}.`); return null; }
  const buf = Buffer.from(b64.replace(/^data:[^;]+;base64,/, ""), "base64");
  if (buf.length > MAX_FILE) throw new HttpsError("invalid-argument", `${label[0].toUpperCase()}${label.slice(1)} is too large (5 MB maximum).`);
  const t = sniffFile(buf);
  if (!t) throw new HttpsError("invalid-argument", `${label[0].toUpperCase()}${label.slice(1)} must be a photo (JPG or PNG) or a PDF.`);
  const path = `partner-applications/${appId}/${name}-${randomUUID().slice(0, 8)}.${t.ext}`;
  await getStorage().bucket().file(path).save(buf, { contentType: t.type, resumable: false, metadata: { cacheControl: "private, max-age=0" } });
  return path;
}

/* ------------------------------------------------------------------ handlers (served by site_api) */

async function site_landing() { return landingData(); }

async function site_apply(req: Req) {
  const d = req.data ?? {};
  if (s(d.website, 100)) return { ok: true, ref: "SNP-RECEIVED" }; // honeypot: bots fill the hidden field; humans never see it
  const ipKey = String(req.rawRequest?.headers?.["x-forwarded-for"] ?? req.rawRequest?.ip ?? "unknown").split(",")[0].trim();
  const land = await landingData();
  const countries = Object.fromEntries(land.countries.map((c) => [c.code, c.cities.map((x) => x.name)]));
  const { value: v, problems } = cleanApplication(d, { moduleIds: land.modules.map((m) => m.id), countries });
  if (!v) throw new HttpsError("invalid-argument", problems.join(" "));
  await rateLimit(`ip:${ipKey}`, 5);
  await rateLimit(`email:${v.email}`, 3);
  const r = await storeApplication(v, d, land, { channel: "website", by: "website" });
  return { ok: true, ref: r.ref, emailed: r.emailed };
}

/**
 * Save an application (website form or a Super Admin registering a partner in the back office): documents to Storage,
 * the record as status WEB_RECEIVED, the branded "received" email to the applicant and a copy to the Partnership Team.
 */
export async function storeApplication(v: WebApplicationInput, d: any, land: Awaited<ReturnType<typeof landingData>>, o: { channel: "website" | "admin"; by: string }) {
  const ref = db.collection("franchiseApplications").doc();
  const idDocument = await saveFile(ref.id, "id", d.idFile, "a copy of the ID (NRC or passport)", true);
  const businessCertificate = await saveFile(ref.id, "company-registration", d.registrationFile, "the company registration certificate", !!v.businessName);
  const country = land.countries.find((c) => c.code === v.countryCode)!;
  const territoryIds = country.cities.filter((c) => v.cities.includes(c.name) && c.territoryId).map((c) => c.territoryId!) as string[];
  const now = Date.now();
  const code = webRef(ref.id, now);
  const moduleLabels = v.modules.map((m) => land.modules.find((x) => x.id === m)?.label ?? m);
  await ref.set({
    channel: "website", source: o.channel, webRef: code, status: "WEB_RECEIVED", applicantUid: null, countryCode: v.countryCode, territoryIds, territoryNames: v.cities, cityNames: v.cities, modules: v.modules,
    personal: { fullName: v.fullName, email: v.email, msisdn: v.msisdn, nationalId: null }, business: { legalName: v.businessName, tradingName: v.businessName, registrationNumber: null },
    kyc: { idDocument, ...(businessCertificate ? { businessCertificate } : {}) }, docChecks: {}, message: v.message || null,
    checks: { identity: { result: "pending" }, business: { result: v.businessName ? "pending" : "not_applicable" }, suitability: { result: "pending" } }, infoRequests: [],
    history: [{ status: "WEB_RECEIVED", atMs: now, by: o.by, note: o.channel === "admin" ? "Registered in the back office" : "Application received from selonachipa.com" }],
    selection: { componentIds: v.modules, durationMonths: null, categoryId: null }, orgId: null, subscriptionId: null, agreementId: null,
    createdBy: o.by, createdAt: FieldValue.serverTimestamp(), createdAtMs: now, updatedAtMs: now,
  });
  const { sendEmail } = await import("../rails/email");
  const mail = receivedEmail({ ref: code, fullName: v.fullName, businessName: v.businessName, countryName: country.name, cities: v.cities, modules: moduleLabels });
  const sent = await sendEmail({ to: v.email, subject: `We've received your SeloNaChipa partner application (${code})`, text: mail.text, html: mail.html, eventType: "PARTNER_WEB_RECEIVED",
    referenceId: ref.id, from: PARTNERSHIP.from, fromName: PARTNERSHIP.fromName, replyTo: PARTNERSHIP.email }).catch(() => ({ ok: false }));
  // A copy for the Partnership Team inbox.
  await sendEmail({ to: PARTNERSHIP.email, subject: `New partner application ${code}: ${v.fullName} · ${country.name}`, eventType: "PARTNER_WEB_RECEIVED_TEAM", referenceId: ref.id,
    from: PARTNERSHIP.from, fromName: PARTNERSHIP.fromName, replyTo: v.email,
    text: `A new Territory Partner application arrived${o.channel === "admin" ? " (registered in the back office by " + o.by + ")" : " from the website"}.\n\nReference: ${code}\nName: ${v.fullName}\nBusiness: ${v.businessName ?? "—"}\nEmail: ${v.email}\nPhone: ${v.msisdn}\nCountry: ${country.name}\nCities: ${v.cities.join(", ")}\nModules: ${moduleLabels.join(", ")}\n${v.message ? `\nMessage: ${v.message}\n` : ""}\nReview it in the back office: Global Franchise Control Centre → Partner applications.` }).catch(() => undefined);
  await ref.update({ confirmationEmail: { sent: (sent as any).ok === true, at: Date.now() } });
  return { id: ref.id, ref: code, emailed: (sent as any).ok === true };
}

/** Reject a website or back office application (approval is in partnerFlow: modules, territories, fees, payment link). */
async function admin_webApplication_decide(req: Req) {
  if (req.data?.decision === "approve") return (await import("./partnerFlow")).approveApplication(req);
  const { requireScopedAdmin } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req as any, "country_director", "compliance", "operations");
  const ref = db.doc(`franchiseApplications/${s(req.data?.applicationId, 60).replace(/\//g, "")}`);
  const app = (await ref.get()).data();
  if (!app || app.channel !== "website") throw new HttpsError("not-found", "Website application not found.");
  if (a.role !== "super_admin" && a.role !== "compliance" && a.role !== "operations" && !(a.scope ?? []).includes(`country:${app.countryCode}`)) throw new HttpsError("permission-denied", "This application is outside your countries.");
  if (req.data?.decision !== "reject") throw new HttpsError("invalid-argument", "Approve or reject.");
  if (!["WEB_RECEIVED", "WEB_APPROVED"].includes(app.status)) throw new HttpsError("failed-precondition", "This application has already moved on.");
  const note = s(req.data?.note, 600);
  if (note.length < 5) throw new HttpsError("invalid-argument", "Give a short reason (it is included in the email).");
  const { sendEmail } = await import("../rails/email");
  const code = app.webRef ?? webRef(ref.id, app.createdAtMs ?? Date.now());
  const mail = rejectEmail({ ref: code, fullName: app.personal.fullName, reason: note });
  const emailed = (await sendEmail({ to: app.personal.email, subject: `Your SeloNaChipa partner application (${code})`, text: mail.text, html: mail.html, eventType: "PARTNER_WEB_REJECTED",
    referenceId: ref.id, from: PARTNERSHIP.from, fromName: PARTNERSHIP.fromName, replyTo: PARTNERSHIP.email }).catch(() => ({ ok: false }))).ok;
  await ref.update({ status: "REJECTED", webDecision: { by: a.email, atMs: Date.now(), note, emailed }, "payment.status": app.payment ? "CANCELLED" : FieldValue.delete(), updatedAtMs: Date.now(),
    history: FieldValue.arrayUnion({ status: "REJECTED", atMs: Date.now(), by: a.email, note }) });
  if (app.payment?.quoteRef) await db.doc(`franchiseQuotes/${app.payment.quoteRef}`).update({ status: "CANCELLED" }).catch(() => undefined);
  await audit(a as any, "franchise.web_application_reject", ref.path, { status: app.status }, { emailed }, req.rawRequest?.ip);
  return { ok: true, emailed };
}

/** Signed links (15 minutes) to a website application's documents, for reviewers. */
async function admin_webApplication_documents(req: Req) {
  const { requireScopedAdmin } = await import("../franchise/scope");
  await requireScopedAdmin(req as any, "country_director", "compliance", "operations", "analyst");
  const app = (await db.doc(`franchiseApplications/${s(req.data?.applicationId, 60).replace(/\//g, "")}`).get()).data();
  if (!app || app.channel !== "website") throw new HttpsError("not-found", "Website application not found.");
  const out: Record<string, string> = {};
  for (const [k, p] of Object.entries((app.kyc ?? {}) as Record<string, string>)) {
    if (typeof p !== "string" || !p.startsWith("partner-applications/")) continue;
    const [url] = await getStorage().bucket().file(p).getSignedUrl({ action: "read", expires: Date.now() + 15 * 60_000 }).catch(() => [""]);
    if (url) out[k] = url;
  }
  return { documents: out };
}

/**
 * When an applicant signs in (partner portal or app), approved website applications with their phone number are linked
 * to their account and continue as normal applications (quote and payment in the portal, then checks and approval).
 */
export async function claimWebApplications(uid: string): Promise<string[]> {
  const msisdn = String((await db.doc(`users/${uid}`).get()).get("msisdn") ?? "");
  if (!msisdn) return [];
  const q = await db.collection("franchiseApplications").where("personal.msisdn", "==", msisdn).where("status", "==", "WEB_APPROVED").limit(5).get();
  const out: string[] = [];
  for (const d of q.docs) {
    if (d.get("applicantUid") || d.get("payment")) continue; // approved under the simplified flow: paid by payment link, not here
    const a = d.data();
    let quote: Record<string, any> | null = null;
    if ((a.territoryIds ?? []).length) {
      try {
        const { issueQuote, feesFor } = await import("../franchise/quotes");
        quote = (await issueQuote(uid, { territoryIds: a.territoryIds, componentIds: a.modules ?? [], durationMonths: null, categoryId: null }, { applicationId: d.id })).quote;
        await db.doc(`franchiseQuotes/${quote!.ref}`).update({ status: "LOCKED", lockedAtMs: Date.now(), applicationId: d.id });
        await d.ref.update({ quoteRef: quote!.ref, fees: feesFor(quote as any), selection: { componentIds: quote!.componentIds, durationMonths: quote!.durationMonths, categoryId: quote!.categoryId ?? null } });
      } catch { /* fees are added when the territories are set up */ }
    }
    await d.ref.update({ applicantUid: uid, status: "SUBMITTED", updatedAtMs: Date.now(),
      history: FieldValue.arrayUnion({ status: "SUBMITTED", atMs: Date.now(), by: uid, note: "Website application linked to the applicant's SeloNaChipa account" }) });
    out.push(d.id);
  }
  return out;
}

export const SITE_FNS: Record<string, (req: Req) => Promise<unknown>> = { site_landing, site_apply, admin_webApplication_decide, admin_webApplication_documents };
export type { Req as SiteReq };
export { saveFile as _saveFile };
