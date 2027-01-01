import { Wordmark } from "../lib/Wordmark";
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { PageGuard } from "../lib/PageGuard";
import { onAuthStateChanged, type User } from "firebase/auth";
import { auth, isDemo } from "../lib/firebase";
import { call, signIn, signOutNow, useAlarm, useTickets, type OrgDetail, type OrgSummary, type Perm } from "./api";
import { Overview } from "./pages/Overview";
import { Orders } from "./pages/Orders";
import { Kitchen } from "./pages/Kitchen";
import { Menu } from "./pages/Menu";
import { Branches } from "./pages/Branches";
import { Staff } from "./pages/Staff";
import { Finance } from "./pages/Finance";
import { Integrations } from "./pages/Integrations";
import { Deliveries } from "./pages/Deliveries";
import { Assistant } from "./pages/Assistant";
import { Reports } from "./pages/Reports";
import { Notifications } from "./pages/Notifications";
import { Growth } from "./pages/Growth";
import "./merchant.css";

/**
 * SeloNaChipa Restaurant Headquarters (Phases 3–4). Opens at /merchant on the platform domain today and at
 * https://<restaurant>.selonachipa.com once the domain is live; the subdomain pre-selects that restaurant, but access
 * always comes from the signed-in person's membership, checked on the server.
 */
const BASE = "selonachipa.com";
const PAGES: { id: string; label: string; perm: Perm | "owner" | null }[] = [
  { id: "overview", label: "Overview", perm: "reports.view" }, { id: "orders", label: "Orders", perm: "orders.view" },
  { id: "kitchen", label: "Kitchen display", perm: "kitchen.update" }, { id: "menu", label: "Menu", perm: null },
  { id: "branches", label: "Branches", perm: null }, { id: "staff", label: "Staff", perm: "staff.manage" },
  { id: "finance", label: "Sales & reconciliation", perm: "finance.view" },
  { id: "deliveries", label: "Deliveries", perm: "orders.view" }, { id: "reports", label: "Reports", perm: "reports.view" },
  { id: "assistant", label: "Assistant", perm: "reports.view" }, { id: "integrations", label: "Integrations", perm: "integrations.manage" },
  { id: "notifications", label: "Notifications", perm: null }, { id: "growth", label: "Growth Network", perm: "owner" },
];
const hostSlug = () => { const h = location.hostname.toLowerCase(); return h.endsWith(`.${BASE}`) && h.split(".").length === 3 ? h.split(".")[0] : null; };
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => (auth ? onAuthStateChanged(auth, setUser) : setUser(null)), []);
  if (isDemo) return <Centered><h1>Restaurant Headquarters</h1><p>This build isn't connected to SeloNaChipa.</p></Centered>;
  if (user === undefined) return <Centered><p>Loading…</p></Centered>;
  if (!user) return <Login />;
  return <Signed />;
}

function Centered({ children }: { children: React.ReactNode }) { return <main className="center"><div className="card narrow">{children}</div></main>; }

function Login() {
  const [msisdn, setMsisdn] = useState(""), [pin, setPin] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setErr(null); try { await signIn(msisdn, pin); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } };
  return <Centered>
    <div className="logo"><Wordmark tone="white" height={22} /></div><h1>Restaurant Headquarters</h1>
    <p className="mute">Sign in with your SeloNaChipa mobile number and PIN. Your phone stays signed in.</p>
    <form onSubmit={submit} className="stack">
      <label>Mobile number<input inputMode="tel" autoComplete="username" value={msisdn} onChange={(e) => setMsisdn(e.target.value)} placeholder="097 123 4567" required /></label>
      <label>PIN<input type="password" inputMode="numeric" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} required /></label>
      {err && <div className="banner err">{err}</div>}
      <button className="btn" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </form>
    <p className="mute small">Forgot your PIN? Reset it in the SeloNaChipa app.</p>
  </Centered>;
}

function Signed() {
  const [orgs, setOrgs] = useState<OrgSummary[] | null>(null), [err, setErr] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  useEffect(() => { call<{ orgs: OrgSummary[] }>("restaurant_mine").then((r) => {
    const live = r.orgs.filter((o) => ["active", "suspended"].includes(o.status));
    setOrgs(live);
    const bySlug = live.find((o) => o.slug && o.slug === hostSlug());
    setOrgId((bySlug ?? live.find((o) => o.orgId === store.get("merchant.org")) ?? (live.length === 1 ? live[0] : null))?.orgId ?? null);
  }).catch((e) => setErr(e.message)); }, []);
  if (err) return <Centered><p className="banner err">{err}</p><button className="btn out" onClick={signOutNow}>Sign out</button></Centered>;
  if (!orgs) return <Centered><p>Loading your restaurants…</p></Centered>;
  if (!orgs.length) return <Centered><h1>No restaurant yet</h1><p className="mute">This number isn't staff of an approved restaurant. Ask your manager for an invitation, or register your restaurant in the SeloNaChipa app.</p>
    <button className="btn out" onClick={signOutNow}>Sign out</button></Centered>;
  if (!orgId) return <Centered><h1>Choose a restaurant</h1><div className="stack">{orgs.map((o) =>
    <button key={o.orgId} className="btn out" onClick={() => { store.set("merchant.org", o.orgId); setOrgId(o.orgId); }}>{o.name} · {o.role.replace("_", " ")}</button>)}</div></Centered>;
  return <Hq orgId={orgId} many={orgs.length > 1} onSwitch={() => setOrgId(null)} />;
}

function Hq({ orgId, many, onSwitch }: { orgId: string; many: boolean; onSwitch: () => void }) {
  const [detail, setDetail] = useState<OrgDetail | null>(null), [err, setErr] = useState<string | null>(null);
  const load = () => call<OrgDetail>("restaurant_get", { orgId }).then(setDetail).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [orgId]);
  const perms = new Set(detail?.me.permissions ?? []);
  const headOffice = ["owner", "corporate_admin", "finance_admin", "operations_admin", "it_admin"].includes(detail?.me.role ?? "");
  const [branchId, setBranchId] = useState<string | null>(null);
  useEffect(() => { if (detail && !headOffice && !branchId) setBranchId(detail.me.branchIds[0] ?? null); }, [detail]);
  const pages = PAGES.filter((p) => p.perm === "owner" ? detail?.me?.role === "owner" : !p.perm || perms.has(p.perm as Perm));
  const [page, setPage] = useState(() => location.hash.replace("#", "") || "");
  useEffect(() => { const h = () => setPage(location.hash.replace("#", "")); window.addEventListener("hashchange", h); return () => window.removeEventListener("hashchange", h); }, []);
  const current = pages.find((p) => p.id === page) ?? pages[0];
  const { tickets, state, error } = useTickets(detail ? orgId : null, branchId);
  const waiting = useMemo(() => tickets.filter((t) => t.status === "awaiting_acceptance"), [tickets]);
  const [sound, setSound] = useState(store.get("merchant.sound") !== "off");
  // Unread notifications (polled; the order alarm above is live and doesn't depend on this).
  const [unread, setUnread] = useState(0);
  const pollUnread = () => detail && call<{ unread: number }>("merchant_notifications", { orgId }).then((r) => setUnread(r.unread)).catch(() => undefined);
  useEffect(() => { pollUnread(); const t = setInterval(pollUnread, 60_000); return () => clearInterval(t); }, [orgId, !!detail]);
  const alarm = useAlarm(perms.has("orders.process") ? waiting : [], sound);
  if (err) return <Centered><p className="banner err">{err}</p><button className="btn out" onClick={signOutNow}>Sign out</button></Centered>;
  if (!detail) return <Centered><p>Loading headquarters…</p></Centered>;
  const ctx = { orgId, detail, branchId, tickets, perms, headOffice, reload: load };
  return <div className="shell" onClick={alarm.unlock}>
    <aside className="side">
      <div className="brand"><span className="dot" style={{ background: detail.org.colours?.primary ?? "var(--red)" }} /><div><b>{detail.org.name}</b><small>{detail.me.role.replace("_", " ")}</small></div></div>
      <nav>{pages.map((p) => <a key={p.id} href={`#${p.id}`} className={current?.id === p.id ? "on" : ""}>{p.label}{p.id === "orders" && waiting.length ? <em>{waiting.length}</em> : null}{p.id === "notifications" && unread ? <em>{unread}</em> : null}</a>)}</nav>
      <div className="side-foot">
        {many && <button className="link" onClick={onSwitch}>Switch restaurant</button>}
        <button className="link" onClick={signOutNow}>Sign out</button>
      </div>
    </aside>
    <section className="main"><PageGuard resetKey={typeof location !== "undefined" ? location.hash : ""}>
      <header className="top">
        <select value={branchId ?? ""} onChange={(e) => setBranchId(e.target.value || null)} aria-label="Branch">
          {headOffice && <option value="">All branches</option>}
          {detail.branches.map((b) => <option key={b.branchId} value={b.branchId}>{b.name}</option>)}
        </select>
        <span className={`conn ${state}`} title={error ?? ""}>{state === "live" ? "● Live" : state === "offline" ? "● Offline — reconnecting" : state === "error" ? "● Connection problem" : "● Connecting…"}</span>
        <span className="grow" />
        {"Notification" in window && Notification.permission === "default" && <button className="btn out sm" onClick={() => Notification.requestPermission()}>Enable notifications</button>}
        <button className="btn out sm" onClick={() => { const v = !sound; setSound(v); store.set("merchant.sound", v ? "on" : "off"); }}>{sound ? "Sound on" : "Sound off"}</button>
      </header>
      {detail.org.status === "suspended" && <div className="banner err">This restaurant is suspended. Contact SeloNaChipa support.</div>}
      {alarm.ringing && waiting.length > 0 && <div className="banner alarm" onClick={() => { alarm.silence(); location.hash = "orders"; }}>
        {waiting.length} new order{waiting.length > 1 ? "s" : ""} waiting for acceptance — tap to open</div>}
      {current?.id === "overview" && <Overview {...ctx} />}
      {current?.id === "orders" && <Orders {...ctx} />}
      {current?.id === "kitchen" && <Kitchen {...ctx} />}
      {current?.id === "menu" && <Menu {...ctx} />}
      {current?.id === "branches" && <Branches {...ctx} />}
      {current?.id === "staff" && <Staff {...ctx} />}
      {current?.id === "finance" && <Finance {...ctx} />}
      {current?.id === "deliveries" && <Deliveries {...ctx} />}
      {current?.id === "reports" && <Reports {...ctx} />}
      {current?.id === "assistant" && <Assistant {...ctx} />}
      {current?.id === "integrations" && <Integrations {...ctx} />}
      {current?.id === "notifications" && <Notifications {...ctx} onRead={pollUnread} />}
      {current?.id === "growth" && <Growth />}
    </PageGuard></section>
  </div>;
}

export type Ctx = { orgId: string; detail: OrgDetail; branchId: string | null; tickets: import("./api").Ticket[]; perms: Set<Perm>; headOffice: boolean; reload: () => void };

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
