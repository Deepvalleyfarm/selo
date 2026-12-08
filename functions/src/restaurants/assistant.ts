/**
 * Restaurant Phase 7 — AI Restaurant Assistant (merchant headquarters).
 * Answers questions from the restaurant's real data. The model only ever receives the facts built for the signed-in
 * person (their branches; money only with finance.view), and must answer from them. Insights are computed by rules,
 * so they work without the model. Up to 40 questions per person per day.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { GEMINI_API_KEY, db, loadConfig, SMS_SECRETS } from "../config";
import { kwachaToNgwee } from "../domain";
import { buildFacts, insights, type OrderFact } from "./assistant-rules";
import { restaurantDeduction } from "./finance-rules";
import { lusaka } from "./kitchen";
import { can, isOrgRole, type Membership } from "./model";
import { requireMember } from "./orgs";

const DAY = 86_400_000;
const PERIODS: Record<string, number> = { today: 1, "7d": 7, "30d": 30 };

async function orderFacts(orgId: string, m: Membership, from: number, to: number, branchId: string | null, money: boolean): Promise<OrderFact[]> {
  const snap = await db.collection("orders").where("orgId", "==", orgId).where("createdAt", ">=", Timestamp.fromMillis(from)).where("createdAt", "<=", Timestamp.fromMillis(to))
    .orderBy("createdAt", "desc").limit(3000).get();
  const docs = snap.docs.filter((d) => (isOrgRole(m.role) || (m.branchIds ?? []).includes(d.get("branchId"))) && (!branchId || d.get("branchId") === branchId)
    && d.get("kitchen.status") !== "awaiting_payment");
  const payouts = new Map<string, number>();
  if (money) for (let i = 0; i < docs.length; i += 30) {
    const p = await db.collection("payouts").where("orderId", "in", docs.slice(i, i + 30).map((d) => d.id)).get();
    for (const x of p.docs) if (x.get("leg") === "seller" && x.get("status") === "DISBURSED") payouts.set(x.get("orderId"), (payouts.get(x.get("orderId")) ?? 0) + (x.get("amountNgwee") ?? 0));
  }
  const ms = (t: any) => (t?.toMillis ? t.toMillis() : null);
  return docs.map((d) => {
    const o = d.data(), k = o.kitchen ?? {};
    const cancelled = ["rejected", "cancelled"].includes(k.status) || ["REFUNDED", "CANCELLED"].includes(o.state);
    const completed = !cancelled && ["DELIVERED", "COMPLETED", "PAYOUT_PENDING_RETRY"].includes(o.state);
    const created = ms(o.createdAt) ?? Date.now();
    const ded = o.finance ? restaurantDeduction(o.goodsNgwee ?? 0, o.finance) : { commissionNgwee: Math.min(kwachaToNgwee(o.feeSnapshot?.flatPlatformFeeKwacha ?? 0), o.goodsNgwee ?? 0), totalNgwee: Math.min(kwachaToNgwee(o.feeSnapshot?.flatPlatformFeeKwacha ?? 0), o.goodsNgwee ?? 0) };
    return {
      id: d.id, branchId: o.branchId ?? null, branchName: o.branchName ?? null, createdMs: created, status: cancelled ? "cancelled" : completed ? "completed" : "open",
      cancelReason: k.rejectReason ?? k.cancelReason ?? null, items: (o.items ?? []).map((i: any) => ({ title: i.title, qty: i.qty })), foodNgwee: o.goodsNgwee ?? 0,
      prepMin: ms(k.readyAt) && ms(k.acceptedAt) ? Math.round((ms(k.readyAt)! - ms(k.acceptedAt)!) / 60_000) : null,
      acceptSec: ms(k.acceptedAt) && ms(k.paidAt) ? Math.round((ms(k.acceptedAt)! - ms(k.paidAt)!) / 1000) : null,
      hour: Number(lusaka(created).hhmm.slice(0, 2)),
      ...(money ? { money: { commissionNgwee: completed ? ded.commissionNgwee : 0, payableNgwee: completed ? (o.goodsNgwee ?? 0) - ded.totalNgwee : 0,
        settledNgwee: payouts.get(d.id) ?? 0, refundNgwee: o.state === "REFUNDED" ? o.totalNgwee ?? 0 : 0 } } : {}),
    } as OrderFact;
  });
}

async function shortages(orgId: string, from: number) {
  const a = await db.collection("orgAudit").where("orgId", "==", orgId).where("at", ">=", Timestamp.fromMillis(from)).orderBy("at", "desc").limit(2000).get();
  const n = new Map<string, number>();
  for (const d of a.docs) {
    if (d.get("action") !== "menu.updated") continue;
    const r = d.get("after.restaurant") ?? {}, title = d.get("after.title") ?? d.get("after.listingId");
    const soldOut = r.availability === "sold_out" || Object.values(r.branchAvailability ?? {}).includes("sold_out");
    if (soldOut) n.set(title, (n.get(title) ?? 0) + 1);
  }
  return [...n.entries()].sort((x, y) => y[1] - x[1]).map(([title, times]) => ({ title, times }));
}

export const merchant_assistant = onCall({ secrets: [...SMS_SECRETS, GEMINI_API_KEY], timeoutSeconds: 90, memory: "512MiB" }, async (req) => {
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId, "reports.view");
  if (((await loadConfig()) as any).restaurantAssistant === false) throw new HttpsError("failed-precondition", "The assistant is switched off right now.");
  const branchId = typeof req.data?.branchId === "string" && req.data.branchId ? req.data.branchId : null;
  if (branchId && !can(m, "reports.view", branchId)) throw new HttpsError("permission-denied", "You can only ask about your branches.");
  const days = PERIODS[String(req.data?.period ?? "7d")] ?? 7;
  const to = Date.now(), from = days === 1 ? Date.parse(`${lusaka(to).date}T00:00:00+02:00`) : to - days * DAY;
  const money = can(m, "finance.view");
  const [rows, previous, short, exc] = await Promise.all([
    orderFacts(orgId, m, from, to, branchId, money), orderFacts(orgId, m, from - (to - from), from, branchId, false), shortages(orgId, from - 30 * DAY),
    money ? db.collection("reconExceptions").where("orgId", "==", orgId).where("status", "==", "open").count().get().then((c) => c.data().count) : Promise.resolve(0),
  ]);
  const scope = branchId ? `branch ${rows[0]?.branchName ?? branchId}` : isOrgRole(m.role) ? "all branches" : `your branches (${(m.branchIds ?? []).length})`;
  const orgDoc = (await db.doc(`orgs/${orgId}`).get()).data() ?? {};
  const currency = String(orgDoc.currency ?? "ZMW"), cc = String(orgDoc.countryCode ?? "ZM");
  const countryName = cc === "ZM" ? "Zambia" : (await import("../phone")).LAUNCH_COUNTRIES.find((c) => c.code === cc)?.name ?? cc;
  const facts = buildFacts(rows, { from, to, scope, money, currency, shortages: short, openExceptions: exc, previous });
  const ins = insights(facts);
  const question = String(req.data?.question ?? "").trim().slice(0, 400);
  if (!question) return { facts, insights: ins, answer: null };

  const quota = db.doc(`assistantUsage/${uid}_${lusaka(Date.now()).date}`);
  const used = await db.runTransaction(async (tx) => { const n = Number((await tx.get(quota)).get("n") ?? 0); if (n < 40) tx.set(quota, { n: n + 1, orgId, at: FieldValue.serverTimestamp() }, { merge: true }); return n; });
  if (used >= 40) throw new HttpsError("resource-exhausted", "That's 40 questions today. The insights above stay up to date.");
  const prompt = `You are the SeloNaChipa Restaurant Assistant for a restaurant in ${countryName}. Answer the manager's question using ONLY the facts JSON below.
Rules: money values ending in Ngwee are minor units of ${currency} (${currency === "ZMW" ? "divide by 100, show as K with 2 decimals" : `show as ${currency} amounts`}). Never invent figures. If the facts don't contain the answer,
say what is not available. ${money ? "" : "This person cannot see financial figures: if asked about money, say they need finance access."}
Keep actual figures separate from recommendations and forecasts. Scope of the data: ${facts.scope}, ${facts.period.from} to ${facts.period.to}.
Return JSON only: {"answer": string (2-5 sentences, plain English), "figures": [{"label": string, "value": string}] (actual figures used, max 6), "recommendations": string[] (max 3, clearly advice), "forecast": string|null (only if asked, labelled as an estimate)}.
FACTS: ${JSON.stringify(facts)}
QUESTION: ${question}`;
  try {
    const res = await (await import("../gemini")).generate({ contents: [{ role: "user", parts: [{ text: prompt }] }], config: { responseMimeType: "application/json", temperature: 0.2 } });
    const out = JSON.parse(res.text ?? "{}");
    await db.collection("assistantLog").add({ orgId, uid, question, at: FieldValue.serverTimestamp(), expireAt: Timestamp.fromMillis(Date.now() + 90 * DAY) });
    return { facts, insights: ins, answer: { text: String(out.answer ?? ""), figures: (out.figures ?? []).slice(0, 6), recommendations: (out.recommendations ?? []).slice(0, 3), forecast: out.forecast ?? null } };
  } catch {
    return { facts, insights: ins, answer: { text: "The assistant couldn't answer right now. The figures and insights shown are up to date.", figures: [], recommendations: [], forecast: null } };
  }
});
