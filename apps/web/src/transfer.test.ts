import { parseChatAction } from "@daybook/core";
import { assert, describe, expect, it } from "vitest";
import { exportIcs, importIcs, validateBackup } from "./transfer.js";

const validSettings = {
  usualBed: "23:00",
  usualWake: "07:00",
  planningStart: 8,
  planningEnd: 21,
  bufferMinutes: 10,
  weekdayHours: {},
};

const validBackup = {
  format: "daybook-backup" as const,
  version: 1 as const,
  exportedAt: "2026-12-22T08:00:00.000Z",
  tasks: [
    {
      id: "t1",
      kind: "task" as const,
      title: "Call bank",
      minutes: 20,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-22T07:00:00.000Z",
    },
  ],
  projects: [{ id: "p1", name: "Errands" }],
  events: [
    {
      id: "e1",
      kind: "event" as const,
      title: "Interview",
      start: "2026-12-23T10:00:00.000Z",
      end: "2026-12-23T11:00:00.000Z",
      createdAt: "2026-12-22T07:00:00.000Z",
    },
  ],
  habits: [
    {
      id: "h1",
      kind: "habit" as const,
      title: "Stretch",
      recurrence: "FREQ=DAILY",
      createdAt: "2026-12-22T07:00:00.000Z",
      history: [{ at: "2026-12-22T07:30:00.000Z", outcome: "complete" }],
    },
  ],
  reminders: [
    {
      id: "r1",
      kind: "reminder" as const,
      title: "Water",
      at: "2026-12-22T12:00:00.000Z",
      createdAt: "2026-12-22T07:00:00.000Z",
    },
  ],
  jobs: [
    {
      id: "j1",
      kind: "career" as const,
      company: "Acme",
      role: "Engineer",
      stage: "saved" as const,
      history: [{ stage: "saved" as const, at: "2026-12-22T07:00:00.000Z" }],
    },
  ],
  settings: validSettings,
};

describe("portable data transfer", () => {
  it("accepts a complete valid backup", () => {
    expect(validateBackup(validBackup)).toEqual({ ...validBackup, chatMemory: [] });
  });

  it.each([
    ["21:20", 21],
    ["22:30", 22],
    ["23:59", 23],
  ])("accepts a backup with a tonight task created at %s", (time, start) => {
    const now = new Date(`2026-12-22T${time}:00+01:00`);
    const action = parseChatAction("pick up parcel tonight", now, [], [], "Europe/Berlin");
    assert(action.type === "create-task");
    const task = {
      ...validBackup.tasks[0],
      title: action.title,
      preferredHours: action.preferredHours,
      scheduledDate: action.scheduledDate,
    };

    const restored = validateBackup({ ...validBackup, tasks: [task] });
    expect(restored.tasks[0].preferredHours).toEqual({ start, end: 24 });
  });

  it("round trips validated personal chat examples and rejects damaged ones", () => {
    const examples = [{ input: "bank call", title: "Call bank", minutes: 20 }];
    expect(validateBackup({ ...validBackup, chatMemory: examples }).chatMemory).toEqual(examples);
    expect(() => validateBackup({ ...validBackup, chatMemory: [{ ...examples[0], minutes: 0 }] })).toThrow("chatMemory");
    expect(() =>
      validateBackup({
        ...validBackup,
        chatMemory: [{ ...examples[0], title: "a".repeat(201) }],
      }),
    ).toThrow("chatMemory");
    expect(() =>
      validateBackup({
        ...validBackup,
        chatMemory: [{ ...examples[0], input: "p".repeat(201) }],
      }),
    ).toThrow("chatMemory");
  });

  it("rejects malformed or partial backups before restore", () => {
    expect(() => validateBackup({ version: 1, tasks: [] })).toThrow(
      "format is not supported",
    );
    expect(() =>
      validateBackup({ ...validBackup, tasks: [null] }),
    ).toThrow("tasks must be a list");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [...validBackup.tasks, { ...validBackup.tasks[0] }],
      }),
    ).toThrow("duplicate id");
    expect(() => validateBackup({ ...validBackup, settings: {} })).toThrow(
      "bed and wake times",
    );
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [{ ...validBackup.tasks[0], minutes: -5 }],
      }),
    ).toThrow("damaged task record");
    expect(() =>
      validateBackup({
        ...validBackup,
        events: [
          {
            ...validBackup.events[0],
            end: "2026-12-23T09:00:00.000Z",
          },
        ],
      }),
    ).toThrow("damaged event record");
    expect(() =>
      validateBackup({
        ...validBackup,
        habits: [{ ...validBackup.habits[0], history: "bad" }],
      }),
    ).toThrow("damaged habit record");
    expect(() =>
      validateBackup({
        ...validBackup,
        reminders: [{ ...validBackup.reminders[0], at: "not-a-date" }],
      }),
    ).toThrow("damaged reminder record");
    expect(() =>
      validateBackup({
        ...validBackup,
        jobs: [{ ...validBackup.jobs[0], stage: "unknown" }],
      }),
    ).toThrow("damaged job record");
    expect(() =>
      validateBackup({
        ...validBackup,
        exportedAt: "2027-02-31T08:00:00.000Z",
      }),
    ).toThrow("exportedAt is not a valid date");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [{ ...validBackup.tasks[0], kind: "event" }],
      }),
    ).toThrow("damaged task record");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [{ ...validBackup.tasks[0], energy: "extreme" }],
      }),
    ).toThrow("invalid energy");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            fixedStart: "2026-12-22T10:00:00.000Z",
            fixedEnd: "2026-12-22T09:00:00.000Z",
          },
        ],
      }),
    ).toThrow("invalid fixed time range");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            deadline: "2027-02-31T10:00:00.000Z",
          },
        ],
      }),
    ).toThrow("invalid deadline");
    expect(() =>
      validateBackup({
        ...validBackup,
        events: [{ ...validBackup.events[0], kind: "task" }],
      }),
    ).toThrow("damaged event record");
    expect(() =>
      validateBackup({
        ...validBackup,
        settings: { ...validSettings, actualBed: "25:99" },
      }),
    ).toThrow("actualBed time must use HH:MM");
    expect(() =>
      validateBackup({
        ...validBackup,
        settings: { ...validSettings, actualWake: "bad" },
      }),
    ).toThrow("actualWake time must use HH:MM");
    expect(() =>
      validateBackup({
        ...validBackup,
        settings: { ...validSettings, setupComplete: "yes" },
      }),
    ).toThrow("setupComplete must be a boolean");
    expect(() =>
      validateBackup({
        ...validBackup,
        settings: { ...validSettings, checkInDate: 123 },
      }),
    ).toThrow("checkInDate must be a string");
    expect(() =>
      validateBackup({
        ...validBackup,
        settings: {
          ...validSettings,
          weekdayHours: { "9": { start: 9, end: 17 } },
        },
      }),
    ).toThrow("invalid hour range");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [{ ...validBackup.tasks[0], recurrence: "FREQ=HOURLY" }],
      }),
    ).toThrow("unsupported repeat rule");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [{ ...validBackup.tasks[0], completedOccurrences: "bad" }],
      }),
    ).toThrow("damaged completedOccurrences");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrideFrom: [{ key: "2026-12-22", changes: "bad" }],
          },
        ],
      }),
    ).toThrow("damaged occurrenceOverrideFrom");
    expect(() =>
      validateBackup({
        ...validBackup,
        events: [{ ...validBackup.events[0], occurrenceOverrides: [] }],
      }),
    ).toThrow("damaged occurrenceOverrides");
    expect(() =>
      validateBackup({
        ...validBackup,
        events: [{ ...validBackup.events[0], locked: "yes" }],
      }),
    ).toThrow("invalid locked flag");
    expect(() =>
      validateBackup({
        ...validBackup,
        habits: [{ ...validBackup.habits[0], recurrence: "FREQ=SECONDLY" }],
      }),
    ).toThrow("unsupported repeat rule");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrides: {
              "2026-12-22T09:00:00.000Z": { title: 123 },
            },
          },
        ],
      }),
    ).toThrow("invalid override title");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrideFrom: [
              { key: "2026-12-22T09:00:00.000Z", changes: { minutes: 0 } },
            ],
          },
        ],
      }),
    ).toThrow("invalid override minutes");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            preferredHours: { start: 18, end: 9 },
          },
        ],
      }),
    ).toThrow("invalid preferredHours");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [{ ...validBackup.tasks[0], projectId: 42 }],
      }),
    ).toThrow("invalid projectId");
    expect(() =>
      validateBackup({
        ...validBackup,
        events: [
          {
            ...validBackup.events[0],
            occurrenceOverrides: {
              "2026-12-23T10:00:00.000Z": {
                start: "2026-12-23T12:00:00.000Z",
                end: "2026-12-23T10:00:00.000Z",
              },
            },
          },
        ],
      }),
    ).toThrow("invalid override time range");
    expect(() =>
      validateBackup({
        ...validBackup,
        events: [
          {
            ...validBackup.events[0],
            occurrenceOverrideFrom: [
              {
                key: "2026-12-23T10:00:00.000Z",
                changes: { start: "2027-02-31T10:00:00.000Z" },
              },
            ],
          },
        ],
      }),
    ).toThrow("invalid override start");
    expect(() =>
      validateBackup({
        ...validBackup,
        jobs: [{ ...validBackup.jobs[0], link: 123 }],
      }),
    ).toThrow("invalid link");
    expect(() =>
      validateBackup({
        ...validBackup,
        jobs: [{ ...validBackup.jobs[0], fit: "perfect" }],
      }),
    ).toThrow("invalid fit value");
    expect(() =>
      validateBackup({
        ...validBackup,
        jobs: [{ ...validBackup.jobs[0], deadline: "2027-02-31" }],
      }),
    ).toThrow("invalid deadline");
    expect(() =>
      validateBackup({
        ...validBackup,
        jobs: [{ ...validBackup.jobs[0], followUpDays: 0 }],
      }),
    ).toThrow("invalid followUpDays");
    expect(() =>
      validateBackup({
        ...validBackup,
        jobs: [{ ...validBackup.jobs[0], phdFollowUpDays: "7" }],
      }),
    ).toThrow("invalid phdFollowUpDays");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrides: {
              "2026-12-22T09:00:00.000Z": { dependsOn: "oops" },
            },
          },
        ],
      }),
    ).toThrow("invalid override dependsOn");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrides: {
              "2026-12-22T09:00:00.000Z": { recurrence: "FREQ=HOURLY" },
            },
          },
        ],
      }),
    ).toThrow("unsupported repeat rule");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrides: { "": { title: "Empty key" } },
          },
        ],
      }),
    ).toThrow("damaged occurrenceOverrides");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrideFrom: [
              { key: "", changes: { title: "Empty key" } },
            ],
          },
        ],
      }),
    ).toThrow("damaged occurrenceOverrideFrom");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            excludedOccurrences: [""],
          },
        ],
      }),
    ).toThrow("damaged excludedOccurrences");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            recurrence: "FREQ=WEEKLY;UNTIL=20270231T000000Z",
          },
        ],
      }),
    ).toThrow("invalid repeat UNTIL date");
    expect(() =>
      validateBackup({
        ...validBackup,
        events: [
          {
            ...validBackup.events[0],
            occurrenceOverrides: {
              "2026-12-23T10:00:00.000Z": { locked: "yes" },
            },
          },
        ],
      }),
    ).toThrow("invalid override locked flag");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrides: {
              "2026-12-22T09:00:00.000Z": { kind: "event" },
            },
          },
        ],
      }),
    ).toThrow("invalid override kind");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [
          {
            ...validBackup.tasks[0],
            occurrenceOverrides: {
              "2026-12-22T09:00:00.000Z": {
                createdAt: "2027-02-31T00:00:00.000Z",
              },
            },
          },
        ],
      }),
    ).toThrow("invalid override createdAt");
    expect(() =>
      validateBackup({
        ...validBackup,
        tasks: [{ ...validBackup.tasks[0], baseMinutes: 0 }],
      }),
    ).toThrow("invalid baseMinutes");
    expect(() =>
      validateBackup({
        ...validBackup,
        settings: {
          ...validSettings,
          learning: { paused: false, duration: "corrupt" },
        },
      }),
    ).toThrow("learning data is damaged");
  });

  it("preserves literal backslash-n, CRLF normalization, and short durations in ICS", () => {
    const task = {
      id: "t-short",
      kind: "task" as const,
      title: "Path C:\\new\r\nline 2",
      createdAt: "2027-01-01T00:00:00Z",
      minutes: 2,
      priority: 2,
      dependsOn: [],
      done: false,
      deadline: "2027-01-15T08:00:00.000Z",
      // Stray fixedEnd without fixedStart must not emit an invalid DTEND.
      fixedEnd: "2027-01-15T07:00:00.000Z",
    };
    const exported = exportIcs([task], [], "UTC");
    expect(exported).not.toContain("DTEND");
    const imported = importIcs(exported, "UTC");
    expect(imported.tasks[0].title).toBe("Path C:\\new\nline 2");
    expect(imported.tasks[0].minutes).toBe(2);
  });

  it("exports and imports recurring tasks and events with TZID and seconds", () => {
    const task = {
      id: "t1",
      kind: "task" as const,
      title: "Gym, strength",
      createdAt: "2027-01-01T00:00:00Z",
      minutes: 45,
      priority: 2,
      dependsOn: [],
      done: false,
      fixedStart: "2027-01-15T08:00:30.000Z",
      recurrence: "FREQ=WEEKLY;BYDAY=FR",
    };
    const event = {
      id: "e1",
      kind: "event" as const,
      title: "Call; team",
      createdAt: "2027-01-01T00:00:00Z",
      start: "2027-01-15T08:00:00.000Z",
      end: "2027-01-15T09:00:00.000Z",
      recurrence: "FREQ=MONTHLY;BYDAY=3FR",
    };
    const result = importIcs(exportIcs([task], [event], "Europe/Berlin"));
    expect(result.tasks[0]).toMatchObject({
      title: task.title,
      minutes: 45,
      recurrence: task.recurrence,
      fixedStart: task.fixedStart,
    });
    expect(result.events[0]).toMatchObject({
      title: event.title,
      recurrence: event.recurrence,
      start: event.start,
      end: event.end,
    });
  });

  it("handles DST overlap, floating times, all-day dates, DURATION, and VALARM", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:overlap",
      "DTSTART;TZID=Europe/Berlin:20261025T023000",
      "DTEND;TZID=Europe/Berlin:20261025T033000",
      "SUMMARY:Fall back check",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:allday",
      "DTSTART;VALUE=DATE:20261224",
      "DTEND;VALUE=DATE:20261225",
      "SUMMARY:Holiday",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:dur-alarm",
      "DTSTART:20261222T100000",
      "DURATION:PT1H30M",
      "SUMMARY:Deep work",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DURATION:PT5M",
      "TRIGGER:-PT15M",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const result = importIcs(ics, "Europe/Berlin");
    // Europe/Berlin 2026-10-25 02:30 overlap uses earlier instant (CEST +02:00).
    expect(result.events[0].start).toBe("2026-10-25T00:30:00.000Z");
    expect(result.events[0].end).toBe("2026-10-25T02:30:00.000Z");
    expect(result.events[1].start).toBe("2026-12-23T23:00:00.000Z");
    expect(result.events[1].end).toBe("2026-12-24T23:00:00.000Z");
    expect(result.tasks[0]).toMatchObject({
      title: "Deep work",
      minutes: 90,
      fixedStart: "2026-12-22T09:00:00.000Z",
    });
  });

  it("rejects broken calendar items without returning partial data", () => {
    expect(() =>
      importIcs(
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Broken\n" +
          "END:VEVENT\nEND:VCALENDAR",
      ),
    ).toThrow("missing its title or start time");
    expect(() =>
      importIcs(
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\n" +
          "DTSTART:20260231T090000Z\nSUMMARY:Bad date\n" +
          "END:VEVENT\nEND:VCALENDAR",
      ),
    ).toThrow("unreadable start time");
    expect(() =>
      importIcs(
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\n" +
          "DTSTART;TZID=Invalid/Zone:20261222T090000\nSUMMARY:Bad tz\n" +
          "END:VEVENT\nEND:VCALENDAR",
      ),
    ).toThrow("not supported");
    expect(() =>
      importIcs(
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\n" +
          "DTSTART:20261222T090000Z\nDTEND:20261222T080000Z\n" +
          "SUMMARY:Backwards\nEND:VEVENT\nEND:VCALENDAR",
      ),
    ).toThrow("invalid end time");
    expect(() =>
      importIcs(
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\n" +
          "DTSTART:20261222T090000Z\nSUMMARY:Unclosed\nEND:VCALENDAR",
      ),
    ).toThrow("unclosed event");
    expect(() =>
      importIcs(
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\n" +
          "DTSTART:20261222T090000Z\nRRULE:FREQ=HOURLY\n" +
          "SUMMARY:Hourly\nEND:VEVENT\nEND:VCALENDAR",
      ),
    ).toThrow("unsupported repeat rule");
    expect(() =>
      importIcs(
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\n" +
          "DTSTART:20261222T090000Z\nRRULE:FREQ=WEEKLY;UNTIL=20270231T000000Z\n" +
          "SUMMARY:Bad until\nEND:VEVENT\nEND:VCALENDAR",
      ),
    ).toThrow("invalid repeat UNTIL date");
    expect(() =>
      importIcs(
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\n" +
          "DTSTART:20261222T090000Z\n" +
          "RRULE:FREQ=WEEKLY;UNTIL=20270228T235959Z;UNTIL=20270231T000000Z\n" +
          "SUMMARY:Duplicate bad until\nEND:VEVENT\nEND:VCALENDAR",
      ),
    ).toThrow("invalid repeat UNTIL date");
  });

  it("uses valid X-WR-TIMEZONE for floating ICS times and ignores non-IANA values", () => {
    const validHint = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "X-WR-TIMEZONE:America/New_York",
      "BEGIN:VEVENT",
      "DTSTART:20261222T090000",
      "DTEND:20261222T100000",
      "SUMMARY:NYC call",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const nyResult = importIcs(validHint, "Europe/Berlin");
    // America/New_York in December is EST (UTC-5).
    expect(nyResult.events[0].start).toBe("2026-12-22T14:00:00.000Z");
    expect(nyResult.events[0].end).toBe("2026-12-22T15:00:00.000Z");

    const invalidHint = validHint.replace(
      "X-WR-TIMEZONE:America/New_York",
      "X-WR-TIMEZONE:W. Europe Standard Time",
    );
    const fallbackResult = importIcs(invalidHint, "Europe/Berlin");
    // Falls back to Europe/Berlin CET (UTC+1).
    expect(fallbackResult.events[0].start).toBe("2026-12-22T08:00:00.000Z");
  });

  it("imports ICS files with a leading UTF-8 BOM and WKST parameter", () => {
    const ics = [
      "\uFEFFBEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART;TZID=Europe/Berlin:20261222T090000",
      "DTEND;TZID=Europe/Berlin:20261222T093000",
      "RRULE:FREQ=WEEKLY;BYDAY=TU;WKST=MO",
      "SUMMARY:BOM weekly",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const result = importIcs(ics, "Europe/Berlin");
    expect(result.events).toHaveLength(1);
    expect(result.events[0].title).toBe("BOM weekly");
    expect(result.events[0].recurrence).toBe("FREQ=WEEKLY;BYDAY=TU;WKST=MO");
  });

  it("strips duplicate RRULE prefix on export and handles quoted colons on import", () => {
    const exported = exportIcs(
      [],
      [
        {
          id: "e-prefixed",
          kind: "event",
          title: "Team sync",
          start: "2026-12-22T09:00:00.000Z",
          end: "2026-12-22T10:00:00.000Z",
          createdAt: "2026-12-22T08:00:00.000Z",
          recurrence: "  RRULE:FREQ=WEEKLY;BYDAY=TU",
        },
      ],
      "UTC",
    );
    expect(exported).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU");
    expect(exported).not.toContain("RRULE:RRULE:");

    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      'DTSTART;X-NOTE="x;TZID=UTC;VALUE=DATE";TZID="Europe/Berlin":20261222T090000',
      'DTEND;TZID="Europe/Berlin":20261222T100000',
      'SUMMARY;ALTREP="https://example.com/a":Quoted param sync',
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const result = importIcs(ics, "UTC");
    expect(result.events[0].title).toBe("Quoted param sync");
    expect(result.events[0].start).toBe("2026-12-22T08:00:00.000Z");
    expect("recurrence" in result.events[0]).toBe(false);
  });

  it("imports multi-day DURATION without DTEND as an event instead of clamping to a task", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART:20261222T090000Z",
      "DURATION:P2D",
      "SUMMARY:Two day conference",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const result = importIcs(ics, "UTC");
    expect(result.tasks).toHaveLength(0);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      title: "Two day conference",
      start: "2026-12-22T09:00:00.000Z",
      end: "2026-12-24T09:00:00.000Z",
    });
  });
});
