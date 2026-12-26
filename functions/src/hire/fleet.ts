/**
 * Car Hire Phase 4 — fleet management for operators:
 *   maintenance records (in progress → vehicle under maintenance; done → back in service), compliance expiry dates
 *   (expired insurance/fitness/road tax → automatic hold on new bookings; reminders 30/7/1 days), branches, staff with
 *   roles (manager, agent, inspector, finance), per-vehicle profitability, and the owner/operator network: an owner
 *   lets an operator manage their car and receives an agreed share of what the operator earns from each hire.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { normaliseMsisdn } from "../domain";
import { notify, requireAdmin, requireUser } from "../util";
import { COMPLIANCE_KEYS, COMPLIANCE_LABEL, MAINTENANCE_KINDS, MAINTENANCE_STATUSES, STAFF_ROLES, complianceState, profitRow, reminderDue } from "./model";
import { H, actingOperator, idOf, now, requireVerifiedOperator, text } from "./store";

const ACTIVE_RENTAL = ["READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE"];
async function myVehicle(uid: string, vehicleId: string, perm: "fleet" | "finance" = "fleet") {
  const v = (await H.vehicle(vehicleId).get()).data();
  if (!v) throw new HttpsError("not-found", "Vehicle not found.");
  const { opUid } = await actingOperator(uid, perm, v.ownerUid === uid ? undefined : v.ownerUid);
  if (v.ownerUid !== opUid) throw new HttpsError("not-found", "Vehicle not found.");
  return v;
}

/* ------------------------------------------------------------------ maintenance */

export const hire_maintenanceSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const vehicleId = idOf(req.data?.vehicleId, "vehicle");
  const v = await myVehicle(uid, vehicleId);
  const d = req.data ?? {};
  const kind = String(d.kind ?? ""), status = String(d.status ?? "SCHEDULED");
  if (!(MAINTENANCE_KINDS as readonly string[]).includes(kind)) throw new HttpsError("invalid-argument", "Choose the kind of work.");
  if (!(MAINTENANCE_STATUSES as readonly string[]).includes(status)) throw new HttpsError("invalid-argument", "Choose the status.");
  const int = (x: unknown, max: number) => (x === undefined || x === null || x === "" ? null : (() => { const n = Math.round(Number(x)); if (!Number.isFinite(n) || n < 0 || n > max) throw new HttpsError("invalid-argument", "Check the numbers."); return n; })());
  const rec = { kind, status, dueAtMs: int(d.dueAtMs, 1e13), dueKm: int(d.dueKm, 3e6), odometerKm: int(d.odometerKm, 3e6), costMinor: int(d.costMinor, 1e10) ?? 0,
    provider: text(d.provider ?? "", 80) || null, note: text(d.note ?? "", 500) || null, updatedAtMs: now(), by: uid };
  if (status === "IN_PROGRESS") {
    const busy = await H.rentals().where("vehicleId", "==", vehicleId).where("state", "in", ACTIVE_RENTAL).limit(1).get();
    if (!busy.empty) throw new HttpsError("failed-precondition", "The car is with a customer. Record the work after it's returned.");
  }
  const col = H.vehicle(vehicleId).collection("maintenance");
  const ref = d.id ? col.doc(idOf(d.id, "record")) : col.doc();
  await db.runTransaction(async (tx) => {
    const cur = d.id ? (await tx.get(ref)).data() : undefined;
    if (d.id && !cur) throw new HttpsError("not-found", "Record not found.");
    const open = await tx.get(col.where("status", "==", "IN_PROGRESS").limit(5));
    tx.set(ref, { ...rec, ...(cur ? {} : { createdAtMs: now() }), ...(status === "DONE" ? { doneAtMs: int(d.doneAtMs, 1e13) ?? now() } : {}) }, { merge: true });
    const othersOpen = open.docs.some((x) => x.id !== ref.id);
    if (status === "IN_PROGRESS" && v.status === "APPROVED") tx.update(H.vehicle(vehicleId), { status: "MAINTENANCE", maintenanceSinceMs: now() });
    if (status !== "IN_PROGRESS" && !othersOpen && v.status === "MAINTENANCE" && cur?.status === "IN_PROGRESS") tx.update(H.vehicle(vehicleId), { status: "APPROVED", maintenanceSinceMs: null });
    if (status === "DONE" && rec.odometerKm) tx.update(H.vehicle(vehicleId), { mileageKm: rec.odometerKm, lastServiceAtMs: kind === "service" ? now() : v.lastServiceAtMs ?? null });
  });
  return { id: ref.id };
});

export const hire_maintenanceList = onCall(async (req) => {
  const { uid } = requireUser(req);
  const vehicleId = idOf(req.data?.vehicleId, "vehicle");
  await myVehicle(uid, vehicleId);
  const s = await H.vehicle(vehicleId).collection("maintenance").orderBy("updatedAtMs", "desc").limit(100).get();
  return { records: s.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

/* ------------------------------------------------------------------ compliance */

export const hire_complianceSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const vehicleId = idOf(req.data?.vehicleId, "vehicle");
  const v = await myVehicle(uid, vehicleId);
  const c: Record<string, number | null> = { ...(v.compliance ?? {}) };
  for (const k of COMPLIANCE_KEYS) {
    const x = req.data?.[k];
    if (x === undefined) continue;
    if (x === null || x === "") { c[k] = null; continue; }
    const n = Math.round(Number(x));
    if (!Number.isFinite(n) || n < Date.UTC(2000, 0, 1) || n > Date.UTC(2100, 0, 1)) throw new HttpsError("invalid-argument", `Check the ${COMPLIANCE_LABEL[k].toLowerCase()} expiry date.`);
    c[k] = n;
  }
  const st = complianceState(c, now());
  await H.vehicle(vehicleId).update({ compliance: c, complianceHold: st.hold, complianceExpired: st.expired, updatedAtMs: now() });
  return { compliance: c, ...st };
});

/** Daily: reminders before expiry; on expiry the vehicle is held from new bookings (existing bookings unaffected). */
export async function complianceSweep(nowMs = now()) {
  const s = await H.vehicles().where("status", "in", ["APPROVED", "PAUSED", "MAINTENANCE"]).limit(1000).get();
  let n = 0;
  for (const d of s.docs) {
    const v = d.data(); if (!v.compliance) continue;
    const st = complianceState(v.compliance, nowMs);
    const upd: Record<string, unknown> = {};
    if (st.hold !== (v.complianceHold === true)) { upd.complianceHold = st.hold; upd.complianceExpired = st.expired; }
    const reminded: Record<string, number> = { ...(v.complianceReminded ?? {}) };
    for (const k of COMPLIANCE_KEYS) {
      const t = v.compliance[k]; if (!t) continue;
      const due = reminderDue(t, nowMs);
      const key = `${k}_${t}_${due}`;
      if (due && !reminded[key]) { reminded[key] = nowMs; upd.complianceReminded = reminded;
        await notify(v.ownerUid, `${COMPLIANCE_LABEL[k]} expires in ${due} day${due === 1 ? "" : "s"}`, `${v.make} ${v.model} (${v.registration}): renew it to keep taking bookings.`, "HIRE", "selo://hire/fleet").catch(() => undefined); }
    }
    if (upd.complianceHold === true) await notify(v.ownerUid, "Vehicle on hold", `${v.make} ${v.model}: ${st.expired.map((k) => COMPLIANCE_LABEL[k]).join(", ")} expired. It won't take new bookings until you update the date.`, "HIRE", "selo://hire/fleet").catch(() => undefined);
    if (Object.keys(upd).length) { await d.ref.update(upd); n++; }
  }
  return n;
}

/* ------------------------------------------------------------------ branches and staff */

export const hire_branchSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const { opUid } = await actingOperator(uid, "staff");
  await requireVerifiedOperator(opUid);
  const name = text(req.data?.name, 60), town = text(req.data?.town, 60);
  if (name.length < 2 || !town) throw new HttpsError("invalid-argument", "Give the branch a name and town.");
  const id = req.data?.id ? idOf(req.data.id, "branch") : `b${now()}`;
  const ref = H.operator(opUid);
  const o = (await ref.get()).data();
  if (!o) throw new HttpsError("failed-precondition", "Set up your operator profile first.");
  const branches = ((o.branches ?? []) as any[]).filter((b) => b.id !== id);
  if (req.data?.remove !== true) branches.push({ id, name, town, address: text(req.data?.address ?? "", 160), phone: text(req.data?.phone ?? "", 20) || null });
  if (branches.length > 50) throw new HttpsError("resource-exhausted", "Up to 50 branches.");
  await ref.update({ branches, updatedAtMs: now() });
  return { branches };
});

/** Add (by SeloNaChipa phone number) or change a staff member. One business per staff account. */
export const hire_staffSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const { opUid } = await actingOperator(uid, "staff");
  await requireVerifiedOperator(opUid);
  const role = String(req.data?.role ?? "");
  const remove = req.data?.remove === true;
  if (!remove && !(STAFF_ROLES as readonly string[]).includes(role)) throw new HttpsError("invalid-argument", "Choose manager, agent, inspector or finance.");
  let staffUid = req.data?.uid ? idOf(req.data.uid, "staff") : null;
  if (!staffUid) {
    const msisdn = normaliseMsisdn(req.data?.msisdn);
    if (!msisdn) throw new HttpsError("invalid-argument", "Enter the staff member's SeloNaChipa number.");
    const u = await db.collection("users").where("msisdn", "==", msisdn).limit(1).get();
    if (u.empty) throw new HttpsError("not-found", "They must register in the SeloNaChipa app first.");
    staffUid = u.docs[0].id;
  }
  if (staffUid === opUid) throw new HttpsError("invalid-argument", "You're the owner already.");
  const ref = db.doc(`hireStaff/${staffUid}`);
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    if (cur?.active && cur.operatorUid !== opUid) throw new HttpsError("already-exists", "This person works for another hire business.");
    if (remove) { if (cur?.operatorUid === opUid) tx.update(ref, { active: false, removedAtMs: now(), removedBy: uid }); return; }
    tx.set(ref, { operatorUid: opUid, role, branchId: req.data?.branchId ? String(req.data.branchId).slice(0, 40) : null, active: true, addedBy: uid, updatedAtMs: now(), ...(cur ? {} : { addedAtMs: now() }) }, { merge: true });
  });
  if (!remove) await notify(staffUid, "You've been added to a car hire team", `Role: ${role}. Open Car hire → Hire requests to start.`, "HIRE", "selo://hire/fleet").catch(() => undefined);
  return { ok: true };
});

export const hire_team = onCall(async (req) => {
  const { uid } = requireUser(req);
  const { opUid, role } = await actingOperator(uid, "requests").catch(async () => actingOperator(uid, "inspections").catch(() => actingOperator(uid, "finance")));
  const [o, s] = await Promise.all([H.operator(opUid).get(), db.collection("hireStaff").where("operatorUid", "==", opUid).where("active", "==", true).get()]);
  const users = await Promise.all(s.docs.map((d) => db.doc(`users/${d.id}`).get()));
  return { operatorUid: opUid, myRole: role, branches: o.get("branches") ?? [], staff: s.docs.map((d, i) => ({ uid: d.id, role: d.get("role"), branchId: d.get("branchId"),
    name: users[i].get("fullName") ?? "", msisdn: role === "owner" || role === "manager" ? users[i].get("msisdn") ?? null : null })) };
});

/* ------------------------------------------------------------------ profitability */

export const hire_profitability = onCall(async (req) => {
  const { uid } = requireUser(req);
  const { opUid } = await actingOperator(uid, "finance");
  const days = Math.max(7, Math.min(365, Math.round(Number(req.data?.days ?? 90))));
  const since = now() - days * 86_400_000;
  const [vs, rs] = await Promise.all([H.vehicles().where("ownerUid", "==", opUid).limit(300).get(),
    H.rentals().where("operatorUid", "==", opUid).orderBy("createdAtMs", "desc").limit(1000).get()]);
  const rows = await Promise.all(vs.docs.map(async (vd) => {
    const v = vd.data();
    const mine = rs.docs.map((d) => d.data()).filter((r) => r.vehicleId === vd.id && r.endMs >= since);
    const earnedMinor = mine.filter((r) => r.state === "COMPLETED").reduce((a, r) => a + (r.settlement?.operatorNetMinor ?? r.settlement?.operatorMinor ?? 0), 0);
    const bookedDays = mine.filter((r) => ["COMPLETED", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION"].includes(r.state))
      .reduce((a, r) => a + Math.max(0, Math.min(r.endMs, now()) - Math.max(r.startMs, since)) / 86_400_000, 0);
    const [m, subs] = await Promise.all([vd.ref.collection("maintenance").where("status", "==", "DONE").where("doneAtMs", ">=", since).get(),
      db.collection("platformRevenue").where("vehicleId", "==", vd.id).where("source", "==", "vehicle_subscription").get()]);
    const maintenanceMinor = m.docs.reduce((a, d) => a + Number(d.get("costMinor") ?? 0), 0);
    const subscriptionMinor = subs.docs.filter((d) => (d.get("at")?.toMillis?.() ?? 0) >= since).reduce((a, d) => a + Number(d.get("amountNgwee") ?? 0), 0);
    return { vehicleId: vd.id, title: `${v.year} ${v.make} ${v.model}`, registration: v.registration, currency: v.currency, hires: mine.filter((r) => r.state === "COMPLETED").length,
      ...profitRow({ earnedMinor, maintenanceMinor, subscriptionMinor, bookedDays: Math.round(bookedDays * 10) / 10 }, days) };
  }));
  return { days, vehicles: rows.sort((a, b) => b.profitMinor - a.profitMinor), note: "Earned is your share after commission (and after any owner share). Costs are the maintenance you recorded and listing subscriptions." };
});

/* ------------------------------------------------------------------ owner/operator network */

const AG = (id: string) => db.doc(`managementAgreements/${id}`);

/** Operator proposes to manage an owner's car for a share of earnings; the owner accepts in their app. */
export const hire_mgmtPropose = onCall(async (req) => {
  const { uid } = requireUser(req);
  const vehicleId = idOf(req.data?.vehicleId, "vehicle");
  await requireVerifiedOperator(uid);
  const v = await myVehicle(uid, vehicleId);
  const pct = Number(req.data?.ownerPct);
  if (!Number.isFinite(pct) || pct < 1 || pct > 95) throw new HttpsError("invalid-argument", "The owner's share must be between 1% and 95%.");
  const msisdn = normaliseMsisdn(req.data?.ownerMsisdn);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter the owner's SeloNaChipa number.");
  const u = await db.collection("users").where("msisdn", "==", msisdn).limit(1).get();
  if (u.empty) throw new HttpsError("not-found", "The owner must register in the SeloNaChipa app first.");
  const ownerUid = u.docs[0].id;
  if (ownerUid === v.ownerUid) throw new HttpsError("invalid-argument", "That's your own number.");
  if (v.managementAgreementId) { const cur = (await AG(v.managementAgreementId).get()).data(); if (cur?.status === "ACTIVE" || cur?.status === "PENDING") throw new HttpsError("already-exists", "This vehicle already has an agreement. End it first."); }
  const ref = db.collection("managementAgreements").doc();
  await ref.set({ vehicleId, vehicleTitle: `${v.year} ${v.make} ${v.model}`, registration: v.registration, operatorUid: v.ownerUid, ownerUid, ownerPct: Math.round(pct * 10) / 10,
    terms: text(req.data?.terms ?? "", 1000) || null, status: "PENDING", createdAtMs: now(), history: [{ status: "PENDING", by: uid, atMs: now() }] });
  await H.vehicle(vehicleId).update({ managementAgreementId: ref.id });
  await notify(ownerUid, "Car management agreement", `An operator wants to rent out your ${v.make} ${v.model} (${v.registration}) and pay you ${pct}% of their earnings. Review it in Car hire.`, "HIRE", "selo://hire/agreements").catch(() => undefined);
  return { id: ref.id };
});

export const hire_mgmtRespond = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "agreement");
  const action = String(req.data?.action ?? "");
  const out = await db.runTransaction(async (tx) => {
    const a = (await tx.get(AG(id))).data();
    if (!a || (a.ownerUid !== uid && a.operatorUid !== uid)) throw new HttpsError("not-found", "Agreement not found.");
    if (action === "accept" || action === "decline") {
      if (a.ownerUid !== uid || a.status !== "PENDING") throw new HttpsError("failed-precondition", "Only the owner can accept a pending agreement.");
      const to = action === "accept" ? "ACTIVE" : "DECLINED";
      tx.update(AG(id), { status: to, [`${to.toLowerCase()}AtMs`]: now(), history: FieldValue.arrayUnion({ status: to, by: uid, atMs: now() }) });
      if (to === "DECLINED") tx.update(H.vehicle(a.vehicleId), { managementAgreementId: null });
      return { a, to };
    }
    if (action === "end") {
      if (!["ACTIVE", "PENDING"].includes(a.status)) throw new HttpsError("failed-precondition", "This agreement has already ended.");
      tx.update(AG(id), { status: "ENDED", endedAtMs: now(), endedBy: uid, history: FieldValue.arrayUnion({ status: "ENDED", by: uid, atMs: now() }) });
      tx.update(H.vehicle(a.vehicleId), { managementAgreementId: null });
      return { a, to: "ENDED" };
    }
    throw new HttpsError("invalid-argument", "Accept, decline or end.");
  });
  const other = uid === out.a.ownerUid ? out.a.operatorUid : out.a.ownerUid;
  await notify(other, `Management agreement ${out.to.toLowerCase()}`, `${out.a.vehicleTitle} (${out.a.registration}).${out.to === "ENDED" ? " Hires settled from now on aren't shared." : ""}`, "HIRE", "selo://hire/agreements").catch(() => undefined);
  return { status: out.to };
});

export const hire_mgmtList = onCall(async (req) => {
  const { uid } = requireUser(req);
  const [a, b] = await Promise.all([db.collection("managementAgreements").where("ownerUid", "==", uid).limit(100).get(), db.collection("managementAgreements").where("operatorUid", "==", uid).limit(200).get()]);
  return { asOwner: a.docs.map((d) => ({ id: d.id, ...d.data() })), asOperator: b.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

export const admin_hire_mgmt = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "compliance");
  const s = await db.collection("managementAgreements").orderBy("createdAtMs", "desc").limit(300).get();
  return { agreements: s.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

export const admin_hire_compliance = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations");
  const s = await H.vehicles().where("complianceHold", "==", true).limit(300).get();
  return { vehicles: s.docs.map((d) => ({ id: d.id, title: `${d.get("year")} ${d.get("make")} ${d.get("model")}`, registration: d.get("registration"), ownerUid: d.get("ownerUid"),
    expired: d.get("complianceExpired") ?? [], compliance: d.get("compliance") ?? {} })) };
});
