import { describe, expect, it } from "vitest";
import { findWeatherMoves, makeTask, parseChatAction, parseOutingIntent, pickTrip, readHourlyWeather, sortUpload } from "./index.js";

const now = new Date(2026, 11, 22, 16, 0);

describe("sorting uploads", () => {
  it("recognises bills and pharmacies", () => {
    expect(sortUpload("ALDI SÜD\nEier 2,49\nSUMME EUR 7,00\n22.12.2026")).toEqual({ bill: true, pharmacy: false });
    expect(sortUpload("Bären-Apotheke\nIbuprofen 5,97\nSumme 5,97")).toEqual({ bill: true, pharmacy: true });
  });
  it("does not log a letter or a date as spending", () => {
    expect(sortUpload("Dear Reader, your interview is on 23.12.2026 at 10:00.").bill).toBe(false);
    expect(sortUpload("Tickets cost 12,00 at the door. See you there!").bill).toBe(false);
  });
});

describe("leaving on time", () => {
  it("understands where and when", () => {
    expect(parseOutingIntent("When should I leave for Ehrenfeld Apotheke by 18:45?", now)).toEqual({
      type: "plan-trip",
      destination: "Ehrenfeld Apotheke",
      title: "Go to Ehrenfeld Apotheke",
      arriveBy: new Date(2026, 11, 22, 18, 45).toISOString(),
    });
    expect(parseOutingIntent("i have to go to pickup meds now", now)).toEqual({
      type: "plan-trip",
      destination: "Apotheke",
      title: "Pick up meds",
    });
    expect(parseOutingIntent("remind me when to leave for the station tomorrow at 9 am", now)).toMatchObject({
      destination: "station",
      arriveBy: new Date(2026, 11, 23, 9, 0).toISOString(),
    });
  });
  it("leaves ordinary reminders alone", () => {
    expect(parseOutingIntent("remind me to pick up meds at 18:45", now)).toBeNull();
    expect(parseChatAction("remind me to pick up meds at 18:45", now).type).toBe("create-task");
    expect(parseOutingIntent("write weather app", now)).toBeNull();
  });

  const trip = (start: string, end: string, extra = {}) => ({
    startTime: `2026-12-22T${start}:00Z`,
    endTime: `2026-12-22T${end}:00Z`,
    legs: [
      { mode: "WALK" },
      { mode: "SUBURBAN", displayName: "S19", startTime: `2026-12-22T${start}:00Z`, from: { name: "A" }, to: { name: "B" }, ...extra },
    ],
  });
  const at = new Date("2026-12-22T16:00:00Z");
  const clock = (iso: string) => iso.slice(11, 16);

  it("takes the latest connection that is on time and not cancelled", () => {
    const itineraries = [trip("16:20", "16:40"), trip("16:40", "17:00"), trip("16:50", "17:10"), trip("16:45", "17:01", { cancelled: true })];
    const plan = pickTrip({ itineraries }, "2026-12-22T17:05:00Z", at, clock)!;
    expect(clock(plan.leaveAt)).toBe("16:35");
    expect(plan.steps).toBe("S19 at 16:40 from A to B");
    expect(pickTrip({ itineraries }, "2026-12-22T16:10:00Z", at, clock)).toBeNull();
  });
});

describe("weather", () => {
  const start = new Date(2026, 11, 22, 17, 0);
  const hour = (h: number) => new Date(2026, 11, 22, h, 0).getTime() / 1000;
  const forecast = (rainy: number[]) =>
    readHourlyWeather({
      hourly: {
        time: [16, 17, 18, 19, 20].map(hour),
        precipitation_probability: [16, 17, 18, 19, 20].map((h) => (rainy.includes(h) ? 90 : 0)),
        precipitation: [16, 17, 18, 19, 20].map((h) => (rainy.includes(h) ? 2 : 0)),
        weather_code: [0, 0, 0, 0, 0],
        wind_gusts_10m: [0, 0, 0, 0, 0],
      },
    });
  const plan = (title: string) => [
    { task: makeTask(title, 30), slot: { start, end: new Date(start.getTime() + 30 * 60_000) } },
  ];
  it("moves only outdoor tasks, and only to a dry hour", () => {
    expect(findWeatherMoves(plan("Go for a run"), forecast([17, 18]), now)).toMatchObject([
      { reason: "rain", start: new Date(2026, 11, 22, 19, 0).toISOString() },
    ]);
    expect(findWeatherMoves(plan("Go for a run"), forecast([]), now)).toEqual([]);
    expect(findWeatherMoves(plan("Run the tests"), forecast([17]), now)).toEqual([]);
    expect(findWeatherMoves(plan("Go for a run"), forecast([16, 17, 18, 19, 20]), now)[0].start).toBeUndefined();
  });
});
