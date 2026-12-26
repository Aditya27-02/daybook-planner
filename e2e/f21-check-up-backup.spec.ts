import { expect, test } from "@playwright/test";
import { changePhone, fakePhone, openScreen, phoneState } from "./phone-fake.js";

const add = async (page: import("@playwright/test").Page, text: string) => {
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await page.getByLabel("Add a task").fill(text);
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(page.locator("main").getByText(text.replace(/ \d+m$/, ""), { exact: true }).first()).toBeVisible();
};

test("The check-up names what is off and opens the right setting", async ({ page }) => {
  await fakePhone(page, { status: { locationOn: false, calendar: false } });
  await page.goto("/");
  await openScreen(page, "Check-up");
  const screen = page.getByRole("region", { name: "Check-up", exact: true });
  await expect(screen).toContainText("Location is off for the whole phone");
  await expect(screen.getByRole("listitem").first()).toContainText("Needs you");
  await screen.getByRole("button", { name: "Phone calendar: Allow" }).click();
  await expect(screen).toContainText("Appointments block time in your plan.");
  await screen.getByRole("button", { name: "Phone location: Open setting" }).click();
  await expect(screen).not.toContainText("Location is off for the whole phone");
  expect((await phoneState(page)).opened).toEqual(["locationOn"]);
});

test("A locked backup is made each day and brings everything back", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-22T21:00:00"));
  await fakePhone(page);
  await page.goto("/");
  await add(page, "Water the plants 20m");
  await page.evaluate(() => localStorage.setItem("daybook.trips.v1", '{"x":1}'));
  expect(Object.keys((await phoneState(page)).backups)).toEqual([]);
  await openScreen(page, "Check-up");
  const card = page.getByRole("region", { name: "Automatic backup" });
  await card.getByLabel("Backup password").fill("made-up words 12");
  await card.getByLabel("Same password again").fill("made-up words 13");
  await card.getByRole("button", { name: "Turn on backup" }).click();
  await expect(card.getByRole("alert")).toContainText("not the same");
  await card.getByLabel("Same password again").fill("made-up words 12");
  await card.getByRole("button", { name: "Turn on backup" }).click();
  await expect(card.getByRole("status")).toContainText("The first one is saved");
  let { backups } = await phoneState(page);
  expect(Object.keys(backups)).toEqual(["daybook-2026-12-22.backup"]);
  expect(Object.values(backups)[0]).not.toContain("Water");

  await page.clock.setFixedTime(new Date("2026-12-23T08:00:00"));
  await page.reload();
  await expect.poll(async () => Object.keys((await phoneState(page)).backups).length).toBe(2);
  await add(page, "Only after the backup 10m");
  await page.evaluate(() => localStorage.removeItem("daybook.trips.v1"));

  await openScreen(page, "Check-up");
  await card.getByRole("button", { name: "Restore a backup" }).click();
  await card.getByLabel("Which backup").selectOption("daybook-2026-12-22.backup");
  await card.getByLabel("Password of that backup").fill("wrong password");
  await card.getByRole("button", { name: "Replace with this backup" }).click();
  await expect(card.getByRole("alert")).toContainText("Nothing was changed");
  await card.getByLabel("Password of that backup").fill("made-up words 12");
  await card.getByRole("button", { name: "Replace with this backup" }).click();
  await expect(card.getByRole("status")).toContainText("Backup restored");
  await expect(page.getByText("Water the plants", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Only after the backup", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("daybook.trips.v1"))).toBe('{"x":1}');
  await changePhone(page, { backups: {} });
});
