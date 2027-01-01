/**
 * SelonaChipa Guardian, Phase 1: one safety service for every role, built on the existing Rider SOS (safety.ts).
 *
 *  - Up to three emergency contacts per person, each confirmed by a code sent to the contact's own phone.
 *  - SOS for buyers, sellers, agents and riders (and passengers on a trip): normal or silent.
 *  - A distress PIN: signing in with it opens the normal home screen and quietly raises a silent incident.
 *  - Incidents are the existing sosAlerts records, extended; only these functions change them. Every change is a
 *    timeline event; every contact SMS is a notice row.
 *  - Emergency SMS are capped per incident, per person per day and platform-wide per day (the platform pays).
 *  - Incident location is purged after the retention period, once a compliance admin has recorded counsel's decision.
 *  - Emergency numbers per country, shown on the tracking page, in SMS and on level 3–4 incidents.
 *
 * Off by default: config/guardian.enabled and a per-country switch. While off, every endpoint here refuses and
 * rider SOS works exactly as before.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { openCode, sealCode } from "../rails/store";
import { expireCopy } from "../codeCopies";
import bcrypt from "bcryptjs";
import { FieldValue, Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { SMS_API_KEY, SMS_SECRETS, TRACKING_BASE_URL, db } from "../config";
import { sendSms } from "../sms";
import { audit, notify, requireAdmin, requireUser } from "../util";
import {
  CONTACT_CODE_ATTEMPTS, CONTACT_CODE_MINUTES, LEVEL_NAMES, MAX_CONTACTS, configProblems, contactInviteSms, contactProblem, deviceMayClose, digitsDifferent,
  distressPinProblem, guardianOn, levelAfterRaise, isTerminal, legacyStatus, locationPurgeBefore, maskPhone, mergeConfig, numbersFor, safeContactSms, smsAllowance, sosContactSms, sosLocationSms, mapsLinkOf, staffMove,
  type GuardianConfig, type IncidentKind, type IncidentState, type Level, type StaffAction,
} from "./model";

export const CONFIG_REF = "config/guardian";
const SECRETS = { secrets: [...SMS_SECRETS, SMS_API_KEY] };
const base = () => { try { return TRACKING_BASE_URL.value().replace(/\/t\/?$/, ""); } catch { return "https://selonachipa.com"; } };
const isLL = (v: any) => v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng)) && Math.abs(Number(v.lat)) <= 90 && Math.abs(Number(v.lng)) <= 180;
const dayKey = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
const codeHash = (id: string, code: string) => createHash("sha256").update(`selo-guardian:${id}:${code}`).digest("hex");
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

let cached: { at: number; cfg: GuardianConfig } | null = null;
export async function loadGuardian(force = false): Promise<GuardianConfig> {
  if (!force && cached && Date.now() - cached.at < 30_000) return cached.cfg;
  const cfg = mergeConfig((await db.doc(CONFIG_REF).get()).data() as any);
  cached = { at: Date.now(), cfg };
  return cfg;
}
export const _clearGuardianCache = () => { cached = null; };

/** The caller's account, and Guardian must be on for their country. */
async function guardianUser(uid: string) {
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(u.countryCode ?? "ZM");
  const cfg = await loadGuardian();
  if (!guardianOn(cfg, cc)) throw new HttpsError("failed-precondition", "Safety contacts and SOS aren't available in your country yet.");
  return { u, cc, cfg };
}

/* ------------------------------------------------------------------ contacts */

const contacts = (uid: string) => db.collection(`users/${uid}/guardianContacts`);
const publicContact = (id: string, c: any) => ({ id, name: c.name, relation: c.relation, phone: c.phone, status: c.status,
  verified: c.status === "verified", imported: c.imported === true });

async function sendContactCode(uid: string, who: { fullName?: string; msisdn?: string }, ref: DocumentReference, phone: string, cfg: GuardianConfig) {
  const day = dayKey();
  const c = (await ref.get()).data() ?? {};
  const sentToday = c.codeDay === day ? Number(c.codesToday ?? 0) : 0;
  if (sentToday >= cfg.sms.otpPerContactPerDay) throw new HttpsError("resource-exhausted", "We've sent this contact enough codes today. Try again tomorrow.");
  // Resending while the code is valid repeats the same code (wrong tries still count).
  const again = c.codeHash && ((c.codeExpiresAt as Timestamp | undefined)?.toMillis() ?? 0) > Date.now() && Number(c.codeAttempts ?? 0) < CONTACT_CODE_ATTEMPTS ? openCode(c.codeEnc, 6) : null;
  const code = again ?? String(randomInt(0, 1_000_000)).padStart(6, "0");
  const until = Date.now() + CONTACT_CODE_MINUTES * 60_000, w = db.batch();
  expireCopy(w, ref, until, ["codeEnc"]);
  w.update(ref, { codeHash: codeHash(ref.id, code), codeEnc: again ? c.codeEnc : sealCode(code), codeExpiresAt: Timestamp.fromMillis(until), codeAttempts: again ? Number(c.codeAttempts ?? 0) : 0,
    codeDay: day, codesToday: sentToday + 1, lastCodeAt: FieldValue.serverTimestamp() });
  await w.commit();
  const r = await sendSms(phone, contactInviteSms(who.fullName || "A SeloNaChipa user", who.msisdn ?? "", code), { eventType: "GUARDIAN_CONTACT_CODE", referenceId: `${uid}/${ref.id}`, sensitive: true });
  if (!r.ok && !r.unconfirmed) throw new HttpsError("unavailable", "We couldn't text that number just now. Check it and try again.");
}

export const guardian_status = onCall(async (req) => {
  const { uid, role } = requireUser(req);
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const cc = String(u.countryCode ?? "ZM");
  const cfg = await loadGuardian();
  const on = guardianOn(cfg, cc);
  // Book a Ride shows only for users registered where rides are switched on (country / city / zone, trips/areas.ts).
  const { loadTrips } = await import("../trips");
  const trips = (await (await import("../trips/areas")).rideAccess(await loadTrips(), u)).visible;
  if (!on) return { on: false, tripsOn: trips, contacts: [], silentSos: false, hasDistressPin: false, openIncident: null, emergencyNumbers: numbersFor(cfg, cc), role };
  const [cs, sec, open] = await Promise.all([contacts(uid).orderBy("createdAt").get(), db.doc(`users/${uid}/private/security`).get(), openIncidentOf(uid, role)]);
  const o = open?.data();
  // Silent and distress incidents are never revealed on the device.
  const visible = o && deviceMayClose(o.kind) ? { id: open!.id, kind: o.kind, state: o.state ?? "open", shareUrl: `${base()}/s/${o.token}`, mapsUrl: mapsLinkOf(o), contactsNotified: o.contactsNotified ?? 0 } : null;
  return { on: true, tripsOn: trips, role, contacts: cs.docs.map((d) => publicContact(d.id, d.data())), maxContacts: MAX_CONTACTS, silentSos: u.guardian?.silentSos === true,
    hasDistressPin: typeof sec.get("distressPinHash") === "string", openIncident: visible, emergencyNumbers: numbersFor(cfg, cc) };
});

export const guardian_contactAdd = onCall(SECRETS, async (req) => {
  const { uid } = requireUser(req);
  const { u, cc, cfg } = await guardianUser(uid);
  const { msisdnIn } = await import("../country/local");
  const phone = (await msisdnIn(req.data?.phone, cc)) ?? (await (await import("../domain")).normaliseMsisdn(req.data?.phone));
  const existing = (await contacts(uid).get()).docs.map((d) => ({ phone: String(d.get("phone")) }));
  const relation = String(req.data?.relation ?? "other");
  const p = contactProblem({ name: req.data?.name, phone, relation }, existing, u.msisdn ?? null);
  if (p) throw new HttpsError("invalid-argument", p);
  const ref = contacts(uid).doc();
  await ref.set({ name: String(req.data.name).trim().slice(0, 60), phone, relation, status: "pending", createdAt: FieldValue.serverTimestamp() });
  try { await sendContactCode(uid, u, ref, phone!, cfg); } catch (e) { await ref.delete(); throw e; }
  return { contactId: ref.id, status: "pending", codeMinutes: CONTACT_CODE_MINUTES };
});

export const guardian_contactResend = onCall(SECRETS, async (req) => {
  const { uid } = requireUser(req);
  const { u, cfg } = await guardianUser(uid);
  const ref = contacts(uid).doc(String(req.data?.contactId ?? "x"));
  const c = (await ref.get()).data();
  if (!c) throw new HttpsError("not-found", "Contact not found.");
  if (c.status === "verified") return { status: "verified" };
  await sendContactCode(uid, u, ref, c.phone, cfg);
  return { status: c.status, codeMinutes: CONTACT_CODE_MINUTES };
});

export const guardian_contactVerify = onCall(async (req) => {
  const { uid } = requireUser(req);
  await guardianUser(uid);
  const ref = contacts(uid).doc(String(req.data?.contactId ?? "x"));
  const code = String(req.data?.code ?? "").replace(/\D/g, "");
  return db.runTransaction(async (tx) => {
    const c = (await tx.get(ref)).data();
    if (!c) throw new HttpsError("not-found", "Contact not found.");
    if (c.status === "verified") return { status: "verified" };
    if (!c.codeHash || (c.codeExpiresAt as Timestamp | undefined)?.toMillis()! < Date.now()) throw new HttpsError("deadline-exceeded", "That code has expired. Send a new one.");
    if (Number(c.codeAttempts ?? 0) >= CONTACT_CODE_ATTEMPTS) throw new HttpsError("resource-exhausted", "Too many wrong codes. Send a new one.");
    if (!sameHash(codeHash(ref.id, code), c.codeHash)) {
      tx.update(ref, { codeAttempts: FieldValue.increment(1) });
      return { status: c.status, wrongCode: true, attemptsLeft: CONTACT_CODE_ATTEMPTS - Number(c.codeAttempts ?? 0) - 1 };
    }
    tx.update(ref, { status: "verified", verifiedAt: FieldValue.serverTimestamp(), codeHash: FieldValue.delete(), codeEnc: FieldValue.delete(), codeExpiresAt: FieldValue.delete(), imported: FieldValue.delete() });
    return { status: "verified" };
  }).then((r) => { if ((r as any).wrongCode) throw new HttpsError("invalid-argument", `That code is wrong. ${(r as any).attemptsLeft} attempts left.`); return r; });
});

export const guardian_contactRemove = onCall(async (req) => {
  const { uid } = requireUser(req);
  const ref = contacts(uid).doc(String(req.data?.contactId ?? "x"));
  if (!(await ref.get()).exists) throw new HttpsError("not-found", "Contact not found.");
  await ref.delete();
  return { ok: true };
});

/** Silent SOS preference and the distress PIN (set with the current login PIN; stored hashed, server-only). */
export const guardian_settings = onCall(async (req) => {
  const { uid } = requireUser(req);
  await guardianUser(uid);
  const d = req.data ?? {};
  if (typeof d.silentSos === "boolean") await db.doc(`users/${uid}`).update({ "guardian.silentSos": d.silentSos });
  if (d.distressPin !== undefined || d.clearDistressPin === true) {
    const secRef = db.doc(`users/${uid}/private/security`);
    const sec = (await secRef.get()).data() ?? {};
    if (typeof sec.pinHash !== "string" || !(await bcrypt.compare(String(d.currentPin ?? ""), sec.pinHash))) throw new HttpsError("permission-denied", "Your current PIN is incorrect.");
    if (d.clearDistressPin === true) await secRef.update({ distressPinHash: FieldValue.delete() });
    else {
      const pin = String(d.distressPin);
      const p = distressPinProblem(pin, await bcrypt.compare(pin, sec.pinHash), digitsDifferent(pin, String(d.currentPin)));
      if (p) throw new HttpsError("invalid-argument", p);
      await secRef.update({ distressPinHash: await bcrypt.hash(pin, 12), distressPinSetAt: FieldValue.serverTimestamp() });
    }
    await (await import("../util")).securityEvent(d.clearDistressPin ? "DISTRESS_PIN_CLEARED" : "DISTRESS_PIN_SET", { uid });
  }
  const [u, sec] = await Promise.all([db.doc(`users/${uid}`).get(), db.doc(`users/${uid}/private/security`).get()]);
  return { silentSos: u.get("guardian.silentSos") === true, hasDistressPin: typeof sec.get("distressPinHash") === "string" };
});

/** Login hook (auth_loginWithPin): does this PIN match the account's distress PIN, with Guardian on for the account? */
export async function isDistressPin(uid: string, pin: string, sec: Record<string, any>, user: Record<string, any>): Promise<boolean> {
  if (typeof sec.distressPinHash !== "string") return false;
  if (!guardianOn(await loadGuardian(), String(user.countryCode ?? "ZM"))) return false;
  return bcrypt.compare(pin, sec.distressPinHash);
}

/* ------------------------------------------------------------------ incidents */

async function openIncidentOf(uid: string, role?: string) {
  const mine = await db.collection("sosAlerts").where("uid", "==", uid).where("status", "==", "OPEN").limit(1).get();
  if (!mine.empty) return mine.docs[0];
  if (role === "RIDER") { const r = await db.collection("sosAlerts").where("riderUid", "==", uid).where("status", "==", "OPEN").limit(1).get(); if (!r.empty) return r.docs[0]; }
  return null;
}

const SEVERITY: Record<IncidentKind, number> = { share: 0, journey_check: 0, sos: 1, trip_sos: 1, silent_sos: 2, distress_pin: 3 };

export interface RaiseInput { uid: string; kind: IncidentKind; lat?: number | null; lng?: number | null; accuracy?: number | null; note?: string | null;
  tripId?: string | null; orderId?: string | null; parcelId?: string | null; source: "app" | "login" | "rider_sos" | "trip" }
export interface RaiseResult { incidentId: string; shareUrl: string; mapsUrl: string | null; reused: boolean; contactsNotified: number; contactsVerified: number; kind: IncidentKind }

async function areaOf(lat: number | null, lng: number | null, cc: string) {
  if (lat == null || lng == null) return { cityId: null, zoneId: null, chain: [`country:${cc}`] };
  try {
    const { geoData } = await import("../geozones/store");
    const { resolveZone } = await import("../geozones/core");
    const { areaChain } = await import("../franchise/scope");
    const geo = await geoData();
    const z = resolveZone(geo.index, lat, lng) as any;
    const chain = areaChain(geo as any, { zoneId: z?.zoneId ?? null, cityId: z?.cityId ?? null, countryCode: cc });
    return { cityId: z?.cityId ?? null, zoneId: z?.zoneId ?? null, chain: chain.length ? chain : [`country:${cc}`] };
  } catch { return { cityId: null, zoneId: null, chain: [`country:${cc}`] }; }
}

/** Trip context for SMS and the Command Centre: the passenger or the driver must be on the trip. */
async function tripContext(uid: string, tripId: string | null | undefined) {
  if (!tripId) return null;
  const t = (await db.doc(`trips/${tripId}`).get()).data();
  if (!t || (t.passengerUid !== uid && t.riderUid !== uid)) return null;
  return { id: tripId, passengerUid: t.passengerUid, riderUid: t.riderUid ?? null, driver: t.riderName ?? null, plate: t.plate ?? null, vehicle: t.vehicleLabel ?? null };
}

export async function raiseIncident(i: RaiseInput): Promise<RaiseResult> {
  const cfg = await loadGuardian();
  const uRef = db.doc(`users/${i.uid}`);
  const u = (await uRef.get()).data() ?? {};
  const cc = String(u.countryCode ?? "ZM");
  const at = isLL({ lat: i.lat, lng: i.lng }) ? { lat: Number(i.lat), lng: Number(i.lng) } : null;
  const trip = await tripContext(i.uid, i.tripId);
  const existing = await openIncidentOf(i.uid, u.role);
  let ref: DocumentReference, token: string, reused = false, kind = i.kind;
  if (existing) {
    reused = true; ref = existing.ref; token = existing.get("token");
    const raw = String(existing.get("kind") ?? "sos");
    const curKind = (raw === "SHARE" ? "share" : raw === "SOS" ? "sos" : raw) as IncidentKind;
    kind = (SEVERITY[i.kind] ?? 0) > (SEVERITY[curKind] ?? 0) ? i.kind : curKind;
    await ref.update({ kind, level: levelAfterRaise(kind, Number(existing.get("level") ?? 2)), ...(at ? { lat: at.lat, lng: at.lng, accuracy: i.accuracy ?? null } : {}), ...(trip ? { tripId: trip.id, trip } : {}),
      silent: kind === "silent_sos" || kind === "distress_pin", updatedAt: FieldValue.serverTimestamp(), uid: i.uid });
    await ref.collection("events").add({ type: kind !== curKind ? "upgraded" : "raised_again", kind, by: "user", source: i.source, at: FieldValue.serverTimestamp() });
  } else {
    token = randomBytes(16).toString("base64url");
    ref = db.collection("sosAlerts").doc();
    const area = await areaOf(at?.lat ?? null, at?.lng ?? null, cc);
    await ref.set({
      uid: i.uid, role: u.role ?? null, name: u.fullName ?? "", msisdn: u.msisdn ?? null, countryCode: cc, ...area,
      // Fields the existing rider SOS screens and tracking page read.
      riderUid: u.role === "RIDER" && kind !== "silent_sos" && kind !== "distress_pin" ? i.uid : null, riderName: u.fullName ?? "", riderMsisdn: u.msisdn ?? "", plate: u.vehicleDetails?.plate ?? null,
      kind, silent: kind === "silent_sos" || kind === "distress_pin", level: 2, state: "open", status: "OPEN", token, linkRevoked: false,
      lat: at?.lat ?? null, lng: at?.lng ?? null, accuracy: i.accuracy ?? null, note: String(i.note ?? "").slice(0, 300),
      tripId: trip?.id ?? null, trip, orderId: i.orderId ?? null, parcelId: i.parcelId ?? null, source: i.source,
      contactNotified: false, contactsNotified: 0, smsSent: 0, guardian: true,
      purpose: "Personal safety: locating and helping the person who raised this alert (Data Protection Act 2021).",
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    await ref.collection("events").add({ type: "raised", kind, by: "user", source: i.source, at: FieldValue.serverTimestamp() });
  }
  if (at) await ref.collection("track").add({ lat: at.lat, lng: at.lng, accuracy: i.accuracy ?? null, at: FieldValue.serverTimestamp() });
  const link = `${base()}/s/${token}`;
  const cs = (await contacts(i.uid).where("status", "==", "verified").get()).docs;
  const now = (await ref.get()).data() ?? {};
  // The position saved on the alert is the one every link points at: SMS, share text, live page and Command Centre.
  const maps = mapsLinkOf(now);
  let notified = Number(now.contactsNotified ?? 0);
  if (kind !== "share" && !now.contactNotified) {
    notified = await notifyContacts(ref, i.uid, cs.map((d) => ({ id: d.id, phone: d.get("phone") as string, name: d.get("name") as string })),
      () => sosContactSms(u.fullName || "A SeloNaChipa user", u.msisdn ?? "", link, numbersFor(cfg, cc), trip, maps), cfg, "GUARDIAN_SOS");
    await ref.update({ contactNotified: notified > 0, contactsNotified: notified, contactsGotLocation: notified > 0 && !!maps });
    await db.collection("opsAlerts").add({ type: "GUARDIAN_SOS", kind, uid: i.uid, alertId: ref.id, lat: at?.lat ?? null, lng: at?.lng ?? null, link, countryCode: cc, createdAt: FieldValue.serverTimestamp() });
  }
  return { incidentId: ref.id, shareUrl: link, mapsUrl: maps, reused, contactsNotified: notified, contactsVerified: cs.length, kind };
}

/**
 * Texts each contact once, within the SMS caps (reserved in a transaction before sending). Every attempt is a notice
 * row with the phone masked. Returns how many were sent.
 */
async function notifyContacts(ref: DocumentReference, uid: string, list: { id: string; phone: string; name: string }[], text: (n: number) => string,
  cfg: GuardianConfig, eventType: string): Promise<number> {
  if (!list.length) return 0;
  const day = dayKey();
  const userRef = db.doc(`guardianUsage/u_${uid}_${day}`), platRef = db.doc(`guardianUsage/platform_${day}`);
  const allowed = await db.runTransaction(async (tx) => {
    const [inc, us, pl] = await Promise.all([tx.get(ref), tx.get(userRef), tx.get(platRef)]);
    const n = smsAllowance(cfg, { incident: Number(inc.get("smsSent") ?? 0), userToday: Number(us.get("sms") ?? 0), platformToday: Number(pl.get("sms") ?? 0) }, list.length);
    if (n > 0) {
      tx.update(ref, { smsSent: FieldValue.increment(n) });
      tx.set(userRef, { sms: FieldValue.increment(n), uid, day }, { merge: true });
      tx.set(platRef, { sms: FieldValue.increment(n), day }, { merge: true });
    }
    return n;
  });
  let ok = 0;
  for (const [k, c] of list.entries()) {
    if (k >= allowed) { await ref.collection("notices").add({ contactId: c.id, to: maskPhone(c.phone), ok: false, error: "sms_cap", eventType, at: FieldValue.serverTimestamp() }); continue; }
    const r = await sendSms(c.phone, text(k), { eventType, referenceId: ref.id }).catch((e) => ({ ok: false, provider: "error", error: String(e) }));
    if (r.ok) ok++;
    await ref.collection("notices").add({ contactId: c.id, to: maskPhone(c.phone), ok: r.ok, provider: r.provider ?? null, error: r.ok ? null : (r.error ?? "failed"), eventType, at: FieldValue.serverTimestamp() });
  }
  if (allowed < list.length) logger.warn("guardian sms cap reached", { incident: ref.id, allowed, wanted: list.length });
  return ok;
}

export const guardian_sos = onCall(SECRETS, async (req) => {
  const { uid } = requireUser(req);
  await guardianUser(uid);
  const d = req.data ?? {};
  const kind: IncidentKind = d.kind === "share" ? "share" : d.silent === true ? "silent_sos" : d.tripId ? "trip_sos" : "sos";
  const r = await raiseIncident({ uid, kind, lat: d.lat, lng: d.lng, accuracy: Number(d.accuracy) || null, note: d.note, tripId: d.tripId ?? null,
    orderId: typeof d.orderId === "string" ? d.orderId.slice(0, 40) : null, parcelId: typeof d.parcelId === "string" ? d.parcelId.slice(0, 40) : null, source: d.tripId ? "trip" : "app" });
  // A silent SOS returns nothing that would show on screen.
  if (r.kind === "silent_sos" || r.kind === "distress_pin") return { ok: true };
  return r;
});

/**
 * Contacts were told about an alert raised without a position: once the first position arrives, text them its Maps
 * link (once per alert, within the SMS caps).
 */
async function sendFirstLocation(ref: DocumentReference, who: string) {
  const claimed = await db.runTransaction(async (tx) => {
    const a = (await tx.get(ref)).data();
    if (!a || !a.contactNotified || a.contactsGotLocation || !a.uid || !mapsLinkOf(a)) return null;
    tx.update(ref, { contactsGotLocation: true });
    return a;
  });
  if (!claimed) return;
  const maps = mapsLinkOf(claimed)!, link = `${base()}/s/${claimed.token}`;
  const cs = (await contacts(claimed.uid).where("status", "==", "verified").get()).docs.map((d) => ({ id: d.id, phone: d.get("phone") as string, name: d.get("name") as string }));
  await notifyContacts(ref, claimed.uid, cs, () => sosLocationSms(who, maps, link), await loadGuardian(), "GUARDIAN_SOS_LOCATION");
}

/** Location updates while an incident is open, and "I'm safe" (not for silent / distress incidents). */
export const guardian_sosUpdate = onCall(SECRETS, async (req) => {
  const { uid } = requireUser(req);
  const { u } = await guardianUser(uid);
  const ref = db.doc(`sosAlerts/${String(req.data?.incidentId ?? "x")}`);
  const a = (await ref.get()).data();
  if (!a || (a.uid !== uid && a.riderUid !== uid)) throw new HttpsError("not-found", "Alert not found.");
  if (isLL(req.data)) {
    if (isTerminal(a.state ?? "open")) return { ok: true, closed: true };
    await ref.update({ lat: Number(req.data.lat), lng: Number(req.data.lng), updatedAt: FieldValue.serverTimestamp() });
    await ref.collection("track").add({ lat: Number(req.data.lat), lng: Number(req.data.lng), accuracy: Number(req.data.accuracy) || null, at: FieldValue.serverTimestamp() });
    await sendFirstLocation(ref, u.fullName || "A SeloNaChipa user");
    return { ok: true, mapsUrl: mapsLinkOf(req.data) };
  }
  if (req.data?.safe !== true) throw new HttpsError("invalid-argument", "Nothing to update.");
  if (!deviceMayClose(a.kind)) throw new HttpsError("not-found", "Alert not found.");
  if (isTerminal(a.state ?? "open")) return { ok: true };
  await ref.update({ state: "resolved", resolution: "user_safe", status: legacyStatus("resolved", "user_safe"), closedAt: FieldValue.serverTimestamp(), closedAtMs: Date.now() });
  await ref.collection("events").add({ type: "user_safe", by: "user", at: FieldValue.serverTimestamp() });
  if (a.contactNotified) {
    const cs = (await contacts(uid).where("status", "==", "verified").get()).docs.map((d) => ({ id: d.id, phone: d.get("phone"), name: d.get("name") }));
    await notifyContacts(ref, uid, cs, () => safeContactSms(u.fullName || "The SeloNaChipa user"), await loadGuardian(), "GUARDIAN_SAFE");
  }
  return { ok: true };
});

/**
 * Heartbeat the app sends while Guardian is on (every couple of minutes, app open). It records a position only when
 * the person has an open incident, which is how a silent or distress incident keeps a live location. The reply is
 * the same either way, so the screen never reveals an incident.
 */
export const guardian_ping = onCall(async (req) => {
  const { uid, role } = requireUser(req);
  if (!isLL(req.data)) return { ok: true };
  const open = await openIncidentOf(uid, role);
  if (open && open.get("guardian") === true) {
    await open.ref.update({ lat: Number(req.data.lat), lng: Number(req.data.lng), updatedAt: FieldValue.serverTimestamp() });
    await open.ref.collection("track").add({ lat: Number(req.data.lat), lng: Number(req.data.lng), accuracy: Number(req.data.accuracy) || null, at: FieldValue.serverTimestamp() });
    await sendFirstLocation(open.ref, String(open.get("name") || "A SeloNaChipa user"));
  }
  return { ok: true };
});

/* ------------------------------------------------------------------ Safety Command Centre */

const STAFF = ["operations", "support", "dispatcher"] as const;

async function scopedStaff(req: any) {
  const { requireScopedAdmin } = await import("../franchise/scope");
  return requireScopedAdmin(req, ...STAFF);
}
const chainOf = (a: any): string[] => Array.isArray(a.chain) && a.chain.length ? a.chain : [`country:${a.countryCode ?? "ZM"}`];
const toMs = (t: any) => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : null);

function row(id: string, a: any, cfg: GuardianConfig) {
  const level = (a.level ?? 2) as Level;
  return { id, kind: a.kind === "SOS" ? "sos" : a.kind === "SHARE" ? "share" : a.kind, state: (a.state ?? (a.status === "OPEN" ? "open" : "resolved")) as IncidentState,
    level, levelName: LEVEL_NAMES[level], name: a.name ?? a.riderName ?? "", role: a.role ?? (a.riderUid ? "RIDER" : null), phone: maskPhone(a.msisdn ?? a.riderMsisdn),
    countryCode: a.countryCode ?? "ZM", cityId: a.cityId ?? null, lat: a.lat ?? null, lng: a.lng ?? null, silent: a.silent === true, tripId: a.tripId ?? null, trip: a.trip ?? null,
    assignee: a.assignee ?? null, contactsNotified: a.contactsNotified ?? (a.contactNotified ? 1 : 0), createdAtMs: toMs(a.createdAt), updatedAtMs: toMs(a.updatedAt),
    closedAtMs: a.closedAtMs ?? toMs(a.closedAt), guardian: a.guardian === true,
    emergencyNumbers: level >= 3 ? numbersFor(cfg, a.countryCode) : [] };
}

export const admin_guardian_incidents = onCall(async (req) => {
  const a = await scopedStaff(req);
  const { inScope } = await import("../franchise/scope");
  const cfg = await loadGuardian();
  const open = req.data?.closed !== true;
  const snap = open ? await db.collection("sosAlerts").where("status", "==", "OPEN").orderBy("createdAt", "desc").limit(200).get()
    : await db.collection("sosAlerts").orderBy("createdAt", "desc").limit(200).get();
  const rows = snap.docs.filter((d) => inScope(a.scope, chainOf(d.data()))).map((d) => row(d.id, d.data(), cfg));
  rows.sort((x, y) => (y.level - x.level) || ((y.createdAtMs ?? 0) - (x.createdAtMs ?? 0)));
  return { incidents: rows, on: cfg.enabled, countries: cfg.countries };
});

export const admin_guardian_incident = onCall(async (req) => {
  const a = await scopedStaff(req);
  const { assertInScope } = await import("../franchise/scope");
  const ref = db.doc(`sosAlerts/${String(req.data?.incidentId ?? "x")}`);
  const d = (await ref.get()).data();
  if (!d) throw new HttpsError("not-found", "Incident not found.");
  assertInScope(a.scope, chainOf(d), "this incident");
  const cfg = await loadGuardian();
  const uid = d.uid ?? d.riderUid;
  const [ev, no, tr, cs] = await Promise.all([ref.collection("events").orderBy("at").limit(200).get(), ref.collection("notices").orderBy("at").limit(50).get(),
    ref.collection("track").orderBy("at", "desc").limit(100).get(), uid ? contacts(uid).where("status", "==", "verified").get() : Promise.resolve(null)]);
  let phone = maskPhone(d.msisdn ?? d.riderMsisdn), contactPhones: { name: string; relation: string; phone: string }[] = (cs?.docs ?? []).map((c) => ({ name: c.get("name"), relation: c.get("relation"), phone: maskPhone(c.get("phone")) }));
  if (req.data?.reveal === true) {
    phone = d.msisdn ?? d.riderMsisdn ?? "";
    contactPhones = (cs?.docs ?? []).map((c) => ({ name: c.get("name"), relation: c.get("relation"), phone: c.get("phone") }));
    await audit(a, "guardian.reveal_phone", ref.path, null, { incident: ref.id });
    await ref.collection("events").add({ type: "phone_revealed", by: a.email || a.uid, at: FieldValue.serverTimestamp() });
  }
  return { incident: { ...row(ref.id, d, cfg), phone, note: d.note ?? "", purpose: d.purpose ?? null, shareUrl: `${base()}/s/${d.token}`, linkRevoked: d.linkRevoked === true,
    resolution: d.resolution ?? null, emergencyNumbers: numbersFor(cfg, d.countryCode) },
    events: ev.docs.map((e) => ({ id: e.id, ...e.data(), at: toMs(e.get("at")) })), notices: no.docs.map((n) => ({ ...n.data(), at: toMs(n.get("at")) })),
    track: tr.docs.map((t) => ({ lat: t.get("lat"), lng: t.get("lng"), at: toMs(t.get("at")) })), contacts: contactPhones };
});

export const admin_guardian_act = onCall(async (req) => {
  const a = await scopedStaff(req);
  const { assertInScope } = await import("../franchise/scope");
  const action = String(req.data?.action ?? "") as StaffAction;
  const reason = String(req.data?.reason ?? "").trim().slice(0, 500);
  const assignee = req.data?.assignee ? String(req.data.assignee).slice(0, 120) : undefined;
  const ref = db.doc(`sosAlerts/${String(req.data?.incidentId ?? "x")}`);
  const out = await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (!d) throw new HttpsError("not-found", "Incident not found.");
    assertInScope(a.scope, chainOf(d), "this incident");
    const cur = { state: (d.state ?? (d.status === "OPEN" ? "open" : "resolved")) as IncidentState, level: (d.level ?? 2) as Level };
    const next = staffMove(cur, action, { level: req.data?.level, reason, assignee });
    if (typeof next === "string") throw new HttpsError("failed-precondition", next);
    const upd: Record<string, unknown> = { state: next.state, level: next.level, status: legacyStatus(next.state, action === "false_alarm" ? "false_alarm" : "staff"), updatedAt: FieldValue.serverTimestamp() };
    if (action === "assign") upd.assignee = assignee;
    if (action === "acknowledge") { upd.acknowledgedAt = FieldValue.serverTimestamp(); upd.acknowledgedBy = a.email || a.uid; }
    if (action === "revoke_link") upd.linkRevoked = true;
    if (isTerminal(next.state) && !isTerminal(cur.state)) { upd.closedAt = FieldValue.serverTimestamp(); upd.closedAtMs = Date.now(); upd.closedBy = a.email || a.uid; upd.resolution = action === "false_alarm" ? "false_alarm" : "staff"; upd.resolutionNote = reason; }
    tx.update(ref, upd);
    tx.set(ref.collection("events").doc(), { type: action, from: cur, to: next, reason: reason || null, assignee: assignee ?? null, by: a.email || a.uid, role: a.role, at: FieldValue.serverTimestamp() });
    return { before: cur, after: next };
  });
  await audit(a, `guardian.${action}`, ref.path, out.before, { ...out.after, reason: reason || null });
  return { ok: true, ...out.after };
});

/* ------------------------------------------------------------------ settings, migration, retention */

export const admin_guardian_config = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "support", "compliance");
  const before = await loadGuardian(true);
  const d = req.data ?? {};
  if (!d.set) return { config: before, problems: configProblems(before) };
  let next: GuardianConfig;
  if (a.role === "super_admin") next = mergeConfig({ ...before, ...d.set, sms: { ...before.sms, ...(d.set.sms ?? {}) }, retention: { ...before.retention, ...(d.set.retention ?? {}) },
    emergencyNumbers: d.set.emergencyNumbers ?? before.emergencyNumbers, countries: d.set.countries ?? before.countries });
  else if (a.role === "compliance") next = mergeConfig({ ...before, retention: { ...before.retention, ...(d.set.retention ?? {}) } });
  else throw new HttpsError("permission-denied", "Only a Super Admin changes Guardian settings (compliance: retention).");
  // Recording counsel's decision is what starts purging.
  if (d.confirmRetention === true) {
    const ref = String(d.counselRef ?? "").trim();
    if (ref.length < 3) throw new HttpsError("invalid-argument", "Enter counsel's reference (memo, email or opinion number).");
    next.retention = { ...next.retention, confirmedAt: Date.now(), confirmedBy: a.email || a.uid, counselRef: ref.slice(0, 120) };
  }
  // Each country's switch is a production change: a reason is required to turn one on.
  const turnedOn = Object.entries(next.countries).filter(([cc, on]) => on && !before.countries[cc]).map(([cc]) => cc);
  if ((turnedOn.length || (next.enabled && !before.enabled)) && String(d.confirm ?? "") !== "TURN ON")
    throw new HttpsError("failed-precondition", "Turning Guardian on is a production change. Type TURN ON to confirm.");
  const problems = configProblems(next);
  if (problems.length) throw new HttpsError("invalid-argument", problems[0]);
  await db.doc(CONFIG_REF).set({ ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email || a.uid });
  _clearGuardianCache();
  await audit(a, "guardian.config", CONFIG_REF, before, next);
  return { config: next, problems: [] };
});

/** One-off: each rider's single unverified emergency contact becomes contact #1, marked unverified, and the rider is asked to confirm it. */
export const admin_guardian_importRiderContacts = onCall(async (req) => {
  const a = requireAdmin(req);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Super Admin only.");
  const after = typeof req.data?.after === "string" ? req.data.after : null;
  let q = db.collection("users").where("role", "==", "RIDER").orderBy("__name__").limit(300);
  if (after) q = q.startAfter(after);
  const snap = await q.get();
  let imported = 0;
  for (const d of snap.docs) {
    const ec = d.get("emergencyContact");
    if (!ec?.phone) continue;
    const cs = contacts(d.id);
    if (!(await cs.limit(1).get()).empty) continue;
    await cs.add({ name: String(ec.name ?? "Emergency contact").slice(0, 60), phone: ec.phone, relation: "other", status: "unverified", imported: true, createdAt: FieldValue.serverTimestamp() });
    await notify(d.id, "Confirm your emergency contact", `We've moved ${ec.name ?? "your emergency contact"} into Safety contacts. Send them a code to confirm, or add up to three contacts.`, "GUARDIAN", "selo://guardian").catch(() => undefined);
    imported++;
  }
  await audit(a, "guardian.import_rider_contacts", "users", { after }, { scanned: snap.size, imported });
  return { scanned: snap.size, imported, next: snap.size === 300 ? snap.docs[snap.docs.length - 1].id : null };
});

/** Daily: removes location from incidents closed longer than the retention period (only after counsel's decision is recorded). */
export async function purgeLocations(nowMs = Date.now()): Promise<number> {
  const cfg = await loadGuardian(true);
  const before = locationPurgeBefore(cfg, nowMs);
  if (before == null) return 0;
  const snap = await db.collection("sosAlerts").where("closedAtMs", "<", before).limit(200).get();
  let n = 0;
  for (const d of snap.docs) {
    if (d.get("locationPurgedAt")) continue;
    const tr = await d.ref.collection("track").limit(450).get();
    const b = db.batch();
    tr.docs.forEach((t) => b.delete(t.ref));
    b.update(d.ref, { lat: null, lng: null, accuracy: null, locationPurgedAt: FieldValue.serverTimestamp() });
    b.set(d.ref.collection("events").doc(), { type: "location_purged", by: "retention", days: cfg.retention.locationDays, at: FieldValue.serverTimestamp() });
    await b.commit();
    n++;
  }
  return n;
}
export const guardian_retention = onSchedule({ schedule: "every day 02:17", timeZone: "Africa/Lusaka" }, async () => {
  const n = await purgeLocations();
  if (n) logger.info("guardian retention purged locations", { incidents: n });
});

