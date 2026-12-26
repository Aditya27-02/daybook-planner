import { describe, expect, it } from "vitest";
import { parseWithFallback } from "./chat.js";
import { eventAlarms, matchCompanies } from "./sure-reminders.js";
import type { Event, Job, Task } from "./types.js";

const now = new Date("2026-12-23T10:40:00Z"); // 11:40 in Berlin, a Wednesday
const zone = "Europe/Berlin";
const events: Event[] = [{ id: "e", kind: "event", title: "Dentist", start: "2026-12-29T09:00:00.000Z", end: "2026-12-29T10:00:00.000Z", createdAt: "" }];
const task = (id: string, title: string): Task => ({ id, kind: "task", title, minutes: 30, priority: 2, dependsOn: [], done: false, createdAt: "" });
const tasks = [task("a", "Buy milk"), task("b", "Call the bank")];
const read = (text: string) => parseWithFallback(text, undefined, now, [], tasks, zone, events);
const local = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`).toISOString();

describe("a reminder always rings, or Daybook asks", () => {
  it.each([
    ["remind me to call the landlord tomorrow", "call the landlord", "2026-12-24", "09:00"],
    ["remind me tomorrow morning to print the ticket", "print the ticket", "2026-12-24", "09:00"],
    ["remind me tonight to pack", "pack", "2026-12-23", "19:00"],
    ["remind me on monday about the letter", "the letter", "2026-12-28", "09:00"],
    ["remind me 10 minutes before the dentist", "dentist", "2026-12-29", "09:50"],
    ["remind me one day before the dentist", "dentist", "2026-12-28", "10:00"],
    ["remind me in an hour and a half to turn off the oven", "turn off the oven", "2026-12-23", "13:10"],
    ["remind me in 2 and a half hours to take the pizza out", "take the pizza out", "2026-12-23", "14:10"],
    ["remind me in 1.5 hours to call Lea", "call Lea", "2026-12-23", "13:10"],
    ["sleep at 11", "sleep", "2026-12-23", "23:00"],
  ])("%s", async (text, title, day, time) => {
    expect(await read(text)).toMatchObject({ type: "create-task", title, fixedStart: local(day, time), createReminder: true });
  });
  it("asks when no time was named", async () => {
    const action = await read("remind me to charge my watch");
    expect(action).toMatchObject({ type: "clarify", choices: [{ label: "In 1 hour" }, { label: "Today at 19:00", action: { createReminder: true, fixedStart: local("2026-12-23", "19:00") } }, { label: "Tomorrow at 09:00" }, { label: "No alert, only a task" }] });
  });
});

describe("repeating medicine", () => {
  it("rings every evening", async () => {
    expect(await read("remind me every evening to take my pill")).toMatchObject({ title: "take my pill", recurrence: "FREQ=DAILY", fixedStart: local("2026-12-23", "19:00"), createReminder: true });
  });
  it("ends on the day that was named", async () => {
    expect(await read("remind me every day until 5 jan at 9 to take antibiotics")).toMatchObject({ title: "take antibiotics", fixedStart: local("2026-12-24", "09:00"), recurrence: "FREQ=DAILY;UNTIL=20270105T225900Z" });
    expect(await read("take antibiotics every day at 9 for 7 days")).toMatchObject({ title: "take antibiotics", recurrence: "FREQ=DAILY;UNTIL=20261230T225900Z" });
  });
  it("keeps every time of day", async () => {
    expect(await read("take tablet every day at 8 and 20")).toMatchObject({ type: "batch", actions: [{ title: "take tablet", fixedStart: local("2026-12-24", "08:00"), recurrence: "FREQ=DAILY" }, { title: "take tablet", fixedStart: local("2026-12-23", "20:00"), recurrence: "FREQ=DAILY" }] });
  });
  it("rings for medicine without being asked, and asks for missing times", async () => {
    expect(await read("take vitamins every morning")).toMatchObject({ title: "take vitamins", fixedStart: local("2026-12-24", "09:00"), createReminder: true });
    expect(await read("remind me every day at 8 and 20 to take my tablet")).toMatchObject({ type: "batch", actions: [{ title: "take my tablet" }, { title: "take my tablet" }] });
    expect(await read("take antibiotics 3 times a day")).toMatchObject({ type: "clarify", question: expect.stringContaining("At which times") });
    expect(await read("dentist moved to 30 dec at 11")).toMatchObject({ type: "move-event", eventId: "e", start: local("2026-12-30", "11:00") });
    expect(await read("interview at 9 with Mira tomorrow")).toMatchObject({ type: "update-job", company: "Mira", interviewAt: local("2026-12-24", "09:00") });
  });
  it("respects days off", async () => {
    expect(await read("remind me every morning at 8 except sunday to take a pill")).toMatchObject({ title: "take a pill", recurrence: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA", fixedStart: local("2026-12-24", "08:00") });
    expect(await read("remind me from monday to friday at 8 to take a pill")).toMatchObject({ title: "take a pill", recurrence: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" });
    expect(await read("every second friday at 10 send the timesheet")).toMatchObject({ title: "send the timesheet", recurrence: expect.stringContaining("INTERVAL=2") });
  });
});

describe("several things at once", () => {
  it("keeps all of them", async () => {
    expect(await read("buy milk, call mum at 5, gym at 7")).toMatchObject({ type: "batch", actions: [{ title: "buy milk" }, { title: "call mum" }, { title: "gym" }] });
    expect(await read("i bought milk and called the bank")).toMatchObject({ type: "clarify", choices: [{ label: "Done: Buy milk" }, { label: "Done: Call the bank" }] });
    expect((await read("got a rejection from Mira and an interview from Musterdorf")).type).toBe("clarify");
  });
});

describe("expenses keep their day", () => {
  it.each([
    ["spent 12,99 at rewe on 20 dec", "rewe", "2026-12-20", 1299], ["spent 12,99 at rewe on 20.12.", "rewe", "2026-12-20", 1299],
    ["spent 12,99 at rewe on friday", "rewe", "2026-12-18", 1299], ["spent 5 euro at dm last saturday", "dm", "2026-12-19", 500],
    ["spent 5 euro at dm 2 days ago", "dm", "2026-12-21", 500], ["laptop 1,299 euro", "laptop", "2026-12-23", 129900], ["coffee 3.5", "coffee", "2026-12-23", 350],
  ])("%s", async (text, shop, date, amountMinor) => {
    expect(await read(text)).toMatchObject({ type: "create-money-entry", shop, date, amountMinor });
  });
});

describe("appointments", () => {
  it("ring an hour before and at the start, interviews also the evening before", () => {
    const talk: Event = { ...events[0], id: "t", title: "Interview · Mira", start: local("2026-12-24", "09:00"), end: local("2026-12-24", "10:00") };
    expect(eventAlarms([...events, talk, { ...events[0], id: "w", allDay: true }], now.getTime(), zone).map((one) => [one.title, one.at])).toEqual([
      ["In 1 hour: Dentist", local("2026-12-29", "09:00")], ["Now: Dentist", local("2026-12-29", "10:00")],
      ["Tomorrow 09:00: Interview · Mira", local("2026-12-23", "18:00")], ["In 2 hours: Interview · Mira", local("2026-12-24", "07:00")], ["Now: Interview · Mira", local("2026-12-24", "09:00")],
    ]);
  });
  it("news goes only to the company that was named", () => {
    const job = (company: string) => ({ id: company, company }) as Job;
    const jobs = ["Lorenzen Klinik", "Lumient", "zeta SE", "Mira Bock"].map(job);
    expect(matchCompanies(jobs, "ENZ")).toEqual({ exact: [], near: [] });
    expect(matchCompanies(jobs, "SAP")).toEqual({ exact: [], near: [] });
    expect(matchCompanies(jobs, "zeta").exact).toHaveLength(1);
    expect(matchCompanies(jobs, "Mira")).toMatchObject({ exact: [], near: [{ company: "Mira Bock" }] });
  });
});
