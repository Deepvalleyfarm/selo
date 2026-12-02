import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { call } from "../api";

/**
 * Restaurant owner's Growth Network: their own referral link and QR code, restaurants (independent or chains) they
 * brought in with activated branches and genuine orders, earnings, rewards wallet and benefits. A chain with many
 * branches counts as one referral (the business), with branch-level activity shown.
 */
const K = (n: number | null | undefined) => `K${((n ?? 0) / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (ms?: number | null) => ms ? new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Africa/Lusaka" }) : "—";
const STATE: Record<string, string> = { registered: "Registered", verification_pending: "Verification pending", verified: "Verified", active: "Active", revenue_generating: "Revenue-generating",
  inactive: "Inactive", suspended: "Suspended", disqualified: "Disqualified" };

export function Growth() {
  const [o, setO] = useState<any>(null), [rest, setRest] = useState<any>(null), [com, setCom] = useState<any>(null), [ben, setBen] = useState<any>(null), [rules, setRules] = useState<any>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [invite, setInvite] = useState(""), [showRules, setShowRules] = useState(false), [qr, setQr] = useState("");
  useEffect(() => { if (o?.share?.link) QRCode.toDataURL(o.share.link, { width: 300, margin: 1 }).then(setQr).catch(() => setQr("")); }, [o?.share?.link]);
  const load = () => {
    call("growth_overview").then(setO).catch((e) => setMsg({ ok: false, text: e.message }));
    call("growth_restaurantNetwork").then(setRest).catch(() => setRest({ restaurants: [] }));
    call("growth_commissions", { limit: 50 }).then(setCom).catch(() => undefined);
    call("growth_benefits").then(setBen).catch(() => undefined);
    call("growth_rules").then(setRules).catch(() => undefined);
  };
  useEffect(load, []);
  if (!o) return <><h2>Growth Network</h2>{msg ? <div className="banner err">{msg.text}</div> : <p className="mute">Loading…</p>}</>;
  const w = o.wallet, s = o.stats;
  const enrol = async () => { try { await call("growth_enrol", { accept: true, termsVersion: o.programme.termsVersion }); setMsg({ ok: true, text: "You've joined the Growth Network." }); setShowRules(false); load(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } };
  const sendInvite = async () => { try { const r = await call<any>("growth_invite", { msisdn: invite, sendSms: true }); setMsg({ ok: r.ok, text: r.message }); if (r.ok) setInvite(""); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } };
  return <>
    <div className="row between"><h2>Growth Network</h2><span className="pill">{o.tier.name}</span></div>
    {msg && <div className={`banner ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    {!o.programme.enabled && <div className="banner">The Growth Network is paused. Your link and existing rewards still work.</div>}
    {o.programme.enabled && !o.programme.accrualEnabled && <div className="banner">New rewards are paused for now; referrals you bring in are still linked to you.</div>}
    {!o.me.enrolled && <div className="card"><h3>Join the Growth Network</h3>
      <p>Invite restaurants, sellers, riders and customers to SeloNaChipa. You earn reward credits from the <b>completed, paid orders</b> they generate — never from sign-ups. Joining is free.
        Credits pay for promotions, deliveries, parcels and orders on SeloNaChipa; they can't be cashed out.</p>
      <button className="btn out sm" onClick={() => setShowRules(!showRules)}>{showRules ? "Hide" : "Read"} the programme rules</button>
      {showRules && rules && <div className="scroll" style={{ maxHeight: 320, marginTop: 12 }}>{rules.terms.map((t: any) => <div key={t.heading}><h4>{t.heading}</h4><p className="small">{t.body}</p></div>)}</div>}
      <p><button className="btn" disabled={!showRules} onClick={enrol}>I accept the rules — join</button> {!showRules && <span className="small mute">Read the rules first.</span>}</p></div>}

    <div className="kpis">
      <div className="kpi"><small>Available rewards</small><b>{K(w.availableNgwee)}</b></div>
      <div className="kpi"><small>Pending</small><b>{K(w.pendingNgwee)}</b><em className="small mute">settles after {Math.round(o.programme.settlementDelayHours / 24)} days</em></div>
      <div className="kpi"><small>Redeemed</small><b>{K(w.redeemedNgwee)}</b></div>
      <div className="kpi"><small>Reversed</small><b>{K(w.reversedNgwee)}</b></div>
      <div className="kpi"><small>Revenue-generating referrals</small><b>{s.revenueClients}</b><em className="small mute">of {s.direct} direct</em></div>
      <div className="kpi"><small>Eligible contribution from your network</small><b>{K(s.networkContributionNgwee)}</b></div>
    </div>

    <div className="card"><h3>Invite & share</h3>
      {o.share.linkDisabled ? <p className="banner err">Your invitation link is disabled. Contact SeloNaChipa support.</p> : <div className="row" style={{ alignItems: "flex-start", gap: 24, flexWrap: "wrap" }}>
        {qr && <a href={qr} download={`selonachipa-invite-${o.share.code}.png`} title="Download the QR code to print"><img src={qr} width={150} height={150} alt={`QR code for ${o.share.link}`} style={{ background: "#fff", padding: 6, borderRadius: 8 }} /></a>}
        <div style={{ flex: 1, minWidth: 240 }}>
          <p>Your code <b style={{ fontFamily: "monospace", fontSize: 20, letterSpacing: 2 }}>{o.share.code}</b></p>
          <p className="small" style={{ wordBreak: "break-all" }}>{o.share.link}</p>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button className="btn sm" onClick={() => { navigator.clipboard?.writeText(o.share.link); setMsg({ ok: true, text: "Link copied." }); }}>Copy link</button>
            <a className="btn sm out" href={o.share.whatsapp} target="_blank" rel="noreferrer">Share on WhatsApp</a>
            <a className="btn sm out" href={o.share.facebook} target="_blank" rel="noreferrer">Share on Facebook</a>
          </div>
          <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}><input value={invite} onChange={(e) => setInvite(e.target.value)} placeholder="Invite by phone: 097 123 4567" aria-label="Phone number to invite" />
            <button className="btn sm out" disabled={!invite} onClick={sendInvite}>Send invitation SMS</button></div>
          <p className="small mute">Phone invitations follow the person to whichever phone they sign up on.</p>
        </div></div>}
    </div>

    <div className="card"><h3>Restaurants you brought in</h3>
      <p className="small mute">A restaurant group with several branches counts once (the business). A restaurant becomes revenue-generating after it's verified, approved and completes a settled order.</p>
      {!rest ? <p className="mute">Loading…</p> : !rest.restaurants.length ? <p className="mute">None yet. Share your link with restaurant owners.</p> :
        <div className="scroll"><table className="tbl"><thead><tr><th>Restaurant</th><th>Status</th><th>Active branches</th><th>Settled orders</th><th>Your rewards</th><th>Joined</th></tr></thead>
          <tbody>{rest.restaurants.map((r: any) => <tr key={r.id}><td>{r.name}<div className="small mute">{r.ownership === "corporate" ? "Restaurant group" : "Independent"}</div></td>
            <td>{STATE[r.state] ?? r.state}</td><td>{r.activeBranches}</td><td>{r.settledOrders}</td><td>{K(r.earnedNgwee)}</td><td>{day(r.joinedAt)}</td></tr>)}</tbody></table></div>}
      {rest?.others && <p className="small">Also referred: {rest.others.BUYER ?? 0} customers · {rest.others.SELLER ?? 0} sellers · {rest.others.RIDER ?? 0} riders.</p>}
    </div>

    <div className="card"><h3>Earnings</h3>
      {!com ? <p className="mute">Loading…</p> : !com.items.length ? <p className="mute">No rewards yet. They appear when restaurants, customers or riders you invited complete paid orders.</p> :
        <div className="scroll"><table className="tbl"><thead><tr><th>Date</th><th>From</th><th>Level</th><th>Amount</th><th>Status</th></tr></thead>
          <tbody>{com.items.map((c: any) => <tr key={c.id}><td>{day(c.createdAt)}</td><td>{c.kind === "fee_discount" ? "Fee discount benefit" : `${c.category} · ${c.source}`}</td><td>{c.level || "—"}</td><td>{K(c.amountNgwee)}</td>
            <td>{c.status.replace("_", " ").toLowerCase()}<div className="small mute">{c.help}</div></td></tr>)}</tbody></table></div>}
    </div>

    {ben && (ben.grants.length > 0 || ben.campaigns.length > 0) && <div className="card"><h3>Subscription benefits & campaigns</h3>
      {ben.grants.map((g: any) => <p key={g.id}><b>{g.campaign}</b>: {g.type === "fee_discount" ? `${g.pct}% of your platform fees back as credits until ${day(g.validUntil)} (used ${K(g.usedNgwee)} of ${K(g.capNgwee)})` : `${K(g.amountNgwee)} ${g.type.replace("_", " ")}`} · {g.status}</p>)}
      {ben.campaigns.filter((c: any) => !c.claimed).map((c: any) => <p key={c.id}><b>{c.name}</b> — {c.description} <span className="small mute">({c.metric === "network_contribution" ? `${K(c.progress)} of ${K(c.target)}` : `${c.progress} of ${c.target}`}, ends {day(c.endAt)})</span></p>)}
    </div>}
    <p className="small mute">Rewards are credits for use on SeloNaChipa only — no cash-out, transfer or sale. Rewards from refunded or cancelled orders are reversed. Nothing here guarantees earnings.</p>
  </>;
}
