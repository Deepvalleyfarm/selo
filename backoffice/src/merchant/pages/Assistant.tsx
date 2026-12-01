import { useEffect, useState } from "react";
import { call, K } from "../api";
import type { Ctx } from "../main";

const EXAMPLES = ["How much did we sell today?", "Which meals sold the most?", "Which branch performed best?", "What is our average preparation time?",
  "How many orders were cancelled and why?", "How much commission did SeloNaChipa charge?", "Which orders are awaiting settlement?", "Which hours are busiest?"];

/** AI Restaurant Assistant (Phase 7): insights from your real data, and answers to questions — only from data you may see. */
export function Assistant({ orgId, branchId }: Ctx) {
  const [period, setPeriod] = useState("7d"), [d, setD] = useState<any>(null), [q, setQ] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const [history, setHistory] = useState<{ q: string; a: any }[]>([]);
  useEffect(() => { setD(null); call("merchant_assistant", { orgId, branchId, period }).then(setD).catch((e) => setErr(e.message)); }, [orgId, branchId, period]);
  const ask = async (question: string) => {
    if (!question.trim()) return;
    setBusy(true); setErr(null);
    try { const r = await call<any>("merchant_assistant", { orgId, branchId, period, question }); setD(r); setHistory([{ q: question, a: r.answer }, ...history]); setQ(""); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const t = d?.facts?.totals;
  return <>
    <div className="row between"><h2>Assistant</h2>
      <div className="chips">{[["today", "Today"], ["7d", "Last 7 days"], ["30d", "Last 30 days"]].map(([k, l]) => <button key={k} className={period === k ? "chip on" : "chip"} onClick={() => setPeriod(k)}>{l}</button>)}</div></div>
    {err && <div className="banner err">{err}</div>}
    {!d ? <p className="mute">Reading your figures…</p> : <>
      <p className="small mute">Scope: {d.facts.scope} · {d.facts.period.from} to {d.facts.period.to}{d.facts.moneyVisible ? "" : " · financial figures need finance access"}</p>
      <div className="kpis">{[["Orders", t.orders], ["Completed", t.completed], ["Cancelled", `${t.cancelled} (${t.cancellationRatePct}%)`], ["Food sales", d.facts.moneyVisible ? K(t.foodSalesNgwee) : "—"],
        ["Avg preparation", t.avgPrepMin == null ? "—" : `${t.avgPrepMin} min`], ["Avg acceptance", t.avgAcceptSec == null ? "—" : `${Math.round(t.avgAcceptSec)} s`]].map(([l, v]) => <div className="kpi" key={l}><span>{l}</span><b>{v}</b></div>)}</div>
      <div className="card"><h3>Insights</h3>
        {d.insights.map((i: any, n: number) => <div key={n} className={`banner ${i.kind === "warning" ? "err" : i.kind === "recommendation" ? "" : "ok"}`} style={i.kind === "recommendation" ? { background: "var(--chip)" } : undefined}>
          <span className="small">{i.kind === "fact" ? "Actual" : i.kind === "warning" ? "Needs attention" : "Recommendation"}</span><div><b>{i.title}</b> — {i.detail}</div></div>)}</div>
      <div className="card"><h3>Ask</h3>
        <div className="row"><input className="grow" value={q} maxLength={400} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask(q)} placeholder="Ask about your sales, menu, branches, preparation or settlements" />
          <button className="btn" disabled={busy || !q.trim()} onClick={() => ask(q)}>{busy ? "Thinking…" : "Ask"}</button></div>
        <div className="chips">{EXAMPLES.map((x) => <button key={x} className="chip" onClick={() => ask(x)} disabled={busy}>{x}</button>)}</div>
        {history.map((h, n) => <div key={n} className="card"><p><b>{h.q}</b></p><p>{h.a?.text}</p>
          {h.a?.figures?.length > 0 && <table className="tbl money"><tbody>{h.a.figures.map((f: any, i: number) => <tr key={i}><td>{f.label}</td><td>{f.value}</td></tr>)}</tbody></table>}
          {h.a?.recommendations?.length > 0 && <><p className="small"><b>Recommendations (advice, not figures):</b></p><ul>{h.a.recommendations.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul></>}
          {h.a?.forecast && <p className="small"><b>Estimate:</b> {h.a.forecast}</p>}</div>)}
        <p className="small mute">Answers come only from your restaurant's records that you're allowed to see. Figures are actual; recommendations and estimates are labelled.</p></div>
    </>}
  </>;
}
