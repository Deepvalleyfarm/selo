/**
 * Server-side SMS templates. Apps never send a message body: they name an event and pass the variables.
 * Selonachipa and Mabala templates live side by side; each application only uses its own.
 */
import { smsName, smsSafe } from "../smsala/text";

/** A name or detail inside a message: an emoji in a shop name must not stop an order update or a code. */
const clip = (s: unknown, n = 40) => smsSafe(s).replace(/\s+/g, " ").trim().slice(0, n);

export const SMS_TEMPLATES = {
  PARCEL_COLLECTED: (riderName: string, trackingId: string, trackUrl?: string) =>
    `Hi! Your parcel (${clip(trackingId, 20)}) has been collected by ${clip(riderName)} and is on its way. Track on Selonachipa${trackUrl ? `: ${trackUrl}` : "."}`,
  PARCEL_DELIVERED: (trackingId: string) =>
    `Your parcel (${clip(trackingId, 20)}) has been delivered. Thank you for using Selonachipa!`,
  ORDER_CONFIRMED: (orderId: string, sellerName: string) =>
    `Your order #${clip(orderId, 20)} from ${clip(sellerName)} has been confirmed on Selonachipa.`,
  RIDER_ASSIGNED: (riderName: string, phone: string) =>
    `A rider has been assigned to your order. ${clip(riderName)} will contact you on ${clip(phone, 16)}.`,
  RESTAURANT_ALERT: (title: string, body: string) => `SeloNaChipa: ${clip(title, 60)}. ${clip(body, 200)}`,
  KITCHEN_WAITING: (orderId: string, minutes: number) =>
    `SeloNaChipa: order ${clip(orderId, 20)} has waited ${Math.max(1, Math.round(minutes))} min for acceptance. Open your restaurant headquarters now or it will be cancelled.`,
  ORDER_READY_FOR_COLLECTION: (restaurant: string, branch: string, code: string) =>
    `SeloNaChipa: your order from ${smsName(restaurant, 35)} is ready at ${smsName(branch, 35)}. Show pickup code ${clip(code, 6)} at the counter.`,
  ORDER_RESTAURANT_REJECTED: (restaurant: string, reason: string) =>
    `${clip(restaurant)} couldn't take your order (${clip(reason, 60)}). Your full payment is being refunded.`,
  ACCOUNT_CREATED: (name: string) =>
    `Welcome to Selonachipa, ${clip(name, 30)}! Your account is active. Start shopping or selling today.`,
  MABALA_WELCOME: (farmName: string) =>
    `Welcome to Mabala, ${clip(farmName)}! Your farm management account is ready at mabala.cloud.`,
  // Delivery confirmation (Parcels v2): contains a secret, so its body is redacted in sms_logs.
  DELIVERY_CODE: (code: string, what: string, minutes: number) =>
    `Your Selonachipa delivery code for ${clip(what, 30)} is ${code}. Only give it to the rider once you have your item. It expires in ${minutes} minutes.`,
  DELIVERY_NOTICE: (text: string) => clip(text, 300),
  // Opt-in pickup notifications (K1.50, or free with an SMS coupon). Wording as specified by the business.
  ORDER_PICKED_UP: (sellerName: string, riderName: string, eta: string) =>
    `Your order has been picked from ${clip(sellerName)} by ${clip(riderName)} who picked the order and it's on its way to you. The rider should arrive at approximately ${clip(eta, 20)}.`,
  PARCEL_PICKED_UP: (senderName: string, riderName: string, eta: string) =>
    `Your parcel from ${clip(senderName)} has been picked up by ${clip(riderName)} and is on its way to you. Estimated delivery time: ${clip(eta, 20)}.`,
  SMS_COUPON: (code: string, amount: string, expiry: string) =>
    `Sorry, your Selonachipa pickup SMS didn't go through. Here is coupon ${clip(code, 16)} worth ${clip(amount, 12)}: your next pickup SMS is free. Use it at checkout by ${clip(expiry, 12)}.`,
  SMS_COUPON_REMINDER: (code: string, expiry: string) =>
    `Reminder: your Selonachipa coupon ${clip(code, 16)} expires on ${clip(expiry, 12)}. Place an order and use it at checkout for a free pickup SMS.`,
} as const;
export type SmsTemplate = keyof typeof SMS_TEMPLATES;

/** Events whose bodies contain secrets; sms_logs stores them with digits masked. */
export const SENSITIVE_EVENTS = new Set<string>(["DELIVERY_CODE", "OTP_REQUESTED", "ORDER_READY_FOR_COLLECTION",
  "GUARDIAN_CONTACT_CODE", "HUB_COLLECTION", "auto_handover_code", "property_release_code", "TRIP_BOOKED_FOR_YOU"]);
export const redactBody = (text: string) => text.replace(/\d{4,}/g, (m) => "•".repeat(m.length));
