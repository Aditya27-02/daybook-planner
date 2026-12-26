import { describe, expect, it } from "vitest";
import { asksSteps, stepsText, stepsToday, type PhoneSteps } from "./index.js";

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
const watch = (value: number, day = 23) => ({ value, recordedAt: new Date(at(day, 10)).toISOString() });
const phone = (steps: number | null, more: Partial<PhoneSteps> = {}): PhoneSteps => ({ state: "on", steps, readAt: at(23, 12), since: at(20, 9), ...more });
const now = at(23, 13);

describe("steps today", () => {
  it("never shows an older day's number", () => {
    expect(stepsToday(watch(9000, 15), null, now)).toBeNull();
    expect(stepsToday(watch(9000, 15), phone(1200), now)).toMatchObject({ value: 1200, from: "phone" });
    expect(stepsToday(undefined, phone(1200, { readAt: at(22, 23) }), now)).toBeNull();
    expect(stepsText(null, zone)).toBe("none for today yet");
  });
  it("takes the bigger of two counters and never adds them", () => {
    expect(stepsToday(watch(4000), phone(2500), now)).toMatchObject({ value: 4000, from: "watch" });
    expect(stepsToday(watch(300), phone(2500), now)).toMatchObject({ value: 2500, from: "phone" });
  });
  it("keeps unknown apart from zero, and says when counting began today", () => {
    expect(stepsToday(undefined, phone(null), now)).toBeNull();
    expect(stepsToday(undefined, phone(50, { state: "off" }), now)).toBeNull();
    expect(stepsText(stepsToday(undefined, phone(0), now), zone)).toBe("0 steps today, counted by this phone");
    expect(stepsText(stepsToday(undefined, phone(80, { since: at(23, 11) }), now), zone)).toBe("80 steps today, counted by this phone since 11:00");
  });
  it.each([["how many steps did i do today?", true], ["show my steps", true], ["wie viele Schritte heute", true], ["what are the steps to renew my visa", false], ["add walk 5000 steps", false], ["steps", false]])("“%s”", (text, yes) => {
    expect(asksSteps(text as string)).toBe(yes);
  });
});
