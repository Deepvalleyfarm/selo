import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { callAdmin } from "../lib/data";
import { km, when } from "../lib/format";
import { Kpi, Page, Panel, StatePill, Table } from "../lib/ui";

/**
 * Overview — one server-side summary (functions/src/dashboard/admin.ts → admin_dashboard): marketplace and restaurant
 * orders, parcels and business logistics, work queues, and every configured country. Money is shown per currency and
 * never added across currencies. Refreshes every minute.
 */
const STATES = ["ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE", "DELIVERED", "COMPLETED", "PAYOUT_PENDING_RETRY", "REFUNDED"];
const money = (m: Record<string, number> | undefined) => { const e = Object.entries(m ?? {}).filter(([, v]) => v); return e.length ? e.map(([c, v]) => km(v, c)).join(" · ") : km(0, "ZMW"); };

export default function Overview() {
  const [days, setDays] = useState(1), [country, setCountry] = useState("");
  const [d, setD] = useState<any>(null), [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => callAdmin("admin_dashboard", { days, country: country || null }).then((r) => { if (live) { setD(r); setErr(""); } }).catch((e) => live && setErr(e.message));
    load(); const t = setInterval(load, 60_000);
    return () => { live = false; clearInterval(t); };
  }, [days, country]);
  const o = d?.orders, p = d?.parcels, q = d?.queues ?? {};
  const byState = STATES.map((s) => [s, o?.byState?.[s] ?? 0] as const).filter(([s, n]) => n || !["AWAITING_DELIVERY_CODE", "COMPLETED"].includes(s));
  const max = Math.max(1, ...byState.map(([, n]) => n));
  const series: any[] = d?.series ?? [], smax = Math.max(1, ...series.map((x) => x.orders + x.parcels));
  const period = days === 1 ? "last 24 hours" : `${days} days`;
  const countryName = d?.countries?.find((c: any) => c.code === country)?.name;
  return <Page title="Overview" sub={`${new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · ${countryName ?? "all countries"}${d ? ` · updated ${new Date(d.generatedAtMs).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : ""}`}
    right={<div className="row">
      <select value={country} onChange={(e) => setCountry(e.target.value)}><option value="">All countries</option>
        {(d?.countries ?? []).filter((c: any) => c.status !== "planning" || c.orders || c.parcels).map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}</select>
      <div className="seg">{[[1, "Today"], [7, "7 days"], [30, "30 days"], [90, "90 days"]].map(([n, l]) =>
        <button key={n} className={days === n ? "on" : ""} onClick={() => setDays(n as number)}>{l}</button>)}</div></div>}>
    {err && <div className="banner err">{err}</div>}
    {d?.truncated && <div className="banner">This window has more than 20,000 orders or parcels; figures cover the most recent 20,000. Use a shorter window or Reports.</div>}
    {!d && !err ? <div className="empty">Loading…</div> : d && <>
      <div className="kpis">
        <Kpi label={`Sales · ${period}`} value={money(o.gmv)} note={`${o.sales} paid orders · ${o.restaurant} restaurant`} tone="up" />
        <Kpi label="Held in escrow" value={money(o.held)} note={`${o.open} open orders`} tone="wn" />
        <Kpi label={`Parcels · ${period}`} value={p.paid} note={`${money(p.revenue)} · ${p.business} business · ${p.intertown} inter-town`} tone="up" />
        <Kpi label="Delivery success" value={p.successPct == null ? "—" : `${p.successPct}%`} note={`${p.delivered} delivered · ${p.failed} failed`} tone={p.successPct != null && p.successPct < 90 ? "dn" : "up"} />
        <Kpi label="Riders online" value={q.ridersOnline} note="live presence" tone="up" />
      </div>
      <div className="kpis">
        <Kpi label="Payouts to retry" value={q.payoutsRetry + q.payoutsEscalated} note={q.payoutsEscalated ? `${q.payoutsEscalated} escalated: need you` : "auto-retrying"} tone="dn" />
        <Kpi label="KYC queue" value={q.kycPending} note="waiting for review" tone="wn" />
        <Kpi label="Open disputes" value={q.disputesOpen} note="orders" tone="wn" />
        <Kpi label="Logistics" value={q.accountsPending + q.claimsOpen} note={`${q.accountsPending} accounts to review · ${q.claimsOpen} claims`} tone="wn" />
        <Kpi label="Social Fund claims" value={q.fundClaims} note="pending" tone="wn" />
      </div>
      <div className="cols">
        <Panel title={`Activity per day · ${series.length} day${series.length === 1 ? "" : "s"}`}>
          <div className="hbars">{series.map((x) => <div className="hb" key={x.day} title={`${x.orders} orders, ${x.parcels} parcels · ${money(x.gmv)}`}>
            <span>{new Date(`${x.day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short" })}</span>
            <span className="t"><i style={{ width: `${((x.orders + x.parcels) / smax) * 100}%`, background: x.orders + x.parcels ? `linear-gradient(90deg, var(--ink, #111) 0 ${(x.orders / (x.orders + x.parcels)) * 100}%, #10B981 0 100%)` : undefined }} /></span><b>{x.orders + x.parcels}</b></div>)}</div>
          <p className="mute small">Dark: orders · green: parcels. Hover a day for its sales.</p>
        </Panel>
        <Panel title="Orders by state">
          <div className="hbars">{byState.map(([s, n]) => <div className="hb" key={s}><span>{s.replace(/_/g, " ")}</span>
            <span className="t"><i style={{ width: `${(n / max) * 100}%`, background: s === "DELIVERED" || s === "COMPLETED" ? "#10B981" : s === "PAYOUT_PENDING_RETRY" ? "#CC0023" : s === "BROADCASTING" ? "#F59E0B" : undefined }} /></span><b>{n}</b></div>)}</div>
        </Panel>
      </div>
      <Panel title="Countries" right={<Link className="link" to="/franchise">Configure</Link>}>
        <Table<any> rows={(d.countries ?? []).map((c: any) => ({ ...c, id: c.code }))} empty="No countries configured." cols={[
          { h: "Country", r: (c) => <b>{c.name}</b> }, { h: "Status", r: (c) => <StatePill s={String(c.status).toUpperCase()} /> }, { h: "Currency", r: (c) => c.currency },
          { h: `Orders · ${period}`, r: (c) => c.orders }, { h: `Parcels · ${period}`, r: (c) => c.parcels },
          { h: "", r: (c) => c.orders + c.parcels ? <button className="link" onClick={() => setCountry(c.code)}>Show only</button> : null }]} />
      </Panel>
      <div className="cols">
        <Panel title="Payout retry queue" right={<Link className="link" to="/payouts">Open monitor</Link>}>
          <Table<any> rows={d.payouts} empty="No failed payouts. Every leg has been paid." cols={[
            { h: "Reference", r: (x) => <span className="mono">{x.ref}</span> }, { h: "Leg", r: (x) => x.leg }, { h: "Amount", r: (x) => km(x.amountNgwee, x.currency) },
            { h: "Error", r: (x) => x.lastError ?? "—" }, { h: "Attempts", r: (x) => `${x.attempts} · next ${when(x.nextAttemptAt)}` }, { h: "Status", r: (x) => <StatePill s={x.status} /> }]} />
        </Panel>
        <Panel title="KYC queue" right={<Link className="link" to="/kyc">Review all {q.kycPending}</Link>}>
          <Table<any> rows={d.kyc.map((x: any) => ({ ...x, id: x.uid }))} empty="No applications waiting." cols={[
            { h: "Applicant", r: (x) => x.name ?? x.uid }, { h: "Role", r: (x) => x.role }, { h: "Where", r: (x) => `${x.city ?? "—"} · ${x.countryCode}` },
            { h: "Documents", r: (x) => (x.documents ?? []).join(" · ") }, { h: "Submitted", r: (x) => when(x.submittedAt) }]} />
        </Panel>
      </div>
    </>}
  </Page>;
}
