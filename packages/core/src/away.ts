import { haversineDistanceMeters } from "./places.js";
import { addLocalDays, getLocalDateParts, localDateToUtc, localWeekday, parseNaturalDateTime, parseWeekdayToken } from "./natural-time.js";
import type { Connection, TripPoint } from "./trips.js";
import type { Event } from "./types.js";

/** Where you are staying, and when to travel back for an appointment.
 *  Code picks the train; nothing here is worded or guessed by the AI. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Closer than this is the same place for planning a journey. */
export const SAME_AREA_METERS = 20_000;

export type AwayStay = TripPoint & { from: string; until?: string };
export type StayWords = { town: string; from: string; until?: string };

const NO_TOWN =
  /^(?:the|a|an|my|our|your|this|that|bed|town|love|trouble|pain|time|hurry|meetings?|class|work|office|car|train|bus|city|home|house|front|between|charge|touch|germany|deutschland|der|die|das|dem|den|einer?|meinem?|meiner|ordnung|eile)$/i;
const upper = (name: string) => name.replace(/(^|[\s-])(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase());
const STAY =
  /\b(?:i\s+am|i['’]?m|i\s+will\s+be|i['’]ll\s+be|i\s+stay|i['’]m\s+staying|ich\s+bin|ich\s+bleibe)\s+(?:(?:now|already|currently|back|staying|jetzt|gerade|schon|ab\s+heute|from\s+today(?:\s+on)?)\s+)*in\s+([\p{L}][\p{L}-]{2,})([^.!?]*)/iu;
/** The town and the words around it. A second word belongs to the name only with a capital: "Bad Oldesloe". */
function stayParts(text: string) {
  const match = STAY.exec(text);
  if (!match) return null;
  const second = /^\s+\p{Lu}[\p{Ll}-]{2,}/u.exec(match[2])?.[0] ?? "";
  const after = match[2].slice(second.length);
  return { town: match[1] + second, after, head: match[0].slice(0, match[0].length - after.length) };
}

/** "I will be in Flensburg from today on" or "until Sunday". Not a day trip in the future. */
export function readStay(text: string, now: Date, zone: string): StayWords | null {
  const parts = stayParts(text.replace(/\s+/g, " "));
  if (!parts || NO_TOWN.test(parts.town.split(" ")[0])) return null;
  const { town, after, head } = parts;
  const hint = head + after;
  const sure = /\b(?:now|already|currently|from\s+today|from\s+now|until|till|jetzt|ab\s+(?:heute|sofort)|bis|these\s+days)\b/i.test(hint) || /^\s*[,.]?\s*$/.test(after);
  if (!sure || (town[0] !== town[0].toUpperCase() && /^\s*$/.test(after) && !/\b(?:now|jetzt|already|schon)\b/i.test(hint))) return null;
  const until = /\b(?:until|till|bis)\s+(?:zum\s+)?([\p{L}\d. ]{3,24}?)(?=\s+(?:so|and|und|but)\b|,|$)/iu.exec(after)?.[1];
  const last = until ? parseNaturalDateTime(until, now, zone).date : undefined;
  return {
    town: upper(town),
    from: now.toISOString(),
    ...(last ? { until: localDateToUtc(last, 23, 59, zone).toISOString() } : {}),
  };
}

/** The message says only where you are, and asks for nothing. */
export const isOnlyStay = (text: string) => {
  const flat = text.replace(/\s+/g, " ");
  const parts = stayParts(flat);
  const rest = parts && !/\b(?:so|and|und|but|when|wann|remind|let me)\b/i.test(parts.after) ? flat.replace(parts.head + parts.after, "") : flat;
  return /^(?:\s|now|ok(?:ay)?|hi|hey|so|also|jetzt|[.,!])*$/i.test(rest);
};

export type Move = { leave: number; to: TripPoint };

/** Where you will be at a time: the last place you went to, otherwise home. */
export function whereAt(at: number, known: { stay?: AwayStay | null; moves: Move[]; home?: TripPoint }): TripPoint | undefined {
  const { stay, moves, home } = known;
  const places = moves.filter((move) => move.leave < at && move.leave > at - 14 * DAY).map(({ leave, to }) => ({ since: leave, to }));
  if (stay && Date.parse(stay.from) <= at && !(Date.parse(stay.until ?? "") < at)) places.push({ since: Date.parse(stay.from), to: { label: stay.label, lat: stay.lat, lng: stay.lng } });
  const last = places.sort((a, b) => a.since - b.since).at(-1)?.to;
  return last && !(home && haversineDistanceMeters(home, last) < SAME_AREA_METERS) ? last : home;
}

export type ReturnQuestion = { event: Event; town?: string; stay?: StayWords };

const ASKS_WHEN = /\b(?:when|what\s+time|which\s+day|wann|should\s+i|soll(?:te)?\s+ich)\b/i;
const TRAVELS = /\b(?:come|go|get|be|head|travel|drive|return|leave|start|zur[üu]ck\w*|fahren|losfahren|los|reisen)\b/i;
const MEETING = /\b(?:meeting|interview|appointment|talk|trial|exam|vorstellungsgespr[äa]ch|gespr[äa]ch|termin|pr[üu]fung)\b/i;
const NAMED_DAY = /(?<!\p{L})((?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch)(?!\p{L})/giu;

/** "When should I come back to Hamburg for this meeting, Saturday night or Sunday?" */
export function readReturnQuestion(text: string, now: Date, zone: string, events: Event[]): ReturnQuestion | null {
  const said = text.replace(/\s+/g, " ").trim();
  if (!ASKS_WHEN.test(said) || !TRAVELS.test(said)) return null;
  const back = /\bback\b|\breturn\b|\bzur[üu]ck/i.test(said);
  const townWord = /\b(?:back|come|go|get|be|head|travel|drive|return|leave|zur[üu]ck|fahren)\s+(?:to|for|in|nach)\s+(\p{L}[\p{L}-]{2,})/iu.exec(said.replace(stayParts(said)?.head ?? "", ""))?.[1];
  const town = townWord && !NO_TOWN.test(townWord) ? upper(townWord) : undefined;
  const words = new Set(said.toLowerCase().split(/[^\p{L}\d]+/u).filter((word) => word.length > 3));
  const days = [...said.matchAll(NAMED_DAY)].map((match) => parseWeekdayToken(match[1]));
  const kind = MEETING.exec(said)?.[0].toLowerCase();
  const pointed = /\b(?:this|that|dieses?|diesen|dem)\b/i.test(said) && Boolean(kind);
  const nowMs = now.getTime();
  const ranked = events
    .filter((event) => !event.allDay && Date.parse(event.start) > nowMs && Date.parse(event.start) < nowMs + 14 * DAY)
    .map((event) => {
      const named = event.title.toLowerCase().split(/[^\p{L}\d]+/u).filter((word) => word.length > 3 && words.has(word) && word !== town?.toLowerCase()).length;
      const there = Boolean(town && event.place?.toLowerCase().includes(town.toLowerCase()));
      const day = localWeekday(getLocalDateParts(new Date(event.start), zone));
      return { event, named, score: named * 4 + (there ? 3 : 0) + (days.includes(day) ? 2 : 0) };
    })
    .sort((a, b) => b.score - a.score || (pointed ? b.event.createdAt.localeCompare(a.event.createdAt) : a.event.start.localeCompare(b.event.start)));
  const best = ranked[0];
  if (!best || !(kind || best.named > 0) || !(back || town)) return null;
  // Two equal ones and no pointing word: this is a guess, so the reply names the appointment.
  const stay = readStay(said, now, zone);
  return { event: best.event, ...(town ? { town } : {}), ...(stay ? { stay } : {}) };
}

export type ReturnAdvice = {
  pick: "same-day" | "evening-before";
  sameDay?: Connection;
  /** The next train after the one advised that is still on time. */
  backup?: Connection;
  evening?: Connection;
  reason: string;
};

const EARLY = 30 * 60_000;
const JUST_IN_TIME = 10 * 60_000;

/** Same day if a train leaves at a normal hour and one more would still be on time;
 *  otherwise the evening before, because one cancelled train would cost the appointment. */
export function adviseReturn(input: { sameDay: Connection[]; evening: Connection[]; start: string; usualWake: string; now: Date; zone: string }): ReturnAdvice | null {
  const start = Date.parse(input.start);
  const day = getLocalDateParts(new Date(start), input.zone);
  const [hour, minute] = input.usualWake.split(":").map(Number);
  const earliest = Math.max(input.now.getTime(), localDateToUtc(day, hour, minute, input.zone).getTime() + HOUR);
  const leave = (one: Connection) => Date.parse(one.leaveAt);
  const spare = (one: Connection) => start - Date.parse(one.arriveAt);
  const inTime = input.sameDay.filter((one) => spare(one) >= JUST_IN_TIME && leave(one) >= input.now.getTime()).sort((a, b) => leave(a) - leave(b));
  const easy = inTime.filter((one) => spare(one) >= EARLY && leave(one) >= earliest);
  const evening = input.evening.filter((one) => leave(one) >= input.now.getTime()).sort((a, b) => leave(a) - leave(b))[0];
  const after = (one: Connection) => inTime.find((other) => leave(other) > leave(one));
  const sameDay = [...easy].reverse().find((one) => after(one)) ?? easy.at(-1) ?? inTime.at(-1);
  const backup = sameDay && after(sameDay);
  const with_ = { ...(sameDay ? { sameDay } : {}), ...(backup ? { backup } : {}), ...(evening ? { evening } : {}) };
  if (sameDay && backup && easy.includes(sameDay)) return { pick: "same-day", ...with_, reason: "It leaves at a normal hour, and if it is cancelled the next one is still on time." };
  if (evening) {
    return {
      pick: "evening-before",
      ...with_,
      reason: !sameDay
        ? "No train on the day itself gets you there in time."
        : !easy.includes(sameDay)
          ? "On the day itself you would have to leave very early or arrive at the last minute."
          : "On the day itself only one train is on time. If it is cancelled, you miss the appointment.",
    };
  }
  return sameDay ? { pick: "same-day", ...with_, reason: "I found no better one, so check it again before you go." } : null;
}

/** 17:00 on the evening before. */
export const eveningBefore = (start: string, zone: string) => localDateToUtc(addLocalDays(getLocalDateParts(new Date(start), zone), -1), 17, 0, zone).toISOString();
