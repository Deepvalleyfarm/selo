/**
 * The Ad Studio router: colour and size previews for fashion and Motion Studio choices, as one callable
 * (ads_api { fn, data }). It runs in europe-west1 because us-central1 is at its Cloud Run quota for this project
 * (it also hosts Mabala); Firestore, Storage and the motion job worker are shared, so nothing else changes.
 */
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { SMS_SECRETS } from "./config";
import { CLOUDINARY_URL } from "./studio/providers";
import { ADS_FNS } from "./fashion/previewApi";

export const ADS_REGION = "europe-west1";

export const ads_api = onCall({ region: ADS_REGION, maxInstances: 5, secrets: [...SMS_SECRETS, CLOUDINARY_URL], timeoutSeconds: 120, memory: "512MiB" }, async (req) => {
  const name = String(req.data?.fn ?? "");
  const fn = ADS_FNS[name];
  if (!fn) throw new HttpsError("not-found", "Unknown action.");
  const data = req.data?.data && typeof req.data.data === "object" ? req.data.data : {};
  return fn({ ...req, data } as any);
});
