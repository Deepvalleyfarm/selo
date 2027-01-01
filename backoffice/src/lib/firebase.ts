import { initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import { getFirestore, type Firestore } from "firebase/firestore";
import { getFunctions, type Functions } from "firebase/functions";
import { getDatabase, type Database } from "firebase/database";
import { getStorage, type FirebaseStorage } from "firebase/storage";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAnalytics, isSupported } from "firebase/analytics";

/** Same named database the Android app uses — this is what keeps both sides in sync. */
export const DB_ID = "ai-studio-611c950c-febe-47c1-afff-35dcb0788339";
export const REGION = "us-central1";

const env = import.meta.env;
export const isDemo = !env.VITE_FIREBASE_API_KEY;

let app: FirebaseApp | null = null;
export let auth: Auth | null = null;
export let db: Firestore | null = null;
export let fns: Functions | null = null;
export let autoFns: Functions | null = null;
export let rtdb: Database | null = null;
export let storage: FirebaseStorage | null = null;

/**
 * Each web portal keeps its own sign-in. The back office, restaurant headquarters (/merchant), business logistics
 * (/business) and developer portal (/developers) are served from the same site, and Firebase keeps one signed-in user
 * per app name per site. With one shared app, signing in to the HQ with a phone number replaced the admin's session
 * in an open back-office tab, which then signed the non-admin user out — logging the HQ out a few seconds later.
 * A separate app name per portal gives each one its own session storage.
 */
export function portalAppName(path: string): string | undefined {
  if (path.startsWith("/merchant")) return "merchant";
  if (path.startsWith("/business")) return "business";
  if (path.startsWith("/developers")) return "developers";
  if (path.startsWith("/buy")) return "buy";
  if (path.startsWith("/delete-account")) return "delete-account";
  return undefined; // back office: the default app
}

if (!isDemo) {
  const name = typeof location !== "undefined" ? portalAppName(location.pathname) : undefined;
  app = initializeApp({
    apiKey: env.VITE_FIREBASE_API_KEY, authDomain: env.VITE_FIREBASE_AUTH_DOMAIN, projectId: env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET, messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: env.VITE_FIREBASE_APP_ID, measurementId: env.VITE_FIREBASE_MEASUREMENT_ID,
    ...(env.VITE_FIREBASE_DATABASE_URL ? { databaseURL: env.VITE_FIREBASE_DATABASE_URL } : {}),
  }, ...(name ? [name] : []));
  if (env.VITE_FIREBASE_MEASUREMENT_ID) isSupported().then((ok) => { if (ok) getAnalytics(app!); });
  if (env.VITE_RECAPTCHA_ENTERPRISE_KEY) initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(env.VITE_RECAPTCHA_ENTERPRISE_KEY), isTokenAutoRefreshEnabled: true });
  auth = getAuth(app);
  db = getFirestore(app, DB_ID);
  fns = getFunctions(app, REGION);
  autoFns = getFunctions(app, "europe-west1"); // automotive functions run in their own region (functions/src/autoApi.ts)
  rtdb = env.VITE_FIREBASE_DATABASE_URL ? getDatabase(app) : null;
  storage = getStorage(app);
}
