import { expect, test } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Phones that are rarely updated show Daybook with an older Chrome inside (109 on a fresh Android 13).
// It knows neither "subgrid" nor "color-mix", so both words are made unknown here. Everything is made up.
test.use({ timezoneId: "Europe/Berlin" });

test("An older web view still shows a readable day and habit tiles", async ({ page }) => {
  await page.route("**/*.css", async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, body: (await answer.text()).replaceAll("subgrid", "not-yet").replaceAll("color-mix(", "not-yet(") });
  });
  await page.clock.install({ time: new Date("2026-12-24T09:00:00+01:00") });
  await fakePhone(page);
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByLabel("Message Daybook").fill("Dentist today at 15:00");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("log")).toContainText("Added");
  await nav.getByRole("button", { name: "Today", exact: true }).click();
  const row = page.getByRole("region", { name: "Your day" }).getByRole("listitem").filter({ hasText: "Dentist" });
  await expect(row).toBeVisible();
  const gap = await row.evaluate((item) => {
    const words = [...item.children].filter((one) => one.tagName !== "TIME").map((one) => one.getBoundingClientRect().left);
    return Math.min(...words) - item.querySelector("time")!.getBoundingClientRect().right;
  });
  expect(gap).toBeGreaterThan(20); // the line and its dot fit between them

  await nav.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: /^Habits/ }).click();
  await page.getByRole("button", { name: "Read, 10 pages" }).click();
  await page.getByLabel("New habit").fill("Walk");
  await page.getByRole("button", { name: "Add habit" }).click();
  const tile = page.getByRole("group", { name: "Your habits" }).getByRole("button", { name: /Walk/ });
  await expect(tile).toBeVisible();
  expect(await tile.evaluate((one) => getComputedStyle(one).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
});

test("While the storage opens, Today does not claim that nothing is planned", async ({ page }) => {
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    new MutationObserver(() => seen.push(document.querySelector("main")?.textContent ?? "")).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.clock.install({ time: new Date("2026-12-24T09:00:00+01:00") });
  await page.goto("/");
  await page.getByLabel("Add a task").fill("water the plants today");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Save task" }).click();
  await expect(page.getByText("1 open task ·")).toBeVisible();
  await page.reload();
  await expect(page.getByText("1 open task ·")).toBeVisible();
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen.some((text) => text.includes("Opening your day"))).toBe(true);
  expect(seen.filter((text) => /0 open tasks|Nothing to tick off|Nothing scheduled/.test(text))).toEqual([]);
});
