import { useEffect, useRef, useState } from "react";
import { call, when } from "../api";
import { Msg, Pill, useMsg } from "../components";

/** Camera QR/barcode scanning where the browser supports it (BarcodeDetector); typing the tracking number always works. */
function Scanner({ onCode, label = "Scan or type a tracking number" }: { onCode: (code: string) => void; label?: string }) {
  const [v, setV] = useState(""), [cam, setCam] = useState(false), [err, setErr] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const supported = typeof window !== "undefined" && "BarcodeDetector" in window;
  useEffect(() => {
    if (!cam) return;
    let stop = false, stream: MediaStream | null = null, last = "";
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!video.current) return;
        video.current.srcObject = stream; await video.current.play();
        const det = new (window as any).BarcodeDetector({ formats: ["qr_code", "code_128", "code_39"] });
        while (!stop) {
          const found = await det.detect(video.current).catch(() => []);
          const raw = found[0]?.rawValue as string | undefined;
          if (raw && raw !== last) { last = raw; onCode(raw); setTimeout(() => { last = ""; }, 2500); }
          await new Promise((r) => setTimeout(r, 300));
        }
      } catch (e) { setErr((e as Error).message || "Camera unavailable"); setCam(false); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [cam]);
  return <div className="stack" style={{ margin: 0 }}>
    <form className="row" onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onCode(v.trim()); setV(""); } }}>
      <input autoFocus value={v} onChange={(e) => setV(e.target.value.toUpperCase())} placeholder={label} style={{ flex: 1 }} />
      <button className="btn sm">Go</button>
      {supported && <button type="button" className="btn out sm" onClick={() => setCam(!cam)}>{cam ? "Stop camera" : "Use camera"}</button>}</form>
    {cam && <video ref={video} muted playsInline style={{ width: "100%", maxWidth: 420, borderRadius: 8 }} />}
    {err && <span className="bad small">{err}</span>}</div>;
}

/** Hub console: receive first-mile parcels, build and dispatch manifests, receive line-haul, hand over to riders, release at the counter. */
export function HubConsole({ onBack }: { onBack: () => void }) {
  const [mine, setMine] = useState<any>(null), [hubId, setHubId] = useState(""), [board, setBoard] = useState<any>(null), [open, setOpen] = useState<any>(null);
  const [form, setForm] = useState({ routeId: "", vehiclePlate: "", driverName: "", driverPhone: "" }), [log, setLog] = useState<string[]>([]), [collect, setCollect] = useState({ parcelId: "", code: "" });
  const { m, run } = useMsg();
  const note = (s: string) => setLog((l) => [`${new Date().toLocaleTimeString("en-GB")} · ${s}`, ...l].slice(0, 30));
  useEffect(() => { call("hub_mine").then((r: any) => { setMine(r); if (r.hubs[0]) setHubId(r.hubs[0].hubId); }); }, []);
  const load = () => hubId && call("hub_board", { hubId }).then(setBoard);
  useEffect(() => { load(); }, [hubId]);
  const routes = async () => (await call<any>("intertown_routes")).routes.filter((r: any) => r.from.hubId === hubId);
  const [rs, setRs] = useState<any[]>([]);
  useEffect(() => { if (hubId) routes().then(setRs).catch(() => setRs([])); }, [hubId]);
  const scan = (code: string) => run(async () => {
    const r = await call<any>("hub_scan", { hubId, code });
    if (r.problem) note(`${r.parcelId}: ${r.problem}`);
    else if (r.action === "load") {
      if (!open) note(`${r.parcelId} is at the hub — open a manifest to load it.`);
      else { const x = await call<any>("manifest_load", { manifestId: open.manifestId, code: r.parcelId }); note(`${r.parcelId} loaded on ${open.manifestId} (${x.count} on board)`); }
    } else note(`${r.parcelId}: ${r.action.replace(/_/g, " ")} → ${String(r.status).toLowerCase().replace(/_/g, " ")}`);
    load();
  });
  if (!mine) return <main className="center"><div className="card narrow"><p>Loading…</p></div></main>;
  const hub = mine.hubs.find((h: any) => h.hubId === hubId);
  return <main className="center"><div className="card" style={{ maxWidth: 1100, width: "100%" }}>
    <div className="row between"><h1>Hub console</h1><button className="link" onClick={onBack}>Back</button></div>
    {!mine.enabled && <div className="banner">Inter-town delivery isn't switched on yet. You can check the console; parcels arrive once SeloNaChipa opens routes.</div>}
    {!mine.hubs.length ? <p className="mute">You aren't on the staff list of any hub. Ask SeloNaChipa operations to add you.</p> : <>
      <label>Hub<select value={hubId} onChange={(e) => setHubId(e.target.value)}>{mine.hubs.map((h: any) => <option key={h.hubId} value={h.hubId}>{h.name} · {h.city}</option>)}</select></label>
      <Msg m={m} />
      <div className="card"><h3>Scan</h3><Scanner onCode={scan} />
        <p className="small mute">A scan does what's due at this hub: receive from the first-mile rider (pays the rider), load onto the open manifest, or receive off the truck (starts the last mile or texts the receiver a collection code).</p>
        {log.length > 0 && <ol className="small mono">{log.map((l, i) => <li key={i}>{l}</li>)}</ol>}</div>
      {board && <div className="two">
        <div className="card"><h3>Outbound from {hub?.name}</h3>
          <p className="small">Arriving from riders: <b>{board.incomingFirstMile.length}</b> · At the hub, not loaded: <b>{board.awaitingLoad.filter((p: any) => !p.manifestId).length}</b></p>
          {open ? <div className="banner ok">Loading {open.manifestId} · {open.vehicle?.plate}. Scan parcels to load.
            <div className="row"><button className="btn sm" onClick={() => confirm("Vehicle leaving now?") && run(async () => { const r = await call<any>("manifest_depart", { manifestId: open.manifestId }); note(`${open.manifestId} departed with ${r.parcels}`); setOpen(null); load(); })}>Depart</button>
              <button className="link" onClick={() => setOpen(null)}>Close panel</button></div></div>
            : <div className="stack"><h4>Open a manifest</h4>
              <label>Route<select value={form.routeId} onChange={(e) => setForm({ ...form, routeId: e.target.value })}><option value="">Choose…</option>{rs.map((r) => <option key={r.routeId} value={r.routeId}>{r.from.name} → {r.to.name}</option>)}</select></label>
              <div className="grid3"><label>Vehicle plate<input value={form.vehiclePlate} onChange={(e) => setForm({ ...form, vehiclePlate: e.target.value })} /></label>
                <label>Driver<input value={form.driverName} onChange={(e) => setForm({ ...form, driverName: e.target.value })} /></label>
                <label>Driver phone<input value={form.driverPhone} onChange={(e) => setForm({ ...form, driverPhone: e.target.value })} /></label></div>
              <button className="btn sm" disabled={!form.routeId} onClick={() => run(async () => { const r = await call<any>("manifest_create", form); setOpen({ manifestId: r.manifestId, vehicle: { plate: form.vehiclePlate } }); load(); }, "Manifest open.")}>Open manifest</button></div>}
          <table className="tbl"><thead><tr><th>Manifest</th><th>Status</th><th>Vehicle</th><th>Parcels</th><th /></tr></thead>
            <tbody>{board.manifestsOut.map((x: any) => <tr key={x.manifestId}><td className="mono">{x.manifestId}</td><td>{x.status.toLowerCase()}</td><td>{x.vehicle?.plate}</td><td>{x.parcels}</td>
              <td>{x.status === "OPEN" && <button className="link" onClick={() => setOpen(x)}>Load</button>}</td></tr>)}</tbody></table></div>
        <div className="card"><h3>Inbound to {hub?.name}</h3>
          <table className="tbl"><thead><tr><th>Manifest</th><th>Status</th><th>Received</th><th /></tr></thead>
            <tbody>{board.manifestsIn.map((x: any) => <tr key={x.manifestId}><td className="mono">{x.manifestId}</td><td>{x.status.toLowerCase()}</td><td>{x.received}/{x.parcels}</td>
              <td className="row">{x.status === "DEPARTED" && <button className="link" onClick={() => run(async () => { await call("manifest_arrive", { manifestId: x.manifestId }); load(); }, "Marked arrived — scan each parcel off.")}>Arrived</button>}
                {x.status === "ARRIVED" && <button className="link" onClick={() => confirm(`Close ${x.manifestId}? Anything not scanned off is reported missing.`) && run(async () => { const r = await call<any>("manifest_close", { manifestId: x.manifestId }); load();
                  note(`${x.manifestId} closed: ${r.received.length} received, ${r.missing.length} missing, ${r.damaged.length} damaged`); })}>Close & reconcile</button>}</td></tr>)}</tbody></table>
          <h4>Riders collecting (last mile)</h4>
          <table className="tbl"><tbody>{board.lastMile.map((p: any) => <tr key={p.parcelId}><td className="mono">{p.parcelId}</td><td>{p.receiver}</td><td>{p.riderName ?? "waiting for a rider"}</td>
            <td>PIN <b className="mono">{p.pickupPin}</b></td></tr>)}</tbody></table>
          <p className="small mute">Give the PIN to the rider only when you hand the parcel over.</p>
          <h4>Waiting for collection at the counter</h4>
          <table className="tbl"><tbody>{board.atHub.filter((p: any) => p.mode === "hub_collect").map((p: any) => <tr key={p.parcelId}><td className="mono">{p.parcelId}</td><td>{p.receiver}</td><td>{p.exception ?? ""}</td>
            <td><button className="link" onClick={() => setCollect({ parcelId: p.parcelId, code: "" })}>Release</button></td></tr>)}</tbody></table>
          {collect.parcelId && <div className="row"><span className="mono">{collect.parcelId}</span><input inputMode="numeric" placeholder="Receiver's 5-digit code" value={collect.code} onChange={(e) => setCollect({ ...collect, code: e.target.value.replace(/\D/g, "").slice(0, 5) })} />
            <button className="btn sm" onClick={() => run(async () => { await call("hub_collect", { hubId, ...collect }); note(`${collect.parcelId} collected`); setCollect({ parcelId: "", code: "" }); load(); }, "Released to the receiver.")}>Release</button>
            <button className="link" onClick={() => run(() => call("hub_collect", { hubId, parcelId: collect.parcelId, resend: true }), "New code sent to the receiver.")}>Resend code</button></div>}</div>
      </div>}
      {board && <div className="card"><h3>In this hub's custody</h3><table className="tbl"><thead><tr><th>Parcel</th><th>Status</th><th>Receiver</th><th>Weight</th><th>Manifest</th></tr></thead>
        <tbody>{[...board.awaitingLoad, ...board.atHub, ...board.inbound].map((p: any) => <tr key={p.parcelId}><td className="mono">{p.parcelId}</td><td><Pill s={p.status} /></td><td>{p.receiver}</td><td>{p.weightBand}</td>
          <td className="mono small">{p.manifestId ?? ""}{p.exception ? <span className="bad"> · {p.exception}</span> : null}</td></tr>)}</tbody></table>
        <p className="small mute">Updated {when(Date.now())}. <button className="link" onClick={load}>Refresh</button></p></div>}
    </>}
  </div></main>;
}
