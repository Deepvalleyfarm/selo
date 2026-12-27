/**
 * Franchise Phase 5 — Territory Partner onboarding, agreements and the partner portal API.
 *
 * Collections (server-only; Firestore rules deny every client read and write):
 *   franchiseConfig/settings                 reservationDays, pilotLimit, refundPromise
 *   franchiseApplications/{id}               applicant, territories, personal/business details, KYC file paths (kyc/{uid}/…),
 *                                            operating plan, checks, info requests, status history
 *   territoryReservations/{territoryId}      one temporary hold per territory (an application never grants operating rights)
 *   franchiseAgreementTemplates/{id}         versioned text; draft → pending_legal_review → approved → retired (locked once submitted)
 *   franchiseAgreements/{id}                 one per partner contract or variation: rendered text + hash, schedules, status
 *     /evidence/acceptance                   create-only acceptance evidence
 *   orgs/{orgId} kind "territory_partner"    the partner organisation; orgMembers/{orgId}_{uid} its staff
 *
 * Onboarding (spec §8.1): register → identity + business verification → territory selection and reservation →
 * suitability → approval in principle (subscription schedule, commission schedule, agreement issued) → electronic
 * acceptance → payment (or an approved arrangement) → Super Admin activation → portal and operating access.
 * Operating access (admin.ts partnerOperatingAccess) also needs an accepted agreement covering the territory.
 */
import { visibleTo } from "./successionModel";
import { isModuleId, moduleById, moduleProblems, modulesFromLineIds } from "./modules";
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db, LIPILA_API_KEY, SMS_SECRETS } from "../config";
import { normaliseMsisdn } from "../domain";
import { audit, notify } from "../util";
import { requireScopedAdmin } from "./scope";
import {
  assignTerritory, createSubscription, loadRules, partnerOperatingAccess, PARTNER_KIND, requestInvoicePayment, territoriesById, territoryVisible,
} from "./admin";
import { decideLines, grantsFor, priceTerritories, ruleAt, type LineDecision, type QuoteLine } from "./model";
import { applyDeposit, feesFor, quoteStreams, feesSettled, issueQuote, publicFees, quoteOptions, quoteView, readInput, refreshApplicationQuote, refundLines } from "./quotes";
import { agreementDocx, docxName } from "./agreementDocx";
import { STANDARD_AGREEMENT_NOTE, STANDARD_AGREEMENT_SECTIONS, STANDARD_AGREEMENT_TITLE } from "./standardAgreement";
import { AGREEMENT_V1_SECTIONS, AGREEMENT_V1_TITLE } from "./agreementV1";
import { AGREEMENT_LAW_FIELDS, agreementVars, openAgreementFields, ZM_AGREEMENT_LAW } from "./agreementCountry";
import { cleanRecipients, maskEmail, sendEmail } from "../rails/email";
import { can, canManage, permsOf, PLACEHOLDER, renderAgreement, REQUIRED_PROVISIONS, staffChangeProblem, templateOutline, templateProblems, type PartnerPerm, type TemplateSection } from "./partnerModel";

const DAY = 86_400_000;
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const ip = (r: CallableRequest) => r.rawRequest?.ip;
const ms = (t: any) => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : null);
const K = (n: number) => `K${(n / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const APPS = () => db.collection("franchiseApplications");
const AGR = () => db.collection("franchiseAgreements");
const TPL = () => db.collection("franchiseAgreementTemplates");
const superOnly = (req: CallableRequest) => requireScopedAdmin(req, "super_admin" as any);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** Approval in principle: a Super Admin, or a Country Director whose countries include the application's country. */
async function approver(req: CallableRequest, countryCode: unknown) {
  const a = await requireScopedAdmin(req, "country_director");
  if (a.role === "country_director" && !(a.scope ?? []).includes(`country:${String(countryCode ?? "")}`)) throw new HttpsError("permission-denied", "This application is outside your countries.");
  return a;
}
/** Maker-checker: whoever registered a partner in the GFCC can't approve or activate it. */
function makerChecker(uid: string, app: Record<string, any>) {
  if (app.registeredBy?.uid && app.registeredBy.uid === uid) throw new HttpsError("permission-denied", "You registered this partner, so another person must approve and activate it.");
}
const OPEN = ["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED", "APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"];

export const DEFAULT_REFUND_PROMISE = "This pilot agreement has not yet been approved by SeloNaChipa's legal counsel. If the approved agreement changes your rights or obligations and you choose not to accept it, SeloNaChipa will refund the unused part of your subscription fee.";
export async function franchiseSettings() {
  const s = (await db.doc("franchiseConfig/settings").get()).data() ?? {};
  return { reservationDays: Number(s.reservationDays ?? 14), pilotLimit: Number(s.pilotLimit ?? 1), refundPromise: String(s.refundPromise ?? DEFAULT_REFUND_PROMISE) };
}

export const admin_franchiseSettings_save = onCall(async (req) => {
  const a = await superOnly(req);
  const days = Math.round(Number(req.data?.reservationDays)), pilot = Math.round(Number(req.data?.pilotLimit));
  if (!(days >= 1 && days <= 90)) throw new HttpsError("invalid-argument", "Reservations last 1–90 days.");
  if (!(pilot >= 0 && pilot <= 5)) throw new HttpsError("invalid-argument", "Pilot limit must be 0–5.");
  const before = (await db.doc("franchiseConfig/settings").get()).data() ?? null;
  const after = { reservationDays: days, pilotLimit: pilot, refundPromise: str(req.data?.refundPromise, 600) || DEFAULT_REFUND_PROMISE };
  await db.doc("franchiseConfig/settings").set({ ...after, updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(a, "franchise.settings", "franchiseConfig/settings", before, after, ip(req));
  return { ok: true };
});

/* ------------------------------------------------------------------ public: available territories */

/** Territories open for applications. Fees only where the territory is marked to publish them. No sign-in needed. */
export const partner_publicTerritories = onCall(async () => {
  const [ts, res] = await Promise.all([db.collection("territories").where("published", "==", true).get(), db.collection("territoryReservations").get()]);
  const now = Date.now();
  const held = new Set(res.docs.filter((r) => Number(r.get("expiresMs")) > now).map((r) => r.id));
  const out = [];
  const options: Record<string, ReturnType<typeof quoteOptions>> = {};
  for (const d of ts.docs) {
    const t = { id: d.id, ...d.data() } as any;
    if (t.status !== "active" || t.operatingMode === "partner") continue;
    let fee: number | null = null;
    // What applicants can choose in this country (components, durations, categories, fees) comes from the fee rule in force.
    if (!options[t.countryCode]) options[t.countryCode] = quoteOptions(ruleAt(await loadRules(t.countryCode), t.countryCode, now));
    if (t.publishFee) {
      const rule = ruleAt(await loadRules(t.countryCode), t.countryCode, now);
      const p = priceTerritories([t], rule, { atMs: now });
      fee = p.problems.length ? null : p.total;
    }
    out.push({ id: t.id, name: t.name, type: t.type, countryCode: t.countryCode, marketCategory: t.marketCategory ?? null, exclusive: !!t.exclusive,
      indicativeFeeNgwee: fee, reserved: t.exclusive && held.has(t.id) });
  }
  return { territories: out.sort((a, b) => a.name.localeCompare(b.name)), quoteOptions: options };
});

/* ------------------------------------------------------------------ applicant */

function signedIn(req: CallableRequest) { if (!req.auth) throw new HttpsError("unauthenticated", "Sign in with your SeloNaChipa number and PIN."); return req.auth.uid; }

/** Reserve territories for an application, in one transaction. Exclusive territories can be held by one application at a time. */
async function reserve(appId: string, uid: string, territoryIds: string[], days: number) {
  const until = Date.now() + days * DAY;
  await db.runTransaction(async (tx) => {
    const refs = territoryIds.map((t) => db.doc(`territoryReservations/${t}`));
    const [cur, ts] = await Promise.all([Promise.all(refs.map((r) => tx.get(r))), Promise.all(territoryIds.map((t) => tx.get(db.doc(`territories/${t}`))))]);
    cur.forEach((c, i) => {
      if (ts[i].get("exclusive") && c.exists && c.get("applicationId") !== appId && Number(c.get("expiresMs")) > Date.now())
        throw new HttpsError("already-exists", `${ts[i].get("name")} is reserved by another applicant. Choose another territory or try again later.`);
    });
    refs.forEach((r, i) => { if (ts[i].get("exclusive")) tx.set(r, { applicationId: appId, uid, territoryId: territoryIds[i], expiresMs: until, at: FieldValue.serverTimestamp() }); });
  });
  return until;
}
/** The same reservation a self-service application makes (used by GFCC registration). */
export const reserveForApplication = (appId: string, uid: string, territoryIds: string[], days: number) => reserve(appId, uid, territoryIds, days);
async function release(appId: string, territoryIds: string[]) {
  for (const t of territoryIds) {
    const r = db.doc(`territoryReservations/${t}`);
    await db.runTransaction(async (tx) => { const c = await tx.get(r); if (c.exists && c.get("applicationId") === appId) tx.delete(r); });
  }
}

export const partner_applicationSubmit = onCall(async (req) => {
  const uid = signedIn(req);
  const d = req.data ?? {};
  const user = (await db.doc(`users/${uid}`).get()).data();
  if (!user) throw new HttpsError("failed-precondition", "Register in the SeloNaChipa app first.");
  const mine = await APPS().where("applicantUid", "==", uid).get();
  if (mine.docs.some((x) => OPEN.includes(x.get("status")))) throw new HttpsError("already-exists", "You already have an application in progress.");
  const territoryIds = [...new Set(((d.territoryIds ?? []) as unknown[]).map(String))].slice(0, 10);
  if (!territoryIds.length) throw new HttpsError("invalid-argument", "Choose at least one territory.");
  const ts = await territoriesById(territoryIds);
  const bad = territoryIds.filter((id) => { const t: any = ts.find((x) => x.id === id); return !t || !t.published || t.status !== "active" || t.operatingMode === "partner"; });
  if (bad.length) throw new HttpsError("failed-precondition", "One of these territories isn't open for applications.");
  const personal = { fullName: str(d.personal?.fullName, 100), nationalId: str(d.personal?.nationalId, 40), email: str(d.personal?.email, 120), msisdn: user.msisdn ?? null };
  const business = { legalName: str(d.business?.legalName, 120), registrationNumber: str(d.business?.registrationNumber, 40), tpin: str(d.business?.tpin, 20), address: str(d.business?.address, 200) };
  const kyc: Record<string, string> = {};
  for (const k of ["idDocument", "selfie", "businessCertificate"]) {
    const p = str(d.kyc?.[k], 300);
    if (p && !p.startsWith(`kyc/${uid}/`)) throw new HttpsError("invalid-argument", "Documents must be uploaded from your own account.");
    if (p) kyc[k] = p;
  }
  const problems = [!personal.fullName && "your full name", !personal.nationalId && "your NRC or passport number", !business.legalName && "the business's legal name",
    !business.registrationNumber && "the business registration number", !kyc.idDocument && "a photo of your ID", !kyc.businessCertificate && "a photo of the business certificate",
    str(d.operatingPlan, 4000).length < 50 && "an operating plan (at least 50 characters)"].filter(Boolean);
  if (problems.length) throw new HttpsError("invalid-argument", `Please add ${problems.join(", ")}.`);
  // The fees are quoted by the Global Franchise Control Centre rule in force, never typed in: reuse the applicant's live quote
  // for exactly this selection, or price one now. Amounts sent by the browser are ignored.
  const sel = readInput({ ...d, territoryIds });
  const chosenModules = sel.componentIds.filter(isModuleId);
  if (chosenModules.length && moduleProblems(chosenModules).length) throw new HttpsError("invalid-argument", moduleProblems(chosenModules).join(" "));
  const given = str(d.quoteRef, 40);
  let quote: Record<string, any> | null = given ? (await db.doc(`franchiseQuotes/${given}`).get()).data() ?? null : null;
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  if (!quote || quote.applicantUid !== uid || quote.status !== "ACTIVE" || Number(quote.expiresMs) <= Date.now() || quote.applicationId || !same(quote.territoryIds, territoryIds)
    || !same(quote.componentIds, sel.componentIds) || (sel.durationMonths != null && quote.durationMonths !== sel.durationMonths) || (sel.categoryId ?? null) !== (quote.categoryId ?? null))
    quote = (await issueQuote(uid, sel)).quote;
  const settings = await franchiseSettings();
  const ref = APPS().doc();
  const until = await reserve(ref.id, uid, territoryIds, settings.reservationDays);
  const now = Date.now();
  await db.doc(`franchiseQuotes/${quote.ref}`).update({ status: "LOCKED", lockedAtMs: now, applicationId: ref.id });
  const referralCode = str(d.referralCode, 20);
  await ref.set({ applicantUid: uid, status: "SUBMITTED", territoryIds, referralCodeEntered: referralCode || null, territoryNames: ts.map((t) => t.name), countryCode: ts[0].countryCode, personal, business, kyc,
    operatingPlan: str(d.operatingPlan, 4000), staffing: { staffCount: Math.max(0, Math.round(Number(d.staffing?.staffCount) || 0)), supportCapacity: str(d.staffing?.supportCapacity, 1000),
      officeAddress: str(d.staffing?.officeAddress, 200) },
    reservation: { expiresMs: until }, checks: { identity: { result: "pending" }, business: { result: "pending" }, suitability: { result: "pending" } }, infoRequests: [],
    history: [{ status: "SUBMITTED", atMs: now, by: uid, note: "Application submitted" }], orgId: null, subscriptionId: null, agreementId: null,
    quoteRef: quote.ref, selection: { componentIds: quote.componentIds, durationMonths: quote.durationMonths, categoryId: quote.categoryId ?? null }, fees: feesFor(quote as any),
    decisions: null, lineMoney: {}, refunds: [], quoteHistory: [],
    createdAt: FieldValue.serverTimestamp(), createdAtMs: now, updatedAtMs: now });
  // Growth Network: Territory Partner Acquisition referral (first valid referral; a bad code never blocks the application).
  let referral: string | null = null;
  if (referralCode) {
    try { const { tpAttribute } = await import("../growth/tpReferral"); referral = await tpAttribute(uid, referralCode, { applicationId: ref.id, source: d.referralSource === "link" ? "link" : "code",
      nationalId: personal.nationalId, countryCode: ts[0].countryCode, territoryNames: ts.map((t) => t.name) }); } catch { referral = null; }
  }
  const fees = feesFor(quote as any);
  return { ok: true, applicationId: ref.id, reservedUntilMs: until, referralRecorded: referral === "ACTIVE" || referral === "exists", quote: quoteView({ ...quote, status: "LOCKED" }),
    paymentDue: fees.payable, quoteRef: quote.ref };
});

/** The applicant's own applications, without internal review notes. */
export const partner_applicationMine = onCall(async (req) => {
  const uid = signedIn(req);
  // An approved website application with this account's phone number joins the account here (selonachipa.com form).
  await (await import("../site/partnerSite")).claimWebApplications(uid).catch(() => []);
  const s = await APPS().where("applicantUid", "==", uid).get();
  return { applications: s.docs.map((d) => { const x = d.data();
    return { id: d.id, status: x.status, territoryNames: x.territoryNames, reservation: x.reservation, createdAtMs: x.createdAtMs, orgId: x.orgId, agreementId: x.agreementId,
      subscriptionId: x.subscriptionId, checks: Object.fromEntries(Object.entries(x.checks ?? {}).map(([k, v]: [string, any]) => [k, v.result])),
      infoRequests: (x.infoRequests ?? []).map((r: any) => ({ id: r.id, message: r.message, askedAtMs: r.askedAtMs, response: r.response ?? null })),
      history: (x.history ?? []).map((h: any) => ({ status: h.status, atMs: h.atMs, note: h.public === false ? "" : h.note })), decisionReason: x.decisionReason ?? null,
      quoteRef: x.quoteRef ?? null, fees: publicFees(x), decisions: x.decisions ?? null, refunds: x.refunds ?? [], channel: x.channel ?? "self_service", documents: Object.keys(x.kyc ?? {}),
      modules: x.modules ?? null }; })
    .sort((a, b) => b.createdAtMs - a.createdAtMs) };
});

export const partner_applicationRespond = onCall(async (req) => {
  const uid = signedIn(req);
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const response = str(req.data?.response, 2000);
  if (response.length < 2) throw new HttpsError("invalid-argument", "Write your answer.");
  const extra = ((req.data?.files ?? []) as unknown[]).map((p) => str(p, 300)).filter(Boolean);
  if (extra.some((p) => !p.startsWith(`kyc/${uid}/`))) throw new HttpsError("invalid-argument", "Documents must be uploaded from your own account.");
  await db.runTransaction(async (tx) => {
    const a = await tx.get(ref);
    if (!a.exists || a.get("applicantUid") !== uid) throw new HttpsError("not-found", "Application not found.");
    if (a.get("status") !== "INFO_REQUESTED") throw new HttpsError("failed-precondition", "Nothing is waiting for your answer.");
    const reqs = (a.get("infoRequests") ?? []) as any[];
    const i = reqs.findIndex((r) => r.id === req.data?.infoRequestId && !r.response);
    if (i < 0) throw new HttpsError("not-found", "Request not found.");
    reqs[i] = { ...reqs[i], response, files: extra, respondedAtMs: Date.now() };
    tx.update(ref, { infoRequests: reqs, status: "UNDER_REVIEW", updatedAtMs: Date.now(), history: FieldValue.arrayUnion({ status: "UNDER_REVIEW", atMs: Date.now(), by: uid, note: "Applicant answered" }) });
  });
  return { ok: true };
});

export const partner_applicationWithdraw = onCall(async (req) => {
  const uid = signedIn(req);
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const a = (await ref.get()).data();
  if (!a || a.applicantUid !== uid) throw new HttpsError("not-found", "Application not found.");
  if (!["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(a.status)) throw new HttpsError("failed-precondition", "This application can't be withdrawn now. Contact SeloNaChipa.");
  await ref.update({ status: "WITHDRAWN", updatedAtMs: Date.now(), history: FieldValue.arrayUnion({ status: "WITHDRAWN", atMs: Date.now(), by: uid, note: "Withdrawn by the applicant" }) });
  await release(ref.id, a.territoryIds);
  // No appointment: any subscription fee paid with the application goes back (the processing fee is non-refundable).
  const refund = await refundLines(ref.id, "all_held", "Application withdrawn", uid, "withdrawn");
  return { ok: true, refund };
});

/* ------------------------------------------------------------------ admin: review */

const appVisible = async (scope: any, a: any) => scope === null
  // Website applications may name cities that aren't territories yet: visible to the country's admins.
  || (a.channel === "website" && Array.isArray(scope) && scope.includes(`country:${a.countryCode}`))
  || (await Promise.all((await territoriesById(a.territoryIds ?? [])).map((t) => territoryVisible(scope, t)))).some(Boolean);

export const admin_partnerApplications = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, "compliance", "operations", "finance", "analyst", "country_director");
  const s = await APPS().orderBy("createdAtMs", "desc").limit(300).get();
  const out = [];
  for (const d of s.docs) { const x = d.data(); if (!(await appVisible(scope, x))) continue;
    out.push({ id: d.id, status: x.status, applicant: x.personal?.fullName, business: x.business?.legalName, territoryNames: x.territoryNames, createdAtMs: x.createdAtMs,
      checks: Object.fromEntries(Object.entries(x.checks ?? {}).map(([k, v]: [string, any]) => [k, v.result])), reservation: x.reservation,
      channel: x.channel ?? "self_service", registeredBy: x.registeredBy?.email ?? null, modules: x.modules ?? x.selection?.componentIds?.filter(isModuleId) ?? [], flags: x.flags ?? [],
      countryCode: x.countryCode ?? null, documents: Object.keys(x.kyc ?? {}),
      ...(x.channel === "website" ? { webRef: x.webRef ?? null, email: x.personal?.email ?? null, phone: x.personal?.msisdn ?? null, cities: x.cityNames ?? [], message: x.message ?? null,
        webDecision: x.webDecision ?? null, confirmationEmail: x.confirmationEmail ?? null } : {}) }); }
  return { applications: out };
});

export const admin_partnerApplication = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, "compliance", "operations", "finance", "analyst", "country_director");
  const a = (await APPS().doc(str(req.data?.applicationId, 60)).get()).data();
  if (!a || !(await appVisible(scope, a))) throw new HttpsError("not-found", "Application not found.");
  const agreement = a.agreementId ? (await AGR().doc(a.agreementId).get()).data() : null;
  const id = str(req.data?.applicationId, 60);
  const [quote, pays] = await Promise.all([a.quoteRef ? db.doc(`franchiseQuotes/${a.quoteRef}`).get() : null, db.collection("franchiseApplicationPayments").where("applicationId", "==", id).get()]);
  return { quote: quoteView(quote?.data()), payments: pays.docs.map((p) => ({ id: p.id, ...p.data(), createdAt: null })),
    application: { id: req.data?.applicationId, ...a, createdAt: null, fees: publicFees(a) }, agreement: agreement ? { id: a.agreementId, status: agreement.status, pilot: agreement.pilot, templateVersion: agreement.templateVersion } : null };
});

/** Record a verification result. Identity and business checks are compliance's; suitability is operations'. */
export const admin_partnerApplication_check = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "compliance", "operations");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't verify applications.");
  const check = String(req.data?.check), result = String(req.data?.result), note = str(req.data?.note, 500);
  if (!["identity", "business", "suitability"].includes(check) || !["verified", "failed"].includes(result)) throw new HttpsError("invalid-argument", "Choose a check and a result.");
  if (check !== "suitability" && a.role !== "compliance" && a.role !== "super_admin") throw new HttpsError("permission-denied", "Identity and business checks are for compliance.");
  if (check === "suitability" && a.role !== "operations" && a.role !== "super_admin") throw new HttpsError("permission-denied", "Suitability is assessed by operations.");
  if (result === "failed" && note.length < 5) throw new HttpsError("invalid-argument", "Say why the check failed.");
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const app = (await ref.get()).data();
  if (!app || !["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(app.status)) throw new HttpsError("failed-precondition", "This application isn't under review.");
  await (await import("../growth/tpReferral")).assertNotReferrer(a.uid, app.applicantUid);
  if (result === "verified" && check === "identity" && !app.kyc?.idDocument) throw new HttpsError("failed-precondition", "The owner hasn't uploaded an ID document yet.");
  if (result === "verified" && check === "business" && app.business?.entityType !== "individual" && !app.kyc?.businessCertificate)
    throw new HttpsError("failed-precondition", "The owner hasn't uploaded the business certificate yet.");
  const reference = `chk_${check}_${Date.now().toString(36)}`;
  await ref.update({ [`checks.${check}`]: { result, note, by: a.email, atMs: Date.now(), reference }, status: app.status === "SUBMITTED" ? "UNDER_REVIEW" : app.status, updatedAtMs: Date.now(),
    history: FieldValue.arrayUnion({ status: app.status === "SUBMITTED" ? "UNDER_REVIEW" : app.status, atMs: Date.now(), by: a.email, note: `${check} check ${result}`, public: false }) });
  await audit(a, "franchise.application_check", `franchiseApplications/${ref.id}`, app.checks?.[check] ?? null, { check, result, note }, ip(req));
  const checks = { ...(app.checks ?? {}), [check]: { result } };
  if (["identity", "business", "suitability"].every((c) => checks[c]?.result === "verified"))
    await (await import("../growth/tpReferral")).tpStageChanged(app.applicantUid, "VERIFIED").catch(() => undefined);
  return { ok: true, reference };
});

export const admin_partnerApplication_requestInfo = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "compliance", "operations");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't do this.");
  const message = str(req.data?.message, 1000);
  if (message.length < 10) throw new HttpsError("invalid-argument", "Say what you need from the applicant.");
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const app = (await ref.get()).data();
  if (!app || !["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(app.status)) throw new HttpsError("failed-precondition", "This application isn't under review.");
  const r = { id: `ir_${Date.now().toString(36)}`, message, askedBy: a.email, askedAtMs: Date.now() };
  await ref.update({ status: "INFO_REQUESTED", infoRequests: FieldValue.arrayUnion(r), updatedAtMs: Date.now(), history: FieldValue.arrayUnion({ status: "INFO_REQUESTED", atMs: Date.now(), by: a.email, note: "More information requested" }) });
  await notify(app.applicantUid, "SeloNaChipa partner application", "We need a little more information about your application. Open the partner portal to answer.", "FRANCHISE").catch(() => undefined);
  await audit(a, "franchise.application_info_request", `franchiseApplications/${ref.id}`, null, r, ip(req));
  return { ok: true };
});

export const admin_partnerApplication_reject = onCall(async (req) => {
  const a = await superOnly(req);
  const reason = str(req.data?.reason, 500);
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason.");
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const app = (await ref.get()).data();
  if (!app || !OPEN.includes(app.status)) throw new HttpsError("failed-precondition", "This application is already closed.");
  await ref.update({ status: "REJECTED", decisionReason: reason, updatedAtMs: Date.now(), history: FieldValue.arrayUnion({ status: "REJECTED", atMs: Date.now(), by: a.email, note: reason }) });
  await release(ref.id, app.territoryIds);
  // Unsuccessful: every subscription fee still held is refunded against the original quote and payment.
  const refund = await refundLines(ref.id, "all_held", `Application not approved: ${reason}`, a.email, "unsuccessful");
  if (app.subscriptionId) await db.doc(`franchiseSubscriptions/${app.subscriptionId}`).update({ manual: "TERMINATED", status: "TERMINATED", terminatedAtMs: Date.now(),
    statusHistory: FieldValue.arrayUnion({ status: "TERMINATED", atMs: Date.now(), by: a.email, reason: "Application rejected" }) });
  if (app.agreementId) await AGR().doc(app.agreementId).update({ status: "WITHDRAWN" }).catch(() => undefined);
  await notify(app.applicantUid, "SeloNaChipa partner application", "Your partner application wasn't approved. Open the partner portal for details.", "FRANCHISE").catch(() => undefined);
  await (await import("../growth/tpReferral")).tpStageChanged(app.applicantUid, "REJECTED").catch(() => undefined);
  await audit(a, "franchise.application_reject", `franchiseApplications/${ref.id}`, { status: app.status }, { status: "REJECTED", reason, refund }, ip(req));
  return { ok: true, refund };
});

/**
 * Approval in principle (Super Admin): checks must all be verified. Creates the partner organisation (onboarding),
 * the owner's membership, the PENDING subscription with its first invoice and the agreement to accept.
 * Territories are assigned only at activation.
 */
export const admin_partnerApplication_approve = onCall(async (req) => {
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const app = (await ref.get()).data();
  const a = await approver(req, app?.countryCode);
  if (!app || !["SUBMITTED", "UNDER_REVIEW"].includes(app.status)) throw new HttpsError("failed-precondition", "Only an application under review can be approved.");
  makerChecker(a.uid, app);
  const unverified = ["identity", "business", "suitability"].filter((c) => app.checks?.[c]?.result !== "verified");
  if (unverified.length) throw new HttpsError("failed-precondition", `Verify ${unverified.join(", ")} first.`);
  await (await import("../growth/tpReferral")).assertNotReferrer(a.uid, app.applicantUid);
  if (!feesSettled(app)) throw new HttpsError("failed-precondition", "The applicant hasn't paid what is due with the application yet.");
  const templateId = str(req.data?.templateId, 60);
  const tpl = await usableTemplate(templateId);
  // The quote: honoured as paid, or as submitted while still valid; an unpaid quote that expired is recalculated first.
  if (app.quoteRef) await refreshApplicationQuote(ref.id, a.email);
  const fresh = (await ref.get()).data()!;
  const quote = fresh.quoteRef ? (await db.doc(`franchiseQuotes/${fresh.quoteRef}`).get()).data() : null;
  const plan = quote ? decide(quote.lines as QuoteLine[], req.data?.decisions) : null;
  const approvedTerritories = plan ? plan.approvedTerritories : app.territoryIds as string[];
  const negotiated = req.data?.negotiatedNgwee != null;
  if (plan && negotiated && (plan.rejected.length || plan.pending.length)) throw new HttpsError("invalid-argument", "A negotiated fee can't be combined with a partial approval.");
  const orgRef = db.collection("orgs").doc();
  await orgRef.set({ kind: PARTNER_KIND, name: app.business.tradingName || app.business.legalName, legalName: app.business.legalName, tradingName: app.business.tradingName || null,
    entityType: app.business.entityType ?? null, registrationNumber: app.business.registrationNumber, tpin: app.business.tpin, countryCode: app.countryCode, ownerUid: app.applicantUid,
    payoutMsisdn: app.payoutWallet ?? app.personal?.msisdn ?? null, parentOrgId: app.parentOrgId ?? null, primaryTerritoryId: app.primaryTerritoryId ?? null, billingStartMs: app.billingStartMs ?? null,
    status: "onboarding", applicationId: ref.id, support: null, createdBy: a.email, createdAt: FieldValue.serverTimestamp() });
  await db.doc(`orgMembers/${orgRef.id}_${app.applicantUid}`).set({ orgId: orgRef.id, uid: app.applicantUid, kind: PARTNER_KIND, role: "owner", territoryIds: approvedTerritories, status: "active",
    addedBy: a.email, createdAt: FieldValue.serverTimestamp() });
  let sub;
  try {
    sub = await createSubscription(a.email, { partnerOrgId: orgRef.id, territoryIds: approvedTerritories, negotiatedNgwee: req.data?.negotiatedNgwee ?? null, negotiatedReason: req.data?.negotiatedReason,
      legalEntity: app.business.legalName, applicationId: ref.id,
      fromQuote: quote && !negotiated ? { quoteRef: quote.ref, ruleId: quote.ruleId, currency: quote.currency, taxMode: quote.tax.mode, taxLabel: quote.tax.label || null,
        lines: plan!.approvedLines, selection: { componentIds: quote.componentIds, durationMonths: quote.durationMonths, categoryId: quote.categoryId ?? null }, ...(await quoteStreams(quote)) } : null },
      { requireAssigned: false });
  } catch (e) { await orgRef.delete(); await db.doc(`orgMembers/${orgRef.id}_${app.applicantUid}`).delete(); throw e; }
  const agr = await issueAgreement(a.email, { orgId: orgRef.id, territoryIds: approvedTerritories, template: tpl, subscriptionId: sub.id, kind: "original", applicationId: ref.id,
    identityRef: app.checks.identity.reference ?? null });
  const settings = await franchiseSettings();
  const keep = plan ? [...plan.approvedTerritories, ...plan.pendingTerritories] : app.territoryIds;
  const until = await reserve(ref.id, app.applicantUid, keep, settings.reservationDays);
  if (plan?.rejectedTerritories.length) await release(ref.id, plan.rejectedTerritories);
  const partial = plan && (plan.rejected.length || plan.pending.length);
  await ref.update({ status: "APPROVED_IN_PRINCIPLE", orgId: orgRef.id, subscriptionId: sub.id, agreementId: agr.id, reservation: { expiresMs: until }, updatedAtMs: Date.now(),
    approvedTerritoryIds: approvedTerritories, decisions: plan?.decisions ?? null, decidedBy: a.email, decidedAtMs: Date.now(),
    history: FieldValue.arrayUnion({ status: "APPROVED_IN_PRINCIPLE", atMs: Date.now(), by: a.email, note: partial
      ? "Approved in principle in part: review and accept the agreement for the approved selections. Selections not approved are refunded; pending ones stay separate until decided."
      : "Approved in principle: review and accept the agreement, then pay the first invoice." }) });
  // Unsuccessful selections: refund their share of any subscription fee paid with the application now.
  const refund = plan?.rejected.length ? await refundLines(ref.id, plan.rejected, "Selection not approved", a.email, "unsuccessful") : null;
  await notify(app.applicantUid, "Partner application approved in principle", "Open the partner portal to review your agreement and subscription.", "FRANCHISE").catch(() => undefined);
  await (await import("../growth/tpReferral")).tpStageChanged(app.applicantUid, "APPROVED", { orgId: orgRef.id, subscriptionId: sub.id }).catch(() => undefined);
  await audit(a, "franchise.application_approve", `franchiseApplications/${ref.id}`, { status: app.status }, { orgId: orgRef.id, subscriptionId: sub.id, agreementId: agr.id, pilot: agr.pilot,
    decisions: plan?.decisions ?? null, refund }, ip(req));
  return { ok: true, orgId: orgRef.id, subscriptionId: sub.id, agreementId: agr.id, pilot: agr.pilot, invoiceTotalNgwee: sub.totalNgwee, refund, pendingLineIds: plan?.pending ?? [] };
});

type Decision = LineDecision;
/** decideLines with the reason sent back to the admin as a bad-input error. */
export function decide(lines: QuoteLine[], raw: unknown) {
  try { return decideLines(lines, raw); } catch (e) { throw new HttpsError("invalid-argument", (e as Error).message); }
}

/**
 * Decide a territory left pending at approval. Rejected: its fee share is refunded. Approved: only before the partner
 * accepts the agreement and while the first invoice is unpaid — the invoice and agreement are reissued to include it,
 * at the quoted amounts. After acceptance, a pending territory can only be rejected (it can be applied for again).
 */
export const admin_partnerApplication_decidePending = onCall(async (req) => {
  const a = await superOnly(req);
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const territoryId = str(req.data?.territoryId, 60), decision = req.data?.decision as Decision;
  const reason = str(req.data?.reason, 300);
  if (decision !== "approved" && decision !== "rejected") throw new HttpsError("invalid-argument", "Approve or reject the pending territory.");
  const app = (await ref.get()).data();
  if (!app?.decisions || app.decisions[territoryId] !== "pending") throw new HttpsError("failed-precondition", "That territory isn't pending on this application.");
  if (!["APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"].includes(app.status)) throw new HttpsError("failed-precondition", "This application is closed.");
  const quote = (await db.doc(`franchiseQuotes/${app.quoteRef}`).get()).data()!;
  const lines = (quote.lines as QuoteLine[]).filter((l) => l.territoryId === territoryId);
  const decisions = { ...app.decisions };
  if (decision === "rejected") {
    if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason.");
    for (const l of lines) decisions[l.lineId] = "rejected";
    await ref.update({ decisions, updatedAtMs: Date.now(), history: FieldValue.arrayUnion({ status: app.status, atMs: Date.now(), by: a.email, note: `Pending territory not approved: ${reason}` }) });
    await release(ref.id, [territoryId]);
    const refund = await refundLines(ref.id, lines.map((l) => l.lineId), `Pending selection not approved: ${reason}`, a.email, "unsuccessful");
    await audit(a, "franchise.application_pending_reject", `franchiseApplications/${ref.id}`, { territoryId, decision: "pending" }, { decision, refund }, ip(req));
    return { ok: true, refund };
  }
  if (app.status !== "APPROVED_IN_PRINCIPLE") throw new HttpsError("failed-precondition", "The partner has already accepted the agreement. Reject this territory (it is refunded) and let them apply for it again.");
  const subRef = db.doc(`franchiseSubscriptions/${app.subscriptionId}`);
  const sub = (await subRef.get()).data()!;
  const invRef = subRef.collection("invoices").doc(sub.currentInvoiceId);
  const inv = (await invRef.get()).data()!;
  if (Number(inv.paidNgwee) > 0 || inv.negotiated) throw new HttpsError("failed-precondition", "The first invoice is already paid or negotiated. Reject this territory and let them apply for it again.");
  const compsGiven = (req.data?.componentDecisions ?? {}) as Record<string, unknown>;
  for (const l of lines) decisions[l.lineId] = l.componentId ? (compsGiven[l.lineId] === "rejected" ? "rejected" : "approved") : "approved";
  const approvedLines = (quote.lines as QuoteLine[]).filter((l) => decisions[l.lineId] === "approved");
  const territories = [...new Set(approvedLines.map((l) => l.territoryId))];
  const sum = (f: (l: QuoteLine) => number) => approvedLines.reduce((x, l) => x + f(l), 0);
  const total = sum((l) => l.total), tax = sum((l) => l.tax), pre = sum((l) => l.listAmount + l.adjustment);
  const old = (await AGR().doc(app.agreementId).get()).data()!;
  await invRef.update({ lines: approvedLines.map((l) => ({ territoryId: l.territoryId, name: l.componentId ? `${l.territoryName} — ${l.componentLabel}` : l.territoryName, amount: l.listAmount, note: l.note,
    basis: l.basis, lineId: l.lineId, componentId: l.componentId, adjustment: l.adjustment, tax: l.tax, total: l.total })), listTotal: sum((l) => l.listAmount),
    discounts: pre - sum((l) => l.listAmount) ? [{ label: `Discounts and adjustments (quote ${quote.ref})`, amount: sum((l) => l.listAmount) - pre }] : [], computedTotal: pre,
    netNgwee: quote.tax.mode === "exclusive" ? pre : total - tax, taxNgwee: tax, totalNgwee: total, reissuedAtMs: Date.now() });
  const qs = await quoteStreams(quote);
  const grantedStreams = grantsFor(approvedLines, qs.baseStreams, qs.streamsByComponent), grantedLineIds = approvedLines.map((l) => l.lineId);
  await invRef.update({ grantedStreams, grantedLineIds });
  await subRef.update({ grantedStreams, grantedLineIds, territoryIds: territories, annualNgwee: total, outstandingNgwee: total, statusHistory: FieldValue.arrayUnion({ status: sub.status, atMs: Date.now(), by: a.email,
    reason: `Pending territory ${territoryId} approved; invoice reissued at the quoted amounts` }) });
  await AGR().doc(app.agreementId).update({ status: "WITHDRAWN", withdrawnReason: "Reissued with a pending territory approved" });
  const tpl = await usableTemplate(old.templateId);
  const agr = await issueAgreement(a.email, { orgId: app.orgId, territoryIds: territories, template: tpl, subscriptionId: app.subscriptionId, kind: "original", applicationId: ref.id,
    identityRef: app.checks?.identity?.reference ?? null });
  await db.doc(`orgMembers/${app.orgId}_${app.applicantUid}`).update({ territoryIds: territories });
  await ref.update({ decisions, approvedTerritoryIds: territories, agreementId: agr.id, updatedAtMs: Date.now(),
    history: FieldValue.arrayUnion({ status: app.status, atMs: Date.now(), by: a.email, note: "A pending territory was approved. Review the reissued agreement." }) });
  const rejectedComps = lines.filter((l) => decisions[l.lineId] === "rejected").map((l) => l.lineId);
  const refund = rejectedComps.length ? await refundLines(ref.id, rejectedComps, "Component not approved", a.email, "unsuccessful") : null;
  await notify(app.applicantUid, "Partner application updated", "Another territory was approved. Open the partner portal to review the updated agreement.", "FRANCHISE").catch(() => undefined);
  await audit(a, "franchise.application_pending_approve", `franchiseApplications/${ref.id}`, { territoryId, agreementId: app.agreementId }, { agreementId: agr.id, invoiceTotalNgwee: total, refund }, ip(req));
  return { ok: true, agreementId: agr.id, invoiceTotalNgwee: total, refund };
});

/**
 * The applicant declines the appointment after approval in principle (before accepting the agreement): every
 * subscription fee paid with the application is refunded; the processing fee is kept. The subscription is closed.
 */
export const partner_applicationDecline = onCall(async (req) => {
  const uid = signedIn(req);
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const app = (await ref.get()).data();
  if (!app || app.applicantUid !== uid) throw new HttpsError("not-found", "Application not found.");
  if (app.status !== "APPROVED_IN_PRINCIPLE") throw new HttpsError("failed-precondition", "Only an approval you haven't accepted yet can be declined.");
  const now = Date.now();
  await ref.update({ status: "DECLINED", updatedAtMs: now, history: FieldValue.arrayUnion({ status: "DECLINED", atMs: now, by: uid, note: "The applicant declined the appointment" }) });
  if (app.subscriptionId) await db.doc(`franchiseSubscriptions/${app.subscriptionId}`).update({ manual: "TERMINATED", status: "TERMINATED", terminatedAtMs: now,
    statusHistory: FieldValue.arrayUnion({ status: "TERMINATED", atMs: now, by: uid, reason: "Applicant declined the appointment" }) });
  if (app.agreementId) await AGR().doc(app.agreementId).update({ status: "WITHDRAWN", withdrawnReason: "Applicant declined" });
  if (app.orgId) await db.doc(`orgs/${app.orgId}`).update({ status: "closed", closedReason: "Applicant declined the appointment", closedAtMs: now });
  await release(ref.id, app.territoryIds);
  const refund = await refundLines(ref.id, "all_held", "Applicant declined the appointment", uid, "declined");
  return { ok: true, refund };
});

/* ------------------------------------------------------------------ agreement templates */

export const admin_agreementTemplates = onCall(async (req) => {
  await requireScopedAdmin(req, "compliance", "finance", "operations");
  const s = await TPL().get();
  return { templates: s.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), problems: templateProblems(d.get("sections") ?? []) }))
    .sort((a: any, b: any) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)), provisions: REQUIRED_PROVISIONS };
});

/** New draft: from the outline of required provisions (counsel writes the text), from SeloNaChipa's standard draft, or as a copy of an earlier version. */
export const admin_agreementTemplate_create = onCall(async (req) => {
  const a = await superOnly(req);
  const countryCode = str(req.data?.countryCode, 2).toUpperCase() || "ZM";
  const copy = req.data?.copyOf ? (await TPL().doc(str(req.data.copyOf, 60)).get()).data() : null;
  if (req.data?.copyOf && !copy) throw new HttpsError("not-found", "The template to copy wasn't found.");
  // Next free version: above every existing version number for the country (by id and by label), so a deleted or
  // renumbered template never makes the new id collide with one that already exists.
  const existing = await TPL().get();
  const nums = existing.docs.flatMap((d) => {
    const byId = d.id.match(new RegExp(`^${countryCode.toLowerCase()}_v(\\d+)$`)), byLabel = String(d.get("version") ?? "").match(new RegExp(`^${countryCode}-(\\d+)$`));
    return [byId ? Number(byId[1]) : 0, byLabel ? Number(byLabel[1]) : 0];
  });
  let n = Math.max(0, ...nums) + 1;
  while ((await TPL().doc(`${countryCode.toLowerCase()}_v${n}`).get()).exists) n++;
  const ref = TPL().doc(`${countryCode.toLowerCase()}_v${n}`);
  // "agreement_v1": SeloNaChipa's Territorial Franchise Agreement (the ZM-1 draft); its country details fill in per country at issue.
  // "standard": the earlier standard draft. Otherwise the outline of required provisions.
  const from = copy ? "copy" : req.data?.from === "agreement_v1" ? "agreement_v1" : req.data?.standard === true ? "standard_draft" : "outline";
  const clone = (xs: TemplateSection[]) => xs.map((x) => ({ ...x, provisions: [...x.provisions] }));
  const doc = { countryCode, version: `${countryCode}-${n}`, title: copy?.title ?? (from === "agreement_v1" ? AGREEMENT_V1_TITLE : STANDARD_AGREEMENT_TITLE),
    sections: Array.isArray(copy?.sections) ? copy!.sections : from === "agreement_v1" ? clone(AGREEMENT_V1_SECTIONS) : from === "standard_draft" ? clone(STANDARD_AGREEMENT_SECTIONS) : templateOutline(), source: from,
    status: "draft", legalReview: null, basedOn: copy ? req.data.copyOf : null, createdBy: a.email, createdAtMs: Date.now(), createdAt: FieldValue.serverTimestamp() };
  await ref.create(doc);
  await audit(a, "franchise.template_create", `franchiseAgreementTemplates/${ref.id}`, null, { version: doc.version, basedOn: doc.basedOn }, ip(req));
  return { ok: true, id: ref.id };
});

export const admin_agreementTemplate_save = onCall(async (req) => {
  const a = await superOnly(req);
  const ref = TPL().doc(str(req.data?.id, 60));
  const sections: TemplateSection[] = ((req.data?.sections ?? []) as any[]).slice(0, 80).map((s) => ({ heading: str(s.heading, 200), body: str(s.body, 20_000),
    provisions: ((s.provisions ?? []) as unknown[]).map(String).filter((k) => REQUIRED_PROVISIONS.some((p) => p.key === k)), ...(s.numbered === false ? { numbered: false } : {}) }));
  await db.runTransaction(async (tx) => {
    const t = await tx.get(ref);
    if (!t.exists) throw new HttpsError("not-found", "Template not found.");
    if (t.get("status") !== "draft") throw new HttpsError("failed-precondition", "Only a draft can be edited. Make a new version from it instead.");
    tx.update(ref, { title: str(req.data?.title, 200) || t.get("title"), sections, updatedBy: a.email, updatedAtMs: Date.now() });
  });
  return { ok: true, problems: templateProblems(sections) };
});

/** Lock the draft and send it to counsel. From here its text never changes. */
export const admin_agreementTemplate_submit = onCall(async (req) => {
  const a = await superOnly(req);
  const ref = TPL().doc(str(req.data?.id, 60));
  const t = (await ref.get()).data();
  if (!t || t.status !== "draft") throw new HttpsError("failed-precondition", "Only a draft can be sent for legal review.");
  const p = templateProblems(t.sections);
  if (p.length) throw new HttpsError("failed-precondition", p.join(" "));
  await ref.update({ status: "pending_legal_review", textHash: sha(JSON.stringify(t.sections)), submittedBy: a.email, submittedAtMs: Date.now() });
  await audit(a, "franchise.template_submit", `franchiseAgreementTemplates/${ref.id}`, { status: "draft" }, { status: "pending_legal_review" }, ip(req));
  return { ok: true };
});

/** Record counsel's approval of the locked text (test 56: only a complete text with the non-solicitation clause). */
export const admin_agreementTemplate_approve = onCall(async (req) => {
  const a = await superOnly(req);
  const ref = TPL().doc(str(req.data?.id, 60));
  const t = (await ref.get()).data();
  if (!t || t.status !== "pending_legal_review") throw new HttpsError("failed-precondition", "Send the template for legal review first.");
  const counsel = str(req.data?.counselName, 120), firm = str(req.data?.counselFirm, 120), reviewedOn = str(req.data?.reviewedOn, 10);
  if (counsel.length < 3 || !/^\d{4}-\d{2}-\d{2}$/.test(reviewedOn)) throw new HttpsError("invalid-argument", "Record the reviewing counsel and the review date.");
  if (templateProblems(t.sections).length || sha(JSON.stringify(t.sections)) !== t.textHash) throw new HttpsError("failed-precondition", "The template text isn't complete or has changed since review.");
  await ref.update({ status: "approved", legalReview: { counsel, firm, reviewedOn, note: str(req.data?.note, 500), recordedBy: a.email, recordedAtMs: Date.now() } });
  await audit(a, "franchise.template_approve", `franchiseAgreementTemplates/${ref.id}`, { status: t.status }, { status: "approved", counsel, firm, reviewedOn }, ip(req));
  return { ok: true };
});

export const admin_agreementTemplate_retire = onCall(async (req) => {
  const a = await superOnly(req);
  const ref = TPL().doc(str(req.data?.id, 60));
  if (!(await ref.get()).exists) throw new HttpsError("not-found", "Template not found.");
  await ref.update({ status: "retired", retiredBy: a.email, retiredAtMs: Date.now() });
  await audit(a, "franchise.template_retire", `franchiseAgreementTemplates/${ref.id}`, null, { status: "retired" }, ip(req));
  return { ok: true };
});

/** An approved template, or (pilot) one still in legal review while pilot places remain. Drafts are never issued. */
async function usableTemplate(id: string) {
  const t = id ? (await TPL().doc(id).get()).data() : null;
  if (!t) throw new HttpsError("invalid-argument", "Choose the agreement template to issue.");
  if (t.status === "approved") return { id, ...t, pilot: false } as any;
  if (t.status !== "pending_legal_review") throw new HttpsError("failed-precondition", "Only an approved template can be issued (or, for the pilot, one in legal review).");
  const { pilotLimit } = await franchiseSettings();
  const pilots = await AGR().where("pilot", "==", true).get();
  const orgs = new Set(pilots.docs.filter((d) => !["TERMINATED", "WITHDRAWN"].includes(d.get("status"))).map((d) => d.get("partnerOrgId")));
  if (orgs.size >= pilotLimit) throw new HttpsError("failed-precondition", `The pilot is full (${pilotLimit} partner${pilotLimit === 1 ? "" : "s"}). Get the template approved by counsel first.`);
  return { id, ...t, pilot: true } as any;
}

async function schedulesText(subscriptionId: string | null, countryCode: string, territoryIds: string[]) {
  const sub = subscriptionId ? (await db.doc(`franchiseSubscriptions/${subscriptionId}`).get()).data() : null;
  const inv = sub ? (await db.doc(`franchiseSubscriptions/${subscriptionId}/invoices/${sub.currentInvoiceId}`).get()).data() : null;
  const { currentSchedule } = await import("./commissions");
  const cs = await currentSchedule(countryCode);
  const modules = modulesFromLineIds((sub?.grantedLineIds ?? []) as string[]);
  const subscription = inv ? [...(modules.length ? [`Business module licences: ${modules.map((m) => moduleById(m)!.label).join(", ")}.`] : []), ...inv.lines.map((l: any) => `${l.name}: ${K(l.amount)} (${l.note})`), ...inv.discounts.map((x: any) => `${x.label}: ${x.amount >= 0 ? "−" : "+"}${K(Math.abs(x.amount))}`),
    inv.negotiated ? `Negotiated annual fee: ${K(inv.negotiated.amount)}` : "", inv.taxNgwee ? `${inv.taxLabel || "Tax"}: ${K(inv.taxNgwee)}` : "", `${inv.termMonths && inv.termMonths !== 12 ? `Total for ${inv.termMonths} months` : "Annual total"}: ${K(inv.totalNgwee)}${inv.quoteRef ? ` (quote ${inv.quoteRef})` : ""}, due by ${new Date(inv.dueMs).toISOString().slice(0, 10)}.`,
    "Renewal, grace and reminders follow the country policy in force."].filter(Boolean).join("\n") : `Territories: ${territoryIds.join(", ")}. Annual fee per the invoice issued with this agreement.`;
  const commission = cs ? [`Schedule ${cs.id}, effective ${new Date(cs.effectiveFromMs).toISOString().slice(0, 10)}.`,
    ...Object.entries(cs.ratesPct).map(([k, v]) => `${k}: ${v}% of qualifying platform revenue`), `Qualifying revenue = platform revenue earned and collected, less ${cs.deductibleCostPct}% deductible costs.`,
    cs.parentOverrideEnabled ? `Parent territory override: ${cs.parentOverridePct}% of a subordinate territory's qualifying revenue when another partner runs it, paid by SeloNaChipa.` : "No parent override.",
    `Earnings are held ${cs.holdDays} days before approval; refunds and reversals are deducted proportionately. Minimum payout ${K(cs.minPayoutNgwee)}.`,
    // Partner onboarding: referral commission on customers linked to the partner, and how it ranks against territory commission.
    "Referral commission: on transactions of customers who joined with the partner's code, link or QR code, the partner earns, for streams in the business modules it holds, " +
      Object.entries({ ...cs.ratesPct, ...(cs.referralRatesPct ?? {}) }).map(([k, v]) => `${k} ${Number(v)}%`).join(", ") + " of qualifying platform revenue, for as long as this agreement is in force.",
    `Each fee is credited to the partner of the customer who pays it. One partner share per revenue line: a referral share takes precedence over a territory share; the territory partner then keeps ${Number(cs.territoryShareWhenReferredPct ?? 0)}% of its territory share.`,
    `Referral commission follows the same hold, reversal, withholding tax (${cs.withholdingTaxPct}%) and payout rules as territory commission.`].join("\n")
    : "No commission schedule is in force yet.";
  return { subscription, commission, commissionScheduleId: cs?.id ?? null, subscriptionSnapshot: inv ? { invoiceNumber: inv.number, totalNgwee: inv.totalNgwee, currency: inv.currency } : null,
    commissionSnapshot: cs ? { id: cs.id, ratesPct: cs.ratesPct, parentOverridePct: cs.parentOverrideEnabled ? cs.parentOverridePct : 0, holdDays: cs.holdDays, referralRatesPct: cs.referralRatesPct ?? {}, territoryShareWhenReferredPct: cs.territoryShareWhenReferredPct ?? 0 } : null };
}

/** Write a new agreement for acceptance. Never edits an existing one: a variation is a new record that supersedes it once accepted. */
async function issueAgreement(by: string, o: { orgId: string; territoryIds: string[]; template: any; subscriptionId: string | null; kind: "original" | "variation" | "renewal";
  applicationId?: string | null; supersedes?: string | null; reason?: string; identityRef?: string | null }) {
  const org = (await db.doc(`orgs/${o.orgId}`).get()).data()!;
  const ts = await territoriesById(o.territoryIds);
  const settings = await franchiseSettings();
  const cc = org.countryCode ?? ts[0]?.countryCode ?? "ZM";
  const sched = await schedulesText(o.subscriptionId, cc, o.territoryIds);
  // The agreement adjusts to the partner's country: country name, currency, laws, regulators, tax and arbitration terms.
  const vars = await countryVars(cc);
  const text = renderAgreement({ title: o.template.title, version: o.template.version, legalEntity: org.legalName ?? org.name, territories: ts.map((t) => t.name), sections: o.template.sections,
    subscription: sched.subscription, commission: sched.commission, pilot: o.template.pilot, refundPromise: settings.refundPromise, vars });
  const ref = AGR().doc();
  await ref.create({ kind: o.kind, partnerOrgId: o.orgId, legalEntity: org.legalName ?? org.name, territoryIds: o.territoryIds, territoryNames: ts.map((t) => t.name),
    templateId: o.template.id, templateVersion: o.template.version, templateStatus: o.template.status, pilot: !!o.template.pilot, refundPromise: o.template.pilot ? settings.refundPromise : null,
    subscriptionId: o.subscriptionId, subscriptionSchedule: sched.subscriptionSnapshot, commissionSchedule: sched.commissionSnapshot, commissionScheduleId: sched.commissionScheduleId,
    text, contentHash: sha(text), status: "ISSUED", supersedes: o.supersedes ?? null, supersededBy: null, reason: o.reason ?? null, applicationId: o.applicationId ?? null,
    identityRef: o.identityRef ?? null, startMs: null, expiryMs: null, approvedBy: null, issuedBy: by, issuedAtMs: Date.now(), createdAt: FieldValue.serverTimestamp() });
  return { id: ref.id, pilot: !!o.template.pilot };
}

/** Issue an agreement to an existing partner organisation (interim onboarding, or a renewal). */
export const admin_agreement_issue = onCall(async (req) => {
  const a = await superOnly(req);
  const orgId = str(req.data?.orgId, 80);
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!org || org.kind !== PARTNER_KIND) throw new HttpsError("failed-precondition", "Choose a Territory Partner organisation.");
  const territoryIds = [...new Set(((req.data?.territoryIds ?? []) as unknown[]).map(String))];
  if (!territoryIds.length) throw new HttpsError("invalid-argument", "Choose the territories the agreement covers.");
  const tpl = await usableTemplate(str(req.data?.templateId, 60));
  const r = await issueAgreement(a.email, { orgId, territoryIds, template: tpl, subscriptionId: str(req.data?.subscriptionId, 60) || null, kind: req.data?.kind === "renewal" ? "renewal" : "original" });
  await audit(a, "franchise.agreement_issue", `franchiseAgreements/${r.id}`, null, { orgId, territoryIds, templateId: tpl.id, pilot: r.pilot }, ip(req));
  return { ok: true, id: r.id, pilot: r.pilot };
});

/** Material change: a new variation agreement that the partner must accept; the signed original is kept unchanged. */
export const admin_agreement_issueVariation = onCall(async (req) => {
  const a = await superOnly(req);
  const prev = (await AGR().doc(str(req.data?.agreementId, 60)).get()).data();
  if (!prev || !["ACCEPTED", "ACTIVE"].includes(prev.status)) throw new HttpsError("failed-precondition", "Only an accepted agreement can be varied.");
  const reason = str(req.data?.reason, 500);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Describe the change (at least 10 characters).");
  const tpl = await usableTemplate(str(req.data?.templateId, 60) || prev.templateId);
  const territoryIds = Array.isArray(req.data?.territoryIds) && req.data.territoryIds.length ? req.data.territoryIds.map(String) : prev.territoryIds;
  const r = await issueAgreement(a.email, { orgId: prev.partnerOrgId, territoryIds, template: tpl, subscriptionId: prev.subscriptionId, kind: "variation", supersedes: req.data.agreementId, reason });
  await audit(a, "franchise.agreement_variation", `franchiseAgreements/${r.id}`, { agreementId: req.data.agreementId }, { supersedes: req.data.agreementId, reason }, ip(req));
  return { ok: true, id: r.id };
});

/** There is deliberately no way to edit an issued or accepted agreement's text. This endpoint exists to say so (test 55). */
export const admin_agreement_edit = onCall(async (req) => {
  await superOnly(req);
  throw new HttpsError("failed-precondition", "Agreements are never edited. Issue a variation for the partner to accept; the original is kept.");
});

export const admin_agreements = onCall(async (req) => {
  await requireScopedAdmin(req, "compliance", "finance", "operations");
  const q = req.data?.orgId ? AGR().where("partnerOrgId", "==", str(req.data.orgId, 80)) : AGR();
  const s = await q.limit(300).get();
  return { agreements: s.docs.map((d) => { const { text, ...x } = d.data(); return { id: d.id, ...x, createdAt: null }; }).sort((a: any, b: any) => b.issuedAtMs - a.issuedAtMs) };
});

export const admin_agreement = onCall(async (req) => {
  await requireScopedAdmin(req, "compliance", "finance", "operations");
  const ref = AGR().doc(str(req.data?.agreementId, 60));
  const [d, ev] = await Promise.all([ref.get(), ref.collection("evidence").doc("acceptance").get()]);
  if (!d.exists) throw new HttpsError("not-found", "Agreement not found.");
  return { agreement: { id: d.id, ...d.data(), createdAt: null }, evidence: ev.exists ? { ...ev.data(), createdAt: null } : null, hashMatches: sha(d.get("text")) === d.get("contentHash") };
});

/* ------------------------------------------------------------------ Word copies and email (one authoritative text) */

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Token values for a country, from its Global Franchise Control Centre record. */
async function countryVars(cc: string) {
  const code = String(cc || "ZM").toUpperCase();
  return agreementVars(code, (await db.doc(`countries/${code}`).get()).data() ?? null);
}

/** The text a template would issue with in a country (the template's own country unless another is asked for), its schedules marked as filled in at issue. */
async function templatePreviewText(t: any, countryCode?: string) {
  const text = renderAgreement({ title: t.title, version: t.version, legalEntity: "[Partner legal name]", territories: ["[Territories in Schedule A]"], sections: t.sections ?? [], pilot: false,
    subscription: "[Filled in at issue from the partner's subscription invoice: territories, fees, discounts, tax and due date.]",
    commission: "[Filled in at issue from the commission schedule in force: rates per revenue stream, override, hold period and minimum payout.]",
    vars: await countryVars(countryCode || t.countryCode || "ZM") });
  const status = t.status === "approved" ? `Approved by counsel (${t.legalReview?.counsel ?? ""}${t.legalReview?.firm ? `, ${t.legalReview.firm}` : ""}, ${t.legalReview?.reviewedOn ?? ""}).` : STANDARD_AGREEMENT_NOTE;
  return text.replace(/^(.*\n)/, `$1${status}\n`);
}

/** The Word file for an issued agreement (exact accepted text + fingerprint) or a template. */
async function agreementFile(o: { agreementId?: string; templateId?: string; orgId?: string; countryCode?: string }) {
  if (o.agreementId) {
    const d = await AGR().doc(o.agreementId).get();
    if (!d.exists || (o.orgId && d.get("partnerOrgId") !== o.orgId)) throw new HttpsError("not-found", "Agreement not found.");
    const a = d.data()!;
    const footer = `${a.templateVersion ?? ""} · ${a.status} · fingerprint ${String(a.contentHash).slice(0, 16)}`;
    const text = `${a.text}\n\nDocument fingerprint (SHA-256): ${a.contentHash}${a.acceptedAtMs ? `\nAccepted electronically on ${new Date(a.acceptedAtMs).toISOString().slice(0, 16).replace("T", " ")} UTC.` : ""}`;
    return { kind: "agreement" as const, id: d.id, title: `${a.legalEntity} — ${a.templateVersion}`, status: a.status, partnerOrgId: a.partnerOrgId as string,
      filename: docxName(`Territorial-Franchise-Agreement-${a.legalEntity}-${a.templateVersion}`), bytes: agreementDocx(text, { footer, title: STANDARD_AGREEMENT_TITLE }) };
  }
  const t = o.templateId ? (await TPL().doc(o.templateId).get()).data() : null;
  if (!t) throw new HttpsError("not-found", "Template not found.");
  return { kind: "template" as const, id: o.templateId!, title: `${t.title} — ${t.version}`, status: t.status, partnerOrgId: null as string | null,
    filename: docxName(`Territorial-Franchise-Agreement-template-${t.version}-${t.status}`), bytes: agreementDocx(await templatePreviewText(t, o.countryCode), { footer: `Template ${t.version} · ${t.status.replace(/_/g, " ")}`, title: t.title }) };
}

async function emailAgreementFile(f: Awaited<ReturnType<typeof agreementFile>>, to: string[], note: string, by: string, eventType: string) {
  const text = [`Please find attached the ${f.kind === "template" ? "agreement template" : "Territorial Franchise and Platform Operating Agreement"}: ${f.title} (${String(f.status).replace(/_/g, " ").toLowerCase()}).`,
    note, f.kind === "agreement" ? "You can also read and download it in the SeloNaChipa Business portal under Territory Partner → Agreement. Only the agreement accepted electronically in the portal, with its recorded fingerprint, is the accepted text." : "",
    "SeloNaChipa"].filter(Boolean).join("\n\n");
  const r = await sendEmail({ to, subject: `SeloNaChipa — ${f.title}`, text, eventType, referenceId: `${f.kind}:${f.id}`,
    attachments: [{ filename: f.filename, contentType: DOCX_TYPE, base64: f.bytes.toString("base64") }] });
  const coll = f.kind === "agreement" ? AGR() : TPL();
  await coll.doc(f.id).collection("emails").add({ to: to.map(maskEmail), by, ok: r.ok, attached: !!r.attached, provider: r.provider, error: r.error ?? null, atMs: Date.now() });
  if (!r.ok) throw new HttpsError("failed-precondition", r.error === "email_not_configured" ? "Email isn't set up yet. A Super Admin adds an email provider under Payment, SMS & email providers." : `The email wasn't sent (${r.error ?? "provider error"}).`);
  return { ok: true, sent: to.length, attached: !!r.attached };
}

/** Word (.docx) copy of an agreement or template for the back office. */
export const admin_agreement_docx = onCall(async (req) => {
  await requireScopedAdmin(req, "compliance", "finance", "operations");
  const f = await agreementFile({ agreementId: str(req.data?.agreementId, 60) || undefined, templateId: str(req.data?.templateId, 60) || undefined,
    countryCode: str(req.data?.countryCode, 2).toUpperCase() || undefined });
  return { filename: f.filename, contentType: DOCX_TYPE, base64: f.bytes.toString("base64") };
});

/** Email the Word copy (attached) to up to 10 addresses. Every send is logged on the record and audited. */
export const admin_agreement_email = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "compliance", "operations");
  const to = cleanRecipients(((req.data?.to ?? []) as unknown[]).map(String)).slice(0, 10);
  if (!to.length) throw new HttpsError("invalid-argument", "Enter at least one valid email address.");
  const f = await agreementFile({ agreementId: str(req.data?.agreementId, 60) || undefined, templateId: str(req.data?.templateId, 60) || undefined });
  const r = await emailAgreementFile(f, to, str(req.data?.note, 1000), a.email, "AGREEMENT_EMAIL");
  await audit(a, "franchise.agreement_email", `${f.kind === "agreement" ? "franchiseAgreements" : "franchiseAgreementTemplates"}/${f.id}`, null, { to: to.map(maskEmail), attached: r.attached }, ip(req));
  return r;
});

/** The partner's own agreement as a Word file. */
export const partner_agreement_docx = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "view_territories", { allowOnboarding: true, allowExited: true });
  const f = await agreementFile({ agreementId: str(req.data?.agreementId, 60), orgId: m.orgId });
  return { filename: f.filename, contentType: DOCX_TYPE, base64: f.bytes.toString("base64") };
});

/** Email the partner's own agreement (Word attached), to the member's saved address or up to 5 addresses (export permission). */
export const partner_agreement_email = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "view_territories", { allowOnboarding: true, allowExited: true });
  let to = cleanRecipients(((req.data?.to ?? []) as unknown[]).map(String)).slice(0, 5);
  if (to.length && !can(m.role, "export")) throw new HttpsError("permission-denied", "Only the owner or finance can send the agreement to other addresses.");
  if (!to.length) to = cleanRecipients(String((await db.doc(`users/${m.uid}`).get()).get("email") ?? ""));
  if (!to.length) throw new HttpsError("failed-precondition", "Add your email address in your account settings, or enter one here.");
  const f = await agreementFile({ agreementId: str(req.data?.agreementId, 60), orgId: m.orgId });
  return emailAgreementFile(f, to, "", `partner:${m.uid}`, "AGREEMENT_EMAIL_PARTNER");
});

/* ------------------------------------------------------------------ activation */

/** Final Super Admin approval: agreement accepted, checks verified, invoice paid (or an approved arrangement) → territories assigned. */
export const admin_partner_activate = onCall(async (req) => {
  const a = await superOnly(req);
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const app = (await ref.get()).data();
  if (!app || !["APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"].includes(app.status)) throw new HttpsError("failed-precondition", "This application isn't ready for activation.");
  makerChecker(a.uid, app);
  const agr = (await AGR().doc(app.agreementId).get()).data();
  if (!agr || agr.status !== "ACCEPTED") throw new HttpsError("failed-precondition", "The partner must accept the agreement before activation.");
  const unverified = ["identity", "business", "suitability"].filter((c) => app.checks?.[c]?.result !== "verified");
  if (unverified.length) throw new HttpsError("failed-precondition", `Verify ${unverified.join(", ")} first.`);
  await (await import("../growth/tpReferral")).assertNotReferrer(a.uid, app.applicantUid);
  const sub = (await db.doc(`franchiseSubscriptions/${app.subscriptionId}`).get()).data()!;
  const arrangement = str(req.data?.paymentArrangement, 500);
  const paid = sub.paidNgwee >= sub.annualNgwee && sub.annualNgwee > 0;
  if (!paid && arrangement.length < 10) throw new HttpsError("failed-precondition", "The first invoice isn't paid. Record an approved payment arrangement (at least 10 characters) to activate anyway.");
  if (Object.values(app.decisions ?? {}).includes("pending")) throw new HttpsError("failed-precondition", "Decide the pending territories first (approve before acceptance, or reject and refund).");
  const assignIds: string[] = app.approvedTerritoryIds ?? app.territoryIds;
  const viaSuccession: string[] = [];
  // The organisation becomes active first: assignTerritory only hands territories to an active partner.
  await db.doc(`orgs/${app.orgId}`).update({ status: "active", activatedBy: a.email, activatedAtMs: Date.now(), paymentArrangement: paid ? null : { note: arrangement, by: a.email, atMs: Date.now() } });
  try {
    for (const t of assignIds) {
      // Phase 7: a territory another operator runs, or one under succession, is handed over only by its succession case.
      const td = (await db.doc(`territories/${t}`).get()).data();
      const cur = td?.currentAssignmentId ? (await db.doc(`territoryAssignments/${td.currentAssignmentId}`).get()).data() : null;
      if (td?.openSuccessionCaseId || (cur && cur.operatorType !== "platform" && cur.orgId !== app.orgId)) { viaSuccession.push(t); continue; }
      await assignTerritory(a.email, t, "partner", app.orgId, `Partner activated (application ${ref.id})`).catch((e) => { if (e?.code !== "already-exists") throw e; });
    }
  } catch (e) { await db.doc(`orgs/${app.orgId}`).update({ status: "onboarding", activatedBy: null, activatedAtMs: null }); throw e; }
  await AGR().doc(app.agreementId).update({ status: "ACTIVE", approvedBy: a.email, startMs: sub.startMs ?? Date.now(), expiryMs: sub.expiresMs ?? null });
  await ref.update({ status: "ACTIVATED", updatedAtMs: Date.now(), history: FieldValue.arrayUnion({ status: "ACTIVATED", atMs: Date.now(), by: a.email, note: "Partner activated" }) });
  await release(ref.id, app.territoryIds);
  // Modules and streams locked from the granted subscription lines, the referral code, and adopted customers (orphan policy).
  const extras = await (await import("./partnerOnboarding")).onPartnerActivated(app.orgId, a.email);
  // The partner's own web address (https://<name>.selonachipa.com) for them and their staff.
  const address = await (await import("../site/partnerSlug")).claimPartnerSlug(app.orgId).catch(() => null);
  await notify(app.applicantUid, "Welcome, Territory Partner", "Your partner account is active. Sign in to the partner portal.", "FRANCHISE").catch(() => undefined);
  await (await import("../growth/tpReferral")).tpStageChanged(app.applicantUid, "ACTIVATED", { orgId: app.orgId }).catch(() => undefined);
  await audit(a, "franchise.partner_activate", `orgs/${app.orgId}`, { status: "onboarding" }, { status: "active", paid, arrangement: paid ? null : arrangement }, ip(req));
  return { ok: true, operatingAccessStartsOnPayment: !paid, handedOverBySuccession: viaSuccession, referralCode: extras?.code ?? null, modules: extras?.modules ?? null, address };
});

/** Interim (recommendation 8): a Super Admin creates a partner organisation directly. It still needs an accepted agreement and a paid subscription to operate. */
export const admin_partnerOrg_create = onCall(async (req) => {
  const a = await superOnly(req);
  const name = str(req.data?.name, 120), legalName = str(req.data?.legalName, 120) || name;
  const msisdn = normaliseMsisdn(req.data?.ownerMsisdn);
  if (name.length < 3 || !msisdn) throw new HttpsError("invalid-argument", "Give the organisation's name and the owner's SeloNaChipa number.");
  const u = await db.collection("users").where("msisdn", "==", msisdn).limit(1).get();
  if (u.empty) throw new HttpsError("not-found", "The owner must register in the SeloNaChipa app first.");
  const ref = db.collection("orgs").doc();
  await ref.set({ kind: PARTNER_KIND, name, legalName, countryCode: str(req.data?.countryCode, 2).toUpperCase() || "ZM", ownerUid: u.docs[0].id, payoutMsisdn: msisdn, status: "active", applicationId: null,
    createdBy: a.email, createdAt: FieldValue.serverTimestamp(), interim: true });
  await db.doc(`orgMembers/${ref.id}_${u.docs[0].id}`).set({ orgId: ref.id, uid: u.docs[0].id, kind: PARTNER_KIND, role: "owner", territoryIds: [], status: "active", addedBy: a.email,
    createdAt: FieldValue.serverTimestamp() });
  await audit(a, "franchise.partner_org_create", `orgs/${ref.id}`, null, { name, legalName, ownerUid: u.docs[0].id }, ip(req));
  return { ok: true, orgId: ref.id };
});

export const admin_partnerOrgs = onCall(async (req) => {
  await requireScopedAdmin(req, "compliance", "finance", "operations", "analyst");
  const s = await db.collection("orgs").where("kind", "==", PARTNER_KIND).get();
  return { orgs: s.docs.map((d) => ({ id: d.id, name: d.get("name"), legalName: d.get("legalName"), status: d.get("status"), ownerUid: d.get("ownerUid"), interim: !!d.get("interim"),
    support: d.get("support") ?? null, pendingSupport: d.get("pendingSupport") ?? null })) };
});

/** Approve a partner's new public support contacts (spec §9.4). */
export const admin_partnerProfile_approve = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "operations");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't approve this.");
  const ref = db.doc(`orgs/${str(req.data?.orgId, 80)}`);
  const o = (await ref.get()).data();
  if (!o?.pendingSupport) throw new HttpsError("failed-precondition", "Nothing is waiting for approval.");
  await ref.update(req.data?.approve === false ? { pendingSupport: null } : { support: { ...o.pendingSupport, approvedBy: a.email, approvedAtMs: Date.now() }, pendingSupport: null });
  await audit(a, "franchise.partner_support_contacts", ref.path, o.support ?? null, req.data?.approve === false ? { rejected: o.pendingSupport } : o.pendingSupport, ip(req));
  return { ok: true };
});

/* ------------------------------------------------------------------ partner portal: membership and permissions */

export type Member = { uid: string; orgId: string; role: string; territoryIds: string[]; org: Record<string, any> };

/** The caller's membership of this partner organisation, checked on every call (test 57: own organisation, own territories, own functions). */
export async function requirePartnerMember(req: CallableRequest, orgId: unknown, perm: PartnerPerm, opts: { allowOnboarding?: boolean; allowExited?: boolean } = {}): Promise<Member> {
  const uid = signedIn(req);
  if (req.auth?.token?.pinReset === true) throw new HttpsError("failed-precondition", "Set your own PIN first.");
  const id = str(orgId, 80);
  const [m, o] = await Promise.all([db.doc(`orgMembers/${id}_${uid}`).get(), db.doc(`orgs/${id}`).get()]);
  if (!m.exists || m.get("status") !== "active" || !o.exists || o.get("kind") !== PARTNER_KIND) throw new HttpsError("permission-denied", "You're not a member of this partner organisation.");
  if (o.get("status") !== "active" && !(opts.allowOnboarding && o.get("status") === "onboarding") && !(opts.allowExited && o.get("status") === "exited")) throw new HttpsError("permission-denied", "This partner organisation isn't active.");
  if (!can(m.get("role"), perm)) throw new HttpsError("permission-denied", "Your role can't do this.");
  // The owner holds every territory the organisation operates or has applied for; staff hold what they were given.
  let territoryIds = (m.get("territoryIds") ?? []) as string[];
  if (m.get("role") === "owner") {
    const now = Date.now();
    const [asg, subs] = await Promise.all([db.collection("territoryAssignments").where("orgId", "==", id).get(),
      db.collection("franchiseSubscriptions").where("partnerOrgId", "==", id).get()]);
    const inForce = asg.docs.filter((d) => d.get("status") !== "cancelled" && d.get("fromMs") <= now && (d.get("toMs") == null || d.get("toMs") > now)).map((d) => d.get("territoryId"));
    territoryIds = [...new Set([...territoryIds, ...inForce, ...subs.docs.flatMap((s) => s.get("territoryIds") ?? [])])];
  }
  return { uid, orgId: id, role: m.get("role"), territoryIds, org: o.data()! };
}

export const partner_mine = onCall(async (req) => {
  const uid = signedIn(req);
  if (req.auth?.token?.pinReset === true) throw new HttpsError("failed-precondition", "Set your own PIN first.");
  const ms_ = await db.collection("orgMembers").where("uid", "==", uid).where("kind", "==", PARTNER_KIND).get();
  const orgs = [];
  for (const m of ms_.docs.filter((d) => d.get("status") === "active")) {
    const o = (await db.doc(`orgs/${m.get("orgId")}`).get()).data();
    if (o) orgs.push({ orgId: m.get("orgId"), name: o.name, status: o.status, role: m.get("role"), permissions: permsOf(m.get("role")), slug: o.slug ?? null });
  }
  const u = (await db.doc(`users/${uid}`).get()).data();
  return { me: { name: u?.fullName ?? "", msisdn: u?.msisdn ?? "" }, orgs };
});

export const partner_overview = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "view_territories", { allowOnboarding: true });
  const ts = await territoriesById(m.territoryIds);
  const territories = [];
  for (const t of ts) {
    const acc = await partnerOperatingAccess(m.orgId, t.id);
    territories.push({ id: t.id, name: t.name, type: t.type, marketCategory: t.marketCategory ?? null, exclusive: !!t.exclusive, operatingAccess: acc.allowed, accessReason: acc.reason,
      streams: acc.streams ?? null });
  }
  const out: Record<string, unknown> = { org: { id: m.orgId, name: m.org.name, status: m.org.status, support: m.org.support ?? null, pendingSupport: m.org.pendingSupport ?? null },
    role: m.role, permissions: permsOf(m.role), territories };
  if (can(m.role, "view_performance") && m.territoryIds.length) {
    const since = Date.now() - 30 * DAY;
    const ev = await db.collection("franchiseRevenueEvents").where("territoryId", "in", m.territoryIds.slice(0, 30)).where("atMs", ">=", since).get();
    // Spec §6.5–6.6: only records stamped with this organisation as the operator — never a predecessor's or successor's.
    const pos = ev.docs.filter((d) => Number(d.get("amountNgwee")) > 0 && visibleTo(m.orgId, d.data()));
    out.performance = { days: 30, transactions: new Set(pos.map((d) => d.get("sourceId"))).size, qualifyingRevenueNgwee: pos.reduce((a, d) => a + Number(d.get("qualifyingNgwee") ?? 0), 0),
      byStream: pos.reduce((acc: Record<string, number>, d) => { for (const [k, v] of Object.entries(d.get("streams") ?? {})) acc[k] = (acc[k] ?? 0) + Number(v); return acc; }, {}) };
  }
  if (can(m.role, "view_earnings")) out.earnings = (await db.doc(`partnerEarnings/${m.orgId}`).get()).data() ?? null;
  if (can(m.role, "view_subscription")) {
    const subs = await db.collection("franchiseSubscriptions").where("partnerOrgId", "==", m.orgId).get();
    out.subscriptions = subs.docs.map((s) => ({ id: s.id, status: s.get("status"), annualNgwee: s.get("annualNgwee"), outstandingNgwee: s.get("outstandingNgwee"), expiresMs: s.get("expiresMs") ?? null,
      renewalMs: s.get("renewalMs") ?? null, territoryIds: s.get("territoryIds") }));
  }
  return out;
});

export const partner_subscription = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "view_subscription", { allowOnboarding: true, allowExited: true });
  const subs = await db.collection("franchiseSubscriptions").where("partnerOrgId", "==", m.orgId).get();
  const out = [];
  for (const s of subs.docs) {
    const [inv, pay] = await Promise.all([s.ref.collection("invoices").get(), s.ref.collection("payments").get()]);
    out.push({ id: s.id, ...s.data(), createdAt: null, statusHistory: s.get("statusHistory"),
      invoices: inv.docs.map((d) => { const { pending, ...x } = d.data(); return { id: d.id, ...x, issuedAt: ms(x.issuedAt) }; }),
      payments: pay.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: null })) });
  }
  return { subscriptions: out };
});

export const partner_payInvoice = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "pay_subscription", { allowOnboarding: true });
  const subId = str(req.data?.subscriptionId, 60);
  const s = (await db.doc(`franchiseSubscriptions/${subId}`).get()).data();
  if (!s || s.partnerOrgId !== m.orgId) throw new HttpsError("not-found", "Subscription not found.");
  if (m.org.status === "onboarding") {
    const agr = await AGR().where("partnerOrgId", "==", m.orgId).where("status", "==", "ACCEPTED").limit(1).get();
    if (agr.empty) throw new HttpsError("failed-precondition", "Accept the agreement before paying.");
  }
  const r = await requestInvoicePayment(subId, str(req.data?.invoiceId, 60), req.data?.walletMsisdn, `partner:${m.uid}`);
  if (!r.ok) throw new HttpsError("unavailable", "The payment couldn't start. Try again or use another number.");
  return { reference: r.reference, amountNgwee: r.amountNgwee };
});

export const partner_agreements = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "view_territories", { allowOnboarding: true, allowExited: true });
  const s = await AGR().where("partnerOrgId", "==", m.orgId).get();
  return { canAccept: can(m.role, "accept_agreement"), agreements: s.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: null })).sort((a: any, b: any) => b.issuedAtMs - a.issuedAtMs) };
});

/**
 * Electronic acceptance (owner only). The partner sees the exact text; we store the hash of what they accepted, the
 * typed name (must match the verified applicant or account name), the sign-in time, IP and browser. Create-only.
 */
export const partner_agreementAccept = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "accept_agreement", { allowOnboarding: true });
  const ref = AGR().doc(str(req.data?.agreementId, 60));
  const typed = str(req.data?.fullName, 120);
  if (req.data?.confirm !== true) throw new HttpsError("invalid-argument", "Tick the box to confirm you have read and accept the agreement.");
  const authTime = Number(req.auth?.token.auth_time ?? 0);
  if (!authTime || Date.now() / 1000 - authTime > 30 * 60) throw new HttpsError("unauthenticated", "For your security, sign in again before accepting.");
  const app = m.org.applicationId ? (await APPS().doc(m.org.applicationId).get()).data() : null;
  const user = (await db.doc(`users/${m.uid}`).get()).data();
  const expected = (app?.personal?.fullName ?? user?.fullName ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!expected || typed.toLowerCase().replace(/\s+/g, " ") !== expected) throw new HttpsError("invalid-argument", "Type your full name exactly as verified.");
  const evidenceRef = ref.collection("evidence").doc("acceptance");
  const result = await db.runTransaction(async (tx) => {
    const d = await tx.get(ref);
    if (!d.exists || d.get("partnerOrgId") !== m.orgId) throw new HttpsError("not-found", "Agreement not found.");
    if (d.get("status") !== "ISSUED") throw new HttpsError("failed-precondition", "This agreement isn't waiting for acceptance.");
    if (str(req.data?.contentHash, 64) !== d.get("contentHash") || sha(d.get("text")) !== d.get("contentHash")) throw new HttpsError("failed-precondition", "The agreement text has changed. Reload and read it again.");
    const now = Date.now();
    tx.create(evidenceRef, { agreementId: ref.id, contentHash: d.get("contentHash"), templateVersion: d.get("templateVersion"), uid: m.uid, typedName: typed, msisdn: user?.msisdn ?? null,
      identityRef: d.get("identityRef") ?? app?.checks?.identity?.reference ?? null, method: "typed name + confirmation, signed in with number and PIN", authTimeS: authTime,
      ip: req.rawRequest?.ip ?? null, userAgent: String(req.rawRequest?.headers?.["user-agent"] ?? "").slice(0, 300), acceptedAtMs: now, createdAt: FieldValue.serverTimestamp() });
    tx.update(ref, { status: "ACCEPTED", acceptedAtMs: now, acceptedBy: m.uid });
    const prev = d.get("supersedes") as string | null;
    if (prev) { tx.update(AGR().doc(prev), { status: "SUPERSEDED", supersededBy: ref.id, supersededAtMs: now }); }
    return { prev, applicationId: d.get("applicationId") as string | null, kind: d.get("kind") };
  });
  if (result.applicationId) {
    const appRef = APPS().doc(result.applicationId);
    const a = (await appRef.get()).data();
    if (a?.status === "APPROVED_IN_PRINCIPLE") await appRef.update({ status: "AGREEMENT_ACCEPTED", updatedAtMs: Date.now(),
      history: FieldValue.arrayUnion({ status: "AGREEMENT_ACCEPTED", atMs: Date.now(), by: m.uid, note: "Agreement accepted electronically" }) });
    // Proceeding with the appointment: the subscription fee paid with the application, for the approved selections, pays the first invoice.
    if (a) await applyDeposit(result.applicationId);
  }
  // A variation replaces the active agreement in force; an activated partner's new agreement becomes ACTIVE immediately.
  if (result.prev || m.org.status === "active") await ref.update({ status: "ACTIVE", startMs: Date.now() });
  return { ok: true };
});

/* ------------------------------------------------------------------ partner portal: team (tests 57–58) */

export const partner_team = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "manage_team");
  const s = await db.collection("orgMembers").where("orgId", "==", m.orgId).get();
  const out = [];
  for (const d of s.docs) { const u = (await db.doc(`users/${d.get("uid")}`).get()).data();
    out.push({ uid: d.get("uid"), name: u?.fullName ?? "", msisdn: u?.msisdn ?? "", role: d.get("role"), status: d.get("status"), territoryIds: d.get("territoryIds") ?? [] }); }
  return { members: out, myRole: m.role, myTerritoryIds: m.territoryIds };
});

/** Add or change a staff member. Each person signs in with their own SeloNaChipa number and PIN. */
export const partner_teamSave = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "manage_team");
  const msisdn = normaliseMsisdn(req.data?.msisdn);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter the staff member's SeloNaChipa number.");
  const u = await db.collection("users").where("msisdn", "==", msisdn).limit(1).get();
  if (u.empty) throw new HttpsError("not-found", "This number isn't registered on SeloNaChipa. Ask them to register in the app first.");
  const uid = u.docs[0].id;
  if (uid === m.uid) throw new HttpsError("permission-denied", "You can't change your own role.");
  const ref = db.doc(`orgMembers/${m.orgId}_${uid}`);
  const cur = (await ref.get()).data();
  const change = { role: String(req.data?.role ?? ""), territoryIds: [...new Set(((req.data?.territoryIds ?? []) as unknown[]).map(String))] };
  const problem = staffChangeProblem({ role: m.role, territoryIds: m.territoryIds }, change, cur && cur.status === "active" ? { role: cur.role } : null);
  if (problem) throw new HttpsError("permission-denied", problem);
  await ref.set({ orgId: m.orgId, uid, kind: PARTNER_KIND, role: change.role, territoryIds: change.territoryIds, status: "active", addedBy: m.uid, updatedAt: FieldValue.serverTimestamp(),
    ...(cur ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
  await db.collection("auditLogs").add({ actorUid: m.uid, actorEmail: null, actorRole: `partner:${m.role}`, action: cur ? "partner.staff_change" : "partner.staff_add", target: ref.path,
    before: cur ? { role: cur.role, territoryIds: cur.territoryIds } : null, after: change, ip: req.rawRequest?.ip ?? null, at: FieldValue.serverTimestamp() });
  await notify(uid, "SeloNaChipa partner team", `${m.org.name} added you as ${change.role.replace("_", " ")}. Sign in to the partner portal.`, "FRANCHISE").catch(() => undefined);
  return { ok: true };
});

export const partner_teamRemove = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "manage_team");
  const uid = str(req.data?.uid, 128);
  const ref = db.doc(`orgMembers/${m.orgId}_${uid}`);
  const cur = (await ref.get()).data();
  if (!cur || uid === m.uid) throw new HttpsError("not-found", "Member not found.");
  if (!canManage(m.role, cur.role)) throw new HttpsError("permission-denied", "You can't remove someone at or above your own level.");
  await ref.update({ status: "removed", removedBy: m.uid, removedAt: FieldValue.serverTimestamp() });
  await db.collection("auditLogs").add({ actorUid: m.uid, actorEmail: null, actorRole: `partner:${m.role}`, action: "partner.staff_remove", target: ref.path, before: { role: cur.role }, after: { status: "removed" },
    ip: req.rawRequest?.ip ?? null, at: FieldValue.serverTimestamp() });
  return { ok: true };
});

/** Public support contacts: saved as pending until SeloNaChipa approves them. */
export const partner_profileSave = onCall(async (req) => {
  const m = await requirePartnerMember(req, req.data?.orgId, "edit_profile");
  const s = req.data?.support ?? {};
  const phone = normaliseMsisdn(s.phone), whatsapp = s.whatsapp ? normaliseMsisdn(s.whatsapp) : null;
  if (!phone) throw new HttpsError("invalid-argument", "Enter a support telephone number.");
  const pending = { officeAddress: str(s.officeAddress, 200), phone, whatsapp, email: str(s.email, 120), hours: str(s.hours, 120), submittedBy: m.uid, submittedAtMs: Date.now() };
  await db.doc(`orgs/${m.orgId}`).update({ pendingSupport: pending });
  return { ok: true, pending: true };
});

export { PLACEHOLDER };

/* ------------------------------------------------------------------ agreement country details (the {{tokens}} per country) */

/** A country's agreement details: what each token renders as, what was entered, and what is still for counsel to confirm. */
export const admin_agreementCountry = onCall(async (req) => {
  await requireScopedAdmin(req, "compliance", "finance", "operations");
  const cc = str(req.data?.countryCode, 2).toUpperCase() || "ZM";
  const c = (await db.doc(`countries/${cc}`).get()).data() ?? null;
  if (!c && cc !== "ZM") throw new HttpsError("not-found", "Set the country up under Countries & tax first.");
  const vars = agreementVars(cc, c);
  return { countryCode: cc, name: vars.country, currency: vars.currency, currencyName: vars.currencyName,
    fields: AGREEMENT_LAW_FIELDS.map((f) => ({ ...f, entered: String(c?.agreementLaw?.[f.key] ?? ""), default: cc === "ZM" ? ZM_AGREEMENT_LAW[f.key] ?? "" : "", renders: vars[f.key] })),
    open: openAgreementFields(cc, c).map((f) => f.key) };
});

/** Save a country's agreement details (Super Admin). Issued agreements keep their text; new ones use the new details. */
export const admin_agreementCountry_save = onCall(async (req) => {
  const a = await superOnly(req);
  const cc = str(req.data?.countryCode, 2).toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) throw new HttpsError("invalid-argument", "Choose a country.");
  const ref = db.doc(`countries/${cc}`);
  const before = (await ref.get()).data();
  if (!before && cc !== "ZM") throw new HttpsError("not-found", "Set the country up under Countries & tax first.");
  const values = req.data?.values ?? {};
  const agreementLaw = Object.fromEntries(AGREEMENT_LAW_FIELDS.map((f) => [f.key, str(values[f.key], 400)]).filter(([, v]) => v));
  // Replace the whole map, so a cleared field goes back to "[Counsel to confirm …]" (or Zambia's draft wording).
  await ref.set({ agreementLaw, agreementLawUpdatedBy: a.email, agreementLawUpdatedAtMs: Date.now() }, { mergeFields: ["agreementLaw", "agreementLawUpdatedBy", "agreementLawUpdatedAtMs"] });
  await audit(a, "franchise.agreement_country_save", `countries/${cc}`, before?.agreementLaw ?? null, agreementLaw, ip(req));
  return { ok: true, open: openAgreementFields(cc, { agreementLaw }).map((f) => f.key) };
});

/**
 * Simplified onboarding (website and back office registrations): issue the country's newest approved agreement template
 * to a newly activated partner, for acceptance in the partner dashboard. Null when no approved template exists yet
 * (then issue one from Agreements; the partner can't operate until an agreement is accepted).
 */
export async function issueApprovedAgreement(by: string, o: { orgId: string; countryCode: string; territoryIds: string[]; subscriptionId: string; applicationId: string }) {
  const t = (await TPL().where("countryCode", "==", o.countryCode).where("status", "==", "approved").get()).docs
    .sort((a, b) => Number(b.get("createdAtMs") ?? 0) - Number(a.get("createdAtMs") ?? 0))[0];
  if (!t) return null;
  return issueAgreement(by, { orgId: o.orgId, territoryIds: o.territoryIds, template: { id: t.id, ...t.data(), pilot: false }, subscriptionId: o.subscriptionId, kind: "original",
    applicationId: o.applicationId });
}
