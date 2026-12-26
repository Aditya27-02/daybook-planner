import {
  buildTimedTaskOrEvent,
  findMatchingOpenTasks,
  type ChatAction,
} from "./chat.js";
import {
  addLocalDays,
  formatIsoDateParts,
  getLocalDateParts,
  localClock,
  localDateToUtc,
  localWeekday,
  normalizeSpaces,
  parseNaturalDateTime,
  resolveDaytimeHour,
} from "./natural-time.js";
import type { Event, Task } from "./types.js";

const MINUTE = 60_000;

function findEvents(events: Event[], name: string, now: Date): Event[] {
  const words = (text: string) =>
    text
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1 && !/^(?:the|my|with|at|for|appointment|termin|der|die|das|mein|meine)$/.test(word));
  const wanted = words(name);
  if (wanted.length === 0) return [];
  return events
    .filter((event) => event.recurrence || Date.parse(event.end) > now.getTime())
    .filter((event) => {
      const title = words(event.title);
      return wanted.every((word) => title.includes(word));
    })
    .sort((a, b) => a.start.localeCompare(b.start));
}

const fmtDay = (iso: string, zone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

/** Skip, snooze, move and cancel, for tasks and calendar events. */
export function parseEditIntent(
  text: string,
  now: Date,
  zone: string,
  tasks: Task[],
  events: Event[],
): ChatAction | null {
  const norm = normalizeSpaces(text).replace(/[.!?]+$/, "");
  const pick = (
    name: string,
    question: string,
    action: (task: Task) => ChatAction | null,
  ): ChatAction | null => {
    const matches = findMatchingOpenTasks(tasks, name);
    if (matches.length === 1) return action(matches[0]);
    if (matches.length === 0) return null;
    return {
      type: "clarify",
      question,
      choices: matches.slice(0, 5).flatMap((task) => {
        const choice = action(task);
        return choice ? [{ label: task.title, action: choice }] : [];
      }),
    };
  };
  const missing = (name: string): ChatAction => ({
    type: "clarify",
    question: `I couldn’t find an open task or event named “${name}”.`,
  });

  const skip =
    /^(?:skip|(?:cancel|drop)(?=.*\s(?:today|tonight)$))\s+(.+?)(?:\s+(?:for\s+)?(?:today|tonight|this\s+time))?$/i.exec(norm);
  if (skip) {
    const name = skip[1].trim();
    const found = pick(name, `Which “${name}” should I skip?`, (task) => ({
      type: "skip-task",
      taskId: task.id,
    }));
    if (found) return found;
    if (/^skip\b/i.test(norm)) return missing(name);
  }

  const snooze =
    /^(?:snooze|delay|postpone)\s+(.+?)(?:\s+(?:for|by)\s+(\d{1,3}|an?|half\s+an)\s*(minutes?|mins?|m|hours?|hrs?|h))?$/i.exec(norm);
  if (snooze && !/\s(?:to|until|till)\s/i.test(norm)) {
    const name = snooze[1].trim();
    const word = (snooze[2] ?? "10").toLowerCase();
    const amount = /^half/.test(word) ? 0.5 : /^an?$/.test(word) ? 1 : Number(word);
    const minutes = amount * (/^h/i.test(snooze[3] ?? "m") ? 60 : 1);
    return (
      pick(name, `Which “${name}” should I snooze?`, (task) => {
        if (task.recurrence) {
          return {
            type: "clarify",
            question: `“${task.title}” repeats. You can say “skip ${task.title} today”, or snooze its reminder under More → Habits.`,
          };
        }
        const base = Math.max(now.getTime(), Date.parse(task.fixedStart ?? "") || 0);
        return moveTo(task, new Date(base + minutes * MINUTE), zone);
      }) ?? missing(name)
    );
  }

  const move =
    /^(?:move|reschedule|postpone|push|shift|change|delay|snooze|verschiebe)\s+(.+?)\s+(?:to|until|till|auf)\s+(.+)$/i.exec(norm);
  if (move) {
    const name = move[1].trim();
    const when = parseNaturalDateTime(
      /^\d{1,2}(?::\d{2})?\s*(?:am|pm)?$/i.test(move[2]) ? `at ${move[2]}` : move[2],
      now,
      zone,
    );
    if (when.recurrence || (!when.date && !when.time)) return null;
    const target = (currentIso: string | undefined): Date => {
      const current = currentIso ? new Date(currentIso) : undefined;
      const clock = when.time
        ? {
            hour: resolveDaytimeHour(when.time.hour, when.time.explicitMeridiem),
            minute: when.time.minute,
          }
        : current
          ? localClock(current, zone)
          : { hour: 9, minute: 0 };
      const day =
        when.date ??
        getLocalDateParts(
          current && current.getTime() > now.getTime() ? current : now,
          zone,
        );
      const at = localDateToUtc(day, clock.hour, clock.minute, zone);
      return !when.date && at.getTime() <= now.getTime()
        ? localDateToUtc(addLocalDays(day, 1), clock.hour, clock.minute, zone)
        : at;
    };
    const inTasks = findMatchingOpenTasks(tasks, name);
    const inEvents = findEvents(events, name, now);
    if (inTasks.length === 0 && inEvents.length > 0) {
      return chooseEvent(inEvents, zone, `Which “${name}” should I move?`, (event) => {
        if (event.recurrence) return repeatsHint(event);
        const start = target(event.start);
        const length = Date.parse(event.end) - Date.parse(event.start);
        return {
          type: "move-event",
          eventId: event.id,
          start: start.toISOString(),
          end: new Date(start.getTime() + length).toISOString(),
        };
      });
    }
    // Day-only moves of tasks are handled by the general move rule.
    if (when.time && !when.date && inTasks.length === 1) {
      return moveTo(inTasks[0], target(inTasks[0].fixedStart), zone);
    }
    return null;
  }

  const cancel = /^(?:cancel|delete|remove|call\s+off)\s+(.+)$/i.exec(norm);
  if (cancel) {
    const name = cancel[1].trim();
    const inEvents = findEvents(events, name, now);
    const inTasks = findMatchingOpenTasks(tasks, name);
    if (inEvents.length > 0 && inTasks.length === 0) {
      return chooseEvent(inEvents, zone, `Which “${name}” should I cancel?`, (event) => ({
        type: "delete-event",
        eventId: event.id,
      }));
    }
    if (/^(?:cancel|call\s+off)\b/i.test(norm)) {
      return (
        pick(name, `Which “${name}” should I delete?`, (task) => ({
          type: "delete-task",
          taskId: task.id,
        })) ?? missing(name)
      );
    }
  }
  return null;
}

function repeatsHint(event: Event): ChatAction {
  return {
    type: "clarify",
    question: `“${event.title}” repeats. Change a single day under Week.`,
  };
}

function chooseEvent(
  matches: Event[],
  zone: string,
  question: string,
  action: (event: Event) => ChatAction,
): ChatAction {
  if (matches.length === 1) return action(matches[0]);
  return {
    type: "clarify",
    question,
    choices: matches.slice(0, 5).map((event) => ({
      label: `${event.title}, ${fmtDay(event.start, zone)}`,
      action: action(event),
    })),
  };
}

function moveTo(task: Task, start: Date, zone: string): ChatAction {
  return {
    type: "move-task",
    taskId: task.id,
    deadline: start.toISOString(),
    scheduledDate: formatIsoDateParts(getLocalDateParts(start, zone)),
    fixedStart: start.toISOString(),
    fixedEnd: new Date(start.getTime() + Math.max(1, task.minutes) * MINUTE).toISOString(),
    locked: true,
  };
}

/** "what do I have this week?", "when is my dentist?", "any interviews?" */
export function parseLookupIntent(
  text: string,
  now: Date,
  zone: string,
): ChatAction | null {
  const norm = normalizeSpaces(text).replace(/[.!?]+$/, "");
  const week =
    /^(?:what(?:'s|’s|\s+is|\s+do\s+i\s+have|\s+have\s+i\s+got)?|show(?:\s+me)?|was\s+(?:habe\s+ich|steht))\b.*\b(this\s+week(?:end)?|next\s+week|diese\s+woche|nächste\s+woche)$/i.exec(norm);
  if (week) {
    const today = getLocalDateParts(now, zone);
    const label = week[1].toLowerCase();
    const weekday = (localWeekday(today) + 6) % 7; // Monday = 0
    const iso = (days: number) => formatIsoDateParts(addLocalDays(today, days));
    if (label.includes("weekend")) {
      return weekday === 6
        ? { type: "query-day", date: iso(0), label: "this weekend", days: 1 }
        : { type: "query-day", date: iso(5 - weekday), label: "this weekend", days: 2 };
    }
    if (/next|nächste/.test(label)) {
      return { type: "query-day", date: iso(7 - weekday), label: "next week", days: 7 };
    }
    return { type: "query-day", date: iso(0), label: "this week", days: 7 - weekday };
  }
  const find =
    /^(?:when(?:'s|’s|\s+is|\s+are)\s+(?:my\s+|the\s+)?(?:next\s+)?|do\s+i\s+have\s+(?:any\s+|an?\s+)|(?:are\s+there\s+)?any\s+|wann\s+ist\s+(?:mein(?:e)?\s+)?)(.+?)(?:\s+(?:coming\s+up|soon|scheduled|planned))?$/i.exec(norm);
  if (find && !/\b(?:email|mail|money|spent)\b/i.test(find[1])) {
    return { type: "query-find", text: find[1].trim() };
  }
  return null;
}

/** "clean kitchen 45 minutes tonight": a to-do said without "remind me". */
export function parsePlainTask(
  text: string,
  now: Date,
  zone: string,
): ChatAction | null {
  const norm = normalizeSpaces(text);
  if (/\?\s*$/.test(norm)) return null;
  if (
    /^(?:i|i['’]m|i['’]ve|my|it|it['’]s|this|that|he|she|we|they|there|what|when|who|how|why|where|which|is|are|am|do|does|did|can|could|should|would|will|any|was|were|wer|wie|wo|wann|warum|ich|es|cancel|delete|remove|clear|move|change|skip|snooze|mark|reschedule|postpone|undo|stop|spent|paid|yes|no|ok|okay|thanks|thank)\b/i.test(norm)
  ) {
    return null;
  }
  const when = parseNaturalDateTime(norm, now, zone);
  if (!when.date && !when.hasExplicitMinutes && !when.window && !when.time) return null;
  return buildTimedTaskOrEvent(norm, now, zone);
}
