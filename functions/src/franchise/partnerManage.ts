/**
 * Partners manage the customers linked to them (people who joined with the partner's referral code, link or QR):
 * buyers, sellers, riders and drivers, restaurants and agents. Within the partner's approved business modules and while
 * it has operating access to a territory, the owner and managers can verify KYC (approve, reject, ask for documents) and
 * suspend or reactivate an account; support can ask for documents. Everything is gated by the country's programme switch
 * `partnerManageEnabled` (off by default), written to the audit log and visible to SeloNaChipa compliance, who can always
 * override. A partner never overrides a decision SeloNaChipa compliance made, and only reactivates accounts it suspended.
 *
 * Routed through partner_api (europe-west1).
 */
import { getAuth } from "firebase-admin/auth";
import { getStorage } from "firebase-admin/storage";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { db } from "../config";
import { audit, notify } from "../util";
import { maskPhone, type ModuleId } from "./modules";

/* ------------------------------------------------------------------ pure rules */

export type Segment = "buyer" | "seller" | "rider" | "restaurant" | "agent";
export const SEGMENTS: { id: Segment; role: string; label: string }[] = [
  { id: "buyer", role: "BUYER", label: "Buyers" }, { id: "seller", role: "SELLER", label: "Sellers" }, { id: "rider", role: "RIDER", label: "Riders & drivers" },
  { id: "restaurant", role: "RESTAURANT", label: "Restaurants" }, { id: "agent", role: "AGENT", label: "Agents" },
];
export const segmentOfRole = (role: unknown): Segment => SEGMENTS.find((s) => s.role === String(role ?? "").toUpperCase())?.id ?? "buyer";
/** The business module a partner needs to manage this kind of customer (null = comes with territory rights). */
export function moduleForRole(role: unknown): ModuleId | null {
  const s = segmentOfRole(role);
  return s === "rider" ? "logistics" : s === "restaurant" ? "restaurants" : null;
}
const MODULE_LABEL: Record<string, string> = { logistics: "Logistics", restaurants: "Restaurants", automotive: "Automotive", real_estate: "Real Estate", restaurant_ops: "Restaurant Operations" };

export type Action = "kyc_approve" | "kyc_reject" | "kyc_request_documents" | "suspend" | "reactivate";
export interface ManageInput {
  staffRole: string; programmeOn: boolean; operating: boolean; heldModules: string[] | null; self: boolean;
  customer: { role: string; kycStatus?: string | null; accountStatus?: string | null; kycDecidedBy?: string | null; kycDecidedByPartnerOrgId?: string | null; suspendedByPartnerOrgId?: string | null };
  orgId: string;
}
/** Which actions this staff member may take on this customer, and why not when none. Pure. */
export function manageDecision(i: ManageInput): { actions: Action[]; reason: string | null } {
  const none = (reason: string) => ({ actions: [] as Action[], reason });
  if (!["owner", "manager", "support"].includes(i.staffRole)) return none("Your role can view customers but not change them.");
  if (!i.programmeOn) return none("Customer management isn't switched on for your country yet. SeloNaChipa handles verification for now.");
  if (!i.operating) return none("Your territory subscription isn't active, so you can't change customer accounts.");
  if (i.self) return none("You can't change your own account.");
  const need = moduleForRole(i.customer.role);
  if (need && i.heldModules && !i.heldModules.includes(need)) return none(`${SEGMENTS.find((s) => s.id === segmentOfRole(i.customer.role))!.label} are managed under the ${MODULE_LABEL[need]} module, which your partnership doesn't include.`);
  const c = i.customer, k = String(c.kycStatus ?? "").toUpperCase(), acct = String(c.accountStatus ?? "ACTIVE").toUpperCase();
  const kycApplies = String(c.role).toUpperCase() !== "BUYER" && k !== "NOT_REQUIRED";
  const platformDecided = !!c.kycDecidedBy && !c.kycDecidedByPartnerOrgId && (k === "VERIFIED" || k === "REJECTED");
  const out: Action[] = [];
  if (kycApplies && !platformDecided) {
    if (k !== "VERIFIED") out.push("kyc_request_documents");
    if (i.staffRole !== "support") { if (k !== "VERIFIED") out.push("kyc_approve"); if (k !== "REJECTED") out.push("kyc_reject"); }
  }
  if (i.staffRole !== "support") {
    if (acct === "SUSPENDED") { if (c.suspendedByPartnerOrgId === i.orgId) out.push("reactivate"); }
    else out.push("suspend");
  }
  const reason = platformDecided ? "SeloNaChipa compliance decided this verification; contact the Partnership Team to change it."
    : acct === "SUSPENDED" && !out.includes("reactivate") ? "SeloNaChipa suspended this account; only SeloNaChipa can reactivate it." : out.length ? null : "Nothing to do for this customer.";
  return { actions: out, reason };
}

/** Partner and platform shares of the revenue behind a set of commission lines. Pure. */
export function shareSummary(lines: { kind?: string; revenueId?: string; qualifyingNgwee?: number; amountNgwee?: number }[]) {
  const seen = new Set<string>();
  let qualifying = 0, earned = 0, reversed = 0;
  for (const l of lines) {
    if (l.kind === "reversal") { reversed += -Number(l.amountNgwee ?? 0); continue; }
    earned += Number(l.amountNgwee ?? 0);
    const r = String(l.revenueId ?? "");
    if (r && !seen.has(r)) { seen.add(r); qualifying += Number(l.qualifyingNgwee ?? 0); }
  }
  return { transactions: seen.size, platformRevenueNgwee: qualifying, partnerShareNgwee: earned, platformShareNgwee: Math.max(0, qualifying - earned), reversedNgwee: reversed };
}

/* ------------------------------------------------------------------ server */

type Req = CallableRequest<any>;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const CUST = () => db.collection("partnerCustomers");
const maskId = (v: unknown) => { const s = String(v ?? ""); return s ? `${"•".repeat(Math.max(0, s.length - 3))}${s.slice(-3)}` : null; };

async function context(req: Req, uid: string) {
  const { requirePartnerMember } = await import("./partners");
  const { programme } = await import("./partnerOnboarding");
  const { partnerOperatingAccess } = await import("./admin");
  const m = await requirePartnerMember(req, req.data?.orgId, "view_territories");
  const c = (await CUST().doc(uid).get()).data();
  if (!c || c.orgId !== m.orgId || (m.role === "field_agent" && c.staffUid !== m.uid)) throw new HttpsError("not-found", "Customer not found.");
  const u = (await db.doc(`users/${uid}`).get()).data();
  if (!u) throw new HttpsError("not-found", "Customer not found.");
  let operating = false;
  for (const t of m.territoryIds) if ((await partnerOperatingAccess(m.orgId, t)).allowed) { operating = true; break; }
  const prog = await programme(String(m.org.countryCode ?? "ZM"));
  const decision = manageDecision({ staffRole: m.role, programmeOn: prog.partnerManageEnabled, operating, heldModules: Array.isArray(m.org.modules) ? m.org.modules : null,
    self: uid === m.uid, orgId: m.orgId, customer: { role: String(u.role ?? c.role ?? "BUYER"), kycStatus: u.kycStatus, accountStatus: u.accountStatus, kycDecidedBy: u.kycDecidedBy ?? null,
      kycDecidedByPartnerOrgId: u.kycDecidedByPartnerOrgId ?? null, suspendedByPartnerOrgId: u.suspendedByPartnerOrgId ?? null } });
  const me = (await db.doc(`users/${m.uid}`).get()).data();
  const actor = { uid: m.uid, email: `partner:${m.orgId}`, role: `partner_${m.role}` };
  const by = `${String(m.org.name ?? "Partner")} (${String(me?.fullName ?? "staff")})`;
  return { m, c, u, decision, actor, by };
}

function must(d: { actions: Action[]; reason: string | null }, a: Action) {
  if (!d.actions.includes(a)) throw new HttpsError("permission-denied", d.reason ?? "You can't do this for this customer.");
}

/** One customer: account, verification, documents (owner and manager only, links last 15 minutes) and what you can do. */
async function partner_manage_detail(req: Req) {
  const uid = str(req.data?.uid, 128);
  const { m, c, u, decision, actor } = await context(req, uid);
  const seeDocs = ["owner", "manager"].includes(m.role);
  let documents: { name: string; url: string | null }[] = [];
  let id: { type: string | null; number: string | null } | null = null;
  if (seeDocs) {
    const k = (await db.doc(`users/${uid}/private/kyc`).get()).data() ?? {};
    id = { type: k.idType ?? null, number: maskId(k.idNumber) };
    const bucket = getStorage().bucket();
    for (const [name, path] of Object.entries((k.documents ?? {}) as Record<string, string>).slice(0, 10)) {
      let url: string | null = null;
      try { [url] = await bucket.file(String(path)).getSignedUrl({ action: "read", expires: Date.now() + 15 * 60_000 }); } catch { url = null; }
      documents.push({ name, url });
    }
    await audit(actor, "partner.customer_kyc_view", `users/${uid}`, null, { orgId: m.orgId });
  }
  return { customer: { uid, name: String(u.fullName ?? u.storeName ?? c.name ?? ""), phone: maskPhone(u.msisdn ?? c.msisdn), role: String(u.role ?? c.role ?? "BUYER"),
      segment: segmentOfRole(u.role ?? c.role), kycStatus: u.kycStatus ?? null, kycReason: u.kycReason ?? null, kycDecidedBy: u.kycDecidedBy ?? null,
      accountStatus: u.accountStatus ?? "ACTIVE", suspendReason: u.suspendedByPartnerOrgId ? u.suspendReason ?? null : null, sinceMs: c.sinceMs ?? null },
    id, documents, actions: decision.actions, reason: decision.reason };
}

/** KYC: approve, reject (reason) or ask for documents (message). Mirrors the compliance actions in the back office. */
async function partner_manage_kyc(req: Req) {
  const uid = str(req.data?.uid, 128), action = str(req.data?.action, 30);
  const { m, u, decision, actor, by } = await context(req, uid);
  const reason = str(req.data?.reason, 300);
  const now = FieldValue.serverTimestamp();
  if (action === "approve") {
    must(decision, "kyc_approve");
    await db.doc(`users/${uid}`).update({ accountStatus: u.accountStatus === "SUSPENDED" ? "SUSPENDED" : "ACTIVE", kycStatus: "VERIFIED", kycReason: null, kycNote: reason || null,
      kycDecidedBy: `partner:${by}`, kycDecidedByPartnerOrgId: m.orgId, kycDecidedAt: now });
    await db.doc(`kycQueue/${uid}`).set({ uid, role: u.role, status: "APPROVED", reason: null, note: reason || null, decidedBy: `partner:${by}`, decidedByPartnerOrgId: m.orgId, decidedAt: now }, { merge: true });
    await notify(uid, "Account Update", "Your account has been approved. Welcome to SeloNaChipa!", "VERIFICATION_STATUS_UPDATE", "selo://profile");
  } else if (action === "reject") {
    must(decision, "kyc_reject");
    if (reason.length < 5) throw new HttpsError("invalid-argument", "Tell the customer why (at least 5 characters).");
    await db.doc(`users/${uid}`).update({ kycStatus: "REJECTED", kycReason: reason, kycDecidedBy: `partner:${by}`, kycDecidedByPartnerOrgId: m.orgId, kycDecidedAt: now });
    await db.doc(`kycQueue/${uid}`).set({ uid, role: u.role, status: "REJECTED", reason, decidedBy: `partner:${by}`, decidedByPartnerOrgId: m.orgId, decidedAt: now }, { merge: true });
    await notify(uid, "Account Update", `Your verification needs action: ${reason}`, "VERIFICATION_STATUS_UPDATE", "selo://profile");
  } else if (action === "request_documents") {
    must(decision, "kyc_request_documents");
    if (reason.length < 5) throw new HttpsError("invalid-argument", "Say which documents you need (at least 5 characters).");
    await db.doc(`users/${uid}`).update({ kycStatus: "DOCUMENTS_REQUESTED", kycReason: reason });
    await db.doc(`kycQueue/${uid}`).set({ uid, role: u.role, status: "AWAITING_DOCUMENTS", reason, requestedBy: `partner:${by}`, requestedByPartnerOrgId: m.orgId, requestedAt: now }, { merge: true });
    await notify(uid, "Documents needed", reason, "VERIFICATION_STATUS_UPDATE", "selo://kyc");
  } else throw new HttpsError("invalid-argument", "Choose approve, reject or request documents.");
  await audit(actor, `partner.kyc_${action}`, `users/${uid}`, { kycStatus: u.kycStatus ?? null }, { orgId: m.orgId, reason: reason || null });
  return { ok: true };
}

/** Suspend (reason) or reactivate an account. A partner only reactivates accounts it suspended itself. */
async function partner_manage_account(req: Req) {
  const uid = str(req.data?.uid, 128), suspend = req.data?.suspend !== false;
  const { m, u, decision, actor, by } = await context(req, uid);
  if (["DELETING", "DELETED"].includes(String(u.accountStatus))) throw new HttpsError("failed-precondition", "This account was deleted by its owner.");
  const reason = str(req.data?.reason, 300);
  if (suspend) {
    must(decision, "suspend");
    if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason (at least 5 characters).");
    await db.doc(`users/${uid}`).update({ accountStatus: "SUSPENDED", suspendedByPartnerOrgId: m.orgId, suspendedBy: `partner:${by}`, suspendReason: reason, suspendedAt: FieldValue.serverTimestamp() });
    await getAuth().revokeRefreshTokens(uid).catch(() => undefined);
    await db.doc(`riderPresence/${uid}`).set({ isOnline: false }, { merge: true });
    await (await import("../geozones/ingest")).markRiderOffline(uid, "suspended").catch(() => undefined);
    await notify(uid, "Account suspended", `Your account has been suspended: ${reason}`, "ACCOUNT_STATUS", "selo://profile");
  } else {
    must(decision, "reactivate");
    await db.doc(`users/${uid}`).update({ accountStatus: "ACTIVE", suspendedByPartnerOrgId: FieldValue.delete(), suspendedBy: FieldValue.delete(), suspendReason: FieldValue.delete() });
    await notify(uid, "Account reactivated", "Your account is active again.", "ACCOUNT_STATUS", "selo://profile");
  }
  await audit(actor, suspend ? "partner.customer_suspend" : "partner.customer_reactivate", `users/${uid}`, { accountStatus: u.accountStatus ?? "ACTIVE" }, { orgId: m.orgId, reason: reason || null });
  return { ok: true };
}

export const PARTNER_FNS: Record<string, (req: Req) => Promise<unknown>> = { partner_manage_detail, partner_manage_kyc, partner_manage_account };
