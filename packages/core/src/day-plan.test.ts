import { describe, expect, it } from "vitest";
import { dayPlanText, planDay, stepTime, type DayLife } from "./day-plan.js";
import type { Event, Job, Task } from "./types.js";

const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 11, 23, hour - 1, minute));
const task = (id: string, title: string, more: Partial<Task> = {}): Task => ({ id, kind: "task", title, minutes: 30, priority: 2, dependsOn: [], done: false, createdAt: "", ...more });
const event = (title: string, from: Date, to: Date, more: Partial<Event> = {}): Event => ({ id: title, kind: "event", title, createdAt: "", start: from.toISOString(), end: to.toISOString(), ...more });
const job: Job = { id: "j", kind: "career", company: "Beispiel AG", role: "Planner", stage: "ready", deadline: "2026-12-30", history: [] };
const leave = task("l", "Leave for Teststadt", { fixedStart: at(16).toISOString(), locked: true });
const life: DayLife = {
  now: at(11, 42), zone: "Europe/Berlin", tasks: [leave, task("w", "Wash car")], jobs: [job], learn: "SQL",
  events: [event("Language practice", at(19), at(19, 15)), event("Birthday", at(0), at(24), { allDay: true })],
  planned: { scheduled: [{ task: leave, slot: { start: at(16), end: at(16, 30), reason: "" } }], unscheduled: [] },
};

describe("the day in order", () => {
  it("fills free time, packs before leaving, and gives no homework on the road", () => {
    expect(planDay(life).map((step) => `${stepTime(step, life.now, life.zone)} ${step.title}`)).toEqual([
      "11:45–13:15 Apply: Planner at Beispiel AG, closes 30 Dec", "13:45–15:15 Learn: SQL", "15:15–16:00 Pack for Teststadt", "16:00 Leave for Teststadt", "19:00 Language practice",
    ]);
    expect(dayPlanText(life)).toContain("All day: Birthday");
  });
  it("starts at the usual hour when asked at night, and shows what is running", () => {
    expect(stepTime(planDay({ ...life, now: at(2) })[0], at(2), life.zone)).toBe("08:00–09:30");
    const running = planDay({ ...life, now: at(19, 5) })[0];
    expect(stepTime(running, at(19, 5), life.zone)).toBe("now–19:15");
  });
  const lines = (more: Partial<DayLife>) => planDay({ now: at(9), zone: life.zone, tasks: [], events: [], jobs: [job, { ...job, id: "k", company: "Mira", deadline: undefined }], ...more }).map((step) => step.title);
  it("gives no homework after leaving, and none on the days away", () => {
    const later = (days: number, hour = 9) => new Date(at(hour).getTime() + days * 86_400_000);
    for (const now of [at(17), later(1), later(2, 14)]) expect(lines({ now, tasks: [leave], learn: "SQL" })).toEqual([]);
    expect(lines({ now: later(6), tasks: [leave] })[0]).toContain("Apply");
    const back = task("b", "Train to Hamburg", { fixedStart: later(2, 10).toISOString() });
    expect(lines({ now: later(3), tasks: [leave, back] })[0]).toContain("Apply");
    expect(lines({ events: [event("In Teststadt with Anna", at(0), at(24), { allDay: true })] })).toEqual([]);
  });
  it("splits an empty day into ideas of 90 minutes with breaks", () => {
    const steps = planDay({ now: at(9), zone: life.zone, tasks: [], events: [], jobs: [job, { ...job, id: "k", company: "Mira" }], learn: "SQL" });
    expect(steps.map((step) => stepTime(step, at(8), life.zone))).toEqual(["09:00–10:30", "11:00–12:30", "13:30–15:00"]);
  });
  it("packs only for another town, and prepares an interview first", () => {
    expect(lines({ events: [event("Go to the dentist", at(11, 30), at(12))] })).not.toContain("Pack for the dentist");
    expect(lines({ events: [event("Zug nach Teststadt", at(16, 12), at(18, 10))], learn: "SQL" }).slice(-2)).toEqual(["Pack for Teststadt", "Zug nach Teststadt"]);
    expect(lines({ now: at(19), jobs: [{ ...job, stage: "interview", interviewAt: new Date(at(9).getTime() + 86_400_000).toISOString() }] })).toEqual(["Prepare your interview at Beispiel AG"]);
  });
  it("says when two things clash", () => {
    expect(dayPlanText({ now: at(9), zone: life.zone, tasks: [], events: [event("Dentist", at(10), at(11)), event("Interview", at(10, 30), at(11, 30))] })).toContain("“Dentist” and “Interview” overlap at 10:30");
  });
  it("keeps only what is fixed on a bad day", () => {
    const wash = { task: life.tasks[1], slot: { start: at(12), end: at(12, 30), reason: "" } };
    const text = dayPlanText({ ...life, planned: { scheduled: [wash, ...life.planned!.scheduled], unscheduled: [] } }, true);
    expect(text).toContain("16:00  Leave for Teststadt");
    expect(text).not.toContain("Wash car");
    expect(text).not.toContain("Apply");
    expect(dayPlanText({ now: at(22), zone: life.zone, tasks: [], events: [] })).toContain("Nothing more is planned");
  });
});
