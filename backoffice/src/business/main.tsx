import { Wordmark } from "../lib/Wordmark";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PageGuard } from "../lib/PageGuard";
import { onAuthStateChanged, type User } from "firebase/auth";
import { auth, isDemo } from "../lib/firebase";
import { call, setOwnPin, signIn, signOutNow, type Org } from "./api";
import { Msg, RoutePicker, TownPicker, useMsg } from "./components";
import { Book } from "./pages/Book";
import { Shipments } from "./pages/Shipments";
import { Claims, Recurring } from "./pages/Phase7";
import { Bulk } from "./pages/Bulk";
import { Approvals, Billing, Reports, Sites, Team } from "./pages/Admin";
import { Customers, Fleet, Pricing, Settings } from "./pages/Courier";
import { CustomerPortal } from "./pages/Customer";
import { Api } from "./pages/Api";
import { HubConsole } from "./pages/Hub";
import { PartnerHome, PartnerWorkspace } from "./pages/Partner";
import "../merchant/merchant.css";
import "./business.css";

/**
 * SeloNaChipa Business Logistics portal: corporate accounts, courier companies and courier customers, on the same
 * accounts, parcels, riders and payments as the app. Sign in with your SeloNaChipa number and PIN.
 */
function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => (auth ? onAuthStateChanged(auth, setUser) : setUser(null)), []);
  if (isDemo) return <Centered><h1>Business Logistics</h1><p>This build isn't connected to SeloNaChipa.</p></Centered>;
  if (user === undefined) return <Centered><p>Loading…</p></Centered>;
  return user ? <Home /> : <Login />;
}
function Centered({ children }: { children: React.ReactNode }) { return <main className="center"><div className="card narrow">{children}</div></main>; }

function Login() {
  const [msisdn, setMsisdn] = useState(""), [pin, setPin] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const [temp, setTemp] = useState<string | null>(null), [p1, setP1] = useState(""), [p2, setP2] = useState("");
  const digits = (v: string) => v.replace(/\D/g, "").slice(0, 5);
  if (temp) return <Centered><div className="logo"><Wordmark tone="white" height={22} /></div><h1>Choose your own PIN</h1>
    <p className="mute">You signed in with a temporary PIN. For your security, choose your own 5-digit PIN now. You'll use it to sign in to your partner dashboard and the SeloNaChipa app.</p>
    <form className="stack" onSubmit={async (e) => { e.preventDefault(); setErr(null);
      if (p1.length !== 5) return setErr("Your PIN must be 5 digits."); if (p1 !== p2) return setErr("The two PINs don't match.");
      setBusy(true); try { await setOwnPin(msisdn, temp, pin, p1); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } }}>
      <label>New PIN<input type="password" inputMode="numeric" autoComplete="new-password" value={p1} onChange={(e) => setP1(digits(e.target.value))} required /></label>
      <label>Confirm new PIN<input type="password" inputMode="numeric" autoComplete="new-password" value={p2} onChange={(e) => setP2(digits(e.target.value))} required /></label>
      {err && <div className="banner err">{err}</div>}
      <button className="btn" disabled={busy}>{busy ? "Saving…" : "Save my PIN and continue"}</button></form>
    <p className="small mute">Don't use an easy PIN like 12345 or your birth year, and never share it with anyone.</p></Centered>;
  return <Centered><div className="logo"><Wordmark tone="white" height={22} /></div><h1>Business</h1>
    <p className="mute">Territory Partners and their staff, corporate shipping, courier companies and their customers. Sign in with your SeloNaChipa mobile number and PIN.</p>
    <form className="stack" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(null); try { const r = await signIn(msisdn, pin); if (r?.mustChangePin) setTemp(r.token); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } }}>
      <label>Mobile number<input inputMode="tel" autoComplete="username" value={msisdn} onChange={(e) => setMsisdn(e.target.value)} required /></label>
      <label>PIN<input type="password" inputMode="numeric" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} required /></label>
      {err && <div className="banner err">{err}</div>}
      <button className="btn" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button></form>
    <p className="small mute">New Territory Partners: use the phone number and temporary PIN from your welcome email. No SeloNaChipa account yet? Register in the SeloNaChipa app, then come back.</p></Centered>;
}

/** On https://<name>.selonachipa.com the address names the organisation to open (the base domain has 2 labels). */
const hostSlug = () => { const h = location.hostname.toLowerCase(), parts = h.split("."); return parts.length === 3 && !["www", "merchant"].includes(parts[0]) && !h.endsWith(".web.app") && !h.endsWith(".firebaseapp.com") ? parts[0] : null; };

function Home() {
  const [d, setD] = useState<any>(null), [open, setOpen] = useState<{ kind: "org"; org: Org } | { kind: "customer"; orgId: string } | { kind: "hub" } | { kind: "partner"; orgId: string } | null>(null), [applying, setApplying] = useState(false);
  const [hubs, setHubs] = useState<any>(null);
  useEffect(() => { call("hub_mine").then(setHubs).catch(() => setHubs(null)); }, []);
  const { m, run } = useMsg();
  const load = () => call("logistics_mine").then((r: any) => { setD(r); const last = localStorage.getItem("biz.org");
    const here = hostSlug();
    const o = (here ? r.orgs.find((x: any) => x.slug === here && x.status === "active") : null) ?? r.orgs.find((x: Org) => x.orgId === last && x.status === "active");
    if (o && !open) setOpen({ kind: "org", org: o }); }).catch((e) => alert(e.message));
  useEffect(() => { load(); }, []);
  if (open?.kind === "org") return <Workspace org={open.org} onSwitch={() => { localStorage.removeItem("biz.org"); setOpen(null); load(); }} />;
  if (open?.kind === "customer") return <CustomerPortal orgId={open.orgId} onBack={() => setOpen(null)} />;
  if (open?.kind === "hub") return <HubConsole onBack={() => setOpen(null)} />;
  if (open?.kind === "partner") return <PartnerWorkspace orgId={open.orgId} onBack={() => setOpen(null)} />;
  if (!d) return <Centered><p>Loading…</p></Centered>;
  return <main className="center"><div className="card" style={{ maxWidth: 760, width: "100%" }}>
    <div className="row between"><h1>Business Logistics</h1><button className="link" onClick={signOutNow}>Sign out</button></div>
    <p className="mute">Signed in as {d.me.name} · {d.me.msisdn}</p><Msg m={m} />
    {d.invites.map((i: any) => <div className="banner ok" key={i.inviteId}>{i.orgName} invites you as {i.role.replace(/_/g, " ")}.{" "}
      <button className="btn sm" onClick={() => run(async () => { await call("logistics_acceptInvite", { inviteId: i.inviteId }); load(); }, "Joined.")}>Accept</button></div>)}
    {d.orgs.length > 0 && <><h3>Your accounts</h3>{d.orgs.map((o: Org) => <div className="card row between" key={o.orgId}>
      <div><b>{o.name}</b><div className="small mute">{o.kind === "courier" ? "Courier company" : "Corporate account"} · {o.role.replace(/_/g, " ")} · {o.status.replace("_", " ")}{o.reviewNote ? ` · ${o.reviewNote}` : ""}</div></div>
      <button className="btn sm" onClick={() => { localStorage.setItem("biz.org", o.orgId); setOpen({ kind: "org", org: o }); }}>Open</button></div>)}</>}
    {d.customerOf.length > 0 && <><h3>Courier companies you send with</h3>{d.customerOf.map((c: any) => <div className="card row between" key={c.orgId}><b>{c.name}</b>
      <button className="btn sm" onClick={() => setOpen({ kind: "customer", orgId: c.orgId })}>Open</button></div>)}</>}
    {hubs && (hubs.hubs.length > 0 || hubs.operators.length > 0) && <div className="card row between"><div><b>Hub console</b>
      <div className="small mute">{hubs.hubs.map((h: any) => h.name).join(", ") || hubs.operators.map((o: any) => o.name).join(", ")} · scan parcels, manifests, hand-overs</div></div>
      <button className="btn sm" onClick={() => setOpen({ kind: "hub" })}>Open</button></div>}
    {!applying ? <button className="btn out" onClick={() => setApplying(true)}>Open a corporate or courier account</button> : <Apply onDone={() => { setApplying(false); load(); }} />}
    <PartnerHome onOpen={(orgId) => setOpen({ kind: "partner", orgId })} />
  </div></main>;
}

function Apply({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState<any>({ kind: "corporate", name: "", tradingName: "", registrationNumber: "", tpin: "", orgType: "bank", address: "", towns: [] as string[], contactName: "", email: "", phone: "", preferredPayment: "prepaid",
    services: [] as string[], fleetRiders: "", fleetVehicles: "", localCoverage: [] as string[], interTownCoverage: [] as string[] });
  const { m, run } = useMsg();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const SERVICES: [string, string][] = [["same_day", "Same-day delivery"], ["express", "Express"], ["scheduled", "Scheduled collections"], ["documents", "Documents"], ["heavy", "Heavy parcels"], ["inter_town", "Inter-town"]];
  return <div className="card stack"><h3>Apply</h3><Msg m={m} />
    <label>Account type<select value={f.kind} onChange={set("kind")}><option value="corporate">Corporate logistics (send parcels for your organisation)</option><option value="courier">Courier company (deliver for your own customers)</option></select></label>
    <div className="grid3"><label>Registered name<input value={f.name} onChange={set("name")} /></label><label>Trading name<input value={f.tradingName} onChange={set("tradingName")} /></label>
      <label>Registration number<input value={f.registrationNumber} onChange={set("registrationNumber")} /></label><label>TPIN<input value={f.tpin} onChange={set("tpin")} /></label>
      {f.kind === "corporate" && <label>Type<select value={f.orgType} onChange={set("orgType")}>{["bank", "insurance", "retail", "pharmacy", "healthcare", "legal", "accounting", "government", "education", "ecommerce", "wholesale", "sme", "ngo", "other"].map((t) => <option key={t}>{t}</option>)}</select></label>}
      <label>Business address<input value={f.address} onChange={set("address")} /></label>
      <label>Contact person<input value={f.contactName} onChange={set("contactName")} /></label><label>Business email<input value={f.email} onChange={set("email")} /></label><label>Business phone<input value={f.phone} onChange={set("phone")} /></label>
      <label>Payment<select value={f.preferredPayment} onChange={set("preferredPayment")}><option value="prepaid">Prepaid (mobile money)</option><option value="postpaid">Postpaid (invoice)</option><option value="hybrid">Both</option></select></label></div>
    <div className="field-block"><b>Towns you operate in</b><TownPicker value={f.towns} onChange={(v) => setF({ ...f, towns: v })} /></div>
    {f.kind === "courier" && <>
      <div className="field-block"><b>Services</b><div className="checks-grid">{SERVICES.map(([k, l]) => <label key={k} className={`check ${f.services.includes(k) ? "on" : ""}`}>
        <input type="checkbox" checked={f.services.includes(k)} onChange={(e) => setF({ ...f, services: e.target.checked ? [...f.services, k] : f.services.filter((x: string) => x !== k) })} />{l}</label>)}</div></div>
      <div className="grid3"><label>Riders<input inputMode="numeric" value={f.fleetRiders} onChange={(e) => setF({ ...f, fleetRiders: e.target.value.replace(/\D/g, "") })} /></label>
        <label>Vehicles<input inputMode="numeric" value={f.fleetVehicles} onChange={(e) => setF({ ...f, fleetVehicles: e.target.value.replace(/\D/g, "") })} /></label></div>
      <div className="field-block"><b>Local coverage <span className="small mute">(towns where you deliver within the town)</span></b><TownPicker value={f.localCoverage} onChange={(v) => setF({ ...f, localCoverage: v })} /></div>
      {(f.services.includes("inter_town") || f.interTownCoverage.length > 0) && <div className="field-block"><b>Inter-town coverage <span className="small mute">(routes you carry between towns)</span></b>
        <RoutePicker value={f.interTownCoverage} onChange={(v) => setF({ ...f, interTownCoverage: v })} /></div>}
      {!f.services.includes("inter_town") && f.interTownCoverage.length === 0 && <p className="small mute">Tick “Inter-town” under Services to add the routes you carry between towns.</p>}
    </>}
    <p className="small mute">After applying, upload your documents under Settings. SeloNaChipa reviews and approves the account.</p>
    <div className="row"><button className="btn" onClick={() => run(async () => { await call("logistics_apply", { kind: f.kind, details: { ...f,
      fleetRiders: Number(f.fleetRiders || 0), fleetVehicles: Number(f.fleetVehicles || 0) } }); onDone(); }, "Application sent.")}>Submit application</button><button className="btn out" onClick={onDone}>Cancel</button></div></div>;
}

const NAV: [string, string, string | null, ("corporate" | "courier")[]][] = [
  ["reports", "Overview", "reports.view", ["corporate", "courier"]], ["book", "Book", "shipments.book", ["corporate", "courier"]], ["shipments", "Shipments", null, ["corporate", "courier"]],
  ["bulk", "Bulk booking", "shipments.book", ["corporate", "courier"]], ["recurring", "Recurring", "shipments.book", ["corporate", "courier"]], ["claims", "Claims & contract", null, ["corporate", "courier"]], ["approvals", "Approvals", null, ["corporate"]], ["customers", "Customers", "customers.manage", ["courier"]],
  ["fleet", "Fleet", "fleet.manage", ["courier"]], ["pricing", "Pricing & support", "pricing.manage", ["courier"]], ["sites", "Sites & departments", "sites.manage", ["corporate", "courier"]],
  ["team", "Team", "members.manage", ["corporate", "courier"]], ["billing", "Billing", "billing.view", ["corporate", "courier"]], ["api", "API", "api.manage", ["corporate", "courier"]], ["settings", "Settings", null, ["corporate", "courier"]],
];

function Workspace({ org, onSwitch }: { org: Org; onSwitch: () => void }) {
  const [detail, setDetail] = useState<any>(null), [err, setErr] = useState<string | null>(null), [page, setPage] = useState(location.hash.slice(1) || ""), [focus, setFocus] = useState<string | null>(null);
  const load = () => call("logistics_get", { orgId: org.orgId }).then(setDetail).catch((e) => setErr(e.message));
  useEffect(() => { load(); const h = () => setPage(location.hash.slice(1)); addEventListener("hashchange", h); return () => removeEventListener("hashchange", h); }, [org.orgId]);
  if (err) return <Centered><p className="banner err">{err}</p><button className="btn out" onClick={onSwitch}>Back</button></Centered>;
  if (!detail) return <Centered><p>Loading…</p></Centered>;
  const perms = new Set<string>(detail.me.permissions);
  const pages = NAV.filter(([, , p, kinds]) => kinds.includes(detail.org.kind) && (!p || perms.has(p)));
  const cur = pages.find(([id]) => id === page)?.[0] ?? pages[0]?.[0];
  const ws = { orgId: org.orgId, detail, perms, reload: load };
  if (detail.org.status !== "active") return <Centered><h1>{detail.org.name}</h1>
    <p>{detail.org.status === "pending_review" ? "Your application is with SeloNaChipa. Upload your documents meanwhile." : detail.org.status === "rejected" ? `Not approved: ${detail.org.reviewNote ?? ""}` : "This account is suspended. Contact SeloNaChipa."}</p>
    {perms.has("settings.manage") && <Settings {...ws} />}<button className="btn out" onClick={onSwitch}>Back</button></Centered>;
  return <div className="shell">
    <aside className="side"><div className="brand"><span className="dot" style={{ background: detail.org.branding?.colour ?? "var(--red)" }} /><div><b>{detail.org.tradingName ?? detail.org.name}</b><small>{detail.me.role.replace(/_/g, " ")}</small></div></div>
      <nav>{pages.map(([id, label]) => <a key={id} href={`#${id}`} className={cur === id ? "on" : ""}>{label}</a>)}</nav>
      <div className="side-foot"><button className="link" onClick={onSwitch}>Switch account</button><button className="link" onClick={signOutNow}>Sign out</button></div></aside>
    <section className="main"><PageGuard resetKey={typeof location !== "undefined" ? location.hash : ""}>
      {cur === "reports" && <Reports {...ws} />}
      {cur === "book" && <Book {...ws} onBooked={(id) => { setFocus(id); location.hash = "shipments"; }} />}
      {cur === "shipments" && <Shipments {...ws} focus={focus} />}
      {cur === "bulk" && <Bulk {...ws} />}{cur === "recurring" && <Recurring {...ws} />}{cur === "claims" && <Claims {...ws} />}{cur === "approvals" && <Approvals {...ws} />}{cur === "customers" && <Customers {...ws} />}
      {cur === "fleet" && <Fleet {...ws} />}{cur === "pricing" && <Pricing {...ws} />}{cur === "sites" && <Sites {...ws} />}{cur === "team" && <Team {...ws} />}
      {cur === "billing" && <Billing {...ws} />}{cur === "api" && <Api {...ws} />}{cur === "settings" && <Settings {...ws} />}
    </PageGuard></section></div>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
