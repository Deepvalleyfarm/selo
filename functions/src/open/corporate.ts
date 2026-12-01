/**
 * Corporate Logistics API (Logistics Phase 5): an organisation's own systems (ERP, e-commerce, warehouse) book and
 * track shipments on its SeloNaChipa account through the Open Network gateway — same OAuth credentials, scopes,
 * rate limits, Idempotency-Key, audit and signed webhooks as partner platforms.
 *
 * Every shipment goes through the same booking core as the Business portal (createOrgShipment → createParcelFor):
 * same pricing, pickup PIN, rider dispatch, delivery code, postpaid credit checks and invoices. Nothing is duplicated.
 * Sandbox shipments are simulated (never charged, never offered to riders) and kept apart from the organisation's
 * real shipments, reports and invoices.
 */
import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { TRACKING_BASE_URL, db, loadConfig } from "../config";
import { normaliseMsisdn } from "../domain";
import { WEIGHT_BANDS, weightOk } from "../parcel-rules";
import type { LgMember } from "../logistics/model";
import { ApiError, ok, route, type Ctx } from "./gateway";
import { riderForPartner } from "./model";

const ACTIVE = ["RIDER_ASSIGNED", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"];
const iso = (t: unknown) => (t as Timestamp | undefined)?.toDate?.().toISOString() ?? null;
const trackBase = () => { try { return TRACKING_BASE_URL.value(); } catch { return "https://mabala-f2d65.web.app/t/"; } };
const API_MEMBER = { role: "account_owner", status: "active" } as unknown as LgMember; // the integration acts for the whole organisation
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const wrap = async <T>(f: () => Promise<T>): Promise<T> => {
  try { return await f(); } catch (e) {
    if (e instanceof HttpsError) throw new ApiError(e.code === "not-found" ? 404 : e.code === "resource-exhausted" ? 429 : e.code === "permission-denied" ? 403 : 422,
      e.code.replace(/-/g, "_"), e.message);
    throw e;
  }
};

/** The organisation behind this integration (must be an approved corporate or courier account). */
async function orgOf(c: Ctx) {
  const orgId = c.partner.orgId;
  if (!orgId) throw new ApiError(403, "not_an_organisation", "These endpoints are for organisation accounts. Enable the API from your Business portal.");
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!org || !["corporate", "courier"].includes(org.kind)) throw new ApiError(403, "not_an_organisation", "Organisation not found.");
  if (org.status !== "active") throw new ApiError(403, "account_inactive", org.status === "suspended" ? "This account is suspended. Contact SeloNaChipa." : "This account is waiting for approval.");
  return { orgId, org };
}

/** Public shape of a shipment for API clients. */
export function shipmentView(id: string, p: Record<string, any>) {
  const active = ACTIVE.includes(p.status);
  const it = p.intertown ?? null;
  return {
    shipmentId: id, externalRef: p.api?.externalRef ?? null, reference: p.reference ?? null, status: p.status, leg: p.leg ?? null,
    payment: { mode: p.payment?.mode ?? "mobile_money", status: p.paymentStatus ?? null, paidAt: iso(p.paidAt) },
    priceNgwee: (p.fees?.totalNgwee ?? 0) + (p.fees?.courierMarginNgwee ?? 0), currency: "ZMW",
    siteId: p.siteId ?? null, departmentId: p.departmentId ?? null,
    pickup: { label: p.pickup?.label ?? null, address: p.pickup?.address ?? null, area: p.pickup?.neighbourhood ?? null, lat: p.pickup?.lat, lng: p.pickup?.lng },
    dropoff: (() => { const d = p.finalDropoff ?? p.dropoff; return { label: d?.label ?? null, address: d?.address ?? null, area: d?.neighbourhood ?? null, lat: d?.lat, lng: d?.lng }; })(),
    receiver: { name: p.receiver?.name ?? null, phoneLast4: String(p.receiver?.msisdn ?? "").slice(-4) || null },
    weightBand: p.weightBand, description: p.description, distanceKm: p.distanceKm ?? null, etaMin: p.etaMin ?? null, city: p.cityName ?? null,
    rider: riderForPartner(p, active),
    intertown: it ? { routeId: it.routeId, originHub: it.originHubName ?? it.originHubId, destinationHub: it.destHubName ?? it.destHubId, mode: it.mode, manifestId: p.manifestId ?? null } : null,
    proofOfDelivery: ["DELIVERED", "COMPLETED"].includes(p.status)
      ? { method: p.verification?.method ?? (it?.mode === "hub_collect" ? "hub_collection_code" : "receiver_code"), at: iso(p.verification?.verifiedAt ?? p.timeline?.DELIVERED ?? p.timeline?.COMPLETED ?? p.deliveredAt) } : null,
    failureReason: p.failureReason ?? null, cancelReason: p.cancelReason ?? null,
    trackingUrl: p.trackingToken ? `${trackBase()}${p.trackingToken}` : null,
    timeline: Object.fromEntries(Object.entries(p.timeline ?? {}).map(([k, v]) => [k, iso(v)])),
    createdAt: iso(p.createdAt), environment: p.env === "sandbox" ? "sandbox" : "production",
  };
}

/** Validate one API shipment body into the portal's booking input. */
function inputOf(b: any) {
  if (!b || typeof b !== "object") throw new ApiError(422, "validation_failed", "Send a shipment object.");
  const payment = b.payment === "mobile_money" ? "mobile_money" : "account";
  return {
    siteId: typeof b.siteId === "string" ? b.siteId : null, departmentId: typeof b.departmentId === "string" ? b.departmentId : null,
    pickup: b.pickup ?? null, dropoff: b.dropoff, receiver: { name: String(b.receiver?.name ?? ""), msisdn: String(b.receiver?.phone ?? b.receiver?.msisdn ?? "") },
    weightBand: String(b.weightBand ?? ""), description: String(b.description ?? ""), instructions: String(b.instructions ?? "").slice(0, 300),
    handlingNotes: String(b.handlingNotes ?? "").slice(0, 200), reference: b.reference ?? null, scheduledFor: b.scheduledFor ? Date.parse(String(b.scheduledFor)) || Number(b.scheduledFor) : null,
    declaredValueNgwee: Math.max(0, Math.round(Number(b.declaredValueNgwee) || 0)), payment, walletMsisdn: b.walletMsisdn,
    intertown: b.intertown && typeof b.intertown === "object" ? { routeId: String(b.intertown.routeId ?? ""), mode: b.intertown.mode === "hub_collect" ? "hub_collect" : "door" } : null,
  };
}
const externalRefOf = (b: any) => String(b?.externalRef ?? "").trim().slice(0, 100) || null;

/** Price one shipment exactly as the booking will charge it. */
async function priceOne(orgId: string, org: any, body: any) {
  const S = await import("../logistics/shipments");
  const { input, pickup } = await S.resolveInput(orgId, API_MEMBER, org, inputOf(body));
  if (input.intertown?.routeId) {
    const { intertownQuote } = await import("../logistics/intertown");
    const q = await intertownQuote(pickup, input.dropoff, input.weightBand, input.intertown.routeId, input.intertown.mode as "door" | "hub_collect", input.declaredValueNgwee ?? 0);
    return { totalNgwee: q.totalNgwee, deliveryFeeNgwee: q.firstMileNgwee + q.lastMileNgwee, linehaulNgwee: q.linehaulNgwee, serviceFeeNgwee: q.sendingNgwee, insuranceNgwee: q.insuranceNgwee,
      etaMin: q.etaMin, approximate: q.approximate, city: `${q.originCity} → ${q.destCity}`, distanceKm: null };
  }
  const q = await S.quoteFor(pickup, input as any);
  return { totalNgwee: q.totalNgwee, deliveryFeeNgwee: q.deliveryNgwee, linehaulNgwee: 0, serviceFeeNgwee: q.sendingNgwee, insuranceNgwee: q.insuranceNgwee,
    etaMin: q.etaMin, approximate: q.approximate, city: q.cityName, distanceKm: q.distanceKm };
}

/** Sandbox: a simulated shipment (real price, no charge, no rider) that the sandbox simulator moves along every minute. */
async function sandboxShipment(c: Ctx, orgId: string, org: any, body: any, id: string) {
  const ex = (await db.doc(`parcels/${id}`).get()).data();
  if (ex) return { id, p: ex, duplicate: true, pin: "0000" };
  const S = await import("../logistics/shipments");
  const inp = inputOf(body);
  if (!weightOk(inp.weightBand, 30)) throw new ApiError(422, "validation_failed", "weightBand isn't a valid band.");
  if (!normaliseMsisdn(inp.receiver.msisdn)) throw new ApiError(422, "validation_failed", "receiver.phone must be an Airtel, MTN or Zamtel number.");
  if (inp.description.trim().length < 2) throw new ApiError(422, "validation_failed", "description is required.");
  const { input, pickup } = await S.resolveInput(orgId, API_MEMBER, org, inp);
  const q = await priceOne(orgId, org, body);
  const p = { env: "sandbox", sandboxOrgId: orgId, apiPartnerId: c.pid, api: { partnerId: c.pid, externalRef: externalRefOf(body) }, status: "AWAITING_RIDER", paymentStatus: "SANDBOX",
    payment: { mode: input.payment }, senderUid: `api:${c.pid}`, senderName: org.tradingName ?? org.name, pickup, dropoff: input.dropoff, receiver: { name: input.receiver.name, msisdn: normaliseMsisdn(input.receiver.msisdn) },
    weightBand: input.weightBand, description: input.description, reference: input.reference ?? null, siteId: input.siteId ?? null, departmentId: input.departmentId ?? null,
    fees: { totalNgwee: q.totalNgwee, deliveryNgwee: q.deliveryFeeNgwee, sendingNgwee: q.serviceFeeNgwee, insuranceNgwee: q.insuranceNgwee }, etaMin: q.etaMin, distanceKm: q.distanceKm, cityName: q.city,
    riderUid: null, timeline: { AWAITING_RIDER: FieldValue.serverTimestamp() }, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
  await db.doc(`parcels/${id}`).create(p).catch(() => undefined);
  return { id, p: (await db.doc(`parcels/${id}`).get()).data()!, duplicate: false, pin: "0000" };
}

/** Book one shipment (production or sandbox). Same idempotency source → same tracking number, never a second booking. */
async function bookOne(c: Ctx, orgId: string, org: any, body: any, src: string, batch?: { batchId: string; batchPay: boolean }) {
  const { pclFrom } = await import("../logistics/shipments");
  const ext = externalRefOf(body);
  const id = pclFrom(`api|${orgId}|${c.env}|${ext ? `ext:${ext}` : src}`);
  if (c.env === "sandbox") return sandboxShipment(c, orgId, org, body, id);
  const existing = (await db.doc(`parcels/${id}`).get()).data();
  if (existing) return { id, p: existing, duplicate: true, pin: null as string | null };
  const S = await import("../logistics/shipments");
  const { input, pickup, site } = await S.resolveInput(orgId, API_MEMBER, org, inputOf(body));
  if (input.payment === "mobile_money" && !batch && !normaliseMsisdn((input as any).walletMsisdn)) throw new ApiError(422, "validation_failed", "walletMsisdn is required to pay by mobile money.");
  const r = await S.createOrgShipment(orgId, org, `api:${c.pid}`, input, pickup, site, id, batch ? { batchId: batch.batchId, batchPay: batch.batchPay } : {});
  await db.doc(`parcels/${id}`).update({ api: { partnerId: c.pid, externalRef: ext, clientId: c.cid }, apiPartnerId: c.pid }).catch(() => undefined);
  const { lgAudit } = await import("../logistics/orgs");
  if (!r.duplicate) await lgAudit(orgId, `api:${c.pid}`, "shipment.booked", null, { parcelId: id, payment: input.payment, totalNgwee: r.payableNgwee, via: "api" });
  const { pickupPin } = await import("../parcels");
  return { id, p: (await db.doc(`parcels/${id}`).get()).data()!, duplicate: r.duplicate, pin: (await pickupPin(id)) ?? null };
}

/* ---------------------------------------------------------------- quotes */
route("POST", "/shipments/quotes", "shipments:quote", async (c) => wrap(async () => {
  const { orgId, org } = await orgOf(c);
  const list = Array.isArray(c.body?.shipments) ? c.body.shipments.slice(0, 50) : [c.body];
  const quotes = [];
  for (const [i, b] of list.entries()) {
    try { quotes.push({ index: i, ok: true, ...(await priceOne(orgId, org, b)), currency: "ZMW", validForMin: 30 }); }
    catch (e) { quotes.push({ index: i, ok: false, error: (e as Error).message }); }
  }
  return Array.isArray(c.body?.shipments) ? { quotes } : quotes[0].ok ? quotes[0] : (() => { throw new ApiError(422, "validation_failed", String((quotes[0] as any).error)); })();
}), { idempotent: false });

/* ---------------------------------------------------------------- booking */
route("POST", "/shipments", "shipments:write", async (c) => wrap(async () => {
  const { orgId, org } = await orgOf(c);
  const r = await bookOne(c, orgId, org, c.body, `idem:${c.idemKey}`);
  // The pickup PIN is returned once: whoever hands the parcel to the rider at the site gives it to the rider.
  const awaitingPay = r.p.payment?.mode === "mobile_money" && r.p.paymentStatus !== "PAID";
  return ok({ shipment: shipmentView(r.id, r.p), pickupPin: r.duplicate ? null : r.pin, duplicate: r.duplicate,
    ...(awaitingPay ? { paymentPrompt: { status: r.p.paymentStatus, note: "Approve the mobile money prompt on the paying phone. The shipment is dispatched once paid." } } : {}) },
  r.duplicate ? 200 : 201);
}));

/** Bulk: up to 100 shipments. On account, each is booked against the credit limit; by mobile money, one payment covers all. */
route("POST", "/shipments/bulk", "shipments:write", async (c) => wrap(async () => {
  const { orgId, org } = await orgOf(c);
  const list = Array.isArray(c.body?.shipments) ? c.body.shipments : [];
  if (!list.length || list.length > 100) throw new ApiError(422, "validation_failed", "Send 1 to 100 shipments.");
  const payment = c.body?.payment === "mobile_money" ? "mobile_money" : "account";
  const wallet = payment === "mobile_money" ? normaliseMsisdn(c.body?.walletMsisdn) : null;
  if (payment === "mobile_money" && !wallet) throw new ApiError(422, "validation_failed", "walletMsisdn is required to pay by mobile money.");
  const refs = list.map(externalRefOf).filter(Boolean);
  if (new Set(refs).size !== refs.length) throw new ApiError(422, "validation_failed", "externalRef must be unique within a batch.");
  const batchId = `bat_api_${sha(`${c.pid}|${c.env}|${c.idemKey}`).slice(0, 16)}`;
  const live = c.env !== "sandbox";
  const results: any[] = [];
  let payableNgwee = 0;
  for (const [i, b] of list.entries()) {
    try {
      const r = await bookOne(c, orgId, org, { ...b, payment }, `${batchId}|${i}`, live && payment === "mobile_money" ? { batchId, batchPay: true } : undefined);
      results.push({ index: i, ok: true, shipmentId: r.id, externalRef: externalRefOf(b), status: r.p.status, priceNgwee: shipmentView(r.id, r.p).priceNgwee, pickupPin: r.duplicate ? null : r.pin, duplicate: r.duplicate });
      if (!r.duplicate) payableNgwee += shipmentView(r.id, r.p).priceNgwee;
    } catch (e) {
      results.push({ index: i, ok: false, externalRef: externalRefOf(b), error: e instanceof ApiError ? e.message : (e as Error).message });
      if (/Not enough credit|suspended|overdue/.test((e as Error).message)) break; // the rest would fail the same way
    }
  }
  const ids = results.filter((r) => r.ok && !r.duplicate).map((r) => r.shipmentId);
  let reference: string | null = null;
  if (live && payment === "mobile_money" && ids.length) {
    reference = `SELO-BULK-${batchId}`;
    await db.doc(`shipmentBatches/${batchId}`).set({ orgId, createdBy: `api:${c.pid}`, via: "api", parcelIds: ids, payment, wallet, payableNgwee, reference, status: "awaiting_payment",
      rows: [], createdAt: FieldValue.serverTimestamp(), confirmedAt: FieldValue.serverTimestamp() }, { merge: true });
    const { lipila } = await import("../lipila");
    const pay = await lipila.collect(reference, payableNgwee, wallet!, `SeloNaChipa ${ids.length} shipments`).catch(() => ({ ok: false }));
    if (!pay.ok) await db.doc(`shipmentBatches/${batchId}`).update({ paymentStatus: "FAILED", paymentFailure: "The payment couldn't start." });
  } else if (live && ids.length) {
    await db.doc(`shipmentBatches/${batchId}`).set({ orgId, createdBy: `api:${c.pid}`, via: "api", parcelIds: ids, payment, payableNgwee, status: "booked", rows: [],
      createdAt: FieldValue.serverTimestamp(), confirmedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  return ok({ batchId, booked: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, payableNgwee, reference, results }, 201);
}));

/* ---------------------------------------------------------------- tracking */
route("GET", "/shipments", "shipments:read", async (c) => {
  const { orgId } = await orgOf(c);
  const field = c.env === "sandbox" ? "sandboxOrgId" : "orgId";
  let q = db.collection("parcels").where(field, "==", orgId).orderBy("createdAt", "desc");
  if (c.query.from) q = q.where("createdAt", ">=", Timestamp.fromMillis(Date.parse(c.query.from) || 0));
  if (c.query.to) q = q.where("createdAt", "<=", Timestamp.fromMillis(Date.parse(c.query.to) || Date.now()));
  const snap = await q.limit(Math.min(500, Number(c.query.limit) || 50)).get();
  const rows = snap.docs.map((d) => shipmentView(d.id, d.data()))
    .filter((s) => (!c.query.status || s.status === c.query.status) && (!c.query.externalRef || s.externalRef === c.query.externalRef) && (!c.query.siteId || s.siteId === c.query.siteId));
  return { shipments: rows };
});

async function ownShipment(c: Ctx, id: string) {
  const { orgId } = await orgOf(c);
  const p = (await db.doc(`parcels/${id}`).get()).data();
  const mine = p && (c.env === "sandbox" ? p.sandboxOrgId === orgId : p.orgId === orgId && p.env !== "sandbox");
  if (!mine) throw new ApiError(404, "not_found", "Shipment not found.");
  return { orgId, p: p! };
}
route("GET", "/shipments/:id", "shipments:read", async (c) => {
  const { p } = await ownShipment(c, c.params.id);
  const t = await db.collection(`parcels/${c.params.id}/timeline`).orderBy("at", "asc").limit(200).get();
  const live = ACTIVE.includes(p.status) && p.riderUid && p.env !== "sandbox" ? (await db.doc(`riderLocations/${p.riderUid}`).get()).data() : null;
  return { shipment: { ...shipmentView(c.params.id, p), riderLocation: live ? { lat: live.lat, lng: live.lng, at: iso(live.at) } : null },
    history: t.docs.map((d) => ({ event: d.get("event"), at: iso(d.get("at")), note: d.get("note") ?? null, hub: d.get("hubName") ?? null })) };
});
route("POST", "/shipments/:id/cancel", "shipments:write", async (c) => wrap(async () => {
  const { orgId, p } = await ownShipment(c, c.params.id);
  const reason = String(c.body?.reason ?? "Cancelled through the API").slice(0, 200);
  if (!["PENDING_PAYMENT", "AWAITING_RIDER"].includes(p.status)) throw new ApiError(409, "conflict", `A ${p.status} shipment can't be cancelled through the API. Contact support.`);
  let refundedNgwee = 0;
  if (p.env === "sandbox" || p.status === "PENDING_PAYMENT")
    await db.doc(`parcels/${c.params.id}`).update({ status: "CANCELLED", cancelReason: reason, "timeline.CANCELLED": FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  else {
    const { refundParcel } = await import("../parcels");
    refundedNgwee = await refundParcel(c.params.id, reason, `api:${c.pid}`);
  }
  if (p.env !== "sandbox") { const { lgAudit } = await import("../logistics/orgs"); await lgAudit(orgId, `api:${c.pid}`, "shipment.cancelled", { status: p.status }, { parcelId: c.params.id, refundedNgwee, via: "api" }); }
  return { shipment: shipmentView(c.params.id, (await db.doc(`parcels/${c.params.id}`).get()).data()!), refundedNgwee };
}));

/* ---------------------------------------------------------------- organisation + billing */
route("GET", "/org", "org:read", async (c) => {
  const { orgId, org } = await orgOf(c);
  const [sites, depts] = await Promise.all([db.collection(`orgs/${orgId}/branches`).get(), db.collection(`orgs/${orgId}/departments`).get()]);
  const cfg = await loadConfig();
  return { orgId, name: org.tradingName ?? org.name, kind: org.kind, requireReference: !!org.settings?.requireReference,
    sites: sites.docs.filter((d) => d.get("status") !== "closed").map((d) => ({ siteId: d.id, name: d.get("name"), address: d.get("address") ?? null, lat: d.get("lat"), lng: d.get("lng") })),
    departments: depts.docs.map((d) => ({ departmentId: d.id, name: d.get("name"), costCentre: d.get("costCentre") ?? null })),
    weightBands: WEIGHT_BANDS.filter((b) => weightOk(b, cfg.parcelMaxWeightKg)) };
});
route("GET", "/invoices", "invoices:read", async (c) => {
  const { orgId } = await orgOf(c);
  const [acc, inv] = await Promise.all([db.doc(`postpaidAccounts/${orgId}`).get(), db.collection("postpaidInvoices").where("accountId", "==", orgId).orderBy("issuedAt", "desc").limit(24).get()]);
  const a = acc.data();
  return { account: a ? { status: a.status, creditLimitNgwee: a.creditLimitNgwee ?? 0, outstandingNgwee: a.outstandingNgwee ?? 0, availableNgwee: (await import("../logistics/model")).availableCredit({ status: a.status, creditLimitNgwee: a.creditLimitNgwee ?? 0, outstandingNgwee: a.outstandingNgwee ?? 0, overdue: a.overdue }),
    overdue: !!a.overdue, cycle: a.cycle ?? "monthly", paymentTermsDays: a.termsDays ?? null } : null,
    invoices: inv.docs.map((d) => ({ invoiceId: d.id, number: d.get("number") ?? d.id, period: d.get("period") ? { from: d.get("period.from"), to: d.get("period.to") } : null, totalNgwee: d.get("totalNgwee"), paidNgwee: d.get("paidNgwee") ?? 0,
      status: d.get("status"), issuedAt: iso(d.get("issuedAt")), dueAt: iso(d.get("dueAt")) })), currency: "ZMW" };
});

export const _forTests = { inputOf, externalRefOf };
