import { expect, test, type Page } from "@playwright/test";
import { changePhone, fakePhone, openScreen, phoneState } from "./phone-fake.js";

// All people, shops, points and posts here are made up.
const NOW = "2026-12-23T09:00:00";
const day = (d: number, h: number) => new Date(2026, 11, d, h).getTime();
const STUDY = `KIND: study
TITLE: SQL window functions
SUMMARY: They calculate over rows and keep every row.
POINT: OVER defines the window
TERM: OVER = names the window
PRACTICE: Rank sales by month
Q: What does OVER do?
A: It defines the window.
TOPIC: SQL window functions`;
const spot = (name: string, value: string, lat: number, lng: number, street = "Teststr.") => ({ geometry: { coordinates: [lng, lat] }, properties: { osm_type: "N", osm_id: name, osm_value: value, name, street, housenumber: "1", city: "Teststadt" } });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  for (const host of ["photon.komoot.io", "api.open-meteo.com", "overpass-api.de", "overpass.kumi.systems", "www.instagram.com", "api.transitous.org"]) await page.route(`https://${host}/**`, (route) => route.fulfill({ status: 404, body: "" }));
});

async function put(page: Page, store: string, rows: unknown[]) {
  await page.evaluate(async ([name, items]) => {
    const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
    await new Promise<void>((resolve, reject) => { const tx = db.transaction(name as string, "readwrite"); (items as unknown[]).forEach((item) => tx.objectStore(name as string).put(item)); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
    db.close();
  }, [store, rows] as const);
}
async function say(page: Page, text: string) {
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

test("A post shared from Instagram becomes study material with a quiz", async ({ page }) => {
  await fakePhone(page, { ai: { "patient tutor": STUDY } });
  await page.addInitScript(() => {
    (window as unknown as { daybookNative: Record<string, unknown> }).daybookNative.consumeSharedText = async () => {
      const count = Number(sessionStorage.getItem("shared") ?? 0);
      sessionStorage.setItem("shared", String(count + 1));
      return { text: ["https://www.instagram.com/reel/TestPost123/?igsh=abc", "https://www.instagram.com/p/Second456/"][count] ?? null };
    };
  });
  const seen: string[] = [];
  await page.route("https://www.instagram.com/**", (route) => {
    seen.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/html", body: '<div class="Caption"><a class="CaptionUsername">data.tips</a><br/>Window functions keep every row of your table. Use OVER.<div class="CaptionComments">3</div></div>' });
  });
  await page.goto("/");
  // Two shared in a row: both arrive.
  await expect(page.locator(".study-card")).toHaveCount(2);
  const card = page.locator(".study-card", { has: page.locator('a[href*="TestPost123"]') });
  await expect(card).toContainText("They calculate over rows");
  await expect(card).toContainText("data.tips");
  expect(seen).toContain("https://www.instagram.com/reel/TestPost123/embed/captioned/");
  await card.getByText("Study it").click();
  await expect(card).toContainText("Rank sales by month");
  await card.getByRole("button", { name: "Quiz me" }).click();
  await page.getByRole("button", { name: "Show answer" }).click();
  await expect(page.getByRole("region", { name: "Quiz" })).toContainText("It defines the window.");
  await page.getByRole("button", { name: "I knew it" }).click();
  await expect(page.getByText(/Well done/)).toBeVisible();
  await card.getByRole("button", { name: "+ SQL window functions" }).click();
  await expect(page.getByLabel("Chosen topics")).toContainText("SQL window functions");
  // Kept after a restart, and changing topics did not lose it.
  await page.reload();
  await openScreen(page, "Learn");
  await expect(card).toContainText("SQL window functions");
  await card.getByRole("button", { name: "Delete" }).click();
  await card.getByRole("button", { name: "Really delete?" }).click();
  await expect(card).toHaveCount(0);
});

test("A private post asks for its caption, and works without the AI too", async ({ page }) => {
  test.setTimeout(45_000);
  await fakePhone(page);
  await page.goto("/");
  await openScreen(page, "Learn");
  await page.getByLabel("Link to learn from").fill("https://www.instagram.com/p/Private99/");
  await page.getByRole("button", { name: "Make study material" }).click();
  const card = page.locator(".study-card");
  await expect(card).toContainText("shows no readable text", { timeout: 15_000 });
  await card.getByLabel("Caption or topic").fill("Croston's method forecasts slow moving spare parts. It splits size and interval. #forecasting");
  await card.getByRole("button", { name: "Use this text" }).click();
  await expect(card).toContainText("Croston's method forecasts slow moving spare parts.");
  await expect(card.getByRole("button", { name: "+ forecasting" })).toBeVisible();
});

test("The chat answers questions about your own data and flags numbers it cannot find", async ({ page }) => {
  await fakePhone(page, { ai: { "You are Daybook": "You spent €77.31 at Testmarkt." } });
  await page.goto("/");
  await put(page, "jobs", [{ id: "j", kind: "career", company: "Beispiel AG", role: "Data Analyst", stage: "interview", notes: "They use Power BI", history: [] }]);
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "spent 20 EUR at Testmarkt");
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("log")).toContainText("Saved expense");
  await expect(page.getByRole("log")).toContainText("Testmarkt");
  await say(page, "How should I prepare for the Beispiel AG interview?");
  const log = page.getByRole("log");
  await expect(log).toContainText("From the AI on your phone");
  await expect(log).toContainText("Please check 77.31");
  const asked = (await phoneState(page)).asked.at(-1)!;
  expect(asked.prompt).toContain("They use Power BI");
  expect((await phoneState(page)).asked.some((item) => item.prompt.includes("Beispiel AG"))).toBe(true);
  await say(page, "How much did I spend at Testmarkt?");
  await expect(log).toContainText(/spend at Testmarkt\?.*20/s);
  await say(page, "Should I avoid Testmarkt?");
  await expect.poll(async () => (await phoneState(page)).asked.length).toBe(2);
  expect((await phoneState(page)).asked.at(-1)!.prompt).toContain("Testmarkt (all time): €20.00, 1 payments");
  // Ordinary requests still go on the list.
  await say(page, "buy milk tomorrow 10m");
  await expect(log).toContainText(/Added “buy milk”/i);
  await changePhone(page, { ai: {} });
  await say(page, "What should I learn next?");
  await expect(log).toContainText("could not answer that");
});

test("Your day shows true lines, and the AI's words only when they fit", async ({ page }) => {
  test.setTimeout(40_000);
  await fakePhone(page, { ai: { "opening of a personal day plan": "Begin with the Beispiel AG application while the morning is quiet, and rest later." } });
  await page.goto("/");
  await put(page, "jobs", [{ id: "j", kind: "career", company: "Beispiel AG", role: "Data Analyst", stage: "ready", deadline: "2026-12-30", history: [] }]);
  await put(page, "events", [{ id: "e", kind: "event", title: "Dentist", start: new Date(2026, 11, 23, 14).toISOString(), end: new Date(2026, 11, 23, 15).toISOString(), createdAt: NOW }]);
  await page.reload();
  const card = page.getByRole("region", { name: "Your day" });
  await expect(card).toContainText("14:00Dentist");
  await expect(card).toContainText("Apply: Data Analyst at Beispiel AG, closes 30 Dec");
  await expect(card).toContainText("while the morning is quiet", { timeout: 12_000 });
});

test("Learns your usual shop, and 'at Testmarkt' means that one", async ({ page }) => {
  test.setTimeout(45_000);
  const stays = [
    ...[18, 19, 20, 21].map((d) => ({ lat: 50.1, lng: 8.1, from: day(d, 22), to: day(d, 31) })),
    { lat: 50.12, lng: 8.12, from: day(19, 12), to: day(19, 13), paid: day(19, 12) }, { lat: 50.12, lng: 8.12, from: day(21, 12), to: day(21, 13) },
  ];
  await fakePhone(page, { visits: { on: true, stays } });
  const looked: string[] = [];
  await page.route("https://photon.komoot.io/**", (route) => {
    looked.push(route.request().url());
    return route.fulfill({ json: { features: [spot("Testmarkt", "supermarket", 50.12, 8.12, "Musterweg"), spot("Blumen", "florist", 50.1201, 8.12)] } });
  });
  await page.goto("/");
  await openScreen(page, "Places & ideas");
  const panel = page.getByRole("region", { name: "Your usual places" });
  await panel.getByRole("button", { name: "Look again now" }).click();
  await expect(panel).toContainText("Testmarkt");
  await expect(panel).toContainText("Musterweg 1, Teststadt");
  await expect(panel).toContainText("2 days");
  // Where you sleep is never sent anywhere.
  expect(looked.some((url) => url.includes("lat=50.1000"))).toBe(false);
  await panel.getByRole("button", { name: "Save as Home" }).click();
  await expect(panel).toContainText("Home is saved.");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "remind me to buy eggs when I am at Testmarkt");
  await expect(page.getByRole("log")).toContainText("at the Testmarkt you usually go to (Musterweg 1)");
  await openScreen(page, "Places & ideas");
  await expect(panel).toContainText("Testmarkt");
  await panel.getByLabel("Keep learning my places").uncheck();
  expect((await phoneState(page)).visits.on).toBe(false);
  await panel.getByRole("button", { name: "Testmarkt is wrong" }).click();
  await expect(panel).not.toContainText("Musterweg");
});

test("Ideas for two at the destination respect arrival, holidays and your no", async ({ page }) => {
  test.setTimeout(45_000);
  await fakePhone(page);
  await page.route("https://photon.komoot.io/**", (route) => route.fulfill({ json: { features: [spot("Teststrand", "beach", 54.8, 9.44), spot("Testpark", "park", 54.79, 9.43), spot("Testkino", "cinema", 54.79, 9.44), spot("Testmuseum", "museum", 54.79, 9.43)] } }));
  await page.goto("/");
  await put(page, "tasks", [{ id: "trip", kind: "task", title: "Leave for Teststadt", minutes: 30, priority: 2, dependsOn: [], done: false, createdAt: NOW, fixedStart: new Date(2026, 11, 23, 16).toISOString(), fixedEnd: new Date(2026, 11, 23, 16, 30).toISOString() }]);
  await page.evaluate((leave) => localStorage.setItem("daybook.trips.v1", JSON.stringify({ trip: { from: { label: "A", lat: 53.55, lng: 10 }, to: { label: "Teststadt Hbf", lat: 54.78, lng: 9.43 }, leaveAt: leave } })), new Date(2026, 11, 23, 16).toISOString());
  await page.reload();
  const card = page.getByRole("region", { name: "Together" });
  await expect(card).toContainText("Together in Teststadt", { timeout: 20_000 });
  // On Today it stays one line until it is opened.
  await expect(card.getByRole("button", { name: "More ideas" })).toBeHidden();
  await card.getByText("Together in Teststadt").click();
  await expect(card).not.toContainText("Wednesday");
  await card.getByRole("button", { name: "More ideas" }).click();
  await expect(card).toContainText("Testkino");
  await expect(card.getByRole("link", { name: "Testkino in Google Maps" })).toHaveAttribute("href", /google\.com\/maps\/search/);
  await card.getByRole("button", { name: "Not Testkino" }).click();
  await expect(card).not.toContainText("Testkino");
  await card.getByRole("button", { name: /^Plan Test/ }).first().click();
  await expect(card).toContainText("In your calendar");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "what can we do together with my girlfriend?");
  await expect(page.getByRole("log")).toContainText("For you two in Teststadt");
});
