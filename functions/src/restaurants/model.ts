/**
 * Restaurant enterprise (Phase 2) — pure rules, no I/O, unit-tested:
 *   organisations → brands → branches, staff memberships with configurable permissions, per-restaurant contracts,
 *   headquarters subdomain names, host → tenant resolution and the signed edge header from the Cloudflare Worker.
 * The tenant is always resolved on the server from a verified host or a membership — never from an id the browser sends.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/* ---------------------------------------------------------------- subdomains */

/** Names no restaurant can hold: platform hosts, infrastructure and look-alikes of our own brand. */
export const RESERVED = new Set([
  "www", "api", "app", "apps", "admin", "administrator", "merchant", "merchants", "mail", "email", "smtp", "imap", "pop", "ftp",
  "ns", "ns1", "ns2", "dns", "mx", "static", "cdn", "assets", "media", "img", "images", "files", "help", "support", "status",
  "docs", "developers", "developer", "dev", "staging", "stage", "test", "testing", "beta", "demo", "sandbox", "preview",
  "selonachipa", "selo", "nachipa", "mabala", "billing", "pay", "payment", "payments", "secure", "login", "logout", "signin",
  "signup", "auth", "oauth", "sso", "account", "accounts", "kitchen", "portal", "hq", "root", "blog", "shop", "store",
  "backoffice", "office", "dashboard", "console", "internal", "system", "webhook", "webhooks", "rider", "riders", "drivers",
]);

/** "Crunchy King Ltd." → "crunchyking"; accents folded, spaces and symbols dropped, 3–40 chars. */
export function slugify(name: string): string {
  const s = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/\b(limited|ltd|plc|inc|llc|co|company|enterprises?|restaurants?|zambia)\b/g, "")
    .replace(/[^a-z0-9]+/g, "").slice(0, 40);
  return s;
}

/** Why a subdomain label can't be used (null = fine). `protectedNames` are brands held for their verified owners. */
export function slugProblem(slug: string, protectedNames: string[] = []): string | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug)) return "Use 3–40 lower-case letters, digits or hyphens, starting and ending with a letter or digit.";
  if (slug.includes("--")) return "Two hyphens in a row aren't allowed.";
  if (RESERVED.has(slug)) return "That name is reserved.";
  if (protectedNames.map((p) => p.toLowerCase()).includes(slug)) return "That name is protected for its brand owner.";
  return null;
}

/** Candidates to offer when the first choice is taken: name, name-city, name2… */
export function slugSuggestions(base: string, city?: string): string[] {
  const b = base.slice(0, 34);
  const c = city ? slugify(city).slice(0, 12) : "";
  return [b, ...(c ? [`${b}-${c}`] : []), `${b}-zm`, ...[2, 3, 4].map((n) => `${b}${n}`)].filter((s) => !slugProblem(s));
}

/**
 * The tenant label of a request host: "crunchyking.selonachipa.com" → "crunchyking". Only ONE label under the base
 * domain counts; the bare domain, "www", deeper names, IP addresses and foreign hosts give null.
 */
export function hostSlug(host: string | undefined | null, baseDomain: string): string | null {
  if (!host || !baseDomain) return null;
  const h = host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const base = baseDomain.trim().toLowerCase().replace(/^\.+|\.$/g, "");
  if (!h.endsWith(`.${base}`)) return null;
  const label = h.slice(0, -(base.length + 1));
  if (!label || label.includes(".")) return null;
  return slugProblem(label) ? null : label; // reserved labels (www, merchant, api…) are never a tenant
}

/* ---------------------------------------------------------------- signed edge header (Cloudflare Worker → us) */

export const EDGE_MAX_SKEW_MS = 5 * 60_000;
export const edgeSignature = (host: string, ts: number, secret: string) => createHmac("sha256", secret).update(`${host.toLowerCase()}\n${ts}`).digest("hex");

/** The Worker signs the original host and a timestamp; a missing, stale or forged signature is refused. */
export function verifyEdge(host: string, ts: unknown, sig: unknown, secret: string, now = Date.now()): boolean {
  if (!secret || typeof sig !== "string" || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(now - t) > EDGE_MAX_SKEW_MS) return false;
  const want = Buffer.from(edgeSignature(host, t, secret), "hex");
  return timingSafeEqual(want, Buffer.from(sig, "hex"));
}

/* ---------------------------------------------------------------- roles and permissions */

export const PERMISSIONS = [
  "orders.view", "orders.process", "orders.refund", "kitchen.update", "menu.edit", "menu.price", "menu.availability",
  "branches.manage", "staff.manage", "finance.view", "finance.reconcile", "settlement.details", "delivery.manage",
  "integrations.manage", "reports.view", "org.settings",
] as const;
export type Permission = typeof PERMISSIONS[number];

export const ORG_ROLES = ["owner", "corporate_admin", "finance_admin", "operations_admin", "it_admin"] as const;
export const BRANCH_ROLES = ["branch_manager", "supervisor", "cashier", "kitchen", "dispatch", "accountant"] as const;
export type OrgRole = typeof ORG_ROLES[number];
export type BranchRole = typeof BRANCH_ROLES[number];
export type StaffRole = OrgRole | BranchRole;
export const isOrgRole = (r: string): r is OrgRole => (ORG_ROLES as readonly string[]).includes(r);
export const isStaffRole = (r: string): r is StaffRole => isOrgRole(r) || (BRANCH_ROLES as readonly string[]).includes(r);

const ALL = [...PERMISSIONS];
/** Defaults from the brief; each organisation can grant or revoke individual permissions per member. */
export const ROLE_DEFAULTS: Record<StaffRole, Permission[]> = {
  owner: ALL,
  corporate_admin: ALL.filter((p) => p !== "settlement.details"),
  finance_admin: ["orders.view", "finance.view", "finance.reconcile", "settlement.details", "reports.view"],
  operations_admin: ["orders.view", "orders.process", "orders.refund", "kitchen.update", "menu.availability", "branches.manage", "delivery.manage", "reports.view"],
  it_admin: ["integrations.manage", "orders.view"],
  branch_manager: ["orders.view", "orders.process", "orders.refund", "kitchen.update", "menu.availability", "branches.manage", "staff.manage", "delivery.manage", "reports.view", "finance.view"],
  supervisor: ["orders.view", "orders.process", "kitchen.update", "menu.availability", "delivery.manage"],
  cashier: ["orders.view", "orders.process"],
  kitchen: ["kitchen.update"],
  dispatch: ["orders.view", "delivery.manage"],
  accountant: ["orders.view", "finance.view", "finance.reconcile", "reports.view"],
};

export interface Membership {
  orgId: string; uid: string; role: StaffRole; status: "active" | "suspended";
  /** Branch roles only: the branches this person works in. Organisation roles cover every branch. */
  branchIds?: string[]; grants?: string[]; revokes?: string[];
}

export function permissions(m: Pick<Membership, "role" | "grants" | "revokes" | "status">): Set<Permission> {
  if (m.status !== "active") return new Set();
  const s = new Set<Permission>(ROLE_DEFAULTS[m.role] ?? []);
  for (const g of m.grants ?? []) if ((PERMISSIONS as readonly string[]).includes(g)) s.add(g as Permission);
  for (const r of m.revokes ?? []) s.delete(r as Permission);
  // Nobody below the owner may change where the money goes unless the owner granted it explicitly.
  if (m.role !== "owner" && !(m.grants ?? []).includes("settlement.details")) s.delete("settlement.details");
  return s;
}

/** Can this member do `perm` — and, when a branch is named, in THAT branch? */
export function can(m: Membership | null | undefined, perm: Permission, branchId?: string | null): boolean {
  if (!m || !permissions(m).has(perm)) return false;
  if (!branchId || isOrgRole(m.role)) return true;
  return (m.branchIds ?? []).includes(branchId);
}

/** Who may give which role: owners anything; corporate admins anything but owner; branch managers branch roles in their branches. */
export function canAssign(actor: Membership, role: StaffRole, branchIds: string[]): boolean {
  if (actor.status !== "active") return false;
  if (actor.role === "owner") return true;
  if (role === "owner") return false;
  if (actor.role === "corporate_admin") return true;
  if (actor.role === "branch_manager" && can(actor, "staff.manage")) {
    return !isOrgRole(role) && role !== "branch_manager" && branchIds.length > 0 && branchIds.every((b) => (actor.branchIds ?? []).includes(b));
  }
  return false;
}

/* ---------------------------------------------------------------- contracts (rates per restaurant) */

export type FeeParty = "customer" | "restaurant" | "platform";
export interface Contract {
  commissionPct: number;           // on completed food value
  processingFeePct: number;        // mobile money collection cost passed on
  processingFeeParty: FeeParty;
  deliveryFeeParty: FeeParty;      // who pays the rider's fee
  defaultDiscountFunding: "restaurant" | "platform";
  settlementSchedule: "daily" | "weekly" | "monthly";
  effectiveFrom: string;           // YYYY-MM-DD (Africa/Lusaka)
  note?: string;
}

/** Cleans an admin's contract input; throws a readable message on anything out of range. */
export function cleanContract(raw: Record<string, unknown>): Contract {
  const pct = (k: string, max: number) => {
    const v = Number(raw[k]);
    if (!Number.isFinite(v) || v < 0 || v > max) throw new Error(`${k} must be between 0 and ${max}.`);
    return Math.round(v * 100) / 100;
  };
  const one = <T extends string>(k: string, opts: readonly T[], def?: T): T => {
    const v = (raw[k] ?? def) as T;
    if (!opts.includes(v)) throw new Error(`${k} must be one of ${opts.join(", ")}.`);
    return v;
  };
  const from = String(raw.effectiveFrom ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(Date.parse(from))) throw new Error("effectiveFrom must be a date (YYYY-MM-DD).");
  return {
    commissionPct: pct("commissionPct", 50), processingFeePct: pct("processingFeePct", 10),
    processingFeeParty: one("processingFeeParty", ["customer", "restaurant", "platform"] as const, "restaurant"),
    // Delivery paid by the restaurant or the platform needs the rider to be paid from food value or platform funds;
    // until that is built, only "customer" is accepted so no contract promises what the system can't do.
    deliveryFeeParty: one("deliveryFeeParty", ["customer"] as const, "customer"),
    defaultDiscountFunding: one("defaultDiscountFunding", ["restaurant", "platform"] as const, "restaurant"),
    settlementSchedule: one("settlementSchedule", ["daily", "weekly", "monthly"] as const, "weekly"),
    effectiveFrom: from, ...(raw.note ? { note: String(raw.note).slice(0, 300) } : {}),
  };
}

/** The contract in force on a day: the latest one whose effectiveFrom is on or before it. */
export function contractOn<T extends { effectiveFrom: string }>(contracts: T[], day: string): T | null {
  return contracts.filter((c) => c.effectiveFrom <= day).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] ?? null;
}

/* ---------------------------------------------------------------- registration */

export const RESTAURANT_CATEGORIES = ["Fast food", "Chicken", "Pizza", "Burgers", "Cafe", "Bakery", "Traditional", "Grill", "Seafood", "Desserts", "Takeaway", "Other"] as const;
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Hours = Partial<Record<typeof DAYS[number], { open: string; close: string } | null>>;

export interface RestaurantApplication {
  ownership: "independent" | "corporate";
  brandName: string; registeredName: string; pacraNumber: string | null; tpin: string | null;
  category: typeof RESTAURANT_CATEGORIES[number];
  contactPhone: string; email: string | null; address: string; city: string; lat: number | null; lng: number | null;
  colours: { primary: string; accent: string | null };
  serviceModes: ("delivery" | "collection")[];
  hours: Hours; branchName: string;
}

const time = (v: unknown) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
const hex = (v: unknown) => typeof v === "string" && /^#?[0-9a-fA-F]{6}$/.test(v) ? `#${v.replace("#", "").toUpperCase()}` : null;

/** Validates the restaurant onboarding pages; returns the clean record or the first problem in plain words. */
export function cleanApplication(raw: Record<string, any>): { ok: true; value: RestaurantApplication } | { ok: false; error: string } {
  const s = (k: string, max = 120) => typeof raw[k] === "string" ? raw[k].trim().replace(/\s+/g, " ").slice(0, max) : "";
  const brandName = s("brandName", 80), registeredName = s("registeredName", 120);
  if (brandName.length < 2) return { ok: false, error: "Enter the restaurant brand name." };
  if (registeredName.length < 2) return { ok: false, error: "Enter the registered business name." };
  const ownership = raw.ownership === "corporate" ? "corporate" : raw.ownership === "independent" ? "independent" : null;
  if (!ownership) return { ok: false, error: "Choose independent restaurant or corporate group." };
  const category = (RESTAURANT_CATEGORIES as readonly string[]).includes(raw.category) ? raw.category : null;
  if (!category) return { ok: false, error: "Choose a restaurant category." };
  const pacra = s("pacraNumber", 30).toUpperCase().replace(/[^A-Z0-9/-]/g, "");
  if (ownership === "corporate" && pacra.length < 4) return { ok: false, error: "Corporate groups must give their company registration number (PACRA in Zambia)." };
  const tpin = s("tpin", 10).replace(/\D/g, "");
  if (tpin && tpin.length !== 10) return { ok: false, error: "TPIN must be exactly 10 digits." };
  const email = s("email", 120).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email)) return { ok: false, error: "Enter a valid email address." };
  const address = s("address", 200), city = s("city", 60);
  if (address.length < 4 || !city) return { ok: false, error: "Enter the restaurant's address and town." };
  const contactPhone = s("contactPhone", 20);
  if (contactPhone.replace(/\D/g, "").length < 9) return { ok: false, error: "Enter a contact phone number." };
  const modes = (Array.isArray(raw.serviceModes) ? raw.serviceModes : []).filter((m: unknown) => m === "delivery" || m === "collection");
  if (!modes.length) return { ok: false, error: "Choose delivery, collection or both." };
  const hours: Hours = {};
  for (const d of DAYS) {
    const h = raw.hours?.[d];
    if (!h) { hours[d] = null; continue; }
    const open = time(h.open), close = time(h.close);
    if (!open || !close) return { ok: false, error: `Check the opening hours for ${d}.` };
    hours[d] = { open, close };
  }
  if (!DAYS.some((d) => hours[d])) return { ok: false, error: "Open at least one day a week." };
  const lat = Number(raw.lat), lng = Number(raw.lng);
  const primary = hex(raw.colours?.primary) ?? "#C8102E";
  return { ok: true, value: {
    ownership, brandName, registeredName, pacraNumber: pacra || null, tpin: tpin || null, category,
    contactPhone, email: email || null, address, city,
    lat: Number.isFinite(lat) && Math.abs(lat) <= 90 && raw.lat !== null && raw.lat !== undefined ? lat : null,
    lng: Number.isFinite(lng) && Math.abs(lng) <= 180 && raw.lng !== null && raw.lng !== undefined ? lng : null,
    colours: { primary, accent: hex(raw.colours?.accent) },
    serviceModes: [...new Set(modes)] as ("delivery" | "collection")[], hours,
    branchName: s("branchName", 60) || city,
  } };
}

/** Org lifecycle: draft → pending_review → active ⇄ suspended; rejected can resubmit (→ pending_review). */
export const ORG_TRANSITIONS: Record<string, string[]> = {
  draft: ["pending_review"], pending_review: ["active", "rejected"], rejected: ["pending_review"], active: ["suspended"], suspended: ["active"],
};
export const canMove = (from: string, to: string) => (ORG_TRANSITIONS[from] ?? []).includes(to);
