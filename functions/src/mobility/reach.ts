/**
 * Pickup reach (rides and parcels): the driver's or rider's distance to the pickup is part of the price, and jobs only
 * go to drivers/riders close to the pickup.
 *  - Only drivers/riders within `maxKm` of the pickup (straight line from their last position) are offered the job or
 *    may accept it. Someone whose position isn't known can't be checked, so isn't offered it.
 *  - The price covers that approach too: fare for (approach km + trip km), where the approach counts at most
 *    `chargeMaxKm`. Nothing beyond that is charged.
 */
export interface PickupReach { on: boolean; maxKm: number; chargeMaxKm: number }
export const DEFAULT_REACH: PickupReach = { on: true, maxKm: 2, chargeMaxKm: 2 };

export function mergeReach(raw: any): PickupReach {
  const n = (x: unknown, lo: number, hi: number, d: number) => { const v = Number(x); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  const maxKm = n(raw?.maxKm, 0.5, 20, DEFAULT_REACH.maxKm);
  return { on: raw?.on !== false, maxKm, chargeMaxKm: n(raw?.chargeMaxKm, 0, maxKm, Math.min(DEFAULT_REACH.chargeMaxKm, maxKm)) };
}

/** May someone this far from the pickup take the job? Unknown distance → no (when the rule is on). */
export const inReach = (km: number | null | undefined, r: PickupReach) => !r.on || (typeof km === "number" && Number.isFinite(km) && km <= r.maxKm + 1e-9);

/**
 * Approach km that goes into the price. Known distance → that, up to the cap. Unknown (nobody placed nearby yet when
 * quoting) → the cap, the most it can be; the final price comes down once the actual driver is known (rides).
 */
export function chargedApproachKm(km: number | null | undefined, r: PickupReach): number {
  if (!r.on) return 0;
  const k = typeof km === "number" && Number.isFinite(km) ? Math.max(0, km) : r.chargeMaxKm;
  return Math.round(Math.min(r.chargeMaxKm, k) * 10) / 10;
}
