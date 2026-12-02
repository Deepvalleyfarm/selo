import { useEffect, useState } from "react";
import { call, K } from "../api";
import type { Ctx } from "../main";

const DAY = 86_400_000;
const startOfToday = () => Date.parse(`${new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10)}T00:00:00+02:00`); // Lusaka midnight
const RANGES = { today: () => [startOfToday(), Date.now()], yesterday: () => [startOfToday() - DAY, startOfToday() - 1], week: () => [startOfToday() - 6 * DAY, Date.now()], month: () => [startOfToday() - 29 * DAY, Date.now()] } as const;
type R = keyof typeof RANGES;

/** Operations dashboard: every figure is computed on the server from the order records for the chosen period. */
export function Overview({ orgId, branchId, headOffice }: Ctx) {
  const [range, setRange] = useState<R>("today"), [d, setD] = useState<any>(null), [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const [from, to] = RANGES[range]();
    const load = () => call("merchant_dashboard", { orgId, branchId, from, to }).then((r) => live && (setD(r), setErr(null))).catch((e) => live && setErr(e.message));
    load(); const t = setInterval(load, 60_000);
    return () => { live = false; clearInterval(t); };
  }, [orgId, branchId, range]);
  const t = d?.totals;
  const max = Math.max(1, ...(d?.ordersByHour ?? [0]));
  return <>
    <div className="row between"><h2>Overview</h2>
      <div className="chips">{(Object.keys(RANGES) as R[]).map((r) => <button key={r} className={range === r ? "chip on" : "chip"} onClick={() => setRange(r)}>{{ today: "Today", yesterday: "Yesterday", week: "Last 7 days", month: "Last 30 days" }[r]}</button>)}</div></div>
    {err && <div className="banner err">{err}</div>}
    {!t ? <p className="mute">Loading…</p> : <>
      <div className="kpis">
        {[["Orders received", t.received], ["Waiting for acceptance", t.awaitingAcceptance], ["In the kitchen", t.accepted + t.preparing], ["Ready", t.ready],
          ["Completed", t.completed], ["Cancelled or rejected", t.cancelled]].map(([l, v]) => <div className="kpi" key={l}><span>{l}</span><b>{v}</b></div>)}
      </div>
      <div className="kpis">
        {[["Paid food value", K(t.grossPaidNgwee)], ["Completed food value", K(t.completedFoodNgwee)],
          ["Average acceptance", t.avgAcceptSec == null ? "—" : `${Math.round(t.avgAcceptSec)} s`], ["Average preparation", t.avgPrepMin == null ? "—" : `${t.avgPrepMin} min`],
          ["Cancellation rate", `${t.cancellationRatePct}%`]].map(([l, v]) => <div className="kpi" key={l}><span>{l}</span><b>{v}</b></div>)}
      </div>
      <p className="mute small">{d.note}</p>
      <div className="two">
        <div className="card"><h3>Orders by hour</h3><div className="hour-chart">{d.ordersByHour.map((n: number, h: number) =>
          <div key={h} title={`${h}:00 · ${n} orders`}><span style={{ height: `${(n / max) * 100}%` }} /><small>{h % 3 === 0 ? h : ""}</small></div>)}</div></div>
        <div className="card"><h3>Best sellers</h3>{d.topItems.length ? <ol className="best">{d.topItems.map((i: any) => <li key={i.title}><span>{i.title}</span><b>{i.qty}</b></li>)}</ol> : <p className="mute small">No sales yet.</p>}</div>
      </div>
      {headOffice && !branchId && d.byBranch.length > 1 && <div className="card"><h3>Branches</h3>
        <table className="tbl"><thead><tr><th>Branch</th><th>Orders</th><th>Completed</th><th>Paid food value</th><th>Avg prep</th><th>Cancellation</th></tr></thead>
          <tbody>{[...d.byBranch].sort((a: any, b: any) => b.grossPaidNgwee - a.grossPaidNgwee).map((b: any) => <tr key={b.branchId}><td>{b.name}</td><td>{b.received}</td><td>{b.completed}</td>
            <td>{K(b.grossPaidNgwee)}</td><td>{b.avgPrepMin == null ? "—" : `${b.avgPrepMin} min`}</td><td className={b.cancellationRatePct > 10 ? "bad" : ""}>{b.cancellationRatePct}%</td></tr>)}</tbody></table></div>}
    </>}
  </>;
}
