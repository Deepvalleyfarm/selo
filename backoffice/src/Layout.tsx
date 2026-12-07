import { useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Icon, Logo } from "./lib/icons";
import { useCollection } from "./lib/data";
import { isDemo } from "./lib/firebase";
import { useSession } from "./lib/session";
import { where } from "firebase/firestore";

const NAV: [string, [string, string, string, string?, string?][]][] = [
  ["MAIN", [["/", "home", "Overview"], ["/users", "users", "Users"], ["/kyc", "idcard", "KYC queue", "kyc"], ["/restaurants", "box", "Restaurants"], ["/restaurant-ops", "report", "Restaurant operations"], ["/logistics", "box", "Logistics Control Centre"], ["/growth", "users", "Growth Network"]]],
  ["OPERATIONS", [["/orders", "box", "Orders"], ["/parcels", "box", "Parcels"], ["/delivery-codes", "lock", "Delivery codes"], ["/riders", "bike", "Riders & live map"], ["/demand", "pin", "Demand intelligence"], ["/safety", "heart", "Rider safety · SOS", "sos"], ["/zones", "pin", "Zones & cities"]]],
  ["MONEY", [["/payouts", "coins", "Escrow & payouts", "payouts"], ["/disputes", "gavel", "Disputes", "disputes"], ["/social-fund", "heart", "Social Fund"], ["/rider-cover", "heart", "Rider cover (insurer)"], ["/sms-coupons", "coins", "SMS coupons"], ["/promotions", "report", "Boosts & revenue"], ["/escrow-ledger", "log", "Escrow ledger"], ["/overrides", "gavel", "Override log"],
    ["/withdrawals", "coins", "Withdrawals", "withdrawals"], ["/transactions", "report", "Transactions (Lipila)", "", "super"]]],
  ["DISCOVERY", [["/engagement", "report", "Engagement & outcomes"], ["/algorithm", "sliders", "Discovery algorithm"], ["/leads", "users", "Buyer leads"]]],
  ["CONTENT", [["/listings", "flag", "Listings moderation", "moderation"], ["/content", "image", "Banners & content"], ["/notify", "send", "Notifications"], ["/support", "users", "Support inbox"]]],
  ["SYSTEM", [["/config", "sliders", "Configuration"], ["/tariffs", "coins", "Delivery tariffs"], ["/reports", "report", "Reports"], ["/audit", "log", "Audit log"], ["/activity", "log", "Activity log"], ["/admins", "lock", "Admin users"], ["/maps-usage", "pin", "Google Maps usage"], ["/providers", "sliders", "Payment & SMS providers"], ["/beem", "send", "Beem OTP & SMS", "", "super"], ["/integrations", "sliders", "Developer & Platform Integrations", "open", "super"]]],
];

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
  // Dispatchers only have the live map.
  if (admin?.role === "dispatcher" && !loc.pathname.startsWith("/riders") && !loc.pathname.startsWith("/demand")) return <Navigate to="/riders" replace />;
  return <div className="app">
    <nav className="side" aria-label="Back office">
      <div className="brandrow"><span className="logo"><Logo /></span>SeloNaChipa Admin</div>
      {NAV.filter(([, items]) => admin?.role !== "dispatcher" || items.some((it) => it[0] === "/riders")).map(([g, items]) => <div key={g} style={{ display: "contents" }}>
        <div className="grp">{g}</div>
        {items.filter((it) => (it[4] !== "super" || admin?.role === "super_admin") && (admin?.role !== "dispatcher" || it[0] === "/riders")).map(([to, icon, label, c]) => <NavLink key={to} to={to} end={to === "/"}>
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
        <div className="me"><Icon n="bell" size={18} /><span className="av">{initials}</span>{admin?.email} · {admin?.role.replace("_", " ")}
          {!isDemo && <button className="link" onClick={logout}>Log out</button>}</div>
      </header>
      <Outlet />
    </div>
  </div>;
}
