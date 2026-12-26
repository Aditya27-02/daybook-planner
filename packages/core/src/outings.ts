import type { Task } from "./types.js";
import { parseErrand, type ErrandIntent } from "./errands.js";
import type { SavedTrip } from "./trips.js";

/** Works out what an uploaded photo or file is, when to leave for somewhere,
 *  and whether rain or storm gets in the way of an outdoor task. */

const PHARMACY = /\b(?:\w*apotheke|pharmacy|chemist|rezept|prescription|medikamente?|medicines?|meds)\b/i;
const TOTAL = /\b(?:gesamtbetrag|endbetrag|rechnungsbetrag|zu zahlen|summe|gesamt|total|amount due|balance due|betrag)\b/i;
const BILL_WORDS = /\b(?:mwst|ust|steuer|vat|rechnung|invoice|receipt|quittung|beleg|kassenbon|bar|ec-?karte|girocard|visa|mastercard|summe|zu zahlen)\b/gi;
const PRICE = /\d+[.,]\d{2}(?!\d|[.,]\d)/g;

export type UploadKind = { bill: boolean; pharmacy: boolean };

/** A bill needs prices plus either a total or several receipt words, so a
 *  letter that merely mentions one price is not logged as spending. */
export function sortUpload(text: string, caption = ""): UploadKind {
  const undated = text.replace(/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/g, " ");
  const prices = undated.match(PRICE)?.length ?? 0;
  const words = new Set((text.match(BILL_WORDS) ?? []).map((w) => w.toLowerCase())).size;
  const saidSo = /\b(?:bill|receipt|expense|invoice|rechnung|beleg|kassenbon)\b/i.test(caption);
  return {
    bill: prices > 0 && (saidSo || (TOTAL.test(text) && (prices > 1 || words > 0)) || words >= 2),
    pharmacy: PHARMACY.test(`${text}\n${caption}`),
  };
}

export type OutingIntent =
  | ErrandIntent
  | { type: "save-place"; name: string }
  /** A journey already worked out, waiting for a tap. */
  | { type: "take-trip"; title: string; trip: SavedTrip & { chosen: NonNullable<SavedTrip["chosen"]> } }
  | { type: "check-weather" };

const TRIP_STARTS = [
  /^(?:when|what time) (?:should|do|must) i (?:need to |have to )?(?:leave|go) (?:for|to) (.+)$/i,
  /^(?:remind|tell) me when (?:to|i (?:should|need to|have to)) (?:leave|go) (?:for|to) (.+)$/i,
  /^(?:time to leave|leave|travel|route|connection|train|trains) (?:for|to) (.+)$/i,
  /^how do i get to (.+)$/i,
  /^wann muss ich (?:los|losfahren) (?:nach|zu|zum|zur) (.+)$/i,
];
const MEDS_PICKUP = /^(?:i (?:have to|need to|must) )?(?:go (?:to |and )?)?pick ?-?up (?:my |the |some )?(?:meds|medicines?|medication|prescription)\b(.*)$/i;

export function parseOutingIntent(input: string, now = new Date()): OutingIntent | null {
  const errand = parseErrand(input, now);
  if (errand) return errand;
  const text = input.trim().replace(/[?.!]+$/, "");
  if (
    /^(?:check|how'?s|how is|what'?s|what is|show)(?: me)?(?: the)? weather\b/i.test(text) ||
    /^(?:will it|is it going to) (?:rain|snow|storm)\b/i.test(text) ||
    /^(?:update|move|change|plan|adjust) (?:my |the )?(?:tasks?|day|plan|list)\b.*\bweather\b/i.test(text)
  ) {
    return { type: "check-weather" };
  }
  const meds = MEDS_PICKUP.exec(text);
  let rest: string | undefined;
  if (meds) {
    const where = /\b(?:at|from) (?!\d)(.+)$/i.exec(meds[1]);
    rest = where ? where[1] : `Apotheke ${meds[1]}`;
  } else {
    for (const pattern of TRIP_STARTS) rest ??= pattern.exec(text)?.[1];
  }
  if (!rest) return null;

  let tomorrow = false;
  // "on Sunday" is the day, not part of the place.
  let ahead = 0;
  rest = rest.replace(/\s*\b(?:on |am |next |this )?((?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch)\b/i, (_, word: string) => {
    const names = [/^son|^sun/i, /^mon/i, /^tue|^die/i, /^wed|^mit/i, /^thu|^don/i, /^fri|^fre/i, /^sat|^sam/i];
    ahead = (names.findIndex((name) => name.test(word)) - now.getDay() + 7) % 7 || 7;
    return "";
  });
  rest = rest.replace(/\s*\b(tomorrow|morgen|today|heute|now|jetzt)\b/gi, (_, word: string) => {
    tomorrow ||= /^(?:tomorrow|morgen)$/i.test(word);
    return "";
  });
  let arriveBy: string | undefined;
  const clock = /\s*\b(?:to be there |and be there )?(?:by|at|before|until|for|um|bis) (\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|uhr)?\s*$/i.exec(rest);
  if (clock) {
    let hour = Number(clock[1]);
    const half = clock[3]?.toLowerCase();
    if (half === "pm" && hour < 12) hour += 12;
    if (half === "am" && hour === 12) hour = 0;
    const minute = Number(clock[2] ?? 0);
    if (hour > 23 || minute > 59) return null;
    const at = new Date(now);
    at.setHours(hour, minute, 0, 0);
    if (ahead) at.setDate(at.getDate() + ahead);
    else if (tomorrow || at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    arriveBy = at.toISOString();
    rest = rest.slice(0, clock.index);
  }
  const destination = rest.replace(/^(?:the|my)\s+/i, "").trim().slice(0, 120);
  if (destination.length < 2) return null;
  return {
    type: "plan-trip",
    destination,
    title: meds ? "Pick up meds" : `Go to ${destination}`,
    ...(arriveBy ? { arriveBy } : {}),
  };
}

export type TripPlan = { leaveAt: string; arriveAt: string; steps: string; minutes: number; ride?: { line: string; scheduled: string; live: boolean } };

/** Time added before the walk to the stop, so a slow lift does not cost the train. */
export const TRIP_SPARE_MINUTES = 5;

type RawLeg = {
  mode?: string;
  startTime?: string;
  scheduledStartTime?: string;
  realTime?: boolean;
  displayName?: string;
  routeShortName?: string;
  cancelled?: boolean;
  from?: { name?: string };
  to?: { name?: string };
};
type RawTrip = { startTime?: string; endTime?: string; legs?: RawLeg[] };

/** Picks the latest connection that is still on time, or the next one to leave
 *  when no arrival time was given. Short walks beat waiting for a train. */
export function pickTrip(
  answer: { itineraries?: RawTrip[]; direct?: RawTrip[] },
  arriveBy: string | undefined,
  now: Date,
  clock: (iso: string) => string,
  errand?: { from: Date; busy: { start: number; end: number }[] },
): TripPlan | null {
  const spare = TRIP_SPARE_MINUTES * 60_000;
  const usable = [...(answer.direct ?? []), ...(answer.itineraries ?? [])]
    .filter((trip) => !trip.legs?.some((leg) => leg.cancelled))
    .map((trip) => {
      let start = Date.parse(trip.startTime ?? "");
      let end = Date.parse(trip.endTime ?? "");
      const walkOnly = trip.legs?.every((leg) => leg.mode === "WALK") ?? false;
      if (walkOnly && arriveBy) {
        const length = end - start;
        end = errand
          ? Math.max(errand.from.getTime(), now.getTime() + length)
          : Date.parse(arriveBy);
        start = end - length;
      }
      return { start, end, legs: trip.legs ?? [], walkOnly };
    })
    .filter(
      (trip) =>
        Number.isFinite(trip.start) &&
        Number.isFinite(trip.end) &&
        (arriveBy
          ? trip.end <= Date.parse(arriveBy) && trip.start >= now.getTime()
          : trip.start >= now.getTime() - 60_000) &&
        (!errand ||
          (trip.end >= errand.from.getTime() &&
            // There, ten minutes in the shop, and back again.
            !errand.busy.some(
              (b) => b.start < trip.end + 600_000 + (trip.end - trip.start) && b.end > trip.start - spare,
            ))),
    )
    .sort((a, b) => (arriveBy && !errand ? b.start - a.start : a.end - b.end));
  const best = usable.find((trip) => trip.walkOnly && trip.end - trip.start <= 20 * 60_000) ?? usable[0];
  if (!best) return null;
  const rides = best.legs.filter((leg) => leg.mode !== "WALK");
  return {
    leaveAt: new Date(Math.max(now.getTime(), best.start - spare)).toISOString(),
    arriveAt: new Date(best.end).toISOString(),
    minutes: Math.round((best.end - best.start) / 60_000),
    ...(rides[0]?.startTime
      ? {
          ride: {
            line: rides[0].displayName || rides[0].routeShortName || "Train",
            scheduled: new Date(rides[0].scheduledStartTime ?? rides[0].startTime).toISOString(),
            live: rides.some((leg) => leg.realTime === true),
          },
        }
      : {}),
    steps:
      rides.length === 0
        ? "on foot"
        : rides
            .map(
              (leg) =>
                `${leg.displayName || leg.routeShortName || "Train"}` +
                `${leg.startTime ? ` at ${clock(leg.startTime)}` : ""}` +
                ` from ${leg.from?.name ?? "the stop"} to ${leg.to?.name ?? "the next stop"}`,
            )
            .join(", then "),
  };
}

export type HourWeather = { at: number; rainChance: number; rainMm: number; gustKmh: number; code: number };

export function readHourlyWeather(answer: unknown): HourWeather[] {
  const hourly = (answer as { hourly?: Record<string, unknown[]> } | null)?.hourly;
  if (!hourly || !Array.isArray(hourly.time)) return [];
  const number = (key: string, i: number) => Number(hourly[key]?.[i] ?? 0) || 0;
  return hourly.time
    .map((time, i) => ({
      at: Number(time) * 1000,
      rainChance: number("precipitation_probability", i),
      rainMm: number("precipitation", i),
      gustKmh: number("wind_gusts_10m", i),
      code: number("weather_code", i),
    }))
    .filter((hour) => Number.isFinite(hour.at) && hour.at > 0);
}

function trouble(hour: HourWeather): string | null {
  if (hour.code >= 95) return "a thunderstorm";
  if (hour.gustKmh >= 65) return "strong wind";
  if ((hour.code >= 71 && hour.code <= 77) || hour.code === 85 || hour.code === 86) return "snow";
  if (hour.rainMm >= 0.3 && hour.rainChance >= 50) return "rain";
  return null;
}

const OUTDOOR = /\b(?:run|running|jog|jogging|walk|walking|hike|hiking|bike|biking|cycle|cycling|garden|gardening|football|park|picnic|barbecue|bbq|spazieren|laufen|joggen|wandern|radfahren|garten)\b/i;
const INDOOR = /\b(?:run (?:tests?|the|a script|errands? online)|treadmill|gym|walk ?through|parking|cycle count)\b/i;

export type WeatherMove = { taskId: string; title: string; reason: string; from: string; start?: string; end?: string };

/** Finds outdoor tasks planned in bad weather and the next good hours between
 *  08:00 and 20:00 on the same day. Nothing is moved until it is accepted. */
export function findWeatherMoves(
  planned: { task: Task; slot: { start: Date; end: Date } }[],
  hours: HourWeather[],
  now = new Date(),
): WeatherMove[] {
  const during = (start: number, end: number) =>
    hours.filter((hour) => hour.at < end && hour.at + 3_600_000 > start);
  const moves: WeatherMove[] = [];
  for (const { task, slot } of planned) {
    if (task.done || !OUTDOOR.test(task.title) || INDOOR.test(task.title)) continue;
    const start = slot.start.getTime();
    const length = slot.end.getTime() - start;
    if (start < now.getTime()) continue;
    const reason = during(start, start + length).map(trouble).find(Boolean);
    if (!reason) continue;
    const move: WeatherMove = { taskId: task.id, title: task.title, reason, from: slot.start.toISOString() };
    const day = new Date(start).toDateString();
    const free = hours.find((hour) => {
      const at = new Date(hour.at);
      const end = hour.at + length;
      return (
        hour.at > now.getTime() &&
        at.toDateString() === day &&
        at.getHours() >= 8 &&
        new Date(end).toDateString() === day &&
        new Date(end).getHours() < 21 &&
        during(hour.at, end).length > 0 &&
        !during(hour.at, end).some(trouble) &&
        !planned.some(
          (other) =>
            other.task.id !== task.id &&
            other.slot.start.getTime() < end &&
            other.slot.end.getTime() > hour.at,
        )
      );
    });
    if (free) {
      move.start = new Date(free.at).toISOString();
      move.end = new Date(free.at + length).toISOString();
    }
    moves.push(move);
  }
  return moves;
}
