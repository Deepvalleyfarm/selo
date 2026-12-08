/**
 * Courier Company Enterprise (Logistics Phase 4) on the existing parcel engine and rider network.
 *
 *  orgs/{orgId}/customers/{cid}            the courier's own customers (contact, addresses, pricing, portal access)
 *  orgs/{orgId}/customers/{cid}/ledger/*   the courier's bookkeeping with that customer (charges, payments) — courier
 *                                          money only, never SeloNaChipa's ledger
 *  users/{rider}.fleetOrgId                a rider in the courier's own fleet (organisation-scoped: offered only that
 *                                          courier's shipments, never the public network)
 *
 * Money: SeloNaChipa's delivery charge is always the same tariff and split. When a courier's customer pays through the
 * portal, the courier's margin is collected on top, held in escrow as a separate `courier_margin` leg and paid to the
 * courier's wallet on delivery (refunded with the rest if cancelled). Platform revenue never includes courier margin.
 */
import { randomBytes } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { DB_ID, LIPILA_API_KEY, MAPS_API_KEY, db, loadConfig, SMS_SECRETS } from "../config";
import { msisdnIn } from "../country/local";
import { writeLedger } from "../ledger";
import { notify, requireUser, str } from "../util";
import { courierPrice, lgCan, type CourierTariff, type CustomerPricing } from "./model";
import { lgAudit, requireLogistics } from "./orgs";
import { pclFrom } from "./shipments";

const SECRETS = [...SMS_SECRETS, LIPILA_API_KEY, MAPS_API_KEY];
const ms = (t: any): number | null => (t?.toMillis ? t.toMillis() : null);
const custRef = (orgId: string, cid: string) => db.doc(`orgs/${orgId}/customers/${cid}`);
const tariffOf = (org: any): CourierTariff => ({ markupPct: Number(org.courierTariff?.markupPct ?? 20), minMarginNgwee: Number(org.courierTariff?.minMarginNgwee ?? 500) });

async function requireCourier(req: any, perm?: Parameters<typeof lgCan>[1]) {
  const r = await requireLogistics(req, req.data?.orgId, perm);
  if (r.org.kind !== "courier") throw new HttpsError("failed-precondition", "This is for courier companies.");
  return r;
}

async function cleanCustomer(d: any, cc: string) {
  const name = String(d?.name ?? "").trim().slice(0, 80);
  if (name.length < 2) throw new HttpsError("invalid-argument", "Enter the customer's name.");
  const phone = await msisdnIn(d?.phone, cc);
  if (!phone) throw new HttpsError("invalid-argument", "Enter the customer's mobile number.");
  const mode = ["standard", "discount_pct", "fixed"].includes(d?.pricing?.mode) ? d.pricing.mode : "standard";
  const value = Math.max(0, Number(d?.pricing?.value) || 0);
  if (mode === "discount_pct" && value > 90) throw new HttpsError("invalid-argument", "A discount can be at most 90%.");
  return { name, phone, email: String(d?.email ?? "").slice(0, 120) || null, company: String(d?.company ?? "").slice(0, 80) || null,
    addresses: (Array.isArray(d?.addresses) ? d.addresses : []).filter((a: any) => Number.isFinite(Number(a?.lat)) && Number.isFinite(Number(a?.lng))).slice(0, 10)
      .map((a: any) => ({ label: String(a.label ?? "").slice(0, 40), address: String(a.address ?? "").slice(0, 200), lat: Number(a.lat), lng: Number(a.lng) })),
    pricing: { mode, value: mode === "fixed" ? Math.round(value) : value } as CustomerPricing, portalAccess: d?.portalAccess === true, notes: String(d?.notes ?? "").slice(0, 300),
    status: d?.status === "inactive" ? "inactive" : "active" };
}

/* ---------------------------------------------------------------- customers and pricing */

export const courier_customers = onCall(async (req) => {
  const { orgId } = await requireCourier(req, "customers.manage");
  const snap = await db.collection(`orgs/${orgId}/customers`).orderBy("name").limit(2000).get();
  return { customers: snap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), updatedAt: ms(d.get("updatedAt")) })) };
});

export const courier_customerUpsert = onCall(async (req) => {
  const { uid, orgId, org } = await requireCourier(req, "customers.manage");
  const c = await cleanCustomer(req.data?.customer, String(org.countryCode ?? "ZM"));
  const id = typeof req.data?.customer?.id === "string" && /^cus_[a-z0-9]{12}$/.test(req.data.customer.id) ? req.data.customer.id : `cus_${randomBytes(6).toString("hex")}`;
  const before = (await custRef(orgId, id).get()).data() ?? null;
  const clash = await db.collection(`orgs/${orgId}/customers`).where("phone", "==", c.phone).limit(2).get();
  if (clash.docs.some((d) => d.id !== id)) throw new HttpsError("already-exists", "You already have a customer with this number.");
  await custRef(orgId, id).set({ ...c, ...(before ? {} : { createdAt: FieldValue.serverTimestamp(), balanceNgwee: 0 }), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await lgAudit(orgId, uid, before ? "customer.updated" : "customer.created", before ? { pricing: before.pricing, portalAccess: before.portalAccess } : null, { id, pricing: c.pricing, portalAccess: c.portalAccess });
  return { id };
});

export const courier_tariff = onCall(async (req) => {
  const { uid, orgId, org } = await requireCourier(req, "pricing.manage");
  if (req.data?.tariff) {
    const t = { markupPct: Math.min(300, Math.max(0, Number(req.data.tariff.markupPct) || 0)), minMarginNgwee: Math.min(1_000_000, Math.max(0, Math.round(Number(req.data.tariff.minMarginNgwee) || 0))),
      defaultFleetMode: req.data.tariff.defaultFleetMode === "own" ? "own" : "shared" };
    await db.doc(`orgs/${orgId}`).update({ courierTariff: t });
    await lgAudit(orgId, uid, "pricing.tariff_updated", org.courierTariff ?? null, t);
    return { tariff: t };
  }
  return { tariff: { ...tariffOf(org), defaultFleetMode: org.courierTariff?.defaultFleetMode ?? "shared" } };
});

async function priceFor(org: any, customer: any | null, pickup: any, d: any) {
  const { parcelQuote, parcelStopIn } = await import("../parcels");
  const { parcelContext } = await import("../country/local");
  const ctx = await parcelContext(org.countryCode ?? "ZM");
  const cfg = await loadConfig();
  const q = await parcelQuote(await parcelStopIn(pickup, "pickup", ctx), await parcelStopIn(d.dropoff, "delivery address", ctx), 0, cfg, d.weightBand, ctx);
  return { q, ...courierPrice(q.totalNgwee, tariffOf(org), customer?.pricing ?? null) };
}

/** Courier staff: what SeloNaChipa charges and what this customer pays. */
export const courier_quote = onCall({ secrets: SECRETS }, async (req) => {
  const { orgId, org } = await requireCourier(req, "shipments.book");
  const d = req.data?.shipment ?? {};
  const cust = d.customerId ? (await custRef(orgId, String(d.customerId)).get()).data() : null;
  const pickup = d.pickup ?? cust?.addresses?.[0];
  if (!pickup) throw new HttpsError("invalid-argument", "Choose the collection address.");
  const p = await priceFor(org, cust, pickup, d);
  return { currency: p.q.currency, platformNgwee: p.q.totalNgwee, customerPriceNgwee: p.priceNgwee, marginNgwee: p.marginNgwee, distanceKm: p.q.distanceKm, etaMin: p.q.etaMin };
});

/**
 * Courier books a shipment for one of its customers. The courier pays SeloNaChipa's charge (on account or mobile money);
 * the customer's price is recorded in the courier's own ledger with that customer.
 */
export const courier_book = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, orgId, org } = await requireCourier(req, "shipments.book");
  const d = req.data?.shipment ?? {};
  const cid = str(d.customerId, "customer", 40);
  const cust = (await custRef(orgId, cid).get()).data();
  if (!cust || cust.status !== "active") throw new HttpsError("not-found", "Customer not found.");
  const pickup = d.pickup?.lat != null ? d.pickup : cust.addresses?.[0];
  if (!pickup) throw new HttpsError("invalid-argument", "Choose the collection address.");
  const price = await priceFor(org, cust, pickup, d);
  const fleetMode = d.fleetMode === "own" || (d.fleetMode == null && org.courierTariff?.defaultFleetMode === "own") ? "own" : "shared";
  const { createParcelFor } = await import("../parcels");
  const key = String(req.data?.idempotencyKey ?? "");
  const r = await createParcelFor({
    id: key ? pclFrom(`${orgId}|${uid}|${key}`) : undefined, countryCode: org.countryCode ?? "ZM",
    sender: { uid, name: `${org.tradingName ?? org.name} for ${cust.name}`, msisdn: cust.phone, role: "COURIER" },
    pickup, dropoff: d.dropoff, weightBand: d.weightBand, description: d.description, instructions: d.instructions, handlingNotes: d.handlingNotes, receiver: d.receiver,
    scheduledFor: d.scheduledFor ?? null,
    payment: d.payment === "account" ? { mode: "account", accountId: orgId } : { mode: "mobile_money", wallet: d.walletMsisdn },
    org: { orgId, kind: "courier", siteId: d.siteId ?? null, bookedBy: uid, reference: d.reference ?? null },
    courier: { orgId, name: org.tradingName ?? org.name, customerId: cid, fleetMode, marginNgwee: 0, customerPriceNgwee: price.priceNgwee },
  });
  if (!r.duplicate) {
    await db.runTransaction(async (tx) => {
      tx.create(db.doc(`orgs/${orgId}/customers/${cid}/ledger/CHARGE_${r.parcelId}`), { type: "CHARGE", amountNgwee: price.priceNgwee, parcelId: r.parcelId, at: Timestamp.now(), by: uid });
      tx.update(custRef(orgId, cid), { balanceNgwee: FieldValue.increment(price.priceNgwee), lastShipmentAt: FieldValue.serverTimestamp() });
    });
    await lgAudit(orgId, uid, "shipment.booked_for_customer", null, { parcelId: r.parcelId, customerId: cid, customerPriceNgwee: price.priceNgwee, fleetMode });
  }
  return { ...r, customerPriceNgwee: price.priceNgwee };
});

/** The courier's statement with one customer: shipments, charges, payments recorded, balance. */
export const courier_customerStatement = onCall(async (req) => {
  const { orgId } = await requireCourier(req, "customers.manage");
  const cid = str(req.data?.customerId, "customer", 40);
  const cust = (await custRef(orgId, cid).get()).data();
  if (!cust) throw new HttpsError("not-found", "Customer not found.");
  const led = await db.collection(`orgs/${orgId}/customers/${cid}/ledger`).orderBy("at", "desc").limit(500).get();
  return { customer: { id: cid, name: cust.name, phone: cust.phone, balanceNgwee: cust.balanceNgwee ?? 0, pricing: cust.pricing },
    entries: led.docs.map((d) => ({ id: d.id, ...d.data(), at: ms(d.get("at")) })) };
});

/** Record money the customer paid the courier directly (cash, bank, mobile money to the courier) — courier bookkeeping, audited. */
export const courier_recordCustomerPayment = onCall(async (req) => {
  const { uid, orgId, m } = await requireCourier(req, "customers.manage");
  if (!lgCan(m, "billing.view") && !lgCan(m, "customers.manage")) throw new HttpsError("permission-denied", "Your role can't record payments.");
  const cid = str(req.data?.customerId, "customer", 40);
  const amount = Math.round(Number(req.data?.amountNgwee) || 0);
  if (amount <= 0) throw new HttpsError("invalid-argument", "Enter the amount received.");
  const reference = str(req.data?.reference, "reference", 60);
  const id = `PAYMENT_${reference.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  await db.runTransaction(async (tx) => {
    const ref = db.doc(`orgs/${orgId}/customers/${cid}/ledger/${id}`);
    if ((await tx.get(ref)).exists) throw new HttpsError("already-exists", "A payment with this reference is already recorded.");
    tx.create(ref, { type: "PAYMENT", amountNgwee: amount, method: String(req.data?.method ?? "cash").slice(0, 20), reference, at: Timestamp.now(), by: uid });
    tx.update(custRef(orgId, cid), { balanceNgwee: FieldValue.increment(-amount) });
  });
  await lgAudit(orgId, uid, "customer.payment_recorded", null, { customerId: cid, amountNgwee: amount, reference });
  return { ok: true };
});

/* ---------------------------------------------------------------- own fleet */

/** Invite a registered SeloNaChipa rider into the courier's own fleet (they accept in the app). */
export const courier_fleetInvite = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const { uid, orgId, org } = await requireCourier(req, "fleet.manage");
  const msisdn = await msisdnIn(req.data?.msisdn, String(org.countryCode ?? "ZM"));
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter the rider's mobile number.");
  const idx = (await db.doc(`msisdnIndex/${msisdn}`).get()).data();
  if (!idx || idx.role !== "RIDER") throw new HttpsError("failed-precondition", "That number isn't a SeloNaChipa rider. They register through the normal rider sign-up first.");
  const inviteId = `flt_${randomBytes(8).toString("hex")}`;
  await db.doc(`orgInvites/${inviteId}`).set({ orgId, orgName: org.tradingName ?? org.name, kind: "fleet", msisdn, riderUid: idx.uid, status: "pending", invitedBy: uid,
    exclusive: req.data?.exclusive !== false, createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 7 * 86_400_000) });
  await lgAudit(orgId, uid, "fleet.invited", null, { riderUid: idx.uid });
  await notify(idx.uid, `${org.tradingName ?? org.name} invites you to its fleet`, "Open More → Courier fleet in the rider app to accept.", "FLEET_INVITE").catch(() => undefined);
  return { inviteId };
});

/** Rider app: pending fleet invitations and current fleet. */
export const fleet_mine = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const inv = await db.collection("orgInvites").where("riderUid", "==", uid).where("status", "==", "pending").get();
  const fleet = u.fleetOrgId ? (await db.doc(`orgs/${u.fleetOrgId}`).get()).data() : null;
  return { fleet: fleet ? { orgId: u.fleetOrgId, name: fleet.tradingName ?? fleet.name, exclusive: u.fleetExclusive !== false } : null,
    invites: inv.docs.filter((d) => d.get("kind") === "fleet" && d.get("expiresAt").toMillis() > Date.now()).map((d) => ({ inviteId: d.id, orgName: d.get("orgName"), exclusive: d.get("exclusive") !== false })) };
});

export const fleet_respond = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const id = str(req.data?.inviteId, "invitation", 40);
  const accept = req.data?.accept === true;
  return db.runTransaction(async (tx) => {
    const ref = db.doc(`orgInvites/${id}`), inv = (await tx.get(ref)).data();
    if (!inv || inv.kind !== "fleet" || inv.riderUid !== uid || inv.status !== "pending") throw new HttpsError("not-found", "Invitation not found.");
    const u = (await tx.get(db.doc(`users/${uid}`))).data() ?? {};
    if (accept && u.fleetOrgId && u.fleetOrgId !== inv.orgId) throw new HttpsError("failed-precondition", "Leave your current courier fleet first.");
    tx.update(ref, { status: accept ? "accepted" : "declined", respondedAt: FieldValue.serverTimestamp() });
    if (accept) tx.update(db.doc(`users/${uid}`), { fleetOrgId: inv.orgId, fleetExclusive: inv.exclusive !== false, fleetJoinedAt: FieldValue.serverTimestamp() });
    tx.set(db.collection("orgAudit").doc(), { orgId: inv.orgId, actorUid: uid, action: accept ? "fleet.joined" : "fleet.declined", before: null, after: { riderUid: uid }, at: FieldValue.serverTimestamp() });
    return { ok: true, joined: accept };
  });
});

/** Rider leaves, or the courier removes a rider: they return to the shared network. */
export const fleet_leave = onCall(async (req) => {
  const { uid } = requireUser(req);
  const target = typeof req.data?.riderUid === "string" ? req.data.riderUid : uid;
  const u = (await db.doc(`users/${target}`).get()).data();
  if (!u?.fleetOrgId) throw new HttpsError("failed-precondition", "Not in a courier fleet.");
  if (target !== uid) await requireLogistics({ ...req, data: { ...req.data, orgId: u.fleetOrgId } }, u.fleetOrgId, "fleet.manage");
  await db.doc(`users/${target}`).update({ fleetOrgId: FieldValue.delete(), fleetExclusive: FieldValue.delete(), fleetLeftAt: FieldValue.serverTimestamp() });
  await lgAudit(u.fleetOrgId, uid, target === uid ? "fleet.left" : "fleet.removed", null, { riderUid: target });
  return { ok: true };
});

export const courier_fleet = onCall(async (req) => {
  const { orgId } = await requireCourier(req, "fleet.manage");
  const [riders, inv] = await Promise.all([db.collection("users").where("fleetOrgId", "==", orgId).limit(1000).get(),
    db.collection("orgInvites").where("orgId", "==", orgId).where("kind", "==", "fleet").where("status", "==", "pending").get()]);
  const pres = riders.size ? await db.getAll(...riders.docs.map((d) => db.doc(`riderPresence/${d.id}`))) : [];
  const wallets = riders.size ? await db.getAll(...riders.docs.map((d) => db.doc(`riderWallets/${d.id}`))) : [];
  return { riders: riders.docs.map((d, i) => ({ uid: d.id, name: d.get("fullName"), msisdn: d.get("msisdn"), vehicle: d.get("vehicle") ?? null, plate: d.get("vehicleDetails.plate") ?? null,
      exclusive: d.get("fleetExclusive") !== false, online: !!pres[i]?.get("isOnline"), active: pres[i]?.get("activeCount") ?? 0, completed: wallets[i]?.get("completedDeliveries") ?? 0 })),
    invites: inv.docs.map((d) => ({ inviteId: d.id, msisdn: d.get("msisdn"), expiresAt: d.get("expiresAt").toMillis() })) };
});

/* ---------------------------------------------------------------- customer portal */

/** The courier customer record for the signed-in person (portal access only). */
async function requireCustomer(req: any) {
  const { uid } = requireUser(req);
  const orgId = str(req.data?.orgId, "courier", 40);
  const me = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!org || org.kind !== "courier" || org.status !== "active") throw new HttpsError("not-found", "Courier not found.");
  const q = await db.collection(`orgs/${orgId}/customers`).where("phone", "==", me.msisdn ?? "-").where("portalAccess", "==", true).limit(1).get();
  if (q.empty || q.docs[0].get("status") !== "active") throw new HttpsError("permission-denied", "Ask the courier to give your number portal access.");
  if (q.docs[0].get("uid") !== uid) await q.docs[0].ref.update({ uid });
  return { uid, me, orgId, org, cid: q.docs[0].id, cust: q.docs[0].data() };
}

export const portal_customerHome = onCall(async (req) => {
  const { orgId, org, cid, cust } = await requireCustomer(req);
  return { courier: { orgId, name: org.tradingName ?? org.name, branding: org.branding ?? null, supportPhone: org.branding?.supportPhone ?? org.contact?.phone ?? null },
    customer: { id: cid, name: cust.name, addresses: cust.addresses ?? [], balanceNgwee: cust.balanceNgwee ?? 0 } };
});

export const portal_customerQuote = onCall({ secrets: SECRETS }, async (req) => {
  const { org, cust } = await requireCustomer(req);
  const d = req.data?.shipment ?? {};
  const pickup = d.pickup?.lat != null ? d.pickup : cust.addresses?.[0];
  if (!pickup) throw new HttpsError("invalid-argument", "Choose the collection address.");
  const p = await priceFor(org, cust, pickup, d);
  return { totalNgwee: p.priceNgwee, distanceKm: p.q.distanceKm, etaMin: p.q.etaMin, validMinutes: 30 };
});

/** Customer books and pays by mobile money: SeloNaChipa's charge + the courier's margin, both held until delivery. */
export const portal_customerBook = onCall({ secrets: SECRETS }, async (req) => {
  const { uid, me, orgId, org, cid, cust } = await requireCustomer(req);
  const d = req.data?.shipment ?? {};
  const pickup = d.pickup?.lat != null ? d.pickup : cust.addresses?.[0];
  if (!pickup) throw new HttpsError("invalid-argument", "Choose the collection address.");
  const p = await priceFor(org, cust, pickup, d);
  const { createParcelFor } = await import("../parcels");
  const key = String(req.data?.idempotencyKey ?? "");
  const r = await createParcelFor({
    id: key ? pclFrom(`cust|${orgId}|${uid}|${key}`) : undefined, countryCode: org.countryCode ?? "ZM",
    sender: { uid, name: me.fullName ?? cust.name, msisdn: me.msisdn ?? cust.phone, role: me.role ?? "BUYER" },
    pickup, dropoff: d.dropoff, weightBand: d.weightBand, description: d.description, instructions: d.instructions, receiver: d.receiver, scheduledFor: d.scheduledFor ?? null,
    payment: { mode: "mobile_money", wallet: d.walletMsisdn ?? me.msisdn },
    org: { orgId, kind: "courier", bookedBy: uid, reference: d.reference ?? null },
    courier: { orgId, name: org.tradingName ?? org.name, customerId: cid, fleetMode: org.courierTariff?.defaultFleetMode === "own" ? "own" : "shared", marginNgwee: p.marginNgwee, customerPriceNgwee: p.priceNgwee },
  });
  if (!r.duplicate) await lgAudit(orgId, uid, "shipment.booked_by_customer", null, { parcelId: r.parcelId, customerId: cid, priceNgwee: p.priceNgwee });
  return { parcelId: r.parcelId, totalNgwee: r.payableNgwee, status: r.status };
});

export const portal_customerShipments = onCall(async (req) => {
  const { orgId, cid } = await requireCustomer(req);
  const snap = await db.collection("parcels").where("orgId", "==", orgId).where("courier.customerId", "==", cid).orderBy("createdAt", "desc").limit(300).get();
  const { TRACKING_BASE_URL } = await import("../config");
  const base = (() => { try { return TRACKING_BASE_URL.value(); } catch { return "https://mabala-f2d65.web.app/t/"; } })();
  return { shipments: snap.docs.map((d) => { const p = d.data(); return { parcelId: d.id, status: p.status, createdAt: ms(p.createdAt), to: p.dropoff?.label || p.dropoff?.neighbourhood,
    receiver: p.receiver?.name, priceNgwee: p.courier?.customerPriceNgwee ?? null, paymentStatus: p.paymentStatus, trackingUrl: p.trackingToken ? `${base}${p.trackingToken}` : null,
    receiptRef: p.paidRef ?? null }; }) };
});

/** Customer support / delivery issue to the courier (the courier answers in its dashboard). */
export const portal_customerSupport = onCall(async (req) => {
  const { uid, orgId, cid, cust } = await requireCustomer(req);
  const message = str(req.data?.message, "message", 1000);
  const parcelId = typeof req.data?.parcelId === "string" ? req.data.parcelId : null;
  if (parcelId) { const p = (await db.doc(`parcels/${parcelId}`).get()).data(); if (!p || p.courier?.customerId !== cid) throw new HttpsError("not-found", "Shipment not found."); }
  const ref = await db.collection("courierTickets").add({ orgId, customerId: cid, customerName: cust.name, uid, parcelId, message, status: "open", replies: [], createdAt: FieldValue.serverTimestamp() });
  return { ticketId: ref.id };
});

export const courier_tickets = onCall(async (req) => {
  const { uid, orgId } = await requireCourier(req, "customers.manage");
  if (req.data?.ticketId && req.data?.reply) {
    const ref = db.doc(`courierTickets/${str(req.data.ticketId, "ticket", 40)}`), t = (await ref.get()).data();
    if (!t || t.orgId !== orgId) throw new HttpsError("not-found", "Ticket not found.");
    await ref.update({ replies: FieldValue.arrayUnion({ by: uid, text: String(req.data.reply).slice(0, 1000), at: Timestamp.now() }), status: req.data?.close ? "closed" : "answered" });
    await notify(t.uid, "Reply from your courier", String(req.data.reply).slice(0, 140), "COURIER_TICKET").catch(() => undefined);
  }
  const snap = await db.collection("courierTickets").where("orgId", "==", orgId).orderBy("createdAt", "desc").limit(200).get();
  return { tickets: snap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), replies: (d.get("replies") ?? []).map((r: any) => ({ ...r, at: ms(r.at) })) })) };
});

/* ---------------------------------------------------------------- courier margin on delivery */

/** When a customer-paid courier shipment is delivered, the courier's margin is released and paid to its wallet (once). */
export const onCourierShipmentUpdate = onDocumentUpdated({ document: "parcels/{id}", database: DB_ID, secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (e) => {
  const a = e.data?.after.data();
  if (!a?.courier || !(a.fees?.courierMarginNgwee > 0) || !["DELIVERED", "COMPLETED"].includes(a.status) || a.courierMarginReleasedAt) return;
  const id = e.params.id;
  const released = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(db.doc(`parcels/${id}`))).data();
    if (!cur || cur.courierMarginReleasedAt || cur.escrowStatus === "REFUNDED") return false;
    tx.update(db.doc(`parcels/${id}`), { courierMarginReleasedAt: FieldValue.serverTimestamp() });
    writeLedger(tx, { kind: "parcel", orderId: id, type: "RELEASED", leg: "courier_margin", party: "courier", partyUid: `org:${cur.courier.orgId}`, amountNgwee: cur.fees.courierMarginNgwee, note: "courier margin on delivery" });
    return true;
  });
  if (!released) return;
  const org = (await db.doc(`orgs/${a.courier.orgId}`).get()).data();
  if (!org?.payoutWallet) { logger.warn("courier margin: no payout wallet", a.courier.orgId, id); return; }
  const { disburse } = await import("../escrow");
  await disburse(`SELO-CRM-${id}`, "courier_margin", `org:${a.courier.orgId}`, a.fees.courierMarginNgwee, org.payoutWallet, id);
});
