/**
 * Restaurant enterprise (Phase 2): organisations, brands, branches, staff memberships, per-restaurant contracts and
 * headquarters subdomains. Restaurants register through the EXISTING seller account (role SELLER); nothing here
 * replaces seller, listing, order or ledger data — organisations sit beside `sellerUid`.
 *
 *   orgs/{orgId}                          the tenant (status draft → pending_review → active ⇄ suspended)
 *   orgs/{orgId}/brands|branches|contracts
 *   orgMembers/{orgId}_{uid}              staff membership: role, branches, grants/revokes
 *   orgInvites/{id}                       pending invitation by phone number
 *   domains/{slug}                        subdomain registry: active | suspended | redirect
 *   orgAudit/{id}                         every sensitive change, per organisation
 *
 * Every call resolves the organisation from the caller's membership (or an admin claim) on the server.
 */
import { randomBytes } from "node:crypto";
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { defineString } from "firebase-functions/params";
import { HttpsError, onRequest, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { msisdnIn, extraOn } from "../country/local";
import { audit, notify, requireAdmin, requireUser, str } from "../util";
import {
  BRANCH_ROLES, canAssign, canMove, can, cleanApplication, cleanContract, contractOn, hostSlug, isOrgRole, isStaffRole,
  permissions, slugProblem, slugSuggestions, slugify, verifyEdge, type Membership, type Permission, type StaffRole,
} from "./model";

/** The headquarters base domain (not yet registered: nothing routes to it until DNS and the Worker exist). */
const MERCHANT_BASE_DOMAIN = defineString("MERCHANT_BASE_DOMAIN", { default: "selonachipa.com" });
const baseDomain = () => { try { return MERCHANT_BASE_DOMAIN.value() || "selonachipa.com"; } catch { return process.env.MERCHANT_BASE_DOMAIN || "selonachipa.com"; } };
/** Shared with the Cloudflare Worker; read from the environment until it is created in Secret Manager. */
const edgeSecret = () => process.env.MERCHANT_EDGE_SECRET ?? "";
const REDIRECT_DAYS = 90;
const INVITE_DAYS = 7;

const org = (id: string) => db.doc(`orgs/${id}`);
const member = (orgId: string, uid: string) => db.doc(`orgMembers/${orgId}_${uid}`);
const newId = (p: string) => `${p}_${randomBytes(8).toString("hex")}`;
const hqUrl = (slug: string) => `https://${slug}.${baseDomain()}`;

async function orgAudit(orgId: string, actorUid: string, action: string, before: unknown, after: unknown, tx?: Transaction) {
  const ref = db.collection("orgAudit").doc();
  const data = { orgId, actorUid, action, before: before ?? null, after: after ?? null, at: FieldValue.serverTimestamp() };
  if (tx) tx.set(ref, data); else await ref.set(data);
}

/** The caller's active membership of this organisation, or a refusal that reveals nothing about the organisation. */
export async function requireMember(req: CallableRequest, orgId: unknown, perm?: Permission, branchId?: string | null) {
  const { uid } = requireUser(req);
  const id = typeof orgId === "string" && /^org_[0-9a-f]{16}$/.test(orgId) ? orgId : "";
  const snap = id ? await member(id, uid).get() : null;
  const m = snap?.exists ? (snap.data() as Membership & { kind?: string }) : null;
  // Logistics organisations (corporate, courier) share the membership collection; their members never reach restaurant functions.
  if (!m || m.status !== "active" || (m.kind && m.kind !== "restaurant")) throw new HttpsError("permission-denied", "You don't have access to this restaurant.");
  if (perm && !can(m, perm, branchId)) throw new HttpsError("permission-denied", "Your role can't do this.");
  return { uid, orgId: id, m };
}

const cleanBranch = (raw: Record<string, any>, brandIds: string[]) => {
  const app = cleanApplication({ ...raw, ownership: "independent", brandName: "xx", registeredName: "xx", category: "Other",
    branchName: raw.name ?? raw.branchName, contactPhone: raw.contactPhone ?? "000000000" });
  if (!app.ok) throw new HttpsError("invalid-argument", app.error);
  const brandId = String(raw.brandId ?? "");
  if (!brandIds.includes(brandId)) throw new HttpsError("invalid-argument", "Choose one of your brands for this branch.");
  const v = app.value;
  return { brandId, name: v.branchName, address: v.address, city: v.city, lat: v.lat, lng: v.lng, hours: v.hours,
    serviceModes: v.serviceModes, contactPhone: raw.contactPhone ? v.contactPhone : null };
};

/* ================================================================ registration (existing seller accounts) */

/**
 * Submits (or resubmits after a rejection) the restaurant application for the signed-in seller. Creates the
 * organisation, its first brand and branch, and the owner's membership; the subdomain is only proposed here and
 * claimed when an admin approves.
 */
export const restaurant_apply = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const a = cleanApplication((req.data ?? {}) as Record<string, any>);
  if (!a.ok) throw new HttpsError("invalid-argument", a.error);
  const v = a.value;
  const proposed = String(req.data?.slug ?? "").toLowerCase().trim() || slugify(v.brandName);
  const mine = await db.collection("orgs").where("ownerUid", "==", uid).where("status", "in", ["draft", "pending_review", "rejected"]).limit(1).get();
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(user.countryCode ?? "ZM");
  if (!(await extraOn(cc, "restaurants"))) throw new HttpsError("failed-precondition", "Restaurants aren't open in your country yet.");
  return db.runTransaction(async (tx) => {
    const now = FieldValue.serverTimestamp();
    const fields = { name: v.brandName, registeredName: v.registeredName, ownership: v.ownership, pacraNumber: v.pacraNumber, tpin: v.tpin,
      category: v.category, contact: { phone: v.contactPhone, email: v.email }, address: v.address, city: v.city, lat: v.lat, lng: v.lng,
      colours: v.colours, serviceModes: v.serviceModes, proposedSlug: slugProblem(proposed) ? slugify(v.brandName) : proposed,
      countryCode: cc, currency: String(user.currency ?? "ZMW"), status: "pending_review", submittedAt: now, updatedAt: now };
    if (!mine.empty) {
      const ref = mine.docs[0].ref, before = mine.docs[0].data();
      if (!canMove(before.status, "pending_review") && before.status !== "pending_review") throw new HttpsError("failed-precondition", "This application can't be changed now.");
      tx.update(ref, fields);
      await orgAudit(ref.id, uid, "application.resubmitted", { status: before.status }, { status: "pending_review" }, tx);
      return { orgId: ref.id, status: "pending_review", resubmitted: true };
    }
    const orgId = newId("org"), brandId = newId("brd"), branchId = newId("bch");
    tx.set(org(orgId), { ...fields, ownerUid: uid, slug: null, legacySellerUid: uid, createdAt: now });
    tx.set(db.doc(`orgs/${orgId}/brands/${brandId}`), { name: v.brandName, colours: v.colours, category: v.category, status: "active", createdAt: now });
    tx.set(db.doc(`orgs/${orgId}/branches/${branchId}`), { brandId, name: v.branchName, address: v.address, city: v.city, lat: v.lat, lng: v.lng,
      hours: v.hours, serviceModes: v.serviceModes, contactPhone: v.contactPhone, status: "active", createdAt: now });
    tx.set(member(orgId, uid), { orgId, uid, role: "owner", status: "active", branchIds: [], grants: [], revokes: [],
      name: user.fullName ?? "", msisdn: user.msisdn ?? null, createdAt: now });
    tx.set(db.doc(`users/${uid}`), { orgIds: FieldValue.arrayUnion(orgId), businessType: "restaurant" }, { merge: true });
    await orgAudit(orgId, uid, "application.submitted", null, { brandName: v.brandName, ownership: v.ownership }, tx);
    return { orgId, status: "pending_review", resubmitted: false };
  });
});

/** Organisations the caller belongs to, with their role, permissions and headquarters address. */
export const restaurant_mine = onCall(async (req) => {
  const { uid } = requireUser(req);
  const ms = await db.collection("orgMembers").where("uid", "==", uid).where("status", "==", "active").limit(50).get();
  const out = [];
  for (const d of ms.docs) {
    const m = d.data() as Membership & { kind?: string };
    if (m.kind && m.kind !== "restaurant") continue; // logistics organisations appear in the business portal instead
    const o = (await org(m.orgId).get()).data();
    if (!o || (o.kind && o.kind !== "restaurant")) continue;
    out.push({ orgId: m.orgId, name: o.name, status: o.status, ownership: o.ownership, role: m.role, branchIds: m.branchIds ?? [],
      permissions: [...permissions(m)], slug: o.slug ?? null, hqUrl: o.slug && o.status === "active" ? hqUrl(o.slug) : null,
      proposedSlug: o.proposedSlug ?? null, reviewNote: o.status === "rejected" ? o.reviewNote ?? null : null });
  }
  const invites = await db.collection("orgInvites").where("msisdn", "==", ((await db.doc(`users/${uid}`).get()).get("msisdn") ?? "-")).where("status", "==", "pending").limit(20).get();
  return { orgs: out, invites: invites.docs.filter((i) => (i.get("expiresAt") as Timestamp).toMillis() > Date.now() && !i.get("kind"))
    .map((i) => ({ inviteId: i.id, orgName: i.get("orgName"), role: i.get("role") })) };
});

/** One organisation as the caller may see it: branch roles see only their branches; contracts need finance.view. */
export const restaurant_get = onCall(async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId);
  const [o, brands, branches] = await Promise.all([org(orgId).get(), db.collection(`orgs/${orgId}/brands`).get(), db.collection(`orgs/${orgId}/branches`).get()]);
  const visible = branches.docs.filter((b) => isOrgRole(m.role) || (m.branchIds ?? []).includes(b.id));
  const data = o.data() ?? {};
  const contract = can(m, "finance.view") ? contractOn((await db.collection(`orgs/${orgId}/contracts`).get()).docs.map((d) => d.data() as any), new Date().toISOString().slice(0, 10)) : undefined;
  return {
    org: { orgId, name: data.name, registeredName: data.registeredName, ownership: data.ownership, status: data.status, category: data.category,
      colours: data.colours, serviceModes: data.serviceModes, slug: data.slug ?? null, hqUrl: data.slug && data.status === "active" ? hqUrl(data.slug) : null,
      ...(can(m, "org.settings") ? { pacraNumber: data.pacraNumber ?? null, tpin: data.tpin ?? null, contact: data.contact, address: data.address, city: data.city } : {}) },
    brands: brands.docs.map((b) => ({ brandId: b.id, ...b.data(), createdAt: undefined })),
    branches: visible.map((b) => ({ branchId: b.id, ...b.data(), createdAt: undefined })),
    me: { role: m.role, branchIds: m.branchIds ?? [], permissions: [...permissions(m)] },
    ...(contract !== undefined ? { contract } : {}),
  };
});

/* ================================================================ brands and branches */

export const brand_upsert = onCall(async (req) => {
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId, "org.settings");
  const o = (await org(orgId).get()).data()!;
  const name = str(req.data?.name, "brand name", 80);
  const brands = await db.collection(`orgs/${orgId}/brands`).get();
  const brandId = typeof req.data?.brandId === "string" && brands.docs.some((b) => b.id === req.data.brandId) ? req.data.brandId : null;
  if (!brandId && o.ownership === "independent" && brands.size >= 1) throw new HttpsError("failed-precondition", "Independent restaurants have one brand. Register as a corporate group to run several brands.");
  if (!isOrgRole(m.role)) throw new HttpsError("permission-denied", "Only head office can manage brands.");
  const value = { name, colours: { primary: String(req.data?.colours?.primary ?? o.colours?.primary ?? "#C8102E").slice(0, 7), accent: req.data?.colours?.accent ?? null },
    category: req.data?.category ?? o.category, updatedAt: FieldValue.serverTimestamp() };
  const ref = brandId ? db.doc(`orgs/${orgId}/brands/${brandId}`) : db.doc(`orgs/${orgId}/brands/${newId("brd")}`);
  await ref.set(brandId ? value : { ...value, status: "active", createdAt: FieldValue.serverTimestamp() }, { merge: true });
  await orgAudit(orgId, uid, brandId ? "brand.updated" : "brand.created", null, { brandId: ref.id, name });
  return { brandId: ref.id };
});

/** New branches need head-office rights; a branch manager may edit their own branch (hours, contact, open/closed). */
export const branch_upsert = onCall(async (req) => {
  const branchId = typeof req.data?.branchId === "string" ? req.data.branchId : null;
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId, "branches.manage", branchId);
  if (!branchId && !isOrgRole(m.role)) throw new HttpsError("permission-denied", "Only head office can open a new branch.");
  const brands = (await db.collection(`orgs/${orgId}/brands`).get()).docs.map((b) => b.id);
  const ref = branchId ? db.doc(`orgs/${orgId}/branches/${branchId}`) : db.doc(`orgs/${orgId}/branches/${newId("bch")}`);
  const before = branchId ? (await ref.get()).data() : null;
  if (branchId && !before) throw new HttpsError("not-found", "Branch not found.");
  const value = cleanBranch({ ...(before ?? {}), ...(req.data ?? {}) }, brands);
  const status = req.data?.status === "closed" ? "closed" : "active";
  await ref.set({ ...value, status, updatedAt: FieldValue.serverTimestamp(), ...(branchId ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
  await orgAudit(orgId, uid, branchId ? "branch.updated" : "branch.created", before ? { name: before.name, hours: before.hours, status: before.status } : null,
    { branchId: ref.id, name: value.name, hours: value.hours, status });
  return { branchId: ref.id };
});

/* ================================================================ staff */

export const staff_invite = onCall(async (req) => {
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId, "staff.manage");
  const occ = String((await org(orgId).get()).get("countryCode") ?? "ZM");
  const msisdn = await msisdnIn(req.data?.msisdn, occ);
  if (!msisdn) throw new HttpsError("invalid-argument", occ === "ZM" ? "Enter the staff member's Airtel, MTN or Zamtel number." : "Enter the staff member's mobile number.");
  const role = String(req.data?.role ?? "");
  if (!isStaffRole(role)) throw new HttpsError("invalid-argument", "Choose a role.");
  const allBranches = (await db.collection(`orgs/${orgId}/branches`).get()).docs.map((b) => b.id);
  const branchIds = isOrgRole(role) ? [] : ((req.data?.branchIds ?? []) as string[]).filter((b) => allBranches.includes(b));
  if (!isOrgRole(role) && !branchIds.length) throw new HttpsError("invalid-argument", "Choose at least one branch for this role.");
  if (!canAssign(m, role as StaffRole, branchIds)) throw new HttpsError("permission-denied", "You can't give that role.");
  const o = (await org(orgId).get()).data()!;
  if (o.status !== "active") throw new HttpsError("failed-precondition", "Staff can be invited once the restaurant is approved.");
  const inviteId = newId("inv");
  await db.doc(`orgInvites/${inviteId}`).set({ orgId, orgName: o.name, msisdn, role, branchIds, status: "pending", invitedBy: uid,
    createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + INVITE_DAYS * 864e5) });
  await orgAudit(orgId, uid, "staff.invited", null, { msisdn, role, branchIds });
  const existing = await db.collection("users").where("msisdn", "==", msisdn).limit(1).get();
  if (!existing.empty) await notify(existing.docs[0].id, `${o.name} invited you`, `You've been invited to join ${o.name} as ${role.replace("_", " ")}.`, "org_invite", `selonachipa://invite/${inviteId}`).catch(() => undefined);
  return { inviteId, expiresInDays: INVITE_DAYS };
});

/** The invited person accepts from their own account; the phone number on the account must match the invitation. */
export const staff_accept = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.inviteId, "invitation", 40);
  const user = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(user.countryCode ?? "ZM");
  if (!(await extraOn(cc, "restaurants"))) throw new HttpsError("failed-precondition", "Restaurants aren't open in your country yet.");
  return db.runTransaction(async (tx) => {
    const ref = db.doc(`orgInvites/${id}`), inv = (await tx.get(ref)).data();
    if (!inv || inv.status !== "pending" || inv.msisdn !== user.msisdn || inv.kind) throw new HttpsError("not-found", "This invitation isn't for this account.");
    if ((inv.expiresAt as Timestamp).toMillis() < Date.now()) throw new HttpsError("deadline-exceeded", "This invitation has expired. Ask for a new one.");
    const mRef = member(inv.orgId, uid), cur = (await tx.get(mRef)).data();
    if (cur?.role === "owner") throw new HttpsError("failed-precondition", "You already own this restaurant.");
    tx.set(mRef, { orgId: inv.orgId, uid, role: inv.role, status: "active", branchIds: inv.branchIds ?? [], grants: [], revokes: [],
      name: user.fullName ?? "", msisdn: user.msisdn, invitedBy: inv.invitedBy, createdAt: FieldValue.serverTimestamp() });
    tx.update(ref, { status: "accepted", acceptedBy: uid, acceptedAt: FieldValue.serverTimestamp() });
    tx.set(db.doc(`users/${uid}`), { orgIds: FieldValue.arrayUnion(inv.orgId) }, { merge: true });
    await orgAudit(inv.orgId, uid, "staff.joined", null, { role: inv.role, branchIds: inv.branchIds ?? [] }, tx);
    return { orgId: inv.orgId, role: inv.role };
  });
});

/** Change a member's role, branches or individual permissions, suspend, reactivate or remove them. */
export const staff_update = onCall(async (req) => {
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId, "staff.manage");
  const target = str(req.data?.uid, "staff member", 128);
  return db.runTransaction(async (tx) => {
    const ref = member(orgId, target), cur = (await tx.get(ref)).data() as Membership | undefined;
    if (!cur || (cur as any).system) throw new HttpsError("not-found", "Staff member not found.");
    const role = (req.data?.role ?? cur.role) as string;
    if (!isStaffRole(role)) throw new HttpsError("invalid-argument", "Unknown role.");
    const branchIds = isOrgRole(role) ? [] : ((req.data?.branchIds ?? cur.branchIds ?? []) as string[]);
    // The actor must be allowed to manage both the person as they are now and as they will be.
    if (!canAssign(m, cur.role, cur.branchIds ?? (isOrgRole(cur.role) ? [] : ["-"])) || !canAssign(m, role as StaffRole, branchIds))
      throw new HttpsError("permission-denied", "You can't change this person's access.");
    const status = req.data?.status === "suspended" ? "suspended" : req.data?.status === "removed" ? "removed" : req.data?.status === "active" ? "active" : cur.status;
    if (cur.role === "owner" && (role !== "owner" || status !== "active")) {
      const owners = await tx.get(db.collection("orgMembers").where("orgId", "==", orgId).where("role", "==", "owner").where("status", "==", "active"));
      if (owners.size <= 1) throw new HttpsError("failed-precondition", "A restaurant must keep at least one active owner.");
    }
    if (target === uid && status !== "active") throw new HttpsError("failed-precondition", "You can't suspend your own access.");
    const clean = (xs: unknown) => (Array.isArray(xs) ? xs : []).map(String).filter((p) => p !== "settlement.details" || m.role === "owner");
    const next = { role, branchIds, status, grants: req.data?.grants ? clean(req.data.grants) : cur.grants ?? [], revokes: req.data?.revokes ? clean(req.data.revokes) : cur.revokes ?? [] };
    if (status === "removed") tx.delete(ref); else tx.update(ref, { ...next, updatedAt: FieldValue.serverTimestamp() });
    await orgAudit(orgId, uid, status === "removed" ? "staff.removed" : "staff.updated", { role: cur.role, branchIds: cur.branchIds ?? [], status: cur.status },
      status === "removed" ? null : next, tx);
    return { ok: true };
  });
});

export const staff_list = onCall(async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId, "staff.manage");
  const all = await db.collection("orgMembers").where("orgId", "==", orgId).limit(500).get();
  const mine = (x: Membership) => isOrgRole(m.role) || (!isOrgRole(x.role) && (x.branchIds ?? []).some((b) => (m.branchIds ?? []).includes(b)));
  // Integrations act as restricted system members (Integrations Centre); they're managed there, not here.
  return { staff: all.docs.map((d) => d.data() as Membership & { name?: string; msisdn?: string; system?: boolean }).filter((x) => !x.system && mine(x))
    .map((x) => ({ uid: x.uid, name: x.name ?? "", msisdn: x.msisdn ?? null, role: x.role, status: x.status, branchIds: x.branchIds ?? [] })),
    roles: isOrgRole(m.role) ? undefined : BRANCH_ROLES.filter((r) => r !== "branch_manager") };
});

/* ================================================================ subdomains */

async function protectedNames(): Promise<string[]> {
  return ((await db.doc("config/restaurants").get()).get("protectedSlugs") as string[] | undefined) ?? [];
}

/** Is this headquarters name free? Offers alternatives when it isn't. */
export const domain_check = onCall(async (req) => {
  requireUser(req);
  const slug = String(req.data?.slug ?? "").toLowerCase().trim();
  const problem = slugProblem(slug, await protectedNames());
  const taken = !problem && (await db.doc(`domains/${slug}`).get()).exists;
  const suggestions = [];
  if (problem || taken) {
    for (const s of slugSuggestions(slugify(slug) || "restaurant", req.data?.city)) {
      if (suggestions.length >= 3) break;
      if (!(await db.doc(`domains/${s}`).get()).exists) suggestions.push(s);
    }
  }
  return { slug, available: !problem && !taken, problem: problem ?? (taken ? "That name is taken." : null), suggestions, host: `${slug}.${baseDomain()}` };
});

/** Claims a name for an organisation inside a transaction; two organisations can never hold the same one. */
async function claimDomain(tx: Transaction, slug: string, orgId: string, protectedList: string[]) {
  const problem = slugProblem(slug, protectedList);
  if (problem) throw new HttpsError("invalid-argument", problem);
  const ref = db.doc(`domains/${slug}`), cur = (await tx.get(ref)).data();
  const expiredRedirect = cur?.status === "redirect" && (cur.until as Timestamp).toMillis() < Date.now();
  if (cur && !expiredRedirect && cur.orgId !== orgId) throw new HttpsError("already-exists", `${slug} is taken. Choose another name.`);
  tx.set(ref, { orgId, status: "active", redirectTo: null, until: null, claimedAt: FieldValue.serverTimestamp() });
}

/* ================================================================ admin: review, contracts, domains */

/** Approve (claims the subdomain, activates the headquarters) or reject with a reason the applicant sees. */
export const admin_reviewRestaurant = onCall(async (req) => {
  const admin = requireAdmin(req, "operations", "compliance");
  const orgId = str(req.data?.orgId, "restaurant", 40);
  const decision = req.data?.decision === "approve" ? "approve" : req.data?.decision === "reject" ? "reject" : null;
  if (!decision) throw new HttpsError("invalid-argument", "Approve or reject.");
  const note = typeof req.data?.note === "string" ? req.data.note.trim().slice(0, 500) : "";
  if (decision === "reject" && note.length < 5) throw new HttpsError("invalid-argument", "Give the applicant a reason.");
  const contracts = (await db.collection(`orgs/${orgId}/contracts`).get()).docs.map((d) => d.data() as any);
  if (decision === "approve" && !contracts.length) throw new HttpsError("failed-precondition", "Set this restaurant's contract rates before approving.");
  const protectedList = await protectedNames();
  const result = await db.runTransaction(async (tx) => {
    const o = (await tx.get(org(orgId))).data();
    if (!o) throw new HttpsError("not-found", "Restaurant not found.");
    const to = decision === "approve" ? "active" : "rejected";
    if (!canMove(o.status, to)) throw new HttpsError("failed-precondition", `A ${o.status} restaurant can't be ${decision === "approve" ? "approved" : "rejected"}.`);
    const slug = decision === "approve" ? String(req.data?.slug ?? o.proposedSlug ?? slugify(o.name)).toLowerCase() : null;
    if (slug) await claimDomain(tx, slug, orgId, protectedList);
    tx.update(org(orgId), { status: to, reviewNote: note || null, reviewedAt: FieldValue.serverTimestamp(), reviewedBy: admin.uid, ...(slug ? { slug, activatedAt: FieldValue.serverTimestamp() } : {}) });
    await orgAudit(orgId, admin.uid, decision === "approve" ? "application.approved" : "application.rejected", { status: o.status }, { status: to, slug, note }, tx);
    return { ownerUid: o.ownerUid as string, name: o.name as string, slug };
  });
  await audit(admin, `restaurant.${decision}`, `orgs/${orgId}`, null, { slug: result.slug, note });
  await notify(result.ownerUid, decision === "approve" ? `${result.name} is approved` : `${result.name} needs changes`,
    decision === "approve" ? `Your restaurant headquarters address is ${result.slug}.${baseDomain()}. Open SeloNaChipa to set up your menu and staff.`
      : `Your restaurant application wasn't approved: ${note}`, "org_review").catch(() => undefined);
  return { status: decision === "approve" ? "active" : "rejected", slug: result.slug, hqUrl: result.slug ? hqUrl(result.slug) : null };
});

/** Rates per restaurant: each contract is a new dated version; history is never edited. */
export const admin_setRestaurantContract = onCall(async (req) => {
  const admin = requireAdmin(req, "finance");
  const orgId = str(req.data?.orgId, "restaurant", 40);
  if (!(await org(orgId).get()).exists) throw new HttpsError("not-found", "Restaurant not found.");
  let c;
  try { c = cleanContract((req.data?.contract ?? {}) as Record<string, unknown>); } catch (e) { throw new HttpsError("invalid-argument", (e as Error).message); }
  const ref = db.collection(`orgs/${orgId}/contracts`).doc();
  await ref.set({ ...c, createdBy: admin.uid, createdAt: FieldValue.serverTimestamp() });
  await orgAudit(orgId, admin.uid, "contract.added", null, c);
  await audit(admin, "restaurant.contract", `orgs/${orgId}`, null, c);
  return { contractId: ref.id };
});

/** Rename (old name redirects for 90 days), suspend or resume a restaurant's headquarters and merchant access. */
export const admin_restaurantDomain = onCall(async (req) => {
  const admin = requireAdmin(req, "operations");
  const orgId = str(req.data?.orgId, "restaurant", 40);
  const action = String(req.data?.action ?? "");
  const protectedList = await protectedNames();
  const out = await db.runTransaction(async (tx) => {
    const o = (await tx.get(org(orgId))).data();
    if (!o) throw new HttpsError("not-found", "Restaurant not found.");
    if (action === "rename") {
      const slug = String(req.data?.slug ?? "").toLowerCase().trim();
      if (!o.slug) throw new HttpsError("failed-precondition", "This restaurant has no headquarters yet.");
      if (slug === o.slug) return { slug };
      await claimDomain(tx, slug, orgId, protectedList);
      tx.set(db.doc(`domains/${o.slug}`), { orgId, status: "redirect", redirectTo: slug, until: Timestamp.fromMillis(Date.now() + REDIRECT_DAYS * 864e5) });
      tx.update(org(orgId), { slug, updatedAt: FieldValue.serverTimestamp() });
      await orgAudit(orgId, admin.uid, "domain.renamed", { slug: o.slug }, { slug }, tx);
      return { slug };
    }
    if (action === "suspend" || action === "resume") {
      const to = action === "suspend" ? "suspended" : "active";
      if (!canMove(o.status, to)) throw new HttpsError("failed-precondition", `A ${o.status} restaurant can't be ${action === "suspend" ? "suspended" : "resumed"}.`);
      const reason = String(req.data?.reason ?? "").trim().slice(0, 300);
      if (action === "suspend" && reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason for the suspension.");
      tx.update(org(orgId), { status: to, suspendedReason: action === "suspend" ? reason : null, updatedAt: FieldValue.serverTimestamp() });
      if (o.slug) tx.update(db.doc(`domains/${o.slug}`), { status: to === "active" ? "active" : "suspended" });
      await orgAudit(orgId, admin.uid, action === "suspend" ? "org.suspended" : "org.resumed", { status: o.status }, { status: to, reason }, tx);
      return { status: to };
    }
    throw new HttpsError("invalid-argument", "Unknown action.");
  });
  await audit(admin, `restaurant.domain.${action}`, `orgs/${orgId}`, null, out);
  return out;
});

/* ================================================================ edge resolver (Cloudflare Worker only) */

/**
 * Called by the Cloudflare Worker for every `*.selonachipa.com` request, with the original host signed using the
 * shared secret. Answers which headquarters the host belongs to — or 404 / redirect — and nothing else; all data
 * calls still check the signed-in user's membership. Off (503) until MERCHANT_EDGE_SECRET exists.
 */
export const merchant_edge = onRequest({ cors: false, maxInstances: 10 }, async (req, res) => {
  res.set("Cache-Control", "private, max-age=30");
  const secret = edgeSecret();
  if (!secret) { res.status(503).json({ error: "not_configured" }); return; }
  const host = String(req.get("x-selo-host") ?? "");
  if (!verifyEdge(host, req.get("x-selo-ts"), req.get("x-selo-sig"), secret)) { res.status(401).json({ error: "bad_signature" }); return; }
  const base = baseDomain();
  if (host.toLowerCase() === `merchant.${base}`) { res.json({ kind: "portal" }); return; }
  const slug = hostSlug(host, base);
  const d = slug ? (await db.doc(`domains/${slug}`).get()).data() : null;
  if (!d) { res.status(404).json({ error: "unknown" }); return; }
  if (d.status === "redirect") {
    if ((d.until as Timestamp).toMillis() > Date.now() && d.redirectTo) { res.json({ kind: "redirect", location: `https://${d.redirectTo}.${base}` }); return; }
    res.status(404).json({ error: "unknown" }); return;
  }
  const o = (await org(d.orgId).get()).data();
  if (d.status !== "active" || o?.status !== "active") { res.status(404).json({ error: "unavailable" }); return; }
  // Corporate and courier organisations: the business portal, only while business addresses are switched on.
  if (["corporate", "courier", "territory_partner"].includes(String(o.kind ?? ""))) {
    if ((await db.doc("config/logisticsSubdomains").get()).get("enabled") !== true) { res.status(404).json({ error: "unavailable" }); return; }
    res.json({ kind: "business", orgId: d.orgId, slug, name: o.tradingName ?? o.name }); return;
  }
  res.json({ kind: "hq", orgId: d.orgId, slug, name: o.name, colours: o.colours ?? null });
});
