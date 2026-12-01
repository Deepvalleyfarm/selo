import { useEffect, useState } from "react";
import { call } from "../api";
import type { Ctx } from "../main";

const ago = (ms?: number | null) => (ms ? `${Math.max(0, Math.round((Date.now() - ms) / 60_000))} min ago` : "");
const TONE: Record<string, string> = { awaiting_rider: "unavailable", failed: "rejected", cancelled: "cancelled", delivered: "collected", rider_approaching: "available", ready_for_rider: "available" };

/** Delivery board (Phase 7): every delivery order's stage, the rider and how far they are, with dispatch actions. */
export function Deliveries({ orgId, branchId, perms }: Ctx) {
  const [rows, setRows] = useState<any[] | null>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => call<{ orders: any[] }>("merchant_deliveryBoard", { orgId, branchId }).then((r) => setRows(r.orders)).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); const t = setInterval(load, 20_000); return () => clearInterval(t); }, [orgId, branchId]);
  const act = async (orderId: string, action: string) => {
    const reason = action === "reassign" ? prompt("Why replace the rider? (they'll be told)") : null;
    if (action === "reassign" && !reason) return;
    setMsg(null);
    try { await call("merchant_requestRider", { orgId, orderId, action, reason }); setMsg({ ok: true, text: action === "reassign" ? "Rider replaced; the order is offered to other riders." : "Riders notified." }); load(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const active = (rows ?? []).filter((r) => !["delivered", "cancelled"].includes(r.stage));
  const done = (rows ?? []).filter((r) => ["delivered", "cancelled"].includes(r.stage));
  return <>
    <h2>Deliveries</h2>
    <p className="small mute">Riders come from the SeloNaChipa rider network. They're called so they arrive about when the food is ready; you can call one now, offer the order to more riders, or replace a rider who hasn't collected after 10 minutes.</p>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    {!rows ? <p className="mute">Loading…</p> : <>
      <table className="tbl"><thead><tr><th>Order</th><th>Branch</th><th>Stage</th><th>Rider</th><th>Food ready</th><th>To</th><th /></tr></thead>
        <tbody>{active.map((r) => <tr key={r.orderId}><td>#{r.ref}</td><td>{r.branchName ?? "—"}</td>
          <td><span className={`pill ${TONE[r.stage] ?? ""}`}>{r.stageLabel}</span>{r.dispatchAt && r.stage === "preparing" && <div className="small mute">rider call {new Date(r.dispatchAt).toLocaleTimeString("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit" })}</div>}</td>
          <td>{r.rider ? <>{r.rider.name}{r.rider.metres != null && <div className="small mute">{r.rider.metres < 1000 ? `${r.rider.metres} m` : `${(r.rider.metres / 1000).toFixed(1)} km`} away</div>}</> : "—"}</td>
          <td>{r.readyAt ? ago(r.readyAt) : r.readyBy ? `by ${new Date(r.readyBy).toLocaleTimeString("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit" })}` : "—"}</td>
          <td className="small">{r.dropoff ?? ""}{r.distanceKm ? ` · ${r.distanceKm} km` : ""}</td>
          <td>{perms.has("delivery.manage") && <div className="row">
            {r.state === "ESCROW_LOCKED" && r.kitchenStatus !== "awaiting_acceptance" && <button className="btn out sm" onClick={() => act(r.orderId, "dispatch_now")}>Call a rider now</button>}
            {r.state === "BROADCASTING" && <button className="btn out sm" onClick={() => act(r.orderId, "widen")}>Offer to more riders</button>}
            {r.state === "RIDER_ASSIGNED" && <button className="btn out sm danger" onClick={() => act(r.orderId, "reassign")}>Replace rider</button>}
          </div>}</td></tr>)}</tbody></table>
      {!active.length && <p className="mute">No deliveries in progress.</p>}
      {done.length > 0 && <><h3>Finished today</h3><table className="tbl"><tbody>{done.map((r) => <tr key={r.orderId}><td>#{r.ref}</td><td>{r.branchName}</td><td>{r.stageLabel}</td>
        <td>{r.rider?.name ?? ""}</td><td className="small">{r.proof === "delivery_code" ? "Confirmed with the customer's code" : r.proof ?? ""}{r.failedReason ? ` · ${r.failedReason}` : ""}</td></tr>)}</tbody></table></>}
    </>}
  </>;
}
