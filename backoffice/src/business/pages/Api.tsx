import { useEffect, useState } from "react";
import { call, when, type Ws } from "../api";
import { Msg, useMsg } from "../components";

const API_BASE = "https://mabala-f2d65.web.app/api/v1";
const EVENT_HELP: Record<string, string> = {
  "shipment.booked": "Booked (portal, bulk or API)", "shipment.assigned": "A rider accepted", "shipment.collected": "Collected from your site", "shipment.in_transit": "On the line-haul between towns",
  "shipment.hub_arrival": "Arrived at a hub", "shipment.out_for_delivery": "Out for delivery", "shipment.delivered": "Delivered (receiver code)", "shipment.failed": "Delivery failed",
  "shipment.returned": "Returned", "shipment.cancelled": "Cancelled", "payment.received": "Payment received", "invoice.generated": "Invoice issued",
};

/** Corporate Logistics API: turn on, credentials, webhook, sandbox tests, logs. Owners (or anyone granted api.manage) only. */
export function Api({ orgId }: Ws) {
  const [s, setS] = useState<any>(null), [secret, setSecret] = useState<any>(null), [hook, setHook] = useState<{ url: string; events: string[] }>({ url: "", events: [] });
  const [test, setTest] = useState<any>(null), [tab, setTab] = useState<"requests" | "deliveries">("requests");
  const { m, run } = useMsg();
  const load = () => call<any>("logistics_apiStatus", { orgId }).then((r) => { setS(r); setHook({ url: r.webhook?.url ?? "", events: r.webhook?.events ?? [] }); });
  useEffect(() => { load(); }, [orgId]);
  if (!s) return <p className="mute">Loading…</p>;
  if (!s.enabled) return <><h2>API</h2><Msg m={m} />
    <div className="card stack"><p>Connect your ERP, online shop or warehouse system: book shipments from your sites on account or by mobile money, singly or up to 100 at a time,
      track them with full history and proof of delivery, and receive webhooks for every status, payment and invoice.</p>
      <p className="small mute">Uses the SeloNaChipa Open Network: OAuth client credentials, scopes, rate limits, Idempotency-Key on writes, signed webhooks with retries. Sandbox shipments are simulated and never charged.</p>
      <div className="row"><button className="btn" onClick={() => run(async () => { await call("logistics_apiEnable", { orgId }); load(); }, "API turned on. Create sandbox credentials to start.")}>Turn on the API</button>
        <a className="btn out" href={`${API_BASE}/openapi.json`} target="_blank" rel="noreferrer">API reference (OpenAPI)</a></div></div></>;
  const cred = (action: string, extra: Record<string, unknown>, ok: string) => run(async () => { const r = await call("logistics_apiCredentials", { orgId, action, ...extra }); if (r?.clientSecret) setSecret(r); load(); }, ok);
  return <><div className="row between"><h2>API</h2><div className="row">
    <a className="btn out sm" href={`${API_BASE}/openapi.json`} target="_blank" rel="noreferrer">API reference</a>
    <button className="btn out sm danger" onClick={() => confirm("Turn off the API? Every token stops working at once and webhooks stop.") && run(async () => { await call("logistics_apiDisable", { orgId }); load(); }, "API turned off.")}>Turn off</button></div></div>
    <Msg m={m} />
    {secret && <div className="banner ok"><b>Store this secret now — it is shown only once.</b><div className="mono">client_id: {secret.clientId}<br />client_secret: {secret.clientSecret}</div>
      <div className="small">{secret.note}</div><button className="btn sm" onClick={() => { navigator.clipboard?.writeText(`${secret.clientId}\n${secret.clientSecret}`); }}>Copy</button> <button className="link" onClick={() => setSecret(null)}>I've stored it</button></div>}
    <div className="two">
      <div className="card"><h3>Credentials</h3>
        <p className="small mute">Keep secrets on your server only — never in a browser, app or spreadsheet. Base URL: <span className="mono">{API_BASE}</span></p>
        <table className="tbl"><thead><tr><th>Client</th><th>Env</th><th>Status</th><th>Last token</th><th /></tr></thead>
          <tbody>{s.clients.map((c: any) => <tr key={c.clientId}><td className="mono small">{c.clientId}</td><td>{c.env}</td><td>{c.status.toLowerCase()}</td><td className="small">{when(c.lastTokenAt)}</td>
            <td>{c.status === "ACTIVE" && <div className="row"><button className="link" onClick={() => confirm("Rotate? The current secret stops working immediately.") && cred("rotate", { clientId: c.clientId }, "Rotated.")}>Rotate</button>
              <button className="link bad" onClick={() => confirm("Revoke this credential?") && cred("revoke", { clientId: c.clientId }, "Revoked.")}>Revoke</button></div>}</td></tr>)}</tbody></table>
        <div className="row"><button className="btn sm" onClick={() => cred("create", { env: "sandbox" }, "Sandbox credential created.")}>New sandbox credential</button>
          <button className="btn out sm" onClick={() => confirm("Production credentials book real shipments charged to your account. Continue?") && cred("create", { env: "production" }, "Production credential created.")}>New production credential</button></div></div>
      <div className="card"><h3>Webhook</h3>
        <label>URL (https)<input value={hook.url} onChange={(e) => setHook({ ...hook, url: e.target.value })} placeholder="https://erp.example.com/selonachipa/webhooks" /></label>
        <div className="checks">{s.events.map((e: string) => <label key={e} className="row small"><input type="checkbox" checked={hook.events.includes(e)}
          onChange={(x) => setHook({ ...hook, events: x.target.checked ? [...hook.events, e] : hook.events.filter((y) => y !== e) })} /> <span className="mono">{e}</span> <span className="mute">{EVENT_HELP[e] ?? ""}</span></label>)}</div>
        <p className="small mute">Each delivery is signed (webhook-id, webhook-timestamp, webhook-signature: HMAC-SHA256 of id.timestamp.body). Failed deliveries retry with back-off; de-duplicate by webhook-id.</p>
        <div className="row"><button className="btn sm" onClick={() => run(async () => { const r = await call("logistics_apiWebhook", { orgId, ...hook }); if (r.signingSecret) setSecret({ clientId: "webhook signing secret", clientSecret: r.signingSecret, note: r.note }); load(); }, "Webhook saved.")}>Save</button>
          {s.webhook.hasSecret && <button className="btn out sm" onClick={() => confirm("Rotate the signing secret?") && run(async () => { const r = await call("logistics_apiWebhook", { orgId, ...hook, rotateSecret: true }); setSecret({ clientId: "webhook signing secret", clientSecret: r.signingSecret, note: r.note }); }, "Signing secret rotated.")}>Rotate signing secret</button>}</div></div>
    </div>
    <div className="card"><h3>Test in sandbox</h3>
      <p className="small mute">These run through the real API with a two-minute sandbox token. Sandbox shipments move through every status automatically, one step a minute, and fire your webhooks.</p>
      <div className="row">{[["connection", "Test connection"], ["quote", "Test quote"], ["booking", "Test booking"], ["webhook", "Send test webhook"]].map(([t, l]) =>
        <button key={t} className="btn out sm" onClick={() => run(async () => setTest({ t, r: await call("logistics_apiTest", { orgId, test: t }) }))}>{l}</button>)}
        {test?.r?.body?.shipment?.shipmentId && <button className="btn out sm" onClick={() => run(async () => setTest({ t: "track", r: await call("logistics_apiTest", { orgId, test: "track", shipmentId: test.r.body.shipment.shipmentId }) }))}>Track it</button>}</div>
      {test && <pre className="mono small code">{`${test.t} → HTTP ${test.r.status}\n${JSON.stringify(test.r.body, null, 2)}`}</pre>}
      {test?.t === "quote" && test.r.status === 422 && <p className="small mute">Tip: add a site under Sites & departments; the test books from your first site to a sample address you can change in your own requests.</p>}</div>
    <div className="card"><div className="row between"><h3>Logs</h3><div className="row"><button className={`link ${tab === "requests" ? "on" : ""}`} onClick={() => setTab("requests")}>Requests</button>
      <button className={`link ${tab === "deliveries" ? "on" : ""}`} onClick={() => setTab("deliveries")}>Webhook deliveries</button><button className="link" onClick={load}>Refresh</button></div></div>
      {tab === "requests" ? <table className="tbl"><thead><tr><th>Time</th><th>Env</th><th>Request</th><th>Status</th><th>ms</th></tr></thead>
        <tbody>{s.requests.map((r: any) => <tr key={r.id}><td className="small">{when(r.at)}</td><td>{r.env}</td><td className="mono small">{r.method} {r.path}</td><td className={r.status >= 400 ? "bad" : ""}>{r.status}</td><td>{r.ms}</td></tr>)}</tbody></table>
        : <table className="tbl"><thead><tr><th>Time</th><th>Env</th><th>Event</th><th>Subject</th><th>Status</th><th>Tries</th><th /></tr></thead>
          <tbody>{s.deliveries.map((d: any) => <tr key={d.id}><td className="small">{when(d.createdAt)}</td><td>{d.env}</td><td className="mono small">{d.type}</td><td className="mono small">{d.subject}</td>
            <td className={d.status === "FAILED" ? "bad" : ""}>{d.status.toLowerCase()}{d.lastError ? <div className="small mute">{d.lastError}</div> : null}</td><td>{d.attempts}</td>
            <td><button className="link" onClick={() => run(async () => { await call("logistics_apiReplay", { orgId, eventId: d.id }); load(); }, "Sent again.")}>Resend</button></td></tr>)}</tbody></table>}
      <p className="small mute">Last 30 days: {s.usage.reduce((a: number, x: any) => a + x.calls, 0)} calls, {s.usage.reduce((a: number, x: any) => a + x.errors, 0)} errors · rate limit {s.rateLimitPerMin}/min.</p></div>
  </>;
}
