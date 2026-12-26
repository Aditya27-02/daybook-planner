import { expect, test, type Page } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Everything here is made up.
const noon = new Date(2026, 11, 23, 12, 0).getTime();
const iso = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const none = { value: null, recordedAt: null };
const phone = {
  nights: [{ date: "2026-12-23", bed: iso(22, 23, 40), wake: iso(23, 6, 50) }],
  steps: { state: "on", steps: 3210, readAt: noon, since: noon - 3 * 86_400_000, allow: true, walkMinutes: 41, meters: 2360, days: [{ date: "2026-12-22", steps: 8123 }, { date: "2026-12-23", steps: 3210 }] },
  ai: { "": "ok" },
};
const ask = async (page: Page, text: string) => {
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};

test("Today shows sleep, walking and distance from the phone, and says why the rest is missing", async ({ page }) => {
  await page.clock.setFixedTime(noon);
  await fakePhone(page, {
    ...phone,
    watch: { permission: "granted", steps: none, heartRateBpm: none, exerciseMinutes: none, sleep: null, lastSyncAt: iso(23, 11, 59), samsungSends: true, sources: { steps: ["com.sec.android.app.shealth"], sleep: [], heartRate: [], exercise: [] } },
  });
  await page.goto("/");
  const card = page.getByRole("complementary", { name: "Watch summary" });
  await expect(card).toContainText("Steps: 3210 steps today, counted by this phone");
  await expect(card).toContainText("Walking: about 41 min, 2.4 km today");
  await expect(card).toContainText("Sleep: 7 h 10 min (23:40–06:50), from when you put the phone down and picked it up");
  await expect(card).toContainText("Only a watch or band can measure this. No app has shared this with Health Connect");
  await card.getByText("Steps on the days before").click();
  await expect(card).toContainText("Tue 22 Dec: 8,123");
  await page.reload();
  await expect(card).toContainText("Walking: about 41 min");

  await card.getByRole("button", { name: "Get more from my watch" }).click();
  const settings = page.getByRole("region", { name: "Watch and Android" });
  const help = settings.getByRole("group", { name: "Samsung Health sends nothing" });
  await expect(help).toContainText("Samsung Health shares only a part");
  await help.getByRole("button", { name: "Open Health Connect" }).click();
  expect(await page.evaluate(() => (window as unknown as { readPhone: () => { opened: string[] } }).readPhone().opened)).toContain("healthConnect");

  await ask(page, "how long did I sleep last night?");
  await expect(page.getByRole("log")).toContainText("You slept 7 h 10 min (23:40–06:50)");
  await ask(page, "how far did I walk today?");
  await expect(page.getByRole("log")).toContainText("You walked about 41 min, 2.4 km today");
  await ask(page, "my heart rate");
  await expect(page.getByRole("log")).toContainText("I have no heart rate from the last day");
  // The AI hears none of it.
  expect(await page.evaluate(() => JSON.stringify((window as unknown as { readPhone: () => { asked: unknown[] } }).readPhone().asked))).not.toMatch(/3210|2\.4 km|8123|heart rate from/);
});

test("A phone from another maker gets its own steps, and nothing is made up when nothing is measured", async ({ page }) => {
  await page.clock.setFixedTime(noon);
  await fakePhone(page, {
    watch: { permission: "granted", steps: none, heartRateBpm: none, exerciseMinutes: none, sleep: null, lastSyncAt: iso(23, 11, 59), samsungSends: false, sources: { steps: [], sleep: [], heartRate: [], exercise: [] } },
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 15; 2312DRA50G)", configurable: true }));
  await page.goto("/");
  const card = page.getByRole("complementary", { name: "Watch summary" });
  await expect(card).toContainText("Sleep: Unknown (no record for last night)");
  await expect(card).not.toContainText("Walking");
  await card.getByRole("button", { name: "Get more from my watch" }).click();
  const settings = page.getByRole("region", { name: "Watch and Android" });
  await expect(settings.getByRole("group", { name: "Your watch app sends too little" })).toContainText("Google Fit, Fitbit, Zepp or Mi Fitness");
  await expect(settings).not.toContainText("Open Samsung Health");
});
