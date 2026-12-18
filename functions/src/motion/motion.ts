/**
 * Motion Studio jobs: photos and videos → animated lifestyle ad (camera moves, effects, new backgrounds, transitions,
 * branded text, optional voiceover). One shared engine for SeloNaChipa sellers (callables) and partner platforms such
 * as Mabala (Open Network API, media/motion).
 *
 *   prepare  – sources copied to Cloudinary, Gemini brief, shot plan (text defaults from the brief where left empty)
 *   restyle  – stills get the chosen background / lifestyle scene (Gemini image), product kept identical
 *   animate  – Runway image-to-video per still (camera + effects), video-to-video for videos that need a new look
 *   wait     – polled every minute until every clip is ready (a failed clip falls back to the camera-move edit)
 *   voice    – optional ElevenLabs voiceover from the brief
 *   render   – ffmpeg: frame, grade, transitions, text, end card, audio → Cloudinary MP4 + poster
 *
 * Every optional AI step degrades gracefully: without Runway or the image model the ad is still produced from the
 * original media with emulated camera moves, the chosen transitions, look and text.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import ffmpegPath from "ffmpeg-static";
import { templateDesignFor } from "./adTemplates";
import { onCall } from "../activity";
import { DB_ID, GEMINI_API_KEY, db, loadConfig, SMS_SECRETS } from "../config";
import { OPEN_SECRETS } from "../open/model";
import { STUDIO_SECRETS, cloudinaryUpload, voiceover } from "../studio/providers";
import { requireUser } from "../util";
import { ASPECTS, catalogue, cleanOptions, planShots, renderArgs, runwaySeconds, type Brief, type MotionOptions, type PlannedShot, type Source } from "./core";
import { fetchMedia, productBrief, restyleImage, runwayImageToVideo, runwayTaskStatus, runwayVideoToVideo } from "./providers";

const job = (id: string) => db.doc(`motionJobs/${id}`);
const day = () => new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10);
const STEPS = ["prepare", "restyle", "animate", "wait", "voice", "render"] as const;
type Step = typeof STEPS[number];

export interface Owner { kind: "seller" | "partner"; uid?: string; pid?: string; env?: "sandbox" | "production"; externalRef?: string | null }

/** Starts a job. Caps: per owner per day and the platform's daily generative budget (config). */
export async function startMotion(owner: Owner, sources: Source[], rawOptions: unknown, ctx: { listingId?: string | null; title?: string; description?: string; category?: string } = {}) {
  const cfg = await loadConfig() as Record<string, any>;
  if (cfg.motionEnabled === false) throw new HttpsError("failed-precondition", "Motion Studio is switched off right now.");
  const clean = sources.filter((s) => typeof s?.url === "string" && /^https:\/\//.test(s.url) && (s.type === "image" || s.type === "video")).slice(0, 6);
  const { options, problems } = cleanOptions(rawOptions, clean);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const who = owner.kind === "seller" ? `seller:${owner.uid}` : `partner:${owner.pid}`;
  const today = await db.collection("motionJobs").where("who", "==", who).where("day", "==", day()).count().get();
  const cap = owner.kind === "seller" ? Number(cfg.motionMaxJobsPerSellerPerDay ?? 5) : Number(cfg.motionPartnerDailyCap ?? 100);
  if (today.data().count >= cap) throw new HttpsError("resource-exhausted", "Daily Motion Studio limit reached. Try again tomorrow.");
  const ref = db.collection("motionJobs").doc();
  await ref.set({ who, owner: JSON.parse(JSON.stringify(owner)), listingId: ctx.listingId ?? null, context: { title: ctx.title ?? "", description: String(ctx.description ?? "").slice(0, 600), category: ctx.category ?? "" },
    sources: clean, options, step: "prepare", status: "queued", attempts: 0, shots: [], brief: null, result: null, error: null, notes: [], day: day(),
    sample: owner.kind === "partner" && owner.env === "sandbox", createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  return ref.id;
}

/** What clients see of a job. */
export function motionView(id: string, j: Record<string, any>) {
  const shots = (j.shots ?? []) as any[];
  const ready = shots.filter((s) => s.clipUrl || s.status === "fallback").length;
  const stepIdx = Math.max(0, STEPS.indexOf(j.step));
  return { id, status: j.status === "done" ? "ready" : j.status === "failed" ? "failed" : "processing", step: j.step, progress: j.status === "done" ? 100 : Math.round(((stepIdx + (shots.length ? ready / shots.length : 0)) / STEPS.length) * 100),
    externalRef: j.owner?.externalRef ?? null, listingId: j.listingId ?? null, options: j.options, brief: j.brief ?? null,
    shots: shots.map((s) => ({ index: s.index, camera: s.camera, effects: s.effects, scene: s.scene, lifestyle: s.lifestyle, status: s.status, styledImageUrl: s.styledUrl ?? null, clipUrl: s.clipUrl ?? null })),
    result: j.result ?? null, notes: j.notes ?? [], error: j.error ?? null, sample: !!j.sample,
    createdAt: j.createdAt?.toDate?.().toISOString() ?? null, finishedAt: j.finishedAt?.toDate?.().toISOString() ?? null };
}

/* ------------------------------------------------------------------ runner */

/** Test hook: run the next step now. */
export const _advanceMotion = (id: string) => advance(id);

async function advance(id: string) {
  const claimed = await db.runTransaction(async (tx) => {
    const j = (await tx.get(job(id))).data();
    if (!j || j.status !== "queued") return null;
    tx.update(job(id), { status: "running", leaseUntil: Timestamp.fromMillis(Date.now() + 9 * 60_000), updatedAt: FieldValue.serverTimestamp() });
    return j;
  });
  if (!claimed) return;
  const step = claimed.step as Step;
  try {
    const r = await runStep(id, claimed, step);
    if (r === "wait") { await job(id).update({ status: "waiting", updatedAt: FieldValue.serverTimestamp() }); return; }
    const next = STEPS[STEPS.indexOf(step) + 1];
    await job(id).update({ ...r, step: next ?? "render", status: next ? "queued" : "done", attempts: 0, updatedAt: FieldValue.serverTimestamp(), ...(next ? {} : { finishedAt: FieldValue.serverTimestamp() }) });
    if (!next) await finished(id);
  } catch (e) {
    const msg = String((e as Error).message ?? e).slice(0, 300);
    logger.warn("motion step failed", { id, step, msg });
    const attempts = (claimed.attempts ?? 0) + 1;
    if (attempts < 3) { await job(id).update({ status: "queued", attempts, lastError: msg, updatedAt: FieldValue.serverTimestamp() }); return; }
    // Provider / internal details stay in the logs; users see a plain message.
    await job(id).update({ status: "failed", error: "We couldn't finish this ad. Please try again.", internalError: `${step}: ${msg}`, updatedAt: FieldValue.serverTimestamp() });
    await finished(id);
  }
}

async function runStep(id: string, j: any, step: Step): Promise<Record<string, unknown> | "wait"> {
  const o = j.options as MotionOptions;
  const notes: string[] = [...(j.notes ?? [])];
  if (j.sample) return sampleStep(step);
  switch (step) {
    case "prepare": {
      // Copy sources to Cloudinary (stable URLs for Runway and the render).
      const hosted: Source[] = [];
      for (const [k, s] of (j.sources as Source[]).entries()) {
        const up = await cloudinaryUpload(s.url, { publicId: `motion/${id}/src${k}`, resourceType: s.type === "video" ? "video" : "image" });
        hosted.push({ type: s.type, url: up.secureUrl });
      }
      let brief: Brief = {};
      const firstImage = hosted.find((s) => s.type === "image");
      try { brief = await productBrief(firstImage ? await fetchMedia(firstImage.url, 15 * 1024 * 1024) : null, j.context ?? {}); } catch (e) { logger.info("motion brief unavailable", { id, err: String((e as Error).message).slice(0, 200) }); }
      const text = { ...o.text, headline: o.text.headline || brief.headline || "", subheadline: o.text.subheadline || brief.subheadline || "", cta: o.text.cta || brief.cta || "",
        protectPosterText: o.text.protectPosterText || !!brief.posterHasText };
      const options = { ...o, text };
      const shots = planShots(options, hosted, brief).map((s) => ({ ...s, status: "planned" }));
      return { sources: hosted, brief, options, shots, notes };
    }
    case "restyle": {
      const shots = [...j.shots] as (PlannedShot & Record<string, any>)[];
      for (const s of shots) {
        if (!s.restyle || s.styledUrl) continue;
        try {
          const img = await fetchMedia(j.sources[s.source].url, 15 * 1024 * 1024);
          const out = await restyleImage(img, s.restylePrompt!);
          const up = await cloudinaryUpload(`data:${out.type};base64,${out.data.toString("base64")}`, { publicId: `motion/${id}/styled${s.index}`, resourceType: "image" });
          s.styledUrl = up.secureUrl;
        } catch (e) { s.restyleError = String((e as Error).message).slice(0, 120); logger.info("motion restyle unavailable", { id, shot: s.index, err: s.restyleError }); }
      }
      return { shots, notes };
    }
    case "animate": {
      const cfg = await loadConfig() as Record<string, any>;
      const shots = [...j.shots] as (PlannedShot & Record<string, any>)[];
      const ratio = ASPECTS[o.aspect].runway;
      for (const s of shots) {
        if (s.generate === "none" || s.taskId) { if (!s.taskId) s.status = "fallback"; continue; }
        if (cfg.motionRunwayEnabled === false || !(await underCap("runway", Number(cfg.motionRunwayDailyCap ?? 200)))) { s.status = "fallback";  continue; }
        try {
          s.taskId = s.generate === "image_to_video"
            ? await runwayImageToVideo(s.styledUrl ?? j.sources[s.source].url, s.motionPrompt, ratio, runwaySeconds(s.seconds) as 5 | 10)
            : await runwayVideoToVideo(j.sources[s.source].url, s.motionPrompt, ratio);
          s.status = "generating"; s.startedAt = Date.now();
        } catch (e) { s.status = "fallback"; logger.info("motion clip unavailable", { id, shot: s.index, err: String((e as Error).message).slice(0, 200) }); }
      }
      return { shots, notes };
    }
    case "wait": {
      const shots = [...j.shots] as Record<string, any>[];
      let pending = 0;
      for (const s of shots) {
        if (s.status !== "generating") continue;
        try {
          const t = await runwayTaskStatus(s.taskId);
          if (t.status === "SUCCEEDED" && t.output?.[0]) {
            const up = await cloudinaryUpload(t.output[0], { publicId: `motion/${id}/clip${s.index}`, resourceType: "video" });
            s.clipUrl = up.secureUrl; s.status = "ready";
          } else if (["FAILED", "CANCELLED"].includes(t.status) || Date.now() - (s.startedAt ?? 0) > 20 * 60_000) {
            s.status = "fallback"; logger.info("motion clip unfinished", { id, shot: s.index, status: t.failure ?? t.status });
          } else pending++;
        } catch { pending++; }
      }
      await job(id).update({ shots, notes });
      return pending ? "wait" : { shots, notes };
    }
    case "voice": {
      if (!o.voiceover) return {};
      const script = j.brief?.voiceover || [o.text.headline, o.text.subheadline, o.text.cta].filter(Boolean).join(". ");
      if (!script) return {};
      try {
        const mp3 = await voiceover(script);
        const up = await cloudinaryUpload(`data:audio/mpeg;base64,${mp3.toString("base64")}`, { publicId: `motion/${id}/voice`, resourceType: "video" });
        return { voiceUrl: up.secureUrl };
      } catch (e) { logger.info("motion voice unavailable", { id, err: String((e as Error).message).slice(0, 200) }); return { notes }; }
    }
    case "render": return { result: await render(id, j) };
  }
}

/** Sandbox partners: clearly marked sample result, no paid providers. */
function sampleStep(step: Step): Record<string, unknown> {
  if (step !== "render") return {};
  return { result: { videoUrl: "https://res.cloudinary.com/demo/video/upload/dog.mp4", posterUrl: "https://res.cloudinary.com/demo/video/upload/dog.jpg", durationSec: 10, sample: true } };
}

async function underCap(kind: string, cap: number) {
  if (!cap) return true;
  const ref = db.doc(`motionUsage/${day()}`);
  return db.runTransaction(async (tx) => { const n = Number((await tx.get(ref)).get(kind) ?? 0); if (n >= cap) return false; tx.set(ref, { [kind]: n + 1 }, { merge: true }); return true; });
}

function ffmpeg(args: string[], timeoutMs = 480_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error("ffmpeg is not available"));
    const p = spawn(ffmpegPath as unknown as string, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = ""; const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-800); });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.trim().slice(-300)}`)); });
  });
}

async function render(id: string, j: any) {
  const o = j.options as MotionOptions;
  const dir = await mkdtemp(join(tmpdir(), "motion-"));
  try {
    const inputs = [];
    for (const s of j.shots as Record<string, any>[]) {
      const url = s.clipUrl ?? (j.sources[s.source].type === "image" ? s.styledUrl ?? j.sources[s.source].url : j.sources[s.source].url);
      const kind = s.clipUrl || j.sources[s.source].type === "video" ? "clip" : "still";
      const path = join(dir, `in${s.index}.${kind === "clip" ? "mp4" : "img"}`);
      await writeFile(path, (await fetchMedia(url, 200 * 1024 * 1024)).data);
      inputs.push({ path, kind: kind as "clip" | "still", camera: s.camera, seconds: s.seconds, hasAudio: kind === "clip" && !s.clipUrl });
    }
    let voice: string | null = null;
    if (j.voiceUrl) { voice = join(dir, "voice.mp3"); await writeFile(voice, (await fetchMedia(j.voiceUrl)).data); }
    const out = join(dir, "out.mp4");
    const fonts = join(__dirname, "../../assets/fonts");
    const font = { bold: join(fonts, "DejaVuSans-Bold.ttf"), regular: join(fonts, "DejaVuSans.ttf") };
    try { await ffmpeg(renderArgs(inputs, o, { out, voice, font })); }
    catch (e) {
      // Clips without an audio track break the audio map: retry without original sound.
      if (/matches no streams|Stream specifier/i.test(String((e as Error).message))) await ffmpeg(renderArgs(inputs.map((i) => ({ ...i, hasAudio: false })), o, { out, voice, font }));
      else throw e;
    }
    const file = await readFile(out);
    const up = await cloudinaryUpload(`data:video/mp4;base64,${file.toString("base64")}`, { publicId: `motion/${id}/ad`, resourceType: "video" });
    return { videoUrl: up.secureUrl, posterUrl: up.secureUrl.replace(/\/upload\//, "/upload/so_1/").replace(/\.mp4$/, ".jpg"), durationSec: up.duration ?? null,
      width: ASPECTS[o.aspect].w, height: ASPECTS[o.aspect].h, generativeShots: (j.shots as any[]).filter((s) => s.clipUrl).length };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** Ready or failed: tell the owner (notification / partner webhook). The seller decides whether to use it. */
async function finished(id: string) {
  const j = (await job(id).get()).data(); if (!j) return;
  const view = motionView(id, j);
  if (j.owner?.kind === "seller" && j.owner.uid) {
    const { notify } = await import("../util");
    await notify(j.owner.uid, view.status === "ready" ? "Your animated ad is ready" : "Animated ad couldn't be made",
      view.status === "ready" ? "Open Motion Studio to preview it and use it on your listing." : "Your original photos and video are unchanged. Try again with different options.", "MOTION", "selo://motion").catch(() => undefined);
  }
  if (j.owner?.kind === "partner" && j.owner.pid) {
    const { emit } = await import("../open/webhooks");
    await emit(j.owner.pid, j.owner.env ?? "production", view.status === "ready" ? "media.video.ready" : "media.video.failed", id, { motion: view }, `motion-${view.status}`).catch((e) => logger.warn("motion webhook", String(e)));
    if (view.status === "ready" && !j.sample && (j.owner.env ?? "production") === "production") {
      const p = (await db.doc(`openPartners/${j.owner.pid}`).get()).data();
      const price = Number(p?.pricing?.mediaMotionNgwee ?? p?.pricing?.mediaVideoNgwee ?? 0);
      if (price > 0) await (await import("../open/settlement")).post(j.owner.pid, { type: "MEDIA_USAGE", amountNgwee: price, refType: "media", refId: `motion:${id}`, env: "production", note: "Motion Studio ad" } as any).catch(() => undefined);
    }
  }
}

/* ------------------------------------------------------------------ triggers */

export const onMotionJob = onDocumentWritten({ document: "motionJobs/{id}", database: DB_ID, secrets: [...SMS_SECRETS, ...STUDIO_SECRETS, GEMINI_API_KEY, ...OPEN_SECRETS],
  timeoutSeconds: 540, memory: "4GiB", cpu: 2, maxInstances: 5 }, async (e) => {
  const a = e.data?.after.data();
  if (a?.status === "queued") await advance(e.params.id);
});

/** Polls Runway for waiting jobs and re-queues stuck ones (lease expired). */
export const motion_poll = onSchedule({ schedule: "every 1 minutes", secrets: [...SMS_SECRETS, ...STUDIO_SECRETS, GEMINI_API_KEY], timeoutSeconds: 120 }, async () => {
  const waiting = await db.collection("motionJobs").where("status", "==", "waiting").limit(20).get();
  for (const d of waiting.docs) await d.ref.update({ status: "queued", updatedAt: FieldValue.serverTimestamp() });
  const stuck = await db.collection("motionJobs").where("status", "==", "running").where("leaseUntil", "<", Timestamp.now()).limit(20).get();
  for (const d of stuck.docs) await d.ref.update({ status: "queued", attempts: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
});

/* ------------------------------------------------------------------ SeloNaChipa callables */

async function ownListing(uid: string, listingId: string) {
  const l = (await db.doc(`listings/${listingId}`).get()).data();
  if (!l) throw new HttpsError("not-found", "Listing not found.");
  if (l.sellerUid !== uid && l.agentUid !== uid) throw new HttpsError("permission-denied", "This isn't your listing.");
  return l;
}

export const motion_catalogue = onCall(async (req) => { requireUser(req); return catalogue(); });

export const motion_create = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const listingId = typeof req.data?.listingId === "string" ? req.data.listingId : null;
  let sources: Source[] = Array.isArray(req.data?.sources) ? req.data.sources : [];
  let ctx: Record<string, any> = {};
  if (listingId) {
    const l = await ownListing(uid, listingId);
    const own: Source[] = [...(l.originalMedia?.videoUrl ?? l.videoUrl ? [{ url: l.originalMedia?.videoUrl ?? l.videoUrl, type: "video" as const }] : []),
      ...((l.originalMedia?.photoUrls ?? l.photoUrls ?? []) as string[]).map((url) => ({ url, type: "image" as const }))];
    if (!sources.length) sources = own;
    else sources = sources.filter((s) => own.some((x) => x.url === s.url)); // only this listing's media
    ctx = { listingId, title: l.title, description: l.description, category: l.category };
  }
  const id = await startMotion({ kind: "seller", uid }, sources, req.data?.options ?? {}, ctx);
  return { jobId: id };
});

export const motion_status = onCall(async (req) => {
  const { uid } = requireUser(req);
  const s = await job(String(req.data?.jobId ?? "")).get();
  if (!s.exists || s.get("owner.uid") !== uid) throw new HttpsError("not-found", "Not found.");
  return motionView(s.id, s.data()!);
});

export const motion_list = onCall(async (req) => {
  const { uid } = requireUser(req);
  const q = await db.collection("motionJobs").where("who", "==", `seller:${uid}`).orderBy("createdAt", "desc").limit(20).get();
  return { jobs: q.docs.map((d) => motionView(d.id, d.data())) };
});

/** Use the finished ad on the listing (keeps the original to switch back). */
export const motion_apply = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const s = await job(String(req.data?.jobId ?? "")).get();
  const j = s.data();
  if (!j || j.owner?.uid !== uid) throw new HttpsError("not-found", "Not found.");
  if (j.status !== "done" || !j.result?.videoUrl) throw new HttpsError("failed-precondition", "The ad isn't ready yet.");
  const listingId = j.listingId ?? (typeof req.data?.listingId === "string" ? req.data.listingId : null);
  if (!listingId) throw new HttpsError("invalid-argument", "Choose the listing to use it on.");
  await ownListing(uid, listingId);
  await db.doc(`listings/${listingId}`).set({ studio: { status: "ready", videoUrl: j.result.videoUrl, posterUrl: j.result.posterUrl, photoUrls: [], headline: j.options?.text?.headline ?? null,
    hashtags: j.brief?.hashtags ?? [], generativeMotion: (j.result.generativeShots ?? 0) > 0, motionJobId: s.id, finishedAt: FieldValue.serverTimestamp(), applied: false } }, { merge: true });
  const { applyStudio } = await import("../studio/studio");
  await applyStudio(listingId, req.data?.apply !== false);
  return { ok: true };
});

/* ------------------------------------------------------------------ Selo AI Ad Studio (made on the phone) */

/**
 * The phone renders the ad itself (no AI provider involved). This puts the finished MP4 + poster on the listing (the
 * original media is kept to switch back) and stores the design so the seller can reopen and edit it later.
 */
export const motion_applyLocal = onCall({ timeoutSeconds: 120 }, async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const listingId = String(req.data?.listingId ?? "");
  const l = await ownListing(uid, listingId);
  const own = (p: unknown) => typeof p === "string" && p.replace(/^\//, "").startsWith(`listing-uploads/${uid}/`);
  const videoPath = req.data?.videoPath, posterPath = req.data?.posterPath;
  if (!own(videoPath) || !own(posterPath)) throw new HttpsError("invalid-argument", "Upload the ad first.");
  const design = typeof req.data?.design === "string" ? req.data.design.slice(0, 20_000) : null;
  const { getStorage } = await import("firebase-admin/storage");
  const bucket = getStorage().bucket();
  const stamp = Date.now();
  const copy = async (src: string, name: string) => { const dest = `listing-media/${listingId}/${name}`; await bucket.file(src.replace(/^\//, "")).copy(bucket.file(dest)); return dest; };
  const [v, p] = await Promise.all([copy(videoPath, `ad-${stamp}.mp4`), copy(posterPath, `ad-${stamp}.jpg`)]);
  const url = (x: string) => `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(x)}?alt=media`;
  await db.doc(`listings/${listingId}`).set({ studio: { status: "ready", videoUrl: url(v), posterUrl: url(p), photoUrls: [], headline: null, hashtags: [], generativeMotion: false, localAd: true,
    finishedAt: FieldValue.serverTimestamp(), applied: false, error: null }, adDesign: design, adDesignUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
  const { applyStudio } = await import("../studio/studio");
  if (req.data?.apply !== false) await applyStudio(listingId, true);
  void l;
  return { ok: true, videoUrl: url(v), posterUrl: url(p) };
});

/** The saved Ad Studio design of a listing (to reopen and edit it on any phone). */
export const motion_localDesign = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER", "AGENT");
  const listingId = String(req.data?.listingId ?? "");
  const l = await ownListing(uid, listingId);
  const applied = l.studio?.localAd === true && l.studio?.applied === true;
  if (typeof l.adDesign === "string") return { design: l.adDesign, applied };
  // No saved design yet: start food & drink listings from a promo template (delivered here, so no app update is needed).
  // Car dealers and real estate sellers (working in that profile) get their own templates in the app, never food or hardware.
  const sellerProfile = String((await db.doc(`users/${uid}`).get()).get("activeSellerProfile") ?? "GENERAL");
  const t = templateDesignFor({ ...l, id: listingId }, sellerProfile);
  return { design: t?.design ?? null, applied, templateId: t?.templateId ?? null };
});
