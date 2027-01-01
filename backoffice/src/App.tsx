import { BrowserRouter, Route, Routes } from "react-router-dom";
import Layout from "./Layout";
import { SessionProvider, useSession } from "./lib/session";
import Admins from "./pages/Admins";
import Algorithm from "./pages/Algorithm";
import Engagement from "./pages/Engagement";
import Leads from "./pages/Leads";
import Promotions from "./pages/Promotions";
import { DeliveryCodes, EscrowLedger, OverrideLog, Parcels, Support } from "./pages/ParcelsOps";
import { BeemMonitor, MapsUsage, Withdrawals } from "./pages/Integrations";
import Transactions from "./pages/Transactions";
import Audit from "./pages/Audit";
import Activity from "./pages/Activity";
import RestaurantOps from "./pages/RestaurantOps";
import LogisticsControl from "./pages/LogisticsControl";
import PromoSms from "./pages/PromoSms";
import Providers from "./pages/Providers";
import Growth from "./pages/Growth";
import Automotive from "./pages/Automotive";
import CarHire from "./pages/CarHire";
import Services from "./pages/Services";
import RealEstate from "./pages/RealEstate";
import BlueTick from "./pages/BlueTick";
import Config from "./pages/Config";
import Content from "./pages/Content";
import Disputes from "./pages/Disputes";
import Kyc from "./pages/Kyc";
import Safety from "./pages/Safety";
import Mobility from "./pages/Mobility";
import OpenNetwork from "./pages/OpenNetwork";
import RiderCover from "./pages/RiderCover";
import SmsCoupons from "./pages/SmsCoupons";
import DeliveryPromos from "./pages/DeliveryPromos";
import Fashion from "./pages/Fashion";
import Restaurants from "./pages/Restaurants";
import Listings from "./pages/Listings";
import Login from "./pages/Login";
import Notify from "./pages/Notify";
import Orders from "./pages/Orders";
import Overview from "./pages/Overview";
import Payouts from "./pages/Payouts";
import Agency from "./pages/Agency";
import WithdrawalFees from "./pages/WithdrawalFees";
import Reports from "./pages/Reports";
import Riders from "./pages/Riders";
import Demand from "./pages/Demand";
import Tariffs from "./pages/Tariffs";
import Franchise from "./pages/Franchise";
import SocialFund from "./pages/SocialFund";
import Users from "./pages/Users";
import Zones from "./pages/Zones";

function Gate() {
  const { admin, ready } = useSession();
  if (!ready) return <div className="empty">Loading…</div>;
  if (!admin) return <Login />;
  return <Routes>
    <Route element={<Layout />}>
      <Route index element={<Overview />} /><Route path="admin" element={<Overview />} /><Route path="users" element={<Users />} /><Route path="kyc" element={<Kyc />} /><Route path="blue-tick" element={<BlueTick />} />
      <Route path="orders" element={<Orders />} /><Route path="riders" element={<Riders />} /><Route path="demand" element={<Demand />} /><Route path="tariffs" element={<Tariffs />} /><Route path="franchise" element={<Franchise />} /><Route path="franchise/:tab" element={<Franchise />} /><Route path="safety" element={<Safety />} /><Route path="mobility" element={<Mobility />} /><Route path="rider-cover" element={<RiderCover />} /><Route path="sms-coupons" element={<SmsCoupons />} /><Route path="promo-sms" element={<PromoSms />} /><Route path="delivery-promos" element={<DeliveryPromos />} /><Route path="fashion" element={<Fashion />} /><Route path="restaurants" element={<Restaurants />} /><Route path="restaurant-ops" element={<RestaurantOps />} /><Route path="logistics" element={<LogisticsControl />} /><Route path="providers" element={<Providers />} /><Route path="growth" element={<Growth />} /><Route path="automotive" element={<Automotive />} /><Route path="car-hire" element={<CarHire />} /><Route path="car-hire/:tab" element={<CarHire />} /><Route path="auto-services" element={<Services />} /><Route path="auto-services/:tab" element={<Services />} /><Route path="realestate" element={<RealEstate />} /><Route path="integrations" element={<OpenNetwork />} /><Route path="zones" element={<Zones />} />
      <Route path="payouts" element={<Payouts />} /><Route path="agency" element={<Agency />} /><Route path="withdrawal-fees" element={<WithdrawalFees />} /><Route path="disputes" element={<Disputes />} /><Route path="social-fund" element={<SocialFund />} />
      <Route path="listings" element={<Listings />} /><Route path="content" element={<Content />} /><Route path="notify" element={<Notify />} />
      <Route path="config" element={<Config />} /><Route path="reports" element={<Reports />} /><Route path="audit" element={<Audit />} /><Route path="activity" element={<Activity />} />
      <Route path="admins" element={<Admins />} /><Route path="promotions" element={<Promotions />} />
      <Route path="parcels" element={<Parcels />} /><Route path="escrow-ledger" element={<EscrowLedger />} /><Route path="delivery-codes" element={<DeliveryCodes />} />
      <Route path="overrides" element={<OverrideLog />} /><Route path="withdrawals" element={<Withdrawals />} />
      <Route path="transactions" element={<Transactions />} /><Route path="transactions/:id" element={<Transactions />} />
      <Route path="maps-usage" element={<MapsUsage />} /><Route path="beem" element={<BeemMonitor />} /><Route path="support" element={<Support />} />
      <Route path="algorithm" element={<Algorithm />} /><Route path="engagement" element={<Engagement />} /><Route path="leads" element={<Leads />} /><Route path="*" element={<Overview />} />
    </Route>
  </Routes>;
}

export default function App() {
  return <SessionProvider><BrowserRouter><Gate /></BrowserRouter></SessionProvider>;
}
