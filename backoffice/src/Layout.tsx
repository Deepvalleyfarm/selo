import { useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Icon } from "./lib/icons";
import { Wordmark } from "./lib/Wordmark";
import { useCollection } from "./lib/data";
import { isDemo } from "./lib/firebase";
import { useSession } from "./lib/session";
import { where } from "firebase/firestore";

const NAV: [string, [string, string, string, string?, string?][]][] = [
  ["MAIN", [["/admin", "home", "Overview"], ["/users", "users", "Users"], ["/kyc", "idcard", "KYC queue", "kyc"], ["/blue-tick", "idcard", "Blue tick vetting"], ["/restaurants", "box", "Restaurants"], ["/restaurant-ops", "report", "Restaurant operations"], ["/logistics", "box", "Logistics Control Centre"], ["/automotive", "box", "Automotive Control Centre"], ["/realestate", "box", "Real Estate Management Centre"]]],
  ["AUTOMOTIVE ECOSYSTEM", [["/car-hire", "box", "Vehicle Rental · overview"], ["/car-hire/bookings", "report", "Rental bookings"], ["/car-hire/operators", "users", "Rental operators"],
    ["/car-hire/vehicles", "box", "Rental vehicles & subscriptions"], ["/car-hire/disputes", "gavel", "Rental disputes"], ["/car-hire/fleet", "sliders", "Fleet Management"],
    ["/car-hire/corporate", "users", "Company fleet accounts"], ["/car-hire/pricing", "coins", "Commercial configuration (prices)"], ["/auto-services", "box", "Automotive Services"],
    ["/auto-services/ev-stations", "pin", "Electrification · EV charging"], ["/car-hire/settings", "sliders", "Automotive settings", "", "super"]]],
  ["GLOBAL FRANCHISE CONTROL CENTRE", [["/franchise", "pin", "Franchise overview"], ["/franchise/territories", "pin", "Territories & operators"], ["/franchise/applications", "users", "Partner applications"], ["/franchise/partners", "users", "Partners & referral programme"], ["/franchise/subscriptions", "coins", "Partner subscriptions"],
    ["/franchise/fees", "sliders", "Franchise fee rules"], ["/franchise/countries", "sliders", "Countries & tax", "", "super"], ["/franchise/notification-fees", "coins", "Buyer notification fees"], ["/growth", "users", "Growth Network"]]],
  ["OPERATIONS", [["/orders", "box", "Orders"], ["/parcels", "box", "Parcels"], ["/delivery-codes", "lock", "Delivery codes"], ["/riders", "bike", "Riders & live map"], ["/demand", "pin", "Demand intelligence"], ["/mobility", "bike", "Mobility Control Centre"], ["/safety", "heart", "Safety Command Centre", "sos"], ["/zones", "pin", "Zones & cities"]]],
  ["MONEY", [["/payouts", "coins", "Escrow & payouts", "payouts"], ["/disputes", "gavel", "Disputes", "disputes"], ["/agency", "coins", "Agency commissions & fees"], ["/withdrawal-fees", "coins", "Seller withdrawal fees"], ["/social-fund", "heart", "Social Fund"], ["/rider-cover", "heart", "Rider cover (insurer)"], ["/sms-coupons", "coins", "SMS coupons"], ["/delivery-promos", "coins", "Delivery promotions"], ["/promotions", "report", "Boosts & revenue"], ["/escrow-ledger", "log", "Escrow ledger"], ["/overrides", "gavel", "Override log"],
    ["/withdrawals", "coins", "Withdrawals", "withdrawals"], ["/transactions", "report", "Transactions (Lipila)", "", "super"]]],
  ["DISCOVERY", [["/engagement", "report", "Engagement & outcomes"], ["/algorithm", "sliders", "Discovery algorithm"], ["/leads", "users", "Buyer leads"]]],
  ["CONTENT", [["/listings", "flag", "Listings moderation", "moderation"], ["/fashion", "image", "Fashion"], ["/content", "image", "Banners & content"], ["/notify", "send", "Notifications"], ["/promo-sms", "send", "Promotional SMS", "", "super"], ["/support", "users", "Support inbox"]]],
  ["SYSTEM", [["/config", "sliders", "Configuration"], ["/tariffs", "coins", "Delivery tariffs"], ["/reports", "report", "Reports"], ["/audit", "log", "Audit log"], ["/activity", "log", "Activity log"], ["/admins", "lock", "Admin users"], ["/maps-usage", "pin", "Google Maps usage"], ["/providers", "sliders", "Payment, SMS & email providers"], ["/beem", "send", "Beem OTP & SMS", "", "super"], ["/integrations", "sliders", "Developer & Platform Integrations", "open", "super"]]],
];

/** Pages an area-limited admin can use: each one's endpoints filter by the admin's area. */
const SCOPED_PAGES = ["/riders", "/mobility", "/demand", "/franchise"];

export default function Layout() {
  const { admin, logout } = useSession();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const counts: Record<string, number> = {
    kyc: useCollection("kycQueue", [where("status", "==", "PENDING")], "pending").rows.filter((r) => r.status === "PENDING").length,
    payouts: useCollection("payouts", [where("status", "in", ["FAILED_RETRY", "ESCALATED"])], "failing").rows.filter((r) => ["FAILED_RETRY", "ESCALATED"].includes(r.status)).length,
    disputes: useCollection("disputes", [where("status", "==", "OPEN")], "open").rows.filter((r) => r.status === "OPEN").length,
    moderation: useCollection("moderationQueue").rows.length,
    open: useCollection("openPartners", [where("status", "==", "PENDING")], "pending").rows.filter((r) => r.status === "PENDING").length,
    sos: useCollection("sosAlerts", [where("status", "==", "OPEN")], "open").rows.filter((r) => r.status === "OPEN").length,
    withdrawals: useCollection("withdrawal_requests", [where("status", "==", "MANUAL_REVIEW")], "review").rows.filter((r) => r.status === "MANUAL_REVIEW").length,
  };
  const loc = useLocation();
  const initials = (admin?.email ?? "?").slice(0, 2).toUpperCase();
  // Dispatchers only have the live map. Area-limited admins only get the pages whose server endpoints filter by area
  // (everything else refuses them server-side anyway).
  const under = (to: string, pages: string[]) => pages.some((p) => to === p || to.startsWith(`${p}/`));
  const allowed = (to: string) => admin?.role === "dispatcher" ? under(to, ["/riders", "/demand"]) : !admin?.scoped || under(to, SCOPED_PAGES);
  if (!allowed(loc.pathname)) return <Navigate to={admin?.scoped ? "/franchise" : "/riders"} replace />;
  return <div className="app">
    <nav className="side" aria-label="Back office">
      <div className="brandrow"><Wordmark tone="white" height={18} /><span>Admin</span></div>
      {NAV.filter(([, items]) => items.some((it) => allowed(it[0]))).map(([g, items]) => <div key={g} style={{ display: "contents" }}>
        <div className="grp">{g}</div>
        {items.filter((it) => (it[4] !== "super" || admin?.role === "super_admin") && allowed(it[0])).map(([to, icon, label, c]) => <NavLink key={to} to={to} end={to === "/admin" || to === "/franchise" || to === "/car-hire" || to === "/auto-services"}>
          <Icon n={icon} />{label}{c && counts[c] ? <span className="cnt">{counts[c]}</span> : null}
        </NavLink>)}
      </div>)}
    </nav>
    <div className="main">
      <header className="tbar">
        <form className="search" onSubmit={(e) => { e.preventDefault(); nav(`/users?q=${encodeURIComponent(q)}`); }}>
          <Icon n="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search user, MSISDN, order ID or Lipila ref" aria-label="Search" />
        </form>
        <span className={`env ${isDemo ? "demo" : ""}`}>{isDemo ? "DEMO DATA" : "PRODUCTION"}</span>
        <span className="sync"><i />{isDemo ? "Demo · local data" : "Live · Firestore synced"}</span>
        <div className="me"><Icon n="bell" size={18} /><span className="av">{initials}</span>{admin?.email} · {admin?.role.replace("_", " ")}{admin?.scoped && <span className="pill info" style={{ marginLeft: 6 }}>area-limited</span>}
          {!isDemo && <button className="link" onClick={logout}>Log out</button>}</div>
      </header>
      <Outlet />
    </div>
  </div>;
}
