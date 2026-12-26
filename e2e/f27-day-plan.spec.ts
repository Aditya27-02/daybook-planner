import { expect, test, type Page } from "@playwright/test";
import { changePhone, fakePhone, phoneState } from "./phone-fake.js";

// Everything here is made up.
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();
const task = (id: string, title: string, more = {}) => ({ id, kind: "task", title, minutes: 30, priority: 2, dependsOn: [], done: false, createdAt: at(20, 9), ...more });
const job = (id: string, company: string, role: string, stage: string, more = {}) => ({ id, kind: "career", company, role, stage, history: [], ...more });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 11, 42));
  await page.route(/https:\/\/(?!127)/, (route) => route.fulfill({ status: 404, body: "" }));
});
async function put(page: Page, stores: Record<string, unknown[]>) {
  await page.evaluate(async (all) => {
    const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction(Object.keys(all), "readwrite");
    for (const [name, rows] of Object.entries(all)) rows.forEach((row) => tx.objectStore(name).put(row));
    await new Promise((resolve) => { tx.oncomplete = resolve; });
    db.close();
  }, stores);
  await page.reload();
}
const read = (page: Page, store: string) => page.evaluate(async (name) => {
  const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
  const rows = await new Promise<Record<string, unknown>[]>((resolve) => { const all = db.transaction(name).objectStore(name).getAll(); all.onsuccess = () => resolve(all.result); });
  db.close();
  return rows;
}, store);
async function say(page: Page, text: string) {
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}
const seed = {
  tasks: [task("go", "Leave for Teststadt", { fixedStart: at(23, 16), fixedEnd: at(23, 16, 30), locked: true }), task("bat", "Buy batteries", { scheduledDate: "2026-12-23" })],
  events: [{ id: "e", kind: "event", title: "Language practice", start: at(23, 19), end: at(23, 19, 15), createdAt: at(20, 9) }],
  jobs: [job("a", "Beispiel AG", "Planner", "ready", { deadline: "2026-12-30" })],
};

test("The day is in order on Today, in the chat and on the home screen", async ({ page }) => {
  await fakePhone(page, { widget: { placed: false, asked: 0, open: null, steps: [] } });
  await page.goto("/");
  await put(page, seed);
  const rows = page.getByRole("region", { name: "Your day" }).getByRole("listitem");
  await expect(rows.first()).toContainText("Apply: Planner at Beispiel AG, closes 30 Dec");
  const texts = await rows.allInnerTexts();
  const place = (text: string) => texts.findIndex((row) => row.includes(text));
  expect(place("Pack for Teststadt")).toBe(place("Leave for Teststadt") - 1);
  expect(place("Language practice")).toBeGreaterThan(place("Leave for Teststadt"));
  // Nothing is wider than the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect.poll(async () => (await phoneState(page)).widget.steps.map((step) => step.title)).toContain("Leave for Teststadt");
  const offer = page.getByRole("region", { name: "Home screen widget" });
  await offer.getByRole("button", { name: "Add the widget" }).click();
  await expect(offer).toHaveCount(0);
  expect((await phoneState(page)).widget.asked).toBe(1);
  // A tap on the widget's button opens the chat.
  await changePhone(page, { widget: { placed: true, asked: 1, open: "Chat", steps: [] } });
  await page.evaluate(() => window.dispatchEvent(new Event("daybook-open")));
  await say(page, "good morning");
  const log = page.getByRole("log");
  await expect(log).toContainText("Good morning! Your day, in order:");
  await expect(log).toContainText(/16:00\s+Leave for Teststadt[\s\S]*19:00\s+Language practice/);
  await say(page, "i am tired today");
  await expect(log).toContainText("Only this cannot wait today");
  await page.getByRole("button", { name: "Move “Buy batteries” to tomorrow" }).click();
  await expect.poll(async () => (await read(page, "tasks")).find((row) => row.id === "bat")?.scheduledDate).toBe("2026-12-24");
});

test("News about a company reaches the right application", async ({ page }) => {
  await fakePhone(page);
  await page.goto("/");
  await put(page, { jobs: [
    job("old", "Beispiel AG", "Clerk", "rejected"), job("one", "Beispiel AG", "Planner", "applied", { appliedAt: at(1, 9) }), job("two", "Beispiel AG", "Analyst", "applied", { appliedAt: at(2, 9) }), job("new", "Muster GmbH", "Buyer", "ready"),
  ] });
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const log = page.getByRole("log");
  await say(page, "applied to Muster today");
  await expect(log).toContainText("Updated Muster GmbH to applied");
  await say(page, "Beispiel AG rejected me");
  await page.getByRole("button", { name: "Analyst", exact: true }).click();
  await expect(log).toContainText("Marked Beispiel AG as rejected");
  const jobs = await read(page, "jobs");
  expect(Object.fromEntries(jobs.map((row) => [row.id, row.stage]))).toEqual({ old: "rejected", one: "applied", two: "rejected", new: "applied" });
  expect(jobs.find((row) => row.id === "new")?.appliedAt).toBeTruthy();
  await say(page, "which companies havent replied");
  await expect(log).toContainText("Beispiel AG: Planner, sent");
});

test("Short notes about life are understood, and can be undone", async ({ page }) => {
  await fakePhone(page);
  await page.goto("/");
  await put(page, { tasks: [task("bank", "Call the bank")] });
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const log = page.getByRole("log");
  await say(page, "aldi 23,40");
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(log).toContainText("Saved expense");
  await say(page, "remind me to take meds at 9am and 9pm");
  await expect(log).toContainText(/take meds.*and.*take meds/);
  expect((await read(page, "tasks")).filter((row) => row.title === "take meds")).toHaveLength(2);
  await say(page, "make call the bank urgent");
  await expect(log).toContainText("“Call the bank” now has urgent priority.");
  await say(page, "undo");
  await expect(log).toContainText("Undone.");
  expect((await read(page, "tasks")).find((row) => row.id === "bank")?.priority).toBe(2);
  await say(page, "note: the bin goes out on Monday");
  await expect(log).toContainText("Saved note");
});

test("The AI's answer appears while it is being written", async ({ page }) => {
  await fakePhone(page, { ai: { "You are Daybook": "Croston splits size and interval." } });
  await page.addInitScript(() => { (window as unknown as { slowAi: boolean }).slowAi = true; });
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "Explain Croston's method");
  await expect(page.locator(".chat-writing")).toHaveText("Croston spli");
  await page.evaluate(() => (window as unknown as { finishAi(): void }).finishAi());
  await expect(page.getByRole("log")).toContainText("Croston splits size and interval.");
  await expect(page.locator(".chat-writing")).toHaveCount(0);
});

test("The week is grouped by day", async ({ page }) => {
  await page.goto("/");
  await put(page, { events: [...seed.events, { ...seed.events[0], id: "f", title: "Dentist", start: at(24, 9), end: at(24, 10) }] });
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.locator(".week-day")).toHaveText(["Today", "Tomorrow"]);
});
