import { useEffect, useMemo, useRef, useState } from "react";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { callAdmin, useCollection } from "../lib/data";
import { isDemo, storage } from "../lib/firebase";
import { can, useSession } from "../lib/session";
import { Page, Panel, Pill } from "../lib/ui";
import { BannerPreview, CTAS, fromDoc, LINK_LABEL, sampleFor, TEMPLATES, TYPE_EMOJI, TYPES, templateById, typeById, type Banner, type LinkKind } from "../lib/banners";

const SLOTS = Array.from({ length: 10 }, (_, i) => i + 1);
/** Usual button text for what the button opens (only replaces a stock text, never one the admin typed). */
const KIND_CTA: Record<LinkKind, string> = { listing: "Shop now", car: "View car", property: "View property", shop: "Shop now", url: "Learn more", none: "" };
const KIND_EMOJI: Record<string, string> = { listing: "🛍️", car: "🚗", property: "🏠", shop: "🏪" };
type Target = { id: string; title: string; seller: string; priceText: string; imageUrl: string | null };

function status(d: any): { tone: "ok" | "warn" | "grey"; text: string } {
  if (!d) return { tone: "grey", text: "Empty" };
  if (!d.active) return { tone: "warn", text: "Paused" };
  if (d.endsAtMs && d.endsAtMs < Date.now()) return { tone: "grey", text: "Ended" };
  return { tone: "ok", text: "Live" };
}
const where = (d: any) => (d?.placements ?? ["welcome"]).map((p: string) => p === "home" ? "Home" : "Welcome").join(" + ");

/** Banner studio: sponsored banners on the app's welcome and home screens, built from design templates per business type. */
export default function Content() {
  const { admin } = useSession();
  const ads = useCollection("contentBlocks").rows.filter((r) => r.type === "advert");
  const bySlot = (s: number) => ads.find((a) => a.slot === s);
  const editable = can(admin, "moderator");
  const [editing, setEditing] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const remove = async (slot: number) => {
    if (!confirm(`Take down the banner in slot ${slot}? It disappears from phones within seconds.`)) return;
    await callAdmin("admin_bannerRemove", { slot }); setMsg(`Slot ${slot} is empty now.`);
  };
  const live = ads.filter((a) => status(a).text === "Live").length;
  return <Page title="Banner studio" sub={`Sponsored banners on the app's welcome and home screens · ${live} live · changes reach phones within seconds`}>
    {msg && <div className="banner ok">{msg}</div>}
    {editing != null && editable
      ? <Editor key={editing} slot={editing} doc={bySlot(editing)} onDone={(text) => { setEditing(null); if (text) setMsg(text); }} />
      : <div className="cfg" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))" }}>
        {SLOTS.map((slot) => {
          const d = bySlot(slot), st = status(d);
          return <div className="cf" key={slot}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}><b>Slot {slot}</b><Pill tone={st.tone}>{st.text}</Pill>
              {d && <span className="meta">{where(d)}{d.templateId ? ` · ${templateById(d.templateId)?.name ?? ""}` : " · older design"}</span>}</div>
            {d ? <BannerPreview b={fromDoc(slot, d)} doc={d} dim={st.text !== "Live"} />
              : <div style={{ height: 196, width: 328, borderRadius: 18, border: "2px dashed var(--line)", display: "grid", placeItems: "center", color: "var(--mute)" }}>Empty slot</div>}
            {d?.link?.kind === "url" && <span className="meta">Opens {d.link.url}</span>}
            {d?.endsAtMs && <span className="meta">Ends {new Date(d.endsAtMs).toLocaleDateString("en-GB")}</span>}
            {editable && <div className="toolbar">
              <button className="btn" onClick={() => { setMsg(""); setEditing(slot); }}>{d ? "Edit banner" : "Create banner"}</button>
              {d && <button className="btn ghost" onClick={() => remove(slot)}>Take down</button>}
            </div>}
          </div>;
        })}
      </div>}
    <Panel title="Other content">
      <p style={{ margin: 0, color: "var(--mute)" }}>Categories (<span className="mono">categories</span>), security-question wording (<span className="mono">securityQuestionBank</span>),
        SeloWizard persona and Terms versions are stored in Firestore and edited the same way. Every save is written to the audit log.</p>
    </Panel>
  </Page>;
}

function Editor({ slot, doc, onDone }: { slot: number; doc?: any; onDone: (msg?: string) => void }) {
  const [b, setB] = useState<Banner>(() => fromDoc(slot, doc));
  const [type, setType] = useState(templateById(b.templateId)!.type);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [upload, setUpload] = useState("");
  const set = (p: Partial<Banner>) => { setB((x) => ({ ...x, ...p })); setProblems([]); };
  const t = templateById(b.templateId)!;
  const pickType = (id: string) => {
    setType(id);
    const first = TEMPLATES.find((x) => x.type === id)!, ty = typeById(id)!;
    // A fresh banner follows the business type's usual button and link
    set({ templateId: first.id, ...(doc ? {} : { cta: ty.cta, link: { kind: ty.link as LinkKind, id: null, url: null } }) });
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (!f.type.startsWith("image/")) return setUpload("Pick a photo (JPG, PNG or WebP).");
    if (f.size > 5 * 1024 * 1024) return setUpload("Photos must be under 5 MB.");
    setUpload("Uploading…");
    try {
      if (isDemo || !storage) { set({ imageUrl: URL.createObjectURL(f), imageFrom: null }); setUpload("Photo added (demo: kept in this browser only)."); return; }
      const ext = (f.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
      const r = ref(storage, `content/banners/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
      await uploadBytes(r, f, { contentType: f.type, cacheControl: "public, max-age=31536000" });
      set({ imageUrl: await getDownloadURL(r), imageFrom: null }); setUpload("Photo uploaded.");
    } catch (e) { setUpload(`Upload failed: ${(e as Error).message}`); }
  };

  const save = async () => {
    setBusy(true); setProblems([]);
    try {
      const r = await callAdmin<{ ok: boolean; problems: string[] }>("admin_bannerSave", { ...b, link: { kind: b.link.kind, id: b.link.id, url: b.link.url } });
      if (!r.ok) setProblems(r.problems); else onDone(`Slot ${slot} is published${b.active ? " and live in the app" : " (paused)"}.`);
    } catch (e) { setProblems([(e as Error).message]); }
    finally { setBusy(false); }
  };

  return <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 360px", gap: 16, alignItems: "start" }} className="studio">
    <div style={{ display: "grid", gap: 12 }}>
      <Panel title="1 · Pick a design" right={<span className="meta">{TEMPLATES.length} templates for {TYPES.length} business types</span>}>
        <div className="toolbar" style={{ flexWrap: "wrap" }}>
          {TYPES.map((ty) => <button key={ty.id} className={`btn ${type === ty.id ? "" : "ghost"}`} onClick={() => pickType(ty.id)}>{TYPE_EMOJI[ty.id]} {ty.label}</button>)}
        </div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 12 }}>
          {TEMPLATES.filter((x) => x.type === type).map((x) => <button key={x.id} onClick={() => set({ templateId: x.id })} aria-pressed={x.id === b.templateId}
            style={{ border: x.id === b.templateId ? "3px solid var(--brand)" : "3px solid transparent", borderRadius: 22, padding: 2, background: "none", cursor: "pointer", textAlign: "left" }}>
            <BannerPreview b={sampleFor(x, b)} scale={0.62} />
            <div style={{ fontSize: 12, fontWeight: 700, padding: "4px 6px" }}>{x.name} <span className="meta">· {x.layout === "photo" ? "full photo" : x.layout}</span></div>
          </button>)}
        </div>
      </Panel>

      <Panel title="2 · What the button opens">
        <div className="toolbar" style={{ flexWrap: "wrap" }}>
          <div className="field"><label>Button opens</label>
            <select value={b.link.kind} onChange={(e) => { const k = e.target.value as LinkKind; set({ link: { kind: k, id: null, url: null }, imageFrom: null, ...(CTAS.includes(b.cta) || !b.cta ? { cta: KIND_CTA[k] } : {}) }); }}>
              {(Object.keys(LINK_LABEL) as LinkKind[]).map((k) => <option key={k} value={k}>{LINK_LABEL[k]}</option>)}
            </select></div>
          {b.link.kind !== "none" && <div className="field"><label>Button text</label>
            <input list="banner-ctas" value={b.cta} maxLength={16} onChange={(e) => set({ cta: e.target.value })} size={14} />
            <datalist id="banner-ctas">{CTAS.map((c) => <option key={c} value={c} />)}</datalist></div>}
        </div>
        {b.link.kind === "url" && <div className="field" style={{ marginTop: 8 }}><label>Web address (https only, opens outside the app)</label>
          <input value={b.link.url ?? ""} placeholder="https://" onChange={(e) => set({ link: { kind: "url", id: null, url: e.target.value } })} /></div>}
        {["listing", "car", "property", "shop"].includes(b.link.kind) && <TargetPicker kind={b.link.kind} current={b.link}
          onPick={(x) => set({
            link: { kind: b.link.kind, id: x.id, url: null, label: x.title },
            title: b.title || x.title.slice(0, 48), seller: b.seller || x.seller.slice(0, 60), priceText: b.priceText || x.priceText,
            ...(b.imageUrl || !x.imageUrl ? {} : { imageUrl: x.imageUrl, imageFrom: "target" as const }),
          })} />}
      </Panel>

      <Panel title="3 · Photo and words">
        <div className="toolbar" style={{ flexWrap: "wrap" }}>
          <UploadButton onFile={onFile} label={b.imageUrl ? "Replace photo" : "Upload photo"} />
          {b.imageUrl && <button className="btn ghost" onClick={() => set({ imageUrl: null, imageFrom: null })}>Remove photo</button>}
          <span className="meta">{upload || "Best 1200 × 720, JPG or PNG, under 5 MB."}{b.imageFrom === "target" ? " Using the linked item's own photo." : ""}</span>
        </div>
        <div className="field" style={{ marginTop: 8 }}><label>Headline ({b.title.length}/48)</label><input value={b.title} maxLength={48} onChange={(e) => set({ title: e.target.value })} placeholder={typeById(type)!.sample.title} /></div>
        <div className="field"><label>Advertiser · location ({b.seller.length}/60)</label><input value={b.seller} maxLength={60} onChange={(e) => set({ seller: e.target.value })} placeholder={typeById(type)!.sample.seller} /></div>
        <div className="toolbar" style={{ flexWrap: "wrap" }}>
          <div className="field"><label>Price (optional)</label><input value={b.priceText} maxLength={24} size={12} onChange={(e) => set({ priceText: e.target.value })} placeholder="K2,450" /></div>
          <div className="field"><label>Badge (optional)</label><input value={b.badge} maxLength={14} size={12} onChange={(e) => set({ badge: e.target.value })} placeholder="-10%, NEW, HOT" /></div>
        </div>
      </Panel>

      <Panel title="4 · Where and when">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center" }}>
          {(["welcome", "home"] as const).map((p) => <label key={p} style={{ display: "flex", flexDirection: "row", gap: 6, alignItems: "center", fontSize: 13, color: "var(--ink)" }}>
            <input type="checkbox" checked={b.placements.includes(p)} onChange={(e) => set({ placements: e.target.checked ? [...b.placements, p] : b.placements.filter((x) => x !== p) })} />
            {p === "welcome" ? "Welcome screen (before log in)" : "Home screen"}</label>)}
          <div className="field"><label>Ends on (optional)</label>
            <input type="date" value={b.endsAtMs ? new Date(b.endsAtMs).toISOString().slice(0, 10) : ""}
              onChange={(e) => set({ endsAtMs: e.target.value ? new Date(`${e.target.value}T23:59:00`).getTime() : null })} /></div>
          <label style={{ display: "flex", flexDirection: "row", gap: 6, alignItems: "center", fontSize: 13, color: "var(--ink)" }}><input type="checkbox" checked={b.active} onChange={(e) => set({ active: e.target.checked })} /> Show in app</label>
        </div>
      </Panel>
    </div>

    <div style={{ position: "sticky", top: 12, display: "grid", gap: 10 }}>
      <Panel title={`Preview · slot ${slot}`}>
        <div style={{ background: "#f3f1f5", borderRadius: 16, padding: 16, display: "grid", gap: 8, justifyItems: "center" }}>
          <span className="meta">How phones show it</span>
          <BannerPreview b={b} label={`SPONSORED · ${slot}`} scale={0.96} />
          <span className="meta">{t.name} · {typeById(t.type)!.label}</span>
        </div>
        {b.link.kind !== "none" && <p className="meta" style={{ margin: "8px 0 0" }}>“{b.cta || "…"}” opens {b.link.kind === "url" ? (b.link.url || "the web page") : (b.link.label ?? (b.link.id ? `${b.link.kind} ${b.link.id}` : `a ${b.link.kind}: pick one`))}</p>}
      </Panel>
      {problems.length > 0 && <div className="banner err" style={{ display: "block" }}><b>Fix before publishing:</b><ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
      <div className="toolbar">
        <button className="btn" onClick={save} disabled={busy}>{busy ? "Publishing…" : "Save & publish"}</button>
        <button className="btn ghost" onClick={() => onDone()}>Cancel</button>
      </div>
    </div>
  </div>;
}

function UploadButton({ onFile, label }: { onFile: (f: File | undefined) => void; label: string }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
    <button className="btn" onClick={() => input.current?.click()}>{label}</button>
  </>;
}

/** Search live products, cars, properties or shops; picking one fills empty words, the price and the photo. */
function TargetPicker({ kind, current, onPick }: { kind: LinkKind; current: Banner["link"]; onPick: (t: Target) => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Target[] | null>(null);
  const [err, setErr] = useState("");
  const noun = kind === "listing" ? "product" : kind;
  useEffect(() => {
    const h = setTimeout(() => {
      callAdmin<{ items: Target[] }>("admin_bannerTargets", { kind, q }).then((r) => { setItems(r.items); setErr(""); }).catch((e) => setErr((e as Error).message));
    }, 300);
    return () => clearTimeout(h);
  }, [kind, q]);
  const chosen = useMemo(() => items?.find((i) => i.id === current.id), [items, current.id]);
  return <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
    <div className="field"><label>Find the {noun} (name or ID)</label><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search live ${noun}s`} /></div>
    {current.id && <span className="meta">Linked: <b>{current.label ?? chosen?.title ?? current.id}</b></span>}
    {err && <span className="err">{err}</span>}
    <div style={{ display: "grid", gap: 4, maxHeight: 220, overflowY: "auto" }}>
      {items?.length === 0 && <span className="meta">No live {noun}s match.</span>}
      {items?.map((i) => <button key={i.id} onClick={() => onPick(i)} className="btn ghost"
        style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "flex-start", textAlign: "left", borderColor: i.id === current.id ? "var(--brand)" : undefined }}>
        {i.imageUrl ? <img src={i.imageUrl} alt="" style={{ width: 36, height: 36, borderRadius: 8, objectFit: "cover" }} /> : <span style={{ width: 36, fontSize: 22 }}>{KIND_EMOJI[kind]}</span>}
        <span style={{ flex: 1 }}><b>{i.title}</b><br /><span className="meta">{i.seller}</span></span><b>{i.priceText}</b>
      </button>)}
    </div>
  </div>;
}
