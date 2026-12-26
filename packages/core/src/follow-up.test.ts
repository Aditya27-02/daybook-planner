import { describe, expect, it } from "vitest";
import { earlyTaskAlarms, eventAlarms, makeTask, parseChatAction, readFollowUp, type Event, type FollowUp, type Subject, type Talk, type Task } from "./index.js";

const now = new Date("2026-12-24T08:00:00Z"); // Thursday, 09:00 in Berlin
const zone = "Europe/Berlin";
const event = (over: Partial<Event> = {}): Event => ({ id: "e", kind: "event", title: "Dentist", start: "2026-12-25T09:00:00.000Z", end: "2026-12-25T10:00:00.000Z", createdAt: now.toISOString(), ...over });
const task = (over: Partial<Task> = {}): Task => ({ ...makeTask("buy milk"), id: "t", ...over });
const ask = (text: string, items: (Event | Task | Changed)[], talk: Partial<Talk> = {}) =>
  readFollowUp(text, { about: items.map((one): Subject => ({ kind: one.kind, id: one.id })), fresh: true, ...talk }, items.filter((one): one is Task => one.kind === "task"), items.filter((one): one is Event => one.kind === "event"), now, zone);
type Changed = Omit<Event, "kind"> & Omit<Task, "kind"> & { kind: never };
const changed = (result: FollowUp | null) => {
  if (result?.type !== "change") throw new Error(`no change: ${JSON.stringify(result)}`);
  return (result.events[0] ?? result.tasks[0]) as unknown as Changed;
};
const local = (iso?: string) => new Date(iso!).toLocaleString("sv-SE", { timeZone: zone }).slice(0, 16);

describe("follow-ups about an appointment", () => {
  it.each([
    ["make it 11 instead", "2026-12-25 11:00"],
    ["no, make it 11", "2026-12-25 11:00"],
    ["Actually at 11:30", "2026-12-25 11:30"],
    ["actually on Friday next week", "2027-01-01 10:00"],
    ["change it to 3pm", "2026-12-25 15:00"],
    ["move it to Monday", "2026-12-28 10:00"],
    ["can you move it to Monday at half past 3?", "2026-12-28 15:30"],
    ["make it eleven", "2026-12-25 11:00"],
    ["it's at 12", "2026-12-25 12:00"],
    ["it is on 30 December", "2026-12-30 10:00"],
    ["what about 14:00?", "2026-12-25 14:00"],
    ["an hour later", "2026-12-25 11:00"],
    ["push it back by 30 minutes", "2026-12-25 10:30"],
    ["one week later", "2027-01-01 10:00"],
    ["mach 11 Uhr draus", "2026-12-25 11:00"],
    ["verschieb es auf Montag", "2026-12-28 10:00"],
    ["nein, um 11", "2026-12-25 11:00"],
    ["change the time to 11", "2026-12-25 11:00"],
  ])("%s", (text, start) => {
    const next = changed(ask(text, [event()]));
    expect(local(next.start)).toBe(start);
    expect(Date.parse(next.end) - Date.parse(next.start)).toBe(3_600_000);
  });

  it("keeps the afternoon, and changes only the length when a length is said", () => {
    const late = event({ start: "2026-12-25T13:00:00.000Z", end: "2026-12-25T14:00:00.000Z" });
    expect(local(changed(ask("make it 4", [late])).start)).toBe("2026-12-25 16:00");
    const longer = changed(ask("it takes 2 hours", [event()]));
    expect([local(longer.start), local(longer.end)]).toEqual(["2026-12-25 10:00", "2026-12-25 12:00"]);
    expect(local(changed(ask("half an hour shorter", [event()])).end)).toBe("2026-12-25 10:30");
    expect(local(changed(ask("until 13:00", [event()])).end)).toBe("2026-12-25 13:00");
    expect(local(changed(ask("from 14:00 to 16:00", [event()])).end)).toBe("2026-12-25 16:00");
  });

  it("asks again instead of saving a time that is over, and understands the answer", () => {
    const today = event({ start: "2026-12-24T14:00:00.000Z", end: "2026-12-24T15:00:00.000Z" });
    const over = ask("move it to 8:00", [today]);
    expect(over).toMatchObject({ type: "say", asked: "move it to 8:00" });
    if (over?.type !== "say") throw new Error();
    expect(local(changed(ask("tomorrow", [today], { asked: { said: over.asked!, question: over.text } })).start)).toBe("2026-12-25 08:00");
  });

  it("knows where it is, and works out the way", () => {
    expect(changed(ask("it is in Hamburg", [event()])).place).toBe("Hamburg");
    expect(changed(ask("the address is Musterstraße 5, 20095 Hamburg", [event()])).place).toBe("Musterstraße 5, 20095 Hamburg");
    expect(changed(ask("Musterstraße 5, 20095 Hamburg", [event()])).place).toBe("Musterstraße 5, 20095 Hamburg");
    expect(changed(ask("at the town hall", [event()])).place).toBe("town hall");
    expect(ask("where is it?", [event({ place: "Hamburg" })])).toMatchObject({ type: "say", text: "“Dentist”: Hamburg." });
    expect(ask("when should I leave?", [event({ place: "Hamburg" })])).toMatchObject({ type: "leave", destination: "Hamburg", arriveBy: "2026-12-25T08:50:00.000Z" });
    expect(ask("how do I get there?", [event({ place: "Hamburg" })])).toMatchObject({ type: "leave" });
    const where = ask("when should I leave?", [event()]);
    if (where?.type !== "say") throw new Error();
    const told = ask("Hamburg", [event()], { asked: { said: where.asked!, question: where.text } });
    expect(changed(told).place).toBe("Hamburg");
    expect(told).toMatchObject({ then: { type: "leave", destination: "Hamburg" } });
    expect(ask("cancel it", [event()], { asked: { said: where.asked!, question: where.text } })).toMatchObject({ action: { type: "delete-event" } });
  });

  it("answers about it", () => {
    for (const text of ["when is it?", "what time was that again?", "when?", "what was it?", "wann ist das nochmal?"]) {
      expect(ask(text, [event()]), text).toMatchObject({ type: "say", text: expect.stringContaining("10:00") });
    }
    expect(ask("how long is it?", [event()])).toMatchObject({ text: "“Dentist” takes 1 hour." });
  });

  it("cancels, renames and reminds", () => {
    expect(ask("cancel it", [event()])).toEqual({ type: "act", action: { type: "delete-event", eventId: "e" } });
    expect(ask("lösch das", [event()])).toMatchObject({ action: { type: "delete-event" } });
    expect(ask("it was cancelled", [event()])).toMatchObject({ action: { type: "delete-event" } });
    expect(changed(ask("rename it to Trip to Berlin", [event()])).title).toBe("Trip to Berlin");
    expect(changed(ask("remind me 2 hours before", [event()])).remindBefore).toEqual([120]);
    expect(changed(ask("remind me about it half an hour before", [event({ remindBefore: [120] })])).remindBefore).toEqual([120, 30]);
    expect(changed(ask("remind me the evening before", [event()])).remindBefore).toEqual([16 * 60]);
    expect(changed(ask("remind me the day before at 20:00", [event()])).remindBefore).toEqual([14 * 60]);
    expect(changed(ask("eine Stunde vorher", [event()])).remindBefore).toEqual([60]);
    expect(ask("remind me 3 days before", [event()])).toMatchObject({ type: "say", text: expect.stringContaining("already past") });
    expect(changed(ask("don't remind me", [event()])).quiet).toBe(true);
  });

  it("rings at the extra time, also after a move, and never when told not to", () => {
    const titles = (one: Omit<Event, "kind">) => eventAlarms([one as Event], now.getTime(), zone).map((alarm) => `${local(alarm.at)} ${alarm.title}`);
    expect(titles(event({ remindBefore: [120] }))).toContain("2026-12-25 08:00 In 2 hours: Dentist");
    const moved = changed(ask("move it to 15:00", [event({ remindBefore: [120] })]));
    expect(titles(moved)).toContain("2026-12-25 13:00 In 2 hours: Dentist");
    expect(titles(event({ quiet: true }))).toEqual([]);
    const pill = task({ title: "Pills", fixedStart: "2026-12-24T20:00:00.000Z", fixedEnd: "2026-12-24T20:10:00.000Z", remindBefore: [30], recurrence: "FREQ=DAILY" });
    expect(earlyTaskAlarms([pill], now.getTime(), zone).slice(0, 2).map((one) => local(one.at))).toEqual(["2026-12-24 20:30", "2026-12-25 20:30"]);
  });
});

describe("follow-ups about a to-do", () => {
  it("gives it a time and an alert", () => {
    const result = ask("tomorrow at 6pm", [task()]);
    expect(local(changed(result).fixedStart)).toBe("2026-12-25 18:00");
    expect(result).toMatchObject({ ring: ["t"], text: expect.stringContaining("18:00") });
    expect(changed(ask("tomorrow", [task()])).scheduledDate).toBe("2026-12-25");
    expect(changed(ask("in the evening", [task()])).preferredHours).toMatchObject({ start: 18 });
    expect(changed(ask("make it 10 minutes", [task()])).minutes).toBe(10);
  });

  it("joins a shopping list, and leaves new to-dos alone", () => {
    expect(changed(ask("also eggs", [task()])).title).toBe("buy milk and eggs");
    expect(changed(ask("and butter", [task({ title: "buy milk and eggs" })])).title).toBe("buy milk, eggs and butter");
    expect(changed(ask("auch Eier", [task({ title: "Milch kaufen" })])).title).toBe("Milch und Eier kaufen");
    expect(ask("also call dad tomorrow", [task()])).toBeNull();
    expect(ask("also eggs", [event()])).toBeNull();
  });

  it("repeats, changes and stops", () => {
    const pill = task({ title: "take medicine", fixedStart: "2026-12-24T20:00:00.000Z", fixedEnd: "2026-12-24T20:10:00.000Z", minutes: 10, locked: true });
    const daily = changed(ask("every day", [pill]));
    expect([daily.recurrence, local(daily.fixedStart)]).toEqual(["FREQ=DAILY", "2026-12-24 21:00"]);
    expect(local(changed(ask("change it to 8pm", [daily])).fixedStart)).toBe("2026-12-24 20:00");
    expect(changed(ask("until 5 January", [daily])).recurrence).toMatch(/^FREQ=DAILY;UNTIL=20270105T/);
    expect(changed(ask("just once", [daily])).recurrence).toBeUndefined();
    expect(ask("stop that", [daily])).toMatchObject({ action: { type: "delete-task" } });
    expect(ask("move it to Monday", [daily])).toMatchObject({ type: "say", text: expect.stringContaining("repeats") });
  });

  it("ticks off, waits for a place and is urgent", () => {
    for (const text of ["done", "I did it", "it's done", "mark it as done", "finished", "erledigt"]) expect(ask(text, [task()]), text).toMatchObject({ action: { type: "complete-task", taskId: "t" } });
    expect(changed(ask("when I am at Lidl", [task()]))).toMatchObject({ place: "Lidl", waitingForPlace: true });
    expect(ask("it is urgent", [task()])).toMatchObject({ action: { type: "change-task", priority: 4 } });
    expect(ask("done", [event()])).toMatchObject({ type: "say" });
  });
});

describe("follow-ups about a list", () => {
  const list = [event(), task({ id: "m", title: "Call mum", fixedStart: "2026-12-25T17:00:00.000Z", fixedEnd: "2026-12-25T17:30:00.000Z", locked: true })];
  it("knows the first, the second and the last one", () => {
    expect(changed(ask("move the first one to 12:00", list)).title).toBe("Dentist");
    expect(ask("delete the second one", list)).toMatchObject({ action: { type: "delete-task", taskId: "m" } });
    expect(ask("when is the last one?", list)).toMatchObject({ text: expect.stringContaining("Call mum") });
    expect(ask("delete the third one", list)).toMatchObject({ type: "say", text: expect.stringContaining("only 2") });
    expect(ask("delete them", list)).toMatchObject({ type: "change", remove: [{ id: "e" }, { id: "m" }] });
  });
  it("still knows the list after one of them was changed", () => {
    const [first, second] = list;
    const talk = { about: [{ kind: first.kind, id: first.id }], list: [{ kind: first.kind, id: first.id }, { kind: second.kind, id: second.id }], fresh: true };
    expect(readFollowUp("delete the second one", talk, [second as Task], [first as Event], now, zone)).toMatchObject({ action: { type: "delete-task", taskId: "m" } });
    expect(readFollowUp("cancel it", talk, [second as Task], [first as Event], now, zone)).toMatchObject({ action: { type: "delete-event", eventId: "e" } });
    expect(readFollowUp("delete the second one", talk, [], [first as Event], now, zone)).toMatchObject({ type: "say", text: expect.stringContaining("only one") });
  });
  it("asks which one, then does it", () => {
    const which = ask("move it to 12:00", list);
    expect(which).toMatchObject({ type: "say", text: expect.stringContaining("Which one"), asked: "move it to 12:00" });
    if (which?.type !== "say") throw new Error();
    const done = changed(ask("the second one", list, { asked: { said: which.asked!, question: which.text } }));
    expect([done.title, local(done.fixedStart)]).toEqual(["Call mum", "2026-12-25 12:00"]);
  });
  it("asks the same about another day, month or shop", () => {
    expect(ask("and on Saturday?", list, { topic: "day" })).toMatchObject({ action: { type: "query-day", date: "2026-12-26" } });
    expect(ask("what about next week?", list, { topic: "day" })).toMatchObject({ action: { type: "query-day", days: 7 } });
    expect(ask("und am Samstag?", [], { topic: "day" })).toMatchObject({ action: { type: "query-day", date: "2026-12-26" } });
    expect(ask("and last month?", [], { topic: "money" })).toMatchObject({ action: { type: "query-money", label: "last month" } });
    expect(ask("what about food?", [], { topic: "money" })).toMatchObject({ action: { type: "query-money", about: "food" } });
    expect(ask("and at 5?", [], { topic: "free" })).toMatchObject({ action: { type: "query-free" } });
  });
});

describe("answers to a question of Daybook", () => {
  it("puts both halves together", () => {
    const answer = (said: string, question: string, text: string) => ask(text, [], { asked: { said, question } });
    expect(answer("remind me to call mum", "When should I remind you: “call mum”?", "at 8")).toEqual({ type: "again", text: "remind me to call mum at 8" });
    expect(answer("remind me tomorrow at 8", "What should I remind you to do?", "call mum")).toEqual({ type: "again", text: "remind me to call mum tomorrow at 8" });
    expect(answer("call mum today at 8:00", "08:00 today has already passed. When did you mean?", "tomorrow")).toEqual({ type: "again", text: "call mum tomorrow at 08:00" });
  });
});

describe("an expense that is still open", () => {
  it.each([
    ["no, it was 14", { amount: "14" }],
    ["14.50 not 12", { amount: "14.50" }],
    ["it was yesterday", { date: "2026-12-23" }],
    ["on Monday", { date: "2026-12-21" }],
    ["it was at Aldi", { shop: "Aldi" }],
    ["gestern", { date: "2026-12-23" }],
  ])("%s", (text, change) => expect(ask(text, [], { draft: true })).toEqual({ type: "expense", ...change }));
});

describe("what is not a follow-up", () => {
  it.each([
    "buy bread", "Dentist on Monday at 9", "call mum at 5", "move dentist to 11", "spent 12 euro at Lidl", "how did I sleep?", "remind me to buy that book",
    "remind me 2 hours before the train to pack", "what do I have tomorrow?", "make tea at 5", "put it on the shopping list", "when should I leave for Kiel?", "I am in Kiel until Sunday",
    "set the table at 6", "what is the capital of France?", "meeting with Anna 14-15", "rename dentist to doctor", "when is my interview?", "where is my interview?", "it is raining", "cancel dentist", "Friday lunch with Tom",
  ])("%s", (text) => expect(ask(text, [event()])).toBeNull());
  it("asks for the name when there is nothing to point at, and never makes a junk task", () => {
    for (const text of ["move it to 11", "cancel it", "where is it?", "remind me 2 hours before", "make it 11"]) {
      expect(ask(text, [], { fresh: false }), text).toMatchObject({ type: "say", text: expect.stringContaining("Say its name") });
    }
  });
  it("leaves a real thing called “the appointment” alone", () => {
    expect(ask("move the appointment to 11", [event({ title: "Bank appointment" })])).toBeNull();
  });
  it("only takes a bare time right after the answer about it", () => {
    expect(ask("tomorrow at 6pm", [task()], { fresh: false })).toBeNull();
    expect(changed(ask("move it to 11", [event()], { fresh: false })).title).toBe("Dentist");
  });
  it.each([["yes", "yes"], ["ok", "yes"], ["no", "no"], ["never mind", "never-mind"], ["ja", "yes"]])("%s", (text, type) => expect(ask(text, [])).toEqual({ type }));
});

describe("news from the company we just talked about", () => {
  const now = new Date("2026-12-24T09:00:00+01:00");
  const read = (text: string, company?: string) => readFollowUp(text, { about: [], fresh: false, ...(company ? { company } : {}) }, [], [], now, "Europe/Berlin");
  it.each([
    ["they rejected me", "rejected by Muster GmbH"],
    ["They said no.", "rejected by Muster GmbH"],
    ["I got rejected", "rejected by Muster GmbH"],
    ["sie haben mir abgesagt", "rejected by Muster GmbH"],
    ["I got the job!", "got an offer from Muster GmbH"],
    ["they invited me to an interview on Monday at 10", "interview at Muster GmbH on Monday at 10"],
    ["I have an interview there on Monday at 10", "interview at Muster GmbH on Monday at 10"],
  ])("%s", (text, full) => expect(read(text, "Muster GmbH")).toEqual({ type: "again", text: full }));

  it("asks for the company when none was named, and never saves “they” as one", () => {
    expect(read("they rejected me")).toMatchObject({ type: "say", text: expect.stringContaining("Which company") });
    expect(parseChatAction("they rejected me", now, [], [], "Europe/Berlin", []).type).not.toBe("update-job");
  });
  it.each(["they called me", "Beispiel AG rejected me", "they invited me to a party on Monday", "call them tomorrow"])("leaves “%s” alone", (text) => {
    const result = read(text, "Muster GmbH");
    expect(result?.type === "again" && /interview|rejected by|offer/.test(result.text)).toBe(false);
  });
});

describe("asking for the whole list", () => {
  const ask = (text: string) => parseChatAction(text, new Date("2026-12-24T09:00:00+01:00"), [], [], "Europe/Berlin", []);
  it.each(["what's on my list?", "show me my tasks", "show my to-do list", "what are my tasks?", "was steht auf meiner Liste?", "zeig mir meine Aufgaben", "my list"])("%s", (text) =>
    expect(ask(text)).toEqual({ type: "query-list" }));
  it.each(["what reminders do I have?", "show my alarms", "do I have any reminders?", "which reminders are set?", "welche Erinnerungen habe ich?"])("%s", (text) =>
    expect(ask(text)).toEqual({ type: "query-list", only: "reminders" }));
  it.each(["what is left today?", "what do I have tomorrow?", "how many tasks today?"])("%s is about a day", (text) => expect(ask(text).type).not.toBe("query-list"));
  it("keeps the whole name of a German appointment", () =>
    expect(ask("Termin beim Arzt morgen um 11")).toMatchObject({ type: "create-event", title: "Termin beim Arzt" }));
});
