import { describe, expect, it } from "vitest";
import { alarmsForPhone, departureMoment, departureTown, earlyAlarm, errandWindows, makeTask, parseChatAction, parseMoneyChatText, parseOpeningHours, parsePickupDone, parseWithFallbackDetailed, pickupQuestions, readConnections, refreshTrip, tripCheckTimes, tripForSignal, tripStart, unfinishedPickups, type Task } from "./index.js";

const clock = (iso: string) => iso.slice(11, 16);
const train = (at: string, end: string, extra = {}) => ({
  startTime: `2026-12-23T${at}:00Z`,
  endTime: `2026-12-23T${end}:00Z`,
  legs: [
    { mode: "WALK", startTime: `2026-12-23T${at}:00Z`, cancelled: true },
    { mode: "REGIONAL_RAIL", displayName: "RE7", startTime: `2026-12-23T${at}:00Z`, scheduledStartTime: `2026-12-23T${at}:00Z`, from: { name: "Hamburg Hbf" }, to: { name: "Flensburg" }, ...extra },
  ],
});
const at8 = "2026-12-23T07:00:00.000Z";
const trip = { from: { label: "Hamburg Hbf", lat: 1, lng: 1 }, to: { label: "Flensburg", lat: 2, lng: 2 } };
const pickup = (over: Partial<Task> = {}): Task => ({ ...makeTask("Pick up meds", 20), fixedStart: "2026-12-22T17:40:00.000Z", fixedEnd: "2026-12-22T18:00:00.000Z", locked: true, ...over });

describe("trains for a day you leave", () => {
  it("knows which tasks are journeys", () => {
    expect(departureTown("Leave for Flensburg")).toBe("Flensburg");
    expect(departureTown("Leave for work")).toBeNull();
    expect(departureTown("Buy eggs")).toBeNull();
  });
  it("offers only trains you can reach after leaving, soonest arrival first", () => {
    const found = readConnections({ itineraries: [train("08:39", "10:41"), train("07:03", "09:00"), train("07:39", "09:41"), train("07:39", "09:41"), train("07:20", "09:20", { cancelled: true })] }, at8, clock);
    expect(found.map((f) => f.scheduled.slice(11, 16))).toEqual(["07:39", "08:39"]);
    expect(found[0].leaveAt).toBe("2026-12-23T07:34:00.000Z");
    expect(readConnections({}, at8, clock)).toEqual([]);
    expect(readConnections(null, at8, clock)).toEqual([]);
  });
  it("keeps the train you chose, and says when it is late or gone", () => {
    const [a, b] = readConnections({ itineraries: [train("07:39", "09:41"), train("08:39", "10:41")] }, at8, clock);
    const chosen = refreshTrip({ ...trip, chosen: b }, [a, b], at8);
    expect(chosen.chosen).toEqual(b);
    expect(chosen.notice).toBeUndefined();
    expect(refreshTrip(chosen, [a], at8)).toMatchObject({ chosen: a, notice: expect.stringContaining("no longer") });
    expect(refreshTrip(chosen, [], at8).chosen).toBeUndefined();
    const [late] = readConnections({ itineraries: [train("08:51", "10:53", { scheduledStartTime: "2026-12-23T08:39:00Z" })] }, at8, clock);
    const told = refreshTrip(chosen, [late], at8);
    expect(told.notice).toContain("12 minutes late");
    expect(refreshTrip(told, [a, b], at8).notice).toBeUndefined();
  });
  it("looks again an hour and a quarter of an hour before", () => {
    expect(tripCheckTimes(at8, Date.parse("2026-12-23T06:30:00Z"))).toEqual([Date.parse("2026-12-23T06:45:00Z")]);
  });
  it("offers an alarm only for a morning that is early for you", () => {
    const now = new Date(2026, 11, 22, 21).getTime();
    const leave = new Date(2026, 11, 23, 8).toISOString();
    expect(earlyAlarm(leave, "07:00", now)?.getHours()).toBe(7);
    expect(earlyAlarm(leave, "06:00", now)).toBeNull();
    expect(earlyAlarm(new Date(2026, 11, 25, 6).toISOString(), "07:00", now)).toBeNull();
  });
  it("reads a leaving time as leaving, and moves the trip it already has", () => {
    const now = new Date(2026, 11, 22, 18);
    const first = parseChatAction("I'm leaving for Flensburg tomorrow at 8:00", now);
    expect(first).toMatchObject({ type: "create-task", title: "Leave for Flensburg", locked: true, fixedStart: new Date(2026, 11, 23, 8).toISOString() });
    const known = { ...makeTask("Leave for Flensburg", 30), scheduledDate: "2026-12-23" };
    expect(parseChatAction("leave for flensburg tomorrow at 9:00", now, [], [known])).toMatchObject({ type: "move-task", taskId: known.id });
    for (const hour of [9, 18]) {
      const said = new Date(2026, 11, 22, hour);
      expect(parseChatAction("i am leaving for flensburg at 4pm", said, [], [known])).toMatchObject({ type: "move-task", fixedStart: new Date(2026, 11, 23, 16).toISOString() });
    }
    expect(parseChatAction("when should I leave for Flensburg?", now)).toMatchObject({ type: "plan-trip" });
  });
});

describe("pickups that nobody confirmed", () => {
  it("asks half an hour later, until it is done", () => {
    const task = pickup();
    const before = Date.parse("2026-12-22T18:10:00Z");
    expect(unfinishedPickups([task], before)).toEqual([]);
    expect(pickupQuestions([task], before)).toMatchObject([{ title: "Did you pick up meds?", at: "2026-12-22T18:30:00.000Z" }]);
    expect(unfinishedPickups([task], before + 3_600_000)).toEqual([task]);
    expect(pickupQuestions([{ ...task, done: true }], before)).toEqual([]);
  });
  it("finishes it from a sentence and keeps the price", () => {
    const task = pickup();
    expect(parsePickupDone("I picked up the meds for 12,50", [task])).toEqual({ type: "complete-task", taskId: task.id, spentMinor: 1250 });
    expect(parsePickupDone("picked them up", [task])).toEqual({ type: "complete-task", taskId: task.id });
    expect(parsePickupDone("got the meds, paid €8", [task])).toMatchObject({ spentMinor: 800 });
    expect(parsePickupDone("collected my meds for 7pm", [task])).toEqual({ type: "complete-task", taskId: task.id });
    expect(parsePickupDone("got the job", [task])).toBeNull();
    expect(parsePickupDone("I picked up the meds", [])).toBeNull();
  });
  it("still says to leave now when the reminder rings", () => {
    const task = pickup();
    const reminder = { id: "r", kind: "reminder" as const, title: "Leave now: Pick up meds", taskId: task.id, at: task.fixedStart!, createdAt: task.createdAt };
    expect(alarmsForPhone([reminder], [task], Date.parse("2026-12-22T17:00:00Z")).map((r) => r.title)).toEqual(["In 2 minutes: Leave now: Pick up meds", "Leave now: Pick up meds"]);
  });
});

describe("a pickup on the day you travel", () => {
  it("fits before you leave when the time is known, and not otherwise", () => {
    const now = new Date(2026, 11, 22, 21);
    const hours = parseOpeningHours("Mo-Fr 08:30-19:30");
    const leave = { ...makeTask("Leave for Flensburg", 30), fixedStart: new Date(2026, 11, 23, 16).toISOString() };
    const at = departureMoment([leave], [], "2026-12-23");
    const [window] = errandWindows({}, hours, "2026-12-23", now, at);
    expect([window.from, window.until]).toEqual([new Date(2026, 11, 23, 8, 30), new Date(2026, 11, 23, 14, 30)]);
    expect(errandWindows({}, hours, "2026-12-23", now)).toEqual([]);
    expect(errandWindows({}, hours, "2026-12-23", now, new Date(2026, 11, 23, 9))).toEqual([]);
  });
});

describe("spending said as a sentence", () => {
  it("reads the shop and the price", async () => {
    for (const [said, minor] of [
      ["I bought meds from Alsterarkaden Apotheke for 12.50", 1250],
      ["today i bought meds from Alsterarkaden Apotheke for 12,50 €", 1250],
      ["i got the meds from Alsterarkaden Apotheke, paid 8 euros", 800],
      ["I paid 12.50 at Alsterarkaden Apotheke", 1250],
    ] as const) {
      const { action } = await parseWithFallbackDetailed(said);
      expect(action, said).toMatchObject({ type: "create-money-entry", amountMinor: minor, shop: "Alsterarkaden Apotheke", currency: "EUR" });
    }
  });
  it("leaves other sentences alone", () => {
    for (const said of ["got a call from Anna for 3 hours", "bought milk", "I got an offer from Aldi", "bought tickets from Anna for 2 people"])
      expect(parseMoneyChatText(said), said).toBeNull();
  });
});

describe("warnings on a connection", () => {
  it("names tight changes and what the operator says", () => {
    const leg = (name: string, start: string, end: string, more: object = {}) => ({
      mode: "SUBWAY", displayName: name, startTime: `2026-12-23T${start}:00Z`, endTime: `2026-12-23T${end}:00Z`,
      from: { name: `${name} start` }, to: { name: `${name} end` }, ...more,
    });
    const walk = { mode: "WALK", startTime: "2026-12-23T10:10:00Z", endTime: "2026-12-23T10:12:00Z" };
    const trip = (second: string) => ({
      itineraries: [{ startTime: "2026-12-23T09:58:00Z", endTime: "2026-12-23T10:40:00Z", legs: [leg("U3", "10:00", "10:10", { alerts: [{ headerText: "Lift out of order" }] }), walk, leg("S1", second, "10:40")] }],
    });
    const read = (second: string) => readConnections(trip(second), "2026-12-23T09:00:00Z", (iso) => iso.slice(11, 16))[0].warning;
    expect(read("10:14")).toBe("Only 2 spare minutes to change at S1 start. Lift out of order");
    expect(read("10:20")).toBe("Lift out of order");
  });
});

describe("every ride of a trip, not only the first", () => {
  const clock = (iso: string) => iso.slice(11, 16);
  const t = (time: string) => `2026-12-24T${time}:00.000Z`;
  const answer = (reLate = "10:20") => ({
    itineraries: [{
      startTime: t("09:48"), endTime: t("12:30"),
      legs: [
        { mode: "WALK", startTime: t("09:48"), endTime: t("10:00") },
        { mode: "SUBURBAN", displayName: "S1", startTime: t("10:00"), endTime: t("10:10"), from: { name: "Musterplatz" }, to: { name: "Hbf" } },
        { mode: "REGIONAL_RAIL", displayName: "RE7", startTime: t(reLate), scheduledStartTime: t("10:20"), endTime: t("12:30"), from: { name: "Hbf" }, to: { name: "Flensburg" } },
      ],
    }],
  });
  const read = (late?: string) => readConnections(answer(late), t("09:00"), clock);
  const trip = { from: { label: "home", lat: 53.55, lng: 10 }, to: { label: "Flensburg", lat: 54.77, lng: 9.43 }, chosen: read()[0] };

  it("keeps the walk and the later train", () => {
    expect(read()[0]).toMatchObject({ line: "S1", walkMinutes: 12, later: [{ line: "RE7", scheduled: t("10:20"), lateMinutes: 0 }] });
  });
  it("matches a notice about the second train and says when it is late", () => {
    expect(tripForSignal({ type: "trip", line: "RE7" } as never, { a: trip }, Date.parse(t("09:30")))).toBe("a");
    expect(tripForSignal({ type: "trip", line: "RE6" } as never, { a: trip }, Date.parse(t("09:30")))).toBeUndefined();
    expect(refreshTrip(trip, read("10:35"), t("09:30")).notice).toBe("RE7 is running about 15 minutes late.");
    expect(refreshTrip(trip, read(), t("09:30")).notice).toBeUndefined();
  });
  it("starts at home unless you picked another start", () => {
    const station = { ...trip, from: { label: "Hbf", lat: 53.553, lng: 10.006 } };
    expect(tripStart(station, trip.from)).toBe(trip.from);
    expect(tripStart({ ...station, fixedFrom: true }, trip.from)).toBe(station.from);
    expect(tripStart({ from: trip.to, to: trip.from }, trip.from)).toBe(trip.to);
    expect(tripStart(station, undefined)).toBe(station.from);
  });
});
