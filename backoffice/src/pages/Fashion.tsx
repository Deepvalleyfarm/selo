import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { when } from "../lib/format";
import { useSession } from "../lib/session";
import { Page, Panel, StatePill, Table, useAction } from "../lib/ui";

/**
 * Fashion Creation Studio back office: switch it on/off, limits, extra product types and size systems, which fashion
 * advert templates are offered, AI usage and failed generations, stock shortfalls, and moderation of fashion listings.
 * Super Admins change settings (audited); operations, moderators and finance can view; moderators pause/remove listings.
 */
const K = (n: number) => `K ${((n ?? 0) / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const TEMPLATES: [string, string][] = [["fx_premium_catalogue", "Premium fashion catalogue"], ["fx_luxury", "Luxury collection"], ["fx_mens", "Men's collection"],
  ["fx_womens", "Women's collection"], ["fx_kids", "Children's catalogue"], ["fx_baby", "Baby clothing collection"], ["fx_sneakers", "Sneakers & footwear showcase"],
  ["fx_office", "Formal & office wear"], ["fx_street", "Casual & streetwear"], ["fx_active", "Sportswear & activewear"], ["fx_african", "Traditional & African fashion"],
  ["fx_occasion", "Wedding & special occasion"], ["fx_seasonal", "Seasonal promotion"], ["fx_sale", "Fashion sale & discount"], ["fx_sets", "Matching outfits & sets"]];
const KINDS = ["alpha", "numeric", "waist", "collar", "chest", "suit", "age", "baby", "shoe", "custom"];

export default function Fashion() {
  const { admin } = useSession();
  const role = admin?.role ?? "";
  const canView = ["super_admin", "operations", "moderator", "finance"].includes(role), canEdit = role === "super_admin", canModerate = ["super_admin", "moderator"].includes(role);
  const [o, setO] = useState<any | null>(null);
  const [err, setErr] = useState("");
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_fashionOverview", {}).then(setO).catch((e) => setErr((e as Error).message));
  useEffect(() => { if (canView) load(); }, [canView]);
  if (!canView) return <Page title="Fashion"><Panel><p>Only operations, moderators, finance and Super Admins can see this page.</p></Panel></Page>;
  if (err) return <Page title="Fashion"><div className="banner err">{err}</div></Page>;
  if (!o) return <Page title="Fashion"><p>Loading…</p></Page>;
  const c = o.config;
  const save = async (body: Record<string, unknown>, ok: string) => { if (await run("admin_fashionConfig_save", body, ok)) load(); };
  return <Page title="Fashion" sub="Fashion Creation Studio, sizes, templates and fashion listings">
    <Msg />
    <div className="kpis">
      {[["Live fashion listings", o.listings.live], ["With sizes", o.listings.withSizes], ["Units in stock", o.listings.unitsInStock], ["AI-approved", o.listings.aiApproved],
        ["Orders (30 days)", o.sales30d.orders], ["Units sold (30 days)", o.sales30d.units], ["Sales (30 days)", K(o.sales30d.salesNgwee)]].map(([l, v]) =>
        <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}
    </div>
    <Settings c={c} canEdit={canEdit} busy={busy} save={save} />
    <Panel title="Fashion advert templates">
      <p className="mute">Templates switched off are not offered to sellers in the Ad Studio. Keep at least one on.</p>
      <TemplateToggles disabled={c.disabledTemplates} canEdit={canEdit} busy={busy} onSave={(d) => save({ disabledTemplates: d }, "Templates saved.")} />
    </Panel>
    <SizeSystems c={c} canEdit={canEdit} busy={busy} onSave={(list) => save({ sizeSystems: list }, "Size systems saved.")} />
    <Panel title="AI usage (last 30 days)">
      <div className="kpis">
        {[["Drafts made", o.ai30d.analyse.total], ["Drafts failed", o.ai30d.analyse.failed], ["Photo sets made", o.ai30d.enhance.total], ["Photo sets failed", o.ai30d.enhance.failed]].map(([l, v]) =>
          <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}
      </div>
      <h3>Failed generations</h3>
      <Table<any> rows={o.failures} empty="No failures." cols={[{ h: "When", r: (f) => when(f.at) }, { h: "Kind", r: (f) => f.kind === "analyse" ? "AI draft" : f.kind === "prepare" ? "AI draft (ahead of time)" : "Catalogue photos" },
        { h: "Seller", r: (f) => f.uid }, { h: "Listing", r: (f) => f.listingId ? <code>{f.listingId}</code> : "—" }, { h: "Error", r: (f) => <span className="mute">{f.error}</span> }]} />
    </Panel>
    <Panel title="Stock shortfalls">
      <p className="mute">Two buyers paid for the last item of a size at the same moment. Stock stopped at zero; contact the seller to offer an alternative or refund.</p>
      <Table<any> rows={o.shortfalls} empty="None." cols={[{ h: "When", r: (s) => when(s.at) }, { h: "Order", r: (s) => s.orderId ? <code>{s.orderId}</code> : "—" },
        { h: "Listing", r: (s) => <code>{s.listingId}</code> }, { h: "Size", r: (s) => s.variantId }, { h: "Short by", r: (s) => s.shortBy }]} />
    </Panel>
    <Panel title="Newest fashion listings">
      <Table<any> rows={o.recent} empty="No fashion listings yet." cols={[{ h: "Product", r: (l) => l.title }, { h: "Seller", r: (l) => l.sellerName },
        { h: "For", r: (l) => l.audience ?? "—" }, { h: "Type", r: (l) => l.productType ?? "—" }, { h: "Sizes", r: (l) => l.sizes || "—" }, { h: "Stock", r: (l) => l.stock ?? "—" },
        { h: "Price", r: (l) => K(l.priceNgwee) }, { h: "AI", r: (l) => l.aiApproved ? "Seller-approved" : "—" }, { h: "Status", r: (l) => <StatePill s={String(l.status).toUpperCase()} /> },
        { h: "", r: (l) => canModerate ? <span style={{ display: "flex", gap: 6 }}>
          <button className="btn out" disabled={busy} onClick={async () => { const reason = prompt(`Pause "${l.title}"? Reason (sent to the audit log):`); if (reason) { await run("admin_moderateListing", { listingId: l.id, status: "paused", reason }, "Paused."); load(); } }}>Pause</button>
          <button className="btn red" disabled={busy} onClick={async () => { const reason = prompt(`Remove "${l.title}" as misleading or inappropriate? Reason:`); if (reason) { await run("admin_moderateListing", { listingId: l.id, status: "removed", reason }, "Removed."); load(); } }}>Remove</button>
        </span> : null }]} />
    </Panel>
  </Page>;
}

function Settings({ c, canEdit, busy, save }: { c: any; canEdit: boolean; busy: boolean; save: (b: Record<string, unknown>, ok: string) => void }) {
  const [limit, setLimit] = useState(String(c.aiDailyLimit)), [photos, setPhotos] = useState(String(c.maxPhotos));
  const [types, setTypes] = useState<Record<string, string>>(Object.fromEntries(["clothing", "footwear", "accessories"].map((k) => [k, (c.extraTypes?.[k] ?? []).join(", ")])));
  return <Panel title="Fashion Creation Studio" right={<StatePill s={c.enabled ? "ON" : "OFF"} />}>
    {canEdit && <button className={`btn ${c.enabled ? "red" : "ok"}`} disabled={busy}
      onClick={() => confirm(c.enabled ? "Switch Fashion off? Sellers can't add sizes or use the Fashion Studio while it's off (existing sizes keep working at checkout)." : "Switch Fashion on for sellers?") &&
        save({ enabled: !c.enabled }, c.enabled ? "Fashion is off." : "Fashion is on.")}>{c.enabled ? "Switch off" : "Switch on"}</button>}
    <div className="form" style={{ marginTop: 12 }}>
      <label>AI uses per seller per day<input inputMode="numeric" value={limit} disabled={!canEdit} onChange={(e) => setLimit(e.target.value)} /></label>
      <label>Photos per listing<input inputMode="numeric" value={photos} disabled={!canEdit} onChange={(e) => setPhotos(e.target.value)} /></label>
      <h3>Extra product types (comma separated, added to the standard list)</h3>
      {["clothing", "footwear", "accessories"].map((k) => <label key={k}>{k[0].toUpperCase() + k.slice(1)}
        <input value={types[k]} disabled={!canEdit} placeholder="e.g. Chitenge dresses" onChange={(e) => setTypes({ ...types, [k]: e.target.value })} /></label>)}
      {canEdit && <button className="btn" disabled={busy} onClick={() => save({ aiDailyLimit: Number(limit), maxPhotos: Number(photos),
        productTypes: Object.fromEntries(Object.entries(types).map(([k, v]) => [k, v.split(",").map((t) => t.trim()).filter(Boolean)])) }, "Settings saved.")}>Save settings</button>}
    </div>
  </Panel>;
}

function TemplateToggles({ disabled, canEdit, busy, onSave }: { disabled: string[]; canEdit: boolean; busy: boolean; onSave: (d: string[]) => void }) {
  const [off, setOff] = useState<string[]>(disabled);
  return <div>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 6 }}>
      {TEMPLATES.map(([id, label]) => <label key={id} className="check"><input type="checkbox" checked={!off.includes(id)} disabled={!canEdit}
        onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== id) : [...off, id])} /> {label}</label>)}
    </div>
    {canEdit && <button className="btn" style={{ marginTop: 10 }} disabled={busy || off.length >= TEMPLATES.length} onClick={() => onSave(off)}>Save templates</button>}
  </div>;
}

function SizeSystems({ c, canEdit, busy, onSave }: { c: any; canEdit: boolean; busy: boolean; onSave: (list: any[]) => void }) {
  const [rows, setRows] = useState<any[]>((c.customSystems ?? []).map((s: any) => ({ ...s, sizesText: (s.sizes ?? []).join(", ") })));
  const set = (i: number, k: string, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return <Panel title="Size systems">
    <p className="mute">{c.builtInSystems.length} built-in systems (international, women's UK/US/EU/IT/FR, men's, children, baby and separate shoe tables). Add a brand's own sizes or a local standard here; conversions between systems are approximate.</p>
    <details><summary>Built-in systems</summary><Table<any> rows={c.builtInSystems} cols={[{ h: "Id", r: (s) => <code>{s.id}</code> }, { h: "Name", r: (s) => s.label }, { h: "Kind", r: (s) => s.kind }, { h: "Sizes", r: (s) => s.sizes }]} /></details>
    <h3>Added by SeloNaChipa</h3>
    {rows.length === 0 && <p className="mute">None yet.</p>}
    {rows.map((r, i) => <div key={i} className="form" style={{ display: "grid", gridTemplateColumns: "1fr 2fr 1fr 3fr auto", gap: 6, alignItems: "end" }}>
      <label>Id<input value={r.id ?? ""} disabled={!canEdit} onChange={(e) => set(i, "id", e.target.value)} placeholder="brand_jeans" /></label>
      <label>Name<input value={r.label ?? ""} disabled={!canEdit} onChange={(e) => set(i, "label", e.target.value)} placeholder="Brand X jeans" /></label>
      <label>Kind<select value={r.kind ?? "numeric"} disabled={!canEdit} onChange={(e) => set(i, "kind", e.target.value)}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select></label>
      <label>Sizes (comma separated)<input value={r.sizesText ?? ""} disabled={!canEdit} onChange={(e) => set(i, "sizesText", e.target.value)} placeholder="28, 30, 32" /></label>
      {canEdit && <button className="btn out" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>}
    </div>)}
    {canEdit && <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
      <button className="btn out" onClick={() => setRows([...rows, { id: "", label: "", kind: "numeric", sizesText: "" }])}>Add size system</button>
      <button className="btn" disabled={busy} onClick={() => onSave(rows.map((r) => ({ id: r.id, label: r.label, kind: r.kind, sizes: String(r.sizesText ?? "").split(",").map((x) => x.trim()).filter(Boolean) })))}>Save size systems</button>
    </div>}
  </Panel>;
}
