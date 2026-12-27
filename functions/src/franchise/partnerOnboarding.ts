/**
 * Partner onboarding from the Global Franchise Control Centre (GFCC) — registration, business modules, referral
 * codes/links/QR, customer attribution, referral commission context, transfers and the partner's customer dashboard.
 * Pure rules: modules.ts. Commission lines are written by commissions.ts (processRevenue), which calls referralContext().
 *
 * Collections (server-only; Firestore rules deny every client read and write):
 *   franchiseConfig/partnerProgramme_{CC}  per-country switches (attribution, commission: default OFF), orphan policy, windows
 *   partnerCodes/{code}                    partner code (and field-agent sub-codes): org, staff member, active | retiring | retired
 *   partnerClicks/{token}                  a referral link opened (token passed through the Play install referrer)
 *   partnerAttributions/{uid}              the ORIGINAL link of a customer to a partner — created once, never changed
 *   partnerCustomers/{uid}                 the CURRENT link (changed only by an audited transfer, review or a partner's exit)
 *   partnerAttributionChanges/{id}         every transfer, correction, review decision and exit move, with before/after
 *   partnerSignals/{id}                    every code, link and scan seen, including ignored ones and why
 *   partnerModuleHistory/{id}              modules a partner held, from when, and why they changed
 *
 * Isolation: every partner endpoint takes the partner from the caller's own membership (requirePartnerMember), never from
 * a request field, and filters every query by it. Partners see customer names and masked phone numbers only, and there
 * is no export of customer data.
 */
import { randomBytes, randomInt } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { HttpsError, onRequest, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { normaliseMsisdn } from "../domain";
import { audit, notify } from "../util";
import { areaChain, requireScopedAdmin } from "./scope";
import { PARTNER_KIND, territoriesById } from "./admin";
import { hasOperatingAccess, type SubStatus } from "./model";
import { legacyStreams, territoryFor, type Stream } from "./partnerModel";
import {
  codeProblem, decideAttribution, formatPartnerCode, isModuleId, isPartnerCode, lateClaimProblem, maskPhone, MODULES, moduleProblems, modulesFromLineIds, newPartnerCode,
  newStaffSuffix, normalisePartnerCode, parsePartnerCode, partnerLink, programmeProblems, readProgramme,
  type CodeRecord, type Customer, type Link, type ModuleId, type PartnerState, type ProgrammeSettings, type ReferralPartner, type Signal,
} from "./modules";

const DAY = 86_400_000;
const HOST = "selonachipa.com";
const PLAY = "https://play.google.com/store/apps/details?id=selo.Nachipa01";
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const ip = (r: CallableRequest) => r.rawRequest?.ip;
const CODES = () => db.collection("partnerCodes");
const CUST = () => db.collection("partnerCustomers");
const ORIG = () => db.collection("partnerAttributions");
const CHANGES = () => db.collection("partnerAttributionChanges");
const SIGNALS = () => db.collection("partnerSignals");
const APPS = () => db.collection("franchiseApplications");
const rand = (n: number) => randomInt(n);

/* ------------------------------------------------------------------ programme settings */

const PROG = (cc: string) => db.doc(`franchiseConfig/partnerProgramme_${cc.toUpperCase()}`);
export async function programme(cc: string): Promise<ProgrammeSettings> { return readProgramme((await PROG(cc || "ZM").get()).data()); }

export const admin_partnerProgramme = onCall(async (req) => {
  await requireScopedAdmin(req, "operations", "finance", "compliance", "analyst", "country_director");
  const cc = str(req.data?.countryCode || "ZM", 2).toUpperCase();
  return { countryCode: cc, settings: await programme(cc), modules: MODULES };
});

/** Super Admin: switch attribution and referral commission on or off for a country, and set the orphan policy. */
export const admin_partnerProgramme_save = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const cc = str(req.data?.countryCode, 2).toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) throw new HttpsError("invalid-argument", "Choose a country.");
  const before = await programme(cc);
  const after = readProgramme({ ...before, ...(req.data?.settings ?? {}) });
  const problems = programmeProblems(after);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  await PROG(cc).set({ ...after, updatedBy: a.email, updatedAtMs: Date.now() });
  await audit(a, "franchise.partner_programme", PROG(cc).path, before, after, ip(req));
  return { ok: true, settings: after };
});

/* ------------------------------------------------------------------ partners and codes */

/** What attribution needs to know about a partner. */
export async function partnerState(orgId: string): Promise<PartnerState | null> {
  const o = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!o || o.kind !== PARTNER_KIND) return null;
  const [mem, owner, app] = await Promise.all([db.collection("orgMembers").where("orgId", "==", orgId).get(),
    o.ownerUid ? db.doc(`users/${o.ownerUid}`).get() : null, o.applicationId ? APPS().doc(o.applicationId).get() : null]);
  return { orgId, status: String(o.status), countryCode: String(o.countryCode ?? "ZM"), name: String(o.tradingName || o.name || "Partner"),
    memberUids: mem.docs.map((d) => String(d.get("uid"))), ownerMsisdn: owner?.get("msisdn") ?? null, ownerIdNumber: app?.get("personal.nationalId") ?? null,
    wallet: o.payoutMsisdn ?? null };
}

async function lookupCode(code: string): Promise<{ code: CodeRecord | null; partner: PartnerState | null }> {
  const p = parsePartnerCode(code);
  if (!p) return { code: null, partner: null };
  const d = (await CODES().doc(p.code).get()).data() as CodeRecord | undefined;
  if (!d) return { code: null, partner: null };
  return { code: { ...d, code: p.code }, partner: await partnerState(d.orgId) };
}

/** Create a new unique code for a partner (or a field agent's sub-code of the partner's code). */
async function createCode(orgId: string, countryCode: string, staffUid: string | null, base: string | null, by: string) {
  for (let i = 0; i < 8; i++) {
    const code = base ? `${base}${newStaffSuffix(rand)}` : newPartnerCode(countryCode, rand);
    try {
      await CODES().doc(code).create({ code, orgId, staffUid, countryCode, status: "active", validUntilMs: null, createdBy: by, createdAtMs: Date.now() });
      return code;
    } catch (e: any) { if (e?.code !== 6 && !/already exists/i.test(String(e?.message))) throw e; }
  }
  throw new HttpsError("internal", "Couldn't create a unique code. Try again.");
}

const kit = (code: string) => ({ code, display: formatPartnerCode(code), link: partnerLink(HOST, code) });

/**
 * Activation extras (called by admin_partner_activate after the territories are assigned; idempotent): the modules and
 * streams the partner holds (from its granted subscription lines), its referral code, and — under the territory-partner
 * orphan policy — customers left without a partner in its territories.
 */
export async function onPartnerActivated(orgId: string, by: string) {
  const ref = db.doc(`orgs/${orgId}`);
  const o = (await ref.get()).data();
  if (!o) return null;
  const subs = (await db.collection("franchiseSubscriptions").where("partnerOrgId", "==", orgId).get()).docs.filter((s) => s.get("status") !== "TERMINATED");
  const lineIds = subs.flatMap((s) => (s.get("grantedLineIds") ?? []) as string[]);
  const grants = subs.map((s) => s.get("grantedStreams") as Record<string, Stream[]> | undefined);
  const streams: Stream[] | null = grants.length && grants.every(Boolean)
    ? [...new Set(grants.flatMap((g) => Object.values(g!).flatMap((l) => legacyStreams(l))))] : null;
  const modules: ModuleId[] | null = streams ? modulesFromLineIds(lineIds) : null;
  const cc = String(o.countryCode ?? "ZM");
  const code = o.referral?.code ?? await createCode(orgId, cc, null, null, by);
  await ref.update({ modules, streams, referral: { code, issuedAtMs: o.referral?.issuedAtMs ?? Date.now() } });
  if (JSON.stringify(o.modules ?? "unset") !== JSON.stringify(modules))
    await db.collection("partnerModuleHistory").add({ orgId, modules, streams, fromMs: Date.now(), by, reason: "Activation" });
  const moved = (await programme(cc)).orphanPolicy === "territory_partner" ? await adoptOrphans(orgId, by) : 0;
  return { code, modules, streams, adoptedCustomers: moved };
}

/* ------------------------------------------------------------------ attribution at sign-up */

async function logSignal(uid: string | null, s: { kind: string; code: string; result: string; orgId?: string | null; token?: string | null }) {
  await SIGNALS().add({ uid, ...s, atMs: Date.now() }).catch(() => undefined);
}

async function customerOf(uid: string): Promise<(Customer & { role: string; name: string; createdMs: number }) | null> {
  const [u, k] = await Promise.all([db.doc(`users/${uid}`).get(), db.doc(`users/${uid}/private/kyc`).get()]);
  if (!u.exists) return null;
  const x = u.data()!;
  return { uid, countryCode: String(x.countryCode ?? "ZM"), msisdn: x.msisdn ?? null, idNumber: k.get("idNumber") ?? null, wallet: x.payoutWallet ?? null,
    role: String(x.role ?? "BUYER"), name: String(x.fullName ?? x.storeName ?? ""), createdMs: (x.createdAt as Timestamp | undefined)?.toMillis?.() ?? Date.now() };
}

/** Does the new customer share a phone (device) with anyone in the partner's team? A signal for review, never a block. */
async function sharesDevice(uid: string, memberUids: string[]) {
  const mine = ((await db.doc(`growthSignals/${uid}`).get()).get("deviceHashes") ?? []) as string[];
  if (!mine.length) return false;
  for (const m of memberUids.slice(0, 30)) {
    const theirs = ((await db.doc(`growthSignals/${m}`).get()).get("deviceHashes") ?? []) as string[];
    if (theirs.some((h) => mine.includes(h))) return true;
  }
  return false;
}

/**
 * Link a new account to a partner (called once, right after the account is created). A partner code typed or scanned at
 * sign-up beats a referral link opened earlier. Never blocks sign-up; every signal is logged with its outcome.
 */
export async function attachPartner(uid: string, inp: { code?: string | null; token?: string | null }, method: "signup" | "late_claim" = "signup"): Promise<{ orgId: string; name: string } | null> {
  const signals: (Signal & { token?: string })[] = [];
  if (inp.code && isPartnerCode(inp.code)) signals.push({ kind: "code", code: normalisePartnerCode(inp.code), atMs: Date.now() });
  let click: FirebaseFirestore.DocumentSnapshot | null = null;
  if (inp.token && /^p_[A-Za-z0-9_-]{10,40}$/.test(inp.token)) {
    click = await db.doc(`partnerClicks/${inp.token}`).get();
    if (click.exists && !click.get("usedBy")) signals.push({ kind: "link", code: String(click.get("code")), atMs: Number(click.get("atMs")), token: inp.token });
  }
  if (!signals.length) return null;
  const c = await customerOf(uid);
  if (!c) return null;
  const prog = await programme(c.countryCode);
  const log = (result: string, orgId: string | null = null) => Promise.all(signals.map((s) => logSignal(uid, { kind: method === "late_claim" ? "late_claim" : s.kind, code: s.code, result, orgId, token: s.token ?? null })));
  if (!prog.attributionEnabled) { await log("programme_off"); return null; }
  if ((await CUST().doc(uid).get()).exists) { await log("already_linked"); return null; }
  const looked: Record<string, Awaited<ReturnType<typeof lookupCode>>> = {};
  for (const s of signals) looked[s.code] ??= await lookupCode(s.code);
  const d = decideAttribution(signals, (code) => looked[code] ?? { code: null, partner: null }, c, Date.now(), prog.linkWindowDays);
  for (const i of d.ignored) await logSignal(uid, { kind: "ignored", code: i.code, result: i.reason });
  if (!d.linked) return null;
  const partner = looked[d.code]?.partner ?? Object.values(looked).find((l) => l.partner?.orgId === d.orgId)?.partner!;
  let status = d.status, reviewReason = d.reviewReason;
  if (status === "active" && await sharesDevice(uid, partner.memberUids)) { status = "review"; reviewReason = "shared_device_with_partner_team"; }
  const now = Date.now();
  const rec = { uid, orgId: d.orgId, code: d.code, staffUid: d.staffUid, method: method === "late_claim" ? "late_claim" : d.method, countryCode: c.countryCode,
    role: c.role, createdAtMs: now };
  try {
    await db.runTransaction(async (tx) => {
      const [o, cur] = await Promise.all([tx.get(ORIG().doc(uid)), tx.get(CUST().doc(uid))]);
      if (o.exists || cur.exists) throw new Error("already_linked");
      tx.create(ORIG().doc(uid), { ...rec, status, reviewReason, at: FieldValue.serverTimestamp() });
      tx.create(CUST().doc(uid), { ...rec, status, reviewReason, sinceMs: now, name: c.name, msisdn: c.msisdn, formerOrgIds: [], updatedAtMs: now });
      const used = signals.find((s) => s.kind === "link" && s.code === d.code && s.token);
      if (used?.token) tx.update(db.doc(`partnerClicks/${used.token}`), { usedBy: uid, usedAtMs: now });
    });
  } catch (e) { if ((e as Error).message === "already_linked") { await log("already_linked"); return null; } throw e; }
  await logSignal(uid, { kind: rec.method, code: d.code, result: status === "active" ? "linked" : `linked_for_review:${reviewReason}`, orgId: d.orgId });
  await notify(uid, "Your SeloNaChipa partner", `You're connected to ${partner.name}. They are your local SeloNaChipa partner for help and support.`, "FRANCHISE").catch(() => undefined);
  return { orgId: d.orgId, name: partner.name };
}

/* ------------------------------------------------------------------ customer side */

/** Before sign-up: show the partner's name for a code (only codes that would link now). No sign-in needed. */
export const auth_partnerPreview = onCall(async (req) => {
  const code = normalisePartnerCode(req.data?.code);
  if (!isPartnerCode(code)) return { valid: false };
  const { code: rec, partner } = await lookupCode(code);
  if (!rec || !partner) return { valid: false };
  if (!(await programme(partner.countryCode)).attributionEnabled) return { valid: false };
  const why = codeProblem(rec, partner, { uid: "", countryCode: partner.countryCode, msisdn: null, idNumber: null, wallet: null }, Date.now());
  return why ? { valid: false } : { valid: true, name: partner.name, countryCode: partner.countryCode, code: formatPartnerCode(code) };
});

async function supportOf(orgId: string) {
  const o = (await db.doc(`orgs/${orgId}`).get()).data();
  return o ? { name: String(o.tradingName || o.name), status: String(o.status), support: o.support ? { phone: o.support.phone ?? null, whatsapp: o.support.whatsapp ?? null,
    email: o.support.email ?? null, hours: o.support.hours ?? null, officeAddress: o.support.officeAddress ?? null } : null } : null;
}

/** The signed-in customer's partner: who supports them. */
export const me_partner = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Please log in again.");
  const c = (await CUST().doc(req.auth.uid).get()).data();
  const prog = await programme(String((await db.doc(`users/${req.auth.uid}`).get()).get("countryCode") ?? "ZM"));
  if (!c || !c.orgId || c.status === "unassigned") return { linked: false, canAddCode: prog.attributionEnabled, lateClaimHours: prog.lateClaimHours };
  const s = await supportOf(c.orgId);
  return { linked: true, partner: s && s.status === "active" ? { name: s.name, support: s.support } : s ? { name: s.name, support: null } : null, sinceMs: c.sinceMs, code: formatPartnerCode(c.code ?? "") };
});

/** A customer who signed up without a code adds one (inside the window, before their first transaction). */
export const me_partnerClaim = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Please log in again.");
  const uid = req.auth.uid;
  const code = normalisePartnerCode(req.data?.code);
  if (!isPartnerCode(code)) throw new HttpsError("invalid-argument", "That isn't a partner code. Partner codes look like PZM-7KQ3XD.");
  const c = await customerOf(uid);
  if (!c) throw new HttpsError("not-found", "Account not found.");
  const prog = await programme(c.countryCode);
  if (!prog.attributionEnabled) throw new HttpsError("failed-precondition", "Partner codes aren't in use in your country yet.");
  const hasTx = !(await db.collection("franchiseRevenueEvents").where("customerUids", "array-contains", uid).limit(1).get()).empty;
  const why = lateClaimProblem({ createdMs: c.createdMs, nowMs: Date.now(), hours: prog.lateClaimHours, alreadyLinked: (await CUST().doc(uid).get()).exists, hasTransaction: hasTx });
  if (why) throw new HttpsError("failed-precondition", why);
  const r = await attachPartner(uid, { code }, "late_claim");
  if (!r) throw new HttpsError("failed-precondition", "This code can't be used. Check it with your partner.");
  return { ok: true, partner: r.name };
});

/* ------------------------------------------------------------------ referral links (/p/CODE) */

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
function linkPage(title: string, display: string, play: string, note: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SeloNaChipa partner</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f7f9;color:#1b1f24;margin:0;padding:24px 16px}main{max-width:440px;margin:0 auto;background:#fff;border-radius:14px;padding:24px;box-shadow:0 1px 3px #0002}
h1{font-size:22px;margin:0 0 8px}.code{font:600 24px ui-monospace,monospace;letter-spacing:2px;background:#eef6f0;color:#0b6b3a;padding:12px;border-radius:10px;text-align:center;margin:16px 0}
a.btn{display:block;text-align:center;background:#0b6b3a;color:#fff;border-radius:10px;padding:14px;font-size:16px;text-decoration:none;margin-top:10px}small{color:#5a6270;display:block;margin-top:14px;line-height:1.5}</style></head>
<body><main><h1>${title}</h1>${display ? `<p>Enter this partner code when you sign up:</p><div class="code">${display}</div><a class="btn" href="${play}">Get the SeloNaChipa app</a>` : ""}<small>${note}</small></main></body></html>`;
}

/** Referral link landing page: records a click token, which reaches the app through the Play Store install referrer. */
export const partner_link = onRequest({ maxInstances: 20 }, async (req, res) => {
  const code = normalisePartnerCode(String(req.path.split("/").filter(Boolean).pop() ?? ""));
  res.set("Cache-Control", "no-store");
  const { code: rec, partner } = isPartnerCode(code) ? await lookupCode(code) : { code: null, partner: null };
  const ok = rec && partner && !codeProblem(rec, partner, { uid: "", countryCode: partner.countryCode, msisdn: null, idNumber: null, wallet: null }, Date.now())
    && (await programme(partner.countryCode)).attributionEnabled;
  if (!ok) { res.status(404).send(linkPage("This partner link isn't active.", "", "", "You can still join SeloNaChipa from the Play Store.")); return; }
  const token = `p_${randomBytes(12).toString("base64url")}`;
  await db.doc(`partnerClicks/${token}`).set({ code, orgId: rec!.orgId, staffUid: rec!.staffUid, atMs: Date.now(), ua: String(req.headers["user-agent"] ?? "").slice(0, 160),
    expiresAt: Timestamp.fromMillis(Date.now() + 30 * DAY) });
  await logSignal(null, { kind: "click", code, result: "click", orgId: rec!.orgId, token });
  const play = `${PLAY}&referrer=${encodeURIComponent(`gref=${token}&gcode=${code}`)}`;
  res.status(200).send(linkPage(`${esc(partner!.name)} invites you to SeloNaChipa`, formatPartnerCode(code), play,
    `${esc(partner!.name)} will be your local SeloNaChipa partner for help and support.`));
});

/* ------------------------------------------------------------------ referral commission context (used by commissions.ts) */

const LIVE = (s: string) => hasOperatingAccess(s as SubStatus);
/** Current links of these customers and the state of their partners, for referralLines(). */
export async function referralContext(uids: string[], atMs = Date.now()) {
  const links: Record<string, Link | null> = {};
  const partners: Record<string, ReferralPartner | null> = {};
  for (const uid of [...new Set(uids.filter(Boolean))]) {
    const c = (await CUST().doc(uid).get()).data();
    links[uid] = c && c.orgId ? { orgId: c.orgId, status: c.status, sinceMs: Number(c.sinceMs ?? 0) } : null;
    if (c?.orgId && !(c.orgId in partners)) {
      const o = (await db.doc(`orgs/${c.orgId}`).get()).data();
      const subs = o ? await db.collection("franchiseSubscriptions").where("partnerOrgId", "==", c.orgId).get() : null;
      partners[c.orgId] = o ? { orgId: c.orgId, active: o.status === "active" && !!subs?.docs.some((s) => LIVE(String(s.get("status")))), countryCode: String(o.countryCode ?? "ZM"),
        streams: Array.isArray(o.streams) ? o.streams : null } : null;
    }
  }
  void atMs;
  return { links, partners };
}

/* ------------------------------------------------------------------ transfers, review and exits */

async function moveCustomer(uid: string, to: { orgId: string | null; status: "active" | "unassigned"; territoryId?: string | null }, change: Record<string, unknown>, effectiveFromMs: number) {
  const ref = CUST().doc(uid);
  return db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    if (!cur) return false;
    const now = Date.now();
    const after = { orgId: to.orgId, status: to.status, sinceMs: effectiveFromMs, territoryId: to.territoryId ?? cur.territoryId ?? null, staffUid: to.orgId === cur.orgId ? cur.staffUid : null,
      formerOrgIds: cur.orgId && cur.orgId !== to.orgId ? FieldValue.arrayUnion(cur.orgId) : cur.formerOrgIds ?? [], updatedAtMs: now };
    tx.update(ref, after);
    tx.create(CHANGES().doc(), { uid, before: { orgId: cur.orgId ?? null, status: cur.status, sinceMs: cur.sinceMs }, after: { orgId: to.orgId, status: to.status, sinceMs: effectiveFromMs },
      effectiveFromMs, atMs: now, ...change });
    return true;
  });
}

/** The partner's not-yet-approved referral lines for a customer, reversed (fraudulent attribution only). */
async function reverseOpenLines(orgId: string, uid: string, reason: string) {
  const { reverseLine } = await import("./commissions");
  const lines = await db.collection("franchiseCommissions").where("orgId", "==", orgId).where("customerUid", "==", uid).get();
  let n = 0;
  for (const d of lines.docs) if (["pending", "held"].includes(String(d.get("status")))) n += await reverseLine(d.id, reason);
  return n;
}

/**
 * Super Admin: move customers to another partner (or to the platform). A correction fixes a wrong attribution; a portfolio
 * transfer moves customers on succession or a sale of the business. Earnings move only from the effective date; lines
 * already released for payout are never reopened. A correction for fraud reverses the old partner's unreleased lines.
 */
export const admin_partnerCustomers_transfer = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const type = req.data?.type === "portfolio" ? "portfolio" : req.data?.type === "correction" ? "correction" : null;
  if (!type) throw new HttpsError("invalid-argument", "Choose a correction or a portfolio transfer.");
  const reason = str(req.data?.reason, 1000), evidence = str(req.data?.evidence, 2000);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Give a reason (at least 10 characters).");
  if (type === "correction" && evidence.length < 5) throw new HttpsError("invalid-argument", "Describe the evidence for the correction.");
  const toOrgId = str(req.data?.toOrgId, 80) || null;
  if (toOrgId) {
    const t = await partnerState(toOrgId);
    if (!t || t.status !== "active") throw new HttpsError("failed-precondition", "Transfers go to an active partner (or to the platform).");
  }
  const effectiveFromMs = Math.max(Date.now(), Number(req.data?.effectiveFromMs) || Date.now());
  let uids = ((req.data?.uids ?? []) as unknown[]).map((u) => str(u, 128)).filter(Boolean).slice(0, 500);
  const fromOrgId = str(req.data?.fromOrgId, 80) || null;
  if (!uids.length && fromOrgId && type === "portfolio") uids = (await CUST().where("orgId", "==", fromOrgId).get()).docs.map((d) => d.id);
  if (!uids.length) throw new HttpsError("invalid-argument", "Choose the customers to move.");
  const fraud = type === "correction" && req.data?.fraud === true;
  let moved = 0, reversed = 0;
  for (const uid of uids) {
    const cur = (await CUST().doc(uid).get()).data();
    if (!cur || cur.orgId === toOrgId) continue;
    if (toOrgId && (await partnerState(toOrgId))!.countryCode !== cur.countryCode) continue;
    if (fraud && cur.orgId) reversed += await reverseOpenLines(cur.orgId, uid, `Attribution corrected: ${reason}`);
    if (await moveCustomer(uid, { orgId: toOrgId, status: toOrgId ? "active" : "unassigned" }, { kind: type, reason, evidence, fraud, by: a.email }, effectiveFromMs)) moved++;
  }
  await audit(a, `franchise.partner_customers_${type}`, toOrgId ? `orgs/${toOrgId}` : "partnerCustomers", { fromOrgId, count: uids.length }, { toOrgId, moved, reversed, effectiveFromMs, reason }, ip(req));
  if (toOrgId && moved) await notifyOrgOwner(toOrgId, "Customers moved to you", `${moved} customer${moved === 1 ? "" : "s"} now belong to your organisation.`);
  return { ok: true, moved, reversedNgwee: reversed };
});

/** Compliance: clear an attribution held for review (it starts earning from now) or unlink it. */
export const admin_partnerAttribution_review = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "compliance");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't do this.");
  const uid = str(req.data?.uid, 128), decision = req.data?.decision;
  const note = str(req.data?.note, 500);
  if (decision !== "clear" && decision !== "unlink") throw new HttpsError("invalid-argument", "Clear or unlink.");
  if (note.length < 5) throw new HttpsError("invalid-argument", "Add a note.");
  const cur = (await CUST().doc(uid).get()).data();
  if (!cur || cur.status !== "review") throw new HttpsError("failed-precondition", "Nothing is waiting for review for this customer.");
  await moveCustomer(uid, decision === "clear" ? { orgId: cur.orgId, status: "active" } : { orgId: null, status: "unassigned" }, { kind: `review_${decision}`, reason: note, by: a.email }, Date.now());
  await audit(a, "franchise.partner_attribution_review", `partnerCustomers/${uid}`, { status: "review", orgId: cur.orgId }, { decision, note }, ip(req));
  return { ok: true };
});

async function customerTerritory(uid: string): Promise<string | null> {
  const u = (await db.doc(`users/${uid}`).get()).data();
  const g = u?.geo ?? (u?.location ? { lat: u.location.latitude, lng: u.location.longitude } : null);
  if (!g || !Number.isFinite(Number(g.lat))) return null;
  const { geoData, resolveZoneAt } = await import("../geozones/store");
  const r = await resolveZoneAt(Number(g.lat), Number(g.lng)).catch(() => null);
  if (!r) return null;
  const chain = areaChain(await geoData() as any, { zoneId: r.zoneId, cityId: r.cityId });
  const ts = (await db.collection("territories").where("status", "==", "active").get()).docs.map((d) => ({ id: d.id, ...d.data() }) as any);
  return territoryFor(chain, ts)?.id ?? null;
}

/**
 * A partner leaves (exited). Its codes stop working. Customers go to its successor (succession case), else follow the
 * country's orphan policy: stay with the platform, or wait for the next partner activated in their territory.
 */
export async function partnerExited(orgId: string, by: string) {
  const codes = await CODES().where("orgId", "==", orgId).get();
  for (const c of codes.docs) if (c.get("status") !== "retired") await c.ref.update({ status: "retired", retiredAtMs: Date.now(), retiredReason: "Partner exited" });
  const cases = await db.collection("successionCases").where("outgoing.orgId", "==", orgId).get();
  const done = cases.docs.filter((c) => c.get("status") === "COMPLETED" && c.get("decision.successorOrgId")).sort((x, y) => Number(y.get("updatedAtMs") ?? 0) - Number(x.get("updatedAtMs") ?? 0));
  const successor = (done[0]?.get("decision.successorOrgId") as string | undefined) ?? null;
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  const prog = await programme(String(org?.countryCode ?? "ZM"));
  const custs = await CUST().where("orgId", "==", orgId).get();
  let toSuccessor = 0, unassigned = 0;
  for (const d of custs.docs) {
    if (successor && (await partnerState(successor))?.status === "active") {
      await moveCustomer(d.id, { orgId: successor, status: "active" }, { kind: "exit_successor", reason: "Partner exited; customers follow the successor", by }, Date.now());
      toSuccessor++;
    } else {
      const territoryId = prog.orphanPolicy === "territory_partner" ? await customerTerritory(d.id) : null;
      await moveCustomer(d.id, { orgId: null, status: "unassigned", territoryId }, { kind: "exit_unassigned", reason: `Partner exited; policy ${prog.orphanPolicy}`, by }, Date.now());
      unassigned++;
    }
  }
  return { successor, toSuccessor, unassigned };
}

/** Territory-partner policy: customers left without a partner in this partner's territories now belong to it. */
async function adoptOrphans(orgId: string, by: string) {
  const now = Date.now();
  const asg = await db.collection("territoryAssignments").where("orgId", "==", orgId).get();
  const ts = asg.docs.filter((d) => d.get("status") !== "cancelled" && d.get("fromMs") <= now && (d.get("toMs") == null || d.get("toMs") > now)).map((d) => String(d.get("territoryId")));
  let n = 0;
  for (const t of ts.slice(0, 30)) {
    const orphans = await CUST().where("status", "==", "unassigned").where("territoryId", "==", t).get();
    for (const d of orphans.docs) if (await moveCustomer(d.id, { orgId, status: "active", territoryId: t }, { kind: "orphan_adopted", reason: "Next partner in the customer's territory", by }, now)) n++;
  }
  return n;
}

async function notifyOrgOwner(orgId: string, title: string, body: string) {
  const o = (await db.doc(`orgs/${orgId}`).get()).data();
  if (o?.ownerUid) await notify(o.ownerUid, title, body, "FRANCHISE").catch(() => undefined);
}

/* ------------------------------------------------------------------ codes: rotation and field agents */

export const admin_partnerCode_rotate = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const orgId = str(req.data?.orgId, 80), reason = str(req.data?.reason, 500);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Give a reason (at least 10 characters).");
  const o = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!o?.referral?.code) throw new HttpsError("failed-precondition", "This partner has no code yet. Codes are issued at activation.");
  const prog = await programme(String(o.countryCode ?? "ZM"));
  const old = o.referral.code as string;
  const until = Date.now() + prog.rotationGraceDays * DAY;
  const code = await createCode(orgId, String(o.countryCode ?? "ZM"), null, null, a.email);
  await CODES().doc(old).update({ status: prog.rotationGraceDays > 0 ? "retiring" : "retired", validUntilMs: until, replacedBy: code, rotatedBy: a.email, rotatedReason: reason });
  // Field agents' sub-codes follow the old code's grace period; they ask for a new one in the portal.
  const subs = await CODES().where("orgId", "==", orgId).where("status", "==", "active").get();
  for (const s of subs.docs) if (s.id.startsWith(old) && s.id !== old) await s.ref.update({ status: "retiring", validUntilMs: until });
  await db.doc(`orgs/${orgId}`).update({ referral: { code, issuedAtMs: Date.now(), previous: old } });
  await audit(a, "franchise.partner_code_rotate", `orgs/${orgId}`, { code: old }, { code, oldValidUntilMs: until, reason }, ip(req));
  return { ok: true, ...kit(code), oldValidUntilMs: until };
});

/* ------------------------------------------------------------------ module changes (no new money) */

/**
 * Super Admin: suspend, reinstate or remove a module the partner holds. Effective now; lines already accrued stay payable.
 * Adding a module is a priced change: it goes through a variation (new quote, invoice and agreement), not this endpoint.
 */
export const admin_partnerModule_change = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const orgId = str(req.data?.orgId, 80), moduleId = str(req.data?.moduleId, 30), action = str(req.data?.action, 20), reason = str(req.data?.reason, 500);
  if (!isModuleId(moduleId) || !["suspend", "reinstate", "remove"].includes(action)) throw new HttpsError("invalid-argument", "Choose a module and suspend, reinstate or remove.");
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Give a reason (at least 10 characters).");
  const ref = db.doc(`orgs/${orgId}`);
  const o = (await ref.get()).data();
  if (!o || o.kind !== PARTNER_KIND) throw new HttpsError("not-found", "Partner not found.");
  if (!Array.isArray(o.modules)) throw new HttpsError("failed-precondition", "This partner was activated before business modules: it holds every stream. Issue a variation to move it onto modules.");
  const held = new Set<string>(o.modules), suspended = new Set<string>(o.suspendedModules ?? []);
  if (action === "reinstate") { if (!suspended.has(moduleId)) throw new HttpsError("failed-precondition", "That module isn't suspended."); suspended.delete(moduleId); held.add(moduleId); }
  else { if (!held.has(moduleId)) throw new HttpsError("failed-precondition", "The partner doesn't hold that module."); held.delete(moduleId); if (action === "suspend") suspended.add(moduleId); else suspended.delete(moduleId); }
  const modules = MODULES.map((m) => m.id).filter((m) => held.has(m));
  if (modules.length && moduleProblems(modules).length) throw new HttpsError("failed-precondition", moduleProblems(modules).join(" "));
  const all = new Set((o.streams ?? []) as Stream[]);
  for (const m of MODULES) if (!held.has(m.id)) for (const s of m.streams) all.delete(s);
  for (const m of MODULES) if (held.has(m.id)) for (const s of m.streams) all.add(s);
  const streams = [...all];
  await ref.update({ modules, streams, suspendedModules: [...suspended] });
  await db.collection("partnerModuleHistory").add({ orgId, modules, streams, fromMs: Date.now(), by: a.email, reason: `${action} ${moduleId}: ${reason}` });
  await audit(a, "franchise.partner_module_change", ref.path, { modules: o.modules, suspendedModules: o.suspendedModules ?? [] }, { modules, suspendedModules: [...suspended], action, moduleId, reason }, ip(req));
  return { ok: true, modules };
});

/* ------------------------------------------------------------------ GFCC: partner detail */

export const admin_partnerOnboarding = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, "operations", "finance", "compliance", "analyst", "country_director");
  const orgId = str(req.data?.orgId, 80);
  const o = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!o || o.kind !== PARTNER_KIND) throw new HttpsError("not-found", "Partner not found.");
  if (scope !== null && !scope.includes(`country:${o.countryCode ?? "ZM"}`)) throw new HttpsError("not-found", "Partner not found.");
  const [hist, codes, custs, review] = await Promise.all([db.collection("partnerModuleHistory").where("orgId", "==", orgId).get(), CODES().where("orgId", "==", orgId).get(),
    CUST().where("orgId", "==", orgId).count().get(), CUST().where("orgId", "==", orgId).where("status", "==", "review").limit(50).get()]);
  return { org: { id: orgId, name: o.name, tradingName: o.tradingName ?? null, status: o.status, countryCode: o.countryCode ?? "ZM", modules: o.modules ?? null, suspendedModules: o.suspendedModules ?? [],
    streams: o.streams ?? null, referral: o.referral?.code ? { ...kit(o.referral.code), previous: o.referral.previous ?? null } : null },
    moduleHistory: hist.docs.map((d) => d.data()).sort((x, y) => y.fromMs - x.fromMs),
    codes: codes.docs.map((d) => ({ code: d.id, display: formatPartnerCode(d.id), staffUid: d.get("staffUid"), status: d.get("status"), validUntilMs: d.get("validUntilMs") ?? null })),
    customers: custs.data().count,
    review: review.docs.map((d) => ({ uid: d.id, name: d.get("name"), phone: maskPhone(d.get("msisdn")), role: d.get("role"), reason: d.get("reviewReason"), createdAtMs: d.get("createdAtMs") })) };
});

/* ------------------------------------------------------------------ GFCC: register a partner (Partner Applications) */

const ENTITY = ["company", "sole_trader", "individual"];
/**
 * GFCC staff register a partner on its behalf: a Draft that is edited until it is submitted. Submitting runs every check
 * the self-service application runs (territories, quote from the fee rule in force, reservation) plus registration
 * checks: modules, uniqueness of the registration number and tax ID, and soft matches flagged for compliance.
 * The person who registers a partner can't approve or activate it (maker-checker).
 */
export const admin_partnerRegister = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "operations", "compliance", "country_director");
  const d = req.data ?? {};
  const cc = str(d.countryCode, 2).toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) throw new HttpsError("invalid-argument", "Choose the country of operation.");
  if (a.scope !== null && !a.scope.includes(`country:${cc}`)) throw new HttpsError("permission-denied", "You can only register partners in your own countries.");
  const msisdn = normaliseMsisdn(d.ownerMsisdn);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter the owner's SeloNaChipa number.");
  const owner = await db.collection("users").where("msisdn", "==", msisdn).limit(1).get();
  if (owner.empty) throw new HttpsError("not-found", "The owner must register in the SeloNaChipa app first (their number is verified there).");
  const ownerUid = owner.docs[0].id;
  if (ownerUid === a.uid) throw new HttpsError("permission-denied", "You can't register yourself as a partner.");
  const territoryIds = [...new Set(((d.territoryIds ?? []) as unknown[]).map((x) => str(x, 60)).filter(Boolean))].slice(0, 10);
  const primary = str(d.primaryTerritoryId, 60) || territoryIds[0] || "";
  const modules = [...new Set(((d.modules ?? []) as unknown[]).map(String))];
  const wallet = normaliseMsisdn(d.payoutWallet);
  const personal = { fullName: str(d.personal?.fullName, 100), nationalId: str(d.personal?.nationalId, 40), idType: str(d.personal?.idType, 20) || null, email: str(d.personal?.email, 120),
    address: str(d.personal?.address, 200), msisdn };
  const business = { legalName: str(d.business?.legalName, 120), tradingName: str(d.business?.tradingName, 80), entityType: str(d.business?.entityType, 20),
    registrationNumber: str(d.business?.registrationNumber, 40), tpin: str(d.business?.tpin, 20), address: str(d.business?.address, 200) };
  const fields = { countryCode: cc, territoryIds, primaryTerritoryId: primary, modules, payoutWallet: wallet, personal, business,
    operatingPlan: str(d.operatingPlan, 4000), staffing: { staffCount: Math.max(0, Math.round(Number(d.staffing?.staffCount) || 0)), supportCapacity: str(d.staffing?.supportCapacity, 1000), officeAddress: str(d.staffing?.officeAddress, 200) },
    parentOrgId: str(d.parentOrgId, 80) || null, billingStartMs: Number(d.billingStartMs) || null,
    additional: { contacts: str(d.additional?.contacts, 1000), existingBusinesses: str(d.additional?.existingBusinesses, 1000), notes: str(d.additional?.notes, 2000) },
    selection: { componentIds: modules, durationMonths: Number(d.durationMonths) || null, categoryId: str(d.categoryId, 30) || null } };
  const ref = d.applicationId ? APPS().doc(str(d.applicationId, 60)) : APPS().doc();
  const existing = d.applicationId ? (await ref.get()).data() : null;
  if (d.applicationId && (!existing || existing.status !== "DRAFT" || existing.channel !== "gfcc")) throw new HttpsError("failed-precondition", "Only a GFCC draft can be edited.");
  const now = Date.now();
  const base = { applicantUid: ownerUid, channel: "gfcc", registeredBy: { uid: a.uid, email: a.email }, ...fields, territoryNames: [] as string[], updatedAtMs: now };
  if (d.submit !== true) {
    await ref.set({ ...base, status: "DRAFT", ...(existing ? {} : { createdAtMs: now, createdAt: FieldValue.serverTimestamp(), checks: { identity: { result: "pending" }, business: { result: "pending" }, suitability: { result: "pending" } },
      infoRequests: [], history: [{ status: "DRAFT", atMs: now, by: a.email, note: "Registered from the GFCC" }], orgId: null, subscriptionId: null, agreementId: null, kyc: {} }) }, { merge: true });
    await audit(a, "franchise.partner_register_draft", ref.path, null, { ownerUid, countryCode: cc }, ip(req));
    return { ok: true, applicationId: ref.id, status: "DRAFT" };
  }
  // ---- submit: the same checks as a self-service application, plus registration checks
  const problems: string[] = [];
  if (!personal.fullName) problems.push("the owner's full name");
  if (!personal.nationalId) problems.push("the owner's NRC or passport number");
  if (!/^\S+@\S+\.\S+$/.test(personal.email)) problems.push("the owner's email address");
  if (!business.legalName) problems.push("the legal name");
  if (!ENTITY.includes(business.entityType)) problems.push("the entity type");
  if (business.entityType === "company" && !business.registrationNumber) problems.push("the business registration number");
  if (!business.tpin) problems.push("the tax ID (TPIN)");
  if (!wallet) problems.push("a mobile money payout number");
  if (fields.operatingPlan.length < 50) problems.push("an operating plan (at least 50 characters)");
  if (!territoryIds.length || !territoryIds.includes(primary)) problems.push("the territories, with the primary territory among them");
  if (problems.length) throw new HttpsError("invalid-argument", `Please add ${problems.join(", ")}.`);
  const mp = moduleProblems(modules);
  if (mp.length) throw new HttpsError("invalid-argument", mp.join(" "));
  const ts = await territoriesById(territoryIds);
  if (ts.length !== territoryIds.length || ts.some((t: any) => t.countryCode !== cc)) throw new HttpsError("failed-precondition", "Every territory must be in the country of operation.");
  if (fields.billingStartMs && fields.billingStartMs < now - DAY) throw new HttpsError("invalid-argument", "The billing start date can't be in the past.");
  if (fields.parentOrgId) { const p = await partnerState(fields.parentOrgId); if (!p || p.status !== "active" || p.countryCode !== cc) throw new HttpsError("failed-precondition", "The parent partner must be an active partner in the same country."); }
  // Hard uniqueness: registration number and tax ID, against partners and open applications.
  const open = (s: string) => !["REJECTED", "WITHDRAWN", "DECLINED", "DRAFT"].includes(s);
  for (const [field, val, label] of [["business.tpin", business.tpin, "tax ID"], ["business.registrationNumber", business.registrationNumber, "registration number"]] as const) {
    if (!val) continue;
    const dup = (await APPS().where(field, "==", val).get()).docs.filter((x) => x.id !== ref.id && open(String(x.get("status"))));
    const org = await db.collection("orgs").where("kind", "==", PARTNER_KIND).where(field === "business.tpin" ? "tpin" : "registrationNumber", "==", val).get();
    if (dup.length || org.docs.some((x) => x.get("status") !== "exited")) throw new HttpsError("already-exists", `This ${label} already belongs to another partner or application.`);
  }
  // Soft matches: flagged for compliance, never a block.
  const flags: string[] = [];
  const members = await db.collection("orgMembers").where("uid", "==", ownerUid).where("kind", "==", PARTNER_KIND).get();
  if (members.docs.some((m) => m.get("status") === "active")) flags.push("Owner is already in another partner's team.");
  if (wallet && !(await db.collection("orgs").where("kind", "==", PARTNER_KIND).where("payoutMsisdn", "==", wallet).limit(1).get()).empty) flags.push("Payout number is used by another partner.");
  if ((await db.doc(`admins/${ownerUid}`).get()).get("role")) flags.push("Owner is SeloNaChipa staff.");
  if ((await CUST().doc(ownerUid).get()).exists) flags.push("Owner is a customer linked to another partner.");
  const { issueQuote, readInput, feesFor } = await import("./quotes");
  const sel = readInput({ territoryIds, componentIds: modules, durationMonths: fields.selection.durationMonths, categoryId: fields.selection.categoryId });
  const { quote } = await issueQuote(ownerUid, sel);
  const missingModules = modules.filter((m) => !quote.componentIds.includes(m));
  if (missingModules.length) throw new HttpsError("failed-precondition", `The fee rule for ${cc} doesn't offer these modules yet: ${missingModules.join(", ")}. Set module fees under Fee rules first.`);
  const { reserveForApplication, franchiseSettings } = await import("./partners");
  const until = await reserveForApplication(ref.id, ownerUid, territoryIds, (await franchiseSettings()).reservationDays);
  await db.doc(`franchiseQuotes/${quote.ref}`).update({ status: "LOCKED", lockedAtMs: now, applicationId: ref.id });
  await ref.set({ ...base, status: "SUBMITTED", territoryNames: ts.map((t: any) => t.name), flags, reservation: { expiresMs: until }, quoteRef: quote.ref, fees: feesFor(quote as any),
    selection: { componentIds: quote.componentIds, durationMonths: quote.durationMonths, categoryId: quote.categoryId ?? null }, decisions: null, lineMoney: {}, refunds: [], quoteHistory: [],
    kyc: existing?.kyc ?? {}, checks: existing?.checks ?? { identity: { result: "pending" }, business: { result: "pending" }, suitability: { result: "pending" } },
    infoRequests: existing?.infoRequests ?? [], orgId: null, subscriptionId: null, agreementId: null, ...(existing ? {} : { createdAtMs: now, createdAt: FieldValue.serverTimestamp() }),
    history: FieldValue.arrayUnion({ status: "SUBMITTED", atMs: now, by: a.email, note: "Submitted from the GFCC. The owner uploads identity and business documents in the partner portal." }) }, { merge: true });
  await notify(ownerUid, "SeloNaChipa partner registration", "SeloNaChipa registered you as a partner. Open the partner portal to upload your ID and business documents.", "FRANCHISE").catch(() => undefined);
  await audit(a, "franchise.partner_register_submit", ref.path, null, { ownerUid, countryCode: cc, territoryIds, modules, flags, quoteRef: quote.ref }, ip(req));
  return { ok: true, applicationId: ref.id, status: "SUBMITTED", flags, reservedUntilMs: until, quoteTotal: quote.total, currency: quote.currency };
});

/* ------------------------------------------------------------------ GFCC: pick the owner from registered users */

const OWNER_ROLES = ["operations", "compliance", "country_director"] as const;
const ACTIVE_ACCOUNT = (u: Record<string, any>) => !["SUSPENDED", "BLOCKED", "CLOSED", "DELETED"].includes(String(u.accountStatus ?? "ACTIVE").toUpperCase());
const addressOf = (u: Record<string, any>) => String(u.location?.address || u.registeredAddress || [u.landmark, u.area, u.district, u.province].filter(Boolean).join(", ") || "");

/**
 * Registration form: find the owner among active SeloNaChipa accounts by number (digits, any format) or by name.
 * Returns the number, name and role only — identity details are fetched for one chosen account (admin_partnerOwner).
 */
export const admin_partnerOwnerSearch = onCall(async (req) => {
  const a = await requireScopedAdmin(req, ...OWNER_ROLES);
  const q = str(req.data?.q, 60);
  const cc = str(req.data?.countryCode, 2).toUpperCase();
  if (q.length < 3) return { users: [] };
  const digits = q.replace(/\D/g, "");
  const found = new Map<string, FirebaseFirestore.DocumentSnapshot>();
  const range = async (field: string, from: string) => {
    const s = await db.collection("users").orderBy(field).startAt(from).endAt(`${from}\uf8ff`).limit(20).get();
    s.docs.forEach((d) => found.set(d.id, d));
  };
  if (digits.length >= 3) {
    // Typed as 097…, 97…, 260 97… or +260 97…: try the full international prefix and the local one.
    const local = digits.replace(/^0+/, "");
    for (const pre of new Set([`+${digits}`, `+260${local}`])) await range("msisdn", pre);
  } else {
    const name = q.replace(/\s+/g, " ");
    for (const v of new Set([name, name.replace(/\b\w/g, (c) => c.toUpperCase()), name.toUpperCase()])) await range("fullName", v);
  }
  const users = [...found.values()].map((d) => ({ uid: d.id, ...(d.data() as Record<string, any>) }) as Record<string, any>)
    .filter((u) => ACTIVE_ACCOUNT(u) && u.msisdn && (!cc || String(u.countryCode ?? "ZM") === cc))
    .filter((u) => a.scope === null || a.scope.includes(`country:${String(u.countryCode ?? "ZM")}`))
    .slice(0, 20).map((u) => ({ uid: u.uid, msisdn: u.msisdn, fullName: String(u.fullName ?? u.storeName ?? ""), role: String(u.role ?? ""), countryCode: String(u.countryCode ?? "ZM") }));
  return { users };
});

/** The chosen owner's details to pre-fill the registration (name, email, NRC or passport, number, address). Audited. */
export const admin_partnerOwner = onCall(async (req) => {
  const a = await requireScopedAdmin(req, ...OWNER_ROLES);
  const uid = str(req.data?.uid, 128);
  const [u, k] = await Promise.all([db.doc(`users/${uid}`).get(), db.doc(`users/${uid}/private/kyc`).get()]);
  const x = u.data();
  if (!x || !ACTIVE_ACCOUNT(x)) throw new HttpsError("not-found", "No active SeloNaChipa account with that number.");
  const cc = String(x.countryCode ?? "ZM");
  if (a.scope !== null && !a.scope.includes(`country:${cc}`)) throw new HttpsError("permission-denied", "That account is outside your countries.");
  const kyc = k.data() ?? {};
  const corporate = !!kyc.corporate;
  await audit(a, "franchise.partner_owner_lookup", `users/${uid}`, null, { purpose: "partner registration" }, ip(req));
  return { owner: { uid, msisdn: x.msisdn ?? "", fullName: String(x.fullName ?? ""), email: String(x.email ?? ""), countryCode: cc,
    idType: corporate ? "" : String(kyc.idType ?? ""), idNumber: corporate ? "" : String(kyc.idNumber ?? ""), address: addressOf(x), role: String(x.role ?? ""),
    payoutWallet: x.payoutWallet ?? x.msisdn ?? "", tpin: kyc.tpin ?? null } };
});

/** The owner of a GFCC-registered application uploads their identity and business documents. */
export const partner_applicationDocuments = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in with your SeloNaChipa number and PIN.");
  const uid = req.auth.uid;
  const ref = APPS().doc(str(req.data?.applicationId, 60));
  const app = (await ref.get()).data();
  if (!app || app.applicantUid !== uid) throw new HttpsError("not-found", "Application not found.");
  if (!["SUBMITTED", "UNDER_REVIEW", "INFO_REQUESTED"].includes(app.status)) throw new HttpsError("failed-precondition", "Documents can't be changed now.");
  const kyc: Record<string, string> = { ...(app.kyc ?? {}) };
  for (const k of ["idDocument", "selfie", "businessCertificate"]) {
    const p = str(req.data?.kyc?.[k], 300);
    if (p && !p.startsWith(`kyc/${uid}/`)) throw new HttpsError("invalid-argument", "Documents must be uploaded from your own account.");
    if (p) kyc[k] = p;
  }
  await ref.update({ kyc, updatedAtMs: Date.now(), history: FieldValue.arrayUnion({ status: app.status, atMs: Date.now(), by: uid, note: "Documents uploaded" }) });
  return { ok: true, kyc: Object.keys(kyc) };
});

/* ------------------------------------------------------------------ partner portal: customers and referral kit */

async function portalMember(req: CallableRequest, perm: "view_territories" | "view_performance") {
  const { requirePartnerMember } = await import("./partners");
  return requirePartnerMember(req, req.data?.orgId, perm);
}

/**
 * My customers. Owner and manager see every customer the partner onboarded; a field agent only their own; support finds
 * one customer at a time by name or the last digits of the number; finance sees counts only. Names and masked phones
 * only, and nothing here can be exported.
 */
export const partner_customers = onCall(async (req) => {
  const m = await portalMember(req, "view_territories");
  const { SEGMENTS } = await import("./partnerManage");
  const base = CUST().where("orgId", "==", m.orgId);
  const total = (await base.count().get()).data().count;
  const byStatus = { active: (await base.where("status", "==", "active").count().get()).data().count, review: (await base.where("status", "==", "review").count().get()).data().count };
  const bySegment: Record<string, number> = {};
  for (const sg of SEGMENTS) bySegment[sg.id] = (await base.where("role", "==", sg.role).count().get()).data().count;
  const seg = SEGMENTS.find((x) => x.id === req.data?.segment);
  const q = seg ? base.where("role", "==", seg.role) : base;
  if (m.role === "finance") return { role: m.role, total, byStatus, bySegment, customers: [] };
  const search = str(req.data?.search, 60).toLowerCase();
  if (m.role === "support" && search.length < 3) return { role: m.role, total, byStatus, customers: [], note: "Search for one customer by name or the last 3 digits of their number." };
  let docs = (m.role === "field_agent" ? await q.where("staffUid", "==", m.uid).limit(500).get() : await q.limit(1000).get()).docs;
  if (search) docs = docs.filter((d) => String(d.get("name") ?? "").toLowerCase().includes(search) || String(d.get("msisdn") ?? "").endsWith(search.replace(/\D/g, "") || "~"));
  if (m.role === "support") docs = docs.slice(0, 5);
  const staff = new Map<string, string>();
  const rows: Record<string, any>[] = [];
  for (const d of docs.sort((x, y) => Number(y.get("createdAtMs")) - Number(x.get("createdAtMs"))).slice(0, 300)) {
    const s = d.get("staffUid") as string | null;
    if (s && !staff.has(s)) staff.set(s, String((await db.doc(`users/${s}`).get()).get("fullName") ?? ""));
    rows.push({ uid: d.id, name: d.get("name"), phone: maskPhone(d.get("msisdn")), role: d.get("role"), status: d.get("status"), method: d.get("method"), sinceMs: d.get("sinceMs"),
      createdAtMs: d.get("createdAtMs"), staffName: s ? staff.get(s) ?? "" : null });
  }
  // Live account and verification status; a customer who changed role since sign-up (a buyer who became a seller) is re-filed.
  if (rows.length) {
    const users = await db.getAll(...rows.map((r) => db.doc(`users/${r.uid}`)));
    users.forEach((u, i) => {
      const x = u.data(); if (!x) return;
      const r = rows[i] as Record<string, unknown>;
      r.kycStatus = x.kycStatus ?? null; r.accountStatus = x.accountStatus ?? "ACTIVE";
      if (x.role && x.role !== r.role) { r.role = x.role; void CUST().doc(String(r.uid)).update({ role: x.role, updatedAtMs: Date.now() }).catch(() => undefined); }
    });
  }
  return { role: m.role, total, byStatus, bySegment, customers: rows };
});

/** One customer's commission activity, limited to the modules the partner holds. */
export const partner_customerActivity = onCall(async (req) => {
  const m = await portalMember(req, "view_territories");
  if (m.role === "finance") throw new HttpsError("permission-denied", "Your role sees totals only.");
  const uid = str(req.data?.uid, 128);
  const c = (await CUST().doc(uid).get()).data();
  if (!c || c.orgId !== m.orgId || (m.role === "field_agent" && c.staffUid !== m.uid)) throw new HttpsError("not-found", "Customer not found.");
  const held = m.org.streams as Stream[] | null | undefined;
  const lines = await db.collection("franchiseCommissions").where("orgId", "==", m.orgId).where("customerUid", "==", uid).limit(200).get();
  const showMoney = m.role !== "field_agent";
  return { customer: { name: c.name, phone: maskPhone(c.msisdn), role: c.role, sinceMs: c.sinceMs },
    activity: lines.docs.filter((d) => !held || held.includes(d.get("stream"))).map((d) => ({ stream: d.get("stream"), payer: d.get("payer"), status: d.get("status"), createdAtMs: d.get("createdAtMs"),
      amountNgwee: showMoney ? d.get("amountNgwee") : null })).sort((x, y) => y.createdAtMs - x.createdAtMs) };
});

/** Referral kit: the partner's code, link and QR text; a field agent gets their own sub-code. Plus the sign-up funnel. */
export const partner_referralKit = onCall(async (req) => {
  const m = await portalMember(req, "view_territories");
  const base = m.org.referral?.code as string | undefined;
  if (!base) return { code: null, note: "Your referral code is issued when your partner account is activated." };
  let mine: string | null = null;
  if (m.role === "field_agent") {
    const have = (await CODES().where("orgId", "==", m.orgId).where("staffUid", "==", m.uid).get()).docs.find((d) => d.get("status") === "active" && d.id.startsWith(base));
    mine = have?.id ?? await createCode(m.orgId, String(m.org.countryCode ?? "ZM"), m.uid, base, `partner:${m.uid}`);
  }
  const since = Date.now() - 30 * DAY;
  const sig = await SIGNALS().where("orgId", "==", m.orgId).where("atMs", ">=", since).get();
  const count = (k: (d: FirebaseFirestore.QueryDocumentSnapshot) => boolean) => sig.docs.filter(k).length;
  const custQ = CUST().where("orgId", "==", m.orgId).where("createdAtMs", ">=", since);
  return { ...kit(base), mine: mine ? kit(mine) : null, modules: m.org.modules ?? null,
    funnel30d: { clicks: count((d) => d.get("kind") === "click"), signups: (await custQ.count().get()).data().count } };
});

export { lookupCode };
export const _test = { createCode, moveCustomer, adoptOrphans };
void logger;
