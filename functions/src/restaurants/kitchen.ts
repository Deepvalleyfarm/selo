/**
 * Restaurant Phases 3 and 4 — pure rules, no I/O, unit-tested:
 *   menu modifiers and their prices, item availability (state, branch, time windows, daily limits), branch choice,
 *   the kitchen workflow (acceptance → preparing → stations → packing → ready → collected/handed over),
 *   the money-free kitchen ticket, and dashboard figures computed from order records.
 */
import { moneyText } from "../money";

/* ---------------------------------------------------------------- menu */

export interface ModOption { id: string; name: string; priceNgwee: number; available?: boolean }
export interface ModGroup { id: string; name: string; required: boolean; min: number; max: number; options: ModOption[] }
export type Availability = "available" | "unavailable" | "sold_out";
export interface Window { days: string[]; from: string; to: string }
/** Restaurant fields on an existing listing (`listing.restaurant`). */
export interface MenuFields {
  orgId: string; station?: string | null; modifierGroups?: ModGroup[]; availability?: Availability;
  branchAvailability?: Record<string, Availability>; windows?: Window[]; dailyLimit?: number | null;
  branchPriceNgwee?: Record<string, number>;
}
/** What the buyer picked: group id → option ids. */
export type Picks = Record<string, string[]>;

const slug = (s: unknown, max = 40) => String(s ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, max);
const money = (v: unknown) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? n : 0; };
const hhmm = (v: unknown) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** Cleans menu fields sent from the portal; throws a readable message when a group can't work. */
export function cleanMenuFields(raw: Record<string, any>, orgId: string, stations: string[]): MenuFields {
  const groups: ModGroup[] = (Array.isArray(raw.modifierGroups) ? raw.modifierGroups : []).slice(0, 12).map((g: any, gi: number) => {
    const options = (Array.isArray(g?.options) ? g.options : []).slice(0, 30).map((o: any, oi: number) => ({
      id: slug(o?.id) || `o${oi + 1}`, name: String(o?.name ?? "").trim().slice(0, 60), priceNgwee: money(o?.priceNgwee), available: o?.available !== false,
    })).filter((o: ModOption) => o.name);
    const name = String(g?.name ?? "").trim().slice(0, 60);
    if (!name || !options.length) throw new Error(`Option group ${gi + 1} needs a name and at least one option.`);
    const required = g?.required === true;
    const min = Math.max(required ? 1 : 0, Math.min(options.length, Math.round(Number(g?.min ?? (required ? 1 : 0))) || 0));
    const max = Math.max(min, Math.min(options.length, Math.round(Number(g?.max ?? 1)) || 1));
    return { id: slug(g?.id) || `g${gi + 1}`, name, required, min, max, options };
  });
  if (new Set(groups.map((g) => g.id)).size !== groups.length) throw new Error("Two option groups have the same id.");
  const st = raw.station == null || raw.station === "" ? null : String(raw.station);
  if (st && !stations.includes(st)) throw new Error(`Unknown station ${st}.`);
  const av = (v: unknown): Availability => (v === "unavailable" || v === "sold_out" ? v : "available");
  const branchAvailability: Record<string, Availability> = {};
  for (const [k, v] of Object.entries(raw.branchAvailability ?? {})) branchAvailability[slug(k, 40)] = av(v);
  const windows: Window[] = (Array.isArray(raw.windows) ? raw.windows : []).slice(0, 7).map((w: any) => ({
    days: (Array.isArray(w?.days) ? w.days : []).filter((d: string) => (DAYS as readonly string[]).includes(d)), from: hhmm(w?.from) ?? "", to: hhmm(w?.to) ?? "",
  })).filter((w: Window) => w.days.length && w.from && w.to);
  const limit = raw.dailyLimit == null || raw.dailyLimit === "" ? null : Math.max(0, Math.min(100_000, Math.round(Number(raw.dailyLimit)) || 0));
  const branchPriceNgwee: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw.branchPriceNgwee ?? {})) if (money(v) > 0) branchPriceNgwee[slug(k, 40)] = money(v);
  return { orgId, station: st, modifierGroups: groups, availability: av(raw.availability), branchAvailability, windows, dailyLimit: limit, branchPriceNgwee };
}

/** Validates the buyer's picks and prices them; the server never trusts a price from the app. */
export function priceModifiers(groups: ModGroup[] = [], picks: Picks = {}, currency = "ZMW"): { ok: true; extraNgwee: number; labels: string[]; picks: Picks } | { ok: false; error: string } {
  let extra = 0; const labels: string[] = []; const clean: Picks = {};
  for (const id of Object.keys(picks ?? {})) if (!groups.some((g) => g.id === id)) return { ok: false, error: "That option is no longer on the menu." };
  for (const g of groups) {
    const chosen = [...new Set((picks?.[g.id] ?? []).map(String))];
    if (chosen.length < g.min) return { ok: false, error: `Choose ${g.min === 1 ? "an option" : `at least ${g.min} options`} for ${g.name}.` };
    if (chosen.length > g.max) return { ok: false, error: `Choose at most ${g.max} for ${g.name}.` };
    for (const oid of chosen) {
      const o = g.options.find((x) => x.id === oid);
      if (!o) return { ok: false, error: `That ${g.name} option is no longer on the menu.` };
      if (o.available === false) return { ok: false, error: `${o.name} is not available right now.` };
      extra += o.priceNgwee; labels.push(o.priceNgwee ? `${o.name} (+${moneyText(o.priceNgwee, currency)})` : o.name);
    }
    if (chosen.length) clean[g.id] = chosen;
  }
  return { ok: true, extraNgwee: extra, labels, picks: clean };
}

/** Lusaka wall-clock parts for a moment (UTC+2, no daylight saving). */
export function lusaka(at: number) {
  const d = new Date(at + 2 * 3_600_000);
  return { day: DAYS[d.getUTCDay()], hhmm: `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`, date: d.toISOString().slice(0, 10) };
}
const inRange = (t: string, from: string, to: string) => (from <= to ? t >= from && t < to : t >= from || t < to); // overnight windows

/** Why this item can't be ordered now at this branch (null = it can). `soldToday` counts today's paid quantity. */
export function unavailableReason(m: MenuFields | undefined, branchId: string | null, at: number, soldToday = 0, qty = 1): string | null {
  if (!m) return null;
  const state = (branchId && m.branchAvailability?.[branchId]) || m.availability || "available";
  if (state === "sold_out") return "sold out";
  if (state === "unavailable") return "not available right now";
  if (m.windows?.length) {
    const { day, hhmm: t } = lusaka(at);
    if (!m.windows.some((w) => w.days.includes(day) && inRange(t, w.from, w.to))) return "not served at this time";
  }
  if (m.dailyLimit != null && soldToday + qty > m.dailyLimit) return m.dailyLimit - soldToday > 0 ? `only ${m.dailyLimit - soldToday} left today` : "sold out for today";
  return null;
}

/* ---------------------------------------------------------------- branches */

export interface Branch { id: string; status: string; serviceModes: string[]; hours: Record<string, { open: string; close: string } | null>; lat: number | null; lng: number | null; name: string }

export function branchOpen(b: Branch, at: number): boolean {
  if (b.status !== "active") return false;
  const { day, hhmm: t } = lusaka(at);
  const h = b.hours?.[day];
  return !!h && inRange(t, h.open, h.close);
}

const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6371, dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
};

/**
 * Picks the branch for an order: open, offers the mode, can make every item; the buyer's own choice when it
 * qualifies, otherwise the nearest (then the least busy). Null = no branch can take it now, with the reason.
 */
export function chooseBranch(branches: Branch[], o: { at: number; mode: "delivery" | "collection"; point?: { lat: number; lng: number } | null;
  requested?: string | null; canMake: (branchId: string) => boolean; backlog?: Record<string, number> }): { branch: Branch } | { branch: null; reason: string } {
  const open = branches.filter((b) => branchOpen(b, o.at));
  if (!open.length) return { branch: null, reason: "The restaurant is closed right now." };
  const modeOk = open.filter((b) => (b.serviceModes ?? []).includes(o.mode));
  if (!modeOk.length) return { branch: null, reason: o.mode === "collection" ? "Collection isn't available right now." : "Delivery isn't available right now." };
  const able = modeOk.filter((b) => o.canMake(b.id));
  if (!able.length) return { branch: null, reason: "Something in your order isn't available right now." };
  const asked = o.requested ? able.find((b) => b.id === o.requested) : undefined;
  if (asked) return { branch: asked };
  const dist = (b: Branch) => (o.point && b.lat != null && b.lng != null ? km(o.point, { lat: b.lat, lng: b.lng }) : 9_999);
  const sorted = [...able].sort((a, b) => dist(a) - dist(b) || (o.backlog?.[a.id] ?? 0) - (o.backlog?.[b.id] ?? 0) || a.id.localeCompare(b.id));
  return { branch: sorted[0] };
}

/* ---------------------------------------------------------------- kitchen workflow */

export type KitchenStatus = "awaiting_payment" | "awaiting_acceptance" | "accepted" | "preparing" | "ready" | "collected" | "handed_over" | "rejected" | "cancelled";
export const KITCHEN_FLOW: Record<KitchenStatus, KitchenStatus[]> = {
  awaiting_payment: ["awaiting_acceptance", "cancelled"],
  awaiting_acceptance: ["accepted", "rejected", "cancelled"],
  accepted: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["collected", "handed_over", "cancelled"],
  collected: [], handed_over: [], rejected: [], cancelled: [],
};
export const kitchenCan = (from: KitchenStatus, to: KitchenStatus) => (KITCHEN_FLOW[from] ?? []).includes(to);

export interface TicketItem { idx: number; title: string; qty: number; mods: string[]; station: string; done: boolean }

/** Ready only when every item is done at its station AND the packing check is ticked. */
export function readyProblem(items: TicketItem[], packed: boolean): string | null {
  const left = items.filter((i) => !i.done);
  if (left.length) return `Still waiting on ${[...new Set(left.map((i) => i.station))].join(", ")}.`;
  if (!packed) return "Tick the packing check before marking it ready.";
  return null;
}

/** Stations that still have work on this ticket. */
export const openStations = (items: TicketItem[]) => [...new Set(items.filter((i) => !i.done).map((i) => i.station))];

/** 4-digit pickup code for collection orders (only its hash is stored). */
export const RE_PICKUP = /^\d{4}$/;

/** Minutes late against a deadline (negative = time left). */
export const minutesLate = (deadlineMs: number | null | undefined, now: number) => deadlineMs ? Math.round((now - deadlineMs) / 60_000) : 0;

/* ---------------------------------------------------------------- dashboard */

export interface DashOrder { state: string; kitchenStatus?: string; goodsNgwee: number; totalNgwee: number; paymentStatus?: string; branchId?: string | null;
  createdMs: number; acceptedMs?: number | null; paidMs?: number | null; readyMs?: number | null; preparingMs?: number | null }

const PAID_STATES = new Set(["ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE", "DELIVERED", "COMPLETED", "PAYOUT_PENDING_RETRY"]);
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/** Figures for the operations dashboard, computed from the order records themselves (no separate totals). */
export function dashboard(orders: DashOrder[]) {
  const by = (s: string) => orders.filter((o) => o.kitchenStatus === s).length;
  const paid = orders.filter((o) => PAID_STATES.has(o.state));
  const done = orders.filter((o) => ["DELIVERED", "COMPLETED"].includes(o.state) || o.kitchenStatus === "collected");
  const cancelled = orders.filter((o) => ["rejected", "cancelled"].includes(o.kitchenStatus ?? "") || ["REFUNDED", "CANCELLED"].includes(o.state));
  const decided = orders.filter((o) => o.kitchenStatus && !["awaiting_payment", "awaiting_acceptance"].includes(o.kitchenStatus));
  return {
    received: orders.filter((o) => o.kitchenStatus !== "awaiting_payment").length,
    awaitingAcceptance: by("awaiting_acceptance"), accepted: by("accepted"), preparing: by("preparing"), ready: by("ready"),
    outForDelivery: orders.filter((o) => ["handed_over"].includes(o.kitchenStatus ?? "") && !["DELIVERED", "COMPLETED"].includes(o.state)).length,
    completed: done.length, cancelled: cancelled.length,
    grossPaidNgwee: paid.reduce((a, o) => a + (o.goodsNgwee ?? 0), 0),
    completedFoodNgwee: done.reduce((a, o) => a + (o.goodsNgwee ?? 0), 0),
    avgAcceptSec: avg(orders.filter((o) => o.acceptedMs && o.paidMs).map((o) => (o.acceptedMs! - o.paidMs!) / 1000)),
    avgPrepMin: avg(orders.filter((o) => o.readyMs && o.acceptedMs).map((o) => (o.readyMs! - o.acceptedMs!) / 60_000)),
    cancellationRatePct: decided.length ? Math.round((cancelled.length / decided.length) * 1000) / 10 : 0,
  };
}
