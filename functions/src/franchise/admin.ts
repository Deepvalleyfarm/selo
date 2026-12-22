/**
 * Franchise Phase 4 — countries, territories, assignments, fee rules and annual franchise subscriptions.
 *
 * Collections (server-only; Firestore rules deny every client read and write):
 *   countries/{iso2}                     currency, precision, timezone, calling code, language, tax, status
 *   territories/{id}                     type, areaIds (geo hierarchy keys), parent, subordinate policy, exclusivity, market data
 *   territoryAssignments/{id}            append-only: operator (platform | partner | temporary), fromMs, toMs, reason, by
 *   franchiseFeeRules/{id}               versioned fee rules (model.ts); a rule used by an invoice is never edited
 *   franchiseSubscriptions/{id}          partner org, territories, amounts, term, status + history
 *     /invoices/{invoiceId}              lines, discounts, tax, total, paid, receipts
 *     /payments/{reference}              one per Lipila collection reference (idempotent)
 *   franchiseLedger/{id}                 subscription money only — never platformRevenue, escrow, rider or merchant ledgers
 *
 * Mutations are Super Admin only (finance may issue renewal invoices, request payment and reconcile). Reads go through
 * requireScopedAdmin so area-limited admins only see territories in their area. Every mutation is audited.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { db, LIPILA_API_KEY, SMS_SECRETS } from "../config";
import { lipila } from "../lipila";
import { normaliseMsisdn } from "../domain";
import { audit, notify } from "../util";
import { geoData } from "../geozones/store";
import { areaChain, inScope, requireScopedAdmin, validateScope, type Scope } from "./scope";
import {
  applyTax, computeStatus, DEFAULT_FEE_PARTIES, DEFAULT_SUB_POLICY, dueReminder, hasOperatingAccess, MARKET_CATEGORIES, nextTerm, priceSubscription, priceTerritories, recommendedFee,
  grantsFor, ruleAt, ruleProblems, TERRITORY_TYPES, type FeeRule, type QuoteLine, type SubPolicy, type SubStatus, type TaxConfig, type Territory,
} from "./model";
import { assignmentAt, type AssignmentLike } from "./successionModel";
import type { Stream } from "./partnerModel";

const ip = (r: CallableRequest) => r.rawRequest?.ip;
const DAY = 86_400_000;
const str = (v: unknown, max = 120) => String(v ?? "").trim().slice(0, max);
const int = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : NaN; };
const ms = (t: any) => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : null);
const SUBS = () => db.collection("franchiseSubscriptions");
const superOnly = (req: CallableRequest) => requireScopedAdmin(req, "super_admin" as any);
const READ_ROLES = ["operations", "finance", "analyst", "compliance"] as const;
/** Franchise partner organisations (decision B1: "Territory Partner", kept apart from the Growth Network). */
export const PARTNER_KIND = "territory_partner";

/* ------------------------------------------------------------------ countries */

const DEFAULT_TAX: TaxConfig = { mode: "not_configured", ratePct: 0, label: "" };

export const admin_country_save = onCall(async (req) => {
  const a = await superOnly(req);
  const code = str(req.data?.code, 2).toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new HttpsError("invalid-argument", "Use the 2-letter country code.");
  const d = req.data ?? {};
  // A symbol typed (or stored earlier) for the currency is read as its ISO code: "K" for Zambia is ZMW.
  const SYMBOL: Record<string, string> = { K: "ZMW", ZK: "ZMW", MK: "MWK", P: "BWP", $: "USD", US$: "USD", R: "ZAR", N$: "NAD", MT: "MZN", TSH: "TZS", KSH: "KES", USH: "UGX", KZ: "AOA", "₦": "NGN" };
  const typed = String(d.currency ?? "").trim().toUpperCase();
  const currency = /^[A-Z]{3}$/.test(typed) ? typed : SYMBOL[typed] ?? typed;
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpsError("invalid-argument", "Use the 3-letter currency code (e.g. ZMW).");
  const taxMode = ["not_configured", "none", "inclusive", "exclusive"].includes(d.tax?.mode) ? d.tax.mode : "not_configured";
  const ratePct = Number(d.tax?.ratePct ?? 0);
  if (!(ratePct >= 0 && ratePct <= 50)) throw new HttpsError("invalid-argument", "Tax rate must be 0–50%.");
  const policy: SubPolicy = {
    renewalDueDays: clampInt(d.policy?.renewalDueDays, 1, 180, DEFAULT_SUB_POLICY.renewalDueDays), invoiceDueDays: clampInt(d.policy?.invoiceDueDays, 1, 90, DEFAULT_SUB_POLICY.invoiceDueDays),
    graceDays: clampInt(d.policy?.graceDays, 0, 90, DEFAULT_SUB_POLICY.graceDays), accessDuringGrace: d.policy?.accessDuringGrace !== false,
    reminderDays: Array.isArray(d.policy?.reminderDays) ? [...new Set((d.policy.reminderDays as unknown[]).map((x) => clampInt(x, 1, 365, 0)).filter((x) => x > 0))].sort((x, y) => y - x).slice(0, 8) : DEFAULT_SUB_POLICY.reminderDays,
  };
  const ref = db.doc(`countries/${code}`);
  const before = (await ref.get()).data() ?? null;
  // Blank calling code, timezone or language: keep what's saved, else the reference data for the country.
  const refData = (await import("../country/reference")).referenceProfile(code);
  const doc = { code, name: str(d.name, 60) || code, currency, precision: clampInt(d.precision, 0, 3, 2), timezone: str(d.timezone, 60) || before?.timezone || refData?.timezone || "Africa/Lusaka",
    callingCode: str(d.callingCode, 6) || before?.callingCode || refData?.callingCode || "", language: str(d.language, 10) || before?.language || refData?.language || "en", tax: { mode: taxMode, ratePct, label: str(d.tax?.label, 20) } as TaxConfig,
    policy, status: d.status === "inactive" ? "inactive" : "active", updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() };
  // A new country other than Zambia starts in planning (franchise Phase 8): nothing opens until it's configured.
  await ref.set(before || code === "ZM" ? doc : { ...doc, operatingStatus: "planning" }, { merge: true });
  try { (await import("../country/routing")).clearCountryCache(); } catch { /* optional */ }
  await audit(a, "franchise.country_save", `countries/${code}`, before, { ...doc, updatedAt: null }, ip(req));
  return { ok: true };
});
function clampInt(v: unknown, lo: number, hi: number, dflt: number) { const n = int(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; }

export async function country(code: string) {
  const c = (await db.doc(`countries/${code}`).get()).data();
  if (!c) throw new HttpsError("failed-precondition", `Country ${code} isn't set up. Add it under Countries first.`);
  return { ...c, tax: (c.tax ?? DEFAULT_TAX) as TaxConfig, policy: { ...DEFAULT_SUB_POLICY, ...(c.policy ?? {}) } as SubPolicy } as any;
}

/* ------------------------------------------------------------------ territories */

/** Territory visible to a scoped admin when any of its areas is in scope. */
export async function territoryVisible(scope: Scope, t: { areaIds?: string[] }) {
  if (scope === null) return true;
  const h = await geoData();
  return (t.areaIds ?? []).some((k) => {
    const [kind, id] = [k.split(":")[0], k.slice(k.indexOf(":") + 1)];
    return inScope(scope, areaChain(h, kind === "zone" ? { zoneId: id } : kind === "city" ? { cityId: id } : kind === "province" ? { provinceId: id } : { countryCode: id }));
  });
}

/** Areas covered by an area key, expanded down the hierarchy (for overlap checks). */
function expand(h: Awaited<ReturnType<typeof geoData>>, key: string): Set<string> {
  const kind = key.split(":")[0], id = key.slice(key.indexOf(":") + 1);
  const out = new Set([key]);
  const cities = kind === "country" ? h.cities.filter((c) => h.provinces.find((p) => p.id === c.provinceId)?.countryCode === id || (id === "ZM" && !h.provinces.some((p) => p.id === c.provinceId)))
    : kind === "province" ? h.cities.filter((c) => c.provinceId === id) : kind === "city" ? h.cities.filter((c) => c.id === id) : [];
  if (kind === "country") h.provinces.filter((p) => (p.countryCode ?? "ZM") === id).forEach((p) => out.add(`province:${p.id}`));
  for (const c of cities) { out.add(`city:${c.id}`); h.zones.filter((z) => z.cityId === c.id).forEach((z) => out.add(`zone:${z.id}`)); }
  return out;
}

export const admin_territory_save = onCall(async (req) => {
  const a = await superOnly(req);
  const d = req.data ?? {};
  const isNew = !d.id;
  const id = isNew ? `ter_${str(d.slug || d.name, 40).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}` : str(d.id, 60);
  if (id === "ter_") throw new HttpsError("invalid-argument", "Give the territory a name.");
  const type = d.type as Territory["type"];
  if (!TERRITORY_TYPES.includes(type)) throw new HttpsError("invalid-argument", "Choose a territory type.");
  const countryCode = str(d.countryCode, 2).toUpperCase() || "ZM";
  await country(countryCode);
  const h = await geoData();
  const v = validateScope(d.areaIds, h, [countryCode]);
  if (v.problems.length) throw new HttpsError("invalid-argument", v.problems.join(" "));
  const parentTerritoryId = d.parentTerritoryId ? str(d.parentTerritoryId, 60) : null;
  if (parentTerritoryId) {
    const p = (await db.doc(`territories/${parentTerritoryId}`).get()).data();
    if (!p || p.countryCode !== countryCode) throw new HttpsError("invalid-argument", "The parent territory must exist and be in the same country.");
    if (parentTerritoryId === id) throw new HttpsError("invalid-argument", "A territory can't be its own parent.");
    // Every area of a subordinate must lie inside its parent.
    const parentAreas = new Set((p.areaIds as string[]).flatMap((k) => [...expand(h, k)]));
    if (!v.scope.every((k) => parentAreas.has(k))) throw new HttpsError("invalid-argument", "A subordinate territory must lie inside its parent's areas.");
  }
  const exclusive = d.exclusive === true;
  // Exclusive rights can't overlap another active exclusive territory, except a parent/subordinate pair.
  if (exclusive) {
    const mine = new Set(v.scope.flatMap((k) => [...expand(h, k)]));
    const others = await db.collection("territories").where("exclusive", "==", true).where("status", "==", "active").get();
    for (const o of others.docs) {
      if (o.id === id || o.id === parentTerritoryId || o.get("parentTerritoryId") === id) continue;
      if ((o.get("areaIds") as string[]).some((k) => [...expand(h, k)].some((x) => mine.has(x)))) throw new HttpsError("failed-precondition", `Exclusive rights would overlap ${o.get("name")}.`);
    }
  }
  const indicators: Record<string, number> = {};
  for (const [k, val] of Object.entries(d.indicators ?? {})) if (Number.isFinite(Number(val)) && Number(val) >= 0) indicators[k] = Number(val);
  const doc = {
    name: str(d.name, 80), type, countryCode, areaIds: v.scope, parentTerritoryId,
    subordinatePolicy: ["included_in_parent", "charged_separately", "combined_fee"].includes(d.subordinatePolicy) ? d.subordinatePolicy : "included_in_parent",
    subordinateFeePct: clampInt(d.subordinateFeePct, 0, 100, 50), exclusive,
    marketCategory: MARKET_CATEGORIES.includes(d.marketCategory) ? d.marketCategory : null, indicators,
    terms: { responsibilities: str(d.terms?.responsibilities, 1000), performance: str(d.terms?.performance, 1000), capacity: str(d.terms?.capacity, 1000),
      minimumStandards: str(d.terms?.minimumStandards, 1000), renewalConditions: str(d.terms?.renewalConditions, 1000), mayAppointSubOperators: d.terms?.mayAppointSubOperators === true },
    status: d.status === "inactive" ? "inactive" : "active",
    // Phase 5: open for partner applications on the public page; the indicative fee shows only if publishFee.
    published: d.published === true, publishFee: d.publishFee === true, publicDescription: str(d.publicDescription, 600),
    updatedBy: a.email, updatedAt: FieldValue.serverTimestamp(),
  };
  const ref = db.doc(`territories/${id}`);
  const before = await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (isNew && cur.exists) throw new HttpsError("already-exists", "A territory with that name already exists.");
    if (!isNew && !cur.exists) throw new HttpsError("not-found", "Territory not found.");
    if (isNew) {
      // A new territory is platform-managed from the start: no territory is ever without an operator.
      const asg = db.collection("territoryAssignments").doc();
      tx.set(asg, { territoryId: id, operatorType: "platform", orgId: null, operatorName: "SeloNaChipa (platform-managed)", fromMs: Date.now(), toMs: null,
        reason: "Territory created", by: a.email, createdAt: FieldValue.serverTimestamp() });
      tx.set(ref, { ...doc, operatingMode: "platform", currentAssignmentId: asg.id, createdAt: FieldValue.serverTimestamp() });
    } else tx.set(ref, doc, { merge: true });
    return cur.exists ? cur.data() : null;
  });
  await audit(a, isNew ? "franchise.territory_create" : "franchise.territory_update", `territories/${id}`, before, { ...doc, updatedAt: null }, ip(req));
  return { ok: true, id };
});

/** Hand a territory to an operator now. Closes the current assignment and appends a new one (history is never rewritten). */
export async function assignTerritory(by: string, territoryId: string, operatorType: "platform" | "partner" | "temporary", orgIdIn: string | null, reason: string) {
  if (!["platform", "partner", "temporary"].includes(operatorType)) throw new HttpsError("invalid-argument", "Choose platform, partner or temporary operator.");
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason (at least 5 characters).");
  let orgId: string | null = null, operatorName = "SeloNaChipa (platform-managed)";
  if (operatorType !== "platform") {
    orgId = str(orgIdIn, 80);
    const org = orgId ? (await db.doc(`orgs/${orgId}`).get()).data() : null;
    if (!org || org.kind !== PARTNER_KIND || org.status !== "active") throw new HttpsError("failed-precondition", "Choose an active Territory Partner organisation.");
    operatorName = org.name ?? orgId;
  }
  const tRef = db.doc(`territories/${territoryId}`);
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const t = await tx.get(tRef);
    if (!t.exists) throw new HttpsError("not-found", "Territory not found.");
    const curId = t.get("currentAssignmentId") as string | undefined;
    const cur = curId ? await tx.get(db.doc(`territoryAssignments/${curId}`)) : null;
    if (cur?.exists && cur.get("operatorType") === operatorType && cur.get("orgId") === orgId) throw new HttpsError("already-exists", "That operator already runs this territory.");
    // Phase 7 (spec §6.2): a territory run by a partner or temporary operator, or under an open succession case, only
    // changes hands through controlled succession — never by a direct reassignment.
    if (t.get("openSuccessionCaseId")) throw new HttpsError("failed-precondition", "This territory has an open succession case. Complete or cancel it first.");
    if (cur?.exists && cur.get("operatorType") !== "platform") throw new HttpsError("failed-precondition", "This territory is run by a partner. Use Controlled Succession to hand it over.");
    if (cur?.exists) tx.update(cur.ref, { toMs: now, endedBy: by, endReason: reason });
    const asg = db.collection("territoryAssignments").doc();
    tx.set(asg, { territoryId, operatorType, orgId, operatorName, fromMs: now, toMs: null, reason, by, previousAssignmentId: curId ?? null, createdAt: FieldValue.serverTimestamp() });
    tx.update(tRef, { currentAssignmentId: asg.id, operatingMode: operatorType, updatedAt: FieldValue.serverTimestamp() });
    return { id: asg.id, previous: cur?.exists ? { id: cur.id, operatorType: cur.get("operatorType"), orgId: cur.get("orgId") } : null };
  });
}

export const admin_territory_assign = onCall(async (req) => {
  const a = await superOnly(req);
  const territoryId = str(req.data?.territoryId, 60), operatorType = req.data?.operatorType, reason = str(req.data?.reason, 300);
  const r = await assignTerritory(a.email, territoryId, operatorType, req.data?.orgId ?? null, reason);
  await audit(a, "franchise.territory_assign", `territories/${territoryId}`, r.previous, { assignmentId: r.id, operatorType, orgId: req.data?.orgId ?? null, reason }, ip(req));
  return { ok: true, assignmentId: r.id };
});

export const admin_territories = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...READ_ROLES);
  const [ts, subs] = await Promise.all([db.collection("territories").limit(1000).get(), SUBS().where("status", "in", ["PENDING", "ACTIVE", "RENEWAL_DUE", "OVERDUE", "GRACE_PERIOD", "SUSPENDED"]).get()]);
  const asgIds = ts.docs.map((d) => d.get("currentAssignmentId")).filter(Boolean) as string[];
  const asgs = asgIds.length ? await db.getAll(...asgIds.map((x) => db.doc(`territoryAssignments/${x}`))) : [];
  const asgById = new Map(asgs.map((s) => [s.id, s.data()]));
  const subByTerritory = new Map<string, any>();
  for (const s of subs.docs) for (const t of s.get("territoryIds") ?? []) subByTerritory.set(t, { id: s.id, status: s.get("status"), expiresMs: s.get("expiresMs") ?? null, partnerOrgId: s.get("partnerOrgId") });
  const out = [];
  for (const d of ts.docs) {
    const t = d.data();
    if (!(await territoryVisible(scope, t))) continue;
    const asg = asgById.get(t.currentAssignmentId);
    out.push({ id: d.id, ...t, updatedAt: ms(t.updatedAt), createdAt: ms(t.createdAt),
      operator: asg ? { type: asg.operatorType, orgId: asg.orgId, name: asg.operatorName, fromMs: asg.fromMs } : null, subscription: subByTerritory.get(d.id) ?? null });
  }
  return { territories: out.sort((x: any, y: any) => x.name.localeCompare(y.name)), countries: (await db.collection("countries").get()).docs.map((c) => ({ code: c.id, ...c.data(), updatedAt: ms(c.get("updatedAt")) })) };
});

export const admin_territory_history = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...READ_ROLES);
  const id = str(req.data?.territoryId, 60);
  const t = (await db.doc(`territories/${id}`).get()).data();
  if (!t || !(await territoryVisible(scope, t))) throw new HttpsError("not-found", "Territory not found.");
  const h = await db.collection("territoryAssignments").where("territoryId", "==", id).orderBy("fromMs", "desc").limit(50).get();
  return { assignments: h.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")) })) };
});

/** Every assignment of a territory (append-only history, including scheduled future ones). */
export async function territoryAssignments(territoryId: string): Promise<AssignmentLike[]> {
  const s = await db.collection("territoryAssignments").where("territoryId", "==", territoryId).get();
  return s.docs.map((d) => ({ id: d.id, ...d.data() }) as AssignmentLike);
}
/** The assignment in force at a moment (Phase 7: future-dated handovers). */
export const assignmentInForce = async (territoryId: string, atMs: number) => assignmentAt(await territoryAssignments(territoryId), atMs);

/** Can this partner organisation operate this territory right now? (Used by the partner portal in Phase 5.) */
export async function partnerOperatingAccess(orgId: string, territoryId: string, nowMs = Date.now(), stream?: Stream):
  Promise<{ allowed: boolean; reason: string; streams?: Stream[] | null }> {
  const t = (await db.doc(`territories/${territoryId}`).get()).data();
  if (!t) return { allowed: false, reason: "no_territory" };
  // Phase 7: the assignment in force at that moment, not the territory's pointer, so a future-dated handover cuts off exactly.
  const asg = await assignmentInForce(territoryId, nowMs);
  if (!asg || asg.orgId !== orgId || asg.operatorType === "platform") return { allowed: false, reason: "not_assigned" };
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  if (org?.status !== "active") return { allowed: false, reason: "org_" + String(org?.status ?? "missing") };
  // Spec §8.1 / test 53: no operating rights without an accepted (or active) agreement covering this territory.
  const agr = await db.collection("franchiseAgreements").where("partnerOrgId", "==", orgId).where("territoryIds", "array-contains", territoryId).get();
  if (!agr.docs.some((d) => ["ACCEPTED", "ACTIVE"].includes(d.get("status")))) return { allowed: false, reason: "no_agreement" };
  const subs = await SUBS().where("partnerOrgId", "==", orgId).where("territoryIds", "array-contains", territoryId).get();
  const c = await country(t.countryCode);
  const live = subs.docs.find((s) => hasOperatingAccess(s.get("status") as SubStatus, c.policy));
  if (!live) return { allowed: false, reason: subs.empty ? "no_subscription" : String(subs.docs[0].get("status")).toLowerCase() };
  // Business components: a subscription bought with components covers only the streams it paid for in this territory.
  const g = live.get("grantedStreams") as Record<string, Stream[]> | undefined;
  const streams = g ? g[territoryId] ?? [] : null;
  if (stream && streams && !streams.includes(stream)) return { allowed: false, reason: `component_not_subscribed:${stream}`, streams };
  return { allowed: true, reason: String(live.get("status")), streams };
}

/* ------------------------------------------------------------------ fee rules */

export const loadRules = async (countryCode: string) =>
  (await db.collection("franchiseFeeRules").where("countryCode", "==", countryCode).get()).docs.map((d) => ({ id: d.id, ...d.data() }) as FeeRule);

/** Save a new fee rule version. A rule already used by an invoice can't be changed: retire it and add a new one. */
export const admin_feeRule_save = onCall(async (req) => {
  const a = await superOnly(req);
  const d = req.data ?? {};
  const countryCode = str(d.countryCode, 2).toUpperCase() || "ZM";
  const c = await country(countryCode);
  const money = (o: unknown) => Object.fromEntries(Object.entries((o ?? {}) as Record<string, unknown>).map(([k, v]) => [k, int(v)]));
  const rule: Omit<FeeRule, "id"> = {
    countryCode, currency: c.currency, effectiveFromMs: int(d.effectiveFromMs ?? Date.now()), effectiveToMs: d.effectiveToMs == null ? null : int(d.effectiveToMs), status: "active",
    fixedByType: money(d.fixedByType), byMarketCategory: money(d.byMarketCategory), territoryOverrides: money(d.territoryOverrides),
    indicatorWeights: Object.fromEntries(Object.entries(d.indicatorWeights ?? {}).map(([k, v]) => [k, Number(v)]).filter(([, v]) => Number.isFinite(v as number))) as any,
    indicatorMin: d.indicatorMin == null ? undefined : int(d.indicatorMin), indicatorMax: d.indicatorMax == null ? undefined : int(d.indicatorMax),
    bundles: Array.isArray(d.bundles) ? d.bundles.slice(0, 5).map((b: any) => ({ minTerritories: int(b.minTerritories), discountPct: Number(b.discountPct) })) : [],
    renewalDiscountPct: Number(d.renewalDiscountPct ?? 0),
    promo: d.promo ? { pct: Number(d.promo.pct), fromMs: int(d.promo.fromMs), toMs: int(d.promo.toMs), label: str(d.promo.label, 40) } : null,
    parties: { ...DEFAULT_FEE_PARTIES, ...(d.parties ?? {}), accounting: "franchise_subscription_revenue" },
    ...quoteFields(d),
  };
  if (rule.indicatorMin === undefined) delete rule.indicatorMin;
  if (rule.indicatorMax === undefined) delete rule.indicatorMax;
  const problems = ruleProblems({ ...rule, id: "x" });
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const ref = await db.collection("franchiseFeeRules").add({ ...rule, createdBy: a.email, createdAt: FieldValue.serverTimestamp(), usedAt: null });
  await audit(a, "franchise.fee_rule_create", `franchiseFeeRules/${ref.id}`, null, rule, ip(req));
  return { ok: true, id: ref.id };
});

/** Territory Partner quoting fields of a fee rule (components, durations, categories, validity, application fee). Only set keys are stored. */
function quoteFields(d: any): Partial<FeeRule> {
  const out: Partial<FeeRule> = {};
  const slug = (v: unknown) => str(v, 30).toLowerCase().replace(/[^a-z0-9_]+/g, "_");
  if (Array.isArray(d.components)) out.components = d.components.slice(0, 20).map((c: any) => {
    const mode = c?.price?.mode;
    const price = mode === "pct_of_territory" ? { mode, pct: Number(c.price.pct) } : mode === "by_type"
      ? { mode, byType: Object.fromEntries(Object.entries(c.price.byType ?? {}).filter(([, v]) => v !== "" && v != null).map(([k, v]) => [k, int(v)])) }
      : { mode: "fixed", amount: int(c?.price?.amount) };
    return { id: slug(c?.id), label: str(c?.label, 60), price, active: c?.active !== false,
      streams: [...new Set(((Array.isArray(c?.streams) ? c.streams : []) as unknown[]).map((x) => str(x, 20)))] as any };
  });
  if (Array.isArray(d.componentBundles)) out.componentBundles = d.componentBundles.slice(0, 5).map((b: any) => ({ minComponents: int(b.minComponents), discountPct: Number(b.discountPct) }));
  if (Array.isArray(d.durations)) out.durations = d.durations.slice(0, 6).map((x: any) => ({ months: int(x.months), label: str(x.label, 40) || `${int(x.months)} months`, discountPct: Number(x.discountPct ?? 0) }));
  if (Array.isArray(d.partnerCategories)) out.partnerCategories = d.partnerCategories.slice(0, 10).map((x: any) => ({ id: slug(x.id), label: str(x.label, 60), adjustmentPct: Number(x.adjustmentPct ?? 0) }));
  if (d.quoteValidityDays != null && d.quoteValidityDays !== "") out.quoteValidityDays = int(d.quoteValidityDays);
  if (d.applicationFeeMinor != null && d.applicationFeeMinor !== "") out.applicationFeeMinor = int(d.applicationFeeMinor);
  if (d.collectAtApplication != null) out.collectAtApplication = d.collectAtApplication === true;
  if (d.paymentFrequency != null) out.paymentFrequency = d.paymentFrequency;
  if (d.refundTerms != null) out.refundTerms = str(d.refundTerms, 1000);
  return out;
}

export const admin_feeRule_retire = onCall(async (req) => {
  const a = await superOnly(req);
  const id = str(req.data?.id, 60);
  const ref = db.doc(`franchiseFeeRules/${id}`);
  const r = (await ref.get()).data();
  if (!r) throw new HttpsError("not-found", "Fee rule not found.");
  await ref.update({ status: "retired", retiredBy: a.email, retiredAt: FieldValue.serverTimestamp() });
  await audit(a, "franchise.fee_rule_retire", `franchiseFeeRules/${id}`, { status: r.status }, { status: "retired" }, ip(req));
  return { ok: true };
});

export const admin_feeRules = onCall(async (req) => {
  await requireScopedAdmin(req, "finance", "operations", "analyst");
  const s = await db.collection("franchiseFeeRules").orderBy("effectiveFromMs", "desc").limit(100).get();
  return { rules: s.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), usedAt: ms(d.get("usedAt")), retiredAt: ms(d.get("retiredAt")) })) };
});

export async function territoriesById(ids: string[]): Promise<Territory[]> {
  if (!ids.length) return [];
  const snaps = await db.getAll(...ids.map((x) => db.doc(`territories/${x}`)));
  const missing = snaps.filter((s) => !s.exists).map((s) => s.id);
  if (missing.length) throw new HttpsError("not-found", `Unknown territory: ${missing.join(", ")}`);
  return snaps.map((s) => ({ id: s.id, ...s.data() }) as Territory);
}

/** Price a set of territories (preview), with the market-size recommendation per territory. */
export const admin_franchise_quote = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, "finance", "operations", "analyst");
  const ids = [...new Set(((req.data?.territoryIds ?? []) as unknown[]).map(String))].slice(0, 50);
  const ts = await territoriesById(ids);
  for (const t of ts) if (!(await territoryVisible(scope, t))) throw new HttpsError("permission-denied", "You don't have access to one of these territories.");
  const cc = ts[0]?.countryCode ?? "ZM";
  const at = int(req.data?.atMs ?? Date.now());
  const rule = ruleAt(await loadRules(cc), cc, at);
  const p = priceTerritories(ts, rule, { atMs: at, renewal: req.data?.renewal === true });
  return { ...p, recommendations: rule ? ts.map((t) => ({ territoryId: t.id, recommendedNgwee: recommendedFee(t, rule) })) : [] };
});

/* ------------------------------------------------------------------ subscriptions */

let invoiceSeq = 0;
const invoiceNumber = () => `FRS-${new Date().getUTCFullYear()}-${Date.now().toString(36).toUpperCase()}${(invoiceSeq++ % 36).toString(36).toUpperCase()}`;

/** What a subscription was bought with in a Territory Partner quote (components, duration, category); renewals price the same selection. */
export type Selection = { componentIds: string[]; durationMonths: number; categoryId: string | null };
/** Approved lines of a locked application quote: the invoice is built from them, never repriced. */
export type FromQuote = { quoteRef: string; ruleId: string; currency: string; taxMode: string; taxLabel: string | null; lines: QuoteLine[]; selection: Selection;
  /** Snapshot of what components cover at purchase (later rule changes never change a partner's rights mid-term). */
  baseStreams: Stream[]; streamsByComponent: Record<string, Stream[]> };

/** Invoice from a locked quote's approved lines: the amounts the applicant was quoted, line for line. */
function invoiceFromQuote(q: FromQuote, opts: { termLabel: string; dueMs: number; negotiated?: { amount: number; reason: string } | null }) {
  const sum = (f: (l: QuoteLine) => number) => q.lines.reduce((a, l) => a + f(l), 0);
  const listTotal = sum((l) => l.listAmount), adj = sum((l) => l.adjustment), tax = sum((l) => l.tax), total = sum((l) => l.total);
  const pre = listTotal + adj;
  return { number: invoiceNumber(), kind: "initial", term: opts.termLabel, currency: q.currency, ruleId: q.ruleId, quoteRef: q.quoteRef, termMonths: q.selection.durationMonths,
    lines: q.lines.map((l) => ({ territoryId: l.territoryId, name: l.componentId ? `${l.territoryName} — ${l.componentLabel}` : l.territoryName, amount: l.listAmount, note: l.note,
      basis: l.basis, lineId: l.lineId, componentId: l.componentId, adjustment: l.adjustment, tax: l.tax, total: l.total })),
    listTotal, discounts: adj ? [{ label: `Discounts and adjustments (quote ${q.quoteRef})`, amount: -adj }] : [], computedTotal: pre, negotiated: null,
    netNgwee: q.taxMode === "exclusive" ? pre : total - tax, taxNgwee: tax, taxLabel: q.taxLabel, taxMode: q.taxMode, totalNgwee: total, paidNgwee: 0, status: "ISSUED", dueMs: opts.dueMs,
    issuedAt: FieldValue.serverTimestamp(), receipts: [], grantedLineIds: q.lines.map((l) => l.lineId),
    grantedStreams: grantsFor(q.lines, q.baseStreams, q.streamsByComponent), streamsSnapshot: { baseStreams: q.baseStreams, streamsByComponent: q.streamsByComponent } };
}

/** Build an invoice (priced now, tax per country). negotiated replaces the computed total (recorded with reason). */
async function buildInvoice(territoryIds: string[], opts: { renewal: boolean; negotiated?: { amount: number; reason: string } | null; termLabel: string; dueMs: number;
  selection?: Selection | null; lineIds?: string[] | null }) {
  const ts = await territoriesById(territoryIds);
  const cc = ts[0].countryCode;
  const c = await country(cc);
  const rule = ruleAt(await loadRules(cc), cc, Date.now());
  if (opts.selection) {
    // A subscription bought through a Territory Partner quote renews the same components, duration and category.
    // Renewal: the components still offered, and only the lines the partner holds (a component rejected on one territory isn't renewed there).
    const offered = new Set((rule?.components ?? []).filter((x) => x.active !== false).map((x) => x.id));
    const sel = { ...opts.selection, componentIds: opts.selection.componentIds.filter((id) => offered.has(id)) };
    const q = priceSubscription(ts, rule, { atMs: Date.now(), renewal: opts.renewal, ...sel, tax: c.tax });
    if (q.problems.length) throw new HttpsError("failed-precondition", q.problems.join(" "));
    const lines = opts.lineIds ? q.lines.filter((l) => opts.lineIds!.includes(l.lineId)) : q.lines;
    if (!lines.length) throw new HttpsError("failed-precondition", "None of this subscription's selections can be renewed under the fee rule in force.");
    const inv = invoiceFromQuote({ quoteRef: "renewal", ruleId: q.ruleId, currency: q.currency, taxMode: c.tax.mode, taxLabel: c.tax.label || null, lines, selection: sel,
      baseStreams: q.baseStreams, streamsByComponent: q.streamsByComponent },
      { termLabel: opts.termLabel, dueMs: opts.dueMs });
    const kept = lines.reduce((a, l) => a + l.adjustment, 0);
    return { invoice: { ...inv, kind: opts.renewal ? "renewal" : "initial", quoteRef: null,
      discounts: lines.length === q.lines.length ? q.adjustments.map((x) => ({ label: x.label, amount: -x.amount })) : kept ? [{ label: "Discounts and adjustments", amount: -kept }] : [] },
      rule, policy: c.policy as SubPolicy, countryCode: cc };
  }
  const p = priceTerritories(ts, rule, { atMs: Date.now(), renewal: opts.renewal });
  if (p.problems.length) throw new HttpsError("failed-precondition", p.problems.join(" "));
  const amount = opts.negotiated ? opts.negotiated.amount : p.total;
  let tax;
  try { tax = applyTax(amount, c.tax); } catch (e) { throw new HttpsError("failed-precondition", (e as Error).message); }
  return { invoice: { number: invoiceNumber(), kind: opts.renewal ? "renewal" : "initial", term: opts.termLabel, currency: p.currency, ruleId: p.ruleId,
    lines: p.lines, listTotal: p.listTotal, discounts: p.discounts, computedTotal: p.total, negotiated: opts.negotiated ?? null,
    netNgwee: tax.net, taxNgwee: tax.tax, taxLabel: c.tax.label || null, taxMode: c.tax.mode, totalNgwee: tax.gross, paidNgwee: 0, status: "ISSUED", dueMs: opts.dueMs,
    issuedAt: FieldValue.serverTimestamp(), receipts: [] }, rule, policy: c.policy as SubPolicy, countryCode: cc };
}

/**
 * Create a PENDING subscription with its first invoice. From the back office the territories must already be assigned
 * to the partner; from an approved application (Phase 5) they are assigned only at activation, after acceptance and payment.
 */
export async function createSubscription(by: string, d: { partnerOrgId: string; territoryIds: string[]; negotiatedNgwee?: number | null; negotiatedReason?: string; legalEntity?: string;
  applicationId?: string | null; fromQuote?: FromQuote | null }, opts: { requireAssigned: boolean }) {
  const partnerOrgId = str(d.partnerOrgId, 80);
  const org = (await db.doc(`orgs/${partnerOrgId}`).get()).data();
  if (!org || org.kind !== PARTNER_KIND) throw new HttpsError("failed-precondition", "Choose a Territory Partner organisation.");
  const territoryIds = [...new Set(((d.territoryIds ?? []) as unknown[]).map(String))].slice(0, 50);
  if (!territoryIds.length) throw new HttpsError("invalid-argument", "Choose at least one territory.");
  const ts = await territoriesById(territoryIds);
  if (ts.length !== territoryIds.length) throw new HttpsError("not-found", "A territory wasn't found.");
  if (opts.requireAssigned) {
    const asgs = await db.getAll(...ts.map((t: any) => db.doc(`territoryAssignments/${t.currentAssignmentId}`)));
    const notMine = ts.filter((t, i) => asgs[i].get("orgId") !== partnerOrgId || asgs[i].get("operatorType") === "platform");
    if (notMine.length) throw new HttpsError("failed-precondition", `Assign these territories to the partner first: ${notMine.map((t) => t.name).join(", ")}.`);
  }
  if (new Set(ts.map((t) => t.countryCode)).size > 1) throw new HttpsError("invalid-argument", "One subscription per country (one currency).");
  const live = await SUBS().where("territoryIds", "array-contains-any", territoryIds.slice(0, 30)).get();
  const clash = live.docs.find((s) => !["EXPIRED", "TERMINATED"].includes(s.get("status")));
  if (clash) throw new HttpsError("already-exists", `A territory is already in subscription ${clash.id}.`);
  const negotiated = d.negotiatedNgwee != null ? { amount: int(d.negotiatedNgwee), reason: str(d.negotiatedReason, 300) } : null;
  if (negotiated && (!(negotiated.amount >= 0) || negotiated.reason.length < 5)) throw new HttpsError("invalid-argument", "A negotiated fee needs an amount and a reason.");
  const c = await country(ts[0].countryCode);
  const fq = d.fromQuote ?? null;
  if (fq && negotiated) throw new HttpsError("invalid-argument", "A quoted application is invoiced at its quote. Don't enter a negotiated fee.");
  const dueMs = Date.now() + c.policy.invoiceDueDays * DAY;
  const termLabel = fq && fq.selection.durationMonths !== 12 ? `First term (${fq.selection.durationMonths} months)` : "First year";
  const b = fq ? { invoice: invoiceFromQuote(fq, { termLabel, dueMs }) as any, rule: { id: fq.ruleId }, policy: c.policy as SubPolicy, countryCode: ts[0].countryCode }
    : await buildInvoice(territoryIds, { renewal: false, negotiated, termLabel, dueMs });
  const sub = SUBS().doc();
  const inv = sub.collection("invoices").doc();
  await db.runTransaction(async (tx) => {
    tx.set(sub, { partnerOrgId, partnerName: org.name ?? partnerOrgId, legalEntity: str(d.legalEntity, 120) || org.legalName || org.name || "",
      territoryIds, countryCode: b.countryCode, currency: b.invoice.currency, marketCategories: ts.map((t) => t.marketCategory ?? null),
      annualNgwee: b.invoice.totalNgwee, paidNgwee: 0, outstandingNgwee: b.invoice.totalNgwee, startMs: null, expiresMs: null, renewalMs: null,
      graceDays: b.policy.graceDays, status: "PENDING", manual: null, currentInvoiceId: inv.id, renewalInvoiceId: null, remindersSent: [],
      statusHistory: [{ status: "PENDING", atMs: Date.now(), by, reason: d.applicationId ? `Application ${d.applicationId} approved` : "Created" }], suspensions: [], reinstatements: [],
      applicationId: d.applicationId ?? null, quoteRef: fq?.quoteRef ?? null, selection: fq?.selection ?? null, termMonths: fq?.selection.durationMonths ?? 12,
      // Per business component: the revenue streams this partner may operate and earn on in each territory (absent = all streams).
      ...(fq ? { grantedStreams: b.invoice.grantedStreams, grantedLineIds: b.invoice.grantedLineIds } : {}),
      createdBy: by, createdAt: FieldValue.serverTimestamp() });
    tx.set(inv, b.invoice);
    tx.update(db.doc(`franchiseFeeRules/${b.rule!.id}`), { usedAt: FieldValue.serverTimestamp() });
  });
  return { id: sub.id, invoiceId: inv.id, totalNgwee: b.invoice.totalNgwee as number, negotiated, invoice: b.invoice, ruleId: b.rule!.id };
}

export const admin_subscription_create = onCall(async (req) => {
  const a = await superOnly(req);
  const d = req.data ?? {};
  const r = await createSubscription(a.email, { partnerOrgId: d.partnerOrgId, territoryIds: d.territoryIds ?? [], negotiatedNgwee: d.negotiatedNgwee, negotiatedReason: d.negotiatedReason,
    legalEntity: d.legalEntity }, { requireAssigned: true });
  await audit(a, "franchise.subscription_create", `franchiseSubscriptions/${r.id}`, null, { partnerOrgId: d.partnerOrgId, territoryIds: d.territoryIds, totalNgwee: r.totalNgwee, negotiated: r.negotiated }, ip(req));
  return { ok: true, id: r.id, invoiceId: r.invoiceId, totalNgwee: r.totalNgwee };
});

/** Start a mobile money collection for an invoice's outstanding amount (finance from the back office, or the partner from its portal). */
export async function requestInvoicePayment(subId: string, invId: string, walletIn: unknown, by: string) {
  const wallet = normaliseMsisdn(walletIn);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter the mobile money number to pay from.");
  const ref = SUBS().doc(subId).collection("invoices").doc(invId);
  const inv = (await ref.get()).data();
  if (!inv) throw new HttpsError("not-found", "Invoice not found.");
  const outstanding = inv.totalNgwee - inv.paidNgwee;
  if (outstanding <= 0 || inv.status === "PAID") throw new HttpsError("failed-precondition", "This invoice is already paid.");
  const n = Number(inv.attempts ?? 0) + 1;
  const reference = `SELO-FRS-${subId}-${invId}-${n}`;
  await ref.update({ attempts: n, [`pending.${n}`]: { amountNgwee: outstanding, wallet, at: Timestamp.now(), by } });
  const r = await lipila.collect(reference, outstanding, wallet, `SeloNaChipa franchise invoice ${inv.number}`).catch(() => ({ ok: false }));
  return { reference, amountNgwee: outstanding as number, ok: r.ok };
}

export const admin_subscription_requestPayment = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const a = await requireScopedAdmin(req, "finance");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't request payments.");
  const subId = str(req.data?.subscriptionId, 60), invId = str(req.data?.invoiceId, 60);
  const r = await requestInvoicePayment(subId, invId, req.data?.walletMsisdn, a.email);
  await audit(a, "franchise.payment_request", `franchiseSubscriptions/${subId}/invoices/${invId}`, null, { reference: r.reference, amountNgwee: r.amountNgwee, ok: r.ok }, ip(req));
  if (!r.ok) throw new HttpsError("unavailable", "The payment couldn't start. Try again or use another number.");
  return { reference: r.reference, amountNgwee: r.amountNgwee };
});

/** Lipila callback (routed from processLipilaEvent for SELO-FRS-). Idempotent per reference. */
export async function onFranchisePayment(reference: string, ok: boolean, paidAtMs = Date.now()) {
  const m = /^SELO-FRS-([^-]+)-([^-]+)-(\d+)$/.exec(reference);
  if (!m || !ok) return "ignored";
  const [, subId, invId, n] = m;
  return settleInvoice(subId, invId, reference, { pendingN: n }, paidAtMs);
}

/**
 * Record money against an invoice, once per reference: a Lipila collection (pendingN) or a subscription deposit paid with
 * the partner's application and applied when the partner proceeds (amountNgwee, source "application_deposit").
 */
export async function settleInvoice(subId: string, invId: string, reference: string, src: { pendingN?: string; amountNgwee?: number; source?: string; wallet?: string | null;
  quoteRef?: string | null; paymentReference?: string | null }, paidAtMs = Date.now()) {
  const n = src.pendingN ?? "";
  const subRef = SUBS().doc(subId), invRef = subRef.collection("invoices").doc(invId), payRef = subRef.collection("payments").doc(reference);
  const res = await db.runTransaction(async (tx) => {
    const [sub, inv, pay] = await Promise.all([tx.get(subRef), tx.get(invRef), tx.get(payRef)]);
    if (pay.exists) return "duplicate";
    if (!sub.exists || !inv.exists) return "unknown";
    const i = inv.data()!, s = sub.data()!;
    const pend = src.pendingN ? i.pending?.[n] : { amountNgwee: src.amountNgwee, wallet: src.wallet ?? null };
    if (!pend || !(Number(pend.amountNgwee) > 0)) return "unknown";
    const amount = Math.min(Number(pend.amountNgwee), i.totalNgwee - i.paidNgwee);
    if (!(amount > 0)) return "nothing_due";
    const paid = i.paidNgwee + Math.max(0, amount);
    const fully = paid >= i.totalNgwee;
    const receipt = fully ? `RCT-${i.number}` : null;
    tx.set(payRef, { reference, invoiceId: invId, amountNgwee: amount, currency: i.currency, method: "mobile_money", provider: "lipila", wallet: pend.wallet ?? null, paidAtMs,
      source: src.source ?? "invoice_collection", quoteRef: src.quoteRef ?? i.quoteRef ?? null, paymentReference: src.paymentReference ?? reference, createdAt: FieldValue.serverTimestamp() });
    tx.update(invRef, { paidNgwee: paid, status: fully ? "PAID" : "PART_PAID", ...(fully ? { paidAtMs, receipts: FieldValue.arrayUnion(receipt) } : {}) });
    // Separate ledger: franchise subscription money only.
    tx.set(db.doc(`franchiseLedger/${reference}`), { type: "subscription_payment", subscriptionId: subId, invoiceId: invId, partnerOrgId: s.partnerOrgId, countryCode: s.countryCode,
      currency: i.currency, amountNgwee: amount, netNgwee: Math.round((amount * i.netNgwee) / Math.max(1, i.totalNgwee)), taxNgwee: amount - Math.round((amount * i.netNgwee) / Math.max(1, i.totalNgwee)),
      reference, receipt, source: src.source ?? "invoice_collection", quoteRef: src.quoteRef ?? i.quoteRef ?? null, at: FieldValue.serverTimestamp(), atMs: paidAtMs });
    const upd: Record<string, unknown> = { paidNgwee: FieldValue.increment(amount), outstandingNgwee: FieldValue.increment(-amount), lastPaymentAtMs: paidAtMs };
    if (fully) {
      const policy = { ...DEFAULT_SUB_POLICY, graceDays: s.graceDays ?? DEFAULT_SUB_POLICY.graceDays };
      const term = nextTerm(i.kind === "renewal" ? s.expiresMs : null, paidAtMs, policy, Number(i.termMonths ?? s.termMonths ?? 12));
      Object.assign(upd, { startMs: i.kind === "renewal" && s.startMs ? s.startMs : term.startMs, termStartMs: term.startMs, expiresMs: term.expiresMs, renewalMs: term.expiresMs,
        renewalInvoiceId: null, remindersSent: [], annualNgwee: i.totalNgwee,
        ...(i.kind === "renewal" && i.grantedStreams ? { grantedStreams: i.grantedStreams, grantedLineIds: i.grantedLineIds } : {}) });
      if (!s.manual) {
        const status = computeStatus({ status: s.status, startMs: term.startMs, expiresMs: term.expiresMs, renewalInvoice: null, manual: null }, paidAtMs, policy);
        upd.status = status;
        upd.statusHistory = FieldValue.arrayUnion({ status, atMs: paidAtMs, by: "payment", reason: `Invoice ${i.number} paid (${reference})` });
      }
    }
    tx.update(subRef, upd);
    return fully ? "paid" : "part_paid";
  });
  if (res === "paid") await notifyPartner(subId, "Franchise subscription paid", "Thank you. Your SeloNaChipa franchise subscription payment has been received.");
  // Growth Network: a cleared partner fee may earn the partner's referrer a commission (idempotent by reference; never blocks the payment).
  if (res === "paid" || res === "part_paid") {
    try { const { tpOnPayment } = await import("../growth/tpReferral"); await tpOnPayment(reference); }
    catch (e) { (await import("firebase-functions/v2")).logger.error("tp referral commission failed", reference, String(e)); }
  }
  return res;
}

export async function notifyPartner(subId: string, title: string, body: string) {
  const s = (await SUBS().doc(subId).get()).data();
  if (!s) return;
  const owners = await db.collection("orgMembers").where("orgId", "==", s.partnerOrgId).where("role", "in", ["owner"]).get().catch(() => null);
  for (const m of owners?.docs ?? []) await notify(String(m.get("uid")), title, body, "FRANCHISE").catch(() => undefined);
}

/** Issue the renewal invoice (renewal pricing at today's rule). Finance or the daily job. Idempotent: one open renewal invoice. */
export async function issueRenewal(subId: string, by: string) {
  const subRef = SUBS().doc(subId);
  const s = (await subRef.get()).data();
  if (!s) throw new HttpsError("not-found", "Subscription not found.");
  if (s.renewalInvoiceId) return { invoiceId: s.renewalInvoiceId as string, created: false };
  if (s.expiresMs == null || ["TERMINATED", "SUSPENDED"].includes(s.status)) throw new HttpsError("failed-precondition", "Only a running subscription can be renewed.");
  const c = await country(s.countryCode);
  const due = Math.min(Date.now() + c.policy.invoiceDueDays * DAY, s.expiresMs);
  const b = await buildInvoice(s.territoryIds, { renewal: true, termLabel: `Renewal from ${new Date(s.expiresMs).toISOString().slice(0, 10)}`, dueMs: due, selection: s.selection ?? null,
    lineIds: s.grantedLineIds ?? null });
  const inv = subRef.collection("invoices").doc();
  await db.runTransaction(async (tx) => {
    const cur = await tx.get(subRef);
    if (cur.get("renewalInvoiceId")) return;
    tx.set(inv, b.invoice);
    tx.update(subRef, { renewalInvoiceId: inv.id, outstandingNgwee: FieldValue.increment(b.invoice.totalNgwee), renewalNgwee: b.invoice.totalNgwee });
    tx.update(db.doc(`franchiseFeeRules/${b.rule!.id}`), { usedAt: FieldValue.serverTimestamp() });
  });
  await db.collection("auditLogs").add({ actorUid: null, actorEmail: by, actorRole: null, action: "franchise.renewal_invoice", target: `franchiseSubscriptions/${subId}`, before: null,
    after: { invoiceId: inv.id, totalNgwee: b.invoice.totalNgwee }, ip: null, at: FieldValue.serverTimestamp() });
  return { invoiceId: inv.id, created: true };
}

export const admin_subscription_issueRenewal = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't issue invoices.");
  return { ok: true, ...(await issueRenewal(str(req.data?.subscriptionId, 60), a.email)) };
});

/** Suspend, reinstate or terminate (Super Admin, with a reason). Termination is final. */
export const admin_subscription_setStatus = onCall(async (req) => {
  const a = await superOnly(req);
  const id = str(req.data?.subscriptionId, 60), action = req.data?.action as "suspend" | "reinstate" | "terminate";
  const reason = str(req.data?.reason, 300);
  if (!["suspend", "reinstate", "terminate"].includes(action)) throw new HttpsError("invalid-argument", "Choose suspend, reinstate or terminate.");
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason (at least 5 characters).");
  const ref = SUBS().doc(id);
  const r = await db.runTransaction(async (tx) => {
    const s = (await tx.get(ref)).data();
    if (!s) throw new HttpsError("not-found", "Subscription not found.");
    if (s.manual === "TERMINATED") throw new HttpsError("failed-precondition", "A terminated subscription can't be changed.");
    const now = Date.now();
    const entry = { atMs: now, by: a.email, reason };
    if (action === "reinstate") {
      if (s.manual !== "SUSPENDED") throw new HttpsError("failed-precondition", "Only a suspended subscription can be reinstated.");
      const status = computeStatus({ ...s, manual: null, renewalInvoice: null } as any, now, { ...DEFAULT_SUB_POLICY, graceDays: s.graceDays });
      tx.update(ref, { manual: null, status, reinstatements: FieldValue.arrayUnion(entry), statusHistory: FieldValue.arrayUnion({ status, ...entry }) });
      return { before: s.status, after: status };
    }
    const status = action === "suspend" ? "SUSPENDED" : "TERMINATED";
    tx.update(ref, { manual: status, status, ...(action === "suspend" ? { suspensions: FieldValue.arrayUnion(entry) } : { terminatedAtMs: now }), statusHistory: FieldValue.arrayUnion({ status, ...entry }) });
    return { before: s.status, after: status };
  });
  await audit(a, `franchise.subscription_${action}`, `franchiseSubscriptions/${id}`, { status: r.before }, { status: r.after, reason }, ip(req));
  return { ok: true, status: r.after };
});

export const admin_subscriptions = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...READ_ROLES);
  const s = await SUBS().orderBy("createdAt", "desc").limit(300).get();
  const terr = new Map((await db.collection("territories").get()).docs.map((d) => [d.id, d.data()]));
  const out = [];
  for (const d of s.docs) {
    const x = d.data();
    const ts = (x.territoryIds as string[]).map((t) => terr.get(t)).filter(Boolean);
    if (scope !== null && !(await Promise.all(ts.map((t) => territoryVisible(scope, t!)))).some(Boolean)) continue;
    out.push({ id: d.id, ...x, territories: (x.territoryIds as string[]).map((t) => ({ id: t, name: terr.get(t)?.name ?? t })), createdAt: ms(x.createdAt) });
  }
  return { subscriptions: out };
});

export const admin_subscription = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...READ_ROLES);
  const id = str(req.data?.subscriptionId, 60);
  const ref = SUBS().doc(id);
  const s = (await ref.get()).data();
  if (!s) throw new HttpsError("not-found", "Subscription not found.");
  if (scope !== null) {
    const ts = await territoriesById(s.territoryIds);
    if (!(await Promise.all(ts.map((t) => territoryVisible(scope, t)))).some(Boolean)) throw new HttpsError("not-found", "Subscription not found.");
  }
  const [inv, pay] = await Promise.all([ref.collection("invoices").orderBy("issuedAt", "desc").get(), ref.collection("payments").orderBy("paidAtMs", "desc").get()]);
  return { subscription: { id, ...s, createdAt: ms(s.createdAt) }, invoices: inv.docs.map((d) => ({ id: d.id, ...d.data(), issuedAt: ms(d.get("issuedAt")), pending: undefined })),
    payments: pay.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")) })) };
});

/** Reconcile: invoices paid = payments = ledger, per subscription; subscription paid total matches. */
export async function reconcileSubscriptions() {
  const subs = await SUBS().get();
  const issues: { subscriptionId: string; problem: string }[] = [];
  let paymentsNgwee = 0, ledgerNgwee = 0;
  for (const s of subs.docs) {
    const [inv, pay, led] = await Promise.all([s.ref.collection("invoices").get(), s.ref.collection("payments").get(), db.collection("franchiseLedger").where("subscriptionId", "==", s.id).get()]);
    const invPaid = inv.docs.reduce((a, d) => a + Number(d.get("paidNgwee") ?? 0), 0);
    const paid = pay.docs.reduce((a, d) => a + Number(d.get("amountNgwee") ?? 0), 0);
    const ledger = led.docs.reduce((a, d) => a + Number(d.get("amountNgwee") ?? 0), 0);
    paymentsNgwee += paid; ledgerNgwee += ledger;
    if (invPaid !== paid) issues.push({ subscriptionId: s.id, problem: `Invoices show ${invPaid} paid; payments total ${paid}.` });
    if (ledger !== paid) issues.push({ subscriptionId: s.id, problem: `Ledger total ${ledger} differs from payments ${paid}.` });
    if (Number(s.get("paidNgwee") ?? 0) !== paid) issues.push({ subscriptionId: s.id, problem: `Subscription paid total ${s.get("paidNgwee")} differs from payments ${paid}.` });
    const outstanding = inv.docs.reduce((a, d) => a + Number(d.get("totalNgwee") ?? 0) - Number(d.get("paidNgwee") ?? 0), 0);
    if (Number(s.get("outstandingNgwee") ?? 0) !== outstanding) issues.push({ subscriptionId: s.id, problem: `Outstanding ${s.get("outstandingNgwee")} differs from unpaid invoices ${outstanding}.` });
  }
  return { subscriptions: subs.size, paymentsNgwee, ledgerNgwee, issues };
}

export const admin_subscription_reconcile = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Reconciliation is global.");
  return reconcileSubscriptions();
});

/** Daily: status changes, renewal invoices when renewal is due, reminders (once per threshold). Safe to re-run. */
export async function runFranchiseDaily(nowMs = Date.now()) {
  const subs = await SUBS().where("status", "in", ["PENDING", "ACTIVE", "RENEWAL_DUE", "OVERDUE", "GRACE_PERIOD"]).get();
  let changed = 0, reminders = 0, renewals = 0;
  for (const d of subs.docs) {
    const s = d.data();
    const c = await country(s.countryCode).catch(() => null);
    const policy: SubPolicy = { ...(c?.policy ?? DEFAULT_SUB_POLICY), graceDays: s.graceDays ?? c?.policy?.graceDays ?? DEFAULT_SUB_POLICY.graceDays };
    const renInv = s.renewalInvoiceId ? (await d.ref.collection("invoices").doc(s.renewalInvoiceId).get()).data() : null;
    const status = computeStatus({ status: s.status, startMs: s.startMs, expiresMs: s.expiresMs, manual: s.manual,
      renewalInvoice: renInv ? { dueMs: renInv.dueMs, outstanding: renInv.totalNgwee - renInv.paidNgwee } : null }, nowMs, policy);
    if (status !== s.status) {
      await d.ref.update({ status, statusHistory: FieldValue.arrayUnion({ status, atMs: nowMs, by: "system", reason: "Scheduled status check" }) });
      changed++;
      if (status === "EXPIRED") await notifyPartner(d.id, "Franchise subscription expired", "Your SeloNaChipa franchise subscription has expired and operating access is paused. Contact SeloNaChipa to renew.");
      // Phase 7 (spec journey D): expiry opens a succession case; a Super Admin decides the outcome.
      if (status === "EXPIRED" || status === "TERMINATED") await (await import("./succession")).autoOpenForExpired(d.id, nowMs).catch((e) => logger.warn("succession auto-open failed", d.id, String(e)));
    }
    if ((status === "RENEWAL_DUE" || status === "OVERDUE" || status === "GRACE_PERIOD") && !s.renewalInvoiceId) {
      await issueRenewal(d.id, "system").then((r) => { if (r.created) renewals++; }).catch((e) => logger.warn("renewal invoice failed", d.id, String(e)));
    }
    const rem = dueReminder(s.expiresMs ?? null, nowMs, s.remindersSent ?? [], policy);
    if (rem && status !== "PENDING") {
      await d.ref.update({ remindersSent: FieldValue.arrayUnion(rem) });
      const days = rem === "grace" ? 0 : Number(rem.slice(1));
      await notifyPartner(d.id, rem === "grace" ? "Franchise subscription in grace period" : "Franchise subscription renewal",
        rem === "grace" ? `Your franchise subscription has ended. You have ${policy.graceDays} days' grace to renew before operating access stops.`
          : `Your SeloNaChipa franchise subscription ends in ${days} day${days === 1 ? "" : "s"} (${new Date(s.expiresMs).toISOString().slice(0, 10)}). Please renew to keep operating.`);
      await db.collection(`franchiseSubscriptions/${d.id}/reminders`).doc(rem).set({ key: rem, atMs: nowMs, status }, { merge: true });
      reminders++;
    }
  }
  return { checked: subs.size, changed, reminders, renewals };
}

export const scheduled_franchiseDaily = onSchedule({ schedule: "40 6 * * *", timeZone: "Africa/Lusaka", timeoutSeconds: 540 }, async () => {
  logger.info("franchise daily", await runFranchiseDaily());
});

/** Global Franchise Control Centre overview (scoped). Counts only — every figure comes from the records above. */
export const admin_franchise_overview = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...READ_ROLES);
  const [ts, subs, countries, ledger] = await Promise.all([db.collection("territories").get(), SUBS().get(), db.collection("countries").get(),
    scope === null ? db.collection("franchiseLedger").get() : Promise.resolve(null)]);
  const vis = [] as FirebaseFirestore.QueryDocumentSnapshot[];
  for (const d of ts.docs) if (await territoryVisible(scope, d.data())) vis.push(d);
  const ids = new Set(vis.map((d) => d.id));
  const mySubs = subs.docs.filter((s) => (s.get("territoryIds") as string[]).some((t) => ids.has(t)));
  const by = (st: string) => mySubs.filter((s) => s.get("status") === st).length;
  const now = Date.now();
  return {
    countries: countries.size, territories: vis.filter((d) => d.get("status") === "active").length,
    platformManaged: vis.filter((d) => d.get("status") === "active" && d.get("operatingMode") === "platform").length,
    partnerOperated: vis.filter((d) => d.get("operatingMode") === "partner").length, temporaryOperated: vis.filter((d) => d.get("operatingMode") === "temporary").length,
    subscriptions: { pending: by("PENDING"), active: by("ACTIVE"), renewalDue: by("RENEWAL_DUE"), overdue: by("OVERDUE"), grace: by("GRACE_PERIOD"), expired: by("EXPIRED"), suspended: by("SUSPENDED"), terminated: by("TERMINATED") },
    expiringIn30Days: mySubs.filter((s) => s.get("expiresMs") && s.get("expiresMs") > now && s.get("expiresMs") <= now + 30 * DAY).length,
    activePartners: new Set(mySubs.filter((s) => hasOperatingAccess(s.get("status"))).map((s) => s.get("partnerOrgId"))).size,
    subscriptionRevenueNgwee: ledger ? ledger.docs.reduce((a, d) => a + Number(d.get("amountNgwee") ?? 0), 0) : null,
    notYetBuilt: ["listings, delivery fees and orders in each country's own currency (local-currency commerce)"],
  };
});
