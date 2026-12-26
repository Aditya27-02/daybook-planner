import { expect, test, type Page } from "@playwright/test";

// The mountain on Today and the ring under Habits. Everything is made up.
test.use({ timezoneId: "Europe/Berlin" });
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name, exact: true }).click();
const habits = async (page: Page) => {
  await nav(page, "More");
  await page.getByRole("button", { name: /^Habits/ }).click();
};
const open = async (page: Page, at = "2026-12-24T09:00:00+01:00") => {
  await page.clock.install({ time: new Date(at) });
  await page.goto("/");
};

test("Finished tasks and habits lead up the mountain", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept(dialog.defaultValue()));
  await open(page);
  const climb = page.getByRole("region", { name: "Climb to the hut" });
  await expect(climb).toContainText("Nothing to tick off today");
  await page.getByLabel("Add a task").fill("buy milk today");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByLabel("Task title")).toHaveValue("buy milk");
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(climb).toContainText("0 of 1 done today");
  await habits(page);
  await page.getByRole("button", { name: "Drink water, 8 glasses" }).click();
  await nav(page, "Today");
  await expect(climb).toContainText("0 of 2 done today");
  await page.getByRole("button", { name: "Complete buy milk" }).click();
  await expect(climb).toContainText("1 of 2 done today");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(climb).toContainText("0 of 2 done today");
  await page.getByRole("button", { name: "Complete buy milk" }).click();
  await page.getByRole("button", { name: /1 habit still open/ }).click();
  await page.getByRole("button", { name: "Done today" }).click();
  await nav(page, "Today");
  await expect(climb).toContainText("You made it to the hut");
  await expect(climb).toContainText("All 2 things are done");
  await page.reload();
  await expect(climb).toContainText("All 2 things are done");
  // A new day starts at the tent again.
  await page.clock.setFixedTime(new Date("2026-12-25T09:00:00+01:00"));
  await page.reload();
  await expect(climb).toContainText("0 of 1 done today");
});

test("A habit fills its piece of the ring, keeps its row, and can be undone and deleted", async ({ page }) => {
  await open(page, "2026-12-23T09:00:00+01:00");
  await habits(page);
  await page.getByLabel("New habit").fill("Push-ups");
  await page.getByLabel("How much").fill("-3");
  await page.getByRole("button", { name: "Add habit" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter how much as a number");
  await page.getByLabel("How much").fill("20");
  await page.getByLabel("Of what").fill("reps");
  await page.getByRole("button", { name: "Add habit" }).click();
  const middle = page.locator(".habit-middle");
  await expect(middle).toContainText("0of 20 reps");
  await page.getByRole("button", { name: "Add 10 reps to Push-ups" }).click();
  await expect(middle).toContainText("10of 20 reps");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(middle).toContainText("0of 20 reps");
  await page.getByRole("button", { name: "Done today" }).click();
  await expect(middle).toContainText("20of 20 reps");
  await expect(page.getByText("1 day in a row")).toBeVisible();

  await page.clock.setFixedTime(new Date("2026-12-24T09:00:00+01:00"));
  await page.reload();
  await habits(page);
  await expect(middle).toContainText("0of 20 reps");
  await expect(page.getByRole("listitem", { name: "Wednesday: done" })).toBeVisible();
  await expect(page.getByRole("listitem", { name: "Thursday: open" })).toBeVisible();
  await page.getByRole("button", { name: "Add 10 reps to Push-ups" }).click();
  await page.getByRole("button", { name: "Add 10 reps to Push-ups" }).click();
  await expect(page.getByText("2 days in a row")).toBeVisible();

  await page.getByRole("button", { name: "Delete habit Push-ups" }).click();
  await expect(page.locator(".habit-ring")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("2 days in a row")).toBeVisible();
  await page.reload();
  await habits(page);
  await expect(page.getByText("2 days in a row")).toBeVisible();
});
