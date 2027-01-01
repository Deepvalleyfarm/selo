/**
 * Account deletion — the decisions, with no Firebase in them (unit tested in test/accountDeletion.test.ts).
 *
 * What stops a deletion, what is deleted, what is kept and for how long. accountDeletion.ts carries it out.
 */

export const DAY = 86_400_000;

/** Defaults follow the in-app Privacy Policy 5.1; overridable in platformConfig/accountDeletion. */
export const DELETION_DEFAULTS = { retainDays: 365, coolingDays: 14 };
export interface DeletionConfig { retainDays: number; coolingDays: number }

export function deletionConfig(raw: Record<string, unknown> | undefined | null): DeletionConfig {
  const int = (v: unknown, lo: number, hi: number, d: number) => {
    const n = Math.round(Number(v));
    return v == null || v === "" || !Number.isFinite(n) || n < lo || n > hi ? d : n;
  };
  return { retainDays: int(raw?.retainDays, 0, 3650, DELETION_DEFAULTS.retainDays), coolingDays: int(raw?.coolingDays, 1, 60, DELETION_DEFAULTS.coolingDays) };
}

/* ------------------------------------------------------------------ open work */

export interface OpenWork {
  coll: string; uidFields: string[]; status: string; final: string[];
  /** Finished for the customer but still inside the time to report a problem: open until this many days after it happened. */
  settling?: { status: string; days: number };
  /** Only these statuses are open (for collections where most statuses are harmless). */
  only?: string[];
  array?: boolean;
  title: string; detail: string;
}

/**
 * Everything that involves someone else's money, goods or trip. Anything whose status isn't known to be finished
 * counts as open, so a status added later blocks a deletion instead of being missed.
 */
export const OPEN_WORK: OpenWork[] = [
  { coll: "orders", uidFields: ["buyerUid", "sellerUid", "riderUid", "agentUid"], status: "state", final: ["COMPLETED", "REFUNDED", "CANCELLED"],
    settling: { status: "DELIVERED", days: 14 }, title: "Orders in progress", detail: "Wait until they are delivered and completed, or cancel them." },
  { coll: "parcels", uidFields: ["senderUid", "riderUid", "receiver.uid"], status: "status", final: ["COMPLETED", "CANCELLED", "REFUNDED"],
    settling: { status: "DELIVERED", days: 14 }, title: "Parcels in progress", detail: "Wait until they are delivered, or cancel them." },
  { coll: "trips", uidFields: ["passengerUid", "riderUid"], status: "status", final: ["COMPLETED", "CANCELLED", "NO_DRIVER"],
    title: "Trips in progress", detail: "Finish or cancel the trip." },
  { coll: "carpoolSeats", uidFields: ["passengerUid", "driverUid"], status: "status", final: ["COMPLETED", "REJECTED", "EXPIRED", "CANCELLED", "NO_SHOW"],
    title: "Shared trip bookings", detail: "Finish or cancel the booking." },
  { coll: "carpoolJourneys", uidFields: ["driverUid"], status: "status", final: ["COMPLETED", "CANCELLED"],
    title: "Shared trips you offer", detail: "Finish or cancel the journey." },
  { coll: "vehicleOrders", uidFields: ["buyerUid", "dealerUid"], status: "status", final: ["COMPLETED", "REFUNDED", "PARTLY_REFUNDED", "CANCELLED", "EXPIRED"],
    title: "Car purchases in progress", detail: "Complete or cancel the purchase." },
  { coll: "rentals", uidFields: ["customerUid", "operatorUid"], status: "state", final: ["COMPLETED", "CANCELLED"],
    title: "Car hire bookings", detail: "Finish or cancel the booking." },
  { coll: "propertyTxns", uidFields: ["buyerUid", "sellerUid"], status: "status", final: ["SETTLED", "CANCELLED", "REFUNDED", "PARTLY_REFUNDED", "ENDED"],
    title: "Property payments in progress", detail: "Complete or cancel the transaction." },
  { coll: "svcJobs", uidFields: ["customerUid", "providerUid"], status: "state", final: ["SETTLED", "CANCELLED"],
    title: "Service bookings", detail: "Finish or cancel the booking." },
  { coll: "managementAgreements", uidFields: ["ownerUid", "operatorUid"], status: "status", final: [], only: ["ACTIVE", "PENDING"],
    title: "Vehicle management agreements", detail: "End the agreement first." },
  { coll: "disputes", uidFields: ["parties"], array: true, status: "status", final: ["RESOLVED", "CLOSED"],
    title: "Open problem reports", detail: "Our support team has to close them first." },
  { coll: "sosAlerts", uidFields: ["uid", "riderUid"], status: "status", final: [], only: ["OPEN"],
    title: "An open safety alert", detail: "Our safety team has to close it first." },
  { coll: "withdrawal_requests", uidFields: ["user_id"], status: "status", final: ["COMPLETED", "FAILED"],
    title: "A withdrawal in progress", detail: "Wait for the money to reach you." },
  { coll: "withdrawals", uidFields: ["uid"], status: "status", final: ["COMPLETED", "FAILED_RESTORED"],
    title: "A withdrawal in progress", detail: "Wait for the money to reach you." },
  { coll: "payouts", uidFields: ["uid"], status: "status", final: ["DISBURSED"],
    title: "A payout on its way to you", detail: "Wait for the money to reach you." },
  { coll: "agencyCommissions", uidFields: ["agentUid"], status: "status", final: [], only: ["PENDING", "PAYABLE", "DISPUTED"],
    title: "Commission still to be paid", detail: "Wait until it is added to your balance." },
  { coll: "tpCommissions", uidFields: ["referrerUid"], status: "status", final: [], only: ["PENDING", "HELD_REVIEW", "APPROVED", "PAYABLE", "REQUESTED", "PROCESSING", "WITHHELD", "DISPUTED"],
    title: "Referral commission still to be paid", detail: "Request it or contact support first." },
  { coll: "socialFundClaims", uidFields: ["riderUid"], status: "status", final: [], only: ["PENDING"],
    title: "A Social Fund claim being checked", detail: "Wait for the decision." },
  { coll: "promotions", uidFields: ["sellerUid"], status: "status", final: [], only: ["PENDING_PAYMENT"],
    title: "A promotion payment in progress", detail: "Wait for the payment to finish." },
  { coll: "orgs", uidFields: ["ownerUid"], status: "status", final: ["draft", "closed", "exited", "rejected"],
    title: "A business account you own", detail: "Contact support to close it or move it to someone else." },
  { coll: "franchiseApplications", uidFields: ["applicantUid"], status: "status", final: ["WITHDRAWN", "REJECTED", "DECLINED"],
    title: "A Territory Partner application or agreement", detail: "Contact support to withdraw or end it." },
];

export interface Blocker { code: string; title: string; detail: string; count: number }

const millis = (v: any): number => typeof v === "number" ? v : typeof v?.toMillis === "function" ? v.toMillis() : 0;

export function isOpen(w: OpenWork, d: Record<string, any>, nowMs: number): boolean {
  const s = String(d[w.status] ?? "");
  if (w.only) return w.only.includes(s);
  if (w.final.includes(s)) return false;
  if (w.settling?.status === s) {
    const at = millis(d.timeline?.[s]) || millis(d.deliveredAt) || millis(d.updatedAt);
    // No time recorded: an old record from before times were kept only counts as finished if its creation is old too.
    const since = at || millis(d.createdAt);
    return !since || nowMs - since < w.settling.days * DAY;
  }
  return true;
}

/* ---------------------------------------------------------------------- money */

export interface Balance { availableNgwee: number; lockedNgwee: number; minWithdrawalNgwee: number; withdrawalActive: boolean }
export type MoneyState = "clear" | "withdraw_first" | "locked" | "small_balance";

/** Money we hold for the person: never deleted silently. */
export function moneyState(b: Balance): MoneyState {
  if (b.withdrawalActive || b.lockedNgwee > 0) return "locked";
  if (b.availableNgwee <= 0) return "clear";
  return b.availableNgwee >= b.minWithdrawalNgwee ? "withdraw_first" : "small_balance";
}

const zmw = (n: number) => `K ${(n / 100).toFixed(2)}`;
export function moneyBlocker(b: Balance): Blocker | null {
  const s = moneyState(b);
  if (s === "locked") return { code: "money_locked", title: "Money still being processed", detail: "Wait until it is paid out or added to your balance.", count: 1 };
  if (s === "withdraw_first") return { code: "withdraw_first", title: `You have ${zmw(b.availableNgwee)} in your wallet`, detail: "Withdraw it to your mobile money first.", count: 1 };
  return null;
}

/* --------------------------------------------------------- shared Firebase Auth */

const APP_ROLES = ["BUYER", "SELLER", "AGENT", "RIDER"];
/** Claims our own server sets on app accounts. Anything else belongs to Mabala or to back-office staff. */
const OUR_CLAIMS = new Set(["role", "sid", "lite", "pinReset"]);

export interface AuthUserLike { email?: string; phoneNumber?: string; providerData?: unknown[]; customClaims?: Record<string, unknown> | null }

/**
 * The Firebase project's sign-in is shared with Mabala. Our app accounts have a random ID, no email, no phone and no
 * provider; Mabala's always have an email or provider. Only a record that is certainly ours is deleted; on any other
 * record at most our own role is taken off, and nothing else is touched (Mabala also keeps its own value in `role`).
 */
export function authAction(u: AuthUserLike): { action: "delete" } | { action: "claims"; claims: Record<string, unknown> } | { action: "leave" } {
  const claims = u.customClaims ?? {};
  const ours = !u.email && !u.phoneNumber && !(u.providerData?.length) && Object.keys(claims).every((k) => OUR_CLAIMS.has(k))
    && (claims.role == null || APP_ROLES.includes(String(claims.role)));
  if (ours) return { action: "delete" };
  if (!APP_ROLES.includes(String(claims.role))) return { action: "leave" };
  const { role: _role, ...rest } = claims;
  return { action: "claims", claims: rest };
}

/* ----------------------------------------------------------------------- files */

/** Folders of one account (all also start with its ID, so nothing of anyone else can match). */
export const FILES_NOW = ["profiles", "adgen", "listing-uploads", "fashion", "listing-media/dealers", "listing-media/property-sellers", "listing-media/services", "listing-media/hire/operators"];
/** Kept with the closed account until it is purged: identity documents, insurance claims, incident and dispute evidence. */
export const FILES_HELD = ["kyc", "claims", "incidents", "evidence"];

/**
 * The bucket is shared with Mabala and deletes work by prefix, so a wrong ID would delete someone else's files.
 * Only a full, plain ID between two slashes is accepted.
 */
export function filePrefix(folder: string, id: string): string {
  if (!/^[a-z][a-z-]*(\/[a-z][a-z-]*)*$/.test(folder)) throw new Error("bad folder");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error("bad id for a file delete");
  return `${folder}/${id}/`;
}

/* ------------------------------------------------------------------- tombstone */

/** What is left at users/{uid}: enough for old orders to show "Deleted account", nothing about the person. */
export function tombstone(u: Record<string, any>, nowMs: number) {
  // role is null on purpose: triggers that keep shops and rider lists up to date skip it.
  return { accountStatus: "DELETED", role: null, formerRole: u.role ?? u.formerRole ?? null, fullName: "Deleted account", firstName: "Deleted",
    countryCode: u.countryCode ?? null, currency: u.currency ?? null, deletedAtMs: nowMs };
}
