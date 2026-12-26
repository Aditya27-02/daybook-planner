import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { changePhone, fakePhone, type FakePhone } from "./phone-fake.js";

// Everything here is made up.
const noon = new Date(2026, 11, 23, 12, 0).getTime();
const CLOSED = { width: 344, height: 882 }, OPEN = { width: 768, height: 884 }, FLIP = { width: 412, height: 915 };

async function start(page: Page, size: { width: number; height: number }, fold: FakePhone["fold"] = null) {
  await page.clock.setFixedTime(noon);
  await page.setViewportSize(size);
  await fakePhone(page, { fold });
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  for (const text of ["Dentist today at 16:00", "Interview at Beispiel GmbH on 27 December at 12:30", "Buy vegetables tomorrow at 15:00"]) {
    await page.getByLabel("Message Daybook").fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByLabel("Message Daybook")).toHaveValue("");
  }
}
/** What Android does when the phone is opened, closed or bent. */
async function bend(page: Page, fold: FakePhone["fold"], size?: { width: number; height: number }) {
  await changePhone(page, { fold });
  if (size) await page.setViewportSize(size);
  await page.evaluate(() => window.dispatchEvent(new Event("daybook-fold")));
}
const box = async (page: Page, what: string) => (await page.locator(what).first().boundingBox())!;
const noSideways = (page: Page) => page.evaluate(() => document.querySelector("main")!.scrollWidth <= document.querySelector("main")!.clientWidth + 1);

test("Opening the phone while writing keeps the words and shows the day beside the chat", async ({ page }) => {
  await start(page, CLOSED);
  await expect(page.locator(".day-page")).toHaveCount(0);
  await page.getByLabel("Message Daybook").fill("Call the landlord");
  await bend(page, { axis: "vertical", start: 384, end: 384, half: false }, OPEN);
  await expect(page.getByLabel("Message Daybook")).toHaveValue("Call the landlord");
  await expect(page.getByLabel("Your day", { exact: true })).toContainText("Dentist");
  // Nothing lies on the bend.
  await expect.poll(async () => { const day = await box(page, ".day-page"); return day.x + day.width; }).toBeLessThanOrEqual(384);
  expect((await box(page, ".chat-screen")).x).toBeGreaterThanOrEqual(384);
  expect(await noSideways(page)).toBe(true);

  await bend(page, null, CLOSED);
  await expect(page.locator(".day-page")).toHaveCount(0);
  await expect(page.getByLabel("Message Daybook")).toHaveValue("Call the landlord");
  await expect(page.getByLabel("Message Daybook")).toBeInViewport();
});

test("Unfolded, Today, Week and More use both halves, also after a reload", async ({ page }) => {
  await start(page, OPEN, { axis: "vertical", start: 384, end: 384, half: false });
  for (const [tab, left, right] of [["Today", ".day-page", "main > section:not(.today-now)"], ["Week", ".week-group >> nth=0", ".week-group >> nth=1"], ["More", ".more-card >> nth=0", ".more-card >> nth=1"]] as const) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    const [a, b] = [await box(page, left), await box(page, right)];
    expect(a.x + a.width, tab).toBeLessThanOrEqual(384);
    expect(b.x, tab).toBeGreaterThanOrEqual(384);
    expect(await noSideways(page), tab).toBe(true);
  }
  await page.reload();
  await expect.poll(async () => { const day = await box(page, ".day-page"); return day.x + day.width; }).toBeLessThanOrEqual(384);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations.map((one) => one.id)).toEqual([]);
});

test("Half open like a book, a page with one column stays off the bend", async ({ page }) => {
  await start(page, OPEN, { axis: "vertical", start: 376, end: 392, half: true });
  for (const tab of ["Jobs", "Money"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    expect((await box(page, "main > section")).x, tab).toBeGreaterThanOrEqual(392);
    const title = await box(page, "main > header");
    expect(title.x + title.width, tab).toBeLessThanOrEqual(376);
    expect(await noSideways(page), tab).toBe(true);
  }
});

test("Standing half open, the day is on the upper half and the writing on the lower one", async ({ page }) => {
  await start(page, FLIP, { axis: "horizontal", start: 457, end: 458, half: true });
  await expect.poll(async () => (await box(page, ".chat-composer")).y).toBeGreaterThanOrEqual(457);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Today", exact: true }).click();
  const upper = async () => { const day = await box(page, ".day-page"); return day.y >= 0 && day.y + day.height <= 457; };
  expect(await upper()).toBe(true);
  // The rest scrolls below it.
  await page.locator("main").evaluate((main) => { main.scrollTop = 500; });
  await expect.poll(upper).toBe(true);
  await bend(page, { axis: "horizontal", start: 457, end: 458, half: false });
  await expect(page.locator("html[data-half]")).toHaveCount(0);
  expect(await noSideways(page)).toBe(true);
});

test("What you were reading stays in view when the phone is closed", async ({ page }) => {
  await start(page, OPEN);
  await page.getByRole("button", { name: "Money", exact: true }).click();
  const bills = page.getByRole("heading", { name: "Recurring bills" });
  await bills.evaluate((heading) => heading.closest(".money-section, section")!.scrollIntoView({ block: "start" }));
  await bills.evaluate((heading) => { document.querySelector("main")!.scrollTop += heading.getBoundingClientRect().top - 60; });
  await expect(bills).toBeInViewport();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.setViewportSize(CLOSED);
  await expect(bills).toBeInViewport();
});

test("A phone that cannot say where it bends, or says nonsense, still gets a good page", async ({ page }) => {
  await start(page, OPEN, "broken");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.locator("html[data-fold]")).toHaveCount(0);
  await expect(page.locator(".day-page")).toBeVisible();
  // Straight after closing, Android may still name the old bend.
  await bend(page, { axis: "vertical", start: 384, end: 384, half: true }, CLOSED);
  await expect(page.locator("html[data-fold]")).toHaveCount(0);
  expect(await noSideways(page)).toBe(true);
});

test("A tap on a day in the week strip goes to that day", async ({ page }) => {
  await start(page, { width: 360, height: 520 });
  await page.getByRole("button", { name: "Week", exact: true }).click();
  const strip = page.getByRole("group", { name: "Go to a day" });
  await expect(strip.getByRole("button")).toHaveCount(7);
  await expect(strip.getByRole("button", { name: /25 December, nothing planned/ })).toBeDisabled();
  await strip.getByRole("button", { name: /27 December, 1 planned/ }).click();
  await expect(page.locator(".week-group").last().getByText(/Interview/).first()).toBeInViewport();
});
