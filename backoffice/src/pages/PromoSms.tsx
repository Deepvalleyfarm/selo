import { useEffect, useState } from "react";
import { callAdmin } from "../lib/data";
import { useSession } from "../lib/session";
import { Page, Panel, StatePill, Table, useAction } from "../lib/ui";

/**
 * Promotional SMS (Super Admin only): one customer or a group, only people whose consent is recorded. The steps are
 * write → check who gets it and the cost → test to yourself → type the confirmation. Every message ends with an opt-out link.
 */
const K = (n: number) => `K ${(n / 100).toFixed(2)}`;
const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const NET: Record<string, string> = { airtel: "Airtel", mtn: "MTN", zamtel: "Zamtel" };
const SOURCE: Record<string, string> = { paper_form: "Paper form", online_form: "Online form", in_person: "In person", phone_call: "Phone call", sms_or_whatsapp: "SMS or WhatsApp", event: "Event sign-up", web_page: "Web page (selonachipa.com/sms)" };
const PROVINCES = ["Central", "Copperbelt", "Eastern", "Luapula", "Lusaka", "Muchinga", "Northern", "North-Western", "Southern", "Western"];
const who = (a: any) => a.mode === "one" ? `One customer, number ending ${String(a.msisdn ?? "").slice(-3)}` : [a.role === "SELLER" ? "Sellers" : a.role === "BUYER" ? "Customers" : "Everyone who agreed", a.province ? `in ${a.province}` : "", a.network ? `on ${NET[a.network]}` : ""].filter(Boolean).join(" ");
const BLANK = { id: undefined as string | undefined, name: "", text: "", audience: { mode: "group", msisdn: "", province: "", network: "", role: "" } as any };

export default function PromoSms() {
  const { admin } = useSession();
  const allowed = admin?.role === "super_admin";
  const [d, setD] = useState<any>(null), [failed, setFailed] = useState<string | null>(null), [form, setForm] = useState(BLANK), [check, setCheck] = useState<any>(null), [me, setMe] = useState(""), [typed, setTyped] = useState("");
  const [settings, setSettings] = useState<any>(null), [consent, setConsent] = useState({ numbers: "", source: "", date: "", evidence: "" }), [stop, setStop] = useState(""), [open, setOpen] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_sms_overview", {}).then((r: any) => { setD(r); setFailed(null); setSettings((s: any) => s ?? { ...r.settings, cost: r.settings.costPerPartNgwee == null ? "" : String(r.settings.costPerPartNgwee / 100) }); }).catch((e) => setFailed((e as Error).message));
  useEffect(() => { if (allowed) load(); }, [allowed]);
  if (!allowed) return <Page title="Promotional SMS"><Panel><p>Only Super Admins can see this page.</p></Panel></Page>;
  if (!d) return <Page title="Promotional SMS">{failed ? <div className="banner err">{failed}</div> : <div className="empty">Loading…</div>}</Page>;
  const change = (x: any) => { setForm({ ...form, ...x }); setCheck(null); setTyped(""); };
  const aud = (x: any) => change({ audience: { ...form.audience, ...x } });
  const draft = d.campaigns.find((c: any) => c.id === form.id);
  const tested = !!draft?.test?.ok && check;
  const ask = (msg: string) => { const r = prompt(`${msg}\nReason (kept in the audit log):`); return r && r.trim().length >= 5 ? r.trim() : null; };
  const review = async () => {
    const c = await run("admin_sms_preview", { text: form.text, audience: form.audience }, "Checked. Nothing has been sent.");
    if (!c) return;
    const s = await run("admin_sms_save", form, "Draft saved. Nothing has been sent.");
    if (s) { setForm({ ...form, id: s.id }); setCheck(c); setTyped(""); load(); }
  };
  const control = async (id: string, action: string) => { if (action === "cancel" && !confirm("Cancel this campaign? It can't be started again.")) return; if (await run("admin_sms_control", { id, action }, action === "pause" ? "Paused. A batch already on its way will still finish." : action === "resume" ? "Resumed." : "Cancelled.")) load(); };

  return <Page title="Promotional SMS" sub="Only people whose consent is recorded · every message ends with an opt-out link">
    <Msg />
    <div className="kpis">{[["Consent records", d.consentRecords], ["Opted out", d.optOuts], ["Sent today", `${d.sentToday} of ${d.settings.dailyLimit}`]].map(([l, v]) => <div className="kpi" key={l as string}><span>{l}</span><b>{v}</b></div>)}</div>
    <p className="mute">Gateways now: {d.gateway}. A campaign keeps the gateways it starts with.</p>
    {!d.consentRecords && <div className="banner">Nobody has agreed to promotional SMS yet, so there is nobody to send to. Record consent below first.</div>}

    <Panel title={form.id ? "Edit draft" : "New message"} right={form.id && <button className="link" onClick={() => { setForm(BLANK); setCheck(null); }}>Start a new one</button>}>
      <div className="row"><label>Campaign name<input value={form.name} onChange={(e) => change({ name: e.target.value })} placeholder="Weekend groceries" /></label>
        <label>Send to<select value={form.audience.mode} onChange={(e) => aud({ mode: e.target.value })}><option value="group">A group</option><option value="one">One customer</option></select></label>
        {form.audience.mode === "one" ? <label>Phone number<input value={form.audience.msisdn} onChange={(e) => aud({ msisdn: e.target.value })} placeholder="0977 123 456" /></label> : <>
          <label>Province<select value={form.audience.province ?? ""} onChange={(e) => aud({ province: e.target.value })}><option value="">All</option>{PROVINCES.map((p) => <option key={p}>{p}</option>)}</select></label>
          <label>Network<select value={form.audience.network ?? ""} onChange={(e) => aud({ network: e.target.value })}><option value="">All</option>{Object.entries(NET).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Role<select value={form.audience.role ?? ""} onChange={(e) => aud({ role: e.target.value })}><option value="">Everyone</option><option value="BUYER">Customers</option><option value="SELLER">Sellers</option></select></label></>}</div>
      {form.audience.mode === "group" && <p className="mute">{form.audience.province || form.audience.role ? "This group leaves out people without an account, because their province and role aren't known." : "This group includes people who agreed but have no account. Choosing a province or role leaves them out."}</p>}
      <label>Message<textarea rows={4} style={{ width: "100%" }} value={form.text} onChange={(e) => change({ text: e.target.value })} placeholder="SeloNaChipa: …" /></label>
      <p className="mute">The opt-out link is added to the end and counts towards the length. Emoji can't be sent. If the message doesn't name SeloNaChipa, "SeloNaChipa: " is added to the start, because the sender shows as Selo or Mabala.</p>
      <button className="btn sm" disabled={busy || form.name.trim().length < 3 || form.text.trim().length < 5} onClick={review}>Save draft and check</button>

      {check && <>
        <h4>Who gets it</h4>
        <p><b>{check.recipients}</b> {check.recipients === 1 ? "person" : "people"}: {check.withAccount} with an account, {check.withoutAccount} without · {check.parts} SMS part{check.parts === 1 ? "" : "s"} each ({check.length} characters) · {check.totalParts} parts in total · estimated cost <b>{check.costNgwee == null ? "not available (set the cost per part below)" : K(check.costNgwee)}</b> · {check.gateway}{check.days > 1 ? ` · about ${check.days} days at the daily limit` : ""}</p>
        <p>They will read: "{check.text}" and then the opt-out link.</p>
        <p className="mute">Left out: {check.leftOut.optedOut} opted out, {check.leftOut.noConsent} without recorded consent, {check.leftOut.blocked} suspended or closed accounts, {check.leftOut.otherGroup} outside this group, {check.leftOut.noAccount} without an account (their province and role aren't known).</p>
        <h4>Test it on your phone</h4>
        <div className="row"><label>Your number<input value={me} onChange={(e) => setMe(e.target.value)} placeholder="0977 123 456" /></label>
          <button className="btn sm out" disabled={busy || !me} onClick={async () => { await run("admin_sms_test", { id: form.id, msisdn: me }, "Test finished. The result is shown here."); load(); }}>Send test to myself</button>
          {draft?.test && <span className={draft.test.ok ? "mute" : "bad"}>{draft.test.ok ? `Test accepted ${when(draft.test.atMs)}` : `Test failed: ${draft.test.error}`}</span>}</div>
        <h4>Send</h4>
        <div className="row"><label>Type {check.confirm} to confirm<input value={typed} onChange={(e) => setTyped(e.target.value)} disabled={!tested || !check.recipients} /></label>
          <button className="btn" disabled={busy || !tested || !check.recipients || typed.trim().toUpperCase() !== check.confirm} onClick={async () => { if (await run("admin_sms_start", { id: form.id, confirm: typed }, "Started. Messages go out in small batches during the allowed hours.")) { setForm(BLANK); setCheck(null); load(); } }}>Start sending</button>
          {!tested && <span className="mute">Send yourself a test first.</span>}</div>
      </>}
    </Panel>

    <Panel title="Campaigns" right={<button className="link" onClick={load}>Refresh</button>}>
      <Table<any> rows={d.campaigns} empty="No campaigns yet." cols={[
        { h: "Campaign", r: (c) => <><b>{c.name}</b><div className="mute">{who(c.audience)}</div></> },
        { h: "Status", r: (c) => <><StatePill s={c.status} />{c.note && <div className="bad">{c.note}</div>}</> },
        { h: "Gateway", r: (c) => c.gateway ?? "—" },
        { h: "Progress", r: (c) => c.status === "draft" ? "—" : <>{c.counts.accepted} accepted of {c.counts.recipients}<div className="mute">{c.counts.refused} refused · {c.counts.unconfirmed} unconfirmed · {c.counts.skipped} skipped</div></> },
        { h: "Started", r: (c) => when(c.startedAtMs) },
        { h: "", r: (c) => <div className="row">
          {c.status === "draft" && <button className="link" onClick={() => { setForm({ id: c.id, name: c.name, text: c.text, audience: { ...BLANK.audience, ...c.audience } }); setCheck(null); setTyped(""); }}>Edit</button>}
          {c.status !== "draft" && <button className="link" disabled={busy} onClick={async () => setOpen(await run("admin_sms_campaign", { id: c.id }, "Results loaded."))}>Results</button>}
          {c.status === "running" && <button className="link" disabled={busy} onClick={() => control(c.id, "pause")}>Pause</button>}
          {c.status === "paused" && <button className="link" disabled={busy} onClick={() => control(c.id, "resume")}>Resume</button>}
          {["draft", "preparing", "running", "paused"].includes(c.status) && <button className="link" disabled={busy} onClick={() => control(c.id, "cancel")}>Cancel</button>}</div> },
      ]} />
      {open && <p><b>{open.name}</b>: {open.delivery ? `${open.delivery.delivered} delivered, ${open.delivery.failed} not delivered, out of ${open.delivery.reported} sent through SMSala. Beem gives no delivery reports for these.` : "delivery reports are not available for this campaign."} <button className="link" onClick={() => setOpen(null)}>Close</button></p>}
    </Panel>

    <Panel title="Record consent">
      <p className="mute">Only add people who agreed to get promotional SMS from SeloNaChipa. Accepting the terms, or letting sellers contact them, isn't enough.</p>
      <label>Phone numbers, one per line (up to 500)<textarea rows={4} style={{ width: "100%" }} value={consent.numbers} onChange={(e) => setConsent({ ...consent, numbers: e.target.value })} /></label>
      <div className="row"><label>How they agreed<select value={consent.source} onChange={(e) => setConsent({ ...consent, source: e.target.value })}><option value="">Choose</option>{d.sources.map((s: string) => <option key={s} value={s}>{SOURCE[s] ?? s}</option>)}</select></label>
        <label>Date they agreed<input type="date" value={consent.date} onChange={(e) => setConsent({ ...consent, date: e.target.value })} /></label>
        <label>Where the proof is kept<input value={consent.evidence} onChange={(e) => setConsent({ ...consent, evidence: e.target.value })} placeholder="Form or list name" /></label>
        <button className="btn sm" disabled={busy || !consent.numbers.trim() || !consent.source || !consent.date || consent.evidence.trim().length < 10} onClick={async () => { const r = await run("admin_sms_consent", consent, "Consent recorded.");
          if (r) { alert(`${r.saved} saved. ${r.stillOptedOut} saved but still opted out, because they opted out after that date. ${r.alreadyNewer} already had the same or newer consent. ${r.invalid} not valid Airtel, MTN or Zamtel numbers.`); setConsent({ numbers: "", source: "", date: "", evidence: "" }); load(); } }}>Record consent</button></div>
      <h4>Opt someone out</h4>
      <div className="row"><label>Phone number<input value={stop} onChange={(e) => setStop(e.target.value)} placeholder="0977 123 456" /></label>
        <button className="btn sm out" disabled={busy || !stop} onClick={async () => { const reason = ask("Stop promotional SMS to this number?"); if (reason && await run("admin_sms_optOut", { msisdn: stop, reason }, "Opted out.")) { setStop(""); load(); } }}>Opt out</button></div>
    </Panel>

    <Consents />

    {settings && <Panel title="Limits">
      <div className="row">{([["startHour", "Send from (hour)"], ["endHour", "Send until (hour)"], ["dailyLimit", "Messages per day"], ["weeklyPerCustomer", "Messages per customer per week"]] as const).map(([k, l]) =>
        <label key={k}>{l}<input type="number" value={settings[k]} onChange={(e) => setSettings({ ...settings, [k]: e.target.value })} /></label>)}
        <label>Cost per SMS part (K)<input type="number" step="0.01" value={settings.cost} onChange={(e) => setSettings({ ...settings, cost: e.target.value })} placeholder="Not set" /></label>
        <button className="btn sm" disabled={busy} onClick={async () => { const reason = ask("Save these limits?"); if (!reason) return; const { cost, ...s } = settings;
          if (await run("admin_sms_settings", { ...s, costPerPartNgwee: cost === "" ? null : Number(cost) * 100, reason }, "Limits saved.")) load(); }}>Save limits</button></div>
      <p className="mute">Zambian time. Outside these hours a running campaign waits and continues by itself.</p>
    </Panel>}
  </Page>;
}

/** Who agreed (counts), one number's record, and the public page's off switch and limits. */
function Consents() {
  const [d, setD] = useState<any>(null), [page, setPage] = useState<any>(null), [num, setNum] = useState(""), [hit, setHit] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_sms_consents", {}).then((r: any) => { setD(r); setPage(r.page); }).catch((e) => setD({ error: (e as Error).message }));
  useEffect(() => { load(); }, []);
  const ask = (msg: string) => { const r = prompt(`${msg}\nReason (kept in the audit log):`); return r && r.trim().length >= 5 ? r.trim() : null; };
  const find = async () => setHit(await run("admin_sms_consentLookup", { msisdn: num }, "Found. Viewing it is kept in the audit log."));
  const save = async (next: any, msg: string) => { const reason = ask(msg); if (reason && await run("admin_sms_consentPage", { ...next, reason }, "Saved.")) load(); };
  if (!d) return <Panel title="Who agreed"><div className="empty">Loading…</div></Panel>;
  if (d.error) return <Panel title="Who agreed"><div className="banner err">{d.error}</div></Panel>;
  return <>
    <Panel title="Who agreed">
      <Msg />
      <Table<any> rows={d.totals.map((t: any) => ({ ...t, id: t.source }))} empty="Nobody has agreed yet." cols={[{ h: "How they agreed", r: (t) => SOURCE[t.source] ?? t.source }, { h: "People", r: (t) => t.agreed }]} />
      {d.days.length > 0 && <><h4>Last 30 days</h4>
        <Table<any> rows={d.days.map((x: any) => ({ ...x, id: `${x.day}|${x.source}` }))} cols={[{ h: "Date", r: (x) => x.day }, { h: "How", r: (x) => SOURCE[x.source] ?? x.source }, { h: "Agreed", r: (x) => x.agreed }, { h: "Stopped since", r: (x) => x.stopped }]} />
        {d.partial && <p className="mute">Only the latest 5,000 people are counted by date.</p>}</>}
      <p className="mute">Campaigns reach everyone who agreed, with or without an account. Someone who turned promotions off in the app, or whose account is suspended or closed, is left out.</p>
      <h4>Find one number</h4>
      <div className="row"><label>Phone number<input value={num} onChange={(e) => { setNum(e.target.value); setHit(null); }} placeholder="0977 123 456" /></label><button className="btn sm out" disabled={busy || !num} onClick={find}>Find</button></div>
      {hit && <div><p><b>{hit.agreed ? "Has agreed to promotional SMS" : "Hasn't agreed to promotional SMS"}</b></p>
        {hit.consent ? <p>Agreed {when(hit.consent.atMs)} · {SOURCE[hit.consent.source] ?? hit.consent.source}{hit.consent.wording ? ` · "${hit.consent.wording}" (version ${hit.consent.wordingVersion})` : ""}{hit.consent.evidence ? ` · proof: ${hit.consent.evidence}` : ""}{hit.consent.recordedBy ? ` · recorded by ${hit.consent.recordedBy}` : ""}</p> : <p>No consent record.</p>}
        {hit.optedOutAtMs && <p>Opted out {when(hit.optedOutAtMs)}</p>}
        {hit.consent && <button className="btn sm out" disabled={busy} onClick={async () => { const reason = ask("Remove this consent record? The number gets no promotional SMS until the person agrees again."); if (reason && await run("admin_sms_consentRemove", { msisdn: num, reason }, "Consent removed.")) { setHit(null); load(); } }}>Remove consent</button>}</div>}
    </Panel>
    {page && <Panel title="Web page: selonachipa.com/sms">
      <p>The page is <b className={d.page.open ? "" : "bad"}>{d.page.open ? "open" : "closed"}</b>. {d.page.open ? "Anyone can enter their number, get a code and agree." : "Visitors see that it isn't open, and no codes are sent."}{" "}
        <button className="btn sm out" disabled={busy} onClick={() => save({ ...d.page, open: !d.page.open }, d.page.open ? "Close the page?" : "Open the page to everyone?")}>{d.page.open ? "Close the page" : "Open the page"}</button></p>
      <div className="row">{([["perNumberPerDay", "Codes per number per day"], ["perNumberPerMonth", "Codes per number in 30 days"], ["perAddressPerDay", "Codes per internet address per day"], ["perDay", "Codes per day in total"]] as const).map(([k, l]) =>
        <label key={k}>{l}<input type="number" value={page[k]} onChange={(e) => setPage({ ...page, [k]: e.target.value })} /></label>)}
        <button className="btn sm" disabled={busy} onClick={() => save({ ...page, open: d.page.open }, "Save these limits?")}>Save limits</button></div>
      <p className="mute">Each code is one SMS. The total per day is the most this page can cost.</p>
    </Panel>}
  </>;
}
