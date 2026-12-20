import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { when } from "../lib/format";
import { useSession } from "../lib/session";
import { Drawer, Page, Panel, StatePill, Table, useAction } from "../lib/ui";

/**
 * Delivery promotion codes (e.g. SELOTEST1: the customer pays K1 for delivery at any distance; the rider is credited
 * exactly K1 after a confirmed delivery). No expiry: a promotion runs until a Super Admin switches it off. Finance can
 * view usage and reconciliation; only Super Admins create, edit, switch on or off.
 */
const K = (n: number) => `K ${((n ?? 0) / 100).toFixed(2)}`;

export default function DeliveryPromos() {
  const { admin } = useSession();
  const role = admin?.role ?? "";
  const canView = ["super_admin", "finance"].includes(role), canEdit = role === "super_admin";
  const [data, setData] = useState<{ promos: any[]; failures: any[]; preset: any } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_deliveryPromos", {}).then(setData).catch(() => setData({ promos: [], failures: [], preset: null }));
  useEffect(() => { if (canView) load(); }, [canView]);
  if (!canView) return <Page title="Delivery promotions"><Panel><p>Only Super Admins and finance can see this page.</p></Panel></Page>;
  const has1 = data?.promos.some((p) => p.code === "SELOTEST1");
  const save = async (body: Record<string, unknown>, ok: string) => { if (await run("admin_deliveryPromo_save", body, ok)) { setEdit(null); load(); } };
  return <Page title="Delivery promotions" sub="Fixed delivery-fee codes customers enter at checkout · no expiry · Super Admin controls">
    <Msg />
    {canEdit && !has1 && data && <Panel title="Permanent K1 Delivery Test Promotion">
      <p>Code <code>SELOTEST1</code>: the customer pays K1.00 for delivery whatever the distance; the rider is credited exactly K1.00 when the delivery is confirmed with the customer's code. No expiry; no limits until you set them.</p>
      <button className="btn" disabled={busy} onClick={() => confirm("Create and switch on SELOTEST1 (K1 delivery, no expiry) in production?") && save({ preset: "SELOTEST1", code: "SELOTEST1" }, "SELOTEST1 is on.")}>Create SELOTEST1</button>
    </Panel>}
    <Panel title="Promotions" right={canEdit ? <button className="btn out" onClick={() => setEdit({ code: "", name: "", customerDeliveryNgwee: 100, active: true, maxRedemptions: null, maxPerBuyer: null, isNew: true })}>New code</button> : null}>
      <Table<any> rows={(data?.promos ?? []).map((p) => ({ id: p.code, ...p }))} empty="No delivery promotions yet." cols={[
        { h: "Code", r: (p) => <code>{p.code}</code> }, { h: "Name", r: (p) => p.name },
        { h: "Customer pays", r: (p) => K(p.customerDeliveryNgwee) }, { h: "Rider credited", r: (p) => K(p.riderCreditNgwee) },
        { h: "Status", r: (p) => <StatePill s={p.active ? "ACTIVE" : "OFF"} /> }, { h: "Expiry", r: () => "None" },
        { h: "Used", r: (p) => `${p.redemptions ?? 0}${p.maxRedemptions ? ` / ${p.maxRedemptions}` : ""}` },
        { h: "Per customer", r: (p) => p.maxPerBuyer ?? "No limit" }, { h: "Last used", r: (p) => when(p.lastRedeemedAt) },
        { h: "", r: (p) => <span style={{ display: "flex", gap: 6 }}>
          <button className="btn out" onClick={() => setOpen(p.code)}>Usage & reconciliation</button>
          {canEdit && <button className="btn out" onClick={() => setEdit(p)}>Edit</button>}
          {canEdit && <button className={`btn ${p.active ? "red" : "ok"}`} disabled={busy}
            onClick={() => confirm(`${p.active ? "Switch off" : "Switch on"} ${p.code}?`) && save({ code: p.code, active: !p.active }, `${p.code} is ${p.active ? "off" : "on"}.`)}>{p.active ? "Switch off" : "Switch on"}</button>}
        </span> }]} />
    </Panel>
    <Panel title="Codes that couldn't be applied">
      <Table<any> rows={data?.failures ?? []} empty="None." cols={[{ h: "When", r: (f) => when(f.at) }, { h: "Code", r: (f) => <code>{f.code}</code> },
        { h: "Stage", r: (f) => f.stage === "quote" ? "Checkout" : "Order" }, { h: "Reason", r: (f) => f.reason }, { h: "Customer", r: (f) => String(f.uid ?? "").slice(0, 10) }]} />
    </Panel>
    {open && <Report code={open} onClose={() => setOpen(null)} />}
    {edit && <Drawer title={edit.isNew ? "New delivery promotion" : `Edit ${edit.code}`} onClose={() => setEdit(null)}>
      <EditForm p={edit} busy={busy} onSave={(b) => save(b, "Saved.")} />
    </Drawer>}
  </Page>;
}

function EditForm({ p, busy, onSave }: { p: any; busy: boolean; onSave: (b: Record<string, unknown>) => void }) {
  const [f, setF] = useState({ code: p.code, name: p.name, fee: ((p.customerDeliveryNgwee ?? 100) / 100).toFixed(2), max: p.maxRedemptions ?? "", per: p.maxPerBuyer ?? "", active: p.active !== false });
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  return <div className="form">
    <label>Code<input value={f.code} disabled={!p.isNew} onChange={(e) => set("code", e.target.value.toUpperCase())} placeholder="SELOTEST1" /></label>
    <label>Name<input value={f.name} onChange={(e) => set("name", e.target.value)} /></label>
    <label>Delivery fee the customer pays (K)<input inputMode="decimal" value={f.fee} onChange={(e) => set("fee", e.target.value)} /></label>
    <p className="mute">The rider is credited exactly this amount after a confirmed delivery. The seller's proceeds and commission don't change.</p>
    <label>Total redemption limit (empty = no limit)<input inputMode="numeric" value={f.max} onChange={(e) => set("max", e.target.value)} /></label>
    <label>Limit per customer (empty = no limit)<input inputMode="numeric" value={f.per} onChange={(e) => set("per", e.target.value)} /></label>
    <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} /> On</label>
    <p className="mute">No expiry date: the promotion runs until it is switched off.</p>
    <button className="btn" disabled={busy} onClick={() => onSave({ code: f.code, name: f.name, customerDeliveryNgwee: Math.round(Number(f.fee) * 100),
      maxRedemptions: f.max === "" ? null : Number(f.max), maxPerBuyer: f.per === "" ? null : Number(f.per), active: f.active })}>Save</button>
  </div>;
}

function Report({ code, onClose }: { code: string; onClose: () => void }) {
  const [r, setR] = useState<any | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { callAdmin("admin_deliveryPromo_report", { code }).then(setR).catch((e) => setErr((e as Error).message)); }, [code]);
  const exportCsv = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" })); a.download = `${code}-reconciliation.csv`; a.click(); };
  return <Drawer title={`${code} · usage & reconciliation`} onClose={onClose}>
    {err && <div className="banner err">{err}</div>}
    {!r && !err && <p>Loading…</p>}
    {r && <>
      <div className="kpis">
        {[["Orders", r.totals.orders], ["Delivered", r.totals.delivered], ["Delivery paid", K(r.totals.deliveryPaidNgwee)], ["Rider credited", K(r.totals.riderCreditedNgwee)], ["Mismatches", r.totals.mismatches]].map(([l, v]) =>
          <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}
      </div>
      <button className="btn out" onClick={exportCsv} disabled={!r.rows.length}>Export CSV</button>
      <div style={{ overflowX: "auto" }}><Table<any> rows={r.rows.map((x: any) => ({ id: x.orderId, ...x }))} empty="Not used yet." cols={[
        { h: "Order", r: (x) => <code>{x.orderId}</code> }, { h: "When", r: (x) => when(x.at) }, { h: "State", r: (x) => <StatePill s={x.state} /> },
        { h: "Distance", r: (x) => x.distanceKm != null ? `${x.distanceKm} km` : "—" }, { h: "Normal fee", r: (x) => K(x.normalDeliveryNgwee) },
        { h: "Paid for delivery", r: (x) => K(x.deliveryPaidNgwee) }, { h: "Rider credited", r: (x) => K(x.riderCreditedNgwee) },
        { h: "Result", r: (x) => <StatePill s={x.riderCredits > 1 ? "DUPLICATE" : x.status} /> }, { h: "Payment ref", r: (x) => x.paymentRef ?? "—" },
        { h: "Ledger entry", r: (x) => x.ledgerEntryIds.join(", ") || "—" }]} /></div>
    </>}
  </Drawer>;
}
