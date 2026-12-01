# Platform activity log and archiving

**What is logged**
- `activityLogs`: one entry per call from the app or back office (every callable goes through `onCall` in
  `functions/src/activity.ts`): function, outcome (`ok` / `refused` / `error`), refusal message, duration, uid, role,
  admin role, masked number + a search key, IP. Request data (PINs, answers, documents) is never stored.
  Polling calls (`auth_registrationStatus`, FCM token, autocomplete, dashboard refresh) are logged only on failure.
- Unexpected server errors return "Something went wrong on our side (ref 1A2B3C4D)…" instead of "INTERNAL"; the
  entry keeps the error message and stack trace. Search the reference in Back office → System → Activity log.
- `appEvents`: what only the phone sees — screens opened, login steps, errors shown, crashes — sent in batches by
  the app (`ActivityLog.kt` → `app_logEvents`), including before sign-in (found by mobile number).

**Space**
`scheduled_archiveLogs` (03:15 Lusaka nightly) moves entries older than their retention to gzipped JSON-lines files in
Cloud Storage `archive/<collection>/…ndjson.gz` (listed in `logArchives`) and deletes them from Firestore:

| Collection | Kept live |
|---|---|
| activityLogs, appEvents | 30 days |
| securityEvents, sms_logs, otp_logs, openAudit | 90 days |
| behaviourEvents | 120 days |
| adminViewLog | 180 days |
| auditLogs, admin_audit_log, orgAudit | 365 days |

A Firestore TTL policy on `expireAt` (180 days) for activityLogs and appEvents is a safety net if the job stops.
