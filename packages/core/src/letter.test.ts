import { describe, expect, it } from "vitest";
import { extractEventWindowFromText, findAddress, findRole, findSender, jobKindFor, parseEmailToProposals, parseWithFallbackDetailed, tidyScreenText } from "./index.js";

// Everything here is made up.
const now = new Date("2026-12-23T20:00:00");
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const picture = [
  "E", "to me v", "Translating...", "X", "Sehr geehrter Herr Muster,",
  "vielen Dank für Ihr Interesse an einer Tätigkeit in", "unserem Housekeeping-Team.",
  "Gerne können Sie diesen Sonntag um 12:30 Uhr zu einem persönlichen", "Gespräch bei uns vorbeikommen.",
  "Wir suchen Unterstützung freitags und", "sonntags jeweils von 12:00 bis 16:00 Uhr.",
  "Mit freundlichen Grüßen", "Herr B. Beispiel", "Executive Management Assistant", "Hotel am Musterplatz",
  "T: +49 40 000 000 00", "W: www.hotel.example", "Firmenanschrift", "Muster Hotelbetriebsgesellschaft mbH",
  "Beispielstraße 117, 20359 Hamburg – Germany",
].join("\n");

describe("a picture of a mail", () => {
  it("becomes an interview with day, place, company and job", () => {
    const text = tidyScreenText(picture);
    expect(text.startsWith("Sehr geehrter")).toBe(true);
    const { proposals } = parseEmailToProposals({ subject: findSender(text)!, body: text }, [], now);
    expect(proposals[0]).toMatchObject({
      kind: "job-update", stage: "interview", company: "Hotel am Musterplatz", role: "Housekeeping",
      interviewAt: new Date(2026, 11, 27, 12, 30).toISOString(), place: "Beispielstraße 117, 20359 Hamburg",
      note: expect.stringContaining("company’s own address"),
    });
  });
  it("does not make an interview out of other talks", () => {
    const { proposals } = parseEmailToProposals({ subject: "Ihre Bank", body: "Gerne laden wir Sie zu einem persönlichen Gespräch über Ihr Konto ein." }, [], now);
    expect(proposals.filter((one) => one.kind === "job-update" && one.stage !== "interview")).toEqual([]);
    expect(parseEmailToProposals({ subject: "Kurs", body: "Der Kurs ist sonntags von 12:00 bis 16:00 Uhr." }, [], now).proposals).toEqual([]);
  });
});

describe("days and addresses", () => {
  it.each([
    ["diesen Sonntag um 12:30 Uhr", 27, 12, 30], ["am Mittwoch um 9 Uhr", 30, 9, 0], ["morgen um 10:15 Uhr", 24, 10, 15],
    ["on Monday at 2:30 pm", 28, 14, 30], ["heute um 21 Uhr", 23, 21, 0],
  ])("reads “%s”", (text, day, hour, minute) => {
    expect(extractEventWindowFromText(text, now)?.start).toBe(new Date(2026, 11, day as number, hour as number, minute as number).toISOString());
  });
  it("prefers the place of the talk to the company's own address", () => {
    expect(findAddress("Firmenanschrift\nAmtsweg 1, 20095 Hamburg\nHotelanschrift\nSeeweg 22a\n24103 Kiel")).toMatchObject({ text: "Seeweg 22a, 24103 Kiel", companyOnly: false });
    expect(findAddress("Tel 040 12345 Hamburg")).toBeNull();
  });
  it("knows the job", () => {
    expect(findRole("Ihre Bewerbung als Data Analyst (m/w/d) bei uns")).toBe("Data Analyst");
    expect([jobKindFor("Housekeeping"), jobKindFor("Data Analyst"), jobKindFor("PhD position")]).toEqual(["casual", "career", "phd"]);
  });
});

describe("going somewhere, typed with an address", () => {
  const read = async (text: string) => (await parseWithFallbackDetailed(text, undefined, now, [], [], zone)).action;
  it("is an appointment there, without the AI", async () => {
    expect(await read("Sunday 12:30pm i have to go to Hotel am Musterplatz\nMuster Hotelbetriebsgesellschaft mbH\nBeispielstraße 117, 20359 Hamburg – Germany")).toEqual({
      type: "create-event", title: "Hotel am Musterplatz", place: "Beispielstraße 117, 20359 Hamburg",
      start: new Date(2026, 11, 27, 12, 30).toISOString(), end: new Date(2026, 11, 27, 13, 30).toISOString(),
    });
    expect(await read("dentist tomorrow at 9 at Seeweg 22, 24103 Kiel")).toMatchObject({ type: "create-event", place: "Seeweg 22, 24103 Kiel", start: new Date(2026, 11, 24, 9).toISOString() });
  });
});
