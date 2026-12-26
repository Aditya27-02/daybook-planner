import { expect, test } from "@playwright/test";

test("job capture, duplicate warning, application follow-up and persistence", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-22T07:00:00") });
  await page.goto("/");
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await page
    .getByLabel("Paste job text or a link")
    .fill(
      "Company: Northstar\nRole: Research assistant\nLocation: Berlin\nhttps://example.test/role",
    );
  await expect(page.getByLabel("Company or institution")).toHaveValue(
    "Northstar",
  );
  await expect(page.getByLabel("Location or place")).toHaveValue("Berlin");
  await page.getByLabel("Company or institution").fill("Northstar Labs");
  await page.getByLabel("Weekly application goal").fill("5");
  await page.getByRole("button", { name: "Save job" }).click();
  await expect(
    page.getByText("Research assistant · Northstar Labs"),
  ).toBeVisible();
  await page
    .getByLabel("Paste job text or a link")
    .fill("Company: Northstar Labs\nRole: Research assistant");
  await expect(
    page.getByRole("alert").filter({ hasText: "Possible duplicate" }),
  ).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "Save job" }).click();
  await expect(
    page.getByText("Research assistant · Northstar Labs"),
  ).toHaveCount(1);
  await page.getByLabel("Stage for Research assistant").selectOption("applied");
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "This week: 1 of 5 applications" }),
  ).toBeVisible();
  await page.getByLabel("Best hours start").fill("15");
  await page.getByLabel("Best hours end").fill("13");
  await page
    .getByRole("button", { name: "Add remaining goal blocks to planner" })
    .click();
  await expect(
    page.getByRole("alert").filter({
      hasText: "Best hours must end after they start",
    }),
  ).toBeVisible();
  await page.getByLabel("Best hours start").fill("9");
  await page.getByLabel("Best hours end").fill("12");
  await page
    .getByRole("button", { name: "Add remaining goal blocks to planner" })
    .click();
  await expect(
    page.getByRole("status").filter({
      hasText: "focused blocks added to your planner",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({
      hasText: "Best hours must end after they start",
    }),
  ).toHaveCount(0);
  await page.getByLabel("Stage for Research assistant").selectOption("rejected");
  await page.getByRole("button", { name: "Undo rejection" }).click();
  await expect(page.getByLabel("Stage for Research assistant")).toHaveValue(
    "applied",
  );
  page.once("dialog", (dialog) => {
    if (dialog.type() === "prompt") void dialog.accept("2026-12-22T14:00");
    else void dialog.dismiss();
  });
  await page
    .getByLabel("Stage for Research assistant")
    .selectOption("interview");
  await expect(
    page.getByRole("status").filter({ hasText: "Moved to interview." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(
    page.getByText("Job application block 1", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Research assistant interview · Northstar Labs", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Prepare for Research assistant interview at Northstar Labs",
      { exact: true },
    ),
  ).toBeVisible();
  const blocksToday = () =>
    page
      .locator("article")
      .filter({ hasText: /Job application block/ })
      .filter({ hasText: "Today," })
      .count();
  const beforeSleep = await blocksToday();
  expect(beforeSleep).toBe(4);
  await page.getByLabel("Actual bed time").fill("03:00");
  await page.getByLabel("Actual wake time").fill("07:00");
  await page.getByRole("button", { name: "I’m up" }).click();
  await expect(page.getByRole("status")).toContainText("50%");
  expect(await blocksToday()).toBeLessThan(beforeSleep);
  await expect(
    page.getByText("Research assistant interview · Northstar Labs", {
      exact: true,
    }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await expect(
    page.getByText("Research assistant · Northstar Labs"),
  ).toBeVisible();
  await expect(page.getByLabel("Weekly application goal")).toHaveValue("5");
  await expect(page.getByLabel("Best hours start")).toHaveValue("9");
  await expect(page.getByLabel("Best hours end")).toHaveValue("12");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(
    page.getByText("Follow up: Research assistant at Northstar Labs", {
      exact: true,
    }),
  ).toBeVisible();
});
