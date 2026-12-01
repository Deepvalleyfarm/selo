import { useEffect, useMemo, useRef, useState } from "react";
import { call, mmss, useNow, type Ticket } from "../api";
import type { Ctx } from "../main";

/**
 * Kitchen display: accepted and preparing orders as large touch cards, filtered by station. Cooks tick items at their
 * station; the packing station checks the bag; Ready unlocks only when every station and packing are done.
 * No prices or totals appear here. A chime sounds when an order reaches the kitchen.
 */
export function Kitchen({ orgId, tickets, detail, branchId }: Ctx) {
  const now = useNow();
  const stations = useMemo(() => {
    const bs = branchId ? detail.branches.filter((b) => b.branchId === branchId) : detail.branches;
    return [...new Set(bs.flatMap((b) => b.stations?.length ? b.stations : ["Kitchen"]))];
  }, [detail, branchId]);
  const [station, setStation] = useState<string>("all");
  const [err, setErr] = useState<string | null>(null), [pending, setPending] = useState<Set<string>>(new Set());
  const active = tickets.filter((t) => t.status === "accepted" || t.status === "preparing").sort((a, b) => (a.acceptedAt ?? 0) - (b.acceptedAt ?? 0));
  const shown = station === "all" ? active : station === "packing" ? active.filter((t) => t.items.every((i) => i.done)) : active.filter((t) => t.items.some((i) => i.station === station && !i.done));
  const ready = tickets.filter((t) => t.status === "ready").sort((a, b) => (b.readyAt ?? 0) - (a.readyAt ?? 0)).slice(0, 8);
  // chime once for each order that newly arrives in the kitchen
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids = new Set(active.map((t) => t.id));
    if (seen.current && [...ids].some((id) => !seen.current!.has(id))) chime();
    seen.current = ids;
  }, [active.map((t) => t.id).join()]);
  const act = async (t: Ticket, action: string, extra: Record<string, unknown> = {}) => {
    const key = `${t.id}:${action}:${JSON.stringify(extra)}`;
    setPending((p) => new Set(p).add(key)); setErr(null);
    try { await call("merchant_order", { orgId, orderId: t.orderId, action, ...extra }); }
    catch (e) { setErr(`#${t.ref}: ${(e as Error).message}`); }
    finally { setPending((p) => { const n = new Set(p); n.delete(key); return n; }); }
  };
  const full = () => document.documentElement.requestFullscreen?.().catch(() => undefined);
  return <div className="kds">
    <div className="row between">
      <div className="chips">
        <button className={station === "all" ? "chip on" : "chip"} onClick={() => setStation("all")}>All ({active.length})</button>
        {stations.map((s) => <button key={s} className={station === s ? "chip on" : "chip"} onClick={() => setStation(s)}>{s} ({active.filter((t) => t.items.some((i) => i.station === s && !i.done)).length})</button>)}
        <button className={station === "packing" ? "chip on" : "chip"} onClick={() => setStation("packing")}>Packing ({active.filter((t) => t.items.every((i) => i.done)).length})</button>
      </div>
      <button className="btn out sm" onClick={full}>Full screen</button>
    </div>
    {err && <div className="banner err">{err}</div>}
    {!shown.length && <p className="empty">No orders for {station === "all" ? "the kitchen" : station} right now.</p>}
    <div className="kds-grid">
      {shown.map((t) => {
        const since = now - (t.acceptedAt ?? now), left = (t.readyBy ?? now) - now, late = left < 0;
        const allDone = t.items.every((i) => i.done);
        const busy = (a: string) => [...pending].some((k) => k.startsWith(`${t.id}:${a}`));
        return <div key={t.id} className={`kcard ${late ? "late" : left < 3 * 60_000 ? "warn" : ""}`}>
          <div className="row between"><b className="ref">#{t.ref}</b><span className="ktime">{mmss(since)}</span></div>
          <div className="small">{t.mode === "collection" ? "COLLECTION" : "DELIVERY"} · {t.customer}{late ? <b className="lateword"> · LATE {mmss(-left)}</b> : <> · due in {mmss(left)}</>}</div>
          <ul className="kitems">{t.items.map((i) => {
            const mine = station === "all" || station === "packing" || i.station === station;
            return <li key={i.idx} className={`${i.done ? "done" : ""} ${mine ? "" : "dim"}`}>
              <button className="tick" disabled={busy("item")} onClick={() => act(t, "item", { idx: i.idx, done: !i.done })} aria-label={i.done ? `Undo ${i.title}` : `Done: ${i.title}`}>{i.done ? "✓" : ""}</button>
              <div><b>{i.qty} × {i.title}</b>{i.mods.length > 0 && <div className="mods">{i.mods.join(" · ")}</div>}<small className="mute">{i.station}</small></div>
            </li>;
          })}</ul>
          {t.instructions && <p className="note">⚠ {t.instructions}</p>}
          <label className={`pack ${allDone ? "" : "dim"}`}><input type="checkbox" checked={t.packed} disabled={busy("packed")} onChange={(e) => act(t, "packed", { packed: e.target.checked })} />
            Packed and checked (drinks, sauces, cutlery, seal)</label>
          <button className="btn big" disabled={!allDone || !t.packed || busy("ready")} onClick={() => act(t, "ready")}>
            {!allDone ? "Waiting for stations" : !t.packed ? "Check the packing first" : "Ready"}</button>
        </div>;
      })}
    </div>
    {ready.length > 0 && <><h3>Ready — waiting for pickup</h3><div className="chips">{ready.map((t) => <span key={t.id} className="chip ready">#{t.ref} · {t.mode === "collection" ? "counter" : t.rider?.name ?? "rider"}</span>)}</div></>}
  </div>;
}

function chime() {
  try {
    const a = new AudioContext(), o = a.createOscillator(), g = a.createGain();
    o.frequency.value = 1046; o.connect(g); g.connect(a.destination);
    g.gain.setValueAtTime(0.0001, a.currentTime); g.gain.exponentialRampToValueAtTime(0.3, a.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.5);
    o.start(); o.stop(a.currentTime + 0.5);
  } catch { /* sound needs a first click */ }
}
