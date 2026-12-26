import { describe, expect, it } from "vitest";
import { parseQuickAdd } from "./index.js";

const now = new Date(2026, 11, 24, 9, 0); // a Thursday
const day = (iso?: string) => iso && [new Date(iso).getDate(), new Date(iso).getHours()];

describe("the quick box on Today", () => {
  it.each([
    ["buy milk today", "buy milk", [24, 23]],
    ["buy milk tomorrow", "buy milk", [25, 23]],
    ["call the bank on Monday 20m", "call the bank", [28, 23]],
    ["tomorrow pay the rent", "pay the rent", [25, 23]],
    ["call the bank before friday", "call the bank", [25, 17]],
  ])("%s", (said, title, when) => {
    const task = parseQuickAdd(said, now);
    expect([task.title, day(task.due)]).toEqual([title, when]);
  });
  it.each(["watch Friday Night Lights", "read The Sun Also Rises", "today", "buy a Sunday newspaper"])("leaves the name of “%s” alone", (said) =>
    expect(parseQuickAdd(said, now)).toEqual({ title: said, minutes: 30 }));
  it("keeps a repeat instead of only cutting it out", () => {
    expect(parseQuickAdd("stretch every day 10m", now)).toEqual({ title: "stretch", minutes: 10, recurrence: "FREQ=DAILY" });
    expect(parseQuickAdd("standup every weekday", now).recurrence).toBe("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
  });
});
