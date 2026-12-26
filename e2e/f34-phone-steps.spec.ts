import { expect, test, type Page } from "@playwright/test";
import { changePhone, fakePhone } from "./phone-fake.js";

// Everything here is made up.
const noon = new Date(2026, 11, 23, 12, 0).getTime();
const old = { value: 7777, recordedAt: new Date(2026, 11, 14, 9, 0).toISOString() };
const none = { value: null, recordedAt: null };
const ask = async (page: Page, text: string) => {
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};

test("The phone counts today's steps when the watch sends only an old number", async ({ page }) => {
  await page.clock.setFixedTime(noon);
  await fakePhone(page, {
    ai: { "": "ok" },
    watch: { permission: "granted", steps: old, heartRateBpm: none, exerciseMinutes: none, sleep: null, lastSyncAt: new Date(noon).toISOString() },
    steps: { state: "off", steps: null, readAt: noon, since: 0, allow: false },
  });
  await page.goto("/");
  const card = page.getByRole("complementary", { name: "Watch summary" });
  await expect(card).toContainText("Steps: none for today yet");
  await expect(page.locator("main")).not.toContainText("7777");

  // Not allowed: it says where to change that.
  await card.getByRole("button", { name: "Count steps with this phone" }).click();
  await expect(card.getByRole("alert")).toContainText("allow “Physical activity”");
  await ask(page, "how many steps today?");
  await expect(page.getByRole("log")).toContainText("I have no steps for today. On Today, tap");

  await page.evaluate(() => (window as unknown as { changePhone: (work: (phone: { steps: { allow: boolean } }) => void) => void }).changePhone((phone) => { phone.steps.allow = true; }));
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await card.getByRole("button", { name: "Count steps with this phone" }).click();
  await expect(card.getByRole("button", { name: "Count steps with this phone" })).toHaveCount(0);

  await changePhone(page, { steps: { state: "on", steps: 3210, readAt: noon, since: noon - 3 * 86_400_000, allow: true } });
  await page.reload();
  await expect(card).toContainText("Steps: 3210 steps today, counted by this phone");
  await ask(page, "how many steps today?");
  await expect(page.getByRole("log")).toContainText("You have 3210 steps today, counted by this phone.");
  // Health never reaches the AI.
  expect(await page.evaluate(() => JSON.stringify((window as unknown as { readPhone: () => { asked: unknown[] } }).readPhone().asked))).not.toMatch(/3210|7777/);
});
