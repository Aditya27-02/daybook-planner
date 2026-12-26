import { formatIsoDateParts, getLocalDateParts } from "./natural-time.js";
import { zonedDate } from "./time.js";
import type { Event, Reminder, Task } from "./types.js";

export type Recurrence = {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count?: number;
  until?: string;
  byDay?: number[];
  byMonthDay?: number;
  exDates: string[];
};

/** Returns the selected recurrence edit scope. Occurrence keys are ISO start timestamps. */
export type RecurrenceEditScope = "this" | "this-and-later" | "all";

/** Expand series into stable, occurrence-keyed copies for a bounded planner window. */
function mergeThresholdOverrides<T extends object>(
  entries: { key: string; changes: Partial<T> }[] | undefined,
  occurrenceKey: string,
): Partial<T> {
  if (!entries?.length) return {};
  const matching = entries
    .filter((entry) => occurrenceKey >= entry.key)
    .sort((a, b) => a.key.localeCompare(b.key));
  const merged: Partial<T> = {};
  for (const entry of matching) Object.assign(merged, entry.changes);
  return merged;
}

export function expandTaskOccurrences(items: Task[], from: Date, to: Date, zone = "UTC"): Task[] {
  return items.flatMap((item) => {
    if (!item.recurrence || item.done) return [item];
    // Anchor on fixedStart when present (e.g. "gym every Monday at 18:00"),
    // otherwise on createdAt floored to the minute so the first same-minute
    // occurrence is not skipped due to save milliseconds.
    const start = item.fixedStart
      ? new Date(item.fixedStart)
      : new Date(item.createdAt);
    start.setSeconds(0, 0);
    const fixedDurationMs =
      item.fixedStart && item.fixedEnd
        ? new Date(item.fixedEnd).getTime() - new Date(item.fixedStart).getTime()
        : 0;
    const excluded = new Set([...(item.excludedOccurrences ?? []), ...(item.completedOccurrences ?? [])]);
    return occurrences(start, item.recurrence, from, to, zone, [...excluded]).map((date) => {
      const key = date.toISOString();
      const later = mergeThresholdOverrides(item.occurrenceOverrideFrom, key);
      const override = { ...later, ...item.occurrenceOverrides?.[key] };
      const shiftedFixed =
        item.fixedStart && fixedDurationMs > 0
          ? {
              fixedStart: key,
              fixedEnd: new Date(date.getTime() + fixedDurationMs).toISOString(),
            }
          : item.fixedStart
            ? {}
            : // Each repeat belongs to its own day, or the planner would put a
              // whole week of them on today.
              { scheduledDate: localIso(date, zone) };
      return {
        ...item,
        ...override,
        ...shiftedFixed,
        id: `${item.id}@${key}`,
        occurrenceKey: key,
        seriesId: item.id,
        title: override.title ?? item.title,
        done: false,
      };
    });
  });
}

export function expandEventOccurrences(items: Event[], from: Date, to: Date, zone = "UTC"): Event[] {
  return items.flatMap((item) => {
    if (!item.recurrence) return [item];
    const start = new Date(item.start), end = new Date(item.end), duration = end.getTime() - start.getTime();
    const excluded = new Set(item.excludedOccurrences ?? []);
    return occurrences(start, item.recurrence, from, to, zone, [...excluded]).map((date) => {
      const key = date.toISOString();
      const later = mergeThresholdOverrides(item.occurrenceOverrideFrom, key);
      const override = { ...later, ...item.occurrenceOverrides?.[key] };
      return {
        ...item,
        ...override,
        id: `${item.id}@${key}`,
        occurrenceKey: key,
        seriesId: item.id,
        start: override.start ?? key,
        end: override.end ?? new Date(date.getTime() + duration).toISOString(),
        title: override.title ?? item.title,
      };
    });
  });
}

export function applyOccurrenceEdit<T extends object>(
  item: T,
  occurrence: string,
  changes: Partial<T>,
  scope: RecurrenceEditScope,
  knownOccurrences: string[],
): T {
  const targets = scope === "this"
    ? [occurrence]
    : knownOccurrences.filter((key) => key >= occurrence);
  const source = item as T & {
    occurrenceOverrides?: Record<string, Partial<T>>;
    occurrenceOverrideFrom?: { key: string; changes: Partial<T> }[];
  };
  if (scope === "all") {
    return { ...item, ...changes, occurrenceOverrides: {}, occurrenceOverrideFrom: [] } as T;
  }
  const occurrenceOverrides = { ...source.occurrenceOverrides };
  for (const key of targets) {
    occurrenceOverrides[key] = { ...occurrenceOverrides[key], ...changes };
  }
  if (scope === "this-and-later") {
    const changedKeys = new Set(Object.keys(changes));
    const kept = (source.occurrenceOverrideFrom ?? []).flatMap((entry) => {
      if (entry.key < occurrence) return [entry];
      const remaining = Object.fromEntries(
        Object.entries(entry.changes).filter(([field]) => !changedKeys.has(field)),
      ) as Partial<T>;
      return Object.keys(remaining).length > 0 ? [{ key: entry.key, changes: remaining }] : [];
    });
    return {
      ...item,
      occurrenceOverrides,
      occurrenceOverrideFrom: [...kept, { key: occurrence, changes }],
    } as T;
  }
  return { ...item, occurrenceOverrides } as T;
}
const dayMap: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};
export function parseRecurrence(
  rule: string,
  exDates: string[] = [],
): Recurrence {
  const fields = Object.fromEntries(
    rule
      .replace(/^RRULE:/i, "")
      .split(";")
      .map((x) => x.split("=")),
  );
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(fields.FREQ))
    throw new Error("Unsupported or missing FREQ");
  const interval =
    fields.INTERVAL === undefined ? 1 : Number(fields.INTERVAL);
  if (!Number.isInteger(interval) || interval < 1)
    throw new Error("Invalid INTERVAL");
  let count: number | undefined;
  if (fields.COUNT !== undefined) {
    count = Number(fields.COUNT);
    if (!Number.isInteger(count) || count < 1)
      throw new Error("Invalid COUNT");
  }
  let byMonthDay: number | undefined;
  if (fields.BYMONTHDAY !== undefined) {
    byMonthDay = Number(fields.BYMONTHDAY);
    if (!Number.isInteger(byMonthDay) || byMonthDay < 1 || byMonthDay > 31)
      throw new Error("Invalid BYMONTHDAY");
  }
  let until: string | undefined;
  if (fields.UNTIL !== undefined) {
    const parsedUntil = /^\d{8}T\d{6}Z$/.test(fields.UNTIL)
      ? new Date(
          `${fields.UNTIL.slice(0, 4)}-${fields.UNTIL.slice(4, 6)}-${fields.UNTIL.slice(6, 8)}` +
            `T${fields.UNTIL.slice(9, 11)}:${fields.UNTIL.slice(11, 13)}:${fields.UNTIL.slice(13, 15)}Z`,
        )
      : new Date(fields.UNTIL);
    if (!Number.isFinite(parsedUntil.getTime())) throw new Error("Invalid UNTIL");
    until = fields.UNTIL;
  }
  let byDay: number[] | undefined;
  if (fields.BYDAY !== undefined) {
    const tokens = String(fields.BYDAY).split(",").filter(Boolean);
    if (tokens.length === 0) throw new Error("Invalid BYDAY");
    const mapped = tokens.map((token: string) => dayMap[token.slice(-2)]);
    if (mapped.some((day: number | undefined) => day === undefined)) {
      throw new Error("Invalid BYDAY");
    }
    byDay = mapped as number[];
  }
  return {
    freq: fields.FREQ as Recurrence["freq"],
    interval,
    ...(count !== undefined ? { count } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(byDay !== undefined ? { byDay } : {}),
    ...(byMonthDay !== undefined ? { byMonthDay } : {}),
    exDates,
  };
}
export function occurrences(
  start: Date,
  rule: string,
  from: Date,
  to: Date,
  zone = "UTC",
  exDates: string[] = [],
): Date[] {
  const r = parseRecurrence(rule, exDates), out: Date[] = [];
  const until = r.until
    ? /^\d{8}T\d{6}Z$/.test(r.until)
      ? new Date(
          `${r.until.slice(0, 4)}-${r.until.slice(4, 6)}-${r.until.slice(6, 8)}T${r.until.slice(9, 11)}:${r.until.slice(11, 13)}:${r.until.slice(13, 15)}Z`,
        )
      : new Date(r.until)
    : undefined;
  const limit = 10000;
  const toMs = to.getTime();
  const stopAfterUtcMs = toMs + 2 * 86400000;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const localParts = (date: Date) =>
    Object.fromEntries(
      formatter.formatToParts(date).map((p) => [p.type, Number(p.value)]),
    );
  const wallStart = localParts(start);
  const anchorDay = r.byMonthDay ?? wallStart.day, anchorMonth = wallStart.month - 1;
  const startDay = Date.UTC(wallStart.year, anchorMonth, wallStart.day);
  const startWeek = startDay - new Date(startDay).getUTCDay() * 86400000;
  let emitted = 0;
  for (let offset = 0; offset < limit; offset++) {
    const dayMs = startDay + offset * 86400000;
    if (dayMs > stopAfterUtcMs) break;
    const date = new Date(dayMs);
    const year = date.getUTCFullYear(), month = date.getUTCMonth(), day = date.getUTCDate();
    const weekday = date.getUTCDay();
    const monthDelta = (year - wallStart.year) * 12 + month - anchorMonth;
    const weekDelta = Math.floor((dayMs - startWeek) / (7 * 86400000));
    const dayMatch = r.freq === "DAILY"
      ? offset % r.interval === 0
      : r.freq === "WEEKLY"
        ? weekDelta % r.interval === 0 && (r.byDay ? r.byDay.includes(weekday) : weekday === new Date(startDay).getUTCDay())
        : r.freq === "MONTHLY"
          ? monthDelta % r.interval === 0 && day === anchorDay
          : (year - wallStart.year) % r.interval === 0 && month === anchorMonth && day === anchorDay;
    if (!dayMatch || (r.byDay && r.freq !== "WEEKLY" && !r.byDay.includes(weekday))) continue;
    const candidate = zone === "UTC"
      ? new Date(Date.UTC(year, month, day, wallStart.hour, wallStart.minute, wallStart.second))
      : new Date(
          zonedDate(year, month + 1, day, wallStart.hour, wallStart.minute, zone).getTime() +
            wallStart.second * 1000,
        );
    if (candidate < start) continue;
    if (until && candidate > until) break;
    if (candidate > to) break;
    emitted++;
    if (candidate >= from && candidate <= to && !r.exDates.includes(candidate.toISOString())) out.push(candidate);
    if (emitted >= (r.count ?? limit)) break;
  }
  return out;
}

const DAY_NAMES: Record<string, string> = {
  MO: "Monday", TU: "Tuesday", WE: "Wednesday", TH: "Thursday",
  FR: "Friday", SA: "Saturday", SU: "Sunday",
};

/** Plain wording for a repeat rule, e.g. "daily" or "every Monday". */
export function recurrenceLabel(rule: string): string {
  const read = (key: string) =>
    new RegExp(`(?:^|;)${key}=([^;]+)`).exec(rule)?.[1];
  const unit = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" }[
    read("FREQ") ?? ""
  ];
  if (!unit) return "regularly";
  const every = Number(read("INTERVAL") ?? 1);
  const codes = read("BYDAY")?.split(",") ?? [];
  const days = codes.map((code) => DAY_NAMES[code]).filter(Boolean);
  if (codes.join(",") === "MO,TU,WE,TH,FR") return "on weekdays";
  if (every > 1) {
    return `every ${every} ${unit}s${days.length ? ` on ${days.join(", ")}` : ""}`;
  }
  if (days.length) return `every ${days.join(", ")}`;
  return unit === "day" ? "daily" : `${unit}ly`;
}

/**
 * Keeps reminders in step with the task they belong to: they follow a moved
 * task, disappear with a finished or deleted one, and come back for each
 * repeat. Reminders without a task are returned unchanged.
 */
export function followTasks(
  reminders: Reminder[],
  tasks: Task[],
  nowMs: number,
  zone = "UTC",
): Reminder[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return reminders.flatMap((reminder) => {
    if (!reminder.taskId) return [reminder];
    const task = byId.get(reminder.taskId);
    if (!task || task.done) return [];
    if (!task.fixedStart) return [reminder];
    const notifiedMs = reminder.notifiedAt ? Date.parse(reminder.notifiedAt) : -Infinity;
    let at = task.fixedStart;
    if (task.recurrence) {
      const dates = upcomingRepeats(task, nowMs, zone);
      const latestDue = dates.filter((date) => date.getTime() <= nowMs).at(-1);
      const next = dates.find((date) => date.getTime() > nowMs);
      const chosen =
        latestDue && latestDue.getTime() > notifiedMs ? latestDue : next;
      if (!chosen) return [];
      at = chosen.toISOString();
    }
    const atMs = Date.parse(at);
    const snoozeMs = reminder.snoozedUntil ? Date.parse(reminder.snoozedUntil) : -Infinity;
    const leave = reminder.title.startsWith("Leave now: ") ? "Leave now: " : "";
    const result: Reminder = { ...reminder, title: leave + task.title, at };
    if (notifiedMs < atMs) delete result.notifiedAt;
    if (snoozeMs <= atMs) delete result.snoozedUntil;
    return [result];
  });
}

/** Separate alarms for the next two weeks, so repeats ring with the app closed. */
const HEADS_UP_MS = 2 * 60_000;

/** Adds the early alert two minutes before, when there is still time for one. */
function withHeadsUp(reminder: Reminder, nowMs: number): Reminder[] {
  const due = Date.parse(reminder.snoozedUntil ?? reminder.at);
  if (reminder.notifiedAt || !(due - HEADS_UP_MS > nowMs)) return [reminder];
  const early: Reminder = {
    ...reminder,
    id: `${reminder.id.split("@")[0]}#soon@${due}`,
    title: `In 2 minutes: ${reminder.title}`,
    at: new Date(due - HEADS_UP_MS).toISOString(),
  };
  delete early.snoozedUntil;
  return [early, reminder];
}

export function alarmsForPhone(
  reminders: Reminder[],
  tasks: Task[],
  nowMs: number,
  zone = "UTC",
): Reminder[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return followTasks(reminders, tasks, nowMs, zone).flatMap((reminder) => {
    const task = reminder.taskId ? byId.get(reminder.taskId) : undefined;
    if (!task?.recurrence || !task.fixedStart) return withHeadsUp(reminder, nowMs);
    const horizon = nowMs + 14 * 86_400_000;
    const later = upcomingRepeats(task, nowMs, zone)
      .filter((date) => date.getTime() > nowMs && date.getTime() <= horizon)
      .map((date) => date.toISOString())
      .filter((at) => at !== reminder.at)
      .map((at): Reminder => ({
        id: `${reminder.id}@${at}`,
        kind: "reminder",
        title: reminder.title,
        createdAt: reminder.createdAt,
        taskId: reminder.taskId,
        at,
      }));
    return [reminder, ...later].flatMap((item) => withHeadsUp(item, nowMs));
  });
}

export function upcomingRepeats(task: Task, nowMs: number, zone: string): Date[] {
  const start = new Date(task.fixedStart ?? task.createdAt);
  start.setSeconds(0, 0);
  return occurrences(
    start,
    task.recurrence ?? "",
    new Date(Math.max(start.getTime(), nowMs - 32 * 86_400_000)),
    new Date(Math.max(start.getTime(), nowMs) + 62 * 86_400_000),
    zone,
    [...(task.excludedOccurrences ?? []), ...(task.completedOccurrences ?? [])],
  );
}

const localIso = (date: Date, zone: string) =>
  formatIsoDateParts(getLocalDateParts(date, zone));

/** The repeat that matters now: today's if still open, otherwise the next. */
export function currentOccurrence(
  task: Task,
  nowMs: number,
  zone = "UTC",
): Date | undefined {
  if (!task.recurrence) return undefined;
  const today = getLocalDateParts(new Date(nowMs), zone);
  const dayStart = zonedDate(today.year, today.month, today.day, 0, 0, zone);
  const anchor = new Date(task.fixedStart ?? task.createdAt);
  anchor.setSeconds(0, 0);
  const from = new Date(Math.max(anchor.getTime(), dayStart.getTime()));
  const closed = [
    ...(task.excludedOccurrences ?? []),
    ...(task.completedOccurrences ?? []),
  ];
  for (const days of [62, 800]) {
    const to = new Date(from.getTime() + days * 86_400_000);
    const found = occurrences(anchor, task.recurrence, from, to, zone, closed)[0];
    if (found) return found;
  }
  return undefined;
}

/** A repeating task as it should be shown now, dated to its current repeat. */
export function showCurrentOccurrence(
  task: Task,
  nowMs: number,
  zone = "UTC",
): Task {
  const at = task.done ? undefined : currentOccurrence(task, nowMs, zone);
  if (!at) return task;
  const length =
    task.fixedStart && task.fixedEnd
      ? Date.parse(task.fixedEnd) - Date.parse(task.fixedStart)
      : task.minutes * 60_000;
  return {
    ...task,
    occurrenceKey: at.toISOString(),
    ...(task.fixedStart
      ? {
          fixedStart: at.toISOString(),
          fixedEnd: new Date(at.getTime() + length).toISOString(),
          scheduledDate: localIso(at, zone),
        }
      : {}),
  };
}

/**
 * Finishes or skips a task. A repeating task only closes its current repeat,
 * so it comes back next time; `closed` is that repeat. `alreadyDone` is true
 * when today's repeat was closed before, and the task is left unchanged.
 */
export function finishTask(
  task: Task,
  outcome: "complete" | "skip",
  nowMs: number,
  zone = "UTC",
  minutes?: number,
): { task: Task; closed?: Date; next?: Date; alreadyDone?: boolean } {
  const history = [
    ...(task.history ?? []),
    { at: new Date(nowMs).toISOString(), outcome, ...(minutes ? { minutes } : {}) },
  ];
  const closed = currentOccurrence(task, nowMs, zone);
  if (!closed) return { task: { ...task, done: true, history } };
  const todayIso = localIso(new Date(nowMs), zone);
  const handled = [
    ...(task.completedOccurrences ?? []),
    ...(task.excludedOccurrences ?? []),
  ];
  if (handled.some((key) => localIso(new Date(key), zone) === todayIso)) {
    return { task, next: closed, alreadyDone: true };
  }
  const field = outcome === "complete" ? "completedOccurrences" : "excludedOccurrences";
  const updated: Task = {
    ...task,
    [field]: [...(task[field] ?? []), closed.toISOString()],
    history,
  };
  return { task: updated, closed, next: currentOccurrence(updated, nowMs, zone) };
}
