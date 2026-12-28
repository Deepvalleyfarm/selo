/**
 * Public web addresses of files in Cloud Storage. Files are always written to the Admin SDK's default bucket, so the
 * address is built from that same bucket. It must never be guessed from the project ID: newer projects use
 * <project>.firebasestorage.app and older ones <project>.appspot.com, and a wrong guess gives an image that can't load.
 */
import { getApps } from "firebase-admin/app";
import { getStorage } from "firebase-admin/storage";

const project = () => process.env.GCLOUD_PROJECT ?? "mabala-f2d65";
const guessed = () => `${project()}.appspot.com`;

/** The bucket files are written to. Without a configured default bucket (some unit tests) it's the project's old name. */
export function mediaBucket(): string {
  try { if (getApps().length) return getStorage().bucket().name; } catch { /* no default bucket configured */ }
  return guessed();
}

const address = (bucket: string, encodedPath: string) => `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodedPath}?alt=media`;

/**
 * Storage path → public address. A full address is returned as it is, except one that an earlier version saved with the
 * guessed bucket for a published file (listing-media/…): that is corrected when read, so saved records need no rewrite.
 */
export function publicUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//.test(path)) {
    const m = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([^/]+)\/o\/(listing-media%2F[^?/]+)\?alt=media$/i.exec(path);
    return m && m[1] === guessed() ? address(mediaBucket(), m[2]) : path;
  }
  return address(mediaBucket(), encodeURIComponent(path.replace(/^\//, "")));
}

/** A saved record as it's sent out: the same fields, with a saved coverUrl corrected as above. */
export function withCover<T extends Record<string, any>>(x: T): T {
  return x.coverUrl ? { ...x, coverUrl: publicUrl(String(x.coverUrl)) } : x;
}
