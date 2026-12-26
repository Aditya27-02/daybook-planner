import { expect, test } from "@playwright/test";

// Everything here is made up.
test("Next up says that preparing is not the interview, and when the interview is", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 22, 0));
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByLabel("Message Daybook").fill("Interview at Muster GmbH on 27 December at 12:30");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("45m prep task");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  const next = page.locator(".next-up");
  await expect(next).toContainText(/Prepare for .*Muster GmbH.*Tomorrow/);
  await expect(next).toContainText("This is only time to prepare. The interview is on Sunday 27 December at 12:30.");
  await page.reload();
  await expect(next).toContainText("The interview is on Sunday 27 December at 12:30.");

  // On the day only the interview itself is left: no note about preparing.
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12, 35));
  await page.reload();
  await expect(next).toContainText("Muster GmbH");
  await expect(next).not.toContainText("only time to prepare");
});
