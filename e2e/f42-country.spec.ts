import { expect, test, type Page } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Everything here is made up.
test.use({ timezoneId: "Europe/Berlin" });
const say = async (page: Page, text: string) => {
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};
const tab = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
const settings = async (page: Page) => {
  await tab(page, "More");
  await tab(page, "Settings");
};

test("US slash dates follow the saved country but use the phone's clock", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-23T09:00:00+01:00"));
  await fakePhone(page);
  await page.goto("/");
  await settings(page);
  await page.getByLabel("Country").selectOption("US");
  await expect(page.getByRole("main")).toContainText("Sets your money (USD)");
  await page.reload();

  await tab(page, "Chat");
  await say(page, "doctor on 12/31 at 10am");
  await expect(page.getByRole("log")).toContainText("Thu 31 Dec, 10:00");
  await say(page, "doctor on 2/30 at 10am");
  await expect(page.locator(".chat-assistant").last()).toContainText("“2/30” does not exist");
});

test("The country can be changed, is kept, and can follow the clock again", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-24T09:00:00+01:00"));
  await fakePhone(page);
  await page.goto("/");
  await tab(page, "Chat");
  await say(page, "spent 12 at Musterladen");
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("log")).toContainText("Saved expense €12.00");

  await settings(page);
  const country = page.getByLabel("Country");
  await expect(country).toHaveValue("");
  await expect(country).toContainText("Like my phone’s clock (Germany)");
  await country.selectOption({ label: "India" });
  await expect(page.getByRole("main")).toContainText("Sets your money (INR)");
  await page.reload();
  await tab(page, "Chat");
  await say(page, "hi");
  await expect(page.getByRole("log")).toContainText("₹250 at DMart");
  await say(page, "spent 250 at Musterdukan");
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("log")).toContainText("Saved expense ₹250.00");
  // Times still follow the phone's clock, and old amounts keep their money.
  await say(page, "call Asha tomorrow at 9");
  await expect(page.getByRole("log")).toContainText("Fri 25 Dec, 09:00");
  await tab(page, "Money");
  await expect(page.getByRole("main")).toContainText("₹250.00");
  await expect(page.getByRole("main")).toContainText("€12.00");

  await settings(page);
  await expect(country).toHaveValue("IN");
  await country.selectOption("");
  await expect(page.getByRole("main")).toContainText("Sets your money (EUR)");
});

test("A damaged country setting falls back to the clock", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("daybook.country.v1", "<nonsense>"));
  await page.goto("/");
  await settings(page);
  await expect(page.getByLabel("Country")).toHaveValue("");
  await expect(page.getByRole("main")).toContainText("Sets your money (EUR)");
});
