import { expect, test } from "@playwright/test";
import { fakePhone } from "./phone-fake";

// Emptying a sleep time used to crash the whole app after the morning check-in.
test("emptied sleep times go back to the last good time", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-12-22T10:00:00"));
  await fakePhone(page);
  await page.goto("/");
  await page.getByRole("button", { name: "I’m up" }).click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: /Settings/i }).click();
  for (const [name, usual] of [["Usual bed time", "23:00"], ["Usual wake time", "07:00"]]) {
    const box = page.getByLabel(name);
    await box.fill("");
    await expect(page.getByRole("button", { name: "Reload Daybook" })).toHaveCount(0);
    await box.blur();
    await expect(box).toHaveValue(usual);
    await box.fill("06:15");
    await box.blur();
    await expect(box).toHaveValue("06:15");
  }
  expect(errors).toEqual([]);
});
