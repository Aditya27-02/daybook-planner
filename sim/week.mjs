// Simulates several days of use with a moving clock and a fake phone bridge. usage: node sim/week.mjs [out]
import { chromium } from "@playwright/test";
import { preview } from "vite";
const out = process.argv[2];
const server = await preview({ root: "apps/web", preview: { port: 4311, host: "127.0.0.1" }, logLevel: "silent" });
const browser = await chromium.launch(process.platform === "win32" ? { channel: process.env.E2E_BROWSER ?? "msedge" } : {});
const context = await browser.newContext({ viewport: { width: 412, height: 915 }, timezoneId: "Europe/Berlin", locale: "en-GB",
  userAgent: "Mozilla/5.0 (Linux; Android 16; SM-S948B) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36" });
await context.addInitScript(() => {
  const calls = (window.__calls = JSON.parse(localStorage.__calls ?? "[]"));
  const keep = (name, value) => { calls.push({ at: new Date().toString().slice(0, 21), name, value }); localStorage.__calls = JSON.stringify(calls.slice(-400)); };
  const ok = (value) => () => Promise.resolve(value);
  window.daybookNative = {
    checkHealthConnectAvailability: ok({ status: "unavailable", backgroundReadAvailable: false }),
    getHealthPermissions: ok({ granted: [], permission: "denied" }), requestHealthPermissions: ok({ granted: [], permission: "denied" }),
    readWatchHealth: () => Promise.reject(new Error("no watch")), checkExactAlarmPermission: ok({ canScheduleExact: true }),
    requestNotificationPermission: ok({ permission: "granted" }),
    scheduleNotification: (plan) => { keep("notify", plan.title); return Promise.resolve({ scheduled: true, mode: "exact" }); },
    showReminder: (plan) => { keep("notify", plan.title); return Promise.resolve({ shown: true }); },
    syncScheduledReminders: ({ reminders }) => { window.__alarms = reminders; return Promise.resolve({ scheduledCount: reminders.length, mode: "exact" }); },
    sendLightsOffNotification: ({ title }) => { keep("lights", title); return Promise.resolve({ sent: true }); },
    cancelNotification: ok({ cancelled: true }), getKeystoreStatus: ok({ ready: true, backupExcluded: true, alias: "x" }),
    getLlmStatus: ok({ available: false, modelInstalled: false, modelName: null, modelSizeMb: null, backend: "none" }),
    parseWithLlm: () => Promise.reject(new Error("no model")), consumeSharedText: ok({ text: null }),
  };
});
const page = await context.newPage(); page.on("dialog", (d) => d.accept());
page.on("pageerror", (e) => console.log("PAGE ERROR", e.message)); page.on("console", (m) => m.type() === "error" && console.log("CONSOLE", m.text().slice(0, 200)));
await page.clock.install({ time: new Date("2026-12-22T08:00:00+01:00") });
await page.goto("http://127.0.0.1:4311/");
const settle = () => page.waitForTimeout(250);
const tab = async (name) => { await page.getByRole("button", { name, exact: true }).first().click(); await settle(); };
const goTo = async (iso) => { await page.clock.setSystemTime(new Date(iso)); await page.clock.runFor(61_000); await settle(); };
const say = async (text) => { await tab("Chat"); const log = page.getByRole("log"); const n = (await log.innerText()).length;
  await page.getByLabel("Message Daybook").fill(text); await page.getByRole("button", { name: "Send" }).click(); await page.clock.runFor(1500); await settle();
  console.log("  >", text, "\n    ", (await log.innerText()).slice(n).replace(text, "").replace(/\n+/g, " / ").slice(0, 330)); };
const today = async (label) => { await tab("Today"); const t = (await page.locator("main").innerText()).replace(/\n+/g, " / ")
  .replace(/ \/ (Why\?|Lock time|Unlock time|Edit|Skip|Delete)(?= \/)/g, ""); console.log(`  [${label}]`, t.replace(/^.*?Today at a glance/, "").replace(/Fixed event.*?Add event/, "| EVENTS").slice(0, 1500));
  if (out) await page.screenshot({ path: `${out}/w-${label.replace(/\W/g, "")}.png`, fullPage: true }); };
const slept = async (bed, wake) => { const b = page.getByLabel("Actual bed time"); if (!(await b.count())) { console.log("  no sleep form"); return; }
  await b.fill(bed); await page.getByLabel("Actual wake time").fill(wake); await page.getByRole("button", { name: "I’m up" }).click(); await settle(); };
const fired = async () => { const c = await page.evaluate(() => { const x = window.__calls.splice(0); localStorage.__calls = "[]"; return x; }); console.log("  ALERTS", c.map((x) => `${x.at.slice(4)} ${x.name}:${x.value}`).join(" | ") || "none"); };
const day = (name) => console.log(`\n=== ${name}`);

day("Tue 22 Dec 08:01"); await goTo("2026-12-22T08:00:00+01:00");
for (const t of ["apply to 5 jobs every day", "remind me tomorrow at 9 to call mum", "dentist on 28 December at 3pm", "gym every Monday, Wednesday and Friday at 18:00", "finish my CV by Friday, 2 hours", "remind me every day at 21:30 to take vitamins", "I applied to Siemens for data engineer", "interview with Bosch on 29 December at 11", "turn off all lights at bedtime", "remind me to buy eggs next time I am at Aldi", "submit thesis form before 2 January", "clean kitchen 45 minutes tonight"]) await say(t);
await today("Tue morning"); await goTo("2026-12-22T21:30:00+01:00"); await fired(); await today("Tue 2131"); await say("what is left today?"); await say("mark clean kitchen as done");
await goTo("2026-12-22T23:00:00+01:00"); await fired(); await say("good night");
day("Wed 23 Dec, late sleep 02:30-10:15"); await goTo("2026-12-23T10:16:00+01:00"); await fired(); await today("Wed before"); await slept("02:30", "10:15"); await today("Wed after");
await say("mark apply to 5 jobs as done"); await say("what do I have today?"); await say("what should I do now?"); await say("move finish my CV to tomorrow"); await say("skip gym today"); await say("snooze call mum for 1 hour"); await say("change dentist to 4pm"); await say("cancel the dentist");
await today("Wed later"); await page.reload(); await page.clock.runFor(1500); await settle(); await today("Wed reload");
day("Thu 24 Dec"); await goTo("2026-12-24T07:30:00+01:00"); await fired(); await today("Thu"); await say("what do I have today?"); await say("what do I have this week?");
await tab("Week"); console.log("  [Week]", (await page.locator("main").innerText()).replace(/\n+/g, " / ").slice(100, 1500));
day("Mon 28 Dec, app not opened for 4 days"); await goTo("2026-12-28T08:00:00+01:00"); await fired(); await today("Mon"); await say("any interviews coming up?"); await say("how many jobs did I apply to this week?");
day("Thu 31 Dec 23:58 to 1 Jan"); await goTo("2026-12-31T23:58:30+01:00"); await fired(); await today("NYE"); await goTo("2027-01-01T09:00:00+01:00"); await fired(); await today("New Year");
console.log("  ALARMS", await page.evaluate(() => (window.__alarms ?? []).slice(0, 8).map((a) => `${new Date(a.triggerAtMs).toString().slice(4, 21)} ${a.kind ?? ""}${a.title}`)));
await browser.close(); server.httpServer.close(); process.exit(0);
