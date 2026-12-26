import { expect, test } from "@playwright/test";
import { changePhone, fakePhone, phoneState } from "./phone-fake.js";

// Everything here is made up.
const now = new Date(2026, 11, 23, 12, 40);
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(now);
  await page.route(/https:\/\/(?!127)/, (route) => route.fulfill({ status: 404, body: "" }));
});

test("Gmail works without a password: a job mail's notification becomes an update to check", async ({ page }) => {
  await fakePhone(page);
  await page.goto("/");
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction("jobs", "readwrite");
    tx.objectStore("jobs").put({ id: "o", kind: "career", company: "Mira GmbH", role: "Analyst", stage: "applied", appliedAt: "2026-12-01T09:00:00.000Z", history: [] });
    await new Promise((resolve) => { tx.oncomplete = resolve; });
    db.close();
  });
  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const way = page.getByRole("group", { name: "Gmail without a password" });
  await way.getByRole("button", { name: "Use my Gmail notifications" }).click();
  await expect(way).toContainText("On. New mails about your applications");
  await expect.poll(async () => (await phoneState(page)).signalApps).toContain("com.google.android.gm");
  const mail = (id: string, title: string, text: string) => ({ id, app: "com.google.android.gm", title, text, at: now.getTime() });
  await changePhone(page, { signals: [mail("a", "Mira Recruiting", "Einladung zum Vorstellungsgespräch\nam 08.01.2027 um 14:00 Uhr"), mail("b", "Private friend", "Secret plans\nSee you at 8")] });
  await page.reload();
  const cards = page.getByRole("region", { name: "From your phone" });
  await expect(cards).toContainText("Mail from Mira Recruiting sounds like an interview");
  await expect(cards).not.toContainText("Private friend");
  // The other mail is not kept anywhere.
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }).replace(/"fakePhone[^]*/, ""))).not.toContain("Secret plans");
  await cards.getByRole("button", { name: "Check it" }).click();
  const preview = page.getByRole("region", { name: "Email preview" });
  await expect(preview).toContainText("Update Mira GmbH — Analyst to “interview”.");
  await preview.getByRole("button", { name: "Confirm job update" }).click();
  await expect(page.getByRole("log")).toContainText("Updated Mira GmbH to interview");
});

test("The watch card says who does not send, and does not pass old steps off as today's", async ({ page }) => {
  await fakePhone(page);
  await page.addInitScript(() => {
    const none = { value: null, recordedAt: null };
    const reads = [
      { permission: "granted", steps: { value: 5178, recordedAt: new Date(2026, 11, 22, 23, 30).toISOString() }, heartRateBpm: none, exerciseMinutes: none, sleep: null, lastSyncAt: new Date().toISOString(), samsungSends: false },
      { permission: "granted", steps: { value: 900, recordedAt: new Date(2026, 11, 23, 12, 39).toISOString() }, heartRateBpm: none, exerciseMinutes: none, sleep: null, lastSyncAt: new Date().toISOString(), samsungSends: true },
    ];
    const host = window as unknown as { daybookNative: Record<string, unknown>; second?: boolean };
    host.daybookNative.checkHealthConnectAvailability = async () => ({ status: "available", backgroundReadAvailable: true });
    host.daybookNative.readWatchHealth = async () => reads[host.second ? 1 : 0];
    host.daybookNative.requestHealthPermissions = async () => ({ granted: [], permission: "granted" });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const watch = page.getByRole("region", { name: "Watch and Android" });
  await watch.getByRole("button", { name: "Refresh watch data" }).click();
  await expect(watch).toContainText("none for today yet");
  await expect(watch).not.toContainText("5178");
  await expect(watch).toContainText("Samsung Health is not sharing yet");
  await expect(watch.getByRole("button", { name: "Open Samsung Health" })).toBeVisible();
  await page.evaluate(() => { (window as unknown as { second: boolean }).second = true; });
  await watch.getByRole("button", { name: "Refresh watch data" }).click();
  await expect(watch).toContainText("900 steps");
  await expect(watch).not.toContainText("Samsung Health is not sharing yet");
});
