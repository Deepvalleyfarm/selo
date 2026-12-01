import { useEffect, useState } from "react";
import { call } from "../api";
import type { Ctx } from "../main";

const TYPES: [string, string, boolean][] = [["sales", "Sales", true], ["branches", "Branches", false], ["products", "Products", false], ["combos", "Meal combinations", false],
  ["payments", "Payment methods", true], ["cancellations", "Cancellations", false], ["refunds", "Refunds", true], ["commission", "Commission", true], ["settlements", "Settlements", true],
  ["prep", "Preparation time", false], ["delivery", "Delivery", false], ["staff", "Staff", false]];
const DAY = 86_400_000;
const day = (ms: number) => new Date(ms + 2 * 3_600_000).toISOString().slice(0, 10);

/** Reports (§19): the same definitions as Sales & reconciliation; filter by brand, branch, staff, date and product; CSV. */
export function Reports({ orgId, branchId, detail, perms }: Ctx) {
  const [type, setType] = useState("sales"), [from, setFrom] = useState(day(Date.now() - 6 * DAY)), [to, setTo] = useState(day(Date.now())), [bucket, setBucket] = useState("day");
  const [brandId, setBrandId] = useState(""), [staffUid, setStaffUid] = useState(""), [product, setProduct] = useState(""), [r, setR] = useState<any>(null), [err, setErr] = useState<string | null>(null);
  const money = perms.has("finance.view");
  const args = () => ({ orgId, type, branchId, brandId: brandId || undefined, staffUid: staffUid || undefined, product: product || undefined, bucket,
    from: Date.parse(`${from}T00:00:00+02:00`), to: Date.parse(`${to}T23:59:59+02:00`) });
  const load = () => { setErr(null); setR(null); call("merchant_report", args()).then(setR).catch((e) => setErr(e.message)); };
  useEffect(load, [orgId, branchId, type, bucket]);
  const csv = async () => { try { const x = await call<any>("merchant_report", { ...args(), csv: true });
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + x.csv], { type: "text/csv" })); a.download = x.filename; a.click(); } catch (e) { setErr((e as Error).message); } };
  return <>
    <h2 className="noprint">Reports</h2>
    <div className="chips noprint">{TYPES.filter(([, , m]) => money || !m).map(([k, l]) => <button key={k} className={type === k ? "chip on" : "chip"} onClick={() => setType(k)}>{l}</button>)}</div>
    <div className="card noprint"><div className="grid3">
      <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      {type === "sales" && <label>Group by<select value={bucket} onChange={(e) => setBucket(e.target.value)}><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></select></label>}
      {detail.brands.length > 1 && <label>Brand<select value={brandId} onChange={(e) => setBrandId(e.target.value)}><option value="">All brands</option>{detail.brands.map((b) => <option key={b.brandId} value={b.brandId}>{b.name}</option>)}</select></label>}
      <label>Staff member<select value={staffUid} onChange={(e) => setStaffUid(e.target.value)}><option value="">Everyone</option>{(r?.filters?.staff ?? []).map((s: any) => <option key={s.uid} value={s.uid}>{s.name}</option>)}</select></label>
      <label>Product<input value={product} onChange={(e) => setProduct(e.target.value)} placeholder="Name contains…" /></label>
    </div><div className="row"><button className="btn" onClick={load}>Run report</button><button className="btn out sm" onClick={csv}>Download CSV (Excel)</button><button className="btn out sm" onClick={() => print()}>Print / Save as PDF</button></div></div>
    {err && <div className="banner err">{err}</div>}
    {!r ? !err && <p className="mute">Loading…</p> : <>
      <h3>{r.label} · {day(r.from)} to {day(r.to)} · {r.orders} orders</h3>
      {r.note && <p className="small mute">{r.note}</p>}
      <div className="scroll"><table className="tbl"><thead><tr>{r.columns.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{r.rows.map((row: any[], i: number) => <tr key={i}>{row.map((v, j) => <td key={j}>{typeof v === "number" && r.columns[j].includes("(K)") ? v.toFixed(2) : v}</td>)}</tr>)}
          {r.totals && <tr className="total">{r.totals.map((v: any, j: number) => <td key={j}><b>{typeof v === "number" && r.columns[j].includes("(K)") ? v.toFixed(2) : v}</b></td>)}</tr>}</tbody></table></div>
      {!r.rows.length && <p className="mute">Nothing in this period.</p>}
    </>}
  </>;
}
