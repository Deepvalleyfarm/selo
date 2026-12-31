/**
 * Promotional SMS campaigns.
 *   smsCampaigns/{id}                      { name, text, audience, status, routing: { airtel, mtn, zamtel, other }, counts, test, … }
 *   smsCampaigns/{id}/recipients/{msisdn}  { state, ref, gateway, … } — the number is the document ID, so nobody is in a campaign twice
 *   smsPromoDays/{YYYY-MM-DD}              { sent } — the daily limit
 *   config/smsPromo                        hours, limits and cost
 * draft → preparing → running ⇄ paused → done | cancelled. The worker claims a small batch in one transaction (which checks
 * the campaign, consent, opt-out and limits again) and only then sends. A claim is never sent twice: if the worker stops in
 * between, those numbers end as "unconfirmed". A campaign keeps the gateway for each
 * network it started with, whatever changes later, and never uses another.
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { db } from "../config";
import { MAX_SMS_LENGTH, gsmLength, gsmParts, networkOf, nonGsm, plainText, zambianMsisdn, type Network } from "../smsala/text";
import { newRef, sendBatch } from "../smsala/messages";
import { sendThrough } from "../rails/sms";
import { getProvider, getProviderAnyStatus, smsRouteFor, smsRoutingMap, type Pick } from "../rails/store";
import { OPT_OUT_LENGTH, hasConsent, marketingRef, optOutText, tokenFor, type Marketing } from "./consent";

const DAY = 86_400_000, WEEK = 7 * DAY, STUCK = 5 * 60_000;
export const MAX_RECIPIENTS = 20_000;

/* ------------------------------------------------------------------ settings */

export interface PromoSettings { startHour: number; endHour: number; dailyLimit: number; weeklyPerCustomer: number; costPerPartNgwee: number | null }
export const DEFAULT_SETTINGS: PromoSettings = { startHour: 8, endHour: 20, dailyLimit: 1000, weeklyPerCustomer: 2, costPerPartNgwee: null };
export const settingsRef = () => db.doc("config/smsPromo");
export const promoSettings = async (): Promise<PromoSettings> => ({ ...DEFAULT_SETTINGS, ...((await settingsRef().get()).data() as Partial<PromoSettings> | undefined) });
export function cleanSettings(d: any): PromoSettings {
  const whole = (v: unknown, min: number, max: number, label: string) => { const n = Number(v); if (v === null || v === "" || !Number.isInteger(n) || n < min || n > max) throw new HttpsError("invalid-argument", `${label} must be a whole number from ${min} to ${max}.`); return n; };
  const startHour = whole(d?.startHour, 0, 23, "Start hour"), endHour = whole(d?.endHour, 1, 24, "End hour");
  if (endHour <= startHour) throw new HttpsError("invalid-argument", "The end hour must be after the start hour.");
  const cost = d?.costPerPartNgwee === null || d?.costPerPartNgwee === undefined || d?.costPerPartNgwee === "" ? null : Number(d.costPerPartNgwee);
  if (cost !== null && !(cost >= 0 && cost <= 100_000)) throw new HttpsError("invalid-argument", "Enter the cost per SMS part, or leave it blank.");
  return { startHour, endHour, dailyLimit: whole(d?.dailyLimit, 0, 1_000_000, "Daily limit"), weeklyPerCustomer: whole(d?.weeklyPerCustomer, 0, 50, "Weekly limit per customer"), costPerPartNgwee: cost };
}
/** Zambia is UTC+2 all year. */
const zambia = (ms: number) => new Date(ms + 2 * 3_600_000);
export const zambiaDay = (ms: number) => zambia(ms).toISOString().slice(0, 10);
export const withinHours = (s: PromoSettings, ms: number) => { const h = zambia(ms).getUTCHours(); return h >= s.startHour && h < s.endHour; };
const dayRef = (ms: number) => db.doc(`smsPromoDays/${zambiaDay(ms)}`);

/* ------------------------------------------------------------------ message */

/** Checks the wording and works out its length with the opt-out link. Nothing is ever cut. */
export function promoMessage(raw: unknown): { text: string; length: number; parts: number } {
  const own = plainText(String(raw ?? "")).trim();
  if (own.length < 5) throw new HttpsError("invalid-argument", "Write the message.");
  // The sender name differs by gateway ("Selo" or "Mabala"), so the text always says who it is from.
  const text = /selo\s?na\s?chipa/i.test(own) ? own : `SeloNaChipa: ${own}`;
  // Messages aren't personalised, and many recipients have no account and so no name: this would be sent as typed.
  if (/[{[<]\s*(?:first|last|full|customer)?[\s_-]*name\s*[}\]>]/i.test(text)) throw new HttpsError("invalid-argument", "Messages can't include each person's name. Write it without one, for example \"Hello from SeloNaChipa\".");
  const odd = nonGsm(text);
  if (odd.length) throw new HttpsError("invalid-argument", `SMS can't carry these characters yet: ${odd.slice(0, 8).join(" ")}. Remove emoji and special letters.`);
  const full = text + optOutText("x".repeat(11)), length = gsmLength(full);
  if (length > MAX_SMS_LENGTH) throw new HttpsError("invalid-argument", `The message is ${length - MAX_SMS_LENGTH} characters too long. The limit is ${MAX_SMS_LENGTH - OPT_OUT_LENGTH}, because every message names SeloNaChipa and ends with the opt-out link.`);
  return { text, length, parts: gsmParts(full) };
}
type Routing = Record<Network, string>;
const hashOf = (text: string, r: Routing) => createHash("sha256").update(`${r.airtel}|${r.mtn}|${r.zamtel}|${text}`).digest("hex").slice(0, 32);

/* ------------------------------------------------------------------ audience */

export interface Audience { mode: "one" | "group"; msisdn?: string; province?: string | null; network?: Network | null; role?: "BUYER" | "SELLER" | null }
export function cleanAudience(a: any): Audience {
  if (a?.mode === "one") { const n = zambianMsisdn(a.msisdn); if (!n) throw new HttpsError("invalid-argument", "Enter an Airtel, MTN or Zamtel number."); return { mode: "one", msisdn: n }; }
  if (a?.mode !== "group") throw new HttpsError("invalid-argument", "Choose one customer or a group.");
  if (a.network && !["airtel", "mtn", "zamtel"].includes(a.network)) throw new HttpsError("invalid-argument", "Unknown network.");
  if (a.role && !["BUYER", "SELLER"].includes(a.role)) throw new HttpsError("invalid-argument", "Choose customers or sellers.");
  return { mode: "group", province: a.province ? String(a.province).trim().slice(0, 60) : null, network: a.network || null, role: a.role || null };
}
export interface Person { msisdn: string; /** null = no account */ uid: string | null }
export interface LeftOut { noConsent: number; optedOut: number; blocked: number; otherGroup: number; noAccount: number }
const words = (v: unknown) => String(v ?? "").toLowerCase().replace(/\bprovince\b/g, "").replace(/[^a-z]/g, "");

type Account = { uid: string; role?: string; province?: string };
interface Standing { state: "none" | "blocked" | "optedOut" | "account"; accounts: Account[] }
/**
 * What the accounts on each number mean for promotional SMS. A number can have several accounts, and the strictest one decides:
 *   blocked   any of them is suspended (or anything else than active or waiting for approval), or the number is registered but
 *             its account is gone: a closed account never counts as "no account"
 *   optedOut  promotions are turned off in the app
 *   none      the number was never registered
 */
export async function standings(numbers: string[]): Promise<Map<string, Standing>> {
  const chunks = Array.from({ length: Math.ceil(numbers.length / 30) }, (_, i) => numbers.slice(i * 30, i * 30 + 30));
  const [found, index] = await Promise.all([
    Promise.all(chunks.map((c) => db.collection("users").where("msisdn", "in", c.map((n) => `+${n}`)).select("msisdn", "province", "role", "accountStatus").get())),
    numbers.length ? db.getAll(...numbers.map((n) => db.doc(`msisdnIndex/+${n}`))) : []]);
  const users = found.flatMap((s) => s.docs), registered = new Set(index.filter((d) => d.exists).map((d) => d.id.slice(1)));
  const profiles = users.length ? await db.getAll(...users.map((u) => db.doc(`growthProfiles/${u.id}`))) : [];
  const out = new Map<string, Standing>(numbers.map((n) => [n, { state: registered.has(n) ? "blocked" : "none", accounts: [] }]));
  const seen = new Set<string>();
  users.forEach((u, i) => {
    const n = String(u.get("msisdn")).slice(1), status = u.get("accountStatus") ?? "ACTIVE", was = seen.has(n) ? out.get(n)! : null; seen.add(n);
    if (was?.state === "blocked" || !(status === "ACTIVE" || String(status).startsWith("PENDING_"))) out.set(n, { state: "blocked", accounts: [] });
    else if (was?.state === "optedOut" || profiles[i].get("promoOptOut") === true) out.set(n, { state: "optedOut", accounts: [] });
    else out.set(n, { state: "account", accounts: [...(was?.accounts ?? []), { uid: u.id, role: u.get("role"), province: u.get("province") }] });
  });
  return out;
}

/** Everyone in the group with recorded consent and no opt-out, with or without an account. Starts from the consent records, so nobody else is ever listed. */
export async function findAudience(a: Audience): Promise<{ people: Person[]; leftOut: LeftOut }> {
  const people: Person[] = [], leftOut: LeftOut = { noConsent: 0, optedOut: 0, blocked: 0, otherGroup: 0, noAccount: 0 };
  const take = async (rows: { msisdn: string; m: Marketing | undefined }[]) => {
    const ok = rows.filter(({ msisdn, m }) => {
      if (a.network && networkOf(msisdn) !== a.network) return false;
      if (hasConsent(m)) return true;
      leftOut[m?.optedOutAtMs ? "optedOut" : "noConsent"]++; return false;
    }).map((r) => r.msisdn);
    const by = await standings(ok);
    for (const n of ok) {
      const s = by.get(n)!;
      if (s.state === "blocked" || s.state === "optedOut") { leftOut[s.state]++; continue; }
      // Province and role are known only from an account.
      if (s.state === "none") { if (a.role || a.province) leftOut.noAccount++; else people.push({ msisdn: n, uid: null }); continue; }
      const match = s.accounts.find((x) => (!a.role || x.role === a.role) && (!a.province || words(x.province) === words(a.province)));
      if (match) people.push({ msisdn: n, uid: match.uid }); else leftOut.otherGroup++;
    }
  };
  if (a.mode === "one") { await take([{ msisdn: a.msisdn!, m: (await marketingRef(a.msisdn!).get()).data() as Marketing | undefined }]); return { people, leftOut }; }
  let last: FirebaseFirestore.QueryDocumentSnapshot | null = null;
  for (;;) {
    let q = db.collection("smsMarketing").where("consentAtMs", ">", 0).orderBy("consentAtMs").limit(600);
    if (last) q = q.startAfter(last);
    const s = await q.get();
    await take(s.docs.map((d) => ({ msisdn: d.id, m: d.data() as Marketing })));
    if (people.length > MAX_RECIPIENTS) throw new HttpsError("failed-precondition", `This group has more than ${MAX_RECIPIENTS} people. Choose a smaller group.`);
    if (s.size < 600) return { people, leftOut };
    last = s.docs[s.size - 1];
  }
}

/* ------------------------------------------------------------------ campaigns */

export const campaignRef = (id: string) => db.doc(`smsCampaigns/${/^[A-Za-z0-9]{10,40}$/.test(id) ? id : "none"}`);
const ZERO = { recipients: 0, accepted: 0, refused: 0, unconfirmed: 0, skipped: 0 };

export async function saveCampaign(d: any, by: string): Promise<string> {
  const name = String(d?.name ?? "").trim().slice(0, 80);
  if (name.length < 3) throw new HttpsError("invalid-argument", "Name the campaign.");
  const m = promoMessage(d?.text), audience = cleanAudience(d?.audience);
  const ref = d?.id ? campaignRef(String(d.id)) : db.collection("smsCampaigns").doc();
  await db.runTransaction(async (tx) => {
    const c = await tx.get(ref);
    if (d?.id && !c.exists) throw new HttpsError("not-found", "Campaign not found.");
    if (c.exists && c.get("status") !== "draft") throw new HttpsError("failed-precondition", "This campaign has started, so it can't be changed.");
    tx.set(ref, { name, text: m.text, parts: m.parts, length: m.length, audience, updatedAtMs: Date.now(), updatedBy: by, ...(c.exists ? {} : { status: "draft", counts: ZERO, createdAtMs: Date.now(), createdBy: by, test: null, tests: 0 }) }, { merge: true });
  });
  return ref.id;
}

const gatewayName = async (id: string) => (id === "env" ? "Beem" : (await getProviderAnyStatus(id))?.name ?? id);
const NET_NAME = { airtel: "Airtel", mtn: "MTN", zamtel: "Zamtel" } as const;
/** "Airtel → Beem, MTN → SMSala, Zamtel → SMSala" */
export const routingText = async (r: Routing) => (await Promise.all((["airtel", "mtn", "zamtel"] as const).map(async (n) => `${NET_NAME[n]} → ${await gatewayName(r[n])}`))).join(", ");

/** One message to the admin's own phone, worded exactly as customers will get it. */
export async function testCampaign(id: string, to: unknown): Promise<{ ok: boolean; error?: string }> {
  const msisdn = zambianMsisdn(to), ref = campaignRef(id);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter your own Airtel, MTN or Zamtel number.");
  const routing = await smsRoutingMap("promotional"), p = (await smsRouteFor(msisdn, "SMS_PROMO")).active;
  const c = await db.runTransaction(async (tx) => {
    const d = await tx.get(ref);
    if (!d.exists) throw new HttpsError("not-found", "Campaign not found.");
    if (d.get("status") !== "draft") throw new HttpsError("failed-precondition", "Only a draft can be tested.");
    if ((d.get("tests") ?? 0) >= 10) throw new HttpsError("resource-exhausted", "This draft has had 10 tests. Make a new campaign to test again.");
    tx.update(ref, { tests: FieldValue.increment(1) });
    return d.data()!;
  });
  const m = (await marketingRef(msisdn).get()).data() as Marketing | undefined;
  if (m?.optedOutAtMs && !hasConsent(m)) throw new HttpsError("failed-precondition", "This number has opted out of promotional SMS. Use another one of your own.");
  const r = await sendThrough(p, { to: msisdn, text: c.text + optOutText(await tokenFor(msisdn)), eventType: "SMS_PROMO", referenceId: id });
  await ref.update({ test: { hash: hashOf(c.text, routing), atMs: Date.now(), ok: r.ok, to: `…${msisdn.slice(-3)}`, error: r.ok ? null : r.error ?? "not accepted" } });
  return { ok: r.ok, ...(r.ok ? {} : { error: r.unconfirmed ? "Not confirmed. Check your phone." : r.error }) };
}

export const confirmText = (count: number) => `SEND ${count}`;
/** Freezes the audience and starts sending. The typed confirmation carries the recipient count, so a changed group is noticed. */
export async function startCampaign(id: string, typed: unknown, by: string): Promise<{ recipients: number }> {
  const ref = campaignRef(id), routing = await smsRoutingMap("promotional");
  const c = (await ref.get()).data();
  if (!c) throw new HttpsError("not-found", "Campaign not found.");
  const startable = (x: any) => x.status === "draft" || (x.status === "preparing" && Date.now() - x.preparingAtMs > 10 * 60_000);
  if (!startable(c)) throw new HttpsError("failed-precondition", "This campaign has already started.");
  promoMessage(c.text);
  if (!c.test?.ok || c.test.hash !== hashOf(c.text, routing) || Date.now() - c.test.atMs > DAY) throw new HttpsError("failed-precondition", "Send yourself a test of this exact message with the current gateways first (within 24 hours).");
  const { people } = await findAudience(c.audience);
  if (!people.length) throw new HttpsError("failed-precondition", "Nobody in this group has agreed to promotional SMS.");
  if (String(typed ?? "").trim().toUpperCase() !== confirmText(people.length)) throw new HttpsError("failed-precondition", `This will go to ${people.length} ${people.length === 1 ? "person" : "people"}. Type ${confirmText(people.length)} to confirm.`);
  const run = Date.now(), gateway = await routingText(routing);
  await db.runTransaction(async (tx) => {
    const x = (await tx.get(ref)).data()!;
    if (!startable(x) || x.text !== c.text || JSON.stringify(x.audience) !== JSON.stringify(c.audience)) throw new HttpsError("aborted", "The campaign changed. Check it and try again.");
    tx.update(ref, { status: "preparing", preparingAtMs: run, routing, gateway, startedBy: by });
  });
  // An earlier start that stopped half-way may have left people who no longer qualify.
  const old = await ref.collection("recipients").select().get(), keep = new Set(people.map((x) => x.msisdn));
  const w = db.bulkWriter();
  for (const d of old.docs) if (!keep.has(d.id)) void w.delete(d.ref);
  for (const x of people) void w.set(ref.collection("recipients").doc(x.msisdn), { uid: x.uid, network: networkOf(x.msisdn), gateway: routing[networkOf(x.msisdn)], state: "pending" });
  await w.close();
  await db.runTransaction(async (tx) => {
    const x = (await tx.get(ref)).data()!;
    if (x.status !== "preparing" || x.preparingAtMs !== run) throw new HttpsError("aborted", "The campaign was cancelled.");
    tx.update(ref, { status: "running", startedAtMs: Date.now(), counts: { ...ZERO, recipients: people.length }, note: null });
  });
  return { recipients: people.length };
}

export async function controlCampaign(id: string, action: "pause" | "resume" | "cancel"): Promise<string> {
  const ref = campaignRef(id);
  return db.runTransaction(async (tx) => {
    const c = (await tx.get(ref)).data();
    if (!c) throw new HttpsError("not-found", "Campaign not found.");
    const from = { pause: ["running"], resume: ["paused"], cancel: ["draft", "preparing", "running", "paused"] }[action];
    if (!from.includes(c.status)) throw new HttpsError("failed-precondition", `This campaign is ${c.status}.`);
    const status = action === "pause" ? "paused" : action === "resume" ? "running" : "cancelled";
    tx.update(ref, { status, note: null, [`${status}AtMs`]: Date.now() });
    return status;
  });
}

/* ------------------------------------------------------------------ worker */

type Claim = { msisdn: string; ref: string; token: string };
type Claimed = { stop?: "status" | "daily" | "empty"; claims: Claim[] };

/** Claims the next few people. Everything that can change is read again here, just before the send: accounts first, then consent, opt-out and limits in the transaction. */
async function claim(cref: FirebaseFirestore.DocumentReference, gateway: string, size: number, s: PromoSettings, now: number): Promise<Claimed> {
  const next = (await cref.collection("recipients").where("state", "==", "pending").where("gateway", "==", gateway).limit(size).get()).docs;
  if (!next.length) return { stop: "empty", claims: [] };
  const tokens = new Map<string, string>();
  for (const d of next) tokens.set(d.id, await tokenFor(d.id));
  const standing = await standings(next.map((d) => d.id));
  return db.runTransaction(async (tx) => {
    const [c, day, ...rest] = await tx.getAll(cref, dayRef(now), ...next.map((d) => d.ref), ...next.map((d) => marketingRef(d.id)));
    if (c.get("status") !== "running") return { stop: "status", claims: [] };
    let left = s.dailyLimit - Number(day.get("sent") ?? 0), skipped = 0;
    const claims: Claim[] = [];
    for (let i = 0; i < next.length; i++) {
      const r = rest[i], m = rest[next.length + i].data() as Marketing | undefined, account = standing.get(r.id)!.state;
      if (r.get("state") !== "pending") continue;
      const recent = (m?.recentSends ?? []).filter((t) => t > now - WEEK);
      const why = !hasConsent(m) || account === "optedOut" ? "no consent or opted out" : account === "blocked" ? "account suspended or closed" : recent.length >= s.weeklyPerCustomer ? "weekly limit reached" : null;
      if (why) { tx.update(r.ref, { state: "skipped", reason: why, atMs: now }); skipped++; continue; }
      if (left <= 0) continue;
      left--;
      const ref = newRef();
      tx.update(r.ref, { state: "sending", ref, atMs: now });
      tx.update(rest[next.length + i].ref, { recentSends: [...recent, now] });
      claims.push({ msisdn: r.id, ref, token: tokens.get(r.id)! });
    }
    if (claims.length) tx.set(day.ref, { sent: FieldValue.increment(claims.length) }, { merge: true });
    if (skipped) tx.update(cref, { "counts.skipped": FieldValue.increment(skipped) });
    return { claims, ...(left <= 0 && !claims.length && !skipped ? { stop: "daily" as const } : {}) };
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Sends one claimed batch and saves the outcome. Returns a reason to pause, or null. */
async function deliver(cref: FirebaseFirestore.DocumentReference, c: FirebaseFirestore.DocumentData, p: Pick, claims: Claim[], claimedAt: number, gap: number): Promise<string | null> {
  const out = new Map<string, { state: "accepted" | "rejected" | "unconfirmed"; error?: string }>();
  if (p !== "env" && p.type === "smsala") {
    for (const [k, v] of await sendBatch(p, claims.map((x) => ({ ref: x.ref, to: x.msisdn, text: c.text + optOutText(x.token), type: "1", eventType: "SMS_PROMO", referenceId: cref.id, campaignId: cref.id })))) out.set(k, v);
  } else for (const x of claims) {
    const r = await sendThrough(p, { to: x.msisdn, text: c.text + optOutText(x.token), eventType: "SMS_PROMO", referenceId: cref.id });
    out.set(x.ref, { state: r.ok ? "accepted" : r.unconfirmed ? "unconfirmed" : "rejected", error: r.error });
    await sleep(gap);
  }
  const all = claims.map((x) => out.get(x.ref) ?? { state: "unconfirmed" as const, error: "no answer" });
  const n = (s: string) => all.filter((o) => o.state === s).length;
  // The gateway refused the whole request (a wrong token, no credit): nobody got it, so these people wait for a resume.
  const refusedAll = claims.length >= 5 && n("rejected") === claims.length && new Set(all.map((o) => o.error)).size === 1;
  const w = db.batch();
  claims.forEach((x, i) => {
    const o = all[i];
    w.update(cref.collection("recipients").doc(x.msisdn), refusedAll ? { state: "pending", ref: null } : { state: o.state === "rejected" ? "refused" : o.state, error: o.error ?? null });
    if (o.state === "rejected") w.update(marketingRef(x.msisdn), { recentSends: FieldValue.arrayRemove(claimedAt) });
  });
  if (n("rejected")) w.set(dayRef(claimedAt), { sent: FieldValue.increment(-n("rejected")) }, { merge: true });
  if (!refusedAll) w.update(cref, { "counts.accepted": FieldValue.increment(n("accepted")), "counts.refused": FieldValue.increment(n("rejected")), "counts.unconfirmed": FieldValue.increment(n("unconfirmed")) });
  await w.commit();
  if (refusedAll) return `The gateway refused a whole batch: ${all[0].error ?? "no reason given"}`;
  if (claims.length >= 5 && n("unconfirmed") === claims.length) return "The gateway didn't confirm a whole batch. Check delivery before you resume.";
  return null;
}

const pauseFor = (cref: FirebaseFirestore.DocumentReference, note: string) => db.runTransaction(async (tx) => {
  if ((await tx.get(cref)).get("status") === "running") tx.update(cref, { status: "paused", note: note.slice(0, 200), pausedAtMs: Date.now() });
});

/** One worker run: sends from running campaigns, oldest first, until the time budget ends. */
export async function sendDueCampaigns(o: { now?: () => number; budgetMs?: number; pause?: (ms: number) => Promise<unknown> } = {}): Promise<{ accepted: number }> {
  const now = o.now ?? Date.now, wait = o.pause ?? sleep, end = Date.now() + (o.budgetMs ?? 35_000);
  let accepted = 0;
  const live = (await db.collection("smsCampaigns").where("status", "in", ["running", "paused", "cancelled"]).get()).docs.sort((a, b) => (a.get("startedAtMs") ?? 0) - (b.get("startedAtMs") ?? 0));
  for (const d of live) {
    // Claims left behind by a run that stopped: they may have gone, so they are never sent again.
    if (d.get("status") === "cancelled" && now() - (d.get("cancelledAtMs") ?? 0) > DAY) continue;
    const stuck = (await d.ref.collection("recipients").where("state", "==", "sending").limit(200).get()).docs.filter((r) => now() - r.get("atMs") > STUCK);
    if (stuck.length) { const w = db.batch(); for (const r of stuck) w.update(r.ref, { state: "unconfirmed", error: "The sender stopped before the answer was saved" }); w.update(d.ref, { "counts.unconfirmed": FieldValue.increment(stuck.length) }); await w.commit(); }
  }
  campaigns: for (const d of live.filter((x) => x.get("status") === "running")) {
    const c = d.data();
    for (const gateway of new Set(Object.values(c.routing as Routing))) {
      const p: Pick | null = gateway === "env" ? "env" : await getProvider(gateway);
      const cfg = !p || p === "env" ? {} : p.config, rate = Math.min(20, Math.max(0.1, Number(cfg.ratePerSecond) || 2)), gap = 1000 / rate;
      const size = p && p !== "env" && p.type === "smsala" ? Math.min(100, Math.max(1, Math.floor(Number(cfg.batchSize) || 50))) : 10;
      for (;;) {
        if (Date.now() >= end) return { accepted };
        const s = await promoSettings();
        if (!withinHours(s, now())) return { accepted };
        if (!p) {
          if ((await d.ref.collection("recipients").where("state", "==", "pending").where("gateway", "==", gateway).limit(1).get()).empty) break;
          await pauseFor(d.ref, "A gateway this campaign started with is switched off."); continue campaigns;
        }
        const at = now(), got = await claim(d.ref, gateway, size, s, at);
        if (got.stop === "daily") return { accepted };
        if (got.stop === "status") continue campaigns;
        if (got.stop === "empty") break; // this gateway's share is finished
        if (!got.claims.length) continue;
        const problem = await deliver(d.ref, c, p, got.claims, at, gap);
        accepted += got.claims.length;
        if (problem) { logger.warn("sms campaign paused", { id: d.id, problem }); await pauseFor(d.ref, problem); continue campaigns; }
        await wait(gap);
      }
    }
    await db.runTransaction(async (tx) => {
      const x = await tx.get(d.ref), open = await tx.get(d.ref.collection("recipients").where("state", "in", ["pending", "sending"]).limit(1));
      if (x.get("status") === "running" && open.empty) tx.update(d.ref, { status: "done", doneAtMs: now() });
    });
  }
  return { accepted };
}

/** Delivery so far, from the message records. "reported" is how many went through a gateway that reports delivery; null = none did. */
export async function campaignDelivery(id: string): Promise<{ delivered: number; failed: number; reported: number } | null> {
  const all = db.collection("smsMessages").where("campaignId", "==", id), n = async (q: FirebaseFirestore.Query) => (await q.count().get()).data().count;
  const [reported, delivered, failed] = await Promise.all([n(all.where("state", "in", ["accepted", "unconfirmed", "delivered", "failed"])), n(all.where("state", "==", "delivered")), n(all.where("state", "==", "failed"))]);
  return reported ? { reported, delivered, failed } : null;
}
