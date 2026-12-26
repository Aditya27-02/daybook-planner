import { nextApplications, type LifeFacts } from "./assistant.js";

/** One line of the day. The order is worked out here, never by an AI. */
export type DayStep = { at: number; end: number; title: string; kind: "event" | "task" | "reminder" | "free"; taskId?: string };
export type DayLife = LifeFacts & { weather?: string; learn?: string; dayStart?: number; dayEnd?: number };

const MIN = 60_000;
const HALF_HOUR = 30 * MIN;
const TRAVEL = /^(?:leave (?:for|to)|go to|drive to|travel to|fly to|(?:train|bus|flight|ice) to|(?:zug|bus|flug|abfahrt|reise|fahrt|ice) nach|go|drive|travel)\s+(.+)$/i;
/** Places in the same town need no suitcase. */
const NEARBY = /\b(?:dentist|doctor|dr|arzt|zahnarzt|gym|work|office|school|uni\w*|church|bank|shop\w*|store|supermarket|market|aldi|rewe|lidl|edeka|dm|rossmann|penny|apotheke|pharmacy|airport|station|bahnhof|flughafen|party|cinema|kino|dinner|lunch|breakfast|meeting|interview|haircut|friseur|bed|sleep|class|course|library|post|dhl|appointment|termin|walk|run|out|café|cafe|restaurant|bar|park|barber|hospital|bürgeramt|amt)\b/i;
const HOME = /^(?:back|home|nach hause|zurück|heim)\b|\bback home\b/i;
const tripTo = (title: string) => {
  const place = TRAVEL.exec(title)?.[1];
  return place && !NEARBY.test(place) && (/^(?:go|drive|travel)\s+(?!to\s)/i.test(title) ? HOME.test(place) : true) ? place : undefined;
};
const AWAY_DAYS = 5;

/** Away from the moment of leaving until a trip back, or for a few days. */
function awaySince(life: DayLife): boolean {
  const nowMs = life.now.getTime();
  const trips = [
    ...life.tasks.filter((task) => task.fixedStart).map((task) => ({ at: Date.parse(task.fixedStart!), title: task.title })),
    ...life.events.filter((event) => !event.allDay).map((event) => ({ at: Date.parse(event.start), title: event.title })),
  ].filter((one) => one.at <= nowMs && nowMs - one.at < AWAY_DAYS * 24 * 60 * MIN && tripTo(one.title)).sort((a, b) => a.at - b.at);
  let left: number | undefined;
  for (const trip of trips) {
    if (HOME.test(tripTo(trip.title)!)) left = undefined;
    // A second leg on the same day is still the way there; a later trip is the way back.
    else left = left !== undefined && trip.at - left > 12 * 60 * MIN ? undefined : (left ?? trip.at);
  }
  const visit = life.events.some((event) => event.allDay && Date.parse(event.start) <= nowMs && Date.parse(event.end) > nowMs && /^(?:in|visit\w*|holidays?|vacation|urlaub|trip|away|reise)\s/i.test(`${event.title} `));
  return left !== undefined || visit;
}

/** Moments of the clock in the user's own time zone, for today. */
function todayAt(now: Date, zone: string, hour: number): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return Math.floor(now.getTime() / MIN) * MIN + (hour * 60 - get("hour") * 60 - get("minute")) * MIN;
}

export function planDay(life: DayLife, easy = false): DayStep[] {
  const { now, zone, events, planned, reminders = [], tasks, jobs = [] } = life;
  const nowMs = now.getTime();
  const key = (at: number) => new Date(at).toLocaleDateString("en-CA", { timeZone: zone });
  const today = key(nowMs);
  const fixed: DayStep[] = [
    ...events.filter((e) => !e.allDay && Date.parse(e.end) > nowMs && (key(Date.parse(e.start)) === today || Date.parse(e.start) < nowMs))
      .map((e) => ({ at: Date.parse(e.start), end: Date.parse(e.end), title: e.title, kind: "event" as const })),
    ...(planned?.scheduled ?? []).filter((item) => key(item.slot.start.getTime()) === today && item.slot.end > now)
      .map((item) => ({ at: item.slot.start.getTime(), end: item.slot.end.getTime(), title: item.task.title, kind: "task" as const, taskId: item.task.id })),
  ];
  const known = new Set(fixed.map((step) => step.title.toLowerCase()));
  for (const reminder of reminders) {
    const at = Date.parse(reminder.snoozedUntil ?? reminder.at);
    if (at > nowMs && key(at) === today && !reminder.taskId && !known.has(reminder.title.toLowerCase())) fixed.push({ at, end: at, title: reminder.title, kind: "reminder" });
  }
  const urgent = new Set(tasks.filter((task) => task.fixedStart || task.locked || (task.deadline && key(Date.parse(task.deadline)) <= today)).map((task) => task.id));
  const steps = fixed.filter((step) => !easy || step.kind !== "task" || urgent.has(step.taskId!)).sort((a, b) => a.at - b.at || a.end - b.end);
  if (easy) return steps;

  // Free time gets one good idea each, and packing comes last before a trip.
  const isAway = awaySince(life);
  const soonTalk = jobs.filter((job) => job.stage === "interview" && job.interviewAt && Date.parse(job.interviewAt) > nowMs && Date.parse(job.interviewAt) - nowMs < 48 * 60 * MIN)
    .sort((a, b) => a.interviewAt!.localeCompare(b.interviewAt!))[0];
  const prepared = steps.some((step) => /^prepare\b.*\binterview/i.test(step.title));
  const best = nextApplications(jobs, nowMs, 3)
    // Away from home only what closes at once is worth an hour.
    .filter((job) => !isAway || (job.deadline && Date.parse(`${job.deadline.slice(0, 10)}T23:59:00Z`) - nowMs < 48 * 60 * MIN))
    .map((job) => `Apply: ${job.role} at ${job.company}${job.deadline ? `, closes ${new Date(`${job.deadline.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}`);
  if (soonTalk && !prepared) best.unshift(`Prepare your interview at ${soonTalk.company}`);
  const learn = life.learn && !isAway ? [`Learn: ${life.learn}`] : [];
  const rest = isAway ? [] : ["Time for yourself"];
  const evening = todayAt(now, zone, 18);
  const noon = todayAt(now, zone, 12.5);
  const last = todayAt(now, zone, life.dayEnd ?? 21);
  const out: DayStep[] = [];
  let cursor = Math.max(Math.ceil(nowMs / (5 * MIN)) * 5 * MIN, todayAt(now, zone, life.dayStart ?? 8));
  let ideas = 0;
  let away = false;
  const fill = (until: number, before?: DayStep) => {
    const place = before && tripTo(before.title);
    const trip = place && !HOME.test(place) ? place : undefined;
    const packing = trip ? Math.max(cursor, until - 45 * MIN) : until;
    // One idea fills an hour and a half at most; the time in between stays free.
    while (packing - cursor >= 45 * MIN && ideas < 3 && !away) {
      if (cursor >= noon && cursor < noon + 45 * MIN) cursor = noon + 60 * MIN;
      if (packing - cursor < 45 * MIN) break;
      const preparing = best[0]?.startsWith("Prepare ");
      const evenings = cursor >= evening;
      const idea = (!evenings || preparing ? best.shift() : undefined) ?? learn.shift() ?? (evenings ? rest.shift() : undefined);
      if (!idea) break;
      const end = Math.min(packing, cursor + 90 * MIN);
      out.push({ at: cursor, end, title: idea, kind: "free" });
      ideas += 1;
      cursor = end + HALF_HOUR;
    }
    if (trip && until - packing >= 20 * MIN) out.push({ at: packing, end: until, title: `Pack for ${trip}`, kind: "free" });
  };
  for (const step of steps) {
    fill(step.at, step);
    out.push(step);
    cursor = Math.max(cursor, step.end);
    // On the road and with others, nobody wants homework.
    if (tripTo(step.title)) away = true;
  }
  fill(last);
  return out;
}

export function dayNotes(life: DayLife): string[] {
  const { now, zone, events, jobs = [] } = life;
  const key = (at: string | number | Date) => new Date(at).toLocaleDateString("en-CA", { timeZone: zone });
  const whole = events.filter((e) => e.allDay && Date.parse(e.start) <= now.getTime() && Date.parse(e.end) > now.getTime()).map((e) => e.title);
  const talk = jobs.filter((job) => job.stage === "interview" && job.interviewAt && Date.parse(job.interviewAt) > now.getTime() && key(job.interviewAt) !== key(now))
    .sort((a, b) => a.interviewAt!.localeCompare(b.interviewAt!))[0];
  const today = planDay(life, true).filter((step) => step.kind !== "free" && step.end > step.at && step.end > now.getTime());
  const clash = today.flatMap((a, i) => today.slice(i + 1).filter((b) => b.at < a.end && b.at >= a.at).map((b) => `“${a.title}” and “${b.title}” overlap at ${clock(b.at, zone)}`))[0];
  return [
    ...(clash ? [`Clash: ${clash}`] : []),
    ...(whole.length ? [`All day: ${[...new Set(whole)].slice(0, 3).join(", ")}`] : []),
    ...(life.weather ? [life.weather] : []),
    ...(talk ? [`Interview: ${talk.company}, ${new Date(talk.interviewAt!).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zone })}`] : []),
  ];
}

const clock = (at: number, zone: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone });
export const stepTime = (step: DayStep, now: Date, zone: string) =>
  step.at <= now.getTime() ? `now–${clock(step.end, zone)}` : step.kind === "free" ? `${clock(step.at, zone)}–${clock(step.end, zone)}` : clock(step.at, zone);

/** The answer to "what should I do today?": instant, and in the right order. */
export function dayPlanText(life: DayLife, easy = false): string {
  const steps = planDay(life, easy);
  const line = (step: DayStep) => `${stepTime(step, life.now, life.zone)}  ${step.title}`;
  const notes = dayNotes(life);
  if (easy) {
    return steps.length
      ? `Take it easy. Only this cannot wait today:\n${steps.map(line).join("\n")}\nEverything else can move.`
      : "Take it easy. Nothing today is fixed, so everything can wait.";
  }
  if (steps.length === 0) return [todayAt(life.now, life.zone, 17) > life.now.getTime() ? "Nothing is planned today. Enjoy the free day." : "Nothing more is planned today. Enjoy the evening.", ...notes].join("\n");
  return ["Your day, in order:", ...steps.map(line), ...(notes.length ? ["", ...notes] : [])].join("\n");
}
