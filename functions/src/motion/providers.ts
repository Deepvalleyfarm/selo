/**
 * Motion Studio providers (server only; keys in Secret Manager, shared with Listing Studio):
 *   Gemini (vision)   – product brief: what it is, copy, lifestyle scene ideas, suggested effects/camera
 *   Gemini (image)    – background change / lifestyle restyle of a still, keeping the product identical
 *   Runway            – image-to-video (camera moves + effects) and video-to-video (new background / effects on a video)
 *   Cloudinary        – stable hosting of sources and results (via studio/providers)
 * Model names are params so a provider's model change needs no code.
 */
import { fit, keepTrue } from "../truth";
import { defineString } from "firebase-functions/params";
import { RUNWAY_API_KEY } from "../studio/providers";
import type { Brief } from "./core";

const MOTION_IMAGE_MODEL = defineString("MOTION_IMAGE_MODEL", { default: "gemini-2.5-flash-image" });
const MOTION_IMAGE_FALLBACKS = defineString("MOTION_IMAGE_FALLBACKS", { default: "gemini-3-pro-image-preview" });
const RUNWAY_MOTION_MODEL = defineString("RUNWAY_MOTION_MODEL", { default: "gen4.5" });
const RUNWAY_V2V_MODEL = defineString("RUNWAY_V2V_MODEL", { default: "gen4_aleph" });

const v = (p: { value(): string }, env: string, def = "") => { try { return p.value() || process.env[env] || def; } catch { return process.env[env] || def; } };
let http: typeof fetch = (...a) => fetch(...a);
export function _setMotionTransport(f: typeof fetch) { http = f; }

async function call(url: string, init: RequestInit, ms = 60_000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { return await http(url, { ...init, signal: ctl.signal }); } finally { clearTimeout(t); }
}
async function json(r: Response, what: string) {
  const b = await r.json().catch(() => ({})) as any;
  if (!r.ok) throw new Error(`${what} failed (HTTP ${r.status}): ${String(b?.error?.message ?? b?.error ?? b?.message ?? "").slice(0, 200)}`);
  return b;
}

/** Downloads a public https image/video (no internal hosts), with a size cap. */
export async function fetchMedia(url: string, maxBytes = 60 * 1024 * 1024): Promise<{ data: Buffer; type: string }> {
  const u = new URL(url);
  if (u.protocol !== "https:" || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(u.hostname) || u.hostname.endsWith(".internal")) throw new Error("Media must be a public https link.");
  const r = await call(url, { method: "GET" }, 120_000);
  if (!r.ok) throw new Error(`Couldn't download media (HTTP ${r.status}).`);
  const len = Number(r.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new Error("That file is too large.");
  const data = Buffer.from(await r.arrayBuffer());
  if (data.length > maxBytes) throw new Error("That file is too large.");
  return { data, type: (r.headers.get("content-type") ?? "").split(";")[0] || "application/octet-stream" };
}

/* ------------------------------------------------------------------ Gemini */

const parseJson = (t: string) => { const m = /\{[\s\S]*\}/.exec(t); try { return m ? JSON.parse(m[0]) : {}; } catch { return {}; } };

/** Product brief from the first photo (or a video's poster) + the seller's words. */
export async function productBrief(image: { data: Buffer; type: string } | null, context: { title?: string; description?: string; category?: string }): Promise<Brief> {
  const { generate, BACKGROUND_BUDGET_MS } = await import("../gemini");
  const prompt = `You are an advertising creative director for an African marketplace (Zambia). Look at the product${image ? " in the image" : ""}.
Title: ${context.title ?? ""}. Category: ${context.category ?? ""}. Notes: ${String(context.description ?? "").slice(0, 400)}.
Reply with JSON only: {"product": short product name, "category": one word, "headline": max 4 punchy words, "subheadline": max 6 words,
"cta": max 6 words call to action, "voiceover": 2 short upbeat sentences (max 30 words) to read over a 10-second ad,
"posterHasText": true if the image already contains printed advert text or a designed poster,
"lifestyleScenes": 2 short settings where a customer would use it (e.g. "family dinner table at home"),
"suggestedEffects": up to 3 of [flames, embers, smoke, steam, sizzle, ingredients, splash, droplets, ice, bokeh, light_leaks, lens_flare, god_rays, neon, confetti, petals, leaves, glitter, rain],
"suggestedCamera": one of [dolly_in, dolly_out, push_in, arc_left, arc_right, orbit, crane_up, crane_down, float, handheld],
"hashtags": 4 hashtags without #}
Never invent prices, discounts, free items, brands, materials, warranties, stock levels or health claims: use only the title, notes and what the image plainly shows.`;
  const parts: any[] = [{ text: prompt }];
  if (image) parts.unshift({ inlineData: { mimeType: image.type.startsWith("image/") ? image.type : "image/jpeg", data: image.data.toString("base64") } });
  const r = await generate({ contents: [{ role: "user", parts }], config: { temperature: 0.7 } as any }, { budgetMs: BACKGROUND_BUDGET_MS });
  const j = parseJson((r as any).text ?? "");
  const s = (x: unknown, n: number) => (typeof x === "string" ? fit(x, n) : undefined);
  // Words shown or spoken in the ad: a claim the listing doesn't make is left out.
  const facts = { said: `${context.title ?? ""} . ${context.category ?? ""} . ${context.description ?? ""}` };
  const t = (x: unknown, n: number) => { const k = typeof x === "string" ? fit(keepTrue(x, facts), n) : ""; return k || undefined; };
  return { product: s(j.product, 60), category: s(j.category, 30), headline: t(j.headline, 40), subheadline: t(j.subheadline, 60), cta: t(j.cta, 40),
    voiceover: t(j.voiceover, 240), posterHasText: j.posterHasText === true,
    lifestyleScenes: Array.isArray(j.lifestyleScenes) ? j.lifestyleScenes.map((x: unknown) => s(x, 80)).filter(Boolean).slice(0, 2) as string[] : [],
    suggestedEffects: Array.isArray(j.suggestedEffects) ? j.suggestedEffects.filter((x: unknown) => typeof x === "string").slice(0, 3) : [],
    suggestedCamera: s(j.suggestedCamera, 20), hashtags: Array.isArray(j.hashtags) ? j.hashtags.map((x: unknown) => s(x, 30)).filter(Boolean).slice(0, 6) as string[] : [] };
}

/** Background change / lifestyle shot of a still: returns a PNG/JPEG, or throws. */
type Restyle = (image: { data: Buffer; type: string }, prompt: string) => Promise<{ data: Buffer; type: string }>;
let restyleOverride: Restyle | null = null;
/** Test hook: replace the image model (emulator tests have no Gemini key). */
export function _setRestyleImage(f: Restyle | null) { restyleOverride = f; }

export async function restyleImage(image: { data: Buffer; type: string }, prompt: string): Promise<{ data: Buffer; type: string }> {
  if (restyleOverride) return restyleOverride(image, prompt);
  const { generate, BACKGROUND_BUDGET_MS } = await import("../gemini");
  const model = v(MOTION_IMAGE_MODEL, "MOTION_IMAGE_MODEL", "gemini-2.5-flash-image");
  const fallbacks = v(MOTION_IMAGE_FALLBACKS, "MOTION_IMAGE_FALLBACKS", "").split(",").map((x) => x.trim()).filter(Boolean);
  const r = await generate({ contents: [{ role: "user", parts: [{ inlineData: { mimeType: image.type.startsWith("image/") ? image.type : "image/jpeg", data: image.data.toString("base64") } }, { text: prompt }] }],
    config: { responseModalities: ["IMAGE", "TEXT"] } as any }, { model, fallbacks, retries: 1, budgetMs: BACKGROUND_BUDGET_MS });
  const parts = ((r as any).candidates?.[0]?.content?.parts ?? []) as any[];
  const img = parts.find((p) => p.inlineData?.data);
  if (!img) throw new Error("The image model returned no picture.");
  return { data: Buffer.from(img.inlineData.data, "base64"), type: img.inlineData.mimeType ?? "image/png" };
}

/* ------------------------------------------------------------------ Runway */

const RUNWAY = "https://api.dev.runwayml.com/v1";
const key = () => v(RUNWAY_API_KEY, "RUNWAYML_API_SECRET");
const headers = () => ({ Authorization: `Bearer ${key()}`, "X-Runway-Version": "2024-11-06", "Content-Type": "application/json" });

export async function runwayImageToVideo(imageUrl: string, prompt: string, ratio: string, seconds: 5 | 10): Promise<string> {
  if (!key()) throw new Error("RUNWAY_API_KEY is not configured");
  const r = await json(await call(`${RUNWAY}/image_to_video`, { method: "POST", headers: headers(),
    body: JSON.stringify({ model: v(RUNWAY_MOTION_MODEL, "RUNWAY_MOTION_MODEL", "gen4.5"), promptImage: imageUrl, promptText: prompt.slice(0, 950), ratio, duration: seconds }) }), "Runway image-to-video");
  return String(r.id);
}

/** New background / effects on a real video (keeps the subject's motion). */
export async function runwayVideoToVideo(videoUrl: string, prompt: string, ratio: string): Promise<string> {
  if (!key()) throw new Error("RUNWAY_API_KEY is not configured");
  const r = await json(await call(`${RUNWAY}/video_to_video`, { method: "POST", headers: headers(),
    body: JSON.stringify({ model: v(RUNWAY_V2V_MODEL, "RUNWAY_V2V_MODEL", "gen4_aleph"), videoUri: videoUrl, promptText: prompt.slice(0, 950), ratio }) }), "Runway video-to-video");
  return String(r.id);
}

export async function runwayTaskStatus(id: string): Promise<{ status: string; output?: string[]; failure?: string }> {
  const r = await json(await call(`${RUNWAY}/tasks/${encodeURIComponent(id)}`, { method: "GET", headers: headers() }), "Runway task");
  return { status: String(r.status), output: r.output, failure: r.failure ?? r.failureCode };
}
