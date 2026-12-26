import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLocalSyncServer } from "../apps/worker/dist/local-server.js";

/**
 * Watch and Android features with a pretend Android side. The Kotlin code itself does not run here.
 * Verifies: grant, deny, revoke, late/duplicate sleep, missing sleep fallback,
 * non-medical energy hint changing the plan, exact alarm fallback, and encrypted
 * sync to the second device (iPhone).
 */

type FakeWatchState = {
  permission: "unknown" | "granted" | "partial" | "denied" | "unavailable";
  steps: { value: number | null; recordedAt: string | null };
  heartRateBpm: { value: number | null; recordedAt: string | null };
  exerciseMinutes: { value: number | null; recordedAt: string | null };
  sleep: {
    id: string;
    startTime: string;
    endTime: string;
    recordedAt: string;
  } | null;
  lastSyncAt: string | null;
  canScheduleExact: boolean;
};

async function installFakeAndroidPlugin(
  page: Page,
  initial: FakeWatchState,
) {
  await page.addInitScript((seed: FakeWatchState) => {
    const state: FakeWatchState = JSON.parse(JSON.stringify(seed));
    (window as unknown as { __fakeWatchState: FakeWatchState }).__fakeWatchState =
      state;
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Linux; Android 16; SM-S948B)",
      configurable: true,
    });
    (window as unknown as { daybookNative: unknown }).daybookNative = {
      async checkHealthConnectAvailability() {
        return { status: "available", backgroundReadAvailable: true };
      },
      async getHealthPermissions() {
        return {
          granted:
            state.permission === "granted"
              ? ["steps", "sleep", "heart_rate", "exercise"]
              : [],
          permission: state.permission,
        };
      },
      async requestHealthPermissions() {
        return {
          granted:
            state.permission === "granted"
              ? ["steps", "sleep", "heart_rate", "exercise"]
              : [],
          permission: state.permission,
        };
      },
      async readWatchHealth() {
        return {
          permission: state.permission,
          steps: state.steps,
          heartRateBpm: state.heartRateBpm,
          exerciseMinutes: state.exerciseMinutes,
          sleep: state.sleep,
          lastSyncAt: state.lastSyncAt,
        };
      },
      async checkExactAlarmPermission() {
        return { canScheduleExact: state.canScheduleExact };
      },
      async openExactAlarmSettings() {
        return { opened: true };
      },
      async scheduleNotification() {
        return {
          scheduled: true,
          mode: state.canScheduleExact ? "exact" : "inexact",
        };
      },
      async cancelNotification() {
        return { cancelled: true };
      },
      async syncScheduledReminders(opts: { reminders: unknown[] }) {
        return {
          scheduledCount: opts.reminders.length,
          mode: state.canScheduleExact ? "exact" : "inexact",
        };
      },
      async getKeystoreStatus() {
        return {
          ready: true,
          backupExcluded: true,
          alias: "daybook_master_aes_key",
        };
      },
      async getLlmStatus() {
        return {
          available: true,
          modelInstalled: false,
          modelName: null,
          modelSizeMb: null,
          backend: "CPU",
        };
      },
      async parseWithLlm() {
        return { output: JSON.stringify({ type: "query-open" }) };
      },
    };
  }, initial);
}

test("watch grant, late/missing sleep, deny/revoke, energy hint, and sync to iPhone", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const dir = mkdtempSync(join(tmpdir(), "daybook-f09-"));
  const server = await startLocalSyncServer({
    dbPath: join(dir, "sync.sqlite"),
    port: 0,
  });

  const androidContext = await browser.newContext({
    viewport: { width: 412, height: 915 },
    userAgent: "Mozilla/5.0 (Linux; Android 16; SM-S948B)",
  });
  const iphoneContext = await browser.newContext({
    viewport: { width: 430, height: 932 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
  });

  const android = await androidContext.newPage();
  const iphone = await iphoneContext.newPage();

  const now = new Date();
  const bed = new Date(now);
  bed.setHours(2, 0, 0, 0);
  const wake = new Date(now);
  wake.setHours(6, 30, 0, 0);
  if (wake.getTime() > now.getTime()) {
    wake.setTime(now.getTime() - 10 * 60_000);
    bed.setTime(wake.getTime() - 4.5 * 60 * 60_000);
  }

  try {
    await installFakeAndroidPlugin(android, {
      permission: "granted",
      steps: { value: null, recordedAt: null },
      heartRateBpm: { value: null, recordedAt: null },
      exerciseMinutes: { value: null, recordedAt: null },
      sleep: null,
      lastSyncAt: now.toISOString(),
      canScheduleExact: false,
    });

    await android.goto(baseURL!);
    // Missing sleep falls back to morning check-in.
    await expect(
      android.getByRole("form", { name: "Sleep check-in" }),
    ).toBeVisible();

    // Open Settings -> Watch panel, confirm exact-alarm fallback and unknown metrics.
    await android.getByRole("button", { name: "More", exact: true }).click();
    await android.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(android.getByText(/inexact fallback active/i)).toBeVisible();
    await expect(android.getByText(/Steps: Unknown \(no reading yet\)/)).toBeVisible();

    // Now simulate a 4.5h short sleep record arriving from the watch.
    await android.evaluate(
      (payload) => {
        const s = (
          window as unknown as { __fakeWatchState: FakeWatchState }
        ).__fakeWatchState;
        s.sleep = payload.sleep;
        s.steps = { value: 1850, recordedAt: payload.now };
        s.lastSyncAt = payload.now;
      },
      {
        now: now.toISOString(),
        sleep: {
          id: "sleep-f09-1",
          startTime: bed.toISOString(),
          endTime: wake.toISOString(),
          recordedAt: now.toISOString(),
        },
      },
    );

    await android.getByRole("button", { name: "Connect Health Connect" }).click();
    await expect(
      android.getByRole("region", { name: "Permission rationale" }),
    ).toBeVisible();
    await android.getByRole("button", { name: "Allow Health Connect" }).click();
    await expect(android.getByText(/1850 steps/)).toBeVisible();

    // Late duplicate refresh does not replan twice.
    await android.getByRole("button", { name: "Refresh watch data" }).click();
    await expect(
      android.getByText(/will not replan twice/i),
    ).toBeVisible();

    // Today shows non-medical energy hint, watch sleep replan reason, and hides morning check-in.
    await android.getByRole("button", { name: "Today", exact: true }).click();
    await expect(
      android.getByRole("complementary", { name: "Watch summary" }),
    ).toContainText(/low/i);
    await expect(
      android.getByRole("complementary", { name: "Watch summary" }),
    ).toContainText(/never medical advice/i);
    await expect(android.getByText(/Source: watch sleep/i)).toBeVisible();
    await expect(
      android.getByRole("form", { name: "Sleep check-in" }),
    ).toHaveCount(0);

    // Reload preserves watch state.
    await android.reload();
    await expect(
      android.getByRole("complementary", { name: "Watch summary" }),
    ).toContainText(/1850 steps/);

    // Sync to second device (iPhone) over encrypted sync.
    await android.getByRole("button", { name: "More", exact: true }).click();
    await android.getByRole("button", { name: "Settings", exact: true }).click();
    await android.getByLabel("Sync server URL").fill(server.url);
    const enableSync = android.getByRole("button", {
      name: "Enable sync",
    });
    await expect(enableSync).toBeEnabled();
    await enableSync.click();
    await expect(
      android.getByLabel("Recovery code", { exact: true }),
    ).toBeVisible();
    await android.getByRole("button", { name: "Sync now" }).click();
    await expect(
      android.getByRole("status").filter({ hasText: /^Synced:/ }),
    ).toBeVisible();
    await android.getByRole("button", { name: "Pair another phone" }).click();
    const pairCode = (
      await android.getByTestId("pairing-code").textContent()
    )?.trim();
    expect(pairCode).toBeTruthy();

    await iphone.goto(baseURL!);
    await iphone.getByRole("button", { name: "More", exact: true }).click();
    await iphone.getByRole("button", { name: "Settings", exact: true }).click();
    await iphone.getByLabel("Sync server URL").fill(server.url);
    await iphone.getByLabel("Pairing code or QR text").fill(pairCode!);
    const pairBtn = iphone.getByRole("button", { name: "Pair this device" });
    await expect(pairBtn).toBeEnabled();
    await pairBtn.click();
    await expect(iphone.getByText(/Paired phones/i)).toBeVisible();
    await expect(iphone.getByText(/1850 steps/)).toBeVisible();
    await expect(
      iphone.getByRole("button", { name: "Connect Health Connect" }),
    ).toHaveCount(0);

    // Revoke permission on Android -> readings cleared honestly.
    await android.evaluate(() => {
      const s = (
        window as unknown as { __fakeWatchState: FakeWatchState }
      ).__fakeWatchState;
      s.permission = "denied";
    });
    await android.getByRole("button", { name: "Refresh watch data" }).click();
    await expect(android.getByText(/denied or was revoked/i)).toBeVisible();
    await expect(
      android.getByText(/Steps: Unknown \(no reading yet\)/),
    ).toBeVisible();
  } finally {
    await androidContext.close();
    await iphoneContext.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
