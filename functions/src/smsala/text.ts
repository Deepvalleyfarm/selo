/** Text and number rules for SMS sent through SMSala (pure, unit-tested). */

const GSM7 = new Set([..."@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"]);
/** These take two of the 160 characters. */
const GSM7_EXT = new Set([..."^{}\\[~]|€"]);

/** Curly quotes, long dashes, "…" and odd spaces become their plain versions; everything else is left alone. */
export function plainText(text: string): string {
  return String(text ?? "").replace(/\r\n/g, "\n")
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'").replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\u2026/g, "...").replace(/[\u00A0\u2000-\u200A\u202F]/g, " ").replace(/[\u200B-\u200D\uFEFF]/g, "");
}
/** Characters (after plainText) that can't be sent as normal SMS text. */
export const nonGsm = (text: string): string[] => [...new Set([...text].filter((c) => !GSM7.has(c) && !GSM7_EXT.has(c)))];
/** Length in SMS characters (extension characters count twice). */
export const gsmLength = (text: string) => [...text].reduce((n, c) => n + (GSM7_EXT.has(c) ? 2 : 1), 0);
/** SMS parts for plain text: one up to 160 characters, then 153 per part. */
export const gsmParts = (text: string) => { const n = gsmLength(text); return n <= 160 ? 1 : Math.ceil(n / 153); };
/** The most text any SMS may carry here (3 parts). Longer text is refused, never cut. */
export const MAX_SMS_LENGTH = 459;

/** Emoji and letters SMS can't carry are dropped (or lose their accent); everything else is unchanged. */
export const smsSafe = (v: unknown): string => plainText(String(v ?? "").replace(/[\t\r\n]+/g, " ")).split("").map((c) => (GSM7.has(c) || GSM7_EXT.has(c) ? c : c.normalize("NFKD").replace(/[^\x20-\x7E]/g, ""))).join("");

/**
 * A name or title placed in a message that carries a code: plain characters only and a fixed maximum length, so an
 * emoji in a shop name can't stop the code and a long title can't push it out of the message.
 */
export function smsName(v: unknown, max: number): string {
  const t = smsSafe(v).replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 2).trim()}..`;
}

export type Network = "airtel" | "mtn" | "zamtel" | "other";
export const NETWORKS: Network[] = ["airtel", "mtn", "zamtel", "other"];
/**
 * 09…, 9…, 260… or +260… → 260XXXXXXXXX. null = not an Airtel (97/77), MTN (96/76) or Zamtel (95/75) mobile number.
 * 055/056/057 are not accepted until ZICTA confirms them.
 */
export function zambianMsisdn(raw: unknown): string | null {
  const s = String(raw ?? "").replace(/[\s\-+().]/g, "");
  const m = /^(?:260|0)?([79][567]\d{7})$/.exec(s);
  return m ? `260${m[1]}` : null;
}
/** The network a number was first issued by. Only a hint: numbers can be ported, so never refuse anyone because of it. */
export function networkOf(msisdn: unknown): Network {
  const p = zambianMsisdn(msisdn)?.[4];
  return p === "7" ? "airtel" : p === "6" ? "mtn" : p === "5" ? "zamtel" : "other";
}

export type MessageType = "1" | "2" | "3";
export const TYPE_LABEL: Record<MessageType, string> = { "1": "promotional", "2": "transactional", "3": "otp" };
/*
 * The only place that decides an event's message type. To move an event (for example delivery codes to OTP, if SMSala
 * confirms that is allowed), add it to the right set here: routing, confirmation checks and sending all follow.
 */
const PROMOTIONAL = new Set(["SMS_PROMO", "FRIEND_INVITE"]);
const OTP = new Set(["OTP_REQUESTED", "GUARDIAN_CONTACT_CODE"]);
/** Promotional (1), transactional (2) or OTP (3), from the event. Anything not listed is transactional. */
export const messageTypeFor = (eventType: string | undefined): MessageType =>
  PROMOTIONAL.has(eventType ?? "") ? "1" : OTP.has(eventType ?? "") ? "3" : "2";

/** Never through SMSala, whatever is chosen: friend invitations stay on Beem until the app sends them from the inviter's own phone. */
const NOT_ON_SMSALA = new Set(["FRIEND_INVITE"]);
export const smsalaAllowed = (eventType: string | undefined) => !NOT_ON_SMSALA.has(eventType ?? "");
/** One event of each type, for showing where each kind of SMS goes. */
export const SAMPLE_EVENT = { otp: "OTP_REQUESTED", transactional: "NOTICE", promotional: "SMS_PROMO" } as const;
export type TypeName = keyof typeof SAMPLE_EVENT;
export const TYPE_NAMES = Object.keys(SAMPLE_EVENT) as TypeName[];

export type DlrState = "delivered" | "failed" | "pending";
const DLR_WORDS = ["none", "enroute", "delivered", "expired", "deleted", "undeliverable", "accepted", "unknown", "rejected"];
/** SMSala delivery status (number or word) → delivered / failed / pending. Anything unrecognised is still pending. */
export function smsalaDlr(status: unknown): DlrState {
  const s = String(status ?? "").trim().toLowerCase();
  const n = /^\d+$/.test(s) ? Number(s) : DLR_WORDS.indexOf(s);
  return n === 2 ? "delivered" : [3, 4, 5, 8].includes(n) ? "failed" : "pending";
}
