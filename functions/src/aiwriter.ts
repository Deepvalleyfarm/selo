/**
 * One way to ask the AI for copy: the answer is read tolerantly, checked by the caller, and written again once with the
 * mistakes pointed out if a check fails. The caller then decides what to do with anything still wrong.
 */
import { logger } from "firebase-functions/v2";
import { parseModelJson } from "./truth";

export type Part = { inlineData?: { mimeType: string; data: string }; text?: string };
export type Generate = (params: any, opts?: { retries?: number; budgetMs?: number }) => Promise<{ text?: string }>;

export async function writeChecked(o: { feature: string; parts: Part[]; prompt: string; check?: (answer: any) => string[]; temperature?: number; budgetMs?: number; generate?: Generate }): Promise<{ answer: any; problems: string[]; tries: number }> {
  const generate = o.generate ?? ((await import("./gemini")).generate as unknown as Generate);
  const end = Date.now() + (o.budgetMs ?? 40_000);
  const ask = async (prompt: string) => (await generate({ contents: [{ role: "user", parts: [...o.parts, { text: prompt }] }], config: { responseMimeType: "application/json", temperature: o.temperature ?? 0.4 } },
    { budgetMs: end - Date.now() })).text;
  let text = await ask(o.prompt), answer: any = null, problems: string[];
  const read = (t: string | undefined) => { try { const j = parseModelJson(t); return { j, p: o.check?.(j) ?? [] }; } catch { return { j: null, p: ["The answer wasn't valid JSON."] }; } };
  ({ j: answer, p: problems } = read(text));
  if (!problems.length) return { answer, problems, tries: 1 };
  // A second try only when there's time for it: a person is waiting.
  if (end - Date.now() > 8_000) {
    const again = await ask(`${o.prompt}\n\nYour last answer broke the rules:\n${problems.slice(0, 12).map((x) => `- ${x}`).join("\n")}\nLast answer: ${String(text ?? "").slice(0, 3000)}\nWrite the whole JSON again with every one of these put right. Leave a fact out rather than guess it.`)
      .catch((e) => { logger.info("ai second try failed", { feature: o.feature, e: String((e as Error)?.message ?? e).slice(0, 160) }); return null; });
    if (again !== null) { const r = read(again); if (r.j && (!answer || r.p.length <= problems.length)) { answer = r.j; problems = r.p; } }
  }
  if (!answer) throw new Error("The AI's answer couldn't be read.");
  if (problems.length) logger.info("ai copy still has problems", { feature: o.feature, problems: problems.slice(0, 6) });
  return { answer, problems, tries: 2 };
}
