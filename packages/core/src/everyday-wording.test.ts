import { describe, expect, it } from "vitest";
import { parseWithFallbackDetailed, type ChatAction } from "./chat.js";
import { plainWording, severalTimes } from "./everyday-wording.js";
import type { Task } from "./types.js";

const now = new Date("2026-12-23T11:40:00+01:00");
const task = (id: string, title: string): Task => ({ id, kind: "task", title, minutes: 30, priority: 2, dependsOn: [], done: false, createdAt: "" });
const tasks = [task("milk", "Buy milk"), task("bank", "Call the bank")];
const say = async (text: string) => (await parseWithFallbackDetailed(text, undefined, now, [], tasks, "Europe/Berlin", [])).action;
const money = (shop: string, amountMinor: number, more = {}) => ({ type: "create-money-entry", shop, amountMinor, kind: "expense", ...more });

describe("sentences as people type them", () => {
  it.each<[string, object]>([
    ["Testmarkt 20 EUR today", money("Testmarkt", 2000, { date: "2026-12-23" })],
    ["aldi 23,40", money("aldi", 2340, { category: "Groceries" })],
    ["aldi 23,40 yesterday", money("aldi", 2340, { date: "2026-12-22" })],
    ["lunch 8.90", money("lunch", 890, { category: "Dining" })],
    ["bought shoes for 60 euros at Deichmann", money("Deichmann", 6000)],
    ["20 euro bei Rewe ausgegeben", money("Rewe", 2000)],
    ["refund of 15 euro from Amazon", { type: "create-money-entry", kind: "refund", amountMinor: 1500, shop: "Amazon" }],
    ["got 200 euro from mom", { type: "clarify", question: "Did you get this or pay it?" }],
    ["applied to Siemens today", { type: "update-job", company: "Siemens", stage: "applied" }],
    ["got an interview at Bosch on 7 january 10am", { type: "update-job", company: "Bosch", stage: "interview", interviewAt: "2027-01-07T09:00:00.000Z" }],
    ["which companies havent replied", { type: "query-silent" }],
    ["gym mon wed fri 18:00", { type: "create-task", title: "gym", recurrence: "FREQ=WEEKLY;BYDAY=MO,WE,FR" }],
    ["take vitamin d every morning", { type: "create-task", minutes: 5 }],
    ["add buy eggs and bread to my list", { type: "create-task", title: "buy eggs and bread" }],
    ["milch kaufen", { type: "create-task", title: "milch kaufen" }],
    ["slept at 1:30 woke 8:45", { type: "check-in", actualBed: "01:30", actualWake: "08:45" }],
    ["i woke up at 9", { type: "check-in", actualWake: "09:00" }],
    ["bday of priya 12 feb", { type: "create-task", title: "Priya's birthday", recurrence: "FREQ=YEARLY", scheduledDate: "2027-02-12" }],
    ["i cant call the bank today", { type: "move-task", taskId: "bank", scheduledDate: "2026-12-24" }],
    ["rename buy milk to buy oat milk", { type: "change-task", taskId: "milk", title: "buy oat milk" }],
    ["make call the bank high priority", { type: "change-task", taskId: "bank", priority: 3 }],
    ["call the bank takes 10 minutes", { type: "change-task", taskId: "bank", minutes: 10 }],
    ["note: the bin goes out on Monday", { type: "create-note", text: "the bin goes out on Monday" }],
    ["good morning", { type: "query-brief" }],
    ["whats my plan for today", { type: "query-brief" }],
    ["what should I focus on today, and in which order?", { type: "query-brief" }],
    ["christmas dinner 25 dec 18:00", { type: "create-task", title: "christmas dinner", fixedStart: "2026-12-25T17:00:00.000Z" }],
    ["don't forget to lock the door", { type: "clarify", question: "When should I remind you: “lock the door”?" }],
    ["set alarm for 7", { type: "create-task", title: "Wake up", fixedStart: "2026-12-24T06:00:00.000Z" }],
    ["on 28th submit the form", { type: "create-task", title: "submit the form", scheduledDate: "2026-12-28" }],
    ["is there anything on sunday", { type: "query-day", date: "2026-12-27" }],
    ["remind me when i get home to water the plants", { type: "create-place-reminder", place: "home", title: "water the plants" }],
    ["at rewe buy cheese and ham", { type: "create-place-reminder", place: "rewe" }],
    ["zeta invited me to an interview on 12 jan at 14:00", { type: "update-job", company: "zeta", interviewAt: "2027-01-12T13:00:00.000Z" }],
    ["got the job at zeta!", { type: "update-job", company: "zeta", stage: "offer" }],
    ["paid rent 450", money("rent", 45000)],
    ["Tom owes me 20 euro", { type: "create-note" }],
    ["spent 20 at aldi and 5 at rewe", { type: "clarify" }],
    ["rewe 12,99 and dm 5,49", { type: "clarify" }],
    ["train to Hamburg on sunday at 5pm", { type: "plan-trip", destination: "Hamburg", arriveBy: expect.stringMatching(/^2026-12-27/) }],
    ["tomorrow: dentist 9am, gym 6pm, call mom", { type: "batch", actions: [{ title: "dentist" }, { title: "gym" }, { title: "call mom", scheduledDate: "2026-12-24" }] }],
    ["move everything to tomorrow", { type: "query-brief", easy: true }],
    ["ok thanks", { type: "clarify", question: "You’re welcome." }],
    ["i feel sick", { type: "query-brief", easy: true }],
  ])("%s", async (text, expected) => {
    expect(await say(text)).toMatchObject(expected);
  });
  it.each(["gym 18.30", "pay rent 500 €", "meet Anna 3 pm", "buy shoes for 60 €", "dentist 5 jan 10:30", "train at 14.20", "call mom tomorrow"])("does not book %s as spending", async (text) => {
    expect((await say(text)).type).not.toBe("create-money-entry");
  });
  it("makes one reminder for each time", async () => {
    const both = (await say("remind me to take meds at 9am and 9pm")) as Extract<ChatAction, { type: "batch" }>;
    expect(both.actions).toMatchObject([
      { title: "take meds", minutes: 5, fixedStart: "2026-12-24T08:00:00.000Z" }, { title: "take meds", fixedStart: "2026-12-23T20:00:00.000Z" },
    ]);
    expect(severalTimes("take meds at 8, 14 and 20 uhr every day")).toEqual(["take meds at 8 uhr every day", "take meds at 14 uhr every day", "take meds at 20 uhr every day"]);
    expect(((await say("drink water every 4 hours")) as Extract<ChatAction, { type: "batch" }>).actions).toHaveLength(4);
    expect(severalTimes("meet at 9 and 10")).toBeNull();
  });
  it("lets a taught wording win, and leaves other text alone", async () => {
    const taught = [{ input: "good morning", title: "Water the plants", minutes: 10 }];
    expect((await parseWithFallbackDetailed("good morning", undefined, now, taught, tasks, "Europe/Berlin", [])).action).toMatchObject({ type: "create-task", title: "Water the plants" });
    for (const text of ["meeting with Anna on friday 3 to 4pm", "buy eggs, bread and butter", "Line one\nline two"]) expect(plainWording(text)).toBe(text);
  });
});
