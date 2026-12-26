import { expect, test, type Page } from "@playwright/test";
import { changePhone, fakePhone, openScreen, phoneState } from "./phone-fake.js";

const NOW = "2026-12-22T10:00:00";
const ms = (value: string) => Date.parse(value);
const ics = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//made up//", ...lines, "END:VCALENDAR", ""].join("\r\n");
const event = (title: string, start: string, end: string) => ["BEGIN:VEVENT", `UID:${title}`, `SUMMARY:${title}`, start, end, "END:VEVENT"];
const today = (page: Page) => page.getByRole("button", { name: "Today", exact: true }).click();
const news = (page: Page) => page.getByRole("region", { name: "From your phone" });

test.beforeEach(({ page }) => page.clock.setFixedTime(new Date(NOW)));

test("Phone appointments block time, whole days do not, and nothing is copied", async ({ page }) => {
  await fakePhone(page, {
    events: [
      { id: "1", title: "Dentist", begin: ms("2026-12-22T14:00:00"), end: ms("2026-12-22T15:00:00"), allDay: false, place: "", free: false },
      { id: "2", title: "Aunt's birthday", begin: Date.UTC(2026, 11, 22), end: Date.UTC(2026, 11, 23), allDay: true, place: "", free: true },
    ],
  });
  await page.goto("/");
  const main = page.locator("main");
  await expect(main).toContainText("From your phone calendar");
  await expect(page.locator(".day-steps, .next-up").first()).toContainText("Dentist");
  await expect(page.getByRole("button", { name: "Edit event Dentist" })).toHaveCount(0);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByLabel("Message Daybook").fill("am i free today at 14:30?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("Dentist (");
  await today(page);
  await page.getByRole("button", { name: "Hide event Dentist" }).click();
  await expect(page.locator(".day-steps, .next-up").first()).not.toContainText("Dentist");
  await page.reload();
  await expect(main).toContainText("Aunt's birthday");
  await expect(main).not.toContainText("Dentist");
  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
    const count = await new Promise<number>((resolve) => { const all = db.transaction("events").objectStore("events").count(); all.onsuccess = () => resolve(all.result); });
    db.close();
    return count;
  });
  expect(stored).toBe(0);
});

test("A downloaded calendar file is added once, with a reminder, and can be undone", async ({ page }) => {
  await fakePhone(page, {
    files: [
      { name: "interview.ics", modified: ms("2026-12-22T09:00:00"), text: ics(...event("Interview at Acme", "DTSTART:20261223T120000Z", "DTEND:20261223T130000Z")) },
      { name: "old.ics", modified: ms("2026-12-20T09:00:00"), text: ics(...event("Last year", "DTSTART:20251223T120000Z", "DTEND:20251223T130000Z")) },
      { name: "broken.ics", modified: ms("2026-12-22T09:30:00"), text: "hello" },
    ],
  });
  await page.goto("/");
  await expect(news(page)).toContainText("Added “Interview at Acme”");
  await expect(news(page)).toContainText("with a reminder an hour before");
  await expect(news(page)).toContainText("“broken.ics” could not be read");
  await expect(page.locator("main")).not.toContainText("Last year");
  await page.reload();
  await expect(page.getByRole("button", { name: "Delete event Interview at Acme" })).toHaveCount(1);
  await news(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "Delete event Interview at Acme" })).toHaveCount(0);
  await page.reload();
  await expect(news(page)).toContainText("broken.ics");
  await expect(page.locator("main")).not.toContainText("Interview at Acme");
});

test("A payment waits for a check, a parcel becomes a task, other notices are dropped", async ({ page }) => {
  const at = ms("2026-12-22T09:50:00");
  await fakePhone(page, {
    signals: [
      { id: "a", app: "com.paypal.android.p2pmobile", title: "PayPal", text: "You paid €12.40 EUR to REWE Markt", at },
      { id: "b", app: "com.google.android.apps.walletnfcrel", title: "REWE", text: "€12.40 paid with Visa ••1234", at: at + 1000 },
      { id: "c", app: "de.dhl.paket", title: "Ihr Paket ist abholbereit", text: "Es liegt in der Packstation 145 bis 29.12. bereit.", at },
      { id: "d", app: "com.paypal.android.p2pmobile", title: "Security", text: "New login", at },
    ],
  });
  await page.goto("/");
  await expect(news(page)).toContainText("1 payment to check");
  await expect(news(page)).not.toContainText("12.40");
  await expect(news(page)).toContainText("Added “Pick up parcel from Packstation 145”, by");
  await expect.poll(async () => (await phoneState(page)).signals).toEqual([]);
  await news(page).getByRole("button", { name: "Open Money" }).click();
  const check = page.getByRole("region", { name: "Payments to check" });
  await expect(check.getByLabel("Shop")).toHaveValue("REWE Markt");
  await check.getByRole("button", { name: "Save payment" }).click();
  await expect(check).toHaveCount(0);
  await expect(page.locator("main")).toContainText("REWE Markt");

  await changePhone(page, { signals: [{ id: "e", app: "com.paypal.android.p2pmobile", title: "PayPal", text: "You paid €12.40 EUR to REWE Markt", at: at + 3_600_000 }] });
  await page.reload();
  await news(page).getByRole("button", { name: "Open Money" }).click();
  await expect(check).toContainText("looks already saved");
  await check.getByRole("button", { name: "Leave out" }).click();
  await today(page);
  await news(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("main")).not.toContainText("Packstation");
});

test("The apps to listen to can be changed", async ({ page }) => {
  await fakePhone(page);
  await page.goto("/");
  await openScreen(page, "Check-up");
  const apps = page.getByRole("region", { name: "Apps Daybook may listen to" });
  await apps.getByRole("button", { name: "Stop listening to PayPal" }).click();
  await apps.getByLabel("Add an app").selectOption({ label: "Some chat" });
  await apps.getByRole("button", { name: "Add", exact: true }).click();
  await expect(apps).toContainText("parcels and payments");
  await expect.poll(async () => (await phoneState(page)).signalApps).toContain("com.example.chat");
  expect((await phoneState(page)).signalApps).not.toContain("com.paypal.android.p2pmobile");
});

test("Sleep comes from the watch, or else from the phone, and steady habits are suggested", async ({ page }) => {
  const night = (day: number) => ({ date: `2026-12-${day}`, bed: new Date(`2026-12-${day}T00:40:00`).toISOString(), wake: new Date(`2026-12-${day}T08:50:00`).toISOString() });
  await fakePhone(page, { nights: [22, 21, 20, 19, 18].map(night) });
  await page.goto("/");
  await expect(page.locator("main")).toContainText("when you put the phone down");
  await expect(news(page)).toContainText("Over 5 nights you slept about 00:45–08:45");
  await news(page).getByRole("button", { name: "Use these hours" }).click();
  await expect(news(page)).toHaveCount(0);
  const empty = { value: null, recordedAt: null };
  await changePhone(page, {
    watch: { permission: "granted", steps: empty, heartRateBpm: empty, exerciseMinutes: empty, lastSyncAt: new Date(NOW).toISOString(), sleep: { id: "w1", startTime: new Date("2026-12-22T01:10:00").toISOString(), endTime: new Date("2026-12-22T09:05:00").toISOString(), recordedAt: new Date("2026-12-22T09:05:00").toISOString() } },
  });
  await page.reload();
  await expect(page.locator("main")).toContainText("Source: watch sleep");

  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction("tasks", "readwrite");
    for (const day of ["03", "10", "17"]) {
      tx.objectStore("tasks").put({ id: `l${day}`, kind: "task", title: "Laundry", minutes: 40, priority: 2, done: true, dependsOn: [], createdAt: `2026-12-${day}T08:00:00.000Z`, history: [{ at: `2026-12-${day}T18:00:00.000Z`, outcome: "complete", minutes: 40 }] });
    }
    await new Promise((resolve) => { tx.oncomplete = resolve; });
    db.close();
  });
  await page.reload();
  await expect(news(page)).toContainText("You do “Laundry” about every 7 days. Plan it for Thursday");
  await news(page).getByRole("button", { name: "Plan Laundry" }).click();
  await expect(news(page)).toHaveCount(0);
  await expect(page.locator("main")).toContainText("Laundry");
});
