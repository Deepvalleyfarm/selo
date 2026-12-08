/**
 * Restaurant notification engine (brief §18).
 *
 * Every restaurant event lands in orgNotifications (the headquarters' notification centre — it works even when browser
 * push is blocked), goes as a push to the phones of the members whose role is configured for it (branch roles only for
 * their branches), and as SMS for the types the restaurant switched SMS on. New orders additionally keep the portal's
 * repeating sound alarm and the existing acceptance escalation (reminder, SMS, auto-cancel).
 * Email goes to the recipients' saved addresses (and the restaurant's contact email) for the types with email on, through
 * the email provider chosen in the back office; with no provider active, email is off and the UI says so.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { sendTemplate } from "../sms";
import { notify, str } from "../util";
import { isOrgRole, isStaffRole, type Membership, type StaffRole } from "./model";
import { requireMember } from "./orgs";

export const NOTIFICATION_TYPES = {
  new_order: { label: "New order", severity: "high", roles: ["owner", "operations_admin", "branch_manager", "supervisor", "cashier"], sms: false },
  order_accepted: { label: "Order accepted", severity: "info", roles: ["branch_manager"], sms: false },
  order_cancelled: { label: "Order cancelled or rejected", severity: "warn", roles: ["owner", "operations_admin", "branch_manager"], sms: false },
  payment_confirmed: { label: "Payment confirmed", severity: "info", roles: [], sms: false },
  payment_failed: { label: "Payment failed", severity: "warn", roles: ["branch_manager"], sms: false },
  order_ready: { label: "Order ready", severity: "info", roles: ["dispatch", "cashier"], sms: false },
  rider_assigned: { label: "Rider assigned", severity: "info", roles: ["dispatch"], sms: false },
  rider_waiting: { label: "No rider yet for a ready order", severity: "warn", roles: ["dispatch", "branch_manager"], sms: false },
  delivered: { label: "Delivery completed", severity: "info", roles: [], sms: false },
  refund_request: { label: "Refund request or dispute", severity: "high", roles: ["owner", "operations_admin", "finance_admin", "branch_manager"], sms: true },
  settlement_confirmed: { label: "Settlement paid", severity: "info", roles: ["owner", "finance_admin", "accountant"], sms: false },
  settlement_failed: { label: "Settlement failed", severity: "high", roles: ["owner", "finance_admin"], sms: true },
  integration_failure: { label: "Integration failure", severity: "high", roles: ["owner", "it_admin"], sms: true },
  recon_exception: { label: "Reconciliation exception", severity: "warn", roles: ["owner", "finance_admin", "accountant"], sms: false },
} as const satisfies Record<string, { label: string; severity: "info" | "warn" | "high"; roles: StaffRole[]; sms: boolean }>;
export type NotificationType = keyof typeof NOTIFICATION_TYPES;
type Rule = { roles: StaffRole[]; sms: boolean; email: boolean };

/** The restaurant's rules over the defaults. Pure, unit-tested. */
export function rulesFor(saved: Record<string, Partial<Rule>> | undefined): Record<NotificationType, Rule> {
  return Object.fromEntries(Object.entries(NOTIFICATION_TYPES).map(([t, d]) => {
    const s = saved?.[t] ?? {};
    return [t, { roles: Array.isArray(s.roles) ? s.roles.filter(isStaffRole) : [...d.roles] as StaffRole[], sms: typeof s.sms === "boolean" ? s.sms : d.sms, email: s.email === true }];
  })) as Record<NotificationType, Rule>;
}

/** Who receives a notification: active, non-system members in a configured role; branch roles only for their branches. */
export function recipients(members: (Membership & { system?: boolean })[], rule: Rule, branchId: string | null) {
  return members.filter((m) => m.status === "active" && !m.system && rule.roles.includes(m.role)
    && (isOrgRole(m.role) || !branchId || (m.branchIds ?? []).includes(branchId)));
}

export async function orgNotify(orgId: string, branchId: string | null, type: NotificationType, title: string, body: string, link = "#overview", dedupKey?: string) {
  const ref = dedupKey ? db.doc(`orgNotifications/${orgId}_${dedupKey}`.slice(0, 1400)) : db.collection("orgNotifications").doc();
  try {
    await ref.create({ orgId, branchId, type, severity: NOTIFICATION_TYPES[type].severity, title: title.slice(0, 120), body: body.slice(0, 500), link, readBy: [],
      at: FieldValue.serverTimestamp(), expireAt: Timestamp.fromMillis(Date.now() + 90 * 86_400_000) });
  } catch { return; } // already sent (dedup)
  const [org, ms] = await Promise.all([db.doc(`orgs/${orgId}`).get(), db.collection("orgMembers").where("orgId", "==", orgId).where("status", "==", "active").get()]);
  const rule = rulesFor(org.get("notificationRules"))[type];
  const people = recipients(ms.docs.map((d) => d.data() as Membership & { msisdn?: string; system?: boolean }), rule, branchId);
  await Promise.all(people.map((p) => notify(p.uid, title, body, `RESTAURANT_${type.toUpperCase()}`, "selonachipa://restaurant/orders").catch(() => undefined)));
  if (rule.sms) {
    const phones = new Set<string>(people.map((p: any) => p.msisdn).filter(Boolean));
    if (!phones.size && org.get("contact.phone")) phones.add(org.get("contact.phone"));
    for (const to of phones) await sendTemplate("RESTAURANT_ALERT", to, [title, body], `${orgId}:${type}`).catch(() => undefined);
  }
  if (rule.email) {
    const E = await import("../rails/email");
    if (await E.emailAvailable()) {
      const users = people.length ? await db.getAll(...people.map((p) => db.doc(`users/${p.uid}`))) : [];
      const to = [...users.map((u) => String(u.get("email") ?? "")), String(org.get("contact.email") ?? "")];
      await E.sendEmail({ to, subject: `SeloNaChipa: ${title}`, text: `${body}\n\nOpen your restaurant headquarters for details.`, eventType: `RESTAURANT_${type.toUpperCase()}`, referenceId: `${orgId}:${type}` }).catch(() => undefined);
    }
  }
}

/** Notification centre: recent notifications this person may see (branch roles: their branches and org-wide ones). */
export const merchant_notifications = onCall(async (req) => {
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId);
  const snap = await db.collection("orgNotifications").where("orgId", "==", orgId).orderBy("at", "desc").limit(100).get();
  const mine = snap.docs.filter((d) => isOrgRole(m.role) || !d.get("branchId") || (m.branchIds ?? []).includes(d.get("branchId")));
  // Finance and integration notices are only for people who could act on them.
  const visible = mine.filter((d) => {
    const t = d.get("type") as NotificationType;
    return (NOTIFICATION_TYPES[t]?.roles as readonly string[] | undefined)?.includes(m.role) || ["new_order", "order_cancelled", "order_ready", "rider_waiting", "refund_request"].includes(t) || m.role === "owner";
  });
  return { notifications: visible.map((d) => ({ id: d.id, type: d.get("type"), severity: d.get("severity"), title: d.get("title"), body: d.get("body"), link: d.get("link"),
    at: d.get("at")?.toMillis?.() ?? null, read: (d.get("readBy") ?? []).includes(uid) })),
    unread: visible.filter((d) => !(d.get("readBy") ?? []).includes(uid)).length };
});

export const merchant_notificationsRead = onCall(async (req) => {
  const { uid, orgId } = await requireMember(req, req.data?.orgId);
  const ids = (Array.isArray(req.data?.ids) ? req.data.ids : []).slice(0, 100).map((x: unknown) => str(x, "id", 200));
  const docs = ids.length ? await db.getAll(...ids.map((i: string) => db.doc(`orgNotifications/${i}`)))
    : (await db.collection("orgNotifications").where("orgId", "==", orgId).orderBy("at", "desc").limit(100).get()).docs;
  const b = db.batch();
  for (const d of docs) if (d.exists && d.get("orgId") === orgId) b.update(d.ref, { readBy: FieldValue.arrayUnion(uid) });
  await b.commit();
  return { ok: true };
});

/** Recipient rules per notification type (owner / corporate admin; audited). */
export const merchant_notificationSettings = onCall(async (req) => {
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId);
  const org = await db.doc(`orgs/${orgId}`).get();
  if (req.data?.rules) {
    if (!["owner", "corporate_admin"].includes(m.role)) throw new HttpsError("permission-denied", "Only the owner or a corporate administrator can change who is notified.");
    const next = rulesFor(req.data.rules);
    await org.ref.update({ notificationRules: next });
    await db.collection("orgAudit").add({ orgId, actorUid: uid, action: "notifications.rules_updated", before: org.get("notificationRules") ?? null, after: next, at: FieldValue.serverTimestamp() });
    return { rules: next, types: NOTIFICATION_TYPES, emailAvailable: await (await import("../rails/email")).emailAvailable() };
  }
  return { rules: rulesFor(org.get("notificationRules")), types: NOTIFICATION_TYPES, emailAvailable: await (await import("../rails/email")).emailAvailable() };
});
