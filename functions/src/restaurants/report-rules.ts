/**
 * Restaurant reports (brief §19). Pure: every money figure comes from the same per-order statement as the Sales &
 * Reconciliation Centre (statement() over orders, escrow ledger and payouts), so reports and the dashboard agree.
 */
import type { Statement } from "./finance-rules";

export const REPORT_TYPES = {
  sales: { label: "Sales by day, week or month", money: true },
  branches: { label: "Branch performance", money: false },
  products: { label: "Product performance", money: false },
  combos: { label: "Meal combinations", money: false },
  payments: { label: "Payment methods", money: true },
  cancellations: { label: "Cancellations", money: false },
  refunds: { label: "Refunds", money: true },
  commission: { label: "Commission and fees", money: true },
  settlements: { label: "Settlements", money: true },
  prep: { label: "Preparation time", money: false },
  delivery: { label: "Delivery performance", money: false },
  staff: { label: "Staff performance", money: false },
} as const;
export type ReportType = keyof typeof REPORT_TYPES;

export interface ReportRow { s: Statement; raw: Record<string, any> }
export interface Report { columns: string[]; rows: (string | number)[][]; totals?: (string | number)[]; note?: string }

const K = (n: number) => Math.round(n) / 100;
const ms = (t: any): number | null => (t?.toMillis ? t.toMillis() : typeof t === "number" ? t : null);
const lusakaDate = (t: number) => new Date(t + 2 * 3_600_000).toISOString().slice(0, 10);
const weekOf = (t: number) => { const d = new Date(t + 2 * 3_600_000); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day); return d.toISOString().slice(0, 10); };
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : "");
const median = (xs: number[]) => { if (!xs.length) return ""; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
function group<T>(xs: T[], key: (x: T) => string) { const m = new Map<string, T[]>(); for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]); return m; }

/** Mobile money network from a Zambian number (MTN 096/076, Airtel 097/077, Zamtel 095/075). */
export function network(msisdn?: string | null) {
  const d = String(msisdn ?? "").replace(/\D/g, "").replace(/^260/, "").replace(/^0/, "");
  return /^(96|76)/.test(d) ? "MTN MoMo" : /^(97|77)/.test(d) ? "Airtel Money" : /^(95|75)/.test(d) ? "Zamtel Kwacha" : "Other";
}

export function buildReport(type: ReportType, rows: ReportRow[], o: { bucket?: "day" | "week" | "month"; staffNames?: Record<string, string> } = {}): Report {
  const done = rows.filter((r) => r.s.completed);
  switch (type) {
    case "sales": {
      const b = o.bucket ?? "day";
      const key = (r: ReportRow) => b === "month" ? lusakaDate(r.s.createdMs).slice(0, 7) : b === "week" ? weekOf(r.s.createdMs) : lusakaDate(r.s.createdMs);
      const g = [...group(rows, key).entries()].sort(([a], [c]) => a.localeCompare(c));
      const line = (rs: ReportRow[]) => { const d = rs.filter((r) => r.s.completed);
        return [rs.filter((r) => r.s.paid).length, d.length, rs.filter((r) => r.s.cancelled).length, K(d.reduce((a, r) => a + r.s.grossNgwee, 0)), K(d.reduce((a, r) => a + r.s.discountNgwee, 0)),
          K(d.reduce((a, r) => a + r.s.foodNgwee, 0)), K(d.reduce((a, r) => a + r.s.commissionNgwee + r.s.restaurantProcessingNgwee, 0)), K(d.reduce((a, r) => a + r.s.payableNgwee, 0)),
          K(rows.length ? rs.reduce((a, r) => a + r.s.refundNgwee, 0) : 0)]; };
      return { columns: [b === "month" ? "Month" : b === "week" ? "Week starting" : "Date", "Orders", "Completed", "Cancelled", "Gross (K)", "Discounts (K)", "Food sales (K)", "Commission & fees (K)", "Payable (K)", "Refunds (K)"],
        rows: g.map(([k, rs]) => [k, ...line(rs)]), totals: ["Total", ...line(rows)] };
    }
    case "branches": {
      const g = group(rows, (r) => r.s.branchName ?? "—");
      return { columns: ["Branch", "Orders", "Completed", "Cancelled", "Cancellation %", "Food sales (K)", "Avg prep (min)"],
        rows: [...g.entries()].map(([b, rs]) => { const d = rs.filter((r) => r.s.completed), c = rs.filter((r) => r.s.cancelled).length;
          return [b, rs.length, d.length, c, rs.length ? Math.round((c / rs.length) * 1000) / 10 : 0, K(d.reduce((a, r) => a + r.s.foodNgwee, 0)), avg(d.map(prepMin).filter((x): x is number => x != null))]; })
          .sort((a, b) => Number(b[5]) - Number(a[5])) };
    }
    case "products": {
      const m = new Map<string, { qty: number; ngwee: number; orders: number }>();
      for (const r of done) for (const i of r.raw.items ?? []) { const x = m.get(i.title) ?? { qty: 0, ngwee: 0, orders: 0 }; x.qty += i.qty; x.ngwee += i.lineNgwee ?? 0; x.orders++; m.set(i.title, x); }
      return { columns: ["Product", "Quantity", "Orders", "Sales (K)", "Share of sales %"], rows: [...m.entries()].sort((a, b) => b[1].ngwee - a[1].ngwee).map(([t, x]) => {
        const total = [...m.values()].reduce((a, y) => a + y.ngwee, 0); return [t, x.qty, x.orders, K(x.ngwee), total ? Math.round((x.ngwee / total) * 1000) / 10 : 0]; }) };
    }
    case "combos": {
      const m = new Map<string, number>();
      for (const r of done) { const t = [...new Set<string>((r.raw.items ?? []).map((i: any) => i.title))].sort();
        for (let a = 0; a < t.length; a++) for (let b = a + 1; b < t.length; b++) m.set(`${t[a]} + ${t[b]}`, (m.get(`${t[a]} + ${t[b]}`) ?? 0) + 1); }
      return { columns: ["Ordered together", "Orders"], rows: [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 50), note: "Pairs of products bought in the same completed order." };
    }
    case "payments": {
      const g = group(rows.filter((r) => r.s.paid), (r) => network(r.raw.walletMsisdn));
      return { columns: ["Method", "Payments", "Amount paid (K)", "Refunded (K)"], rows: [...g.entries()].map(([k, rs]) => [k, rs.length, K(rs.reduce((a, r) => a + r.s.paymentNgwee, 0)), K(rs.reduce((a, r) => a + r.s.refundNgwee, 0))]),
        note: "SeloNaChipa takes mobile money only; the network comes from the paying number." };
    }
    case "cancellations": {
      const c = rows.filter((r) => r.s.cancelled);
      const g = group(c, (r) => r.raw.kitchen?.rejectReason ? `Rejected: ${r.raw.kitchen.rejectReason}` : r.raw.kitchen?.cancelReason ?? r.raw.refundReason ?? "Cancelled");
      return { columns: ["Reason", "Orders", "Share %"], rows: [...g.entries()].sort((a, b) => b[1].length - a[1].length).map(([k, rs]) => [k, rs.length, c.length ? Math.round((rs.length / c.length) * 1000) / 10 : 0]),
        totals: ["All cancellations", c.length, rows.length ? Math.round((c.length / rows.length) * 1000) / 10 : 0], note: "Share of all cancellations; total row shows share of all orders." };
    }
    case "refunds": return { columns: ["Order", "Date", "Branch", "Refunded (K)", "Reason"], rows: rows.filter((r) => r.s.refundNgwee > 0).map((r) =>
      [r.s.orderId, lusakaDate(r.s.createdMs), r.s.branchName ?? "", K(r.s.refundNgwee), r.raw.refundReason ?? r.raw.kitchen?.rejectReason ?? r.raw.kitchen?.cancelReason ?? ""]) };
    case "commission": return { columns: ["Order", "Date", "Branch", "Food sales (K)", "Commission %", "Commission (K)", "Processing fee (K)", "Payable (K)"],
      rows: done.map((r) => [r.s.orderId, lusakaDate(r.s.createdMs), r.s.branchName ?? "", K(r.s.foodNgwee), r.s.commissionPct ?? "", K(r.s.commissionNgwee), K(r.s.restaurantProcessingNgwee), K(r.s.payableNgwee)]),
      totals: ["Total", "", "", K(done.reduce((a, r) => a + r.s.foodNgwee, 0)), "", K(done.reduce((a, r) => a + r.s.commissionNgwee, 0)), K(done.reduce((a, r) => a + r.s.restaurantProcessingNgwee, 0)), K(done.reduce((a, r) => a + r.s.payableNgwee, 0))] };
    case "settlements": return { columns: ["Order", "Date", "Payable (K)", "Paid out (K)", "Outstanding (K)", "Status", "Reference"],
      rows: done.map((r) => [r.s.orderId, lusakaDate(r.s.createdMs), K(r.s.payableNgwee), K(r.s.settledNgwee), K(Math.max(0, r.s.payableNgwee - r.s.settledNgwee)), (r.s.settlementStatus ?? "").toLowerCase(), r.s.settlementRef ?? ""]),
      totals: ["Total", "", K(done.reduce((a, r) => a + r.s.payableNgwee, 0)), K(done.reduce((a, r) => a + r.s.settledNgwee, 0)), K(done.reduce((a, r) => a + Math.max(0, r.s.payableNgwee - r.s.settledNgwee), 0)), "", ""],
      note: "A settlement counts as paid only once the mobile money provider confirms it." };
    case "prep": {
      const g = group(done.filter((r) => prepMin(r) != null), (r) => r.s.branchName ?? "—");
      return { columns: ["Branch", "Orders", "Average (min)", "Median (min)", "Over planned time"], rows: [...g.entries()].map(([b, rs]) => {
        const xs = rs.map(prepMin) as number[]; const late = rs.filter((r) => ms(r.raw.kitchen?.readyAt)! > (ms(r.raw.kitchen?.readyBy) ?? Infinity)).length;
        return [b, rs.length, avg(xs), median(xs), late]; }) };
    }
    case "delivery": {
      const d = done.filter((r) => r.s.fulfilment !== "collection");
      const mins = (a: any, b: any) => (ms(a) && ms(b) ? Math.round((ms(b)! - ms(a)!) / 60_000) : null);
      const g = group(d, (r) => r.s.branchName ?? "—");
      return { columns: ["Branch", "Deliveries", "Avg ready → picked up (min)", "Avg picked up → delivered (min)", "Avg order → delivered (min)"],
        rows: [...g.entries()].map(([b, rs]) => [b, rs.length, avg(rs.map((r) => mins(r.raw.kitchen?.readyAt, r.raw.timeline?.PICKED_UP)).filter((x): x is number => x != null)),
          avg(rs.map((r) => mins(r.raw.timeline?.PICKED_UP, r.raw.deliveredAt)).filter((x): x is number => x != null)), avg(rs.map((r) => mins(r.raw.createdAt, r.raw.deliveredAt)).filter((x): x is number => x != null))]) };
    }
    case "staff": {
      const m = new Map<string, { accepted: number; acceptSec: number[]; collected: number; rejected: number }>();
      const get = (u: string) => m.get(u) ?? m.set(u, { accepted: 0, acceptSec: [], collected: 0, rejected: 0 }).get(u)!;
      for (const r of rows) { const k = r.raw.kitchen ?? {};
        if (k.acceptedBy) { const x = get(k.acceptedBy); x.accepted++; if (ms(k.acceptedAt) && ms(k.paidAt)) x.acceptSec.push(Math.round((ms(k.acceptedAt)! - ms(k.paidAt)!) / 1000)); }
        if (k.collectedBy) get(k.collectedBy).collected++;
        if (k.status === "rejected" && k.updatedBy) get(k.updatedBy).rejected++; }
      return { columns: ["Staff member", "Orders accepted", "Avg time to accept (s)", "Rejected", "Handed to customers"],
        rows: [...m.entries()].map(([u, x]) => [o.staffNames?.[u] ?? (u.startsWith("integration_") ? "Integration" : u.slice(0, 8)), x.accepted, avg(x.acceptSec), x.rejected, x.collected]).sort((a, b) => Number(b[1]) - Number(a[1])) };
    }
  }
}

function prepMin(r: ReportRow): number | null { const a = ms(r.raw.kitchen?.acceptedAt), b = ms(r.raw.kitchen?.readyAt); return a && b ? Math.round((b - a) / 60_000) : null; }

export function reportCsv(r: Report) {
  const q = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [r.columns, ...r.rows, ...(r.totals ? [r.totals] : [])].map((row) => row.map(q).join(",")).join("\n");
}
