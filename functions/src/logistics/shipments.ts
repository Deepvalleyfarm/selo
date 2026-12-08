/**
 * Corporate & courier shipments (Logistics Phases 3–4) on the existing parcel engine (createParcelFor in parcels.ts):
 * quote, book (with approval limits), approvals, list/detail with scope, cancel, bulk CSV booking (validated preview →
 * idempotent confirm → one mobile money payment or on account), and reports.
 */
import { createHash, randomBytes } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { LIPILA_API_KEY, MAPS_API_KEY, TRACKING_BASE_URL, db, loadConfig, SMS_SECRETS } from "../config";
import { lipila } from "../lipila";
import { CITIES, neighbourhoodFallback, weightOk } from "../parcel-rules";
import { notify, str } from "../util";
import { canApprove, canSeeShipment, duplicateLines, isScoped, lgCan, needsApproval, parseBulkCsv, type LgMember } from "./model";
import { formatMoney } from "../country/commerce";
import { msisdnIn } from "../country/local";
import { lgAudit, orgCurrency, requireLogistics } from "./orgs";

const SECRETS = [...SMS_SECRETS, LIPILA_API_KEY, MAPS_API_KEY];
const DAY = 86_400_000;
const ms = (t: any): number | null => (t?.toMillis ? t.toMillis() : null);
const trackBase = () => { try { return TRACKING_BASE_URL.value(); } catch { return "https://mabala-f2d65.web.app/t/"; } };
/** Deterministic tracking number (PCL- + 7 characters) from an idempotency source. */
export const pclFrom = (src: string) => `PCL-${BigInt(`0x${createHash("sha256").update(src).digest("hex").slice(0, 15)}`).toString(36).toUpperCase().padStart(7, "0").slice(-7)}`;

export interface BookInput { siteId?: string | null; departmentId?: string | null; pickup?: any; dropoff: any; receiver: { name: string; msisdn: string }; weightBand: string; description: string;
  instructions?: string; handlingNotes?: string; reference?: string | null; scheduledFor?: number | null; declaredValueNgwee?: number; payment: "account" | "mobile_money"; walletMsisdn?: string;
  /** Inter-town (Logistics Phase 6). */ intertown?: { routeId: string; mode: "door" | "hub_collect" } | null }

export async function resolveInput(orgId: string, m: LgMember, org: any, d: any): Promise<{ input: BookInput; pickup: any; site: any | null }> {
  const siteId = typeof d?.siteId === "string" && d.siteId ? d.siteId : null;
  const departmentId = typeof d?.departmentId === "string" && d.departmentId ? d.departmentId : null;
  if (isScoped(m.role) && !((siteId && (m.siteIds ?? []).includes(siteId)) || (departmentId && (m.departmentIds ?? []).includes(departmentId))))
    throw new HttpsError("permission-denied", "Book from one of your sites or departments.");
  const site = siteId ? (await db.doc(`orgs/${orgId}/branches/${siteId}`).get()).data() ?? null : null;
  if (siteId && (!site || site.status === "closed")) throw new HttpsError("invalid-argument", "That site isn't available.");
  if (departmentId && !(await db.doc(`orgs/${orgId}/departments/${departmentId}`).get()).exists) throw new HttpsError("invalid-argument", "Unknown department.");
  const pickup = d?.pickup?.lat != null ? d.pickup : site ? { lat: site.lat, lng: site.lng, label: site.name, address: site.address } : null;
  if (!pickup) throw new HttpsError("invalid-argument", "Choose a collection site or pin the collection point.");
  const reference = String(d?.reference ?? "").trim().slice(0, 60) || null;
  if (org.settings?.requireReference && !reference) throw new HttpsError("invalid-argument", "Add your reference (cost centre, PO or invoice number).");
  const payment = d?.payment === "account" ? "account" : "mobile_money";
  return { input: { ...d, siteId, departmentId, reference, payment }, pickup, site };
}

/** Quote in the organisation's country (Zambia unless set). Inter-town routes are Zambian. */
export async function quoteFor(pickup: any, d: BookInput, countryCode = "ZM") {
  const { parcelQuote, parcelStopIn } = await import("../parcels");
  const { parcelContext } = await import("../country/local");
  const ctx = await parcelContext(countryCode || "ZM");
  const cfg = await loadConfig();
  if (!weightOk(d.weightBand, cfg.parcelMaxWeightKg)) throw new HttpsError("invalid-argument", `Choose a weight up to ${Math.max(5, cfg.parcelMaxWeightKg)} kg.`);
  if (d.intertown?.routeId) {
    if (!ctx.home) throw new HttpsError("failed-precondition", "Inter-town delivery is available in Zambia only for now.");
    const q = await (await import("./intertown")).intertownQuote(pickup, d.dropoff, d.weightBand, d.intertown.routeId, d.intertown.mode === "hub_collect" ? "hub_collect" : "door", Math.max(0, Math.round(Number(d.declaredValueNgwee) || 0)), cfg);
    return { ...q.first, totalNgwee: q.totalNgwee, deliveryNgwee: q.firstMileNgwee + q.linehaulNgwee + q.lastMileNgwee, etaMin: q.etaMin, approximate: q.approximate, cityName: `${q.originCity} → ${q.destCity}` };
  }
  return parcelQuote(await parcelStopIn(pickup, "pickup", ctx), await parcelStopIn(d.dropoff, "delivery address", ctx), Math.max(0, Math.round(Number(d.declaredValueNgwee) || 0)), cfg, d.weightBand, ctx);
}

export async function createOrgShipment(orgId: string, org: any, bookedBy: string, d: BookInput, pickup: any, site: any, id: string, extra: { batchId?: string; requestId?: string; batchPay?: boolean } = {}) {
  const { createParcelFor } = await import("../parcels");
  const booker = (await db.doc(`users/${bookedBy}`).get()).data() ?? {};
  return createParcelFor({
    id, countryCode: org.countryCode ?? "ZM", sender: { uid: bookedBy, name: `${org.tradingName ?? org.name}${booker.fullName ? ` · ${booker.fullName}` : ""}`, msisdn: site?.contactPhone ?? booker.msisdn ?? null, role: org.kind === "courier" ? "COURIER" : "CORPORATE" },
    pickup, dropoff: d.dropoff, weightBand: d.weightBand, description: d.description, instructions: d.instructions, handlingNotes: d.handlingNotes, receiver: d.receiver,
    scheduledFor: d.scheduledFor ?? null, declaredValueNgwee: d.declaredValueNgwee,
    payment: extra.batchPay ? { mode: "batch", batchId: extra.batchId! } : d.payment === "account" ? { mode: "account", accountId: orgId } : { mode: "mobile_money", wallet: d.walletMsisdn },
    intertown: d.intertown?.routeId ? { routeId: String(d.intertown.routeId), mode: d.intertown.mode === "hub_collect" ? "hub_collect" : "door" } : null,
    org: { orgId, kind: org.kind, siteId: d.siteId ?? null, departmentId: d.departmentId ?? null, bookedBy, reference: d.reference ?? null, batchId: extra.batchId ?? null, requestId: extra.requestId ?? null },
  });
}

export const logistics_quote = onCall({ secrets: SECRETS }, async (req) => {
  const { orgId, m, org } = await requireLogistics(req, req.data?.orgId, "shipments.book");
  const { input, pickup } = await resolveInput(orgId, m, org, req.data?.shipment);
  const q = await (await import("./phase7")).withContract(orgId, await quoteFor(pickup, input, org.countryCode));
  return { contractSavingNgwee: q.contractSavingNgwee, deliveryFeeNgwee: q.deliveryNgwee, serviceFeeNgwee: q.sendingNgwee, insuranceNgwee: q.insuranceNgwee, totalNgwee: q.totalNgwee, distanceKm: q.distanceKm,
    approximate: q.approximate, etaMin: q.etaMin, cityName: q.cityName, currency: (q as any).currency ?? "ZMW", needsApproval: needsApproval(m, q.totalNgwee), validMinutes: 30 };
});

/** Book a shipment for the organisation. Over the booker's limit → an approval request instead. Idempotent with `idempotencyKey`. */
export const logistics_book = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, "shipments.book");
  const { input, pickup, site } = await resolveInput(orgId, m, org, req.data?.shipment);
  const key = String(req.data?.idempotencyKey ?? "").slice(0, 80);
  const q = await (await import("./phase7")).withContract(orgId, await quoteFor(pickup, input, org.countryCode));
  if (needsApproval(m, q.totalNgwee)) {
    const requestId = key ? `req_${createHash("sha256").update(`${orgId}|${uid}|${key}`).digest("hex").slice(0, 16)}` : `req_${randomBytes(8).toString("hex")}`;
    const ref = db.doc(`bookingRequests/${requestId}`);
    if (!(await ref.get()).exists) {
      await ref.set({ orgId, bookedBy: uid, bookedByName: (m as any).name ?? "", siteId: input.siteId, departmentId: input.departmentId, input: { ...input, pickup }, totalNgwee: q.totalNgwee,
        status: "pending", createdAt: FieldValue.serverTimestamp() });
      await lgAudit(orgId, uid, "shipment.approval_requested", null, { requestId, totalNgwee: q.totalNgwee });
      const ms = await db.collection("orgMembers").where("orgId", "==", orgId).where("status", "==", "active").get();
      const approvers = ms.docs.map((d) => d.data() as LgMember).filter((x) => canApprove(x, { bookedBy: uid, siteId: input.siteId, departmentId: input.departmentId, totalNgwee: q.totalNgwee }));
      await Promise.all(approvers.map((a) => notify(a.uid, "Shipment needs approval", `${formatMoney(q.totalNgwee, orgCurrency(org))} to ${input.receiver?.name ?? "a receiver"}.`, "SHIPMENT_APPROVAL").catch(() => undefined)));
    }
    return { pendingApproval: true, requestId, totalNgwee: q.totalNgwee };
  }
  const id = key ? pclFrom(`${orgId}|${uid}|${key}`) : undefined;
  const r = await createOrgShipment(orgId, org, uid, input, pickup, site, id!);
  if (!r.duplicate) await lgAudit(orgId, uid, "shipment.booked", null, { parcelId: r.parcelId, payment: input.payment, totalNgwee: r.payableNgwee });
  return { ...r, pendingApproval: false };
});

export const logistics_approvals = onCall(async (req) => {
  const { orgId, m } = await requireLogistics(req, req.data?.orgId);
  const snap = await db.collection("bookingRequests").where("orgId", "==", orgId).where("status", "==", "pending").limit(200).get();
  return { requests: snap.docs.filter((d) => canApprove(m, d.data() as any) || d.get("bookedBy") === m.uid).map((d) => ({ id: d.id, bookedBy: d.get("bookedBy"), bookedByName: d.get("bookedByName"),
    totalNgwee: d.get("totalNgwee"), receiver: d.get("input.receiver.name"), to: d.get("input.dropoff.label") ?? d.get("input.dropoff.address"), reference: d.get("input.reference"),
    siteId: d.get("siteId"), departmentId: d.get("departmentId"), createdAt: ms(d.get("createdAt")), mine: d.get("bookedBy") === m.uid, canDecide: canApprove(m, d.data() as any) })) };
});

export const logistics_decide = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId);
  const id = str(req.data?.requestId, "request", 40);
  const ref = db.doc(`bookingRequests/${id}`), r = (await ref.get()).data();
  if (!r || r.orgId !== orgId || r.status !== "pending") throw new HttpsError("not-found", "Request not found.");
  if (!canApprove(m, r as any)) throw new HttpsError("permission-denied", "You can't approve this request.");
  const note = String(req.data?.note ?? "").slice(0, 200);
  if (req.data?.approve !== true) {
    await ref.update({ status: "rejected", decidedBy: uid, decidedAt: FieldValue.serverTimestamp(), note });
    await lgAudit(orgId, uid, "shipment.approval_rejected", null, { requestId: id, note });
    await notify(r.bookedBy, "Shipment not approved", note || "Your shipment request was declined.", "SHIPMENT_APPROVAL").catch(() => undefined);
    return { status: "rejected" };
  }
  const site = r.siteId ? (await db.doc(`orgs/${orgId}/branches/${r.siteId}`).get()).data() : null;
  const out = await createOrgShipment(orgId, org, r.bookedBy, r.input, r.input.pickup, site, pclFrom(`req|${id}`), { requestId: id });
  await ref.update({ status: "approved", decidedBy: uid, decidedAt: FieldValue.serverTimestamp(), note, parcelId: out.parcelId });
  await lgAudit(orgId, uid, "shipment.approved", null, { requestId: id, parcelId: out.parcelId });
  await notify(r.bookedBy, "Shipment approved", `Tracking number ${out.parcelId}.`, "SHIPMENT_APPROVAL").catch(() => undefined);
  return { ...out, shipmentStatus: out.status, status: "approved" };
});

export function summary(id: string, p: any) {
  return { parcelId: id, status: p.status, paymentStatus: p.paymentStatus, payment: p.payment?.mode ?? "mobile_money", createdAt: ms(p.createdAt), deliveredAt: ms(p.timeline?.DELIVERED) ?? ms(p.deliveredAt),
    siteId: p.siteId ?? null, departmentId: p.departmentId ?? null, bookedBy: p.bookedBy ?? null, reference: p.reference ?? null, batchId: p.batchId ?? null,
    receiver: { name: p.receiver?.name, phoneEnd: String(p.receiver?.msisdn ?? "").slice(-4) }, from: p.pickup?.label || p.pickup?.neighbourhood, to: p.dropoff?.label || p.dropoff?.neighbourhood,
    toArea: p.dropoff?.neighbourhood, city: p.cityName, weightBand: p.weightBand, description: p.description, totalNgwee: p.fees?.totalNgwee ?? 0, customerPriceNgwee: p.courier?.customerPriceNgwee ?? null,
    customerId: p.courier?.customerId ?? null, riderName: p.riderName ?? null, trackingUrl: p.trackingToken ? `${trackBase()}${p.trackingToken}` : null };
}

/** Shipments this person may see (own bookings; with view_all, the organisation or their sites/departments). */
export const logistics_shipments = onCall(async (req) => {
  const { orgId, m } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const to = Number(req.data?.to) > 0 ? Number(req.data.to) : Date.now(), from = Number(req.data?.from) > 0 ? Number(req.data.from) : to - 30 * DAY;
  if (to - from > 366 * DAY) throw new HttpsError("invalid-argument", "Choose up to one year.");
  const snap = await db.collection("parcels").where("orgId", "==", orgId).where("createdAt", ">=", Timestamp.fromMillis(from)).where("createdAt", "<=", Timestamp.fromMillis(to))
    .orderBy("createdAt", "desc").limit(2000).get();
  const f = req.data ?? {};
  const rows = snap.docs.filter((d) => canSeeShipment(m, d.data() as any)).map((d) => summary(d.id, d.data()))
    .filter((r) => (!f.status || r.status === f.status) && (!f.siteId || r.siteId === f.siteId) && (!f.departmentId || r.departmentId === f.departmentId)
      && (!f.customerId || r.customerId === f.customerId) && (!f.q || `${r.parcelId} ${r.reference ?? ""} ${r.receiver.name}`.toLowerCase().includes(String(f.q).toLowerCase())));
  return { shipments: rows.slice(0, 1000), truncated: rows.length > 1000 };
});

export const logistics_shipment = onCall(async (req) => {
  const { orgId, m } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const id = str(req.data?.parcelId, "shipment", 20);
  const p = (await db.doc(`parcels/${id}`).get()).data();
  if (!p || p.orgId !== orgId || !canSeeShipment(m, p as any)) throw new HttpsError("not-found", "Shipment not found.");
  const t = await db.collection(`parcels/${id}/timeline`).orderBy("at", "asc").limit(100).get();
  const showPin = p.bookedBy === m.uid || (lgCan(m, "shipments.view_all") && ["PENDING_PAYMENT", "AWAITING_RIDER", "RIDER_ASSIGNED"].includes(p.status));
  const { pickupPin } = await import("../parcels");
  return { shipment: { ...summary(id, p), pickup: p.pickup, dropoff: { label: p.dropoff?.label, address: p.dropoff?.address, neighbourhood: p.dropoff?.neighbourhood },
      instructions: p.deliveryInstructions ?? "", handlingNotes: p.handlingNotes ?? "", fees: p.fees, riderPlate: p.riderPlate ?? null,
      proofOfDelivery: p.verification ? { method: p.verification.method ?? "delivery_code", at: ms(p.verification.verifiedAt) ?? ms(p.timeline?.DELIVERED), channel: p.verification.channel ?? null } : null,
      failure: p.failureReason ?? null, returnParcelId: p.returnParcelId ?? null, returnOf: p.returnOf ?? null, pickupPin: showPin ? await pickupPin(id) : null },
    timeline: t.docs.map((d) => ({ event: d.get("event"), at: ms(d.get("at")), note: d.get("note") ?? null })) };
});

export const logistics_cancel = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId, m } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const id = str(req.data?.parcelId, "shipment", 20);
  const p = (await db.doc(`parcels/${id}`).get()).data();
  if (!p || p.orgId !== orgId || !canSeeShipment(m, p as any)) throw new HttpsError("not-found", "Shipment not found.");
  if (p.bookedBy !== uid && !lgCan(m, "shipments.cancel")) throw new HttpsError("permission-denied", "Your role can't cancel shipments.");
  if (!["PENDING_PAYMENT", "AWAITING_RIDER"].includes(p.status)) throw new HttpsError("failed-precondition", "A rider has it already. Contact support to stop it.");
  const P = await import("../parcels");
  let refunded = 0;
  if (p.status === "PENDING_PAYMENT") await db.doc(`parcels/${id}`).update({ status: "CANCELLED", cancelReason: "Cancelled by the organisation", "timeline.CANCELLED": FieldValue.serverTimestamp() });
  else refunded = await P.refundParcel(id, "Cancelled by the organisation", `org:${orgId}:${uid}`);
  await lgAudit(orgId, uid, "shipment.cancelled", { status: p.status }, { parcelId: id, refundedNgwee: refunded });
  return { refundedNgwee: refunded };
});

/* ---------------------------------------------------------------- bulk booking */

function rowDestination(r: ReturnType<typeof parseBulkCsv>["rows"][number]) {
  if (r.lat != null && r.lng != null && Number.isFinite(r.lat) && Number.isFinite(r.lng)) return { lat: r.lat, lng: r.lng, label: r.address || r.neighbourhood, address: r.address, approximate: false };
  const city = CITIES.find((c) => c.name.toLowerCase() === r.city.toLowerCase() || c.id === r.city.toLowerCase());
  const nb = city?.neighbourhoods.find((n) => n.toLowerCase() === r.neighbourhood.toLowerCase());
  if (city && nb) return { ...neighbourhoodFallback(city, nb), label: r.address || nb, address: r.address, neighbourhood: nb, approximate: true };
  return null;
}

/** Validate a CSV and price every row. Nothing is booked. Invalid rows are listed with the reason. */
export const logistics_bulkPreview = onCall({ secrets: SECRETS, timeoutSeconds: 300, memory: "512MiB" }, async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, "shipments.book");
  const { rows, problems } = parseBulkCsv(String(req.data?.csv ?? ""));
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const base = await resolveInput(orgId, m, org, { siteId: req.data?.siteId, departmentId: req.data?.departmentId, dropoff: null, reference: "bulk", payment: "account" });
  const dup = new Map(duplicateLines(rows).map((x) => [x.line, x.sameAs]));
  const out = [];
  let total = 0;
  for (const r of rows) {
    const issues: string[] = [];
    if (r.receiverName.length < 2) issues.push("receiver name missing");
    if (!(await msisdnIn(r.receiverPhone, org.countryCode ?? "ZM"))) issues.push((org.countryCode ?? "ZM") === "ZM" ? "receiver phone isn't an Airtel, MTN or Zamtel number" : "receiver phone isn't a valid mobile number");
    if (!weightOk(r.weightBand, 30)) issues.push(`weight "${r.weightBand}" isn't a valid band`);
    if (r.description.length < 2) issues.push("description missing");
    if (org.settings?.requireReference && !r.reference) issues.push("reference missing");
    const dest = rowDestination(r);
    if (!dest) issues.push("address can't be placed: add lat/lng or a known neighbourhood and city");
    let price: number | null = null;
    if (!issues.length) {
      try { price = (await quoteFor(base.pickup, { ...base.input, dropoff: dest, weightBand: r.weightBand, description: r.description, receiver: { name: r.receiverName, msisdn: r.receiverPhone } } as BookInput, org.countryCode)).totalNgwee; }
      catch (e) { issues.push((e as Error).message); }
    }
    if (price) total += price;
    out.push({ line: r.line, ok: !issues.length, issues, duplicateOf: dup.get(r.line) ?? null, approximate: !!dest?.approximate, totalNgwee: price,
      receiver: r.receiverName, to: dest?.label ?? r.address, reference: r.reference, weightBand: r.weightBand,
      input: { dropoff: dest, receiver: { name: r.receiverName, msisdn: r.receiverPhone }, weightBand: r.weightBand, description: r.description, reference: r.reference || null, instructions: r.instructions } });
  }
  const batchId = `bat_${randomBytes(8).toString("hex")}`;
  await db.doc(`shipmentBatches/${batchId}`).set({ orgId, createdBy: uid, siteId: base.input.siteId, departmentId: base.input.departmentId, pickup: base.pickup, rows: out, totalNgwee: total,
    status: "previewed", createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 2 * 3_600_000) });
  return { batchId, rows: out.map(({ input, ...x }) => x), valid: out.filter((x) => x.ok).length, invalid: out.filter((x) => !x.ok).length, duplicates: dup.size, totalNgwee: total };
});

/** Book the valid rows of a preview (duplicates only if confirmed). Re-running never books a row twice. */
export const logistics_bulkConfirm = onCall({ secrets: SECRETS, timeoutSeconds: 540, memory: "1GiB" }, async (req) => {
  const { uid, orgId, m, org } = await requireLogistics(req, req.data?.orgId, "shipments.book");
  const batchId = str(req.data?.batchId, "batch", 40);
  const ref = db.doc(`shipmentBatches/${batchId}`), b = (await ref.get()).data();
  if (!b || b.orgId !== orgId || b.createdBy !== uid) throw new HttpsError("not-found", "Batch not found.");
  if (b.status === "previewed" && b.expiresAt.toMillis() < Date.now()) throw new HttpsError("deadline-exceeded", "This preview has expired. Upload the file again.");
  const rows = (b.rows as any[]).filter((r) => r.ok && (!r.duplicateOf || req.data?.includeDuplicates === true));
  const total = rows.reduce((s, r) => s + (r.totalNgwee ?? 0), 0);
  if (!rows.length) throw new HttpsError("failed-precondition", "No valid shipments to book.");
  if (needsApproval(m, total)) throw new HttpsError("permission-denied", `This batch (${formatMoney(total, orgCurrency(org))}) is over your approval limit. Ask a manager to upload it.`);
  const payment = req.data?.payment === "account" ? "account" : "mobile_money";
  const wallet = payment === "mobile_money" ? await msisdnIn(req.data?.walletMsisdn, org.countryCode ?? "ZM") : null;
  if (payment === "mobile_money" && !wallet) throw new HttpsError("invalid-argument", "Choose a mobile money number to pay with.");
  const site = b.siteId ? (await db.doc(`orgs/${orgId}/branches/${b.siteId}`).get()).data() : null;
  const results: { line: number; parcelId?: string; error?: string }[] = [];
  let booked = 0, payableTotal = 0;
  for (const r of rows) {
    try {
      const input = { ...r.input, siteId: b.siteId, departmentId: b.departmentId, payment } as BookInput;
      const out = await createOrgShipment(orgId, org, uid, input, b.pickup, site, pclFrom(`${batchId}|${r.line}`), { batchId, batchPay: payment === "mobile_money" });
      results.push({ line: r.line, parcelId: out.parcelId }); booked++; payableTotal += out.payableNgwee;
    } catch (e) { results.push({ line: r.line, error: (e as Error).message }); if (/Not enough credit|suspended|overdue/.test((e as Error).message)) break; }
  }
  const parcelIds = results.filter((x) => x.parcelId).map((x) => x.parcelId!);
  let reference: string | null = null;
  if (payment === "mobile_money" && parcelIds.length) {
    reference = `SELO-BULK-${batchId}`;
    const r = await lipila.collect(reference, payableTotal, wallet!, `SeloNaChipa ${parcelIds.length} shipments`, orgCurrency(org)).catch(() => ({ ok: false }));
    if (!r.ok) throw new HttpsError("unavailable", "The shipments were created but the payment couldn't start. Open the batch and pay again.");
  }
  await ref.update({ status: payment === "account" ? "booked" : "awaiting_payment", payment, wallet, parcelIds, results, payableNgwee: payableTotal, reference, confirmedAt: FieldValue.serverTimestamp() });
  await lgAudit(orgId, uid, "shipment.bulk_booked", null, { batchId, booked, failed: results.length - booked, payment, totalNgwee: payableTotal });
  return { booked, results, payableNgwee: payableTotal, reference, status: payment === "account" ? "booked" : "awaiting_payment" };
});

/** Lipila confirmation for a whole batch (routed from processLipilaEvent): every parcel in it becomes paid at once. */
export async function onBulkCollection(reference: string, ok: boolean, message?: string) {
  const batchId = reference.replace(/^SELO-BULK-/, "").replace(/-R\d+$/, "");
  const ref = db.doc(`shipmentBatches/${batchId}`), b = (await ref.get()).data();
  if (!b) return;
  if (!ok) { await ref.update({ paymentStatus: "FAILED", paymentFailure: message ?? "Payment failed" }); await notify(b.createdBy, "Batch payment didn't go through", message ?? "Try again from the batch.", "PAYMENT_FAILED").catch(() => undefined); return; }
  const { markParcelPaid } = await import("../parcels");
  for (const id of b.parcelIds ?? []) await markParcelPaid(id, reference, false);
  await ref.update({ status: "paid", paymentStatus: "PAID", paidAt: FieldValue.serverTimestamp() });
  const { issueReceipt } = await import("../payments/receipts");
  const org = (await db.doc(`orgs/${b.orgId}`).get()).data() ?? {};
  await issueReceipt({ reference, kind: "parcel", refId: batchId, payerUid: b.createdBy, payerName: org.tradingName ?? org.name ?? "", payerMsisdn: b.wallet ?? "",
    onBehalfOf: { type: "selonachipa", name: "SeloNaChipa" }, lines: [{ label: `${(b.parcelIds ?? []).length} shipments (batch ${batchId})`, amountNgwee: b.payableNgwee }],
    totalNgwee: b.payableNgwee, walletMsisdn: b.wallet ?? "" }).catch(() => undefined);
}

export const logistics_bulkRetryPayment = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId, org } = await requireLogistics(req, req.data?.orgId, "shipments.book");
  const batchId = str(req.data?.batchId, "batch", 40);
  const ref = db.doc(`shipmentBatches/${batchId}`), b = (await ref.get()).data();
  if (!b || b.orgId !== orgId || b.createdBy !== uid || b.status !== "awaiting_payment") throw new HttpsError("not-found", "Nothing to pay for this batch.");
  const wallet = await msisdnIn(req.data?.walletMsisdn, org.countryCode ?? "ZM");
  if (!wallet) throw new HttpsError("invalid-argument", "Choose a mobile money number to pay with.");
  const n = (b.retries ?? 0) + 1, reference = `SELO-BULK-${batchId}-R${n}`;
  await ref.update({ retries: n, reference, wallet, paymentStatus: "PENDING" });
  const r = await lipila.collect(reference, b.payableNgwee, wallet, `SeloNaChipa ${(b.parcelIds ?? []).length} shipments`, orgCurrency(org)).catch(() => ({ ok: false }));
  if (!r.ok) throw new HttpsError("unavailable", "The payment couldn't start. Try again.");
  return { reference };
});

export const logistics_batches = onCall(async (req) => {
  const { uid, orgId, m } = await requireLogistics(req, req.data?.orgId, undefined, false);
  const snap = await db.collection("shipmentBatches").where("orgId", "==", orgId).orderBy("createdAt", "desc").limit(50).get();
  return { batches: snap.docs.filter((d) => d.get("createdBy") === uid || lgCan(m, "shipments.view_all")).map((d) => ({ batchId: d.id, status: d.get("status"), createdAt: ms(d.get("createdAt")),
    shipments: (d.get("parcelIds") ?? []).length, rows: (d.get("rows") ?? []).length, payableNgwee: d.get("payableNgwee") ?? d.get("totalNgwee"), payment: d.get("payment") ?? null, parcelIds: d.get("parcelIds") ?? [] })) };
});

/* ---------------------------------------------------------------- reports */

const DONE = ["DELIVERED", "COMPLETED"];
/** Corporate / courier delivery report for a period (same scope as the shipments list). Money split by payment arrangement. */
export const logistics_report = onCall({ timeoutSeconds: 120 }, async (req) => {
  const { orgId, m } = await requireLogistics(req, req.data?.orgId, "reports.view", false);
  const to = Number(req.data?.to) > 0 ? Number(req.data.to) : Date.now(), from = Number(req.data?.from) > 0 ? Number(req.data.from) : to - 30 * DAY;
  const snap = await db.collection("parcels").where("orgId", "==", orgId).where("createdAt", ">=", Timestamp.fromMillis(from)).where("createdAt", "<=", Timestamp.fromMillis(to)).limit(5000).get();
  const ps = snap.docs.filter((d) => canSeeShipment(m, d.data() as any)).map((d) => ({ id: d.id, ...d.data() } as any));
  const money = lgCan(m, "billing.view");
  const live = (p: any) => !["CANCELLED"].includes(p.status) && p.paymentStatus !== "PENDING" && p.paymentStatus !== "FAILED";
  const mins = (p: any) => { const a = ms(p.createdAt), b = ms(p.timeline?.DELIVERED) ?? ms(p.deliveredAt); return a && b ? (b - a) / 60_000 : null; };
  const avg = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null; };
  const bucket = (key: (p: any) => string) => {
    const g = new Map<string, any[]>(); for (const p of ps) g.set(key(p), [...(g.get(key(p)) ?? []), p]);
    return [...g.entries()].map(([k, xs]) => ({ key: k, booked: xs.length, delivered: xs.filter((p) => DONE.includes(p.status)).length, failed: xs.filter((p) => p.status === "DELIVERY_FAILED").length,
      avgDeliveryMin: avg(xs.filter((p) => DONE.includes(p.status)).map(mins)), ...(money ? { costNgwee: xs.filter(live).reduce((s, p) => s + (p.fees?.totalNgwee ?? 0), 0) } : {}) }));
  };
  const names = Object.fromEntries((await db.collection("orgMembers").where("orgId", "==", orgId).get()).docs.map((d) => [d.get("uid"), d.get("name") || d.get("uid").slice(0, 8)]));
  const account = money ? (await db.doc(`postpaidAccounts/${orgId}`).get()).data() : null;
  return {
    from, to,
    totals: { booked: ps.length, collected: ps.filter((p) => p.timeline?.IN_TRANSIT || ["IN_TRANSIT", "AWAITING_DELIVERY_CODE", ...DONE].includes(p.status)).length,
      delivered: ps.filter((p) => DONE.includes(p.status)).length, failed: ps.filter((p) => p.status === "DELIVERY_FAILED").length, inTransit: ps.filter((p) => ["IN_TRANSIT", "AWAITING_DELIVERY_CODE"].includes(p.status)).length,
      awaitingCollection: ps.filter((p) => ["AWAITING_RIDER", "RIDER_ASSIGNED"].includes(p.status)).length, cancelled: ps.filter((p) => p.status === "CANCELLED").length,
      returned: ps.filter((p) => p.returnOf || p.returned).length, avgDeliveryMin: avg(ps.filter((p) => DONE.includes(p.status)).map(mins)) },
    ...(money ? { money: { prepaidNgwee: ps.filter((p) => live(p) && p.payment?.mode !== "account").reduce((s, p) => s + (p.fees?.totalNgwee ?? 0), 0),
      postpaidNgwee: ps.filter((p) => live(p) && p.payment?.mode === "account").reduce((s, p) => s + (p.fees?.totalNgwee ?? 0), 0),
      outstandingNgwee: account?.outstandingNgwee ?? 0, creditLimitNgwee: account?.creditLimitNgwee ?? 0,
      ...(ps.some((p) => p.courier) ? { customerRevenueNgwee: ps.filter(live).reduce((s, p) => s + (p.courier?.customerPriceNgwee ?? 0), 0),
        marginNgwee: ps.filter(live).reduce((s, p) => s + (p.courier?.customerPriceNgwee ? p.courier.customerPriceNgwee - (p.fees?.totalNgwee ?? 0) : 0), 0) } : {}) } } : {}),
    bySite: bucket((p) => p.siteId ?? "—"), byDepartment: bucket((p) => p.departmentId ?? "—"), byEmployee: bucket((p) => names[p.bookedBy] ?? "—"),
    byCustomer: ps.some((p) => p.courier) ? bucket((p) => p.courier?.customerId ?? "—") : [], byRider: bucket((p) => p.riderName ?? "—").filter((x) => x.key !== "—"),
  };
});
