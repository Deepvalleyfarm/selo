/** Demo-mode stand-ins for the franchise callables (same payload shapes as functions/src/franchise; illustrative data only). */
const DAY = 86_400_000;
const now = Date.now();
type T = { id: string; name: string; type: string; countryCode: string; areaIds: string[]; parentTerritoryId: string | null; subordinatePolicy: string; subordinateFeePct: number;
  exclusive: boolean; marketCategory: string | null; indicators: Record<string, number>; terms: Record<string, any>; status: string; operatingMode: string; currentAssignmentId: string };
const st = {
  countries: [{ code: "ZM", name: "Zambia", currency: "ZMW", precision: 2, timezone: "Africa/Lusaka", callingCode: "+260", language: "en",
    tax: { mode: "not_configured", ratePct: 0, label: "" }, policy: { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, accessDuringGrace: true, reminderDays: [60, 30, 14, 7, 1] }, status: "active" }],
  territories: [
    t("ter_lusaka-city", "Lusaka City", "city", ["city:lusaka"], "L", true),
    t("ter_copperbelt", "Copperbelt Province", "province", ["province:copperbelt-province"], "XL", true),
    t("ter_ndola", "Ndola", "city", ["city:ndola"], "M", false, "ter_copperbelt"),
    t("ter_livingstone", "Livingstone", "city", ["city:livingstone"], "S", false),
  ] as T[],
  assignments: [] as any[],
  rules: [{ id: "rule1", countryCode: "ZM", currency: "ZMW", effectiveFromMs: now - 40 * DAY, effectiveToMs: null, status: "active",
    fixedByType: { country: 50_000_000, province: 12_000_000, city: 3_000_000, zone: 600_000, custom: 1_000_000 }, byMarketCategory: { S: 1_500_000, M: 3_000_000, L: 6_000_000, XL: 15_000_000 },
    territoryOverrides: {}, indicatorWeights: {}, bundles: [{ minTerritories: 3, discountPct: 10 }], renewalDiscountPct: 5, promo: null, createdBy: "demo@selonachipa.zm", createdAt: now - 40 * DAY, usedAt: now - 30 * DAY, retiredAt: null }] as any[],
  subs: [] as any[],
  fees: { pickup_sms: { service: "pickup_sms", label: "Pickup SMS notification", feeNgwee: 150, free: false, currency: "ZMW", countryCode: "ZM", disclosure: "K1.50 for a text when the rider collects your order." } } as Record<string, any>,
};
function t(id: string, name: string, type: string, areaIds: string[], marketCategory: string, exclusive: boolean, parentTerritoryId: string | null = null): T {
  return { id, name, type, countryCode: "ZM", areaIds, parentTerritoryId, subordinatePolicy: "included_in_parent", subordinateFeePct: 50, exclusive, marketCategory, indicators: {},
    terms: { responsibilities: "Recruit and support sellers and riders; local marketing.", performance: "", capacity: "", minimumStandards: "", renewalConditions: "", mayAppointSubOperators: false },
    status: "active", operatingMode: "platform", currentAssignmentId: `asg_${id}` };
}
for (const x of st.territories) st.assignments.push({ id: `asg_${x.id}`, territoryId: x.id, operatorType: "platform", orgId: null, operatorName: "SeloNaChipa (platform-managed)", fromMs: now - 60 * DAY, toMs: null, reason: "Territory created", by: "demo@selonachipa.zm" });
assign("ter_copperbelt", "partner", "org_cbgp", "Copperbelt Territory Partners Ltd", now - 32 * DAY, "Partner approved");
assign("ter_ndola", "partner", "org_cbgp", "Copperbelt Territory Partners Ltd", now - 32 * DAY, "Partner approved");
st.subs.push({ id: "sub_cb1", partnerOrgId: "org_cbgp", partnerName: "Copperbelt Territory Partners Ltd", legalEntity: "Copperbelt Territory Partners Ltd", territoryIds: ["ter_copperbelt", "ter_ndola"], countryCode: "ZM", currency: "ZMW",
  annualNgwee: 15_000_000, paidNgwee: 15_000_000, outstandingNgwee: 0, startMs: now - 30 * DAY, expiresMs: now + 335 * DAY, renewalMs: now + 305 * DAY, graceDays: 14, status: "ACTIVE",
  statusHistory: [{ status: "PENDING", atMs: now - 32 * DAY, by: "demo@selonachipa.zm", reason: "Created" }, { status: "ACTIVE", atMs: now - 30 * DAY, by: "system", reason: "Paid in full" }], remindersSent: [], createdAt: now - 32 * DAY,
  invoices: [{ id: "inv1", number: "FRS-2026-DEMO1", kind: "initial", term: "First year", currency: "ZMW", lines: [{ territoryId: "ter_copperbelt", name: "Copperbelt Province", basis: "market_size", amount: 15_000_000, note: "Market size XL" },
    { territoryId: "ter_ndola", name: "Ndola", basis: "included_in_parent", amount: 0, note: "Included in Copperbelt Province" }], listTotal: 15_000_000, discounts: [], computedTotal: 15_000_000, negotiated: null,
    netNgwee: 15_000_000, taxNgwee: 0, taxLabel: null, taxMode: "none", totalNgwee: 15_000_000, paidNgwee: 15_000_000, status: "PAID", dueMs: now - 18 * DAY, issuedAt: now - 32 * DAY }],
  payments: [{ id: "pay1", invoiceId: "inv1", reference: "SELO-FRS-sub_cb1-inv1-1", amountNgwee: 15_000_000, method: "mobile_money", walletMsisdn: "+260971000111", paidAtMs: now - 30 * DAY }] });

function assign(territoryId: string, operatorType: string, orgId: string | null, operatorName: string, fromMs: number, reason: string) {
  const ter = st.territories.find((x) => x.id === territoryId)!;
  const cur = st.assignments.find((a) => a.id === ter.currentAssignmentId);
  if (cur) cur.toMs = fromMs;
  const id = `asg_${Math.random().toString(36).slice(2, 8)}`;
  st.assignments.push({ id, territoryId, operatorType, orgId, operatorName, fromMs, toMs: null, reason, by: "demo@selonachipa.zm" });
  ter.currentAssignmentId = id; ter.operatingMode = operatorType;
}
const ruleNow = () => st.rules.find((r) => r.status === "active" && r.effectiveFromMs <= Date.now() && (r.effectiveToMs == null || r.effectiveToMs > Date.now())) ?? null;
function quote(ids: string[], renewal = false) {
  const rule = ruleNow();
  if (!rule) return { currency: "", ruleId: "", lines: [], listTotal: 0, discounts: [], total: 0, problems: ["No fee rule is in force for this country and date."], recommendations: [] };
  const ts = ids.map((i) => st.territories.find((x) => x.id === i)!).filter(Boolean);
  const set = new Set(ids);
  const lines = ts.map((x) => {
    if (x.parentTerritoryId && set.has(x.parentTerritoryId) && x.subordinatePolicy === "included_in_parent")
      return { territoryId: x.id, name: x.name, basis: "included_in_parent", amount: 0, note: `Included in ${st.territories.find((p) => p.id === x.parentTerritoryId)?.name}` };
    if (rule.territoryOverrides[x.id] != null) return { territoryId: x.id, name: x.name, basis: "override", amount: rule.territoryOverrides[x.id], note: "Territory price" };
    if (x.marketCategory && rule.byMarketCategory[x.marketCategory] != null) return { territoryId: x.id, name: x.name, basis: "market_size", amount: rule.byMarketCategory[x.marketCategory], note: `Market size ${x.marketCategory}` };
    return { territoryId: x.id, name: x.name, basis: "fixed_type", amount: rule.fixedByType[x.type] ?? 0, note: `Fixed ${x.type} fee` };
  });
  const listTotal = lines.reduce((a, l) => a + l.amount, 0);
  const discounts: { label: string; amount: number }[] = [];
  let run = listTotal;
  const b = [...rule.bundles].filter((x: any) => ts.length >= x.minTerritories).sort((p: any, q: any) => q.discountPct - p.discountPct)[0];
  if (b) { const d = Math.round(run * b.discountPct / 100); discounts.push({ label: `Bundle of ${b.minTerritories}+ territories (${b.discountPct}%)`, amount: d }); run -= d; }
  if (renewal && rule.renewalDiscountPct) { const d = Math.round(run * rule.renewalDiscountPct / 100); discounts.push({ label: `Renewal (${rule.renewalDiscountPct}%)`, amount: d }); run -= d; }
  return { currency: rule.currency, ruleId: rule.id, lines, listTotal, discounts, total: run, problems: [], recommendations: [] };
}
const err = (m: string) => { throw new Error(m); };
const subOut = (s: any) => { const { invoices, payments, ...rest } = s; return { ...rest, territories: s.territoryIds.map((i: string) => ({ id: i, name: st.territories.find((x) => x.id === i)?.name ?? i })) }; };

export const franchiseDemoFns: Record<string, (d: any) => unknown> = {
  admin_franchise_overview: () => {
    const by = (s: string) => st.subs.filter((x) => x.status === s).length;
    return { countries: st.countries.length, territories: st.territories.filter((x) => x.status === "active").length,
      platformManaged: st.territories.filter((x) => x.operatingMode === "platform").length, partnerOperated: st.territories.filter((x) => x.operatingMode === "partner").length,
      temporaryOperated: st.territories.filter((x) => x.operatingMode === "temporary").length,
      subscriptions: { pending: by("PENDING"), active: by("ACTIVE"), renewalDue: by("RENEWAL_DUE"), overdue: by("OVERDUE"), grace: by("GRACE_PERIOD"), expired: by("EXPIRED"), suspended: by("SUSPENDED"), terminated: by("TERMINATED") },
      expiringIn30Days: st.subs.filter((s) => s.expiresMs && s.expiresMs - Date.now() < 30 * DAY && s.expiresMs > Date.now()).length,
      activePartners: new Set(st.subs.filter((s) => ["ACTIVE", "RENEWAL_DUE", "OVERDUE", "GRACE_PERIOD"].includes(s.status)).map((s) => s.partnerOrgId)).size,
      subscriptionRevenueNgwee: st.subs.reduce((a, s) => a + s.payments.reduce((b: number, p: any) => b + p.amountNgwee, 0), 0),
      notYetBuilt: ["future-dated handovers and succession (Phase 7)", "other countries (Phase 8)"] };
  },
  admin_territories: () => ({ countries: st.countries, territories: [...st.territories].sort((a, b) => a.name.localeCompare(b.name)).map((x) => {
    const a = st.assignments.find((y) => y.id === x.currentAssignmentId);
    const s = st.subs.find((y) => y.territoryIds.includes(x.id) && !["EXPIRED", "TERMINATED"].includes(y.status));
    return { ...x, operator: a ? { type: a.operatorType, orgId: a.orgId, name: a.operatorName, fromMs: a.fromMs } : null, subscription: s ? { id: s.id, status: s.status, expiresMs: s.expiresMs, partnerOrgId: s.partnerOrgId } : null };
  }) }),
  admin_territory_history: (d) => ({ assignments: st.assignments.filter((a) => a.territoryId === d.territoryId).sort((a, b) => b.fromMs - a.fromMs) }),
  admin_territory_save: (d) => {
    if (!d.name) err("Give the territory a name.");
    if (!d.areaIds?.length) err("Choose at least one area.");
    if (d.id) { Object.assign(st.territories.find((x) => x.id === d.id)!, d); return { ok: true, id: d.id }; }
    const id = `ter_${String(d.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    if (st.territories.some((x) => x.id === id)) err("A territory with that name already exists.");
    st.territories.push({ ...t(id, d.name, d.type, d.areaIds, d.marketCategory, d.exclusive, d.parentTerritoryId || null), subordinatePolicy: d.subordinatePolicy ?? "included_in_parent" });
    st.assignments.push({ id: `asg_${id}`, territoryId: id, operatorType: "platform", orgId: null, operatorName: "SeloNaChipa (platform-managed)", fromMs: Date.now(), toMs: null, reason: "Territory created", by: "demo@selonachipa.zm" });
    return { ok: true, id };
  },
  admin_territory_assign: (d) => {
    if ((d.reason ?? "").length < 5) err("Give a reason (at least 5 characters).");
    if (d.operatorType !== "platform" && !d.orgId) err("Choose an active Territory Partner organisation.");
    assign(d.territoryId, d.operatorType, d.operatorType === "platform" ? null : d.orgId, d.operatorType === "platform" ? "SeloNaChipa (platform-managed)" : d.orgId === "org_cbgp" ? "Copperbelt Territory Partners Ltd" : d.orgId, Date.now(), d.reason);
    return { ok: true };
  },
  admin_feeRules: () => ({ rules: [...st.rules].reverse() }),
  admin_feeRule_save: (d) => { st.rules.push({ ...d, id: `rule${st.rules.length + 1}`, currency: "ZMW", status: "active", createdBy: "demo@selonachipa.zm", createdAt: Date.now(), usedAt: null, retiredAt: null }); return { ok: true }; },
  admin_feeRule_retire: (d) => { const r = st.rules.find((x) => x.id === d.ruleId); if (r) { r.status = "retired"; r.retiredAt = Date.now(); } return { ok: true }; },
  admin_franchise_quote: (d) => quote(d.territoryIds ?? [], d.renewal === true),
  admin_subscriptions: () => ({ subscriptions: st.subs.map(subOut) }),
  admin_subscription: (d) => { const s = st.subs.find((x) => x.id === d.subscriptionId) ?? err("Subscription not found."); return { subscription: subOut(s), invoices: s.invoices, payments: s.payments }; },
  admin_subscription_create: (d) => {
    const c = st.countries[0];
    if (c.tax.mode === "not_configured") err("Tax for ZM isn't configured yet. Set it under Countries & tax before invoicing.");
    const q = quote(d.territoryIds ?? []);
    if (q.problems.length) err(q.problems.join(" "));
    const total = d.negotiatedNgwee ?? q.total;
    const tax = c.tax.mode === "exclusive" ? Math.round(total * c.tax.ratePct / 100) : 0;
    const id = `sub_${Math.random().toString(36).slice(2, 7)}`;
    st.subs.unshift({ id, partnerOrgId: d.partnerOrgId, partnerName: d.partnerOrgId, legalEntity: d.legalEntity ?? "", territoryIds: d.territoryIds, countryCode: "ZM", currency: "ZMW", annualNgwee: total + tax, paidNgwee: 0, outstandingNgwee: total + tax,
      startMs: null, expiresMs: null, renewalMs: null, graceDays: 14, status: "PENDING", statusHistory: [{ status: "PENDING", atMs: Date.now(), by: "demo@selonachipa.zm", reason: "Created" }], remindersSent: [], createdAt: Date.now(),
      invoices: [{ id: "inv1", number: `FRS-2026-${id.toUpperCase()}`, kind: "initial", term: "First year", currency: "ZMW", lines: q.lines, listTotal: q.listTotal, discounts: q.discounts, computedTotal: q.total,
        negotiated: d.negotiatedNgwee != null ? { amount: d.negotiatedNgwee, reason: d.negotiatedReason } : null, netNgwee: total, taxNgwee: tax, taxLabel: c.tax.label, taxMode: c.tax.mode, totalNgwee: total + tax, paidNgwee: 0, status: "ISSUED", dueMs: Date.now() + 14 * DAY, issuedAt: Date.now() }],
      payments: [] });
    return { ok: true, id };
  },
  admin_subscription_requestPayment: (d) => ({ reference: `SELO-FRS-${d.subscriptionId}-${d.invoiceId}-1`, amountNgwee: st.subs.find((x) => x.id === d.subscriptionId)?.outstandingNgwee ?? 0 }),
  admin_subscription_issueRenewal: () => ({ ok: true, created: false }),
  admin_subscription_setStatus: (d) => {
    if ((d.reason ?? "").length < 5) err("Give a reason (at least 5 characters).");
    const s = st.subs.find((x) => x.id === d.subscriptionId)!;
    const to = d.action === "suspend" ? "SUSPENDED" : d.action === "terminate" ? "TERMINATED" : (s.paidNgwee >= s.annualNgwee ? "ACTIVE" : "PENDING");
    s.status = to; s.statusHistory.push({ status: to, atMs: Date.now(), by: "demo@selonachipa.zm", reason: d.reason });
    return { ok: true, status: to };
  },
  admin_subscription_reconcile: () => ({ checked: st.subs.length, changed: 0, reminders: 0, renewals: 0, reconciliation: { subscriptions: st.subs.length, issues: [] } }),
  admin_country_save: (d) => { const c = st.countries.find((x) => x.code === d.code); if (c) Object.assign(c, d); else st.countries.push(d); return { ok: true }; },
  admin_notificationFees: () => ({ services: [{ service: "pickup_sms", label: "Pickup SMS notification", purpose: "A text message when the rider collects your order or parcel, with the rider's name and arrival time.", configured: st.fees.pickup_sms ?? null }] }),
  admin_notificationFee_save: (d) => {
    if (!d.free && d.feeNgwee > 0 && (d.disclosure ?? "").trim().length < 10) err("A charged notification needs the disclosure text buyers see before they opt in.");
    st.fees[d.service] = { ...st.fees[d.service], feeNgwee: d.free ? 0 : d.feeNgwee, free: !!d.free, disclosure: d.disclosure ?? "" }; return { ok: true };
  },
};
