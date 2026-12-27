import { signInWithCustomToken, signOut } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import { auth, autoFns, fns, isDemo } from "../lib/firebase";

/** Every action is a server call that checks the signed-in person's membership, role and scope. */
export async function call<T = any>(name: string, data: Record<string, unknown> = {}): Promise<T> {
  if (isDemo || !fns) throw new Error("The portal isn't connected to SeloNaChipa in this build.");
  try {
    // Partner customer management runs behind site_api in europe-west1 (us-central1 is at its function quota).
    if (/^partner_manage_/.test(name) && autoFns) return (await httpsCallable(autoFns, "site_api", { timeout: 120_000 })({ fn: name, data })).data as T;
    return (await httpsCallable(fns, name, { timeout: 120_000 })(data)).data as T;
  }
  catch (e: any) { throw new Error(e?.message?.replace(/^[A-Z_-]+: /, "") || "Something went wrong. Check your connection and try again."); }
}
/** Signs in, unless the account still has its temporary PIN: then the caller shows "choose your PIN" first (setOwnPin). */
export async function signIn(msisdn: string, pin: string): Promise<{ mustChangePin: true; token: string } | null> {
  const r = await call<{ token: string; mustChangePin?: boolean }>("auth_loginWithPin", { msisdn, pin, surface: "business_web" });
  if (r.mustChangePin) return { mustChangePin: true, token: r.token };
  await signInWithCustomToken(auth!, r.token);
  return null;
}
/** First sign-in with a temporary PIN: replace it, then sign in with the new PIN. */
export async function setOwnPin(msisdn: string, token: string, tempPin: string, newPin: string) {
  await signInWithCustomToken(auth!, token);
  try { await call("auth_changePin", { currentPin: tempPin, newPin }); }
  finally { await signOut(auth!); }
  await signIn(msisdn, newPin);
}
export const signOutNow = () => auth && signOut(auth);
export const K = (n?: number | null) => `K ${((n ?? 0) / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
export const WEIGHTS = ["Under 1 kg", "1–2 kg", "2–3 kg", "3–4 kg", "4–5 kg", "5–10 kg", "10–15 kg", "15–20 kg", "20–30 kg"];
export const STATUS: Record<string, string> = { PENDING_PAYMENT: "Waiting for payment", AWAITING_RIDER: "Waiting for collection", RIDER_ASSIGNED: "Rider on the way", AWAITING_PAYMENT: "Collected · awaiting payment", IN_TRANSIT: "In transit",
  AWAITING_DELIVERY_CODE: "At the destination", DELIVERED: "Delivered", COMPLETED: "Delivered", CANCELLED: "Cancelled", DELIVERY_FAILED: "Delivery failed", DISPUTED: "Under review",
  AT_ORIGIN_HUB: "At the dispatch hub", IN_TRANSIT_INTERTOWN: "Between towns", AT_DESTINATION_HUB: "At the destination hub" };
export const download = (name: string, text: string, type = "text/csv") => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + text], { type })); a.download = name; a.click(); };
export const key = () => crypto.randomUUID();

export interface Org { orgId: string; kind: "corporate" | "courier"; name: string; status: string; role: string; permissions: string[]; reviewNote: string | null }
export interface Ws { orgId: string; detail: any; perms: Set<string>; reload: () => void }
