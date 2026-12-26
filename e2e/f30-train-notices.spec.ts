import { expect, test, type Page } from "@playwright/test";
import { changePhone, fakePhone } from "./phone-fake.js";

// Everything here is made up.
const at = (time: string) => new Date(`2026-12-23T${time}:00`).toISOString();
const leg = (name: string, from: string, to: string, a: string, b: string) =>
  ({ mode: "SUBWAY", displayName: name, startTime: at(from), scheduledStartTime: at(from), endTime: at(to), from: { name: a }, to: { name: b } });
const news = (page: Page) => page.getByRole("region", { name: "From your phone" });
const notice = (id: string, time: string, text: string) => ({ id, app: "de.hochbahn.hvvswitch", title: "U3", text, at: Date.parse(at(time)) });

test("Travel app notices in many wordings are told correctly, and good news stays quiet", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-22T21:00:00"));
  await fakePhone(page, {
    events: [{ id: "1", title: "Dentist", begin: Date.parse(at("12:00")), end: Date.parse(at("13:00")), allDay: false, place: "Beispielweg 5, Hamburg", free: false }],
  });
  let working = true;
  let checks = 0;
  await page.route("https://api.transitous.org/**", (route) => {
    if (route.request().url().includes("/geocode")) return route.fulfill({ json: [{ type: "ADDRESS", name: "Beispielweg 5", lat: 53.6, lon: 10.02 }] });
    checks += 1;
    if (!working) return route.fulfill({ status: 503, body: "" });
    return route.fulfill({ json: { itineraries: [{ startTime: at("11:15"), endTime: at("11:50"), legs: [leg("U3", "11:20", "11:45", "Start", "Ziel")] }] } });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Hide event Dentist" })).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction("locations", "readwrite");
    tx.objectStore("locations").put({ id: "main", permission: "granted", backgroundPermission: "granted", history: [], visitStates: {}, taskAlerts: {}, places: [{ id: "h", name: "Home", lat: 53.55, lng: 10.0, radiusMeters: 150, createdAt: "2026-12-01T00:00:00.000Z" }] });
    await new Promise((resolve) => { tx.oncomplete = resolve; });
    db.close();
  });
  await page.reload();
  await page.getByRole("button", { name: "Plan the way to Dentist" }).click();
  await expect(news(page)).toContainText("U3 at 11:20");

  // Good news and a lost seat are no delay; the long delay is told in full, not as 5 minutes.
  await page.clock.setFixedTime(new Date("2026-12-23T09:00:00"));
  await changePhone(page, { signals: [
    notice("a", "08:55", "Abfahrt in 12 Min. Keine Verspätung"),
    notice("b", "08:56", "Sitzplatzreservierung storniert"),
    notice("c", "08:57", "Verspätung von 1 Std. 5 Min."),
  ] });
  await page.reload();
  await expect(news(page)).toContainText("Your U3: about 65 minutes late, says the travel app");
  await expect(news(page)).not.toContainText("about 12 minutes");
  await expect(news(page)).not.toContainText("Your U3: cancelled");

  // The timetable cannot be reached: the notices are still told, and stay after another reload.
  working = false;
  const before = checks;
  await changePhone(page, { signals: [notice("d", "08:58", "Halt Barmbek entfällt"), notice("e", "08:59", "U3 fällt heute aus")] });
  await page.reload();
  await expect(news(page)).toContainText("Your U3: does not run everywhere today, says the travel app");
  await expect(news(page)).toContainText("Your U3: cancelled, says the travel app");
  await expect.poll(() => checks).toBeGreaterThan(before);
  await page.reload();
  await expect(news(page)).toContainText("Your U3: cancelled, says the travel app");
  await expect(page.getByRole("region", { name: "Trip to Dentist" })).toContainText("U3");
});
