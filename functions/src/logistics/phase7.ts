/**
 * Logistics Phase 7 (follows Phases 3–6, docs/LOGISTICS.md): contract pricing, recurring collections, returns and claims.
 * Everything books through the existing shipment core (createOrgShipment → createParcelFor): same quote, escrow,
 * dispatch, delivery code, tracking and refunds. Rules are in phase7-rules.ts (unit-tested).
 *
 *   logisticsContracts/{orgId}            contract terms (finance / Super Admin), applied to every booking of the org
 *   recurringCollections/{id}             schedules (+ /runs/{slot}); booked on the postpaid account only
 *   logisticsClaims/{id}                  lost / damaged / late claims, reviewed by operations, settled by finance
 */
import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { db, LIPILA_API_KEY, MAPS_API_KEY, SMS_SECRETS } from "../config";
import { audit, notify, requireAdmin, str } from "../util";
import { lgCan, type LgMember } from "./model";
import { formatMoney } from "../country/commerce";
import { lgAudit, requireLogistics } from "./orgs";
import {
  applyContract, cadenceProblems, claimPhotoProblem, contractActive, canMoveClaim, claimCap, claimProblem, contractProblems, nextOccurrence, RECURRING_MAX_FAILURES, returnProblem,
  type Cadence, type ClaimStatus, type ClaimType, type FeeQuote, type LogisticsContract,
} from "./phase7-rules";

const SECRETS = [...SMS_SECRETS, LIPILA_API_KEY, MAPS_API_KEY];
const ms = (t: any): number | null => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : null);
/** Local time offset of an organisation's country (Lusaka when not set or not operating). */
async function orgOffset(org: any, at = Date.now()) {
  const { localContext, tzOffsetMs } = await import("../country/local");
  const tz = (await localContext(String(org?.countryCode ?? "ZM")).catch(() => null))?.timezone ?? "Africa/Lusaka";
  return tzOffsetMs(tz, at);
}

/* ------------------------------------------------------------------ contract pricing */

let contractCache: { at: number; byOrg: Map<string, LogisticsContract | null> } = { at: 0, byOrg: new Map() };
export const _clearContractCache = () => { contractCache = { at: 0, byOrg: new Map() }; };
async function contractOf(orgId: string): Promise<LogisticsContract | null> {
  if (Date.now() - contractCache.at > 60_000) contractCache = { at: Date.now(), byOrg: new Map() };
  if (!contractCache.byOrg.has(orgId)) contractCache.byOrg.set(orgId, ((await db.doc(`logisticsContracts/${orgId}`).get()).data() as LogisticsContract | undefined) ?? null);
  return contractCache.byOrg.get(orgId)!;
}
/** The organisation's contract applied to a quote (service fee only; delivery and insurance unchanged). */
export async function withContract<Q extends FeeQuote>(orgId: string, q: Q) { return applyContract(q, await contractOf(orgId), Date.now()); }

export const admin_logisticsContract_save = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const orgId = str(req.data?.orgId, "organisation", 60);
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!org || !["corporate", "courier"].includes(org.kind)) throw new HttpsError("not-found", "Logistics account not found.");
  const d = req.data ?? {};
  const c: LogisticsContract = {
    status: d.status === "ended" ? "ended" : "active", sendingDiscountPct: Number(d.sendingDiscountPct ?? 0),
    fixedSendingNgwee: d.fixedSendingNgwee === "" || d.fixedSendingNgwee == null ? null : Number(d.fixedSendingNgwee),
    validFromMs: Number(d.validFromMs), validToMs: d.validToMs === "" || d.validToMs == null ? null : Number(d.validToMs),
    reference: String(d.reference ?? "").trim().slice(0, 80), notes: String(d.notes ?? "").slice(0, 300),
  };
  const problems = contractProblems(c);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const reason = String(d.reason ?? "").trim();
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason (kept in the audit log).");
  const ref = db.doc(`logisticsContracts/${orgId}`), before = (await ref.get()).data() ?? null;
  await ref.set({ ...c, orgId, orgName: org.tradingName ?? org.name ?? "", updatedBy: a.email, updatedAtMs: Date.now() });
  _clearContractCache();
  await audit(a, "logistics.contract_save", ref.path, before, { ...c, reason }, req.rawRequest?.ip);
  await lgAudit(orgId, a.uid, "contract.updated", before, c);
  return { ok: true };
});

export const admin_logisticsContracts = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "analyst");
  const s = await db.collection("logisticsContracts").limit(500).get();
  return { contracts: s.docs.map((d) => ({ orgId: d.id, ...d.data(), activeNow: contractActive(d.data() as LogisticsContract, Date.now()) })) };
});

/** The organisation's own view of its contract (billing or reports permission). */
export const logistics_contract = onCall(async (req) => {
  const { m, orgId } = await requireLogistics(req, req.data?.orgId, undefined, false);
  if (!lgCan(m, "billing.view") && !lgCan(m, "reports.view")) throw new HttpsError("permission-denied", "You don't have access to billing.");
  const c = await contractOf(orgId);
  return { contract: c ? { ...c, activeNow: contractActive(c, Date.now()) } : null };
});

/* ------------------------------------------------------------------ recurring collections */

function cadenceOf(v: any): Cadence {
  const c: Cadence = { type: v?.type === "weekly" ? "weekly" : "daily", time: String(v?.time ?? ""), ...(v?.type === "weekly" ? { days: [...new Set(((v?.days ?? []) as unknown[]).map(Number))].sort() } : {}) };
  const p = cadenceProblems(c);
  if (p.length) throw new HttpsError("invalid-argument", p.join(" "));
  return c;
}

/** Create or update a schedule. Booked on the postpaid account only (no payment prompt can wait for a person). */
export const logistics_recurringSave = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, "shipments.book");
  if ((m as any).requireApproval || ((m as any).approvalLimitNgwee ?? null) === 0)
    throw new HttpsError("permission-denied", "Your bookings need approval, so you can't set up recurring collections. Ask a manager.");
  const acct = (await db.doc(`postpaidAccounts/${orgId}`).get()).data();
  if (acct?.status !== "active") throw new HttpsError("failed-precondition", "Recurring collections are charged to the postpaid account. Apply for one under Billing first.");
  const { resolveInput, quoteFor } = await import("./shipments");
  const { input, pickup } = await resolveInput(orgId, m, org, { ...(req.data?.shipment ?? {}), payment: "account" });
  if (input.intertown?.routeId) throw new HttpsError("invalid-argument", "Recurring collections are for deliveries within a city.");
  const q = await withContract(orgId, await quoteFor(pickup, input, org.countryCode)); // validates addresses and weight now, not at the first run
  const cadence = cadenceOf(req.data?.cadence);
  const id = typeof req.data?.id === "string" && req.data.id ? str(req.data.id, "schedule", 40) : `rec_${createHash("sha256").update(`${orgId}|${uid}|${Date.now()}`).digest("hex").slice(0, 16)}`;
  const ref = db.doc(`recurringCollections/${id}`), cur = (await ref.get()).data();
  if (cur && cur.orgId !== orgId) throw new HttpsError("not-found", "Schedule not found.");
  const label = String(req.data?.label ?? "").trim().slice(0, 60) || `${input.receiver?.name ?? "Collection"}`;
  const next = nextOccurrence(cadence, Date.now() + 30 * 60_000, await orgOffset(org)); // never sooner than 30 minutes from now
  await ref.set({ orgId, label, cadence, currency: q.currency ?? "ZMW", input: { ...input, pickup, payment: "account" }, estimateNgwee: q.totalNgwee, status: "active", nextRunAtMs: next,
    failures: 0, lastError: null, createdBy: cur?.createdBy ?? uid, updatedBy: uid, updatedAt: FieldValue.serverTimestamp(), ...(cur ? {} : { createdAt: FieldValue.serverTimestamp(), runs: 0 }) }, { merge: true });
  await lgAudit(orgId, uid, cur ? "recurring.updated" : "recurring.created", cur ? { cadence: cur.cadence, status: cur.status } : null, { id, cadence, estimateNgwee: q.totalNgwee });
  return { id, nextRunAtMs: next, estimateNgwee: q.totalNgwee };
});

export const logistics_recurringList = onCall(async (req) => {
  const { orgId, m } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const s = await db.collection("recurringCollections").where("orgId", "==", orgId).limit(200).get();
  const mine = (d: FirebaseFirestore.DocumentSnapshot) => lgCan(m, "shipments.view_all") || d.get("createdBy") === m.uid;
  return { schedules: s.docs.filter(mine).map((d) => ({ id: d.id, label: d.get("label"), cadence: d.get("cadence"), status: d.get("status"), nextRunAtMs: d.get("nextRunAtMs") ?? null,
    lastRunAtMs: d.get("lastRunAtMs") ?? null, lastParcelId: d.get("lastParcelId") ?? null, runs: d.get("runs") ?? 0, failures: d.get("failures") ?? 0, lastError: d.get("lastError") ?? null,
    estimateNgwee: d.get("estimateNgwee") ?? 0, to: d.get("input.dropoff.label") ?? d.get("input.dropoff.address") ?? null, receiver: d.get("input.receiver.name") ?? null })) };
});

export const logistics_recurringSetStatus = onCall(async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, "shipments.book");
  const ref = db.doc(`recurringCollections/${str(req.data?.id, "schedule", 40)}`), s = (await ref.get()).data();
  if (!s || s.orgId !== orgId || (!lgCan(m, "shipments.view_all") && s.createdBy !== uid)) throw new HttpsError("not-found", "Schedule not found.");
  const to = String(req.data?.status ?? "");
  if (!["active", "paused", "cancelled"].includes(to)) throw new HttpsError("invalid-argument", "Choose active, paused or cancelled.");
  if (s.status === "cancelled") throw new HttpsError("failed-precondition", "This schedule was cancelled. Create a new one.");
  await ref.update({ status: to, failures: to === "active" ? 0 : s.failures ?? 0, nextRunAtMs: to === "active" ? nextOccurrence(s.cadence, Date.now() + 30 * 60_000, await orgOffset(org)) : s.nextRunAtMs ?? null, updatedBy: uid, updatedAt: FieldValue.serverTimestamp() });
  await lgAudit(orgId, uid, `recurring.${to}`, { status: s.status }, { status: to });
  return { ok: true };
});

/** Run one due schedule. The slot id makes it idempotent: a retried run never books twice. Exported for tests. */
export async function runRecurring(id: string, now = Date.now()) {
  const ref = db.doc(`recurringCollections/${id}`), s = (await ref.get()).data();
  if (!s || s.status !== "active" || (s.nextRunAtMs ?? Infinity) > now) return { skipped: true as const };
  const slot = new Date(s.nextRunAtMs).toISOString();
  const runRef = ref.collection("runs").doc(slot.replace(/[:.]/g, "-"));
  const org = (await db.doc(`orgs/${s.orgId}`).get()).data();
  const next = nextOccurrence(s.cadence, Math.max(now, s.nextRunAtMs), await orgOffset(org, now));
  try {
    if (!org || org.status !== "active") throw new HttpsError("failed-precondition", "The account isn't active.");
    const member = (await db.doc(`orgMembers/${s.orgId}_${s.createdBy}`).get()).data() as LgMember | undefined;
    if (!member || member.status !== "active" || !lgCan(member, "shipments.book")) throw new HttpsError("failed-precondition", "The person who set this up can no longer book.");
    const site = s.input.siteId ? (await db.doc(`orgs/${s.orgId}/branches/${s.input.siteId}`).get()).data() : null;
    const { createOrgShipment, pclFrom } = await import("./shipments");
    const out = await createOrgShipment(s.orgId, org, s.createdBy, { ...s.input, scheduledFor: null, payment: "account" }, s.input.pickup, site, pclFrom(`rec|${id}|${slot}`));
    await db.doc(`parcels/${out.parcelId}`).set({ recurringId: id }, { merge: true });
    await runRef.set({ slot, ok: true, parcelId: out.parcelId, totalNgwee: out.payableNgwee, at: FieldValue.serverTimestamp() });
    await ref.update({ nextRunAtMs: next, lastRunAtMs: now, lastParcelId: out.parcelId, runs: FieldValue.increment(out.duplicate ? 0 : 1), failures: 0, lastError: null });
    return { parcelId: out.parcelId, duplicate: out.duplicate };
  } catch (e) {
    const msg = String((e as Error).message ?? e).slice(0, 200);
    const failures = (s.failures ?? 0) + 1;
    const pause = failures >= RECURRING_MAX_FAILURES;
    await runRef.set({ slot, ok: false, error: msg, at: FieldValue.serverTimestamp() });
    await ref.update({ nextRunAtMs: next, lastRunAtMs: now, failures, lastError: msg, ...(pause ? { status: "paused", pausedReason: "Paused after repeated failures" } : {}) });
    await notify(s.createdBy, pause ? "Recurring collection paused" : "Recurring collection not booked", `${s.label}: ${msg}${pause ? " It is paused until you fix it and resume it." : ""}`, "RECURRING_COLLECTION").catch(() => undefined);
    logger.warn("recurring collection failed", id, msg);
    return { error: msg, paused: pause };
  }
}

export const scheduled_recurringCollections = onSchedule({ schedule: "every 15 minutes", timeZone: "Africa/Lusaka", timeoutSeconds: 540, secrets: SECRETS }, async () => {
  const due = await db.collection("recurringCollections").where("status", "==", "active").where("nextRunAtMs", "<=", Date.now()).limit(200).get();
  for (const d of due.docs) await runRecurring(d.id).catch((e) => logger.error("recurring run", d.id, String(e)));
});

/* ------------------------------------------------------------------ returns */

/** Book a return of a delivered (or failed) shipment back to where it was collected. Idempotent per shipment. */
export const logistics_requestReturn = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, "shipments.book");
  const parcelId = str(req.data?.parcelId, "shipment", 20);
  const p = (await db.doc(`parcels/${parcelId}`).get()).data();
  if (!p) throw new HttpsError("not-found", "Shipment not found.");
  const problem = returnProblem({ ...p, status: p.status, deliveredAtMs: ms(p.timeline?.DELIVERED) ?? ms(p.deliveredAt) } as any, orgId, Date.now());
  if (problem) throw new HttpsError("failed-precondition", problem);
  const { canSeeShipment } = await import("./model");
  if (!canSeeShipment(m, p as any)) throw new HttpsError("not-found", "Shipment not found.");
  const payment = req.data?.payment === "mobile_money" ? "mobile_money" : "account";
  const { msisdnIn } = await import("../country/local");
  const pcc = String(p.countryCode ?? "ZM");
  const wallet = payment === "mobile_money" ? await msisdnIn(req.data?.walletMsisdn, pcc) : null;
  if (payment === "mobile_money" && !wallet) throw new HttpsError("invalid-argument", "Choose a mobile money number to pay with.");
  const site = p.siteId ? (await db.doc(`orgs/${orgId}/branches/${p.siteId}`).get()).data() : null;
  const booker = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const back = (await msisdnIn(site?.contactPhone, pcc)) ?? (await msisdnIn(p.senderMsisdn, pcc)) ?? booker.msisdn;
  if (!back) throw new HttpsError("failed-precondition", "Add a contact phone to the collection site so the return's delivery code can be sent.");
  const { createOrgShipment, pclFrom } = await import("./shipments");
  const input = { siteId: p.siteId ?? null, departmentId: p.departmentId ?? null, dropoff: p.pickup, receiver: { name: site?.name ?? org.tradingName ?? org.name, msisdn: back },
    weightBand: p.weightBand, description: `Return of ${parcelId}: ${String(p.description ?? "").slice(0, 150)}`, instructions: String(req.data?.reason ?? "").slice(0, 200),
    reference: p.reference ?? null, declaredValueNgwee: p.declaredValueNgwee ?? 0, payment, walletMsisdn: wallet ?? undefined } as any;
  const out = await createOrgShipment(orgId, org, uid, input, p.dropoff, site, pclFrom(`ret|${parcelId}`));
  await Promise.all([db.doc(`parcels/${out.parcelId}`).set({ returnOf: parcelId }, { merge: true }), db.doc(`parcels/${parcelId}`).set({ returnParcelId: out.parcelId }, { merge: true })]);
  if (!out.duplicate) await lgAudit(orgId, uid, "shipment.return_booked", null, { parcelId, returnParcelId: out.parcelId, payment, totalNgwee: out.payableNgwee });
  return { ...out, returnOf: parcelId };
});

/* ------------------------------------------------------------------ claims */

export const logistics_claimSubmit = onCall(async (req) => {
  const { uid, orgId, m } = await requireLogistics(req, req.data?.orgId, "shipments.book", false);
  const parcelId = str(req.data?.parcelId, "shipment", 20);
  const p = (await db.doc(`parcels/${parcelId}`).get()).data();
  if (!p) throw new HttpsError("not-found", "Shipment not found.");
  const { canSeeShipment } = await import("./model");
  if (!canSeeShipment(m, p as any)) throw new HttpsError("not-found", "Shipment not found.");
  const type = String(req.data?.type ?? "") as ClaimType, amount = Math.round(Number(req.data?.amountNgwee) || 0);
  const shape = { ...p, deliveredAtMs: ms(p.timeline?.DELIVERED) ?? ms(p.deliveredAt), createdAtMs: ms(p.createdAt) } as any;
  const currency = String(p.currency ?? "ZMW");
  const problem = claimProblem(shape, orgId, type, amount, Date.now(), currency);
  if (problem) throw new HttpsError("failed-precondition", problem);
  const description = String(req.data?.description ?? "").trim().slice(0, 1000);
  if (description.length < 10) throw new HttpsError("invalid-argument", "Describe what happened (at least a sentence).");
  const id = `clm_${createHash("sha256").update(`${parcelId}|${type}`).digest("hex").slice(0, 16)}`;
  const ref = db.doc(`logisticsClaims/${id}`);
  await db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) throw new HttpsError("already-exists", "A claim of this type is already open for this shipment.");
    tx.create(ref, { orgId, parcelId, type, amountNgwee: amount, currency, countryCode: p.countryCode ?? "ZM", capNgwee: claimCap(shape, type), description, evidence: ((req.data?.evidence ?? []) as unknown[]).map((x) => String(x).slice(0, 300)).slice(0, 10),
      status: "submitted" as ClaimStatus, submittedBy: uid, history: [{ to: "submitted", by: uid, atMs: Date.now() }], createdAt: FieldValue.serverTimestamp() });
  });
  await lgAudit(orgId, uid, "claim.submitted", null, { id, parcelId, type, amountNgwee: amount });
  return { id, status: "submitted", capNgwee: claimCap(shape, type) };
});

/**
 * Claim evidence photos (JPEG/PNG/WebP, up to 4 MB, up to 6 per claim). The app sends the photo to this callable and the
 * server stores it privately in Cloud Storage (claimPhotos/{claimId}/...), so no client write rule is needed. Only the
 * claim's submitter or a member who can see all the organisation's shipments adds photos; links are short-lived.
 */
export const logistics_claimPhotoUpload = onCall({ timeoutSeconds: 60 }, async (req) => {
  const { uid, orgId, m } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const id = str(req.data?.claimId, "claim", 40), ref = db.doc(`logisticsClaims/${id}`);
  const c = (await ref.get()).data();
  if (!c || c.orgId !== orgId || (c.submittedBy !== uid && !lgCan(m, "shipments.view_all"))) throw new HttpsError("not-found", "Claim not found.");
  const type = String(req.data?.contentType ?? ""), buf = Buffer.from(String(req.data?.base64 ?? ""), "base64");
  const problem = claimPhotoProblem(c.status, (c.photos ?? []).length, type, buf.length);
  if (problem) throw new HttpsError("invalid-argument", problem);
  const path = `claimPhotos/${id}/${Date.now()}-${createHash("sha256").update(buf).digest("hex").slice(0, 10)}.${type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg"}`;
  const { getStorage } = await import("firebase-admin/storage");
  await getStorage().bucket().file(path).save(buf, { contentType: type, resumable: false });
  const photo = { path, contentType: type, bytes: buf.length, by: uid, atMs: Date.now() };
  const added = await db.runTransaction(async (tx) => {
    const now = (await tx.get(ref)).data();
    if (!now || claimPhotoProblem(now.status, (now.photos ?? []).length, type, buf.length)) return false;
    tx.update(ref, { photos: FieldValue.arrayUnion(photo) });
    return true;
  });
  if (!added) { await getStorage().bucket().file(path).delete().catch(() => undefined); throw new HttpsError("failed-precondition", "This claim can't take more photos."); }
  await lgAudit(orgId, uid, "claim.photo_added", null, { id, path });
  return { ok: true, photos: (c.photos ?? []).length + 1 };
});

async function signedPhotos(c: Record<string, any>) {
  const { getStorage } = await import("firebase-admin/storage");
  const out: { url: string; atMs: number }[] = [];
  for (const p of (c.photos ?? []) as { path: string; atMs: number }[]) {
    const [url] = await getStorage().bucket().file(p.path).getSignedUrl({ action: "read", expires: Date.now() + 10 * 60_000 }).catch(() => [""]);
    if (url) out.push({ url, atMs: p.atMs });
  }
  return out;
}
/** The claim's photos as 10-minute links, for the organisation's members who can see the claim. */
export const logistics_claimPhotos = onCall(async (req) => {
  const { uid, orgId, m } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const c = (await db.doc(`logisticsClaims/${str(req.data?.claimId, "claim", 40)}`).get()).data();
  const all = lgCan(m, "shipments.view_all") || lgCan(m, "billing.view");
  if (!c || c.orgId !== orgId || (!all && c.submittedBy !== uid)) throw new HttpsError("not-found", "Claim not found.");
  return { photos: await signedPhotos(c) };
});
/** The claim's photos for operations/finance review (audited). */
export const admin_logisticsClaimPhotos = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "finance", "compliance");
  const id = str(req.data?.claimId, "claim", 40), c = (await db.doc(`logisticsClaims/${id}`).get()).data();
  if (!c) throw new HttpsError("not-found", "Claim not found.");
  await audit(a, "logistics.claim_photos_viewed", `logisticsClaims/${id}`, null, { count: (c.photos ?? []).length });
  return { photos: await signedPhotos(c) };
});

const claimView = (d: FirebaseFirestore.DocumentSnapshot) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")) });

export const logistics_claims = onCall(async (req) => {
  const { orgId, m } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const s = await db.collection("logisticsClaims").where("orgId", "==", orgId).limit(300).get();
  const all = lgCan(m, "shipments.view_all") || lgCan(m, "billing.view");
  return { claims: s.docs.filter((d) => all || d.get("submittedBy") === m.uid).map(claimView).sort((a: any, b: any) => (b.createdAt ?? 0) - (a.createdAt ?? 0)) };
});

export const admin_logisticsClaims = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "compliance", "analyst");
  const status = typeof req.data?.status === "string" ? req.data.status : null;
  const q = status ? db.collection("logisticsClaims").where("status", "==", status) : db.collection("logisticsClaims");
  const s = await q.limit(300).get();
  const orgs = new Map<string, string>();
  for (const id of new Set(s.docs.map((d) => d.get("orgId") as string))) orgs.set(id, String((await db.doc(`orgs/${id}`).get()).get("tradingName") ?? (await db.doc(`orgs/${id}`).get()).get("name") ?? id));
  return { claims: s.docs.map((d) => ({ ...claimView(d), orgName: orgs.get(d.get("orgId")) })).sort((a: any, b: any) => (b.createdAt ?? 0) - (a.createdAt ?? 0)) };
});

/**
 * Review → approve / reject (operations or finance) → settle (finance only): a credit on the postpaid account, or a mobile
 * money payout to the organisation's payout number. Approved amounts never exceed the claim's cap. Audited.
 */
export const admin_logisticsClaimDecide = onCall({ secrets: SECRETS }, async (req) => {
  const action = String(req.data?.action ?? "");
  const a = requireAdmin(req, ...(action === "settle" ? ["finance"] as const : ["operations", "finance"] as const));
  const id = str(req.data?.id, "claim", 40);
  const ref = db.doc(`logisticsClaims/${id}`), c = (await ref.get()).data();
  if (!c) throw new HttpsError("not-found", "Claim not found.");
  const note = String(req.data?.note ?? "").trim().slice(0, 500);
  const to: ClaimStatus = action === "review" ? "under_review" : action === "approve" ? "approved" : action === "reject" ? "rejected" : action === "settle" ? "paid" : ("" as ClaimStatus);
  if (!to) throw new HttpsError("invalid-argument", "Unknown action.");
  if (!canMoveClaim(c.status, to)) throw new HttpsError("failed-precondition", `A ${c.status.replace("_", " ")} claim can't be ${to.replace("_", " ")}.`);
  if ((to === "rejected" || to === "approved") && note.length < 5) throw new HttpsError("invalid-argument", "Add a note for the customer (kept in the audit log).");
  const upd: Record<string, unknown> = { status: to, history: FieldValue.arrayUnion({ to, by: a.email, atMs: Date.now(), note: note || null }), updatedAt: FieldValue.serverTimestamp() };
  if (to === "approved") {
    const amt = Math.round(Number(req.data?.approvedNgwee ?? c.amountNgwee));
    if (!(amt > 0) || amt > c.capNgwee) throw new HttpsError("invalid-argument", `Approve up to ${formatMoney(c.capNgwee, c.currency ?? "ZMW")}.`);
    upd.approvedNgwee = amt; upd.decisionNote = note;
  }
  if (to === "rejected") upd.decisionNote = note;
  if (to === "paid") {
    const method = req.data?.method === "mobile_money" ? "mobile_money" : "account_credit";
    const amt = c.approvedNgwee as number;
    if (method === "account_credit") {
      const acct = db.doc(`postpaidAccounts/${c.orgId}`), acctSnap = await acct.get();
      if (!acctSnap.exists) throw new HttpsError("failed-precondition", "This organisation has no postpaid account; settle by mobile money.");
      if ((acctSnap.get("currency") ?? "ZMW") !== (c.currency ?? "ZMW")) throw new HttpsError("failed-precondition", "The postpaid account is in another currency; settle by mobile money.");
      await db.runTransaction(async (tx) => {
        const e = acct.collection("entries").doc(`ADJUSTMENT_claim_${id}`);
        if ((await tx.get(e)).exists) return;
        tx.create(e, { type: "ADJUSTMENT", amountNgwee: -amt, owedDeltaNgwee: -amt, note: `Claim ${id} (${c.type}) for ${c.parcelId}`, by: a.email, invoiceId: null, at: Timestamp.now() });
        tx.update(acct, { outstandingNgwee: FieldValue.increment(-amt) });
      });
    } else {
      const org = (await db.doc(`orgs/${c.orgId}`).get()).data();
      if (!org?.payoutWallet) throw new HttpsError("failed-precondition", "The organisation has no payout number. Add one under its settings, or credit the account.");
      const { disburse } = await import("../escrow");
      await disburse(`SELO-CLM-${id}`, "logistics_claim", `org:${c.orgId}`, amt, org.payoutWallet, undefined, { claimId: id, currency: c.currency ?? "ZMW" });
    }
    upd.settledBy = a.email; upd.settlementMethod = method; upd.settledAt = FieldValue.serverTimestamp();
  }
  await ref.update(upd);
  await audit(a, `logistics.claim_${action}`, ref.path, { status: c.status }, { status: to, approvedNgwee: upd.approvedNgwee ?? c.approvedNgwee ?? null, note }, req.rawRequest?.ip);
  await lgAudit(c.orgId, a.uid, `claim.${to}`, { status: c.status }, { status: to, note });
  await notify(c.submittedBy, `Claim ${to.replace("_", " ")}`, to === "approved" ? `${formatMoney(upd.approvedNgwee as number, c.currency ?? "ZMW")} approved for ${c.parcelId}. ${note}` : to === "paid" ? `Your claim for ${c.parcelId} has been settled.` : note || `Your claim for ${c.parcelId} is being reviewed.`, "LOGISTICS_CLAIM").catch(() => undefined);
  { const org = (await db.doc(`orgs/${c.orgId}`).get()).data(), mail = org?.contact?.email ?? org?.billingContact?.email;
    if (mail) await (await import("../rails/email")).sendEmail({ to: mail, subject: `SeloNaChipa claim for ${c.parcelId}: ${to.replace("_", " ")}`,
      text: `Your claim for shipment ${c.parcelId} is now ${to.replace("_", " ")}.${note ? `\n\n${note}` : ""}${to === "approved" ? `\n\nApproved: ${formatMoney(upd.approvedNgwee as number, c.currency ?? "ZMW")}.` : ""}\n\nSign in to the SeloNaChipa business portal for details.`,
      eventType: "LOGISTICS_CLAIM", referenceId: id }).catch(() => undefined); }
  return { status: to };
});
