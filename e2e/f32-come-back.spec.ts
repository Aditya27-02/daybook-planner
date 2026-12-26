import { expect, test, type Page } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Everything here is made up.
const at = (day: number, time: string) => new Date(`2026-12-${day}T${time}:00`).toISOString();
const ride = (day: number, from: string, to: string) => ({
  startTime: at(day, from), endTime: at(day, to),
  legs: [{ mode: "REGIONAL_RAIL", displayName: "RE7", startTime: at(day, from), scheduledStartTime: at(day, from), endTime: at(day, to), from: { name: "Flensburg" }, to: { name: "Hamburg Hbf" } }],
});
const say = async (page: Page, text: string) => {
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};

test("The chat says when to come back for an appointment, and plans it on a tap", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 21, 0));
  await fakePhone(page);
  let working = false;
  const asked: string[] = [];
  await page.route("https://api.transitous.org/**", (route) => {
    const url = new URL(route.request().url());
    asked.push(decodeURIComponent(url.href));
    if (url.pathname.endsWith("/geocode")) {
      const text = url.searchParams.get("text")!;
      const [lat, lon] = text === "Flensburg" ? [54.774, 9.4365] : [53.549, 9.96];
      return route.fulfill({ json: [{ type: "STOP", name: text, lat, lon, modes: ["REGIONAL_RAIL"] }] });
    }
    if (!working) return route.fulfill({ status: 503, body: "" });
    return route.fulfill({ json: { itineraries: url.searchParams.get("arriveBy") === "true" ? [ride(27, "05:17", "07:30"), ride(27, "08:17", "10:30"), ride(27, "09:17", "11:30")] : [ride(26, "17:17", "19:30")] } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const log = page.getByRole("log");
  await say(page, "Sunday 12:30pm i have to go to Hotel am Musterplatz\nBeispielstraße 117, 20359 Hamburg – Germany");
  await expect(log).toContainText("Added event “Hotel am Musterplatz”");
  const question = "Now I will be in Flensburg from today on so let me know when should I come back to hamburg for this meeting Saturday night or Sunday?";
  await say(page, question);
  await expect(log).toContainText("Noted: you are in Flensburg from today. The timetable did not answer.");

  working = true;
  await say(page, question);
  await expect(log).toContainText("Come back on Sun 27 Dec; that is early enough for “Hotel am Musterplatz”");
  await expect(log).toContainText("at 08:12: RE7 at 08:17 from Flensburg to Hamburg Hbf, arriving 10:30, 2 h 0 min early.");
  await expect(log).toContainText("if it is cancelled the next one is still on time. It leaves at 09:12 and arrives 11:30.");
  await expect(log).toContainText("If you prefer the evening before");
  await expect(page.getByRole("button", { name: "Add as task" })).toHaveCount(0);
  // Only names of places go to the timetable, never what the appointment is.
  expect(asked.join(" ")).not.toContain("Hotel am Musterplatz");
  await page.getByRole("button", { name: /^Plan .*leave 08:12/ }).click();
  await expect(log).toContainText("Planned: “Leave for Hamburg”");
  await page.reload();
  await expect.poll(() => page.evaluate(() => JSON.stringify((window as unknown as { alarms?: unknown }).alarms ?? ""))).toContain("Leave now: Leave for Hamburg");
  await page.clock.setFixedTime(new Date(2026, 11, 26, 12, 0));
  await page.reload();
  await expect(page.getByRole("region", { name: "Trip to Hamburg" })).toContainText("From Flensburg: RE7 at 08:17");
});

test("Saying where you are is remembered and can be undone", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 21, 0));
  await page.route("https://api.transitous.org/**", (route) => route.fulfill({ json: route.request().url().includes("Nirgendwo") ? [] : [{ type: "STOP", name: "Kiel Hbf", lat: 54.31, lon: 10.13, modes: ["REGIONAL_RAIL"] }] }));
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "I am in Kiel until Sunday");
  await expect(page.getByRole("log")).toContainText("Noted: you are in Kiel until Sun 27 Dec. Trips start there now, not at home.");
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  expect(await page.evaluate(() => localStorage.getItem("daybook.stay.v1"))).toContain("Kiel");
  await page.getByRole("button", { name: "Undo where I am" }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("daybook.stay.v1"))).toBeNull();
  await say(page, "I am in Nirgendwo now");
  await expect(page.getByRole("log")).toContainText("I could not find “Nirgendwo” in the timetable");
});
