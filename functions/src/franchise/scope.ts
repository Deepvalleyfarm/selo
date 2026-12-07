/**
 * Geographic admin scopes (Franchise Phase 3).
 *
 * A scope is a list of area keys from the existing geo hierarchy: "country:ZM", "province:<id>", "city:<id>", "zone:<id>".
 * null = global (Super Admin, and every admin without a scope — unchanged behaviour).
 *
 * Enforcement is default-deny:
 *   - an admin with a scope carries the custom claim adminScoped=true;
 *   - util.requireAdmin refuses every endpoint for such admins, so only endpoints that call requireScopedAdmin and filter
 *     their data by scope are reachable;
 *   - Firestore rules refuse their direct client reads (admin() requires adminScoped != true).
 * Pure helpers below are unit-tested; requireScopedAdmin reads admins/{uid}.scope on every call (the document, not the
 * claim, is authoritative, so a narrowed scope applies at once).
 */
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { db } from "../config";
import type { AdminRole } from "../util";

export type AreaKey = string;
export type Scope = AreaKey[] | null;
export type Hierarchy = {
  provinces: { id: string; countryCode?: string }[];
  cities: { id: string; provinceId: string }[];
  zones: { id: string; cityId: string }[];
};
export type AreaRef = { countryCode?: string | null; provinceId?: string | null; cityId?: string | null; zoneId?: string | null };

const KINDS = ["country", "province", "city", "zone"] as const;
export const areaKind = (k: AreaKey) => k.split(":")[0] as (typeof KINDS)[number];
export const areaId = (k: AreaKey) => k.slice(k.indexOf(":") + 1);

/** Every area key a record belongs to, from the most specific known level up to the country. */
export function areaChain(h: Hierarchy, r: AreaRef): AreaKey[] {
  const out: AreaKey[] = [];
  let cityId = r.cityId || null, provinceId = r.provinceId || null, country = r.countryCode || null;
  if (r.zoneId) { out.push(`zone:${r.zoneId}`); cityId ??= h.zones.find((z) => z.id === r.zoneId)?.cityId ?? null; }
  if (cityId) { out.push(`city:${cityId}`); provinceId ??= h.cities.find((c) => c.id === cityId)?.provinceId ?? null; }
  if (provinceId) { out.push(`province:${provinceId}`); country ??= h.provinces.find((p) => p.id === provinceId)?.countryCode ?? null; }
  // Everything in today's hierarchy is Zambia; a record with an area but no country is ZM.
  if (country || out.length) out.push(`country:${country ?? "ZM"}`);
  return out;
}

/** Is a record with this chain visible? Global sees all; a scoped admin never sees a record with no known area. */
export const inScope = (scope: Scope, chain: AreaKey[]) => scope === null || chain.some((k) => scope.includes(k));

/** How much of a city a scope covers: all of it, some zones, or none. */
export function cityAccess(scope: Scope, h: Hierarchy, cityId: string): "full" | "partial" | "none" {
  if (scope === null || inScope(scope, areaChain(h, { cityId }))) return "full";
  return h.zones.some((z) => z.cityId === cityId && scope.includes(`zone:${z.id}`)) ? "partial" : "none";
}

/** Cities a scope can see at least part of (null = all). */
export function visibleCities(scope: Scope, h: Hierarchy): Set<string> | null {
  if (scope === null) return null;
  return new Set(h.cities.filter((c) => cityAccess(scope, h, c.id) !== "none").map((c) => c.id));
}

/** Validate a scope a Super Admin is granting: known area keys only, at most 50, no duplicates. */
export function validateScope(areas: unknown, h: Hierarchy, countries: string[] = ["ZM"]): { scope: AreaKey[]; problems: string[] } {
  const problems: string[] = [];
  if (!Array.isArray(areas)) return { scope: [], problems: ["Scope must be a list of areas."] };
  const scope = [...new Set(areas.map((a) => String(a).trim()).filter(Boolean))];
  if (!scope.length) problems.push("Choose at least one area.");
  if (scope.length > 50) problems.push("At most 50 areas per admin.");
  for (const k of scope) {
    const kind = areaKind(k), id = areaId(k);
    const known = kind === "country" ? countries.includes(id) : kind === "province" ? h.provinces.some((p) => p.id === id)
      : kind === "city" ? h.cities.some((c) => c.id === id) : kind === "zone" ? h.zones.some((z) => z.id === id) : false;
    if (!known) problems.push(`Unknown area ${k}.`);
  }
  return { scope, problems };
}

/** Admin endpoint that understands scopes: returns the caller's scope (null = global). */
export async function requireScopedAdmin(req: CallableRequest, ...roles: AdminRole[]): Promise<{ uid: string; role: AdminRole; email: string; scope: Scope }> {
  const role = req.auth?.token.admin as AdminRole | undefined;
  if (!req.auth || !role) throw new HttpsError("permission-denied", "Admin access required.");
  if (role !== "super_admin" && roles.length && !roles.includes(role)) throw new HttpsError("permission-denied", "Your admin role can't do this.");
  const base = { uid: req.auth.uid, role, email: (req.auth.token.email as string) ?? "" };
  if (role === "super_admin") return { ...base, scope: null };
  const doc = (await db.doc(`admins/${req.auth.uid}`).get()).data();
  const s = doc?.scope;
  if (Array.isArray(s)) return { ...base, scope: s.map(String) };
  // Claim says scoped but no scope on record: see nothing rather than everything.
  if (req.auth.token.adminScoped === true) return { ...base, scope: [] };
  return { ...base, scope: null };
}

/** Refuse unless the caller's scope covers the record. */
export function assertInScope(scope: Scope, chain: AreaKey[], what = "this area") {
  if (!inScope(scope, chain)) throw new HttpsError("permission-denied", `You don't have access to ${what}.`);
}
