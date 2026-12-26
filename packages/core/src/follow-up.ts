import { TASK_VERB, parseChatAction, type ChatAction } from "./chat.js";
import { findAddress, withoutAddress } from "./letter.js";
import {
  addLocalDays,
  formatFriendlyChatDateTime,
  formatIsoDateParts,
  getLocalDateParts,
  localClock,
  localDateToUtc,
  localWeekday,
  parseNaturalDateTime,
  resolveDaytimeHour,
  writeOutTimes,
  type ParsedDateTimeResult,
} from "./natural-time.js";
import { recurrenceLabel } from "./recurrence.js";
import type { Event, Task } from "./types.js";

/**
 * Holding on to what was just talked about: "make it 11", "where is it?", "and on Saturday?".
 * Only short messages that point back are read here. Everything else is a new request.
 */
export type Subject = { kind: "task" | "event"; id: string };
export type ChatTopic = "day" | "money" | "free" | "expense-saved";

export type Talk = {
  /** What was last shown or changed, in the order it was shown. */
  about: Subject[];
  /** The last answer that showed several things, for "the second one". */
  list?: Subject[];
  /** The very last answer was about it, so even "tomorrow at 6" can mean it. */
  fresh: boolean;
  topic?: ChatTopic;
  /** An expense is open and waits for a check. */
  draft?: boolean;
  /** The company of the application that was last talked about. */
  company?: string;
  /** The last answer was a question back: what you had said, and what was asked. */
  asked?: { said: string; question: string };
};

export type FollowUp =
  | { type: "say"; text: string; about?: Subject[]; asked?: string }
  /** The same as saying this full sentence. */
  | { type: "again"; text: string }
  | { type: "act"; action: ChatAction }
  /** The things as they are afterwards. `ring`: these tasks need an alert at their time. `quiet`: no alert any more. */
  | { type: "change"; tasks: Task[]; events: Event[]; remove?: Subject[]; ring?: string[]; quiet?: string[]; text: string; then?: FollowUp }
  | { type: "leave"; subject: Subject; title: string; destination: string; arriveBy?: string }
  | { type: "expense"; amount?: string; date?: string; shop?: string }
  | { type: "yes" }
  | { type: "no" }
  | { type: "never-mind" };

const MINUTE = 60_000;
const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30,
  ein: 1, eine: 1, einen: 1, einem: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, zehn: 10, zwanzig: 20, dreißig: 30,
};
const COUNT = `(?:\\d+(?:[.,]5)?|${Object.keys(NUMBERS).join("|")}|half an|(?:an?|one) and a half|eine halbe|anderthalb)`;
const UNIT = "(?:minutes?|mins?|hours?|hrs?|h|days?|weeks?|minuten?|stunden?|std|tagen?|tage?|wochen?)";
const AMOUNT = `(${COUNT})\\s*(${UNIT})`;
const PLACES = ["first", "second", "third", "fourth", "fifth", "sixth"];
const PLACES_DE = ["erste", "zweite", "dritte", "vierte", "fünfte", "sechste"];
const ORDINAL = `(?:the |das |den |die |der )?(?:(${[...PLACES, ...PLACES_DE].join("|")}|1st|2nd|3rd|4th|5th|last|letzte)[nrs]?(?: one| task| event| appointment| reminder| meeting| termin| aufgabe)?|(?:number|no\\.?|nummer) (\\d))`;
const THING = "(?:the |this |that |my |den |der |die |das )(?:appointment|event|task|reminder|alarm|one|termin|aufgabe|erinnerung)";
const REF = `(?:${ORDINAL}|(${THING}|them(?: all| both)?|all of them|both(?: of them)?|these|those|it|that|this|es|das|ihn|sie))`;

const minutesOf = (count: string, unit: string): number => {
  const said = count.toLowerCase();
  const size = /^(?:half an|eine halbe)$/.test(said) ? 0.5 : /and a half|anderthalb/.test(said) ? 1.5 : (NUMBERS[said] ?? Number(said.replace(",", ".")));
  return Math.round(size * (/^(?:w)/i.test(unit) ? 10_080 : /^(?:d|t)/i.test(unit) ? 1440 : /^(?:h|s)/i.test(unit) ? 60 : 1));
};

const FILLER = /^(?:(?:no|nope|nein|oh|ah|hmm?|sorry|wait|actually|please|ok|okay|and|und|but|aber|then|dann|well|doch|bitte|warte|eigentlich|lieber|rather|better|hey|yes|ja|great|thanks|danke|super|i mean|ich meine|can you|could you|kannst du|let['’]?s)\b[,.!]*\s+)+/i;
const TAIL = /\s+(?:instead|please|then|rather|bitte|lieber|stattdessen|doch|though|again|nochmal|noch mal|noch einmal|draus|thanks|danke)$/i;

/** "11", "half past 3" and "an hour", written the way the date reader knows them. */
function plainWhen(text: string): string {
  const said = text
    .replace(/^(?:the )?(?:time|date|day|start|uhrzeit)\s*(?:to|:|auf)\s*/i, "")
    .replace(/^(?:to|auf|for|für|by|zu)\s+/i, "")
    .replace(/^the\s+(?=\d)/i, "")
    .replace(/\bhalf an hour\b|\beine halbe stunde\b/i, "30 minutes")
    .replace(/\b(?:an?|one) and a half hours?\b|\b(?:an?|one) hours? and a half\b|\banderthalb stunden\b/i, "90 minutes")
    .replace(/^(?:for )?(?:an?|one|eine)\s+(hour|stunde)$/i, "1 $1")
    .replace(/^(\d{1,2})\s*(?:o['’]?clock)?$/i, "at $1")
    .trim();
  // "eleven" and "six thirty"
  const spoken = /^\p{L}+(?: \p{L}+)?$/u.test(said) ? writeOutTimes(`at ${said}`) : "";
  return /^at \d/.test(spoken) ? spoken : writeOutTimes(said);
}

/** The time a message gives, only when it says nothing else. */
export function onlyWhen(text: string, now: Date, zone: string): ParsedDateTimeResult | null {
  const said = plainWhen(text);
  if (!said || said.length > 60) return null;
  const when = parseNaturalDateTime(said, now, zone);
  if (!(when.date || when.time || when.window || when.recurrence || when.hasExplicitMinutes)) return null;
  return when.rest.replace(/\b(?:to|at|for|on|by|the|auf|um|am|zu|den|der|ab|from|uhr|or so|about|ca)\b|[.,!?]/gi, "").trim() ? null : when;
}

const pad = (value: number) => String(value).padStart(2, "0");
type Item = Task | Event;
const isEvent = (item: Item): item is Event => item.kind === "event";
export const subjectOf = (item: Item): Subject => ({ kind: item.kind, id: item.id });
const startOf = (item: Item): string | undefined => (isEvent(item) ? item.start : item.fixedStart);
const lengthOf = (item: Item): number => (isEvent(item) ? Math.max(1, Math.round((Date.parse(item.end) - Date.parse(item.start)) / MINUTE)) : item.minutes);
const quoted = (item: Item) => `“${item.title}”`;

/** Moves a whole series: the days that were left out or done move along with it. */
function shiftKeys<T extends Item>(item: T, by: number): T {
  if (!item.recurrence || by === 0) return item;
  const move = (keys?: string[]) => keys?.map((key) => (/T/.test(key) ? new Date(Date.parse(key) + by).toISOString() : key));
  const { occurrenceOverrides: _one, occurrenceOverrideFrom: _from, ...rest } = item;
  return {
    ...rest,
    ...(item.excludedOccurrences ? { excludedOccurrences: move(item.excludedOccurrences) } : {}),
    ...("completedOccurrences" in item && item.completedOccurrences ? { completedOccurrences: move(item.completedOccurrences) } : {}),
  } as T;
}

export function withStart(item: Item, start: Date, minutes: number, zone: string): Item {
  const end = new Date(start.getTime() + minutes * MINUTE).toISOString();
  const old = startOf(item);
  const moved = old ? shiftKeys(item, start.getTime() - Date.parse(old)) : item;
  if (isEvent(moved)) return { ...moved, start: start.toISOString(), end };
  const { preferredHours: _hours, deadline, waitingForPlace: _wait, ...rest } = moved;
  return {
    ...rest,
    minutes,
    ...(deadline && Date.parse(deadline) >= start.getTime() ? { deadline } : {}),
    fixedStart: start.toISOString(),
    fixedEnd: end,
    locked: true,
    scheduledDate: formatIsoDateParts(getLocalDateParts(start, zone)),
  };
}

type Changed = { item: Item; text: string } | { ask: string; keep?: boolean };

/** The item at the time that was said; what was not said stays as it was. */
export function atNewTime(item: Item, when: ParsedDateTimeResult, now: Date, zone: string): Changed {
  if (!isEvent(item) && item.done) return { ask: `${quoted(item)} is already completed.` };
  const old = startOf(item);
  const length = when.hasExplicitMinutes && when.minutes ? when.minutes : lengthOf(item);
  if (length < 1 || length > 1440) return { ask: "Give me a length between 1 minute and 24 hours." };
  const speak = (next: Item): Changed => {
    const start = startOf(next);
    const day = !isEvent(next) && !start && next.scheduledDate ? formatDay(next.scheduledDate, now) : "";
    const at = start ? formatFriendlyChatDateTime(new Date(start), isEvent(next) ? new Date(next.end) : undefined, now, zone) : day;
    return { item: next, text: next.recurrence ? `${quoted(next)} now repeats ${recurrenceLabel(next.recurrence)}${at ? `, from ${at}` : ""}.` : old || (!isEvent(item) && item.scheduledDate) ? `Moved ${quoted(next)} to ${at}.` : `Planned ${quoted(next)}: ${at}.` };
  };

  if (!when.date && !when.time && !when.window && !when.recurrence) {
    // Only a length: "make it 10 minutes".
    if (old) return { item: isEvent(item) ? { ...item, end: new Date(Date.parse(item.start) + length * MINUTE).toISOString() } : { ...item, minutes: length, baseMinutes: length, fixedEnd: new Date(Date.parse(old) + length * MINUTE).toISOString() }, text: `${quoted(item)} now takes ${length} minutes.` };
    return { item: { ...(item as Task), minutes: length, baseMinutes: length }, text: `${quoted(item)} now takes ${length} minutes.` };
  }
  const base: Item = when.recurrence ? ({ ...item, recurrence: when.recurrence } as Item) : item;
  if (item.recurrence && !when.recurrence && when.date) {
    return { ask: `${quoted(item)} repeats ${recurrenceLabel(item.recurrence)}. Say for example “every Tuesday” to change its day, or change one single day under Week.` };
  }
  const today = getLocalDateParts(now, zone);
  const oldDay = old
    ? getLocalDateParts(new Date(old), zone)
    : !isEvent(item) && item.scheduledDate
      ? (([year, month, day]) => ({ year, month, day }))(item.scheduledDate.split("-").map(Number))
      : undefined;
  const day = when.date ?? oldDay;
  if (when.date && formatIsoDateParts(when.date) < formatIsoDateParts(today)) return { ask: "That day is already over. Which day do you mean?", keep: true };

  let clock: { hour: number; minute: number } | undefined;
  if (when.time) {
    const { hour, minute, explicitMeridiem } = when.time;
    const before = old ? localClock(new Date(old), zone).hour : undefined;
    // "3 instead" for something at 14:00 is 15:00; for something at 10:00 it is 15:00 too, but "9" is 9:00.
    clock = { hour: !explicitMeridiem && before !== undefined && before >= 12 && hour < 12 && hour + 12 <= 21 ? hour + 12 : resolveDaytimeHour(hour, explicitMeridiem), minute };
  } else if (old) clock = localClock(new Date(old), zone);

  if (!clock) {
    if (isEvent(item)) return { ask: "At what time?" };
    const { deadline, scheduledDate, preferredHours, waitingForPlace: _wait, ...rest } = base as Task;
    // "Make it Thursday" for something due on Friday moves the day it is due.
    if (deadline && !scheduledDate && when.date && !when.window && !when.recurrence) {
      const due = localClock(new Date(deadline), zone);
      const next = localDateToUtc(when.date, due.hour, due.minute, zone);
      return { item: { ...item, deadline: next.toISOString() } as Task, text: `${quoted(item)} is now due ${formatDay(formatIsoDateParts(when.date), now)}.` };
    }
    const date = when.date ?? (when.window && !oldDay ? today : oldDay);
    const hours = when.window ? { start: when.window.start, end: when.window.end } : preferredHours;
    return speak({
      ...rest,
      minutes: length,
      ...(deadline && date && deadline.slice(0, 10) >= formatIsoDateParts(date) ? { deadline } : {}),
      ...(date ? { scheduledDate: formatIsoDateParts(date) } : {}),
      ...(hours ? { preferredHours: hours } : {}),
    });
  }

  let start = localDateToUtc(day ?? today, clock.hour, clock.minute, zone);
  if (!day && start.getTime() <= now.getTime()) start = localDateToUtc(addLocalDays(today, 1), clock.hour, clock.minute, zone);
  if (start.getTime() <= now.getTime() && !base.recurrence) {
    return { ask: `${pad(clock.hour)}:${pad(clock.minute)} ${formatDay(formatIsoDateParts(day ?? today), now)} has already passed. Which day do you mean?`, keep: true };
  }
  return speak(withStart(base, start, length, zone));
}

function formatDay(iso: string, now: Date): string {
  const [year, month, day] = iso.split("-").map(Number);
  const name = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", ...(year !== now.getFullYear() ? { year: "numeric" } : {}) })
    .format(new Date(Date.UTC(year, month - 1, day, 12)))
    .replace(",", "");
  return name;
}

/** One line about a thing, for "when is it?" and "what was that again?". */
export function describeItem(item: Item, now: Date, zone: string): string {
  const start = startOf(item);
  const parts = [quoted(item)];
  if (isEvent(item) && item.allDay) parts.push(`all day on ${formatDay(formatIsoDateParts(getLocalDateParts(new Date(item.start), zone)), now)}`);
  else if (start) parts.push(formatFriendlyChatDateTime(new Date(start), isEvent(item) ? new Date(item.end) : undefined, now, zone));
  else if (!isEvent(item) && item.scheduledDate) parts.push(`${formatDay(item.scheduledDate, now)}, no fixed time`);
  else if (!isEvent(item) && item.deadline) parts.push(`due ${formatFriendlyChatDateTime(new Date(item.deadline), undefined, now, zone)}`);
  else if (!isEvent(item) && item.waitingForPlace) parts.push(`when you are at ${item.place}`);
  else parts.push("no time set");
  if (item.recurrence) parts.push(`repeats ${recurrenceLabel(item.recurrence)}`);
  if (item.place && !(!isEvent(item) && item.waitingForPlace)) parts.push(item.place);
  return `${parts.join(", ")}.`;
}

const spokenAmount = (minutes: number) =>
  minutes % 1440 === 0 ? `${minutes / 1440} day${minutes === 1440 ? "" : "s"}` : minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : minutes > 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} minute${minutes === 1 ? "" : "s"}`;

const CHANGE = "make|change|move|set|put|shift|reschedule|postpone|push|bring|switch|mach|mache|änder|ändere|verschieb|verschiebe|leg|lege|setz|setze|stell|stelle|verleg|verlege";
const POINTS = /\b(?:it|that|this|es|daran|das)\b/i;
const ASKS_PLACE = /tell me the town or the address/i;
const NEVER_MIND = /^(?:never ?mind|forget (?:it|that|about it)|leave it|drop it|vergiss es|egal|schon gut|lass es|doch nicht)$/i;
const YES = /^(?:yes|yep|yeah|yup|sure|ok(?:ay)?|correct|right|exactly|do it|do that|go ahead|save it|yes please|please do|sounds good|perfect|great|cool|good|nice|fine|alright|ja|jo|jep|klar|genau|passt|gut|mach das|speichern|speicher es|super|perfekt)$/i;
const NO = /^(?:no|nope|nah|nein|nö|not that|wrong|falsch|that['’]?s wrong|that is wrong|cancel|stop|abbrechen)$/i;

/** "They rejected me", "I got the job", "they invited me on Monday at 10": about the last company we talked about. */
function jobNews(text: string, company: string | undefined): FollowUp | null {
  const WHO = "(?:they|he|she|the (?:company|firm|recruiter|boss)|sie|die firma)";
  const invited = new RegExp(`^(?:${WHO} (?:have |has |haben |hat )?(?:invited me|asked me|mich)(?: (?:to|for|zu[mr]?))?(?: (?:an|a|the|einem))?(?: (?:job )?(?:interview|vorstellungsgespräch))?(?: (?:eingeladen))?|(?:i (?:have|got) |ich habe )?(?:an |the |ein )?(?:interview|vorstellungsgespräch) (?:with them|there|bei denen|dort))(?: (.+))?$`, "i").exec(text);
  const rejected = new RegExp(`^(?:${WHO} (?:have |has )?(?:rejected|declined|turned down|refused) (?:me|my application)|${WHO} (?:have |has )?(?:said no|turned me down)|i (?:was|got|have been) (?:rejected|turned down)|(?:i )?got (?:a |the )?rejection|${WHO} (?:haben|hat) (?:mir )?abgesagt|(?:ich habe )?(?:eine )?absage(?: bekommen)?)$`, "i").test(text);
  const offered = new RegExp(`^(?:${WHO} (?:have |has )?(?:offered me (?:the|a) job|made (?:me )?an offer|want me|hired me|accepted me)|i got (?:the job|an offer|hired)|(?:ich habe )?(?:eine |die )?(?:zusage|stelle) bekommen)$`, "i").test(text);
  // "They asked me tomorrow" can be about anything; an invitation has to say so.
  const invitation = invited && /interview|vorstellungsgespräch/i.test(text) ? invited : null;
  if (!invitation && !rejected && !offered) return null;
  if (!company) return { type: "say", text: `Which company do you mean? Say for example “${rejected ? "Muster GmbH rejected me" : offered ? "got an offer from Muster GmbH" : "interview at Muster GmbH on Monday at 10"}”.` };
  if (rejected) return { type: "again", text: `rejected by ${company}` };
  if (offered) return { type: "again", text: `got an offer from ${company}` };
  return { type: "again", text: `interview at ${company}${invitation?.[1] ? ` ${invitation[1]}` : ""}` };
}

export function readFollowUp(
  said: string,
  talk: Talk,
  tasks: Task[],
  events: Event[],
  now: Date,
  zone: string,
): FollowUp | null {
  const raw = said.trim().replace(/\s+/g, " ");
  if (!raw || raw.length > 200 || raw.includes("\n")) return null;
  const asking = /\?\s*$/.test(raw);
  const bare = raw.replace(/[.!?,;:]+$/, "").trim();
  if (/^(?:who|what) are you$|^wer bist du$|^was bist du$/i.test(bare)) {
    return { type: "say", text: "I’m Daybook, your day planner. I keep your tasks, appointments, trips, applications and spending on this phone, and you can talk to me about them here." };
  }
  if (NEVER_MIND.test(bare)) return { type: "never-mind" };
  if (YES.test(bare)) return { type: "yes" };
  if (NO.test(bare)) return { type: "no" };

  let text = bare.replace(FILLER, "").trim() || bare;
  while (TAIL.test(text)) text = text.replace(TAIL, "").trim();

  const known = (subject: Subject): Item | undefined =>
    subject.kind === "event" ? events.find((one) => one.id === subject.id) : tasks.find((one) => one.id === subject.id);
  const items = talk.about.map(known).filter((one): one is Item => Boolean(one));

  // A question of ours is open: the answer belongs to what was said before it.
  if (talk.asked) {
    const answered = answerTo(talk.asked, text, now, zone);
    // Any words can be a place, so "cancel it" is tried first.
    const other = answered && ASKS_PLACE.test(talk.asked.question) ? readFollowUp(said, { ...talk, asked: undefined }, tasks, events, now, zone) : null;
    if (answered) {
      const result = other ?? readAgain(answered);
      const [item] = result.type === "change" ? [...result.events, ...result.tasks] : [];
      return item && result.type === "change" && /^when should i leave/i.test(talk.asked.said) ? { ...result, then: leaveFor(item) } : result;
    }
  }
  function readAgain(full: string): FollowUp {
    return readFollowUp(full, { ...talk, asked: undefined }, tasks, events, now, zone) ?? { type: "again", text: full };
  }

  if (talk.draft) {
    const expense = readExpenseChange(text, now, zone);
    if (expense) return expense;
  } else if (talk.fresh && talk.topic === "expense-saved" && readExpenseChange(text, now, zone)) {
    return { type: "say", text: "That one is saved already. You can correct it under More › Money." };
  }

  const news = jobNews(text, talk.company);
  if (news) return news;

  // Which thing is meant.
  type Found = { items: Item[] } | { say: FollowUp };
  const unclear = (): Found =>
    items.length === 0
      ? { say: { type: "say", text: "I’m not sure what you mean by that. Say its name, for example “move dentist to 11:00” or “cancel dentist”." } }
      : {
          say: {
            type: "say",
            text: `Which one do you mean?\n${items.map((item, index) => `${index + 1}. ${describeItem(item, now, zone)}`).join("\n")}\nSay for example “the first one”.`,
            about: items.map(subjectOf),
            asked: raw,
          },
        };
  const meant = (ref: string | undefined, all = false): Found => {
    const match = ref ? new RegExp(`^${REF}$`, "i").exec(ref.trim()) : null;
    const place = match?.[1]?.toLowerCase();
    if (place || match?.[2]) {
      const digit = Number(match?.[2] ?? /^\d/.exec(place ?? "")?.[0] ?? 0);
      const index = digit ? digit - 1 : PLACES.includes(place!) ? PLACES.indexOf(place!) : PLACES_DE.indexOf(place!);
      const shown = talk.list ?? talk.about;
      const list = shown.map(known);
      if (!list.some(Boolean)) return unclear();
      const item = list[/^(?:last|letzte)/.test(place ?? "") ? list.length - 1 : index];
      const left = list.filter((one): one is Item => Boolean(one));
      return item ? { items: [item] } : { say: { type: "say", text: `There ${left.length === 1 ? "is only one" : `are only ${left.length}`}: ${left.map(quoted).join(", ")}.`, about: left.map(subjectOf) } };
    }
    if (items.length === 1) return { items };
    if (items.length > 1 && (all || /^(?:them|all|both|these|those|sie$)/i.test(ref ?? ""))) return { items };
    return unclear();
  };
  /** "the appointment" can be the name of something else. */
  const isName = (ref: string | undefined) => {
    const word = /^(?:the|this|that|my|den|der|die|das) (\w+)$/i.exec(ref ?? "")?.[1]?.toLowerCase();
    return Boolean(word && word !== "one" && !PLACES.includes(word) && [...tasks.filter((one) => !one.done), ...events].some((one) => one.title.toLowerCase().split(/[^\p{L}]+/u).includes(word)));
  };
  const change = (found: Found, make: (item: Item) => Changed | null, retry = raw): FollowUp | null => {
    if ("say" in found) return found.say;
    const done = found.items.map(make);
    if (done.some((one) => !one)) return null;
    const asks = done.find((one): one is { ask: string; keep?: boolean } => Boolean(one && "ask" in one));
    if (asks) return { type: "say", text: asks.ask, about: found.items.map(subjectOf), ...(asks.keep ? { asked: retry } : {}) };
    const good = done as { item: Item; text: string }[];
    return changeOf(good.map((one) => one.item), good.map((one) => one.text).join(" "), found.items);
  };
  const changeOf = (next: Item[], words: string, before: Item[]): Extract<FollowUp, { type: "change" }> => ({
    type: "change",
    tasks: next.filter((one): one is Task => !isEvent(one)),
    events: next.filter(isEvent),
    // A task that gets its first time rings, like a new one would.
    ring: next.filter((one, index) => !isEvent(one) && one.fixedStart && !startOf(before[index])).map((one) => one.id),
    text: words,
  });
  const one = (found: Found): Item | null => ("items" in found && found.items.length === 1 ? found.items[0] : null);
  const match = (pattern: string) => new RegExp(`^${pattern}$`, "i").exec(text);
  // REF holds three groups: the place in the list, its number, and the word.
  const ref = (found: RegExpExecArray, at: number) => found[at];
  const R = `(${REF})`; // Groups: whole, place, number, word.

  // --- Cancel and delete ---
  let hit = match(`(?:cancel|delete|remove|drop|scrap|stop|erase|lösche?|streiche?|storniere?|entferne?|sage?)\\s+${R}(?:\\s+(?:ab|off|for good|from (?:my|the) (?:list|calendar)|again))?`)
    ?? match(`take ${R} off(?: (?:my|the) (?:list|calendar))?`)
    ?? match(`(?:i )?(?:don['’]?t|do not) (?:need|want) ${R}(?: any ?more)?`)
    ?? match(`${R}(?:['’]s| is| was| got| has been| ist| wurde| fällt)? (?:cancell?ed|called off|not happening(?: any ?more)?|abgesagt|ausgefallen|aus)`);
  if (hit && !isName(ref(hit, 1))) {
    const found = meant(ref(hit, 1));
    if ("say" in found) return talk.asked && items.length === 0 ? { type: "never-mind" } : found.say;
    if (found.items.length > 1) {
      return { type: "change", tasks: [], events: [], remove: found.items.map(subjectOf), text: `Removed ${found.items.map(quoted).join(" and ")}.` };
    }
    const item = found.items[0];
    return { type: "act", action: isEvent(item) ? { type: "delete-event", eventId: item.id } : { type: "delete-task", taskId: item.id } };
  }

  // --- Done ---
  hit = match(`(?:mark|tick|check|hake?)\\s+${R}(?:\\s+(?:as |off |als )?(?:done|off|finished|complete|completed|erledigt|ab))?`)
    ?? match(`(?:i['’]?(?:ve| have)? )?(?:just )?(?:finished|completed|did|done(?: with)?)\\s+${R}`)
    ?? match(`${R}(?:['’]s| is| are| ist| sind)? (?:done|finished|completed|erledigt|fertig)`)
    ?? match(`(?:i['’]?m |all |bin )?(?:done|finished|erledigt|fertig|geschafft|hab ich (?:gemacht|erledigt))()`);
  if (hit && !isName(ref(hit, 1)) && (ref(hit, 1) || (talk.fresh && items.length > 0))) {
    const found = meant(ref(hit, 1) || undefined);
    if ("say" in found) return found.say;
    const item = one(found);
    if (!item) return unclearAll(found.items);
    if (isEvent(item)) return { type: "say", text: `${quoted(item)} is an appointment, so there is nothing to tick off.`, about: [subjectOf(item)] };
    return { type: "act", action: { type: "complete-task", taskId: item.id } };
  }
  function unclearAll(list: Item[]): FollowUp {
    return { type: "say", text: `One at a time, please. Say for example “the first one is done”.`, about: list.map(subjectOf) };
  }
  hit = match(`skip ${R}(?: today| this time)?`);
  if (hit && !isName(ref(hit, 1))) {
    const found = meant(ref(hit, 1));
    const item = one(found);
    if (item && !isEvent(item)) return { type: "act", action: { type: "skip-task", taskId: item.id } };
    if ("say" in found) return found.say;
  }

  // --- Reminders ahead of time ---
  const about = "(?: (?:about |of |for |an |to )?(?:it|that|this|es|das|daran|the appointment|the event))?";
  hit = match(`(?:remind|alert|notify|warn|ring|erinnere?)(?: me| mich)?${about} (?:${AMOUNT} (?:before(?:hand)?|earlier|early|ahead|in advance|vorher|davor|zuvor|before (?:it|that)(?: starts| begins)?)|(the (?:day|evening|night) before|einen tag vorher|am (?:tag|abend) (?:vorher|davor)))(?: (?:it|that)(?: starts)?)?(?: (?:at|um) (.+))?`)
    ?? (talk.fresh ? match(`${AMOUNT} (?:before(?:hand)?|vorher|davor)()()`) : null);
  if (hit) {
    const found = meant(undefined);
    if ("say" in found) return found.say;
    const item = found.items[0];
    const start = startOf(item);
    if (!start) return { type: "say", text: `${quoted(item)} has no time yet. When is it?`, about: [subjectOf(item)], asked: "make it" };
    let before = hit[1] ? minutesOf(hit[1], hit[2]) : 0;
    if (hit[3] || (hit[4] && before % 1440 === 0)) {
      const clock = hit[4] ? onlyWhen(hit[4], now, zone)?.time : undefined;
      const day = addLocalDays(getLocalDateParts(new Date(start), zone), hit[1] ? -before / 1440 : -1);
      const usual = localClock(new Date(start), zone);
      const at = clock
        ? localDateToUtc(day, resolveDaytimeHour(clock.hour, clock.explicitMeridiem), clock.minute, zone)
        : localDateToUtc(day, /evening|night|abend/i.test(hit[3] ?? "") ? 18 : usual.hour, /evening|night|abend/i.test(hit[3] ?? "") ? 0 : usual.minute, zone);
      before = Math.round((Date.parse(start) - at.getTime()) / MINUTE);
    }
    return ringBefore(item, start, before);
  }
  function ringBefore(item: Item, start: string, before: number): FollowUp {
    const at = new Date(Date.parse(start) - before * MINUTE);
    if (before <= 0) return { type: "say", text: `${quoted(item)} starts before that, ${formatFriendlyChatDateTime(new Date(start), undefined, now, zone)}. Give me an earlier time.`, about: [subjectOf(item)] };
    if (at <= now && !item.recurrence) return { type: "say", text: `That moment is already past: ${quoted(item)} starts ${formatFriendlyChatDateTime(new Date(start), undefined, now, zone)}.`, about: [subjectOf(item)] };
    const next = { ...item, remindBefore: [...new Set([...(item.remindBefore ?? []), before])].sort((a, b) => b - a) } as Item;
    return changeOf([next], `I’ll remind you ${spokenAmount(before)} before ${quoted(item)}${item.recurrence ? "" : `: ${formatFriendlyChatDateTime(at, undefined, now, zone)}`}.`, [item]);
  }
  hit = match(`(?:please )?(?:(?:don['’]?t|do not|stop|no need to) (?:remind|reminding|ring|alert)(?: me)?${about}|(?:turn|switch) (?:off )?(?:the |its )?(?:reminder|alarm)s?(?: off)?|no (?:reminder|alarm)s?|(?:keine erinnerung|erinnere? mich nicht)(?: daran)?)`);
  if (hit) {
    const found = meant(undefined);
    if ("say" in found) return found.say;
    const next = found.items.map((item) => ({ ...item, remindBefore: undefined, ...(isEvent(item) ? { quiet: true } : {}) }) as Item);
    return { ...changeOf(next, `${found.items.map(quoted).join(" and ")} will not ring any more.`, found.items), quiet: found.items.map((item) => item.id) };
  }
  hit = match(`(?:remind|alert|notify|erinnere?)(?: me| mich)?${about}(?: (.+))?`);
  if (hit && (hit[1] ? onlyWhen(hit[1], now, zone) && (talk.fresh || POINTS.test(text)) : POINTS.test(text) || talk.fresh)) {
    const found = meant(undefined);
    if ("say" in found) return found.say;
    const item = found.items[0];
    const start = startOf(item);
    const when = hit[1] ? onlyWhen(hit[1], now, zone) : null;
    if (!when) {
      if (!start) return { type: "say", text: `When should I remind you of ${quoted(item)}?`, about: [subjectOf(item)], asked: "remind me of it" };
      const loud = isEvent(item) ? { ...item, quiet: undefined } : item;
      return { ...changeOf([loud], `${quoted(item)} rings before it starts, and when it starts.`, [item]), ring: isEvent(item) ? [] : [item.id] };
    }
    if (!start) return change(found, (thing) => atNewTime(thing, when.time ? when : { ...when, time: { hour: 9, minute: 0, explicitMeridiem: true } }, now, zone));
    const at = atNewTime(item, when, now, zone);
    if (!("item" in at)) return { type: "say", text: at.ask, about: [subjectOf(item)] };
    if (when.recurrence) return change(found, () => at);
    return ringBefore(item, start, Math.round((Date.parse(start) - Date.parse(startOf(at.item)!)) / MINUTE));
  }

  // --- When to leave ---
  if (
    match("(?:(?:remind|tell) me )?(?:when|what time|at what time) (?:should|do|must|to)(?: i)?(?: need to| have to)? ?(?:leave|go|set off|start)(?: (?:for|to) (?:it|that|there))?(?: from (?:home|here))?") ||
    match("how (?:do|can|should) i get (?:there|to it)(?: by (?:train|bus))?") ||
    match("how long does it take to get there|(?:plan|find)(?: me)? (?:the |a )?(?:trip|way|route|train|connection)(?: there| to it)?|take me there") ||
    match("wann (?:muss|soll|sollte) ich (?:da )?(?:hin|los|losfahren|losgehen|weg)|wie komme? ich (?:da |dort)?hin|wie lange brauche? ich (?:da|dort)hin")
  ) {
    const found = meant(undefined);
    if ("say" in found) return found.say;
    return leaveFor(found.items[0]);
  }
  function leaveFor(item: Item): FollowUp {
    const start = startOf(item);
    const place = item.place ?? /\b(?:in|at|nach|to|bei) (?!\d)(\p{Lu}[^,]*)$/u.exec(item.title)?.[1];
    if (!place) return { type: "say", text: `Where is ${quoted(item)}? Tell me the town or the address, and I work out when to leave.`, about: [subjectOf(item)], asked: "when should I leave" };
    // Ten minutes to find the door.
    const arrive = start ? Date.parse(start) - 10 * MINUTE : undefined;
    return { type: "leave", subject: subjectOf(item), title: item.title, destination: place, ...(arrive && arrive > now.getTime() ? { arriveBy: new Date(arrive).toISOString() } : {}) };
  }

  // --- Questions about it ---
  const again = "(?: (?:again|nochmal|noch mal|noch einmal|exactly|genau))?";
  if (match(`(?:when|what time|which day|what day|at what time|on what day|wann|um wie viel uhr|an welchem tag)(?: (?:is|was|does|did|ist|war|beginnt|fängt))?(?:['’]s)?(?: (${REF}))?(?: (?:start|begin|an|on))?${again}`)) {
    const word = new RegExp(`\\b${REF}(?: (?:start|begin|an))?${again}$`, "i").exec(text)?.[0]?.replace(/ (?:again|nochmal|noch mal|noch einmal|exactly|genau|start|begin|an)$/gi, "");
    if (word && !isName(word) || (!word && talk.fresh && items.length)) return tell(meant(word || undefined, true));
  }
  hit = match(`(?:what|which one|was)(?: is| was|['’]s| ist| war) ${R}${again}`) ?? match(`(?:tell me (?:more )?about|show(?: me)?) ${R}${again}`);
  if (hit && !isName(ref(hit, 1)) && items.length) return tell(meant(ref(hit, 1), true));
  hit = match(`(?:(?:where|wo)(?: is| was|['’]s| ist| war)(?: (?:${R}))?|(?:what(?:['’]s| is)|wie (?:ist|war)) (?:the|its|die) (?:address|place|location|adresse))${again}`);
  if (hit && !isName(hit[1]) && (items.length || hit[1])) {
    const found = meant(hit[1]);
    if ("say" in found) return found.say;
    const item = found.items[0];
    return item.place
      ? { type: "say", text: `${quoted(item)}: ${item.place}.`, about: [subjectOf(item)] }
      : { type: "say", text: `I don’t know where ${quoted(item)} is. Tell me the town or the address and I keep it.`, about: [subjectOf(item)], asked: "where is it" };
  }
  hit = match(`how long (?:is|does|will|was) ${R}(?: take| last| be)?|wie lange (?:dauert|geht) ${R}`);
  if (hit) {
    const found = meant(hit[1] ?? hit[5]);
    if ("say" in found) return found.say;
    return { type: "say", text: `${quoted(found.items[0])} takes ${spokenAmount(lengthOf(found.items[0]))}.`, about: [subjectOf(found.items[0])] };
  }
  function tell(found: Found): FollowUp {
    if ("say" in found) return found.say;
    return { type: "say", text: found.items.map((item) => describeItem(item, now, zone)).join("\n"), about: found.items.map(subjectOf) };
  }

  // --- Name ---
  hit = match(`(?:rename|call|name|nenne?|benenne?)\\s+${R}\\s+(?:to |as |in )?(.+?)(?: um)?`) ?? match(`(?:change |set )?(?:the |its )?(?:title|name)()()()()(?: to| is|:) (.+)`);
  if (hit && !isName(hit[1]?.trim()) && !/^(?:back|later|again|tomorrow|today)$/i.test(hit[5])) {
    const title = hit[5].replace(/^["“„']|["”“']$/g, "").trim();
    const found = meant(hit[1]?.trim() || undefined);
    if (title && title.length <= 200) return change(found, (item) => ({ item: { ...item, title } as Item, text: `Renamed it to “${title}”.` }));
  }
  if ((match(`${R}(?:['’]s| is| ist) (?:very |really |sehr )?(?:important|urgent|wichtig|dringend)`)) && items.length) {
    const item = items.length === 1 ? items[0] : null;
    if (item && !isEvent(item)) return { type: "act", action: { type: "change-task", taskId: item.id, priority: 4 } };
  }

  // --- Earlier, later, longer, shorter ---
  hit = match(`(?:(?:${CHANGE})\\s+${R}\\s+)?(?:back |forward |out )?(?:by |um )?${AMOUNT}\\s*(later|earlier|longer|shorter|back|forward|später|früher|länger|kürzer|nach hinten|nach vorne)`)
    ?? match(`(?:push|move|shift|bring|verschiebe?)\\s+${R}\\s+(?:back |forward |nach hinten )?(?:by|um)\\s+${AMOUNT}(?: (?:nach hinten))?()`)
    ?? match(`(?:push|bring)\\s+${R}\\s+(?:back|forward)\\s+${AMOUNT}()`);
  if (hit && !isName(hit[1]) && (hit[1] || talk.fresh)) {
    const amount = minutesOf(hit[5], hit[6]);
    const way = hit[7] || (/\b(?:forward|bring)\b/i.test(text) ? "earlier" : "later");
    return change(meant(hit[1]), (item) => {
      if (/longer|länger/i.test(way) || /shorter|kürzer/i.test(way)) {
        const length = lengthOf(item) + (/longer|länger/i.test(way) ? amount : -amount);
        return length < 1 ? { ask: `${quoted(item)} only takes ${spokenAmount(lengthOf(item))}.` } : atNewTime(item, { minutes: length, hasExplicitMinutes: true, rest: "" }, now, zone);
      }
      const start = startOf(item);
      const sign = /earlier|forward|früher|vorne/i.test(way) ? -1 : 1;
      if (!start) return { ask: `${quoted(item)} has no fixed time. When should it be?`, keep: true };
      const old = new Date(start);
      // Whole days keep the clock time when the clocks change.
      const next = amount % 1440 === 0
        ? localDateToUtc(addLocalDays(getLocalDateParts(old, zone), (sign * amount) / 1440), localClock(old, zone).hour, localClock(old, zone).minute, zone)
        : new Date(old.getTime() + sign * amount * MINUTE);
      if (next <= now && !item.recurrence) return { ask: "That is already past. When should it be?", keep: true };
      const moved = withStart(item, next, lengthOf(item), zone);
      return { item: moved, text: `Moved ${quoted(item)} to ${formatFriendlyChatDateTime(next, isEvent(moved) ? new Date(moved.end) : undefined, now, zone)}.` };
    });
  }

  // --- The same question about another day, shop or month ---
  const next = /^(?:what about|how about|(?:and )?(?:what|how) about|was ist mit|wie (?:ist|sieht) es (?:mit|aus (?:mit|am))|wie wäre es mit)\s+(.+)$/i.exec(text);
  const other = next?.[1] ?? text;
  const pointsOn = Boolean(next) || asking || /^(?:and|und)\b/i.test(raw);
  if (talk.fresh && talk.topic && talk.topic !== "expense-saved") {
    const full =
      talk.topic === "day" ? `what do I have ${/^(?:day|week|weekend)$/i.test(other) ? `this ${other}` : other}?` : talk.topic === "free" ? `am I free ${other}?` : `how much did I spend ${other}?`;
    const types = { day: ["query-day", "query-open"], free: ["query-free"], money: ["query-money"] }[talk.topic];
    const isPeriod = /^(?:(?:in|on|at|for|over|am|im|an|diese\w*|letzte\w*|nächste\w*) )?(?:the )?(?:(?:this|last|next|past|whole|diese\w*|letzte\w*|nächste\w*) )?(?:day|week|weekend|month|year|woche|wochenende|monat|jahr|yesterday|gestern|january|february|march|april|may|june|july|august|september|october|november|december)$/i.test(other);
    const fits = isPeriod || onlyWhen(other, now, zone) || (talk.topic === "money" && (Boolean(next) || /^(?:on|for|at|für|bei) \p{L}[\p{L} ]{1,30}$/iu.test(other)));
    if (fits && (pointsOn || onlyWhen(other, now, zone) || isPeriod)) {
      const spoken = talk.topic === "money" && next && !isPeriod && !/^(?:on|for|at|in|last|this|yesterday|today)\b/i.test(other) ? `how much did I spend on ${other}?` : full;
      const action = parseChatAction(spoken, now, [], tasks, zone, events);
      if (types.includes(action.type)) return { type: "act", action };
    }
  }

  // --- Another item for the same errand: "also eggs" ---
  const extra = /^(?:also|and|plus|auch|und|noch|add)\s+(?:also |add |noch |auch )?(.+?)(?: too| as well| auch| to (?:it|that|the list|my list)| dazu)?$/i.exec(bare) ?? /^(.+?) (?:too|as well|auch)$/i.exec(bare);
  if (extra && talk.fresh && items.length === 1 && !isEvent(items[0]) && !items[0].done) {
    const more = extra[1].trim();
    const task = items[0];
    const joined = joinItems(task.title, more);
    if (joined && more.split(" ").length <= 5 && !TASK_VERB.test(more) && !onlyWhen(more, now, zone) && !parsesTime(more, now, zone)) {
      return changeOf([{ ...task, title: joined }], `Changed it to “${joined}”.`, [task]);
    }
  }

  // --- Place ---
  const address = findAddress(said);
  const pointing = /^(?:(?:it|that|this|es|das|er|sie)(?:['’]s| is| will be| takes place| ist| findet)?|(?:the |die |der )?(?:address|place|location|adresse|ort)(?: is| ist|:)?)\s+(?=\p{L})/iu;
  const saysPlace = /^(?:(?:it|that|this|es|das)(?:['’]s| is| will be| takes place| ist| findet) (?:in|at|near|im|in der|am|bei)|(?:the |die |der )(?:address|place|location|adresse|ort)(?: is| ist|:))\s+(.+)$/iu.exec(text);
  const nearby = /^(?:when i['’]?(?:m| am) (?:at|in)|wenn ich (?:bei|im|in|am)|at|in|im|bei)\s+(?:the )?(.+?)(?: bin)?$/iu.exec(text);
  const addressOnly = address && !withoutAddress(said, address).replace(FILLER, "").replace(pointing, "").replace(/\b(?:in|at|it|is|the|address|adresse|ist|die|es)\b|[^\p{L}\d]/giu, "").trim();
  const placeSaid = addressOnly ? address.text : saysPlace?.[1] ?? (talk.fresh ? nearby?.[1] : undefined);
  if (placeSaid && placeSaid.length <= 120 && !onlyWhen(placeSaid, now, zone) && !onlyWhen(text, now, zone) && !/^(?:the )?(?:moment|end|beginning|least|last|first|fact)$/i.test(placeSaid) && (items.length || saysPlace)) {
    if (items.length === 0) return null;
    return change(meant(undefined), (item) => {
      if (!isEvent(item) && !item.fixedStart && nearby && !saysPlace && !addressOnly) {
        const { scheduledDate: _day, preferredHours: _hours, ...rest } = item;
        return { item: { ...rest, place: placeSaid, waitingForPlace: true }, text: `I’ll remind you of ${quoted(item)} when you are at ${placeSaid}.` };
      }
      return { item: { ...item, place: placeSaid } as Item, text: `Noted the place of ${quoted(item)}: ${placeSaid}. Ask “when should I leave?” and I look up the way.` };
    });
  }

  // --- A new time, day, length or rhythm ---
  hit = match(`(?:${CHANGE})\\s+(?:${R}\\s+)?(?:back |forward |over |up |out )?(.+)`);
  if (hit && !isName(hit[1])) {
    const when = onlyWhen(hit[5], now, zone);
    if (when) return items.length || hit[1] ? change(meant(hit[1]), (item) => atNewTime(item, when, now, zone)) : null;
  }
  hit = match(`(?:move|reschedule|shift|postpone|verschiebe?|verlege?)\\s+${R}`);
  if (hit && !isName(hit[1])) {
    const found = meant(hit[1]);
    if ("say" in found) return found.say;
    return { type: "say", text: `When should ${found.items.map(quoted).join(" and ")} be instead? Say for example “tomorrow at 11”.`, about: found.items.map(subjectOf), asked: "move it" };
  }
  hit = match(`${R}(?:['’]s| is| are| starts?| begins?| will be| should be| takes?| lasts?| repeats?| ist| dauert| beginnt| startet| soll)(?: only| about| now| actually| at| on| erst| nur)?\\s+(.+)`);
  if (hit && !isName(hit[1])) {
    const when = onlyWhen(hit[5], now, zone);
    if (when) return items.length ? change(meant(hit[1]), (item) => atNewTime(item, when, now, zone)) : null;
  }
  hit = match(`(?:(?:it )?(?:ends|finishes|stops)(?: at)?|until|till|bis|es endet um) (.+)`);
  if (hit && talk.fresh && items.length === 1) {
    const end = onlyWhen(hit[1], now, zone);
    const item = items[0];
    if (end?.date && !end.time && item.recurrence) {
      const last = localDateToUtc(end.date, 23, 59, zone).toISOString().replace(/[-:]|\.\d{3}/g, "");
      const recurrence = `${item.recurrence.replace(/;(?:UNTIL|COUNT)=[^;]+/g, "")};UNTIL=${last}`;
      return changeOf([{ ...item, recurrence } as Item], `${quoted(item)} repeats ${recurrenceLabel(recurrence)} until ${formatDay(formatIsoDateParts(end.date), now)}.`, [item]);
    }
    const start = startOf(item);
    if (end?.time && !end.date && start) {
      const begin = localClock(new Date(start), zone);
      let minutes = end.time.hour * 60 + end.time.minute - begin.hour * 60 - begin.minute;
      if (minutes <= 0 && !end.time.explicitMeridiem) minutes += 720;
      if (minutes > 0) return change({ items }, (thing) => atNewTime(thing, { minutes, hasExplicitMinutes: true, rest: "" }, now, zone));
    }
  }
  hit = match("(?:just |only )?once|(?:just|only) (?:this |one |the )?(?:time|once)|not every (?:day|week|month)|(?:don['’]?t|do not) repeat(?: it)?|nur einmal|nicht jeden tag");
  if (hit && items.length === 1 && items[0].recurrence) {
    const { recurrence: _old, ...rest } = items[0];
    return changeOf([rest as Item], `${quoted(items[0])} no longer repeats.`, [items[0]]);
  }
  if (talk.fresh && items.length) {
    const when = onlyWhen(other, now, zone);
    if (when && (!asking || next)) {
      if (items.length === 1) return change({ items }, (item) => atNewTime(item, when, now, zone));
      return "say" in unclear() ? (unclear() as { say: FollowUp }).say : null;
    }
  }
  if (new RegExp(`^${ORDINAL}$`, "i").test(text) && items.length) return tell(meant(text));

  // "and on Saturday?" with nothing before it is still a question about that day.
  if (pointsOn && (asking || next) && onlyWhen(other, now, zone)?.date) {
    const action = parseChatAction(`what do I have ${other}?`, now, [], tasks, zone, events);
    if (action.type === "query-day") return { type: "act", action };
  }
  return null;
}

const parsesTime = (text: string, now: Date, zone: string) => {
  const when = parseNaturalDateTime(text, now, zone);
  return Boolean(when.date || when.time || when.recurrence);
};

/** "Buy milk" and "eggs" become one errand, in English and in German. */
function joinItems(title: string, more: string): string | null {
  const german = /^(.+?) (kaufen|besorgen|holen|mitnehmen|einpacken)$/i.exec(title);
  const parts = german ?? /^((?:buy|get|pack|bring|order|pick up|call|text|email|invite|kaufe?|besorge?|hole?) .+)$/i.exec(title);
  if (!parts) return null;
  const word = german || /^(?:kauf|besorg|hol)/i.test(title) ? "und" : "and";
  const list = parts[1].replace(new RegExp(` ${word} `, "i"), ", ");
  return `${list} ${word} ${more}${german ? ` ${german[2]}` : ""}`;
}

/** Puts an answer and the sentence it belongs to together. */
function answerTo(asked: { said: string; question: string }, text: string, now: Date, zone: string): string | null {
  const { said, question } = asked;
  if (new RegExp(`^${ORDINAL}$`, "i").test(text)) {
    const whole = said.replace(/\b(?:it|that|this|es|das|ihn)\b/i, text);
    return whole === said ? null : whole;
  }
  if (/^What should I remind you/i.test(question)) {
    const task = text.replace(/^(?:remind me )?(?:to |of |about |that )/i, "");
    if (task.split(" ").length > 12 || onlyWhen(text, now, zone) || !/^remind/i.test(said)) return null;
    return said.replace(/^remind me(?: to\b)?/i, `remind me to ${task}`);
  }
  if (ASKS_PLACE.test(question)) {
    if (onlyWhen(text, now, zone) || text.split(" ").length > 12 || TASK_VERB.test(text)) return null;
    const place = text.replace(/^(?:(?:it|that|es)(?:['’]s| is| ist)?\s+)?(?:in|at|im|bei|the address is)\s+/i, "");
    return `it is at ${place}`;
  }
  const when = onlyWhen(text, now, zone);
  if (!when || !/\bwhen\b|\bwhat time\b|\bwhich day\b|\bwhich days\b|\bpast\b|\bpassed\b/i.test(question)) return null;
  const answer = plainWhen(text);
  // "make it 11" was meant as a time.
  const first = parseNaturalDateTime(said.replace(/^((?:make|move|change|set)\b.*?)(?: to)? (\d{1,2})$/i, "$1 at $2"), now, zone);
  const rest = first.rest.trim() || "make it";
  const clock = first.time ? ` at ${pad(resolveDaytimeHour(first.time.hour, first.time.explicitMeridiem))}:${pad(first.time.minute)}` : "";
  const day = first.dateIso ? ` on ${first.dateIso}` : "";
  return `${rest} ${answer}${when.time || when.window ? "" : clock}${when.date || when.recurrence ? "" : day}`.trim();
}

/** "no, it was 14", "yesterday" and "at Aldi" for an expense that is still open. */
function readExpenseChange(text: string, now: Date, zone: string): FollowUp | null {
  const said = text.replace(/^(?:(?:it|that|es|das)(?:['’]s| was| is| war| ist| waren| cost| hat)|make it|change it to|nur|only|mach)\s+/i, "").replace(/ (?:gekostet|draus)$/i, "");
  const amount = /^(?:€|₹|rs\.?|\$|£)?\s*(\d+(?:[.,]\d{1,2})?)\s*(?:€|eur|euros?|rupees?|rs|inr|bucks)?(?:[,]? not .+)?$/i.exec(said);
  if (amount) return { type: "expense", amount: amount[1] };
  const today = getLocalDateParts(now, zone);
  const back = /^(?:on )?(?:yesterday|gestern)$/i.test(said) ? 1 : /^(?:the day before yesterday|vorgestern)$/i.test(said) ? 2 : /^(?:today|heute)$/i.test(said) ? 0 : undefined;
  if (back !== undefined) return { type: "expense", date: formatIsoDateParts(addLocalDays(today, -back)) };
  const ago = new RegExp(`^(?:vor )?${AMOUNT}(?: ago)?$`, "i").exec(said);
  if (ago && /ago$|^vor /i.test(said) && minutesOf(ago[1], ago[2]) % 1440 === 0) return { type: "expense", date: formatIsoDateParts(addLocalDays(today, -minutesOf(ago[1], ago[2]) / 1440)) };
  const when = onlyWhen(said.replace(/^(?:on )?(?:last|letzten?)\s+/i, "on "), now, zone);
  if (when?.date && !when.time) {
    // Money was spent in the past: "on Monday" is the last one.
    let date = when.date;
    if (when.dateKind === "weekday") {
      date = today;
      for (let days = 1; days <= 7; days += 1) if (localWeekday(addLocalDays(today, -days)) === localWeekday(when.date)) { date = addLocalDays(today, -days); break; }
    } else if (formatIsoDateParts(date) > formatIsoDateParts(today)) date = { ...date, year: date.year - 1 };
    return { type: "expense", date: formatIsoDateParts(date) };
  }
  const shop = /^(?:at|from|bei|in)\s+(.{2,60})$/i.exec(said);
  return shop ? { type: "expense", shop: shop[1] } : null;
}
