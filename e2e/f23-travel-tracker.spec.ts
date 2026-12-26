import { sheetPdf } from "./sheet-pdf-fake.js";
import { expect, test, type Page } from "@playwright/test";
import { changePhone, fakePhone } from "./phone-fake.js";

const at = (time: string, day = "23") => new Date(`2026-12-${day}T${time}:00`).toISOString();
const leg = (name: string, from: string, to: string, a: string, b: string, more: object = {}) =>
  ({ mode: "SUBWAY", displayName: name, startTime: at(from), scheduledStartTime: at(from), endTime: at(to), from: { name: a }, to: { name: b }, ...more });
const news = (page: Page) => page.getByRole("region", { name: "From your phone" });
const putHome = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
  const saved = await new Promise<Record<string, unknown> | undefined>((resolve) => { const get = db.transaction("locations").objectStore("locations").get("main"); get.onsuccess = () => resolve(get.result); });
  const tx = db.transaction("locations", "readwrite");
  tx.objectStore("locations").put({ permission: "granted", backgroundPermission: "granted", history: [], visitStates: {}, taskAlerts: {}, ...saved, id: "main", places: [{ id: "h", name: "Home", lat: 53.55, lng: 10.0, radiusMeters: 150, createdAt: "2026-12-01T00:00:00.000Z" }] });
  await new Promise((resolve) => { tx.oncomplete = resolve; });
  db.close();
});

test("The way to an appointment is planned from home on a tap, and a delay notice checks it again", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-22T21:00:00"));
  await fakePhone(page, {
    events: [
      { id: "1", title: "Dentist", begin: Date.parse(at("12:00")), end: Date.parse(at("13:00")), allDay: false, place: "Beispielweg 5, Hamburg", free: false },
      { id: "2", title: "Video call", begin: Date.parse(at("15:00")), end: Date.parse(at("16:00")), allDay: false, place: "https://zoom.example/1", free: false },
    ],
  });
  const asked: string[] = [];
  let late = 0;
  await page.route("https://api.transitous.org/**", (route) => {
    const url = new URL(route.request().url());
    asked.push(url.href);
    if (url.pathname.endsWith("/geocode")) return route.fulfill({ json: [{ type: "ADDRESS", name: "Beispielweg 5", lat: 53.6, lon: 10.02 }] });
    const start = late ? at("11:29") : at("11:20");
    return route.fulfill({ json: { itineraries: [{ startTime: at("11:15"), endTime: at("11:50"), legs: [leg("U3", "11:20", "11:35", "Start", "Barmbek", { startTime: start, scheduledStartTime: at("11:20"), alerts: [{ headerText: "Aufzug defekt" }] }), leg("S1", "11:42", "11:48", "Barmbek", "Ziel")] }] } });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Hide event Dentist" })).toBeVisible();
  await putHome(page);
  await page.reload();
  await expect(page.getByRole("button", { name: "Plan the way to Video call" })).toHaveCount(0);
  expect(asked).toEqual([]);
  await page.getByRole("button", { name: "Plan the way to Dentist" }).click();
  await expect(news(page)).toContainText("Leave at 11:10 for “Dentist”: U3 at 11:20 from Start to Barmbek, then S1");
  const card = page.getByRole("region", { name: "Trip to Dentist" });
  await expect(card).toContainText("From home: U3 at 11:20");
  await expect(card).toContainText("Aufzug defekt");
  expect(asked.join(" ")).not.toContain("Dentist");
  await expect(page.getByRole("button", { name: "Plan the way to Dentist" })).toHaveCount(0);

  late = 9;
  await page.clock.setFixedTime(new Date("2026-12-23T10:30:00"));
  await changePhone(page, { signals: [{ id: "t", app: "de.hochbahn.hvvswitch", title: "U3", text: "U3 ca. 9 Min. später", at: Date.parse(at("10:29")) }, { id: "o", app: "de.hochbahn.hvvswitch", title: "S 3", text: "S3 fällt aus", at: Date.parse(at("10:29")) }] });
  await page.reload();
  await expect(card.getByRole("alert")).toContainText("U3 is running about 9 minutes late");
  await news(page).getByRole("button", { name: "Undo" }).click();
  await expect(card).toHaveCount(0);
});

const file = (name: string, ...rows: string[]) => ({ id: `content://${name}`, name: `${name}.csv`, base64: Buffer.from(rows.join("\n")).toString("base64") });
const career = (...rows: string[]) => file("Applications", "#,Company,Role,Location,Applied on,Result", ...rows);
const odd = (...rows: string[]) => file("Odd jobs", "Date,Company,Job title,Area,Pay,Channel,Contact,Link,Status,Notes", ...rows);
// The way Drive really hands a Google Sheet over.
const phd = {
  id: "content://PhD",
  name: "PhD.pdf",
  base64: Buffer.from(sheetPdf([
    ["#", "Professor", "Institution", "City", "Email", "Address checked?", "Topic 1", "Topic 2", "Draft status", "Sent on", "Reply", "Next step"],
    ["1", "Prof. Muster", "Uni Kiel", "Kiel", "", "", "", "", "Draft ready", "2026-12-01", "Declined 3 Dec: \nno funding", ""],
  ]), "latin1").toString("base64"),
};

test("Several Drive trackers are read again each time, and the sheets always win", async ({ page }) => {
  const first = career("1,Acme GmbH,Data Engineer,Hamburg,2026-12-10,", "2,Beispiel AG,ML Engineer,Kiel,2026-12-12,");
  const second = odd("2026-12-16,Lager GmbH,Helfer,Kiel,,,,,To fill,", "2026-12-16,Imbiss,Koch,Kiel,,,,,Sent 17 Dec,");
  await fakePhone(page, { tracker: { offered: [first, second], linked: [] } });
  await page.goto("/");
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  const tracker = page.getByRole("region", { name: "Tracker" });
  await tracker.getByRole("button", { name: "Choose your trackers from Drive" }).click();
  await expect(tracker.getByRole("status")).toContainText("4 new");
  await expect(page.getByLabel("Paste job text or a link")).toBeHidden();
  await expect(tracker.getByRole("button", { name: "Applied 3" })).toBeVisible();
  await changePhone(page, { tracker: { offered: [phd], linked: [first, second] } });
  await tracker.getByRole("button", { name: "Add another tracker" }).click();
  await expect(tracker.getByRole("status")).toContainText("1 new, 0 changed");
  await expect(tracker.getByRole("list", { name: "Linked trackers" }).getByRole("listitem")).toHaveCount(3);
  await tracker.getByLabel("Show tracker").selectOption("PhD");
  await expect(tracker.getByRole("button", { name: "Rejected 1" })).toBeVisible();
  await expect(tracker.getByRole("button", { name: "All 1" })).toBeVisible();

  // One file changed, one lost a row, one cannot be opened: the others still arrive.
  await changePhone(page, { tracker: { offered: [], linked: [career("1,Acme GmbH,Data Engineer,Hamburg,2026-12-10,Rejected", "2,Beispiel AG,ML Engineer,Kiel,2026-12-12,", "3,Neu SE,Analyst,Berlin,2026-12-20,"), odd("2026-12-16,Imbiss,Koch,Kiel,,,,,Sent 17 Dec,"), { id: phd.id, name: phd.name, error: "No connection." }] } });
  await page.reload();
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await expect(tracker.getByRole("status")).toContainText("1 new, 1 changed, 1 removed");
  await expect(tracker.getByRole("alert")).toContainText("PhD: No connection.");
  await tracker.getByRole("button", { name: "Rejected 2" }).click();
  await tracker.getByLabel("Search the tracker").fill("acme");
  await expect(tracker.locator(".tracker-list").getByRole("listitem")).toHaveCount(1);
  await changePhone(page, { tracker: { offered: [], linked: [odd("2026-12-16,Imbiss,Koch,Kiel,,,,,Sent 17 Dec,")] } });
  await tracker.getByRole("button", { name: "Refresh" }).click();
  await expect(tracker.getByRole("status")).toContainText("Nothing changed");
  await tracker.getByRole("button", { name: "Unlink Odd jobs" }).click();
  await expect(page.getByLabel("Paste job text or a link")).toBeVisible();
});

test("A tracker row asks the phone AI for a text, and never becomes a task", async ({ page }) => {
  await fakePhone(page, { ai: { "You are Daybook": "Dear team, I would like to ask about my application." }, tracker: { offered: [], linked: [career("1,Acme GmbH,Data Engineer,Hamburg,2026-12-10,")] } });
  await page.goto("/");
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await page.getByRole("button", { name: "Ask AI about Data Engineer at Acme GmbH" }).click();
  await expect(page.getByRole("log")).toContainText("Dear team");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.locator("main")).not.toContainText("Write a short");
});
