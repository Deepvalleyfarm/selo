/**
 * Car Hire — Firestore paths, config, policy lookup and public views. All collections are server-only (rules deny
 * clients); the app and back office go through callables.
 *
 *   hireConfig/main                      countries on/off, timers, maker-checker, booking payments switch (audited)
 *   autoCategories/{id}                  vehicle categories (Super Admin)
 *   commercialPolicies/{id}              versioned prices/commissions/fees with maker-checker status
 *   hireOperators/{uid}                  operator profile, documents (kyc/ paths), verification status
 *   fleetVehicles/{id}                   rental vehicle; /calendar/{YYYYMMDD} day locks
 *   hireRegs/{CC_REG}                    one listing per registration number
 *   hireSubPayments/{key}                subscription payment attempts (SELO-HSB-…)
 *   rentals/{id}                         booking state machine; /timeline/{auto}
 *   hirePayExceptions/{ref}              payments that arrived for a booking that was no longer payable (finance review)
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../config";
import { formatMoney } from "../country/commerce";
import { DEFAULT_COMMISSION_PCT, DEFAULT_HIRE, applyPolicy, mergeHire, resolvePolicy, type HireConfig, type Policy, type Stream } from "./model";

export const H = {
  config: () => db.doc("hireConfig/main"),
  category: (id: string) => db.doc(`autoCategories/${id}`),
  categories: () => db.collection("autoCategories"),
  policy: (id: string) => db.doc(`commercialPolicies/${id}`),
  policies: () => db.collection("commercialPolicies"),
  operator: (uid: string) => db.doc(`hireOperators/${uid}`),
  operators: () => db.collection("hireOperators"),
  vehicle: (id: string) => db.doc(`fleetVehicles/${id}`),
  vehicles: () => db.collection("fleetVehicles"),
  day: (vehicleId: string, day: string) => db.doc(`fleetVehicles/${vehicleId}/calendar/${day}`),
  reg: (key: string) => db.doc(`hireRegs/${key}`),
  subPay: (key: string) => db.doc(`hireSubPayments/${key}`),
  rental: (id: string) => db.doc(`rentals/${id}`),
  rentals: () => db.collection("rentals"),
  exception: (ref: string) => db.doc(`hirePayExceptions/${ref}`),
};

let cache: { at: number; v: HireConfig & { bookingPayments: Record<string, boolean> } } | null = null;
/** Config with defaults. `bookingPayments` (per country, default off) gates taking rental payments online. */
export async function hireConfig(force = false) {
  if (!force && cache && Date.now() - cache.at < 15_000) return cache.v;
  const raw = (await H.config().get()).data() ?? {};
  const bookingPayments = Object.fromEntries(Object.entries(raw.bookingPayments ?? {}).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>;
  cache = { at: Date.now(), v: { ...mergeHire(raw), bookingPayments } };
  return cache.v;
}
export const clearHireCache = () => { cache = null; policyCache = null; };
export { DEFAULT_HIRE };

/** Country currency and time zone (Zambia: ZMW, Africa/Lusaka). */
export async function localOf(cc: string): Promise<{ currency: string; timeZone: string }> {
  if (cc === "ZM") return { currency: "ZMW", timeZone: "Africa/Lusaka" };
  const ctx = await (await import("../country/local")).localContext(cc);
  if (!ctx) throw new HttpsError("failed-precondition", "SeloNaChipa isn't open in this country yet.");
  return { currency: ctx.currency, timeZone: ctx.timezone || "UTC" };
}

let policyCache: { at: number; list: Policy[] } | null = null;
/** ACTIVE policies (small set; cached briefly). */
export async function activePolicies(force = false): Promise<Policy[]> {
  if (!force && policyCache && Date.now() - policyCache.at < 15_000) return policyCache.list;
  const s = await H.policies().where("status", "==", "ACTIVE").limit(500).get();
  policyCache = { at: Date.now(), list: s.docs.map((d) => ({ id: d.id, ...(d.data() as any) })) };
  return policyCache.list;
}
export async function policyFor(stream: Stream, cc: string, currency: string, categoryId: string | null, period: string | null, atMs = Date.now(), force = false) {
  return resolvePolicy(await activePolicies(force), { stream, countryCode: cc, currency, categoryId, period }, atMs);
}

/** What the operator is told before listing a vehicle or sending a quotation. */
export async function hireFeeNote(cc: string, categoryId: string | null = null, unit: string | null = null): Promise<string | null> {
  const local = await localOf(cc).catch(() => null);
  if (!local) return null;
  const p = await policyFor("rental_commission", cc, local.currency, categoryId, unit) ?? { fixedMinor: 0, pct: DEFAULT_COMMISSION_PCT, minMinor: null, maxMinor: null };
  const fee = Math.min(300_000, applyPolicy(p, 300_000));
  return `SeloNaChipa takes ${p.pct}%${p.fixedMinor ? ` plus ${money(p.fixedMinor, local.currency)}` : ""} of the hire charges when a hire completes. Example: on ${money(300_000, local.currency)} you receive ${money(300_000 - fee, local.currency)}. The deposit isn't charged.`;
}

export const money = (minor: number, currency: string) => formatMoney(Math.round(minor), currency);
export const now = () => Date.now();
export const text = (v: unknown, max = 500) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, max);
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Short ids usable inside payment references (no hyphens). */
export const newId = (prefix: string) => `${prefix}${Array.from({ length: 10 }, () => ALPHA[Math.floor(Math.random() * 32)]).join("")}`;
export const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
export function idOf(v: unknown, what = "id"): string {
  const s = String(v ?? "");
  if (!ID_RE.test(s)) throw new HttpsError("invalid-argument", `Invalid ${what}.`);
  return s;
}
export const ownsUpload = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`listing-uploads/${uid}/`);
export const ownsKyc = (uid: string, p: string) => p.replace(/^\//, "").startsWith(`kyc/${uid}/`);

export function publicUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//.test(path)) return path;
  const bucket = process.env.STORAGE_BUCKET || process.env.FIREBASE_STORAGE_BUCKET || `${process.env.GCLOUD_PROJECT ?? "mabala-f2d65"}.appspot.com`;
  return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path.replace(/^\//, ""))}?alt=media`;
}

export function timeline(tx: Transaction | FirebaseFirestore.WriteBatch, rentalId: string, event: string, by: string, extra: Record<string, unknown> = {}) {
  (tx as Transaction).set(db.collection(`rentals/${rentalId}/timeline`).doc(), { event, by, ...extra, atMs: Date.now(), at: FieldValue.serverTimestamp() });
}

/* ------------------------------------------------------------------ views */

export function operatorPublic(uid: string, o: any) {
  if (!o) return null;
  const r = o.rating ?? {};
  return { uid, name: o.businessName || o.contactName || "Operator", kind: o.kind, verified: o.status === "VERIFIED", town: o.town ?? null,
    logoUrl: publicUrl(o.logoPath), rating: r.count ? { avg: Math.round((r.sum / r.count) * 10) / 10, count: r.count } : null,
    note: o.status === "VERIFIED" ? "Identity and business documents checked by SeloNaChipa staff." : null };
}
/** What a customer sees about a vehicle (no registration number, VIN, documents or owner details). */
export function vehiclePublic(id: string, v: any, nowMs = Date.now()) {
  const photos = (v.photos ?? []).map((p: any) => publicUrl(p.path)).filter(Boolean);
  return { id, title: `${v.year ?? ""} ${v.make ?? ""} ${v.model ?? ""}`.trim(), make: v.make, model: v.model, year: v.year, categoryId: v.categoryId,
    categoryName: v.categoryName ?? null, colour: v.colour ?? null, seats: v.seats ?? null, fuel: v.fuel ?? null, transmission: v.transmission ?? null,
    town: v.town ?? null, countryCode: v.countryCode, currency: v.currency, rates: v.rates ?? {}, depositMinor: v.depositMinor ?? 0,
    selfDrive: v.selfDrive !== false, chauffeur: v.chauffeur === true, delivery: v.delivery === true, mileageKmPerDay: v.mileageKmPerDay ?? null,
    minDriverAge: v.minDriverAge ?? null, description: v.description ?? "", features: v.features ?? [], photos, coverUrl: photos[0] ?? null,
    operatorUid: v.ownerUid, ev: v.fuel === "Electric" || v.fuel === "Plug-in hybrid" ? { rangeKm: v.ev?.rangeKm ?? null, connector: v.ev?.connector ?? null } : null,
    busyDays: (v.busyDays ?? []).filter((d: string) => d >= dayStamp(nowMs)).sort(), listed: isListed(v, nowMs) };
}
const dayStamp = (ms: number) => new Date(ms - 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
/** Shown in search: approved, operator verified, subscription paid up. */
export const isListed = (v: any, nowMs = Date.now()) => v?.status === "APPROVED" && v?.operatorVerified === true && Number(v?.sub?.untilMs ?? 0) > nowMs && v?.sub?.status !== "SUSPENDED" && v?.complianceHold !== true;

/**
 * Who is acting for an operator: the owner themself, or a staff member (hireStaff/{uid}) with a role. Staff act on the
 * owner's bookings and vehicles within their role's permissions.
 */
/** Refuses new fleet business until the operator's application is approved (see fleetAccess). */
export async function requireVerifiedOperator(opUid: string) {
  const { FLEET_LOCKED } = await import("./model");
  const o = (await H.operator(opUid).get()).data();
  if (o?.status !== "VERIFIED") throw new HttpsError("failed-precondition", FLEET_LOCKED);
}
export async function actingOperator(uid: string, perm: import("./model").StaffPerm, forOperator?: string): Promise<{ opUid: string; role: import("./model").StaffRole }> {
  const { can } = await import("./model");
  if (!forOperator || forOperator === uid) {
    const s = (await db.doc(`hireStaff/${uid}`).get()).data();
    if (s?.active === true && (!forOperator || s.operatorUid === forOperator)) {
      if (!can(s.role, perm)) throw new HttpsError("permission-denied", "Your staff role can't do this.");
      return { opUid: s.operatorUid, role: s.role };
    }
    return { opUid: uid, role: "owner" };
  }
  const s = (await db.doc(`hireStaff/${uid}`).get()).data();
  if (s?.active !== true || s.operatorUid !== forOperator) throw new HttpsError("not-found", "Booking not found.");
  if (!can(s.role, perm)) throw new HttpsError("permission-denied", "Your staff role can't do this.");
  return { opUid: forOperator, role: s.role };
}

export function rentalView(id: string, r: any, as: "customer" | "operator" | "admin") {
  const base: any = { id, state: r.state, vehicleId: r.vehicleId, vehicleTitle: r.vehicleTitle, coverUrl: r.coverUrl ?? null, categoryName: r.categoryName ?? null,
    operatorUid: r.operatorUid, operatorName: r.operatorName, customerName: r.customerName, countryCode: r.countryCode, currency: r.currency,
    startMs: r.startMs, endMs: r.endMs, unit: r.unit, chauffeur: !!r.chauffeur, delivery: r.delivery ?? null, note: r.note ?? null,
    estimateMinor: r.estimateMinor, quote: r.quote ?? null, quoteVersion: r.quoteVersion ?? 0, deadlineMs: r.deadlineMs ?? null,
    payment: r.payment ? { status: r.payment.status, paidMinor: r.payment.paidMinor ?? null, paidAtMs: r.payment.paidAtMs ?? null } : null,
    cancel: r.cancel ?? null, createdAtMs: r.createdAtMs, updatedAtMs: r.updatedAtMs,
    driverSubmitted: r.driverSubmitted === true, driverName: r.driverName ?? null,
    agreement: r.agreement ? { version: r.agreement.version, hash: r.agreement.hash, signedBy: Object.keys(r.agreement.signatures ?? {}) } : null,
    preInspection: r.preInspection ?? null, returnedAtMs: r.returnedAtMs ?? null, deductions: r.deductions ?? [], deductionsMinor: r.deductionsMinor ?? 0,
    acceptByMs: r.acceptByMs ?? null, settlement: r.settlement ? (as === "customer" ? { refundMinor: r.settlement.refundMinor, deductionsMinor: r.settlement.deductionsMinor } : r.settlement) : null,
    disputeOpen: r.disputeOpen === true, walkIn: !!r.walkIn, corporate: r.corporate ? { id: r.corporate.id, name: r.corporate.name, approval: r.corporate.approval ?? null } : null };
  if (as !== "customer") base.customerPhone = r.state === "PENDING_OPERATOR" && as === "operator" ? null : r.customerPhone ?? null;
  if (as !== "operator") base.operatorPhone = ["PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION", "COMPLETED", "DISPUTED"].includes(r.state) || as === "admin" ? r.operatorPhone ?? null : null;
  if (as === "customer" && base.quote) { delete base.quote.commissionPreviewMinor; delete base.quote.operatorNetPreviewMinor; delete base.quote.commissionPolicy; }
  if (as === "admin") base.customerUid = r.customerUid;
  return base;
}
