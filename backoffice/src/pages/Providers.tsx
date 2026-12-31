import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { useSession } from "../lib/session";
import { Page, Panel, Table, useAction } from "../lib/ui";

const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const NETWORK_LABEL: Record<string, string> = { airtel: "Airtel", mtn: "MTN", zamtel: "Zamtel", other: "Other" };
const KIND_LABEL: Record<string, string> = { payments: "Payments (mobile money)", sms: "SMS", email: "Email" };

/** Starting points for a new provider: everything stays editable. */
const TEMPLATES: Record<string, { kind: string; type: string; name: string; config: any }> = {
  lipila: { kind: "payments", type: "lipila", name: "Lipila (second account)", config: { baseUrl: "https://api.lipila.dev", collectionPath: "/api/v1/collections/mobile-money", disbursementPath: "/api/v1/disbursements/mobile-money",
    collectionStatusPath: "", disbursementStatusPath: "", lookupPath: "" } },
  generic_pay: { kind: "payments", type: "generic_rest", name: "Jabu Wallet", config: {
    baseUrl: "https://api.example.com/v1", auth: { type: "bearer" }, msisdnFormat: "260", amountUnit: "kwacha", currency: "ZMW",
    variables: { merchantId: "", walletId: "" }, statusMap: { success: ["SUCCESS", "SUCCESSFUL", "COMPLETED"], failed: ["FAILED", "DECLINED", "CANCELLED"] },
    ops: {
      collect: { method: "POST", path: "/collections", body: { reference: "{{reference}}", amount: "{{amount}}", currency: "{{currency}}", phone: "{{msisdn}}", merchantId: "{{var.merchantId}}", walletId: "{{var.walletId}}", callbackUrl: "{{callbackUrl}}", narration: "{{narration}}" }, statusPath: "status", idPath: "transactionId", messagePath: "message" },
      disburse: { method: "POST", path: "/payouts", body: { reference: "{{reference}}", amount: "{{amount}}", currency: "{{currency}}", phone: "{{msisdn}}", walletId: "{{var.walletId}}", callbackUrl: "{{callbackUrl}}" }, statusPath: "status", idPath: "transactionId" },
      status: { method: "GET", path: "/transactions/{{reference}}", statusPath: "status", messagePath: "message" },
      lookup: { method: "POST", path: "/accounts/lookup", body: { phone: "{{msisdn}}" }, namePath: "name" },
    },
    webhook: { referencePath: "reference", statusPath: "status", messagePath: "message", identifierPath: "transactionId", amountPath: "amount", signature: { type: "hmac_sha256_hex", header: "x-signature" } },
  } },
  beem: { kind: "sms", type: "beem", name: "Beem (second account)", config: { baseUrl: "https://apisms.beem.africa/v1", senderId: "Mabala" } },
  smsala: { kind: "sms", type: "smsala", name: "SMSala", config: { promotionalSender: "", transactionalSender: "", otpSender: "", batchSize: 50, ratePerSecond: 2 } },
  generic_sms: { kind: "sms", type: "generic_rest", name: "Backup SMS gateway", config: {
    baseUrl: "https://api.example.com", senderId: "Mabala", msisdnFormat: "260", auth: { type: "header", header: "x-api-key", value: "{{secret.apiKey}}" },
    ops: { send: { method: "POST", path: "/sms/send", body: { to: "{{to}}", message: "{{message}}", from: "{{senderId}}" }, okPath: "", okValues: ["true", "success", "sent"] } },
  } },
  // Any transactional email API: replace the URL, path and body with the provider's own. The sender domain must be
  // verified with that provider. Nothing is sent until this provider is made the active email provider.
  generic_email: { kind: "email", type: "generic_rest", name: "Email API", config: {
    baseUrl: "https://api.example.com", from: "no-reply@example.com", fromName: "SeloNaChipa", replyTo: "", auth: { type: "bearer" },
    ops: { send: { method: "POST", path: "/emails", body: { from: "{{fromName}} <{{from}}>", to: "{{toList}}", subject: "{{subject}}", text: "{{text}}", html: "{{html}}" }, okPath: "", okValues: ["true", "success", "queued", "accepted"] } },
  } },
};

const json = (v: unknown) => JSON.stringify(v ?? {}, null, 2);

/**
 * Payment & SMS providers: several per service, exactly one active, an optional backup that takes over when the
 * active one is down. Switching needs no code change. Credentials are write-only.
 */
export default function Providers() {
  const { admin } = useSession();
  const superAdmin = admin?.role === "super_admin";
  const [d, setD] = useState<any>(null), [edit, setEdit] = useState<any>(null), [test, setTest] = useState<any>(null), [result, setResult] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_railsOverview", {}).then(setD).catch(() => setD(null));
  useEffect(() => { load(); }, []);
  if (!d) return <Page title="Payment, SMS & email providers" sub="Loading…"><div className="empty">Loading…</div></Page>;
  const nameOf = (kind: string, id: string | null) => !id ? "None" : id === "env" ? d.deployment[kind].name : d.providers.find((p: any) => p.id === id)?.name ?? id;
  const ask = (msg: string) => { const r = prompt(`${msg}\nReason (kept in the audit log):`); return r && r.trim().length >= 5 ? r.trim() : null; };

  return <Page title="Payment, SMS & email providers" sub="Email is off until an email provider is active · switch providers without code changes · one active per service · a backup takes over when the active one is down">
    <Msg />
    {(["payments", "sms", "email"] as const).map((kind) => <RouteCard key={kind} kind={kind} d={d} superAdmin={superAdmin} busy={busy} nameOf={nameOf}
      onSave={async (route: any) => { const reason = ask(kind === "sms" ? `Use ${nameOf(kind, route.active)} as the production SMS gateway?` : `Make ${nameOf(kind, route.active)} the active ${KIND_LABEL[kind]} provider?`); if (!reason) return;
        if (await run("admin_railsSetRoute", { kind, ...route, reason }, kind === "sms" ? "Saved. All SMS use it within 30 seconds." : "Saved — new requests use it now.")) load(); }} />)}
    {(d.sms?.results?.length ?? 0) > 0 && <Panel title="Code delivery by network (last 7 days)">
      <Table<any> rows={d.sms.results.map((r: any) => ({ ...r, id: `${r.gateway}|${r.network}` }))} cols={[
        { h: "Gateway", r: (r) => r.gateway === "beem_otp" ? "Beem code service" : r.gateway.startsWith("env:") ? `Beem (${r.gateway.slice(4)})` : nameOf("sms", r.gateway) },
        { h: "Network", r: (r) => NETWORK_LABEL[r.network] ?? r.network }, { h: "Sent", r: (r) => r.sent }, { h: "Delivered", r: (r) => r.delivered }, { h: "Failed", r: (r) => r.failed }, { h: "Codes entered", r: (r) => r.entered },
      ]} />
      <p className="mute">Sign-up, PIN reset, phone change and web checkout codes. The network is worked out from the number, so a customer who kept their number when changing network is counted under the old one.</p>
    </Panel>}

    <Panel title="Providers" right={superAdmin && <div className="row">{Object.entries(TEMPLATES).map(([k, t]) =>
      <button key={k} className="btn sm out" onClick={() => setEdit({ ...t, config: json(t.config), secrets: {}, reason: "" })}>+ {t.type === "generic_rest" ? (t.kind === "payments" ? "Payment API (e.g. Jabu Wallet)" : t.kind === "email" ? "Email API" : "SMS API") : t.type === "lipila" ? "Lipila account" : t.type === "smsala" ? "SMSala" : "Beem account"}</button>)}</div>}>
      <Table<any> rows={[
        ...(["payments", "sms"] as const).map((k) => ({ id: `env_${k}`, deployment: true, kind: k, name: d.deployment[k].name, type: k === "payments" ? "lipila" : "beem", status: d.deployment[k].problem ? "not configured" : "enabled",
          health: d.deployment[k].health, problem: d.deployment[k].problem })),
        ...d.providers.map((p: any) => ({ ...p, id: p.id })),
      ]} cols={[
        { h: "Provider", r: (p) => <><b>{p.name}</b><div className="mute">{KIND_LABEL[p.kind]} · {p.type === "generic_rest" ? "REST API" : p.type}{p.deployment ? " · deployment settings" : ""}</div></> },
        { h: "Role", r: (p) => { const id = p.deployment ? "env" : p.id; const r = d.routes[p.kind];
          return r.active === id ? <span className="pill collected">ACTIVE</span> : r.backup === id ? <span className="pill">BACKUP</span> : <span className="mute">standby</span>; } },
        { h: "Status", r: (p) => <span className={p.status === "enabled" ? "" : "bad"}>{p.status}{p.problem ? <div className="mute">{p.problem}</div> : null}</span> },
        { h: "Health", r: (p) => p.health ? <>{p.health.ok} ok · <span className={p.health.fail ? "bad" : ""}>{p.health.fail} failed</span>
          <div className="mute">{p.health.lastFailAt && p.health.lastFailAt > (p.health.lastOkAt ?? 0) ? `Last failure ${when(p.health.lastFailAt)}: ${p.health.lastError ?? ""}` : p.health.lastOkAt ? `Last OK ${when(p.health.lastOkAt)}` : ""}</div></> : <span className="mute">no traffic yet</span> },
        { h: "Credentials", r: (p) => p.deployment ? <span className="mute">Secret Manager</span> : Object.entries(p.secretHints ?? {}).map(([k, v]) => <div key={k} className="mute">{k}: {String(v)}</div>) },
        { h: "Webhook URL", r: (p) => p.webhookUrl ? <button className="link" title={p.webhookUrl} onClick={() => navigator.clipboard?.writeText(p.webhookUrl)}>Copy</button> : <span className="mute">{p.kind === "payments" && p.deployment ? "lipila_webhook" : "—"}</span> },
        { h: "", r: (p) => <div className="row">
          {p.type === "smsala" && <button className="link" disabled={busy} onClick={async () => { setTest({ id: p.id, kind: p.kind, type: p.type, name: p.name, msisdn: "", messageType: "2" }); setResult(null);
            setResult(await run("admin_railsTest", { id: p.id, test: "senders" }, "Checked with SMSala.")); }}>Check approved senders</button>}
          <button className="link" onClick={() => { setTest({ id: p.deployment ? "env" : p.id, kind: p.kind, type: p.type, name: p.name, msisdn: "", messageType: "2" }); setResult(null); }}>Test</button>
          {superAdmin && !p.deployment && <button className="link" onClick={() => setEdit({ ...p, config: json(p.config), secrets: {}, reason: "" })}>Edit</button>}
          {superAdmin && !p.deployment && <button className="link" onClick={async () => { const reason = ask(`${p.status === "disabled" ? "Enable" : "Disable"} ${p.name}?`); if (!reason) return;
            if (await run("admin_railsProviderStatus", { id: p.id, enabled: p.status === "disabled", reason }, "Saved.")) load(); }}>{p.status === "disabled" ? "Enable" : "Disable"}</button>}
        </div> },
      ]} />
      <p className="mute">Give each payment provider its webhook URL (Copy) in their dashboard. Collections move to the backup automatically when the active provider is unreachable or failing;
        payouts never retry on another provider by themselves (no double payouts) — they wait for reconciliation, and you switch the active provider here.</p>
    </Panel>

    {edit && <Editor edit={edit} setEdit={setEdit} busy={busy} onSave={async (body: any) => { if (await run("admin_railsProviderSave", body, "Provider saved.")) { setEdit(null); load(); } }} />}

    {test && <Panel title={`Test · ${test.name}`} right={<button className="link" onClick={() => setTest(null)}>Close</button>}>
      <div className="row">{test.kind === "email" ? <label>Email address (yours)<input type="email" value={test.email ?? ""} onChange={(e) => setTest({ ...test, email: e.target.value })} placeholder="you@company.com" /></label>
        : <label>Phone number (yours)<input value={test.msisdn} onChange={(e) => setTest({ ...test, msisdn: e.target.value })} placeholder="0977 123 456" /></label>}
        {test.type === "smsala" && <label>Message type<select value={test.messageType} onChange={(e) => setTest({ ...test, messageType: e.target.value })}><option value="2">Transactional</option><option value="3">OTP</option><option value="1">Promotional</option></select></label>}
        <button className="btn sm out" disabled={busy} onClick={async () => setResult(await run("admin_railsTest", { ...test, test: "preview" }, "Preview ready."))}>Preview request</button>
        {test.kind === "payments" && <button className="btn sm out" disabled={busy || !test.msisdn} onClick={async () => setResult(await run("admin_railsTest", { ...test, test: "lookup" }, "Lookup done."))}>Name lookup</button>}
        {test.kind === "payments" && <button className="btn sm" disabled={busy || !test.msisdn} onClick={async () => { if (!confirm(`Send a real K1 payment prompt to ${test.msisdn}?`)) return;
          setResult(await run("admin_railsTest", { ...test, test: "collect", confirm: true }, "Prompt sent — approve it on the phone.")); }}>K1 test collection</button>}
        {test.kind === "email" && <button className="btn sm" disabled={busy || !test.email} onClick={async () => setResult(await run("admin_railsTest", { ...test, test: "email" }, "Test email sent."))}>Send test email</button>}
        {test.kind === "sms" && <button className="btn sm" disabled={busy || !test.msisdn} onClick={async () => { const r = await run("admin_railsTest", { ...test, test: "sms" }, "Test finished. The answer is below."); setResult(r); if (test.type === "smsala" && r?.ok) load(); }}>Send test SMS</button>}
        {test.type === "smsala" && <button className="btn sm out" disabled={busy} onClick={async () => setResult(await run("admin_railsTest", { ...test, test: "ready" }, "Checked."))}>Ready for production?</button>}
      </div>
      {result?.checks ? <SenderChecks r={result} /> : result?.missing ? <Missing list={result.missing} /> : result && <pre className="code">{JSON.stringify(result, null, 2)}</pre>}
    </Panel>}
  </Page>;
}

function SenderChecks({ r }: { r: any }) {
  if (r.error) return <div className="banner err">{r.error}</div>;
  return <>
    <Table<any> rows={r.checks.map((c: any) => ({ ...c, id: c.type }))} cols={[{ h: "Message type", r: (c) => c.type === "otp" ? "OTP" : c.type }, { h: "Sender ID saved here", r: (c) => c.sender || "Not set" },
      { h: "Approved for Zambia", r: (c) => c.approved ? "Yes" : <span className="bad">No</span> }]} />
    <p className="mute">{r.approved.length ? `SMSala lists for Zambia: ${r.approved.map((s: any) => `${s.senderId} (${s.typeName || s.type}, ${s.status})`).join("; ")}` : "SMSala lists no sender IDs for Zambia."}</p>
  </>;
}
const Missing = ({ list }: { list: string[] }) => list.length ? <div className="banner err"><b>Not ready yet</b><ul>{list.map((m) => <li key={m}>{m}</li>)}</ul></div> : <div className="banner ok">Ready to be the production SMS gateway.</div>;

function RouteCard({ kind, d, superAdmin, busy, nameOf, onSave }: any) {
  const r = d.routes[kind];
  const [active, setActive] = useState(r.active), [backup, setBackup] = useState(r.backup ?? ""), [auto, setAuto] = useState(r.autoFailover);
  useEffect(() => { setActive(r.active); setBackup(r.backup ?? ""); setAuto(r.autoFailover); }, [r.active, r.backup, r.autoFailover]);
  const options = [{ id: "env", name: d.deployment[kind].name, disabled: !!d.deployment[kind].problem }, ...d.providers.filter((p: any) => p.kind === kind).map((p: any) => ({ id: p.id, name: p.name, disabled: p.status === "disabled" }))];
  const over = kind === "sms" ? d.sms?.override : null;
  return <Panel title={kind === "sms" ? "Production SMS gateway" : KIND_LABEL[kind]}>
    {over && <div className="banner err"><b>This switch isn't controlling Zambian SMS.</b> A separate Zambia SMS setup is switched on under Countries & tax and goes first: it sends through {nameOf("sms", over.primary)}{over.backup ? `, then ${nameOf("sms", over.backup)}` : ""}.
      To put this switch in control, turn off Zambia's own SMS setup there.</div>}
    <p>{kind === "sms" ? "Production SMS gateway" : "Active"}: <b>{nameOf(kind, r.active)}</b> · Backup: <b>{nameOf(kind, r.backup)}</b> · Automatic failover {r.autoFailover ? "on" : "off"}
      {r.updatedBy ? <span className="mute"> · changed {when(r.updatedAt)} by {r.updatedBy}</span> : null}</p>
    {superAdmin && <div className="row">
      <label>{kind === "sms" ? "Production SMS gateway" : "Active provider"}<select value={active} onChange={(e) => setActive(e.target.value)}>{options.map((o) => <option key={o.id} value={o.id} disabled={o.disabled && !(kind === "sms" && o.id === "env")}>{o.name}{o.disabled ? " (unavailable)" : ""}</option>)}</select></label>
      <label>Backup<select value={backup} onChange={(e) => setBackup(e.target.value)}><option value="">None</option>{options.filter((o) => o.id !== active).map((o) => <option key={o.id} value={o.id} disabled={o.disabled}>{o.name}</option>)}</select></label>
      <label className="row"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Switch to the backup automatically when the active one is down</label>
      <button className="btn sm" disabled={busy || (active === r.active && (backup || null) === (r.backup ?? null) && auto === r.autoFailover)} onClick={() => onSave({ active, backup: (backup !== active && backup) || null, autoFailover: auto })}>Save</button>
    </div>}
    {kind === "sms" && <p className="mute">All Zambian SMS use this gateway: codes, order updates and promotional messages. A change takes up to {d.sms?.cacheSeconds ?? 30} seconds to reach every server. No deployment or new app version is needed.
      The backup is used only when the gateway definitely refuses a message, or for sign-up codes that weren't confirmed or delivered. You can switch back to Beem at any time.</p>}
  </Panel>;
}

function Editor({ edit, setEdit, busy, onSave }: any) {
  const [cfg, setCfg] = useState<string>(edit.config), [err, setErr] = useState<string | null>(null);
  const secretNames = edit.type === "lipila" ? ["apiKey", "webhookSecret"] : edit.type === "beem" ? ["apiKey", "apiSecret"] : edit.type === "smsala" ? ["apiToken"] : ["apiKey", "apiSecret", "webhookSecret"];
  const [extra, setExtra] = useState("");
  const smsala = edit.type === "smsala";
  let fields: any = {}; if (smsala) try { fields = JSON.parse(cfg); } catch { /* edited only through the fields below */ }
  const field = (k: string, v: unknown) => setCfg(json({ ...fields, [k]: v }));
  const set = (k: string, v: unknown) => setEdit({ ...edit, [k]: v });
  return <Panel title={edit.id ? `Edit ${edit.name}` : "Add provider"} right={<button className="link" onClick={() => setEdit(null)}>Cancel</button>}>
    <div className="row"><label>Name<input value={edit.name} onChange={(e) => set("name", e.target.value)} /></label>
      <span className="mute">{KIND_LABEL[edit.kind]} · {edit.type === "generic_rest" ? "REST API described below" : edit.type}</span></div>
    <h4>Credentials <span className="mute">(write-only — leave blank to keep the saved value)</span></h4>
    <div className="row">{[...secretNames, ...Object.keys(edit.secretHints ?? {}).filter((k) => !secretNames.includes(k))].map((k) =>
      <label key={k}>{k === "apiToken" ? "API token" : k}<input type="password" autoComplete="new-password" placeholder={edit.secretHints?.[k] ? `saved: ${edit.secretHints[k]}` : ""} value={edit.secrets[k] ?? ""}
        onChange={(e) => set("secrets", { ...edit.secrets, [k]: e.target.value })} /></label>)}
      {!smsala && <label>Other secret (name)<input value={extra} onChange={(e) => setExtra(e.target.value.replace(/[^A-Za-z0-9_]/g, ""))} placeholder="e.g. pin" /></label>}
      {extra && <label>{extra}<input type="password" value={edit.secrets[extra] ?? ""} onChange={(e) => set("secrets", { ...edit.secrets, [extra]: e.target.value })} /></label>}</div>
    <h4>Settings</h4>
    {smsala ? <>
      <div className="row">
        <label>OTP sender<input value={fields.otpSender ?? ""} onChange={(e) => field("otpSender", e.target.value)} /></label>
        <label>Transactional sender<input value={fields.transactionalSender ?? ""} onChange={(e) => field("transactionalSender", e.target.value)} /></label>
        <label>Promotional sender<input value={fields.promotionalSender ?? ""} onChange={(e) => field("promotionalSender", e.target.value)} /></label>
        <label>Promotional: numbers per request<input type="number" min={1} max={100} value={fields.batchSize ?? 50} onChange={(e) => field("batchSize", e.target.value)} /></label>
        <label>Promotional: requests per second<input type="number" min={0.1} max={20} step={0.1} value={fields.ratePerSecond ?? 2} onChange={(e) => field("ratePerSecond", e.target.value)} /></label></div>
      <p className="mute">Only the API token is needed. Never enter the SMSala login or password. The three sender IDs may be the same, but SMSala must approve each one for Zambia for its message type. Saving clears the last test, so send a new one before you switch.</p>
    </> : <>
    <p className="mute">{edit.type === "generic_rest"
      ? <>Placeholders: {"{{reference}} {{amount}} {{amountNgwee}} {{amountKwacha}} {{msisdn}} {{currency}} {{narration}} {{callbackUrl}} {{identifier}} {{var.NAME}} {{secret.NAME}}"}{edit.kind === "sms" ? " · SMS: {{to}} {{message}} {{senderId}}" : ""}. Put merchant account / wallet IDs under variables. statusPath / idPath / namePath / webhook paths read the provider's JSON (e.g. data.status). Signature types: none, hmac_sha256_hex, hmac_sha256_base64, standard.</>
      : edit.type === "lipila" ? "Base URL and endpoint paths for this Lipila account. Status paths may use {referenceId} / {identifier}." : "Beem base URL and sender ID for this account."}</p>
    <textarea className="code" rows={22} value={cfg} onChange={(e) => setCfg(e.target.value)} spellCheck={false} style={{ width: "100%", fontFamily: "monospace" }} />
    </>}
    {err && <div className="banner err">{err}</div>}
    <div className="row"><label>Reason<input value={edit.reason} onChange={(e) => set("reason", e.target.value)} placeholder="Why this change (audit log)" /></label>
      <button className="btn" disabled={busy} onClick={() => { let config: any; try { config = JSON.parse(cfg); } catch (e) { setErr(`Settings aren't valid JSON: ${(e as Error).message}`); return; }
        setErr(null); onSave({ id: edit.id, kind: edit.kind, type: edit.type, name: edit.name, config, secrets: edit.secrets, reason: edit.reason }); }}>Save provider</button></div>
  </Panel>;
}
