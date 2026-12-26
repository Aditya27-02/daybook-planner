import { expect, test, type Page } from "@playwright/test";

// Everything here is made up.
const mail = [
  "E", "to me v", "Translating...", "X", "Sehr geehrter Herr Muster,",
  "vielen Dank für Ihr Interesse an einer Tätigkeit in", "unserem Housekeeping-Team.",
  "Gerne können Sie diesen Sonntag um 12:30 Uhr zu einem persönlichen", "Gespräch bei uns vorbeikommen.",
  "Wir suchen Unterstützung freitags und", "sonntags jeweils von 12:00 bis 16:00 Uhr.",
  "Mit freundlichen Grüßen", "Herr B. Beispiel", "Hotel am Musterplatz", "Firmenanschrift",
  "Beispielstraße 117, 20359 Hamburg – Germany",
].join("\n");
const send = (page: Page, text: string) =>
  page.getByLabel("Gallery or file").setInputFiles({ name: "mail.txt", mimeType: "text/plain", buffer: Buffer.from(text, "utf-8") });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 20, 0));
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(page.getByLabel("Take a photo")).toBeEnabled();
});

test("A picture of an invitation becomes an interview with its day and place", async ({ page }) => {
  await send(page, mail);
  const preview = page.getByRole("region", { name: "Email preview" });
  await expect(preview).toContainText("Add Hotel am Musterplatz — Housekeeping as “interview”");
  await expect(preview).toContainText("Sun 27 Dec, 12:30 · Beispielstraße 117, 20359 Hamburg");
  await expect(preview).toContainText("This is the company’s own address");
  await expect(page.getByText("If I missed the point")).toHaveCount(0);
  await preview.getByRole("button", { name: "Confirm job update" }).click();
  const log = page.getByRole("log");
  await expect(log).toContainText("It is Sun 27 Dec, 12:30, Beispielstraße 117, 20359 Hamburg. It rings the evening before");
  // One tap is enough: the same appointment is not offered again.
  await expect(preview).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByRole("button", { name: "Plan the way to Housekeeping interview · Hotel am Musterplatz" })).toHaveCount(1);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await log.getByRole("button", { name: /Undo/ }).click();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.locator("main")).not.toContainText("Hotel am Musterplatz");
});

test("A typed visit keeps its address, and an unclear picture is not given a wrong time", async ({ page }) => {
  await page.getByPlaceholder("Tea in 5 minutes").or(page.getByRole("textbox").first()).first().fill("Sunday 12:30pm i have to go to Hotel am Musterplatz\nMuster Betriebsgesellschaft mbH\nBeispielstraße 117, 20359 Hamburg – Germany");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const log = page.getByRole("log");
  await expect(log).toContainText("Added event “Hotel am Musterplatz”, Sun 27 Dec, 12:30–13:30, Beispielstraße 117, 20359 Hamburg.");
  await expect(log).not.toContainText("phone AI");
  await send(page, "Community choir. New singers welcome.");
  await expect(page.getByRole("button", { name: "Add as note" })).toBeVisible();
});
