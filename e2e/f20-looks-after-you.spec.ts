import { expect, test, type Page } from "@playwright/test";

const say = async (page: Page, text: string) => {
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};
const at = (time: string) => new Date(`2026-12-23T${time}:00`).toISOString();
const train = (from: string, to: string, name: string, planned = from) => ({
  startTime: at(from),
  endTime: at(to),
  legs: [{ mode: "REGIONAL_RAIL", displayName: name, startTime: at(from), scheduledStartTime: at(planned), from: { name: "Hamburg Hbf" }, to: { name: "Flensburg" } }],
});
const station = (name: string) => [{ type: "STOP", name, lat: name === "Flensburg" ? 54.774 : 53.552, lon: name === "Flensburg" ? 9.436 : 10.007, modes: ["REGIONAL_RAIL"] }];

test("A trip finds its train, notices a delay and follows a new leaving time", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-22T21:00:00"));
  let trains = [train("08:39", "10:41", "RE7 (1)"), train("16:39", "18:41", "RE7 (2)"), train("17:38", "19:42", "RE7 (3)")];
  const asked: string[] = [];
  await page.route("https://api.transitous.org/**", (route) => {
    const url = new URL(route.request().url());
    asked.push(url.href);
    return route.fulfill({
      json: url.pathname.endsWith("/geocode") ? station(url.searchParams.get("text")!) : { itineraries: trains },
    });
  });
  await page.goto("/");
  await say(page, "leave for Flensburg tomorrow at 8:00");
  await expect(page.getByRole("log")).toContainText("Leave for Flensburg");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  const card = page.getByRole("region", { name: "Trip to Flensburg" });
  await card.getByLabel("Where do you start?").fill("Hamburg Hbf");
  await card.getByRole("button", { name: "Find trains" }).click();
  await expect(card).toContainText("RE7 (1) at 08:39 from Hamburg Hbf to Flensburg, arriving 10:41");
  await expect(card).toContainText("leave as late as 08:34");
  await expect(card).toContainText("Timetable only");

  await say(page, "i am leaving for flensburg at 4pm");
  await expect(page.getByRole("log")).toContainText("Moved “Leave for Flensburg”");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(card).toContainText("RE7 (2) at 16:39");
  await expect(card).not.toContainText("no longer");
  await expect(page.getByRole("region", { name: "Trip to Flensburg" })).toHaveCount(1);

  trains = [train("16:51", "18:53", "RE7 (2)", "16:39"), train("17:38", "19:42", "RE7 (3)")];
  await card.getByRole("button", { name: "Check again" }).click();
  await expect(card.getByRole("alert")).toContainText("12 minutes late");
  trains = [train("17:38", "19:42", "RE7 (3)")];
  await card.getByRole("button", { name: "Check again" }).click();
  await expect(card.getByRole("alert")).toContainText("RE7 (2) no longer shows up");
  await expect(card).toContainText("RE7 (3) at 17:38");
  expect(asked.join(" ")).not.toContain("Leave");
});

test("A pickup is kept without a location, and finished from a sentence with its price", async ({ page }) => {
  await page.goto("/");
  await say(page, "today i bought meds from Bären Apotheke and i can pickup from 7pm on");
  const log = page.getByRole("log");
  await expect(log).toContainText("I saved “Pick up meds”");
  await expect(page.getByRole("button", { name: "I already have it" })).toBeVisible();
  await say(page, "today i bought meds from Bären Apotheke and i can pickup from 7pm on");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.locator("main").getByText("Pick up meds", { exact: true })).toHaveCount(1);
  await say(page, "I picked up the meds for 12,50");
  await expect(page.getByLabel("Chat expense amount")).toHaveValue("12.50");
  await page.getByRole("form", { name: "Expense preview" }).getByRole("button", { name: /save/i }).click();
  await expect(log).toContainText("Saved expense");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.locator("main")).toContainText("0 open tasks");
});

test("A pickup nobody confirmed is asked about", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 53.58, longitude: 10.01 });
  await page.clock.setFixedTime(new Date("2026-12-23T10:00:00"));
  await page.route("https://api.transitous.org/**", (route) =>
    route.fulfill({
      json: route.request().url().includes("/geocode")
        ? [{ name: "Bären-Apotheke", lat: 53.55, lon: 9.99 }]
        : { itineraries: [train("11:00", "11:20", "U1")] },
    }),
  );
  await page.route(/overpass/, (route) => route.fulfill({ json: { elements: [] } }));
  await page.goto("/");
  await say(page, "pick up meds from Bären Apotheke, closes at 19:30");
  await expect(page.getByRole("log")).toContainText("U1 at 11:00");
  await page.clock.setFixedTime(new Date("2026-12-23T12:30:00"));
  await page.reload();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  const ask = page.getByRole("region", { name: "Pickup check" });
  await expect(ask).toContainText("Did you pick up meds");
  await ask.getByRole("button", { name: "Yes, I have it" }).click();
  await expect(ask).toHaveCount(0);
});

test("Too late today, a pickup moves to before the trip", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 53.58, longitude: 10.01 });
  await page.clock.setFixedTime(new Date("2026-12-22T21:00:00"));
  await page.route("https://api.transitous.org/**", (route) =>
    route.fulfill({
      json: route.request().url().includes("/geocode")
        ? [{ name: "Bären-Apotheke", lat: 53.55, lon: 9.99 }]
        : { itineraries: [train("08:20", "08:40", "U1")] },
    }),
  );
  await page.goto("/");
  await say(page, "leave for Flensburg tomorrow at 16:00");
  await say(page, "i bought meds from Bären Apotheke and i have to pickup today, closes at 19:30");
  await expect(page.getByRole("log")).toContainText("too late for today, but you only leave on Wed 23 Dec at 16:00");
  await expect(page.getByRole("log")).toContainText("at 08:15");
});
