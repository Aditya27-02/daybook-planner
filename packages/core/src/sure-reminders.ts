import type { ChatAction } from "./chat.js";
import { addLocalDays, formatIsoDateParts, getLocalDateParts, localDateToUtc, parseNaturalDateTime } from "./natural-time.js";
import { expandEventOccurrences, upcomingRepeats } from "./recurrence.js";
import type { Event, Job, Reminder, Task } from "./types.js";

/**
 * What was asked for must ring, or Daybook asks. Nothing that needs an alert
 * is saved without one, and no part of a sentence is dropped in silence.
 */
type NewTask = Extract<ChatAction, { type: "create-task" }>;
const HOUR = 3_600_000;
const ASKS = /\b(?:remind me|erinner\w* mich|(?:don't|do not|dont) (?:let me )?forget)\b/i;

const MEDICINE = /^(?:take|nimm)\b.*\b(?:meds?|medicine|medication|pills?|tablets?|vitamins?|antibiotics?|tabletten?|medikamente?)\b/i;

function withTime(action: NewTask, at: Date, zone: string): NewTask {
  const { preferredHours: _hours, ...rest } = action;
  return {
    ...rest,
    fixedStart: at.toISOString(),
    fixedEnd: new Date(at.getTime() + action.minutes * 60_000).toISOString(),
    locked: true,
    createReminder: true,
    scheduledDate: formatIsoDateParts(getLocalDateParts(at, zone)),
  };
}

/** "Remind me ..." always ends with a stated time or with a question. */
export function remindForSure(said: string, action: ChatAction, now: Date, zone: string): ChatAction {
  // Medicine that repeats is always meant to ring.
  if (!ASKS.test(said) && !(MEDICINE.test(said) && action.type === "create-task" && action.recurrence)) return action;
  if (action.type === "batch") {
    const actions = action.actions.map((one) => remindForSure(said, one, now, zone));
    const open = actions.find((one) => one.type === "clarify");
    return open ? { type: "clarify", question: "Please send these one at a time, each with its time, so that each one rings." } : { ...action, actions: actions as typeof action.actions };
  }
  if (action.type !== "create-task" || action.fixedStart) return action;
  const today = getLocalDateParts(now, zone);
  const hour = /\b(?:before (?:bed|sleep|i sleep|going to (?:bed|sleep))|at bedtime|vor dem schlafen)\b/i.test(said) ? 22
    : /\b(?:tonight|heute abend)\b/i.test(said) ? 19
    : action.preferredHours ? (action.preferredHours.start < 12 ? 9 : action.preferredHours.start < 17 ? 14 : 19)
    : action.scheduledDate || action.deadline || action.recurrence ? 9 : undefined;
  const ask = (): ChatAction => {
    const soon = new Date(Math.ceil((now.getTime() + HOUR) / 300_000) * 300_000);
    const evening = localDateToUtc(today, 19, 0, zone);
    const morning = localDateToUtc(addLocalDays(today, 1), 9, 0, zone);
    return {
      type: "clarify",
      question: `When should I remind you: “${action.title}”?`,
      choices: [
        { label: "In 1 hour", action: withTime(action, soon, zone) },
        ...(evening.getTime() > now.getTime() + HOUR ? [{ label: "Today at 19:00", action: withTime(action, evening, zone) }] : []),
        { label: "Tomorrow at 09:00", action: withTime(action, morning, zone) },
        { label: "No alert, only a task", action },
      ],
    };
  };
  if (hour === undefined) return ask();
  const due = action.deadline ? new Date(action.deadline) : undefined;
  const [y, m, d] = action.scheduledDate?.split("-").map(Number) ?? [];
  const day = y ? { year: y, month: m, day: d } : due ? getLocalDateParts(due, zone) : today;
  let at = localDateToUtc(day, hour, 0, zone);
  if (due && at >= due) at = new Date(due.getTime() - HOUR);
  if (at <= now) {
    if (action.recurrence && !action.scheduledDate) at = localDateToUtc(addLocalDays(day, 1), hour, 0, zone);
    else return ask();
  }
  return withTime(action, at, zone);
}

/** Words that belong to a time or a rule, left over in a title. */
export const hasLeftover = (title: string) =>
  /^(?:until|till|except|and|from|before|half|in to)\s|(?:^|\s)(?:until|till|except|and a half)\s|\s(?:and|und|at|um)\s\d{1,2}(?::\d{2})?$/i.test(title);

/** Takes "until 5 Jan" or "for 7 days" out of a repeating sentence. */
export function takeEnd(said: string, now: Date, zone: string): { text: string; end: (action: ChatAction) => ChatAction } | null {
  if (!/\b(?:every|each|daily|jede[nr]?|täglich)\b/i.test(said)) return null;
  const long = /\s+(?:for|für)\s+(?:the next\s+)?(\d{1,2}|a|one|two|three|four)\s+(days?|weeks?|months?|tage|wochen?)\b/i.exec(said);
  const until = long ? null : /\s+(?:until|till|til|bis)\s+(?:the\s+)?(.+?)(?=\s+(?:at|um)\s+\d|\s+to\s+|\s+every\s|$)/i.exec(said);
  let last: { year: number; month: number; day: number } | undefined;
  let days = 0;
  if (until) {
    const when = parseNaturalDateTime(until[1], now, zone);
    if (!when.date || when.recurrence || when.rest.trim()) return null;
    last = when.date;
  } else if (long) {
    days = (({ a: 1, one: 1, two: 2, three: 3, four: 4 } as Record<string, number>)[long[1].toLowerCase()] ?? Number(long[1])) * (/^w/i.test(long[2]) ? 7 : /^m/i.test(long[2]) ? 30 : 1);
  } else return null;
  const cut = (long ?? until)!;
  const end = (action: ChatAction): ChatAction => {
    if (action.type === "batch") return { ...action, actions: action.actions.map(end) as typeof action.actions };
    if ((action.type !== "create-task" && action.type !== "create-event") || !action.recurrence) return action;
    const first = action.type === "create-event" ? action.start : (action.fixedStart ?? now.toISOString());
    const stop = localDateToUtc(last ?? addLocalDays(getLocalDateParts(new Date(first), zone), days - 1), 23, 59, zone);
    if (stop.getTime() < Date.parse(first)) return { type: "clarify", question: "That end is before the first time. Which days did you mean?" };
    return { ...action, recurrence: `${action.recurrence};UNTIL=${stop.toISOString().replace(/[-:]|\.\d{3}/g, "")}` };
  };
  return { text: (said.slice(0, cut.index) + said.slice(cut.index + cut[0].length)).trim(), end };
}

const isInterview = (title: string) => /\b(?:interview|vorstellungsgespräch)\b/i.test(title);
const leadHours = (title: string) => (/\b(?:flight|flug|fly)\b/i.test(title) ? 3 : isInterview(title) ? 2 : 1);

/** "In 2 hours: Dentist"; further away, the day and the time. */
function aheadTitle(title: string, minutes: number, start: number, zone: string): string {
  if (minutes < 600) return `In ${minutes % 60 ? `${minutes} minutes` : `${minutes / 60} hour${minutes === 60 ? "" : "s"}`}: ${title}`;
  const at = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(start));
  return `${at}: ${title}`;
}

/** The extra alerts a to-do was given: "remind me 2 hours before". */
export function earlyTaskAlarms(tasks: Task[], nowMs: number, zone: string): Reminder[] {
  return tasks.flatMap((task) => {
    if (task.done || !task.fixedStart || !task.remindBefore?.length) return [];
    const starts = task.recurrence ? upcomingRepeats(task, nowMs, zone).map((date) => date.getTime()) : [Date.parse(task.fixedStart)];
    return starts.flatMap((start) =>
      task.remindBefore!.map((minutes) => ({
        id: `early-${task.id}-${start}-${minutes}`,
        kind: "reminder" as const,
        title: aheadTitle(task.title, minutes, start, zone),
        at: new Date(start - minutes * 60_000).toISOString(),
        createdAt: task.createdAt,
      })),
    ).filter((one) => Date.parse(one.at) > nowMs && Date.parse(one.at) < nowMs + 14 * 24 * HOUR);
  });
}

/** Appointments ring by themselves, however they were added, moved or repeated. */
export function eventAlarms(events: Event[], nowMs: number, zone: string, reminders: Reminder[] = []): Reminder[] {
  // Calendar files bring their own "starts in 1 hour".
  const early = new Set(reminders.filter((one) => / starts in 1 hour$/.test(one.title)).map((one) => `${one.title.replace(/ starts in 1 hour$/, "").toLowerCase()}|${Date.parse(one.at)}`));
  const known = new Set(reminders.map((one) => `${one.title.toLowerCase()}|${Date.parse(one.at)}`));
  return expandEventOccurrences(events, new Date(nowMs), new Date(nowMs + 14 * 24 * HOUR), zone).flatMap((event) => {
    const start = Date.parse(event.start);
    if (event.allDay || event.quiet || !(start > nowMs) || known.has(`${event.title.toLowerCase()}|${start}`)) return [];
    const make = (at: number, title: string): Reminder => ({ id: `event-${event.id}-${at}`, kind: "reminder", title, at: new Date(at).toISOString(), createdAt: event.createdAt });
    const hours = leadHours(event.title);
    const clock = new Date(start).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone });
    const evening = localDateToUtc(addLocalDays(getLocalDateParts(new Date(start), zone), -1), 18, 0, zone).getTime();
    return [
      ...(isInterview(event.title) ? [make(evening, `Tomorrow ${clock}: ${event.title}`)] : []),
      ...(event.remindBefore ?? []).filter((minutes) => minutes !== hours * 60).map((minutes) => make(start - minutes * 60_000, aheadTitle(event.title, minutes, start, zone))),
      make(start - hours * HOUR, `In ${hours} hour${hours > 1 ? "s" : ""}: ${event.title}`),
      make(start, `Now: ${event.title}`),
    ].filter((one) => Date.parse(one.at) > nowMs && !early.has(`${event.title.toLowerCase()}|${Date.parse(one.at)}`));
  });
}

export function eventAlertNote(title: string, start: string, now: Date): string {
  const hours = leadHours(title);
  const left = Date.parse(start) - now.getTime();
  if (left <= 0) return "";
  if (left <= hours * HOUR) return " It rings when it starts.";
  return ` It rings ${isInterview(title) ? "the evening before, " : ""}${hours} hour${hours > 1 ? "s" : ""} before and when it starts.`;
}

export const companyName = (name: string) =>
  name.toLocaleLowerCase().replace(/\b(?:gmbh|ag|se|kgaa|kg|co|ohg|ug|ltd|inc|llc|plc|mbh|e\.?\s?v|e\.?\s?k)\b\.?/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** "ENZ" is not "Lorenzen". A partly equal name is only a guess. */
export function matchCompanies(jobs: Job[], name: string): { exact: Job[]; near: Job[] } {
  const wanted = companyName(name) || name.trim().toLocaleLowerCase();
  const exact = jobs.filter((job) => (companyName(job.company) || job.company.trim().toLocaleLowerCase()) === wanted);
  const near = exact.length ? [] : jobs.filter((job) => ` ${companyName(job.company)} `.includes(` ${wanted} `));
  return { exact, near };
}
