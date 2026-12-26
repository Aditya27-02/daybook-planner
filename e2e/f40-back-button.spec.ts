import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { fakePhone, openScreen } from "./phone-fake.js";

/** What Android asks the page when the back button is pressed: true means the page dealt with it. */
const back = (page: Page) => page.evaluate(() => (window as unknown as { daybookBack(): boolean }).daybookBack());
const at = (page: Page, name: string) => expect(page.locator("main")).toHaveAttribute("data-tab", name);

test("The phone's back button goes back one screen at a time, then out of the app", async ({ page }) => {
  await fakePhone(page);
  await page.goto("/");
  await openScreen(page, "Settings");
  await at(page, "Settings");
  expect(await back(page)).toBe(true);
  await at(page, "More");
  expect(await back(page)).toBe(true);
  await at(page, "Today");
  expect(await back(page)).toBe(false);

  // Settings opened from the check-up goes back to the check-up.
  await openScreen(page, "Check-up");
  await page.getByRole("button", { name: "Gmail: Open Settings", exact: true }).click();
  for (const name of ["Check-up", "More", "Today"]) {
    expect(await back(page)).toBe(true);
    await at(page, name);
  }
});

test("Hopping between the main screens never makes a long way back", async ({ page }) => {
  await fakePhone(page);
  await page.goto("/");
  for (const name of ["Chat", "Week", "Money", "Chat"]) await page.getByRole("button", { name, exact: true }).click();
  await page.getByLabel("Message Daybook").fill("Call the landlord");
  expect(await back(page)).toBe(true);
  await at(page, "Today");
  expect(await back(page)).toBe(false);
  await openScreen(page, "Habits");
  await page.getByRole("button", { name: "← More" }).click();
  expect(await back(page)).toBe(true);
  await at(page, "Today");

  await page.reload();
  await at(page, "Today");
  expect(await back(page)).toBe(false);
});

test("No other part of the app may take the back button first", () => {
  const config = JSON.parse(readFileSync("apps/android/capacitor.config.json", "utf8"));
  expect(config.plugins.App.disableBackButtonHandler).toBe(true);
});
