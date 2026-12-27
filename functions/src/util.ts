import { FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { db } from "./config";

export type AppRole = "BUYER" | "SELLER" | "AGENT" | "RIDER";
export type AdminRole = "super_admin" | "operations" | "finance" | "compliance" | "support" | "moderator" | "analyst" | "dispatcher" | "country_director";

export function requireUser(req: CallableRequest, ...roles: AppRole[]): { uid: string; role: AppRole } {
  const uid = req.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Please log in again.");
  // Signed in with a temporary PIN (new partner accounts): nothing but changing the PIN until it is replaced.
  if (req.auth?.token?.pinReset === true) throw new HttpsError("failed-precondition", "Set your own PIN first.");
  const role = req.auth?.token.role as AppRole | undefined;
  if (roles.length && (!role || !roles.includes(role))) throw new HttpsError("permission-denied", "This action isn't available for your account.");
  return { uid, role: role! };
}

/** Admin roles are custom claims set by a Super Admin. Read-only analysts are blocked here, not just in the UI. */
export function requireAdmin(req: CallableRequest, ...roles: AdminRole[]): { uid: string; role: AdminRole; email: string } {
  const role = req.auth?.token.admin as AdminRole | undefined;
  if (!req.auth || !role) throw new HttpsError("permission-denied", "Admin access required.");
  // Area-limited admins (franchise/scope.ts) may only use endpoints that filter by area; every other endpoint refuses them.
  if (role !== "super_admin" && req.auth.token.adminScoped === true) throw new HttpsError("permission-denied", "This isn't available to area-limited admins.");
  if (role !== "super_admin" && roles.length && !roles.includes(role)) throw new HttpsError("permission-denied", "Your admin role can't do this.");
  return { uid: req.auth.uid, role, email: (req.auth.token.email as string) ?? "" };
}

export async function audit(actor: { uid: string; email?: string; role?: string }, action: string, target: string,
  before: unknown, after: unknown, ip?: string) {
  await db.collection("auditLogs").add({ actorUid: actor.uid, actorEmail: actor.email ?? null, actorRole: actor.role ?? null,
    action, target, before: before ?? null, after: after ?? null, ip: ip ?? null, at: FieldValue.serverTimestamp() });
}

export async function securityEvent(type: string, data: Record<string, unknown>) {
  await db.collection("securityEvents").add({ type, ...data, at: FieldValue.serverTimestamp() });
}

/** In-app notification + FCM push to every registered device of a user. */
export async function notify(uid: string, title: string, body: string, type: string, deepLink?: string) {
  await db.collection(`notifications/${uid}/items`).add({ type, title, body, deepLink: deepLink ?? null, readAt: null,
    createdAt: FieldValue.serverTimestamp() });
  const dev = (await db.doc(`users/${uid}/private/devices`).get()).data();
  const tokens = (dev?.fcmTokens as string[] | undefined) ?? [];
  if (!tokens.length) return;
  // Job offers to riders and drivers: phones with the ringing job alert get it (Selo ring + full-screen alert);
  // older app versions keep the normal notification.
  const ringing = RIDER_JOB_TYPES.includes(type) ? new Set((dev?.jobAlertTokens as string[] | undefined) ?? []) : new Set<string>();
  const send = async (list: string[], msg: object) => {
    if (!list.length) return [];
    const r = await getMessaging().sendEachForMulticast({ tokens: list, ...msg } as any).catch(() => undefined);
    return r ? deadTokens(list, r.responses) : [];
  };
  const dead = [...await send(tokens.filter((t) => ringing.has(t)), jobAlertMessage(title, body, type, deepLink)),
    ...await send(tokens.filter((t) => !ringing.has(t)), pushMessage(title, body, type, deepLink))];
  if (dead.length) await db.doc(`users/${uid}/private/devices`).set({ fcmTokens: FieldValue.arrayRemove(...dead), jobAlertTokens: FieldValue.arrayRemove(...dead) }, { merge: true }).catch(() => undefined);
}

/** New jobs offered to riders and drivers (they ring until the rider answers). */
export const RIDER_JOB_TYPES = ["NEW_ORDER_AVAILABLE", "NEW_TRIP"];

/**
 * A job offer for an app that rings: data only and high priority, so the app itself shows the full-screen alert with
 * the Selo ring even when it is closed. Short-lived: an offer nobody saw in 2 minutes has gone to other riders.
 */
export function jobAlertMessage(title: string, body: string, type: string, deepLink?: string) {
  return { data: { type, title, body, deepLink: deepLink ?? "", jobAlert: "1" }, android: { priority: "high" as const, ttl: 120_000 } };
}

/**
 * The push every notification uses: a visible notification on the app's high-importance "orders" channel (heads-up,
 * with the phone's default notification sound and vibration), shown by Android itself when the app is closed or in the
 * background, so it works on every installed version of the app.
 */
export function pushMessage(title: string, body: string, type: string, deepLink?: string) {
  return {
    notification: { title, body },
    data: { type, deepLink: deepLink ?? "" },
    android: { priority: "high" as const, ttl: 24 * 3_600_000,
      notification: { channelId: "orders", sound: "default", defaultSound: true, defaultVibrateTimings: true, notificationPriority: "PRIORITY_HIGH" as const,
        visibility: "public" as const } },
    apns: { payload: { aps: { sound: "default" } } },
  };
}

/** Tokens FCM says are gone for good (app uninstalled, data cleared): removed so pushes don't keep failing. */
export function deadTokens(tokens: string[], responses: { success: boolean; error?: { code?: string } }[]) {
  return tokens.filter((_, i) => !responses[i]?.success && ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(responses[i]?.error?.code ?? ""));
}

export const str = (v: unknown, field: string, max = 200): string => {
  if (typeof v !== "string" || !v.trim()) throw new HttpsError("invalid-argument", `Missing ${field}.`);
  return v.trim().slice(0, max);
};
export const num = (v: unknown, field: string): number => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new HttpsError("invalid-argument", `Invalid ${field}.`);
  return v;
};
