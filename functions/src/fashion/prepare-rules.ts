/**
 * Fashion Creation Studio — drafts prepared ahead of time (pure, unit-tested).
 *
 * Writing a draft from photos takes the AI several seconds, too long to wait on after a tap. So the draft, with one
 * version for each quick prompt in the app, is written when the listing gets its photos and only looked up on the tap.
 */
import { createHash } from "node:crypto";
import { cleanFashionDraft, fashionPrompt, fillDraft, type FashionDraft } from "./ai-rules";

/** The quick prompts in the app (FashionStudio.PROMPTS in Fashion.kt). A reworded prompt simply runs live. */
export const QUICK_PROMPTS = ["Create a premium advertisement", "Make it look like a professional fashion catalogue",
  "Promotional advert with a 15% discount", "Short, fun post for TikTok"];
export const MAX_PHOTOS = 4;
/** Asking again within this time means "write me a different one", so it runs live instead of repeating the draft. */
export const REPEAT_MS = 10 * 60_000;

const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** The photos the studio preselects: the main photo, then the others, up to 4. */
export function listingPhotos(l: any): string[] {
  return [l?.thumbUrl, ...(Array.isArray(l?.photoUrls) ? l.photoUrls : [])]
    .filter((x: unknown): x is string => typeof x === "string" && !!x.trim()).filter((x, i, a) => a.indexOf(x) === i).slice(0, MAX_PHOTOS);
}
/** Same photos in any order → same key. Any added, removed or replaced photo makes a new key. */
export const photosKey = (photos: string[]) => createHash("sha256").update(JSON.stringify([...new Set(photos)].sort())).digest("hex").slice(0, 32);

/** "base" with no instruction, "p0".."p3" for a quick prompt, null when the seller wrote their own. */
export function versionFor(instruction: unknown): string | null {
  const i = norm(instruction);
  if (!i) return "base";
  const n = QUICK_PROMPTS.findIndex((p) => norm(p) === i);
  return n < 0 ? null : `p${n}`;
}

export const canPrepare = (l: any) => !!l && l.category === "Fashion" && !l.origin && !!l.sellerUid
  && !["deleted", "removed", "archived", "sold"].includes(String(l.status)) && listingPhotos(l).length > 0;

export function preparePrompt(o: { audience?: string | null; productType?: string | null; title?: string | null; shop?: string | null }) {
  return `${fashionPrompt(o)}
Also add "versions" to the same JSON object: the copy rewritten for each instruction below, under the same strict rules. The discount belongs ONLY in the version whose instruction states it.
${QUICK_PROMPTS.map((p, i) => `p${i}: "${p}"`).join("\n")}
"versions": {"p0": {"title": "", "description": "", "whatsapp": "", "facebook": "", "tiktok": ""}, "p1": {…same keys}, "p2": {…}, "p3": {…}}`;
}

const COPY = ["title", "description", "whatsapp", "facebook", "tiktok"] as const;
/** Cleaned drafts by version. A version the AI left incomplete is skipped, so that prompt runs live. */
export function preparedDrafts(raw: any, title = ""): Record<string, FashionDraft> {
  if (!raw || typeof raw !== "object" || typeof raw.title !== "string" || typeof raw.description !== "string") return {};
  const out: Record<string, FashionDraft> = { base: cleanFashionDraft(raw, title) };
  QUICK_PROMPTS.forEach((said, i) => {
    const v = raw.versions?.[`p${i}`];
    if (COPY.every((k) => typeof v?.[k] === "string" && v[k].trim())) out[`p${i}`] = cleanFashionDraft({ ...raw, ...Object.fromEntries(COPY.map((k) => [k, v[k]])) }, title, said);
  });
  return Object.fromEntries(Object.entries(out).map(([k, d]) => [k, fillDraft(d)]));
}

/** The prepared draft that answers this request exactly, or null when it has to be written live. */
export function pickPrepared(doc: any, o: { photos: string[]; instruction?: unknown; audience?: unknown; productType?: unknown }, now = Date.now()): { version: string; draft: FashionDraft } | null {
  const version = versionFor(o.instruction);
  if (!doc || doc.status !== "ready" || !version || doc.key !== photosKey(o.photos)) return null;
  if (now - Number(doc.served?.[version] ?? 0) < REPEAT_MS) return null;
  let draft: FashionDraft | undefined;
  try { draft = JSON.parse(doc.drafts)[version]; } catch { return null; }
  if (!draft) return null;
  // Text written for women's dresses must not be shown for a men's shirt.
  if (norm(o.audience) && norm(o.audience) !== norm(draft.audience)) return null;
  if (norm(o.productType) && norm(o.productType) !== norm(draft.productType)) return null;
  return { version, draft };
}
