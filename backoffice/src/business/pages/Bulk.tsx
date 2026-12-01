import { useEffect, useState } from "react";
import { call, download, K, when, type Ws } from "../api";
import { Msg, useMsg } from "../components";

const TEMPLATE = "receiver_name,receiver_phone,address,neighbourhood,city,lat,lng,weight_band,description,reference,instructions\n" +
  "Mutale Phiri,0955123456,\"Plot 12, Leopards Hill Rd\",Kabulonga,Lusaka,,,1–2 kg,Signed contract,INV-1001,Ask for reception\n";

/** Bulk booking: template → upload → checked preview with prices → book the valid rows once → one payment or on account. */
export function Bulk({ orgId, detail }: Ws) {
  const [csv, setCsv] = useState(""), [pv, setPv] = useState<any>(null), [res, setRes] = useState<any>(null), [batches, setBatches] = useState<any[]>([]);
  const [opts, setOpts] = useState({ siteId: detail.sites[0]?.id ?? "", departmentId: "", payment: "mobile_money", wallet: "", dups: false });
  const { m, run } = useMsg();
  const loadBatches = () => call<any>("logistics_batches", { orgId }).then((r) => setBatches(r.batches)).catch(() => undefined);
  useEffect(() => { loadBatches(); }, [orgId]);
  return <>
    <h2>Bulk booking</h2>
    <Msg m={m} />
    <div className="card stack">
      <p>Download the template, fill one row per shipment (lat/lng, or a neighbourhood and city we know), then upload it. Nothing is booked until you confirm.</p>
      <div className="row"><button className="btn out sm" onClick={() => download("selonachipa-bulk-template.csv", TEMPLATE)}>Download template</button>
        <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setCsv(await f.text()); setPv(null); setRes(null); } }} /></div>
      <div className="grid3">
        <label>Collect from<select value={opts.siteId} onChange={(e) => setOpts({ ...opts, siteId: e.target.value })}>{detail.sites.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        {detail.departments.length > 0 && <label>Department<select value={opts.departmentId} onChange={(e) => setOpts({ ...opts, departmentId: e.target.value })}><option value="">—</option>{detail.departments.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
      </div>
      <button className="btn" disabled={!csv || !opts.siteId} onClick={() => run(async () => setPv(await call("logistics_bulkPreview", { orgId, csv, siteId: opts.siteId, departmentId: opts.departmentId || undefined })))}>Check the file</button>
      {!detail.sites.length && <p className="bad small">Add a site first (Sites & departments) — bulk shipments are collected from a site.</p>}
    </div>
    {pv && <div className="card">
      <h3>{pv.valid} ready · {pv.invalid} with problems · {pv.duplicates} possible duplicates · total {K(pv.totalNgwee)}</h3>
      <div className="scroll"><table className="tbl"><thead><tr><th>Line</th><th>Receiver</th><th>To</th><th>Weight</th><th>Ref</th><th>Price</th><th>Check</th></tr></thead>
        <tbody>{pv.rows.map((r: any) => <tr key={r.line}><td>{r.line}</td><td>{r.receiver}</td><td>{r.to}{r.approximate ? <span className="mute small"> (area centre)</span> : ""}</td><td>{r.weightBand}</td><td>{r.reference}</td>
          <td>{r.totalNgwee ? K(r.totalNgwee) : "—"}</td><td className={r.ok ? "" : "bad"}>{r.ok ? (r.duplicateOf ? `same as line ${r.duplicateOf}` : "OK") : r.issues.join("; ")}</td></tr>)}</tbody></table></div>
      <div className="grid3">
        <label>Payment<select value={opts.payment} onChange={(e) => setOpts({ ...opts, payment: e.target.value })}><option value="mobile_money">One mobile money payment</option><option value="account">On account</option></select></label>
        {opts.payment === "mobile_money" && <label>Pay from<input inputMode="tel" value={opts.wallet} onChange={(e) => setOpts({ ...opts, wallet: e.target.value })} /></label>}
        {pv.duplicates > 0 && <label className="inline"><input type="checkbox" checked={opts.dups} onChange={(e) => setOpts({ ...opts, dups: e.target.checked })} /> Also book the duplicate lines</label>}
      </div>
      <button className="btn" disabled={!pv.valid} onClick={() => run(async () => { const r = await call<any>("logistics_bulkConfirm", { orgId, batchId: pv.batchId, payment: opts.payment, walletMsisdn: opts.wallet, includeDuplicates: opts.dups }); setRes(r); loadBatches(); })}>
        Book {pv.valid - (opts.dups ? 0 : pv.duplicates)} shipments</button>
      {res && <div className={`banner ${res.booked ? "ok" : "err"}`}>{res.booked} booked{res.results.some((x: any) => x.error) ? `; not booked: ${res.results.filter((x: any) => x.error).map((x: any) => `line ${x.line} (${x.error})`).join(", ")}` : ""}.
        {res.reference ? ` Approve the mobile money prompt for ${K(res.payableNgwee)} to send them all for collection.` : ""}</div>}
    </div>}
    <h3>Recent batches</h3>
    <table className="tbl"><tbody>{batches.map((b) => <tr key={b.batchId}><td>{when(b.createdAt)}</td><td>{b.shipments} of {b.rows} rows booked</td><td>{K(b.payableNgwee)}</td><td>{b.payment ?? ""}</td><td>{b.status.replace(/_/g, " ")}</td>
      <td>{b.status === "awaiting_payment" && <button className="btn out sm" onClick={() => { const w = prompt("Pay from which mobile money number?"); if (w) run(() => call("logistics_bulkRetryPayment", { orgId, batchId: b.batchId, walletMsisdn: w }), "Payment prompt sent."); }}>Pay again</button>}</td></tr>)}</tbody></table>
  </>;
}
