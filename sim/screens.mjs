// Pictures of every screen at phone size, plus anything wider than the phone. node sim/screens.mjs <out> [port]
import { chromium } from "@playwright/test";
import { preview } from "vite";
const out = process.argv[2]; const port = Number(process.argv[3] ?? 4391);
const server = await preview({ root: "apps/web", preview: { port, strictPort: true } });
const browser = await chromium.launch(process.platform === "win32" ? { channel: process.env.E2E_BROWSER ?? "msedge" } : {});
const page = await browser.newPage({ viewport: { width: 412, height: 860 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1.5, colorScheme: process.argv[4] ?? "light" });
page.on("dialog", (d) => void d.accept());
await page.goto(`http://localhost:${port}/`);
const nav = page.getByRole("navigation", { name: "Main navigation" });
await nav.getByRole("button", { name: /Chat/ }).click();
for (const text of ["remind me to make tea in 5 minutes", "apply to 5 jobs every day", "finish my CV by Friday, 2 hours", "dentist on 28 December at 3pm", "remind me when I am at Aldi to buy eggs"]) {
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  await page.waitForTimeout(300);
}
const shot = async (name) => {
  await page.waitForTimeout(250);
  const m = await page.evaluate(() => {
    const n = document.querySelector("nav").getBoundingClientRect();
    return { inner: [innerWidth, innerHeight], visual: [visualViewport.width, visualViewport.height, visualViewport.scale], docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight, navBottom: n.bottom,
      wide: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > 413).slice(0, 5).map((e) => e.tagName + "." + e.className + " " + Math.round(e.getBoundingClientRect().right)) };
  });
  console.log(name, JSON.stringify(m));
  await page.screenshot({ path: `${out}/${name}.png` });
};
await shot("chat");
for (const name of ["Today", "Jobs", "More"]) { await nav.getByRole("button", { name }).click(); await shot(name.toLowerCase()); }
for (const name of ["Inbox", "Habits", "Money", "Learn", "Insights", "Settings"]) {
  await nav.getByRole("button", { name: "More" }).click();
  await page.locator(".more-menu").getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await shot(name.toLowerCase());
}
await browser.close(); await server.close(); process.exit(0);
