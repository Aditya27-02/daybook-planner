// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  emptyLocalAiModelState,
  type LocalAiModelState,
} from "@daybook/core";
import {
  createNativeChatModel,
  type DaybookNativeBridge,
} from "./android-bridge.js";
import { AiModelPanel } from "./ai-model-panel.js";

function setUserAgent(ua: string) {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: ua,
  });
}

const installedModel = (name: string, fileName: string, active: boolean) => ({
  fileName,
  modelId: name,
  name,
  licence: "Apache-2.0",
  sizeBytes: 613_722_264,
  verified: true,
  active,
});

function makeFakeBridge(initial: LocalAiModelState) {
  let state: LocalAiModelState = { ...initial };
  const bridge: DaybookNativeBridge = {
    checkHealthConnectAvailability: vi.fn(async () => ({
      status: "available" as const,
      backgroundReadAvailable: false,
    })),
    getHealthPermissions: vi.fn(async () => ({
      granted: [],
      permission: "denied" as const,
    })),
    requestHealthPermissions: vi.fn(async () => ({
      granted: [],
      permission: "denied" as const,
    })),
    readWatchHealth: vi.fn(),
    checkExactAlarmPermission: vi.fn(async () => ({
      canScheduleExact: true,
    })),
    openExactAlarmSettings: vi.fn(async () => ({ opened: true })),
    scheduleNotification: vi.fn(async () => ({
      scheduled: true,
      mode: "exact" as const,
    })),
    cancelNotification: vi.fn(async () => ({ cancelled: true })),
    syncScheduledReminders: vi.fn(async () => ({
      scheduledCount: 0,
      mode: "exact" as const,
    })),
    getKeystoreStatus: vi.fn(async () => ({
      ready: true,
      backupExcluded: true,
      alias: "daybook",
    })),
    getLlmStatus: vi.fn(async () => ({
      available: true,
      modelInstalled: state.phase === "installed",
      modelName: state.modelName,
      modelSizeMb: null,
      backend: state.backend ?? "GPU",
    })),
    parseWithLlm: vi.fn(async () => ({
      output: '{"type":"create-task","title":"Water plants","minutes":15}',
    })),
    getLocalAiState: vi.fn(async () => ({ ...state })),
    startModelDownload: vi.fn(async ({ spec, wifiOnly }) => {
      state = {
        ...state,
        phase: "downloading",
        modelId: spec.id,
        modelName: spec.name,
        fileName: spec.fileName,
        licence: spec.licence,
        source: "download",
        bytesDownloaded: 100_000_000,
        totalBytes: spec.sizeBytes,
        wifiOnly,
        errorCode: undefined,
        errorMessage: undefined,
      };
      return { ...state };
    }),
    useLocalModel: vi.fn(async ({ fileName }) => {
      state = { ...state, installed: state.installed?.map((m) => ({ ...m, active: m.fileName === fileName })) };
      return { ...state };
    }),
    pauseModelDownload: vi.fn(async () => {
      state = { ...state, phase: "paused" };
      return { ...state };
    }),
    resumeModelDownload: vi.fn(async ({ wifiOnly } = {}) => {
      state = {
        ...state,
        phase: "downloading",
        wifiOnly: wifiOnly ?? state.wifiOnly,
      };
      return { ...state };
    }),
    cancelModelDownload: vi.fn(async () => {
      state = emptyLocalAiModelState(state.freeBytes);
      return { ...state };
    }),
    removeLocalModel: vi.fn(async ({ fileName } = {}) => {
      const left = (state.installed ?? []).filter((m) => m.fileName !== fileName);
      state = left.length > 0 ? { ...state, installed: left } : emptyLocalAiModelState(state.freeBytes);
      return { ...state };
    }),
    pickLocalModelFile: vi.fn(async () => {
      state = {
        ...state,
        phase: "installed",
        modelId: "qwen3-0.6b",
        modelName: "Qwen3 0.6B",
        fileName: "Qwen3-0.6B.litertlm",
        licence: "Apache-2.0",
        source: "file",
        bytesDownloaded: 613_722_264,
        totalBytes: 613_722_264,
        backend: "GPU",
        verifiedSha256: true,
        installed: [installedModel("Qwen3 0.6B", "Qwen3-0.6B.litertlm", true)],
      };
      return { ...state };
    }),
  };
  return {
    bridge,
    setState: (next: LocalAiModelState) => {
      state = { ...next };
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AiModelPanel", () => {
  it("stays hidden on iPhone", () => {
    setUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile",
    );
    const { bridge } = makeFakeBridge(
      emptyLocalAiModelState(20 * 1024 * 1024 * 1024),
    );
    const { container } = render(<AiModelPanel bridge={bridge} />);
    expect(container.firstChild).toBeNull();
  });

  it("handles download, pause, resume, cancel, file picker, and remove on Android", async () => {
    setUserAgent("Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile");
    const fake = makeFakeBridge(
      emptyLocalAiModelState(10 * 1024 * 1024 * 1024),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<AiModelPanel bridge={fake.bridge} />);
    await waitFor(() => {
      expect(screen.getByText(/Free storage:/i)).toBeTruthy();
    });
    expect(screen.getByText(/runs on this phone and sends nothing/i)).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Gemma 4 E2B/i })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Qwen3 0.6B/i })).toBeTruthy();

    fireEvent.click(screen.getByLabelText(/Qwen3 0.6B/i));
    fireEvent.click(screen.getByRole("button", { name: "Download Qwen3 0.6B" }));
    await waitFor(() => {
      expect(screen.getByText(/Downloading/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await waitFor(() => {
      expect(screen.getByText(/Paused:/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await waitFor(() => {
      expect(screen.getByText(/Downloading/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Download Qwen3 0.6B" }),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Use a file I have" }));
    await waitFor(() => {
      expect(screen.getByText(/is in use/i)).toBeTruthy();
      expect(screen.getByText(/Safety check passed/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove Qwen3 0.6B" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Download Qwen3 0.6B" }),
      ).toBeTruthy();
    });
  });

  it("switches, tests and removes installed models, keeping what was learned", async () => {
    setUserAgent("Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile");
    localStorage.clear();
    localStorage.setItem("daybook.chat-memory.v1", "kept");
    const fake = makeFakeBridge({
      ...emptyLocalAiModelState(10 * 1024 ** 3),
      phase: "installed",
      memoryBytes: 10.8 * 1024 ** 3,
      installed: [installedModel("Old model", "old.litertlm", true), installedModel("New model", "new.litertlm", false)],
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AiModelPanel bridge={fake.bridge} />);
    fireEvent.click(await screen.findByRole("button", { name: "Use New model" }));
    await waitFor(() => expect(fake.bridge.useLocalModel).toHaveBeenCalledWith({ fileName: "new.litertlm" }));
    fireEvent.click(await screen.findByRole("button", { name: "Test this model" }));
    expect(await screen.findByText(/Understood \d of 8 test sentences/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove Old model" }));
    await waitFor(() => expect(screen.queryByText("Old model")).toBeNull());
    expect(screen.getByText("New model")).toBeTruthy();
    expect(localStorage.getItem("daybook.chat-memory.v1")).toBe("kept");
  });

  it("adds a model from a Hugging Face link and warns when it is too big", async () => {
    setUserAgent("Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile");
    const fake = makeFakeBridge({ ...emptyLocalAiModelState(200 * 1024 ** 3), memoryBytes: 10.8 * 1024 ** 3 });
    const fetched = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        sha: "a".repeat(40),
        cardData: { license: "apache-2.0" },
        siblings: [{ rfilename: "huge.litertlm", size: 12_000_000_000, lfs: { sha256: "b".repeat(64) } }],
      }),
    }));
    vi.stubGlobal("fetch", fetched);
    render(<AiModelPanel bridge={fake.bridge} />);
    fireEvent.change(await screen.findByLabelText("Hugging Face link"), { target: { value: "https://example.com/x/y" } });
    fireEvent.click(screen.getByRole("button", { name: "Look up this model" }));
    expect(await screen.findByText(/Paste a link that starts with/)).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Hugging Face link"), { target: { value: "https://huggingface.co/someone/huge" } });
    fireEvent.click(screen.getByRole("button", { name: "Look up this model" }));
    expect(await screen.findByText(/Too big for this phone/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download huge" }));
    await waitFor(() =>
      expect(fake.bridge.startModelDownload).toHaveBeenCalledWith({
        spec: expect.objectContaining({ sha256: "b".repeat(64), url: `https://huggingface.co/someone/huge/resolve/${"a".repeat(40)}/huge.litertlm` }),
        wifiOnly: true,
      }),
    );
    vi.unstubAllGlobals();
  });

  it("shows clear errors for no space and hash mismatch", async () => {
    setUserAgent("Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile");
    const fake = makeFakeBridge({
      ...emptyLocalAiModelState(100 * 1024 * 1024),
      phase: "error",
      errorCode: "hash_mismatch",
    });
    render(<AiModelPanel bridge={fake.bridge} />);
    await waitFor(() => {
      expect(screen.getByText(/Not enough free storage/i)).toBeTruthy();
      expect(screen.getByText(/fingerprint mismatch/i)).toBeTruthy();
    });
  });

  it("builds a bounded prompt stripping sensitive task fields", async () => {
    const fake = makeFakeBridge(emptyLocalAiModelState(10_000_000_000));
    const model = createNativeChatModel(
      fake.bridge,
      "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile",
      () => [
        {
          id: "t1",
          kind: "task",
          title: "Call dentist",
          minutes: 15,
          priority: 2,
          done: false,
          dependsOn: [],
          place: "Secret Clinic",
          createdAt: "2026-12-22T09:00:00Z",
        },
      ],
      () => "Europe/Berlin",
    );
    await model!.parse(
      "balcony greens",
      [{ input: "water", title: "Water plants", minutes: 10 }],
      { todayIso: "2026-12-22", timeZone: "Europe/Berlin" },
    );
    const call = (fake.bridge.parseWithLlm as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(call.prompt).toContain("Today: 2026-12-22");
    expect(call.prompt).toContain("Time zone: Europe/Berlin");
    expect(call.prompt).toContain("Allowed actions schema:");
    expect(call.prompt).not.toContain("Secret Clinic");
    expect(call.tasks).toEqual([
      { id: "t1", title: "Call dentist", done: false },
    ]);
  });
});
