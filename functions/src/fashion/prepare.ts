/**
 * Writes Fashion Studio drafts ahead of time, so "Create with AI" only looks one up (rules in prepare-rules.ts).
 *
 *   fashionDrafts/{listingId}   { key, status, drafts (JSON), served }   server only
 *   fashionPrepare/{uid}        "this seller opened the studio": prepares listings from before this feature
 *
 * Nothing here changes a listing. A failure only means that the studio writes the draft live.
 */
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { logger } from "firebase-functions/v2";
import { DB_ID, GEMINI_API_KEY, SMS_SECRETS, db } from "../config";
import { askAi, logRun, photosFor } from "./draft";
import { canPrepare, listingPhotos, photosKey, preparePrompt, preparedDrafts } from "./prepare-rules";
import { fashionConfig } from "./index";

const CLAIM_MS = 3 * 60_000, FAILED_MS = 60 * 60_000, OPEN_MS = 5 * 60_000, PER_OPEN = 6;

export async function prepareListing(id: string): Promise<"ready" | "skipped" | "failed"> {
  const [cfg, snap] = await Promise.all([fashionConfig(), db.doc(`listings/${id}`).get()]);
  const l = snap.data();
  if (!cfg.enabled || !l || !canPrepare(l)) return "skipped";
  const uid = String(l.sellerUid), photos = listingPhotos(l), key = photosKey(photos), ref = db.doc(`fashionDrafts/${id}`), t0 = Date.now();
  // One writer per set of photos.
  const claimed = await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (d?.key === key && (d.status === "ready" || (d.status === "preparing" && t0 - d.atMs < CLAIM_MS) || (d.status === "failed" && t0 - d.atMs < FAILED_MS))) return false;
    tx.set(ref, { uid, key, status: "preparing", atMs: t0 });
    return true;
  });
  if (!claimed) return "skipped";
  // The seller may have changed the photos meanwhile: only the current claim may write its result.
  const finish = (data: Record<string, unknown>) => db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (d?.key === key && d.atMs === t0) tx.set(ref, { uid, key, atMs: t0, ...data });
  });
  try {
    // Its own daily allowance, so preparing never uses up the seller's.
    const { adQuota } = await import("../adgen");
    if (!(await adQuota(`fashionprep_${uid}`, cfg.aiDailyLimit))) { await finish({ status: "failed" }); return "skipped"; }
    const [images, seller] = await Promise.all([photosFor(uid, photos), db.doc(`users/${uid}`).get()]);
    const raw = await askAi(images, preparePrompt({ audience: l.fashion?.audience, productType: l.fashion?.productType, title: l.title,
      shop: seller.get("storeName") ?? seller.get("fullName") }), { timeoutMs: 60_000, budgetMs: 80_000, retries: 2 });
    const drafts = preparedDrafts(raw, l.title ?? "");
    if (!drafts.base) throw new Error("The AI's draft was incomplete.");
    // Listing choices win over the AI's guess, as in the live draft.
    for (const d of Object.values(drafts)) { if (l.fashion?.audience) d.audience = l.fashion.audience; if (l.fashion?.productType) d.productType = l.fashion.productType; }
    await finish({ status: "ready", drafts: JSON.stringify(drafts), served: {} });
    await logRun(uid, "prepare", id, true, Date.now() - t0);
    return "ready";
  } catch (e) {
    await finish({ status: "failed" }).catch(() => undefined);
    await logRun(uid, "prepare", id, false, Date.now() - t0, String((e as Error)?.message ?? e).slice(0, 300));
    return "failed";
  }
}

/** Called when a seller's app loads the fashion settings (the studio does so on opening). At most once per 5 minutes. */
export async function studioOpened(uid: string) {
  const ref = db.doc(`fashionPrepare/${uid}`), now = Date.now();
  const last = Number((await ref.get()).get("atMs") ?? 0);
  if (now - last >= OPEN_MS) await ref.set({ atMs: now });
}

export async function prepareSeller(uid: string) {
  const s = await db.collection("listings").where("sellerUid", "==", uid).where("status", "==", "live").orderBy("publishedAt", "desc").limit(40).get();
  const mine = s.docs.filter((d) => canPrepare(d.data()));
  if (!mine.length) return 0;
  const have = await db.getAll(...mine.map((d) => db.doc(`fashionDrafts/${d.id}`)));
  const todo = mine.filter((d, i) => have[i].get("key") !== photosKey(listingPhotos(d.data())) || have[i].get("status") !== "ready").slice(0, PER_OPEN);
  let ready = 0;
  // Three at a time: each holds up to four photos in memory.
  for (let i = 0; i < todo.length; i += 3) ready += (await Promise.all(todo.slice(i, i + 3).map((d) => prepareListing(d.id)))).filter((r) => r === "ready").length;
  return ready;
}

// europe-west1, like ads_api: us-central1 is at its Cloud Run quota for this project. These run in the background, so
// the distance doesn't matter; fashion_analyze stays in us-central1, where the app calls it.
const OPTS = { region: "europe-west1", database: DB_ID, secrets: [...SMS_SECRETS, GEMINI_API_KEY], timeoutSeconds: 300, maxInstances: 3 };

/** A fashion listing got its photos, or they changed. Other listing edits (stock, price, views) stop at the first line. */
export const onFashionListing = onDocumentWritten({ ...OPTS, document: "listings/{id}", memory: "512MiB" }, async (e) => {
  const a = e.data?.after.data(), b = e.data?.before.data();
  if (!canPrepare(a) || (canPrepare(b) && photosKey(listingPhotos(a)) === photosKey(listingPhotos(b)))) return;
  await prepareListing(e.params.id).catch((err) => logger.warn("fashion draft not prepared", { id: e.params.id, error: String(err) }));
});

export const onFashionStudioOpen = onDocumentWritten({ ...OPTS, document: "fashionPrepare/{uid}", memory: "1GiB" }, async (e) => {
  if (e.data?.after.exists) await prepareSeller(e.params.uid).catch((err) => logger.warn("fashion drafts not prepared", { error: String(err) }));
});
