import { FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { db } from "./config";

export type AppRole = "BUYER" | "SELLER" | "AGENT" | "RIDER";
export type AdminRole = "super_admin" | "operations" | "finance" | "compliance" | "support" | "moderator" | "analyst" | "dispatcher" | "country_director";

export function requireUser(req: CallableRequest, ...roles: AppRole[]): { uid: string; role: AppRole } {
  const uid = req.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Please log in again.");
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
  const tokens = ((await db.doc(`users/${uid}/private/devices`).get()).data()?.fcmTokens as string[] | undefined) ?? [];
  if (!tokens.length) return;
  const r = await getMessaging().sendEachForMulticast({ tokens, ...pushMessage(title, body, type, deepLink) }).catch(() => undefined);
  const dead = r ? deadTokens(tokens, r.responses) : [];
  if (dead.length) await db.doc(`users/${uid}/private/devices`).set({ fcmTokens: FieldValue.arrayRemove(...dead) }, { merge: true }).catch(() => undefined);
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
