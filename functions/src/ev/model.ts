/**
 * Fleet Electrification (Automotive Phase 6) — pure rules. A charging station directory with honest status (who
 * reported it and when), connector matching, and EV hire charge rules. No live charger data or charging payments:
 * those need a charging provider's feed (OCPP or API), which isn't connected.
 */
export const CONNECTORS = ["Type 2", "CCS2", "CHAdeMO", "GB/T AC", "GB/T DC", "Type 1", "Tesla", "Wall socket"] as const;
export const ACCESS = ["PUBLIC", "CUSTOMERS", "PRIVATE"] as const;
export const STATION_STATUSES = ["OPERATIONAL", "OUT_OF_ORDER", "UNKNOWN"] as const;
export type StationStatus = (typeof STATION_STATUSES)[number];

export interface Connector { type: string; powerKw: number; count: number }
export function cleanConnectors(v: unknown): Connector[] | string {
  const out: Connector[] = [];
  for (const c of (Array.isArray(v) ? v : []).slice(0, 12) as any[]) {
    if (!(CONNECTORS as readonly string[]).includes(c?.type)) return "Choose each connector type.";
    const powerKw = Number(c.powerKw), count = Math.round(Number(c.count ?? 1));
    if (!Number.isFinite(powerKw) || powerKw <= 0 || powerKw > 1000) return "Check the charging power (kW).";
    if (!Number.isFinite(count) || count < 1 || count > 100) return "Check the number of chargers.";
    out.push({ type: c.type, powerKw: Math.round(powerKw * 10) / 10, count });
  }
  return out.length ? out : "Add at least one connector.";
}
/** Status shown to drivers: a report older than 7 days becomes "unknown"; always with its source and age. */
export function shownStatus(s: { status?: string; reportedAtMs?: number | null }, nowMs: number): { status: StationStatus; stale: boolean } {
  if (!s.reportedAtMs || nowMs - s.reportedAtMs > 7 * 86_400_000) return { status: "UNKNOWN", stale: true };
  return { status: (STATION_STATUSES as readonly string[]).includes(s.status ?? "") ? (s.status as StationStatus) : "UNKNOWN", stale: false };
}
export const speedLabel = (kw: number) => (kw >= 50 ? "Rapid DC" : kw >= 22 ? "Fast" : kw >= 7 ? "Standard AC" : "Slow");
/** EV hire: suggested charge top-up fee when the car comes back below the agreed level (levels in eighths, like fuel). */
export function chargeShortfall(preEighths: number, postEighths: number, minReturnPct: number | null | undefined, perPctMinor: number | null | undefined) {
  if (!perPctMinor) return null;
  const target = minReturnPct != null ? Math.min(100, Math.max(0, minReturnPct)) : Math.round((preEighths / 8) * 100);
  const got = Math.round((postEighths / 8) * 100);
  const short = target - got;
  return short > 0 ? { shortPct: short, amountMinor: short * perPctMinor } : null;
}
