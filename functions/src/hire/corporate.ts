/**
 * Automotive Phase 7 — corporate fleet hire and the Fleet AI assistant.
 *
 * Corporate accounts (hireCorporates/{id}): an owner adds members by SeloNaChipa number with a role (admin, approver,
 * booker) and an optional monthly spend limit. A member books on the account (`corporateId` on hire_request); the
 * corporate booking fee (policy `corporate_booking_fee`) replaces the ordinary booking fee. When the payable is above
 * the account's approval threshold or the member's remaining monthly limit, payment waits for an approver. Payment is
 * still mobile money (no credit). Spend report by member and month.
 *
 * Fleet AI assistant: read-only, advisory. It answers from the operator's own records (vehicles, bookings, maintenance,
 * compliance, earnings) and cites the records it used. It never changes data or takes actions.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { GEMINI_API_KEY, SMS_SECRETS, db } from "../config";
import { normaliseMsisdn } from "../domain";
import { notify, requireAdmin, requireUser } from "../util";
import { complianceState } from "./model";
import { H, actingOperator, idOf, newId, now, requireVerifiedOperator, text } from "./store";

export const CORP_ROLES = ["admin", "approver", "booker"] as const;
const C = (id: string) => db.doc(`hireCorporates/${id}`);

async function memberOf(uid: string, corpId: string) {
  const c = (await C(corpId).get()).data();
  if (!c) throw new HttpsError("not-found", "Company account not found.");
  const m = c.ownerUid === uid ? { uid, role: "admin", limitMinor: null } : (c.members ?? []).find((x: any) => x.uid === uid && x.active !== false);
  if (!m) throw new HttpsError("permission-denied", "You're not a member of this company account.");
  return { c, m };
}
const monthKey = (ms: number) => new Date(ms).toISOString().slice(0, 7);

export const hire_corpSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const name = text(d.name, 100);
  if (name.length < 2) throw new HttpsError("invalid-argument", "Enter the company name.");
  const approvalAboveMinor = d.approvalAboveMinor == null || d.approvalAboveMinor === "" ? null : Math.max(0, Math.round(Number(d.approvalAboveMinor)));
  if (d.id) {
    const id = idOf(d.id, "company");
    const { c, m } = await memberOf(uid, id);
    if (m.role !== "admin") throw new HttpsError("permission-denied", "Only a company admin can change settings.");
    await C(id).update({ name, tpin: text(d.tpin ?? c.tpin ?? "", 20) || null, approvalAboveMinor, updatedAtMs: now() });
    return { id };
  }
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const id = newId("HC");
  await C(id).set({ name, tpin: text(d.tpin ?? "", 20) || null, ownerUid: uid, countryCode: String(u.countryCode ?? "ZM"), approvalAboveMinor, members: [], memberUids: [uid], createdAtMs: now() });
  return { id };
});

export const hire_corpMember = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "company");
  const { c, m } = await memberOf(uid, id);
  if (m.role !== "admin") throw new HttpsError("permission-denied", "Only a company admin manages members.");
  const msisdn = normaliseMsisdn(req.data?.msisdn);
  let memberUid = req.data?.uid ? idOf(req.data.uid, "member") : null;
  if (!memberUid) {
    if (!msisdn) throw new HttpsError("invalid-argument", "Enter the member's SeloNaChipa number.");
    const u = await db.collection("users").where("msisdn", "==", msisdn).limit(1).get();
    if (u.empty) throw new HttpsError("not-found", "They must register in the SeloNaChipa app first.");
    memberUid = u.docs[0].id;
  }
  const remove = req.data?.remove === true;
  const role = String(req.data?.role ?? "booker");
  if (!remove && !(CORP_ROLES as readonly string[]).includes(role)) throw new HttpsError("invalid-argument", "Choose admin, approver or booker.");
  const limitMinor = req.data?.limitMinor == null || req.data.limitMinor === "" ? null : Math.max(0, Math.round(Number(req.data.limitMinor)));
  const members = (c.members ?? []).filter((x: any) => x.uid !== memberUid);
  if (!remove) members.push({ uid: memberUid, role, limitMinor, active: true, addedAtMs: now() });
  await C(id).update({ members, memberUids: [c.ownerUid, ...members.map((x: any) => x.uid)] });
  if (!remove) await notify(memberUid!, "Added to a company car hire account", `${c.name}: you can book car hire on the company account (${role}).`, "HIRE", "selo://hire/corporate").catch(() => undefined);
  return { ok: true };
});

export const hire_corpMine = onCall(async (req) => {
  const { uid } = requireUser(req);
  const s = await db.collection("hireCorporates").where("memberUids", "array-contains", uid).limit(20).get();
  return { accounts: s.docs.map((d) => { const c = d.data(); const m = c.ownerUid === uid ? { role: "admin", limitMinor: null } : (c.members ?? []).find((x: any) => x.uid === uid) ?? {};
    return { id: d.id, name: c.name, role: m.role, limitMinor: m.limitMinor ?? null, approvalAboveMinor: c.approvalAboveMinor ?? null, members: m.role === "admin" ? c.members : undefined }; }) };
});

/** Spend this month for a member on the account (paid or awaiting payment). */
export async function memberSpend(corpId: string, uid: string, nowMs = now()) {
  const s = await H.rentals().where("corporate.id", "==", corpId).where("corporate.bookerUid", "==", uid).limit(500).get();
  const mk = monthKey(nowMs);
  return s.docs.map((d) => d.data()).filter((r) => r.state !== "CANCELLED" && monthKey(r.createdAtMs) === mk && r.quote).reduce((a, r) => a + r.quote.payableMinor, 0);
}

/** Whether a corporate booking needs approval before payment (threshold or member limit). */
export function needsApproval(payableMinor: number, approvalAboveMinor: number | null, limitMinor: number | null, spentMinor: number) {
  if (approvalAboveMinor != null && payableMinor > approvalAboveMinor) return "above the company's approval threshold";
  if (limitMinor != null && spentMinor + payableMinor > limitMinor) return "above the booker's monthly limit";
  return null;
}

export const hire_corpApprove = onCall(async (req) => {
  const { uid } = requireUser(req);
  const rentalId = idOf(req.data?.rentalId, "booking");
  const r0 = (await H.rental(rentalId).get()).data();
  if (!r0?.corporate) throw new HttpsError("not-found", "Booking not found.");
  const { m } = await memberOf(uid, r0.corporate.id);
  if (!["admin", "approver"].includes(m.role)) throw new HttpsError("permission-denied", "Only an approver can decide.");
  if (r0.corporate.bookerUid === uid && m.role !== "admin") throw new HttpsError("permission-denied", "Another approver must approve your own booking.");
  const approve = req.data?.approve === true;
  await db.runTransaction(async (tx) => {
    const r = (await tx.get(H.rental(rentalId))).data()!;
    if (r.corporate?.approval?.status !== "PENDING") throw new HttpsError("failed-precondition", "Nothing to approve.");
    const snaps = approve ? [] : await Promise.all((r.days ?? []).map((k: string) => tx.get(H.day(r.vehicleId, k)))); // reads first
    tx.update(H.rental(rentalId), { "corporate.approval": { ...r.corporate.approval, status: approve ? "APPROVED" : "REJECTED", by: uid, atMs: now(), note: text(req.data?.note ?? "", 200) || null },
      ...(approve ? {} : { state: "CANCELLED", cancel: { by: "company", reason: "Not approved by the company", atMs: now() }, deadlineMs: null }) });
    tx.set(db.collection(`rentals/${rentalId}/timeline`).doc(), { event: approve ? "COMPANY_APPROVED" : "COMPANY_REJECTED", by: uid, atMs: now() });
    const mine = snaps.filter((x) => x.exists && x.get("rentalId") === rentalId);
    mine.forEach((x) => tx.delete(x.ref));
    if (mine.length) tx.update(H.vehicle(r.vehicleId), { busyDays: FieldValue.arrayRemove(...mine.map((x) => x.id)) });
  });
  await notify(r0.corporate.bookerUid, approve ? "Company approved your car hire" : "Company didn't approve your car hire", approve ? "You can pay now." : "The booking was cancelled.", "HIRE", `selo://hire/booking/${rentalId}`).catch(() => undefined);
  return { approved: approve };
});

export const hire_corpReport = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "company");
  const { c, m } = await memberOf(uid, id);
  if (!["admin", "approver"].includes(m.role)) throw new HttpsError("permission-denied", "Only admins and approvers see the report.");
  const s = await H.rentals().where("corporate.id", "==", id).limit(1000).get();
  const rows = s.docs.map((d) => ({ id: d.id, ...(d.data() as any) })).filter((r) => r.state !== "CANCELLED");
  const byMember: Record<string, { name: string; months: Record<string, number>; total: number }> = {};
  for (const r of rows) {
    const k = r.corporate.bookerUid; const amt = r.payment?.status === "PAID" ? r.quote?.payableMinor ?? 0 : 0;
    byMember[k] ??= { name: r.customerName, months: {}, total: 0 };
    byMember[k].months[monthKey(r.createdAtMs)] = (byMember[k].months[monthKey(r.createdAtMs)] ?? 0) + amt; byMember[k].total += amt;
  }
  return { name: c.name, currency: rows[0]?.currency ?? "ZMW", members: byMember, bookings: rows.slice(0, 300).map((r) => ({ id: r.id, vehicleTitle: r.vehicleTitle, customerName: r.customerName, startMs: r.startMs,
    endMs: r.endMs, state: r.state, payableMinor: r.quote?.payableMinor ?? null, approval: r.corporate.approval?.status ?? null })),
    pending: rows.filter((r) => r.corporate.approval?.status === "PENDING").map((r) => ({ id: r.id, vehicleTitle: r.vehicleTitle, customerName: r.customerName, payableMinor: r.quote?.payableMinor, reason: r.corporate.approval.reason })) };
});

export const admin_hire_corporates = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "analyst");
  const s = await db.collection("hireCorporates").orderBy("createdAtMs", "desc").limit(200).get();
  return { accounts: s.docs.map((d) => ({ id: d.id, name: d.get("name"), members: (d.get("members") ?? []).length + 1, approvalAboveMinor: d.get("approvalAboveMinor") ?? null, countryCode: d.get("countryCode") })) };
});

/* ------------------------------------------------------------------ Fleet AI assistant */

/** Facts the assistant may use: the operator's own data only. */
async function fleetFacts(opUid: string) {
  const t = now();
  const [vs, rs] = await Promise.all([H.vehicles().where("ownerUid", "==", opUid).limit(200).get(), H.rentals().where("operatorUid", "==", opUid).orderBy("createdAtMs", "desc").limit(300).get()]);
  const vehicles = await Promise.all(vs.docs.map(async (d) => {
    const v = d.data(); const cs = complianceState(v.compliance, t);
    const m = await d.ref.collection("maintenance").where("status", "in", ["SCHEDULED", "IN_PROGRESS"]).limit(10).get();
    return { id: d.id, title: `${v.year} ${v.make} ${v.model}`, registration: v.registration, status: v.status, listedUntil: v.sub?.untilMs ? new Date(v.sub.untilMs).toISOString().slice(0, 10) : null,
      complianceExpired: cs.expired, complianceDueSoon: cs.dueSoon, openMaintenance: m.docs.map((x) => ({ id: x.id, kind: x.get("kind"), status: x.get("status"), due: x.get("dueAtMs") ? new Date(x.get("dueAtMs")).toISOString().slice(0, 10) : null })),
      mileageKm: v.mileageKm ?? null, rates: v.rates };
  }));
  const rentals = rs.docs.map((d) => { const r = d.data(); return { id: d.id, vehicleId: r.vehicleId, state: r.state, start: new Date(r.startMs).toISOString().slice(0, 10), end: new Date(r.endMs).toISOString().slice(0, 10),
    payable: r.quote?.payableMinor ?? null, earned: r.settlement?.operatorNetMinor ?? r.settlement?.operatorMinor ?? null, currency: r.currency }; });
  return { today: new Date(t).toISOString().slice(0, 10), vehicles, rentals };
}

/** Deterministic highlights (also the answer when AI isn't available). */
function highlights(f: Awaited<ReturnType<typeof fleetFacts>>) {
  const out: { text: string; refs: string[] }[] = [];
  for (const v of f.vehicles) {
    if (v.complianceExpired.length) out.push({ text: `${v.title} (${v.registration}) is on hold: ${v.complianceExpired.join(", ")} expired.`, refs: [v.id] });
    for (const d of v.complianceDueSoon) out.push({ text: `${v.title}: ${d.key} expires in ${d.days} days.`, refs: [v.id] });
    if (v.listedUntil && v.listedUntil < f.today) out.push({ text: `${v.title}'s listing subscription expired on ${v.listedUntil}; it can't take new bookings.`, refs: [v.id] });
    for (const m of v.openMaintenance) if (m.due && m.due <= f.today) out.push({ text: `${v.title}: ${m.kind} was due ${m.due}.`, refs: [v.id, m.id] });
  }
  const overdue = f.rentals.filter((r) => r.state === "RETURN_OVERDUE");
  if (overdue.length) out.push({ text: `${overdue.length} hire(s) are overdue for return.`, refs: overdue.map((r) => r.id) });
  const waiting = f.rentals.filter((r) => r.state === "PENDING_OPERATOR");
  if (waiting.length) out.push({ text: `${waiting.length} request(s) are waiting for you to confirm.`, refs: waiting.map((r) => r.id) });
  return out.slice(0, 12);
}

export const hire_fleetAssistant = onCall({ secrets: [...SMS_SECRETS, GEMINI_API_KEY], timeoutSeconds: 90, memory: "512MiB" }, async (req) => {
  const { uid } = requireUser(req);
  const { opUid } = await actingOperator(uid, "finance").catch(() => actingOperator(uid, "fleet"));
  await requireVerifiedOperator(opUid);
  const question = text(req.data?.question ?? "", 400);
  const facts = await fleetFacts(opUid);
  const hl = highlights(facts);
  if (!question) return { highlights: hl, answer: null };
  const prompt = `You are SeloNaChipa's Fleet Assistant for a car hire operator. Use ONLY the FACTS (the operator's own records). Be advisory: never claim to have changed anything.
If the facts don't answer the question, say so. Cite the ids of the vehicles or bookings you used.
Return JSON only: {"answer": string (2-6 sentences), "refs": string[] (ids used), "recommendations": string[] (max 3, clearly advice)}
FACTS: ${JSON.stringify(facts).slice(0, 60_000)}
QUESTION: ${question}`;
  try {
    const res = await (await import("../gemini")).generate({ contents: [{ role: "user", parts: [{ text: prompt }] }], config: { responseMimeType: "application/json", temperature: 0.2 } });
    const out = JSON.parse(res.text ?? "{}");
    const known = new Set([...facts.vehicles.map((v) => v.id), ...facts.rentals.map((r) => r.id)]);
    await db.collection("assistantLog").add({ module: "hire", uid, opUid, question, at: FieldValue.serverTimestamp() });
    return { highlights: hl, answer: { text: String(out.answer ?? ""), refs: (out.refs ?? []).map(String).filter((x: string) => known.has(x)).slice(0, 10), recommendations: (out.recommendations ?? []).slice(0, 3).map(String),
      note: "Advice from your own records. Check before acting." } };
  } catch {
    return { highlights: hl, answer: { text: "The assistant couldn't answer right now. The highlights above come straight from your records.", refs: [], recommendations: [], note: null } };
  }
});
