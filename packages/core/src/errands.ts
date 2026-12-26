import { hereRegion } from "./region.js";
import type { Task, Event } from "./types.js";

/** Plans a pickup or errand: when it is ready, when the shop closes, and
 *  whether you are away afterwards decide the day and the time. */

const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
export type OpenSpan = { open: number; close: number };
/** Index 0 is Sunday. null means the hours could not be understood. */
export type WeekHours = OpenSpan[][];

const minutes = (clock: string) => {
  const [h, m] = clock.split(/[:.]/).map(Number);
  return h * 60 + (m || 0);
};

/** Reads the common form of OpenStreetMap hours, "Mo-Fr 08:30-19:30; Su off".
 *  Anything with seasons or exceptions returns null rather than a guess. */
export function parseOpeningHours(value: string): WeekHours | null {
  const text = value.trim();
  const week: WeekHours = DAYS.map(() => []);
  if (text === "24/7") return week.map(() => [{ open: 0, close: 1440 }]);
  let understood = false;
  for (const rule of text.split(";").map((part) => part.trim()).filter(Boolean)) {
    if (/^(?:PH|SH)\b/.test(rule)) continue;
    const match = /^((?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:\s*[-,]\s*(?:Mo|Tu|We|Th|Fr|Sa|Su|PH))*)?\s*(off|closed|\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}(?:\s*,\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2})*)$/i.exec(rule);
    if (!match) return null;
    const days = new Set<number>();
    if (!match[1]) DAYS.forEach((_, i) => days.add(i));
    for (const part of (match[1] ?? "").split(",").map((p) => p.trim()).filter((p) => p && p !== "PH")) {
      const [from, to = from] = part.split("-").map((d) => DAYS.indexOf(d.trim()));
      if (from < 0 || to < 0) return null;
      for (let d = from; ; d = (d + 1) % 7) {
        days.add(d);
        if (d === to) break;
      }
    }
    const spans = /off|closed/i.test(match[2])
      ? []
      : match[2].split(",").map((span) => {
          const [open, close] = span.split("-").map((c) => minutes(c.trim()));
          return { open, close: close <= open ? 1440 : close };
        });
    for (const day of days) week[day] = spans;
    understood = true;
  }
  return understood ? week : null;
}

const DAY_WORDS: Record<string, string> = {
  mo: "Mo", mon: "Mo", montag: "Mo", monday: "Mo",
  di: "Tu", tue: "Tu", tues: "Tu", dienstag: "Tu", tuesday: "Tu",
  mi: "We", wed: "We", mittwoch: "We", wednesday: "We",
  do: "Th", thu: "Th", thur: "Th", thurs: "Th", donnerstag: "Th", thursday: "Th",
  fr: "Fr", fri: "Fr", freitag: "Fr", friday: "Fr",
  sa: "Sa", sat: "Sa", samstag: "Sa", saturday: "Sa",
  so: "Su", sun: "Su", sonntag: "Su", sunday: "Su",
};

/** Finds hours such as "Mo – Fr 08:30 – 19:30 Uhr" on a shop's own website. */
export function hoursFromWebsite(html: string): string | null {
  const text = html
    .slice(0, 2_000_000)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:nbsp|#160|#xa0);/gi, " ")
    .replace(/&(?:ndash|mdash|#8211|#8212|#x2013);/gi, "-")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ");
  const start = text.search(/(?:Ö|&Ouml;|ö)ffnungszeiten|opening (?:hours|times)/i);
  if (start < 0) return null;
  const area = text.slice(start, start + 700);
  const day = Object.keys(DAY_WORDS).sort((a, b) => b.length - a.length).join("|");
  const pattern = new RegExp(
    `\\b(${day})\\b\\.?:?(?:\\s*(?:-|bis|to)\\s*(${day})\\b\\.?:?)?\\s*(?:von )?(?:(\\d{1,2})[:.](\\d{2})(?: Uhr)?\\s*(?:-|bis|to)\\s*(\\d{1,2})[:.](\\d{2})|(geschlossen|closed))`,
    "gi",
  );
  const rules = new Map<string, string>();
  for (const m of area.matchAll(pattern)) {
    const days = DAY_WORDS[m[1].toLowerCase()] + (m[2] ? `-${DAY_WORDS[m[2].toLowerCase()]}` : "");
    if (rules.has(days)) continue;
    rules.set(days, m[7] ? "off" : `${m[3].padStart(2, "0")}:${m[4]}-${m[5].padStart(2, "0")}:${m[6]}`);
  }
  if (![...rules.values()].some((v) => v !== "off")) return null;
  return [...rules].map(([days, hours]) => `${days} ${hours}`).join("; ");
}

/** Days when shops are normally shut. India's shops stay open on most holidays, and for other
 *  countries the app does not know: then opening hours alone decide. */
export const shopsShut = (date: Date, country = hereRegion().country): boolean => country === "DE" && isGermanHoliday(date);

/** Public holidays everywhere in Germany. */
export function isGermanHoliday(date: Date): boolean {
  const y = date.getFullYear();
  const key = `${date.getMonth() + 1}-${date.getDate()}`;
  if (["1-1", "5-1", "10-3", "12-25", "12-26"].includes(key)) return true;
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = new Date(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
  const gap = Math.round((new Date(y, date.getMonth(), date.getDate()).getTime() - easter.getTime()) / 86_400_000);
  return [-2, 1, 39, 50].includes(gap);
}

export type ErrandIntent = {
  type: "plan-trip";
  destination: string;
  title: string;
  arriveBy?: string;
  /** Not before this moment, e.g. "I can pick it up from 7pm". */
  readyAt?: string;
  /** Closing time you gave yourself, as HH:MM. */
  closesAt?: string;
  /** Last day it can happen, as YYYY-MM-DD. */
  byDay?: string;
  /** The day you leave town, and where to if you said so. */
  awayOn?: string;
  awayTo?: string;
};

export const dayKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const THINGS = "meds|medicines?|medications?|prescription|parcel|package|order|glasses|shoes|cake|keys?|clothes|laundry|paket|bestellung|medikamente";

export function parseErrand(input: string, now = new Date()): ErrandIntent | null {
  const text = input.replace(/\s+/g, " ").trim();
  if (/^(?:please )?remind me (?:to|at|in)\b/i.test(text) || !/\b(?:pick(?:ing)? ?-?(?:it |them )?up|collect|abholen)\b/i.test(text)) return null;
  const ready = /\b(?:pick ?-?(?:it |them )?up|collect|ready|abholen)\b[^.;]*?\b(?:from|after|ab)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|uhr|o'?clock)?/i.exec(text);
  const thing = new RegExp(`\\b(?:bought|ordered|order|pick ?-?up|collect|got)\\s+(?:my |the |some |a )?(${THINGS})\\b`, "i").exec(text);
  if (!ready && !thing) return null;
  const shop = /\b(?:from|at|bei|von)\s+(?:the )?(?!\d)(.+?)(?=\s+(?:and|but|so|because|cause|which|i can|on|by|before|after|today|tomorrow|tonight)\b|\s+(?:from|at|until|ab) \d|[,;]|\.\s|\.?$)/i.exec(text);
  if (!shop) return null;
  const destination = shop[1].replace(/\s+(?:e\.?\s?K\.?|GmbH|OHG|KG|UG)$/i, "").trim().slice(0, 120);
  if (destination.length < 2) return null;

  const today = dayKey(now);
  const tomorrow = dayKey(addDays(now, 1));
  const away = /\b(?:leaving|going|travell?ing|flying|driving|off|leave|away)\b[^.;]*?\btomorrow\b/i.test(text);
  const town = /\b(?:going|leaving|travell?ing|flying|driving|off)\b[^.;]*?\b(?:in|to|for)\s+(?!my\b|the\b|pick|get\b|collect)([\p{L}-]{3,})/iu.exec(text);
  const pickupTomorrow = /\b(?:pick ?-?up|collect)\b(?:(?!\b(?:leaving|going|leave)\b)[^.;])*\btomorrow\b/i.test(text);
  let readyAt: string | undefined;
  if (ready) {
    let hour = Number(ready[1]);
    const half = ready[3]?.toLowerCase();
    if (half === "pm" && hour < 12) hour += 12;
    if (half === "am" && hour === 12) hour = 0;
    if (hour > 23) return null;
    const at = addDays(now, pickupTomorrow && !away ? 1 : 0);
    at.setHours(hour, Number(ready[2] ?? 0), 0, 0);
    readyAt = at.toISOString();
  }
  const closing = /\b(?:closes?|closing|open until|open till|schließt)\b(?: (?:at|by|um))?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|uhr)?/i.exec(text);
  let closesAt: string | undefined;
  if (closing) {
    const hour = Number(closing[1]) + (closing[3]?.toLowerCase() === "pm" && Number(closing[1]) < 12 ? 12 : 0);
    if (hour < 24) closesAt = `${String(hour).padStart(2, "0")}:${closing[2] ?? "00"}`;
  }
  const dueToday = /\b(?:pick ?-?(?:it |them )?up|collect|get (?:it|them))\b[^.;]*\b(?:today|tonight)\b/i.test(text);
  return {
    type: "plan-trip",
    destination,
    title: `Pick up ${thing?.[1].toLowerCase() ?? `order at ${destination}`}`,
    ...(readyAt ? { readyAt } : {}),
    ...(closesAt ? { closesAt } : {}),
    ...(dueToday || away ? { byDay: today } : pickupTomorrow ? { byDay: tomorrow } : {}),
    ...(away ? { awayOn: tomorrow } : {}),
    ...(away && town ? { awayTo: town[1][0].toUpperCase() + town[1].slice(1) } : {}),
  };
}

const LEAVING = /^(?:leave for|trip to|travel to|fly to|flight to|holiday in)\s/i;

/** First future day you are leaving town, from what is already in Daybook. */
export function nextDeparture(tasks: Task[], events: Event[], now = new Date()): string | undefined {
  return [
    ...tasks.filter((t) => !t.done && LEAVING.test(t.title)).map((t) => t.scheduledDate ?? (t.fixedStart ? dayKey(new Date(t.fixedStart)) : "")),
    ...events.filter((e) => LEAVING.test(e.title)).map((e) => dayKey(new Date(e.start))),
  ]
    .filter((day) => day > dayKey(now))
    .sort()[0];
}

/** The moment you set off on that day, when you gave a time for it. */
export function departureMoment(tasks: Task[], events: Event[], day: string): Date | undefined {
  const times = [
    ...tasks.filter((t) => !t.done && LEAVING.test(t.title)).map((t) => t.fixedStart),
    ...events.filter((e) => LEAVING.test(e.title)).map((e) => e.start),
  ]
    .filter((at): at is string => at !== undefined && dayKey(new Date(at)) === day)
    .sort();
  return times[0] ? new Date(times[0]) : undefined;
}

export type ErrandWindow = { from: Date; until: Date; closes?: Date };
/** Time kept free before closing, so a late bus does not end at a locked door. */
export const CLOSING_SPARE_MINUTES = 10;
/** Time to get home and collect your bags before a journey the same day. */
export const BEFORE_TRIP_MINUTES = 90;

/** Every stretch in which the errand can be done, soonest first. */
export function errandWindows(
  errand: Pick<ErrandIntent, "readyAt" | "byDay">,
  hours: WeekHours | null,
  departure: string | undefined,
  now = new Date(),
  leavesAt?: Date,
): ErrandWindow[] {
  const ready = Math.max(now.getTime(), errand.readyAt ? Date.parse(errand.readyAt) : 0);
  if (!hours) {
    // Unknown hours: aim for the moment it is ready instead of guessing later.
    return errand.readyAt ? [{ from: new Date(ready), until: new Date(ready + 30 * 60_000) }] : [];
  }
  const windows: ErrandWindow[] = [];
  for (let ahead = 0; ahead < 7; ahead++) {
    const day = addDays(now, ahead);
    const key = dayKey(day);
    if ((errand.byDay && key > errand.byDay) || (departure && ahead > 0 && (leavesAt ? key > departure : key >= departure))) break;
    if (shopsShut(day)) continue;
    for (const span of hours[day.getDay()]) {
      const at = (m: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m);
      const from = Math.max(ready, at(span.open).getTime());
      const until = Math.min(
        at(span.close - CLOSING_SPARE_MINUTES).getTime(),
        leavesAt ? leavesAt.getTime() - BEFORE_TRIP_MINUTES * 60_000 : Infinity,
      );
      if (from <= until) windows.push({ from: new Date(from), until: new Date(until), closes: at(span.close) });
    }
  }
  return windows;
}
