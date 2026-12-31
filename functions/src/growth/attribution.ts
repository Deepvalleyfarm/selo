/**
 * Growth Network — referral identity and attribution.
 *
 * A sponsor is attached once, server-side, when a new account is created: from a typed/scanned code, a referral-link
 * token (Play Store install referrer) or a phone-number invite (works on any device the invitee signs up on).
 * growthAttributions/{uid} is created with tx.create, so it can never be changed or replaced by the user afterwards;
 * corrections are an audited admin action (admin.ts). Accounts that existed before signing up can't gain a sponsor.
 */
import { createHash, randomBytes } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError, onRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db, SMS_SECRETS } from "../config";
import { normaliseMsisdn } from "../domain";
import { notify, requireUser } from "../util";
import { normaliseCode } from "./core";
import { C, ensureProfile, growthConfig, growthRoleOf, riskEvent, uidForCode } from "./store";

export const BASE_URL = "https://selonachipa.com";
export const linkFor = (code: string) => `${BASE_URL}/g/${code}`;
const PLAY = "https://play.google.com/store/apps/details?id=selo.Nachipa01";
const hash = (v: string) => createHash("sha256").update(`selo-growth:${v}`).digest("hex").slice(0, 32);

export interface AttachInput { code?: string | null; token?: string | null; campaignId?: string | null; deviceId?: string | null; ip?: string | null; source?: string | null }

/** Record device / network signals (hashed; risk indicators only, never proof). */
export async function recordSignals(uid: string, deviceId?: string | null, ip?: string | null) {
  const upd: Record<string, unknown> = { uid, updatedAt: FieldValue.serverTimestamp() };
  if (deviceId) upd.deviceHashes = FieldValue.arrayUnion(hash(`d:${deviceId}`));
  if (ip) upd.ipHashes = FieldValue.arrayUnion(hash(`i:${ip.split(",")[0].trim()}`));
  if (deviceId || ip) await db.doc(`growthSignals/${uid}`).set(upd, { merge: true });
}

/**
 * Attach the sponsor of a brand-new account. Returns the sponsor uid or null. Never throws for a bad code — a referral
 * must not block a sign-up; problems are recorded instead.
 */
export async function attachSponsor(uid: string, inp: AttachInput): Promise<string | null> {
  const cfg = await growthConfig();
  const user = (await db.doc(`users/${uid}`).get()).data();
  if (!user) return null;
  await ensureProfile(uid, user).catch(() => undefined);
  await recordSignals(uid, inp.deviceId, inp.ip).catch(() => undefined);
  if (!cfg.enabled) return null;
  const created = (user.createdAt as Timestamp | undefined)?.toMillis?.() ?? Date.now();
  if (Date.now() - created > 30 * 60_000) return null; // only at registration

  let sponsor: string | null = null, source = inp.source ?? "code", campaignId = inp.campaignId ?? null, token: string | null = null;
  const code = normaliseCode(inp.code);
  if (code) { const c = await uidForCode(code); if (c && !c.disabled) sponsor = c.uid; else if (c?.disabled) await riskEvent(c.uid, "disabled_link_used", "low", { newUid: uid }); }
  if (!sponsor && inp.token && /^[A-Za-z0-9_-]{10,40}$/.test(inp.token)) {
    const t = await db.doc(`growthClicks/${inp.token}`).get();
    if (t.exists && !t.get("usedBy") && (t.get("expiresAt") as Timestamp).toMillis() > Date.now()) {
      const c = await uidForCode(t.get("code")); if (c && !c.disabled) { sponsor = c.uid; source = "link"; token = inp.token; campaignId = campaignId ?? t.get("campaignId") ?? null; }
    }
  }
  let invite: FirebaseFirestore.DocumentSnapshot | null = null;
  if (!sponsor && user.msisdn) {
    invite = await db.doc(`growthInvites/${user.msisdn}`).get();
    if (invite.exists && (invite.get("expiresAt") as Timestamp).toMillis() > Date.now() && !invite.get("usedBy")) { sponsor = invite.get("sponsorUid"); source = "invite"; campaignId = campaignId ?? invite.get("campaignId") ?? null; }
    else invite = null;
  }
  if (!sponsor) return null;
  if (sponsor === uid) { await riskEvent(uid, "self_referral_attempt", "medium", {}); return null; }
  const sp = await ensureProfile(sponsor).catch(() => null);
  if (!sp || sp.disqualified) return null;
  if ((sp.ancestors ?? []).includes(uid)) { await riskEvent(sponsor, "referral_loop_attempt", "high", { uid }); return null; }

  // Signals: a shared device with the sponsor, or a burst of sign-ups, are risk indicators for review — not a block.
  const [mine, theirs] = await Promise.all([db.doc(`growthSignals/${uid}`).get(), db.doc(`growthSignals/${sponsor}`).get()]);
  const overlap = ((mine.get("deviceHashes") ?? []) as string[]).some((h) => ((theirs.get("deviceHashes") ?? []) as string[]).includes(h));
  if (overlap) await riskEvent(uid, "shared_device_with_sponsor", "medium", { sponsor });
  const day = await db.collection("growthAttributions").where("sponsorUid", "==", sponsor).where("at", ">=", Timestamp.fromMillis(Date.now() - 86_400_000)).count().get()
    .then((r) => r.data().count).catch(() => 0);
  if (day + 1 > cfg.risk.maxSignupsPerSponsorPerDay) await riskEvent(sponsor, "bulk_signups", day + 1 > 3 * cfg.risk.maxSignupsPerSponsorPerDay ? "high" : "medium", { count24h: day + 1 });

  const ancestors = [sponsor, ...((sp.ancestors ?? []) as string[])].slice(0, 3);
  const role = growthRoleOf(user);
  try {
    await db.runTransaction(async (tx) => {
      const a = await tx.get(C.attribution(uid));
      if (a.exists) throw new Error("already_attributed");
      tx.create(C.attribution(uid), { uid, sponsorUid: sponsor, ancestors, source, campaignId, token, code: code || sp.code, role,
        signals: { sharedDeviceWithSponsor: overlap }, at: FieldValue.serverTimestamp() });
      tx.set(C.profile(uid), { sponsorUid: sponsor, ancestors, attributedAt: FieldValue.serverTimestamp(), source }, { merge: true });
      tx.set(C.profile(sponsor), { counts: { direct: FieldValue.increment(1), directByRole: { [role]: FieldValue.increment(1) } } }, { merge: true });
      if (ancestors[1]) tx.set(C.profile(ancestors[1]), { counts: { indirect: FieldValue.increment(1) } }, { merge: true });
      tx.set(db.doc(`users/${uid}`), { referredBy: sponsor }, { merge: true });
      if (token) tx.update(db.doc(`growthClicks/${token}`), { usedBy: uid, usedAt: FieldValue.serverTimestamp() });
      if (invite) tx.update(invite.ref, { usedBy: uid, usedAt: FieldValue.serverTimestamp() });
    });
  } catch (e) { if ((e as Error).message === "already_attributed") return null; throw e; }
  await notify(sponsor, "Someone joined with your invitation", `${String(user.fullName ?? user.storeName ?? "A new member").split(" ")[0]} joined SeloNaChipa as a ${role.toLowerCase()}. Rewards come only from their completed transactions.`,
    "GROWTH", "selo://growth").catch(() => undefined);
  return sponsor;
}

/* ------------------------------------------------------------ links */

/** /g/CODE — landing page: records a click token (passed to the app through the Play Store referrer) and offers to claim by phone. */
export const growth_link = onRequest({ maxInstances: 20 }, async (req, res) => {
  const code = normaliseCode(String(req.path.split("/").filter(Boolean).pop() ?? ""));
  const c = code ? await uidForCode(code).catch(() => null) : null;
  res.set("Cache-Control", "no-store");
  if (!c || c.disabled) { res.status(404).send(page("This invitation link isn't active.", "", "")); return; }
  const token = randomBytes(12).toString("base64url");
  const ip = String(req.headers["x-forwarded-for"] ?? req.ip ?? "");
  await db.doc(`growthClicks/${token}`).set({ code, sponsorUid: c.uid, campaignId: typeof req.query.c === "string" ? req.query.c.slice(0, 40) : null,
    ipHash: hash(`i:${ip.split(",")[0].trim()}`), ua: String(req.headers["user-agent"] ?? "").slice(0, 160), expiresAt: Timestamp.fromMillis(Date.now() + 30 * 86_400_000),
    at: FieldValue.serverTimestamp() });
  await C.profile(c.uid).set({ counts: { clicks: FieldValue.increment(1) } }, { merge: true });
  const play = `${PLAY}&referrer=${encodeURIComponent(`gref=${token}&gcode=${code}`)}`;
  const name = String((await C.profile(c.uid).get()).get("name") ?? "").split(" ")[0];
  res.status(200).send(page(`${name ? `${escapeHtml(name)} invited you` : "You're invited"} to SeloNaChipa`, code, play));
});

/** Invitee claims the invitation with their phone number, so it applies on whichever device they register. */
export const growth_claim = onRequest({ maxInstances: 20, secrets: [...SMS_SECRETS] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send(""); return; }
  const code = normaliseCode(req.body?.code), msisdn = normaliseMsisdn(req.body?.msisdn);
  const c = code ? await uidForCode(code).catch(() => null) : null;
  if (!c || c.disabled || !msisdn) { res.status(400).json({ ok: false, message: "Check the phone number." }); return; }
  const r = await createInvite(c.uid, msisdn, "link_claim");
  res.json({ ok: r.ok, message: r.message });
});

async function createInvite(sponsorUid: string, msisdn: string, source: string, campaignId: string | null = null) {
  if ((await db.doc(`msisdnIndex/${msisdn}`).get()).exists) return { ok: false, message: "This number already has a SeloNaChipa account, so it can't be invited." };
  const ref = db.doc(`growthInvites/${msisdn}`);
  return db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    // First valid invitation wins; nobody can take over someone else's pending invitation.
    if (cur.exists && !cur.get("usedBy") && (cur.get("expiresAt") as Timestamp).toMillis() > Date.now())
      return { ok: cur.get("sponsorUid") === sponsorUid, message: cur.get("sponsorUid") === sponsorUid ? "Already invited." : "This number has already been invited by someone else." };
    tx.set(ref, { msisdn, sponsorUid, source, campaignId, usedBy: null, expiresAt: Timestamp.fromMillis(Date.now() + 30 * 86_400_000), at: FieldValue.serverTimestamp() });
    return { ok: true, message: "Invitation saved. When this number signs up, they'll be linked to you." };
  });
}

/** Invite by phone number from the app (optional SMS with the link). */
export const growth_invite = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const { uid } = requireUser(req);
  const cfg = await growthConfig();
  if (!cfg.enabled) throw new HttpsError("failed-precondition", "The Growth Network is paused.");
  const msisdn = normaliseMsisdn(req.data?.msisdn);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter a valid Zambian mobile number.");
  const p = await ensureProfile(uid);
  if (p.linkDisabled) throw new HttpsError("failed-precondition", "Your invitation link is disabled. Contact support.");
  const since = Timestamp.fromMillis(Date.now() - 86_400_000);
  const today = await db.collection("growthInvites").where("sponsorUid", "==", uid).where("at", ">=", since).count().get().then((r) => r.data().count).catch(() => 0);
  if (today >= 20) throw new HttpsError("resource-exhausted", "You can invite up to 20 numbers a day.");
  const r = await createInvite(uid, msisdn, "phone_invite");
  if (r.ok && req.data?.sendSms === true) {
    const { sendSms } = await import("../sms");
    const me = (await db.doc(`users/${uid}`).get()).data() ?? {};
    // Promotional: it advertises SeloNaChipa, so a number that opted out of promotional SMS never gets one.
    const { optedOut } = await import("../smsPromo/consent"), { smsName } = await import("../smsala/text");
    if (!(await optedOut(msisdn))) await sendSms(msisdn, `${smsName(me.fullName ?? me.storeName ?? "", 60).split(" ")[0] || "A friend"} invited you to SeloNaChipa. Join here: ${linkFor(p.code)} or use code ${p.code} when you sign up.`, { eventType: "FRIEND_INVITE" }).catch(() => undefined);
  }
  await C.profile(uid).set({ counts: { invitations: FieldValue.increment(r.ok ? 1 : 0) } }, { merge: true });
  return r;
});

/** Link, code and share text (the app draws the QR code from the link). */
export async function shareKit(uid: string) {
  const p = await ensureProfile(uid);
  const link = linkFor(p.code);
  const text = `Join me on SeloNaChipa — buy, sell, send parcels and order food in Zambia. Sign up with my link ${link} or code ${p.code}.`;
  return { code: p.code, link, qrText: link, whatsapp: `https://wa.me/?text=${encodeURIComponent(text)}`, shareText: text,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link)}`, linkDisabled: !!p.linkDisabled };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
function page(title: string, code: string, play: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SeloNaChipa invitation</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f7f9;color:#1b1f24;margin:0;padding:24px 16px}main{max-width:440px;margin:0 auto;background:#fff;border-radius:14px;padding:24px;box-shadow:0 1px 3px #0002}
h1{font-size:22px;margin:0 0 8px}.code{font:600 26px ui-monospace,monospace;letter-spacing:3px;background:#eef6f0;color:#0b6b3a;padding:12px;border-radius:10px;text-align:center;margin:16px 0}
a.btn,button{display:block;width:100%;box-sizing:border-box;text-align:center;background:#0b6b3a;color:#fff;border:0;border-radius:10px;padding:14px;font-size:16px;text-decoration:none;margin-top:10px}
input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #c9ced6;border-radius:10px;font-size:16px;margin-top:6px}small{color:#5a6270;display:block;margin-top:14px;line-height:1.5}</style></head>
<body><main><h1>${title}</h1>${code ? `<p>Use this code when you sign up:</p><div class="code">${code}</div><a class="btn" href="${play}">Get the SeloNaChipa app</a>
<p style="margin-top:22px">Signing up on another phone? Save the invitation to your number:</p><form id="f"><input id="m" inputmode="tel" placeholder="097 123 4567" aria-label="Phone number"><button>Save invitation</button></form><p id="r" role="status"></p>
<small>Joining is free. Members earn reward credits only from completed purchases, orders and deliveries in their network — never from sign-ups. Credits are used on SeloNaChipa and can't be cashed out.</small>
<script>document.getElementById('f').onsubmit=async e=>{e.preventDefault();const r=await fetch('/g-claim',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:${JSON.stringify(code)},msisdn:document.getElementById('m').value})}).then(x=>x.json()).catch(()=>({message:'Try again.'}));document.getElementById('r').textContent=r.message}</script>` : ""}</main></body></html>`;
}
