/**
 * Restaurant Phase 7 — AI Restaurant Assistant: the facts it may use, and proactive insights. Pure, unit-tested.
 * Facts are built ONLY from rows the person may see (their branches) and money only with finance.view.
 * Insights are rules over those facts (no model), so they're exact and always available.
 */

export interface OrderFact {
  id: string; branchId: string | null; branchName: string | null; createdMs: number; status: "completed" | "cancelled" | "open"; cancelReason?: string | null;
  items: { title: string; qty: number }[]; foodNgwee: number; prepMin: number | null; acceptSec: number | null; hour: number;
  money?: { commissionNgwee: number; payableNgwee: number; settledNgwee: number; refundNgwee: number };
}

export interface Facts {
  /** Currency of every *Ngwee figure (minor units). */ currency?: string;
  period: { from: string; to: string; days: number }; scope: string; moneyVisible: boolean;
  totals: { orders: number; completed: number; cancelled: number; open: number; foodSalesNgwee: number; avgPrepMin: number | null; avgAcceptSec: number | null; cancellationRatePct: number };
  money?: { commissionNgwee: number; payableNgwee: number; settledNgwee: number; outstandingNgwee: number; refundsNgwee: number; awaitingSettlement: { orderId: string; payableNgwee: number }[] };
  byBranch: { branch: string; orders: number; completed: number; cancelled: number; foodSalesNgwee: number; avgPrepMin: number | null; cancellationRatePct: number }[];
  topItems: { title: string; qty: number }[]; byHour: number[]; cancelReasons: { reason: string; count: number }[];
  stockShortages: { title: string; times: number }[]; openExceptions?: number;
  previous?: { orders: number; cancellationRatePct: number; foodSalesNgwee: number; byBranchCancel: Record<string, number> };
}

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);

export function buildFacts(rows: OrderFact[], o: { from: number; to: number; scope: string; money: boolean; currency?: string; shortages?: { title: string; times: number }[]; openExceptions?: number; previous?: OrderFact[] }): Facts {
  const done = rows.filter((r) => r.status === "completed"), cancelled = rows.filter((r) => r.status === "cancelled");
  const branches = [...new Set(rows.map((r) => r.branchName ?? "—"))];
  const items = new Map<string, number>();
  for (const r of done) for (const i of r.items) items.set(i.title, (items.get(i.title) ?? 0) + i.qty);
  const byHour = Array(24).fill(0); for (const r of rows) byHour[r.hour]++;
  const reasons = new Map<string, number>(); for (const r of cancelled) { const k = r.cancelReason || "No reason"; reasons.set(k, (reasons.get(k) ?? 0) + 1); }
  const f: Facts = {
    period: { from: new Date(o.from).toISOString().slice(0, 10), to: new Date(o.to).toISOString().slice(0, 10), days: Math.max(1, Math.round((o.to - o.from) / 86_400_000)) },
    scope: o.scope, moneyVisible: o.money,
    totals: { orders: rows.length, completed: done.length, cancelled: cancelled.length, open: rows.length - done.length - cancelled.length,
      foodSalesNgwee: done.reduce((a, r) => a + r.foodNgwee, 0), avgPrepMin: avg(done.map((r) => r.prepMin).filter((x): x is number => x != null)),
      avgAcceptSec: avg(rows.map((r) => r.acceptSec).filter((x): x is number => x != null)), cancellationRatePct: pct(cancelled.length, rows.length) },
    byBranch: branches.map((b) => { const rs = rows.filter((r) => (r.branchName ?? "—") === b), d = rs.filter((r) => r.status === "completed"), c = rs.filter((r) => r.status === "cancelled");
      return { branch: b, orders: rs.length, completed: d.length, cancelled: c.length, foodSalesNgwee: d.reduce((a, r) => a + r.foodNgwee, 0),
        avgPrepMin: avg(d.map((r) => r.prepMin).filter((x): x is number => x != null)), cancellationRatePct: pct(c.length, rs.length) }; }).sort((a, b) => b.foodSalesNgwee - a.foodSalesNgwee),
    topItems: [...items.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([title, qty]) => ({ title, qty })),
    byHour, cancelReasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([reason, count]) => ({ reason, count })),
    stockShortages: (o.shortages ?? []).slice(0, 10), currency: o.currency ?? "ZMW",
  };
  if (o.money) {
    const m = done.filter((r) => r.money);
    f.money = { commissionNgwee: m.reduce((a, r) => a + r.money!.commissionNgwee, 0), payableNgwee: m.reduce((a, r) => a + r.money!.payableNgwee, 0),
      settledNgwee: rows.reduce((a, r) => a + (r.money?.settledNgwee ?? 0), 0), outstandingNgwee: m.reduce((a, r) => a + Math.max(0, r.money!.payableNgwee - r.money!.settledNgwee), 0),
      refundsNgwee: rows.reduce((a, r) => a + (r.money?.refundNgwee ?? 0), 0),
      awaitingSettlement: m.filter((r) => r.money!.payableNgwee > r.money!.settledNgwee).slice(0, 20).map((r) => ({ orderId: r.id, payableNgwee: r.money!.payableNgwee - r.money!.settledNgwee })) };
    f.openExceptions = o.openExceptions ?? 0;
  }
  if (o.previous) {
    const p = o.previous, pc = p.filter((r) => r.status === "cancelled");
    const byB: Record<string, number> = {};
    for (const b of new Set(p.map((r) => r.branchName ?? "—"))) { const rs = p.filter((r) => (r.branchName ?? "—") === b); byB[b] = pct(rs.filter((r) => r.status === "cancelled").length, rs.length); }
    f.previous = { orders: p.length, cancellationRatePct: pct(pc.length, p.length), foodSalesNgwee: p.filter((r) => r.status === "completed").reduce((a, r) => a + r.foodNgwee, 0), byBranchCancel: byB };
  }
  return f;
}

export interface Insight { kind: "fact" | "warning" | "recommendation"; title: string; detail: string }
import { moneyText } from "../money";
let cur = "ZMW";
const K = (n: number) => moneyText(n, cur);

/** Proactive insights from the facts. Every figure is an actual figure; recommendations are labelled as such. */
export function insights(f: Facts): Insight[] {
  cur = f.currency ?? "ZMW";
  const out: Insight[] = [];
  if (!f.totals.orders) return [{ kind: "fact", title: "No orders in this period", detail: "Insights appear once orders come in." }];
  out.push({ kind: "fact", title: `${f.totals.completed} of ${f.totals.orders} orders completed`, detail: f.money ? `Food sales ${K(f.totals.foodSalesNgwee)}; payable to you ${K(f.money.payableNgwee)}.` : `Cancellation rate ${f.totals.cancellationRatePct}%.` });
  for (const b of f.byBranch) {
    const before = f.previous?.byBranchCancel[b.branch];
    if (b.orders >= 5 && b.cancellationRatePct >= 10 && (before == null || b.cancellationRatePct >= before + 5))
      out.push({ kind: "warning", title: `Cancellations rising at ${b.branch}`, detail: `${b.cancellationRatePct}% of orders cancelled${before != null ? ` (was ${before}% the period before)` : ""}.` });
  }
  const prep = f.totals.avgPrepMin;
  for (const b of f.byBranch) if (prep && b.avgPrepMin && b.completed >= 3 && b.avgPrepMin >= prep * 1.4 && b.avgPrepMin - prep >= 5)
    out.push({ kind: "warning", title: `Slow preparation at ${b.branch}`, detail: `${b.avgPrepMin} min on average against ${prep} min across your restaurant.` });
  if (f.topItems[0]) out.push({ kind: "fact", title: `Best seller: ${f.topItems[0].title}`, detail: f.topItems.slice(0, 3).map((i) => `${i.title} (${i.qty})`).join(", ") + "." });
  const peak = f.byHour.indexOf(Math.max(...f.byHour));
  if (f.byHour[peak] > 0) out.push({ kind: "fact", title: `Busiest hour: ${peak}:00–${peak + 1}:00`, detail: `${f.byHour[peak]} orders started in that hour.` });
  for (const s of f.stockShortages.filter((x) => x.times >= 3).slice(0, 3))
    out.push({ kind: "warning", title: `${s.title} keeps selling out`, detail: `Marked sold out ${s.times} times. Recommendation: raise its daily stock or prep quantity.` });
  if (f.money && (f.openExceptions ?? 0) > 0) out.push({ kind: "warning", title: `${f.openExceptions} reconciliation exception${f.openExceptions === 1 ? "" : "s"} open`, detail: "Review them in Sales & reconciliation." });
  if (f.money && f.money.outstandingNgwee > 0) out.push({ kind: "fact", title: `${K(f.money.outstandingNgwee)} awaiting settlement`, detail: `${f.money.awaitingSettlement.length} order(s) not yet paid out.` });
  const quiet = f.byHour.map((n, h) => ({ n, h })).filter((x) => x.h >= 10 && x.h <= 21).sort((a, b) => a.n - b.n)[0];
  if (quiet && f.byHour[peak] >= 5 && quiet.n <= f.byHour[peak] / 4)
    out.push({ kind: "recommendation", title: `Promote ${quiet.h}:00–${quiet.h + 1}:00`, detail: `Only ${quiet.n} orders then against ${f.byHour[peak]} at peak. Recommendation: a limited-time offer in that hour (Marketing Centre).` });
  if (f.previous && f.previous.orders >= 5 && f.totals.orders < f.previous.orders * 0.8)
    out.push({ kind: "warning", title: "Fewer orders than the period before", detail: `${f.totals.orders} against ${f.previous.orders}.` });
  return out;
}
