import { describe, expect, it } from "vitest";
import { adviseReturn, eveningBefore, isOnlyStay, readReturnQuestion, readStay, whereAt, type Connection, type Event } from "./index.js";

// Everything here is made up.
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const now = new Date(2026, 11, 23, 20, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const event = (id: string, title: string, start: string, more: Partial<Event> = {}): Event => ({ id, kind: "event", title, start, end: new Date(Date.parse(start) + 3_600_000).toISOString(), createdAt: at(20, 9), ...more });
const train = (day: number, from: number, to: number): Connection => ({ leaveAt: at(day, from), arriveAt: at(day, to), steps: "RE1", line: "RE1", scheduled: at(day, from), lateMinutes: 0, live: false });

describe("where you are staying", () => {
  it.each([
    ["Now I will be in Flensburg from today on so let me know", "Flensburg"], ["i am in kiel now", "Kiel"], ["I'm in Bad Oldesloe until Sunday", "Bad Oldesloe"], ["Ich bin ab heute in Lübeck", "Lübeck"],
  ])("reads “%s”", (text, town) => expect(readStay(text, now, zone)?.town).toBe(town));
  it.each(["I am in Berlin on Monday for an interview", "I'm in a meeting", "i am in pain", "I am in the office now", "I will be in Kiel tomorrow"])("does not take “%s” for a stay", (text) => {
    expect(readStay(text, now, zone)).toBeNull();
  });
  it("knows the end, and when nothing else was said", () => {
    expect(readStay("I'm in Kiel until Sunday", now, zone)?.until).toBe(at(27, 23, 59));
    expect(isOnlyStay("I am in Kiel now.")).toBe(true);
    expect(isOnlyStay("I am in Kiel now so remind me to call Lea")).toBe(false);
  });
  it("follows the last journey, and home is home again", () => {
    const home = { label: "home", lat: 53.55, lng: 10 };
    const kiel = { label: "Kiel", lat: 54.32, lng: 10.13 };
    const stay = { ...kiel, from: at(23, 12) };
    expect(whereAt(Date.parse(at(24, 9)), { stay, moves: [], home })?.label).toBe("Kiel");
    expect(whereAt(Date.parse(at(28, 9)), { stay, moves: [{ leave: Date.parse(at(27, 8)), to: { label: "Hamburg", lat: 53.551, lng: 10.006 } }], home })).toBe(home);
    expect(whereAt(Date.parse(at(28, 9)), { stay: { ...stay, until: at(27, 23) }, moves: [], home })).toBe(home);
  });
});

describe("when to come back", () => {
  const list = [event("old", "Dentist", at(24, 9)), event("hotel", "Hotel am Musterplatz", at(27, 12, 30), { place: "Beispielstraße 117, 20359 Hamburg", createdAt: at(23, 19) })];
  it("finds the appointment that is meant", () => {
    const read = (text: string) => readReturnQuestion(text, now, zone, list);
    expect(read("Now I will be in Flensburg from today on so let me know when should I come back to hamburg for this meeting Saturday night or Sunday?")).toMatchObject({ event: { id: "hotel" }, town: "Hamburg", stay: { town: "Flensburg" } });
    expect(read("Wann soll ich für das Gespräch zurück nach Hamburg?")).toMatchObject({ event: { id: "hotel" } });
    expect(read("when should I leave for Kiel")).toBeNull();
    expect(read("remind me to come back to the shop on Sunday")).toBeNull();
  });
  const ask = (sameDay: Connection[], evening: Connection[] = [train(26, 17, 19)]) => adviseReturn({ sameDay, evening, start: at(27, 12, 30), usualWake: "07:00", now, zone });
  it("says the same day when a later train is a safety net", () => {
    expect(ask([train(27, 5, 7), train(27, 8, 10), train(27, 9, 11)])).toMatchObject({ pick: "same-day", sameDay: { leaveAt: at(27, 8) }, backup: { leaveAt: at(27, 9) } });
  });
  it("says the evening before when the day is too risky, too early or has no train", () => {
    expect(ask([train(27, 9, 11)])).toMatchObject({ pick: "evening-before", reason: expect.stringContaining("only one train") });
    expect(ask([train(27, 4, 6), train(27, 5, 7)])).toMatchObject({ pick: "evening-before", reason: expect.stringContaining("very early") });
    expect(ask([])).toMatchObject({ pick: "evening-before", reason: expect.stringContaining("No train") });
    expect(ask([], [])).toBeNull();
    expect(eveningBefore(at(27, 12, 30), zone)).toBe(at(26, 17));
  });
});
