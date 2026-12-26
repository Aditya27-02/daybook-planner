import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("quick add, edit, reload, complete, undo, delete and keyboard access", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-21T12:00:00Z") });
  await page.goto("/");
  const input = page.getByLabel("Add a task");
  await input.fill("call bank before friday 20m");
  await input.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Review task" }),
  ).toBeVisible();
  await expect(page.getByLabel("Task title")).toBeFocused();
  await expect(page.getByLabel("Task title")).toHaveValue("call bank");
  await expect(page.getByLabel("Estimate in minutes")).toHaveValue("20");
  await page.getByLabel("Task title").fill("Call the bank");
  await page.getByRole("button", { name: "More details" }).click();
  await page.getByLabel("Priority").selectOption("3");
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(page.getByText("Call the bank", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Call the bank", { exact: true })).toBeVisible();

  page.on("dialog", async (dialog) => {
    if (dialog.type() === "prompt") {
      await dialog.accept("20");
    }
  });

  await page.getByRole("button", { name: "Options for Call the bank" }).click();
  // Verify touch target sizes meet the 44px minimum on task action buttons.
  for (const name of [
    "Complete Call the bank",
    "Edit Call the bank",
    "Skip Call the bank",
    "Delete Call the bank",
  ]) {
    const box = await page.getByRole("button", { name }).boundingBox();
    expect(box, name).not.toBeNull();
    expect(box!.width, `${name} width`).toBeGreaterThanOrEqual(44);
    expect(box!.height, `${name} height`).toBeGreaterThanOrEqual(44);
  }

  await page.getByRole("button", { name: "Complete Call the bank" }).click();
  await expect(page.getByText("Changed your list")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(
    page.getByRole("button", { name: "Complete Call the bank" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Complete Call the bank" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Options for Call the bank" }).click();
  await page.getByRole("button", { name: "Delete Call the bank" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Call the bank", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Skip Call the bank" }).click();
  await expect(page.getByText("Call the bank", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(
    page.getByRole("button", { name: "Skip Call the bank" }),
  ).toBeVisible();

  // Keyboard-only flow: quick add -> preview focus -> submit via Enter.
  await page.getByLabel("Add a task").focus();
  await page.keyboard.type("keyboard check 10m");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Task title")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("keyboard check", { exact: true })).toBeVisible();

  // Local automated accessibility smoke checks: named controls.
  const unnamed = await page
    .locator("button")
    .evaluateAll(
      (buttons) =>
        buttons.filter(
          (button) =>
            !(button.textContent?.trim() || button.getAttribute("aria-label")),
        ).length,
    );
  expect(unnamed).toBe(0);
});

test("invalid and empty quick add explains what needs fixing", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter a task");
  await page.getByLabel("Add a task").fill("  ");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter a task");

  await page.getByLabel("Add a task").fill("write notes 15m");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByLabel("Estimate in minutes").fill("0");
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(page.getByRole("alert")).toContainText("1 to 1440 minutes");

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter a project name");
});

test("Today and quick add have no axe WCAG 2 A/AA violations", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Add a task").fill("call bank before friday 20m");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(page.getByText("call bank", { exact: true })).toBeVisible();
  await page.getByLabel("Add a task").fill("read book 30m");
  await page.getByRole("button", { name: "Preview" }).click();

  const lightResults = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(lightResults.violations).toEqual([]);

  await page.emulateMedia({ colorScheme: "dark" });
  const darkResults = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(darkResults.violations).toEqual([]);
});
