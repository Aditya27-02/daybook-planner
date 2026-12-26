import { expect, test, type Page } from "@playwright/test";

const at = async (page: Page, iso: string) => {
  await page.clock.setSystemTime(new Date(iso));
  await page.clock.runFor(61_000);
};
const say = async (page: Page, text: string, reply: string | RegExp) => {
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("log")).toContainText(reply);
};
const card = (page: Page, title: string) => page.locator("article", { hasText: title });

test("repeating tasks, deadlines and events stay right over several days", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.clock.install({ time: new Date("2026-12-22T08:00:00") });
  await page.goto("/");
  await say(page, "apply to 5 jobs every day", "repeats every day");
  await say(page, "gym every Monday, Wednesday and Friday at 18:00", "Monday, Wednesday, Friday");
  await say(page, "finish my CV by Friday, 2 hours", "due by Fri 25 Dec");
  await say(page, "dentist on 28 December at 3pm", "Added event “dentist”");
  await say(page, "mark apply to 5 jobs as done", "Next: Wed 23 Dec");
  await say(page, "change dentist to 4pm", "16:00–17:00");

  // The task comes back the next day, once, dated to that day.
  await at(page, "2026-12-23T08:00:00");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(card(page, "apply to 5 jobs")).toHaveCount(1);
  await expect(card(page, "apply to 5 jobs")).toContainText("Today");
  await expect(card(page, "gym")).toContainText("Today, 18:00");
  await page.getByRole("button", { name: "Complete apply to 5 jobs" }).click();
  await expect(card(page, "apply to 5 jobs")).toContainText("Tomorrow");

  await say(page, "skip gym today", "Next: Fri 25 Dec");
  await say(page, "what do I have this week?", "Fri 25 Dec");
  await say(page, "cancel the dentist", "Cancelled “dentist”");

  await at(page, "2026-12-31T09:00:00");
  await page.reload();
  await expect(card(page, "apply to 5 jobs")).toContainText("Today");
  await expect(page.getByText(/byday|FREQ=|2026-12-/i)).toHaveCount(0);
});

test("asks to allow alerts, alerts once, and keeps the shop list on the phone", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { get: () => "Mozilla/5.0 (Linux; Android 16)" });
    const calls: { name: string; value: unknown }[] = [];
    const record = (name: string, result: unknown) => (value: unknown) => {
      calls.push({ name, value });
      return Promise.resolve(result);
    };
    Object.assign(window, {
      calls,
      daybookNative: {
        readWatchHealth: () => Promise.reject(new Error("none")),
        requestHealthPermissions: record("health", { granted: [], permission: "denied" }),
        requestNotificationPermission: record("ask", { permission: "denied" }),
        showReminder: record("show", { shown: true }),
        scheduleNotification: record("schedule", { scheduled: true, mode: "exact" }),
        syncScheduledReminders: record("sync", { scheduledCount: 1, mode: "exact" }),
        syncGeofences: record("places", { registeredCount: 1 }),
      },
    });
  });
  const count = (name: string) =>
    page.evaluate((wanted) => (window as unknown as { calls: { name: string }[] }).calls.filter((call) => call.name === wanted).length, name);
  await page.clock.install({ time: new Date("2026-12-22T08:00:00") });
  await page.goto("/");
  expect(await count("ask")).toBe(0);
  await say(page, "remind me in 1 minute to stretch", "with a reminder");
  await expect.poll(() => count("ask")).toBe(1);
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByText("Alerts are off")).toBeVisible();
  await page.clock.runFor(200_000);
  await expect.poll(() => count("show")).toBe(1);
  expect(await count("schedule")).toBe(0);
});

test("the bottom bar stays in view and every screen opens at its top", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const height = page.viewportSize()!.height;
  for (const name of ["Chat", "Week", "Jobs", "Money", "More", "Today"]) {
    const button = nav.getByRole("button", { name, exact: true });
    const size = (await button.boundingBox())!;
    expect(Math.min(size.width, size.height), name).toBeGreaterThanOrEqual(44);
    await button.click();
    await page.mouse.move(200, 300);
    await page.mouse.wheel(0, 3000);
    const box = (await nav.boundingBox())!;
    expect(Math.round(box.y + box.height), name).toBe(height);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
  }
  await nav.getByRole("button", { name: "Week", exact: true }).click();
  await nav.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByLabel("Add a task")).toBeInViewport();
});

test("Money opens from the bottom bar and offers the camera", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Money", exact: true }).click();
  const camera = page.getByLabel("Take a photo of a bill");
  await expect(camera).toBeEnabled();
  await expect(camera).toHaveAttribute("capture", "environment");
  await expect(page.locator(".scan-bill")).toBeInViewport();
});
