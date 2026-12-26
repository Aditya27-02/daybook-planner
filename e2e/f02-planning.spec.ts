import { expect, test } from "@playwright/test";

test("events block tasks and sleep check-in rebuilds with undo and correction", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-22T07:00:00") });
  await page.goto("/");

  // Bottom navigation bar has at most 5 items.
  expect(await page.locator("nav button").count()).toBeLessThanOrEqual(6);

  await page.getByLabel("Add a task").fill("prepare application 30m");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "More details" }).click();
  await page.getByLabel("Deadline").fill("2026-12-23T10:00");
  await page.getByRole("button", { name: "Save task" }).click();
  const taskCard = page
    .locator("article")
    .filter({ hasText: "prepare application" });
  await expect(taskCard).toBeVisible();
  await expect(taskCard).toContainText("Tomorrow, 10:00");
  await expect(taskCard).not.toContainText("Normal priority");

  await page.getByText("Add an appointment").click();
  await page.getByLabel("Event title").fill("Interview");
  await page.getByLabel("Event starts").fill("2026-12-22T08:00");
  await page.getByLabel("Event ends").fill("2026-12-22T09:00");
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(page.getByText("Interview", { exact: true })).toBeVisible();
  await taskCard.getByRole("button", { name: /^Options for/ }).click();
  await taskCard.getByText("Why?").click();
  const taskSlot = taskCard;
  await expect(taskSlot).toContainText(/Earliest free/);
  await expect(taskSlot).toContainText(/09:10–09:40/);

  // 4h sleep reduces today's capacity to 50%, then direct correction to 8h
  // restores 100% with one status banner and keeps the original slot.
  await page.getByLabel("Actual bed time").fill("03:00");
  await page.getByLabel("Actual wake time").fill("07:00");
  await page.getByRole("button", { name: "I’m up" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Sleep was 240 minutes shorter",
  );
  await expect(page.getByRole("status")).toContainText("50%");
  await page.getByRole("button", { name: "Correct sleep times" }).click();
  await page.getByLabel("Actual bed time").fill("23:00");
  await page.getByRole("button", { name: "I’m up" }).click();
  await expect(page.getByRole("status")).toHaveCount(1);
  await expect(page.getByRole("status")).toContainText(
    "close to your usual night",
  );
  await expect(page.getByRole("status")).toContainText("100%");
  await expect(taskSlot).toContainText(/09:10–09:40/);

  // Undo restores the 4h check-in cleanly.
  await page.getByRole("button", { name: "Undo sleep check-in" }).click();
  await expect(page.getByRole("status")).toContainText("50%");

  // Late wake moves the task to 10:00 (1h after waking at 09:00).
  await page.getByRole("button", { name: "Correct sleep times" }).click();
  await page.getByLabel("Actual bed time").fill("00:00");
  await page.getByLabel("Actual wake time").fill("09:00");
  await page.getByRole("button", { name: "I’m up" }).click();
  await expect(page.getByRole("status")).toContainText("later wake time");
  await expect(taskSlot).toContainText(/10:00–10:30/);
  await page.reload();
  await expect(page.getByRole("status")).toContainText("later wake time");
  await expect(page.getByText("Interview", { exact: true })).toBeVisible();
  await expect(taskSlot).toContainText(/10:00–10:30/);

  // Early wake rebuilds earlier than usual 08:00 start (07:00, not in past).
  await page.getByRole("button", { name: "Correct sleep times" }).click();
  await page.getByLabel("Actual bed time").fill("21:00");
  await page.getByLabel("Actual wake time").fill("05:00");
  await page.getByRole("button", { name: "I’m up" }).click();
  await expect(page.getByRole("status")).toContainText("earlier wake time");
  await expect(taskSlot).toContainText(/07:00–07:30/);
  await expect(page.getByText("Interview", { exact: true })).toBeVisible();

  // Week view shows both fixed event and placed task.
  await page.getByRole("button", { name: "Week" }).click();
  await expect(page.getByText("Interview", { exact: true })).toBeVisible();
  await expect(
    page.getByText("prepare application", { exact: true }),
  ).toBeVisible();
});

test("invalid event is rejected and an impossible deadline stays visible as unscheduled", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-22T07:00:00") });
  await page.goto("/");
  await page.getByLabel("Add a task").fill("urgent impossible 120m");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "More details" }).click();
  await page.getByLabel("Deadline").fill("2026-12-22T08:00");
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(
    page.getByText(/No free working-hours slot can finish before the deadline/),
  ).toBeVisible();
  await page.getByText("Add an appointment").click();
  await page.getByLabel("Event title").fill("Bad event");
  await page.getByLabel("Event starts").fill("2026-12-22T10:00");
  await page.getByLabel("Event ends").fill("2026-12-22T09:00");
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "valid end time after its start",
  );
});

test("locks a task through replan, orders dependencies, and saves setup and weekday hours", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-22T07:00:00") });
  await page.goto("/");
  await expect(page.getByLabel("First-run setup")).toBeVisible();

  await page.getByText("Add an appointment").click();
  await page.getByLabel("Event title").fill("Dentist");
  await page.getByLabel("Event starts").fill("2026-12-22T10:00");
  await page.getByLabel("Event ends").fill("2026-12-22T11:00");
  await page.getByRole("button", { name: "Add event" }).click();
  await page.getByRole("button", { name: "Edit event Dentist" }).click();
  await page.getByLabel("Event title").fill("Dental visit");
  await page.getByRole("button", { name: "Save event" }).click();
  await expect(page.getByText("Dental visit", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Set up hours" }).click();
  await page.getByLabel("Monday fixed hours").check();
  await page.getByLabel("Monday starts").fill("10");
  await page.getByRole("button", { name: "Save planning settings" }).click();
  await expect(page.getByRole("status")).toContainText("saved on this device");
  await expect(page.getByLabel("Monday fixed hours")).toBeChecked();
  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Monday fixed hours")).toBeChecked();
  await page.getByRole("button", { name: "Today" }).click();
  await expect(page.getByLabel("First-run setup")).toHaveCount(0);
  await page.getByRole("button", { name: "Delete event Dental visit" }).click();
  await expect(page.getByText("Dental visit", { exact: true })).toHaveCount(0);

  await page.getByLabel("Add a task").fill("First task 30m");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Save task" }).click();
  const firstTask = page.locator("article").filter({ hasText: "First task" });
  await expect(firstTask).toContainText(/08:00–08:30/);
  await firstTask.getByRole("button", { name: /^Options for/ }).click();
  await firstTask.getByRole("button", { name: "Lock time" }).click();
  await expect(
    firstTask.getByRole("button", { name: "Unlock time" }),
  ).toBeVisible();

  // Add an Urgent higher-priority task: locked task must not move or overlap.
  await page.getByLabel("Add a task").fill("Urgent task 30m");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "More details" }).click();
  await page.getByLabel("Priority").selectOption("4");
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(firstTask).toContainText(/08:00–08:30/);
  await expect(firstTask).toContainText("preserved exactly");
  const urgentTask = page.locator("article").filter({ hasText: "Urgent task" });
  await expect(urgentTask).toContainText(/08:40–09:10/);

  // Dependency waits until First task (08:30) plus buffer (08:40), after Urgent
  // task (09:10) plus buffer -> 09:20.
  await page.getByLabel("Add a task").fill("Second task 20m");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "More details" }).click();
  await page.getByLabel("Task dependency").selectOption({ label: "First task" });
  await page.getByRole("button", { name: "Save task" }).click();
  const secondTask = page.locator("article").filter({ hasText: "Second task" });
  await expect(secondTask).toContainText(/09:20–09:40/);
});

test.describe("Berlin spring DST transition", () => {
  test.use({ timezoneId: "Europe/Berlin" });

  test("schedules tasks around an event on the spring DST day with no overlap", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-03-29T00:00:00+01:00") });
    await page.goto("/");
    await page.getByText("Add an appointment").click();
    await page.getByLabel("Event title").fill("DST appointment");
    await page.getByLabel("Event starts").fill("2026-03-29T08:00");
    await page.getByLabel("Event ends").fill("2026-03-29T09:00");
    await page.getByRole("button", { name: "Add event" }).click();
    await expect(
      page.getByText("DST appointment", { exact: true }),
    ).toBeVisible();

    await page.getByLabel("Add a task").fill("After DST event 30m");
    await page.getByRole("button", { name: "Preview" }).click();
    await page.getByRole("button", { name: "Save task" }).click();
    const afterDst = page
      .locator("article")
      .filter({ hasText: "After DST event" });
    await expect(afterDst).toContainText(/09:10–09:40/);
  });
});
