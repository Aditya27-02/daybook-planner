import { describe, expect, it } from "vitest";
import { asksBody, emptyWatchHealthSnapshot, isValidWatchHealthSnapshot, mergeWatchHealthSnapshots, sendsTooLittle, sleepText, sleepToday, stepsBefore, walkingText, whyMissing, type PhoneSteps } from "./index.js";

// Made-up readings.
const zone = "Europe/Berlin";
const now = Date.parse("2026-12-24T11:00:00Z");
const night = { date: "2026-12-24", bed: "2026-12-23T22:30:00Z", wake: "2026-12-24T06:10:00Z" };
const watch = { id: "w", startTime: "2026-12-23T23:00:00Z", endTime: "2026-12-24T06:00:00Z", recordedAt: "2026-12-24T06:05:00Z" };
const phone: PhoneSteps = { state: "on", steps: 4000, readAt: now, since: 1, walkMinutes: 72, meters: 3180, days: [{ date: "2026-12-24", steps: 4000 }, { date: "2026-12-22", steps: 100 }, { date: "2026-12-23", steps: 8123 }] };

describe("body data", () => {
  it("takes the watch's sleep first, then the phone's night, never an old one", () => {
    expect(sleepText(sleepToday(watch, [night], now, zone)!, zone)).toBe("7 h (00:00–07:00), from your watch");
    expect(sleepText(sleepToday(null, [night], now, zone)!, zone)).toBe("7 h 40 min (23:30–07:10), from when you put the phone down and picked it up");
    expect(sleepToday(watch, [night], now + 86_400_000, zone)).toBeNull();
    expect(sleepToday({ ...watch, endTime: watch.startTime }, [], now, zone)).toBeNull();
  });
  it("says how long and how far you walked, only for today and only when measured", () => {
    expect(walkingText(phone, now, zone)).toBe("about 1 h 12 min, 3.2 km today, counted by this phone");
    expect(walkingText({ ...phone, meters: undefined, walkMinutes: 9 }, now, zone)).toBe("about 9 min today, counted by this phone");
    expect(walkingText({ ...phone, meters: undefined, walkMinutes: undefined }, now, zone)).toBeNull();
    expect(walkingText(phone, now + 86_400_000, zone)).toBeNull();
    expect(stepsBefore(phone, now, zone)).toEqual([{ day: "Wed 23 Dec", steps: 8123 }, { day: "Tue 22 Dec", steps: 100 }]);
  });
  it("explains what is missing, and keeps the reason when the app starts again", () => {
    const health = { ...emptyWatchHealthSnapshot("granted"), lastSyncAt: "2026-12-24T10:00:00Z", sources: { steps: ["com.sec.android.app.shealth"], heartRate: [] } };
    expect(whyMissing("steps", health)).toContain("Samsung Health shared this in the last 30 days, but nothing new");
    expect(whyMissing("heartRate", health)).toContain("Only a watch or band");
    expect(whyMissing("sleep", health)).toBeNull();
    expect(sendsTooLittle(health)).toBe(true);
    expect(sendsTooLittle({ ...health, sources: { steps: ["a"], sleep: ["a"], heartRate: ["a"], exercise: [] } })).toBe(false);
    expect(whyMissing("steps", emptyWatchHealthSnapshot("denied"))).toBeNull();
    expect(isValidWatchHealthSnapshot(health)).toBe(true);
    expect(isValidWatchHealthSnapshot({ ...health, sources: { steps: [1] } })).toBe(false);
    expect(mergeWatchHealthSnapshots(undefined, health).sources).toEqual(health.sources);
  });
  it("knows a question about the body from other sentences", () => {
    expect([asksBody("How long did I sleep last night?"), asksBody("what's my heart rate"), asksBody("how far did I walk today?")]).toEqual(["sleep", "heartRate", "walking"]);
    for (const other of ["slept 23:30 to 7:10", "remind me to sleep at 11", "how long should I sleep", "buy a heart rate monitor", "how long did I sleep this week"]) expect(asksBody(other)).toBeNull();
  });
});
