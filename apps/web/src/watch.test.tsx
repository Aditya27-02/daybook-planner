// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { emptyWatchHealthSnapshot, type WatchHealthSnapshot } from "@daybook/core";
import {
  createAndroidNotificationAdapter,
  createNativeChatModel,
  getDaybookNativeBridge,
  safeReadWatchHealth,
  syncRemindersToAndroid,
  type DaybookNativeBridge,
} from "./android-bridge.js";
import { validateBackup } from "./transfer.js";
import { WatchPanel } from "./watch-panel.js";
import { openDatabase, defaultSettings, type DaybookSettings } from "./storage.js";

const androidUa = "Mozilla/5.0 (Linux; Android 16; SM-S948B)";
const iphoneUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";

function makeFakeBridge(
  snapshot: WatchHealthSnapshot,
  overrides: Partial<DaybookNativeBridge> = {},
): DaybookNativeBridge {
  return {
    checkHealthConnectAvailability: vi.fn(async () => ({
      status: "available" as const,
      backgroundReadAvailable: true,
    })),
    getHealthPermissions: vi.fn(async () => ({
      granted: snapshot.permission === "granted" ? ["steps", "sleep"] : [],
      permission: snapshot.permission,
    })),
    requestHealthPermissions: vi.fn(async () => ({
      granted: snapshot.permission === "granted" ? ["steps", "sleep"] : [],
      permission: snapshot.permission,
    })),
    readWatchHealth: vi.fn(async () => snapshot),
    checkExactAlarmPermission: vi.fn(async () => ({ canScheduleExact: false })),
    openExactAlarmSettings: vi.fn(async () => ({ opened: true })),
    scheduleNotification: vi.fn(async () => ({
      scheduled: true,
      mode: "inexact" as const,
    })),
    cancelNotification: vi.fn(async () => ({ cancelled: true })),
    syncScheduledReminders: vi.fn(async (opts) => ({
      scheduledCount: opts.reminders.length,
      mode: "inexact" as const,
    })),
    getKeystoreStatus: vi.fn(async () => ({
      ready: true,
      backupExcluded: true,
      alias: "daybook_master_aes_key",
    })),
    getLlmStatus: vi.fn(async () => ({
      available: true,
      modelInstalled: false,
      modelName: null,
      modelSizeMb: null,
      backend: "CPU",
    })),
    parseWithLlm: vi.fn(async () => ({
      output: JSON.stringify({ type: "query-open" }),
    })),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { daybookNative?: unknown }).daybookNative;
});

describe("android bridge and watch panel", () => {
  it("exposes native bridge and LLM only on Android and never leaks health or location fields", async () => {
    const snap = emptyWatchHealthSnapshot("granted");
    const bridge = makeFakeBridge(snap);
    (window as unknown as { daybookNative?: unknown }).daybookNative = bridge;

    expect(getDaybookNativeBridge(iphoneUa, window)).toBeUndefined();
    expect(getDaybookNativeBridge(androidUa, window)).toBe(bridge);
    expect(createNativeChatModel(bridge, iphoneUa)).toBeUndefined();

    const model = createNativeChatModel(bridge, androidUa, () => [
      {
        id: "t1",
        kind: "task",
        title: "Submit CV",
        minutes: 30,
        priority: 3,
        dependsOn: [],
        done: false,
        createdAt: "2026-12-22T08:00:00.000Z",
        place: "Secret home address",
      },
    ])!;
    await model.parse("what is left?", []);
    const callArg = vi.mocked(bridge.parseWithLlm).mock.calls[0][0];
    expect(callArg.tasks).toEqual([
      { id: "t1", title: "Submit CV", done: false },
    ]);
    expect(JSON.stringify(callArg)).not.toContain("Secret home address");

    const iphoneAlerts = createAndroidNotificationAdapter(
      iphoneUa,
      window,
      bridge,
    );
    expect(await iphoneAlerts.requestPermission()).toBe("unsupported");
    expect(iphoneAlerts.notify("Test")).toBe(false);
    expect(bridge.scheduleNotification).not.toHaveBeenCalled();

    const syncRes = await syncRemindersToAndroid(
      bridge,
      [
        {
          id: "r1",
          kind: "reminder",
          title: "Call mum",
          createdAt: "2026-12-22T08:00:00.000Z",
          at: "2026-12-22T12:00:00.000Z",
        },
        {
          id: "r2",
          kind: "reminder",
          title: "Past",
          createdAt: "2026-12-22T06:00:00.000Z",
          at: "2026-12-22T07:00:00.000Z",
        },
      ],
      Date.parse("2026-12-22T09:00:00.000Z"),
    );
    expect(syncRes).toEqual({ scheduledCount: 1, mode: "inexact" });
  });

  it("rejects malformed watch snapshots from native plugin and validates backups", async () => {
    const badBridge = makeFakeBridge({
      permission: "granted",
      steps: { value: -5, recordedAt: "2026-12-22T08:00:00.000Z" },
      heartRateBpm: { value: null, recordedAt: null },
      exerciseMinutes: { value: null, recordedAt: null },
      sleep: null,
      lastSyncAt: "2026-12-22T08:00:00.000Z",
    });
    await expect(safeReadWatchHealth(badBridge)).rejects.toThrow(/invalid/i);

    const backup = {
      format: "daybook-backup",
      version: 1,
      exportedAt: "2026-12-22T09:00:00.000Z",
      tasks: [],
      projects: [],
      events: [],
      habits: [],
      reminders: [],
      jobs: [],
      settings: {
        ...defaultSettings,
        checkInSource: "watch",
        watchHealth: {
          ...emptyWatchHealthSnapshot("granted"),
          steps: { value: 2500, recordedAt: "2026-12-22T08:30:00.000Z" },
        },
      },
    };
    expect(() => validateBackup(backup)).not.toThrow();
    expect(() =>
      validateBackup({
        ...backup,
        settings: { ...backup.settings, checkInSource: "invalid" },
      }),
    ).toThrow(/checkInSource/i);
  });

  it("shows rationale before requesting access, handles denial, and displays exact alarm fallback", async () => {
    const originalUa = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value: androidUa,
      configurable: true,
    });
    const db = await openDatabase(undefined, `daybook-watch-ui-${Date.now()}`);
    try {
      const deniedSnap = emptyWatchHealthSnapshot("denied");
      const bridge = makeFakeBridge(deniedSnap);
      (window as unknown as { daybookNative?: unknown }).daybookNative = bridge;
      const onApply = vi.fn(async () => "");
      const settings: DaybookSettings = { ...defaultSettings };

      render(
        <WatchPanel
          steps={{ phoneSteps: null, zone: "UTC" }}
          db={db}
          settings={settings}
          nowMs={Date.parse("2026-12-22T09:00:00.000Z")}
          onApplyWatchHealth={onApply}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText(/inexact fallback active/i)).toBeTruthy();
      });
      fireEvent.click(screen.getByRole("button", { name: "Connect Health Connect" }));
      expect(screen.getByRole("region", { name: "Permission rationale" })).toBeTruthy();
      expect(bridge.requestHealthPermissions).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Allow Health Connect" }));
      await waitFor(() => {
        expect(bridge.requestHealthPermissions).toHaveBeenCalledTimes(1);
        expect(onApply).toHaveBeenCalledTimes(1);
        expect(screen.getByText(/permission was denied/i)).toBeTruthy();
      });
    } finally {
      db.close();
      Object.defineProperty(navigator, "userAgent", {
        value: originalUa,
        configurable: true,
      });
    }
  });
});
