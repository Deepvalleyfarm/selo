import { useEffect, useState } from "react";
import { callAdmin } from "../../lib/data";
import { Drawer, Kpi, Panel, StatePill, Table, useAction } from "../../lib/ui";

/**
 * Franchise Phase 8 — multi-country configuration in the Global Franchise Control Centre.
 * Server: functions/src/country/admin.ts (every rule, gate and permission is enforced there; this page only asks).
 * SMS and payments are configured separately per country. Credentials live with the providers under Payment & SMS
 * providers (encrypted, write-only); nothing secret is shown or entered here.
 */
const mute = { color: "var(--mute)" };
const money = (n: number | null | undefined, cur: string, p = 2) => n == null ? "—" : `${cur} ${(n / 10 ** p).toLocaleString("en-GB", { minimumFractionDigits: p, maximumFractionDigits: p })}`;
const when = (ms?: number | null) => ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const csv = (v: unknown[] | undefined) => (v ?? []).join(", ");
const list = (s: string) => s.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
const STATUS_HELP: Record<string, string> = { planning: "Set up only: no messages or payments.", pilot: "Live for a limited launch.", active: "Fully live.", suspended: "Paused: no messages or payments." };

export function CountryConfig({ sa, countries }: { sa: boolean; countries: any[] }) {
  const [cc, setCc] = useState<string>(countries[0]?.code ?? "ZM");
  const [d, setD] = useState<any>(null), [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<"" | "profile" | "sms" | "payments" | "status" | "test" | "commerce" | "parcels" | "extras">("");
  const load = () => { setErr(null); return callAdmin("admin_countryConfig", { code: cc }).then(setD).catch((e) => setErr(String(e?.message ?? e))); };
  useEffect(() => { setD(null); load(); }, [cc]);
  const c = d?.country, cur = c?.currency ?? "", p = c?.precision ?? 2;
  const pilotReady = (d?.checklist ?? []).filter((i: any) => i.requiredFor === "pilot").every((i: any) => i.ok);
  const activeReady = (d?.checklist ?? []).every((i: any) => i.ok);
  const close = () => { setEdit(""); load(); };
  return <>
    <Panel title="Country configuration" right={<select aria-label="Country" value={cc} onChange={(e) => setCc(e.target.value)}>
      {countries.map((x) => <option key={x.code} value={x.code}>{x.name} ({x.code})</option>)}</select>}>
      <p style={mute}>Each country has its own profile, SMS setup and payment gateways. Zambia keeps its current Beem and Lipila setup until a Super Admin saves a Zambia-specific one.
        Add countries under <b>Countries & tax</b>; add provider credentials under <b>Payment & SMS providers</b>.</p>
      {err && <div className="banner err">{err}</div>}
      {!d && !err && <p style={mute}>Loading…</p>}
    </Panel>
    {d && <>
      <div className="kpis">
        <Kpi label="Operating status" value={c.operatingStatus} />
        <Kpi label="SMS this month" value={d.smsUsage?.messages ?? 0} />
        <Kpi label="SMS spend this month" value={money(d.smsUsage?.spendMinor ?? 0, d.sms?.pricing?.currency ?? cur, p)} />
        <Kpi label="SMS failures this month" value={d.smsUsage?.failures ?? 0} />
      </div>

      <Panel title="Activation checklist" right={sa && <button className="btn" onClick={() => setEdit("status")}>Change operating status</button>}>
        <p style={mute}>{STATUS_HELP[c.operatingStatus]} Pilot needs the first four items; active needs all of them. The server refuses a change until they pass.</p>
        <ul className="checklist">{d.checklist.map((i: any) => <li key={i.key}><StatePill s={i.ok ? "done" : "missing"} /> {i.label} <span style={mute}>· needed for {i.requiredFor}</span></li>)}</ul>
        <p style={mute}>Ready for pilot: <b>{pilotReady ? "yes" : "no"}</b> · ready for active: <b>{activeReady ? "yes" : "no"}</b></p>
        {(c.operatingStatusHistory ?? []).length > 0 && <Table<any> rows={[...c.operatingStatusHistory].reverse().map((h: any, i: number) => ({ id: String(i), ...h }))} cols={[
          { h: "When", r: (h) => when(h.atMs) }, { h: "Change", r: (h) => `${h.from} → ${h.to}` }, { h: "By", r: (h) => h.by }, { h: "Reason", r: (h) => h.reason }]} />}
      </Panel>

      <Panel title="Profile, settlement and compliance" right={sa && <button className="btn" onClick={() => setEdit("profile")}>Edit</button>}>
        <div className="tablewrap"><table><tbody>
          <tr><th>Currency</th><td>{cur} · {p} decimals · supported: {csv(c.supportedCurrencies ?? [cur])}</td></tr>
          <tr><th>Calling code · timezone · language</th><td>{c.callingCode || "—"} · {c.timezone || "—"} · {c.language || "—"}</td></tr>
          <tr><th>Tax</th><td>{c.tax?.mode ?? "not_configured"}{c.tax?.ratePct ? ` · ${c.tax.label || "tax"} ${c.tax.ratePct}%` : ""} <span style={mute}>(edit under Countries & tax)</span></td></tr>
          <tr><th>Sign-up</th><td>{c.signupOpen === false ? "paused" : ["pilot", "active"].includes(c.operatingStatus) ? "open" : `opens at pilot`}{c.code !== "ZM" && ` · seller/agent fee: ${c.registrationFeeMinor == null ? "not set (closed to sellers and agents)" : money(c.registrationFeeMinor, cur, p)}`}</td></tr>
          <tr><th>Settlement</th><td>{c.settlement ? `${c.settlement.currency} · payouts after ${c.settlement.payoutDelayDays} day(s)` : "—"}</td></tr>
          <tr><th>Delivery</th><td>{c.delivery ? `${c.delivery.enabled ? "on" : "off"} · ${c.delivery.distanceUnit}` : "—"}</td></tr>
          <tr><th>KYC documents</th><td>{csv(c.compliance?.kycDocuments) || "—"}</td></tr>
          <tr><th>Legal review</th><td>{c.compliance?.legalReview ? <><StatePill s={c.compliance.legalReview.status} /> {c.compliance.legalReview.reviewer} {c.compliance.legalReview.firm}</> : "—"}</td></tr>
          <tr><th>Policies</th><td>{["termsUrl", "privacyUrl", "refundPolicyUrl"].map((k) => c.policies?.[k] ? <div key={k}><a href={c.policies[k]} target="_blank" rel="noreferrer">{k.replace("Url", "")}</a></div> : null)}{!c.policies && "—"}</td></tr>
        </tbody></table></div>
      </Panel>

      <Panel title="Local prices (buying and selling)" right={sa && cc !== "ZM" && <button className="btn" onClick={() => setEdit("commerce")}>Edit local prices</button>}>
        {cc === "ZM" ? <p style={mute}>Zambia's fees are set under <b>Fees & config</b> and <b>Vehicle tariffs</b>.</p>
          : !d.commerce ? <p style={mute}>Not set. Buying and selling in {c.name} stays closed: listings can be created, but no order can be placed until local prices are saved and switched on.</p>
          : <div className="tablewrap"><table><tbody>
            <tr><th>Buying and selling</th><td><StatePill s={d.commerce.enabled ? "open" : "closed"} /> {d.commerce.enabled && !["pilot", "active"].includes(c.operatingStatus) && <span style={mute}>(opens when the country is in pilot or active)</span>}</td></tr>
            <tr><th>Delivery fee</th><td>{money(d.commerce.deliveryBaseMinor, cur, p)} + {money(d.commerce.deliveryPerKmMinor, cur, p)} per km · minimum {money(d.commerce.deliveryMinMinor, cur, p)}</td></tr>
            <tr><th>Seller platform fee</th><td>{money(d.commerce.sellerPlatformFeeMinor, cur, p)} per order (never more than the goods)</td></tr>
            <tr><th>Rider shares</th><td>platform {d.commerce.riderPlatformFeePct}% · Social Fund {d.commerce.socialFundPct}% of the delivery fee</td></tr>
            <tr><th>Buyer fees</th><td>service {d.commerce.buyerServiceFeePct}% · payment processing {d.commerce.paymentProcessingPct}%</td></tr>
            <tr><th>Minimum order</th><td>{d.commerce.minOrderMinor ? money(d.commerce.minOrderMinor, cur, p) : "none"}</td></tr>
            <tr><th>Mobile money limit</th><td>{d.commerce.maxPaymentMinor ? <>{money(d.commerce.maxPaymentMinor, cur, p)} per payment; larger orders are paid in parts</> : "not set: every order is one payment"}{Object.entries(d.commerce.maxPaymentByProvider ?? {}).map(([n, v]) => ` · ${n} ${money(v as number, cur, p)}`)}</td></tr>
          </tbody></table></div>}
        {cc !== "ZM" && <p style={mute}>Orders are priced, paid, held and paid out in {cur || "the country's currency"}. Buyer, seller and the paying wallet must be in {c.name}. Parcels and the optional extras below are switched on separately.</p>}
      </Panel>

      <Panel title="Parcels and business logistics" right={sa && cc !== "ZM" && <button className="btn" onClick={() => setEdit("parcels")}>Edit parcel prices</button>}>
        {cc === "ZM" ? <p style={mute}>Zambia's parcel prices are set under <b>Fees & config</b> and <b>Vehicle tariffs</b>.</p>
          : !d.commerce?.parcels ? <p style={mute}>Not set. Parcels, business shipments and courier bookings in {c.name} stay closed until parcel prices are saved and switched on. Cities come from <b>Zones & cities</b>.</p>
          : <div className="tablewrap"><table><tbody>
            <tr><th>Parcels</th><td><StatePill s={d.commerce.parcels.enabled ? "open" : "closed"} /> {d.commerce.parcels.enabled && !["pilot", "active"].includes(c.operatingStatus) && <span style={mute}>(opens when the country is in pilot or active)</span>}</td></tr>
            <tr><th>Delivery fee</th><td>{money(d.commerce.parcels.baseMinor, cur, p)} + {money(d.commerce.parcels.perKmMinor, cur, p)} per km · minimum {money(d.commerce.parcels.minMinor, cur, p)}</td></tr>
            <tr><th>Sending fee</th><td>{d.commerce.parcels.sendingFeePct}% of delivery (cap {d.commerce.parcels.sendingFeeCapPct}%) · minimum {money(d.commerce.parcels.minSendingMinor, cur, p)}</td></tr>
            <tr><th>Rider shares</th><td>platform {d.commerce.parcels.riderPlatformFeePct}% · Social Fund {d.commerce.parcels.socialFundPct}%</td></tr>
            <tr><th>Heavy parcels</th><td>{money(d.commerce.parcels.heavyPerKgMinor, cur, p)} per kg over the free weight</td></tr>
            <tr><th>Insurance</th><td>{d.commerce.parcels.insurancePct}% of declared value · minimum {money(d.commerce.parcels.insuranceMinMinor, cur, p)} · up to {money(d.commerce.parcels.insuranceMaxDeclaredMinor, cur, p)}</td></tr>
          </tbody></table></div>}
        {cc !== "ZM" && <p style={mute}>Senders, receivers, riders and paying wallets must be in {c.name}; everything is charged and paid out in {cur || "the country's currency"}. Inter-town routes stay Zambia-only for now.</p>}
      </Panel>

      <Panel title="Optional extras" right={sa && cc !== "ZM" && <button className="btn" onClick={() => setEdit("extras")}>Edit extras</button>}>
        {cc === "ZM" ? <p style={mute}>All extras are on in Zambia.</p>
          : <div className="tablewrap"><table><tbody>
            <tr><th>Restaurants</th><td><StatePill s={d.commerce?.extras?.restaurants ? "on" : "off"} /></td></tr>
            <tr><th>Pickup SMS</th><td><StatePill s={d.commerce?.extras?.pickupSms ? "on" : "off"} /> {d.commerce?.extras?.pickupSms && <>fee {money(d.commerce.extras.pickupSmsFeeMinor ?? 0, cur, p)}</>}</td></tr>
            <tr><th>SMS coupons</th><td><StatePill s={d.commerce?.extras?.coupons ? "on" : "off"} /></td></tr>
            <tr><th>Growth Rewards credits</th><td><StatePill s={d.commerce?.extras?.growth ? "on" : "off"} /> {d.commerce?.extras?.growth && <>budget {money(d.commerce.extras.growthMonthlyBudgetMinor ?? 0, cur, p)} a month · {money(d.commerce.extras.growthTotalBudgetMinor ?? 0, cur, p)} in all</>}</td></tr>
          </tbody></table></div>}
      </Panel>

      <Panel title="SMS and communications" right={<>{sa && <button className="btn" onClick={() => setEdit("sms")}>Edit SMS setup</button>}
        <button className="btn ghost" style={{ marginLeft: 8 }} onClick={() => setEdit("test")}>Send test SMS</button></>}>
        {!d.sms ? <p style={mute}>{cc === "ZM" ? "No Zambia-specific setup: messages use the current SMS route (Beem, or the provider chosen under Payment & SMS providers)." : "Not set up. Messages to this country are refused until an SMS setup is saved and enabled."}</p>
          : <div className="tablewrap"><table><tbody>
            <tr><th>Status</th><td><StatePill s={d.sms.enabled ? "enabled" : "disabled"} /></td></tr>
            <tr><th>Primary · backup</th><td>{name(d.providers.sms, d.sms.primary)} · {d.sms.backup ? name(d.providers.sms, d.sms.backup) : "none"} {d.sms.autoFailover ? "(automatic failover)" : "(no automatic failover)"}</td></tr>
            <tr><th>Sender ID</th><td>{d.sms.senderId}</td></tr>
            <tr><th>Destinations</th><td>prefixes {csv(d.sms.destinations.prefixes)} · lengths {csv(d.sms.destinations.lengths)}</td></tr>
            <tr><th>Price · attempts</th><td>{money(d.sms.pricing.perSegmentMinor, d.sms.pricing.currency, p)} per SMS segment · {d.sms.retry.maxAttempts} attempt(s) per provider</td></tr>
            <tr><th>Limits</th><td>{d.sms.limits.dailyMessages || "no"} daily limit · {d.sms.limits.monthlySpendCapMinor ? money(d.sms.limits.monthlySpendCapMinor, d.sms.pricing.currency, p) : "no"} monthly cap</td></tr>
            <tr><th>Template wording</th><td>{Object.keys(d.sms.templateOverrides ?? {}).length ? Object.entries(d.sms.templateOverrides).map(([k, v]: any) => <div key={k}><b>{k}</b>: {v}</div>) : "default wording"}</td></tr>
          </tbody></table></div>}
        {d.smsUsage?.byProvider && <><h4>Usage by provider (this month)</h4><Table<any> rows={Object.entries(d.smsUsage.byProvider).map(([id, u]: any) => ({ id, ...u }))} cols={[
          { h: "Provider", r: (u) => name(d.providers.sms, u.id) }, { h: "Sent", r: (u) => u.sent ?? 0 }, { h: "Failed", r: (u) => u.failed ?? 0 },
          { h: "Spend", r: (u) => money(u.spendMinor ?? 0, d.sms?.pricing?.currency ?? cur, p) }]} /></>}
        {(d.recentSmsErrors ?? []).length > 0 && <><h4>Recent errors</h4><Table<any> rows={d.recentSmsErrors.map((e: any, i: number) => ({ id: String(i), ...e }))} cols={[
          { h: "When", r: (e) => when(e.atMs) }, { h: "To", r: (e) => e.to }, { h: "Provider", r: (e) => name(d.providers.sms, e.providerId) }, { h: "Attempt", r: (e) => e.attempt }, { h: "Error", r: (e) => e.error }]} /></>}
      </Panel>

      <Panel title="Payment gateways" right={sa && <button className="btn" onClick={() => setEdit("payments")}>Edit gateways</button>}>
        {!d.payments ? <p style={mute}>{cc === "ZM" ? "No Zambia-specific routing: payments use the current route (Lipila, or the provider chosen under Payment & SMS providers)." : "Not set up. Payments in this country are refused; nothing falls back to Zambian Lipila."}</p>
          : <><p>Live routing: <StatePill s={d.payments.routingEnabled ? "on" : "off"} /> {d.payments.autoFailover ? "· collections fail over to the next gateway" : "· no automatic failover"}. Payouts never fail over automatically.</p>
            <Table<any> rows={[...d.payments.gateways].sort((a: any, b: any) => a.priority - b.priority).map((g: any) => ({ id: g.providerId, ...g }))} cols={[
              { h: "Priority", r: (g) => g.priority }, { h: "Gateway", r: (g) => name(d.providers.payments, g.providerId) },
              { h: "Mode", r: (g) => <StatePill s={g.mode} /> }, { h: "Enabled", r: (g) => g.enabled ? "yes" : "no" },
              { h: "Currencies", r: (g) => csv(g.currencies) }, { h: "Limits", r: (g) => `${money(g.minMinor, cur, p)} – ${money(g.maxMinor, cur, p)}` },
              { h: "Fees", r: (g) => `${g.feePct}% + ${money(g.feeFixedMinor, cur, p)}` }, { h: "Settlement account", r: (g) => g.settlementAccountHint || "—" },
              { h: "Health", r: (g) => { const h = d.health.byProvider[g.providerId === "env" ? "env_payments" : g.providerId]; return h ? `${h.ok} ok · ${h.fail} failed` : "—"; } }]} /></>}
        <p style={mute}>Webhooks, callbacks, refunds and reconciliation keep using each provider's existing setup (Payment & SMS providers → webhook link). There is one payment system; this only chooses which provider serves which country.</p>
      </Panel>
    </>}
    {d && edit === "profile" && <ProfileDrawer c={c} reference={d?.reference} onClose={close} />}
    {d && edit === "status" && <StatusDrawer c={c} checklist={d.checklist} onClose={close} />}
    {d && edit === "sms" && <SmsDrawer cc={cc} c={c} sms={d.sms} providers={d.providers.sms} onClose={close} />}
    {d && edit === "payments" && <PaymentsDrawer cc={cc} c={c} pay={d.payments} providers={d.providers.payments} onClose={close} />}
    {d && edit === "test" && <TestDrawer cc={cc} c={c} onClose={close} />}
    {d && edit === "commerce" && <CommerceDrawer cc={cc} c={c} com={d.commerce} onClose={close} />}
    {d && edit === "parcels" && <ParcelsDrawer cc={cc} c={c} pc={d.commerce?.parcels} onClose={close} />}
    {d && edit === "extras" && <ExtrasDrawer cc={cc} c={c} ex={d.commerce?.extras} onClose={close} />}
  </>;
}

const name = (ps: any[], id: string | null) => !id ? "—" : ps.find((p) => p.id === id)?.name ?? id;

function ProfileDrawer({ c, reference, onClose }: { c: any; reference?: any; onClose: () => void }) {
  const rp = reference?.profile ?? {};
  const [f, setF] = useState(() => ({ callingCode: c.callingCode || rp.callingCode || "", timezone: c.timezone || rp.timezone || "", language: c.language || rp.language || "",
    supported: csv(c.supportedCurrencies ?? [c.currency]), settleCur: c.settlement?.currency ?? c.currency, payoutDelayDays: c.settlement?.payoutDelayDays ?? 0,
    settleNotes: c.settlement?.notes ?? "", deliveryOn: c.delivery?.enabled !== false, unit: c.delivery?.distanceUnit ?? "km", kyc: (c.compliance?.kycDocuments ?? []).join("\n"),
    dataProtection: c.compliance?.dataProtection ?? "", regulatorNotes: c.compliance?.regulatorNotes ?? "", review: c.compliance?.legalReview?.status ?? "not_started",
    reviewer: c.compliance?.legalReview?.reviewer ?? "", firm: c.compliance?.legalReview?.firm ?? "", reviewDate: c.compliance?.legalReview?.dateMs ? new Date(c.compliance.legalReview.dateMs).toISOString().slice(0, 10) : "",
    reviewNote: c.compliance?.legalReview?.note ?? "", signupOpen: c.signupOpen !== false,
    fee: c.registrationFeeMinor == null ? "" : String(c.registrationFeeMinor / 10 ** (c.precision ?? 2)), terms: c.policies?.termsUrl ?? "", privacy: c.policies?.privacyUrl ?? "", refund: c.policies?.refundPolicyUrl ?? "" }));
  const { busy, run, Msg } = useAction();
  const s = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  return <Drawer title={`Profile — ${c.name}`} onClose={onClose}><div className="form">
    <h4>Country profile</h4>
    <p style={mute}>Currency: <b>{c.currency || rp.currency || "—"}</b> (changed under Countries &amp; tax).{(!c.callingCode || !c.timezone || !c.language) && rp.callingCode ? " Blank fields are filled from the reference data for this country; check them and save." : ""}</p>
    <div className="field"><label htmlFor="cp-cc">Calling code</label><input id="cp-cc" placeholder="+260" value={f.callingCode} onChange={s("callingCode")} /></div>
    <div className="field"><label htmlFor="cp-tz">Timezone</label><input id="cp-tz" placeholder="Africa/Lusaka" value={f.timezone} onChange={s("timezone")} /></div>
    <div className="field"><label htmlFor="cp-lg">Language code</label><input id="cp-lg" placeholder="en" value={f.language} onChange={s("language")} /></div>
    <h4>Money</h4>
    <div className="field"><label htmlFor="cp-sc">Supported currencies ({c.currency} always included)</label><input id="cp-sc" value={f.supported} onChange={s("supported")} /></div>
    <div className="field"><label htmlFor="cp-st">Settlement currency</label><input id="cp-st" value={f.settleCur} onChange={s("settleCur")} /></div>
    <div className="field"><label htmlFor="cp-pd">Payout delay (days)</label><input id="cp-pd" type="number" min={0} max={30} value={f.payoutDelayDays} onChange={s("payoutDelayDays")} /></div>
    <div className="field"><label htmlFor="cp-sn">Settlement notes</label><textarea id="cp-sn" rows={2} value={f.settleNotes} onChange={s("settleNotes")} /></div>
    <label className="check"><input type="checkbox" checked={f.deliveryOn} onChange={s("deliveryOn")} /> Delivery available in this country</label>
    <div className="field"><label htmlFor="cp-du">Distance unit</label><select id="cp-du" value={f.unit} onChange={s("unit")}><option value="km">km</option><option value="mi">mi</option></select></div>
    <h4>Sign-up</h4>
    <label className="check"><input type="checkbox" checked={f.signupOpen} onChange={s("signupOpen")} /> People with a {c.name} number can sign up (only while the country is in pilot or active)</label>
    {c.code !== "ZM" && <div className="field"><label htmlFor="cp-fee">Seller and agent registration fee in {c.currency} (blank = seller and agent sign-up not open yet; 0 = free)</label>
      <input id="cp-fee" value={f.fee} onChange={s("fee")} /></div>}
    {c.code === "ZM" && <p style={mute}>Zambia's registration fee is set under Configuration.</p>}
    <div className="field"><label htmlFor="cp-kyc">KYC documents required (one per line)</label><textarea id="cp-kyc" rows={4} value={f.kyc} onChange={s("kyc")} /></div>
    {reference?.kyc?.length > 0 && <button type="button" className="btn ghost" onClick={() => setF({ ...f, kyc: reference.kyc.join("\n") })}>Use the documents SeloNaChipa already collects</button>}
    <div className="field"><label htmlFor="cp-dp">Data protection notes</label><textarea id="cp-dp" rows={2} value={f.dataProtection} onChange={s("dataProtection")} /></div>
    <div className="field"><label htmlFor="cp-rn">Regulator notes</label><textarea id="cp-rn" rows={2} value={f.regulatorNotes} onChange={s("regulatorNotes")} /></div>
    <div className="field"><label htmlFor="cp-lr">Local legal review</label><select id="cp-lr" value={f.review} onChange={s("review")}>
      {["not_started", "in_progress", "approved", "rejected"].map((x) => <option key={x} value={x}>{x.replace("_", " ")}</option>)}</select></div>
    <div className="field"><label htmlFor="cp-rv">Reviewer</label><input id="cp-rv" value={f.reviewer} onChange={s("reviewer")} /></div>
    <div className="field"><label htmlFor="cp-rf">Law firm</label><input id="cp-rf" value={f.firm} onChange={s("firm")} /></div>
    <div className="field"><label htmlFor="cp-rd">Review date</label><input id="cp-rd" type="date" value={f.reviewDate} onChange={s("reviewDate")} /></div>
    <div className="field"><label htmlFor="cp-rno">Review note</label><textarea id="cp-rno" rows={2} value={f.reviewNote} onChange={s("reviewNote")} /></div>
    <p style={mute}>Recording a review here does not make anything legally enforceable; it records that the review took place.</p>
    <div className="field"><label htmlFor="cp-t">Terms (https link)</label><input id="cp-t" value={f.terms} onChange={s("terms")} /></div>
    <div className="field"><label htmlFor="cp-p">Privacy policy (https link)</label><input id="cp-p" value={f.privacy} onChange={s("privacy")} /></div>
    <div className="field"><label htmlFor="cp-r">Refund policy (https link)</label><input id="cp-r" value={f.refund} onChange={s("refund")} /></div>
    {reference?.policies && <button type="button" className="btn ghost" onClick={() => setF({ ...f, terms: reference.policies.termsUrl, privacy: reference.policies.privacyUrl, refund: reference.policies.refundPolicyUrl })}>
      Use SeloNaChipa's published Terms, Privacy Policy and refund page</button>}
    <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_countryProfile_save", { code: c.code, callingCode: f.callingCode, timezone: f.timezone, language: f.language, supportedCurrencies: list(f.supported),
      settlement: { currency: f.settleCur, payoutDelayDays: Number(f.payoutDelayDays), notes: f.settleNotes }, delivery: { enabled: f.deliveryOn, distanceUnit: f.unit },
      compliance: { kycDocuments: f.kyc.split("\n").map((x: string) => x.trim()).filter(Boolean), dataProtection: f.dataProtection, regulatorNotes: f.regulatorNotes,
        legalReview: { status: f.review, reviewer: f.reviewer, firm: f.firm, dateMs: f.reviewDate ? Date.parse(f.reviewDate) : null, note: f.reviewNote } },
      policies: { termsUrl: f.terms, privacyUrl: f.privacy, refundPolicyUrl: f.refund }, signupOpen: f.signupOpen,
      registrationFeeMinor: f.fee.trim() === "" ? null : Math.round(Number(f.fee) * 10 ** (c.precision ?? 2)) }, "Profile saved.")) onClose(); }}>Save profile</button><Msg />
  </div></Drawer>;
}

function StatusDrawer({ c, checklist, onClose }: { c: any; checklist: any[]; onClose: () => void }) {
  const [to, setTo] = useState(c.operatingStatus), [reason, setReason] = useState("");
  const { busy, run, Msg } = useAction();
  const missing = checklist.filter((i) => !i.ok && (to === "active" || (to === "pilot" && i.requiredFor === "pilot")));
  return <Drawer title={`Operating status — ${c.name}`} onClose={onClose}><div className="form">
    <div className="field"><label htmlFor="os-to">New status</label><select id="os-to" value={to} onChange={(e) => setTo(e.target.value)}>
      {["planning", "pilot", "active", "suspended"].map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
    <p style={mute}>{STATUS_HELP[to]}</p>
    {missing.length > 0 && <div className="banner err">Not ready: {missing.map((m) => m.label).join("; ")}.</div>}
    <div className="field"><label htmlFor="os-r">Reason (kept in the history and audit log)</label><textarea id="os-r" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
    <button className="btn" disabled={busy || missing.length > 0} onClick={async () => { if (await run("admin_country_setOperatingStatus", { code: c.code, status: to, reason }, "Status changed.")) onClose(); }}>Change status</button><Msg />
  </div></Drawer>;
}

function SmsDrawer({ cc, c, sms, providers, onClose }: { cc: string; c: any; sms: any; providers: any[]; onClose: () => void }) {
  const [f, setF] = useState(() => ({ enabled: sms?.enabled ?? false, primary: sms?.primary ?? "", backup: sms?.backup ?? "", autoFailover: sms?.autoFailover !== false, senderId: sms?.senderId ?? "SeloNaChipa",
    prefixes: csv(sms?.destinations?.prefixes), lengths: csv(sms?.destinations?.lengths ?? [9]), price: sms ? String(sms.pricing.perSegmentMinor / 10 ** (c.precision ?? 2)) : "", priceCur: sms?.pricing?.currency ?? c.currency,
    attempts: sms?.retry?.maxAttempts ?? 2, daily: sms?.limits?.dailyMessages ?? 0, cap: sms ? String(sms.limits.monthlySpendCapMinor / 10 ** (c.precision ?? 2)) : "0",
    overrides: Object.entries(sms?.templateOverrides ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"), deliveryReports: sms?.deliveryReports !== false, reason: "" }));
  const { busy, run, Msg } = useAction();
  const s = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const minor = (v: string) => Math.round(Number(v || 0) * 10 ** (c.precision ?? 2));
  const usable = providers.filter((p) => p.status !== "disabled");
  return <Drawer title={`SMS setup — ${c.name}`} onClose={onClose}><div className="form">
    <label className="check"><input type="checkbox" checked={f.enabled} onChange={s("enabled")} /> Enabled (send this country's messages through this setup)</label>
    {cc === "ZM" && <div className="banner">Enabling a Zambia setup replaces the current Zambian SMS route for every message. Leave it off to keep things as they are.</div>}
    <div className="field"><label htmlFor="sm-p">Primary provider</label><select id="sm-p" value={f.primary} onChange={s("primary")}><option value="">Choose…</option>{usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
    <div className="field"><label htmlFor="sm-b">Backup provider</label><select id="sm-b" value={f.backup} onChange={s("backup")}><option value="">None</option>{usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
    <label className="check"><input type="checkbox" checked={f.autoFailover} onChange={s("autoFailover")} /> Fail over to the backup automatically</label>
    <div className="field"><label htmlFor="sm-s">Sender ID (3–11 letters or digits; must be registered with the provider)</label><input id="sm-s" value={f.senderId} onChange={s("senderId")} /></div>
    <div className="field"><label htmlFor="sm-px">Mobile network prefixes after the calling code</label><input id="sm-px" value={f.prefixes} onChange={s("prefixes")} placeholder="e.g. 97, 77, 96" /></div>
    <div className="field"><label htmlFor="sm-l">National number lengths</label><input id="sm-l" value={f.lengths} onChange={s("lengths")} /></div>
    <div className="field"><label htmlFor="sm-pr">Price per SMS segment</label><input id="sm-pr" value={f.price} onChange={s("price")} /></div>
    <div className="field"><label htmlFor="sm-pc">Price currency</label><input id="sm-pc" value={f.priceCur} onChange={s("priceCur")} /></div>
    <div className="field"><label htmlFor="sm-a">Attempts per provider (1–3; only network errors and timeouts are retried)</label><input id="sm-a" type="number" min={1} max={3} value={f.attempts} onChange={s("attempts")} /></div>
    <div className="field"><label htmlFor="sm-d">Daily message limit (0 = none)</label><input id="sm-d" type="number" min={0} value={f.daily} onChange={s("daily")} /></div>
    <div className="field"><label htmlFor="sm-c">Monthly spend cap (0 = none)</label><input id="sm-c" value={f.cap} onChange={s("cap")} /></div>
    <div className="field"><label htmlFor="sm-o">Template wording (one per line: TEMPLATE=text, with {"{1}"}, {"{2}"} for the template's values)</label><textarea id="sm-o" rows={4} value={f.overrides} onChange={s("overrides")} placeholder="ORDER_CONFIRMED=Your order {1} from {2} is confirmed." /></div>
    <label className="check"><input type="checkbox" checked={f.deliveryReports} onChange={s("deliveryReports")} /> Record delivery reports</label>
    <div className="field"><label htmlFor="sm-r">Reason (audit log)</label><input id="sm-r" value={f.reason} onChange={s("reason")} /></div>
    <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_countrySms_save", { code: cc, enabled: f.enabled, primary: f.primary || null, backup: f.backup || null, autoFailover: f.autoFailover,
      senderId: f.senderId, destinations: { prefixes: list(f.prefixes), lengths: list(f.lengths) }, pricing: { perSegmentMinor: minor(f.price), currency: f.priceCur },
      retry: { maxAttempts: Number(f.attempts) }, limits: { dailyMessages: Number(f.daily), monthlySpendCapMinor: minor(f.cap) },
      templateOverrides: Object.fromEntries(f.overrides.split("\n").map((l: string) => l.split("=")).filter((x: string[]) => x.length > 1).map(([k, ...v]: string[]) => [k.trim(), v.join("=").trim()])),
      deliveryReports: f.deliveryReports, reason: f.reason }, "SMS setup saved.")) onClose(); }}>Save SMS setup</button><Msg />
  </div></Drawer>;
}

function CommerceDrawer({ cc, c, com, onClose }: { cc: string; c: any; com: any; onClose: () => void }) {
  const P = c.precision ?? 2, cur = c.currency;
  const major = (m: number | undefined, dflt = "") => m == null ? dflt : String(m / 10 ** P);
  const [f, setF] = useState({ base: major(com?.deliveryBaseMinor), perKm: major(com?.deliveryPerKmMinor), min: major(com?.deliveryMinMinor, "0"), fee: major(com?.sellerPlatformFeeMinor),
    minOrder: major(com?.minOrderMinor, "0"), service: String(com?.buyerServiceFeePct ?? 0), riderPct: String(com?.riderPlatformFeePct ?? 8), fund: String(com?.socialFundPct ?? 5),
    processing: String(com?.paymentProcessingPct ?? 0), maxPay: major(com?.maxPaymentMinor || undefined), maxBy: Object.entries(com?.maxPaymentByProvider ?? {}).map(([k, v]) => `${k}=${(v as number) / 10 ** P}`).join(", ") });
  const [enabled, setEnabled] = useState<boolean>(com?.enabled ?? false), [reason, setReason] = useState(""), [confirm, setConfirm] = useState(false);
  const { busy, run, Msg } = useAction();
  const changesLive = !!com?.enabled !== enabled;
  const minor = (v: string) => v.trim() === "" ? "" : Math.round(Number(v) * 10 ** P);
  const fld = (k: keyof typeof f, label: string) => <div className="field"><label htmlFor={`cm-${k}`}>{label}</label><input id={`cm-${k}`} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>;
  return <Drawer title={`Local prices — ${c.name} (${cur})`} onClose={onClose}><div className="form">
    <p style={mute}>All amounts in {cur}. Delivery fee = the larger of (base + distance × per km) and the minimum.</p>
    {fld("base", `Delivery base fee (${cur})`)}{fld("perKm", `Delivery per km (${cur})`)}{fld("min", `Minimum delivery fee (${cur})`)}
    {fld("fee", `Seller platform fee per order (${cur})`)}{fld("minOrder", `Minimum order (${cur}, 0 = none)`)}
    {fld("maxPay", `Most one mobile money payment can be (${cur}, empty = no limit). Larger orders are paid in parts`)}{fld("maxBy", "Lower limits by network (optional, e.g. tnm=500000, airtel=750000)")}
    {fld("riderPct", "Rider platform fee % of delivery")}{fld("fund", "Rider Social Fund % of delivery")}{fld("service", "Buyer service fee %")}{fld("processing", "Payment processing fee %")}
    <label className="check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Buying and selling open in {c.name}</label>
    {changesLive && <div className="banner err" style={{ display: "block" }}>This {enabled ? "starts" : "stops"} real orders and payments in {c.name}. Make sure the change is approved before you save.
      <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> I confirm this approved production change</label></div>}
    <div className="field"><label htmlFor="cm-r">Reason (audit log)</label><input id="cm-r" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
    <button className="btn" disabled={busy || (changesLive && !confirm)} onClick={async () => { if (await run("admin_countryCommerce_save", { code: cc, enabled, reason, confirmProductionChange: confirm,
      deliveryBaseMinor: minor(f.base), deliveryPerKmMinor: minor(f.perKm), deliveryMinMinor: minor(f.min), sellerPlatformFeeMinor: minor(f.fee), minOrderMinor: minor(f.minOrder), maxPaymentMinor: minor(f.maxPay) || 0,
      maxPaymentByProvider: Object.fromEntries(f.maxBy.split(/[,;]/).map((x) => x.split("=").map((y) => y.trim())).filter(([k, v]) => k && Number(v) > 0).map(([k, v]) => [k.toLowerCase(), minor(v)])),
      buyerServiceFeePct: Number(f.service), riderPlatformFeePct: Number(f.riderPct), socialFundPct: Number(f.fund), paymentProcessingPct: Number(f.processing) }, "Local prices saved.")) onClose(); }}>Save local prices</button><Msg />
  </div></Drawer>;
}

function ParcelsDrawer({ cc, c, pc, onClose }: { cc: string; c: any; pc: any; onClose: () => void }) {
  const P = c.precision ?? 2, cur = c.currency;
  const major = (m: number | undefined, dflt = "") => m == null ? dflt : String(m / 10 ** P);
  const [f, setF] = useState({ base: major(pc?.baseMinor), perKm: major(pc?.perKmMinor), min: major(pc?.minMinor, "0"), sending: String(pc?.sendingFeePct ?? 15), cap: String(pc?.sendingFeeCapPct ?? 50),
    minSending: major(pc?.minSendingMinor, "0"), riderPct: String(pc?.riderPlatformFeePct ?? 10), fund: String(pc?.socialFundPct ?? 1), heavy: major(pc?.heavyPerKgMinor, "0"),
    ins: String(pc?.insurancePct ?? 2), insMax: major(pc?.insuranceMaxDeclaredMinor, "0"), insMin: major(pc?.insuranceMinMinor, "0") });
  const [enabled, setEnabled] = useState<boolean>(pc?.enabled ?? false), [reason, setReason] = useState(""), [confirm, setConfirm] = useState(false);
  const { busy, run, Msg } = useAction();
  const changesLive = !!pc?.enabled !== enabled;
  const minor = (v: string) => v.trim() === "" ? "" : Math.round(Number(v) * 10 ** P);
  const fld = (k: keyof typeof f, label: string) => <div className="field"><label htmlFor={`pc-${k}`}>{label}</label><input id={`pc-${k}`} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>;
  return <Drawer title={`Parcel prices — ${c.name} (${cur})`} onClose={onClose}><div className="form">
    <p style={mute}>All amounts in {cur}. Delivery = the larger of (base + distance × per km) and the minimum; the sending fee is SeloNaChipa's share on top.</p>
    {fld("base", `Delivery base fee (${cur})`)}{fld("perKm", `Delivery per km (${cur})`)}{fld("min", `Minimum delivery fee (${cur})`)}
    {fld("sending", "Sending fee % of delivery")}{fld("cap", "Sending fee cap % of delivery")}{fld("minSending", `Minimum sending fee (${cur})`)}
    {fld("riderPct", "Rider platform fee %")}{fld("fund", "Rider Social Fund %")}{fld("heavy", `Heavy parcel fee per kg (${cur})`)}
    {fld("ins", "Insurance % of declared value")}{fld("insMin", `Minimum insurance (${cur})`)}{fld("insMax", `Highest declared value insured (${cur})`)}
    <label className="check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Parcels open in {c.name}</label>
    {changesLive && <div className="banner err" style={{ display: "block" }}>This {enabled ? "starts" : "stops"} real parcel bookings and payments in {c.name}. Make sure the change is approved before you save.
      <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> I confirm this approved production change</label></div>}
    <div className="field"><label htmlFor="pc-r">Reason (audit log)</label><input id="pc-r" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
    <button className="btn" disabled={busy || (changesLive && !confirm)} onClick={async () => { if (await run("admin_countryParcels_save", { code: cc, enabled, reason, confirmProductionChange: confirm,
      baseMinor: minor(f.base), perKmMinor: minor(f.perKm), minMinor: minor(f.min), sendingFeePct: Number(f.sending), sendingFeeCapPct: Number(f.cap), minSendingMinor: minor(f.minSending),
      riderPlatformFeePct: Number(f.riderPct), socialFundPct: Number(f.fund), heavyPerKgMinor: minor(f.heavy), insurancePct: Number(f.ins), insuranceMinMinor: minor(f.insMin),
      insuranceMaxDeclaredMinor: minor(f.insMax) }, "Parcel prices saved.")) onClose(); }}>Save parcel prices</button><Msg />
  </div></Drawer>;
}

function ExtrasDrawer({ cc, c, ex, onClose }: { cc: string; c: any; ex: any; onClose: () => void }) {
  const P = c.precision ?? 2, cur = c.currency;
  const [f, setF] = useState({ restaurants: !!ex?.restaurants, pickupSms: !!ex?.pickupSms, coupons: !!ex?.coupons, growth: !!ex?.growth });
  const [fee, setFee] = useState(String((ex?.pickupSmsFeeMinor ?? 0) / 10 ** P)), [reason, setReason] = useState(""), [confirm, setConfirm] = useState(false);
  const [gb, setGb] = useState({ monthly: String((ex?.growthMonthlyBudgetMinor ?? 0) / 10 ** P), total: String((ex?.growthTotalBudgetMinor ?? 0) / 10 ** P),
    perUser: String((ex?.growthMaxPerUserMonthMinor ?? 0) / 10 ** P), min: String((ex?.growthMinRewardMinor ?? 0) / 10 ** P) });
  const mi = (v: string) => Math.round(Number(v || 0) * 10 ** P);
  const budgetChanged = f.growth && (mi(gb.monthly) !== (ex?.growthMonthlyBudgetMinor ?? 0) || mi(gb.total) !== (ex?.growthTotalBudgetMinor ?? 0) || mi(gb.perUser) !== (ex?.growthMaxPerUserMonthMinor ?? 0));
  const { busy, run, Msg } = useAction();
  const feeMinor = Math.round(Number(fee || 0) * 10 ** P);
  const turningOn = (Object.keys(f) as (keyof typeof f)[]).some((k) => f[k] && !ex?.[k]) || (f.pickupSms && feeMinor !== (ex?.pickupSmsFeeMinor ?? 0)) || budgetChanged;
  const box = (k: keyof typeof f, label: string, help: string) => <label className="check"><input type="checkbox" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} /> {label} <span style={mute}>— {help}</span></label>;
  return <Drawer title={`Optional extras — ${c.name}`} onClose={onClose}><div className="form">
    {box("restaurants", "Restaurants", "restaurant sign-up, menus and orders in " + cur)}
    {box("pickupSms", "Pickup SMS", "senders can pay to have the receiver told when the parcel is collected")}
    {f.pickupSms && <div className="field"><label htmlFor="ex-fee">Pickup SMS fee ({cur})</label><input id="ex-fee" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></div>}
    {box("coupons", "SMS coupons", "coupon codes at checkout")}
    {box("growth", "Growth Rewards credits", `members earn and spend credits in ${cur}, from this country's own budget`)}
    {f.growth && <>{(["monthly", "total", "perUser", "min"] as const).map((k) => <div className="field" key={k}><label htmlFor={`gb-${k}`}>{
      { monthly: "Monthly Growth budget", total: "Total Growth budget", perUser: "Most one member can earn a month (0 = the monthly budget)", min: "Smallest reward" }[k]} ({cur})</label>
      <input id={`gb-${k}`} inputMode="decimal" value={gb[k]} onChange={(e) => setGb({ ...gb, [k]: e.target.value })} /></div>)}
      <p style={mute}>Sponsors earn only on transactions in their own currency. Rates, depth and risk rules are the programme's.</p></>}
    {turningOn && <div className="banner err" style={{ display: "block" }}>This changes what customers in {c.name} can pay for. Make sure the change is approved before you save.
      <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> I confirm this approved production change</label></div>}
    <div className="field"><label htmlFor="ex-r">Reason (audit log)</label><input id="ex-r" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
    <button className="btn" disabled={busy || (turningOn && !confirm)} onClick={async () => { if (await run("admin_countryExtras_save", { code: cc, ...f, pickupSmsFeeMinor: feeMinor, reason,
      growthMonthlyBudgetMinor: mi(gb.monthly), growthTotalBudgetMinor: mi(gb.total), growthMaxPerUserMonthMinor: mi(gb.perUser), growthMinRewardMinor: mi(gb.min),
      confirmProductionChange: confirm }, "Extras saved.")) onClose(); }}>Save extras</button><Msg />
  </div></Drawer>;
}

function PaymentsDrawer({ cc, c, pay, providers, onClose }: { cc: string; c: any; pay: any; providers: any[]; onClose: () => void }) {
  const P = c.precision ?? 2;
  const blank = (i: number) => ({ providerId: "", priority: i + 1, mode: "test", enabled: true, currencies: c.currency, min: "1", max: "50000", feePct: "0", feeFixed: "0", settlementAccountHint: "" });
  const [gs, setGs] = useState<any[]>(() => (pay?.gateways ?? []).map((g: any) => ({ ...g, currencies: csv(g.currencies), min: String(g.minMinor / 10 ** P), max: String(g.maxMinor / 10 ** P),
    feePct: String(g.feePct), feeFixed: String(g.feeFixedMinor / 10 ** P) })));
  const [routing, setRouting] = useState<boolean>(pay?.routingEnabled ?? false), [auto, setAuto] = useState<boolean>(pay?.autoFailover !== false);
  const [reason, setReason] = useState(""), [confirm, setConfirm] = useState(false);
  const { busy, run, Msg } = useAction();
  const changesLive = !!pay?.routingEnabled !== routing;
  const upd = (i: number, k: string, v: unknown) => setGs(gs.map((g, j) => j === i ? { ...g, [k]: v } : g));
  const usable = providers.filter((p) => p.status !== "disabled");
  return <Drawer title={`Payment gateways — ${c.name}`} onClose={onClose}><div className="form">
    {gs.map((g, i) => <fieldset key={i} className="box"><legend>Gateway {i + 1}</legend>
      <div className="field"><label htmlFor={`pg-p${i}`}>Provider</label><select id={`pg-p${i}`} value={g.providerId} onChange={(e) => upd(i, "providerId", e.target.value)}>
        <option value="">Choose…</option>{usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
      <div className="field"><label htmlFor={`pg-pr${i}`}>Priority (1 = first)</label><input id={`pg-pr${i}`} type="number" min={1} value={g.priority} onChange={(e) => upd(i, "priority", Number(e.target.value))} /></div>
      <div className="field"><label htmlFor={`pg-m${i}`}>Mode</label><select id={`pg-m${i}`} value={g.mode} onChange={(e) => upd(i, "mode", e.target.value)}><option value="test">test</option><option value="production">production</option></select></div>
      <label className="check"><input type="checkbox" checked={g.enabled} onChange={(e) => upd(i, "enabled", e.target.checked)} /> Enabled</label>
      <div className="field"><label htmlFor={`pg-c${i}`}>Currencies</label><input id={`pg-c${i}`} value={g.currencies} onChange={(e) => upd(i, "currencies", e.target.value)} /></div>
      <div className="field"><label htmlFor={`pg-mi${i}`}>Minimum amount</label><input id={`pg-mi${i}`} value={g.min} onChange={(e) => upd(i, "min", e.target.value)} /></div>
      <div className="field"><label htmlFor={`pg-ma${i}`}>Maximum amount</label><input id={`pg-ma${i}`} value={g.max} onChange={(e) => upd(i, "max", e.target.value)} /></div>
      <div className="field"><label htmlFor={`pg-f${i}`}>Fee %</label><input id={`pg-f${i}`} value={g.feePct} onChange={(e) => upd(i, "feePct", e.target.value)} /></div>
      <div className="field"><label htmlFor={`pg-ff${i}`}>Fixed fee</label><input id={`pg-ff${i}`} value={g.feeFixed} onChange={(e) => upd(i, "feeFixed", e.target.value)} /></div>
      <div className="field"><label htmlFor={`pg-s${i}`}>Settlement account (stored masked)</label><input id={`pg-s${i}`} value={g.settlementAccountHint} onChange={(e) => upd(i, "settlementAccountHint", e.target.value)} /></div>
      <button className="btn ghost" onClick={() => setGs(gs.filter((_, j) => j !== i))}>Remove</button>
    </fieldset>)}
    {gs.length < 6 && <button className="btn ghost" onClick={() => setGs([...gs, blank(gs.length)])}>Add gateway</button>}
    <label className="check"><input type="checkbox" checked={routing} onChange={(e) => setRouting(e.target.checked)} /> Live routing on (real payments in {cc} go to these gateways)</label>
    <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Collections fail over to the next gateway (payouts never do)</label>
    {changesLive && <div className="banner err" style={{ display: "block" }}>This changes where real payments go{cc === "ZM" ? " for every Zambian customer" : ""}. Make sure the change is approved before you save.
      <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> I confirm this approved production payment change</label></div>}
    <div className="field"><label htmlFor="pg-r">Reason (audit log)</label><input id="pg-r" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
    <button className="btn" disabled={busy || (changesLive && !confirm)} onClick={async () => { if (await run("admin_countryPayments_save", { code: cc, routingEnabled: routing, autoFailover: auto, reason, confirmProductionChange: confirm,
      gateways: gs.map((g) => ({ providerId: g.providerId, priority: Number(g.priority), mode: g.mode, enabled: g.enabled, currencies: list(g.currencies),
        minMinor: Math.round(Number(g.min) * 10 ** P), maxMinor: Math.round(Number(g.max) * 10 ** P), feePct: Number(g.feePct), feeFixedMinor: Math.round(Number(g.feeFixed) * 10 ** P),
        settlementAccountHint: g.settlementAccountHint })) }, "Gateways saved.")) onClose(); }}>Save gateways</button><Msg />
  </div></Drawer>;
}

function TestDrawer({ cc, c, onClose }: { cc: string; c: any; onClose: () => void }) {
  const [to, setTo] = useState(c.callingCode ? `+${String(c.callingCode).replace(/\D/g, "")}` : "+"), [res, setRes] = useState<any>(null);
  const { busy, run, Msg } = useAction();
  return <Drawer title={`Test SMS — ${c.name}`} onClose={onClose}><div className="form">
    <p style={mute}>Sends "SeloNaChipa test message for {cc}." through this country's SMS setup. Works before the country goes live; not counted against limits. Global operations admins only.</p>
    <div className="field"><label htmlFor="ts-n">Phone number (international)</label><input id="ts-n" value={to} onChange={(e) => setTo(e.target.value)} /></div>
    <button className="btn" disabled={busy} onClick={async () => setRes(await run("admin_countrySms_test", { code: cc, msisdn: to }, "Test finished."))}>Send test</button><Msg />
    {res && <p>{res.ok ? `Sent via ${res.provider}.` : `Not sent: ${res.error}`}</p>}
  </div></Drawer>;
}

/* ------------------------------------------------------------------ FX rates and consolidated reports */

export function FxReports({ countries, role }: { countries: any[]; role: string }) {
  const [rates, setRates] = useState<any[] | null>(null), [form, setForm] = useState<any>(null), [rep, setRep] = useState<any>(null);
  const [period, setPeriod] = useState(() => { const t = new Date(); return { from: new Date(t.getFullYear(), t.getMonth(), 1).toISOString().slice(0, 10), to: t.toISOString().slice(0, 10), cur: "ZMW" }; });
  const { busy, run, Msg } = useAction();
  const load = () => callAdmin("admin_fxRates", {}).then((r: any) => setRates(r.rates));
  useEffect(() => { load(); }, []);
  const canFx = role === "super_admin" || role === "finance", canReport = canFx || role === "analyst";
  const prec = (cur: string) => countries.find((c) => c.currency === cur)?.precision ?? 2;
  return <>
    <Panel title="Exchange rates" right={canFx && <button className="btn" onClick={() => setForm({ base: "", quote: "ZMW", rate: "", source: "", asOf: new Date().toISOString().slice(0, 16) })}>Record a rate</button>}>
      <p style={mute}>Rates are recorded with their source and time and are never edited or deleted. Reports use the latest rate on or before each transaction. Transaction amounts are never converted in place.</p>
      <Table<any> rows={rates ?? []} empty={rates ? "No rates recorded." : "Loading…"} cols={[
        { h: "As of", r: (r) => when(r.asOfMs) }, { h: "Pair", r: (r) => `1 ${r.base} = ${r.rate} ${r.quote}` }, { h: "Source", r: (r) => r.source }, { h: "Entered by", r: (r) => r.enteredBy }]} />
    </Panel>
    {canReport && <Panel title="Consolidated report">
      <div className="row">
        <label>From <input type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></label>
        <label>To <input type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></label>
        <label>Reporting currency <input value={period.cur} size={4} onChange={(e) => setPeriod({ ...period, cur: e.target.value.toUpperCase() })} /></label>
        <button className="btn" disabled={busy} onClick={async () => setRep(await run("admin_consolidatedReport", { fromMs: Date.parse(period.from), toMs: Date.parse(period.to) + 86_400_000, reportingCurrency: period.cur }, "Report saved."))}>Run report</button>
      </div><Msg />
      {rep && <>
        <div className="kpis"><Kpi label={`Total in ${rep.reportingCurrency}`} value={money(rep.totalConvertedMinor, rep.reportingCurrency, prec(rep.reportingCurrency))} />
          <Kpi label="Transactions without a rate" value={rep.eventsWithoutRate} /></div>
        {rep.truncated && <div className="banner err">More than 20,000 transactions in this period: the report covers the first 20,000. Choose a shorter period.</div>}
        <Table<any> rows={rep.countries.map((r: any) => ({ id: `${r.code}-${r.currency}`, ...r }))} cols={[
          { h: "Country", r: (r) => r.code }, { h: "Original (own currency)", r: (r) => money(r.originalMinor, r.currency, prec(r.currency)) },
          { h: `Converted (${rep.reportingCurrency})`, r: (r) => money(r.convertedMinor, rep.reportingCurrency, prec(rep.reportingCurrency)) },
          { h: "Transactions", r: (r) => r.events }, { h: "Not converted (no rate)", r: (r) => r.unconverted ? `${r.unconverted} · ${money(r.unconvertedMinor, r.currency, prec(r.currency))}` : "—" },
          { h: "Rates used", r: (r) => r.ratesUsed.length }]} />
        <p style={mute}>Saved as report {rep.id}. Original amounts stay in each country's currency; converted values use the recorded rate in force at each transaction.</p>
      </>}
    </Panel>}
    {form && <Drawer title="Record an exchange rate" onClose={() => setForm(null)}><div className="form">
      <div className="field"><label htmlFor="fx-b">Base currency</label><input id="fx-b" value={form.base} onChange={(e) => setForm({ ...form, base: e.target.value.toUpperCase() })} /></div>
      <div className="field"><label htmlFor="fx-q">Quote currency</label><input id="fx-q" value={form.quote} onChange={(e) => setForm({ ...form, quote: e.target.value.toUpperCase() })} /></div>
      <div className="field"><label htmlFor="fx-r">Rate (1 base = rate quote)</label><input id="fx-r" value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} /></div>
      <div className="field"><label htmlFor="fx-s">Source (e.g. central bank mid-rate)</label><input id="fx-s" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} /></div>
      <div className="field"><label htmlFor="fx-t">Rate as of</label><input id="fx-t" type="datetime-local" value={form.asOf} onChange={(e) => setForm({ ...form, asOf: e.target.value })} /></div>
      <button className="btn" disabled={busy} onClick={async () => { if (await run("admin_fxRate_add", { base: form.base, quote: form.quote, rate: Number(form.rate), source: form.source, asOfMs: Date.parse(form.asOf) }, "Rate recorded.")) { setForm(null); load(); } }}>Record rate</button><Msg />
    </div></Drawer>}
  </>;
}
