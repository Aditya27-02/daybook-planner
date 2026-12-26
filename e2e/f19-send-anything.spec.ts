import { expect, test, type Page } from "@playwright/test";

const openChat = async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(page.getByLabel("Take a photo")).toBeEnabled();
};
const send = (page: Page, name: string, text: string) =>
  page.getByLabel("Gallery or file").setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(text, "utf-8"),
  });

test("Chat logs an uploaded shop bill after a check", async ({ page }) => {
  await openChat(page);
  await expect(page.getByLabel("Take a photo")).toHaveAttribute("capture", "environment");
  await send(page, "aldi.txt", "ALDI SÜD\nEier 10er 2,49\nBrot 1,79\nSUMME EUR 7,00\nBar 10,00\nRückgeld 3,00\n22.12.2026 17:41");
  await expect(page.getByRole("log")).toContainText("bill from ALDI SÜD");
  await expect(page.getByLabel("Chat expense amount")).toHaveValue("7.00");
  await page.getByRole("form", { name: "Expense preview" }).getByRole("button", { name: /save/i }).click();
  await expect(page.getByRole("log")).toContainText("Saved expense");
  await page.getByRole("button", { name: "Money", exact: true }).click();
  await expect(page.locator("main")).toContainText("ALDI SÜD");
});

test("Chat never saves an unclear file by itself", async ({ page }) => {
  await openChat(page);
  await send(page, "poster.txt", "Community choir. New singers welcome.");
  await expect(page.getByRole("button", { name: "Add as note" })).toBeVisible();
  await expect(page.getByLabel("Chat expense amount")).toHaveCount(0);
});

test("A pharmacy bill leads to a leave-on-time reminder", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 50.943, longitude: 6.9589 });
  const soon = Date.now() + 60 * 60_000;
  const asked: string[] = [];
  await page.route("https://api.transitous.org/**", async (route) => {
    const url = route.request().url();
    asked.push(url);
    await route.fulfill({
      json: url.includes("/geocode")
        ? [{ name: "Bären-Apotheke", lat: 50.95, lon: 6.92, areas: [{ name: "Köln", default: true }] }]
        : {
            direct: [],
            itineraries: [
              {
                startTime: new Date(soon).toISOString(),
                endTime: new Date(soon + 15 * 60_000).toISOString(),
                legs: [
                  { mode: "WALK" },
                  { mode: "SUBURBAN", displayName: "S19", startTime: new Date(soon).toISOString(), from: { name: "Köln Hbf" }, to: { name: "Ehrenfeld" } },
                ],
              },
            ],
          },
    });
  });
  await page.route(/overpass/, (route) => route.fulfill({ json: { elements: [] } }));
  await openChat(page);
  await send(page, "apotheke.txt", "Bären-Apotheke\nIbuprofen 5,97\nSumme EUR 5,97\n22.12.2026");
  await page.getByRole("button", { name: /when should I leave/ }).click();
  const log = page.getByRole("log");
  await expect(log).toContainText("S19");
  await expect(log).toContainText("I’ll remind you");
  await expect(page.getByRole("link", { name: "Open route in Google Maps" })).toHaveAttribute("href", /destination=50\.95,6\.92/);
  expect(asked.join(" ")).not.toContain("5,97");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.locator("main")).toContainText("Pick up meds");
});

test("Weather answers in Chat and keeps the exact address private", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 50.943217, longitude: 6.958912 });
  let asked = "";
  await page.route("https://api.open-meteo.com/**", async (route) => {
    asked = route.request().url();
    const first = Math.floor(Date.now() / 3_600_000) * 3600;
    const time = Array.from({ length: 24 }, (_, i) => first + i * 3600);
    await route.fulfill({
      json: { hourly: { time, precipitation_probability: time.map(() => 90), precipitation: time.map(() => 2), weather_code: time.map(() => 61), wind_gusts_10m: time.map(() => 10) } },
    });
  });
  await openChat(page);
  await page.getByLabel("Message Daybook").fill("will it rain?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("Rain is likely");
  expect(asked).toContain("latitude=50.94&longitude=6.96");
});

test("A pickup is planned around ready time, closing time and a trip tomorrow", async ({ page, context }) => {
  await page.clock.setFixedTime(new Date("2026-12-22T17:30:00"));
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 53.58, longitude: 10.01 });
  await page.route("https://api.transitous.org/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/geocode")) {
      expect(url.search).not.toContain("Schneider");
      return route.fulfill({ json: [{ name: "Alsterarkaden-Apotheke", lat: 53.5518, lon: 9.992, areas: [{ name: "Hamburg", default: true }] }] });
    }
    const ride = (from: string, to: string, name: string) => ({
      startTime: new Date(`2026-12-22T${from}:00`).toISOString(),
      endTime: new Date(`2026-12-22T${to}:00`).toISOString(),
      legs: [{ mode: "WALK" }, { mode: "SUBWAY", displayName: name, startTime: new Date(`2026-12-22T${from}:00`).toISOString(), from: { name: "A" }, to: { name: "Jungfernstieg" } }],
    });
    return route.fulfill({ json: { direct: [], itineraries: [ride("18:20", "18:40", "U3"), ride("18:42", "19:02", "U1"), ride("18:52", "19:12", "U2")] } });
  });
  await page.route(/overpass/, (route) =>
    route.fulfill({ json: { elements: [{ tags: { name: "Alsterarkaden-Apotheke", opening_hours: "Mo-Fr 08:30-19:00", website: "https://shop.example.com/" } }] } }),
  );
  await page.route("https://shop.example.com/", (route) =>
    route.fulfill({ headers: { "access-control-allow-origin": "*" }, contentType: "text/html", body: "<h3>Öffnungszeiten</h3><p>Mo – Fr</p><p>08:30 – 19:30 Uhr</p>" }),
  );
  await openChat(page);
  await page.getByLabel("Message Daybook").fill(
    "today i bought meds from Alsterarkaden Apotheke Barbara Schneider e.K. and i can pickup from 7pm on but i am going to my gf place in flensburg tomorrow so i have to pickup today",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const log = page.getByRole("log");
  await expect(log).toContainText("Leave today at 18:37");
  await expect(log).toContainText("U1 at 18:42");
  await expect(log).toContainText("closes at 19:30 (from its website)");
  await expect(log).toContainText("“Leave for Flensburg”");
  await expect(page.getByRole("button", { name: /remember it/ })).toBeVisible();
});
