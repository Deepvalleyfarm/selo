/** Shared by the live AI draft (ai.ts) and the drafts prepared ahead of time (prepare.ts). */
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../config";

export const MAX_BYTES = 8 * 1024 * 1024;
/** Only our own storage and image service are fetched (never an arbitrary URL from the app). */
const OWN_HOSTS = /^https:\/\/(firebasestorage\.googleapis\.com|storage\.googleapis\.com|res\.cloudinary\.com)\//;

export async function photoBytes(uid: string, src: string): Promise<Buffer> {
  if (src.startsWith(`fashion/${uid}/`) || src.startsWith(`adgen/${uid}/`) || src.startsWith(`listings/${uid}/`)) {
    const [b] = await getStorage().bucket().file(src).download().catch(() => { throw new HttpsError("not-found", "We couldn't read a photo. Upload it again."); });
    return b;
  }
  if (!OWN_HOSTS.test(src)) throw new HttpsError("invalid-argument", "Use photos from this listing or upload new ones.");
  const b = await fetch(src, { signal: AbortSignal.timeout(15_000) }).then(async (r) => (r.ok ? Buffer.from(await r.arrayBuffer()) : null)).catch(() => null);
  if (!b) throw new HttpsError("not-found", "We couldn't read a photo. Upload it again.");
  return b;
}

export async function photosFor(uid: string, sources: string[]) {
  const images = await Promise.all(sources.map((s) => photoBytes(uid, s)));
  if (images.some((b) => b.length > MAX_BYTES)) throw new HttpsError("invalid-argument", "A photo is too large (8 MB max).");
  return images;
}

export async function logRun(uid: string, kind: "analyse" | "enhance" | "prepare", listingId: string | null, ok: boolean, ms: number, error?: string, prepared = false) {
  await db.collection("fashionAiRuns").add({ uid, kind, listingId, ok, ms, prepared, error: error ?? null, at: FieldValue.serverTimestamp() }).catch(() => undefined);
}

/** Photos + prompt → the AI's JSON. Low thinking and medium image detail: describing a garment needs no long reasoning. */
export async function askAi(images: Buffer[], prompt: string, o: { timeoutMs: number; budgetMs: number; retries: number }): Promise<unknown> {
  const { generate } = await import("../gemini");
  const contents = [{ role: "user", parts: [...images.map((b) => ({ inlineData: { mimeType: "image/jpeg", data: b.toString("base64") } })), { text: prompt }] }];
  const base = { responseMimeType: "application/json", httpOptions: { timeout: o.timeoutMs } };
  // "LOW", not "MINIMAL": gemini-3.8-flash refuses MINIMAL.
  const fast = { ...base, thinkingConfig: { thinkingLevel: "LOW" }, mediaResolution: "MEDIA_RESOLUTION_MEDIUM" };
  const r = await generate({ config: fast as any, contents }, { retries: o.retries, budgetMs: o.budgetMs }).catch((e) => {
    // A model configured later may not know these settings: ask again without them rather than fail.
    if (!/INVALID_ARGUMENT|\b400\b/.test(String(e?.message ?? e)) || !/thinking|media.?resolution/i.test(String(e?.message ?? e))) throw e;
    return generate({ config: base, contents }, { retries: o.retries, budgetMs: o.budgetMs });
  });
  try { return JSON.parse(r.text ?? "{}"); } catch { throw new HttpsError("unavailable", "The AI returned something unexpected. Try again."); }
}
