import { describe, expect, it } from "vitest";
import {
  computeWatchEnergyHint,
  reminderAlarmId,
  decideWatchSleepReplan,
  emptyWatchHealthSnapshot,
  filterRemindersForReschedule,
  formatDataAge,
  isValidWatchHealthSnapshot,
  mergeWatchHealthSnapshots,
  planAndroidNotificationAlarm,
  shouldShowMorningCheckIn,
} from "./watch.js";

describe("watch health decision logic", () => {
  const nowMs = Date.parse("2026-12-22T09:00:00.000Z");

  it("validates snapshots and rejects negative or fake-zero corrupt metrics", () => {
    const valid = emptyWatchHealthSnapshot("granted");
    expect(isValidWatchHealthSnapshot(valid)).toBe(true);
    expect(
      isValidWatchHealthSnapshot({
        ...valid,
        heartRateBpm: { value: 5, recordedAt: "2026-12-22T08:00:00.000Z" },
      }),
    ).toBe(false);
    expect(
      isValidWatchHealthSnapshot({
        ...valid,
        sleep: {
          id: "bad",
          startTime: "2026-12-22T07:00:00.000Z",
          endTime: "2026-12-22T06:00:00.000Z",
          recordedAt: "2026-12-22T07:00:00.000Z",
        },
      }),
    ).toBe(false);
  });

  it("shows missing timestamps as unknown and marks stale readings clearly", () => {
    expect(formatDataAge(null, nowMs)).toEqual({
      label: "Unknown (no reading yet)",
      minutes: null,
      stale: true,
    });
    expect(formatDataAge("2026-12-22T08:40:00.000Z", nowMs)).toMatchObject({
      label: "20m ago",
      minutes: 20,
      stale: false,
    });
    expect(formatDataAge("2026-12-22T01:00:00.000Z", nowMs)).toMatchObject({
      label: "8h ago (stale)",
      stale: true,
    });
  });

  it("replans from watch sleep once, lets manual check-in win, and ignores late duplicates", () => {
    const sleep = {
      id: "sleep-2026-12-22",
      startTime: "2026-12-22T00:00:00.000Z",
      endTime: "2026-12-22T05:00:00.000Z",
      recordedAt: "2026-12-22T05:10:00.000Z",
    };

    const first = decideWatchSleepReplan({
      sleep,
      todayKey: "2026-12-22",
      timeZone: "UTC",
      nowMs,
    });
    expect(first).toMatchObject({
      action: "replan",
      source: "watch",
      actualBed: "00:00",
      actualWake: "05:00",
    });

    // Late sync of the same record never replans twice.
    const dup = decideWatchSleepReplan({
      sleep,
      existingCheckInDate: "2026-12-22",
      existingCheckInSource: "watch",
      appliedWatchSleepId: sleep.id,
      todayKey: "2026-12-22",
      timeZone: "UTC",
      nowMs,
    });
    expect(dup.action).toBe("ignore");

    // Manual check-in always wins.
    const manual = decideWatchSleepReplan({
      sleep: { ...sleep, id: "sleep-newer" },
      existingCheckInDate: "2026-12-22",
      existingCheckInSource: "manual",
      todayKey: "2026-12-22",
      timeZone: "UTC",
      nowMs,
    });
    expect(manual.action).toBe("ignore");
    expect(manual.reason).toMatch(/manual/i);

    // Earlier-day sleep record does not overwrite today's plan.
    const oldSleep = decideWatchSleepReplan({
      sleep: {
        id: "sleep-yesterday",
        startTime: "2026-12-20T23:00:00.000Z",
        endTime: "2026-12-21T07:00:00.000Z",
        recordedAt: "2026-12-21T07:05:00.000Z",
      },
      todayKey: "2026-12-22",
      timeZone: "UTC",
      nowMs,
    });
    expect(oldSleep.action).toBe("ignore");
  });

  it("shows morning check-in only when no manual or watch sleep exists for today", () => {
    expect(
      shouldShowMorningCheckIn({
        checkInDate: undefined,
        todayKey: "2026-12-22",
        watchSleepAppliedToday: false,
      }),
    ).toBe(true);
    expect(
      shouldShowMorningCheckIn({
        checkInDate: undefined,
        todayKey: "2026-12-22",
        watchSleepAppliedToday: true,
      }),
    ).toBe(false);
    expect(
      shouldShowMorningCheckIn({
        checkInDate: "2026-12-22",
        todayKey: "2026-12-22",
        watchSleepAppliedToday: false,
      }),
    ).toBe(false);
  });

  it("computes gentle non-medical energy hints and keeps missing data unknown", () => {
    const missing = computeWatchEnergyHint({
      health: emptyWatchHealthSnapshot("unknown"),
      usualSleepMinutes: 480,
      nowMs,
    });
    expect(missing.energyLevel).toBe("unknown");
    expect(missing.preferLightTasks).toBe(false);
    expect(missing.capacityHint).toBe(1);

    const shortSleep = computeWatchEnergyHint({
      health: {
        ...emptyWatchHealthSnapshot("granted"),
        sleep: {
          id: "s1",
          startTime: "2026-12-22T01:00:00.000Z",
          endTime: "2026-12-22T06:00:00.000Z",
          recordedAt: "2026-12-22T06:05:00.000Z",
        },
        lastSyncAt: "2026-12-22T06:05:00.000Z",
      },
      usualSleepMinutes: 480,
      nowMs,
    });
    expect(shortSleep.energyLevel).toBe("low");
    expect(shortSleep.preferLightTasks).toBe(true);
    expect(shortSleep.capacityHint).toBeGreaterThanOrEqual(0.75);
    expect(shortSleep.reason).toMatch(/never medical advice/i);
  });

  it("merges incremental snapshots and clears readings honestly when denied/revoked", () => {
    const prev = {
      ...emptyWatchHealthSnapshot("granted"),
      steps: { value: 4200, recordedAt: "2026-12-22T08:00:00.000Z" },
      lastChangesTokens: { steps: "tok-1" },
      lastSyncAt: "2026-12-22T08:00:00.000Z",
    };
    const merged = mergeWatchHealthSnapshots(prev, {
      ...emptyWatchHealthSnapshot("granted"),
      heartRateBpm: { value: 64, recordedAt: "2026-12-22T08:30:00.000Z" },
      lastChangesTokens: { heartRate: "tok-2" },
      lastSyncAt: "2026-12-22T08:30:00.000Z",
    });
    expect(merged.steps.value).toBe(4200);
    expect(merged.heartRateBpm.value).toBe(64);
    expect(merged.lastChangesTokens).toEqual({
      steps: "tok-1",
      heartRate: "tok-2",
    });

    const revoked = mergeWatchHealthSnapshots(
      merged,
      emptyWatchHealthSnapshot("denied"),
    );
    expect(revoked.permission).toBe("denied");
    expect(revoked.steps.value).toBeNull();
    expect(revoked.heartRateBpm.value).toBeNull();
  });

  it("plans exact alarms with inexact fallback and filters future reminders for reboot reschedule", () => {
    expect(
      planAndroidNotificationAlarm({
        id: 7,
        title: "Call mum",
        triggerAtMs: nowMs + 60_000,
        canScheduleExact: true,
        nowMs,
      }).mode,
    ).toBe("exact");
    const fallback = planAndroidNotificationAlarm({
      id: 7,
      title: "Call mum",
      triggerAtMs: nowMs + 60_000,
      canScheduleExact: false,
      nowMs,
    });
    expect(fallback.mode).toBe("inexact");
    expect(fallback.reason).toMatch(/fallback/i);

    const rescheduled = filterRemindersForReschedule(
      [
        {
          id: "past",
          title: "Old",
          at: "2026-12-22T08:00:00.000Z",
        },
        {
          id: "done",
          title: "Alerted",
          at: "2026-12-22T10:00:00.000Z",
          notifiedAt: "2026-12-22T08:50:00.000Z",
        },
        {
          id: "future",
          title: "Interview prep",
          at: "2026-12-22T11:00:00.000Z",
        },
      ],
      nowMs,
    );
    expect(rescheduled).toHaveLength(1);
    expect(rescheduled[0].title).toBe("Interview prep");
    expect(rescheduled[0].id).toBe(reminderAlarmId("future", rescheduled[0].triggerAtMs));
  });
});
