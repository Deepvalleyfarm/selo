/**
 * Itemised Territory Partner subscription quote, shared by the back office and the Business portal.
 * Every amount is computed on the server from the Global Franchise Control Centre fee rule (franchise/quotes.ts);
 * this only displays it.
 */
const money = (n: number | null | undefined, cur = "ZMW") => n == null ? "—"
  : `${cur === "ZMW" ? "K" : `${cur} `}${(n / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number, cur: string) => (n === 0 ? "—" : `${n < 0 ? "−" : "+"}${money(Math.abs(n), cur)}`);
const dur = (m: number) => (m % 12 === 0 ? `${m / 12} year${m === 12 ? "" : "s"}` : `${m} months`);
const day = (ms?: number | null) => (ms ? new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const STATUS: Record<string, string> = { ACTIVE: "Valid", LOCKED: "Submitted with your application", PAID: "Paid — amounts fixed", EXPIRED: "Expired — will be recalculated before payment", SUPERSEDED: "Replaced by a newer quote" };
const DECISION: Record<string, string> = { approved: "Approved", rejected: "Not approved — refunded", pending: "Pending" };

export function QuoteTable({ q, decisions, lineMoney }: { q: any; decisions?: Record<string, string> | null; lineMoney?: Record<string, string> | null }) {
  if (!q) return null;
  const cur = q.currency ?? "ZMW";
  const taxLabel = q.tax?.label || "Tax";
  const inclusive = q.tax?.mode === "inclusive";
  return <div className="quote-table">
    <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead><tr style={{ textAlign: "left" }}>
        <th>Territory</th><th>Business component</th><th>Subscription duration</th><th style={{ textAlign: "right" }}>Applicable subscription fee</th>
        <th style={{ textAlign: "right" }}>Discounts / adjustments</th><th style={{ textAlign: "right" }}>{taxLabel}{inclusive ? " (included)" : ""}</th><th style={{ textAlign: "right" }}>Total subscription fee</th>
        {decisions && <th>Decision</th>}</tr></thead>
      <tbody>{(q.lines ?? []).map((l: any) => <tr key={l.lineId} style={{ borderTop: "1px solid rgba(127,127,127,.25)" }}>
        <td>{l.componentId ? "" : l.territoryName}</td><td>{l.componentLabel}<div style={{ fontSize: 12, opacity: .7 }}>{l.note}</div></td><td>{dur(l.durationMonths)}</td>
        <td style={{ textAlign: "right" }}>{money(l.listAmount, cur)}</td><td style={{ textAlign: "right" }}>{signed(l.adjustment, cur)}</td>
        <td style={{ textAlign: "right" }}>{money(l.tax, cur)}</td><td style={{ textAlign: "right" }}><b>{money(l.total, cur)}</b></td>
        {decisions && <td>{DECISION[decisions[l.lineId]] ?? "—"}{lineMoney?.[l.lineId] && lineMoney[l.lineId] !== "held" ? ` · ${lineMoney[l.lineId]}` : ""}</td>}</tr>)}</tbody>
      <tfoot>
        <tr style={{ borderTop: "2px solid rgba(127,127,127,.4)" }}><td colSpan={3}>Subtotal</td><td style={{ textAlign: "right" }}>{money(q.listTotal, cur)}</td>
          <td style={{ textAlign: "right" }}>{signed(q.adjustmentTotal, cur)}</td><td style={{ textAlign: "right" }}>{money(q.taxTotal, cur)}</td><td style={{ textAlign: "right" }}><b>{money(q.total, cur)}</b></td>{decisions && <td />}</tr>
      </tfoot>
    </table></div>
    {q.adjustments?.length > 0 && <div style={{ fontSize: 13, marginTop: 6 }}>Applied: {q.adjustments.map((a: any) => `${a.label} (${signed(a.amount, cur)})`).join(" · ")}</div>}
    <div style={{ marginTop: 8, fontSize: 14 }}>
      <div><b>Subscription fee ({dur(q.durationMonths)}, paid upfront):</b> {money(q.total, cur)}{q.categoryLabel ? ` · category: ${q.categoryLabel}` : ""} — refundable if not approved</div>
      {q.applicationFee && <div><b>Application processing fee:</b> {money(q.applicationFee.total, cur)}{q.applicationFee.tax ? ` (incl. ${taxLabel} ${money(q.applicationFee.tax, cur)})` : ""} — <b>non-refundable</b>, separate from the subscription fee</div>}
      <div><b>Payable with the application:</b> {money(q.payableNow, cur)}{q.collectAtApplication ? " (processing fee + subscription fee)" : q.applicationFee ? " (processing fee only; the subscription fee is invoiced on approval)" : " (nothing now; the subscription fee is invoiced on approval)"}</div>
    </div>
    <div style={{ fontSize: 12, opacity: .75, marginTop: 6 }}>Quote {q.ref ?? "(preview)"}{q.status ? ` · ${STATUS[q.status] ?? q.status}` : ""} · fee rule {q.ruleVersion?.ruleId ?? q.ruleId}
      {q.createdAtMs ? ` · issued ${day(q.createdAtMs)}` : ""}{q.expiresMs ? ` · valid until ${day(q.expiresMs)}` : ""}</div>
    {q.refundTerms && <div style={{ fontSize: 12, opacity: .75 }}>{q.refundTerms}</div>}
  </div>;
}
