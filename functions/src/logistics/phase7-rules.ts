/**
 * Logistics Phase 7 — pure rules (no I/O, unit-tested): contract pricing, recurring collections, returns and claims.
 *
 * Contract pricing only lowers SeloNaChipa's own service (sending) fee for an organisation. The delivery fee — the
 * rider's pay — and insurance are never changed by a contract, so riders earn the same on contract shipments.
 */

/* ------------------------------------------------------------------ contract pricing */

export type LogisticsContract = {
  status: "active" | "ended"; sendingDiscountPct: number; fixedSendingNgwee: number | null;
  validFromMs: number; validToMs: number | null; reference: string; notes?: string;
};
export type FeeQuote = { deliveryNgwee: number; sendingNgwee: number; insuranceNgwee: number; totalNgwee: number };

export function contractProblems(c: Partial<LogisticsContract>): string[] {
  const p: string[] = [];
  const pct = Number(c.sendingDiscountPct);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) p.push("The service-fee discount must be between 0 and 100%.");
  if (c.fixedSendingNgwee != null && (!Number.isInteger(c.fixedSendingNgwee) || c.fixedSendingNgwee < 0)) p.push("The fixed service fee must be a whole number of ngwee, 0 or more.");
  if (!Number.isFinite(c.validFromMs)) p.push("Set the date the contract starts.");
  if (c.validToMs != null && (!Number.isFinite(c.validToMs) || c.validToMs <= (c.validFromMs ?? 0))) p.push("The end date must be after the start date.");
  if (!String(c.reference ?? "").trim()) p.push("Add the signed contract's reference.");
  return p;
}

export const contractActive = (c: LogisticsContract | null | undefined, now: number) =>
  !!c && c.status === "active" && now >= c.validFromMs && (c.validToMs == null || now < c.validToMs);

/** The contract's service fee: a fixed fee (never above the standard one) or a % off. Delivery and insurance unchanged. */
export function applyContract<Q extends FeeQuote>(q: Q, c: LogisticsContract | null | undefined, now: number): Q & { contractSavingNgwee: number } {
  if (!contractActive(c, now)) return { ...q, contractSavingNgwee: 0 };
  const sending = c!.fixedSendingNgwee != null ? Math.min(c!.fixedSendingNgwee, q.sendingNgwee) : Math.round(q.sendingNgwee * (1 - c!.sendingDiscountPct / 100));
  const saving = Math.max(0, q.sendingNgwee - sending);
  return { ...q, sendingNgwee: q.sendingNgwee - saving, totalNgwee: q.totalNgwee - saving, contractSavingNgwee: saving };
}

/* ------------------------------------------------------------------ recurring collections */

export type Cadence = { type: "daily" | "weekly"; days?: number[]; time: string };
const LUSAKA_OFFSET = 2 * 3_600_000; // Africa/Lusaka is UTC+2 all year (no daylight saving)

export function cadenceProblems(c: Partial<Cadence>): string[] {
  const p: string[] = [];
  if (c.type !== "daily" && c.type !== "weekly") p.push("Choose daily or weekly.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(c.time ?? ""))) p.push("Set the collection time as HH:MM.");
  if (c.type === "weekly" && (!Array.isArray(c.days) || !c.days.length || c.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) p.push("Choose at least one day of the week.");
  return p;
}

/** The first collection strictly after `afterMs` (Lusaka time). Weekly days: 0 = Sunday … 6 = Saturday. */
export function nextOccurrence(c: Cadence, afterMs: number): number {
  const [h, m] = c.time.split(":").map(Number);
  const local = new Date(afterMs + LUSAKA_OFFSET);
  for (let i = 0; i < 8; i++) {
    const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + i, h, m));
    const at = d.getTime() - LUSAKA_OFFSET;
    if (at <= afterMs) continue;
    if (c.type === "daily" || (c.days ?? []).includes(d.getUTCDay())) return at;
  }
  throw new Error("no occurrence"); // unreachable with a valid cadence
}

/** After this many failed runs in a row a schedule pauses itself and the organisation is told. */
export const RECURRING_MAX_FAILURES = 3;

/* ------------------------------------------------------------------ returns */

export const RETURN_WINDOW_DAYS = 14;
type ParcelLike = { status: string; orgId?: string | null; deliveredAtMs?: number | null; returnParcelId?: string | null; returnOf?: string | null;
  fees?: { totalNgwee?: number; sendingNgwee?: number; deliveryNgwee?: number } | null; declaredValueNgwee?: number; insured?: boolean; createdAtMs?: number | null };

export function returnProblem(p: ParcelLike, orgId: string, now: number): string | null {
  if (p.orgId !== orgId) return "Shipment not found.";
  if (p.returnOf) return "This shipment is already a return.";
  if (p.returnParcelId) return "A return has already been booked for this shipment.";
  if (!["DELIVERED", "COMPLETED", "DELIVERY_FAILED"].includes(p.status)) return "A return can be booked once the shipment is delivered or its delivery has failed.";
  if (p.deliveredAtMs != null && now - p.deliveredAtMs > RETURN_WINDOW_DAYS * 86_400_000) return `Returns can be booked within ${RETURN_WINDOW_DAYS} days of delivery.`;
  return null;
}

/* ------------------------------------------------------------------ claims */

export const CLAIM_TYPES = ["lost", "damaged", "late"] as const;
export type ClaimType = typeof CLAIM_TYPES[number];
export const CLAIM_WINDOW_DAYS = 30;

/**
 * The most a claim can pay:
 *   - lost or damaged and insured: the declared value plus the fees paid;
 *   - lost or damaged, not insured: the fees paid;
 *   - late: SeloNaChipa's service fee (the rider's delivery fee is not clawed back).
 */
export function claimCap(p: ParcelLike, type: ClaimType): number {
  const fees = p.fees?.totalNgwee ?? 0;
  if (type === "late") return p.fees?.sendingNgwee ?? 0;
  return fees + (p.insured || (p.declaredValueNgwee ?? 0) > 0 ? Math.max(0, p.declaredValueNgwee ?? 0) : 0);
}

export function claimProblem(p: ParcelLike, orgId: string, type: unknown, amountNgwee: number, now: number): string | null {
  if (p.orgId !== orgId) return "Shipment not found.";
  if (!CLAIM_TYPES.includes(type as ClaimType)) return "Choose lost, damaged or late.";
  if (["PENDING_PAYMENT", "CANCELLED"].includes(p.status)) return "Claims are for shipments that were paid for and sent.";
  if (type === "damaged" && !["DELIVERED", "COMPLETED"].includes(p.status)) return "A damage claim is made after delivery.";
  if (type === "late" && !["DELIVERED", "COMPLETED"].includes(p.status)) return "A late-delivery claim is made after delivery.";
  if (type === "lost" && ["DELIVERED", "COMPLETED"].includes(p.status)) return "This shipment was delivered with the receiver's code; report damage instead.";
  const since = p.deliveredAtMs ?? p.createdAtMs ?? now;
  if (now - since > CLAIM_WINDOW_DAYS * 86_400_000) return `Claims must be made within ${CLAIM_WINDOW_DAYS} days.`;
  if (!Number.isInteger(amountNgwee) || amountNgwee <= 0) return "Enter the amount you're claiming.";
  const cap = claimCap(p, type as ClaimType);
  if (amountNgwee > cap) return `The most this claim can pay is K${(cap / 100).toFixed(2)}.`;
  return null;
}

export const CLAIM_STATUSES = ["submitted", "under_review", "approved", "rejected", "paid"] as const;
export type ClaimStatus = typeof CLAIM_STATUSES[number];
const CLAIM_FLOW: Record<ClaimStatus, ClaimStatus[]> = { submitted: ["under_review", "rejected"], under_review: ["approved", "rejected"], approved: ["paid"], rejected: [], paid: [] };
export const canMoveClaim = (from: ClaimStatus, to: ClaimStatus) => CLAIM_FLOW[from]?.includes(to) ?? false;
