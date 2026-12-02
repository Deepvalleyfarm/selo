import { useEffect, useState } from "react";
import { call, K } from "../api";
import type { Ctx } from "../main";

type Opt = { id: string; name: string; priceNgwee: number; available?: boolean };
type Group = { id: string; name: string; required: boolean; min: number; max: number; options: Opt[] };
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/**
 * Menu manager over the restaurant's existing listings: price, availability (everywhere or per branch), kitchen
 * station, option groups with prices, serving times and a daily limit. New dishes are added in the SeloNaChipa app
 * (photos and video); every change here is checked against the person's permissions and audited.
 */
export function Menu({ orgId, perms, headOffice, detail }: Ctx) {
  const [data, setData] = useState<{ items: any[]; branches: { branchId: string; name: string; stations: string[] }[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null), [q, setQ] = useState(""), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => call("merchant_menu", { orgId }).then(setData).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, [orgId]);
  const save = async (listingId: string, changes: Record<string, unknown>, ok = "Saved.") => {
    setMsg(null);
    try { await call("merchant_menuUpdate", { orgId, listingId, changes }); setMsg({ ok: true, text: ok }); await load(); return true; }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); return false; }
  };
  const myBranches = headOffice ? detail.branches : detail.branches.filter((b) => detail.me.branchIds.includes(b.branchId));
  const items = (data?.items ?? []).filter((i) => !q || i.title.toLowerCase().includes(q.toLowerCase()));
  return <>
    <div className="row between"><h2>Menu</h2><input placeholder="Search the menu" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    <p className="mute small">Add new dishes with photos or video in the SeloNaChipa app. Changes here reach customers immediately.</p>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    {!data ? <p className="mute">Loading…</p> : <table className="tbl menu">
      <thead><tr><th></th><th>Dish</th><th>Price</th><th>Availability</th><th>Station</th><th></th></tr></thead>
      <tbody>{items.map((i) => {
        const r = i.restaurant ?? {};
        const state = r.availability ?? "available";
        return [<tr key={i.listingId}>
          <td>{i.thumbUrl ? <img src={i.thumbUrl} alt="" className="thumb" /> : null}</td>
          <td><b>{i.title}</b><div className="small mute">{i.category} · {i.status}{r.modifierGroups?.length ? ` · ${r.modifierGroups.length} option groups` : ""}</div></td>
          <td>{K(i.priceNgwee)}</td>
          <td>{perms.has("menu.availability") ? <select value={headOffice ? state : r.branchAvailability?.[myBranches[0]?.branchId] ?? state}
              onChange={(e) => save(i.listingId, headOffice ? { availability: e.target.value } : { branchAvailability: { [myBranches[0].branchId]: e.target.value } }, "Availability updated.")}>
              <option value="available">Available</option><option value="unavailable">Temporarily unavailable</option><option value="sold_out">Sold out</option></select>
            : <span className={`pill ${state}`}>{state.replace("_", " ")}</span>}</td>
          <td>{r.station ?? "—"}</td>
          <td>{(perms.has("menu.edit") || perms.has("menu.price")) && <button className="btn out sm" onClick={() => setOpen(open === i.listingId ? null : i.listingId)}>{open === i.listingId ? "Close" : "Edit"}</button>}</td>
        </tr>, open === i.listingId && <tr key={`${i.listingId}-edit`}><td colSpan={6}><Editor item={i} perms={perms} branches={data.branches} headOffice={headOffice} onSave={(c) => save(i.listingId, c)} /></td></tr>];
      })}</tbody></table>}
  </>;
}

function Editor({ item, perms, branches, headOffice, onSave }: { item: any; perms: Ctx["perms"]; branches: { branchId: string; name: string; stations: string[] }[]; headOffice: boolean; onSave: (c: Record<string, unknown>) => Promise<boolean> }) {
  const r = item.restaurant ?? {};
  const [price, setPrice] = useState(String((item.priceNgwee ?? 0) / 100));
  const [groups, setGroups] = useState<Group[]>((r.modifierGroups ?? []).map((g: any) => ({ ...g, options: g?.options ?? [] })));
  const [station, setStation] = useState<string>(r.station ?? "");
  const [limit, setLimit] = useState<string>(r.dailyLimit == null ? "" : String(r.dailyLimit));
  const [win, setWin] = useState<{ days: string[]; from: string; to: string } | null>(r.windows?.[0] ? { days: r.windows[0].days ?? [], from: r.windows[0].from ?? "06:00", to: r.windows[0].to ?? "11:00" } : null);
  const [perBranch, setPerBranch] = useState<Record<string, string>>(r.branchAvailability ?? {});
  const stations = [...new Set(branches.flatMap((b) => b.stations ?? []))].filter(Boolean);
  const setG = (i: number, g: Partial<Group>) => setGroups(groups.map((x, k) => (k === i ? { ...x, ...g } : x)));
  const setO = (gi: number, oi: number, o: Partial<Opt>) => setG(gi, { options: groups[gi].options.map((x, k) => (k === oi ? { ...x, ...o } : x)) });
  return <div className="editor">
    {perms.has("menu.price") && <label>Price (K)<input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
      <button className="btn sm" onClick={() => onSave({ priceNgwee: Math.round(Number(price) * 100) })}>Save price</button></label>}
    {perms.has("menu.edit") && <>
      <div className="grid3">
        <label>Kitchen station<select value={station} onChange={(e) => setStation(e.target.value)}><option value="">First station</option>{stations.map((s) => <option key={s}>{s}</option>)}</select></label>
        <label>Daily limit<input inputMode="numeric" placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value.replace(/\D/g, ""))} /></label>
        <label>Served only at certain times<input type="checkbox" checked={!!win} onChange={(e) => setWin(e.target.checked ? { days: DAYS, from: "06:00", to: "11:00" } : null)} /></label>
      </div>
      {win && <div className="row">{DAYS.map((d) => <button key={d} className={win.days.includes(d) ? "chip on" : "chip"} onClick={() => setWin({ ...win, days: win.days.includes(d) ? win.days.filter((x) => x !== d) : [...win.days, d] })}>{d}</button>)}
        <input type="time" value={win.from} onChange={(e) => setWin({ ...win, from: e.target.value })} /> to <input type="time" value={win.to} onChange={(e) => setWin({ ...win, to: e.target.value })} /></div>}
      <h4>Options customers choose</h4>
      {groups.map((g, gi) => <div key={gi} className="group">
        <div className="row"><input placeholder="Group name, e.g. Meal size" value={g.name} onChange={(e) => setG(gi, { name: e.target.value })} />
          <label className="inline"><input type="checkbox" checked={g.required} onChange={(e) => setG(gi, { required: e.target.checked, min: e.target.checked ? Math.max(1, g.min) : 0 })} /> Required</label>
          <label className="inline">Pick up to<input className="tiny" inputMode="numeric" value={g.max} onChange={(e) => setG(gi, { max: Math.max(1, Number(e.target.value.replace(/\D/g, "")) || 1) })} /></label>
          <button className="link danger" onClick={() => setGroups(groups.filter((_, k) => k !== gi))}>Remove group</button></div>
        {g.options.map((o, oi) => <div key={oi} className="row opt"><input placeholder="Option, e.g. Large" value={o.name} onChange={(e) => setO(gi, oi, { name: e.target.value })} />
          <label className="inline">+K<input className="tiny" inputMode="decimal" value={String(o.priceNgwee / 100)} onChange={(e) => setO(gi, oi, { priceNgwee: Math.round(Number(e.target.value) * 100) || 0 })} /></label>
          <label className="inline"><input type="checkbox" checked={o.available !== false} onChange={(e) => setO(gi, oi, { available: e.target.checked })} /> Available</label>
          <button className="link danger" onClick={() => setG(gi, { options: g.options.filter((_, k) => k !== oi) })}>Remove</button></div>)}
        <button className="link" onClick={() => setG(gi, { options: [...g.options, { id: `o${g.options.length + 1}`, name: "", priceNgwee: 0, available: true }] })}>+ Add option</button>
      </div>)}
      <button className="link" onClick={() => setGroups([...groups, { id: `g${groups.length + 1}`, name: "", required: false, min: 0, max: 1, options: [{ id: "o1", name: "", priceNgwee: 0, available: true }] }])}>+ Add option group</button>
      <div><button className="btn" onClick={() => onSave({ modifierGroups: groups, station: station || null, dailyLimit: limit === "" ? null : Number(limit), windows: win ? [win] : [] })}>Save menu settings</button></div>
    </>}
    {perms.has("menu.availability") && headOffice && branches.length > 1 && <>
      <h4>Availability per branch</h4>
      {branches.map((b) => <label key={b.branchId} className="inline">{b.name}<select value={perBranch[b.branchId] ?? ""} onChange={(e) => setPerBranch({ ...perBranch, [b.branchId]: e.target.value })}>
        <option value="">Same as everywhere</option><option value="available">Available</option><option value="unavailable">Unavailable</option><option value="sold_out">Sold out</option></select></label>)}
      <div><button className="btn out" onClick={() => onSave({ branchAvailability: Object.fromEntries(Object.entries(perBranch).filter(([, v]) => v)) })}>Save branch availability</button></div>
    </>}
  </div>;
}
