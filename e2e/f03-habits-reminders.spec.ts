import { expect, test } from "@playwright/test";

test("weekly tasks expand into visible planner occurrences", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-28T09:00:00") });
  await page.goto("/");
  await page.getByLabel("Add a task").fill("Weekly applications");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "More details" }).click();
  await page.getByLabel("Repeat task").selectOption("FREQ=WEEKLY");
  await expect(page.getByRole("button", { name: "Save task" })).toBeEnabled();
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(page.getByRole("button", { name: "Save task" })).toHaveCount(0);
  await expect(page.getByText("Weekly applications", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByText("This week", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Weekly applications", { exact: true })).toHaveCount(1);
  await page.clock.fastForward(7 * 24 * 60 * 60 * 1000);
  await page.reload();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByText("Weekly applications", { exact: true })).toHaveCount(1);
  page.once("dialog", (dialog) => dialog.accept("This occurrence only"));
  await page.getByRole("button", { name: "Edit occurrence" }).click();
  await expect(page.getByText("This occurrence only", { exact: true })).toBeVisible();
  await expect(page.getByText("Weekly applications", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Complete this occurrence" }).click();
  await expect(page.getByText("This occurrence only", { exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByText("Weekly applications", { exact: true })).toHaveCount(0);
});

test("habits keep honest history and reminders can be saved and snoozed", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-22T07:00:00") });
  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Habits", exact: true }).click();
  await page.getByLabel("New habit").fill("Walk outside");
  await page.getByRole("button", { name: "Add habit" }).click();
  await page.getByRole("button", { name: "Done today" }).click();
  await page.getByRole("button", { name: "Skip today" }).click();
  await expect(page.getByText(/1 completed.*1 skipped/)).toBeVisible();
  await expect(page.getByText(/2026/).first()).toBeVisible();

  await page.getByLabel("Reminder title").fill("Take a break");
  await page.getByLabel("Reminder time").fill("2026-12-22T08:00");
  await page.getByRole("button", { name: "Save reminder" }).click();
  await page.getByRole("button", { name: "Snooze 10 minutes" }).click();
  await expect(page.locator("article").filter({ hasText: "Take a break" })).toContainText("07:10");
  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Habits", exact: true }).click();
  await expect(page.getByText(/1 completed.*1 skipped/)).toBeVisible();
  await expect(page.getByText("Take a break")).toBeVisible();

  if (page.url().includes("127.0.0.1")) {
    await expect(page.getByRole("button", { name: "Enable Android alerts" })).toHaveCount(0);
    await expect(page.getByText(/never request permission or send alerts/)).toBeVisible();
  }
});

test("this-and-later task edits carry past the visible week window", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-28T09:00:00") });
  await page.goto("/");
  await page.getByLabel("Add a task").fill("Series task");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "More details" }).click();
  await page.getByLabel("Repeat task").selectOption("FREQ=WEEKLY");
  await page.getByRole("button", { name: "Save task" }).click();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await page.getByLabel("Repeat edit scope").selectOption("this-and-later");
  page.once("dialog", (dialog) => dialog.accept("Updated series task"));
  await page.getByRole("button", { name: "Edit occurrence" }).click();
  await expect(page.getByText("Updated series task", { exact: true })).toHaveCount(1);

  // Jump two weeks ahead (outside the original 7-day window).
  await page.clock.fastForward(14 * 24 * 60 * 60 * 1000);
  await page.reload();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByText("Updated series task", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Series task", { exact: true })).toHaveCount(0);
});

test("iPhone never requests notification permission or alerts when a reminder is due", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-22T09:00:00") });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
    });
    class FakeNotification {
      static permission = "granted";
      constructor() {
        sessionStorage.setItem(
          "iphone-notify-count",
          String(Number(sessionStorage.getItem("iphone-notify-count") ?? 0) + 1),
        );
      }
      static async requestPermission() {
        sessionStorage.setItem("iphone-permission-asked", "yes");
        return "granted";
      }
    }
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: FakeNotification,
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Habits", exact: true }).click();
  await page.getByLabel("Reminder title").fill("Quiet iPhone reminder");
  await page.getByLabel("Reminder time").fill("2026-12-22T08:00");
  await page.getByRole("button", { name: "Save reminder" }).click();
  await expect(page.getByText("Quiet iPhone reminder")).toBeVisible();
  await expect(page.getByRole("button", { name: "Enable Android alerts" })).toHaveCount(0);
  await expect(page.getByText(/never request permission or send alerts/)).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("iphone-notify-count"))).toBeNull();
  expect(await page.evaluate(() => sessionStorage.getItem("iphone-permission-asked"))).toBeNull();
});

test("habits and reminders reject invalid empty submissions with an alert", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Habits", exact: true }).click();
  await page.getByRole("button", { name: "Add habit" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter a habit name");
  await page.getByRole("button", { name: "Save reminder" }).click();
  await expect(page.getByRole("alert")).toContainText("reminder title and a valid date");
});

test("recurring events can be edited, excluded, and deleted cleanly", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-28T08:00:00") });
  await page.goto("/");
  await page.getByText("Add an appointment").click();
  await page.getByLabel("Event title").fill("Weekly appointment");
  await page.getByLabel("Event starts").fill("2026-12-28T10:00");
  await page.getByLabel("Event ends").fill("2026-12-28T11:00");
  await page.getByLabel("Repeat event").selectOption("FREQ=WEEKLY");
  await page.getByRole("button", { name: "Add event" }).click();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByText("Weekly appointment", { exact: true })).toHaveCount(1);
  page.once("dialog", (dialog) => dialog.accept("Rescheduled appointment"));
  await page.getByRole("button", { name: "Edit event occurrence" }).click();
  await expect(page.getByText("Rescheduled appointment", { exact: true })).toHaveCount(1);
  await page.reload();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByText("Rescheduled appointment", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Skip event occurrence" }).click();
  await expect(page.getByText("Rescheduled appointment", { exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByText("Weekly appointment", { exact: true })).toHaveCount(0);

  // Deleting a recurring series from Today removes future occurrences too.
  await page.clock.fastForward(7 * 24 * 60 * 60 * 1000);
  await page.reload();
  await expect(page.getByText("Weekly appointment", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Delete event Weekly appointment" }).click();
  await expect(page.getByText("Weekly appointment", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Weekly appointment", { exact: true })).toHaveCount(0);
});

test("Android alert denial leaves reminders saved and explains the fallback", async ({ page, context }) => {
  await context.grantPermissions([]);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile" });
    Object.defineProperty(window, "Notification", { configurable: true, value: { permission: "default", requestPermission: async () => "denied" } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Habits", exact: true }).click();
  await page.getByLabel("Reminder title").fill("Call pharmacy");
  await page.getByLabel("Reminder time").fill("2026-12-22T09:00");
  await page.getByRole("button", { name: "Save reminder" }).click();
  await page.getByRole("button", { name: "Enable Android alerts" }).click();
  await expect(page.getByRole("status")).toContainText("Permission denied");
  await expect(page.getByText("Call pharmacy")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Habits", exact: true }).click();
  await expect(page.getByText("Call pharmacy")).toBeVisible();
});

test("granted Android reminders fire once each across reload and re-fire after snooze", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-22T09:00:00") });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile" });
    class FakeNotification {
      static permission = "granted";
      constructor() {
        sessionStorage.setItem(
          "notification-count",
          String(Number(sessionStorage.getItem("notification-count") ?? 0) + 1),
        );
      }
      static async requestPermission() {
        return "granted";
      }
    }
    Object.defineProperty(window, "Notification", { configurable: true, value: FakeNotification });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Habits", exact: true }).click();
  await page.getByLabel("Reminder title").fill("Morning check");
  await page.getByLabel("Reminder time").fill("2026-12-22T08:00");
  await page.getByRole("button", { name: "Save reminder" }).click();
  await expect(page.getByRole("button", { name: "Save reminder" })).toBeEnabled();
  await page.getByLabel("Reminder title").fill("Second check");
  await page.getByLabel("Reminder time").fill("2026-12-22T08:30");
  await page.getByRole("button", { name: "Save reminder" }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("notification-count"))).toBe("2");
  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Habits", exact: true }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("notification-count"))).toBe("2");

  // Snooze one reminder and advance past the 10-minute snooze interval: it fires once more.
  const card = page.locator("article").filter({ hasText: "Morning check" });
  await card.getByRole("button", { name: "Snooze 10 minutes" }).click();
  await page.clock.fastForward(11 * 60 * 1000);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("notification-count"))).toBe("3");
});


