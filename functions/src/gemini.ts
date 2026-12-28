/**
 * One way to call Gemini for every feature (listing auto-fill, ad generator, Listing Studio scripts, restaurant assistant).
 * - Model from GEMINI_MODEL (default gemini-3.8-flash).
 * - If Google retires a model ("no longer available … use models/<new>"), the replacement it names is used at once and
 *   remembered for this server instance, so features keep working until the config is updated.
 * - Overloaded / rate-limited / network errors are retried with back-off.
 * - Everything together (tries and pauses) ends within `budgetMs`. The default fits a person waiting on a button: most
 *   callables are cut off at 60 s, after which the app could only show a spinner. Background jobs pass a longer one.
 */
import { GoogleGenAI } from "@google/genai";
import { logger } from "firebase-functions/v2";
import { GEMINI_API_KEY, GEMINI_MODEL } from "./config";

type Params = Omit<Parameters<GoogleGenAI["models"]["generateContent"]>[0], "model">;
let replacement: string | null = null;

const msg = (e: unknown) => String((e as Error)?.message ?? e);
export const isTransient = (e: unknown) => /\b(429|500|502|503|504)\b|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED|deadline|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up/i.test(msg(e));
export const isRetired = (e: unknown) => /\b404\b|NOT_FOUND|no longer available|not found for API version|is not supported/i.test(msg(e));
/** The model Google tells us to use instead, e.g. "…use models/gemini-3.8-flash for…" → "gemini-3.8-flash". */
export const suggestedModel = (e: unknown) => /use (?:models\/)?(gemini-[a-z0-9.\-]+)/i.exec(msg(e))?.[1]?.replace(/[.\-]+$/, "") ?? null;

export function configuredModel() { try { return GEMINI_MODEL.value() || "gemini-3.8-flash"; } catch { return "gemini-3.8-flash"; } }

/** Rejects after [ms] whatever the client library does. */
async function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try { return await Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error("AI request timed out")), ms); })]); }
  finally { clearTimeout(t); }
}

export const BACKGROUND_BUDGET_MS = 180_000;
export async function generate(params: Params, opts: { retries?: number; model?: string; fallbacks?: string[]; budgetMs?: number } = {}) {
  const deadline = Date.now() + (opts.budgetMs ?? 45_000);
  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
  const tried = new Set<string>();
  // A specific model (e.g. an image model) keeps its own fallback chain and never changes the shared text model.
  const own = !!opts.model;
  let model = opts.model ?? replacement ?? configuredModel();
  let last: unknown = null;
  for (let hop = 0; hop < 4; hop++) {
    tried.add(model);
    for (let attempt = 0; attempt <= (opts.retries ?? 2); attempt++) {
      const left = deadline - Date.now();
      if (left < 1000) throw last ?? new Error("AI request timed out");
      const timeout = Math.min(left, params.config?.httpOptions?.timeout ?? left);
      try { return await within(timeout, ai.models.generateContent({ ...params, model, config: { ...params.config, httpOptions: { ...params.config?.httpOptions, timeout } } })); }
      catch (e) {
        last = e;
        if (isRetired(e)) break;
        if (!isTransient(e)) throw e;
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
    if (!isRetired(last)) break;
    const next = suggestedModel(last) ?? (own ? opts.fallbacks ?? [] : ["gemini-3.8-flash", "gemini-flash-latest"]).find((m) => !tried.has(m));
    if (!next || tried.has(next)) break;
    logger.warn("gemini model retired, switching", { from: model, to: next });
    if (!own) replacement = next;
    model = next;
  }
  throw last ?? new Error("AI request failed");
}
