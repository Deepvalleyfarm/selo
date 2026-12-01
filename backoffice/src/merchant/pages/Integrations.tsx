import { useEffect, useState } from "react";
import { call } from "../api";
import type { Ctx } from "../main";

/**
 * Enterprise Integrations Centre (Phase 6): catalogue → 10-step setup wizard → per-integration monitor.
 * Everything is a server call; secrets are sent once and never shown again (only a hint like ••••a1b2).
 */
type Cfg = Record<string, any>;
const STEPS = ["System", "What to sync", "Authentication", "Endpoints", "Mapping", "Sync rules", "Test connection", "Check sample data", "Activate", "Monitor"];
const EMPTY: Cfg = { connector: "custom_api", name: "", env: "test", baseUrl: "https://", auth: "bearer", apiKeyHeader: "X-API-Key", tokenUrl: "", headers: {}, endpoints: { health: { method: "GET", path: "/" } },
  events: ["order.paid", "order.accepted", "order.ready", "order.cancelled"], fieldMap: {}, productMap: {}, branchMap: {}, orderStatusMap: {}, paymentStatusMap: {}, retry: { maxAttempts: 6 }, syncMinutes: 15, credentialExpiresAt: null };
const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

export function Integrations({ orgId, detail }: Ctx) {
  const [cat, setCat] = useState<any>(null), [list, setList] = useState<any[] | null>(null), [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<{ kind: "list" } | { kind: "wizard"; id?: string; cfg: Cfg; step: number } | { kind: "monitor"; id: string }>({ kind: "list" });
  const load = () => Promise.all([call("merchant_integrationCatalogue", { orgId }).then(setCat), call<{ integrations: any[] }>("merchant_integrations", { orgId }).then((r) => setList(r.integrations))])
    .catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [orgId]);
  if (err && !cat) return <><h2>Integrations</h2><div className="banner err">{err}</div></>;
  if (!cat || !list) return <p className="mute">Loading…</p>;
  if (view.kind === "wizard") return <Wizard orgId={orgId} detail={detail} cat={cat} start={view} onDone={(id) => { load(); setView(id ? { kind: "monitor", id } : { kind: "list" }); }} />;
  if (view.kind === "monitor") return <Monitor orgId={orgId} integ={list.find((i) => i.id === view.id)} onBack={() => { load(); setView({ kind: "list" }); }}
    onEdit={(i) => setView({ kind: "wizard", id: i.id, cfg: i.config, step: 1 })} />;
  return <>
    <div className="row between"><h2>Integrations</h2><button className="btn" onClick={() => setView({ kind: "wizard", cfg: { ...EMPTY }, step: 0 })}>Connect a system</button></div>
    {err && <div className="banner err">{err}</div>}
    {list.length > 0 && <table className="tbl"><thead><tr><th>Name</th><th>Connector</th><th>Environment</th><th>Status</th><th>Health</th><th>Last success</th><th>Failed (24 h)</th><th>Waiting</th></tr></thead>
      <tbody>{list.map((i) => <tr key={i.id} className="click" onClick={() => setView({ kind: "monitor", id: i.id })}><td><b>{i.config.name}</b></td>
        <td>{cat.connectors.find((c: any) => c.id === i.config.connector)?.name}</td><td>{i.config.env}</td><td><span className={`pill ${i.status === "active" ? "active" : ""}`}>{i.status}</span></td>
        <td className={i.health.level === "down" ? "bad" : ""} title={i.health.warnings.join(" ")}>{i.health.level}</td><td>{when(i.lastSuccessAt)}</td><td className={i.failed24h ? "bad" : ""}>{i.failed24h}</td><td>{i.pending}</td></tr>)}</tbody></table>}
    <h3>Catalogue</h3>
    <div className="grid3">{cat.connectors.map((c: any) => <div className="card" key={c.id}>
      <h3>{c.name}</h3><p>{c.summary}</p>
      <p className="small"><b>Works with:</b> {c.categories.map((x: string) => cat.categories[x]).join(", ")}</p>
      <p className="small"><b>How:</b> {c.methods.join(" · ")}</p><p className="small mute"><b>Limits:</b> {c.limits}</p>
      <button className="btn out sm" onClick={() => setView({ kind: "wizard", cfg: { ...EMPTY, connector: c.id, ...(c.id === "menu_file_import" ? { baseUrl: "", events: [] } : {}) }, step: 0 })}>Set up</button>
    </div>)}</div>
    <div className="card"><h3>Not yet supported</h3><p className="small">{cat.notYetSupported.join(", ")}. We only list a system once its connector has been built and tested.
      Meanwhile connect any of them through the <b>Custom REST API</b> (if it has an API), the <b>SeloNaChipa POS contract</b> (if your vendor can send webhooks), or <b>Menu file import</b>.</p></div>
  </>;
}

function Wizard({ orgId, detail, cat, start, onDone }: { orgId: string; detail: Ctx["detail"]; cat: any; start: { id?: string; cfg: Cfg; step: number }; onDone: (id?: string) => void }) {
  const [cfg, setCfg] = useState<Cfg>(start.cfg), [step, setStep] = useState(start.step), [id, setId] = useState(start.id);
  const [cred, setCred] = useState<Record<string, string>>({}), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<any[]>([]), [test, setTest] = useState<any>(null), [sample, setSample] = useState<any>(null);
  const [csv, setCsv] = useState(""), [imp, setImp] = useState<any>(null);
  useEffect(() => { call<{ items: any[] }>("merchant_menu", { orgId }).then((r) => setMenu(r.items)).catch(() => undefined); }, [orgId]);
  const file = cfg.connector === "menu_file_import";
  const set = (k: string, v: any) => setCfg({ ...cfg, [k]: v });
  const act = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); } };
  const save = () => act(async () => {
    const r = await call<{ id: string }>("merchant_integrationSave", { orgId, integrationId: id, config: cfg, credentials: Object.keys(cred).length ? cred : undefined, step: 6 });
    setId(r.id); setCred({}); setMsg({ ok: true, text: "Saved. Credentials are encrypted and won't be shown again." }); setStep(6);
  });
  const mapRows = (k: string, a: string, b: string) => <MapEditor value={cfg[k]} onChange={(v) => set(k, v)} left={a} right={b} />;
  const steps = file ? ["System", "Upload file", "Activate"] : STEPS;
  return <>
    <div className="row between"><h2>{id ? `Edit: ${cfg.name}` : "Connect a system"}</h2><button className="btn out sm" onClick={() => onDone(id)}>Close</button></div>
    <div className="chips">{steps.map((s, i) => <button key={s} className={step === i ? "chip on" : "chip"} disabled={!id && i > 5} onClick={() => setStep(i)}>{i + 1}. {s}</button>)}</div>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    <div className="card">
      {step === 0 && <div className="stack">
        <label>Connector<select value={cfg.connector} onChange={(e) => set("connector", e.target.value)}>{cat.connectors.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <p className="small mute">{cat.connectors.find((c: any) => c.id === cfg.connector)?.limits}</p>
        <label>Name<input value={cfg.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Head office POS" /></label>
        {!file && <label>Environment<select value={cfg.env} onChange={(e) => set("env", e.target.value)}><option value="test">Test (sandbox of your system)</option><option value="production">Production</option></select></label>}
        <button className="btn" disabled={cfg.name.trim().length < 3} onClick={() => file ? act(async () => { const r = await call<{ id: string }>("merchant_integrationSave", { orgId, integrationId: id, config: cfg }); setId(r.id); setStep(1); }) : setStep(1)}>Next</button>
      </div>}
      {file && step === 1 && <div className="stack">
        <p>Export your menu from your POS as CSV with the columns <code>external_id, name, price, available</code> (price in kwacha; available yes/no). Items are matched by product mapping or by exact name.</p>
        <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} />
        <div className="row"><button className="btn out" disabled={!csv || busy} onClick={() => act(async () => setImp(await call("merchant_menuImport", { orgId, integrationId: id, csv })))}>Check the file</button>
          <button className="btn" disabled={!imp?.dryRun || !imp.changes.length || busy} onClick={() => act(async () => { const r = await call<any>("merchant_menuImport", { orgId, integrationId: id, csv, apply: true }); setImp(r); setMsg({ ok: true, text: `${r.changed} menu items updated.` }); })}>Apply changes</button></div>
        {imp && <><p>{imp.rows} rows · {imp.dryRun ? `${imp.changes.length} would change` : `${imp.changed} changed`} · {imp.unmatched.length} not matched</p>
          {imp.problems.length > 0 && <div className="banner err">{imp.problems.slice(0, 5).join(" ")}</div>}
          {imp.dryRun && <table className="tbl"><tbody>{imp.changes.slice(0, 50).map((c: any) => <tr key={c.listingId}><td>{c.title}</td><td>{c.priceNgwee != null ? `K${(c.priceNgwee / 100).toFixed(2)}` : ""}</td><td>{c.availability ?? ""}</td></tr>)}</tbody></table>}
          {imp.unmatched.length > 0 && <p className="small mute">Not matched: {imp.unmatched.slice(0, 20).join(", ")}</p>}</>}
      </div>}
      {!file && step === 1 && <div className="stack">
        <p>Which SeloNaChipa events should be sent to {cfg.name || "your system"}?</p>
        <div className="grid3">{cat.events.map((ev: string) => <label key={ev} className="row"><input type="checkbox" checked={cfg.events.includes(ev)} onChange={(e) => set("events", e.target.checked ? [...cfg.events, ev] : cfg.events.filter((x: string) => x !== ev))} /> {ev}</label>)}</div>
        <p className="small mute">Your system can also send menu, stock and order-status updates to us (set up in step 8). Contract: {cat.contract.inbound}</p>
        <button className="btn" onClick={() => setStep(2)}>Next</button></div>}
      {!file && step === 2 && <div className="stack">
        <label>Authentication<select value={cfg.auth} onChange={(e) => set("auth", e.target.value)}>
          <option value="none">None</option><option value="api_key_header">API key in a header</option><option value="bearer">Bearer token</option><option value="basic">Username and password</option><option value="oauth2_client_credentials">OAuth 2.0 (client credentials)</option></select></label>
        {cfg.auth === "api_key_header" && <><label>Header name<input value={cfg.apiKeyHeader} onChange={(e) => set("apiKeyHeader", e.target.value)} /></label><Secret label="API key" k="apiKey" cred={cred} setCred={setCred} /></>}
        {cfg.auth === "bearer" && <Secret label="Token" k="token" cred={cred} setCred={setCred} />}
        {cfg.auth === "basic" && <><Secret label="Username" k="username" cred={cred} setCred={setCred} plain /><Secret label="Password" k="password" cred={cred} setCred={setCred} /></>}
        {cfg.auth === "oauth2_client_credentials" && <><label>Token URL<input value={cfg.tokenUrl} onChange={(e) => set("tokenUrl", e.target.value)} placeholder="https://…/oauth/token" /></label>
          <Secret label="Client ID" k="clientId" cred={cred} setCred={setCred} plain /><Secret label="Client secret" k="clientSecret" cred={cred} setCred={setCred} /><Secret label="Scope (optional)" k="scope" cred={cred} setCred={setCred} plain /></>}
        <label>Credentials expire on (optional, for reminders)<input type="date" value={cfg.credentialExpiresAt ? new Date(cfg.credentialExpiresAt).toISOString().slice(0, 10) : ""} onChange={(e) => set("credentialExpiresAt", e.target.value ? Date.parse(e.target.value) : null)} /></label>
        <p className="small mute">{id ? "Leave blank to keep the saved credentials." : ""} Credentials are encrypted on our servers and never shown again.</p>
        <button className="btn" onClick={() => setStep(3)}>Next</button></div>}
      {!file && step === 3 && <div className="stack">
        <label>API base address<input value={cfg.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} placeholder="https://api.your-pos.com/v1" /></label>
        <table className="tbl"><thead><tr><th>Event</th><th>Method</th><th>Path</th></tr></thead><tbody>
          {["health", ...cfg.events].map((ev: string) => { const e = cfg.endpoints[ev] ?? { method: ev === "health" ? "GET" : "POST", path: "" };
            return <tr key={ev}><td>{ev === "health" ? "Connection test" : ev}</td><td><select value={e.method} onChange={(x) => set("endpoints", { ...cfg.endpoints, [ev]: { ...e, method: x.target.value } })}>
              {(ev === "health" ? ["GET", "POST"] : ["POST", "PUT", "PATCH"]).map((m) => <option key={m}>{m}</option>)}</select></td>
              <td><input value={e.path} placeholder={ev === "health" ? "/health" : "/orders or /orders/{orderId}"} onChange={(x) => set("endpoints", { ...cfg.endpoints, [ev]: { ...e, path: x.target.value } })} /></td></tr>; })}</tbody></table>
        <h4>Extra headers (optional)</h4>{mapRows("headers", "Header", "Value")}
        <p className="small mute">Public HTTPS addresses only. Every request is signed (webhook-signature) and carries an idempotency key.</p>
        <button className="btn" onClick={() => setStep(4)}>Next</button></div>}
      {!file && step === 4 && <div className="stack">
        <h4>Products: your POS product ID for each menu item</h4>
        <table className="tbl"><tbody>{menu.map((m) => { const ext = Object.entries(cfg.productMap).find(([, v]) => v === m.listingId)?.[0] ?? "";
          return <tr key={m.listingId}><td>{m.title}</td><td><input value={ext} placeholder="POS product ID" onChange={(e) => {
            const next = Object.fromEntries(Object.entries(cfg.productMap).filter(([, v]) => v !== m.listingId)); if (e.target.value) next[e.target.value] = m.listingId; set("productMap", next); }} /></td></tr>; })}</tbody></table>
        <h4>Branches: your POS store ID for each branch</h4>
        <table className="tbl"><tbody>{detail.branches.map((b) => { const ext = Object.entries(cfg.branchMap).find(([, v]) => v === b.branchId)?.[0] ?? "";
          return <tr key={b.branchId}><td>{b.name}</td><td><input value={ext} placeholder="POS store ID" onChange={(e) => {
            const next = Object.fromEntries(Object.entries(cfg.branchMap).filter(([, v]) => v !== b.branchId)); if (e.target.value) next[e.target.value] = b.branchId; set("branchMap", next); }} /></td></tr>; })}</tbody></table>
        <h4>Field mapping (optional): their field ← our field</h4>
        <p className="small mute">Leave empty to send our standard format. Our fields: data.orderId, data.status, data.paymentStatus, data.paymentRef, data.branchId, data.externalBranchId, data.items[0].externalProductId, data.items[0].qty, data.totals.totalNgwee … Use =TEXT for a fixed value.</p>
        {mapRows("fieldMap", "Their field (e.g. order.reference)", "Our field (e.g. data.orderId)")}
        <button className="btn" onClick={() => setStep(5)}>Next</button></div>}
      {!file && step === 5 && <div className="stack">
        <h4>Order status from your system → what we do</h4>{mapRows("orderStatusMap", "Their status (e.g. IN_KITCHEN)", "accept | preparing | ready | reject")}
        <h4>Our payment status → their value</h4>{mapRows("paymentStatusMap", "PAID | PENDING | REFUNDED", "Their value")}
        <div className="grid3"><label>Retries before giving up<input type="number" min={1} max={10} value={cfg.retry.maxAttempts} onChange={(e) => set("retry", { maxAttempts: Number(e.target.value) })} /></label>
          <label>Menu sync check every (min)<input type="number" min={5} max={1440} value={cfg.syncMinutes} onChange={(e) => set("syncMinutes", Number(e.target.value))} /></label></div>
        <button className="btn" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save and continue"}</button></div>}
      {!file && step === 6 && <div className="stack">
        <p>We'll call your connection-test endpoint with the saved credentials.</p>
        <button className="btn" disabled={busy || !id} onClick={() => act(async () => { const r = await call<any>("merchant_integrationTest", { orgId, integrationId: id }); setTest(r); if (r.ok) setStep(7); })}>Test connection</button>
        {test && <div className={`banner ${test.ok ? "ok" : "err"}`}>{test.message}</div>}</div>}
      {!file && step === 7 && <div className="stack">
        <button className="btn out" disabled={busy} onClick={() => act(async () => setSample(await call("merchant_integrationSample", { orgId, integrationId: id })))}>Show what we'd send</button>
        {sample && <><p className="small">{sample.fromRealOrder ? "Built from your latest order." : "Built from a sample order (no orders yet)."}</p>
          {(sample.gaps.unmappedProducts.length > 0 || sample.gaps.unmappedBranch || sample.gaps.missingEndpoints.length > 0) && <div className="banner err">
            {sample.gaps.unmappedProducts.length > 0 && `Products without a POS ID: ${sample.gaps.unmappedProducts.join(", ")}. `}
            {sample.gaps.unmappedBranch && "This order's branch has no POS store ID. "}{sample.gaps.missingEndpoints.length > 0 && `No path for: ${sample.gaps.missingEndpoints.join(", ")}.`}</div>}
          <pre className="small" style={{ whiteSpace: "pre-wrap", maxHeight: 320, overflow: "auto" }}>{JSON.stringify(sample.body, null, 2)}</pre>
          <button className="btn out" disabled={busy} onClick={() => act(async () => { const r = await call<any>("merchant_integrationSendTest", { orgId, integrationId: id }); setMsg({ ok: r.status === "DELIVERED", text: `Test event ${r.status.toLowerCase()}. Check that it arrived in your system.` }); })}>Send a test order</button>
          <button className="btn" onClick={() => setStep(8)}>Looks right</button></>}
        <InboundHelp orgId={orgId} id={id} cat={cat} /></div>}
      {(file ? step === 2 : step === 8) && <div className="stack">
        <p>{file ? "Activate to keep this import in your integrations list." : "Going live starts sending real events and accepting updates from your system."}</p>
        <button className="btn" disabled={busy || !id} onClick={() => act(async () => { await call("merchant_integrationActivate", { orgId, integrationId: id }); onDone(id); })}>Activate</button></div>}
      {!file && step === 9 && <p>Open the monitor from the integrations list.</p>}
    </div>
  </>;
}

function Secret({ label, k, cred, setCred, plain }: { label: string; k: string; cred: Record<string, string>; setCred: (c: Record<string, string>) => void; plain?: boolean }) {
  return <label>{label}<input type={plain ? "text" : "password"} autoComplete="off" value={cred[k] ?? ""} onChange={(e) => setCred({ ...cred, [k]: e.target.value })} /></label>;
}

function MapEditor({ value, onChange, left, right }: { value: Record<string, string>; onChange: (v: Record<string, string>) => void; left: string; right: string }) {
  const rows = Object.entries(value ?? {});
  const [a, setA] = useState(""), [b, setB] = useState("");
  return <table className="tbl"><tbody>
    {rows.map(([k, v]) => <tr key={k}><td><code>{k}</code></td><td><code>{v}</code></td><td><button className="link" onClick={() => { const n = { ...value }; delete n[k]; onChange(n); }}>Remove</button></td></tr>)}
    <tr><td><input value={a} placeholder={left} onChange={(e) => setA(e.target.value)} /></td><td><input value={b} placeholder={right} onChange={(e) => setB(e.target.value)} /></td>
      <td><button className="btn out sm" disabled={!a || !b} onClick={() => { onChange({ ...(value ?? {}), [a]: b }); setA(""); setB(""); }}>Add</button></td></tr>
  </tbody></table>;
}

function InboundHelp({ orgId, id, cat }: { orgId: string; id?: string; cat: any }) {
  const [secret, setSecret] = useState<string | null>(null), [signing, setSigning] = useState<string | null>(null);
  if (!id) return null;
  return <div className="card"><h3>Updates from your system to SeloNaChipa</h3>
    <p className="small">POST to <code>{cat.inboundUrl}?i={id}</code> with JSON <code>{"{ type, data }"}</code>: <code>menu.upsert</code>, <code>stock.update</code> or <code>order.status</code>.
      Sign each request with headers <code>webhook-id</code>, <code>webhook-timestamp</code>, <code>webhook-signature</code> (v1, HMAC-SHA256 of <code>id.timestamp.body</code>) using the inbound secret.</p>
    <div className="row"><button className="btn out sm" onClick={async () => setSecret((await call<any>("merchant_integrationAction", { orgId, integrationId: id, action: "rotate_inbound_secret" })).inboundSecret)}>Create a new inbound secret</button>
      <button className="btn out sm" onClick={async () => setSigning((await call<any>("merchant_integrationAction", { orgId, integrationId: id, action: "show_signing_secret" })).signingSecret)}>Show our signing secret</button></div>
    {secret && <p className="banner ok">Inbound secret (shown once): <code>{secret}</code></p>}
    {signing && <p className="banner ok">Verify our requests with: <code>{signing}</code> (this view is recorded in your audit log)</p>}
  </div>;
}

function Monitor({ orgId, integ, onBack, onEdit }: { orgId: string; integ: any; onBack: () => void; onEdit: (i: any) => void }) {
  const [d, setD] = useState<any>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => call("merchant_integrationLogs", { orgId, integrationId: integ.id }).then(setD).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [integ?.id]);
  if (!integ) return <><button className="btn out sm" onClick={onBack}>Back</button><p>Integration not found.</p></>;
  const action = async (a: string, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return;
    setMsg(null);
    try { const r = await call<any>("merchant_integrationAction", { orgId, integrationId: integ.id, action: a }); setMsg({ ok: true, text: a === "retry_failed" ? `${r.retried} events queued again.` : "Done." }); load(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  return <>
    <div className="row between"><h2>{integ.config.name}</h2><button className="btn out sm" onClick={onBack}>All integrations</button></div>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    {integ.health.warnings.map((w: string) => <div key={w} className="banner err">{w}</div>)}
    <div className="kpis">{[["Status", integ.status], ["Health", integ.health.level], ["Last success", when(integ.lastSuccessAt)], ["Last received", when(integ.lastReceivedAt)],
      ["Failed (24 h)", d?.failed24h ?? integ.failed24h], ["Waiting to send", d?.pending ?? integ.pending], ["Credentials", integ.credHint ?? "none"]].map(([l, v]) => <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}</div>
    <div className="row">
      <button className="btn out sm" onClick={async () => { try { const r = await call<any>("merchant_integrationTest", { orgId, integrationId: integ.id }); setMsg({ ok: r.ok, text: r.message }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } }}>Test connection</button>
      {integ.status === "active" && <button className="btn out sm" onClick={() => action("pause")}>Pause</button>}
      {integ.status === "paused" && <button className="btn out sm" onClick={() => action("resume")}>Resume</button>}
      <button className="btn out sm" onClick={() => action("retry_failed")}>Retry failed events</button>
      <button className="btn out sm" onClick={() => onEdit(integ)}>Edit settings</button>
      <button className="btn out sm" onClick={() => action("revoke_credentials", "Remove the saved credentials? Calls will fail until new ones are saved.")}>Revoke credentials</button>
      <button className="btn out sm danger" onClick={() => action("disconnect", "Disconnect this integration? It stops sending and receiving, and its credentials are deleted.")}>Disconnect</button>
    </div>
    <h3>Events</h3>
    <table className="tbl"><thead><tr><th>Created</th><th>Event</th><th>Order</th><th>Status</th><th>Attempts</th><th>Last result</th><th>Next try</th></tr></thead>
      <tbody>{(d?.events ?? []).map((e: any) => <tr key={e.id} title={e.history.map((h: any) => `${when(h.at)} ${h.status ?? ""} ${h.error ?? "ok"}`).join("\n")}>
        <td>{when(e.createdAt)}</td><td>{e.type}{e.test ? " (test)" : ""}</td><td>{e.subject === "test" ? "—" : `#${String(e.subject).slice(-6).toUpperCase()}`}</td>
        <td><span className={`pill ${e.status === "DELIVERED" ? "active" : e.status === "FAILED" ? "rejected" : ""}`}>{e.status.toLowerCase()}</span></td>
        <td>{e.attempts}</td><td className="small">{e.lastError ?? (e.lastStatus ? `HTTP ${e.lastStatus}` : "")}</td><td>{e.status === "RETRYING" ? when(e.nextAttemptAt) : ""}</td></tr>)}</tbody></table>
    <h3>Log</h3>
    <table className="tbl"><tbody>{(d?.logs ?? []).map((l: any) => <tr key={l.id}><td>{when(l.at)}</td><td>{l.direction === "in" ? "← in" : "→ out"}</td><td>{l.kind}</td>
      <td className={l.ok ? "" : "bad"}>{l.ok ? "ok" : "failed"}</td><td className="small">{l.message}</td></tr>)}</tbody></table>
  </>;
}
