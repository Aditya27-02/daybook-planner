import { expect, test } from "@playwright/test";

const ALDI_CENTRAL = { latitude: 52.52, longitude: 13.405 };
const ALDI_NORTH = { latitude: 52.55, longitude: 13.41 };
const AWAY = { latitude: 52.5, longitude: 13.38 };

test("place reminders fire once per visit, match branches, leave, and clear history", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(AWAY);
  await page.goto("/");

  // Save two branches of Aldi in Settings.
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const places = page.getByRole("region", { name: "Places and location" });
  await places.getByLabel("Place name").fill("Aldi");
  await places.getByLabel("Branch label").fill("Central");
  await places.getByLabel("Place latitude").fill(String(ALDI_CENTRAL.latitude));
  await places.getByLabel("Place longitude").fill(String(ALDI_CENTRAL.longitude));
  await places.getByRole("button", { name: "Save place" }).click();
  await expect(places).toContainText("Aldi (Central)");

  await places.getByLabel("Place name").fill("Aldi");
  await places.getByLabel("Branch label").fill("North");
  await places.getByLabel("Place latitude").fill(String(ALDI_NORTH.latitude));
  await places.getByLabel("Place longitude").fill(String(ALDI_NORTH.longitude));
  await places.getByRole("button", { name: "Save place" }).click();
  await expect(places).toContainText("Aldi (North)");

  // Say the Aldi eggs sentence in Chat.
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page
    .getByLabel("Message Daybook")
    .fill("remind me to buy eggs next time I am at Aldi");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("log")).toContainText(
    "Added “buy eggs”, waiting for Aldi (2 saved branches).",
  );

  // Arrive at the second saved branch (North) -> exactly one reminder.
  await context.setGeolocation(ALDI_NORTH);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await places.getByRole("button", { name: "Check location now" }).click();
  await expect(places).toContainText("Arrived at Aldi (North)");
  await expect(places).toContainText("Here now");

  // Checking again while inside must not re-alert.
  await places.getByRole("button", { name: "Check location now" }).click();
  await expect(places).toContainText(
    "Still at Aldi (North). No new reminders for this visit.",
  );

  // Go to Today -> see exactly one arrival card and tick it off.
  await page.getByRole("button", { name: "Today", exact: true }).click();
  const alerts = page.getByRole("region", { name: "Place arrival reminders" });
  await expect(alerts).toContainText("buy eggs — Aldi (North)");
  await expect(alerts.locator("article")).toHaveCount(1);
  await alerts.getByRole("button", { name: "Done" }).click();
  await expect(alerts).toHaveCount(0);

  // Leave and return to Central branch -> no alert because task is done.
  await context.setGeolocation(AWAY);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await places.getByRole("button", { name: "Check location now" }).click();
  await expect(places).toContainText("Left Aldi (North)");

  await context.setGeolocation(ALDI_CENTRAL);
  await places.getByRole("button", { name: "Check location now" }).click();
  await expect(places).toContainText("No open reminders for this place");

  // Delete location history -> empties log while keeping saved places.
  await places.getByRole("button", { name: "Delete location history" }).click();
  await expect(places).toContainText("Location history deleted");
  await expect(places).toContainText("No location history recorded.");
  await expect(places).toContainText("Aldi (Central)");
  await expect(places).toContainText("Aldi (North)");

  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(places).toContainText("Aldi (Central)");
  await expect(places).toContainText("No location history recorded.");
});

test("handles denied location permission honestly", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition(_ok: unknown, fail: (err: unknown) => void) {
          fail({ code: 1, message: "User denied Geolocation" });
        },
      },
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const places = page.getByRole("region", { name: "Places and location" });
  await places.getByRole("button", { name: "Check location now" }).click();
  await expect(places).toContainText("Location permission was denied");
});
