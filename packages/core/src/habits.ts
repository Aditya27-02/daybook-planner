import { addLocalDays, formatIsoDateParts, getLocalDateParts, localWeekday } from "./natural-time.js";
import type { Completion, Habit, Task } from "./types.js";

const DAY = 86_400_000;
export type RepeatIdea = { title: string; everyDays: number; nextDate: string; times: number };

/** Things you keep doing at a steady pace but have not planned again yet. */
export function repeatIdeas(tasks: Task[], now: Date, dismissed: string[] = []): RepeatIdea[] {
  const key = (title: string) => title.trim().toLowerCase().replace(/\s+/g, " ");
  const open = new Set(tasks.filter((task) => !task.done || task.recurrence).map((task) => key(task.title)));
  const groups = new Map<string, { title: string; days: Set<number> }>();
  const dayNumber = (value: string) => {
    const date = new Date(value);
    return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY);
  };
  for (const task of tasks) {
    const name = key(task.title);
    if (!task.done || task.recurrence || open.has(name) || dismissed.includes(name) || /^leave\b/.test(name)) continue;
    for (const entry of task.history ?? []) {
      if (entry.outcome !== "complete" || !Number.isFinite(Date.parse(entry.at))) continue;
      const group = groups.get(name) ?? { title: task.title.trim(), days: new Set<number>() };
      group.days.add(dayNumber(entry.at));
      groups.set(name, group);
    }
  }
  const today = dayNumber(now.toISOString());
  return [...groups.values()]
    .flatMap(({ title, days }) => {
      const sorted = [...days].sort((a, b) => a - b);
      if (sorted.length < 3) return [];
      const gaps = sorted.slice(1).map((day, index) => day - sorted[index]);
      const everyDays = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
      const slack = Math.max(1, everyDays * 0.3);
      if (everyDays > 60 || gaps.some((gap) => Math.abs(gap - everyDays) > slack)) return [];
      const last = sorted[sorted.length - 1];
      // Long overdue means the habit ended, not that it is due.
      if (today - last > everyDays * 2 + 1) return [];
      const next = new Date(Math.max(today, last + everyDays) * DAY);
      return [{ title, everyDays, nextDate: next.toISOString().slice(0, 10), times: sorted.length }];
    })
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate))
    .slice(0, 3);
}

export type Night = { bed: string; wake: string };

/** Your real sleeping hours, once enough nights clearly differ from the setting. */
export function usualNight(
  nights: Night[],
  current: { usualBed: string; usualWake: string },
): { usualBed: string; usualWake: string; nights: number } | null {
  if (nights.length < 5) return null;
  // Counted from noon, so 23:30 and 00:30 are one hour apart.
  const fromNoon = (minutes: number) => (minutes + 720) % 1440;
  const ofDate = (iso: string) => {
    const date = new Date(iso);
    return fromNoon(date.getHours() * 60 + date.getMinutes());
  };
  const ofClock = (clock: string) => {
    const [h, m] = clock.split(":").map(Number);
    return fromNoon(h * 60 + m);
  };
  const middle = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return Math.round(sorted[Math.floor(sorted.length / 2)] / 15) * 15;
  };
  const bed = middle(nights.map((night) => ofDate(night.bed)));
  const wake = middle(nights.map((night) => ofDate(night.wake)));
  if (Math.abs(bed - ofClock(current.usualBed)) < 45 && Math.abs(wake - ofClock(current.usualWake)) < 45) return null;
  const text = (value: number) => {
    const minutes = (value + 720) % 1440;
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  };
  return { usualBed: text(bed), usualWake: text(wake), nights: nights.length };
}

export type HabitProgress = {
  done: boolean;
  skipped: boolean;
  /** How much of the target is there; the whole target once it is done. */
  amount: number;
  /** 0 to 1. */
  part: number;
  /** Days, weeks or months in a row, as the habit repeats. Left-out times neither count nor break it. */
  streak: number;
  every: "day" | "week" | "month";
  /** This week, Monday first. */
  week: { date: string; weekday: number; done: boolean; skipped: boolean; today: boolean; future: boolean }[];
};

/** Where a habit stands: today for a daily one, this week or month for the others. */
export function habitProgress(habit: Habit, now: Date, zone: string): HabitProgress {
  const every = /FREQ=MONTHLY/.test(habit.recurrence) ? "month" : /FREQ=WEEKLY/.test(habit.recurrence) ? "week" : "day";
  const today = getLocalDateParts(now, zone);
  type Day = typeof today;
  const iso = formatIsoDateParts;
  const monday = (day: Day) => addLocalDays(day, -((localWeekday(day) + 6) % 7));
  const spanOf = (day: Day) => (every === "day" ? iso(day) : every === "week" ? iso(monday(day)) : iso(day).slice(0, 7));
  const before = (day: Day): Day => (every === "day" ? addLocalDays(day, -1) : every === "week" ? addLocalDays(monday(day), -7) : addLocalDays({ ...day, day: 1 }, -1));

  const spans = new Map<string, Completion[]>();
  const days = new Map<string, Completion[]>();
  for (const entry of habit.history) {
    const at = new Date(entry.at);
    if (Number.isNaN(at.getTime())) continue;
    const day = getLocalDateParts(at, zone);
    for (const [map, key] of [[spans, spanOf(day)], [days, iso(day)]] as const) map.set(key, [...(map.get(key) ?? []), entry]);
  }
  const isDone = (entries?: Completion[]) => Boolean(entries?.some((entry) => entry.outcome === "complete"));
  const isSkipped = (entries?: Completion[]) => !isDone(entries) && Boolean(entries?.some((entry) => entry.outcome === "skip"));

  const current = spans.get(spanOf(today));
  const done = isDone(current);
  const target = habit.target ?? 1;
  const added = (current ?? []).reduce((sum, entry) => sum + (entry.amount ?? 0), 0);
  const amount = done ? Math.max(target, added) : habit.target ? added : 0;

  let streak = done ? 1 : 0;
  for (let day = before(today), turn = 0; turn < 5000; day = before(day), turn += 1) {
    const entries = spans.get(spanOf(day));
    if (isDone(entries)) streak += 1;
    else if (!isSkipped(entries)) break;
  }

  const first = monday(today);
  const todayIso = iso(today);
  return {
    done,
    skipped: isSkipped(current),
    amount: Math.round(amount * 100) / 100,
    part: done ? 1 : Math.min(1, amount / target),
    streak,
    every,
    week: Array.from({ length: 7 }, (_, index) => {
      const day = addLocalDays(first, index);
      const date = iso(day);
      return { date, weekday: localWeekday(day), done: isDone(days.get(date)), skipped: isSkipped(days.get(date)), today: date === todayIso, future: date > todayIso };
    }),
  };
}

/** Two handy amounts to add, for example +5 and +10 for 20 reps, or +0.5 and +1 for 2 km. */
export function habitSteps(target: number): [number, number] {
  if (target <= 3) return [0.5, 1];
  if (target <= 12) return [1, 2];
  if (target <= 40) return [5, 10];
  if (target <= 120) return [10, 25];
  const round = (value: number) => {
    const size = 10 ** Math.floor(Math.log10(value));
    return Math.max(1, Math.round(value / size)) * size;
  };
  return [round(target / 10), round(target / 4)];
}

/** Adds an amount. The habit counts as done once the target is reached. */
export function addToHabit(habit: Habit, amount: number, now: Date, zone: string): Habit {
  const { amount: before, done } = habitProgress(habit, now, zone);
  const reached = !done && before + amount >= (habit.target ?? 1);
  return { ...habit, history: [...habit.history, { at: now.toISOString(), outcome: reached ? "complete" : "edit", amount }] };
}

/** Everything to tick off today, and how much of it is done: tasks for today and daily habits. */
export function dayProgress(tasks: Task[], openToday: string[], habits: Habit[], now: Date, zone: string): { done: number; total: number } {
  const day = formatIsoDateParts(getLocalDateParts(now, zone));
  const doneToday = (history?: Completion[]) =>
    Boolean(history?.some((entry) => entry.outcome === "complete" && !Number.isNaN(Date.parse(entry.at)) && formatIsoDateParts(getLocalDateParts(new Date(entry.at), zone)) === day));
  const finished = tasks.filter((task) => doneToday(task.history) && (task.done || task.recurrence)).map((task) => task.id);
  let done = finished.length;
  let total = new Set([...finished, ...openToday]).size;
  for (const habit of habits) {
    const state = habitProgress(habit, now, zone);
    if (state.every === "day" ? state.skipped : !doneToday(habit.history)) continue;
    total += 1;
    if (state.done) done += 1;
  }
  return { done, total };
}
