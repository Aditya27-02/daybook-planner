import { describe, expect, it } from "vitest";
import {
  alarmsForPhone,
  currentOccurrence,
  expandTaskOccurrences,
  finishTask,
  nextBedtimes,
  showCurrentOccurrence,
  followTasks,
  makeTask,
  parseChatAction,
  recurrenceLabel,
  type Event,
  type Reminder,
  type Task,
} from "./index.js";

const now = new Date("2026-12-22T10:55:00Z"); // Tuesday 11:55 in Berlin
const zone = "Europe/Berlin";
const ask = (text: string, tasks: Task[] = []) =>
  parseChatAction(text, now, [], tasks, zone);
const timed = (over: Partial<Task> = {}): Task => ({
  ...makeTask("Call mum", 30),
  fixedStart: "2026-12-23T08:00:00.000Z",
  fixedEnd: "2026-12-23T08:30:00.000Z",
  locked: true,
  ...over,
});
const linked = (task: Task, over: Partial<Reminder> = {}): Reminder => ({
  id: "r1",
  kind: "reminder",
  title: task.title,
  taskId: task.id,
  at: "2026-12-23T08:00:00.000Z",
  createdAt: now.toISOString(),
  ...over,
});

describe("everyday sentences", () => {
  it.each([
    ["remind me in 2 hours to stretch", "stretch", "2026-12-22T12:55:00.000Z"],
    ["remind me to stretch in half an hour", "stretch", "2026-12-22T11:25:00.000Z"],
    ["remind me in 20 minutes to check the oven", "check the oven", "2026-12-22T11:15:00.000Z"],
    ["remind me on the 1st at 9 to pay rent", "pay rent", "2027-01-01T08:00:00.000Z"],
    ["remind me in 3 days at 9 to call Tom", "call Tom", "2026-12-25T08:00:00.000Z"],
  ])("%s", (text, title, start) => {
    expect(ask(text)).toMatchObject({
      type: "create-task",
      title,
      fixedStart: start,
      createReminder: true,
    });
  });

  it("puts a day of the month on the right date", () => {
    expect(ask("remind me to pay rent on the 1st")).toMatchObject({
      title: "pay rent",
      scheduledDate: "2027-01-01",
    });
    expect(ask("remind me to pay rent by the 31st")).toMatchObject({
      deadline: "2026-12-31T22:59:00.000Z",
    });
  });

  it.each([
    ["applied for a junior data analyst job at Bosch", "Bosch", "junior data analyst"],
    ["I've applied to Siemens for data engineer today", "Siemens", "data engineer"],
    ["I applied to Acme as an analyst", "Acme", "analyst"],
  ])("records: %s", (text, company, role) => {
    expect(ask(text)).toEqual({ type: "create-job", company, role });
  });

  it("keeps the exact time when only the day changes", () => {
    const task = timed();
    expect(ask("move call mum to Friday", [task])).toMatchObject({
      type: "move-task",
      taskId: task.id,
      fixedStart: "2026-12-25T08:00:00.000Z",
      fixedEnd: "2026-12-25T08:30:00.000Z",
    });
  });
});

describe("reminders follow their task", () => {
  it("moves with the task, even after it already alerted", () => {
    const task = timed({ fixedStart: "2026-12-25T08:00:00.000Z" });
    const [moved] = followTasks(
      [linked(task, { notifiedAt: "2026-12-23T08:00:10.000Z" })],
      [task],
      now.getTime(),
      zone,
    );
    expect(moved.at).toBe("2026-12-25T08:00:00.000Z");
    expect(moved.notifiedAt).toBeUndefined();
  });

  it("goes quiet when the task is finished or deleted", () => {
    const task = timed();
    const run = (tasks: Task[]) =>
      followTasks([linked(task)], tasks, now.getTime(), zone);
    expect(run([task])).toHaveLength(1);
    expect(run([{ ...task, done: true }])).toEqual([]);
    expect(run([])).toEqual([]);
  });

  it("keeps a snooze and leaves standalone reminders alone", () => {
    const task = timed();
    const snoozedUntil = "2026-12-23T08:10:00.000Z";
    const alone = { ...linked(task), id: "r2", taskId: undefined };
    const result = followTasks([linked(task, { snoozedUntil }), alone], [task], now.getTime(), zone);
    expect(result[0].snoozedUntil).toBe(snoozedUntil);
    expect(result[1]).toBe(alone);
  });

  it("alerts again for every repeat and skips completed ones", () => {
    const task = timed({
      fixedStart: "2026-12-22T19:00:00.000Z",
      fixedEnd: "2026-12-22T19:30:00.000Z",
      recurrence: "FREQ=DAILY",
      completedOccurrences: ["2026-12-24T19:00:00.000Z"],
    });
    const later = Date.parse("2026-12-22T19:00:05.000Z");
    const alerted = linked(task, { notifiedAt: "2026-12-22T19:00:05.000Z" });
    expect(followTasks([linked(task)], [task], later, zone)[0].at).toBe(
      "2026-12-22T19:00:00.000Z",
    );
    expect(followTasks([alerted], [task], later, zone)[0]).toMatchObject({
      at: "2026-12-23T19:00:00.000Z",
    });
    const alarms = alarmsForPhone([alerted], [task], later, zone);
    expect(alarms.map((item) => item.at)).not.toContain("2026-12-24T19:00:00.000Z");
    expect(alarms.length).toBeGreaterThan(10);
    expect(new Set(alarms.map((item) => item.id)).size).toBe(alarms.length);
  });
});

it("describes repeats in plain words", () => {
  expect(recurrenceLabel("FREQ=WEEKLY;BYDAY=MO")).toBe("every Monday");
  expect(recurrenceLabel("FREQ=DAILY")).toBe("daily");
  expect(recurrenceLabel("FREQ=WEEKLY;INTERVAL=2")).toBe("every 2 weeks");
});

describe("repeating tasks over a week", () => {
  const daily: Task = {
    ...makeTask("Apply to 5 jobs", 30),
    createdAt: "2026-12-22T08:00:00.000Z",
    recurrence: "FREQ=DAILY",
  };

  it("finishing one day does not end the whole task", () => {
    const first = finishTask(daily, "complete", now.getTime(), zone);
    expect(first.task.done).toBe(false);
    expect(first.next?.toISOString()).toBe("2026-12-23T08:00:00.000Z");
    expect(finishTask(first.task, "complete", now.getTime(), zone).alreadyDone).toBe(true);
    const nextDay = now.getTime() + 86_400_000;
    expect(finishTask(first.task, "complete", nextDay, zone).alreadyDone).toBeUndefined();
    expect(finishTask(makeTask("Once", 5), "complete", now.getTime(), zone).task.done).toBe(true);
  });

  it("shows today's repeat instead of the day it was created", () => {
    const later = Date.parse("2026-12-31T10:00:00Z");
    const pill = { ...daily, fixedStart: "2026-12-22T20:30:00.000Z", fixedEnd: "2026-12-22T21:00:00.000Z" };
    expect(showCurrentOccurrence(pill, later, zone).fixedStart).toBe("2026-12-31T20:30:00.000Z");
    const skipped = finishTask(pill, "skip", later, zone).task;
    expect(currentOccurrence(skipped, later, zone)?.toISOString()).toBe("2027-01-01T20:30:00.000Z");
  });

  it("gives every repeat its own day so they never pile up on today", () => {
    const days = expandTaskOccurrences(
      [daily],
      new Date("2026-12-22T00:00:00Z"),
      new Date("2026-12-28T00:00:00Z"),
      zone,
    ).map((task) => task.scheduledDate);
    expect(new Set(days).size).toBe(days.length);
    expect(days[0]).toBe("2026-12-22");
  });

  it("understands several days and starts on the nearest one", () => {
    expect(ask("gym every Monday, Wednesday and Friday at 18:00")).toMatchObject({
      title: "gym",
      recurrence: "FREQ=WEEKLY;BYDAY=MO,WE,FR",
      fixedStart: "2026-12-23T17:00:00.000Z",
    });
    expect(ask("gym every Tuesday at 18:00")).toMatchObject({
      fixedStart: "2026-12-22T17:00:00.000Z",
    });
  });
});

describe("chat over a real week", () => {
  const dentist: Event = {
    id: "e1", kind: "event", title: "dentist", createdAt: now.toISOString(),
    start: "2026-12-28T14:00:00.000Z", end: "2026-12-28T15:00:00.000Z",
  };
  const askEvents = (text: string, tasks: Task[] = []) =>
    parseChatAction(text, now, [], tasks, zone, [dentist]);

  it("treats by and before as deadlines", () => {
    expect(ask("finish my CV by Friday, 2 hours")).toEqual({
      type: "create-task", title: "finish my CV", minutes: 120,
      deadline: "2026-12-25T22:59:00.000Z",
    });
    expect(ask("submit thesis form before 2 January")).toMatchObject({
      deadline: "2027-01-01T22:59:00.000Z",
    });
  });

  it("still completes a task that exists", () => {
    const cv = makeTask("my CV", 30);
    expect(ask("finish my CV", [cv])).toEqual({ type: "complete-task", taskId: cv.id });
  });

  it("does not complete a task that only shares one word", () => {
    const prep = makeTask("Prepare for interview at Bosch", 45);
    expect(ask("finished the interview with Siemens and Acme", [prep]).type).toBe("clarify");
  });

  it("moves and cancels calendar events", () => {
    expect(askEvents("change dentist to 4pm")).toEqual({
      type: "move-event", eventId: "e1",
      start: "2026-12-28T15:00:00.000Z", end: "2026-12-28T16:00:00.000Z",
    });
    expect(askEvents("move the dentist to 5 January")).toMatchObject({
      type: "move-event", start: "2027-01-05T14:00:00.000Z",
    });
    expect(askEvents("cancel the dentist")).toEqual({ type: "delete-event", eventId: "e1" });
  });

  it("skips, snoozes and moves tasks", () => {
    const gym = { ...makeTask("gym", 60), recurrence: "FREQ=DAILY" };
    const call = timed();
    expect(ask("skip gym today", [gym])).toEqual({ type: "skip-task", taskId: gym.id });
    expect(ask("cancel gym today", [gym])).toEqual({ type: "skip-task", taskId: gym.id });
    expect(ask("snooze call mum for 1 hour", [call])).toMatchObject({
      type: "move-task", fixedStart: "2026-12-23T09:00:00.000Z",
    });
    expect(ask("move call mum to 4pm", [call])).toMatchObject({
      type: "move-task", fixedStart: "2026-12-23T15:00:00.000Z",
    });
  });

  it("answers questions about the week and one appointment", () => {
    expect(ask("what do I have this week?")).toMatchObject({ type: "query-day", date: "2026-12-22", days: 6 });
    expect(ask("what do I have next week?")).toMatchObject({ date: "2026-12-28", days: 7 });
    expect(ask("when is my dentist appointment?")).toMatchObject({ type: "query-find" });
    expect(ask("any interviews coming up?")).toEqual({ type: "query-find", text: "interviews" });
  });

  it("saves plain to-dos but never guesses at statements or questions", () => {
    expect(ask("clean kitchen 45 minutes tonight")).toMatchObject({ type: "create-task", minutes: 45 });
    for (const text of ["my day was long today", "I was tired yesterday", "is it cold tomorrow?"]) {
      expect(ask(text).type).toBe("clarify");
    }
  });
});

it("plans lights for coming nights, not one already done", () => {
  const evening = new Date(2026, 11, 22, 22, 0);
  expect(new Date(nextBedtimes("23:00", evening)[0]).getDate()).toBe(22);
  expect(new Date(nextBedtimes("23:00", evening, "2026-12-22")[0]).getDate()).toBe(23);
});

describe("early alert two minutes before", () => {
  const tea = (minutes: number): Reminder => ({
    id: "tea", kind: "reminder", title: "make tea", createdAt: now.toISOString(),
    at: new Date(now.getTime() + minutes * 60_000).toISOString(),
  });

  it("rings twice for a reminder five minutes away", () => {
    const alarms = alarmsForPhone([tea(5)], [], now.getTime(), zone);
    expect(alarms.map((alarm) => [alarm.title, Date.parse(alarm.at) - now.getTime()])).toEqual([
      ["In 2 minutes: make tea", 180_000],
      ["make tea", 300_000],
    ]);
  });

  it("rings once when it is too close, and follows a snooze", () => {
    expect(alarmsForPhone([tea(2)], [], now.getTime(), zone)).toHaveLength(1);
    const snoozed = { ...tea(1), snoozedUntil: tea(30).at };
    expect(alarmsForPhone([snoozed], [], now.getTime(), zone)[0]).toMatchObject({ at: tea(28).at });
  });
});

it.each([
  ["remind me that I want to make tea in 5min", "make tea"],
  ["Remind me in 5min to make tee", "make tee"],
  ["remind me I have to call mum tomorrow at 9", "call mum"],
  ["remind me that I should pay rent tomorrow at 9", "pay rent"],
  ["remind me about the gas bill tomorrow at 9", "the gas bill"],
])("keeps only the task from “%s”", (text, title) => {
  expect(ask(text)).toMatchObject({ type: "create-task", title });
});
