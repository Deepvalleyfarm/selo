/**
 * Automotive commission: one back office screen for what SeloNaChipa earns on car sales, car hire and car services, per
 * country (docs/CAR_SERVICE_COMMISSION.md). Until a Super Admin changes them: sales 3% + 100 per sale, hire and services as
 * approved under Pricing (none without an approved price). Always taken from the seller's, operator's or provider's share.
 *
 * Each rate has one home, and this is the only place that changes it:
 *   sales     autoConfig/main countries.{cc}.commissionPct + platformFeeMinor (versioned; Super Admin; at once)
 *   hire      commercialPolicies, stream rental_commission   (Super Admin proposes; a second admin approves)
 *   services  commercialPolicies, stream service_commission  (the same). A rate set here is on the price before tax and also
 *             covers services a car dealer provides (`beforeTax`). One approved earlier stays on the price including tax, and
 *             dealer services then keep the country's own table (none by default).
 * A new rate reaches only new offers, quotations and bookings: each of those stores the terms it was made with.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { DEFAULT_COMMISSION_PCT, MAX_COMMISSION_PCT, STREAM_LABEL, resolvePolicy, type Policy } from "../hire/model";
import { H, clearHireCache, hireConfig, localOf, now, policyFor, text } from "../hire/store";
import { audit, requireAdmin } from "../util";
import { AUTO_DEFAULTS, COUNTRY_DEFAULTS, LEGACY_SALE_TERMS, autoWithDefaults, countryCfg, saleSplit, type SaleTerms } from "./core";
import { A, autoConfig, clearAutoCache, money } from "./store";

export const KINDS = ["sales", "hire", "services"] as const;
export type Kind = (typeof KINDS)[number];
const STREAM = { hire: "rental_commission", services: "service_commission" } as const;
const LIMIT: Record<Kind, number> = { sales: MAX_COMMISSION_PCT.sales, hire: MAX_COMMISSION_PCT.rental_commission, services: MAX_COMMISSION_PCT.service_commission };
const EXAMPLE: Record<Kind, number> = { sales: 18_500_000, hire: 300_000, services: 100_000 };
export const BASE: Record<Kind, string> = { sales: "the agreed car price", hire: "the hire charges, including any tax the operator adds (not the deposit or booking fee)", services: "the price before tax" };

/** A rate typed in the back office: 0 to the limit, two decimals. */
export function ratePctProblem(kind: Kind, pct: number): string | null {
  if (!Number.isFinite(pct) || pct < 0 || pct > LIMIT[kind]) return `The rate must be between 0% and ${LIMIT[kind]}%.`;
  return Math.abs(pct * 100 - Math.round(pct * 100)) > 1e-6 ? "Use at most two decimals." : null;
}
const isPlain = (p: Pick<Policy, "categoryId" | "period">) => !p.categoryId && !p.period;

/* ------------------------------------------------------------------ what sellers and operators are told */

/** The rates now for services a dealer provides with a car: the services rate once it is set on this screen, until then the country's table. */
export async function dealerServiceRates(cc: string, currency: string): Promise<Record<string, number>> {
  const p = await policyFor("service_commission", cc, currency, null, null, now(), true);
  return p?.beforeTax ? { default: p.pct } : countryCfg(await autoConfig(true), cc).serviceCommissionPct ?? {};
}
const ratesText = (t: Record<string, number>) => Object.entries(t).filter(([, v]) => Number(v) > 0).map(([k, v]) => k === "default" ? `${v}%` : `${k.replace(/_/g, " ")} ${v}%`).join(", ");
/** Terms of an offer or quotation made before terms were stored with it: what was saved for the country, else the old 3% + K100. */
export async function legacySaleTerms(cc: string): Promise<SaleTerms> {
  const x = (await A.config().get()).get(`countries.${cc}`) ?? {};
  return { commissionPct: Number(x.commissionPct ?? LEGACY_SALE_TERMS.commissionPct), platformFeeMinor: Number(x.platformFeeMinor ?? LEGACY_SALE_TERMS.platformFeeMinor) };
}
/** Fees shown to a car seller before listing or accepting, with a worked example in their currency. */
export async function sellerFees(cc: string, currency: string, terms: SaleTerms) {
  const s = saleSplit(EXAMPLE.sales, terms), services = ratesText(await dealerServiceRates(cc, currency));
  return { commissionPct: terms.commissionPct, platformFeeMinor: terms.platformFeeMinor,
    note: `SeloNaChipa takes ${terms.commissionPct}% of the car price${terms.platformFeeMinor > 0 ? ` plus ${money(terms.platformFeeMinor, currency)}` : ""} when a sale completes. Example: on ${money(EXAMPLE.sales, currency)} you receive ${money(s.netMinor, currency)}. ${services ? `Commission on services you add: ${services}. ` : ""}Listing is free.` };
}

/* ------------------------------------------------------------------ the screen */

const VIEW = ["finance", "operations", "compliance", "analyst", "support"] as const;
type HistoryRow = { atMs: number; kind: Kind; before: string; after: string; by: string; approvedBy: string | null; reason: string | null; status: string };
const terms = (p: any, cur: string) => p ? `${p.pct}%${p.fixedMinor ? ` + ${money(p.fixedMinor, cur)}` : ""}${p.minMinor != null ? `, at least ${money(p.minMinor, cur)}` : ""}${p.maxMinor != null ? `, at most ${money(p.maxMinor, cur)}` : ""}` : `${DEFAULT_COMMISSION_PCT}% (default)`;
const saleText = (x: SaleTerms | undefined, cur: string) => x?.commissionPct == null ? "default" : `${x.commissionPct}%${x.platformFeeMinor > 0 ? ` + ${money(x.platformFeeMinor, cur)}` : ""}`;

export const admin_auto_commission = onCall(async (req) => {
  const a = requireAdmin(req, ...VIEW);
  const [raw, hc, svc, all, vers] = await Promise.all([A.config().get(), hireConfig(true), db.doc("svcConfig/main").get(), H.policies().limit(1000).get(),
    db.collection("autoConfig/main/versions").orderBy("version", "desc").limit(200).get()]);
  const cfg = autoWithDefaults(raw.exists ? raw.data() : AUTO_DEFAULTS);
  const policies = all.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
  const codes = [...new Set(["ZM", ...Object.keys(cfg.countries), ...Object.keys(hc.countries), ...Object.keys(svc.get("countries") ?? {}), ...policies.map((p) => p.countryCode)])].filter((c) => /^[A-Z]{2}$/.test(c)).sort();
  const cc = codes.includes(String(req.data?.countryCode)) ? String(req.data.countryCode) : "ZM";
  const local = await localOf(cc).catch(() => null), cur = local?.currency ?? "ZMW", t = now();
  const mine = policies.filter((p) => p.countryCode === cc && p.currency === cur);
  const saved = raw.get(`countries.${cc}`) ?? {}, c = countryCfg(cfg, cc);
  const rate = (kind: "hire" | "services") => {
    const list = mine.filter((p) => p.stream === STREAM[kind]);
    const p = resolvePolicy(list, { stream: STREAM[kind], countryCode: cc, currency: cur }, t);
    const pending = list.find((x) => x.status === "PENDING_APPROVAL" && isPlain(x));
    return { kind, pct: p?.pct ?? DEFAULT_COMMISSION_PCT, feeMinor: null, source: p ? "saved" : "default", ...(kind === "services" && p && !p.beforeTax ? { base: "the price including tax. A new rate will be on the price before tax" } : {}),
      ...(kind === "services" ? { dealerText: ratesText(p?.beforeTax ? { default: p.pct } : c.serviceCommissionPct ?? {}) || "none" } : {}), text: terms(p, cur), extras: !!p && (p.fixedMinor > 0 || p.minMinor != null || p.maxMinor != null),
      pending: pending ? { id: pending.id, text: terms(pending, cur), by: pending.createdByEmail ?? pending.createdBy, mine: pending.createdBy === a.uid, atMs: pending.createdAtMs, note: pending.note ?? null } : null,
      exceptions: list.filter((x) => x.status === "ACTIVE" && !isPlain(x) && (x.effectiveToMs == null || x.effectiveToMs > t)).map((x) => ({ id: x.id, categoryId: x.categoryId ?? null, period: x.period ?? null, text: terms(x, cur) })) };
  };
  const rates = [{ kind: "sales" as const, pct: c.commissionPct, feeMinor: c.platformFeeMinor, source: saved.commissionPct != null ? "saved" : "default", text: saleText(c, cur), extras: c.platformFeeMinor > 0, pending: null, exceptions: [] },
    rate("hire"), rate("services")].map((r) => ({ base: BASE[r.kind], ...r, maxPct: LIMIT[r.kind], exampleMinor: EXAMPLE[r.kind], needsApproval: r.kind !== "sales" && hc.makerChecker }));
  const history: HistoryRow[] = [];
  for (const v of vers.docs) {
    const b = v.get(`before.countries.${cc}`) as SaleTerms | undefined, n = v.get(`config.countries.${cc}`) as SaleTerms | undefined;
    if (!n || (b && b.commissionPct === n.commissionPct && b.platformFeeMinor === n.platformFeeMinor)) continue;
    history.push({ atMs: v.get("atMs"), kind: "sales", before: saleText(b, cur), after: saleText(n, cur), by: v.get("byEmail") || v.get("by"), approvedBy: null, reason: v.get("note") ?? null, status: "ACTIVE" });
  }
  const label = (p: any) => (isPlain(p) ? "" : ` (${[p.categoryId, p.period].filter(Boolean).join(", ")})`);
  for (const p of mine) for (const kind of ["hire", "services"] as const) if (p.stream === STREAM[kind] && p.status !== "DRAFT")
    history.push({ atMs: p.approvedAtMs ?? p.updatedAtMs ?? p.createdAtMs, kind, before: p.previousText ?? (p.supersedes ? terms(policies.find((x) => x.id === p.supersedes), cur) : "—"), after: terms(p, cur) + label(p),
      by: p.createdByEmail ?? p.createdBy ?? "—", approvedBy: p.approvedByEmail ?? p.approvedBy ?? null, reason: p.note ?? null, status: p.status });
  // Other car hire charges, shown for reference. They are set under Car Hire & Fleet → Pricing.
  const otherFees = mine.filter((p) => p.status === "ACTIVE" && ["vehicle_subscription", "booking_fee", "corporate_booking_fee", "cancellation_fee", "provider_subscription"].includes(p.stream))
    .map((p) => ({ id: p.id, label: STREAM_LABEL[p.stream as keyof typeof STREAM_LABEL], text: terms(p, cur), categoryId: p.categoryId ?? null, period: p.period ?? null }));
  return { countryCode: cc, countries: codes, currency: cur, countryReady: !!local, canEdit: a.role === "super_admin", defaultPct: DEFAULT_COMMISSION_PCT, rates, otherFees, history: history.sort((x, y) => (y.atMs ?? 0) - (x.atMs ?? 0)).slice(0, 100) };
});

/**
 * Change one rate (Super Admin only). The caller sends the terms it showed, so a change made meanwhile isn't overwritten,
 * and types "SET 10%" to confirm. Sales apply at once; hire and services wait for a second admin while maker-checker is on.
 */
export const admin_auto_commissionSave = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const kind = String(req.data?.kind) as Kind, cc = String(req.data?.countryCode ?? "").toUpperCase(), pct = req.data?.pct === "" || req.data?.pct == null ? NaN : Number(req.data.pct), note = text(req.data?.reason, 200);
  if (!KINDS.includes(kind)) throw new HttpsError("invalid-argument", "Choose sales, hire or services.");
  if (!/^[A-Z]{2}$/.test(cc)) throw new HttpsError("invalid-argument", "Choose the country.");
  const bad = ratePctProblem(kind, pct); if (bad) throw new HttpsError("invalid-argument", bad);
  if (note.length < 5) throw new HttpsError("invalid-argument", "Give a reason of at least 5 characters.");
  if (String(req.data?.confirm ?? "").trim().toUpperCase() !== `SET ${pct}%`) throw new HttpsError("failed-precondition", `Type SET ${pct}% to confirm.`);
  const { currency } = await localOf(cc), expected = String(req.data?.expected ?? "");
  const stale = () => new HttpsError("aborted", "The rate changed since you opened this page. Refresh and check it again.");
  if (kind === "sales") {
    const fee = Math.round(Number(req.data?.platformFeeMinor ?? 0));
    if (!Number.isFinite(fee) || fee < 0 || fee > EXAMPLE.sales) throw new HttpsError("invalid-argument", "Check the fee per sale.");
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(A.config());
      const cur = autoWithDefaults(s.exists ? s.data() : AUTO_DEFAULTS), was = countryCfg(cur, cc);
      if (saleText(was, currency) !== expected) throw stale();
      if (was.commissionPct === pct && was.platformFeeMinor === fee && s.get(`countries.${cc}.commissionPct`) != null) throw new HttpsError("failed-precondition", "That's already the rate.");
      const next = { ...cur, countries: { ...cur.countries, [cc]: { ...(cur.countries[cc] ?? COUNTRY_DEFAULTS), commissionPct: pct, platformFeeMinor: fee } } };
      const version = Number(s.get("version") ?? 0) + 1, plain = (x: unknown) => JSON.parse(JSON.stringify(x));
      tx.set(A.config(), { ...plain(next), version, updatedBy: a.uid, updatedAtMs: now() });
      tx.set(A.version(version), { version, config: plain(next), before: plain({ ...cur, countries: { ...cur.countries, [cc]: was } }), by: a.uid, byEmail: a.email, atMs: now(), note });
      return { was, version };
    });
    clearAutoCache();
    await audit(a, "auto_commission_sales", `autoConfig/main#${cc}`, { commissionPct: out.was.commissionPct, platformFeeMinor: out.was.platformFeeMinor }, { commissionPct: pct, platformFeeMinor: fee, reason: note }, req.rawRequest?.ip);
    return { status: "ACTIVE", version: out.version };
  }
  const stream = STREAM[kind], { makerChecker } = await hireConfig(true);
  const ref = H.policies().doc();
  const out = await db.runTransaction(async (tx) => {
    const list = (await tx.get(H.policies().where("stream", "==", stream).where("countryCode", "==", cc))).docs.map((d) => ({ id: d.id, ...(d.data() as any) })).filter((p) => p.currency === currency && isPlain(p));
    const was = resolvePolicy(list, { stream, countryCode: cc, currency }, now());
    if (terms(was, currency) !== expected) throw stale();
    if (list.some((p) => p.status === "PENDING_APPROVAL")) throw new HttpsError("failed-precondition", "Another change is waiting for approval. Approve or reject it first.");
    if (was && terms(was, currency) === `${pct}%` && (kind === "hire" || was.beforeTax)) throw new HttpsError("failed-precondition", "That's already the rate.");
    const status = makerChecker ? "PENDING_APPROVAL" : "ACTIVE", at = now();
    tx.create(ref, { stream, countryCode: cc, currency, categoryId: null, period: null, fixedMinor: 0, pct, minMinor: null, maxMinor: null, ...(kind === "services" ? { beforeTax: true } : {}), effectiveFromMs: at, effectiveToMs: null, note, status,
      version: Number(was?.version ?? 0) + 1, supersedes: was?.id ?? null, previousText: terms(was, currency), createdBy: a.uid, createdByEmail: a.email, createdByRole: a.role, createdAtMs: at, updatedAtMs: at,
      approvedBy: null, ...(makerChecker ? {} : { approvedAtMs: at }), history: [{ status, by: a.uid, atMs: at }] });
    if (!makerChecker && was) tx.update(H.policy(was.id), { status: "RETIRED", retiredBy: a.uid, retiredAtMs: at, supersededBy: ref.id, updatedAtMs: at, history: FieldValue.arrayUnion({ status: "RETIRED", by: a.uid, atMs: at }) });
    return { was, status };
  });
  clearHireCache();
  await audit(a, `auto_commission_${kind}`, `commercialPolicies/${ref.id}`, { rate: terms(out.was, currency) }, { rate: `${pct}%`, countryCode: cc, status: out.status, reason: note }, req.rawRequest?.ip);
  return { status: out.status, id: ref.id };
});
