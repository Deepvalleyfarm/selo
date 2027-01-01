/**
 * Codes kept (encrypted) so that a resend repeats the same code. A copy lives only as long as its code works: it is deleted
 * when the code is used or locked, and by dropExpiredCodes within about a minute of expiry.
 *   codeCopies/{hash of the document path}  { path, fields, atMs } — which fields to delete from which document, and when.
 * One small collection, so the check every minute stays cheap. It never holds a code.
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { db } from "./config";

type Writer = { set(ref: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.DocumentData): unknown };
/** Call this in the same transaction or batch that saves the encrypted code. A later resend moves the time. */
export const expireCopy = (w: Writer, ref: FirebaseFirestore.DocumentReference, atMs: number, fields: string[] = ["enc"]) =>
  void w.set(db.doc(`codeCopies/${createHash("sha256").update(ref.path).digest("hex").slice(0, 40)}`), { path: ref.path, fields, atMs });

export async function dropExpiredCodes(now = Date.now(), limit = 300): Promise<number> {
  const due = (await db.collection("codeCopies").where("atMs", "<=", now).limit(limit).get()).docs;
  let dropped = 0;
  for (let k = 0; k < due.length; k += 20) await Promise.all(due.slice(k, k + 20).map((d) => db.runTransaction(async (tx) => {
    const row = await tx.get(d.ref);
    if (!row.exists || row.get("atMs") > now) return false; // sent again meanwhile: still valid
    const doc = await tx.get(db.doc(row.get("path")));
    if (doc.exists) tx.update(doc.ref, Object.fromEntries((row.get("fields") as string[]).map((f) => [f, FieldValue.delete()])));
    tx.delete(d.ref);
    return true;
  }).then((x) => { if (x) dropped++; }).catch(() => undefined)));
  return dropped;
}
