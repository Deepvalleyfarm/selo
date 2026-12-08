/**
 * Back office dashboards (server-side): the Overview and Reports pages call these instead of reading whole
 * collections in the browser. Windows are bounded (≤ 90 days, ≤ 20,000 documents each, `truncated` says when the cap
 * was hit), only the needed fields are read, and amounts stay per currency. Any admin role may read the overview;
 * area-limited admins are refused (they use the franchise views that filter by area).
 */
import { HttpsError } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import { onCall } from "../activity";
import { db } from "../config";
import { requireAdmin } from "../util";

const ms = (t: any): number | null => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : null);
import { clampDays, dailySeries, inCountry, summariseOrders, summariseParcels, type OrderRow, type ParcelRow } from "./rules";

const CAP = 20_000;
const country = (v: unknown) => (typeof v === "string" && /^[A-Z]{2}$/.test(v) ? v : null);

async function window(days: number) {
  const since = Timestamp.fromMillis(Date.now() - days * 86_400_000);
  const [o, p] = await Promise.all([
    db.collection("orders").where("createdAt", ">=", since).select("state", "totalNgwee", "deliveryNgwee", "currency", "countryCode", "kitchen", "createdAt").limit(CAP).get(),
    db.collection("parcels").where("createdAt", ">=", since).select("status", "fees", "currency", "countryCode", "orgId", "intertown", "createdAt").limit(CAP).get(),
  ]);
  const orders: OrderRow[] = o.docs.map((d) => ({ state: d.get("state"), totalNgwee: d.get("totalNgwee"), deliveryNgwee: d.get("deliveryNgwee"), currency: d.get("currency"),
    countryCode: d.get("countryCode"), restaurant: d.get("kitchen") != null, createdMs: ms(d.get("createdAt")) }));
  const parcels: ParcelRow[] = p.docs.map((d) => ({ status: d.get("status"), totalNgwee: d.get("fees")?.totalNgwee ?? 0, currency: d.get("currency"), countryCode: d.get("countryCode"),
    org: !!d.get("orgId"), intertown: !!d.get("intertown"), createdMs: ms(d.get("createdAt")) }));
  return { orders, parcels, truncated: o.size >= CAP || p.size >= CAP, ids: { orders: o.docs.map((d) => d.id), parcels: p.docs.map((d) => d.id) } };
}

const n = async (q: FirebaseFirestore.Query) => (await q.count().get()).data().count;

export const admin_dashboard = onCall({ timeoutSeconds: 120, memory: "512MiB" }, async (req) => {
  requireAdmin(req);
  const days = clampDays(req.data?.days), cc = country(req.data?.country), now = Date.now();
  const w = await window(days);
  const orders = inCountry(w.orders, cc), parcels = inCountry(w.parcels, cc);
  const [payoutsRetry, payoutsEscalated, kycPending, ridersOnline, disputesOpen, claimsOpen, accountsPending, fundClaims, countries, payoutRows, kycRows] = await Promise.all([
    n(db.collection("payouts").where("status", "==", "FAILED_RETRY")), n(db.collection("payouts").where("status", "==", "ESCALATED")),
    n(db.collection("kycQueue").where("status", "==", "PENDING")), n(db.collection("riderPresence").where("isOnline", "==", true)),
    n(db.collection("disputes").where("status", "==", "OPEN")), n(db.collection("logisticsClaims").where("status", "in", ["submitted", "under_review"])),
    n(db.collection("orgs").where("status", "==", "pending_review")), n(db.collection("socialFundClaims").where("status", "==", "PENDING")),
    db.collection("countries").select("name", "currency", "operatingStatus", "signupOpen").get(),
    db.collection("payouts").where("status", "in", ["FAILED_RETRY", "ESCALATED"]).limit(10).get(),
    db.collection("kycQueue").where("status", "==", "PENDING").limit(8).get(),
  ]);
  const kycUsers = await Promise.all(kycRows.docs.map((d) => db.doc(`users/${d.id}`).get()));
  return {
    days, country: cc, generatedAtMs: now, truncated: w.truncated,
    orders: summariseOrders(orders), parcels: summariseParcels(parcels), series: dailySeries(orders, parcels, Math.min(days, 30), now),
    queues: { payoutsRetry, payoutsEscalated, kycPending, ridersOnline, disputesOpen, claimsOpen, accountsPending, fundClaims },
    countries: countries.docs.map((d) => ({ code: d.id, name: d.get("name"), currency: d.get("currency"), status: d.get("operatingStatus") ?? "planning",
      orders: w.orders.filter((o) => (o.countryCode || "ZM") === d.id).length, parcels: w.parcels.filter((p) => (p.countryCode || "ZM") === d.id).length }))
      .sort((a, b) => b.orders + b.parcels - (a.orders + a.parcels) || String(a.name).localeCompare(String(b.name))),
    payouts: payoutRows.docs.map((d) => ({ id: d.id, ref: d.get("ref") ?? d.id, leg: d.get("leg"), amountNgwee: d.get("amountNgwee"), currency: d.get("currency") ?? "ZMW",
      lastError: d.get("lastError") ?? null, attempts: d.get("attempts") ?? 0, nextAttemptAt: ms(d.get("nextAttemptAt")), status: d.get("status") })),
    kyc: kycRows.docs.map((d, i) => ({ uid: d.id, name: kycUsers[i].get("fullName") ?? null, city: kycUsers[i].get("district") ?? null, countryCode: kycUsers[i].get("countryCode") ?? "ZM",
      role: d.get("role"), documents: d.get("documents") ?? [], submittedAt: ms(d.get("submittedAt")) })),
  };
});

/* ------------------------------------------------------------------ reports (CSV rows, built on the server) */

export const REPORTS = ["orders", "parcels", "riders", "social_fund", "logistics", "claims"] as const;
const ROW_CAP = 10_000;

export const admin_reportRows = onCall({ timeoutSeconds: 300, memory: "1GiB" }, async (req) => {
  requireAdmin(req, "finance", "operations", "analyst", "compliance");
  const report = String(req.data?.report ?? "");
  if (!REPORTS.includes(report as any)) throw new HttpsError("invalid-argument", "Unknown report.");
  const days = clampDays(req.data?.days), cc = country(req.data?.country);
  const since = Timestamp.fromMillis(Date.now() - days * 86_400_000);
  const iso = (v: unknown) => { const t = ms(v); return t ? new Date(t).toISOString() : ""; };
  const ccOk = (v: unknown) => !cc || String(v || "ZM") === cc;
  let rows: Record<string, unknown>[] = [];
  if (report === "orders") {
    const s = await db.collection("orders").where("createdAt", ">=", since).orderBy("createdAt", "desc").limit(ROW_CAP).get();
    rows = s.docs.filter((d) => ccOk(d.get("countryCode"))).map((d) => ({ order_id: d.id, created: iso(d.get("createdAt")), country: d.get("countryCode") ?? "ZM", currency: d.get("currency") ?? "ZMW",
      state: d.get("state"), restaurant: d.get("kitchen") != null, seller: d.get("sellerName") ?? "", rider: d.get("riderName") ?? "", goods_minor: d.get("goodsNgwee") ?? 0,
      delivery_minor: d.get("deliveryNgwee") ?? 0, total_minor: d.get("totalNgwee") ?? 0, insured: !!d.get("isInsured") }));
  } else if (report === "parcels" || report === "logistics") {
    const q = db.collection("parcels").where("createdAt", ">=", since).orderBy("createdAt", "desc").limit(ROW_CAP);
    const s = await q.get();
    rows = s.docs.filter((d) => ccOk(d.get("countryCode")) && (report === "parcels" || !!d.get("orgId"))).map((d) => ({ parcel_id: d.id, created: iso(d.get("createdAt")),
      country: d.get("countryCode") ?? "ZM", status: d.get("status"), organisation: d.get("orgId") ?? "", reference: d.get("reference") ?? "", weight: d.get("weightBand") ?? "",
      intertown: !!d.get("intertown"), delivery_minor: d.get("fees")?.deliveryNgwee ?? 0, service_minor: d.get("fees")?.sendingNgwee ?? 0, insurance_minor: d.get("fees")?.insuranceNgwee ?? 0,
      total_minor: d.get("fees")?.totalNgwee ?? 0, contract_saving_minor: d.get("fees")?.contractSavingNgwee ?? 0, return_of: d.get("returnOf") ?? "", recurring: d.get("recurringId") ?? "" }));
  } else if (report === "riders" || report === "social_fund") {
    const us = await db.collection("users").where("role", "==", "RIDER").select("fullName", "province", "district", "countryCode", "accountStatus").limit(ROW_CAP).get();
    const ws = new Map((await db.collection("riderWallets").select("completedDeliveries", "socialFundNgwee", "availableNgwee", "tier").limit(ROW_CAP).get()).docs.map((d) => [d.id, d]));
    rows = us.docs.filter((u) => ccOk(u.get("countryCode"))).map((u) => { const w = ws.get(u.id);
      return report === "riders"
        ? { rider_id: u.id, name: u.get("fullName") ?? "", country: u.get("countryCode") ?? "ZM", province: u.get("province") ?? "", city: u.get("district") ?? "", status: u.get("accountStatus") ?? "",
            total_deliveries: w?.get("completedDeliveries") ?? 0, available_minor: w?.get("availableNgwee") ?? 0, social_fund_minor: w?.get("socialFundNgwee") ?? 0, tier: w?.get("tier") ?? "" }
        : { rider_id: u.id, name: u.get("fullName") ?? "", country: u.get("countryCode") ?? "ZM", social_fund_minor: w?.get("socialFundNgwee") ?? 0 }; });
  } else if (report === "claims") {
    const s = await db.collection("logisticsClaims").where("createdAt", ">=", since).limit(ROW_CAP).get();
    rows = s.docs.map((d) => ({ claim_id: d.id, created: iso(d.get("createdAt")), organisation: d.get("orgId"), parcel_id: d.get("parcelId"), type: d.get("type"), status: d.get("status"),
      claimed_minor: d.get("amountNgwee") ?? 0, cap_minor: d.get("capNgwee") ?? 0, approved_minor: d.get("approvedNgwee") ?? "", settlement: d.get("settlementMethod") ?? "" }));
  }
  return { report, days, country: cc, rows, truncated: rows.length >= ROW_CAP };
});
