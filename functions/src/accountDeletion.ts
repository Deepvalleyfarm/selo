/**
 * Account deletion (in the app: Settings → Delete account; without the app: https://selonachipa.com/delete-account).
 *
 *   check / delete / cancel        signed in; `delete` also needs the PIN (same lockout as logging in)
 *   web_start / web_verify / web_confirm   no app: SMS code to the account's number, then the PIN
 *
 * Without the PIN (forgotten) the SMS code alone doesn't delete anything straight away: numbers get recycled and SIMs
 * get stolen. The deletion is scheduled, the account is told, and logging in with the PIN or "Keep my account" cancels it.
 *
 * Order of work: mark DELETING (login refused, listings paused) → check open work and money again → delete. A run that
 * stops half-way is finished by scheduled_accountDeletions; every step can be repeated.
 *
 * Kept: orders, payments, ledgers and fraud records (their own collections, untouched), and closedAccounts/{uid} plus
 * identity documents until the retention in platformConfig/accountDeletion (default 365 days, Privacy Policy 5.1) ends.
 * accountDeletions/{uid} is the log of the request itself.
 *
 * Mabala shares this Firebase project (sign-in, default bucket, Realtime Database): see authAction and filePrefix in
 * accountDeletion-rules.ts for what may never be touched.
 *
 * Runs in europe-west1 because us-central1 is at its Cloud Run quota for this project.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { getAuth } from "firebase-admin/auth";
import { FieldPath, FieldValue, Timestamp, type Query } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { logger } from "firebase-functions/v2";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall } from "./activity";
import { BEEM_SECRETS } from "./beem/beem.config";
import { otpService } from "./beem";
import { metaOf } from "./beem/otp.controller";
import { db, loadConfig } from "./config";
import { normaliseMsisdn } from "./domain";
import { walletOf } from "./payments/withdrawals";
import { removeConsent } from "./smsPromo/consent";
import { zambianMsisdn } from "./smsala/text";
import * as D from "./accountDeletion-rules";
import { notify, securityEvent } from "./util";

export const DELETION_REGION = "europe-west1";
const OTP_CONTEXT = "account_deletion";
const SESSION_MIN = 15;
const HOUR = 3_600_000;
/** ID tokens already handed out stay valid for up to an hour, so a second pass clears anything written meanwhile. */
const SWEEP_AFTER_MS = 2 * HOUR;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const logRef = (uid: string) => db.doc(`accountDeletions/${uid}`);
const closedRef = (uid: string) => db.doc(`closedAccounts/${uid}`);
const userRef = (uid: string) => db.doc(`users/${uid}`);
const config = async () => D.deletionConfig((await db.doc("platformConfig/accountDeletion").get()).data());

/* ------------------------------------------------------------- what is in the way */

export async function openWork(uid: string, nowMs = Date.now()): Promise<D.Blocker[]> {
  const found = await Promise.all(D.OPEN_WORK.map(async (w) => {
    const ids = new Set<string>();
    await Promise.all(w.uidFields.map(async (f) => {
      const s = await db.collection(w.coll).where(f, w.array ? "array-contains" : "==", uid)
        .select(w.status, "timeline", "deliveredAt", "updatedAt", "createdAt").get();
      for (const d of s.docs) if (D.isOpen(w, d.data(), nowMs)) ids.add(d.id);
    }));
    return { code: w.coll, title: w.title, detail: w.detail, count: ids.size };
  }));
  // Two collections hold withdrawals (old and new); the person sees one line.
  const byTitle = new Map<string, D.Blocker>();
  for (const b of found) if (b.count) { const p = byTitle.get(b.title); if (p) p.count += b.count; else byTitle.set(b.title, b); }
  return [...byTitle.values()];
}

async function balanceOf(uid: string): Promise<D.Balance> {
  const [cfg, rider, seller] = await Promise.all([loadConfig(), db.doc(walletOf("RIDER", uid).doc).get(), db.doc(walletOf("SELLER", uid).doc).get()]);
  const n = (v: unknown) => Number(v) || 0;
  return { availableNgwee: Math.max(0, n(rider.get("availableNgwee"))) + Math.max(0, n(seller.get("earningsNgwee"))),
    lockedNgwee: Math.max(0, n(rider.get("lockedNgwee"))) + Math.max(0, n(seller.get("lockedNgwee"))),
    withdrawalActive: !!(rider.get("activeWithdrawalId") || seller.get("activeWithdrawalId")), minWithdrawalNgwee: Math.round(Number(cfg.minWithdrawal) * 100) };
}

/** Reasons deletion can't be done from the app at all, whatever the person does. */
async function refusal(uid: string, u: Record<string, any> | undefined): Promise<string | null> {
  if (!u) return "This account wasn't found.";
  if (u.accountStatus === "DELETED") return "This account is already deleted.";
  if (u.accountStatus === "SUSPENDED") return "This account is suspended. Contact SeloNaChipa support to have it deleted.";
  const [admin, auth] = await Promise.all([db.doc(`admins/${uid}`).get(), getAuth().getUser(uid).catch((e) => { if (e?.code === "auth/user-not-found") return null; throw e; })]);
  if (admin.exists || auth?.customClaims?.admin) return "This is a staff account. A Super Admin has to remove its access first.";
  return null;
}

async function overview(uid: string) {
  const [work, balance, credits, log, cfg] = await Promise.all([openWork(uid), balanceOf(uid), db.doc(`growthWallets/${uid}`).get(), logRef(uid).get(), config()]);
  const money = D.moneyBlocker(balance);
  const scheduled = log.get("status") === "SCHEDULED" || log.get("status") === "WAITING";
  return { blockers: money ? [...work, money] : work, balanceNgwee: balance.availableNgwee, smallBalance: D.moneyState(balance) === "small_balance",
    minWithdrawalNgwee: balance.minWithdrawalNgwee, creditsNgwee: Math.max(0, Number(credits.get("availableNgwee")) || 0),
    scheduledForMs: scheduled ? Number(log.get("dueAtMs")) || null : null, retainDays: cfg.retainDays, coolingDays: cfg.coolingDays };
}

/* ---------------------------------------------------------------- PIN check */

/** Same counters and lockout as logging in, in a transaction so parallel guesses all count. */
async function checkPin(uid: string, pin: unknown) {
  if (typeof pin !== "string" || !/^\d{4,8}$/.test(pin)) throw new HttpsError("invalid-argument", "Enter your PIN.");
  const cfg = await loadConfig();
  const ref = db.doc(`users/${uid}/private/security`);
  const hash = await db.runTransaction(async (tx) => {
    const s = (await tx.get(ref)).data();
    if (typeof s?.pinHash !== "string" || s.mustChangePin === true) throw new HttpsError("failed-precondition", "This account has no PIN yet. Request deletion with an SMS code at selonachipa.com/delete-account.");
    const lockedMs = s.pinLockedUntil?.toMillis?.() ?? 0;
    if (lockedMs > Date.now()) throw new HttpsError("resource-exhausted", `Too many attempts. Try again in ${Math.ceil((lockedMs - Date.now()) / 60_000)} minutes.`);
    // Counted before the PIN is compared; cleared below when it is right.
    const failed = (Number(s.failedPinAttempts) || 0) + 1, lock = failed >= cfg.pinMaxAttempts;
    tx.update(ref, { failedPinAttempts: lock ? 0 : failed, pinLockedUntil: lock ? Timestamp.fromMillis(Date.now() + cfg.pinLockMinutes * 60_000) : null });
    return { pinHash: s.pinHash as string, left: cfg.pinMaxAttempts - failed, lock };
  });
  if (await bcrypt.compare(pin, hash.pinHash)) { await ref.update({ failedPinAttempts: 0, pinLockedUntil: null }); return; }
  if (hash.lock) await securityEvent("PIN_LOCKOUT", { uid, during: "account_deletion" });
  throw new HttpsError("permission-denied", hash.lock ? `Too many attempts. Locked for ${cfg.pinLockMinutes} minutes.` : `Incorrect PIN. ${hash.left} attempts left.`);
}

/* ------------------------------------------------------------------ deleting */

type Via = "app" | "web" | "scheduled";
type Result = { status: "DELETED" } | { status: "BLOCKED"; blockers: D.Blocker[] } | { status: "SMALL_BALANCE"; balanceNgwee: number };

/** Locks the account, checks everything again, then deletes. Nothing is changed when something is in the way. */
export async function deleteAccount(uid: string, via: Via, acceptSmallBalance: boolean): Promise<Result> {
  const precheck = await standing(uid, acceptSmallBalance);
  if (precheck) return precheck;
  const before = await db.runTransaction(async (tx) => {
    const u = (await tx.get(userRef(uid))).data();
    if (!u || u.accountStatus === "DELETED") throw new HttpsError("failed-precondition", "This account is already deleted.");
    if (u.accountStatus === "SUSPENDED") throw new HttpsError("failed-precondition", "This account is suspended. Contact SeloNaChipa support to have it deleted.");
    if (u.accountStatus === "DELETING") throw new HttpsError("aborted", "This account is already being deleted.");
    tx.update(userRef(uid), { accountStatus: "DELETING" });
    tx.set(logRef(uid), { uid, status: "DELETING", via, prevAccountStatus: u.accountStatus ?? null, startedAt: FieldValue.serverTimestamp(), startedAtMs: Date.now() }, { merge: true });
    return String(u.accountStatus ?? "ACTIVE");
  });
  // From here nobody can log in; an order placed in the seconds before is found by this second look.
  await pauseListings(uid);
  const late = await standing(uid, acceptSmallBalance);
  if (late) { await unlock(uid, before, late.status); return late; }
  await erase(uid);
  return { status: "DELETED" };
}

async function standing(uid: string, acceptSmallBalance: boolean): Promise<Result | null> {
  const o = await overview(uid);
  if (o.blockers.length) return { status: "BLOCKED", blockers: o.blockers };
  if (o.smallBalance && !acceptSmallBalance) return { status: "SMALL_BALANCE", balanceNgwee: o.balanceNgwee };
  return null;
}

async function pauseListings(uid: string) {
  const live = await db.collection("listings").where("sellerUid", "==", uid).where("status", "==", "live").get();
  await inBatches(live.docs.map((d) => d.ref), (b, r) => b.update(r, { status: "paused", pausedForDeletion: true }));
  await db.doc(`riderPresence/${uid}`).get().then((p) => p.exists ? p.ref.update({ isOnline: false }) : null);
}
/** Undoes the lock when the deletion can't go ahead after all. */
async function unlock(uid: string, status: string, reason: string) {
  await touch(db.collection("listings").where("sellerUid", "==", uid).where("pausedForDeletion", "==", true), { status: "live", pausedForDeletion: FieldValue.delete() });
  await userRef(uid).update({ accountStatus: status });
  await logRef(uid).set({ status: "NOT_DELETED", reason }, { merge: true });
}

async function inBatches(refs: FirebaseFirestore.DocumentReference[], f: (b: FirebaseFirestore.WriteBatch, r: FirebaseFirestore.DocumentReference) => void) {
  for (let i = 0; i < refs.length; i += 400) { const b = db.batch(); refs.slice(i, i + 400).forEach((r) => f(b, r)); await b.commit(); }
}

/** Deletes every document a query finds, with its subcollections when it has any. */
async function drop(q: Query, deep = false) {
  for (;;) {
    const s = await q.limit(300).get();
    if (s.empty) return;
    if (deep) for (const d of s.docs) await db.recursiveDelete(d.ref);
    else await inBatches(s.docs.map((d) => d.ref), (b, r) => b.delete(r));
  }
}

async function dropFiles(folder: string, id: string) {
  await getStorage().bucket().deleteFiles({ prefix: D.filePrefix(folder, id), force: true });
}

/** [collection, field with the person's ID]: theirs alone, or about them only as a browser or follower. */
const OWN_ROWS: [string, string][] = [["behaviourEvents", "userId"], ["listingEvents", "uid"], ["feedSessions", "buyerId"], ["follows", "followerUid"], ["follows", "sellerUid"],
  ["riderLocationHistory", "riderId"], ["riderCodes", "uid"], ["shareLinks", "sharerUid"], ["listingDaily", "sellerUid"], ["sellerAudience", "sellerUid"], ["sellerCollections", "sellerUid"],
  ["campaigns", "sellerUid"], ["studioJobs", "sellerUid"], ["adCreatives", "uid"], ["performanceReports", "uid"], ["growthInvites", "sponsorUid"], ["growthCodes", "uid"],
  ["propertyAlerts", "uid"], ["rentalApplications", "uid"], ["vehicleRequests", "buyerUid"], ["hireStaff", "operatorUid"]];
/** One document per person, with everything under it. */
const OWN_DOCS = ["notifications", "inbox", "likes", "buyerProfiles", "stores", "sellers", "kycQueue", "riderPresence", "riderLocations", "riderZones", "riderAreas", "riderRoutes", "riders",
  "dealers", "propertySellers", "hireOperators", "hireStaff", "svcProviders", "sellerBadges", "growthSignals", "reports", "fashionPrepare"];
/** Conversations and reviews belong to the other person too: they stay, without the name. */
const NAMED: [string, string, string][] = [["vehicleThreads", "buyerUid", "buyerName"], ["vehicleThreads", "dealerUid", "dealerName"], ["propertyThreads", "buyerUid", "buyerName"],
  ["propertyThreads", "sellerUid", "sellerName"], ["propertyOffers", "buyerUid", "buyerName"], ["propertyOffers", "sellerUid", "sellerName"], ["propertyViewings", "buyerUid", "buyerName"], ["vehicleReviews", "buyerUid", "buyerName"], ["propertyReviews", "buyerUid", "buyerName"]];

const plain = (v: unknown) => v === undefined ? null : v;

/** The deletion itself. Every step can run again (after a crash, and once more as the second pass). */
export async function erase(uid: string) {
  const now = Date.now(), cfg = await config();
  const u = (await userRef(uid).get()).data() ?? {};
  const first = u.accountStatus !== "DELETED";
  if (first) {
    const [kyc, dealer, prop, propPriv, hire, svc, badge, badgeKyc, signals] = await db.getAll(...[`users/${uid}/private/kyc`, `dealers/${uid}`, `propertySellers/${uid}`, `propertySellers/${uid}/private/main`,
      `hireOperators/${uid}`, `svcProviders/${uid}`, `sellerBadges/${uid}`, `sellerBadges/${uid}/private/kyc`, `growthSignals/${uid}`].map((p) => db.doc(p)));
    const { phoneSession: _s, ...profile } = u;
    // create(): a second run after a crash must not replace the full copy with a half-deleted one.
    await closedRef(uid).create({ uid, closedAtMs: now, purgeAtMs: now + cfg.retainDays * D.DAY, purged: false, profile, kyc: plain(kyc.data()), dealer: plain(dealer.data()), propertySeller: plain(prop.data()),
      propertySellerPrivate: plain(propPriv.data()), hireOperator: plain(hire.data()), svcProvider: plain(svc.data()), sellerBadge: plain(badge.data()), sellerBadgeKyc: plain(badgeKyc.data()),
      signals: plain(signals.data()) }).catch((e) => { if (String(e?.code) !== "6") throw e; });
    const b = await balanceOf(uid);
    await logRef(uid).set({ unclaimedNgwee: b.availableNgwee }, { merge: true });
  }

  // Sign-in first. The number and ID can be used for a new account straight away.
  const msisdn = typeof u.msisdn === "string" ? u.msisdn : null;
  for (const [coll] of [["msisdnIndex"], ["idIndex"]]) await drop(db.collection(coll).where("uid", "==", uid));
  await removeAuth(uid);
  // No more promotional SMS to this number. An opt-out stays on record, so it is still respected.
  const plainNumber = zambianMsisdn(msisdn);
  if (plainNumber) await removeConsent(plainNumber);
  if (msisdn) { await db.doc(`otp/${msisdn}`).delete(); await db.doc(`growthInvites/${msisdn}`).delete(); await drop(db.collection("pendingRegistrations").where("msisdn", "==", msisdn)); }

  // Riders: off the live map before their position documents go.
  await (await import("./geozones/ingest")).markRiderOffline(uid, "account_deleted").catch((e) => logger.warn("deletion: rider map", { uid, error: String(e) }));
  await removeLive(uid);

  // Shops: what they had for sale, with its pictures.
  for (const d of (await db.collection("listings").where("sellerUid", "==", uid).get()).docs) { await dropFiles("listing-media", d.id); await db.doc(`fashionDrafts/${d.id}`).delete(); await db.recursiveDelete(d.ref); }
  for (const d of (await db.collection("vehicles").where("dealerUid", "==", uid).get()).docs) { await dropFiles("listing-media/vehicles", d.id); await db.recursiveDelete(d.ref); }
  for (const d of (await db.collection("properties").where("sellerUid", "==", uid).get()).docs) { await dropFiles("listing-media/properties", d.id); await db.recursiveDelete(d.ref); }
  for (const d of (await db.collection("fleetVehicles").where("ownerUid", "==", uid).get()).docs) { await dropFiles("listing-media/hire", d.id); await db.recursiveDelete(d.ref); }
  await touch(db.collection("listings").where("agentUid", "==", uid), { agentUid: null });
  for (const f of ["agentUid", "sellerUid"]) await touch(db.collection("agentLinks").where(f, "==", uid), { status: "TERMINATED", endedReason: "account_deleted" }, (d) => d.status !== "TERMINATED");
  await touch(db.collection("promotions").where("sellerUid", "==", uid), { status: "ENDED", endedReason: "account_deleted" }, (d) => d.status === "ACTIVE");
  await touch(db.collection("orgMembers").where("uid", "==", uid), { status: "removed", name: null, msisdn: null, removedReason: "account_deleted" }, (d) => d.removedReason !== "account_deleted");

  for (const [coll, field] of OWN_ROWS) await drop(db.collection(coll).where(field, "==", uid), true);
  // Saved cars and homes: the document ID starts with the account's ID.
  for (const coll of ["vehicleSaves", "propertySaves"]) await drop(db.collection(coll).where(FieldPath.documentId(), ">=", `${uid}_`).where(FieldPath.documentId(), "<", `${uid}\``));
  for (const coll of OWN_DOCS) await db.recursiveDelete(db.doc(`${coll}/${uid}`));
  for (const [coll, field, name] of NAMED) await touch(db.collection(coll).where(field, "==", uid), { [name]: "Deleted account" }, (d) => d[name] !== "Deleted account");
  await touch(db.collection("growthProfiles").where(FieldPath.documentId(), "==", uid), { name: null, enrolled: false, linkDisabled: true, accountDeleted: true }, (d) => d.accountDeleted !== true);
  await touch(db.collection("partnerCustomers").where(FieldPath.documentId(), "==", uid), { name: "Deleted account", msisdn: null }, (d) => d.msisdn !== null);
  for (const folder of D.FILES_NOW) await dropFiles(folder, uid);

  // The profile last: PIN, security questions, devices, contacts and history with it, then the empty marker.
  for (const c of await userRef(uid).listCollections()) await db.recursiveDelete(c);
  if (first) await userRef(uid).set(D.tombstone(u, now));
  await logRef(uid).set({ uid, status: "DELETED", ...(first ? { deletedAt: FieldValue.serverTimestamp(), deletedAtMs: now, sweepAtMs: now + SWEEP_AFTER_MS } : { sweepAtMs: null }), dueAtMs: null }, { merge: true });
  if (first) await securityEvent("ACCOUNT_DELETED", { uid });
}

async function touch(q: Query, set: Record<string, unknown>, when: (d: Record<string, any>) => boolean = () => true) {
  const s = await q.get();
  await inBatches(s.docs.filter((d) => when(d.data())).map((d) => d.ref), (b, r) => b.update(r, set));
}

/** Sign-in record: deleted only when it is certainly one of ours (shared with Mabala). */
export async function removeAuth(uid: string) {
  const auth = getAuth();
  const u = await auth.getUser(uid).catch((e) => { if (e?.code === "auth/user-not-found") return null; throw e; });
  if (!u) return;
  const a = D.authAction(u as D.AuthUserLike);
  if (a.action === "delete") await auth.deleteUser(uid).catch((e) => { if (e?.code !== "auth/user-not-found") throw e; });
  else {
    if (a.action === "claims") await auth.setCustomUserClaims(uid, a.claims);
    logger.warn("deletion: sign-in record is shared, kept", { uid, action: a.action });
  }
}

/** Realtime Database: live positions of this rider only (each path ends in the account's own ID). */
async function removeLive(uid: string) {
  if (process.env.VITEST) return;
  const { getDatabase } = await import("firebase-admin/database");
  await Promise.race([Promise.all(["presence", "riderLocations", "orderViewers", "riderAvailableCount"].map((p) => getDatabase().ref(`${p}/${uid}`).remove())),
    new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 10_000))]).catch((e) => logger.warn("deletion: live positions", { uid, error: String(e) }));
}

/* ---------------------------------------------------------------- scheduling */

async function schedule(uid: string, acceptSmallBalance: boolean) {
  const cfg = await config(), dueAtMs = Date.now() + cfg.coolingDays * D.DAY;
  const existing = (await logRef(uid).get()).data();
  if (existing?.status === "SCHEDULED") return Number(existing.dueAtMs);
  await logRef(uid).set({ uid, status: "SCHEDULED", via: "web", acceptSmallBalance, requestedAt: FieldValue.serverTimestamp(), dueAtMs }, { merge: true });
  await userRef(uid).update({ deletionDueAtMs: dueAtMs });
  await securityEvent("ACCOUNT_DELETION_SCHEDULED", { uid });
  await notify(uid, "Your account will be deleted", `Someone with your phone number asked to delete this account on ${day(dueAtMs)}. If it wasn't you, open Delete account in Settings and tap Keep my account.`, "ACCOUNT_DELETION")
    .catch((e) => logger.warn("deletion notice failed", { uid, error: String(e) }));
  return dueAtMs;
}
const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lusaka", day: "numeric", month: "long", year: "numeric" });

/** Also called by auth_loginWithPin: whoever knows the PIN is the owner and still uses the account. */
export async function cancelScheduled(uid: string, by: "user" | "login"): Promise<boolean> {
  const done = await db.runTransaction(async (tx) => {
    const l = await tx.get(logRef(uid));
    if (!["SCHEDULED", "WAITING"].includes(String(l.get("status")))) return false;
    tx.set(l.ref, { status: "CANCELLED", cancelledBy: by, cancelledAt: FieldValue.serverTimestamp(), dueAtMs: null }, { merge: true });
    tx.update(userRef(uid), { deletionDueAtMs: FieldValue.delete() });
    return true;
  });
  if (done && by === "login") await notify(uid, "Your account is kept", "You logged in, so the request to delete this account was cancelled.", "ACCOUNT_DELETION").catch(() => undefined);
  return done;
}

/** Due deletions, unfinished ones, the second pass, and closed accounts whose retention has ended. */
export async function runDeletions(nowMs = Date.now()) {
  const out = { deleted: 0, waiting: 0, resumed: 0, swept: 0, purged: 0, failed: 0 };
  const each = async (docs: FirebaseFirestore.QueryDocumentSnapshot[], f: (d: FirebaseFirestore.QueryDocumentSnapshot) => Promise<void>) => {
    for (const d of docs) await f(d).catch((e) => { out.failed++; logger.error("account deletion step failed", { uid: d.id, error: String(e) }); });
  };
  const L = db.collection("accountDeletions");
  const due = [...(await L.where("status", "==", "SCHEDULED").get()).docs, ...(await L.where("status", "==", "WAITING").get()).docs].filter((d) => Number(d.get("dueAtMs")) <= nowMs);
  await each(due, async (d) => {
    const why = await refusal(d.id, (await userRef(d.id).get()).data());
    const r = why ? null : await deleteAccount(d.id, "scheduled", d.get("acceptSmallBalance") === true);
    if (r?.status === "DELETED") { out.deleted++; return; }
    out.waiting++;
    const told = d.get("status") === "WAITING";
    await d.ref.set({ status: "WAITING", waitingFor: why ?? (r?.status === "BLOCKED" ? r.blockers.map((b) => b.code) : r?.status), dueAtMs: nowMs + D.DAY }, { merge: true });
    if (!told) {
      await notify(d.id, "Your account can't be deleted yet", why ?? (r?.status === "BLOCKED" ? `${r.blockers[0].title}. ${r.blockers[0].detail} We check again every day.` : "There is still money in your wallet. Contact support."), "ACCOUNT_DELETION").catch(() => undefined);
      await db.collection("opsAlerts").add({ type: "ACCOUNT_DELETION_WAITING", kind: "account", orderId: null, uid: d.id, at: Timestamp.now() });
    }
  });
  await each((await L.where("status", "==", "DELETING").get()).docs.filter((d) => Number(d.get("startedAtMs")) < nowMs - 20 * 60_000), async (d) => {
    // Stopped between locking and deleting: check again, exactly as the request would have.
    const late = (await closedRef(d.id).get()).exists ? null : await standing(d.id, true);
    if (late) { await unlock(d.id, d.get("prevAccountStatus") ?? "ACTIVE", late.status); return; }
    await erase(d.id); out.resumed++;
  });
  await each((await L.where("sweepAtMs", "<=", nowMs).get()).docs.filter((d) => d.get("sweepAtMs") != null), async (d) => {
    await erase(d.id); out.swept++;
    const [work, b] = await Promise.all([openWork(d.id, nowMs), balanceOf(d.id)]);
    if (work.length || b.lockedNgwee || b.availableNgwee > (Number(d.get("unclaimedNgwee")) || 0))
      await db.collection("opsAlerts").add({ type: "ACCOUNT_DELETED_WITH_OPEN_WORK", kind: "account", orderId: null, uid: d.id, work: work.map((x) => x.code), at: Timestamp.now() });
  });
  await each((await db.collection("closedAccounts").where("purgeAtMs", "<=", nowMs).get()).docs, async (d) => { await purgeClosed(d.id); out.purged++; });
  await drop(db.collection("accountDeletionSessions").where("expiresAtMs", "<=", nowMs));
  await drop(db.collection("accountDeletionRate").where("resetAtMs", "<=", nowMs));
  return out;
}

/** End of the retention period: identity documents, the kept profile and support conversations. */
async function purgeClosed(uid: string) {
  const work = await openWork(uid);
  if (work.some((w) => w.code === "disputes")) return; // still needed; tried again tomorrow
  for (const folder of D.FILES_HELD) await dropFiles(folder, uid);
  await drop(db.collection("supportTickets").where("uid", "==", uid), true);
  await closedRef(uid).delete();
  await logRef(uid).set({ purgedAtMs: Date.now() }, { merge: true });
}

export const scheduled_accountDeletions = onSchedule({ region: DELETION_REGION, schedule: "17 */6 * * *", timeZone: "Africa/Lusaka", timeoutSeconds: 540, memory: "512MiB", maxInstances: 1 }, async () => {
  logger.info("account deletions", await runDeletions());
});

/* ----------------------------------------------------------------- web request */

const WEB_ANSWER = "If this number has a SeloNaChipa account, we've sent it a code by SMS.";
const WRONG_CODE = "That code isn't right, or it has expired. Check it or ask for a new one.";

/** Our own limit, counted the same for numbers with and without an account, so it says nothing about either. */
async function webLimit(key: string, max: number) {
  const ref = db.doc(`accountDeletionRate/${sha(key).slice(0, 40)}`), now = Date.now();
  const ok = await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    const live = d && Number(d.resetAtMs) > now;
    if (live && Number(d.n) >= max) return false;
    tx.set(ref, { n: live ? Number(d.n) + 1 : 1, resetAtMs: live ? d.resetAtMs : now + HOUR });
    return true;
  });
  if (!ok) throw new HttpsError("resource-exhausted", "Too many requests. Try again in an hour.");
}

async function webStart(req: CallableRequest) {
  const msisdn = normaliseMsisdn(req.data?.msisdn);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter the phone number of your account, for example 0971 234 567.");
  const meta = metaOf(req.rawRequest);
  await webLimit(`ip:${meta.ip ?? "?"}`, 20);
  await webLimit(`n:${msisdn}`, 4);
  const began = Date.now();
  let pinId: string = randomUUID();
  const idx = await db.doc(`msisdnIndex/${msisdn}`).get();
  if (idx.exists) {
    const r = await otpService.request(msisdn, OTP_CONTEXT, meta);
    if (r.success) pinId = r.pinId; else logger.warn("deletion code not sent", { uid: idx.get("uid"), reason: r.reason });
  }
  // The answer, and roughly the time it takes, are the same whether or not the number has an account.
  await new Promise((r) => setTimeout(r, Math.max(0, (process.env.VITEST ? 0 : 2_500) - (Date.now() - began))));
  return { pinId, message: WEB_ANSWER };
}

async function webVerify(req: CallableRequest) {
  const msisdn = normaliseMsisdn(req.data?.msisdn), meta = metaOf(req.rawRequest);
  if (!msisdn) throw new HttpsError("invalid-argument", WRONG_CODE);
  await webLimit(`v:${msisdn}`, 12);
  const r = await otpService.verify(req.data?.pinId, req.data?.code, msisdn, meta);
  if (!r.success || r.appContext !== OTP_CONTEXT) throw new HttpsError("permission-denied", WRONG_CODE);
  const idx = await db.doc(`msisdnIndex/${msisdn}`).get();
  if (!idx.exists) throw new HttpsError("permission-denied", WRONG_CODE);
  const uid = String(idx.get("uid")), token = randomBytes(32).toString("base64url");
  const sec = (await db.doc(`users/${uid}/private/security`).get()).data();
  const hasPin = typeof sec?.pinHash === "string" && sec.mustChangePin !== true;
  await db.doc(`accountDeletionSessions/${sha(token)}`).set({ uid, msisdn, hasPin, lite: idx.get("lite") === true, expiresAtMs: Date.now() + SESSION_MIN * 60_000 });
  return { token, hasPin, lite: idx.get("lite") === true, coolingDays: (await config()).coolingDays };
}

async function webConfirm(req: CallableRequest) {
  const token = String(req.data?.token ?? "");
  const ref = db.doc(`accountDeletionSessions/${sha(token)}`), s = (await ref.get()).data();
  if (!token || !s || Number(s.expiresAtMs) < Date.now()) throw new HttpsError("unauthenticated", "This request has expired. Start again with a new code.");
  // The number may have been taken over by a new account since the code was sent.
  if ((await db.doc(`msisdnIndex/${s.msisdn}`).get()).get("uid") !== s.uid) throw new HttpsError("unauthenticated", "This request has expired. Start again with a new code.");
  const uid = String(s.uid), accept = req.data?.acceptSmallBalance === true;
  const why = await refusal(uid, (await userRef(uid).get()).data());
  if (why) throw new HttpsError("failed-precondition", why);
  if (s.hasPin && req.data?.forgotPin !== true) await checkPin(uid, req.data?.pin);
  else if (!s.lite) {
    const scheduledForMs = await schedule(uid, accept);
    await ref.delete();
    return { status: "SCHEDULED", scheduledForMs };
  }
  // The PIN was right, or it is a web-checkout buyer whose only sign-in is the SMS code they just confirmed.
  const r = await deleteAccount(uid, "web", accept);
  if (r.status === "DELETED") await ref.delete();
  return r;
}

/* ------------------------------------------------------------------- callable */

export const account_deletion = onCall({ region: DELETION_REGION, secrets: BEEM_SECRETS, timeoutSeconds: 300, memory: "512MiB", maxInstances: 5, enforceAppCheck: false, cors: true }, async (req: CallableRequest) => {
  const action = String(req.data?.action ?? "");
  if (action === "web_start") return webStart(req);
  if (action === "web_verify") return webVerify(req);
  if (action === "web_confirm") return webConfirm(req);
  // requireUser() isn't used: someone who only has a temporary PIN must be able to see this too.
  const uid = req.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Please log in again.");
  if (action === "cancel") return { ok: true, cancelled: await cancelScheduled(uid, "user") };
  const why = await refusal(uid, (await userRef(uid).get()).data());
  if (why) throw new HttpsError("failed-precondition", why);
  if (action === "check") return overview(uid);
  if (action !== "delete") throw new HttpsError("invalid-argument", "Unknown action.");
  await checkPin(uid, req.data?.pin);
  return deleteAccount(uid, "app", req.data?.acceptSmallBalance === true);
});
