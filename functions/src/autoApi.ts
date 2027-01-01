/**
 * Automotive callables behind three deployed functions (Cloud Run quota: each deployed function is its own service).
 *
 *   auto_api        { fn: "hire_…" | "svc_…" | "ev_…", data }   → the app's car hire, services and EV calls
 *   admin_auto_api  { fn: "admin_hire_…" | "admin_svc_…" | "admin_ev_…" | "admin_auto_reconcileAll" | "admin_auto_commission(Save)", data } → back office
 *   scheduled_automotive (every 10 minutes)                      → expiry, overdue, auto-settlement, track purge,
 *                                                                  service jobs; compliance once a day (06:xx Lusaka)
 *
 * Each handler is unchanged and still does its own auth, role and validation checks; the router only picks it by
 * name from an allow-list built from the module exports (unknown names are refused).
 */
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "./activity";
import { DELIVERY_CODE_SECRET, GEMINI_API_KEY, LIPILA_API_KEY, SMS_SECRETS } from "./config";
import * as Hire from "./hire";
import * as Svc from "./svc";
import * as Ev from "./ev";
import * as Commission from "./auto/commission";

type Callable = { run: (req: any) => Promise<unknown> | unknown; __endpoint?: { callableTrigger?: unknown } };
const all: Record<string, unknown> = { ...Hire, ...Svc, ...Ev, ...Commission };
const pick = (re: RegExp) => Object.fromEntries(Object.entries(all).filter(([k, v]) => re.test(k) && typeof (v as Callable)?.run === "function" && (v as Callable).__endpoint?.callableTrigger)) as Record<string, Callable>;
export const USER_FNS = pick(/^(hire|svc|ev)_/);
export const ADMIN_FNS = pick(/^admin_(hire|svc|ev)_|^admin_auto_(reconcileAll|commission|commissionSave)$/);

/**
 * Region: us-central1 is at its Cloud Run quota for this project (it also hosts Mabala), so these run in europe-west1
 * with few instances. The app and back office call them in this region; Firestore, Storage and payments are shared.
 */
export const AUTO_REGION = "europe-west1";
const OPTS = { region: AUTO_REGION, maxInstances: 5, secrets: [...SMS_SECRETS, LIPILA_API_KEY, DELIVERY_CODE_SECRET, GEMINI_API_KEY], timeoutSeconds: 300, memory: "512MiB" as const };
function route(table: Record<string, Callable>) {
  return async (req: any) => {
    const name = String(req.data?.fn ?? "");
    const fn = table[name];
    if (!fn) throw new HttpsError("not-found", "Unknown action.");
    const data = req.data?.data && typeof req.data.data === "object" ? req.data.data : {};
    return fn.run({ ...req, data });
  };
}
export const auto_api = onCall(OPTS, route(USER_FNS));
export const admin_auto_api = onCall(OPTS, route(ADMIN_FNS));

export const scheduled_automotive = onSchedule({ region: AUTO_REGION, maxInstances: 1, schedule: "every 10 minutes", timeoutSeconds: 540, secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => {
  const steps: [string, () => Promise<unknown>][] = [
    ["hire expiry", () => Hire.expireHire()], ["hire subscriptions", () => Hire.sweepSubscriptions()], ["hire operations", () => Hire.hireOpsTick()],
    ["track purge", () => Hire.purgeTracks()], ["service jobs", () => Svc.svcTick()],
  ];
  const lusaka = new Date(Date.now() + 2 * 3_600_000); // Africa/Lusaka is UTC+2 all year
  if (lusaka.getUTCHours() === 6 && lusaka.getUTCMinutes() < 10) steps.push(["compliance", () => Hire.complianceSweep()]);
  for (const [name, f] of steps) await f().catch((e) => logger.error(`automotive ${name} failed`, { e: String(e) }));
});
