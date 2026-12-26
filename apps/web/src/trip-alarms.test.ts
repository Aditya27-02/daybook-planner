import { describe, expect, it, vi } from "vitest";
import { makeTask, type SavedTrip } from "@daybook/core";
import { syncRemindersToAndroid, tripAlarms, type DaybookNativeBridge } from "./android-bridge.js";

const now = Date.parse("2026-12-23T12:00:00Z");
const task = { ...makeTask("Leave for Flensburg", 30), fixedStart: "2026-12-23T15:00:00.000Z" };
const trip: SavedTrip = {
  from: { label: "Hamburg Hbf", lat: 53.552383, lng: 10.007493 },
  to: { label: "Flensburg", lat: 54.774, lng: 9.436 },
  chosen: { leaveAt: "2026-12-23T15:34:00.000Z", arriveAt: "2026-12-23T17:41:00.000Z", steps: "RE7", line: "RE7 (2)", scheduled: "2026-12-23T15:39:00.000Z", lateMinutes: 0, live: false },
};

describe("what the phone does with the app closed", () => {
  it("checks the train an hour and 15 minutes before, sending only the journey", () => {
    const alarms = tripAlarms({ [task.id]: trip }, [task], now, true);
    expect(alarms.map((a) => new Date(a.triggerAtMs).toISOString().slice(11, 16))).toEqual(["14:00", "14:45"]);
    const payload = JSON.parse(alarms[1].payload);
    expect(payload).toMatchObject({ line: "RE7 (2)", last: true, ring: true });
    expect(payload.url).toMatch(/^https:\/\/api\.transitous\.org\//);
    expect(payload.url).not.toMatch(/Leave|Daybook/);
    expect(new Set(alarms.map((a) => a.id)).size).toBe(2);
  });
  it("stops checking once the trip is done, or you leave after that train", () => {
    expect(tripAlarms({ [task.id]: trip }, [{ ...task, done: true }], now, true)).toEqual([]);
    expect(tripAlarms({ [task.id]: trip }, [{ ...task, fixedStart: "2026-12-23T16:00:00.000Z" }], now, true)).toEqual([]);
    expect(tripAlarms({}, [task], now, true)).toEqual([]);
  });
  it("rings only for reminders to leave, and only when that is on", async () => {
    const sync = vi.fn().mockResolvedValue({ scheduledCount: 2, mode: "exact" });
    const bridge = { syncScheduledReminders: sync } as unknown as DaybookNativeBridge;
    const reminder = (title: string) => ({ id: title, kind: "reminder" as const, title, at: task.fixedStart, createdAt: task.fixedStart });
    const both = [reminder("Leave for Flensburg"), reminder("Leave a review")];
    await syncRemindersToAndroid(bridge, both, now, [], [], true);
    expect(sync.mock.calls[0][0].reminders.map((r: { kind?: string }) => r.kind)).toEqual(["leave", undefined]);
    await syncRemindersToAndroid(bridge, both, now);
    expect(sync.mock.calls[1][0].reminders.every((r: { kind?: string }) => !r.kind)).toBe(true);
  });
});
