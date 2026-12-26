import { describe, expect, it } from "vitest";
import { answerQuestion, briefLines, briefWords, categoryFromAi, factsFor, isOpenQuestion, jobsToFollowUp, nextApplications, unknownNumbers, type LifeFacts } from "./assistant.js";
import type { MoneyEntry } from "./money.js";
import type { Job, Task } from "./types.js";

const now = new Date("2026-12-23T09:00:00Z");
const job = (company: string, more: Partial<Job>): Job => ({ id: company, kind: "career", company, role: "Analyst", stage: "ready", history: [], ...more });
const paid = (shop: string, amountMinor: number, date: string): MoneyEntry => ({ id: `${shop}${date}`, kind: "expense", amountMinor, currency: "EUR", date, shop, category: "Groceries", source: "manual", confidence: "high", createdAt: date });
const task: Task = { id: "t", kind: "task", title: "Pack bag", minutes: 20, priority: 2, dependsOn: [], done: false, createdAt: "", deadline: "2026-12-23T15:00:00Z" };
const life: LifeFacts = {
  now, zone: "Europe/Berlin", tasks: [task], events: [],
  jobs: [
    job("Far AG", { deadline: "2027-02-20", notes: "Fit 90." }), job("Soon GmbH", { deadline: "2026-12-28", fit: "good" }), job("Late SE", { deadline: "2026-12-01" }),
    job("Quiet KG", { stage: "applied", appliedAt: "2026-12-01" }), job("Old KG", { stage: "applied", appliedAt: "2026-05-01" }), job("Talk eG", { stage: "interview", notes: "Asked about SQL" }),
  ],
  money: [paid("Aldi", 1250, "2026-12-20"), paid("Aldi", 750, "2026-12-02"), paid("Aldi", 500, "2026-11-02"), paid("Cinema", 990, "2026-12-03")],
};

describe("the phone AI beyond sorting messages", () => {
  it("knows a question from a thing to do", () => {
    for (const yes of ["How much did I spend at Aldi?", "which job should I apply to next", "Prepare me for the Talk interview", "can you explain window functions", "wie viel habe ich ausgegeben", "draft a follow-up to Quiet KG", "what can I do this evening"]) expect(isOpenQuestion(yes), yes).toBe(true);
    for (const no of ["buy milk tomorrow", "call mom?", "write thesis 10am", "can you remind me to call Anna", "what", "whatever shopping", "Wasser kaufen", "howto review", "meeting with Anna at 5"]) expect(isOpenQuestion(no), no).toBe(false);
  });
  it("works out the sums itself and sends only what matters", () => {
    const facts = factsFor("How much did I spend at Aldi this month?", life).join("\n");
    expect(facts).toContain("Aldi in December 2026: €20.00, 2 payments");
    expect(facts).not.toContain("Soon GmbH");
    expect(factsFor("What about Talk eG?", life).join("\n")).toContain("Asked about SQL");
    expect(factsFor("What is next?", life).join("\n")).not.toContain("Aldi");
    const many = { ...life, tasks: Array.from({ length: 500 }, (_n, i) => ({ ...task, id: String(i), title: "x".repeat(150) })), extra: Array(200).fill("y".repeat(200)) };
    expect(factsFor("jobs money", many).join("\n").length).toBeLessThan(7100);
  });
  it("puts the day in order for the model", () => {
    const at = (hour: number) => new Date(Date.UTC(2026, 11, 23, hour));
    const event = { id: "e", kind: "event" as const, title: "Lesson", createdAt: "", start: at(18).toISOString(), end: at(19).toISOString() };
    const facts = factsFor("What should I focus on today?", { ...life, events: [event], planned: { scheduled: [{ task: { ...task, title: "Leave" }, slot: { start: at(15), end: at(16), reason: "" } }], unscheduled: [] } });
    const day = facts.find((line) => line.startsWith("Today in order of time:")) ?? "";
    expect(day).toMatch(/^Today in order of time: now–\d\d:\d\d Apply: Analyst at Soon GmbH, closes 28 Dec \(suggestion for free time\); then .*16:00 Leave; then .*19:00 Lesson/);
    // One idea is never stretched over the whole afternoon.
    expect(day).not.toContain("now–16:00");
  });
  it("picks applications by closing date and fit, and quiet ones to ask about", () => {
    expect(nextApplications(life.jobs!, now.getTime()).map((j) => j.company)).toEqual(["Soon GmbH", "Far AG"]);
    expect(jobsToFollowUp(life.jobs!, now.getTime()).map((j) => j.company)).toEqual(["Quiet KG"]);
  });
  it("notices invented numbers", async () => {
    expect(unknownNumbers("You spent 20,00 € in 2 trips.", "€20.00")).toEqual([]);
    expect(unknownNumbers("1. Pay 1.250 €\n2. Rest 45", "1250")).toEqual(["45"]);
    const said = await answerQuestion(async () => "**You** spent €99.00.", "How much did I spend at Aldi?", life);
    expect(said).toEqual({ text: "You spent €99.00.", doubtful: ["99.00"] });
    await expect(answerQuestion(async () => " ", "How much?", life)).rejects.toThrow();
  });
  it("writes a brief that is true without the AI, and drops wrong words", async () => {
    const lines = briefLines({ ...life, planned: { scheduled: [{ task, slot: { start: new Date("2026-12-23T10:00:00Z"), end: new Date("2026-12-23T10:20:00Z"), reason: "" } }], unscheduled: [] } });
    expect(lines.slice(0, 2)).toEqual(["now–11:00 Apply: Analyst at Soon GmbH, closes 28 Dec", "11:00 Pack bag"]);
    expect(await briefWords(async () => "Pack your bag at 11:00, then use the quiet time for Soon GmbH.", lines, now, "Europe/Berlin")).toContain("Pack your bag");
    expect(await briefWords(async () => "Pack your bag at 14:45, then rest for the evening.", lines, now, "Europe/Berlin")).toBeUndefined();
  });
  it("accepts only your own categories", async () => {
    expect(await categoryFromAi(async () => "Groceries.", "Nahkauf", ["Groceries", "Travel"])).toBe("Groceries");
    expect(await categoryFromAi(async () => "Food", "Nahkauf", ["Groceries"])).toBeUndefined();
  });
});
