import { describe, expect, it } from "vitest";
import { addToHabit, dayProgress, habitProgress, habitSteps, makeTask, type Habit } from "./index.js";

const zone = "Europe/Berlin";
const now = new Date("2026-12-24T18:00:00+01:00"); // a Thursday
const at = (day: string, outcome: "complete" | "skip" = "complete") => ({ at: `${day}T10:00:00+01:00`, outcome });
const habit = (extra: Partial<Habit> = {}): Habit => ({ id: "h", kind: "habit", title: "Push-ups", createdAt: "2026-12-01T09:00:00Z", recurrence: "FREQ=DAILY", history: [], ...extra });

describe("habit progress", () => {
  it("counts days in a row, up to yesterday while today is still open", () => {
    const history = [at("2026-12-20"), at("2026-12-21"), at("2026-12-22"), at("2026-12-23")];
    expect(habitProgress(habit({ history }), now, zone)).toMatchObject({ streak: 4, done: false, every: "day" });
    expect(habitProgress(habit({ history: [...history, at("2026-12-24")] }), now, zone)).toMatchObject({ streak: 5, done: true, part: 1 });
  });
  it("a missed day ends the row, a day left out on purpose does not", () => {
    expect(habitProgress(habit({ history: [at("2026-12-20"), at("2026-12-22"), at("2026-12-23")] }), now, zone).streak).toBe(2);
    expect(habitProgress(habit({ history: [at("2026-12-21"), at("2026-12-22", "skip"), at("2026-12-23")] }), now, zone).streak).toBe(2);
  });
  it("counts weeks for a weekly habit and months for a monthly one", () => {
    expect(habitProgress(habit({ recurrence: "FREQ=WEEKLY", history: [at("2026-12-09"), at("2026-12-15"), at("2026-12-21")] }), now, zone)).toMatchObject({ streak: 3, done: true, every: "week" });
    expect(habitProgress(habit({ recurrence: "FREQ=MONTHLY", history: [at("2026-10-30"), at("2026-11-02")] }), now, zone)).toMatchObject({ streak: 2, done: false, every: "month" });
  });
  it("shows this week from Monday", () => {
    const { week } = habitProgress(habit({ history: [at("2026-12-21"), at("2026-12-22", "skip")] }), now, zone);
    expect(week.map((day) => (day.done ? "x" : day.skipped ? "-" : day.today ? "t" : day.future ? "." : " ")).join("")).toBe("x- t...");
  });
  it("uses the phone's day, also just after midnight and when the clocks change", () => {
    const late = habit({ history: [{ at: "2026-12-23T23:30:00Z", outcome: "complete" }] });
    expect(habitProgress(late, now, zone).done).toBe(true);
    const spring = habit({ history: [at("2027-03-27"), { at: "2027-03-28T10:00:00+02:00", outcome: "complete" }] });
    expect(habitProgress(spring, new Date("2027-03-29T09:00:00+02:00"), zone).streak).toBe(2);
  });
  it("adds amounts until the target is there", () => {
    let one = habit({ target: 20, unit: "reps" });
    one = addToHabit(one, 10, now, zone);
    expect(habitProgress(one, now, zone)).toMatchObject({ amount: 10, part: 0.5, done: false, streak: 0 });
    one = addToHabit(one, 5, now, zone);
    one = addToHabit(one, 5, now, zone);
    expect(habitProgress(one, now, zone)).toMatchObject({ amount: 20, part: 1, done: true, streak: 1 });
    one = addToHabit(one, 5, now, zone);
    expect(habitProgress(one, now, zone)).toMatchObject({ amount: 25, part: 1 });
    expect(one.history.filter((entry) => entry.outcome === "complete")).toHaveLength(1);
    expect(habitProgress(habit({ target: 20, history: [at("2026-12-24")] }), now, zone).amount).toBe(20);
  });
  it.each([[2, [0.5, 1]], [8, [1, 2]], [20, [5, 10]], [100, [10, 25]], [10000, [1000, 3000]]])("offers handy steps for %d", (target, steps) => expect(habitSteps(target)).toEqual(steps));
});

describe("the day so far", () => {
  const task = (id: string, extra: object = {}) => ({ ...makeTask(id, 30), id, ...extra });
  it("counts tasks for today and daily habits", () => {
    const tasks = [task("open"), task("later"), task("done", { done: true, history: [at("2026-12-24")] }), task("old", { done: true, history: [at("2026-12-20")] })];
    const habits = [habit({ history: [at("2026-12-24")] }), habit({ id: "2" }), habit({ id: "3", history: [at("2026-12-24", "skip")] }), habit({ id: "4", recurrence: "FREQ=WEEKLY" })];
    expect(dayProgress(tasks, ["open"], habits, now, zone)).toEqual({ done: 2, total: 4 });
    expect(dayProgress([], [], [], now, zone)).toEqual({ done: 0, total: 0 });
  });
  it("counts a repeating task once when today's time is done", () =>
    expect(dayProgress([task("r", { recurrence: "FREQ=DAILY", history: [at("2026-12-24")] })], [], [], now, zone)).toEqual({ done: 1, total: 1 }));
});
