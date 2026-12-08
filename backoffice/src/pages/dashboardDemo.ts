/** Demo-mode stand-ins for admin_dashboard and admin_reportRows (functions/src/dashboard/admin.ts), built from the demo data. */
import { demo } from "../lib/demo";
import { toDate } from "../lib/format";

const NOT_SALE = ["INITIATED", "PAYMENT_PENDING", "PAYMENT_FAILED", "CANCELLED", "REFUNDED", "EXPIRED"];
const OPEN = ["ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"];
const t = (v: unknown) => toDate(v)?.getTime() ?? 0;

export const dashboardDemoFns: Record<string, (d: any) => unknown> = {
  admin_dashboard: (d) => {
    const days = d.days ?? 7, now = Date.now(), since = now - days * 86_400_000;
    const orders = (demo.orders ?? []).filter((o: any) => !o.isParcel && t(o.createdAt) >= since && (!d.country || (o.countryCode ?? "ZM") === d.country));
    const parcels = (demo.orders ?? []).filter((o: any) => o.isParcel && t(o.createdAt) >= since && (!d.country || (o.countryCode ?? "ZM") === d.country));
    const sales = orders.filter((o: any) => !NOT_SALE.includes(o.state)), open = orders.filter((o: any) => OPEN.includes(o.state));
    const sum = (r: any[], f: (x: any) => number) => r.reduce((s, x) => s + (f(x) ?? 0), 0);
    const byState: Record<string, number> = {};
    for (const o of orders as any[]) byState[o.state] = (byState[o.state] ?? 0) + 1;
    const series = Array.from({ length: Math.min(days, 30) }, (_, i) => {
      const day = new Date(now - (Math.min(days, 30) - 1 - i) * 86_400_000).toISOString().slice(0, 10);
      const os = orders.filter((o: any) => new Date(t(o.createdAt)).toISOString().slice(0, 10) === day);
      return { day, orders: os.length, parcels: parcels.filter((o: any) => new Date(t(o.createdAt)).toISOString().slice(0, 10) === day).length, gmv: { ZMW: sum(os, (o) => o.totalNgwee) } };
    });
    const delivered = parcels.filter((p: any) => ["DELIVERED", "COMPLETED"].includes(p.state)).length;
    return { days, country: d.country ?? null, generatedAtMs: now, truncated: false,
      orders: { count: orders.length, sales: sales.length, open: open.length, delivered: orders.filter((o: any) => o.state === "DELIVERED").length, refunded: byState.REFUNDED ?? 0, restaurant: 0,
        gmv: { ZMW: sum(sales, (o) => o.totalNgwee) }, held: { ZMW: sum(open, (o) => (["PICKED_UP", "IN_TRANSIT"].includes(o.state) ? o.deliveryNgwee : o.totalNgwee)) }, byState, byCountry: { ZM: orders.length } },
      parcels: { count: parcels.length, paid: parcels.length, open: 0, delivered, failed: 0, business: 0, intertown: 0, revenue: { ZMW: sum(parcels, (p) => p.totalNgwee) }, successPct: delivered ? 100 : null },
      series,
      queues: { payoutsRetry: (demo.payouts ?? []).filter((p: any) => p.status === "FAILED_RETRY").length, payoutsEscalated: (demo.payouts ?? []).filter((p: any) => p.status === "ESCALATED").length,
        kycPending: (demo.kycQueue ?? []).filter((k: any) => k.status === "PENDING").length, ridersOnline: (demo.riderPresence ?? []).filter((r: any) => r.isOnline).length,
        disputesOpen: (demo.disputes ?? []).filter((x: any) => x.status === "OPEN").length, claimsOpen: 0, accountsPending: 1, fundClaims: (demo.socialFundClaims ?? []).filter((x: any) => x.status === "PENDING").length },
      countries: [{ code: "ZM", name: "Zambia", currency: "ZMW", status: "active", orders: orders.length, parcels: parcels.length }, { code: "MW", name: "Malawi", currency: "MWK", status: "planning", orders: 0, parcels: 0 }],
      payouts: (demo.payouts ?? []).filter((p: any) => ["FAILED_RETRY", "ESCALATED"].includes(p.status)).map((p: any) => ({ ...p, currency: "ZMW", nextAttemptAt: t(p.nextAttemptAt) || null })),
      kyc: (demo.kycQueue ?? []).filter((k: any) => k.status === "PENDING").map((k: any) => { const u = (demo.users ?? []).find((x: any) => x.id === k.uid);
        return { uid: k.uid, name: u?.fullName ?? null, city: u?.district ?? null, countryCode: "ZM", role: k.role, documents: k.documents ?? [], submittedAt: t(k.submittedAt) || null }; }) };
  },
  admin_reportRows: (d) => {
    const users = demo.users ?? [], wallets = demo.riderWallets ?? [];
    const riders = users.filter((u: any) => u.role === "RIDER").map((u: any) => { const w: any = wallets.find((x: any) => x.id === u.id) ?? {};
      return { rider_id: u.id, name: u.fullName, country: "ZM", province: u.province ?? "", city: u.district ?? "", status: u.accountStatus, total_deliveries: w.completedDeliveries ?? 0,
        available_minor: w.availableNgwee ?? 0, social_fund_minor: w.socialFundNgwee ?? 0, tier: w.tier ?? "" }; });
    const rows = d.report === "orders" ? (demo.orders ?? []).filter((o: any) => !o.isParcel).map((o: any) => ({ order_id: o.id, country: "ZM", currency: "ZMW", state: o.state, seller: o.sellerName, rider: o.riderName ?? "",
        goods_minor: o.goodsNgwee, delivery_minor: o.deliveryNgwee, total_minor: o.totalNgwee }))
      : d.report === "parcels" ? (demo.orders ?? []).filter((o: any) => o.isParcel).map((o: any) => ({ parcel_id: o.id, country: "ZM", status: o.state, total_minor: o.totalNgwee }))
      : d.report === "riders" ? riders : d.report === "social_fund" ? riders.map(({ rider_id, name, country, social_fund_minor }: any) => ({ rider_id, name, country, social_fund_minor })) : [];
    return { report: d.report, days: d.days, country: d.country ?? null, rows, truncated: false };
  },
};
