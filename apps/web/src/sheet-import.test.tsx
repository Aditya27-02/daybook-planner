// @vitest-environment jsdom
import "fake-indexeddb/auto";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JobsScreen } from "./jobs.js";
import { SheetImportPanel } from "./sheet-import-panel.js";
import * as storage from "./storage.js";
import type { DaybookNativeBridge } from "./android-bridge.js";

let openDbs: IDBDatabase[] = [];

async function openTestDb() {
  const db = await storage.openDatabase(
    storage.DATABASE_VERSION,
    `daybook-sheet-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  openDbs.push(db);
  return db;
}

function makeFile(name: string, content: string, type = "text/csv") {
  const file = new File([content], name, { type });
  if (!file.text) {
    Object.defineProperty(file, "text", {
      value: () => Promise.resolve(content),
    });
  }
  return file;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  for (const db of openDbs) db.close();
  openDbs = [];
  vi.restoreAllMocks();
});

describe("SheetImportPanel inside JobsScreen", () => {
  it("imports CSV, corrects a status, saves mapping, detects conflict on re-import, and handles broken files", async () => {
    const db = await openTestDb();
    let settings = { ...storage.defaultSettings };
    const onSettings = vi.fn((next: storage.DaybookSettings) => {
      settings = next;
    });

    const { rerender: _unused } = render(
      <JobsScreen
        db={db}
        tasks={[]}
        events={[]}
        settings={settings}
        nowMs={new Date(2026, 11, 22, 10, 0, 0).getTime()}
        onTasks={vi.fn()}
        onEvents={vi.fn()}
        onSettings={onSettings}
      />,
    );

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save job" }),
      ).not.toHaveProperty("disabled", true),
    );

    fireEvent.click(
      screen.getByText("Import tracker (CSV, XLSX, or Google Sheets)"),
    );
    const input = screen.getByLabelText("Import tracker file");

    // 1. Broken file changes nothing.
    fireEvent.change(input, {
      target: { files: [makeFile("broken.csv", 'Company,Role\n"unclosed')] },
    });
    await screen.findByText(/unclosed quote/i);
    expect(await storage.loadJobs(db)).toHaveLength(0);

    // 2. Import valid layout (a) CSV with umlauts and missing-year status.
    const csv1 =
      "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload\n" +
      "1,Müller Tech,Backend Dev,München,2026-12-10,Sent 17 Dec,,Good team,https://example.test/1,CV\n";
    fireEvent.change(input, {
      target: { files: [makeFile("career.csv", csv1)] },
    });
    await screen.findByText(/Detected layout:/);
    expect(screen.getByText(/Career applications \(a\)/)).toBeTruthy();
    expect(screen.getByText(/Year guessed/)).toBeTruthy();

    // Correct guessed stage from applied -> interview.
    fireEvent.change(screen.getByLabelText("Stage for row 2 Müller Tech"), {
      target: { value: "interview" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save imported rows (1)" }));
    await screen.findByText("Backend Dev · Müller Tech");

    const afterFirst = await storage.loadJobs(db);
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].stage).toBe("interview");
    expect(settings.sheetMappings).toHaveLength(1);

    // Edit job locally through the UI to trigger a conflict when the sheet also changes `place`.
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit job Backend Dev at Müller Tech",
      }),
    );
    fireEvent.change(screen.getByLabelText("Location or place"), {
      target: { value: "Stuttgart" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save job changes" }));
    await screen.findByText(/Stuttgart/);

    const csv2 =
      "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload\n" +
      "1,Müller Tech,Backend Dev,Zürich,2026-12-10,Sent 17 Dec,,Good team,https://example.test/1,CV\n" +
      "2,Alpen Labs,Data Analyst,Berlin,2026-12-20,Saved,,,https://example.test/2,CV\n";
    fireEvent.change(screen.getByLabelText("Import tracker file"), {
      target: { files: [makeFile("career.csv", csv2)] },
    });
    await screen.findByText(/Edit conflict detected/);
    expect(screen.getByText(/1 new · 0 updates · 0 unchanged · 1 conflicts/)).toBeTruthy();

    // Keep app edit ("Stuttgart") and add the new row ("Alpen Labs").
    fireEvent.change(screen.getByLabelText("Conflict choice for row 2"), {
      target: { value: "keep-app" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save imported rows (2)" }));
    await screen.findByText("Data Analyst · Alpen Labs");

    const afterSecond = await storage.loadJobs(db);
    expect(afterSecond).toHaveLength(2);
    expect(afterSecond.find((j) => j.company === "Müller Tech")?.place).toBe(
      "Stuttgart",
    );
  });

  it("shows fallback hint when Android Google Sheets permission is refused", async () => {
    const originalUa = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Linux; Android 16; SM-S948B)",
      configurable: true,
    });
    const fakeBridge: DaybookNativeBridge = {
      checkHealthConnectAvailability: vi.fn(),
      getHealthPermissions: vi.fn(),
      requestHealthPermissions: vi.fn(),
      readWatchHealth: vi.fn(),
      checkExactAlarmPermission: vi.fn(),
      openExactAlarmSettings: vi.fn(),
      scheduleNotification: vi.fn(),
      cancelNotification: vi.fn(),
      syncScheduledReminders: vi.fn(),
      getKeystoreStatus: vi.fn(),
      getLlmStatus: vi.fn(),
      parseWithLlm: vi.fn(),
      connectGoogleSheets: vi.fn().mockResolvedValue({
        connected: false,
        errorCode: "permission_denied",
      }),
      readGoogleSheet: vi.fn(),
    };

    try {
      const db = await openTestDb();
      render(
        <JobsScreen
          db={db}
          tasks={[]}
          events={[]}
          settings={{ ...storage.defaultSettings }}
          nowMs={new Date(2026, 11, 22, 10, 0, 0).getTime()}
          bridge={fakeBridge}
          onTasks={vi.fn()}
          onEvents={vi.fn()}
          onSettings={vi.fn()}
        />,
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Save job" }),
        ).not.toHaveProperty("disabled", true),
      );
      fireEvent.click(
        screen.getByText("Import tracker (CSV, XLSX, or Google Sheets)"),
      );
      fireEvent.change(
        screen.getByLabelText("Google Sheets link or ID (read-only)"),
        {
          target: {
            value:
              "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit",
          },
        },
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Import from Google Sheets" }),
      );
      await screen.findByText(/Google Sheets access was refused/i);
      expect(screen.getByText(/Fallback ready:/i)).toBeTruthy();
      expect(fakeBridge.readGoogleSheet).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, "userAgent", {
        value: originalUa,
        configurable: true,
      });
    }
  });

  it("does not clear a newly chosen file preview when an earlier commit finishes", async () => {
    const db = await openTestDb();
    let resolveCommit: ((ok: boolean) => void) | undefined;
    const onCommitImport = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveCommit = resolve;
        }),
    );

    render(
      <SheetImportPanel
        db={db}
        jobsLoaded
        jobs={[]}
        savedMappings={[]}
        nowMs={new Date(2026, 11, 22, 10, 0, 0).getTime()}
        onCommitImport={onCommitImport}
      />,
    );

    fireEvent.click(
      screen.getByText("Import tracker (CSV, XLSX, or Google Sheets)"),
    );
    const input = screen.getByLabelText("Import tracker file");
    const layoutA =
      "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload\n" +
      "1,Nordstern GmbH,Data Analyst,München,2026-12-10,Sent 17 Dec,,Friendly,https://example.test/a1,CV\n";
    const layoutB =
      "#,Professor,Institution,City,Email,Address checked?,Topic 1,Topic 2,Draft status,Sent on,Reply,Next step\n" +
      "1,Dr. Lena Weber,Universität Köln,Köln,weber@example.test,Yes,ML,NLP,Sent; follow-up sent 2026-12-07,2026-12-01,,Wait\n";

    fireEvent.change(input, {
      target: { files: [makeFile("career.csv", layoutA)] },
    });
    await screen.findByText(/Career applications \(a\)/);
    fireEvent.click(screen.getByRole("button", { name: "Save imported rows (1)" }));
    await waitFor(() => expect(onCommitImport).toHaveBeenCalledTimes(1));

    // Simulate a second file selected while the first commit is still awaiting storage.
    fireEvent.change(input, {
      target: { files: [makeFile("phd.csv", layoutB)] },
    });
    await screen.findByText(/PhD outreach \(b\)/);

    // Resolving the earlier commit must NOT clear the PhD preview or leave busy stuck.
    resolveCommit?.(true);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save imported rows (1)" }),
      ).not.toHaveProperty("disabled", true),
    );
    expect(screen.getByText(/PhD outreach \(b\)/)).toBeTruthy();
    expect(screen.queryByText(/Import complete: 1 added\./)).toBeNull();
  });
});
