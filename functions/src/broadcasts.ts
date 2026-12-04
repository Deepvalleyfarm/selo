/**
 * Back office broadcasts (Notifications page): a push with sound + an in-app inbox item for every matching user.
 *
 * The callable only records the request (broadcasts/{id}); the fan-out runs in a background trigger with a long timeout,
 * in batches: in-app items in batched writes, pushes 500 devices per FCM call, no cap on audience size. Delivery counts
 * (users, devices, delivered, failed) are written back to the broadcast so the back office shows what actually happened.
 * Works with every installed app: the inbox reads notifications/{uid}/items and the push is a standard notification.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { logger } from "firebase-functions/v2";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { DB_ID, db } from "./config";
import { deadTokens, pushMessage } from "./util";

export type Audience = { role?: string; city?: string; uid?: string };

/** Normalised audience: one user, or role and/or city ("" = everyone). City matches the profile's district or city. */
export function cleanAudience(a: unknown): Audience {
  const x = (a ?? {}) as Record<string, unknown>;
  const s = (v: unknown, max = 128) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const uid = s(x.uid);
  if (uid) return { uid };
  const role = s(x.role, 20)?.toUpperCase();
  return { ...(role && ["BUYER", "SELLER", "AGENT", "RIDER"].includes(role) ? { role } : {}), ...(s(x.city, 60) ? { city: s(x.city, 60) } : {}) };
}

export function audienceLabel(a: Audience) {
  if (a.uid) return `user ${a.uid}`;
  return [a.role ? `${a.role.toLowerCase()}s` : "everyone", a.city ? `in ${a.city}` : ""].filter(Boolean).join(" ");
}

const chunk = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Every user id in the audience (paged, no cap). City matches district or city, case-insensitively. */
async function audienceUids(a: Audience): Promise<string[]> {
  if (a.uid) return (await db.doc(`users/${a.uid}`).get()).exists ? [a.uid] : [];
  const out: string[] = [];
  let q: FirebaseFirestore.Query = db.collection("users");
  if (a.role) q = q.where("role", "==", a.role);
  const city = a.city?.toLowerCase();
  let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    const page = await (last ? q.orderBy("__name__").startAfter(last) : q.orderBy("__name__")).select("district", "city").limit(1000).get();
    for (const d of page.docs) {
      if (city && ![d.get("district"), d.get("city")].some((v) => typeof v === "string" && v.toLowerCase() === city)) continue;
      out.push(d.id);
    }
    if (page.size < 1000) break;
    last = page.docs[page.docs.length - 1];
  }
  return out;
}

/** Fan-out: inbox items, then pushes. Idempotent per broadcast (status gate), safe to re-run. */
export async function runBroadcast(id: string) {
  const ref = db.doc(`broadcasts/${id}`);
  const claimed = await db.runTransaction(async (tx) => {
    const b = (await tx.get(ref)).data();
    if (!b || b.status !== "QUEUED") return null;
    tx.update(ref, { status: "SENDING", startedAt: Timestamp.now() });
    return b;
  });
  if (!claimed) return null;
  const { title, body } = claimed as { title: string; body: string };
  const type = "BROADCAST";
  try {
    const uids = await audienceUids(claimed.audience ?? {});
    // 1) In-app inbox (every profile's Notifications screen), one item per user.
    for (const part of chunk(uids, 400)) {
      const batch = db.batch();
      for (const u of part) batch.set(db.doc(`notifications/${u}/items/bc_${id}`), { type, title, body, deepLink: null, readAt: null, broadcastId: id, createdAt: FieldValue.serverTimestamp() });
      await batch.commit();
    }
    await ref.update({ users: uids.length, inApp: uids.length });
    // 2) Push with sound to every registered device of those users (deduplicated: shared phones get it once).
    const tokenOwner = new Map<string, string>();
    for (const part of chunk(uids, 300)) {
      const docs = await db.getAll(...part.map((u) => db.doc(`users/${u}/private/devices`)));
      docs.forEach((d, i) => ((d.get("fcmTokens") as string[] | undefined) ?? []).forEach((t) => { if (typeof t === "string" && t) tokenOwner.set(t, part[i]); }));
    }
    const tokens = [...tokenOwner.keys()];
    let delivered = 0, failed = 0; const dead: string[] = [];
    for (const part of chunk(tokens, 500)) {
      const r = await getMessaging().sendEachForMulticast({ tokens: part, ...pushMessage(title, body, type) }).catch((e) => { logger.error("broadcast push", id, String(e)); return null; });
      if (!r) { failed += part.length; continue; }
      delivered += r.successCount; failed += r.failureCount;
      dead.push(...deadTokens(part, r.responses));
    }
    // Uninstalled apps: drop their tokens so later pushes don't keep failing.
    const byUser = new Map<string, string[]>();
    for (const t of dead) { const u = tokenOwner.get(t)!; byUser.set(u, [...(byUser.get(u) ?? []), t]); }
    for (const part of chunk([...byUser.entries()], 400)) {
      const batch = db.batch();
      for (const [u, ts] of part) batch.set(db.doc(`users/${u}/private/devices`), { fcmTokens: FieldValue.arrayRemove(...ts) }, { merge: true });
      await batch.commit();
    }
    const usersWithDevice = new Set(tokenOwner.values()).size;
    const result = { status: "SENT", users: uids.length, inApp: uids.length, usersWithDevice, devices: tokens.length, delivered, failed, staleDevicesRemoved: dead.length, finishedAt: Timestamp.now() };
    await ref.update(result);
    return result;
  } catch (e) {
    logger.error("broadcast failed", id, String(e));
    await ref.update({ status: "FAILED", error: String(e).slice(0, 300), finishedAt: Timestamp.now() });
    return null;
  }
}

export const onBroadcastCreated = onDocumentCreated({ document: "broadcasts/{id}", database: DB_ID, timeoutSeconds: 540, memory: "1GiB" },
  async (e) => { await runBroadcast(e.params.id); });
