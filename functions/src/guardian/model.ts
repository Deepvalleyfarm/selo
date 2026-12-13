/**
 * SelonaChipa Guardian: pure rules (no Firestore). Unit-tested in test/guardian.test.ts.
 *
 * One incident record per emergency (the existing sosAlerts collection, extended). Only the server changes an incident:
 *   open → acknowledged → assigned → escalated → resolved | false_alarm
 * Levels: 1 check-in · 2 SOS (every incident a person raises) · 3 urgent · 4 critical. Only Command Centre staff set 3–4.
 * Silent SOS and the distress PIN can't be closed from the device: someone may be forcing the person to.
 */

export const INCIDENT_STATES = ["open", "acknowledged", "assigned", "escalated", "resolved", "false_alarm"] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];
export const TERMINAL: IncidentState[] = ["resolved", "false_alarm"];
export const INCIDENT_KINDS = ["sos", "silent_sos", "distress_pin", "share", "trip_sos", "journey_check"] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];
export type Level = 1 | 2 | 3 | 4;
export const LEVEL_NAMES: Record<Level, string> = { 1: "Check-in", 2: "SOS", 3: "Urgent", 4: "Critical" };

const MOVES: Record<IncidentState, IncidentState[]> = {
  open: ["acknowledged", "assigned", "escalated", "resolved", "false_alarm"],
  acknowledged: ["assigned", "escalated", "resolved", "false_alarm"],
  assigned: ["escalated", "resolved", "false_alarm"],
  escalated: ["assigned", "resolved", "false_alarm"],
  resolved: [],
  false_alarm: [],
};
export const canMoveIncident = (from: IncidentState, to: IncidentState) => MOVES[from]?.includes(to) ?? false;
export const isTerminal = (s: IncidentState) => TERMINAL.includes(s);
/** The legacy `status` field the existing SOS screens read. */
export const legacyStatus = (s: IncidentState, resolution?: string | null) => (!isTerminal(s) ? "OPEN" : resolution === "user_safe" ? "SAFE" : "CLOSED");

/** Silent and distress incidents are never closed from the phone. */
export const deviceMayClose = (kind: IncidentKind) => kind !== "silent_sos" && kind !== "distress_pin";
/** Raising SOS on top of a share or a level-1 check-in makes it a level-2 SOS. */
export const levelAfterRaise = (kind: IncidentKind, cur: number) => (kind === "share" || kind === "journey_check" ? cur : Math.max(cur, 2));

export type StaffAction = "acknowledge" | "assign" | "escalate" | "deescalate" | "resolve" | "false_alarm" | "note" | "revoke_link";
/** What a Command Centre action does to the incident; a string is the refusal shown to staff. */
export function staffMove(cur: { state: IncidentState; level: Level }, action: StaffAction, opts: { level?: number; reason?: string; assignee?: string } = {}):
  { state: IncidentState; level: Level } | string {
  if (isTerminal(cur.state) && action !== "note") return "This incident is closed.";
  const reason = (opts.reason ?? "").trim();
  switch (action) {
    case "note": return reason.length >= 2 ? { ...cur } : "Write the note.";
    case "revoke_link": return { ...cur };
    case "acknowledge": return cur.state === "open" ? { state: "acknowledged", level: cur.level } : "Already acknowledged.";
    case "assign": return opts.assignee ? (cur.state === "assigned" ? { ...cur } : canMoveIncident(cur.state, "assigned") ? { state: "assigned", level: cur.level } : "Can't assign now.") : "Choose who handles it.";
    case "escalate": {
      const to = Number(opts.level ?? cur.level + 1);
      if (!(to >= 2 && to <= 4) || to <= cur.level) return "Choose a higher level (up to 4).";
      if (reason.length < 3) return "Say why it's being escalated.";
      return { state: "escalated", level: to as Level };
    }
    case "deescalate": {
      const to = Number(opts.level ?? cur.level - 1);
      if (!(to >= 1 && to < cur.level)) return "Choose a lower level.";
      if (reason.length < 3) return "Say why.";
      return { state: cur.state, level: to as Level };
    }
    case "resolve": return reason.length >= 3 ? { state: "resolved", level: cur.level } : "Describe how it was resolved.";
    case "false_alarm": return reason.length >= 3 ? { state: "false_alarm", level: cur.level } : "Say why it was a false alarm.";
  }
  return "Unknown action.";
}

/* ------------------------------------------------------------------ configuration */

export type EmergencyNumber = { label: string; number: string };
export interface GuardianConfig {
  /** Master switch. Off: every Guardian endpoint refuses and the app hides the screens; rider SOS works as before. */
  enabled: boolean;
  /** Per-country switch, off for every country until turned on. */
  countries: Record<string, boolean>;
  /** Emergency SMS limits. The platform carries the cost; these caps bound it. */
  sms: { perIncident: number; perUserPerDay: number; platformPerDay: number; otpPerContactPerDay: number };
  /** How long incident location is kept after the incident closes. Purging starts only once a compliance admin records counsel's decision. */
  retention: { locationDays: number; evidenceDays: number; confirmedAt: number | null; confirmedBy: string | null; counselRef: string | null };
  /** Numbers shown on the tracking page, in SOS messages and on level 3–4 incidents. Admins add each country's. */
  emergencyNumbers: Record<string, EmergencyNumber[]>;
  /** Hours a tracking link keeps working after the incident closes. */
  linkHoursAfterClose: number;
}

/** Zambia's numbers are the ones the rider SOS already uses; other countries get none until an admin enters them. */
export const DEFAULT_GUARDIAN: GuardianConfig = {
  enabled: false,
  countries: {},
  sms: { perIncident: 6, perUserPerDay: 12, platformPerDay: 2000, otpPerContactPerDay: 3 },
  retention: { locationDays: 90, evidenceDays: 365, confirmedAt: null, confirmedBy: null, counselRef: null },
  emergencyNumbers: { ZM: [{ label: "Police", number: "999" }, { label: "Ambulance", number: "991" }] },
  linkHoursAfterClose: 24,
};

export function mergeConfig(raw: Partial<GuardianConfig> | undefined | null): GuardianConfig {
  const r = raw ?? {};
  return {
    enabled: r.enabled === true,
    countries: { ...(r.countries ?? {}) },
    sms: { ...DEFAULT_GUARDIAN.sms, ...(r.sms ?? {}) },
    retention: { ...DEFAULT_GUARDIAN.retention, ...(r.retention ?? {}) },
    emergencyNumbers: { ...DEFAULT_GUARDIAN.emergencyNumbers, ...(r.emergencyNumbers ?? {}) },
    linkHoursAfterClose: Number.isFinite(Number(r.linkHoursAfterClose)) ? Number(r.linkHoursAfterClose) : DEFAULT_GUARDIAN.linkHoursAfterClose,
  };
}

export const guardianOn = (c: GuardianConfig, cc: string | null | undefined) => c.enabled && c.countries[String(cc ?? "ZM")] === true;

export function configProblems(c: GuardianConfig): string[] {
  const p: string[] = [];
  const int = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!int(c.sms.perIncident, 1, 20)) p.push("SMS per incident must be 1–20.");
  if (!int(c.sms.perUserPerDay, 1, 50)) p.push("SMS per person per day must be 1–50.");
  if (!int(c.sms.platformPerDay, 10, 100_000)) p.push("Platform SMS per day must be 10–100,000.");
  if (!int(c.sms.otpPerContactPerDay, 1, 10)) p.push("Contact codes per day must be 1–10.");
  if (!int(c.retention.locationDays, 7, 3650)) p.push("Location retention must be 7–3,650 days.");
  if (!int(c.retention.evidenceDays, 30, 3650)) p.push("Evidence retention must be 30–3,650 days.");
  if (!int(c.linkHoursAfterClose, 0, 168)) p.push("Link lifetime after close must be 0–168 hours.");
  for (const [cc, list] of Object.entries(c.emergencyNumbers)) {
    if (!/^[A-Z]{2}$/.test(cc)) p.push(`Unknown country code ${cc}.`);
    if (!Array.isArray(list) || list.length > 6) { p.push(`${cc}: up to 6 emergency numbers.`); continue; }
    for (const n of list) {
      if (!n || String(n.label ?? "").trim().length < 2) p.push(`${cc}: every number needs a name (Police, Ambulance…).`);
      if (!/^\+?\d{3,15}$/.test(String(n?.number ?? "").replace(/\s/g, ""))) p.push(`${cc}: "${n?.number}" isn't a phone number.`);
    }
  }
  for (const [cc, on] of Object.entries(c.countries)) if (on && !(c.emergencyNumbers[cc]?.length)) p.push(`Add ${cc}'s emergency numbers before switching Guardian on there.`);
  return p;
}

export const numbersFor = (c: GuardianConfig, cc: string | null | undefined): EmergencyNumber[] => c.emergencyNumbers[String(cc ?? "ZM")] ?? [];
export const numbersLine = (list: EmergencyNumber[]) => list.length ? list.map((n) => `${n.label} ${n.number}`).join(" / ") : "your local emergency number";

/* ------------------------------------------------------------------ SMS budget */

/** How many contact messages may go out now (0 = none). The platform pays; each cap bounds it. */
export function smsAllowance(c: GuardianConfig, used: { incident: number; userToday: number; platformToday: number }, wanted: number): number {
  const left = Math.min(c.sms.perIncident - used.incident, c.sms.perUserPerDay - used.userToday, c.sms.platformPerDay - used.platformToday);
  return Math.max(0, Math.min(wanted, left));
}

/* ------------------------------------------------------------------ contacts */

export const MAX_CONTACTS = 3;
export const CONTACT_CODE_MINUTES = 15, CONTACT_CODE_ATTEMPTS = 5;
export const RELATIONS = ["parent", "partner", "sibling", "child", "relative", "friend", "colleague", "other"] as const;

export function contactProblem(c: { name?: unknown; phone: string | null; relation?: unknown }, existing: { phone: string }[], ownMsisdn: string | null): string | null {
  const name = String(c.name ?? "").trim();
  if (name.length < 2 || name.length > 60) return "Enter the contact's name.";
  if (!c.phone) return "Enter a valid mobile number for the contact.";
  if (ownMsisdn && c.phone === ownMsisdn) return "Your emergency contact must be someone else's number.";
  if (existing.some((e) => e.phone === c.phone)) return "That number is already one of your contacts.";
  if (existing.length >= MAX_CONTACTS) return `You can have up to ${MAX_CONTACTS} emergency contacts. Remove one first.`;
  if (!(RELATIONS as readonly string[]).includes(String(c.relation ?? "other"))) return "Choose how you know them.";
  return null;
}

export const contactInviteSms = (who: string, whoMsisdn: string, code: string) =>
  `SeloNaChipa: ${who} (${whoMsisdn}) wants to add you as an emergency contact. You'd get an SMS with their location if they press SOS. If you agree, give them this code: ${code}. Ignore this message to say no.`;

/** Google Maps link for an exact position (opens the Maps app on any phone). Null when there is no position. */
export const mapsLink = (lat: number, lng: number) => `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
export const mapsLinkOf = (p: { lat?: unknown; lng?: unknown } | null | undefined): string | null => {
  const lat = Number(p?.lat), lng = Number(p?.lng);
  return p?.lat != null && p?.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? mapsLink(lat, lng) : null;
};

/** The SOS text to emergency contacts: the exact position the alert was raised from as a Maps link, then the live page. */
export const sosContactSms = (who: string, msisdn: string, link: string, numbers: EmergencyNumber[], trip?: { plate?: string | null; driver?: string | null } | null, maps?: string | null) =>
  `SeloNaChipa SAFETY ALERT: ${who}${msisdn ? ` (${msisdn})` : ""} needs help${trip ? ` on a trip${trip.driver ? ` with ${trip.driver}` : ""}${trip.plate ? `, plate ${trip.plate}` : ""}` : ""}. ${maps ? `Location: ${maps} Live updates: ${link}` : `Location not available yet. Live page: ${link}`} Call them, or ${numbersLine(numbers)}.`;
/** Sent once when an alert raised without a position gets its first one. */
export const sosLocationSms = (who: string, maps: string, link: string) => `SeloNaChipa SAFETY ALERT: ${who}'s location: ${maps} Live updates: ${link}`;
export const safeContactSms = (who: string) => `SeloNaChipa: ${who} has marked themselves SAFE. Thank you.`;

/* ------------------------------------------------------------------ distress PIN */

/** The distress PIN must be a valid PIN and differ from the login PIN in at least two digits (one slip mustn't trigger it). */
export function distressPinProblem(pin: unknown, loginPinMatches: boolean, digitsDifferentFromLogin: number): string | null {
  if (typeof pin !== "string" || !/^\d{4,6}$/.test(pin)) return "The distress PIN must be 4 to 6 digits.";
  if (loginPinMatches) return "The distress PIN must be different from your login PIN.";
  if (digitsDifferentFromLogin < 2) return "Make the distress PIN differ from your login PIN in at least two digits.";
  return null;
}
export const digitsDifferent = (a: string, b: string) => {
  if (a.length !== b.length) return Math.max(a.length, b.length);
  let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n;
};

/* ------------------------------------------------------------------ retention and links */

export const DAY_MS = 86_400_000;
/** Closed incidents older than this have their location removed. null = purging not confirmed yet. */
export const locationPurgeBefore = (c: GuardianConfig, nowMs: number) => (c.retention.confirmedAt ? nowMs - c.retention.locationDays * DAY_MS : null);

export function linkLive(a: { state?: IncidentState; status?: string; closedAtMs?: number | null; linkRevoked?: boolean }, c: GuardianConfig, nowMs: number): boolean {
  if (a.linkRevoked) return false;
  const closed = a.state ? isTerminal(a.state) : a.status !== "OPEN";
  if (!closed) return true;
  return !!a.closedAtMs && nowMs - a.closedAtMs <= c.linkHoursAfterClose * 3_600_000;
}

/** A phone number as staff see it until they reveal it (audited). */
export const maskPhone = (p: string | null | undefined) => (p ? `${p.slice(0, Math.min(7, p.length - 3))}•••${p.slice(-2)}` : "");
