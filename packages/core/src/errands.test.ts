import { describe, expect, it } from "vitest";
import { errandWindows, hoursFromWebsite, isGermanHoliday, makeTask, nextDeparture, parseChatAction, parseErrand, parseOpeningHours } from "./index.js";

const now = new Date(2026, 11, 22, 17, 30);
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

describe("understanding a pickup", () => {
  it("reads the shop, ready time, last day and trip from one message", () => {
    expect(
      parseErrand("today i bought meds from Alsterarkaden Apotheke Barbara Schneider e.K. and i can pickup from 7pm on\nbut i am going to my gf place in flensburg so i have to pickup today\ni am leaving tomorrow", now),
    ).toEqual({
      type: "plan-trip",
      destination: "Alsterarkaden Apotheke Barbara Schneider",
      title: "Pick up meds",
      readyAt: at(22, 19).toISOString(),
      byDay: "2026-12-22",
      awayOn: "2026-12-23",
      awayTo: "Flensburg",
    });
    expect(parseErrand("I can collect my parcel at Kiosk Müller from 16:00", now)).toMatchObject({ destination: "Kiosk Müller", readyAt: at(22, 16).toISOString() });
  });
  it("accepts a closing time you give yourself", () => {
    expect(parseErrand("i can pick up my order from Kiosk Müller from 5pm, it closes at 7:30pm", now)).toMatchObject({ destination: "Kiosk Müller", closesAt: "19:30" });
  });
  it("leaves reminders and other pickups alone", () => {
    expect(parseErrand("remind me to pick up meds at 18:45", now)).toBeNull();
    expect(parseErrand("pick up Anna from school at 3pm", now)).toBeNull();
    expect(parseChatAction("remind me to pick up meds at 18:45", now).type).toBe("create-task");
  });
});

describe("opening hours", () => {
  it("reads map hours and refuses to guess", () => {
    const week = parseOpeningHours("Mo-Fr 08:30-19:30; Sa 09:30-13:00, 14:00-18:00; PH off")!;
    expect(week[2]).toEqual([{ open: 510, close: 1170 }]);
    expect(week[6]).toHaveLength(2);
    expect(week[0]).toEqual([]);
    expect(parseOpeningHours("Apr-Oct Mo-Fr 10:00-18:00")).toBeNull();
  });
  it("reads a shop's website", () => {
    expect(hoursFromWebsite("<b>ÖFFNUNGSZEITEN</b> Mo – Fr<br>08:30&nbsp;– 19:30 Uhr Sa 09:30 – 18:00 Uhr So Geschlossen")).toBe("Mo-Fr 08:30-19:30; Sa 09:30-18:00; Su off");
    expect(hoursFromWebsite("Wir liefern von Montag bis Freitag ab 15.30 Uhr")).toBeNull();
  });
  it("knows holidays", () => {
    expect(isGermanHoliday(at(25, 9))).toBe(true);
    expect(isGermanHoliday(new Date(2026, 3, 3))).toBe(true);
    expect(isGermanHoliday(new Date(2026, 3, 6))).toBe(true);
    expect(isGermanHoliday(at(22, 9))).toBe(false);
  });
});

describe("choosing the time", () => {
  const hours = parseOpeningHours("Mo-Fr 08:30-19:30");
  it("fits between ready and closing, and only before you leave", () => {
    const windows = errandWindows({ readyAt: at(22, 19).toISOString() }, hours, "2026-12-23", now);
    expect(windows).toEqual([{ from: at(22, 19), until: at(22, 19, 20), closes: at(22, 19, 30) }]);
  });
  it("uses the next open day when today is too late, skipping holidays", () => {
    expect(errandWindows({}, hours, undefined, at(24, 20))[0].from).toEqual(at(28, 8, 30));
  });
  it("finds nothing when it is ready only after closing", () => {
    expect(errandWindows({ readyAt: at(22, 20).toISOString(), byDay: "2026-12-22" }, hours, undefined, now)).toEqual([]);
  });
  it("knows about a trip already in the list", () => {
    expect(nextDeparture([{ ...makeTask("Leave for Flensburg", 30), scheduledDate: "2026-12-23" }], [], now)).toBe("2026-12-23");
  });
});
