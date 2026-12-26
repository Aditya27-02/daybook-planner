import { expect, test } from "@playwright/test";

type FakeState = {
  phase:
    | "not_installed"
    | "downloading"
    | "paused"
    | "verifying"
    | "installed"
    | "error";
  installed?: unknown[];
  modelId: string | null;
  modelName: string | null;
  fileName: string | null;
  licence: string | null;
  source: "download" | "file" | null;
  bytesDownloaded: number;
  totalBytes: number;
  freeBytes: number | null;
  wifiOnly: boolean;
  backend: "GPU" | "CPU" | null;
  verifiedSha256: boolean;
  errorCode?: string;
  errorMessage?: string;
};

test("Android downloads, pauses, resumes, checks hash/space, installs, confirms, learns, and removes the on-device AI", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile",
    });
    const STORAGE_KEY = "f17-ai-state";
    const makeEmpty = (freeBytes: number): FakeState => ({
      phase: "not_installed",
      modelId: null,
      modelName: null,
      fileName: null,
      licence: null,
      source: null,
      bytesDownloaded: 0,
      totalBytes: 0,
      freeBytes,
      wifiOnly: true,
      backend: null,
      verifiedSha256: false,
    });
    const loadState = (): FakeState => {
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (raw) return JSON.parse(raw) as FakeState;
      } catch {
        // Ignore storage read failure.
      }
      return makeEmpty(8 * 1024 * 1024 * 1024);
    };
    const saveState = (next: FakeState): FakeState => {
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage write failure.
      }
      return next;
    };
    let state: FakeState = loadState();
    const controls = {
      setFreeBytes(bytes: number) {
        state = saveState({ ...state, freeBytes: bytes });
      },
      setState(patch: Partial<FakeState>) {
        state = saveState({ ...state, ...patch });
      },
      getCalls(): string[] {
        return JSON.parse(sessionStorage.getItem("f17-llm-calls") ?? "[]");
      },
    };
    Object.defineProperty(window, "__daybookF17", {
      configurable: true,
      value: controls,
    });
    Object.defineProperty(window, "daybookNative", {
      configurable: true,
      value: {
        async checkHealthConnectAvailability() {
          return { status: "available", backgroundReadAvailable: false };
        },
        async getHealthPermissions() {
          return { granted: [], permission: "denied" };
        },
        async requestHealthPermissions() {
          return { granted: [], permission: "denied" };
        },
        async readWatchHealth() {
          return { permission: "denied" };
        },
        async checkExactAlarmPermission() {
          return { canScheduleExact: true };
        },
        async openExactAlarmSettings() {
          return { opened: true };
        },
        async scheduleNotification() {
          return { scheduled: true, mode: "exact" };
        },
        async cancelNotification() {
          return { cancelled: true };
        },
        async syncScheduledReminders() {
          return { scheduledCount: 0, mode: "exact" };
        },
        async getKeystoreStatus() {
          return { ready: true, backupExcluded: true, alias: "daybook" };
        },
        async getLlmStatus() {
          return {
            available: true,
            modelInstalled: state.phase === "installed",
            modelName: state.modelName,
            modelSizeMb: state.totalBytes
              ? Math.round(state.totalBytes / 1048576)
              : null,
            backend: state.backend ?? "GPU",
          };
        },
        async getLocalAiState() {
          return { ...state };
        },
        async startModelDownload(opts: {
          spec: { id: string; name: string; fileName: string; licence: string; sizeBytes: number };
          wifiOnly: boolean;
        }) {
          const { spec } = opts;
          const total = spec.sizeBytes;
          if ((state.freeBytes ?? 0) < total + 256 * 1024 * 1024) {
            state = saveState({
              ...state,
              phase: "error",
              modelId: spec.id,
              modelName: spec.name,
              fileName: spec.fileName,
              licence: spec.licence,
              source: "download",
              bytesDownloaded: 0,
              totalBytes: total,
              wifiOnly: opts.wifiOnly,
              verifiedSha256: false,
              errorCode: "no_space",
              errorMessage: "Not enough free storage on this phone.",
            });
            return { ...state };
          }
          state = saveState({
            ...state,
            phase: "downloading",
            modelId: spec.id,
            modelName: spec.name,
            fileName: spec.fileName,
            licence: spec.licence,
            source: "download",
            bytesDownloaded: Math.round(total * 0.4),
            totalBytes: total,
            wifiOnly: opts.wifiOnly,
            backend: null,
            verifiedSha256: false,
            errorCode: undefined,
            errorMessage: undefined,
          });
          return { ...state };
        },
        async pauseModelDownload() {
          state = saveState({ ...state, phase: "paused" });
          return { ...state };
        },
        async resumeModelDownload(opts?: { wifiOnly?: boolean }) {
          state = saveState({
            ...state,
            phase: "downloading",
            wifiOnly: opts?.wifiOnly ?? state.wifiOnly,
            bytesDownloaded: Math.round(state.totalBytes * 0.75),
          });
          return { ...state };
        },
        async cancelModelDownload() {
          state = saveState(makeEmpty(state.freeBytes ?? 0));
          return { ...state };
        },
        async removeLocalModel() {
          state = saveState(makeEmpty(state.freeBytes ?? 0));
          return { ...state };
        },
        async setChatOpen() {
          return { ok: true };
        },
        async parseWithLlm(opts: { text: string; prompt?: string }) {
          const prev = JSON.parse(
            sessionStorage.getItem("f17-llm-calls") ?? "[]",
          ) as string[];
          prev.push(opts.text);
          sessionStorage.setItem("f17-llm-calls", JSON.stringify(prev));
          if (/balcony greens/i.test(opts.text)) {
            return {
              output: JSON.stringify({
                type: "create-task",
                title: "Water balcony plants",
                minutes: 15,
                scheduledDate: "2099-06-01",
              }),
            };
          }
          return { output: "not valid json at all" };
        },
      },
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: /Settings/i }).click();

  const aiPanel = page.getByRole("region", { name: "Get the on-device AI" });
  await expect(aiPanel).toBeVisible();
  await expect(aiPanel).toContainText("runs on this phone and sends nothing");
  await expect(aiPanel).toContainText("Gemma 4 E4B");
  await expect(aiPanel).toContainText("Gemma 4 E2B");
  await expect(aiPanel).toContainText("Qwen3 0.6B");
  await expect(aiPanel).toContainText("Apache-2.0");
  await expect(aiPanel).toContainText("Free storage:");

  // No-space state
  await page.evaluate(() => {
    (
      window as unknown as {
        __daybookF17: { setFreeBytes: (b: number) => void };
      }
    ).__daybookF17.setFreeBytes(100 * 1024 * 1024);
  });
  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: /Settings/i }).click();
  await expect(
    page.getByRole("region", { name: "Get the on-device AI" }),
  ).toContainText("Not enough free storage");

  // Restore enough space, download, check progress, cancel
  await page.evaluate(() => {
    (
      window as unknown as {
        __daybookF17: { setFreeBytes: (b: number) => void };
      }
    ).__daybookF17.setFreeBytes(8 * 1024 * 1024 * 1024);
  });
  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: /Settings/i }).click();
  await page.getByRole("radio", { name: /Qwen3 0.6B/i }).check();
  await page.getByRole("button", { name: "Download Qwen3 0.6B" }).click();
  await expect(aiPanel).toContainText("Downloading Qwen3 0.6B");
  await expect(aiPanel).toContainText("40%");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByRole("button", { name: "Download Qwen3 0.6B" }),
  ).toBeVisible();

  // Download, pause, resume, wrong hash error
  await page.getByRole("button", { name: "Download Qwen3 0.6B" }).click();
  await expect(aiPanel).toContainText("40%");
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(aiPanel).toContainText("Paused: Qwen3 0.6B");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(aiPanel).toContainText("75%");
  await page.evaluate(() => {
    (
      window as unknown as {
        __daybookF17: { setState: (p: Record<string, unknown>) => void };
      }
    ).__daybookF17.setState({
      phase: "error",
      bytesDownloaded: 0,
      verifiedSha256: false,
      errorCode: "hash_mismatch",
      errorMessage: undefined,
    });
  });
  await expect(aiPanel).toContainText("fingerprint mismatch");

  // Installed state
  await page.evaluate(() => {
    (
      window as unknown as {
        __daybookF17: { setState: (p: Record<string, unknown>) => void };
      }
    ).__daybookF17.setState({
      phase: "installed",
      modelId: "qwen3-0.6b",
      modelName: "Qwen3 0.6B",
      fileName: "Qwen3-0.6B.litertlm",
      licence: "Apache-2.0",
      source: "download",
      bytesDownloaded: 613_722_264,
      totalBytes: 613_722_264,
      backend: "GPU",
      verifiedSha256: true,
      installed: [
        { fileName: "Qwen3-0.6B.litertlm", modelId: "qwen3-0.6b", name: "Qwen3 0.6B", licence: "Apache-2.0", sizeBytes: 613_722_264, verified: true, active: true },
      ],
      errorCode: undefined,
      errorMessage: undefined,
    });
  });
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /On-device AI: Qwen3 0.6B/i }),
  ).toBeVisible();

  // Unknown sentence goes to the model and requires confirmation
  const input = page.getByLabel("Message Daybook");
  await input.fill("balcony greens need tending");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    page.getByRole("region", { name: "Confirm AI suggestion" }),
  ).toBeVisible();
  await expect(page.getByRole("log")).toContainText("Mon 1 Jun");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("log")).toContainText(
    "Added “Water balcony plants”, Mon 1 Jun",
  );
  await expect(page.getByRole("log")).toContainText(
    "Saved under Learned from you.",
  );

  // Bad model output falls back to the buttons
  await input.fill("blargle wizzle");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    page.getByRole("button", { name: "Add as task" }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add as event" }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add as note" }).first(),
  ).toBeVisible();

  // Next identical sentence works from memory WITHOUT calling the model
  await input.fill("balcony greens need tending");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("log")).toContainText(
    "Used what I learned from you (no AI needed).",
  );
  const calls = await page.evaluate(() =>
    (
      window as unknown as { __daybookF17: { getCalls: () => string[] } }
    ).__daybookF17.getCalls(),
  );
  expect(calls).toEqual(["balcony greens need tending", "blargle wizzle"]);

  // Undo by typing, and spending questions, never reach the model.
  await input.fill("undo");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("log")).toContainText("Undone.");
  await input.fill("how much did I spend this month?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("log")).toContainText("I have no spending saved for this month.");
  expect(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem("f17-llm-calls") ?? "[]").length),
  ).toBe(2);

  // Remove model in Settings
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: /Settings/i }).click();
  page.on("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Remove Qwen3 0.6B" }).click();
  await expect(
    page.getByRole("button", { name: "Download Gemma 4 E4B" }),
  ).toBeVisible();
});

test("iPhone never shows on-device AI download controls", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(page.getByText("Get the on-device AI")).toHaveCount(0);

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: /Settings/i }).click();
  await expect(page.getByText("Get the on-device AI")).toHaveCount(0);
});
