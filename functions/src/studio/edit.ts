/**
 * Listing Studio — pure building blocks (no I/O; unit-tested): which steps a listing needs, the Cloudinary
 * transformations that turn a phone video or photo into a professional, branded vertical clip, request signing,
 * and WebVTT captions from Deepgram word timings.
 */
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

export type StudioStep = "upload" | "background" | "transcribe" | "script" | "animate" | "voiceover" | "render";
export interface StudioFlags { voiceover: boolean; runway: boolean; captions: boolean; backgroundRemoval: boolean; videoBackground?: boolean }

/**
 * Video listings are edited (no generative video); photo-only listings get a Runway product-motion clip.
 * A video whose seller chose a background gets the "background" step right after upload, so every later step
 * (captions, render) works on the new version.
 */
export function planSteps(mediaType: "video" | "photo", f: StudioFlags): StudioStep[] {
  if (mediaType === "video") return ["upload", ...(f.videoBackground ? ["background" as const] : []), ...(f.captions ? ["transcribe" as const] : []), "script",
    ...(f.voiceover ? ["voiceover" as const] : []), "render"];
  return ["upload", "script", ...(f.runway ? ["animate" as const] : []), ...(f.voiceover && f.runway ? ["voiceover" as const] : []), "render"];
}

/** Cloudinary API signature: sha1 of the sorted params (excluding file/api_key/resource_type) + secret. */
export function cloudinarySignature(params: Record<string, string | number | boolean | undefined>, secret: string): string {
  const s = Object.keys(params).filter((k) => params[k] !== undefined && params[k] !== "" && !["file", "api_key", "resource_type", "cloud_name"].includes(k)).sort()
    .map((k) => `${k}=${params[k]}`).join("&");
  return createHash("sha1").update(s + secret).digest("hex");
}

/** Text for l_text overlays: URL-encoded, with commas and slashes double-escaped as Cloudinary requires. */
export function overlayText(t: string): string {
  return encodeURIComponent(t.replace(/\s+/g, " ").trim().slice(0, 60)).replace(/%2C/gi, "%252C").replace(/%2F/gi, "%252F").replace(/[()']/g, "");
}
/** public_id "studio/abc/voice" → layer id "studio:abc:voice". */
export const layerId = (publicId: string) => publicId.replace(/\//g, ":");

export interface VideoEdit {
  headline?: string; priceText?: string; brand?: string; voicePublicId?: string | null; captionsPublicId?: string | null; maxSeconds?: number; stabilize?: boolean;
}

/**
 * Fit for the vertical 9:16 frame WITHOUT cropping: the whole video is scaled to fit (portrait fills the frame,
 * landscape or square sits centred) over a blurred copy of itself. Before this, "c_fill,g_auto" cropped landscape
 * videos to a narrow vertical slice, which zoomed in and cut the product off.
 */
export const VIDEO_FIT = "c_pad,b_blurred:400:15,w_1080,h_1920";

/**
 * Vertical 9:16 1080×1920 (whole video visible, see VIDEO_FIT), stabilisation, colour/contrast lift, trimmed to ≤30 s, fade in/out,
 * headline + price lower-third, brand tag, optional voiceover mixed over the (lowered) original sound, optional
 * burned-in captions, auto codec/quality.
 */
export function videoTransformation(e: VideoEdit): string {
  const parts: string[] = [
    VIDEO_FIT, `du_${Math.min(60, Math.max(5, e.maxSeconds ?? 30))}`,
    ...(e.stabilize !== false ? ["e_deshake"] : []), "e_contrast:12", "e_saturation:12", "e_vibrance:20", "e_fade:400", "e_fade:-600",
  ];
  if (e.voicePublicId) parts.push("e_volume:-75", `l_audio:${layerId(e.voicePublicId)}`, "fl_layer_apply");
  if (e.captionsPublicId) parts.push(`l_subtitles:arial_44_bold:${layerId(e.captionsPublicId)},co_white,b_rgb:00000090,g_south,y_420`, "fl_layer_apply");
  if (e.headline) parts.push(`l_text:Arial_64_bold:${overlayText(e.headline)},co_white,b_rgb:C8102ECC,c_fit,w_960`, "fl_layer_apply,g_south,y_260");
  if (e.priceText) parts.push(`l_text:Arial_72_heavy:${overlayText(e.priceText)},co_white,b_rgb:111827DD`, "fl_layer_apply,g_south,y_140");
  parts.push(`l_text:Arial_36_bold:${overlayText(e.brand ?? "SeloNaChipa")},co_white,o_85`, "fl_layer_apply,g_north_east,x_40,y_60");
  parts.push("q_auto,vc_auto");
  return parts.join("/");
}

/**
 * Product photo: keeps the seller's framing and aspect ratio (never cropped, never enlarged past the source),
 * auto-improve, light sharpen, optional background removal. Before this, "c_auto,g_auto" cut every photo to a
 * square around what it guessed was the subject, which zoomed in and cropped sleeves, shoes, bumpers and rooms.
 * The cut-out goes onto the seller's chosen colour (white by default). A blur or scene was already composited on
 * the phone, so the server leaves that background alone.
 */
export function photoTransformation(o: { backgroundRemoval?: boolean; size?: number; background?: StudioBackground | null } = {}): string {
  const s = o.size ?? 1600;
  const bg = o.background;
  const remove = !!o.backgroundRemoval && (!bg || bg.kind === "color");
  const fill = bg?.kind === "color" && bg.hex ? `b_rgb:${bg.hex}` : "b_white";
  return [...(remove ? ["e_background_removal", fill] : []), `c_limit,w_${s},h_${s}`, "e_improve", "e_sharpen:60", "f_auto,q_auto"].join("/");
}

export type StudioBackground = { kind: "color" | "blur" | "scene"; id: string; hex: string | null };
export type StudioEdit = { clips: number; totalMs: number; speeds: number[]; look: string; transition: string; overlays: string[]; background: StudioBackground | null };

const SPEEDS = [0.3, 0.5, 1, 1.5, 2, 3];
const slug = (v: unknown, max = 24) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_:-]/g, "").slice(0, max);

/** Cleans the app's studio summary before it's stored on the listing; anything unexpected is dropped. */
export function sanitizeStudioEdit(raw: unknown): StudioEdit | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const b = r.background as Record<string, unknown> | null | undefined;
  const kind = b && ["color", "blur", "scene"].includes(String(b.kind)) ? (String(b.kind) as StudioBackground["kind"]) : null;
  const hex = b && typeof b.hex === "string" && /^[0-9a-fA-F]{6}$/.test(b.hex) ? b.hex.toUpperCase() : null;
  return {
    clips: Math.min(10, Math.max(0, Math.round(Number(r.clips) || 0))),
    totalMs: Math.min(120_000, Math.max(0, Math.round(Number(r.totalMs) || 0))),
    speeds: (Array.isArray(r.speeds) ? r.speeds : []).slice(0, 10).map(Number).filter((x) => SPEEDS.includes(x)),
    look: slug(r.look) || "none",
    transition: ["none", "fade", "zoom"].includes(String(r.transition)) ? String(r.transition) : "none",
    overlays: (Array.isArray(r.overlays) ? r.overlays : []).slice(0, 8).map((x) => slug(x)).filter(Boolean),
    background: kind ? { kind, id: slug(b!.id) || kind, hex: kind === "color" ? hex : null } : null,
  };
}

/** Poster frame for the feed card. */
export const posterTransformation = `so_auto,${VIDEO_FIT}/e_improve/f_jpg,q_auto`;

/**
 * Hero still for Runway, which crops its input to the clip's 9:16 ratio: we pad it to 720×1280 first (with the
 * photo's own edge colour) so the whole product stays in the shot.
 */
export const runwayHeroFit = "c_pad,b_auto,w_720,h_1280";

/**
 * Old Studio URLs (cropped) → the same media with the new framing. Pure string rewrite of the transformation; the
 * stored originals are untouched, so this is safe to run on existing listings and to undo.
 */
export function reframeUrl(url: string): string {
  if (typeof url !== "string" || !url.includes("res.cloudinary.com/")) return url;
  return url.replace(/c_auto,g_auto,w_(\d+),h_\1/g, (_m, n) => `c_limit,w_${Math.max(Number(n), 1600)},h_${Math.max(Number(n), 1600)}`)
    .replace(/c_fill,g_auto,w_1080,h_1920/g, VIDEO_FIT);
}

export const deliveryUrl = (cloud: string, kind: "video" | "image", transformation: string, publicId: string, ext?: string) =>
  `https://res.cloudinary.com/${cloud}/${kind}/upload/${transformation}/${publicId}${ext ? `.${ext}` : ""}`;

/** Deepgram words → WebVTT cues (≈ 6 words / 3 s per line). */
export function wordsToVtt(words: { word: string; punctuated_word?: string; start: number; end: number }[]): string {
  const t = (s: number) => { const ms = Math.round(s * 1000); const h = Math.floor(ms / 3_600_000), m = Math.floor(ms / 60_000) % 60, sec = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`; };
  const cues: string[] = [];
  for (let i = 0; i < words.length;) {
    const chunk = [words[i]];
    while (i + chunk.length < words.length && chunk.length < 6 && words[i + chunk.length].end - chunk[0].start < 3) chunk.push(words[i + chunk.length]);
    cues.push(`${t(chunk[0].start)} --> ${t(chunk[chunk.length - 1].end)}\n${chunk.map((w) => w.punctuated_word ?? w.word).join(" ")}`);
    i += chunk.length;
  }
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

/** The Gemini creative brief must come back in this shape; anything missing is filled safely. */
/** Every generative prompt ends with the framing and fidelity rules (no zooming in, nothing cropped or redesigned). */
export const FRAMING_RULE = "Keep the whole product in frame at all times; do not zoom in or crop it. Keep its real shape, colours, proportions and details unchanged.";
/** What "the whole product" means for each kind of item (PRD §7). */
export function categoryFraming(category: string | undefined, title = ""): string {
  const t = `${category ?? ""} ${title}`.toLowerCase();
  if (/shoe|sneaker|boot|sandal|heel|slipper|trainer|footwear/.test(t)) return "Show the complete shoe, including the sole and heel, at its true proportions.";
  if (/fashion|cloth|dress|shirt|jacket|trouser|skirt|suit|wear|chitenge/.test(t)) return "Show the complete garment, including sleeves and hem; never crop a model's head, body or the clothing; keep the real fabric colour and texture.";
  if (/car|vehicle|truck|motor|bike|bus|auto/.test(t)) return "Show the whole vehicle: bumpers, wheels and roof stay in frame.";
  if (/property|house|land|room|apartment|real estate|plot|office/.test(t)) return "Show the complete room or building with straight, true architectural proportions.";
  if (/food|meal|restaurant|drink|cake|snack|fast food|bakery/.test(t)) return "Show the complete dish or drink as served; natural colours, nothing added.";
  return "Keep the complete product visible and centred.";
}
export const withFraming = (p: string, category?: string, title?: string) => {
  const rule = `${FRAMING_RULE}${category !== undefined || title ? ` ${categoryFraming(category, title)}` : ""}`;
  return (p.includes(FRAMING_RULE) ? p : `${p.trim()} ${rule}`).slice(0, 900);
};
export interface StudioScript { headline: string; voiceover: string; runwayPrompt: string; hashtags: string[] }
export function cleanScript(raw: any, fallbackTitle: string): StudioScript {
  const s = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const words = s(raw?.voiceover, 400).split(" ").slice(0, 45).join(" ");
  return { headline: s(raw?.headline, 40) || fallbackTitle.slice(0, 40), voiceover: words,
    runwayPrompt: withFraming(s(raw?.runwayPrompt, 400) || "Slow, gentle camera drift, soft studio lighting. The product stays exactly as shown. No text, no people."),
    hashtags: Array.isArray(raw?.hashtags) ? raw.hashtags.slice(0, 5).map((h: unknown) => s(h, 30).replace(/^#?/, "#")) : [] };
}


/* ---------------------------------------------------------------- video backgrounds (server) */

/** The 12 scenes offered in the app (StudioEffects.SCENES): top and bottom colour, and a darker floor band. */
export const VIDEO_SCENES: Record<string, { top: string; bottom: string; floor?: boolean }> = {
  studio: { top: "FFFFFF", bottom: "E3E5E8", floor: true }, sunset: { top: "FFB36B", bottom: "E4572E" }, ocean: { top: "7FD3F2", bottom: "1D6FA3" },
  forest: { top: "A6D785", bottom: "2E6B34" }, desert: { top: "F7DFAE", bottom: "C98A4B", floor: true }, night: { top: "2B2E4A", bottom: "0E0F1A" },
  rose: { top: "FFD1DC", bottom: "E57A9A" }, mint: { top: "E0F7EF", bottom: "7ACFAE" }, gold: { top: "FFF1B8", bottom: "D4A017", floor: true },
  wood: { top: "D9B48F", bottom: "7A4E2D", floor: true }, lavender: { top: "EDE4FF", bottom: "9C83D8" }, concrete: { top: "D7D7D2", bottom: "8E8E88", floor: true },
};

/** Whether a listing's chosen background can be produced for video. */
export function videoBackgroundSupported(bg: StudioBackground | null | undefined): boolean {
  if (!bg) return false;
  if (bg.kind === "color") return !!bg.hex && /^[0-9A-F]{6}$/i.test(bg.hex);
  if (bg.kind === "scene") return !!VIDEO_SCENES[bg.id];
  return bg.kind === "blur";
}

const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Buffer): number { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** A vertical-gradient scene as a PNG (no image library needed), the same look as the app's scene preview. */
export function scenePng(id: string, w = 1080, h = 1920): Buffer {
  const sc = VIDEO_SCENES[id]; if (!sc) throw new Error(`unknown scene ${id}`);
  const rgb = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const a = rgb(sc.top), b = rgb(sc.bottom);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const t = h > 1 ? y / (h - 1) : 0; const dark = sc.floor && y >= h * 0.72 ? 0.87 : 1;
    const px = a.map((v, i) => Math.round((v + (b[i] - v) * t) * dark));
    const row = y * (w * 3 + 1); raw[row] = 0;
    for (let x = 0; x < w; x++) { raw[row + 1 + x * 3] = px[0]; raw[row + 2 + x * 3] = px[1]; raw[row + 3 + x * 3] = px[2]; }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const FIT = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1";

/**
 * ffmpeg arguments that put the cut-out (VP9 with alpha) over the chosen background, keeping the seller's original
 * sound: a colour fill or a blur of the original video itself (so timing matches exactly), or a looped scene image.
 */
export function videoBackgroundArgs(bg: StudioBackground, p: { source: string; cutout: string; scene?: string; out: string; maxSeconds?: number }): string[] {
  const inputs = ["-i", p.source, "-c:v", "libvpx-vp9", "-i", p.cutout, ...(bg.kind === "scene" ? ["-loop", "1", "-i", p.scene ?? ""] : [])];
  const base = bg.kind === "color" ? `[0:v]${FIT},drawbox=x=0:y=0:w=iw:h=ih:color=0x${bg.hex}:t=fill[bg]`
    : bg.kind === "blur" ? `[0:v]${FIT},boxblur=40:3[bg]`
    : `[0:v]${FIT}[base];[2:v]scale=1080:1920,setsar=1,format=yuv420p[sc];[base][sc]overlay=shortest=1[bg]`;
  const filter = `${base};[1:v]${FIT},format=yuva420p[fg];[bg][fg]overlay=shortest=1:format=auto,format=yuv420p[v]`;
  return ["-y", "-hide_banner", "-loglevel", "error", ...inputs, "-filter_complex", filter, "-map", "[v]", "-map", "0:a?",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
    "-t", String(Math.min(60, Math.max(1, p.maxSeconds ?? 60))), p.out];
}

/** ffmpeg arguments that dump the cut-out's alpha at one moment as a tiny grey image, to check the mask. */
export function alphaSampleArgs(cutout: string, atSeconds: number): string[] {
  return ["-hide_banner", "-loglevel", "error", "-ss", String(Math.max(0, atSeconds)), "-c:v", "libvpx-vp9", "-i", cutout, "-frames:v", "1",
    "-vf", "alphaextract,scale=64:114", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"];
}

/** Share of pixels the product covers in a grey alpha sample. */
export function alphaCoverage(gray: Uint8Array): number {
  if (!gray.length) return 0;
  let hit = 0; for (const v of gray) if (v > 128) hit++;
  return hit / gray.length;
}
/** Same gate as the phone: a cut-out covering under 5% or over 95% missed the product (or found no background). */
export const maskUsable = (coverage: number) => coverage >= 0.05 && coverage <= 0.95;

/** Replicate returns the file as a string, a list or an object depending on the model version. */
export function replicateOutputUrl(output: unknown): string | null {
  if (typeof output === "string") return /^https?:\/\//.test(output) ? output : null;
  if (Array.isArray(output)) return replicateOutputUrl(output[0]);
  if (output && typeof output === "object") { const o = output as Record<string, unknown>; return replicateOutputUrl(o.video ?? o.output ?? o.url ?? null); }
  return null;
}
