import { Wordmark } from "../lib/Wordmark";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { call, STATUS, when } from "./api";

export interface Place { lat: number; lng: number; label: string; address: string; neighbourhood?: string | null; cityName?: string | null }

/** Address search through SeloNaChipa's metered maps service (saved places, neighbourhoods, Google). */
export function AddressSearch({ value, onChange, placeholder = "Search an address, building or area" }: { value: Place | null; onChange: (p: Place | null) => void; placeholder?: string }) {
  const [q, setQ] = useState(""), [list, setList] = useState<any[]>([]), [err, setErr] = useState<string | null>(null);
  const session = useRef(crypto.randomUUID());
  useEffect(() => {
    if (q.trim().length < 3) { setList([]); return; }
    const t = setTimeout(() => call<{ suggestions: any[] }>("geo_autocomplete", { input: q, sessionToken: session.current }).then((r) => setList(r.suggestions)).catch((e) => setErr(e.message)), 350);
    return () => clearTimeout(t);
  }, [q]);
  const pick = async (s: any) => {
    try { const p = await call<any>("geo_details", { id: s.id }); onChange({ lat: p.lat, lng: p.lng, label: p.label, address: p.address, neighbourhood: p.neighbourhood, cityName: p.cityName });
      setQ(""); setList([]); if (!p.inServiceArea) setErr("That address is outside the cities SeloNaChipa serves."); else setErr(null); }
    catch (e) { setErr((e as Error).message); }
  };
  if (value) return <div className="row"><b>{value.label}</b><span className="mute small">{value.neighbourhood ?? ""}{value.cityName ? `, ${value.cityName}` : ""}</span><button className="link" onClick={() => onChange(null)}>Change</button></div>;
  return <div className="stack" style={{ margin: 0 }}><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
    {list.length > 0 && <div className="card" style={{ padding: 6 }}>{list.map((s) => <button key={s.id} className="link" style={{ display: "block", textAlign: "left", padding: 6 }} onClick={() => pick(s)}>
      <b>{s.label}</b> <span className="mute small">{s.secondary}</span></button>)}</div>}
    {err && <span className="bad small">{err}</span>}</div>;
}

/** Printable parcel labels with a QR code that opens the tracking page. */
export function Labels({ items, orgName, onClose }: { items: any[]; orgName: string; onClose: () => void }) {
  const [qr, setQr] = useState<Record<string, string>>({});
  useEffect(() => { Promise.all(items.map(async (s) => [s.parcelId, s.trackingUrl ? await QRCode.toDataURL(s.trackingUrl, { margin: 1, width: 220 }) : ""])).then((x) => setQr(Object.fromEntries(x))); }, [items]);
  return <div className="labels">
    <div className="row noprint"><button className="btn" onClick={() => print()}>Print labels</button><button className="btn out" onClick={onClose}>Close</button>
      <span className="mute small">Prints one label per page section; cut along the lines. The QR code opens the tracking page.</span></div>
    <div className="label-grid">{items.map((s) => <div className="label" key={s.parcelId}>
      <div className="row between"><Wordmark height={14} /><span className="small">{orgName}</span></div>
      <div className="trk">{s.parcelId}</div>
      {qr[s.parcelId] && <img src={qr[s.parcelId]} alt={`QR for ${s.parcelId}`} />}
      <div className="small">To: <b>{s.receiver?.name}</b> · …{s.receiver?.phoneEnd}</div>
      <div className="small">{s.to}{s.toArea && s.toArea !== s.to ? `, ${s.toArea}` : ""} · {s.city}</div>
      <div className="small">From: {s.from} · {s.weightBand}{s.reference ? ` · Ref ${s.reference}` : ""}</div>
      <div className="small mute">{when(s.createdAt)}</div>
    </div>)}</div>
  </div>;
}

export function Pill({ s }: { s: string }) {
  const tone = ["DELIVERED", "COMPLETED"].includes(s) ? "collected" : ["CANCELLED", "DELIVERY_FAILED"].includes(s) ? "rejected" : s === "PENDING_PAYMENT" ? "unavailable" : "";
  return <span className={`pill ${tone}`}>{STATUS[s] ?? s.toLowerCase().replace(/_/g, " ")}</span>;
}
export function Msg({ m }: { m: { ok: boolean; text: string } | null }) { return m ? <div className={`banner ${m.ok ? "ok" : "err"}`}>{m.text}</div> : null; }
export function useMsg() {
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async <T,>(f: () => Promise<T>, ok?: string) => { setM(null); try { const r = await f(); if (ok) setM({ ok: true, text: ok }); return r; } catch (e) { setM({ ok: false, text: (e as Error).message }); return null; } };
  return { m, setM, run };
}

/** Towns SeloNaChipa serves (same list as the server); other towns can be added by name. */
export const TOWNS = ["Lusaka", "Kitwe", "Ndola", "Livingstone", "Kabwe", "Chingola", "Mufulira", "Chililabombwe", "Solwezi", "Chipata", "Choma", "Mazabuka",
  "Kafue", "Chilanga", "Chongwe", "Kapiri Mposhi", "Serenje", "Mkushi", "Katete", "Mongu"];

/** Tick the towns; "Add another town" for places not listed yet. */
export function TownPicker({ value, onChange, max = 30 }: { value: string[]; onChange: (v: string[]) => void; max?: number }) {
  const [other, setOther] = useState("");
  const all = [...TOWNS, ...value.filter((v) => !TOWNS.includes(v))];
  const toggle = (t: string) => onChange(value.includes(t) ? value.filter((x) => x !== t) : value.length < max ? [...value, t] : value);
  const add = () => { const t = other.trim().replace(/\s+/g, " ").slice(0, 40); if (t && !value.includes(t) && value.length < max) onChange([...value, t]); setOther(""); };
  return <div className="stack" style={{ margin: 0, gap: 8 }}>
    <div className="checks-grid">{all.map((t) => <label key={t} className={`check ${value.includes(t) ? "on" : ""}`}><input type="checkbox" checked={value.includes(t)} onChange={() => toggle(t)} />{t}</label>)}</div>
    <div className="row"><input value={other} onChange={(e) => setOther(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} placeholder="Another town, e.g. Sesheke" style={{ maxWidth: 260 }} />
      <button type="button" className="btn out sm" onClick={add} disabled={!other.trim()}>Add town</button>
      <span className="small mute">{value.length} selected</span></div>
  </div>;
}

/** Inter-town routes: From → To pairs (optionally both ways), as many as needed. Stored as "Lusaka → Kitwe" / "Lusaka ↔ Kitwe". */
export function RoutePicker({ value, onChange, max = 30 }: { value: string[]; onChange: (v: string[]) => void; max?: number }) {
  const [from, setFrom] = useState("Lusaka"), [to, setTo] = useState(""), [both, setBoth] = useState(true), [custom, setCustom] = useState("");
  const towns = [...TOWNS, ...(custom.trim() ? [custom.trim()] : [])];
  const add = () => {
    const a = from.trim(), b = (to === "__other" ? custom : to).trim();
    if (!a || !b || a.toLowerCase() === b.toLowerCase()) return;
    const r = `${a} ${both ? "↔" : "→"} ${b}`;
    const same = (x: string) => { const [p, q] = x.split(/\s[→↔]\s/); return (p === a && q === b) || (x.includes("↔") && p === b && q === a); };
    if (!value.some(same) && value.length < max) onChange([...value, r]);
    setTo(""); setCustom("");
  };
  return <div className="stack" style={{ margin: 0, gap: 8 }}>
    <div className="row">
      <label>From<select value={from} onChange={(e) => setFrom(e.target.value)}>{TOWNS.map((t) => <option key={t}>{t}</option>)}</select></label>
      <label>To<select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose…</option>{towns.filter((t) => t !== from).map((t) => <option key={t}>{t}</option>)}<option value="__other">Another town…</option></select></label>
      {to === "__other" && <label>Town<input value={custom} onChange={(e) => setCustom(e.target.value.slice(0, 30))} placeholder="e.g. Sesheke" /></label>}
      <label className="check"><input type="checkbox" checked={both} onChange={(e) => setBoth(e.target.checked)} />Both directions</label>
      <button type="button" className="btn sm" onClick={add} disabled={!from || !(to === "__other" ? custom.trim() : to)}>Add route</button>
    </div>
    {value.length ? <div className="routes">{value.map((r) => <span key={r} className="route-chip">{r}<button type="button" aria-label={`Remove ${r}`} onClick={() => onChange(value.filter((x) => x !== r))}>×</button></span>)}</div>
      : <span className="small mute">No routes yet — e.g. Lusaka ↔ Kitwe, Lusaka → Livingstone, Livingstone → Sesheke.</span>}
  </div>;
}
