import { useEffect, useState } from "react";
import { ago, call, K, mmss, STATUS_LABEL, useNow, type Ticket } from "../api";
import type { Ctx } from "../main";

/** Live order board from kitchen tickets (instant), plus order history with money for people allowed to see it. */
export function Orders({ orgId, tickets, perms }: Ctx) {
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const act = async (t: Ticket, action: string, extra: Record<string, unknown> = {}, ok = "Saved.") => {
    setBusy(t.id + action); setMsg(null);
    try { await call("merchant_order", { orgId, orderId: t.orderId, action, ...extra }); setMsg({ ok: true, text: ok }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(null); }
  };
  const col = (s: Ticket["status"][]) => tickets.filter((t) => s.includes(t.status)).sort((a, b) => (a.placedAt ?? 0) - (b.placedAt ?? 0));
  const canProcess = perms.has("orders.process");
  return <>
    <h2>Orders</h2>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    <div className="board">
      <Column title="New" count={col(["awaiting_acceptance"]).length} tone="alert">
        {col(["awaiting_acceptance"]).map((t) => {
          const left = (t.acceptBy ?? 0) - now;
          return <Card key={t.id} t={t} now={now} badge={<span className={`timer ${left < 0 ? "late" : left < 60_000 ? "warn" : ""}`}>{left < 0 ? `late ${mmss(-left)}` : `accept in ${mmss(left)}`}</span>}>
            {canProcess && <div className="row">
              <button className="btn" disabled={!!busy} onClick={() => act(t, "accept", {}, `Accepted ${t.ref}.`)}>Accept</button>
              <button className="btn out danger" disabled={!!busy} onClick={() => { const r = prompt(`Why can't you take order ${t.ref}? The customer sees this and is refunded.`); if (r) act(t, "reject", { reason: r }, `Rejected ${t.ref}; the customer is refunded.`); }}>Reject</button>
            </div>}
          </Card>;
        })}
      </Column>
      <Column title="In the kitchen" count={col(["accepted", "preparing"]).length}>
        {col(["accepted", "preparing"]).map((t) => {
          const left = (t.readyBy ?? 0) - now;
          return <Card key={t.id} t={t} now={now} badge={<span className={`timer ${left < 0 ? "late" : ""}`}>{left < 0 ? `late ${mmss(-left)}` : `ready in ${mmss(left)}`}</span>}>
            <p className="small mute">{t.items.filter((i) => i.done).length}/{t.items.length} items done{t.packed ? " · packed" : ""}</p>
          </Card>;
        })}
      </Column>
      <Column title="Ready" count={col(["ready"]).length}>
        {col(["ready"]).map((t) => <Card key={t.id} t={t} now={now} badge={<span className="pill">{t.mode === "collection" ? "Collection" : t.rider ? `Rider: ${t.rider.name}` : "Waiting for rider"}</span>}>
          {t.mode === "collection" && canProcess && <PickupCode onSubmit={(code) => act(t, "collected", { code }, `${t.ref} collected. Payment released.`)} busy={!!busy} />}
        </Card>)}
      </Column>
    </div>
    <h3>Earlier today</h3>
    <div className="list">{col(["collected", "handed_over", "rejected", "cancelled"]).reverse().slice(0, 40).map((t) =>
      <div key={t.id} className="line"><b>{t.ref}</b><span>{t.items.map((i) => `${i.qty} × ${i.title}`).join(", ")}</span><span className={`pill ${t.status}`}>{STATUS_LABEL[t.status]}</span>
        <span className="mute small">{t.rejectReason ?? t.cancelReason ?? ""}</span><span className="mute small">{ago(t.placedAt, now)} ago</span></div>)}</div>
    {perms.has("orders.view") && <History orgId={orgId} />}
  </>;
}

function Column({ title, count, tone, children }: { title: string; count: number; tone?: string; children: React.ReactNode }) {
  return <div className={`col ${tone ?? ""}`}><h3>{title} <span className="count">{count}</span></h3>{count === 0 ? <p className="mute small">Nothing here.</p> : children}</div>;
}

export function Card({ t, now, badge, children }: { t: Ticket; now: number; badge?: React.ReactNode; children?: React.ReactNode }) {
  return <div className={`ticket ${t.escalated && t.status === "awaiting_acceptance" ? "escalated" : ""}`}>
    <div className="row between"><b className="ref">#{t.ref}</b>{badge}</div>
    <div className="small mute">{t.customer} · {t.mode === "collection" ? "Collection" : "Delivery"} · {t.branchName} · {ago(t.placedAt, now)} ago</div>
    <ul className="items">{t.items.map((i) => <li key={i.idx} className={i.done ? "done" : ""}><b>{i.qty} ×</b> {i.title}{i.mods.length ? <small> — {i.mods.join(", ")}</small> : null}</li>)}</ul>
    {t.instructions && <p className="note">Note: {t.instructions}</p>}
    {children}
  </div>;
}

function PickupCode({ onSubmit, busy }: { onSubmit: (code: string) => void; busy: boolean }) {
  const [code, setCode] = useState("");
  return <form className="row" onSubmit={(e) => { e.preventDefault(); if (code.length === 4) onSubmit(code); setCode(""); }}>
    <input className="code" inputMode="numeric" placeholder="Pickup code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))} aria-label="Customer's 4-digit pickup code" />
    <button className="btn" disabled={busy || code.length !== 4}>Hand over</button>
  </form>;
}

/** Order history with totals (refreshes every 30 s). */
function History({ orgId }: { orgId: string }) {
  const [rows, setRows] = useState<any[] | null>(null), [q, setQ] = useState(""), [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => call<{ orders: any[] }>("merchant_orders", { orgId, search: q }).then((r) => live && setRows(r.orders)).catch((e) => live && setErr(e.message));
    load(); const t = setInterval(load, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [orgId, q]);
  return <>
    <div className="row between"><h3>Today's orders</h3><input placeholder="Search order or customer" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    {err && <div className="banner err">{err}</div>}
    <table className="tbl"><thead><tr><th>Order</th><th>Time</th><th>Branch</th><th>Customer</th><th>Items</th><th>Food</th><th>Total paid</th><th>Status</th></tr></thead>
      <tbody>{(rows ?? []).map((o) => <tr key={o.orderId}><td>{o.orderId}</td><td>{o.createdAt ? new Date(o.createdAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : ""}</td>
        <td>{o.branchName}</td><td>{o.customer}</td><td>{o.items.map((i: any) => `${i.qty} × ${i.title}`).join(", ")}</td><td>{K(o.goodsNgwee)}</td><td>{K(o.totalNgwee)}</td>
        <td>{o.kitchenStatus ? o.kitchenStatus.replace("_", " ") : o.state.toLowerCase()}</td></tr>)}</tbody></table>
    {rows && !rows.length && <p className="mute small">No orders yet today.</p>}
  </>;
}
