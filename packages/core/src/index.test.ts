import { describe, expect, it } from "vitest";
import {
  averageLeadMinutes,
  bestHour,
  correctDuration,
  emptyLearning,
  estimateMinutes,
  isValidLearningState,
  learnDuration,
  learnReminder,
  learnStartHour,
  recommendedLeadMinutes,
  resetLearning,
  snoozeLikelihood,
} from "./learning.js";
import {
  formatFriendlyDate,
  formatFriendlyRange,
  localDateKey,
  makeTask,
  occurrences,
  applyOccurrenceEdit,
  expandTaskOccurrences,
  expandEventOccurrences,
  parseQuickAdd,
  plan,
  replanAfterSleep,
  zonedDate,
  detectJobDuplicate,
  changeJobStage,
  computeJobStats,
  isSafeHttpUrl,
  parseJobText,
  type Job,
  type Task,
} from "./index.js";

const task = (title: string, minutes = 30, extra: Partial<Task> = {}) => ({
  ...makeTask(title, minutes),
  ...extra,
});

describe("behaviour learning", () => {
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it("learns duration, likely start hour, pause and correction/reset", () => {
    let state = emptyLearning;
    for (let i = 0; i < 12; i++) {
      state = learnDuration(state, "Applications", 30, 60);
      state = learnStartHour(state, "task", 14);
    }
    expect(estimateMinutes(state, "Applications", 30).minutes).toBeGreaterThan(30);
    expect(bestHour(state, "task")?.hour).toBe(14);
    const paused = { ...state, paused: true };
    expect(learnDuration(paused, "Applications", 30, 1)).toBe(paused);
    expect(learnStartHour(paused, "task", 9)).toBe(paused);
    expect(learnReminder(paused, true, 15)).toBe(paused);
    expect(resetLearning()).toEqual(emptyLearning);
  });

  it("guards against prototype keys, strips category punctuation, and applies time decay", () => {
    let state = emptyLearning;
    state = learnDuration(state, "constructor task", 30, 60, Date.parse("2026-01-01T00:00:00Z"));
    expect(Number.isFinite(estimateMinutes(state, "constructor task", 30).minutes)).toBe(true);
    expect(bestHour(state, "toString")).toBeUndefined();

    state = learnDuration(state, "Applications: Acme", 30, 60, Date.parse("2026-01-01T00:00:00Z"));
    const freshBias = estimateMinutes(state, "applications", 30).bias;
    expect(freshBias).toBeCloseTo(0.15, 5);

    const afterHalfYear = learnDuration(
      state,
      "applications",
      30,
      30,
      Date.parse("2026-07-01T00:00:00Z"),
    );
    expect(estimateMinutes(afterHalfYear, "applications", 30).bias).toBeLessThan(freshBias * 0.2);

    const corrected = correctDuration(state, "Applications!", 50);
    expect(estimateMinutes(corrected, "applications", 30).minutes).toBe(45);
  });

  it("decays snooze and reminder lead bandit over safe choices and validates stored state", () => {
    let state = emptyLearning;
    expect(recommendedLeadMinutes(state).minutes).toBe(10);
    for (let i = 0; i < 6; i++) {
      state = learnReminder(state, true, 10);
      state = learnReminder(state, false, 15);
    }
    expect(recommendedLeadMinutes(state).minutes).toBe(15);
    expect(snoozeLikelihood(state).rate).toBeGreaterThan(0.35);
    expect(snoozeLikelihood(state).rate).toBeLessThan(0.65);
    expect(snoozeLikelihood(state).count).toBe(12);
    expect(averageLeadMinutes(state).minutes).toBeGreaterThan(10);

    // Shift preference: now 15m is snoozed and 5m is accepted.
    for (let i = 0; i < 30; i++) {
      state = learnReminder(state, true, 15);
      state = learnReminder(state, false, 5);
    }
    expect(recommendedLeadMinutes(state).minutes).toBe(5);
    expect(isValidLearningState(state)).toBe(true);
    expect(isValidLearningState([])).toBe(false);
    expect(isValidLearningState({ ...state, paused: "yes" })).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        duration: { app: { bias: 10, count: 1 } },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        snooze: { snoozed: 3, reminders: 2 },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        leadChoices: { "99": { accepted: 1, total: 1 } },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        duration: {
          app: { bias: 0.1, count: 1, updatedAt: "2027-02-31T00:00:00Z" },
        },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        snooze: { snoozed: 1, reminders: 0, weight: 2 },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        lead: { totalMinutes: 10, count: 0, weight: 1 },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        snooze: { snoozed: 0, reminders: 0, weight: 2 },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        snooze: { snoozed: 0, reminders: 2, weight: 0 },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        lead: { totalMinutes: 0, count: 0, weight: 2 },
      }),
    ).toBe(false);
    expect(
      isValidLearningState({
        ...state,
        lead: { totalMinutes: 10, count: 2, weight: 0 },
      }),
    ).toBe(false);
  });

  it("keeps updatedAt monotonic on skewed clocks and labels zero-count manual corrections", () => {
    const laterMs = Date.parse("2026-06-01T10:00:00Z");
    const earlierMs = Date.parse("2026-05-01T10:00:00Z");
    const laterIso = new Date(laterMs).toISOString();

    let state = emptyLearning;
    state = learnDuration(state, "Apps", 30, 60, laterMs);
    state = learnDuration(state, "Apps", 30, 60, earlierMs);
    expect(state.duration.apps.updatedAt).toBe(laterIso);

    state = correctDuration(state, "Apps", 25, earlierMs);
    expect(state.duration.apps.updatedAt).toBe(laterIso);

    state = learnStartHour(state, "task", 10, laterMs);
    state = learnStartHour(state, "task", 11, earlierMs);
    expect(state.hours.task.updatedAt).toBe(laterIso);

    state = learnReminder(state, true, 10, laterMs);
    state = learnReminder(state, false, 15, earlierMs);
    expect(state.snooze.updatedAt).toBe(laterIso);
    expect(state.lead.updatedAt).toBe(laterIso);

    const manual = correctDuration(emptyLearning, "Reading", 50);
    expect(estimateMinutes(manual, "Reading", 20).reason).toBe(
      "Manual correction; no completion history yet",
    );
  });

  it("falls back to normal working hours when softPreferredHours cannot fit a task", () => {
    const start = new Date("2026-12-22T08:00:00Z");
    const end = new Date("2026-12-22T18:00:00Z");
    const outside = plan(
      [task("Late preference task", 30)],
      start,
      end,
      [],
      {
        zone: "UTC",
        workStart: 8,
        workEnd: 18,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        softPreferredHours: { start: 22, end: 24 },
      },
    );
    expect(outside.scheduled).toHaveLength(1);
    expect(outside.unscheduled).toHaveLength(0);
    expect(outside.scheduled[0].slot.start.toISOString()).toBe(
      "2026-12-22T08:00:00.000Z",
    );

    const preferred = plan(
      [task("Learned slot task", 30)],
      start,
      end,
      [],
      {
        zone: "UTC",
        workStart: 8,
        workEnd: 18,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        softPreferredHours: { start: 13, end: 16 },
      },
    );
    expect(preferred.scheduled[0].slot.start.toISOString()).toBe(
      "2026-12-22T13:00:00.000Z",
    );
    expect(preferred.scheduled[0].slot.reason).toContain("learned hours");
  });

  it("beats untrained models over six weeks and adapts after habit shifts", () => {
    const seeds = [7, 29, 101, 991];
    const startMs = Date.parse("2026-01-01T09:00:00Z");
    const dayMs = 86_400_000;
    for (const seed of seeds) {
      const rand = mulberry32(seed);
      let state = emptyLearning;
      let learnedError = 0;
      let baselineError = 0;
      for (let day = 0; day < 42; day++) {
        const nowMs = startMs + day * dayMs;
        const noise = Math.round((rand() * 2 - 1) * 6);
        const actual = 48 + noise;
        const predicted = estimateMinutes(state, "Applications", 30).minutes;
        if (day >= 28) {
          learnedError += Math.abs(predicted - actual);
          baselineError += Math.abs(30 - actual);
        }
        state = learnDuration(state, "Applications", 30, actual, nowMs);
        state = learnStartHour(state, "task", rand() < 0.8 ? 10 : 15, nowMs);
        state = learnReminder(state, rand() > 0.85, 15, nowMs);
        state = learnReminder(state, rand() > 0.25, 30, nowMs);
      }
      expect(learnedError).toBeLessThan(baselineError);
      expect(bestHour(state, "task")?.hour).toBe(10);
      expect(recommendedLeadMinutes(state).minutes).toBe(15);

      let earlyShiftError = 0;
      let recoveredError = 0;
      for (let day = 0; day < 42; day++) {
        const nowMs = startMs + (42 + day) * dayMs;
        const noise = Math.round((rand() * 2 - 1) * 3);
        const actual = 22 + noise;
        const predicted = estimateMinutes(state, "Applications", 30).minutes;
        if (day < 7) earlyShiftError += Math.abs(predicted - actual);
        if (day >= 28) recoveredError += Math.abs(predicted - actual);
        state = learnDuration(state, "Applications", 30, actual, nowMs);
        state = learnStartHour(state, "task", rand() < 0.85 ? 15 : 10, nowMs);
        state = learnReminder(state, rand() > 0.2, 15, nowMs);
        state = learnReminder(state, rand() > 0.9, 5, nowMs);
      }
      expect(recoveredError / 14).toBeLessThan(earlyShiftError / 7);
      expect(recoveredError / 14).toBeLessThanOrEqual(4);
      expect(bestHour(state, "task")?.hour).toBe(15);
      expect(recommendedLeadMinutes(state).minutes).toBe(5);
    }
  });
});
describe("job search helpers", () => {
  const job: Job = {
    id: "j1",
    kind: "career",
    company: "Acme",
    role: "Designer",
    stage: "saved",
    history: [{ stage: "saved", at: "2026-01-01T00:00:00Z" }],
  };
  it("parses only fields explicitly labelled in pasted text", () => {
    expect(
      parseJobText(
        "Company: Acme\nRole: Designer\nLocation: Berlin\n€50,000 per year\nhttps://example.test/jobs/1",
      ),
    ).toMatchObject({
      company: "Acme",
      role: "Designer",
      place: "Berlin",
      salary: "€50,000 per year",
      link: "https://example.test/jobs/1",
    });
    expect(parseJobText("A vague role in Berlin")).toMatchObject({
      company: "",
      role: "",
    });
  });
  it("detects case and whitespace insensitive duplicates", () => {
    expect(detectJobDuplicate([job], " ACME ", "designer")?.id).toBe("j1");
    expect(detectJobDuplicate([job], "Acme", "Engineer")).toBeUndefined();
  });
  it("appends dated stage history without discarding earlier stages", () => {
    const updated = changeJobStage(job, "applied", "2026-01-03T00:00:00Z");
    expect(updated.stage).toBe("applied");
    expect(updated.history.map((entry) => entry.stage)).toEqual([
      "saved",
      "applied",
    ]);
  });
  it("parses explicit deadline and source, trims link punctuation, and validates URLs", () => {
    const parsed = parseJobText(
      "Company: Northstar\nRole: Analyst\nDeadline: 2027-01-15\n" +
        "Source: University board\nLink: (https://example.test/job).",
    );
    expect(parsed).toMatchObject({
      company: "Northstar",
      role: "Analyst",
      deadline: "2027-01-15",
      source: "University board",
      link: "https://example.test/job",
    });
    expect(isSafeHttpUrl("https://example.test/job")).toBe(true);
    expect(isSafeHttpUrl("http://example.test/job")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,hi")).toBe(false);
    expect(isSafeHttpUrl("not a url")).toBe(false);
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2027-02-31").deadline,
    ).toBeUndefined();
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2027-02-31T14:00")
        .deadline,
    ).toBeUndefined();
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2027-02-31T14:00Z")
        .deadline,
    ).toBeUndefined();
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2027/02/31").deadline,
    ).toBeUndefined();
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2027/2/31").deadline,
    ).toBeUndefined();
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2027-2-31").deadline,
    ).toBeUndefined();
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2027-02-31.").deadline,
    ).toBeUndefined();
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2027-02-31Z").deadline,
    ).toBeUndefined();
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: 2028-02-29").deadline,
    ).toBe("2028-02-29");
    expect(
      parseJobText("Company: Acme\nRole: Dev\nDeadline: January 15, 2027")
        .deadline,
    ).toBe("2027-01-15");
  });
  it("uses explicit appliedAt and phdSentAt dates for weekly stats", () => {
    const nowMs = Date.parse("2026-12-22T12:00:00Z");
    const jobs: Job[] = [
      {
        id: "old-applied",
        kind: "career",
        company: "OldCorp",
        role: "Analyst",
        stage: "applied",
        appliedAt: "2026-12-01",
        history: [{ stage: "applied", at: "2026-12-22T10:00:00Z" }],
      },
      {
        id: "recent-phd",
        kind: "phd",
        company: "Uni D",
        role: "Prof D",
        stage: "applied",
        phdSentAt: "2026-12-20",
        history: [{ stage: "applied", at: "2026-12-01T10:00:00Z" }],
      },
      {
        id: "saved-draft",
        kind: "career",
        company: "DraftCo",
        role: "Dev",
        stage: "saved",
        appliedAt: "2026-12-21",
        history: [{ stage: "saved", at: "2026-12-21T10:00:00Z" }],
      },
    ];
    expect(computeJobStats(jobs, "career", nowMs).appliedThisWeek).toBe(0);
    expect(computeJobStats(jobs, "phd", nowMs).appliedThisWeek).toBe(1);
  });
  it("computes honest weekly stats including PhD replies and ignoring stale entries", () => {
    const nowMs = Date.parse("2026-12-22T12:00:00Z");
    const jobs: Job[] = [
      {
        id: "p1",
        kind: "phd",
        company: "Uni A",
        role: "Prof A",
        stage: "applied",
        phdReply: "Happy to talk next week",
        history: [{ stage: "applied", at: "2026-12-20T10:00:00Z" }],
      },
      {
        id: "p2",
        kind: "phd",
        company: "Uni B",
        role: "Prof B",
        stage: "interview",
        history: [{ stage: "applied", at: "2026-12-01T10:00:00Z" }],
      },
      {
        id: "p3",
        kind: "phd",
        company: "Uni C",
        role: "Prof C",
        stage: "rejected",
        history: [{ stage: "applied", at: "2026-12-21T10:00:00Z" }],
      },
      {
        id: "c1",
        kind: "career",
        company: "Acme",
        role: "Engineer",
        stage: "applied",
        history: [{ stage: "applied", at: "2026-12-22T10:00:00Z" }],
      },
    ];
    expect(computeJobStats(jobs, "phd", nowMs)).toEqual({
      appliedThisWeek: 2,
      waiting: 1,
      replies: 3,
      interviews: 1,
    });
    expect(computeJobStats(jobs, "career", nowMs)).toEqual({
      appliedThisWeek: 1,
      waiting: 1,
      replies: 0,
      interviews: 0,
    });
  });
});
describe("time zones and DST", () => {
  it("moves gaps forward by their size in New York and Berlin", () => {
    expect(zonedDate(2026, 3, 8, 2, 30, "America/New_York").toISOString()).toBe(
      "2026-03-08T07:30:00.000Z",
    );
    expect(zonedDate(2026, 3, 29, 2, 30, "Europe/Berlin").toISOString()).toBe(
      "2026-03-29T01:30:00.000Z",
    );
  });
  it("chooses the earlier instant in overlaps in two zones", () => {
    expect(
      zonedDate(2026, 11, 1, 1, 30, "America/New_York").toISOString(),
    ).toBe("2026-11-01T05:30:00.000Z");
    expect(zonedDate(2026, 10, 25, 2, 30, "Europe/Berlin").toISOString()).toBe(
      "2026-10-25T00:30:00.000Z",
    );
  });
  it("formats friendly dates and ranges relative to now", () => {
    const now = new Date(2026, 11, 22, 8, 0, 0);
    const todayTen = new Date(2026, 11, 22, 10, 0, 0);
    const todayEleven = new Date(2026, 11, 22, 11, 0, 0);
    const tomorrowTen = new Date(2026, 11, 23, 10, 0, 0);
    const yesterdayNine = new Date(2026, 11, 21, 9, 5, 0);
    expect(formatFriendlyDate(todayTen, now)).toBe("Today, 10:00");
    expect(formatFriendlyDate(tomorrowTen, now)).toBe("Tomorrow, 10:00");
    expect(formatFriendlyDate(yesterdayNine, now)).toBe("Yesterday, 09:05");
    expect(formatFriendlyRange(todayTen, todayEleven, now)).toBe(
      "Today, 10:00–11:00",
    );
  });
});
describe("sleep-aware replan", () => {
  const usual = { usualBed: "23:00", usualWake: "07:00" };
  it("keeps capacity after a usual night and scales short sleep no lower than half", () => {
    const normal = replanAfterSleep(
      { ...usual, actualBed: "23:00", actualWake: "07:00" },
      new Date("2026-12-22T00:00:00Z"),
    );
    const short = replanAfterSleep({
      ...usual,
      actualBed: "03:00",
      actualWake: "07:00",
    });
    expect(normal.capacityRatio).toBe(1);
    expect(normal.movedFlexibleTasks).toBe(false);
    expect(short.capacityRatio).toBe(0.5);
    expect(short.preferLightTasks).toBe(true);
  });
  it("rebuilds from a late or early wake and explains the change", () => {
    const late = replanAfterSleep(
      { ...usual, actualBed: "00:00", actualWake: "09:00" },
      new Date("2026-12-22T00:00:00Z"),
    );
    const early = replanAfterSleep(
      { ...usual, actualBed: "22:00", actualWake: "05:00" },
      new Date("2026-12-22T00:00:00Z"),
    );
    expect(late.rebuildFrom.getHours()).toBe(9);
    expect(late.reason).toContain("later wake time");
    expect(early.rebuildFrom.getHours()).toBe(5);
    expect(early.reason).toContain("earlier wake time");
  });
  it("handles midnight wraparound when comparing actual and usual wake", () => {
    const shiftWorker = replanAfterSleep(
      {
        usualBed: "16:00",
        usualWake: "23:45",
        actualBed: "16:30",
        actualWake: "00:15",
      },
      new Date("2026-12-22T00:00:00Z"),
    );
    expect(shiftWorker.reason).not.toContain("earlier wake time");
    expect(shiftWorker.reason).toContain("actual wake time");
  });
});
describe("recurrence", () => {
  it("expands recurring task and event series into occurrence-keyed items", () => {
    const from = new Date("2026-12-01T00:00:00Z"),
      to = new Date("2027-01-05T00:00:00Z");
    const repeatedTask = task("Apply", 30, {
      recurrence: "FREQ=WEEKLY",
      createdAt: "2026-12-01T09:00:00.000Z",
    });
    const taskInstances = expandTaskOccurrences([repeatedTask], from, to);
    expect(taskInstances).toHaveLength(5);
    expect(taskInstances[1].occurrenceKey).toBe("2026-12-08T09:00:00.000Z");
    const event: import("./types.js").Event = {
      id: "e",
      kind: "event",
      title: "Class",
      createdAt: "2026-12-01T09:00:00Z",
      start: "2026-12-01T09:00:00Z",
      end: "2026-12-01T10:00:00Z",
      recurrence: "FREQ=WEEKLY",
    };
    expect(
      expandEventOccurrences([event], from, to).map((item) => item.start),
    ).toHaveLength(5);
  });
  it("keeps occurrence edits separate by this, later, or all scope", () => {
    const item: {
      title: string;
      recurrence: string;
      occurrenceOverrides?: Record<string, { title?: string }>;
    } = { title: "Walk", recurrence: "FREQ=WEEKLY" };
    const dates = [
      "2026-12-01T09:00:00.000Z",
      "2026-12-08T09:00:00.000Z",
      "2026-12-15T09:00:00.000Z",
    ];
    const one = applyOccurrenceEdit(
      item,
      dates[1],
      { title: "Long walk" },
      "this",
      dates,
    );
    expect(one.occurrenceOverrides?.[dates[1]]?.title).toBe("Long walk");
    expect(one.occurrenceOverrides?.[dates[2]]).toBeUndefined();
    const later = applyOccurrenceEdit(
      item,
      dates[1],
      { title: "Long walk" },
      "this-and-later",
      dates,
    );
    expect(Object.keys(later.occurrenceOverrides ?? {})).toEqual(
      dates.slice(1),
    );
    expect(
      applyOccurrenceEdit(item, dates[1], { title: "Long walk" }, "all", dates)
        .title,
    ).toBe("Long walk");
  });
  it("skips missing 31st dates and leap day only recurs on leap years", () => {
    expect(
      occurrences(
        new Date("2026-01-31T09:00:00Z"),
        "FREQ=MONTHLY;COUNT=4",
        new Date("2026-01-01"),
        new Date("2026-06-30"),
      ).map((d) => d.toISOString()),
    ).toEqual([
      "2026-01-31T09:00:00.000Z",
      "2026-03-31T09:00:00.000Z",
      "2026-05-31T09:00:00.000Z",
    ]);
    expect(
      occurrences(
        new Date("2024-02-29T09:00:00Z"),
        "FREQ=YEARLY;COUNT=3",
        new Date("2024-01-01"),
        new Date("2030-01-01"),
      ).map((d) => d.toISOString()),
    ).toEqual(["2024-02-29T09:00:00.000Z", "2028-02-29T09:00:00.000Z"]);
  });
  it("honors COUNT, UNTIL and EXDATE", () => {
    const result = occurrences(
      new Date("2026-01-01T09:00:00Z"),
      "FREQ=DAILY;COUNT=5;UNTIL=20260105T090000Z",
      new Date("2026-01-01"),
      new Date("2026-01-10"),
      "UTC",
      ["2026-01-03T09:00:00.000Z"],
    );
    expect(result.map((d) => d.toISOString())).toEqual([
      "2026-01-01T09:00:00.000Z",
      "2026-01-02T09:00:00.000Z",
      "2026-01-04T09:00:00.000Z",
      "2026-01-05T09:00:00.000Z",
    ]);
  });
  it("keeps a recurring wall time through the Berlin spring DST change", () => {
    expect(
      occurrences(
        new Date("2026-03-22T09:00:00Z"),
        "FREQ=WEEKLY;COUNT=3",
        new Date("2026-03-22"),
        new Date("2026-04-10"),
        "Europe/Berlin",
      ).map((d) => d.toISOString()),
    ).toEqual([
      "2026-03-22T09:00:00.000Z",
      "2026-03-29T08:00:00.000Z",
      "2026-04-05T08:00:00.000Z",
    ]);
  });
  it("anchors recurrence day and weekday in the target time zone", () => {
    // 2026-03-28T23:30:00Z is Sunday 2026-03-29 00:30 CET in Europe/Berlin.
    expect(
      occurrences(
        new Date("2026-03-28T23:30:00Z"),
        "FREQ=WEEKLY;BYDAY=SU;COUNT=2",
        new Date("2026-03-28"),
        new Date("2026-04-10"),
        "Europe/Berlin",
      ).map((d) => d.toISOString()),
    ).toEqual(["2026-03-28T23:30:00.000Z", "2026-04-04T22:30:00.000Z"]);
  });
  it("keeps BYDAY occurrences within alternate weeks instead of drifting daily", () => {
    expect(
      occurrences(
        new Date("2026-01-05T09:00:00Z"),
        "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=5",
        new Date("2026-01-01"),
        new Date("2026-02-03"),
      ).map((date) => date.toISOString()),
    ).toEqual([
      "2026-01-05T09:00:00.000Z",
      "2026-01-07T09:00:00.000Z",
      "2026-01-19T09:00:00.000Z",
      "2026-01-21T09:00:00.000Z",
      "2026-02-02T09:00:00.000Z",
    ]);
  });
  it("merges and supersedes this-and-later edits accurately across future occurrences", () => {
    const keys = [
      "2026-12-01T09:00:00.000Z",
      "2026-12-08T09:00:00.000Z",
      "2026-12-15T09:00:00.000Z",
    ];
    let series = task("Initial", 30, {
      recurrence: "FREQ=WEEKLY",
      createdAt: "2026-12-01T09:00:00.000Z",
    });
    // Later threshold edits title and minutes, then earlier threshold overrides only title.
    series = applyOccurrenceEdit(
      series,
      keys[1],
      { title: "Old later", minutes: 45 },
      "this-and-later",
      keys,
    );
    series = applyOccurrenceEdit(
      series,
      keys[0],
      { title: "New from start" },
      "this-and-later",
      keys,
    );
    const expanded = expandTaskOccurrences(
      [series],
      new Date("2026-12-01T00:00:00Z"),
      new Date("2026-12-30T00:00:00Z"),
    );
    // Week 4 (outside known keys) gets New from start AND keeps non-overlapping minutes: 45.
    expect(expanded[3].title).toBe("New from start");
    expect(expanded[3].minutes).toBe(45);
    expect(expanded[0].title).toBe("New from start");
    expect(expanded[1].title).toBe("New from start");

    // Scope "all" clears both exact and threshold overrides.
    const allReset = applyOccurrenceEdit(
      series,
      keys[1],
      { title: "Reset all" },
      "all",
      keys,
    );
    expect(allReset.occurrenceOverrides).toEqual({});
    expect(allReset.occurrenceOverrideFrom).toEqual([]);
  });
  it("expands recurring events in local zone across DST and preserves seconds", () => {
    const event: import("./types.js").Event = {
      id: "ev-dst",
      kind: "event",
      title: "Morning call",
      createdAt: "2026-03-22T09:00:30Z",
      start: "2026-03-22T09:00:30Z",
      end: "2026-03-22T10:00:30Z",
      recurrence: "FREQ=WEEKLY;COUNT=2",
    };
    const expanded = expandEventOccurrences(
      [event],
      new Date("2026-03-22T00:00:00Z"),
      new Date("2026-04-05T00:00:00Z"),
      "Europe/Berlin",
    );
    expect(expanded.map((item) => item.start)).toEqual([
      "2026-03-22T09:00:30.000Z",
      "2026-03-29T08:00:30.000Z",
    ]);
  });
  it("rejects invalid UNTIL and BYDAY values", () => {
    expect(() =>
      occurrences(
        new Date("2026-01-01T09:00:00Z"),
        "FREQ=DAILY;UNTIL=not-a-date",
        new Date("2026-01-01"),
        new Date("2026-01-10"),
      ),
    ).toThrow(/Invalid UNTIL/);
    expect(() =>
      occurrences(
        new Date("2026-01-01T09:00:00Z"),
        "FREQ=WEEKLY;BYDAY=XX",
        new Date("2026-01-01"),
        new Date("2026-01-10"),
      ),
    ).toThrow(/Invalid BYDAY/);
  });
  it("rejects invalid INTERVAL, COUNT and BYMONTHDAY values", () => {
    expect(() =>
      occurrences(
        new Date("2026-01-01T09:00:00Z"),
        "FREQ=DAILY;INTERVAL=0",
        new Date("2026-01-01"),
        new Date("2026-01-10"),
      ),
    ).toThrow(/Invalid INTERVAL/);
    expect(() =>
      occurrences(
        new Date("2026-01-01T09:00:00Z"),
        "FREQ=DAILY;COUNT=abc",
        new Date("2026-01-01"),
        new Date("2026-01-10"),
      ),
    ).toThrow(/Invalid COUNT/);
    expect(() =>
      occurrences(
        new Date("2026-01-01T09:00:00Z"),
        "FREQ=MONTHLY;BYMONTHDAY=32",
        new Date("2026-01-01"),
        new Date("2026-03-10"),
      ),
    ).toThrow(/Invalid BYMONTHDAY/);
  });
});
describe("planner", () => {
  it("keeps application goal blocks inside the user's preferred hours", () => {
    const start = new Date("2026-12-22T08:00:00Z");
    const result = plan(
      [task("Application block", 30, { preferredHours: { start: 13, end: 15 } })],
      start,
      new Date("2026-12-22T18:00:00Z"),
      [],
      { zone: "UTC", workStart: 8, workEnd: 18, weekdays: [0, 1, 2, 3, 4, 5, 6] },
    );
    expect(result.scheduled[0]?.slot.start.toISOString()).toBe("2026-12-22T13:00:00.000Z");
    expect(result.scheduled[0]?.slot.reason).toContain("preferred hours (13:00-15:00)");
    expect(result.scheduled[0]?.slot.reason).toContain("working hours (08:00-18:00)");
  });
  it("reports invalid preferred hours explicitly", () => {
    const result = plan(
      [task("Bad block", 30, { preferredHours: { start: 15, end: 13 } })],
      new Date("2026-12-22T08:00:00Z"),
      new Date("2026-12-22T18:00:00Z"),
      [],
      { zone: "UTC", workStart: 8, workEnd: 18, weekdays: [0, 1, 2, 3, 4, 5, 6] },
    );
    expect(result.scheduled).toHaveLength(0);
    expect(result.unscheduled[0]?.reason).toBe(
      "Preferred hours must end after they start",
    );
  });
  it("reduces day-1 morning application blocks after 4h sleep while keeping fixed events", () => {
    const day1 = new Date("2026-12-22T08:00:00Z");
    const horizon = new Date("2026-12-24T21:00:00Z");
    const blocks = Array.from({ length: 5 }, (_, i) =>
      task(`Application block ${i + 1}`, 30, {
        priority: 3,
        preferredHours: { start: 9, end: 12 },
      }),
    );
    const interview = {
      start: new Date("2026-12-22T14:00:00Z"),
      end: new Date("2026-12-22T15:00:00Z"),
      locked: true,
    };
    const normal = plan(blocks, day1, horizon, [interview], {
      zone: "UTC",
      workStart: 8,
      workEnd: 21,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      firstDayHours: { start: 8, end: 21 },
      firstDayCapacityRatio: 1,
    });
    const shortSleep = plan(blocks, day1, horizon, [interview], {
      zone: "UTC",
      workStart: 8,
      workEnd: 21,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      firstDayHours: { start: 8, end: 14.5 },
      firstDayCapacityRatio: 0.5,
    });
    const countOnDay1 = (res: ReturnType<typeof plan>) =>
      res.scheduled.filter(
        (entry) => entry.slot.start.toISOString().slice(0, 10) === "2026-12-22",
      ).length;
    expect(countOnDay1(normal)).toBe(5);
    expect(countOnDay1(shortSleep)).toBe(3);
    expect(shortSleep.unscheduled).toHaveLength(0);
  });
  it("does not double-reduce afternoon preferred hours already cut by firstDayHours", () => {
    const result = plan(
      [task("Afternoon block", 30, { preferredHours: { start: 14, end: 17 } })],
      new Date("2026-12-22T08:00:00Z"),
      new Date("2026-12-23T21:00:00Z"),
      [],
      {
        zone: "UTC",
        workStart: 8,
        workEnd: 21,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        firstDayHours: { start: 8, end: 14.5 },
        firstDayCapacityRatio: 0.5,
      },
    );
    expect(result.scheduled[0]?.slot.start.toISOString()).toBe(
      "2026-12-22T14:00:00.000Z",
    );
    expect(result.scheduled[0]?.slot.end.toISOString()).toBe(
      "2026-12-22T14:30:00.000Z",
    );
  });
  const start = new Date("2026-12-21T09:00:00Z"),
    end = new Date("2026-12-21T17:00:00Z");
  it("fits around events and buffers within working hours with an explanation", () => {
    const result = plan(
      [task("Write", 60), task("Review", 30)],
      start,
      end,
      [{ start, end: new Date("2026-12-21T10:00:00Z") }],
      { bufferMinutes: 15, zone: "UTC" },
    );
    expect(result.scheduled[0].slot.start.toISOString()).toBe(
      "2026-12-21T10:15:00.000Z",
    );
    expect(result.scheduled[0].slot.end.toISOString()).toBe(
      "2026-12-21T11:15:00.000Z",
    );
    expect(result.scheduled[1].slot.start.toISOString()).toBe(
      "2026-12-21T11:30:00.000Z",
    );
    expect(result.scheduled[0].slot.reason).toMatch(/Earliest free/);
  });
  it("can prefer a light task after a short-sleep check-in", () => {
    const urgent = task("Complex application", 30, {
      id: "hard",
      priority: 4,
      energy: "high",
    });
    const light = task("Tidy notes", 30, {
      id: "light",
      priority: 1,
      energy: "low",
    });
    const result = plan([urgent, light], start, end, [], {
      zone: "UTC",
      preferLightTasks: true,
    });
    expect(result.scheduled[0].task.id).toBe("light");
  });
  it("schedules dependent tasks strictly after their dependency finishes", () => {
    const first = task("First", 60, {
      id: "first",
      priority: 4,
      locked: true,
      fixedStart: "2026-12-21T11:00:00Z",
      fixedEnd: "2026-12-21T12:00:00Z",
    });
    const second = task("Second", 30, {
      id: "second",
      priority: 2,
      dependsOn: ["first"],
    });
    const result = plan([second, first], start, end, [], { zone: "UTC" });
    const firstSlot = result.scheduled.find((x) => x.task.id === "first")!.slot;
    const secondSlot = result.scheduled.find(
      (x) => x.task.id === "second",
    )!.slot;
    expect(secondSlot.start.getTime()).toBeGreaterThanOrEqual(
      firstSlot.end.getTime(),
    );
    expect(secondSlot.start.toISOString()).toBe("2026-12-21T12:00:00.000Z");
  });
  it("applies buffer once before an event", () => {
    const result = plan(
      [task("Prep", 45)],
      new Date("2026-12-21T11:00:00Z"),
      new Date("2026-12-21T14:00:00Z"),
      [
        {
          start: new Date("2026-12-21T12:00:00Z"),
          end: new Date("2026-12-21T13:00:00Z"),
        },
      ],
      { bufferMinutes: 15, zone: "UTC" },
    );
    expect(result.scheduled[0].slot.start.toISOString()).toBe(
      "2026-12-21T11:00:00.000Z",
    );
    expect(result.scheduled[0].slot.end.toISOString()).toBe(
      "2026-12-21T11:45:00.000Z",
    );
  });
  it("moves to exact local workStart across a spring-forward DST morning", () => {
    const result = plan(
      [task("Morning", 60)],
      new Date("2026-03-29T00:00:00Z"), // 01:00 CET before 02:00->03:00 jump
      new Date("2026-03-29T12:00:00Z"),
      [],
      { zone: "Europe/Berlin", weekdays: [0, 1, 2, 3, 4, 5, 6] },
    );
    // 09:00 CEST is 07:00Z (not 08:00Z).
    expect(result.scheduled[0].slot.start.toISOString()).toBe(
      "2026-03-29T07:00:00.000Z",
    );
  });
  it("reports impossible deadlines, dependency waits, cycles, and locked tasks", () => {
    const a = task("A", 60, { id: "a", dependsOn: ["b"] });
    const b = task("B", 60, { id: "b", dependsOn: ["a"] });
    const locked = task("Keep", 20, { locked: true });
    const badLocked = task("BadKeep", 20, {
      locked: true,
      fixedStart: "2026-12-21T12:00:00Z",
      fixedEnd: "2026-12-21T11:00:00Z",
    });
    const late = task("Late", 60, { deadline: "2026-12-21T09:30:00Z" });
    const result = plan([a, b, locked, badLocked, late], start, end);
    expect(result.unscheduled.map((x) => x.reason)).toEqual(
      expect.arrayContaining([
        "Dependency cycle detected",
        "Locked item has no fixed time; it was not moved",
        "Locked item has an invalid fixed time; it was not moved",
        "No free working-hours slot can finish before the deadline",
      ]),
    );
    expect(locked.locked).toBe(true);
  });
  it("does not schedule outside working hours or on weekends", () => {
    const result = plan(
      [task("Task", 60)],
      new Date("2026-12-26T08:00:00Z"),
      new Date("2026-12-28T17:00:00Z"),
      [],
      { zone: "UTC" },
    );
    expect(result.scheduled[0].slot.start.toISOString()).toBe(
      "2026-12-28T09:00:00.000Z",
    );
  });
  it("preserves a user-locked fixed task at its exact instants", () => {
    const locked = task("Appointment", 60, {
      locked: true,
      fixedStart: "2026-12-21T11:00:00Z",
      fixedEnd: "2026-12-21T12:00:00Z",
    });
    const result = plan([locked], start, end, [], { zone: "UTC" });
    expect(result.scheduled[0].slot.start.toISOString()).toBe(
      new Date(locked.fixedStart!).toISOString(),
    );
    expect(result.scheduled[0].slot.end.toISOString()).toBe(
      new Date(locked.fixedEnd!).toISOString(),
    );
    expect(result.scheduled[0].slot.reason).toMatch(/preserved exactly/);
  });
  it("uses optional per-weekday hours and reports the day's actual window", () => {
    const result = plan(
      [task("Monday work", 30), task("Tuesday early", 30)],
      new Date("2026-12-21T07:00:00Z"),
      new Date("2026-12-22T17:00:00Z"),
      [],
      {
        workStart: 10,
        workEnd: 17,
        zone: "UTC",
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        weekdayHours: {
          1: { start: 11, end: 15 },
          2: { start: 8, end: 16 },
        },
      },
    );
    expect(result.scheduled[0].slot.start.toISOString()).toBe(
      "2026-12-21T11:00:00.000Z",
    );
    expect(result.scheduled[0].slot.reason).toContain("(11:00-15:00)");

    const spill = plan(
      [task("First day full", 60 * 5), task("Next day early", 30)],
      new Date("2026-12-21T10:00:00Z"),
      new Date("2026-12-22T17:00:00Z"),
      [],
      {
        workStart: 10,
        workEnd: 17,
        zone: "UTC",
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        weekdayHours: {
          1: { start: 10, end: 15 },
          2: { start: 8, end: 16 },
        },
      },
    );
    expect(spill.scheduled[1].slot.start.toISOString()).toBe(
      "2026-12-22T08:00:00.000Z",
    );
    expect(spill.scheduled[1].slot.reason).toContain("(08:00-16:00)");
  });
  it("never overlaps a lower-priority locked task with a higher-priority flexible task", () => {
    const locked = task("Locked errand", 60, {
      id: "locked",
      priority: 1,
      locked: true,
      fixedStart: "2026-12-21T09:00:00Z",
      fixedEnd: "2026-12-21T10:00:00Z",
    });
    const flexible = task("Urgent flexible", 30, {
      id: "flex",
      priority: 4,
    });
    const result = plan([flexible, locked], start, end, [], { zone: "UTC" });
    const lockedSlot = result.scheduled.find(
      (x) => x.task.id === "locked",
    )!.slot;
    const flexSlot = result.scheduled.find((x) => x.task.id === "flex")!.slot;
    expect(lockedSlot.start.toISOString()).toBe("2026-12-21T09:00:00.000Z");
    expect(flexSlot.start.toISOString()).toBe("2026-12-21T10:00:00.000Z");
  });
  it("applies firstDayHours only to the first day and preserves later days", () => {
    const longTask = task("Block today", 120, { id: "t1", priority: 3 });
    const spillTask = task("Moves to tomorrow", 60, { id: "t2", priority: 2 });
    const result = plan(
      [longTask, spillTask],
      new Date("2026-12-22T07:00:00Z"),
      new Date("2026-12-24T17:00:00Z"),
      [],
      {
        workStart: 8,
        workEnd: 21,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        zone: "UTC",
        firstDayHours: { start: 10, end: 12.5 },
      },
    );
    const first = result.scheduled.find((x) => x.task.id === "t1")!.slot;
    const second = result.scheduled.find((x) => x.task.id === "t2")!.slot;
    expect(first.start.toISOString()).toBe("2026-12-22T10:00:00.000Z");
    expect(first.reason).toContain("(10:00-12:30)");
    expect(second.start.toISOString()).toBe("2026-12-23T08:00:00.000Z");
    expect(second.reason).toContain("(08:00-21:00)");
  });
  it("keeps deadline tasks ahead of flexible light tasks when preferLightTasks is true", () => {
    const deadlineTask = task("Submit report", 60, {
      id: "due",
      priority: 3,
      energy: "high",
      deadline: "2026-12-21T10:30:00Z",
    });
    const lightFlex = task("Tidy desk", 60, {
      id: "light",
      priority: 1,
      energy: "low",
    });
    const result = plan([lightFlex, deadlineTask], start, end, [], {
      zone: "UTC",
      preferLightTasks: true,
    });
    expect(result.scheduled[0].task.id).toBe("due");
    expect(result.scheduled[0].slot.start.toISOString()).toBe(
      "2026-12-21T09:00:00.000Z",
    );
  });
  it("schedules a higher-priority dependent task after a lower-priority dependency", () => {
    const first = task("Draft", 30, { id: "first", priority: 1 });
    const second = task("Review", 30, {
      id: "second",
      priority: 4,
      dependsOn: ["first"],
    });
    const result = plan([second, first], start, end, [], { zone: "UTC" });
    const firstSlot = result.scheduled.find((x) => x.task.id === "first")!.slot;
    const secondSlot = result.scheduled.find(
      (x) => x.task.id === "second",
    )!.slot;
    expect(secondSlot.start.toISOString()).toBe(firstSlot.end.toISOString());
    expect(result.unscheduled).toEqual([]);
  });
  it("random plans never overlap or violate deadline and work-hour constraints", () => {
    let seed = 721;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let trial = 0; trial < 60; trial++) {
      const tasks = Array.from({ length: 10 }, (_, i) =>
        task(`T${i}`, 10 + Math.floor(random() * 100), {
          priority: Math.floor(random() * 5),
          deadline: new Date(
            start.getTime() + (1 + Math.floor(random() * 8)) * 3600000,
          ).toISOString(),
        }),
      );
      const result = plan(
        tasks,
        start,
        end,
        [
          {
            start: new Date("2026-12-21T12:00:00Z"),
            end: new Date("2026-12-21T13:00:00Z"),
          },
        ],
        { zone: "UTC" },
      );
      const slots = result.scheduled
        .map((x) => x.slot)
        .sort((a, b) => a.start.getTime() - b.start.getTime());
      for (let i = 0; i < slots.length; i++) {
        const startMinutes =
          slots[i].start.getUTCHours() * 60 + slots[i].start.getUTCMinutes();
        const endMinutes =
          slots[i].end.getUTCHours() * 60 + slots[i].end.getUTCMinutes();
        expect(startMinutes).toBeGreaterThanOrEqual(9 * 60);
        expect(endMinutes).toBeLessThanOrEqual(17 * 60);
        expect(slots[i].end.getTime()).toBeLessThanOrEqual(
          new Date(
            result.scheduled.find((x) => x.slot === slots[i])!.task.deadline!,
          ).getTime(),
        );
        if (i)
          expect(slots[i].start.getTime()).toBeGreaterThanOrEqual(
            slots[i - 1].end.getTime(),
          );
        expect(
          slots[i].end <= new Date("2026-12-21T12:00:00Z") ||
            slots[i].start >= new Date("2026-12-21T13:00:00Z"),
        ).toBe(true);
      }
    }
  });
});
describe("quick add", () => {
  const phrases = [
    "gym tue 7pm 45m",
    "call bank before friday 20m",
    "dentist tomorrow 9am 1h",
    "read today 8pm 30m",
    "walk monday 6am 20m",
    "pay rent before monday 10m",
    "study wed 7pm 2h",
    "email sam thu 2pm 15m",
    "groceries saturday 11am 1h",
    "laundry sunday 4pm 40m",
    "yoga every week tue 7pm 1h",
    "water plants every day 5m",
    "review budget before tomorrow 30m",
    "book tickets friday 3pm 20m",
    "clean desk today 9am 10m",
    "call mom sun 8pm 30m",
    "team sync next monday 10am 45m",
    "pick up parcel thu 5pm 15m",
    "cook dinner today 6pm 1h",
    "practice piano wed 30m",
    "send invoice before thursday 20m",
    "workout mon 7am 1h",
    "update resume saturday 2pm 90m",
    "meditate every day 10m",
    "car service next friday 8am 2h",
    "buy milk today 5pm 5m",
    "doctor appointment tuesday 11am 45m",
    "finish report before sunday 3h",
    "call Alex tomorrow at 4pm 15m",
    "plan trip next thursday 7pm 1h",
    "feed cat every day 5m",
    "monthly bills every month 30m",
    "submit form before wednesday 20m",
    "haircut sat 10am 1h",
    "stretch every weekday 10m",
    "visit parents sunday 12pm 4h",
    "read chapter tonight 25m",
    "renew passport before friday 1h",
    "water garden tomorrow 20m",
    "backup photos monday 30m",
    "team lunch friday 12pm 1h",
    "vacuum living room saturday 45m",
  ];
  it("parses at least 40 representative phrases into stable previews", () => {
    expect(phrases).toHaveLength(42);
    for (const phrase of phrases) {
      const result = parseQuickAdd(phrase, new Date("2026-12-21T12:00:00Z"));
      expect(result.title.length, phrase).toBeGreaterThan(0);
      expect(result.minutes, phrase).toBeGreaterThan(0);
    }
    expect(
      parseQuickAdd(phrases[1], new Date("2026-12-21T12:00:00Z")).minutes,
    ).toBe(20);
  });
  it("keeps non-date 'before' words in the title and parses singular/combo durations", () => {
    const now = new Date("2026-12-21T12:00:00Z");
    const lunch = parseQuickAdd("call bank before lunch 20m", now);
    expect(lunch.title).toBe("call bank before lunch");
    expect(lunch.due).toBeUndefined();
    expect(lunch.minutes).toBe(20);

    const singular = parseQuickAdd("stretch 1 minute", now);
    expect(singular.title).toBe("stretch");
    expect(singular.minutes).toBe(1);

    const singularHour = parseQuickAdd("deep work 1 hour", now);
    expect(singularHour.title).toBe("deep work");
    expect(singularHour.minutes).toBe(60);

    const combo = parseQuickAdd("gym 1h 30m", now);
    expect(combo.title).toBe("gym");
    expect(combo.minutes).toBe(90);
  });
  it("parses 'before friday 9am', 'tonight', and rejects invalid clock times", () => {
    const now = new Date("2026-12-21T12:00:00");
    const beforeTime = parseQuickAdd("call bank before friday 9am 20m", now);
    expect(beforeTime.title).toBe("call bank");
    expect(beforeTime.minutes).toBe(20);
    expect(new Date(beforeTime.due!).getHours()).toBe(9);

    const tonight = parseQuickAdd("read chapter tonight 25m", now);
    expect(tonight.title).toBe("read chapter");
    expect(tonight.minutes).toBe(25);
    expect(new Date(tonight.due!).getHours()).toBe(20);

    const badTime = parseQuickAdd("sync today 25:00 15m", now);
    expect(badTime.due).toBeUndefined();
    expect(badTime.title).toContain("25:00");

    const badPm = parseQuickAdd("sync today 14pm 15m", now);
    expect(badPm.due).toBeUndefined();
  });
  it("applies recurrence edits to one occurrence, later occurrences, or the whole series", async () => {
    const { applyOccurrenceEdit } = await import("./recurrence.js");
    const base: {
      title: string;
      recurrence: string;
      occurrenceOverrides?: Record<string, { title: string }>;
    } = { title: "Walk", recurrence: "FREQ=WEEKLY" };
    const keys = [
      "2026-12-28T09:00:00.000Z",
      "2027-01-04T09:00:00.000Z",
      "2027-01-11T09:00:00.000Z",
    ];
    expect(
      applyOccurrenceEdit(base, keys[1]!, { title: "Long walk" }, "this", keys)
        .occurrenceOverrides,
    ).toEqual({ [keys[1]!]: { title: "Long walk" } });
    expect(
      Object.keys(
        applyOccurrenceEdit(
          base,
          keys[1]!,
          { title: "Long walk" },
          "this-and-later",
          keys,
        ).occurrenceOverrides!,
      ),
    ).toEqual(keys.slice(1));
    expect(
      applyOccurrenceEdit(base, keys[1]!, { title: "Long walk" }, "all", keys)
        .title,
    ).toBe("Long walk");
  });

  it("plans 5,000 tasks without overlaps and stays responsive", () => {
    const start = new Date("2026-12-22T08:00:00.000Z");
    const end = new Date("2026-12-29T08:00:00.000Z");
    const tasks = Array.from({ length: 5000 }, (_, i) => ({
      id: `t-${i}`,
      kind: "task" as const,
      title: `Task ${i}`,
      minutes: (i % 3) * 15 + 15,
      priority: (i % 4) + 1,
      dependsOn: [],
      done: false,
      createdAt: `2026-12-20T00:${String(i % 60).padStart(2, "0")}:00.000Z`,
    }));
    const t0 = performance.now();
    const result = plan(tasks, start, end, [], {
      workStart: 8,
      workEnd: 21,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      bufferMinutes: 5,
      zone: "UTC",
    });
    const elapsedMs = performance.now() - t0;
    expect(result.scheduled.length).toBeGreaterThan(0);
    expect(result.scheduled.length + result.unscheduled.length).toBe(5000);
    expect(elapsedMs).toBeLessThan(2000);

    const ordered = [...result.scheduled].sort(
      (a, b) => a.slot.start.getTime() - b.slot.start.getTime(),
    );
    for (let i = 1; i < ordered.length; i++) {
      expect(ordered[i].slot.start.getTime()).toBeGreaterThanOrEqual(
        ordered[i - 1].slot.end.getTime() + 5 * 60000,
      );
    }
  });

  it("enforces fixed times, date-only earliest day, waiting-for-place skip, and recurring anchor", () => {
    const tz = "Europe/Berlin";
    const now = new Date("2026-12-22T10:55:00Z"); // Tue 22 Dec 11:55 Berlin
    const horizon = new Date("2027-01-12T22:59:59Z");

    const callMum = {
      ...makeTask("call mum", 30),
      fixedStart: "2026-12-23T08:00:00.000Z", // Wed 23 Dec 09:00 Berlin
      fixedEnd: "2026-12-23T08:30:00.000Z",
      locked: true,
      scheduledDate: "2026-12-23",
    };
    const dateOnly = {
      ...makeTask("apply to 3 jobs", 30),
      scheduledDate: "2026-12-23",
      preferredHours: { start: 9, end: 12 },
    };
    const placeWait = {
      ...makeTask("buy eggs", 15),
      place: "Aldi",
      waitingForPlace: true,
    };
    const gymSeries = {
      ...makeTask("gym", 30),
      fixedStart: "2026-12-28T17:00:00.000Z", // Mon 28 Dec 18:00 Berlin
      fixedEnd: "2026-12-28T17:30:00.000Z",
      locked: true,
      recurrence: "FREQ=WEEKLY;BYDAY=MO",
    };

    const expanded = expandTaskOccurrences(
      [callMum, dateOnly, placeWait, gymSeries],
      now,
      horizon,
      tz,
    );
    const result = plan(expanded, now, horizon, [], {
      workStart: 8,
      workEnd: 21,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      zone: tz,
    });

    const mumSlot = result.scheduled.find((s) => s.task.title === "call mum");
    expect(mumSlot?.slot.start.toISOString()).toBe("2026-12-23T08:00:00.000Z");

    const jobsSlot = result.scheduled.find(
      (s) => s.task.title === "apply to 3 jobs",
    );
    // Placed right after locked 09:00–09:30 call mum inside tomorrow's morning window.
    expect(jobsSlot?.slot.start.toISOString()).toBe("2026-12-23T08:30:00.000Z");

    expect(
      result.scheduled.find((s) => s.task.title === "buy eggs"),
    ).toBeUndefined();
    expect(
      result.unscheduled.find((s) => s.task.title === "buy eggs"),
    ).toBeUndefined();

    const gymSlots = result.scheduled
      .filter((s) => s.task.title === "gym")
      .map((s) => s.slot.start.toISOString())
      .sort();
    expect(gymSlots[0]).toBe("2026-12-28T17:00:00.000Z");
    expect(gymSlots[1]).toBe("2027-01-04T17:00:00.000Z");
  });

  it("expands multiple open-ended recurring tasks without scanning past the window", () => {
    const from = new Date("2026-12-21T23:00:00.000Z");
    const to = new Date("2026-12-28T23:00:00.000Z");
    const tz = "Europe/Berlin";
    const createdAt = "2026-12-22T10:55:00.000Z";
    const recurringTasks = [
      {
        ...makeTask("gym", 30),
        createdAt,
        fixedStart: "2026-12-28T17:00:00.000Z",
        fixedEnd: "2026-12-28T17:30:00.000Z",
        recurrence: "FREQ=WEEKLY;BYDAY=MO",
      },
      {
        ...makeTask("stretch", 30),
        createdAt,
        fixedStart: "2026-12-23T06:00:00.000Z",
        fixedEnd: "2026-12-23T06:30:00.000Z",
        recurrence: "FREQ=DAILY",
      },
      {
        ...makeTask("standup", 30),
        createdAt,
        fixedStart: "2026-12-23T08:30:00.000Z",
        fixedEnd: "2026-12-23T09:00:00.000Z",
        recurrence: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      },
      {
        ...makeTask("laundry", 30),
        createdAt,
        scheduledDate: "2026-12-27",
        recurrence: "FREQ=WEEKLY;INTERVAL=2;BYDAY=SU",
      },
      {
        ...makeTask("backup files", 30),
        createdAt,
        recurrence: "FREQ=MONTHLY",
      },
    ];
    const start = performance.now();
    const expanded = expandTaskOccurrences(recurringTasks, from, to, tz);
    const elapsed = performance.now() - start;
    expect(expanded.length).toBeGreaterThanOrEqual(11);
    expect(elapsed).toBeLessThan(250);
  });

  it("formats localDateKey as YYYY-MM-DD in the requested time zone", () => {
    const instant = new Date("2026-12-22T23:30:00.000Z");
    expect(localDateKey(instant, "UTC")).toBe("2026-12-22");
    expect(localDateKey(instant, "Europe/Berlin")).toBe("2026-12-23");
    expect(localDateKey(instant, "America/New_York")).toBe("2026-12-22");
  });
});

describe("overdue and undated work", () => {
  it("gives an overdue task the next free slot and puts deadlines before undated tasks", () => {
    const start = new Date("2026-12-23T08:00:00Z");
    const task = (id: string, extra = {}) => ({ ...makeTask(id, 60), id, createdAt: "2026-12-01T00:00:00Z", ...extra });
    const result = plan(
      [task("someday"), task("friday", { createdAt: "2026-12-20T00:00:00Z", deadline: "2026-12-23T12:00:00Z" }), task("late", { createdAt: "2026-12-21T00:00:00Z", deadline: "2026-12-20T12:00:00Z" })],
      start,
      new Date("2026-12-24T20:00:00Z"),
      [],
      { zone: "UTC" },
    );
    expect(result.unscheduled).toEqual([]);
    expect(result.scheduled.map((item) => item.task.id)).toEqual(["late", "friday", "someday"]);
  });
});
