/**
 * Logistics & Courier Enterprise — pure rules (no I/O, unit-tested).
 *
 * Corporate and courier organisations live in the same `orgs` / `orgMembers` / `orgInvites` collections as
 * restaurants, marked with `kind`. Their roles and permissions are separate from the restaurant ones, and restaurant
 * functions refuse members whose `kind` isn't restaurant (and vice versa), so the two can't reach each other.
 */

export type OrgKind = "corporate" | "courier";
export const ORG_KINDS: OrgKind[] = ["corporate", "courier"];

export const LG_PERMISSIONS = [
  "shipments.book", "shipments.approve", "shipments.view_all", "shipments.cancel", "billing.view", "billing.pay", "members.manage",
  "sites.manage", "reports.view", "api.manage", "settings.manage", "customers.manage", "fleet.manage", "pricing.manage", "portal.manage",
] as const;
export type LgPermission = typeof LG_PERMISSIONS[number];

/** Roles that cover the whole organisation; the others are limited to their sites / departments. */
export const ORG_WIDE = ["account_owner", "account_admin", "logistics_manager", "finance_officer", "auditor", "dispatcher", "fleet_manager", "customer_service"] as const;
export const SCOPED = ["site_manager", "department_manager", "booking_officer"] as const;
export type LgRole = typeof ORG_WIDE[number] | typeof SCOPED[number];

const ALL = [...LG_PERMISSIONS];
export const LG_ROLE_DEFAULTS: Record<LgRole, LgPermission[]> = {
  account_owner: ALL,
  account_admin: ALL,
  logistics_manager: ["shipments.book", "shipments.approve", "shipments.view_all", "shipments.cancel", "sites.manage", "reports.view"],
  finance_officer: ["billing.view", "billing.pay", "reports.view", "shipments.view_all"],
  auditor: ["shipments.view_all", "billing.view", "reports.view"],
  site_manager: ["shipments.book", "shipments.approve", "shipments.view_all", "shipments.cancel", "reports.view"],
  department_manager: ["shipments.book", "shipments.approve", "shipments.view_all", "reports.view"],
  booking_officer: ["shipments.book"],
  // courier companies
  dispatcher: ["shipments.book", "shipments.view_all", "shipments.cancel", "customers.manage", "reports.view"],
  fleet_manager: ["fleet.manage", "shipments.view_all", "reports.view"],
  customer_service: ["customers.manage", "shipments.book", "shipments.view_all"],
};
export const ROLES_FOR: Record<OrgKind, LgRole[]> = {
  corporate: ["account_owner", "account_admin", "logistics_manager", "site_manager", "department_manager", "booking_officer", "finance_officer", "auditor"],
  courier: ["account_owner", "account_admin", "dispatcher", "customer_service", "fleet_manager", "finance_officer", "auditor", "site_manager", "booking_officer"],
};
export const isLgRole = (r: unknown): r is LgRole => typeof r === "string" && r in LG_ROLE_DEFAULTS;
export const isScoped = (r: string) => (SCOPED as readonly string[]).includes(r);

export interface LgMember {
  orgId: string; uid: string; kind: OrgKind; role: LgRole; status: "active" | "suspended";
  siteIds?: string[]; departmentIds?: string[]; grants?: string[]; revokes?: string[];
  /** Bookings above this need approval (0 = no limit). */
  limitNgwee?: number; requiresApproval?: boolean;
}

export function lgPermissions(m: Pick<LgMember, "role" | "grants" | "revokes" | "status">): Set<LgPermission> {
  if (m.status !== "active") return new Set();
  const s = new Set<LgPermission>(LG_ROLE_DEFAULTS[m.role] ?? []);
  for (const g of m.grants ?? []) if ((LG_PERMISSIONS as readonly string[]).includes(g)) s.add(g as LgPermission);
  for (const r of m.revokes ?? []) s.delete(r as LgPermission);
  // Only owners may manage API credentials unless granted explicitly.
  if (!["account_owner"].includes(m.role) && !(m.grants ?? []).includes("api.manage")) s.delete("api.manage");
  return s;
}
export function lgCan(m: LgMember | null | undefined, p: LgPermission) { return !!m && lgPermissions(m).has(p); }

/** Which shipments a member may see: own bookings always; with view_all, the org (org-wide roles) or their sites/departments. */
export function canSeeShipment(m: LgMember, s: { bookedBy?: string | null; siteId?: string | null; departmentId?: string | null }) {
  if (s.bookedBy === m.uid) return true;
  if (!lgCan(m, "shipments.view_all")) return false;
  if (!isScoped(m.role)) return true;
  return (!!s.siteId && (m.siteIds ?? []).includes(s.siteId)) || (!!s.departmentId && (m.departmentIds ?? []).includes(s.departmentId));
}

/** Can this member approve that request (scope + permission, never their own)? */
export function canApprove(m: LgMember, r: { bookedBy: string; siteId?: string | null; departmentId?: string | null; totalNgwee: number }) {
  if (r.bookedBy === m.uid || !lgCan(m, "shipments.approve")) return false;
  if (!isScoped(m.role)) return true;
  if (m.limitNgwee && r.totalNgwee > m.limitNgwee) return false;
  return (!!r.siteId && (m.siteIds ?? []).includes(r.siteId)) || (!!r.departmentId && (m.departmentIds ?? []).includes(r.departmentId));
}

/** Does this booking need someone's approval first? */
export function needsApproval(m: Pick<LgMember, "role" | "limitNgwee" | "requiresApproval">, totalNgwee: number) {
  if (m.role === "account_owner" || m.role === "account_admin") return false;
  return m.requiresApproval === true || (!!m.limitNgwee && totalNgwee > m.limitNgwee);
}

/** Who may give which role: owner/admin anything but owner (owner only by owner); managers only booking officers in their scope. */
export function canAssignLg(actor: LgMember, role: LgRole, kind: OrgKind, scope: { siteIds: string[]; departmentIds: string[] }) {
  if (!ROLES_FOR[kind].includes(role)) return false;
  if (actor.role === "account_owner") return true;
  if (actor.role === "account_admin") return role !== "account_owner";
  if (!lgCan(actor, "members.manage")) return false;
  return role === "booking_officer" && scope.siteIds.every((s) => (actor.siteIds ?? []).includes(s)) && scope.departmentIds.every((d) => (actor.departmentIds ?? []).includes(d));
}

/* ---------------------------------------------------------------- applications */

export const ORG_TYPES = ["bank", "insurance", "retail", "pharmacy", "healthcare", "legal", "accounting", "government", "education", "ecommerce", "wholesale", "sme", "ngo", "other"] as const;
export const COURIER_SERVICES = ["same_day", "express", "scheduled", "documents", "heavy", "inter_town"] as const;

export function cleanLogisticsApplication(kind: unknown, r: any): { app?: Record<string, unknown>; problem?: string } {
  if (!ORG_KINDS.includes(kind as OrgKind)) return { problem: "Choose corporate account or courier company." };
  const t = (v: unknown, n = 120) => String(v ?? "").trim().slice(0, n);
  const name = t(r?.name);
  if (name.length < 2) return { problem: "Enter the registered organisation name." };
  const email = t(r?.email, 120);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { problem: "Enter a valid business email." };
  const phone = t(r?.phone, 20);
  if (!/^\+?\d[\d\s]{8,15}$/.test(phone)) return { problem: "Enter the business phone number." };
  const contact = t(r?.contactName);
  if (contact.length < 3) return { problem: "Enter the contact person's name." };
  const app: Record<string, unknown> = {
    kind, name, tradingName: t(r?.tradingName) || name, registrationNumber: t(r?.registrationNumber, 40) || null, tpin: t(r?.tpin, 20) || null,
    orgType: kind === "corporate" ? ((ORG_TYPES as readonly string[]).includes(r?.orgType) ? r.orgType : "other") : "courier",
    address: t(r?.address, 200), towns: (Array.isArray(r?.towns) ? r.towns : []).map((x: unknown) => t(x, 40)).filter(Boolean).slice(0, 30),
    contact: { name: contact, email: email || null, phone }, billingContact: { name: t(r?.billingName) || contact, email: t(r?.billingEmail) || email || null, phone: t(r?.billingPhone, 20) || phone },
    preferredPayment: ["prepaid", "postpaid", "hybrid"].includes(r?.preferredPayment) ? r.preferredPayment : "prepaid",
  };
  if (kind === "courier") {
    app.courier = {
      services: (Array.isArray(r?.services) ? r.services : []).filter((s: unknown) => (COURIER_SERVICES as readonly string[]).includes(s as string)),
      fleet: { riders: Math.max(0, Math.min(10000, Number(r?.fleetRiders) || 0)), vehicles: Math.max(0, Math.min(10000, Number(r?.fleetVehicles) || 0)) },
      localCoverage: (Array.isArray(r?.localCoverage) ? r.localCoverage : []).map((x: unknown) => t(x, 40)).slice(0, 30),
      interTownCoverage: (Array.isArray(r?.interTownCoverage) ? r.interTownCoverage : []).map((x: unknown) => t(x, 40)).slice(0, 30),
      settlement: ["mobile_money", "bank"].includes(r?.settlement) ? r.settlement : "mobile_money",
    };
  }
  return { app };
}

/* ---------------------------------------------------------------- postpaid accounts */

export type EntryType = "CHARGE" | "REVERSAL" | "PAYMENT" | "ADJUSTMENT";
/** + increases what the customer owes; − reduces it. ADJUSTMENT carries its own sign. */
export const owedDelta = (type: EntryType, amountNgwee: number) => type === "CHARGE" ? Math.abs(amountNgwee) : type === "ADJUSTMENT" ? amountNgwee : -Math.abs(amountNgwee);

export function availableCredit(a: { status: string; creditLimitNgwee: number; outstandingNgwee: number; overdue?: boolean }) {
  if (a.status !== "active" || a.overdue) return 0;
  return Math.max(0, a.creditLimitNgwee - a.outstandingNgwee);
}

/** Invoice status from what's been paid against it and its due date. */
export function invoiceStatus(i: { totalNgwee: number; paidNgwee: number; dueAt: number }, now: number) {
  if (i.totalNgwee <= 0 || i.paidNgwee >= i.totalNgwee) return "paid";
  if (now > i.dueAt) return i.paidNgwee > 0 ? "overdue_partial" : "overdue";
  return i.paidNgwee > 0 ? "partially_paid" : "open";
}

/** The billing period containing `at`, in local time (`offsetMs` from UTC; Lusaka, UTC+2, by default). */
export function billingPeriod(at: number, cycle: "monthly" | "weekly", offsetMs = 2 * 3_600_000) {
  const d = new Date(at + offsetMs);
  if (cycle === "weekly") {
    const day = (d.getUTCDay() + 6) % 7;
    const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
    const end = new Date(start.getTime() + 6 * 86_400_000);
    return { key: `W${start.toISOString().slice(0, 10)}`, from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
  }
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)), end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  return { key: `M${start.toISOString().slice(0, 7)}`, from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

/* ---------------------------------------------------------------- courier pricing */

export interface CourierTariff { markupPct: number; minMarginNgwee: number }
export interface CustomerPricing { mode: "standard" | "discount_pct" | "fixed"; value: number }

/**
 * What a courier's customer pays: the courier's tariff over SeloNaChipa's charge (shared network), adjusted for that
 * customer. Never below SeloNaChipa's charge — the courier can't sell at a loss through the platform.
 */
export function courierPrice(platformTotalNgwee: number, t: CourierTariff, c?: CustomerPricing | null) {
  const standard = Math.max(platformTotalNgwee + Math.max(0, t.minMarginNgwee), Math.round(platformTotalNgwee * (1 + Math.max(0, t.markupPct) / 100)));
  let price = standard;
  if (c?.mode === "discount_pct") price = Math.round(standard * (1 - Math.min(100, Math.max(0, c.value)) / 100));
  if (c?.mode === "fixed" && c.value > 0) price = Math.round(c.value);
  price = Math.max(price, platformTotalNgwee);
  return { priceNgwee: price, marginNgwee: price - platformTotalNgwee, standardNgwee: standard };
}

/* ---------------------------------------------------------------- bulk booking CSV */

export interface BulkRow { line: number; receiverName: string; receiverPhone: string; address: string; neighbourhood: string; city: string; lat: number | null; lng: number | null;
  weightBand: string; description: string; reference: string; instructions: string }
export const BULK_TEMPLATE = "receiver_name,receiver_phone,address,neighbourhood,city,lat,lng,weight_band,description,reference,instructions\n" +
  "Mutale Phiri,0955123456,\"Plot 12, Leopards Hill Rd\",Kabulonga,Lusaka,,,1–2 kg,Signed contract,INV-1001,Ask for reception\n";

export function parseBulkCsv(text: string, maxRows = 500): { rows: BulkRow[]; problems: string[] } {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const split = (l: string) => { const out: string[] = []; let cur = "", q = false;
    for (let i = 0; i < l.length; i++) { const ch = l[i];
      if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; }
    out.push(cur); return out.map((s) => s.trim()); };
  if (lines.length < 2) return { rows: [], problems: ["The file has no shipments. Use the template."] };
  const head = split(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, "_"));
  const col = (n: string) => head.indexOf(n);
  for (const need of ["receiver_name", "receiver_phone", "weight_band", "description"]) if (col(need) < 0) return { rows: [], problems: [`Missing column ${need}. Use the template.`] };
  if (lines.length - 1 > maxRows) return { rows: [], problems: [`At most ${maxRows} shipments per file.`] };
  const rows: BulkRow[] = [];
  lines.slice(1).forEach((l, i) => {
    const c = split(l), g = (n: string) => (col(n) >= 0 ? c[col(n)] ?? "" : "");
    const num = (v: string) => (v === "" ? null : Number(v));
    rows.push({ line: i + 2, receiverName: g("receiver_name").slice(0, 60), receiverPhone: g("receiver_phone"), address: g("address").slice(0, 200), neighbourhood: g("neighbourhood").slice(0, 60),
      city: g("city").slice(0, 40), lat: num(g("lat")), lng: num(g("lng")), weightBand: g("weight_band"), description: g("description").slice(0, 200), reference: g("reference").slice(0, 60),
      instructions: g("instructions").slice(0, 300) });
  });
  return { rows, problems: [] };
}

/** Rows that look like the same shipment twice (same receiver phone, address and reference). */
export function duplicateLines(rows: Pick<BulkRow, "line" | "receiverPhone" | "address" | "reference" | "lat" | "lng">[]) {
  const seen = new Map<string, number>(), dup: { line: number; sameAs: number }[] = [];
  for (const r of rows) {
    const k = [r.receiverPhone.replace(/\D/g, "").slice(-9), r.address.toLowerCase(), r.reference.toLowerCase(), r.lat ?? "", r.lng ?? ""].join("|");
    if (seen.has(k)) dup.push({ line: r.line, sameAs: seen.get(k)! }); else seen.set(k, r.line);
  }
  return dup;
}
