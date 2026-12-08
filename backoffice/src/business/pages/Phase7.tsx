import { useEffect, useState } from "react";
import { call, K, WEIGHTS, when, type Ws } from "../api";
import { AddressSearch, Msg, Pill, useMsg, type Place } from "../components";

/**
 * Logistics Phase 7 in the business portal: recurring collections, claims and the organisation's contract.
 * Server: functions/src/logistics/phase7.ts (every rule, limit and permission is enforced there).
 */
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const cadenceText = (c: any) => c?.type === "weekly" ? `${(c.days ?? []).map((d: number) => DAYS[d]).join(", ")} at ${c.time}` : `Every day at ${c?.time}`;

export function Recurring({ orgId, detail }: Ws) {
  const [rows, setRows] = useState<any[] | null>(null), [adding, setAdding] = useState(false);
  const { m, run } = useMsg();
  const load = () => call<any>("logistics_recurringList", { orgId }).then((r) => setRows(r.schedules)).catch((e) => alert(e.message));
  useEffect(() => { load(); }, [orgId]);
  const set = (id: string, status: string) => run(async () => { await call("logistics_recurringSetStatus", { orgId, id, status }); load(); }, status === "active" ? "Resumed." : status === "paused" ? "Paused." : "Cancelled.");
  return <>
    <div className="row between"><h2>Recurring collections</h2>{!adding && <button className="btn sm" onClick={() => setAdding(true)}>New schedule</button>}</div>
    <p className="small mute">The same collection booked automatically on a schedule, charged to your postpaid account at your contract price. Each one is booked once per slot; after 3 failed attempts in a row a schedule pauses and you're told why.</p>
    <Msg m={m} />
    {adding && <NewSchedule orgId={orgId} detail={detail} onDone={() => { setAdding(false); load(); }} />}
    {!rows ? <p className="mute">Loading…</p> : !rows.length ? <p className="mute">No schedules yet.</p> : <div className="scroll"><table className="tbl"><thead><tr>
      <th>Schedule</th><th>When</th><th>To</th><th>Next</th><th>Last</th><th>Estimate</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((s) => <tr key={s.id}><td><b>{s.label}</b><div className="small mute">{s.runs} booked</div></td><td>{cadenceText(s.cadence)}</td><td>{s.receiver} · {s.to}</td>
        <td>{s.status === "active" ? when(s.nextRunAtMs) : "—"}</td><td>{s.lastParcelId ?? "—"}{s.lastError && <div className="small bad">{s.lastError}</div>}</td><td>{K(s.estimateNgwee)}</td><td><Pill s={s.status} /></td>
        <td className="row">{s.status === "active" && <button className="btn out sm" onClick={() => set(s.id, "paused")}>Pause</button>}
          {s.status === "paused" && <button className="btn out sm" onClick={() => set(s.id, "active")}>Resume</button>}
          {s.status !== "cancelled" && <button className="btn out sm danger" onClick={() => confirm("Cancel this schedule? It can't be resumed.") && set(s.id, "cancelled")}>Cancel</button>}</td></tr>)}
    </tbody></table></div>}
  </>;
}

function NewSchedule({ orgId, detail, onDone }: { orgId: string; detail: any; onDone: () => void }) {
  const [f, setF] = useState({ label: "", siteId: detail.sites[0]?.id ?? "", receiverName: "", receiverPhone: "", weightBand: "Under 1 kg", description: "", reference: "", type: "daily", time: "09:00", days: [1, 2, 3, 4, 5] as number[] });
  const [drop, setDrop] = useState<Place | null>(null);
  const { m, run } = useMsg();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const ready = f.siteId && drop && f.receiverName && f.receiverPhone && f.description && (f.type === "daily" || f.days.length);
  return <div className="card"><h3>New recurring collection</h3>
    <div className="grid2">
      <label>Name<input value={f.label} onChange={set("label")} placeholder="Daily bank statements" /></label>
      <label>Collect from<select value={f.siteId} onChange={set("siteId")}>{!detail.sites.length && <option value="">Add a site first</option>}{detail.sites.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    </div>
    <label>Deliver to<AddressSearch value={drop} onChange={setDrop} /></label>
    <div className="grid2">
      <label>Receiver's name<input value={f.receiverName} onChange={set("receiverName")} /></label>
      <label>Receiver's phone (gets the delivery code)<input inputMode="tel" value={f.receiverPhone} onChange={set("receiverPhone")} placeholder="097…" /></label>
      <label>What's sent<input value={f.description} onChange={set("description")} /></label>
      <label>Weight<select value={f.weightBand} onChange={set("weightBand")}>{WEIGHTS.map((w) => <option key={w}>{w}</option>)}</select></label>
      <label>Your reference<input value={f.reference} onChange={set("reference")} /></label>
      <label>How often<select value={f.type} onChange={set("type")}><option value="daily">Every day</option><option value="weekly">On chosen days</option></select></label>
      <label>Collection time (Lusaka)<input type="time" value={f.time} onChange={set("time")} /></label>
    </div>
    {f.type === "weekly" && <div className="row">{DAYS.map((d, i) => <label key={d} className="check"><input type="checkbox" checked={f.days.includes(i)}
      onChange={(e) => setF({ ...f, days: e.target.checked ? [...f.days, i].sort() : f.days.filter((x) => x !== i) })} /> {d}</label>)}</div>}
    <Msg m={m} />
    <div className="row"><button className="btn" disabled={!ready} onClick={() => run(async () => {
      const r: any = await call("logistics_recurringSave", { orgId, label: f.label, cadence: { type: f.type, time: f.time, days: f.days },
        shipment: { siteId: f.siteId, dropoff: drop, receiver: { name: f.receiverName, msisdn: f.receiverPhone }, weightBand: f.weightBand, description: f.description, reference: f.reference || null } });
      alert(`Saved. First collection ${when(r.nextRunAtMs)}, about ${K(r.estimateNgwee)} each.`); onDone(); })}>Save schedule</button>
      <button className="btn out" onClick={onDone}>Cancel</button></div>
  </div>;
}

/** Reads a photo as base64 (no data: prefix) for the upload callable. */
const toBase64 = (f: File) => new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] ?? ""); r.onerror = () => bad(r.error); r.readAsDataURL(f); });
async function uploadClaimPhotos(orgId: string, claimId: string, files: FileList | File[]) {
  for (const f of Array.from(files).slice(0, 6)) {
    if (f.size > 4 * 1024 * 1024) throw new Error(`${f.name} is larger than 4 MB.`);
    await call("logistics_claimPhotoUpload", { orgId, claimId, contentType: f.type, base64: await toBase64(f) });
  }
}
/** Photos of a claim: view them, and add more while it's being reviewed. */
function ClaimPhotos({ orgId, c, onDone }: { orgId: string; c: any; onDone: () => void }) {
  const [urls, setUrls] = useState<string[] | null>(null), [busy, setBusy] = useState(false);
  const n = (c.photos ?? []).length, open = ["submitted", "under_review"].includes(c.status);
  return <div className="small">
    {n ? <button className="btn out sm" onClick={() => call<any>("logistics_claimPhotos", { orgId, claimId: c.id }).then((r) => setUrls(r.photos.map((p: any) => p.url))).catch((e) => alert(e.message))}>{n} photo{n > 1 ? "s" : ""}</button> : <span className="mute">No photos</span>}
    {open && n < 6 && <label className="btn out sm" style={{ marginLeft: 6 }}>{busy ? "Uploading…" : "Add photos"}<input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden disabled={busy}
      onChange={async (e) => { const fs = e.target.files; if (!fs?.length) return; setBusy(true); try { await uploadClaimPhotos(orgId, c.id, Array.from(fs).slice(0, 6 - n)); onDone(); } catch (x: any) { alert(x.message); } finally { setBusy(false); } }} /></label>}
    {urls && <div className="row" style={{ flexWrap: "wrap", gap: 6, marginTop: 6 }}>{urls.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt="Claim photo" style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 6 }} /></a>)}</div>}
  </div>;
}

export function Claims({ orgId, perms }: Ws) {
  const [rows, setRows] = useState<any[] | null>(null), [contract, setContract] = useState<any>(undefined);
  const reload = () => call<any>("logistics_claims", { orgId }).then((r) => setRows(r.claims)).catch((e) => alert(e.message));
  useEffect(() => {
    reload();
    if (perms.has("billing.view") || perms.has("reports.view")) call<any>("logistics_contract", { orgId }).then((r) => setContract(r.contract)).catch(() => setContract(null));
  }, [orgId]);
  return <>
    <h2>Claims & contract</h2>
    {contract !== undefined && <div className="card"><h3>Contract</h3>{!contract ? <p className="mute">No contract: standard prices apply. Ask SeloNaChipa about contract rates for regular volumes.</p>
      : <p>Ref <b>{contract.reference}</b> · {contract.fixedSendingNgwee != null ? `service fee fixed at ${K(contract.fixedSendingNgwee)}` : `${contract.sendingDiscountPct}% off the service fee`} ·
        from {new Date(contract.validFromMs).toLocaleDateString("en-GB")}{contract.validToMs ? ` to ${new Date(contract.validToMs).toLocaleDateString("en-GB")}` : ""} · <Pill s={contract.activeNow ? "active" : "ended"} />
        <br /><span className="small mute">Delivery fees (the rider's pay) and insurance are the standard ones.</span></p>}</div>}
    <p className="small mute">Make a claim from a shipment's details (Shipments → open a shipment). Lost or damaged insured items can be claimed up to the declared value plus the fees paid; uninsured up to the fees paid; late deliveries up to the service fee. Claims must be made within 30 days.</p>
    {!rows ? <p className="mute">Loading…</p> : !rows.length ? <p className="mute">No claims.</p> : <div className="scroll"><table className="tbl"><thead><tr>
      <th>Shipment</th><th>Type</th><th>Claimed</th><th>Approved</th><th>Status</th><th>Photos</th><th>Note</th><th>Made</th></tr></thead><tbody>
      {rows.map((c) => <tr key={c.id}><td><b>{c.parcelId}</b></td><td>{c.type}</td><td>{K(c.amountNgwee)}</td><td>{c.approvedNgwee != null ? K(c.approvedNgwee) : "—"}</td><td><Pill s={c.status} /></td><td><ClaimPhotos orgId={orgId} c={c} onDone={reload} /></td>
        <td>{c.decisionNote ?? ""}{c.settlementMethod ? <div className="small mute">{c.settlementMethod === "account_credit" ? "credited to your account" : "paid to your payout number"}</div> : null}</td><td>{when(c.createdAt)}</td></tr>)}
    </tbody></table></div>}
  </>;
}

/** Return and claim actions inside a shipment's details. */
export function ShipmentAfterCare({ orgId, s, onDone }: { orgId: string; s: any; onDone: () => void }) {
  const [mode, setMode] = useState<"" | "return" | "claim">("");
  const [f, setF] = useState({ reason: "", type: s.status === "DELIVERED" || s.status === "COMPLETED" ? "damaged" : "lost", amount: "", description: "" });
  const [photos, setPhotos] = useState<File[]>([]);
  const { m, run } = useMsg();
  const delivered = ["DELIVERED", "COMPLETED"].includes(s.status);
  if (!delivered && s.status !== "DELIVERY_FAILED" && !["AWAITING_RIDER", "RIDER_ASSIGNED", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"].includes(s.status)) return null;
  return <div className="card"><div className="row">
    {(delivered || s.status === "DELIVERY_FAILED") && !s.returnParcelId && !s.returnOf && <button className="btn out sm" onClick={() => setMode("return")}>Book a return</button>}
    {s.returnParcelId && <span className="small mute">Return booked: {s.returnParcelId}</span>}
    <button className="btn out sm" onClick={() => setMode("claim")}>Make a claim</button></div>
    {mode === "return" && <><label>Why is it coming back?<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
      <p className="small mute">The return is collected from the receiver and delivered to the site it came from, on your account.</p>
      <button className="btn sm" onClick={() => run(async () => { const r: any = await call("logistics_requestReturn", { orgId, parcelId: s.parcelId, reason: f.reason, payment: "account" }); onDone(); return r; }, "Return booked.")}>Book return</button></>}
    {mode === "claim" && <><div className="grid2">
      <label>What happened<select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{delivered ? <><option value="damaged">Damaged</option><option value="late">Late</option></> : <option value="lost">Lost</option>}</select></label>
      <label>Amount claimed (K)<input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label></div>
      <label>Describe it<textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label>Photos (optional, up to 6, each under 4 MB)<input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(e) => setPhotos(Array.from(e.target.files ?? []).slice(0, 6))} /></label>
      <button className="btn sm" onClick={() => run(async () => { const r: any = await call("logistics_claimSubmit", { orgId, parcelId: s.parcelId, type: f.type, amountNgwee: Math.round(Number(f.amount) * 100), description: f.description });
        if (photos.length) await uploadClaimPhotos(orgId, r.id, photos); onDone(); return r; }, "Claim sent. SeloNaChipa will review it.")}>Send claim</button></>}
    <Msg m={m} />
  </div>;
}
