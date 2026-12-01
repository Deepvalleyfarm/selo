/**
 * Inter-town logistics (Logistics Phase 6) — pure rules: line-haul pricing, the combined quote, manifest loading,
 * what a hub scan means, and manifest reconciliation. No Firestore here so every rule is unit-tested.
 *
 * Lifecycle on the same parcel record (no parallel shipment system):
 *   first_mile  sender → origin hub by a SeloNaChipa rider (pickup PIN as today); the hub's receipt scan replaces
 *               the receiver code for this leg and releases the first-mile rider's earnings
 *   linehaul    origin hub → destination hub on a transport operator's manifest (scan on, depart, arrive, scan off)
 *   last_mile   destination hub → receiver by a rider with the existing delivery code, or
 *   hub_collect the receiver collects at the destination hub against a one-time collection code
 */
import { bandMaxKg } from "../parcel-rules";

export type IntertownMode = "door" | "hub_collect";
export interface LinehaulRoute {
  originHubId: string; destHubId: string; operatorId: string; status: "draft" | "active" | "suspended";
  baseNgwee: number; perKgNgwee: number; operatorSharePct: number; transitHours: number;
}
export interface Hub { name: string; cityId: string; lat: number; lng: number; status: "active" | "inactive"; staffUids?: string[] }

/** Hub-to-hub charge for a weight band, and how it splits between the transport operator and SeloNaChipa. */
export function linehaulPrice(r: Pick<LinehaulRoute, "baseNgwee" | "perKgNgwee" | "operatorSharePct">, weightBand: string) {
  const total = Math.max(0, Math.round(r.baseNgwee)) + Math.max(0, Math.round(r.perKgNgwee)) * Math.ceil(bandMaxKg(weightBand));
  const pct = Math.min(100, Math.max(0, Number(r.operatorSharePct) || 0));
  const operatorNgwee = Math.round((total * pct) / 100);
  return { linehaulNgwee: total, operatorNgwee, marginNgwee: total - operatorNgwee };
}

/** Why a route can't take bookings right now (null = bookable). */
export function routeProblem(r: Partial<LinehaulRoute> | null | undefined, enabled: boolean, origin?: Hub | null, dest?: Hub | null, operator?: { status?: string } | null) {
  if (!enabled) return "Inter-town delivery isn't available yet.";
  if (!r) return "That route doesn't exist.";
  if (r.status !== "active") return "That route isn't running yet.";
  if (!origin || origin.status !== "active" || !dest || dest.status !== "active") return "A hub on that route is closed.";
  if (!operator || operator.status !== "active") return "That route has no active transport operator.";
  return null;
}

export interface LegQuote { deliveryNgwee: number; sendingNgwee: number; insuranceNgwee: number; totalNgwee: number; riderEarningsNgwee: number; platformFeeNgwee: number; socialFundNgwee: number; etaMin: number; distanceKm: number }
/**
 * Customer price = first mile (delivery + service fee + insurance) + line-haul + last-mile delivery fee. The service
 * fee and insurance are charged once; hub collection has no last-mile fee.
 */
export function combineQuote(first: LegQuote, line: ReturnType<typeof linehaulPrice>, last: LegQuote | null, transitHours: number) {
  return {
    firstMileNgwee: first.deliveryNgwee, linehaulNgwee: line.linehaulNgwee, lastMileNgwee: last?.deliveryNgwee ?? 0,
    sendingNgwee: first.sendingNgwee, insuranceNgwee: first.insuranceNgwee,
    totalNgwee: first.totalNgwee + line.linehaulNgwee + (last?.deliveryNgwee ?? 0),
    etaMin: first.etaMin + Math.round(Math.max(0, transitHours) * 60) + (last?.etaMin ?? 0),
  };
}

/** Can this parcel go on this manifest? Never twice, never the wrong route, only from the origin hub's custody. */
export function loadProblem(p: { status?: string; manifestId?: string | null; intertown?: { originHubId?: string; destHubId?: string } | null },
  m: { status?: string; originHubId?: string; destHubId?: string }) {
  if (m.status !== "OPEN") return "This manifest is closed for loading.";
  if (!p.intertown) return "This isn't an inter-town parcel.";
  if (p.manifestId) return "This parcel is already on a manifest.";
  if (p.status !== "AT_ORIGIN_HUB") return "Only parcels received at the hub can be loaded.";
  if (p.intertown.originHubId !== m.originHubId || p.intertown.destHubId !== m.destHubId) return "This parcel is for a different route.";
  return null;
}

export type ScanMeaning = "receive_first_mile" | "receive_linehaul" | "handover_last_mile" | "collect" | "load";
/** What scanning this parcel at this hub does now (or why it can't be scanned here). */
export function scanMeaning(p: { status?: string; leg?: string | null; manifestId?: string | null; intertown?: { originHubId?: string; destHubId?: string; mode?: string } | null }, hubId: string):
  { action: ScanMeaning } | { problem: string } {
  const it = p.intertown;
  if (!it) return { problem: "This isn't an inter-town parcel." };
  if (hubId === it.originHubId) {
    if (p.status === "IN_TRANSIT" && p.leg === "first_mile") return { action: "receive_first_mile" };
    if (p.status === "AT_ORIGIN_HUB") return { action: "load" };
    return { problem: `This parcel is ${String(p.status).toLowerCase().replace(/_/g, " ")}.` };
  }
  if (hubId === it.destHubId) {
    if (p.status === "IN_TRANSIT_INTERTOWN") return { action: "receive_linehaul" };
    if (p.status === "AT_DESTINATION_HUB") return it.mode === "hub_collect" ? { action: "collect" } : { problem: "Waiting for a rider. Give the rider the pickup PIN." };
    if (p.status === "AWAITING_RIDER" || p.status === "RIDER_ASSIGNED") return { action: "handover_last_mile" };
    return { problem: `This parcel is ${String(p.status).toLowerCase().replace(/_/g, " ")}.` };
  }
  return { problem: "This parcel isn't routed through this hub." };
}

/** Manifest reconciliation at close: what arrived, what is missing, what arrived damaged, what wasn't on it. */
export function reconcile(loaded: string[], received: string[], damaged: string[]) {
  const L = new Set(loaded), R = new Set(received);
  return {
    received: loaded.filter((id) => R.has(id)), missing: loaded.filter((id) => !R.has(id)),
    damaged: damaged.filter((id) => L.has(id)), unexpected: received.filter((id) => !L.has(id)),
  };
}

export const MANIFEST_NEXT: Record<string, string[]> = { OPEN: ["DEPARTED", "CANCELLED"], DEPARTED: ["ARRIVED"], ARRIVED: ["CLOSED"], CLOSED: [], CANCELLED: [] };
export const canMoveManifest = (from: string, to: string) => MANIFEST_NEXT[from]?.includes(to) ?? false;

/** Clean an admin route form. */
export function cleanRoute(d: any): { route: Omit<LinehaulRoute, "status"> & { status: LinehaulRoute["status"]; schedule: string } | null; problem: string | null } {
  const s = (v: unknown, n = 80) => String(v ?? "").trim().slice(0, n);
  const originHubId = s(d?.originHubId), destHubId = s(d?.destHubId), operatorId = s(d?.operatorId);
  if (!originHubId || !destHubId) return { route: null, problem: "Choose both hubs." };
  if (originHubId === destHubId) return { route: null, problem: "The two hubs must be different." };
  if (!operatorId) return { route: null, problem: "Choose the transport operator." };
  const baseNgwee = Math.round(Number(d?.baseNgwee)), perKgNgwee = Math.round(Number(d?.perKgNgwee) || 0), pct = Number(d?.operatorSharePct), hours = Number(d?.transitHours);
  if (!Number.isFinite(baseNgwee) || baseNgwee <= 0) return { route: null, problem: "Set the line-haul base price." };
  if (perKgNgwee < 0) return { route: null, problem: "The per-kg price can't be negative." };
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return { route: null, problem: "The operator's share must be 0–100%." };
  if (!Number.isFinite(hours) || hours <= 0 || hours > 240) return { route: null, problem: "Set the transit time in hours." };
  const status = ["draft", "active", "suspended"].includes(d?.status) ? d.status : "draft";
  return { route: { originHubId, destHubId, operatorId, baseNgwee, perKgNgwee, operatorSharePct: pct, transitHours: hours, status, schedule: s(d?.schedule, 200) }, problem: null };
}
