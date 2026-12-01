/**
 * Organisation webhooks (Corporate Logistics API): shipment lifecycle, payments and invoices for a corporate or
 * courier account, delivered through the Open Network's signed, retried webhook outbox to the organisation's own
 * integration (orgs/{id}.apiPartnerId). Portal and API bookings both emit, so an ERP sees every shipment.
 */
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { DB_ID, SMS_SECRETS, db } from "../config";
import { OPEN_SECRETS, shipmentEventsFor, type EventType } from "./model";
import { emit } from "./webhooks";

/** Emit an event to an organisation's integration, if it has one (production environment). */
export async function orgEmit(orgId: string, type: EventType, subject: string, data: Record<string, unknown>, version: string | number = 1) {
  const pid = (await db.doc(`orgs/${orgId}`).get()).get("apiPartnerId") as string | undefined;
  return pid ? emit(pid, "production", type, subject, data, version) : null;
}

export const onOrgParcelWrite = onDocumentWritten({ document: "parcels/{id}", database: DB_ID, secrets: [...SMS_SECRETS, ...OPEN_SECRETS] }, async (e) => {
  const b = e.data?.before?.data?.(), a = e.data?.after?.data?.();
  if (!a) return;
  const sandbox = a.env === "sandbox";
  const orgId = sandbox ? a.sandboxOrgId : a.orgId;
  if (!orgId) return;
  const events = shipmentEventsFor(b ?? null, a);
  if (!events.length) return;
  const pid = sandbox ? a.apiPartnerId : (await db.doc(`orgs/${orgId}`).get()).get("apiPartnerId");
  if (!pid) return;
  const { shipmentView } = await import("./corporate");
  for (const ev of events) await emit(pid, sandbox ? "sandbox" : "production", ev.type, e.params.id, { shipment: shipmentView(e.params.id, a) }, ev.version);
});
