import { useState } from "react";
import { where, orderBy, limit } from "firebase/firestore";
import { useCollection, useDoc } from "../lib/data";
import { when } from "../lib/format";
import { can, useSession } from "../lib/session";
import { Page, Panel, Table, useAction } from "../lib/ui";

type Def = [key: string, label: string, unit: string, hint: string];
const GROUPS: Record<string, Def[]> = {
  "Fees & payouts": [
    ["flatPlatformFeeKwacha", "Flat platform fee", "ZMW", "per order, from the seller leg at pickup"],
    ["buyerServiceFeePct", "Buyer service fee", "%", "of goods value, added at checkout"],
    ["riderPlatformFeePct", "Rider platform fee", "%", "of delivery fee"],
    ["socialFundPct", "Social Fund per delivery", "%", "of delivery fee, ring-fenced"],
    ["socialFundMilestoneDeliveries", "Social Fund auto-release", "#", "every N deliveries · 0 = ring-fenced for claims only"],
    ["heroBonusPct", "Hero rider bonus", "%", "of net delivery earnings, Hero and Ambassador tiers"],
    ["minWithdrawal", "Minimum withdrawal", "ZMW", "full balance must be at least this (riders, sellers, agents)"],
    ["agentPlatformCutPct", "Agent platform cut", "%", "of agent commission"], ["sellerRegistrationFee", "Registration fee", "ZMW", "sellers and agents, one-time"],
  ],
  "Delivery & parcels": [
    ["parcelListingFee", "Parcel listing fee", "ZMW", ""], ["paymentProcessingPct", "Payment processing", "%", "surcharge"],
    ["insurancePremiumPct", "Parcel insurance premium", "%", "of declared value"], ["insuranceMaxDeclaredValue", "Max declared value", "ZMW", ""],
  ],
  "Parcels v2": [
    ["parcelBaseFee", "Parcel base fee", "ZMW", "delivery fee = base + per km, also the minimum"], ["parcelPerKmRate", "Parcel per km", "ZMW", ""],
    ["sendingFeeRate", "Sending fee", "%", "of delivery fee, capped at 50%"], ["minSendingFee", "Minimum sending fee", "ZMW", ""],
    ["parcelPlatformFeePct", "Parcel platform share", "%", "of delivery fee; rider gets the rest minus fund"], ["parcelSocialFundPct", "Parcel Social Fund", "%", "of delivery fee"],
    ["deliveryGeofenceM", "Delivery geofence", "m", "rider must be this close to request a code"], ["deliveryCodeExpiryMin", "Delivery code expiry", "min", ""],
    ["deliveryCodeMaxAttempts", "Code attempts", "#", "then the code locks"], ["disputeWindowHours", "Dispute window", "h", "DELIVERED → COMPLETED after this"],
  ],
  "Maps & delivery pricing": [
    ["deliveryBaseFee", "Delivery base fee", "ZMW", "fee = base + km × rate (road km from Routes API)"], ["deliveryFeePerKm", "Delivery rate per km", "ZMW", "8 km at K45 + K5.50 = K89"],
    ["mapsAutocompleteEnabled", "Places Autocomplete", "on/off", "off = saved addresses + neighbourhoods only"], ["mapsGeocodingEnabled", "Geocoding", "on/off", ""],
    ["mapsRoutesEnabled", "Routes API", "on/off", "off = straight-line distance (approximate)"], ["routesTrafficAware", "Traffic-aware routes", "on/off", "on = Pro SKU (≈2× price)"],
    ["mapsAutocompleteMinChars", "Autocomplete starts after", "chars", ""], ["mapsAutocompleteDebounceMs", "Autocomplete debounce", "ms", ""],
    ["mapsReversePerPickerSession", "Pin-drop lookups per session", "#", "then the neighbourhood name is used"],
    ["mapsDailyCapAutocomplete", "Daily cap · Places Autocomplete", "#", "0 = no cap"], ["mapsDailyCapGeocoding", "Daily cap · Geocoding", "#", ""],
    ["mapsDailyCapRouteMatrix", "Daily cap · Route Matrix", "#", "delivery fees and ETAs"], ["mapsDailyCapRoutes", "Daily cap · Compute Routes", "#", "rider navigation"],
    ["mapsUserAutocompletePerHour", "Autocomplete per user per hour", "#", "cache misses only"], ["mapsUserGeocodePerHour", "Address lookups per user per hour", "#", ""],
    ["rerouteMinIntervalSec", "Min time between re-routes", "s", ""], ["rerouteMaxPerHour", "Max re-routes per rider per hour", "#", ""],
    ["offRouteMeters", "Off-route distance", "m", ""], ["offRouteFixes", "Off-route GPS fixes before re-route", "#", ""], ["mapsCacheDays", "Google result cache", "days", "max 30 (Maps terms)"],
  ],
  "Listing Studio (AI video)": [
    ["studioEnabled", "Listing Studio", "on/off", "off = no AI video or photo edits"], ["studioAutoStart", "Start automatically", "on/off", "when a listing is published"],
    ["studioAutoApply", "Apply results automatically", "on/off", "sellers can revert in one tap"], ["studioRunwayEnabled", "AI product motion (Runway)", "on/off", "photo-only listings"],
    ["studioVoiceoverEnabled", "Voiceover (ElevenLabs)", "on/off", ""], ["studioCaptionsEnabled", "Captions (Deepgram)", "on/off", "from the seller's own voice"],
    ["studioBackgroundRemoval", "Background removal", "on/off", "Cloudinary add-on"],
    ["studioVideoBackground", "Video backgrounds", "on/off", "Replicate cut-out + server composite · paid per video"],
    ["restaurantAcceptMinutes", "Restaurant · minutes to accept an order", "min", "then managers get SMS + push"], ["restaurantAutoCancelMinutes", "Restaurant · auto-cancel after a further", "min", "order refunded"],
    ["restaurantPrepMinutes", "Restaurant · default preparation time", "min", "branches can set their own"],
    ["restaurantRiderLeadMinutes", "Restaurant · call the rider this long before food is ready", "min", "default 12"],
    ["restaurantIntegrations", "Restaurant integrations (POS / API)", "on/off", "off = Integrations Centre closed everywhere; per restaurant in Restaurant operations"],
    ["restaurantAssistant", "Restaurant AI assistant", "on/off", "insights and questions in the headquarters"],
    ["studioDailyCapVideoBackground", "Daily cap · video backgrounds", "#", "whole platform · 0 = no cap"], ["studioVideoBgPerSellerPerDay", "Video backgrounds per shop per day", "#", "0 = no cap"], ["studioMaxJobsPerSellerPerDay", "Jobs per seller per day", "#", ""],
    ["studioDailyCapRunway", "Daily cap · Runway clips", "#", "whole platform · 0 = no cap"], ["studioDailyCapVoiceover", "Daily cap · voiceovers", "#", ""],
  ],
  "Open Network (partner API)": [
    ["openExpressPremiumPct", "Express delivery premium", "%", "added to SeloNachipa's delivery fee for EXPRESS"],
    ["openStudioDailyCap", "AI videos per platform per day", "#", ""], ["openAdDailyCap", "AI ads per platform per day", "#", ""],
  ],
  "Pickup SMS": [
    ["pickupSmsFeeNgwee", "Pickup SMS fee", "ngwee", "opt-in at checkout / parcel creation · 150 = K1.50 · an SMS coupon waives it"],
  ],
  "Payments (Lipila)": [
    ["maxPaymentKwacha", "Most one mobile money payment can be", "ZMW", "Zambia. Orders above this are paid in parts and stay in escrow until fully paid"],
    ["maxPaymentAirtelKwacha", "Airtel limit", "ZMW", "0 = use the limit above; can only be lower"], ["maxPaymentMtnKwacha", "MTN limit", "ZMW", "0 = use the limit above; can only be lower"],
    ["maxPaymentZamtelKwacha", "Zamtel limit", "ZMW", "0 = use the limit above; can only be lower"],
    ["partPayHours", "Time to finish paying in parts", "h", "goods; for new orders; sellers can give more time"], ["partPayHandoverHours", "Time to finish paying: cars and property", "h", "for new orders; 168 h is 7 days"], ["partPayGraceHours", "Extra time after that", "h", "then the order closes and the buyer is fully refunded"],
    ["withdrawalWebhookTimeoutSec", "Wait for Lipila callback before reconciling", "s", "then status lookup; inconclusive → manual review"],
  ],
  Dispatch: [
    ["broadcastTimeoutMin", "Broadcast timeout", "min", "then full refund"], ["dispatchCountdownSec", "Job card countdown", "s", ""],
    ["maxConcurrentDeliveries", "Max concurrent deliveries", "#", "per rider"], ["autoConfirmHours", "Auto-confirm delivery", "h", "after rider marks delivered"],
  ],
  Security: [
    ["pinMaxAttempts", "PIN attempts", "#", "before lock"], ["pinLockMinutes", "PIN lock", "min", ""],
    ["sqMaxAttempts", "Security-question attempts", "#", "in 30 min"], ["sqLockMinutes", "Security-question lock", "min", ""],
    ["shareLinkExpiryDays", "Share link expiry", "days", ""], ["minAppVersion", "Minimum app version", "#", "older builds must update"],
  ],
  Promotions: [
    ["boostLocalPerDay", "Boost · Local", "ZMW", "per day, seller's district and nearby"], ["boostRegionalPerDay", "Boost · Regional", "ZMW", "per day, chosen provinces"],
    ["boostNationalPerDay", "Boost · National", "ZMW", "per day, all of Zambia"], ["storyPrice24h", "Feed Story", "ZMW", "per 24 hours"],
    ["boostFrequencyCap", "Boost frequency cap", "#", "times per buyer per day"], ["boostSlotsPerPage", "Boost slots per feed page", "#", "at positions 2 and 6"],
    ["unpaidOrderCancelMin", "Unpaid order expiry", "min", "buyer can retry with another number until then"],
  ]
};

export default function Config() {
  const { admin } = useSession();
  const cfg = useDoc("platformConfig/default");
  const history = useCollection("auditLogs", [where("action", "==", "config.update"), orderBy("at", "desc"), limit(30)], "cfg").rows.filter((r) => r.action === "config.update");
  const [tab, setTab] = useState("Fees & payouts");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const { busy, run, Msg } = useAction();
  const editable = can(admin, "finance", "operations");
  const dirty = Object.keys(edits).filter((key) => edits[key] !== String(cfg?.[key] ?? ""));
  const save = async () => {
    const changes = Object.fromEntries(dirty.map((key) => [key, edits[key] === "true" ? true : edits[key] === "false" ? false : Number(edits[key])]));
    if (await run("admin_updateConfig", { changes, expectedVersion: cfg?.version }, `Saved as version ${(cfg?.version ?? 0) + 1}. Apps pick it up within seconds; orders already in flight keep their fee snapshot.`)) setEdits({});
  };
  return <Page title={`Platform configuration · ${tab}`} sub={`platformConfig/default · version ${cfg?.version ?? "—"} · last change ${when(cfg?.updatedAt)} by ${cfg?.updatedBy ?? "—"}`}
    right={<div className="seg">{[...Object.keys(GROUPS), "History"].map((g) => <button key={g} className={tab === g ? "on" : ""} onClick={() => setTab(g)}>{g}</button>)}</div>}>
    {dirty.length > 0 && <div className="banner">You are editing <b>{dirty.length} setting{dirty.length > 1 ? "s" : ""}</b>. Saving pushes to all apps through the <span className="mono">config-updates</span> topic and writes an audit entry.
      <button className="btn" style={{ marginLeft: "auto" }} disabled={busy || dirty.some((k) => edits[k] !== "true" && edits[k] !== "false" && Number.isNaN(Number(edits[k])))} onClick={save}>Save & publish</button>
      <button className="btn ghost" onClick={() => setEdits({})}>Discard</button></div>}
    <Msg />
    {tab === "History" ? <Panel><Table rows={history} cols={[
      { h: "When", r: (h) => when(h.at) }, { h: "Changed", r: (h) => <span className="mono">{Object.keys(h.after ?? {}).join(", ")}</span> },
      { h: "Before", r: (h) => <span className="mono">{JSON.stringify(h.before)}</span> }, { h: "After", r: (h) => <span className="mono">{JSON.stringify(h.after)}</span> },
      { h: "By", r: (h) => `${h.actorEmail} · ${h.actorRole}` }, { h: "IP", r: (h) => <span className="mono">{h.ip}</span> }]} /></Panel>
      : <div className="cfg">{GROUPS[tab].map(([key, label, unit, hint]) => {
        const val = edits[key] ?? String(cfg?.[key] ?? "");
        return <div key={key} className={`cf ${key in edits && edits[key] !== String(cfg?.[key]) ? "edit" : ""}`}>
          <span className="lbl">{label}</span><span className="key">{key}</span>
          <div className="inp"><span>{unit}</span>{unit === "on/off"
            ? <select aria-label={label} value={val} disabled={!editable} onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}><option value="true">On</option><option value="false">Off</option></select>
            : <input aria-label={label} value={val} disabled={!editable} inputMode="decimal" onChange={(e) => setEdits({ ...edits, [key]: e.target.value })} />}</div>
          <span className="meta">{key in edits && edits[key] !== String(cfg?.[key]) ? `Was ${cfg?.[key]} · applies to new orders only` : hint}</span>
        </div>;
      })}</div>}
    <Panel title="How a change reaches phones">
      <div className="flow"><span>Admin saves</span>→<span><b>admin_updateConfig</b> checks role + version</span>→<span>platformConfig v{(cfg?.version ?? 0) + 1} + audit entry</span>→<span>App listeners refresh fees</span>→<span>FCM wakes background devices</span></div>
    </Panel>
  </Page>;
}
