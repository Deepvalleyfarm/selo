/**
 * Simplified Territory Partner onboarding (website applications and partners a Super Admin registers in the back office):
 *
 *   1. Received   WEB_RECEIVED. Reviewers verify each submitted document (ID; company registration when given).
 *   2. Approved   WEB_APPROVED. All or some of the business modules applied for, and the territories, are approved.
 *                 The fees are quoted from the Global Franchise Control Centre fee rule in force (application fee plus the
 *                 territory subscription for the approved territories and modules) and locked. The applicant is emailed
 *                 a personal payment link (selonachipa.com/?pay=…, 30 days).
 *   3. Paid       by mobile money through the link (Lipila, reference SELO-WAP-…), or recorded by a Super Admin when paid
 *                 another way (cash, bank transfer). Status WEB_PAID while the partnership is set up.
 *   4. Activated  WEB_ACTIVATED. The partner's account (a new SeloNaChipa account with a temporary PIN, or their existing
 *                 one), organisation, subscription (invoice paid), territories, business modules, referral code, own web
 *                 address and agreement (newest approved template, accepted in the dashboard) are created, and the
 *                 welcome email confirms the payment and gives the login details. A temporary PIN must be replaced at the
 *                 first sign-in (auth_loginWithPin / auth_changePin) and expires after 14 days.
 *
 * Every step is audited. Activation is idempotent and resumable: a step that fails leaves WEB_PAID with the error shown
 * in the back office, and "Finish setting up" continues where it stopped.
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { db } from "../config";
import { normaliseMsisdn, pinProblem } from "../domain";
import { audit } from "../util";
import { approvalEmail, cleanApplication, greetName, landingData, PARTNERSHIP, storeApplication, webRef, welcomeEmail, type SiteReq as Req } from "./partnerSite";

const DAY = 86_400_000;
const PAY_DAYS = 30, TEMP_PIN_DAYS = 14;
const SITE = "https://selonachipa.com";
const APPS = () => db.collection("franchiseApplications");
const PAYS = () => db.collection("franchiseApplicationPayments");
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const s = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "");
const ids = (v: unknown, n = 30) => [...new Set((Array.isArray(v) ? v : []).map((x) => s(x, 80)).filter(Boolean))].slice(0, n);
export const money = (minor: number, cur: string) => `${cur} ${(minor / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dateOf = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lusaka" });
const ip = (r: Req) => r.rawRequest?.ip;

/* ------------------------------------------------------------------ pure rules (unit-tested) */

/** Documents that must be verified before approval: the ID always, the company registration when it was submitted. */
export function documentsToVerify(kyc: Record<string, unknown> | undefined): string[] {
  return ["idDocument", "businessCertificate"].filter((k) => typeof kyc?.[k] === "string" && kyc[k]);
}
export function unverifiedDocuments(kyc: Record<string, unknown> | undefined, checks: Record<string, any> | undefined): string[] {
  return documentsToVerify(kyc).filter((k) => checks?.[k]?.result !== "verified");
}
/** Approved modules must be some or all of those applied for (and valid together); at least one territory. */
export function approvalProblems(applied: string[], modules: string[], territoryIds: string[], problemsOf: (m: string[]) => string[]): string[] {
  const out: string[] = [];
  if (!modules.length) out.push("Approve at least one business module.");
  const extra = modules.filter((m) => !applied.includes(m));
  if (extra.length) out.push(`Only modules applied for can be approved (${extra.join(", ")} wasn't).`);
  out.push(...problemsOf(modules).filter((p) => !/at least one/i.test(p)));
  if (!territoryIds.length) out.push("Approve at least one territory.");
  return out;
}
/** A random 5-digit temporary PIN that passes the PIN rules. */
export function tempPin(rand: (max: number) => number = (m) => randomInt(m)): string {
  for (;;) { const p = String(rand(100_000)).padStart(5, "0"); if (!pinProblem(p)) return p; }
}

/* ------------------------------------------------------------------ helpers */

async function reviewer(req: Req, app?: Record<string, any>) {
  const { requireScopedAdmin } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req as any, "country_director", "compliance", "operations");
  if (app && a.role !== "super_admin" && a.role !== "compliance" && a.role !== "operations" && !(a.scope ?? []).includes(`country:${app.countryCode}`))
    throw new HttpsError("permission-denied", "This application is outside your countries.");
  return a;
}
async function superAdmin(req: Req) {
  const { requireScopedAdmin } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req as any, "super_admin" as any);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can do this.");
  return a;
}
async function loadApp(id: unknown) {
  const ref = APPS().doc(s(id, 60).replace(/\//g, ""));
  const app = (await ref.get()).data();
  if (!app || app.channel !== "website") throw new HttpsError("not-found", "Application not found.");
  return { ref, app };
}
async function mail(to: string, subject: string, m: { html: string; text: string }, eventType: string, referenceId: string, attachments?: { filename: string; contentType: string; base64: string }[]) {
  const { sendEmail } = await import("../rails/email");
  const r = await sendEmail({ to, subject, text: m.text, html: m.html, eventType, referenceId, from: PARTNERSHIP.from, fromName: PARTNERSHIP.fromName, replyTo: PARTNERSHIP.email, attachments })
    .catch(() => ({ ok: false }));
  return (r as any).ok === true;
}
const quoteInput = (territoryIds: string[], modules: string[], months: number | null) => ({ territoryIds, componentIds: modules, durationMonths: months, categoryId: null });
const feeTable = (p: { applicationFeeNgwee: number; subscriptionNgwee: number; totalNgwee: number; currency: string; durationLabel: string; taxLabel?: string | null }): [string, string][] => [
  ...(p.applicationFeeNgwee > 0 ? [["Application fee (one-time)", money(p.applicationFeeNgwee, p.currency)] as [string, string]] : []),
  [`Territory subscription · ${p.durationLabel}${p.taxLabel ? ` (incl. ${p.taxLabel})` : ""}`, money(p.subscriptionNgwee, p.currency)],
  ["Total to pay", money(p.totalNgwee, p.currency)]];

/* ------------------------------------------------------------------ review */

/** What a reviewer needs: documents and their checks, modules applied for, the country's territories (cities applied for preselected), durations. */
async function admin_webApplication_options(req: Req) {
  const { ref, app } = await loadApp(req.data?.applicationId);
  await reviewer(req, app);
  const [ts, rules] = await Promise.all([db.collection("territories").where("countryCode", "==", app.countryCode).get(), (await import("../franchise/admin")).loadRules(app.countryCode)]);
  const { ruleAt, DEFAULT_DURATIONS } = await import("../franchise/model");
  const rule = ruleAt(rules, app.countryCode, Date.now());
  const { MODULES } = await import("../franchise/modules");
  const cities = new Set<string>((app.cityNames ?? []).map((c: string) => c.toLowerCase()));
  return {
    applicationId: ref.id,
    modules: (app.modules ?? []).map((m: string) => ({ id: m, label: MODULES.find((x) => x.id === m)?.label ?? m })),
    territories: ts.docs.map((d) => ({ id: d.id, name: String(d.get("name") ?? d.id), type: d.get("type") ?? null,
      open: d.get("published") === true && d.get("status") === "active" && d.get("operatingMode") !== "partner",
      requested: (app.territoryIds ?? []).includes(d.id) || cities.has(String(d.get("name") ?? "").toLowerCase()) }))
      .sort((a, b) => Number(b.requested) - Number(a.requested) || a.name.localeCompare(b.name)),
    documents: documentsToVerify(app.kyc).map((k) => ({ key: k, label: k === "idDocument" ? "ID (NRC or passport)" : "Company registration", check: app.docChecks?.[k] ?? null })),
    durations: (rule?.durations?.length ? rule.durations : DEFAULT_DURATIONS).map((d: any) => ({ months: d.months, label: d.label ?? `${d.months} months` })),
    feeRule: !!rule,
  };
}

/** Mark one submitted document verified or not (with a note), after opening it. */
async function admin_webApplication_verifyDoc(req: Req) {
  const { ref, app } = await loadApp(req.data?.applicationId);
  const a = await reviewer(req, app);
  if (!["WEB_RECEIVED"].includes(app.status)) throw new HttpsError("failed-precondition", "Documents are checked before approval.");
  const key = s(req.data?.document, 40);
  if (!documentsToVerify(app.kyc).includes(key)) throw new HttpsError("invalid-argument", "Unknown document.");
  const result = req.data?.result === "verified" ? "verified" : req.data?.result === "rejected" ? "rejected" : null;
  if (!result) throw new HttpsError("invalid-argument", "Mark it verified or not acceptable.");
  const note = s(req.data?.note, 300);
  if (result === "rejected" && note.length < 5) throw new HttpsError("invalid-argument", "Say what is wrong with the document.");
  await ref.update({ [`docChecks.${key}`]: { result, note: note || null, by: a.email, atMs: Date.now() }, updatedAtMs: Date.now(),
    ...(key === "idDocument" ? { "checks.identity": { result: result === "verified" ? "verified" : "failed", by: a.email, atMs: Date.now() } } : {}),
    ...(key === "businessCertificate" ? { "checks.business": { result: result === "verified" ? "verified" : "failed", by: a.email, atMs: Date.now() } } : {}) });
  await audit(a as any, `franchise.web_application_document_${result}`, ref.path, null, { document: key, note: note || null }, ip(req));
  return { ok: true };
}

/** The fees a selection would cost, from the fee rule in force (shown before approving). */
async function admin_webApplication_quote(req: Req) {
  const { app } = await loadApp(req.data?.applicationId);
  await reviewer(req, app);
  const { priceNow } = await import("../franchise/quotes");
  const { q } = await priceNow(quoteInput(ids(req.data?.territoryIds), ids(req.data?.modules, 10), Number(req.data?.durationMonths) || null), { applicant: true });
  const af = Number(q.applicationFee?.total ?? 0);
  return { currency: q.currency, problems: q.problems, applicationFeeNgwee: af, subscriptionNgwee: q.total, totalNgwee: af + q.total, durationLabel: q.durationLabel,
    lines: q.lines.map((l) => ({ name: `${l.territoryName}${l.componentId ? ` · ${l.componentLabel}` : ""}`, totalNgwee: l.total })) };
}

/**
 * Approve all or some of the modules and territories. Needs every submitted document verified. Locks the quote, creates
 * the payment link and emails it with the fees.
 */
export async function approveApplication(req: Req) {
  const { ref, app } = await loadApp(req.data?.applicationId);
  const a = await reviewer(req, app);
  if (app.status !== "WEB_RECEIVED") throw new HttpsError("failed-precondition", "Only an application under review can be approved.");
  const missing = unverifiedDocuments(app.kyc, app.docChecks);
  if (missing.length) throw new HttpsError("failed-precondition", `Verify the documents first: ${missing.map((k) => (k === "idDocument" ? "ID" : "company registration")).join(", ")}.`);
  const modules = ids(req.data?.modules, 10), territoryIds = ids(req.data?.territoryIds);
  const { moduleProblems, MODULES } = await import("../franchise/modules");
  const problems = approvalProblems(app.modules ?? [], modules, territoryIds, moduleProblems);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const months = Number(req.data?.durationMonths) || null;
  const { issueQuote } = await import("../franchise/quotes");
  const { quote } = await issueQuote(`web_${ref.id}`, quoteInput(territoryIds, modules, months), { applicationId: ref.id });
  const af = Number(quote.applicationFee?.total ?? 0), sub = Number(quote.total ?? 0);
  if (!(sub > 0)) throw new HttpsError("failed-precondition", "The fee rule prices this subscription at 0. Set the territory and module fees in Franchise fee rules first.");
  const token = randomBytes(24).toString("base64url");
  const now = Date.now();
  const payment = { status: "AWAITING", tokenHash: sha(token), expiresMs: now + PAY_DAYS * DAY, quoteRef: quote.ref, currency: quote.currency, applicationFeeNgwee: af, subscriptionNgwee: sub,
    totalNgwee: af + sub, durationLabel: quote.durationLabel, durationMonths: quote.durationMonths, taxLabel: quote.tax?.mode === "inclusive" ? quote.tax.label || "tax" : null, attempts: 0, pending: {} };
  await db.doc(`franchiseQuotes/${quote.ref}`).update({ status: "LOCKED", lockedAtMs: now });
  const label = (m: string) => MODULES.find((x) => x.id === m)?.label ?? m;
  const tsNames = (quote.territoryNames ?? territoryIds) as string[];
  const notApproved = [...(app.modules ?? []).filter((m: string) => !modules.includes(m)).map(label),
    ...(app.cityNames ?? []).filter((c: string) => !tsNames.some((n) => n.toLowerCase() === c.toLowerCase()))];
  const code = app.webRef ?? webRef(ref.id, app.createdAtMs ?? now);
  const note = s(req.data?.note, 600);
  const payUrl = `${SITE}/?pay=${encodeURIComponent(code)}&t=${token}`;
  const m = approvalEmail({ ref: code, fullName: app.personal.fullName, modules: modules.map(label), territories: tsNames, notApproved, lines: feeTable(payment), payUrl,
    expiresOn: dateOf(payment.expiresMs), note: note || null });
  await ref.update({ status: "WEB_APPROVED", approvedModules: modules, approvedTerritoryIds: territoryIds, approvedTerritoryNames: tsNames, payment, updatedAtMs: now,
    webDecision: { by: a.email, atMs: now, note: note || null, fees: feeTable(payment).map(([label, value]) => ({ label, value })), emailed: false }, quoteRef: quote.ref,
    history: FieldValue.arrayUnion({ status: "WEB_APPROVED", atMs: now, by: a.email, note: `Approved: ${modules.map(label).join(", ")} in ${tsNames.join(", ")}. Total ${money(payment.totalNgwee, payment.currency)}.` }) });
  const emailed = await mail(app.personal.email, `Your SeloNaChipa partner application has been approved (${code})`, m, "PARTNER_WEB_APPROVED", ref.id);
  await ref.update({ "webDecision.emailed": emailed });
  await audit(a as any, "franchise.web_application_approve", ref.path, { status: app.status }, { modules, territoryIds, quoteRef: quote.ref, totalNgwee: payment.totalNgwee, emailed }, ip(req));
  // The link is returned once so a reviewer can send it another way if email isn't set up yet.
  return { ok: true, emailed, payUrl, totalNgwee: payment.totalNgwee, currency: payment.currency };
}

/** Send the approval email again with a fresh payment link (the old link stops working). */
async function admin_webApplication_resendPaymentLink(req: Req) {
  const { ref, app } = await loadApp(req.data?.applicationId);
  const a = await reviewer(req, app);
  if (app.status !== "WEB_APPROVED" || app.payment?.status !== "AWAITING") throw new HttpsError("failed-precondition", "This application isn't waiting for payment.");
  const token = randomBytes(24).toString("base64url");
  const expiresMs = Date.now() + PAY_DAYS * DAY;
  const code = app.webRef;
  const { MODULES } = await import("../franchise/modules");
  const payUrl = `${SITE}/?pay=${encodeURIComponent(code)}&t=${token}`;
  const m = approvalEmail({ ref: code, fullName: app.personal.fullName, modules: (app.approvedModules ?? []).map((x: string) => MODULES.find((y) => y.id === x)?.label ?? x),
    territories: app.approvedTerritoryNames ?? [], notApproved: [], lines: feeTable(app.payment), payUrl, expiresOn: dateOf(expiresMs) });
  await ref.update({ "payment.tokenHash": sha(token), "payment.expiresMs": expiresMs, updatedAtMs: Date.now() });
  const emailed = await mail(app.personal.email, `Your SeloNaChipa partner payment link (${code})`, m, "PARTNER_WEB_PAYLINK", ref.id);
  await audit(a as any, "franchise.web_application_paylink", ref.path, null, { emailed }, ip(req));
  return { ok: true, emailed, payUrl };
}

/* ------------------------------------------------------------------ payment */

async function byLink(data: any) {
  const code = s(data?.ref, 30), token = s(data?.t, 80);
  if (!code || !token) throw new HttpsError("not-found", "This payment link isn't valid.");
  const q = await APPS().where("webRef", "==", code).limit(2).get();
  const d = q.docs.find((x) => x.get("payment.tokenHash") === sha(token));
  if (!d) throw new HttpsError("not-found", "This payment link isn't valid. Use the latest email from the SeloNaChipa Partnership Team.");
  return { ref: d.ref, app: d.data() };
}

/** Public (payment link): what is due. */
async function site_pay_info(req: Req) {
  const { app } = await byLink(req.data);
  const p = app.payment;
  const { MODULES } = await import("../franchise/modules");
  const pending = Object.values(p.pending ?? {}).some((x: any) => x.status === "PENDING" && Date.now() - Number(x.atMs) < 10 * 60_000);
  return { ref: app.webRef, name: greetName(app.personal.fullName), status: app.status === "REJECTED" ? "CANCELLED" : p.status === "AWAITING" && p.expiresMs < Date.now() ? "EXPIRED" : p.status,
    pending, lines: feeTable(p), totalNgwee: p.totalNgwee, currency: p.currency, territories: app.approvedTerritoryNames ?? [],
    modules: (app.approvedModules ?? []).map((x: string) => MODULES.find((y) => y.id === x)?.label ?? x), phone: app.personal.msisdn, contact: { email: PARTNERSHIP.email, phone: PARTNERSHIP.phone } };
}

/** Public (payment link): ask the wallet for the full amount by mobile money. One request at a time (10 minutes). */
async function site_pay_start(req: Req) {
  const { ref, app } = await byLink(req.data);
  const wallet = normaliseMsisdn(req.data?.wallet);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter the mobile money number to pay from.");
  if (app.payment?.expiresMs < Date.now()) throw new HttpsError("failed-precondition", `This payment link has expired. Contact ${PARTNERSHIP.email} for a new one.`);
  return collectFor(ref, app, wallet);
}

/** Ask a wallet for the full amount due (Lipila). One request at a time (10 minutes). */
async function collectFor(ref: FirebaseFirestore.DocumentReference, app: Record<string, any>, wallet: string) {
  if (app.status !== "WEB_APPROVED" || app.payment?.status !== "AWAITING") throw new HttpsError("failed-precondition", "Nothing is due on this application.");
  const out = await db.runTransaction(async (tx) => {
    const p = (await tx.get(ref)).get("payment");
    const live = Object.entries(p.pending ?? {}).find(([, x]: [string, any]) => x.status === "PENDING" && Date.now() - Number(x.atMs) < 10 * 60_000);
    if (live) return { reference: `SELO-WAP-${ref.id}-${live[0]}`, existing: true };
    const n = Number(p.attempts ?? 0) + 1;
    tx.update(ref, { "payment.attempts": n, [`payment.pending.${n}`]: { amount: p.totalNgwee, wallet, atMs: Date.now(), status: "PENDING" } });
    return { reference: `SELO-WAP-${ref.id}-${n}`, existing: false };
  });
  if (out.existing) return { ok: true, reference: out.reference, alreadyRequested: true };
  const { lipila } = await import("../lipila");
  const ok = (await lipila.collect(out.reference, app.payment.totalNgwee, wallet, `SeloNaChipa partner application ${app.webRef}`, app.payment.currency).catch(() => ({ ok: false }))).ok;
  if (!ok) {
    await ref.update({ [`payment.pending.${out.reference.split("-").pop()}.status`]: "FAILED" });
    throw new HttpsError("unavailable", "The payment couldn't start. Check the number and try again.");
  }
  return { ok: true, reference: out.reference };
}

/** Lipila callback for SELO-WAP-{applicationId}-{n} (routed from processLipilaEvent). Idempotent per reference. */
export async function onWebApplicationPayment(reference: string, ok: boolean, paidAtMs = Date.now()) {
  const m = /^SELO-WAP-([A-Za-z0-9]+)-(\d+)$/.exec(reference);
  if (!m) return "ignored";
  const [, appId, n] = m;
  const ref = APPS().doc(appId);
  const r = await db.runTransaction(async (tx) => {
    const [a, pay] = await Promise.all([tx.get(ref), tx.get(PAYS().doc(reference))]);
    if (pay.exists) return "duplicate";
    const app = a.data(), pend = app?.payment?.pending?.[n];
    if (!app || !pend) return "unknown";
    if (!ok) { if (pend.status === "PENDING") tx.update(ref, { [`payment.pending.${n}.status`]: "FAILED" }); return "failed"; }
    const already = app.payment.status !== "AWAITING";
    tx.create(PAYS().doc(reference), { reference, applicationId: appId, amountNgwee: Number(pend.amount), currency: app.payment.currency, wallet: pend.wallet, method: "mobile_money", provider: "lipila",
      paidAtMs, duplicate: already, createdAt: FieldValue.serverTimestamp() });
    tx.update(ref, { [`payment.pending.${n}.status`]: "PAID", ...(already ? {} : recordPaid(app, { reference, amountNgwee: Number(pend.amount), method: "mobile_money", wallet: pend.wallet, by: "payment", paidAtMs })) });
    return already ? "duplicate_paid" : "paid";
  });
  if (r === "duplicate_paid") logger.error("partner application paid twice: refund the second payment", { appId, reference });
  if (r === "paid") await activatePartner(appId, "payment").catch((e) => logger.error("partner activation after payment failed", { appId, error: String(e) }));
  return r;
}

function recordPaid(app: Record<string, any>, p: { reference: string; amountNgwee: number; method: string; wallet?: string | null; by: string; paidAtMs: number; note?: string | null }) {
  return { status: "WEB_PAID", "payment.status": "PAID", "payment.paid": { reference: p.reference, amountNgwee: p.amountNgwee, method: p.method, wallet: p.wallet ?? null, by: p.by, atMs: p.paidAtMs, note: p.note ?? null },
    updatedAtMs: p.paidAtMs, history: FieldValue.arrayUnion({ status: "WEB_PAID", atMs: p.paidAtMs, by: p.by,
      note: `Paid ${money(p.amountNgwee, app.payment.currency)} (${p.method.replace(/_/g, " ")}, ${p.reference})` }) };
}

/** Super Admin: record a payment received another way (cash, bank transfer, mobile money to a company line). Full amount only. */
async function admin_webApplication_recordPayment(req: Req) {
  const a = await superAdmin(req);
  const { ref, app } = await loadApp(req.data?.applicationId);
  if (app.status !== "WEB_APPROVED" || app.payment?.status !== "AWAITING") throw new HttpsError("failed-precondition", "This application isn't waiting for payment.");
  const amount = Math.round(Number(req.data?.amountNgwee));
  if (amount !== app.payment.totalNgwee) throw new HttpsError("invalid-argument", `Record the full amount due: ${money(app.payment.totalNgwee, app.payment.currency)}.`);
  const method = ["cash", "bank_transfer", "mobile_money", "cheque", "other"].includes(req.data?.method) ? String(req.data.method) : null;
  if (!method) throw new HttpsError("invalid-argument", "Choose how it was paid.");
  const reference = s(req.data?.reference, 80), note = s(req.data?.note, 300);
  if (reference.length < 3) throw new HttpsError("invalid-argument", "Enter the receipt, bank or transaction reference.");
  const payId = `MAN-${ref.id}`;
  const now = Date.now();
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data()!;
    if (cur.payment?.status !== "AWAITING") throw new HttpsError("failed-precondition", "This application isn't waiting for payment.");
    tx.create(PAYS().doc(payId), { reference: payId, externalReference: reference, applicationId: ref.id, amountNgwee: amount, currency: app.payment.currency, method, provider: "manual",
      recordedBy: a.email, note: note || null, paidAtMs: now, createdAt: FieldValue.serverTimestamp() });
    tx.update(ref, recordPaid(app, { reference: `${payId} · ${reference}`, amountNgwee: amount, method, by: a.email, paidAtMs: now, note: note || null }));
  });
  await audit(a as any, "franchise.web_application_payment_manual", ref.path, null, { amountNgwee: amount, method, reference, note: note || null }, ip(req));
  const r = await activatePartner(ref.id, a.email).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  return { ok: true, activation: r };
}

/* ------------------------------------------------------------------ activation */

/** The partner's SeloNaChipa account: their existing one (same phone number), or a new one with a temporary PIN. */
async function partnerAccount(app: Record<string, any>): Promise<{ uid: string; created: boolean; pin: string | null }> {
  const msisdn = String(app.personal.msisdn);
  const idx = await db.doc(`msisdnIndex/${msisdn}`).get();
  if (idx.exists && idx.get("lite") !== true) return { uid: String(idx.get("uid")), created: false, pin: null };
  const pin = tempPin();
  const uid = idx.exists ? String(idx.get("uid")) : db.collection("users").doc().id;
  const name = String(app.personal.fullName);
  const pinHash = await bcrypt.hash(pin, 12);
  await db.runTransaction(async (tx) => {
    const i = await tx.get(db.doc(`msisdnIndex/${msisdn}`));
    if (i.exists && i.get("lite") !== true) throw new HttpsError("aborted", "The account was created meanwhile; try again.");
    tx.set(db.doc(`msisdnIndex/${msisdn}`), { uid, role: "BUYER", createdAt: FieldValue.serverTimestamp(), createdVia: "partner_onboarding", ...(i.exists ? { lite: FieldValue.delete() } : {}) }, { merge: true });
    tx.set(db.doc(`users/${uid}`), { role: "BUYER", msisdn, msisdnVerified: false, countryCode: app.countryCode, fullName: name, firstName: name.split(" ")[0], email: app.personal.email,
      accountStatus: "ACTIVE", kycStatus: "NOT_REQUIRED", createdVia: "partner_onboarding", partnerApplicationId: app.id ?? null, lite: FieldValue.delete(),
      memberSince: new Date().toLocaleString("en-GB", { month: "short", year: "numeric" }), createdAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.doc(`users/${uid}/private/security`), { pinHash, securityQuestions: [], failedPinAttempts: 0, pinLockedUntil: null,
      mustChangePin: true, tempPinExpiresMs: Date.now() + TEMP_PIN_DAYS * DAY });
  });
  const { ensureAuthUser } = await import("../auth");
  await ensureAuthUser(uid, "BUYER" as any, name, true);
  return { uid, created: true, pin };
}

/**
 * Set the partner up after payment. Each step records its result on the application, so running it again (after an
 * error, or from the back office) continues where it stopped and never creates anything twice.
 */
export async function activatePartner(appId: string, by: string) {
  const ref = APPS().doc(appId);
  const lock = await db.runTransaction(async (tx) => {
    const a = (await tx.get(ref)).data();
    if (!a || a.status !== "WEB_PAID") return null;
    if (a.activation?.running && Date.now() - Number(a.activation.startedMs) < 5 * 60_000) return null;
    tx.update(ref, { "activation.running": true, "activation.startedMs": Date.now(), "activation.error": null });
    return a;
  });
  if (!lock) return { ok: false, error: "Not waiting to be set up (or already being set up)." };
  const app = { id: appId, ...lock } as Record<string, any>;
  const act: Record<string, any> = { ...(app.activation ?? {}) };
  const save = (patch: Record<string, unknown>) => { Object.assign(act, patch); return ref.update(Object.fromEntries(Object.entries(patch).map(([k, v]) => [`activation.${k}`, v]))); };
  try {
    // 1. Account
    let pin: string | null = null;
    if (!act.uid) { const acc = await partnerAccount(app); pin = acc.pin; await save({ uid: acc.uid, accountCreated: acc.created }); }
    // 2. Organisation and owner
    const orgId = act.orgId ?? `tp_${appId}`;
    const name = app.business?.tradingName || app.business?.legalName || app.personal.fullName;
    if (!act.orgId) {
      const { PARTNER_KIND } = await import("../franchise/admin");
      await db.doc(`orgs/${orgId}`).set({ kind: PARTNER_KIND, name, legalName: app.business?.legalName || app.personal.fullName, tradingName: app.business?.tradingName ?? null,
        countryCode: app.countryCode, ownerUid: act.uid, payoutMsisdn: app.personal.msisdn, primaryTerritoryId: app.approvedTerritoryIds[0], status: "active", applicationId: appId,
        support: { email: app.personal.email, phone: app.personal.msisdn }, createdBy: by, activatedBy: by, activatedAtMs: Date.now(), createdAt: FieldValue.serverTimestamp() }, { merge: true });
      await db.doc(`orgMembers/${orgId}_${act.uid}`).set({ orgId, uid: act.uid, kind: PARTNER_KIND, role: "owner", territoryIds: app.approvedTerritoryIds, status: "active",
        addedBy: by, createdAt: FieldValue.serverTimestamp() });
      await save({ orgId });
    }
    // 3. Subscription from the locked quote, its first invoice paid with the subscription part of the payment
    const paid = app.payment.paid;
    if (!act.subscriptionId) {
      const quote = (await db.doc(`franchiseQuotes/${app.payment.quoteRef}`).get()).data()!;
      const { createSubscription } = await import("../franchise/admin");
      const { quoteStreams } = await import("../franchise/quotes");
      const sub = await createSubscription(by, { partnerOrgId: orgId, territoryIds: app.approvedTerritoryIds, legalEntity: app.business?.legalName || app.personal.fullName, applicationId: appId,
        fromQuote: { quoteRef: quote.ref, ruleId: quote.ruleId, currency: quote.currency, taxMode: quote.tax.mode, taxLabel: quote.tax.label || null, lines: quote.lines,
          selection: { componentIds: quote.componentIds, durationMonths: quote.durationMonths, categoryId: quote.categoryId ?? null } as any, ...(await quoteStreams(quote)) } }, { requireAssigned: false });
      await save({ subscriptionId: sub.id, invoiceId: sub.invoiceId });
      await db.doc(`franchiseQuotes/${quote.ref}`).update({ status: "PAID", paidAtMs: paid.atMs, paymentReferences: FieldValue.arrayUnion(paid.reference) });
    }
    if (!act.invoicePaid) {
      const { settleInvoice } = await import("../franchise/admin");
      await settleInvoice(act.subscriptionId, act.invoiceId, `WAP-${appId}-SUB`, { amountNgwee: app.payment.subscriptionNgwee, source: `partner_application:${paid.method}`, wallet: paid.wallet ?? null,
        paymentReference: paid.reference }, paid.atMs);
      if (app.payment.applicationFeeNgwee > 0) await db.doc(`franchiseLedger/WAP-${appId}-AF`).set({ type: "application_fee", applicationId: appId, partnerOrgId: orgId, countryCode: app.countryCode,
        currency: app.payment.currency, amountNgwee: app.payment.applicationFeeNgwee, refundable: false, quoteRef: app.payment.quoteRef, paymentReference: paid.reference, method: paid.method,
        at: FieldValue.serverTimestamp(), atMs: paid.atMs });
      await save({ invoicePaid: true });
    }
    // 4. Territories, business modules and referral code, own web address
    if (!act.territoriesDone) {
      const { assignTerritory } = await import("../franchise/admin");
      const skipped: string[] = [];
      for (const t of app.approvedTerritoryIds as string[]) {
        const td = (await db.doc(`territories/${t}`).get()).data();
        const cur = td?.currentAssignmentId ? (await db.doc(`territoryAssignments/${td.currentAssignmentId}`).get()).data() : null;
        if (td?.openSuccessionCaseId || (cur && cur.operatorType !== "platform" && cur.orgId !== orgId)) { skipped.push(String(td?.name ?? t)); continue; }
        await assignTerritory(by, t, "partner", orgId, `Partner activated (application ${app.webRef})`).catch((e) => { if (e?.code !== "already-exists") throw e; });
      }
      const extras = await (await import("../franchise/partnerOnboarding")).onPartnerActivated(orgId, by);
      await save({ territoriesDone: true, territoriesSkipped: skipped, modules: extras?.modules ?? null, referralCode: extras?.code ?? null });
    }
    if (act.address === undefined) await save({ address: await (await import("./partnerSlug")).claimPartnerSlug(orgId).catch(() => null) });
    // 5. Agreement (accepted in the dashboard)
    if (act.agreementId === undefined) {
      const agr = await (await import("../franchise/partners")).issueApprovedAgreement(by, { orgId, countryCode: app.countryCode, territoryIds: app.approvedTerritoryIds,
        subscriptionId: act.subscriptionId, applicationId: appId });
      await save({ agreementId: agr?.id ?? null });
    }
    // 6. Welcome email: payment received and login details
    if (!act.welcomeSent) {
      if (act.accountCreated && !pin) pin = await newTempPin(act.uid);
      const sent = await sendWelcome(app, act, pin);
      await save({ welcomeSent: sent, welcomeAtMs: Date.now() });
    }
    await ref.update({ status: "WEB_ACTIVATED", orgId, subscriptionId: act.subscriptionId, agreementId: act.agreementId ?? null, "activation.running": false, updatedAtMs: Date.now(),
      history: FieldValue.arrayUnion({ status: "WEB_ACTIVATED", atMs: Date.now(), by, note: `Partner set up${act.agreementId ? "" : " (no approved agreement template yet: issue one from Agreements)"}; welcome email ${act.welcomeSent ? "sent" : "NOT sent"}` }) });
    await audit({ uid: "system", email: by }, "franchise.web_partner_activate", `orgs/${orgId}`, null, { applicationId: appId, uid: act.uid, accountCreated: act.accountCreated, agreementId: act.agreementId ?? null,
      welcomeSent: act.welcomeSent, skipped: act.territoriesSkipped ?? [] });
    return { ok: true, orgId, welcomeSent: act.welcomeSent, agreementId: act.agreementId ?? null, address: act.address ?? null, territoriesSkipped: act.territoriesSkipped ?? [] };
  } catch (e: any) {
    logger.error("partner activation step failed", { appId, error: String(e?.message ?? e) });
    await ref.update({ "activation.running": false, "activation.error": String(e?.message ?? e).slice(0, 300) });
    return { ok: false, error: String(e?.message ?? e) };
  }
}

async function newTempPin(uid: string) {
  const pin = tempPin();
  await db.doc(`users/${uid}/private/security`).update({ pinHash: await bcrypt.hash(pin, 12), mustChangePin: true, tempPinExpiresMs: Date.now() + TEMP_PIN_DAYS * DAY, failedPinAttempts: 0, pinLockedUntil: null });
  return pin;
}

async function sendWelcome(app: Record<string, any>, act: Record<string, any>, pin: string | null) {
  const paid = app.payment.paid;
  const m = welcomeEmail({ ref: app.webRef, fullName: app.personal.fullName, amount: money(paid.amountNgwee, app.payment.currency), paymentRef: paid.reference, paidOn: dateOf(paid.atMs),
    msisdn: app.personal.msisdn, tempPin: pin, expiresOn: pin ? dateOf(Date.now() + TEMP_PIN_DAYS * DAY) : null, dashboard: PARTNERSHIP.portal,
    address: act.address ? `https://${act.address}` : null, agreementWaiting: !!act.agreementId });
  const pack = await packFor(app, act);
  const ok = await mail(app.personal.email, `Welcome to SeloNaChipa: payment received and your partner login (${app.webRef})`, m, "PARTNER_WEB_WELCOME", app.id,
    [{ filename: "SeloNaChipa-Partner-Onboarding-Pack.pdf", contentType: "application/pdf", base64: pack.toString("base64") }]);
  // The Partnership Team gets a copy without the PIN.
  const { sendEmail } = await import("../rails/email");
  await sendEmail({ to: PARTNERSHIP.email, subject: `Partner activated: ${app.personal.fullName} (${app.webRef})`, eventType: "PARTNER_WEB_WELCOME_TEAM", referenceId: app.id,
    from: PARTNERSHIP.from, fromName: PARTNERSHIP.fromName, text: `Payment ${money(paid.amountNgwee, app.payment.currency)} (${paid.method}, ${paid.reference}) received for ${app.webRef}. ` +
      `The partner was set up and emailed their login details${pin ? " (temporary PIN, reset on first sign-in)" : " (existing account)"}. Welcome email ${ok ? "sent" : "NOT sent"}.` }).catch(() => undefined);
  return ok;
}

/** The partner's personalised onboarding pack (PDF). */
export async function packFor(app: Record<string, any>, act: Record<string, any>) {
  const { onboardingPack } = await import("./onboardingPack");
  const { MODULES, partnerLink } = await import("../franchise/modules");
  const org = act.orgId ? (await db.doc(`orgs/${act.orgId}`).get()).data() : null;
  const code = act.referralCode ?? org?.referral?.code ?? null;
  return onboardingPack({ partnerName: org?.name ?? app.business?.tradingName ?? app.business?.legalName ?? app.personal.fullName, contactName: greetName(app.personal.fullName),
    territories: app.approvedTerritoryNames ?? [], modules: (act.modules ?? app.approvedModules ?? []).map((x: string) => MODULES.find((y) => y.id === x)?.label ?? x),
    dashboard: PARTNERSHIP.portal, address: act.address ? `https://${act.address}` : null, referralCode: code, referralLink: code ? partnerLink("selonachipa.com", code) : null,
    msisdn: app.personal.msisdn, issuedOn: dateOf(Date.now()), agreementWaiting: !!act.agreementId });
}

/** Back office: download a partner's onboarding pack. */
async function admin_webApplication_pack(req: Req) {
  const { ref, app } = await loadApp(req.data?.applicationId);
  await reviewer(req, app);
  if (!app.activation?.orgId) throw new HttpsError("failed-precondition", "The pack is ready once the partner is set up.");
  return { filename: `SeloNaChipa-Partner-Onboarding-Pack-${app.webRef}.pdf`, base64: (await packFor({ id: ref.id, ...app }, app.activation)).toString("base64") };
}

/** Partner dashboard (owner and staff): download the onboarding pack. Routed as partner_manage_pack. */
export async function partner_manage_pack(req: Req) {
  const { requirePartnerMember } = await import("../franchise/partners");
  const m = await requirePartnerMember(req as any, req.data?.orgId, "view_territories");
  const appId = m.org.applicationId as string | undefined;
  const app = appId ? (await APPS().doc(appId).get()).data() : null;
  const base = app?.channel === "website" ? { id: appId, ...app } : { personal: { fullName: String((await db.doc(`users/${m.uid}`).get()).get("fullName") ?? ""), msisdn: "" }, approvedTerritoryNames: [] };
  const act = app?.activation ?? { orgId: m.orgId, modules: m.org.modules ?? [], referralCode: m.org.referral?.code ?? null, address: m.org.slug ? `${m.org.slug}.selonachipa.com` : null };
  return { filename: "SeloNaChipa-Partner-Onboarding-Pack.pdf", base64: (await packFor(base, { ...act, orgId: m.orgId })).toString("base64") };
}

/**
 * Partners screen: approved applications with their payment status (awaiting payment, paid and being set up, paid and
 * live), what is due, and how it was paid.
 */
async function admin_webApplication_payments(req: Req) {
  const { requireScopedAdmin } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req as any, "country_director", "compliance", "operations", "finance", "analyst");
  const q = await APPS().where("status", "in", ["WEB_APPROVED", "WEB_PAID", "WEB_ACTIVATED"]).get();
  const rows = q.docs.map((d) => ({ id: d.id, ...d.data() } as Record<string, any>))
    .filter((x) => x.channel === "website" && (a.role === "super_admin" || ["compliance", "operations", "finance", "analyst"].includes(a.role) || (a.scope ?? []).includes(`country:${x.countryCode}`)))
    .sort((x, y) => Number(y.updatedAtMs ?? 0) - Number(x.updatedAtMs ?? 0)).slice(0, 300);
  return { rows: rows.map((x) => ({ id: x.id, webRef: x.webRef, name: x.business?.tradingName || x.business?.legalName || x.personal.fullName, contact: x.personal.fullName,
    email: x.personal.email, phone: x.personal.msisdn, countryCode: x.countryCode, modules: x.approvedModules ?? [], territories: x.approvedTerritoryNames ?? [],
    paymentStatus: x.status === "WEB_APPROVED" ? (x.payment?.expiresMs < Date.now() ? "LINK_EXPIRED" : "AWAITING_PAYMENT") : x.status === "WEB_PAID" ? "PAID_SETTING_UP" : "PAID",
    totalNgwee: x.payment?.totalNgwee ?? 0, applicationFeeNgwee: x.payment?.applicationFeeNgwee ?? 0, subscriptionNgwee: x.payment?.subscriptionNgwee ?? 0, currency: x.payment?.currency ?? "ZMW",
    approvedAtMs: x.webDecision?.atMs ?? null, approvedBy: x.webDecision?.by ?? null, linkExpiresMs: x.payment?.expiresMs ?? null,
    pendingRequest: Object.values(x.payment?.pending ?? {}).some((p: any) => p.status === "PENDING" && Date.now() - Number(p.atMs) < 10 * 60_000),
    paid: x.payment?.paid ?? null, orgId: x.activation?.orgId ?? null, address: x.activation?.address ?? null, agreementId: x.activation?.agreementId ?? null,
    welcomeSent: x.activation?.welcomeSent ?? false, setupError: x.activation?.error ?? null })) };
}

/** Super Admin: send a mobile money payment request for the full amount to the partner's (or another) wallet. */
async function admin_webApplication_requestPayment(req: Req) {
  const a = await superAdmin(req);
  const { ref, app } = await loadApp(req.data?.applicationId);
  const wallet = normaliseMsisdn(req.data?.wallet ?? app.personal.msisdn);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter the mobile money number to request payment from.");
  const r = await collectFor(ref, app, wallet);
  await audit(a as any, "franchise.web_application_payment_request", ref.path, null, { wallet, reference: r.reference, alreadyRequested: !!r.alreadyRequested }, ip(req));
  return r;
}

/** Super Admin: continue an activation that stopped (shown with its error in the back office). */
async function admin_webApplication_activate(req: Req) {
  const a = await superAdmin(req);
  const { ref } = await loadApp(req.data?.applicationId);
  const r = await activatePartner(ref.id, a.email);
  if (!r.ok) throw new HttpsError("failed-precondition", r.error ?? "Setup didn't finish.");
  return r;
}

/** Super Admin: send the welcome email again. A partner who hasn't set their own PIN yet gets a new temporary PIN. */
async function admin_webApplication_resendWelcome(req: Req) {
  const a = await superAdmin(req);
  const { ref, app } = await loadApp(req.data?.applicationId);
  if (app.status !== "WEB_ACTIVATED") throw new HttpsError("failed-precondition", "The partner isn't set up yet.");
  const act = app.activation;
  const sec = (await db.doc(`users/${act.uid}/private/security`).get()).data();
  const pin = act.accountCreated && sec?.mustChangePin === true ? await newTempPin(act.uid) : null;
  const sent = await sendWelcome({ id: ref.id, ...app }, act, pin);
  await ref.update({ "activation.welcomeSent": sent, "activation.welcomeAtMs": Date.now() });
  await audit(a as any, "franchise.web_partner_welcome_resend", ref.path, null, { sent, newTempPin: !!pin }, ip(req));
  return { ok: true, emailed: sent, newTempPin: !!pin };
}

/* ------------------------------------------------------------------ back office registration */

/** Super Admin: register a partner (same details and documents as the website form); it then follows the same review. */
async function admin_webApplication_register(req: Req) {
  const a = await superAdmin(req);
  const d = req.data ?? {};
  const land = await landingData();
  const countries = Object.fromEntries(land.countries.map((c) => [c.code, c.cities.map((x) => x.name)]));
  const { value: v, problems } = cleanApplication(d, { moduleIds: land.modules.map((m) => m.id), countries });
  if (!v) throw new HttpsError("invalid-argument", problems.join(" "));
  const r = await storeApplication(v, d, land, { channel: "admin", by: a.email });
  await audit(a as any, "franchise.web_application_register", `franchiseApplications/${r.id}`, null, { ref: r.ref, countryCode: v.countryCode, modules: v.modules }, ip(req));
  return { ok: true, id: r.id, ref: r.ref, emailed: r.emailed };
}

export const FLOW_FNS: Record<string, (req: Req) => Promise<unknown>> = {
  site_pay_info, site_pay_start, admin_webApplication_options, admin_webApplication_verifyDoc, admin_webApplication_quote, admin_webApplication_resendPaymentLink,
  admin_webApplication_recordPayment, admin_webApplication_activate, admin_webApplication_resendWelcome, admin_webApplication_register,
  admin_webApplication_pack, admin_webApplication_payments, admin_webApplication_requestPayment, partner_manage_pack,
};
