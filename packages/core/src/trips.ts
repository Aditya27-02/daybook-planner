import type { Reminder, Task } from "./types.js";
import { TRIP_SPARE_MINUTES } from "./outings.js";
import { haversineDistanceMeters } from "./places.js";

/** Keeps a journey honest after it was planned: which train fits the time you
 *  leave, whether it still runs, and whether a pickup really happened. */

export type TripPoint = { label: string; lat: number; lng: number };

export type Connection = {
  leaveAt: string;
  arriveAt: string;
  steps: string;
  /** First ride, used to recognise the same train again. Empty on foot. */
  line: string;
  scheduled: string;
  lateMinutes: number;
  /** False while the operator has published the timetable only. */
  live: boolean;
  /** Tight changes and what the operator says about these rides. */
  warning?: string;
  /** Walk from where you start to the first stop. */
  walkMinutes?: number;
  /** Rides after the first one, so their delays are noticed too. */
  later?: { line: string; scheduled: string; lateMinutes: number }[];
};

export type SavedTrip = {
  from: TripPoint;
  /** You picked this start yourself. Otherwise it follows home, or where you are staying. */
  fixedFrom?: boolean;
  to: TripPoint;
  /** What you will take. The first one that fits until you pick another. */
  chosen?: Connection;
  /** The leaving time this was looked up for. */
  leaveAt?: string;
  options?: Connection[];
  checkedAt?: string;
  notice?: string;
};

type Leg = {
  mode?: string;
  startTime?: string;
  endTime?: string;
  scheduledStartTime?: string;
  displayName?: string;
  routeShortName?: string;
  realTime?: boolean;
  cancelled?: boolean;
  alerts?: { headerText?: string }[];
  from?: { name?: string };
  to?: { name?: string };
};
type Answer = { itineraries?: { startTime?: string; endTime?: string; legs?: Leg[] }[] };

/** "Leave for Flensburg" gives "Flensburg"; other tasks give null. */
export function departureTown(title: string): string | null {
  const match = /^(?:leave (?:for|to)|travel to|trip to|train to)\s+(.+)$/i.exec(title.trim());
  return match && !/^(?:work|home|bed)$/i.test(match[1]) ? match[1].trim() : null;
}

/** When you mean to set off: the time you fixed, or the time it was planned. */
export function departureTime(task: Task, planned?: { start: Date }): string | undefined {
  return task.fixedStart ?? planned?.start.toISOString();
}

/** Trains in India only have a number. */
export const rideName = (line: string) => (/^\d{4,6}$/.test(line) ? `train ${line}` : line);
const startWord = (text: string) => text.replace(/^train /, "Train ");

/** Some timetables put an empty town behind the name: "PUNE JN,  -". */
export const stopName = (name = "") => name.replace(/[,\s]+-?\s*$/, "").trim();

export function readConnections(
  answer: unknown,
  notBefore: string,
  clock: (iso: string) => string,
): Connection[] {
  const trips = (answer as Answer | null)?.itineraries;
  if (!Array.isArray(trips)) return [];
  const spare = TRIP_SPARE_MINUTES * 60_000;
  const seen = new Set<string>();
  return trips
    .flatMap((trip): Connection[] => {
      const legs = trip.legs ?? [];
      const rides = legs.filter((leg) => leg.mode !== "WALK");
      const start = Date.parse(trip.startTime ?? "");
      const end = Date.parse(trip.endTime ?? "");
      const first = rides[0];
      if (!first?.startTime || !Number.isFinite(start) || !Number.isFinite(end)) return [];
      if (rides.some((leg) => leg.cancelled)) return [];
      const name = (leg: Leg) => leg.displayName || leg.routeShortName || "Train";
      const scheduled = first.scheduledStartTime ?? first.startTime;
      const changes = rides.slice(1).flatMap((leg, index) => {
        const before = rides[index];
        const walked = legs
          .slice(legs.indexOf(before) + 1, legs.indexOf(leg))
          .reduce((sum, walk) => sum + Date.parse(walk.endTime ?? "") - Date.parse(walk.startTime ?? ""), 0);
        const gap = Math.floor((Date.parse(leg.startTime ?? "") - Date.parse(before.endTime ?? "") - (walked || 0)) / 60_000);
        return gap < 4 ? [`Only ${Math.max(0, gap)} spare minutes to change at ${stopName(leg.from?.name) || "the next stop"}.`] : [];
      });
      const planned = (leg: Leg) => leg.scheduledStartTime ?? leg.startTime ?? "";
      const late = (leg: Leg) => Math.max(0, Math.round((Date.parse(leg.startTime ?? "") - Date.parse(planned(leg))) / 60_000)) || 0;
      const later = rides.slice(1).flatMap((leg) =>
        Number.isFinite(Date.parse(planned(leg))) ? [{ line: name(leg), scheduled: new Date(planned(leg)).toISOString(), lateMinutes: late(leg) }] : [],
      );
      const walkMinutes = Math.round(
        legs.slice(0, legs.indexOf(first)).reduce((sum, walk) => sum + (Date.parse(walk.endTime ?? "") - Date.parse(walk.startTime ?? "") || 0), 0) / 60_000,
      );
      const said = rides.flatMap((leg) => (leg.alerts ?? []).map((alert) => alert.headerText?.trim() ?? ""));
      const warning = [...new Set([...changes, ...said.filter(Boolean)])].slice(0, 3).join(" ").slice(0, 400);
      return [
        {
          leaveAt: new Date(start - spare).toISOString(),
          arriveAt: new Date(end).toISOString(),
          steps: rides
            .map(
              (leg) =>
                `${rideName(name(leg))}${leg.startTime ? ` at ${clock(leg.startTime)}` : ""}` +
                ` from ${stopName(leg.from?.name) || "the stop"} to ${stopName(leg.to?.name) || "the next stop"}`,
            )
            .join(", then "),
          line: name(first),
          scheduled: new Date(scheduled).toISOString(),
          lateMinutes: Math.max(0, Math.round((Date.parse(first.startTime) - Date.parse(scheduled)) / 60_000)),
          live: rides.some((leg) => leg.realTime === true),
          ...(warning ? { warning } : {}),
          ...(walkMinutes >= 3 ? { walkMinutes } : {}),
          ...(later.length > 0 ? { later } : {}),
        },
      ];
    })
    .filter((trip) => Date.parse(trip.leaveAt) >= Date.parse(notBefore))
    .sort((a, b) => a.arriveAt.localeCompare(b.arriveAt) || b.leaveAt.localeCompare(a.leaveAt))
    .filter((trip) => {
      const key = tripKey(trip);
      return !seen.has(key) && Boolean(seen.add(key));
    });
}

/** The same rides at the same planned times. */
export const tripKey = (trip: Connection) =>
  [trip, ...(trip.later ?? [])].map((ride) => `${ride.line}|${ride.scheduled}`).join(" > ");

const sameTrain = (a: Connection, b: Connection) => a.line === b.line && a.scheduled === b.scheduled;

/** What to say about delays, for whichever ride has the biggest one. */
function lateNotice(trip: Connection): string | undefined {
  const worst = [trip, ...(trip.later ?? [])].reduce((a, b) => (b.lateMinutes > a.lateMinutes ? b : a));
  return worst.lateMinutes >= 5 ? `${startWord(rideName(worst.line))} is running about ${worst.lateMinutes} minutes late.` : undefined;
}

/** A trip starts where you picked, otherwise where you will be that day. */
export function tripStart(trip: SavedTrip | undefined, usual: TripPoint | undefined): TripPoint | undefined {
  if (!trip) return usual;
  if (!usual || trip.fixedFrom || trip.from.label === "where you are") return trip.from;
  // Going home from somewhere else: the usual start would be the destination.
  return haversineDistanceMeters(usual, trip.to) < 2_000 ? trip.from : usual;
}

/** Puts a fresh timetable answer into a trip. A train you were relying on that
 *  is gone or late is said out loud; nothing in your plan is moved by itself. */
export function refreshTrip(trip: SavedTrip, options: Connection[], checkedAt: string): SavedTrip {
  const { chosen: before, notice: _old, ...rest } = trip;
  const still =
    before && (options.find((option) => tripKey(option) === tripKey(before)) ?? options.find((option) => sameTrain(option, before)));
  const chosen = still ?? options[0];
  const notice =
    before && !still
      ? `${startWord(rideName(before.line))} no longer shows up in the timetable.`
      : still && lateNotice(still);
  return {
    ...rest,
    options: options.slice(0, 4),
    checkedAt,
    ...(chosen ? { chosen } : {}),
    ...(notice ? { notice } : {}),
  };
}

/** Minutes before setting off at which the phone looks again by itself. */
export const TRIP_CHECK_MINUTES = [60, 15];

export function tripCheckTimes(leaveAt: string, nowMs: number): number[] {
  return TRIP_CHECK_MINUTES.map((m) => Date.parse(leaveAt) - m * 60_000).filter((at) => at > nowMs);
}

const minutesOf = (clock: string) => {
  const [h, m] = clock.split(":").map(Number);
  return h * 60 + m;
};

/** An alarm-clock time when you must be out within an hour of usually waking. */
export function earlyAlarm(leaveAt: string, usualWake: string, nowMs: number): Date | null {
  const leave = new Date(leaveAt);
  const ahead = leave.getTime() - nowMs;
  const minute = leave.getHours() * 60 + leave.getMinutes();
  const wake = minutesOf(usualWake);
  if (!(ahead > 90 * 60_000) || ahead > 23 * 3_600_000 || minute >= 12 * 60 || minute > wake + 60) return null;
  const at = new Date(leave.getTime() - 60 * 60_000);
  return at.getTime() > nowMs ? at : null;
}

const PICKUP = /^(?:pick up|collect)\s/i;
export const PICKUP_ASK_MINUTES = 30;

/** Pickups that should be over by now but were never ticked off. */
export function unfinishedPickups(tasks: Task[], nowMs: number): Task[] {
  return tasks.filter(
    (task) =>
      !task.done &&
      !task.recurrence &&
      PICKUP.test(task.title) &&
      task.fixedEnd !== undefined &&
      Date.parse(task.fixedEnd) + PICKUP_ASK_MINUTES * 60_000 <= nowMs,
  );
}

/** Questions for the phone to ask with the app closed. They come from the
 *  tasks, so finishing or deleting one also removes its question. */
export function pickupQuestions(tasks: Task[], nowMs: number): Reminder[] {
  return tasks.flatMap((task): Reminder[] => {
    if (task.done || task.recurrence || !PICKUP.test(task.title) || !task.fixedEnd) return [];
    const at = Date.parse(task.fixedEnd) + PICKUP_ASK_MINUTES * 60_000;
    if (!(at > nowMs)) return [];
    return [
      {
        id: `pickup-${task.id}`,
        kind: "reminder",
        title: `Did you ${task.title[0].toLowerCase()}${task.title.slice(1)}?`,
        at: new Date(at).toISOString(),
        createdAt: task.createdAt,
      },
    ];
  });
}

/** "I picked up the meds for 12,50" finishes that pickup and keeps the price. */
export function parsePickupDone(
  input: string,
  tasks: Task[],
): { type: "complete-task"; taskId: string; spentMinor?: number } | null {
  const text = input.replace(/\s+/g, " ").trim();
  const match =
    /^(?:i(?:'ve|’ve| have)? )?(?:just |already )?(?:picked ?up|picked|collected|got) (?:up )?(?:my |the |some )?([\p{L}-]+)(?: up)?\b(.*)$/iu.exec(text);
  if (!match) return null;
  const thing = match[1].toLowerCase();
  const found = tasks.filter(
    (task) => !task.done && PICKUP.test(task.title) && (thing === "it" || thing === "them" || task.title.toLowerCase().split(/\W+/).includes(thing)),
  );
  if (found.length !== 1) return null;
  const price = /(?:€|₹|eur|inr|rs\.?|for|cost|paid)\s*(?:€|₹|eur\s|inr\s|rs\.?\s?)?\s*(\d{1,4})(?:[.,](\d{2}))?(?!\d|[:.]\d)(?!\s*(?:am|pm|uhr|o'?clock|min|hour|day|week))/i.exec(match[2]);
  return {
    type: "complete-task",
    taskId: found[0].id,
    ...(price ? { spentMinor: Number(price[1]) * 100 + Number(price[2] ?? 0) } : {}),
  };
}

export type SoundState = { silent: boolean; reason: "silent" | "vibrate" | "volume" | "dnd" | null };
