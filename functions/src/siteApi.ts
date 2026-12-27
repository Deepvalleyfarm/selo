/**
 * selonachipa.com landing page API (site_api { fn, data }): public partner applications and the back office decision on
 * them. Runs in europe-west1 because us-central1 is at its Cloud Run quota for this project. Public functions need no
 * account (App Check isn't enforced so the website works in every browser); they are rate-limited per IP and email.
 */
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { LIPILA_API_KEY, SMS_SECRETS } from "./config";
import { SITE_FNS } from "./site/partnerSite";
import { PARTNER_FNS } from "./franchise/partnerManage";
import { FLOW_FNS } from "./site/partnerFlow";

/** Also the partner portal's customer management (partner_manage_*): signed-in partner staff only, checked in each handler. */
const FNS = { ...SITE_FNS, ...FLOW_FNS, ...PARTNER_FNS };

export const site_api = onCall({ region: "europe-west1", maxInstances: 5, secrets: [...SMS_SECRETS, LIPILA_API_KEY], timeoutSeconds: 180, memory: "512MiB", enforceAppCheck: false, cors: true }, async (req) => {
  const fn = FNS[String(req.data?.fn ?? "")];
  if (!fn) throw new HttpsError("not-found", "Unknown action.");
  const data = req.data?.data && typeof req.data.data === "object" ? req.data.data : {};
  return fn({ ...req, data } as any);
});
