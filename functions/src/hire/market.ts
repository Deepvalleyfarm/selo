/**
 * Car Hire — operators, vehicles, per-vehicle subscriptions, categories and search (customer and operator callables).
 */
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { GEMINI_API_KEY, LIPILA_API_KEY, SMS_SECRETS, db } from "../config";
import { cleanHireCar, hireFacts, hirePrompt, hireTemplate, trustedText } from "../describe";
import { untrue } from "../truth";
import { operatorLabel } from "../domain";
import { lipila } from "../lipila";
import { postJournal } from "../ledger";
import { notify, requireUser } from "../util";
import {
  FLEET_LOCKED, FUELS, MAX_PERIODS, OPERATOR_DOCS, fleetAccess, OPERATOR_KINDS, OWNERSHIP, SUB_PERIODS, TRANSMISSIONS, cleanRates, daysBetween, regKey, subscriptionWindow,
  type OperatorKind, type RentalUnit, type SubPeriod,
} from "./model";
import { H, hireConfig, hireFeeNote, idOf, isListed, localOf, money, newId, now, operatorPublic, ownsKyc, ownsUpload, policyFor, publicUrl, text, vehiclePublic } from "./store";

const PAY = { secrets: [...SMS_SECRETS, LIPILA_API_KEY] };
const MAX_PHOTOS = 8;

async function userOf(uid: string) {
  const u = (await db.doc(`users/${uid}`).get()).data();
  if (!u) throw new HttpsError("failed-precondition", "Finish setting up your account first.");
  return { countryCode: String(u.countryCode ?? "ZM"), msisdn: String(u.msisdn ?? ""), fullName: String(u.fullName ?? "") };
}
async function countryOnOrThrow(cc: string) {
  const c = await hireConfig();
  if (c.countries[cc] !== true) throw new HttpsError("failed-precondition", "Car hire isn't open in your country yet.");
  return c;
}

/* ------------------------------------------------------------------ categories */

export const hire_categories = onCall(async () => {
  const s = await H.categories().where("active", "==", true).get();
  return { categories: s.docs.map((d) => ({ id: d.id, name: d.get("name"), sort: d.get("sort") ?? 100 })).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)) };
});

/* ------------------------------------------------------------------ operators */

export const hire_operatorGet = onCall(async (req) => {
  const { uid } = requireUser(req);
  const [o, u, c, st] = await Promise.all([H.operator(uid).get(), userOf(uid), hireConfig(), db.doc(`hireStaff/${uid}`).get()]);
  const x = o.data();
  const sd = st.data();
  const staffOp = sd?.active === true && sd.operatorUid ? (await H.operator(String(sd.operatorUid)).get()).data() : undefined;
  const access = fleetAccess(x, sd ? { active: sd.active, role: sd.role, operatorStatus: staffOp?.status } : null);
  return { operator: x ? { ...x, logoUrl: publicUrl(x.logoPath) } : null, countryCode: u.countryCode, open: c.countries[u.countryCode] === true,
    feeNote: await hireFeeNote(String(u.countryCode ?? "ZM")), requiredDocs: OPERATOR_DOCS, kinds: OPERATOR_KINDS,
    access: { ...access, operatorName: access.role && access.role !== "owner" ? (staffOp?.businessName || staffOp?.contactName || null) : null } };
});

/** Create or edit the operator profile. Changing documents or identity after verification sends it back for review. */
export const hire_operatorSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const u = await userOf(uid);
  await countryOnOrThrow(u.countryCode);
  const d = req.data ?? {};
  const cur = (await H.operator(uid).get()).data();
  if (cur?.status === "SUSPENDED") throw new HttpsError("failed-precondition", "Your operator account is suspended. Contact support.");
  const kind = String(d.kind ?? cur?.kind ?? "") as OperatorKind;
  if (!(OPERATOR_KINDS as readonly string[]).includes(kind)) throw new HttpsError("invalid-argument", "Choose individual or company.");
  const docs: Record<string, string> = { ...(cur?.docs ?? {}) };
  for (const [k, p] of Object.entries(d.docs ?? {})) {
    if (![...OPERATOR_DOCS.COMPANY, "taxCertificate", "authority"].includes(k)) continue;
    if (p === null) { delete docs[k]; continue; }
    if (!ownsKyc(uid, String(p))) throw new HttpsError("permission-denied", "Invalid document.");
    docs[k] = String(p).replace(/^\//, "");
  }
  const logo = d.logoPath === undefined ? cur?.logoPath ?? null : d.logoPath === null ? null : String(d.logoPath);
  let logoPath = logo;
  if (logo && logo !== cur?.logoPath) {
    if (!ownsUpload(uid, logo)) throw new HttpsError("permission-denied", "Invalid logo.");
    const dest = `listing-media/hire/operators/${uid}/logo-${now()}.jpg`;
    await getStorage().bucket().file(logo.replace(/^\//, "")).copy(getStorage().bucket().file(dest)).catch(() => { throw new HttpsError("failed-precondition", "The logo is still uploading. Try again."); });
    logoPath = dest;
  }
  const upd: Record<string, unknown> = {
    uid, kind, countryCode: u.countryCode, contactName: text(d.contactName ?? cur?.contactName ?? u.fullName, 80), phone: cur?.phone ?? u.msisdn,
    businessName: text(d.businessName ?? cur?.businessName ?? "", 80) || null, registrationNo: text(d.registrationNo ?? cur?.registrationNo ?? "", 40) || null,
    tpin: text(d.tpin ?? cur?.tpin ?? "", 20) || null, town: text(d.town ?? cur?.town ?? "", 60), address: text(d.address ?? cur?.address ?? "", 160),
    description: text(d.description ?? cur?.description ?? "", 600), logoPath, docs, updatedAtMs: now(),
  };
  if (kind === "COMPANY" && !upd.businessName) throw new HttpsError("invalid-argument", "Enter the company name.");
  if (!upd.town) throw new HttpsError("invalid-argument", "Enter your town.");
  const identityChanged = cur && (JSON.stringify(cur.docs ?? {}) !== JSON.stringify(docs) || cur.kind !== kind || (cur.registrationNo ?? null) !== upd.registrationNo || (cur.businessName ?? null) !== upd.businessName);
  if (!cur) Object.assign(upd, { status: "DRAFT", createdAtMs: now() });
  else if (identityChanged && cur.status === "VERIFIED") {
    Object.assign(upd, { status: "UNDER_REVIEW", reviewReason: "Details changed after verification" });
    await markFleet(uid, false);
  }
  await H.operator(uid).set(upd, { merge: true });
  return { ok: true, status: (upd.status as string) ?? cur?.status };
});

/** Stamp the operator's verification on their vehicles (search reads it from the vehicle). */
export async function markFleet(uid: string, verified: boolean) {
  const s = await H.vehicles().where("ownerUid", "==", uid).get();
  for (let i = 0; i < s.docs.length; i += 400) {
    const b = db.batch();
    s.docs.slice(i, i + 400).forEach((d) => b.update(d.ref, { operatorVerified: verified, updatedAtMs: now() }));
    await b.commit();
  }
}

export const hire_operatorSubmit = onCall(async (req) => {
  const { uid } = requireUser(req);
  const s = await H.operator(uid).get();
  const o = s.data();
  if (!o) throw new HttpsError("failed-precondition", "Fill in your operator details first.");
  if (!["DRAFT", "REJECTED"].includes(o.status)) return { status: o.status };
  const missing = OPERATOR_DOCS[o.kind as OperatorKind].filter((k) => !o.docs?.[k]);
  if (missing.length) throw new HttpsError("failed-precondition", `Upload: ${missing.join(", ")}.`, { missing });
  await s.ref.update({ status: "PENDING", submittedAtMs: now(), updatedAtMs: now(), history: FieldValue.arrayUnion({ status: "PENDING", atMs: now(), by: uid }) });
  return { status: "PENDING" };
});

/* ------------------------------------------------------------------ vehicles */

const yearNow = () => new Date().getUTCFullYear();
/** Create or edit a vehicle. Identity or document changes on an approved vehicle send it back for review. */
export const hire_vehicleSave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const op = (await H.operator(uid).get()).data();
  if (!op) throw new HttpsError("failed-precondition", "Set up your car hire operator profile first.");
  if (op.status === "SUSPENDED") throw new HttpsError("failed-precondition", "Your operator account is suspended.");
  const d = req.data ?? {};
  if (!d.id && op.status !== "VERIFIED") throw new HttpsError("failed-precondition", FLEET_LOCKED);
  const id = d.id ? idOf(d.id, "vehicle") : newId("HV");
  const ref = H.vehicle(id);
  const cur = d.id ? (await ref.get()).data() : undefined;
  if (d.id && (!cur || cur.ownerUid !== uid)) throw new HttpsError("not-found", "Vehicle not found.");
  if (cur?.status === "SUSPENDED") throw new HttpsError("failed-precondition", "This vehicle is suspended. Contact support.");
  const cc = op.countryCode as string;
  const { currency } = await localOf(cc);
  const pick = <T extends readonly string[]>(v: unknown, list: T, what: string): T[number] => { const s = String(v ?? ""); if (!(list as readonly string[]).includes(s)) throw new HttpsError("invalid-argument", `Choose the ${what}.`); return s as T[number]; };
  const categoryId = idOf(d.categoryId ?? cur?.categoryId, "category");
  const cat = (await H.category(categoryId).get()).data();
  if (!cat || cat.active === false) throw new HttpsError("invalid-argument", "Choose a category.");
  const year = Math.round(Number(d.year ?? cur?.year));
  if (!Number.isFinite(year) || year < 1980 || year > yearNow() + 1) throw new HttpsError("invalid-argument", "Check the year.");
  const reg = text(d.registration ?? cur?.registration, 16).toUpperCase();
  if (reg.replace(/[^A-Z0-9]/g, "").length < 3) throw new HttpsError("invalid-argument", "Enter the registration number.");
  const rates = cleanRates(d.rates ?? cur?.rates);
  if (typeof rates === "string") throw new HttpsError("invalid-argument", rates);
  const int = (v: unknown, lo: number, hi: number, what: string, dflt: number | null = null) => {
    if (v === undefined || v === null || v === "") return dflt;
    const n = Math.round(Number(v)); if (!Number.isFinite(n) || n < lo || n > hi) throw new HttpsError("invalid-argument", `Check the ${what}.`); return n;
  };
  const docs: Record<string, string> = { ...(cur?.docs ?? {}) };
  for (const [k, p] of Object.entries(d.docs ?? {})) {
    if (!["ownership", "insurance", "fitness", "roadTax", "authority"].includes(k)) continue;
    if (p === null) { delete docs[k]; continue; }
    if (!ownsKyc(uid, String(p))) throw new HttpsError("permission-denied", "Invalid document.");
    docs[k] = String(p).replace(/^\//, "");
  }
  // photos: new uploads are copied to public listing-media; kept photos stay
  let photos: { path: string }[] = cur?.photos ?? [];
  if (Array.isArray(d.photos)) {
    const keep = new Set(photos.map((p) => p.path));
    const out: { path: string }[] = [];
    const bucket = getStorage().bucket();
    for (const raw of d.photos.slice(0, MAX_PHOTOS)) {
      const p = String(raw ?? "").replace(/^\//, "");
      if (keep.has(p)) { out.push({ path: p }); continue; }
      if (!ownsUpload(uid, p)) throw new HttpsError("permission-denied", "Invalid photo.");
      const dest = `listing-media/hire/${id}/${now()}-${out.length}.jpg`;
      try { await bucket.file(p).copy(bucket.file(dest)); } catch { throw new HttpsError("failed-precondition", "A photo is still uploading. Try again in a moment."); }
      out.push({ path: dest });
    }
    photos = out;
  }
  const ownership = pick(d.ownership ?? cur?.ownership ?? "OWNER", OWNERSHIP, "ownership");
  const fuel = pick(d.fuel ?? cur?.fuel, FUELS, "fuel");
  const v: Record<string, unknown> = {
    ownerUid: uid, countryCode: cc, currency, categoryId, categoryName: cat.name, make: text(d.make ?? cur?.make, 30), model: text(d.model ?? cur?.model, 40), year,
    colour: text(d.colour ?? cur?.colour, 20), registration: reg, vin: text(d.vin ?? cur?.vin ?? "", 20).toUpperCase() || null, engineNo: text(d.engineNo ?? cur?.engineNo ?? "", 30) || null,
    seats: int(d.seats ?? cur?.seats, 1, 80, "seats"), fuel, transmission: pick(d.transmission ?? cur?.transmission, TRANSMISSIONS, "transmission"),
    mileageKm: int(d.mileageKm ?? cur?.mileageKm, 0, 2_000_000, "mileage"), ownership, town: text(d.town ?? cur?.town ?? op.town, 60), branch: text(d.branch ?? cur?.branch ?? "", 60) || null,
    rates, depositMinor: int(d.depositMinor ?? cur?.depositMinor, 0, 1e10, "deposit", 0), mileageKmPerDay: int(d.mileageKmPerDay ?? cur?.mileageKmPerDay, 1, 10_000, "daily mileage limit"),
    minDriverAge: int(d.minDriverAge ?? cur?.minDriverAge, 18, 80, "minimum driver age"), selfDrive: (d.selfDrive ?? cur?.selfDrive) !== false,
    chauffeur: (d.chauffeur ?? cur?.chauffeur) === true, delivery: (d.delivery ?? cur?.delivery) === true, description: text(d.description ?? cur?.description ?? "", 1000),
    features: (Array.isArray(d.features) ? d.features : cur?.features ?? []).slice(0, 20).map((f: unknown) => text(f, 30)).filter(Boolean),
    ev: fuel === "Electric" || fuel === "Plug-in hybrid" ? { rangeKm: int(d.ev?.rangeKm ?? cur?.ev?.rangeKm, 1, 2000, "range"), connector: text(d.ev?.connector ?? cur?.ev?.connector ?? "", 30) || null } : null,
    evPolicy: fuel === "Electric" || fuel === "Plug-in hybrid" ? { minReturnPct: int(d.evPolicy?.minReturnPct ?? cur?.evPolicy?.minReturnPct, 0, 100, "minimum return charge"), chargePerPctMinor: int(d.evPolicy?.chargePerPctMinor ?? cur?.evPolicy?.chargePerPctMinor, 0, 1e8, "charge per percent") } : null,
    docs, photos, operatorVerified: op.status === "VERIFIED", updatedAtMs: now(),
  };
  if (!v.make || !v.model) throw new HttpsError("invalid-argument", "Enter the make and model.");
  if (!v.selfDrive && !v.chauffeur) throw new HttpsError("invalid-argument", "Offer self-drive, chauffeur-driven, or both.");
  const key = regKey(cc, reg);
  const identityChanged = cur && (cur.registration !== reg || JSON.stringify(cur.docs ?? {}) !== JSON.stringify(docs) || cur.make !== v.make || cur.model !== v.model || cur.year !== year || cur.categoryId !== categoryId);
  await db.runTransaction(async (tx) => {
    const r = await tx.get(H.reg(key));
    if (r.exists && r.get("vehicleId") !== id) throw new HttpsError("already-exists", "A vehicle with this registration number is already listed.");
    if (cur && cur.registration !== reg) tx.delete(H.reg(regKey(cc, cur.registration)));
    tx.set(H.reg(key), { vehicleId: id, ownerUid: uid, atMs: now() });
    if (!cur) tx.set(ref, { ...v, status: "DRAFT", sub: { status: "NONE", untilMs: null }, busyDays: [], createdAtMs: now() });
    else tx.update(ref, { ...v, ...(identityChanged && cur.status === "APPROVED" ? { status: "PENDING_REVIEW", reviewReason: "Details changed after approval" } : {}) });
  });
  return { id, status: !cur ? "DRAFT" : identityChanged && cur.status === "APPROVED" ? "PENDING_REVIEW" : cur.status };
});

/**
 * "Write it for me" on the hire vehicle form: a description from the details on the screen (saved or not). The operator
 * checks it and saves it with the vehicle. Runs inside auto_api, so it needs no new deployed function.
 */
export const hire_aiDescribe = onCall({ secrets: [...SMS_SECRETS, GEMINI_API_KEY], timeoutSeconds: 60 }, async (req) => {
  const { uid } = requireUser(req);
  const op = (await H.operator(uid).get()).data();
  if (!op) throw new HttpsError("failed-precondition", "Set up your car hire operator profile first.");
  const car = cleanHireCar(req.data);
  if (!car.make || !car.model) throw new HttpsError("invalid-argument", "Enter the make and model first.");
  const tpl = hireTemplate(car), facts = hireFacts(car);
  const { adQuota, adQuotaReturn } = await import("../adgen");
  if (!(await adQuota(`hire_${uid}`, 30))) return { description: tpl, source: "TEMPLATE", note: "You've used the writing assistant 30 times today, so here's a factual description from your details." };
  try {
    const r = await (await import("../aiwriter")).writeChecked({ feature: "hire", parts: [], prompt: hirePrompt(car), budgetMs: 40_000,
      check: (j) => (String(j?.description ?? "").trim() ? untrue(j.description, facts) : ["The description is empty."]) });
    const t = trustedText(r.answer.description, facts, tpl, 1000);
    return { description: t.text, source: t.source, note: t.source === "AI" ? null : "The assistant's text included something not in your details, so a factual version is shown." };
  } catch (e) {
    logger.info("hire ai", String((e as Error)?.message ?? e).slice(0, 160)); await adQuotaReturn(`hire_${uid}`);
    return { description: tpl, source: "TEMPLATE", note: "The writing assistant isn't available right now, so here's a factual description from your details." };
  }
});

export const hire_vehicleSubmit = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "vehicle");
  const s = await H.vehicle(id).get();
  const v = s.data();
  if (!v || v.ownerUid !== uid) throw new HttpsError("not-found", "Vehicle not found.");
  if (!["DRAFT", "REJECTED"].includes(v.status)) return { status: v.status };
  const need = ["ownership", "insurance", ...(v.ownership === "AUTHORISED" ? ["authority"] : [])].filter((k) => !v.docs?.[k]);
  if (need.length) throw new HttpsError("failed-precondition", `Upload: ${need.join(", ")}.`, { missing: need });
  if ((v.photos ?? []).length < 3) throw new HttpsError("failed-precondition", "Add at least 3 photos (front, side and inside).");
  await s.ref.update({ status: "PENDING_REVIEW", submittedAtMs: now(), updatedAtMs: now(), history: FieldValue.arrayUnion({ status: "PENDING_REVIEW", atMs: now(), by: uid }) });
  return { status: "PENDING_REVIEW" };
});

/** Operator pauses or resumes taking bookings (existing bookings are kept). Maintenance is set the same way. */
export const hire_vehicleStatus = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "vehicle");
  const to = String(req.data?.status ?? "");
  if (!["PAUSED", "APPROVED", "MAINTENANCE"].includes(to)) throw new HttpsError("invalid-argument", "Choose pause, resume or maintenance.");
  const s = await H.vehicle(id).get();
  const v = s.data();
  if (!v || v.ownerUid !== uid) throw new HttpsError("not-found", "Vehicle not found.");
  if (!["APPROVED", "PAUSED", "MAINTENANCE"].includes(v.status) || (to === "APPROVED" && !v.approvedAtMs)) throw new HttpsError("failed-precondition", "This vehicle isn't approved yet.");
  await s.ref.update({ status: to, updatedAtMs: now() });
  return { status: to };
});

export const hire_myVehicles = onCall(async (req) => {
  const { uid } = requireUser(req);
  const s = await H.vehicles().where("ownerUid", "==", uid).limit(300).get();
  const t = now();
  const u = await userOf(uid);
  return { feeNote: await hireFeeNote(String(u.countryCode ?? "ZM")), vehicles: s.docs.map((d) => { const v = d.data(); return { ...vehiclePublic(d.id, v, t), registration: v.registration, status: v.status, reviewNote: v.reviewNote ?? null,
    sub: v.sub ?? null, docs: Object.keys(v.docs ?? {}), photoPaths: (v.photos ?? []).map((p: any) => p.path) }; }).sort((a, b) => a.title.localeCompare(b.title)) };
});

/* ------------------------------------------------------------------ subscriptions (per vehicle) */

/** Prices for each period from the active policies (category-specific first). Nothing is shown if no price is set. */
export const hire_subscriptionQuote = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "vehicle");
  const v = (await H.vehicle(id).get()).data();
  if (!v || v.ownerUid !== uid) throw new HttpsError("not-found", "Vehicle not found.");
  const out = [] as { period: SubPeriod; priceMinor: number; policyId: string; version: number }[];
  for (const p of SUB_PERIODS) {
    const pol = await policyFor("vehicle_subscription", v.countryCode, v.currency, v.categoryId, p);
    if (pol) out.push({ period: p, priceMinor: pol.fixedMinor, policyId: pol.id, version: pol.version, maxCount: MAX_PERIODS[p] } as any);
  }
  return { currency: v.currency, options: out, sub: v.sub ?? null, canPay: v.status === "APPROVED" || v.status === "PAUSED" || v.status === "MAINTENANCE",
    message: out.length ? null : "Subscription prices for this category aren't set yet. SeloNaChipa will publish them soon." };
});

/** Pay a period by mobile money (`SELO-HSB-<key>-<n>`). The listing goes live once the payment is confirmed. */
export const hire_subscriptionPay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "vehicle");
  const period = String(req.data?.period ?? "") as SubPeriod;
  if (!(SUB_PERIODS as readonly string[]).includes(period)) throw new HttpsError("invalid-argument", "Choose monthly, quarterly or annual.");
  const u = await userOf(uid);
  const msisdn = String(req.data?.msisdn ?? u.msisdn);
  const v0 = (await H.vehicle(id).get()).data();
  if (!v0 || v0.ownerUid !== uid) throw new HttpsError("not-found", "Vehicle not found.");
  await countryOnOrThrow(v0.countryCode);
  if (!["APPROVED", "PAUSED", "MAINTENANCE"].includes(v0.status)) throw new HttpsError("failed-precondition", "The vehicle must be approved before you subscribe.");
  const pol = await policyFor("vehicle_subscription", v0.countryCode, v0.currency, v0.categoryId, period, now(), true);
  if (!pol) throw new HttpsError("failed-precondition", "Subscription prices for this category aren't set yet.");
  const count = Math.round(Number(req.data?.count ?? 1));
  if (!Number.isFinite(count) || count < 1 || count > MAX_PERIODS[period]) throw new HttpsError("invalid-argument", `Pay between 1 and ${MAX_PERIODS[period]} ${period.toLowerCase()} periods at once.`);
  const amount = pol.fixedMinor * count;
  const key = `S${id}${period[0]}`;
  const res = await db.runTransaction(async (tx) => {
    const ps = await tx.get(H.subPay(key));
    const p = ps.data();
    if (p?.status === "PENDING" && now() - (p.startedAtMs ?? 0) < 10 * 60_000) return { state: "PENDING" as const, amount: p.amountMinor as number };
    const attempt = (p?.attempts ?? 0) + 1;
    if (attempt > 50) throw new HttpsError("resource-exhausted", "Too many payment attempts. Contact support.");
    const ref = `SELO-HSB-${key}-${attempt}`;
    tx.set(H.subPay(key), { vehicleId: id, ownerUid: uid, period, count, unitMinor: pol.fixedMinor, amountMinor: amount, currency: v0.currency, countryCode: v0.countryCode, msisdn,
      policy: { id: pol.id, version: pol.version }, attempts: attempt, pendingRef: ref, status: "PENDING", startedAtMs: now(), refs: FieldValue.arrayUnion(ref), updatedAtMs: now() }, { merge: true });
    tx.update(H.vehicle(id), { "sub.pendingRef": ref, "sub.pendingPeriod": period, updatedAtMs: now() });
    return { state: "START" as const, ref, amount };
  });
  if (res.state === "PENDING") return { status: "PAYMENT_PENDING", message: `Approve ${money(res.amount, v0.currency)} on your phone.` };
  const r = await lipila.collect(res.ref, res.amount, msisdn, `SeloNaChipa car hire listing (${count} × ${period.toLowerCase()})`, v0.currency).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    await H.subPay(key).update({ status: "FAILED", pendingRef: null, updatedAtMs: now() });
    await H.vehicle(id).update({ "sub.pendingRef": null, updatedAtMs: now() });
    throw new HttpsError("unavailable", `${operatorLabel(msisdn)} couldn't start the payment. Nothing was charged.`);
  }
  return { status: "PAYMENT_PENDING", message: `Approve ${money(res.amount, v0.currency)} on ${msisdn}. Your listing goes live once it's paid.` };
});

/** Provider callback for SELO-HSB-… (verified webhook → processLipilaEvent). Applies each payment once. */
export async function onHireSubscriptionPayment(reference: string, ok: boolean, status: string) {
  const m = /^SELO-HSB-(S[A-Za-z0-9]{4,64}[MQA])-(\d{1,3})$/.exec(reference);
  if (!m) { logger.warn("hire subscription: unknown reference", { reference }); return; }
  const key = m[1];
  const out = await db.runTransaction(async (tx) => {
    const ps = await tx.get(H.subPay(key));
    const p = ps.data();
    if (!p) return null;
    const vs = await tx.get(H.vehicle(p.vehicleId));
    const v = vs.data();
    if (!ok) {
      if (p.status === "PENDING" && p.pendingRef === reference) {
        tx.update(ps.ref, { status: "FAILED", pendingRef: null, providerStatus: String(status).slice(0, 40), updatedAtMs: now() });
        if (v?.sub?.pendingRef === reference) tx.update(vs.ref, { "sub.pendingRef": null });
        return { kind: "failed" as const, p };
      }
      return null;
    }
    const paid: string[] = p.paidRefs ?? [];
    if (paid.includes(reference)) return null; // duplicate callback
    if (!v) return null;
    const w = subscriptionWindow(v.sub, p.period, now(), Number(p.count ?? 1));
    tx.update(ps.ref, { status: "PAID", pendingRef: null, paidRefs: FieldValue.arrayUnion(reference), lastPaidAtMs: now(), providerStatus: String(status).slice(0, 40), updatedAtMs: now() });
    tx.update(vs.ref, { sub: { status: "ACTIVE", period: p.period, periods: Number(p.count ?? 1), startMs: w.startMs, untilMs: w.untilMs, lastRef: reference, pendingRef: null, remindedFor: null }, updatedAtMs: now() });
    tx.set(db.doc(`platformRevenue/rev_hiresub_${reference}`), { source: "vehicle_subscription", kind: "vehicle_subscription", vehicleId: p.vehicleId, ownerUid: p.ownerUid,
      period: p.period, periods: Number(p.count ?? 1), countryCode: p.countryCode, currency: p.currency, amountNgwee: p.amountMinor, policy: p.policy, refundable: false, reference, at: FieldValue.serverTimestamp() });
    postJournal(tx, { key: `hsb_${reference}`, category: "vehicle_subscription", currency: p.currency, ref: reference, meta: { vehicleId: p.vehicleId, ownerUid: p.ownerUid, period: p.period },
      lines: [{ account: "asset:payments_clearing", debitMinor: p.amountMinor }, { account: "revenue:vehicle_subscription", creditMinor: p.amountMinor }] });
    return { kind: "paid" as const, p, untilMs: w.untilMs, dup: p.status === "PAID" && p.lastPaidAtMs && now() - p.lastPaidAtMs < 60_000 };
  });
  if (!out) return;
  if (out.kind === "failed") { await notify(out.p.ownerUid, "Listing payment didn't go through", "Nothing was charged. Open My hire fleet to try again.", "HIRE", "selo://hire/fleet").catch(() => undefined); return; }
  await notify(out.p.ownerUid, "Your car is listed for hire", `Paid until ${new Date(out.untilMs).toISOString().slice(0, 10)}.`, "HIRE", "selo://hire/fleet").catch(() => undefined);
}

/* ------------------------------------------------------------------ search and detail */

export const hire_search = onCall(async (req) => {
  requireUser(req);
  const d = req.data ?? {};
  const cc = String(d.countryCode ?? "ZM").toUpperCase();
  const c = await hireConfig();
  if (c.countries[cc] !== true) return { vehicles: [], open: false, message: "Car hire isn't open in this country yet." };
  const { timeZone } = await localOf(cc);
  const s = await H.vehicles().where("countryCode", "==", cc).where("status", "==", "APPROVED").limit(500).get();
  const t = now();
  const town = text(d.town ?? "", 60).toLowerCase(), q = text(d.q ?? "", 60).toLowerCase();
  const startMs = Number(d.startMs), endMs = Number(d.endMs);
  const days = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs ? daysBetween(startMs, endMs, timeZone) : null;
  const unit = d.unit ? String(d.unit) as RentalUnit : null;
  let list = s.docs.map((x) => ({ id: x.id, v: x.data() })).filter(({ v }) => isListed(v, t))
    .filter(({ v }) => !d.categoryId || v.categoryId === d.categoryId)
    .filter(({ v }) => !town || String(v.town ?? "").toLowerCase().includes(town))
    .filter(({ v }) => !q || `${v.make} ${v.model} ${v.categoryName}`.toLowerCase().includes(q))
    .filter(({ v }) => !unit || !!v.rates?.[unit])
    .filter(({ v }) => !d.chauffeur || v.chauffeur === true)
    .filter(({ v }) => !d.transmission || v.transmission === d.transmission)
    .filter(({ v }) => !d.fuel || (d.fuel === "Electric" ? ["Electric", "Plug-in hybrid"].includes(v.fuel) : v.fuel === d.fuel))
    .filter(({ v }) => !d.minSeats || Number(v.seats ?? 0) >= Number(d.minSeats))
    .filter(({ v }) => !days || !days.some((k) => (v.busyDays ?? []).includes(k)));
  const rateOf = (v: any) => Number(v.rates?.[unit ?? "DAY"] ?? v.rates?.DAY ?? Object.values(v.rates ?? {})[0] ?? 0);
  if (d.sort === "price") list = list.sort((a, b) => rateOf(a.v) - rateOf(b.v));
  else list = list.sort((a, b) => Number(b.v.rating?.count ?? 0) - Number(a.v.rating?.count ?? 0) || (b.v.sub?.startMs ?? 0) - (a.v.sub?.startMs ?? 0));
  return { open: true, vehicles: list.slice(0, 100).map(({ id, v }) => { const p = vehiclePublic(id, v, t); return { ...p, busyDays: undefined, description: undefined }; }) };
});

export const hire_vehicle = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "vehicle");
  const v = (await H.vehicle(id).get()).data();
  if (!v || (!isListed(v) && v.ownerUid !== uid)) throw new HttpsError("not-found", "This vehicle isn't available for hire.");
  const op = (await H.operator(v.ownerUid).get()).data();
  const fee = await policyFor("booking_fee", v.countryCode, v.currency, v.categoryId, null);
  return { vehicle: vehiclePublic(id, v), operator: operatorPublic(v.ownerUid, op), bookingFee: fee ? { fixedMinor: fee.fixedMinor, pct: fee.pct, minMinor: fee.minMinor, maxMinor: fee.maxMinor } : null,
    confirmHours: (await hireConfig()).confirmHours };
});
