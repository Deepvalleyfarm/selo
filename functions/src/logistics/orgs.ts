/**
 * Logistics & Courier Enterprise — organisations (Phase 3/4): application, documents, approval, sites (branches and
 * collection points), departments, members and invitations. Same collections as restaurants (`orgs`, `orgMembers`,
 * `orgInvites`, `orgAudit`) with `kind` = corporate | courier.
 */
import { randomBytes } from "node:crypto";
import { getStorage } from "firebase-admin/storage";
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db, SMS_SECRETS } from "../config";
import { msisdnIn, serviceCityAt } from "../country/local";
import { audit, notify, requireAdmin, requireUser, str } from "../util";
import { cityOf } from "../parcel-rules";
import {
  canAssignLg, cleanLogisticsApplication, isLgRole, isScoped, lgCan, lgPermissions, ROLES_FOR, type LgMember, type LgPermission, type LgRole, type OrgKind,
} from "./model";

export const memberRef = (orgId: string, uid: string) => db.doc(`orgMembers/${orgId}_${uid}`);
export const orgRef = (orgId: string) => db.doc(`orgs/${orgId}`);
const newOrgId = () => `org_${randomBytes(8).toString("hex")}`;

export async function lgAudit(orgId: string, actorUid: string, action: string, before: unknown, after: unknown, tx?: Transaction) {
  const ref = db.collection("orgAudit").doc();
  const data = { orgId, actorUid, action, before: before ?? null, after: after ?? null, at: FieldValue.serverTimestamp() };
  if (tx) tx.set(ref, data); else await ref.set(data);
}

/**
 * The caller's membership of a corporate or courier organisation (never a restaurant), optionally with a permission.
 * `activeOnly` (default) also requires the organisation to be approved and not suspended.
 */
export async function requireLogistics(req: CallableRequest, orgId: unknown, perm?: LgPermission, activeOnly = true) {
  const { uid } = requireUser(req);
  const id = typeof orgId === "string" && /^org_[0-9a-f]{16}$/.test(orgId) ? orgId : "";
  const [ms, os] = id ? await Promise.all([memberRef(id, uid).get(), orgRef(id).get()]) : [null, null];
  const m = ms?.data() as LgMember | undefined, org = os?.data();
  if (!m || !org || m.status !== "active" || !["corporate", "courier"].includes(m.kind) || org.kind !== m.kind) throw new HttpsError("permission-denied", "You don't have access to this organisation.");
  if (activeOnly && org.status !== "active") throw new HttpsError("failed-precondition", org.status === "suspended" ? "This account is suspended. Contact SeloNaChipa." : "This account is waiting for SeloNaChipa's approval.");
  if (perm && !lgCan(m, perm)) throw new HttpsError("permission-denied", "Your role can't do this.");
  return { uid, orgId: id, m, org };
}

/** Apply for a corporate logistics account or a courier company account. The applicant becomes the account owner. */
export const logistics_apply = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const { uid } = requireUser(req);
  const { app, problem } = cleanLogisticsApplication(req.data?.kind, req.data?.details);
  if (!app) throw new HttpsError("invalid-argument", problem!);
  const mine = await db.collection("orgMembers").where("uid", "==", uid).where("kind", "==", app.kind).get();
  for (const d of mine.docs) {
    const o = (await orgRef(d.get("orgId")).get()).data();
    if (o?.status === "pending_review") throw new HttpsError("already-exists", "You already have an application waiting for review.");
  }
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const orgId = newOrgId();
  await db.runTransaction(async (tx) => {
    tx.create(orgRef(orgId), { ...app, countryCode: String(user.countryCode ?? "ZM"), currency: String(user.currency ?? "ZMW"), status: "pending_review", ownerUid: uid, documents: {}, payoutWallet: user.payoutWallet ?? user.msisdn ?? null,
      submittedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp() });
    tx.create(memberRef(orgId, uid), { orgId, uid, kind: app.kind, role: "account_owner", status: "active", siteIds: [], departmentIds: [], grants: [], revokes: [],
      name: user.fullName ?? "", msisdn: user.msisdn ?? null, createdAt: FieldValue.serverTimestamp() });
    await lgAudit(orgId, uid, "account.applied", null, { kind: app.kind, name: app.name }, tx);
  });
  return { orgId, status: "pending_review" };
});

/** Verification documents (PDF, JPEG or PNG, up to 4 MB), stored privately; only the applicant and compliance see them. */
export const logistics_uploadDocument = onCall({ timeoutSeconds: 60 }, async (req) => {
  const { uid, orgId } = await requireLogistics(req, req.data?.orgId, "settings.manage", false);
  const name = String(req.data?.name ?? "").replace(/[^a-z0-9_]/gi, "").slice(0, 40);
  const type = String(req.data?.contentType ?? "");
  if (!name || !["application/pdf", "image/jpeg", "image/png"].includes(type)) throw new HttpsError("invalid-argument", "Upload a PDF, JPEG or PNG.");
  const buf = Buffer.from(String(req.data?.base64 ?? ""), "base64");
  if (!buf.length || buf.length > 4 * 1024 * 1024) throw new HttpsError("invalid-argument", "The file must be smaller than 4 MB.");
  const path = `orgDocs/${orgId}/${name}-${Date.now()}.${type === "application/pdf" ? "pdf" : type === "image/png" ? "png" : "jpg"}`;
  await getStorage().bucket(process.env.ARCHIVE_BUCKET || undefined).file(path).save(buf, { contentType: type, resumable: false });
  await orgRef(orgId).update({ [`documents.${name}`]: { path, uploadedAt: Timestamp.now(), by: uid } });
  await lgAudit(orgId, uid, "account.document_uploaded", null, { name });
  return { ok: true };
});

/** My corporate and courier organisations (any status) and pending invitations. */
export const logistics_mine = onCall(async (req) => {
  const { uid } = requireUser(req);
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const ms = await db.collection("orgMembers").where("uid", "==", uid).where("status", "==", "active").limit(50).get();
  const orgs = [];
  for (const d of ms.docs) {
    const m = d.data() as LgMember;
    if (!["corporate", "courier"].includes(m.kind)) continue;
    const o = (await orgRef(m.orgId).get()).data();
    if (!o) continue;
    orgs.push({ orgId: m.orgId, kind: m.kind, name: o.tradingName ?? o.name, status: o.status, reviewNote: o.status === "rejected" ? o.reviewNote ?? null : null,
      role: m.role, permissions: [...lgPermissions(m)], branding: o.branding ?? null, slug: o.slug ?? null });
  }
  const inv = user.msisdn ? await db.collection("orgInvites").where("msisdn", "==", user.msisdn).where("status", "==", "pending").limit(20).get() : null;
  const invites = (inv?.docs ?? []).filter((i) => ["corporate", "courier"].includes(i.get("kind")) && i.get("expiresAt").toMillis() > Date.now())
    .map((i) => ({ inviteId: i.id, orgName: i.get("orgName"), kind: i.get("kind"), role: i.get("role") }));
  // Courier customers with portal access (Phase 4)
  const cust = user.msisdn ? await db.collectionGroup("customers").where("phone", "==", user.msisdn).where("portalAccess", "==", true).limit(20).get() : null;
  const customerOf = [];
  for (const c of cust?.docs ?? []) {
    const o = (await c.ref.parent.parent!.get()).data();
    if (o?.kind === "courier" && o.status === "active") customerOf.push({ orgId: c.ref.parent.parent!.id, customerId: c.id, name: o.tradingName ?? o.name, branding: o.branding ?? null });
  }
  return { orgs, invites, customerOf, me: { name: user.fullName ?? "", msisdn: user.msisdn ?? null } };
});

/** One organisation as the caller may see it. */
export const logistics_get = onCall(async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const [sites, depts] = await Promise.all([db.collection(`orgs/${orgId}/branches`).orderBy("name").get(), db.collection(`orgs/${orgId}/departments`).orderBy("name").get()]);
  const scoped = isScoped(m.role);
  const show = <T extends { id: string }>(xs: T[], mine: string[] | undefined) => (scoped ? xs.filter((x) => (mine ?? []).includes(x.id)) : xs);
  return {
    org: { orgId, kind: org.kind, name: org.name, tradingName: org.tradingName, status: org.status, orgType: org.orgType, address: org.address, towns: org.towns ?? [],
      contact: org.contact, billingContact: org.billingContact, preferredPayment: org.preferredPayment, documents: Object.keys(org.documents ?? {}),
      courier: org.courier ?? null, branding: org.branding ?? null, settings: org.settings ?? {}, reviewNote: org.reviewNote ?? null, payoutWallet: lgCan(m, "settings.manage") ? org.payoutWallet ?? null : undefined },
    sites: show(sites.docs.map((d) => ({ id: d.id, ...d.data() } as any)), m.siteIds), departments: show(depts.docs.map((d) => ({ id: d.id, ...d.data() } as any)), m.departmentIds),
    me: { uid, role: m.role, permissions: [...lgPermissions(m)], siteIds: m.siteIds ?? [], departmentIds: m.departmentIds ?? [], limitNgwee: m.limitNgwee ?? 0, requiresApproval: !!m.requiresApproval },
    roles: ROLES_FOR[org.kind as OrgKind],
  };
});

/** Sites: branches, offices and collection points with a map position (used as collection addresses). */
export const logistics_siteUpsert = onCall(async (req) => {
  const { uid, orgId, org } = await requireLogistics(req, req.data?.orgId, "sites.manage");
  const d = req.data?.site ?? {};
  const name = str(d.name, "site name", 80);
  const lat = Number(d.lat), lng = Number(d.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new HttpsError("invalid-argument", "Pin the site on the map.");
  const cc = String(org.countryCode ?? "ZM");
  const city = cc === "ZM" ? cityOf({ lat, lng }) : (await serviceCityAt({ lat, lng }, cc))?.city ?? null;
  const id = typeof d.id === "string" && /^site_[a-z0-9]{10}$/.test(d.id) ? d.id : `site_${randomBytes(5).toString("hex")}`;
  const ref = db.doc(`orgs/${orgId}/branches/${id}`), before = (await ref.get()).data() ?? null;
  const site = { name, address: String(d.address ?? "").slice(0, 200), lat, lng, town: city?.name ?? String(d.town ?? "").slice(0, 40), cityId: city?.id ?? null,
    collectionPoint: d.collectionPoint !== false, contactName: String(d.contactName ?? "").slice(0, 60), contactPhone: (await msisdnIn(d.contactPhone, cc)) ?? null,
    hours: String(d.hours ?? "").slice(0, 80), status: d.status === "closed" ? "closed" : "active", updatedAt: FieldValue.serverTimestamp() };
  await ref.set(site, { merge: true });
  await lgAudit(orgId, uid, before ? "site.updated" : "site.created", before, { id, ...site, updatedAt: null });
  return { id };
});

export const logistics_departmentUpsert = onCall(async (req) => {
  const { uid, orgId } = await requireLogistics(req, req.data?.orgId, "sites.manage");
  const d = req.data?.department ?? {};
  const name = str(d.name, "department name", 80);
  const id = typeof d.id === "string" && /^dept_[a-z0-9]{10}$/.test(d.id) ? d.id : `dept_${randomBytes(5).toString("hex")}`;
  const siteId = typeof d.siteId === "string" && d.siteId ? d.siteId : null;
  if (siteId && !(await db.doc(`orgs/${orgId}/branches/${siteId}`).get()).exists) throw new HttpsError("invalid-argument", "Unknown site.");
  await db.doc(`orgs/${orgId}/departments/${id}`).set({ name, siteId, costCentre: String(d.costCentre ?? "").slice(0, 40), status: d.status === "closed" ? "closed" : "active",
    updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await lgAudit(orgId, uid, "department.saved", null, { id, name, siteId });
  return { id };
});

/** Invite someone by phone number to a role, with site/department scope and an approval limit. */
export const logistics_invite = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, "members.manage");
  const msisdn = await msisdnIn(req.data?.msisdn, String(org.countryCode ?? "ZM"));
  if (!msisdn) throw new HttpsError("invalid-argument", (org.countryCode ?? "ZM") === "ZM" ? "Enter a valid Zambian mobile number." : "Enter a valid mobile number from the organisation's country.");
  const role = req.data?.role as LgRole;
  if (!isLgRole(role)) throw new HttpsError("invalid-argument", "Choose a role.");
  const siteIds = (Array.isArray(req.data?.siteIds) ? req.data.siteIds : []).map(String).slice(0, 50);
  const departmentIds = (Array.isArray(req.data?.departmentIds) ? req.data.departmentIds : []).map(String).slice(0, 50);
  if (isScoped(role) && !siteIds.length && !departmentIds.length) throw new HttpsError("invalid-argument", "Choose at least one site or department for this role.");
  if (!canAssignLg(m, role, org.kind, { siteIds, departmentIds })) throw new HttpsError("permission-denied", "You can't give that role.");
  const inviteId = `inv_${randomBytes(8).toString("hex")}`;
  await db.doc(`orgInvites/${inviteId}`).set({ orgId, orgName: org.tradingName ?? org.name, kind: org.kind, msisdn, role, siteIds, departmentIds,
    limitNgwee: Math.max(0, Math.round(Number(req.data?.limitNgwee) || 0)), requiresApproval: req.data?.requiresApproval === true,
    status: "pending", invitedBy: uid, createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 7 * 86_400_000) });
  await lgAudit(orgId, uid, "member.invited", null, { msisdn: `${msisdn.slice(0, 6)}***${msisdn.slice(-3)}`, role, siteIds, departmentIds });
  const idx = (await db.doc(`msisdnIndex/${msisdn}`).get()).data();
  if (idx?.uid) await notify(idx.uid, `Invitation from ${org.tradingName ?? org.name}`, `You're invited as ${role.replace(/_/g, " ")}. Sign in at the SeloNaChipa business portal to accept.`, "ORG_INVITE").catch(() => undefined);
  return { inviteId };
});

export const logistics_acceptInvite = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.inviteId, "invitation", 40);
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  return db.runTransaction(async (tx) => {
    const ref = db.doc(`orgInvites/${id}`), inv = (await tx.get(ref)).data();
    if (!inv || inv.status !== "pending" || inv.msisdn !== user.msisdn || !["corporate", "courier"].includes(inv.kind)) throw new HttpsError("not-found", "This invitation isn't for this account.");
    if (inv.expiresAt.toMillis() < Date.now()) throw new HttpsError("deadline-exceeded", "This invitation has expired. Ask for a new one.");
    const cur = (await tx.get(memberRef(inv.orgId, uid))).data();
    if (cur?.role === "account_owner") throw new HttpsError("failed-precondition", "You already own this account.");
    tx.set(memberRef(inv.orgId, uid), { orgId: inv.orgId, uid, kind: inv.kind, role: inv.role, status: "active", siteIds: inv.siteIds ?? [], departmentIds: inv.departmentIds ?? [],
      limitNgwee: inv.limitNgwee ?? 0, requiresApproval: !!inv.requiresApproval, grants: [], revokes: [], name: user.fullName ?? "", msisdn: user.msisdn, invitedBy: inv.invitedBy,
      createdAt: FieldValue.serverTimestamp() });
    tx.update(ref, { status: "accepted", acceptedBy: uid, acceptedAt: FieldValue.serverTimestamp() });
    await lgAudit(inv.orgId, uid, "member.joined", null, { role: inv.role }, tx);
    return { orgId: inv.orgId, kind: inv.kind, role: inv.role };
  });
});

export const logistics_members = onCall(async (req) => {
  const { orgId } = await requireLogistics(req, req.data?.orgId, "members.manage", false);
  const [ms, inv] = await Promise.all([db.collection("orgMembers").where("orgId", "==", orgId).limit(1000).get(),
    db.collection("orgInvites").where("orgId", "==", orgId).where("status", "==", "pending").get()]);
  return { members: ms.docs.map((d) => d.data()).filter((x) => !x.system).map((x) => ({ uid: x.uid, name: x.name ?? "", msisdn: x.msisdn ?? null, role: x.role, status: x.status,
      siteIds: x.siteIds ?? [], departmentIds: x.departmentIds ?? [], limitNgwee: x.limitNgwee ?? 0, requiresApproval: !!x.requiresApproval })),
    invites: inv.docs.map((d) => ({ inviteId: d.id, msisdn: d.get("msisdn"), role: d.get("role"), expiresAt: d.get("expiresAt").toMillis() })) };
});

/** Change role, scope, approval limit; suspend, reactivate or revoke access. The last owner can't be removed. */
export const logistics_memberUpdate = onCall(async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, "members.manage", false);
  const target = str(req.data?.uid, "member", 128);
  return db.runTransaction(async (tx) => {
    const ref = memberRef(orgId, target), cur = (await tx.get(ref)).data() as LgMember | undefined;
    if (!cur || cur.kind !== org.kind) throw new HttpsError("not-found", "Member not found.");
    const role = (req.data?.role ?? cur.role) as LgRole;
    const scope = { siteIds: req.data?.siteIds ?? cur.siteIds ?? [], departmentIds: req.data?.departmentIds ?? cur.departmentIds ?? [] };
    if (!canAssignLg(m, role, org.kind, scope) || (cur.role === "account_owner" && m.role !== "account_owner")) throw new HttpsError("permission-denied", "You can't change this member.");
    const status = req.data?.action === "suspend" || req.data?.action === "revoke" ? "suspended" : req.data?.action === "reactivate" ? "active" : cur.status;
    if (cur.role === "account_owner" && (status !== "active" || role !== "account_owner")) {
      const owners = await tx.get(db.collection("orgMembers").where("orgId", "==", orgId).where("role", "==", "account_owner").where("status", "==", "active"));
      if (owners.size <= 1) throw new HttpsError("failed-precondition", "Add another owner before removing the last one.");
    }
    const next = { role, status, siteIds: scope.siteIds, departmentIds: scope.departmentIds,
      limitNgwee: req.data?.limitNgwee != null ? Math.max(0, Math.round(Number(req.data.limitNgwee) || 0)) : cur.limitNgwee ?? 0,
      requiresApproval: req.data?.requiresApproval != null ? req.data.requiresApproval === true : !!cur.requiresApproval };
    tx.update(ref, { ...next, ...(req.data?.action === "revoke" ? { revokedAt: FieldValue.serverTimestamp() } : {}) });
    await lgAudit(orgId, uid, `member.${req.data?.action ?? "updated"}`, { role: cur.role, status: cur.status, limitNgwee: cur.limitNgwee ?? 0 }, { uid: target, ...next }, tx);
    return { ok: true };
  });
});

/** Organisation settings: contacts, payout wallet (courier), branding for the customer portal, booking defaults. */
export const logistics_settings = onCall(async (req) => {
  const { uid, orgId, org } = await requireLogistics(req, req.data?.orgId, "settings.manage", false);
  const d = req.data?.settings ?? {};
  const upd: Record<string, unknown> = {};
  const cc = String(org.countryCode ?? "ZM");
  if (d.payoutWallet !== undefined) { const w = await msisdnIn(d.payoutWallet, cc); if (!w) throw new HttpsError("invalid-argument", "Enter a valid mobile money number."); upd.payoutWallet = w; }
  if (d.branding) upd.branding = { displayName: String(d.branding.displayName ?? org.tradingName ?? "").slice(0, 60), colour: /^#[0-9a-f]{6}$/i.test(d.branding.colour ?? "") ? d.branding.colour : "#CC0023",
    supportPhone: (await msisdnIn(d.branding.supportPhone, cc)) ?? null, welcome: String(d.branding.welcome ?? "").slice(0, 300) };
  if (d.billingContact) upd.billingContact = { name: String(d.billingContact.name ?? "").slice(0, 80), email: String(d.billingContact.email ?? "").slice(0, 120) || null, phone: (await msisdnIn(d.billingContact.phone, cc)) ?? null };
  if (d.requireReference !== undefined) upd["settings.requireReference"] = d.requireReference === true;
  if (!Object.keys(upd).length) throw new HttpsError("invalid-argument", "Nothing to change.");
  await orgRef(orgId).update(upd);
  await lgAudit(orgId, uid, "settings.updated", null, Object.keys(upd));
  return { ok: true };
});

/* ---------------------------------------------------------------- Super Admin */

/** Corporate and courier accounts for the Logistics Control Centre. */
export const admin_logisticsAccounts = onCall(async (req) => {
  requireAdmin(req, "operations", "compliance", "finance", "analyst");
  const snap = await db.collection("orgs").where("kind", "in", ["corporate", "courier"]).limit(500).get();
  return { accounts: snap.docs.map((d) => { const o = d.data(); return { orgId: d.id, kind: o.kind, name: o.name, tradingName: o.tradingName, status: o.status, orgType: o.orgType,
    registrationNumber: o.registrationNumber, tpin: o.tpin, address: o.address, towns: o.towns ?? [], contact: o.contact, preferredPayment: o.preferredPayment, courier: o.courier ?? null,
    classification: o.classification ?? null, documents: Object.entries(o.documents ?? {}).map(([k, v]: [string, any]) => ({ name: k, path: v.path })), reviewNote: o.reviewNote ?? null,
    submittedAt: o.submittedAt?.toMillis?.() ?? null }; }) };
});

/** Approve or reject an application, suspend or reactivate (audited; the applicant is told). */
export const admin_reviewLogistics = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const a = requireAdmin(req, "operations", "compliance");
  const orgId = str(req.data?.orgId, "account", 40);
  const decision = String(req.data?.decision ?? "");
  const note = String(req.data?.note ?? "").trim().slice(0, 300);
  const o = (await orgRef(orgId).get()).data();
  if (!o || !["corporate", "courier"].includes(o.kind)) throw new HttpsError("not-found", "Account not found.");
  const next = ({ approve: "active", reject: "rejected", suspend: "suspended", reactivate: "active" } as Record<string, string>)[decision];
  if (!next) throw new HttpsError("invalid-argument", "Unknown decision.");
  if ((decision === "reject" || decision === "suspend") && note.length < 5) throw new HttpsError("invalid-argument", "Give a reason (the account sees it).");
  if (decision === "approve" && o.status !== "pending_review" && o.status !== "rejected") throw new HttpsError("failed-precondition", "Only pending applications can be approved.");
  await orgRef(orgId).update({ status: next, reviewNote: note || null, reviewedBy: a.email, reviewedAt: FieldValue.serverTimestamp(),
    ...(req.data?.classification ? { classification: String(req.data.classification).slice(0, 40) } : {}) });
  await audit(a, `logistics.${decision}`, `orgs/${orgId}`, { status: o.status }, { status: next, note });
  await lgAudit(orgId, a.uid, `account.${decision}`, { status: o.status }, { status: next, note });
  await notify(o.ownerUid, decision === "approve" ? "Account approved" : decision === "reject" ? "Application not approved" : decision === "suspend" ? "Account suspended" : "Account reactivated",
    decision === "approve" ? `${o.tradingName ?? o.name} is ready. Sign in to the SeloNaChipa business portal.` : note || "Contact SeloNaChipa for details.", "ORG_REVIEW").catch(() => undefined);
  return { status: next };
});

/** Signed link (10 minutes) to a verification document for compliance review (audited). */
export const admin_logisticsDocument = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "compliance");
  const orgId = str(req.data?.orgId, "account", 40), name = str(req.data?.name, "document", 40);
  const d = (await orgRef(orgId).get()).get(`documents.${name}`);
  if (!d?.path) throw new HttpsError("not-found", "Document not found.");
  const [url] = await getStorage().bucket().file(d.path).getSignedUrl({ action: "read", expires: Date.now() + 10 * 60_000 });
  await audit(a, "logistics.document_viewed", `orgs/${orgId}`, null, { name });
  return { url };
});

/** The organisation's currency (its country's; Zambia → ZMW). */
export const orgCurrency = (org: any): string => String(org?.currency || "ZMW");
