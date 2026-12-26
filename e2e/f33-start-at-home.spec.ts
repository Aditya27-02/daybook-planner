import { expect, test, type Page } from "@playwright/test";
import { changePhone, fakePhone } from "./phone-fake.js";

// Everything here is made up.
const at = (time: string) => new Date(`2026-12-24T${time}:00`).toISOString();
const ride = (mode: string, name: string, from: string, to: string, a: string, b: string, now = from) =>
  ({ mode, displayName: name, startTime: at(now), scheduledStartTime: at(from), endTime: at(to), from: { name: a }, to: { name: b } });
const putHome = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
  const saved = await new Promise<Record<string, unknown> | undefined>((resolve) => { const get = db.transaction("locations").objectStore("locations").get("main"); get.onsuccess = () => resolve(get.result); });
  const tx = db.transaction("locations", "readwrite");
  tx.objectStore("locations").put({ permission: "granted", backgroundPermission: "granted", history: [], visitStates: {}, taskAlerts: {}, ...saved, id: "main", places: [{ id: "h", name: "My home", lat: 53.55, lng: 10.0, radiusMeters: 150, createdAt: "2026-12-01T00:00:00.000Z" }] });
  await new Promise((resolve) => { tx.oncomplete = resolve; });
  db.close();
});

test("A trip moves to Home once Home is saved, shows the way from the door, and hears about the RE7", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 20, 0));
  await fakePhone(page);
  let late = false;
  let down = false;
  await page.route("https://api.transitous.org/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/geocode")) {
      const town = url.searchParams.get("text") === "Flensburg";
      return route.fulfill({ json: [{ type: "STOP", name: town ? "Flensburg" : "Hamburg Hbf", lat: town ? 54.774 : 53.553, lon: town ? 9.4365 : 10.006, modes: ["REGIONAL_RAIL"] }] });
    }
    if (down) return route.fulfill({ status: 503, body: "" });
    const re7 = ride("REGIONAL_RAIL", "RE7", "10:20", "12:30", "Hamburg Hbf", "Flensburg", late ? "10:35" : "10:20");
    const fromHome = url.searchParams.get("fromPlace")!.startsWith("53.5500,10.0000");
    return route.fulfill({ json: { itineraries: [fromHome
      ? { startTime: at("09:48"), endTime: at("12:30"), legs: [{ mode: "WALK", startTime: at("09:48"), endTime: at("10:00") }, ride("SUBURBAN", "S1", "10:00", "10:10", "Musterplatz", "Hamburg Hbf"), re7] }
      : { startTime: at("10:20"), endTime: at("12:30"), legs: [re7] }] } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByLabel("Message Daybook").fill("Leave for Flensburg tomorrow at 9:30");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("Leave for Flensburg");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  const card = page.getByRole("region", { name: "Trip to Flensburg" });
  await card.getByLabel("Where do you start?").fill("Hamburg Hbf");
  await card.getByRole("button", { name: "Find trains" }).click();
  await expect(card).toContainText("From Hamburg Hbf: RE7 at 10:20");

  // An older trip, planned before the app marked a start you picked yourself.
  await page.evaluate(() => {
    const trips = JSON.parse(localStorage.getItem("daybook.trips.v1")!) as Record<string, { fixedFrom?: boolean }>;
    for (const trip of Object.values(trips)) delete trip.fixedFrom;
    localStorage.setItem("daybook.trips.v1", JSON.stringify(trips));
  });
  await putHome(page);
  await page.reload();
  await expect(card).toContainText("From home: walk 12 min, then S1 at 10:00 from Musterplatz to Hamburg Hbf, then RE7 at 10:20");
  await expect(card.getByRole("alert")).toHaveCount(0);

  late = true;
  await page.clock.setFixedTime(new Date(2026, 11, 24, 8, 40));
  await changePhone(page, { signals: [{ id: "re7", app: "de.hafas.android.db", title: "RE7", text: "RE7 ca. 15 Min. später", at: Date.parse(at("08:39")) }] });
  await page.reload();
  await expect(page.getByRole("region", { name: "From your phone" })).toContainText("Your RE7: about 15 minutes late");
  await expect(card.getByRole("alert")).toContainText("RE7 is running about 15 minutes late.");

  // A start you pick yourself stays, also after a reload; no answer is said plainly.
  await card.getByRole("button", { name: "Change start" }).click();
  await card.getByLabel("Where do you start?").fill("Hamburg Hbf");
  await card.getByRole("button", { name: "Find trains" }).click();
  await expect(card).toContainText("From Hamburg Hbf: RE7");
  await page.reload();
  await expect(card).toContainText("From Hamburg Hbf: RE7");
  down = true;
  await card.getByRole("button", { name: "Check again" }).click();
  await expect(card.getByRole("alert").last()).toContainText("The timetable did not answer");
});
