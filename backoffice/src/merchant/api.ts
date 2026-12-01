import { useEffect, useRef, useState } from "react";
import { signInWithCustomToken, signOut } from "firebase/auth";
import { collection, limit, onSnapshot, orderBy, query, where, type QueryConstraint } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { auth, db, fns, isDemo } from "../lib/firebase";

/** Every portal action is a server call that checks the signed-in person's membership of the restaurant. */
export async function call<T = any>(name: string, data: Record<string, unknown> = {}): Promise<T> {
  if (isDemo || !fns) throw new Error("The portal isn't connected to SeloNaChipa in this build.");
  try { return (await httpsCallable(fns, name)(data)).data as T; }
  catch (e: any) { throw new Error(e?.message?.replace(/^[A-Z_-]+: /, "") || "Something went wrong. Check your connection and try again."); }
}

export async function signIn(msisdn: string, pin: string) {
  const { token } = await call<{ token: string }>("auth_loginWithPin", { msisdn, pin, surface: "merchant_web" });
  await signInWithCustomToken(auth!, token);
}
export const signOutNow = () => auth && signOut(auth);

export type Perm = "orders.view" | "orders.process" | "orders.refund" | "kitchen.update" | "menu.edit" | "menu.price" | "menu.availability" | "branches.manage"
  | "staff.manage" | "finance.view" | "finance.reconcile" | "settlement.details" | "delivery.manage" | "integrations.manage" | "reports.view" | "org.settings";

export interface OrgSummary { orgId: string; name: string; status: string; role: string; slug: string | null; hqUrl: string | null; permissions: Perm[]; branchIds: string[] }
export interface BranchRow { branchId: string; name: string; address: string; city: string; status: string; serviceModes: string[]; hours: Record<string, { open: string; close: string } | null>;
  stations?: string[]; prepMinutes?: number; brandId: string; contactPhone?: string | null }
export interface OrgDetail { org: { orgId: string; name: string; status: string; ownership: string; slug: string | null; colours?: { primary: string } };
  brands: { brandId: string; name: string }[]; branches: BranchRow[]; me: { role: string; branchIds: string[]; permissions: Perm[] } }

export interface Ticket {
  id: string; orgId: string; branchId: string; branchName: string; orderId: string; ref: string; mode: "delivery" | "collection";
  status: "awaiting_payment" | "awaiting_acceptance" | "accepted" | "preparing" | "ready" | "collected" | "handed_over" | "rejected" | "cancelled";
  items: { idx: number; title: string; qty: number; mods: string[]; station: string; done: boolean }[]; packed: boolean; instructions: string | null; customer: string;
  placedAt: number | null; paidAt: number | null; acceptBy: number | null; acceptedAt: number | null; readyBy: number | null; readyAt: number | null;
  rider: { name: string; state: string } | null; deliveryState: string; rejectReason: string | null; cancelReason: string | null; escalated: boolean;
}

/**
 * Live kitchen tickets for the selected branch (or the whole organisation for head office), with connection state.
 * Tickets carry no money. Nothing is shown as saved until the server has written it.
 */
export function useTickets(orgId: string | null, branchId: string | null, hours = 36) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [state, setState] = useState<"connecting" | "live" | "offline" | "error">("connecting");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!orgId || !db) return;
    setState("connecting");
    const since = Date.now() - hours * 3_600_000;
    const c: QueryConstraint[] = [where("orgId", "==", orgId), ...(branchId ? [where("branchId", "==", branchId)] : []), where("placedAt", ">=", since), orderBy("placedAt", "desc"), limit(300)];
    return onSnapshot(query(collection(db, "kitchenTickets"), ...c), { includeMetadataChanges: true }, (s) => {
      setTickets(s.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
      setState(s.metadata.fromCache && !navigator.onLine ? "offline" : s.metadata.fromCache ? "connecting" : "live"); setError(null);
    }, (e) => { setState("error"); setError(e.message); });
  }, [orgId, branchId, hours]);
  useEffect(() => {
    const off = () => setState("offline"), on = () => setState((s) => (s === "offline" ? "connecting" : s));
    window.addEventListener("offline", off); window.addEventListener("online", on);
    return () => { window.removeEventListener("offline", off); window.removeEventListener("online", on); };
  }, []);
  return { tickets, state, error };
}

/** A clock that ticks every second, for timers. */
export function useNow(ms = 1000) {
  const [now, set] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => set(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

/**
 * New-order alarm: a repeating two-tone chime until someone acknowledges, plus a browser notification and a
 * blinking tab title. Browsers only allow sound after a first click, so the portal asks for that click once.
 */
export function useAlarm(waiting: Ticket[], enabled: boolean) {
  const ctx = useRef<AudioContext | null>(null);
  const seen = useRef<Set<string>>(new Set());
  const [ringing, setRinging] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    const fresh = waiting.filter((t) => !seen.current.has(t.id));
    waiting.forEach((t) => seen.current.add(t.id));
    if (first.current) { first.current = false; if (waiting.length) setRinging(true); return; }
    if (!fresh.length) { if (!waiting.length) setRinging(false); return; }
    setRinging(true);
    if ("Notification" in window && Notification.permission === "granted")
      fresh.forEach((t) => new Notification(`New order ${t.ref}`, { body: t.items.map((i) => `${i.qty} × ${i.title}`).join(", "), tag: t.id }));
  }, [waiting]);
  useEffect(() => {
    if (!ringing || !enabled || !waiting.length) { document.title = "Restaurant Headquarters · SeloNaChipa"; return; }
    const beep = () => {
      try {
        ctx.current ??= new AudioContext();
        const a = ctx.current, t = a.currentTime;
        [880, 660].forEach((f, i) => { const o = a.createOscillator(), g = a.createGain(); o.frequency.value = f; o.connect(g); g.connect(a.destination);
          g.gain.setValueAtTime(0.0001, t + i * 0.25); g.gain.exponentialRampToValueAtTime(0.4, t + i * 0.25 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.25 + 0.22);
          o.start(t + i * 0.25); o.stop(t + i * 0.25 + 0.24); });
      } catch { /* sound blocked until the first click */ }
    };
    beep();
    let flip = false;
    const t = setInterval(() => { beep(); flip = !flip; document.title = flip ? `(${waiting.length}) New order!` : "Restaurant Headquarters · SeloNaChipa"; }, 3000);
    return () => clearInterval(t);
  }, [ringing, enabled, waiting.length]);
  return { ringing, silence: () => setRinging(false), unlock: () => { try { (ctx.current ??= new AudioContext()).resume(); } catch { /* ignore */ } } };
}

export const K = (ngwee?: number | null) => `K ${((ngwee ?? 0) / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const ago = (ms: number | null, now: number) => {
  if (!ms) return "—";
  const m = Math.floor((now - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
export const mmss = (ms: number) => { const s = Math.max(0, Math.round(Math.abs(ms) / 1000)); return `${ms < 0 ? "-" : ""}${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
export const STATUS_LABEL: Record<Ticket["status"], string> = {
  awaiting_payment: "Awaiting payment", awaiting_acceptance: "New", accepted: "Accepted", preparing: "Preparing", ready: "Ready",
  collected: "Collected", handed_over: "With rider", rejected: "Rejected", cancelled: "Cancelled",
};
