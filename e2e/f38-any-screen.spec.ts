import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Everything here is made up.
const noon = new Date(2026, 11, 23, 12, 0).getTime();
const SIZES = { "a small old phone": [320, 568], "a common phone": [360, 780], "a phone lying down": [915, 412], "a closed foldable": [344, 882], "the outer screen of a flip phone": [360, 380], "an unfolded phone": [768, 860], "a phone that folds twice": [1008, 844], "a tablet": [1280, 800] } as const;
const TABS = ["Today", "Chat", "Week", "Jobs", "Money", "More"];
/** Tone by tone what Android makes from a purple wallpaper. */
const PURPLE = {
  a100: "#e9ddff", a200: "#d0bcff", a500: "#7f67be", a600: "#6750a4", a700: "#4f378b", a900: "#22005d",
  n10: "#fffbff", n50: "#f4eff4", n100: "#e6e1e5", n800: "#313033", n900: "#1c1b1e",
  m100: "#e7e0eb", m200: "#cac4cf", m400: "#948f99", m500: "#7a757f", m600: "#605d66", m700: "#49454e",
};

async function fill(page: Page) {
  await page.clock.setFixedTime(noon);
  await fakePhone(page, {
    nights: [{ date: "2026-12-23", bed: new Date(2026, 11, 22, 23, 40).toISOString(), wake: new Date(2026, 11, 23, 6, 50).toISOString() }],
    steps: { state: "on", steps: 3210, readAt: noon, since: 1, allow: true, walkMinutes: 41, meters: 2360 },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  for (const text of ["Interview at Beispielverwaltungsgesellschaft GmbH on 27 December at 12:30", "Buy vegetables and washing powder tomorrow at 15:00"]) {
    await page.getByLabel("Message Daybook").fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByLabel("Message Daybook")).toHaveValue("");
  }
}

/** Nothing sticks out sideways, and every main button is on the screen. */
async function fits(page: Page, where: string) {
  const out = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    const wide = main.scrollWidth > main.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1;
    const lost = [...document.querySelectorAll("nav button")].filter((button) => {
      const box = button.getBoundingClientRect();
      return box.left < 0 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1 || box.height < 40;
    });
    const guilty = wide ? [...main.querySelectorAll("*")].filter((one) => one.getBoundingClientRect().right > main.getBoundingClientRect().right + 1).slice(0, 3).map((one) => `${one.tagName}.${one.className}: ${one.textContent?.slice(0, 40) || one.outerHTML.slice(0, 120)}`) : [];
    return { wide, guilty, lost: lost.length };
  });
  expect(out, where).toEqual({ wide: false, guilty: [], lost: 0 });
}

for (const [name, [width, height]] of Object.entries(SIZES)) {
  test(`Every screen fits on ${name}, also with big text`, async ({ page }) => {
    test.setTimeout(45_000);
    await page.setViewportSize({ width, height });
    await fill(page);
    for (const zoom of [100, 140]) {
      // What Android does when you choose bigger text.
      await page.evaluate((percent) => document.documentElement.style.setProperty("-webkit-text-size-adjust", `${percent}%`), zoom);
      for (const tab of TABS) {
        await page.getByRole("button", { name: tab, exact: true }).click();
        await fits(page, `${tab} at ${zoom}%`);
      }
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await fits(page, `Settings at ${zoom}%`);
    }
    await page.reload();
    await expect(page.locator(".today-now")).toBeVisible();
  });
}

test("Daybook takes the wallpaper's colours, stays readable, and can go back to green", async ({ page }) => {
  await page.clock.setFixedTime(noon);
  await fakePhone(page, { shades: PURPLE });
  await page.goto("/");
  const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim());
  const main = page.locator(".today-now .primary").first();
  await expect(main).toHaveCSS("background-color", "rgb(103, 80, 164)");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const tab of TABS) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations.map((one) => `${colorScheme} ${tab} ${one.id}: ${one.nodes[0]?.html}`)).toEqual([]);
    }
  }
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Colours", { exact: true }).selectOption({ label: "Daybook green" });
  await expect.poll(accent).toBe("#3e6048");
  await page.reload();
  await expect.poll(accent).toBe("#3e6048");
});

test("An older phone without wallpaper colours keeps Daybook's green", async ({ page }) => {
  await fakePhone(page, { shades: { a600: "red;}" } });
  await page.goto("/");
  await expect(page.locator(".today-now .primary").first()).toHaveCSS("background-color", "rgb(62, 96, 72)");
});
