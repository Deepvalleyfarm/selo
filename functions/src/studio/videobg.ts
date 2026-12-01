/**
 * Video background (server side): the seller's video arrives here as a transparent cut-out from Replicate (Bria,
 * VP9 with alpha). ffmpeg puts it over the chosen colour, a blur of the original, or one of the 12 scenes, keeping
 * the seller's own sound. A sample of the mask is checked first; a cut-out that missed the product keeps the original.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegPath from "ffmpeg-static";
import { alphaCoverage, alphaSampleArgs, maskUsable, scenePng, videoBackgroundArgs, type StudioBackground } from "./edit";

function ffmpeg(args: string[], timeoutMs = 420_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error("ffmpeg is not available"));
    const p = spawn(ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = []; let err = "";
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-600); });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg exited ${code}: ${err.trim().slice(-300)}`)); });
  });
}

async function download(url: string, path: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!r.ok) throw new Error(`download failed (HTTP ${r.status})`);
  await writeFile(path, Buffer.from(await r.arrayBuffer()));
}

/** Returns the finished MP4, or null (with the measured coverage) when the cut-out isn't trustworthy. */
export async function compositeVideoBackground(sourceUrl: string, cutoutUrl: string, bg: StudioBackground): Promise<{ file: Buffer | null; coverage: number }> {
  const dir = await mkdtemp(join(tmpdir(), "vbg-"));
  try {
    const source = join(dir, "source.mp4"), cutout = join(dir, "cutout.webm"), out = join(dir, "out.mp4"), scene = join(dir, "scene.png");
    await Promise.all([download(sourceUrl, source), download(cutoutUrl, cutout)]);
    // Two samples (early and a few seconds in): a model that returned no alpha reads as ~100% and is rejected.
    const samples: number[] = [];
    for (const at of [0.5, 3]) { const g = await ffmpeg(alphaSampleArgs(cutout, at), 60_000).catch(() => Buffer.alloc(0)); if (g.length) samples.push(alphaCoverage(g)); }
    const coverage = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
    if (!maskUsable(coverage)) return { file: null, coverage };
    if (bg.kind === "scene") await writeFile(scene, scenePng(bg.id));
    await ffmpeg(videoBackgroundArgs(bg, { source, cutout, scene, out }));
    return { file: await readFile(out), coverage };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
