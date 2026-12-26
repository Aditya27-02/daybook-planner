import { parseMoneyAmountMinor, type MoneyKind } from "./money.js";
import { detectJobEmailKind, type JobEmailKind } from "./email.js";
import { plainRupees } from "./region.js";
import type { SavedTrip } from "./trips.js";
import type { Event } from "./types.js";

export type SignalKind = "trip" | "payment" | "parcel" | "mail";

/** Mail apps show sender, subject and first lines in their notifications. */
export const MAIL_APPS = new Set(["com.google.android.gm", "com.samsung.android.email.provider", "com.microsoft.office.outlook"]);

/** Apps whose notifications are worth reading; the list can be changed. */
export const SUGGESTED_SIGNAL_APPS: Record<string, SignalKind> = {
  "de.hafas.android.db": "trip",
  "de.hafas.android.nahsh": "trip",
  "de.hochbahn.hvvswitch": "trip",
  "com.irctc.main.app": "trip",
  "cris.org.in.prs.ima": "trip",
  "com.whereismytrain.android": "trip",
  "com.ixigo.train.ixitrain": "trip",
  "com.confirmtkt.lite": "trip",
  "com.flipkart.android": "parcel",
  "in.amazon.mShop.android.shopping": "parcel",
  "com.google.android.apps.nbu.paisa.user": "payment",
  "com.phonepe.app": "payment",
  "net.one97.paytm": "payment",
  "in.org.npci.upiapp": "payment",
  "de.dhl.paket": "parcel",
  "de.hermes.app": "parcel",
  "com.dpd.android": "parcel",
  "com.amazon.mShop.android.shopping": "parcel",
  "com.paypal.android.p2pmobile": "payment",
  "com.transferwise.android": "payment",
  "com.myklarnamobile": "payment",
  "se.tfbank.tfbankmobile": "payment",
  "com.samsung.android.spay": "payment",
  "com.google.android.apps.walletnfcrel": "payment",
};

export type SignalReading =
  | { type: "mail"; about: JobEmailKind; from: string; subject: string; body: string }
  | { type: "trip"; line?: string; delayMinutes?: number; cancelled: boolean; partly?: boolean; platform?: string }
  | { type: "payment"; amountMinor: number; currency: string; shop: string; kind: MoneyKind }
  | { type: "parcel"; state: "ready" | "today"; place?: string; until?: string };

const AMOUNT =
  /(?:(€|\$|£|₹|EUR|USD|GBP|INR|Rs\.?|CHF|DKK|kr)\s*(\d{1,3}(?:[.,' ]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?!\d))|(?:(\d{1,3}(?:[.,' ]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)\s*(€|\$|£|₹|EUR|USD|GBP|INR|CHF|DKK|kr)(?![a-z]))/i;
const PAID =
  /\b(?:paid|you sent|sent INR|INR\s?[\d.,]+ (?:was |has been )?sent to|payment (?:of|to|at|successful|complete(?:d)?)|purchase|spent|charged|debited|card (?:used|payment)|bezahlt|zahlung (?:von|an|bei|über|erfolgreich|abgeschlossen)|gezahlt|gekauft|neuer kauf|kartenzahlung|einkauf|ausgegeben|abgebucht|abbuchung|lastschrift|belastet|(?:du hast|sie haben) .{0,80}gesendet)\b/i;
const REFUNDED = /\b(?:refund(?:ed)?|r[üu]ckerstattung|erstattet|erstattung)\b/i;
// Money coming in, offers, failed payments and things still to be paid are not spending.
const NOT_SPENDING =
  /\b(?:received|erhalten|eingegangen|credited|gutschrift|sent you|declined|failed|abgelehnt|fehlgeschlagen|nicht (?:erfolgreich|m[öo]glich)|due|f[äa]llig|overdue|cashback|discount|rabatt|gutschein|voucher|offer|angebot|save up to|sparen|request(?:ed|s)?|angefordert|limit)\b/i;
/** Wallets only announce card payments, often as just a shop and an amount. */
const WALLETS = new Set(["com.google.android.apps.walletnfcrel", "com.samsung.android.spay"]);
const CURRENCIES: Record<string, string> = { "€": "EUR", $: "USD", "£": "GBP", "₹": "INR", RS: "INR", "RS.": "INR", KR: "DKK" };

function readPayment(app: string, title: string, message: string): SignalReading | null {
  // "Your balance is now 100 €" is said beside a payment and is not one.
  const text = plainRupees(message)
    // Which of your accounts it was is not the shop.
    .replace(/\b(?:from|in|on|your)\s+(?:your\s+)?(?:[\p{L}&]+\s+){0,4}(?:a\/c|ac|acct|account)\b(?:\s*(?:no\.?|ending(?: with| in)?)?\s*[x*\d]+)?/giu, " ")
    // "Acct debited for 250; SHOP credited": the money went to the shop.
    .replace(/(\bdebited\b[^;]*);\s*([^;.]{2,40}?)\s+credited\b/i, "$1 at $2")
    // "Avl limit: 1,00,000" is what is left on the card.
    .replace(/\b(?:avl\.?|avail(?:able)?)\s*(?:credit\s*)?(?:limit|lmt|bal(?:ance)?)\b[^\n;]*/gi, " ")
    .replace(/\bto\s+VPA\s+([\w.-]+)@\w+/gi, "to $1")
    .split(/(?<=[.!?])\s+(?=\p{Lu})/u)
    .filter((part) => !/\b(?:balance|guthaben|kontostand)\b/i.test(part))
    .join(" ");
  const all = `${title}. ${text}`;
  const card = WALLETS.has(app) && !/\b(?:ticket|pass|coupon|points|punkte)\b/i.test(all);
  const kind: MoneyKind | null = REFUNDED.test(all) ? "refund" : card || PAID.test(all) ? "expense" : null;
  if (!kind || NOT_SPENDING.test(all)) return null;
  const amount = AMOUNT.exec(all);
  if (!amount) return null;
  const sign = (amount[1] ?? amount[4]).toUpperCase();
  const currency = CURRENCIES[sign] ?? sign;
  const parsed = parseMoneyAmountMinor(amount[2] ?? amount[3], currency);
  if (!parsed || parsed.amountMinor <= 0) return null;
  const shop = (
    /(?:\b(?:at|to|from|bei|an|von)\s+)(?!\d|€|EUR\b|INR\b|the card\b|deiner?\b|your\b|ihrer?\b)([^.!?\n,;(]{2,60}?)(?=\s+(?:with|using|on|for|was|has|is|mit|bezahlt|gezahlt|gesendet|ausgegeben|gekauft|ist|wurde|am|über|in H[öo]he|via|upi|ref|avl)\b|\s+(?:€|EUR)|\s*[.!?\n,;(]|$)/i.exec(
      `${text}.`,
    )?.[1] ??
    /^you paid (\D+)$/i.exec(title)?.[1] ??
    (!PAID.test(title) && !AMOUNT.test(title) && !REFUNDED.test(title) ? title : "")
  ).trim();
  return { type: "payment", amountMinor: parsed.amountMinor, currency, shop: shop.slice(0, 80), kind };
}

const LINE = /\b(RE|RB|ICE|IC|EC|ECE|S|U|FLX|Bus|AKN|A|NBE|ME|RJ|NJ)\s?-?(\d{1,5})\b/i;
/** Trains in India go by a five-digit number: "Train 12345 is running late", "12345 Musterpur Express". */
const TRAIN_NUMBER = /\btrain\b[^\d]{0,20}(\d{5})\b|\b(\d{5})\b(?=[^\d]{0,60}\b(?:express|exp|mail|rajdhani|shatabdi|duronto|vande|superfast|sf|passenger|special)\b)/i;
const LATE = /\b(?:late|delay(?:ed|s)?|sp[äa]ter|versp[äa]t(?:et|ung|ungen))\b|\+(?=\s*\d)/gi;
/** "No delays", "fällt nicht aus": the opposite of news. */
const NOT_SO =
  /\b(?:nicht|not|keine?|no|ohne|without)\s+(?:any\s+|weiteren?\s+|further\s+)?(?:delay(?:ed|s)?|late|cancell?ed|versp[äa]t(?:et|ung|ungen)|gestrichen|storniert|ausfall)\b/gi;
/** Words up to the verb, as long as they do not name a train: "Reservierung für Wagen storniert". */
const NO_TRAIN = String.raw`(?:(?!\b(?:zug|train|fahrt|trip|(?:RE|RB|ICE?|ECE?|S|U|FLX|Bus|AKN|NBE|ME|RJ|NJ)\s?-?\d))[^.!?\n]){0,60}?`;
const GONE = String.raw`\b(?:cancell?ed|entf[äa]llt|entfallen|storniert|f[äa]llt aus|fallen aus)\b`;
const SEAT_GONE = new RegExp(String.raw`\b(?:\w*reservierung|reservation|ticket|buchung|booking)\b${NO_TRAIN}${GONE}`, "gi");
/** The train runs, but not everywhere. */
const PARTLY = new RegExp(
  [
    String.raw`\b(?:halte?|stops?)\b${NO_TRAIN}${GONE}`,
    String.raw`\b(?:teilausfall|haltausf[äa]lle?)\b`,
    String.raw`\bpart(?:ly|ially) cancell?ed\b|\bcancell?ed between\b`,
    String.raw`\bf[äa]llt\b[^.!?\n]{0,20}\bzwischen\b[^.!?\n]{0,80}\baus\b`,
    String.raw`\b(?:h[äa]lt|verkehrt)\b[^.!?\n]{0,20}\bnicht (?:in|[üu]ber|bis|zwischen)\b`,
    String.raw`\b(?:does not|will not|won't|doesn't) stop (?:at|in)\b`,
  ].join("|"),
  "gi",
);
const CANCELLED =
  /\b(?:cancell?ed|f[äa]llt(?:\s+(?!nicht\b)[\p{L}]+){0,3}\s+aus|ausfall|entf[äa]llt|storniert|gestrichen|verkehrt\b[^.!?\n]{0,20}\bnicht)(?!\p{L})/iu;
const CLOCK = String.raw`(\d{1,2}):(\d{2})(?:\s*Uhr)?`;
const NEW_THEN_OLD = new RegExp(
  String.raw`\b${CLOCK}[\s,;(]*(?:statt|instead of|geplant|planm[äa][ßs]+ig|urspr[üu]nglich|eigentlich|scheduled|originally|previously)(?:\s+(?:um|at|for))?[\s:]*${CLOCK}`,
  "i",
);
const OLD_THEN_NEW = new RegExp(
  String.raw`\b${CLOCK}[\s,;(]*(?:jetzt|nun|now|neue Abfahrt(?:szeit)?|new departure(?: time)?|voraussichtlich|expected)(?:\s+(?:um|at))?[\s:]*${CLOCK}`,
  "i",
);
/** "16:39 → 18:20" alone can be a whole journey, so it needs a word about a change. */
const MOVED_TO = new RegExp(String.raw`\b${CLOCK}\s*(?:→|->|auf|to)\s*${CLOCK}`, "i");
const CHANGE = /\b(?:verschoben|verschiebt|ge[äa]ndert|[äa]nderung|changed?|moved|rescheduled|delayed|versp[äa]t(?:et|ung))(?!\p{L})/iu;

/** Minutes from the old clock time to the new one; earlier or far away is no delay. */
function minutesMoved(text: string): number | undefined {
  const newFirst = NEW_THEN_OLD.exec(text);
  const match = newFirst ?? OLD_THEN_NEW.exec(text) ?? (CHANGE.test(text) ? MOVED_TO.exec(text) : null);
  if (!match) return undefined;
  const [first, second] = [Number(match[1]) * 60 + Number(match[2]), Number(match[3]) * 60 + Number(match[4])];
  const moved = ((newFirst ? first - second : second - first) + 1440) % 1440;
  return moved > 0 && moved < 720 ? moved : undefined;
}

/** The length of time said closest to a word like "late", never "departs in 12 min". */
function minutesLate(text: string): number | undefined {
  const words = [...text.matchAll(LATE)].map((match) => [match.index, match.index + match[0].length]);
  const lengths =
    /(?<![:\d]|\d\.)\b(?:(\d{1,2}|half an|halbe|an|one|eine[rn]?)\s*(?:h|std|stunden?|hours?|hrs?)(?![a-zäöü])\.?(?:\s*(?:und|and)?\s*(\d{1,3})\s*min)?|(\d{1,3})\s*min(?:\.|s|ute[ns]?)?(?![a-zäöü]))/gi;
  let best: { gap: number; minutes: number } | undefined;
  for (const match of text.matchAll(lengths)) {
    if (/\bin\s+(?:(?:ca\.?|etwa|about)\s+)?$/i.test(text.slice(0, match.index))) continue;
    const [, hours, rest, only] = match;
    const whole = !hours ? 0 : /^hal/i.test(hours) ? 30 : (Number(hours) || 1) * 60;
    const minutes = only !== undefined ? Number(only) : whole + Number(rest ?? 0);
    const end = match.index + match[0].length;
    for (const [from, to] of words) {
      const gap = from >= end ? from - end : Math.max(0, match.index - to);
      if (minutes > 0 && (!best || gap < best.gap)) best = { gap, minutes };
    }
  }
  return best?.minutes;
}

function readPlatform(text: string): string | undefined {
  const now = text.replace(/\b(?:statt|instead of|nicht|not)\s+(?:(?:von|auf|from|on)\s+)?(?:gleis|platform)\s*\d{1,2}[a-z]?\b/gi, "");
  const word = String.raw`(?:\b(?:platform|gleis(?:wechsel|änderung)?|pf)\b)(?:\s*no\.)?[^.\d]{0,30}`;
  const number = String.raw`(\d{1,2}[a-z]?(?:-\d{1,2})?)\b(?!:\d)`;
  const moved = new RegExp(
    String.raw`${word}${number}\s*(?:→|->|(?:(?:is |was |has )?changed |ge[äa]ndert )?(?:auf|to))\s*(?:gleis\s*|platform\s*)?${number}`,
    "i",
  ).exec(now)?.[2];
  return moved ?? new RegExp(word + number, "i").exec(now)?.[1];
}

function readTrip(message: string): SignalReading | null {
  const all = message.replace(NOT_SO, " ").replace(SEAT_GONE, " ");
  const running = all.replace(PARTLY, " ");
  const partly = running !== all;
  const cancelled = CANCELLED.test(running);
  const plus = Number(/\+\s*(\d{1,3})\b(?!\s*(?:€|\d|:|h\b|std|stunde|hour|hr))/i.exec(all)?.[1] ?? 0);
  const delayMinutes = plus || minutesMoved(all) || minutesLate(all);
  const platform = readPlatform(all);
  if (!cancelled && !partly && !delayMinutes && !platform) return null;
  const line = LINE.exec(all);
  const number = line ? undefined : (TRAIN_NUMBER.exec(all)?.slice(1).find(Boolean));
  return {
    type: "trip",
    cancelled,
    ...(partly && !cancelled ? { partly } : {}),
    ...(line ? { line: `${line[1].toUpperCase()}${line[2]}` } : {}),
    ...(number ? { line: number } : {}),
    ...(delayMinutes ? { delayMinutes } : {}),
    ...(platform ? { platform } : {}),
  };
}

function readParcel(all: string, at: Date): SignalReading | null {
  if (/\b(?:zugestellt|delivered|abgeholt|picked up|collected)\b/i.test(all) && !/\b(?:wird|will be|to be|out for)\b/i.test(all)) return null;
  if (/\b(?:abholbereit|zur abholung bereit|abgeholt werden|zur abholung (?:hinterlegt|bereit\w*)|bereit zur abholung|liegt .{0,40}(?:bereit|abholung)|ready (?:for|to) (?:be )?(?:pick(?:ed)?[ -]?up|collect(?:ion|ed)?)|waiting for (?:pick[ -]?up|collection))\b/i.test(all)) {
    const place = /\b((?:Packstation|Paketshop|Postfiliale|Filiale|DHL Paketshop|Locker|Poststation)\s*(?:Nr\.?\s*)?[\wäöüß-]{0,30})/i.exec(all)?.[1]?.trim();
    const day = /\b(?:bis(?: zum)?|until|by)\s+(?:\w{2,10}\.?,?\s+)?(?:den\s+)?(\d{1,2})[./](\d{1,2})\.?/i.exec(all);
    let until: string | undefined;
    if (day) {
      const end = new Date(at.getFullYear(), Number(day[2]) - 1, Number(day[1]), 18, 0);
      if (end.getTime() < at.getTime() - 86_400_000) end.setFullYear(end.getFullYear() + 1);
      if (end.getDate() === Number(day[1])) until = end.toISOString();
    }
    return { type: "parcel", state: "ready", ...(place ? { place } : {}), ...(until ? { until } : {}) };
  }
  if (/\b(?:heute|today|out for delivery|in zustellung)\b/i.test(all) && /\b(?:zustell\w*|paket|sendung|deliver\w*|parcel|package|kommt|arriv\w*)\b/i.test(all)) {
    return { type: "parcel", state: "today" };
  }
  return null;
}

export function readSignal(
  signal: { app: string; title: string; text: string; at: number },
  kinds: Record<string, SignalKind> = SUGGESTED_SIGNAL_APPS,
): SignalReading | null {
  const all = `${signal.title}. ${signal.text}`;
  const at = new Date(signal.at);
  const kind = kinds[signal.app];
  if (kind === "mail") {
    const [subject = "", ...lines] = signal.text.split("\n");
    const body = lines.join("\n").trim();
    const about = detectJobEmailKind(subject, body);
    // Everything that is not about an application is forgotten at once.
    return about ? { type: "mail", about, from: signal.title.trim(), subject: subject.trim(), body } : null;
  }
  if (kind === "trip") return readTrip(all);
  if (kind === "parcel") return readParcel(all, at);
  if (kind === "payment") return readPayment(signal.app, signal.title, signal.text);
  // An app the user added: whichever reading fits.
  return readParcel(all, at) ?? readPayment(signal.app, signal.title, signal.text);
}

/** Your trip this notice is about: any of its rides, on the same day. */
export function tripForSignal(
  reading: Extract<SignalReading, { type: "trip" }>,
  trips: Record<string, SavedTrip>,
  at: number,
): string | undefined {
  const plain = (value: string) => value.replace(/[\s-]/g, "").toUpperCase();
  if (!reading.line) return undefined;
  return Object.entries(trips).find(([, trip]) => {
    if (!trip.chosen?.line || Math.abs(Date.parse(trip.chosen.leaveAt) - at) > 20 * 3_600_000) return false;
    return [trip.chosen, ...(trip.chosen.later ?? [])].some(({ line }) => {
      const [name, number] = [plain(line.split("(")[0]), plain(/\((.*?)\)/.exec(line)?.[1] ?? "")];
      return name === reading.line || (number !== "" && reading.line!.endsWith(number));
    });
  })?.[0];
}

export type PhoneAppointment = {
  id: string;
  title: string;
  begin: number;
  end: number;
  allDay: boolean;
  place: string;
  free: boolean;
};
export const isPhoneEvent = (id: string) => id.startsWith("phone:");

/** Phone appointments are only shown and planned around, never copied. */
export function phoneEvents(
  appointments: PhoneAppointment[],
  own: Event[],
  hidden: string[] = [],
): (Event & { place?: string })[] {
  const same = new Set(own.map((event) => `${event.title.trim().toLowerCase()}|${Date.parse(event.start)}`));
  const seen = new Set<string>();
  return appointments.flatMap((item) => {
    const title = item.title.trim() || "Busy";
    let { begin, end } = item;
    if (item.allDay) {
      // Android keeps whole days in UTC; show them on the local calendar day.
      const local = (ms: number) => {
        const day = new Date(ms);
        return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()).getTime();
      };
      begin = local(begin);
      end = local(end);
    }
    const id = `phone:${item.id}:${begin}`;
    const key = `${title.toLowerCase()}|${begin}`;
    if (!(end > begin) || hidden.includes(id) || hidden.includes(`phone:${item.id}`) || same.has(key) || seen.has(key)) return [];
    seen.add(key);
    return [
      {
        id,
        kind: "event" as const,
        title,
        start: new Date(begin).toISOString(),
        end: new Date(end).toISOString(),
        createdAt: new Date(begin).toISOString(),
        ...(item.allDay || item.free ? { allDay: true } : {}),
        ...(item.place.trim() ? { place: item.place.trim() } : {}),
      },
    ];
  });
}
