import { expect, test } from "@playwright/test";

test("duration learning can be corrected, paused, reset and survives reload", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Add a task").fill("applications practice 30m");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(
    page.getByText("applications practice", { exact: true }),
  ).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept("60"));
  await page
    .getByRole("button", { name: "Complete applications practice" })
    .click();

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Insights", exact: true }).click();
  await expect(
    page.getByText(/applications: suggested duration bias 15%/),
  ).toBeVisible();
  await expect(page.getByText(/1 completion/)).toBeVisible();

  // Save a second 30m task and verify Today shows 35m (no double-bias).
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page.getByLabel("Add a task").fill("applications second 30m");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByLabel("Estimate in minutes")).toHaveValue("35");
  await expect(
    page.getByText(/Estimate reason: Based on 1 completion in this category/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save task" }).click();
  // The finished task can say the same, so look at the new one.
  await expect(
    page.getByRole("article").filter({ hasText: "applications second" }),
  ).toContainText("35 minutes (from 30m)");

  // Invalid correction shows an alert and preserves the previous bias.
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Insights", exact: true }).click();
  await page.getByLabel("Duration correction for applications").fill("500");
  await page
    .getByRole("button", { name: "Save correction for applications" })
    .click();
  await expect(page.getByRole("alert")).toContainText("-75% to 300%");
  await expect(
    page.getByText(/applications: suggested duration bias 15%/),
  ).toBeVisible();

  // Valid correction updates previewed estimate and survives reload.
  await page.getByLabel("Duration correction for applications").fill("50");
  await page
    .getByRole("button", { name: "Save correction for applications" })
    .click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page.getByLabel("Add a task").fill("applications corrected 30m");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByLabel("Estimate in minutes")).toHaveValue("45");
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Insights", exact: true }).click();
  await page.getByRole("button", { name: "Pause learning" }).click();
  await expect(page.getByText(/Learning paused/)).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Insights", exact: true }).click();
  await expect(page.getByText(/Learning paused/)).toBeVisible();
  await expect(
    page.getByText(/applications: suggested duration bias 50%/),
  ).toBeVisible();

  await page.getByRole("button", { name: "Reset learning" }).click();
  await expect(page.getByText(/Learning active/)).toBeVisible();
  await expect(page.getByText(/1 completion/)).toHaveCount(0);

  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Insights", exact: true }).click();
  await expect(page.getByText(/Learning active/)).toBeVisible();
  await expect(page.getByText(/No learned patterns yet/)).toBeVisible();
});
