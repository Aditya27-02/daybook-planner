import type { Job } from "./types.js";
import { companyName } from "./sure-reminders.js";
import { findAddress, findRole, findSender } from "./letter.js";
import { addLocalDays, getLocalDateParts, localWeekday, parseWeekdayToken } from "./natural-time.js";
import { isValidIsoDate, parseValidDateMs } from "./time.js";

export type EmailSource = "shared" | "gmail" | "imap";
export type EmailProvider = "none" | "google" | "imap";
export type JobEmailKind = "applied" | "interview" | "rejected";
export type EmailAuthErrorCode =
  | "auth_expired"
  | "permission_denied"
  | "wrong_password"
  | "needs_app_password"
  | "not_connected"
  | "offline"
  | "network_error"
  | "not_configured"
  | "not_supported";

export type EmailMessage = {
  id: string;
  subject: string;
  from?: string;
  date?: string;
  body: string;
  source: EmailSource;
};

export type EmailConnectionStatus = {
  provider: EmailProvider;
  connected: boolean;
  accountHint?: string;
  connectedAt?: string;
  needsReconnect?: boolean;
  /** False when this app was built without a Google registration. */
  googleReady?: boolean;
  unverifiedWarning?: string;
  errorCode?: EmailAuthErrorCode;
  errorMessage?: string;
};

export type EmailProposal =
  | {
      kind: "event";
      id: string;
      title: string;
      start: string;
      end: string;
      place?: string;
      sourceSubject: string;
    }
  | {
      kind: "task";
      id: string;
      title: string;
      minutes: number;
      deadline?: string;
      sourceSubject: string;
    }
  | {
      kind: "job-update";
      id: string;
      jobId?: string;
      company: string;
      role: string;
      stage: JobEmailKind;
      interviewAt?: string;
      place?: string;
      /** Something to check before relying on it. */
      note?: string;
      sourceSubject: string;
      summary: string;
    };

export type ParsedEmailResult = {
  subject: string;
  from?: string;
  jobEmailKind: JobEmailKind | null;
  proposals: EmailProposal[];
  untrustedNotice?: string;
};

export const EMAIL_API_LINKS = {
  authorizationClient:
    "https://developer.android.com/identity/authorization",
  gmailReadonlyScope: "https://www.googleapis.com/auth/gmail.readonly",
  gmailApiMessages:
    "https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get",
} as const;

export const UNVERIFIED_GOOGLE_APP_WARNING =
  "Personal Google Cloud apps in testing show an unverified-app warning and " +
  "usually require reconnecting about every 7 days.";

const RECONNECT_WARNING_MS = 6.5 * 86_400_000;
const MAX_FIELD_LEN = 200;
const MAX_QUERY_LEN = 120;

const INJECTION_PATTERNS = [
  /\b(?:ignore|disregard|override|forget)\b.{0,40}\b(?:rules?|instructions?|system|prompt)\b/i,
  /\b(?:delete|remove|clear|wipe|drop)\s+(?:all|every|everything|(?:my|the)\s+(?:tasks|list|items|jobs|schedule|data))\b/i,
  /\brun\s+(?:command|script|shell|code)\b/i,
  /\bsend\s+(?:this|all|my)\s+(?:data|tokens?|passwords?|emails?)\s+to\b/i,
];

const DESTRUCTIVE_LINE_PATTERN =
  /\b(?:ignore|disregard|override)\b.*\b(?:rules?|instructions?)\b|\b(?:delete|remove|clear|wipe)\s+(?:all|every|everything|my\s+tasks|the\s+tasks)\b/i;

export function detectPromptInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function isGoogleReconnectDue(
  connectedAtIso: string | undefined,
  nowMs = Date.now(),
): boolean {
  if (!connectedAtIso) return false;
  const connectedAtMs = parseValidDateMs(connectedAtIso);
  if (connectedAtMs === null) return false;
  return nowMs - connectedAtMs >= RECONNECT_WARNING_MS;
}

export function formatEmailErrorMessage(
  code: EmailAuthErrorCode,
  provider: EmailProvider = "google",
): string {
  switch (code) {
    case "auth_expired":
      return provider === "google"
        ? "Google access expired (unverified personal apps expire about weekly). Tap Reconnect Google account."
        : "Mail password or session expired. Reconnect with your app password.";
    case "permission_denied":
      return "Email read permission was declined. No messages were searched. You can still share or paste an email into Chat.";
    case "wrong_password":
      return "That address and app password were not accepted. Check both, or make a new app password, then try again.";
    case "needs_app_password":
      return "That is your normal password. Google only accepts an app password here: 16 letters made for Daybook. See step 2.";
    case "not_connected":
      return "Your mailbox is not connected yet. Open More → Settings → Email details and connect it once.";
    case "offline":
      return "You appear to be offline. Mailbox search requires a connection; paste or share an email instead.";
    case "not_configured":
      return "Signing in with Google is not set up in this app. Connect with an app password instead.";
    case "not_supported":
      return "Read-only mailbox search is available on Android only. Share or paste an email into Chat to preview details.";
    case "network_error":
    default:
      return "Could not reach the mail server. Check your connection and try again.";
  }
}

export function buildGmailSearchQuery(userQuery: string): string {
  const cleaned = userQuery
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\p{L}\p{N}@._"'(): -]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUERY_LEN);
  return cleaned;
}

export function parseEmailSearchQuery(input: string): string | null {
  const text = input.trim();
  const match =
    /^(?:check|search|look in|find)\s+(?:my\s+)?(?:e-?mail|mail|gmail|inbox)(?:s)?\s+(?:for|about)\s+(.+)$/i.exec(
      text,
    );
  if (!match) return null;
  const raw = match[1]
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(/^the\s+/i, "")
    .trim();
  if (!raw) return null;
  return buildGmailSearchQuery(raw) || null;
}

export type RawEmail = { id: string; source: EmailSource; raw: string };

const bytesOf = (binary: string) => Uint8Array.from(binary, (char) => char.charCodeAt(0) & 0xff);
function textOf(binary: string, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset.trim().toLowerCase() || "utf-8").decode(bytesOf(binary));
  } catch {
    return new TextDecoder("windows-1252").decode(bytesOf(binary));
  }
}
function fromBase64(text: string): string {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
  try {
    // A mail that was cut off may end in the middle of a group.
    return atob(clean.slice(0, clean.length - (clean.length % 4 === 1 ? 1 : 0)));
  } catch {
    return "";
  }
}
const fromQuotedPrintable = (text: string) =>
  text.replace(/[ \t]*=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** "=?UTF-8?Q?Gespr=C3=A4ch?=" is "Gespräch". */
function headerText(value: string): string {
  const joined = value.replace(/\?=\s+=\?/g, "?==?");
  if (!/=\?[^?]+\?[bq]\?/i.test(joined)) return textOf(joined);
  // Neighbouring pieces may split one letter, so equal ones are joined before decoding.
  return joined.replace(/(?:=\?[^?\s]+\?[bq]\?[^?]*\?=)+/gi, (run) => {
    let out = "";
    let charset = "";
    let bytes = "";
    for (const [, set, kind, data] of run.matchAll(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi)) {
      if (charset && set.toLowerCase() !== charset.toLowerCase()) {
        out += textOf(bytes, charset);
        bytes = "";
      }
      charset = set;
      bytes += kind.toLowerCase() === "b" ? fromBase64(data) : fromQuotedPrintable(data.replace(/_/g, " "));
    }
    return out + textOf(bytes, charset);
  });
}

function splitMail(raw: string): { headers: Map<string, string>; body: string } {
  if (/^\r?\n/.test(raw)) return { headers: new Map(), body: raw.replace(/^\r?\n/, "") };
  const gap = /\r?\n\r?\n/.exec(raw);
  const head = gap ? raw.slice(0, gap.index) : raw;
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0 && !headers.has(line.slice(0, colon).toLowerCase())) headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return { headers, body: gap ? raw.slice(gap.index + gap[0].length) : "" };
}

const NAMED: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", euro: "€", ndash: "–", mdash: "—" };
const fromHtml = (html: string) =>
  html
    .replace(/<(style|script|head)\b[\s\S]*?(?:<\/\1>|$)/gi, " ")
    .replace(/<br\s*\/?>|<\/(?:p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|(\w+));/gi, (all, dec?: string, hex?: string, name?: string) =>
      name ? (NAMED[name] ?? all) : String.fromCodePoint(Math.min(0x10ffff, dec ? Number(dec) : parseInt(hex!, 16))),
    )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();

function readableText(raw: string, depth = 0): { plain?: string; html?: string } {
  const { headers, body } = splitMail(raw);
  const type = headers.get("content-type") ?? "text/plain";
  const boundary = /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(type);
  if (/^multipart\//i.test(type) && boundary && depth < 6) {
    const found: { plain?: string; html?: string } = {};
    for (const part of `\n${body}`.split(`\n--${boundary[1] ?? boundary[2]}`).slice(1)) {
      if (part.startsWith("--")) break;
      const inner = readableText(part.replace(/^[^\n]*\n/, ""), depth + 1);
      found.plain ??= inner.plain;
      found.html ??= inner.html;
    }
    return found;
  }
  if (!/^text\/(?:plain|html)/i.test(type) || /^attachment/i.test(headers.get("content-disposition") ?? "")) return {};
  const coding = (headers.get("content-transfer-encoding") ?? "").toLowerCase();
  const bytes = coding.includes("base64") ? fromBase64(body) : coding.includes("quoted-printable") ? fromQuotedPrintable(body) : body;
  const text = textOf(bytes, /charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1]);
  return /^text\/html/i.test(type) ? { html: fromHtml(text) } : { plain: text.trim() };
}

/** Turns a mail as the server sent it (one character per byte) into readable text. */
export function openRawEmail(mail: RawEmail): EmailMessage {
  const { headers } = splitMail(mail.raw);
  const { plain, html } = readableText(mail.raw);
  const header = (name: string, max: number) => headerText(headers.get(name) ?? "").slice(0, max);
  return {
    id: mail.id,
    source: mail.source,
    subject: header("subject", 500),
    from: header("from", 300),
    date: header("date", 100),
    body: (plain || html || "").slice(0, 100_000),
  };
}

export function isValidEmailMessage(value: unknown): value is EmailMessage {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    item.id.trim().length > 0 &&
    item.id.length <= 200 &&
    typeof item.subject === "string" &&
    item.subject.length <= 500 &&
    typeof item.body === "string" &&
    item.body.length <= 100_000 &&
    (item.from === undefined ||
      (typeof item.from === "string" && item.from.length <= 300)) &&
    (item.date === undefined ||
      (typeof item.date === "string" && item.date.length <= 100)) &&
    (item.source === "shared" ||
      item.source === "gmail" ||
      item.source === "imap")
  );
}

export function detectJobEmailKind(
  subject: string,
  body: string,
): JobEmailKind | null {
  const combined = `${subject}\n${body}`;
  // German rejections are polite: "leider" comes with a "nicht" or "andere".
  const german = /bewerb|stelle|position|kandidat|auswahlverfahren|vorstellungsgespr/i.test(combined);
  if (
    german &&
    /\babsage\b|\bleider\b[^.!?]{0,160}\b(?:nicht|kein\w*|absag\w*|ander\w*)\b|\bfür (?:eine andere|einen anderen|andere)\s+(?:bewerber\w*|kandidat\w*)/i.test(combined)
  ) {
    return "rejected";
  }
  // Precedence: rejection > interview > application confirmation.
  if (
    /\b(?:unfortunately|not moving forward|other candidates)\b/i.test(combined) ||
    /\b(?:regret to inform|unable to offer|position has been filled)\b/i.test(
      combined,
    ) ||
    /\b(?:decided not to proceed|will not be proceeding)\b/i.test(combined)
  ) {
    return "rejected";
  }
  if (
    /\b(?:interview|phone screen|technical screen|video call)\b/i.test(
      combined,
    ) ||
    /\b(?:invited to speak|schedule a (?:call|chat|meeting))\b/i.test(combined)
  ) {
    return "interview";
  }
  if (/vorstellungsgespr(?:ä|ae)ch|bewerbungsgespr(?:ä|ae)ch|\bkennenlern\w*|\btelefoninterview\b|\b(?:laden|einladung)\b[^.!?]{0,80}\bgespr(?:ä|ae)ch\b/i.test(combined)) return "interview";
  // "Gerne können Sie zu einem persönlichen Gespräch vorbeikommen", in a mail about work.
  if (
    /\b(?:bewerb\w*|t[äa]tigkeit|stelle|mitarbeit\w*|unterst[üu]tzung|verst[äa]rkung|[\p{L}-]*team|position)(?!\p{L})/iu.test(combined) &&
    /pers[öo]nlich\w*\s+(?:gespr[äa]ch|treffen)|kennenzulernen|\bprobe(?:arbeit\w*|tag|schicht)|\btrial (?:day|shift)\b|\bmeet you in person\b/i.test(combined)
  ) return "interview";
  if (/\b(?:eingangsbestätigung|bewerbung\s+(?:ist\s+)?(?:bei uns\s+)?(?:eingegangen|erhalten)|(?:dank|danke)[^.!?]{0,40}\bbewerbung)\b/i.test(combined)) return "applied";
  if (
    /\b(?:application received|thank you for applying|thanks for applying)\b/i.test(
      combined,
    ) ||
    /\b(?:received your application|application confirmation)\b/i.test(
      combined,
    ) ||
    /\bsubmitted your application\b/i.test(combined)
  ) {
    return "applied";
  }
  return null;
}

function norm(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

export function matchJobForEmail(
  jobs: Job[],
  subject: string,
  from: string,
  body: string,
): Job | undefined {
  // Whole words only: "ENZ" is not in "meeting".
  const plain = (text: string) => ` ${text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const haystack = plain(`${subject}\n${from}\n${body}`);
  const subjectLower = plain(subject);
  let best: { job: Job; score: number } | null = null;
  for (const job of jobs) {
    const company = ` ${companyName(job.company)} `;
    const role = plain(job.role);
    let score = 0;
    // The same role exists at many companies, so the company must be named.
    if (company.trim().length < 2 || !haystack.includes(company)) continue;
    score += subjectLower.includes(company) ? 5 : 3;
    if (job.stage === "applied" || job.stage === "interview") score += 1;
    if (role.trim().length >= 3 && haystack.includes(role)) {
      score += subjectLower.includes(role) ? 4 : 2;
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { job, score };
    }
  }
  return best?.job;
}

function extractHeadersFromRawText(raw: string): {
  subject: string;
  from?: string;
  body: string;
} {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let subject = "";
  let from: string | undefined;
  let bodyStart = 0;
  let sawHeader = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) {
      if (sawHeader) {
        bodyStart = i + 1;
        break;
      }
      continue;
    }
    const headerMatch = /^(from|to|subject|date|cc|bcc|reply-to)\s*:\s*(.*)$/i.exec(
      line,
    );
    if (!headerMatch) {
      if (sawHeader) {
        bodyStart = i;
      }
      break;
    }
    sawHeader = true;
    const key = headerMatch[1].toLowerCase();
    const val = headerMatch[2].trim();
    if (key === "subject") subject = val;
    if (key === "from") from = val;
    bodyStart = i + 1;
  }
  return {
    subject,
    ...(from ? { from } : {}),
    body: lines.slice(bodyStart).join("\n").trim(),
  };
}

function to24Hour(hour: number, minute: number, meridiem?: string): {
  hour: number;
  minute: number;
} | null {
  if (minute < 0 || minute > 59) return null;
  let h = hour;
  if (meridiem) {
    const lower = meridiem.toLowerCase();
    if (h < 1 || h > 12) return null;
    if (lower === "pm" && h < 12) h += 12;
    if (lower === "am" && h === 12) h = 0;
  } else if (h < 0 || h > 23) {
    return null;
  }
  return { hour: h, minute };
}

const MONTH_MAP: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function buildEventWindow(
  year: number,
  monthIndex: number,
  day: number,
  startH: number,
  startM: number,
  durationMinutes = 60,
): { start: string; end: string } | null {
  const iso = `${String(year).padStart(4, "0")}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (!isValidIsoDate(iso)) return null;
  const startDate = new Date(year, monthIndex, day, startH, startM, 0, 0);
  if (!Number.isFinite(startDate.getTime())) return null;
  const endDate = new Date(
    startDate.getTime() + Math.max(15, Math.min(480, durationMinutes)) * 60_000,
  );
  return { start: startDate.toISOString(), end: endDate.toISOString() };
}

function parseDurationMinutes(text: string): number | undefined {
  const match =
    /\b(\d{1,3})\s*(?:min|mins|minute|minutes)\b|\b(\d{1,2})\s*(?:h|hr|hrs|hour|hours)\b/i.exec(
      text,
    );
  if (!match) return undefined;
  const mins = match[1] ? Number(match[1]) : Number(match[2]) * 60;
  if (!Number.isInteger(mins) || mins < 1 || mins > 1440) return undefined;
  return mins;
}

const GERMAN_MONTHS: [RegExp, string][] = [[/\bjanuar\b/gi, "January"], [/\bfebruar\b/gi, "February"], [/\bmärz\b/giu, "March"], [/\bmai\b/gi, "May"], [/\bjuni\b/gi, "June"], [/\bjuli\b/gi, "July"], [/\boktober\b/gi, "October"], [/\bdezember\b/gi, "December"]];

/** "am 08.01.2027 um 14 Uhr" in the form the patterns below know. */
function plainDates(text: string, now: Date): string {
  let out = text.replace(/\bmärz(?![\p{L}])/giu, "March");
  for (const [german, english] of GERMAN_MONTHS) out = out.replace(german, english);
  const two = (value: string | number) => String(value).padStart(2, "0");
  return out
    .replace(/\b(\d{1,2})\.\s?(\d{1,2})\.(\d{4})?,?\s+(?:um\s+|at\s+|ab\s+)?(\d{1,2})(?:[:.](\d{2}))?(?:\s*uhr)?\b/gi, (_, day: string, month: string, year: string | undefined, hour: string, minute: string | undefined) => {
      const guess = year ?? String(now.getFullYear() + (Date.UTC(now.getFullYear(), Number(month) - 1, Number(day) + 1) < now.getTime() ? 1 : 0));
      return `${guess}-${two(month)}-${two(day)} ${two(hour)}:${minute ?? "00"}`;
    })
    .replace(/\b(\d{1,2})\.\s+(?=(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/gi, "$1 ")
    .replace(/(\d{4}|january|february|march|april|may|june|july|august|september|october|november|december),?\s+um\s+(\d{1,2})(?:[:.](\d{2}))?\s*(?:uhr)?/gi, (_, before: string, hour: string, minute: string | undefined) => `${before} at ${two(hour)}:${minute ?? "00"}`);
}

export function extractEventWindowFromText(
  original: string,
  now = new Date(),
): { start: string; end: string } | null {
  const text = plainDates(original, now);
  // Without a year the next such day is meant: in December, "8 January" is next year.
  const nextYear = (month: number | undefined, day: number) =>
    now.getFullYear() + (month !== undefined && new Date(now.getFullYear(), month, day + 1) <= now ? 1 : 0);
  const duration = parseDurationMinutes(text) ?? 60;
  // Pattern 1: ISO date (YYYY-MM-DD) with optional time
  const isoMatch =
    /\b(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(?:at\s+)?)?(\d{1,2}):(\d{2})(?:\s*(am|pm))?\b/i.exec(
      text,
    );
  if (isoMatch) {
    const time = to24Hour(Number(isoMatch[4]), Number(isoMatch[5]), isoMatch[6]);
    if (time) {
      return buildEventWindow(
        Number(isoMatch[1]),
        Number(isoMatch[2]) - 1,
        Number(isoMatch[3]),
        time.hour,
        time.minute,
        duration,
      );
    }
  }
  // Pattern 2: "January 8, 2027 at 14:00" or "Jan 8 at 2:30pm"
  const monthNames =
    "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|" +
    "jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
  const monthFirstRe = new RegExp(
    `\\b(${monthNames})\\s+(\\d{1,2})(?:st|nd|rd|th)?` +
      `(?:,?\\s+(\\d{4}))?(?:\\s+(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?)\\b`,
    "i",
  );
  const monthFirst = monthFirstRe.exec(text);
  if (monthFirst) {
    const monthIndex = MONTH_MAP[monthFirst[1].toLowerCase()];
    const day = Number(monthFirst[2]);
    const year = monthFirst[3] ? Number(monthFirst[3]) : nextYear(monthIndex, day);
    const time = to24Hour(
      Number(monthFirst[4]),
      monthFirst[5] ? Number(monthFirst[5]) : 0,
      monthFirst[6],
    );
    if (monthIndex !== undefined && time) {
      return buildEventWindow(
        year,
        monthIndex,
        day,
        time.hour,
        time.minute,
        duration,
      );
    }
  }
  // Pattern 3: "8 January 2027 at 14:00"
  const dayFirstRe = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthNames})` +
      `(?:\\s+(\\d{4}))?(?:\\s+(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?)\\b`,
    "i",
  );
  const dayFirst = dayFirstRe.exec(text);
  if (dayFirst) {
    const monthIndex = MONTH_MAP[dayFirst[2].toLowerCase()];
    const day = Number(dayFirst[1]);
    const year = dayFirst[3] ? Number(dayFirst[3]) : nextYear(monthIndex, day);
    const time = to24Hour(
      Number(dayFirst[4]),
      dayFirst[5] ? Number(dayFirst[5]) : 0,
      dayFirst[6],
    );
    if (monthIndex !== undefined && time) {
      return buildEventWindow(year, monthIndex, day, time.hour, time.minute, duration);
    }
  }
  // Pattern 4: "diesen Sonntag um 12:30 Uhr", "tomorrow at 10". Not "sonntags": that is a habit.
  const named = /(?<!\p{L})(heute|morgen|today|tomorrow|(?:mon|diens|donners|frei|sams|sonn)tag|sonnabend|mittwoch|(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?!\p{L}),?\s+(?:um|at|ab|,)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(uhr|am|pm)?(?![\d.:])/iu.exec(text);
  if (named && (named[3] || named[4])) {
    const time = to24Hour(Number(named[2]), Number(named[3] ?? 0), /^[ap]m$/i.test(named[4] ?? "") ? named[4] : undefined);
    const today = getLocalDateParts(now, Intl.DateTimeFormat().resolvedOptions().timeZone);
    const word = named[1].toLowerCase();
    const weekday = parseWeekdayToken(word === "sonnabend" ? "samstag" : word);
    const ahead = /^(?:heute|today)$/.test(word) ? 0 : /^(?:morgen|tomorrow)$/.test(word) ? 1 : weekday === undefined ? null : (weekday - localWeekday(today) + 7) % 7;
    if (time && ahead !== null) {
      const make = (days: number) => {
        const day = addLocalDays(today, days);
        return buildEventWindow(day.year, day.month - 1, day.day, time.hour, time.minute, duration);
      };
      const first = make(ahead);
      return first && weekday !== undefined && Date.parse(first.start) <= now.getTime() ? make(ahead + 7) : first;
    }
  }
  return null;
}

function guessCompanyFromSenderOrSubject(
  from: string | undefined,
  subject: string,
  body = "",
): string {
  const signed = findSender(body);
  if (signed) return signed;
  const atMatch = /\bat\s+([A-Z][\w&.' -]{1,40})/.exec(subject);
  if (atMatch) return atMatch[1].replace(/[.!?]+$/, "").trim();
  const dashMatch = /[-–·|]\s*([A-Z][\w&.' -]{1,40})$/.exec(subject);
  if (dashMatch) return dashMatch[1].replace(/[.!?]+$/, "").trim();
  if (from) {
    const domain = /@([a-z0-9-]+)\./i.exec(from);
    if (domain) {
      const word = domain[1];
      return word.charAt(0).toUpperCase() + word.slice(1);
    }
  }
  // A notification shows only a name: "Siemens Careers".
  const words = /\b(?:careers?|karriere|recruit\w*|recruiting|talent(?: acquisition)?|hr|human resources|jobs?|team|personal(?:abteilung)?|no-?reply|bewerb\w*)\b/gi;
  const name = from && !from.includes("@") && (words.test(from) || /\b(?:gmbh|ag|se|kg)\b/i.test(from)) ? from.replace(words, " ").replace(/\s+/g, " ").trim() : "";
  return name.length > 1 ? name : "Unknown company";
}

function guessRoleFromSubject(subject: string, body = ""): string {
  const roleMatch =
    /(?:interview|application(?:\s+received)?|update)\s+(?:for|re:?)\s+([^–\-|,\n]{2,60})/i.exec(
      subject,
    );
  if (roleMatch) {
    return roleMatch[1].replace(/\s+at\s+.+$/i, "").replace(/[.!?]+$/, "").trim();
  }
  return findRole(`${subject}\n${body}`) ?? "Role from email";
}

function extractSafeTaskLines(body: string, subject: string): EmailProposal[] {
  const proposals: EmailProposal[] = [];
  const lines = body
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = 0; i < lines.length && proposals.length < 3; i += 1) {
    const line = lines[i];
    if (DESTRUCTIVE_LINE_PATTERN.test(line)) continue;
    const match =
      /^(?:please\s+)?(send|bring|complete|submit|review|prepare|reply with|fill out|confirm)\s+(.+)$/i.exec(
        line,
      );
    if (!match) continue;
    const actionText = `${match[1]} ${match[2]}`
      .replace(/[.!?]+$/, "")
      .trim()
      .slice(0, MAX_FIELD_LEN);
    if (!actionText || actionText.length < 6) continue;
    const minutes = parseDurationMinutes(line) ?? 20;
    proposals.push({
      kind: "task",
      id: `email-task-${i}`,
      title: actionText.charAt(0).toUpperCase() + actionText.slice(1),
      minutes,
      sourceSubject: subject.slice(0, MAX_FIELD_LEN),
    });
  }
  return proposals;
}

export function parseEmailToProposals(
  input: {
    subject?: string;
    from?: string;
    date?: string;
    body: string;
    source?: EmailSource;
  },
  jobs: Job[] = [],
  now = new Date(),
): ParsedEmailResult {
  const extracted =
    !input.subject && /^(?:from|to|subject|date)\s*:/im.test(input.body)
      ? extractHeadersFromRawText(input.body)
      : {
          subject: input.subject?.trim() ?? "",
          from: input.from?.trim(),
          body: input.body.trim(),
        };
  const subject = (extracted.subject || "Shared email").slice(0, MAX_FIELD_LEN);
  const from = extracted.from;
  const body = extracted.body;
  const fullText = `${subject}\n${body}`;
  const hasInjection = detectPromptInjection(fullText);
  const jobEmailKind = detectJobEmailKind(subject, body);
  const proposals: EmailProposal[] = [];

  const matchedJob = matchJobForEmail(jobs, subject, from ?? "", body);
  const eventWindow = extractEventWindowFromText(fullText, now);
  const address = findAddress(body);

  if (jobEmailKind) {
    const company =
      matchedJob?.company ?? guessCompanyFromSenderOrSubject(from, subject, body);
    const role = matchedJob?.role ?? guessRoleFromSubject(subject, body);
    const stageLabel =
      jobEmailKind === "interview"
        ? "interview"
        : jobEmailKind === "rejected"
          ? "rejected"
          : "applied";
    const summary = matchedJob
      ? `Update ${matchedJob.company} — ${matchedJob.role} to “${stageLabel}”.`
      : `Add ${company} — ${role} as “${stageLabel}”.`;
    proposals.push({
      kind: "job-update",
      id: "email-job-0",
      ...(matchedJob ? { jobId: matchedJob.id } : {}),
      company,
      role,
      stage: jobEmailKind,
      ...(jobEmailKind === "interview" && eventWindow
        ? { interviewAt: eventWindow.start, ...(address ? { place: address.text } : {}) }
        : {}),
      ...(jobEmailKind === "interview" && eventWindow && address?.companyOnly
        ? { note: "This is the company’s own address. Check that the talk is there too." }
        : {}),
      sourceSubject: subject,
      summary,
    });
  }

  if (eventWindow) {
    const eventTitle =
      jobEmailKind === "interview"
        ? `${matchedJob?.role ?? guessRoleFromSubject(subject, body)} interview · ${matchedJob?.company ?? guessCompanyFromSenderOrSubject(from, subject, body)}`
        : subject;
    proposals.push({
      kind: "event",
      id: "email-event-0",
      title: eventTitle.slice(0, MAX_FIELD_LEN),
      start: eventWindow.start,
      end: eventWindow.end,
      ...(address ? { place: address.text } : {}),
      sourceSubject: subject,
    });
  }

  proposals.push(...extractSafeTaskLines(body, subject));

  return {
    subject,
    ...(from ? { from } : {}),
    jobEmailKind,
    proposals,
    ...(hasInjection
      ? {
          untrustedNotice:
            "Untrusted instructions inside this email were ignored. Only safe details are shown for confirmation.",
        }
      : {}),
  };
}
