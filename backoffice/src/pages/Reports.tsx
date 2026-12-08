import { useState } from "react";
import { callAdmin } from "../lib/data";
import { download, toCsv } from "../lib/format";
import { Page, Panel } from "../lib/ui";

/**
 * Reports — CSV exports built on the server (functions/src/dashboard/admin.ts → admin_reportRows), for a chosen window
 * and country. Amounts are in minor units of the row's currency (ngwee for Zambia). Up to 10,000 rows per export.
 */
const REPORTS: [string, string, string][] = [
  ["orders", "Orders", "Marketplace and restaurant orders: country, currency, state, seller, rider and fee breakdown"],
  ["parcels", "Parcels", "Every parcel: status, fees (delivery, service, insurance), contract savings, returns and recurring links"],
  ["logistics", "Business shipments", "Parcels booked by corporate and courier accounts, with their references"],
  ["claims", "Logistics claims", "Claims made in the window: type, amount claimed, cap, approved and how it was settled"],
  ["riders", "Rider performance", "Per rider: country, deliveries, available balance, Social Fund and tier (all time)"],
  ["social_fund", "Social Fund statement", "Ring-fenced balances per rider (never merged with revenue)"],
];

export default function Reports() {
  const [days, setDays] = useState(30), [country, setCountry] = useState(""), [busy, setBusy] = useState(""), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (id: string, name: string) => {
    setBusy(id); setMsg(null);
    try {
      const r: any = await callAdmin("admin_reportRows", { report: id, days, country: country || null });
      if (!r.rows?.length) { setMsg({ ok: true, text: `${name}: nothing in this window.` }); return; }
      download(`${id}-${country || "all"}-${days}d-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(r.rows));
      setMsg({ ok: true, text: `${name}: ${r.rows.length} rows exported.${r.truncated ? " Capped at 10,000: use a shorter window." : ""}` });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(""); }
  };
  return <Page title="Reports" sub="CSV exports built on the server for the chosen window and country"
    right={<div className="row"><input placeholder="Country (e.g. ZM)" maxLength={2} style={{ width: 120 }} value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} />
      <div className="seg">{[7, 30, 90].map((n) => <button key={n} className={days === n ? "on" : ""} onClick={() => setDays(n)}>{n} days</button>)}</div></div>}>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    {REPORTS.map(([id, name, desc]) => <Panel key={id} title={name} right={<button className="btn out" disabled={!!busy || (!!country && country.length !== 2)} onClick={() => run(id, name)}>{busy === id ? "Building…" : "Export CSV"}</button>}>
      <p style={{ margin: 0, color: "var(--mute)" }}>{desc}</p></Panel>)}
    <p className="mute">Amounts are whole minor units of each row's currency (ngwee in Zambia). Restaurant statements, Growth Network, franchise commissions and the consolidated multi-currency report have their own pages.</p>
  </Page>;
}
