import type { WatchMetric } from "./watch.js";

/** What the phone's own step counter says. Null steps means nothing yet, not zero. */
export type PhoneSteps = {
  state: "unavailable" | "off" | "on";
  steps: number | null;
  readAt: number;
  /** When counting was switched on. */
  since: number;
  /** Minutes today with real walking in them, and how far. Left out when the phone cannot tell. */
  walkMinutes?: number;
  meters?: number;
  /** Steps of the last seven days, today included. */
  days?: { date: string; steps: number }[];
};
export type StepsToday = { value: number; from: "watch" | "phone"; readAt: number; since?: number };

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** Today's steps only. Two counters see the same walk, so the bigger number counts, never the sum. */
export function stepsToday(watch: WatchMetric<number> | undefined, phone: PhoneSteps | null, nowMs: number): StepsToday | null {
  const read = Date.parse(watch?.recordedAt ?? "");
  const worn = watch?.value != null && sameDay(read, nowMs) ? { value: watch.value, from: "watch" as const, readAt: read } : null;
  const carried =
    phone?.state === "on" && phone.steps !== null && sameDay(phone.readAt, nowMs)
      ? { value: phone.steps, from: "phone" as const, readAt: phone.readAt, ...(sameDay(phone.since, nowMs) ? { since: phone.since } : {}) }
      : null;
  if (!worn || !carried) return worn ?? carried;
  return carried.value > worn.value ? carried : worn;
}

const clock = (at: number, zone: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone });

export function stepsText(steps: StepsToday | null, zone: string): string {
  if (!steps) return "none for today yet";
  const count = `${Math.round(steps.value)} steps today`;
  return steps.from === "watch"
    ? `${count}, from Health Connect at ${clock(steps.readAt, zone)}`
    : `${count}, counted by this phone${steps.since ? ` since ${clock(steps.since, zone)}` : ""}`;
}

/** "How many steps today?" The app answers this itself: health never goes to the AI. */
export const asksSteps = (text: string) =>
  /^(?!.*\b(?:add|remind|yesterday|week|month|gestern|woche|next|recipe)\b)(?=.*\b(?:how many|how much|show|what|count|my|wie viele|meine)\b).*(?<!\p{L})(?:steps|schritte)(?!\p{L})[^.]*$/iu.test(text.trim()) &&
  !/\bsteps? (?:to|for|in|of)\b/i.test(text);
