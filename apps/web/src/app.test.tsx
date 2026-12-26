// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { AppBoundary } from "./error-boundary.js";
import * as storage from "./storage.js";

function openSubTab(name: string) {
  fireEvent.click(screen.getByRole("button", { name: /^More$/ }));
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}$`) }));
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    // Do not continue while an older app instance still holds the database.
    // Resolving here lets the next test reuse data from the previous test.
  });
}

beforeEach(async () => {
  localStorage.clear();
  await deleteDatabase(storage.databaseName);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("App flows", () => {
  it("adds, edits with undo, completes, skips, deletes with undo, and shows overdue badge", async () => {
    render(<App />);
    const input = await screen.findByLabelText("Add a task");
    await waitFor(() => expect(input).toBeTruthy());

    fireEvent.change(input, { target: { value: "call bank before friday 20m" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    const titleInput = screen.getByLabelText("Task title");
    expect((titleInput as HTMLInputElement).value).toBe("call bank");
    expect((screen.getByLabelText("Estimate in minutes") as HTMLInputElement).value).toBe("20");

    fireEvent.change(titleInput, { target: { value: "Call the bank" } });
    fireEvent.click(screen.getByRole("button", { name: "More details" }));
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Energy"), { target: { value: "low" } });
    fireEvent.change(screen.getByLabelText("Place"), { target: { value: "  Office  " } });
    fireEvent.change(screen.getByLabelText("Deadline"), {
      target: { value: "2020-01-01T10:00" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));

    await screen.findByText("Call the bank");
    expect(screen.getByText("Overdue")).toBeTruthy();
    expect(screen.getByText(/Overdue · 1/)).toBeTruthy();
    expect(screen.getByText(/Office/)).toBeTruthy();

    // Edit with undo
    fireEvent.click(screen.getByRole("button", { name: "Edit Call the bank" }));
    fireEvent.change(screen.getByLabelText("Task title"), {
      target: { value: "Call bank branch" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Call bank branch");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Call the bank");

    // Complete -> Undo
    fireEvent.click(screen.getByRole("button", { name: "Complete Call the bank" }));
    await screen.findByText("Changed your list");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByRole("button", { name: "Complete Call the bank" });

    // Skip on Today removes it from Today; Inbox labels it Skipped, not Completed.
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip Call the bank" }));
    await waitFor(() =>
      expect(screen.queryByText("Call the bank")).toBeNull(),
    );
    openSubTab("Inbox");
    expect(screen.getByRole("button", { name: "Skipped" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByRole("button", { name: "Skip Call the bank" });

    // Delete -> Undo
    fireEvent.click(screen.getByRole("button", { name: "Delete Call the bank" }));
    await waitFor(() =>
      expect(screen.queryByText("Call the bank")).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Call the bank");
  });

  it("validates empty/invalid preview estimates and project names", async () => {
    render(<App />);
    const input = await screen.findByLabelText("Add a task");

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Enter a task/);

    fireEvent.change(input, { target: { value: "write notes 15m" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.change(screen.getByLabelText("Estimate in minutes"), {
      target: { value: "12.5" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    expect(screen.getByRole("alert").textContent).toMatch(/1 to 1440 minutes/);

    fireEvent.change(screen.getByLabelText("Estimate in minutes"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    expect(screen.getByRole("alert").textContent).toMatch(/1 to 1440 minutes/);

    openSubTab("Settings");
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Enter a project name/);
  });

  it("does not update projects UI when saveProjects fails", async () => {
    render(<App />);
    await screen.findByLabelText("Add a task");
    openSubTab("Settings");

    vi.spyOn(storage, "saveProjects").mockRejectedValueOnce(new Error("disk full"));
    fireEvent.change(screen.getByLabelText("New project"), {
      target: { value: "Errands" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add project" })).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));

    await screen.findByText(/Project could not be saved/);
    expect(screen.queryByText("Errands")).toBeNull();
  });

  it("keeps undo toast alive for the full duration after consecutive actions", async () => {
    render(<App />);
    const input = await screen.findByLabelText("Add a task");
    for (const label of ["First task", "Second task"]) {
      fireEvent.change(input, { target: { value: `${label} 10m` } });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty("disabled", true),
      );
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText(label);
    }

    vi.useFakeTimers({ shouldAdvanceTime: false });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete First task" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(screen.queryByText("Changed your list")).not.toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete Second task" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    // Without clearing the previous timer, the toast would have vanished at t=8s.
    expect(screen.queryByText("Changed your list")).not.toBeNull();
  });

  it("shows legacy import error while keeping app usable", async () => {
    localStorage.setItem(storage.legacyKey, "{broken");
    render(<App />);
    await screen.findByText(/Older task data is invalid/);

    const input = screen.getByLabelText("Add a task");
    fireEvent.change(input, { target: { value: "Fresh task 15m" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await screen.findByText("Fresh task");
  });

  it("shows first-run setup on Today, validates settings, and hides setup after saving", async () => {
    render(<App />);
    await screen.findByLabelText("Add a task");
    expect(screen.getByLabelText("First-run setup")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Set up hours" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save planning settings" }),
      ).not.toHaveProperty("disabled", true),
    );
    fireEvent.change(screen.getByLabelText("Planning starts"), { target: { value: "18" } });
    fireEvent.change(screen.getByLabelText("Planning ends"), { target: { value: "9" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Save planning settings" }),
    );
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(
      /Planning end must be after planning start/,
    ));

    fireEvent.change(screen.getByLabelText("Planning ends"), {
      target: { value: "21" },
    });
    fireEvent.change(screen.getByLabelText("Break buffer minutes"), {
      target: { value: "200" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save planning settings" }),
    );
    expect(screen.getByRole("alert").textContent).toMatch(/0 to 120 minutes/);

    fireEvent.change(screen.getByLabelText("Break buffer minutes"), {
      target: { value: "15" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save planning settings" }),
    );
    await screen.findByText(/Planning settings saved on this device/);

    // Editing a field clears the stale saved notice.
    fireEvent.change(screen.getByLabelText("Break buffer minutes"), {
      target: { value: "10" },
    });
    expect(
      screen.queryByText(/Planning settings saved on this device/),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.queryByLabelText("First-run setup")).toBeNull();
  });

  it("reports loadSettings errors and sleep undo errors instead of swallowing them", async () => {
    vi.spyOn(storage, "loadSettings").mockRejectedValueOnce(
      new Error("Settings store unreadable"),
    );
    render(<App />);
    await screen.findByText("Settings store unreadable");

    // Check in successfully, then fail undo to prove errors surface.
    const bed = screen.getByLabelText("Actual bed time");
    const wake = screen.getByLabelText("Actual wake time");
    fireEvent.change(bed, { target: { value: "03:00" } });
    fireEvent.change(wake, { target: { value: "07:00" } });
    fireEvent.click(screen.getByRole("button", { name: "I’m up" }));
    const undoButton = await screen.findByRole("button", {
      name: "Undo sleep check-in",
    });

    vi.spyOn(storage, "saveSettings").mockRejectedValueOnce(
      new Error("Storage full"),
    );
    fireEvent.click(undoButton);
    await screen.findByText("Storage full");
  });

  it("formats Tomorrow deadlines, restores 100% on direct sleep correction, and keeps Week counts accurate", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 22, 7, 0, 0));
    render(<App />);
    const input = await screen.findByLabelText("Add a task");

    fireEvent.change(input, { target: { value: "Prepare slides 30m" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.click(screen.getByRole("button", { name: "More details" }));
    fireEvent.change(screen.getByLabelText("Deadline"), {
      target: { value: "2026-12-23T10:00" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await screen.findByText(/Tomorrow, 10:00/);

    // 4h sleep -> direct correction to 8h (no undo) yields one banner at 100%.
    fireEvent.change(screen.getByLabelText("Actual bed time"), {
      target: { value: "03:00" },
    });
    fireEvent.change(screen.getByLabelText("Actual wake time"), {
      target: { value: "07:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "I’m up" }));
    await screen.findByText(/50%/);

    fireEvent.click(
      screen.getByRole("button", { name: "Correct sleep times" }),
    );
    fireEvent.change(screen.getByLabelText("Actual bed time"), {
      target: { value: "23:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "I’m up" }));
    await screen.findByText(/100%/);
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0].textContent).toContain("100%");
    expect(statuses[0].textContent).toContain("keeping your planned schedule");

    // Add a far-future event outside the 7-day window and one inside it.
    fireEvent.change(screen.getByLabelText("Event title"), {
      target: { value: "This week call" },
    });
    fireEvent.change(screen.getByLabelText("Event starts"), {
      target: { value: "2026-12-23T11:00" },
    });
    fireEvent.change(screen.getByLabelText("Event ends"), {
      target: { value: "2026-12-23T12:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add event" }));
    await screen.findByText("This week call");

    fireEvent.change(screen.getByLabelText("Event title"), {
      target: { value: "Next month trip" },
    });
    fireEvent.change(screen.getByLabelText("Event starts"), {
      target: { value: "2027-01-20T11:00" },
    });
    fireEvent.change(screen.getByLabelText("Event ends"), {
      target: { value: "2027-01-20T12:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add event" }));
    await screen.findByText("Next month trip");

    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    expect(screen.getByText(/1 fixed event$/)).toBeTruthy();
    expect(screen.getByText("This week call")).toBeTruthy();
    expect(screen.queryByText("Next month trip")).toBeNull();
  });

  it("validates habits and reminders and surfaces save errors", async () => {
    render(<App />);
    await screen.findByLabelText("Add a task");
    openSubTab("Habits");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add habit" })).not.toHaveProperty("disabled", true),
    );

    fireEvent.click(screen.getByRole("button", { name: "Add habit" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Enter a habit name/);

    fireEvent.click(screen.getByRole("button", { name: "Save reminder" }));
    expect(screen.getByRole("alert").textContent).toMatch(/reminder title and a valid date/i);

    vi.spyOn(storage, "saveHabits").mockRejectedValueOnce(new Error("Habit disk full"));
    fireEvent.change(screen.getByLabelText("New habit"), { target: { value: "Read" } });
    fireEvent.click(screen.getByRole("button", { name: "Add habit" }));
    await screen.findByText("Habit disk full");
    expect(screen.queryByText("Read")).toBeNull();

    vi.spyOn(storage, "saveReminders").mockRejectedValueOnce(new Error("Reminder disk full"));
    fireEvent.change(screen.getByLabelText("Reminder title"), { target: { value: "Water" } });
    fireEvent.change(screen.getByLabelText("Reminder time"), { target: { value: "2026-12-22T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder" }));
    await screen.findByText("Reminder disk full");
    expect(screen.queryByText("Water")).toBeNull();
  });

  it("edits and deletes a recurring event series from Today", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 28, 8, 0, 0));
    render(<App />);
    await screen.findByLabelText("Add a task");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add event" })).not.toHaveProperty("disabled", true),
    );

    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Standup" } });
    fireEvent.change(screen.getByLabelText("Event starts"), { target: { value: "2026-12-28T10:00" } });
    fireEvent.change(screen.getByLabelText("Event ends"), { target: { value: "2026-12-28T10:30" } });
    fireEvent.change(screen.getByLabelText("Repeat event"), { target: { value: "FREQ=WEEKLY" } });
    fireEvent.click(screen.getByRole("button", { name: "Add event" }));
    await screen.findByText("Standup");

    fireEvent.click(screen.getByRole("button", { name: "Edit event Standup" }));
    expect((screen.getByLabelText("Repeat event") as HTMLSelectElement).value).toBe("FREQ=WEEKLY");
    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Team standup" } });
    fireEvent.click(screen.getByRole("button", { name: "Save event" }));
    await screen.findByText("Team standup");

    fireEvent.click(screen.getByRole("button", { name: "Delete event Team standup" }));
    await waitFor(() => expect(screen.queryByText("Team standup")).toBeNull());
  });

  it("batches multiple due Android reminders without overwriting notifiedAt", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 22, 9, 0, 0));
    const originalUA = navigator.userAgent;
    const originalNotification = window.Notification;
    const fired: string[] = [];
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile",
    });
    class FakeNotification {
      static permission = "granted";
      constructor(title: string) {
        fired.push(title);
      }
      static async requestPermission() {
        return "granted";
      }
    }
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: FakeNotification,
    });
    try {
      const db = await storage.openDatabase();
      await storage.saveReminders(db, [
        {
          id: "r1",
          kind: "reminder",
          title: "First alert",
          createdAt: "2026-12-22T07:00:00.000Z",
          at: new Date(2026, 11, 22, 8, 0, 0).toISOString(),
        },
        {
          id: "r2",
          kind: "reminder",
          title: "Second alert",
          createdAt: "2026-12-22T07:00:00.000Z",
          at: new Date(2026, 11, 22, 8, 30, 0).toISOString(),
        },
      ]);
      render(<App />);
      await waitFor(() => expect(fired).toEqual(["First alert", "Second alert"]));
      await waitFor(async () => {
        const stored = await storage.loadReminders(db);
        expect(stored.every((item) => Boolean(item.notifiedAt))).toBe(true);
      });
      db.close();
    } finally {
      Object.defineProperty(navigator, "userAgent", {
        configurable: true,
        value: originalUA,
      });
      if (originalNotification === undefined) {
        delete (window as { Notification?: unknown }).Notification;
      } else {
        Object.defineProperty(window, "Notification", {
          configurable: true,
          value: originalNotification,
        });
      }
    }
  });

  it("catches render crashes in AppBoundary and offers raw backup export", async () => {
    const db = await storage.openDatabase();
    await storage.saveTasks(db, [
      {
        id: "t-recover",
        kind: "task",
        title: "Saved task",
        minutes: 15,
        priority: 2,
        dependsOn: [],
        done: false,
        createdAt: "2026-12-22T07:00:00.000Z",
      },
    ]);
    db.close();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    function Boom(): never {
      throw new Error("boom");
    }

    try {
      render(
        <AppBoundary>
          <Boom />
        </AppBoundary>,
      );
      expect(screen.getByRole("alert").textContent).toMatch(
        /Daybook hit a problem/,
      );
      fireEvent.click(screen.getByRole("button", { name: "Export backup" }));
      await screen.findByText(/Backup exported/i);
      expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it("exports raw recovery data from AppBoundary even when settings are corrupted", async () => {
    const db = await storage.openDatabase();
    await storage.saveTasks(db, [
      {
        id: "t-corrupt-recover",
        kind: "task",
        title: "Intact task",
        minutes: 15,
        priority: 2,
        dependsOn: [],
        done: false,
        createdAt: "2026-12-22T07:00:00.000Z",
      },
    ]);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storage.settingsStore, "readwrite");
      tx.objectStore(storage.settingsStore).put({
        id: "main",
        usualBed: "bad",
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    vi.spyOn(console, "error").mockImplementation(() => {});
    let captured: Blob | undefined;
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      captured = blob as Blob;
      return "blob:recovery";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    function Boom(): never {
      throw new Error("boom");
    }

    try {
      render(
        <AppBoundary>
          <Boom />
        </AppBoundary>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Export backup" }));
      await screen.findByText(/Raw recovery export saved/i);
      expect(captured).toBeDefined();
      const parsed = JSON.parse(await captured!.text()) as {
        format: string;
        tasks: { title: string }[];
      };
      expect(parsed.format).toBe("daybook-raw-recovery");
      expect(parsed.tasks[0].title).toBe("Intact task");
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it("keeps existing data when restoring broken JSON backup", async () => {
    render(<App />);
    const input = await screen.findByLabelText("Add a task");
    fireEvent.change(input, { target: { value: "Keep safe 15m" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await screen.findByText("Keep safe");

    openSubTab("Settings");
    const fileInput = screen.getByLabelText("Restore full backup");
    const broken = new File(["{not json"], "bad.json", {
      type: "application/json",
    });
    fireEvent.change(fileInput, { target: { files: [broken] } });
    await screen.findByText(/not valid JSON/i);

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByText("Keep safe")).toBeTruthy();
  });

  it("exports persisted settings instead of unsaved Settings edits", async () => {
    render(<App />);
    await screen.findByLabelText("Add a task");
    openSubTab("Settings");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save planning settings" }),
      ).not.toHaveProperty("disabled", true),
    );
    fireEvent.change(screen.getByLabelText("Planning starts"), {
      target: { value: "19" },
    });
    let captured: Blob | undefined;
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      captured = blob as Blob;
      return "blob:backup";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      fireEvent.click(
        screen.getByRole("button", { name: "Export JSON backup" }),
      );
      await waitFor(() => expect(captured).toBeDefined());
      const parsed = JSON.parse(await captured!.text()) as {
        settings: { planningStart: number };
      };
      expect(parsed.settings.planningStart).toBe(8);
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it("keeps tasks added while calendar import is reading a file", async () => {
    render(<App />);
    const input = await screen.findByLabelText("Add a task");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Preview" })).toBeTruthy(),
    );

    fireEvent.change(input, { target: { value: "Existing task 15m" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await screen.findByText("Existing task");

    openSubTab("Settings");
    let resolveText!: (value: string) => void;
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:imp-1",
      "DTSTART:20261222T090000Z",
      "DURATION:PT20M",
      "SUMMARY:Imported item",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const file = new File([ics], "cal.ics", { type: "text/calendar" });
    vi.spyOn(file, "text").mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveText = resolve;
        }),
    );
    fireEvent.change(screen.getByLabelText("Import calendar file"), {
      target: { files: [file] },
    });

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    fireEvent.change(screen.getByLabelText("Add a task"), {
      target: { value: "Concurrent task 10m" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await screen.findByText("Concurrent task");

    await act(async () => {
      resolveText(ics);
    });
    await screen.findByText(/Imported 1 tasks and 0 events/);
    expect(screen.getByText("Existing task")).toBeTruthy();
    expect(screen.getByText("Concurrent task")).toBeTruthy();
    expect(screen.getByText("Imported item")).toBeTruthy();
  });

  it("avoids double-biasing saved estimates, validates Insights corrections, and handles prompt cancel", async () => {
    const originalPrompt = window.prompt;
    const promptMock = vi.fn<typeof window.prompt>();
    window.prompt = promptMock;
    try {
      render(<App />);
      const input = await screen.findByLabelText("Add a task");
      fireEvent.change(input, { target: { value: "applications practice 30m" } });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty(
          "disabled",
          true,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText("applications practice");

      // Cancelling the duration prompt must NOT complete the task or alter learning.
      promptMock.mockReturnValueOnce(null);
      fireEvent.click(screen.getByRole("button", { name: "Complete applications practice" }));
      expect(screen.getByRole("button", { name: "Complete applications practice" })).toBeTruthy();

      // Completing with 60m teaches +15% bias (30m -> 35m).
      promptMock.mockReturnValueOnce("60");
      fireEvent.click(screen.getByRole("button", { name: "Complete applications practice" }));
      await screen.findByText("Changed your list");

      // Previewing and saving a second 30m task must display 35m (from 30m), NOT 40m!
      // Wait for async persistLearning to commit after the undo banner renders.
      fireEvent.change(screen.getByLabelText("Add a task"), {
        target: { value: "applications second 30m" },
      });
      // Waits between tries: clicking inside waitFor re-runs it without end.
      const estimate = () =>
        (screen.getByLabelText("Estimate in minutes") as HTMLInputElement).value;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        fireEvent.click(screen.getByRole("button", { name: "Preview" }));
        if (estimate() === "35") break;
        await act(() => new Promise((done) => setTimeout(done, 25)));
      }
      expect(estimate()).toBe("35");
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText("applications second");
      expect(screen.getByText(/35 minutes \(from 30m\)/)).toBeTruthy();
      expect(screen.queryByText(/40 minutes/)).toBeNull();

      // Insights empty and out-of-range corrections must show role="alert".
      openSubTab("Insights");
      const biasInput = await screen.findByLabelText(
        "Duration correction for applications",
      );
      fireEvent.change(biasInput, { target: { value: "" } });
      fireEvent.click(
        screen.getByRole("button", { name: "Save correction for applications" }),
      );
      expect(screen.getByRole("alert").textContent).toMatch(/-75% to 300%/);

      fireEvent.change(biasInput, { target: { value: "500" } });
      fireEvent.click(
        screen.getByRole("button", { name: "Save correction for applications" }),
      );
      expect(screen.getByRole("alert").textContent).toMatch(/-75% to 300%/);
      expect(
        screen.getByText(/applications: suggested duration bias 15%/),
      ).toBeTruthy();

      // Surface save errors cleanly during Pause learning instead of unhandled rejection.
      vi.spyOn(storage, "saveSettings").mockRejectedValueOnce(
        new Error("Learning disk full"),
      );
      fireEvent.click(screen.getByRole("button", { name: "Pause learning" }));
      await screen.findByText("Learning disk full");
    } finally {
      window.prompt = originalPrompt;
    }
  });

  it("tracks both snoozed and due-dismissed reminder outcomes without leaking unsaved Settings", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 22, 10, 0, 0));
    render(<App />);
    await screen.findByLabelText("Add a task");

    // Leave an unsaved planning edit on Settings.
    openSubTab("Settings");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save planning settings" }),
      ).not.toHaveProperty("disabled", true),
    );
    fireEvent.change(screen.getByLabelText("Planning starts"), {
      target: { value: "12" },
    });

    // Record one snooze and one due dismiss on Habits.
    openSubTab("Habits");
    fireEvent.change(screen.getByLabelText("Reminder title"), {
      target: { value: "Water" },
    });
    fireEvent.change(screen.getByLabelText("Reminder time"), {
      target: { value: "2026-12-22T09:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder" }));
    await screen.findByText("Water");

    fireEvent.click(screen.getByRole("button", { name: "Snooze 10 minutes" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Water" }));
    await waitFor(() => expect(screen.queryByText("Water")).toBeNull());

    openSubTab("Insights");
    await screen.findByText(/2 reminder outcomes/);
    expect(screen.getByText(/Snooze rate: 49%/)).toBeTruthy();

    // Unsaved Settings draft (12) must NOT have been persisted into IndexedDB.
    const db = await storage.openDatabase();
    const persisted = await storage.loadSettings(db);
    db.close();
    expect(persisted.planningStart).toBe(8);
  });

  it("snoozing penalizes the currently recommended lead choice, not hardcoded 10m", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 22, 10, 0, 0));
    render(<App />);
    await screen.findByLabelText("Add a task");
    openSubTab("Habits");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save reminder" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    fireEvent.change(screen.getByLabelText("Reminder title"), {
      target: { value: "Stretch" },
    });
    fireEvent.change(screen.getByLabelText("Reminder time"), {
      target: { value: "2026-12-22T09:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder" }));
    await screen.findByText("Stretch");
    expect(screen.getByText(/Suggested reminder lead: 10 min/)).toBeTruthy();

    // First snooze penalizes 10m -> recommended moves to 15m.
    fireEvent.click(screen.getByRole("button", { name: "Snooze 10 minutes" }));
    await screen.findByText(/Suggested reminder lead: 15 min/);

    // Second snooze must penalize 15m -> recommended moves to 5m.
    fireEvent.click(screen.getByRole("button", { name: "Snooze 10 minutes" }));
    await screen.findByText(/Suggested reminder lead: 5 min/);
  });

  it("keeps task completion in sync with UI when persistLearning fails", async () => {
    const originalPrompt = window.prompt;
    window.prompt = vi.fn(() => "45");
    try {
      render(<App />);
      const input = await screen.findByLabelText("Add a task");
      fireEvent.change(input, { target: { value: "sync check 30m" } });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty(
          "disabled",
          true,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText("sync check");

      vi.spyOn(storage, "saveSettings").mockRejectedValueOnce(
        new Error("Learning write failed"),
      );
      fireEvent.click(screen.getByRole("button", { name: "Complete sync check" }));
      await screen.findByText("Learning write failed");
      // The saved task must still reflect completion in Today instead of reverting open.
      expect(screen.queryByRole("button", { name: "Complete sync check" })).toBeNull();
    } finally {
      window.prompt = originalPrompt;
    }
  });

  it("warns in preview when manual estimate edit will be adjusted by learning and tracks recurring start hours", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 28, 9, 0, 0));
    const originalPrompt = window.prompt;
    window.prompt = vi.fn(() => "60");
    try {
      render(<App />);
      const input = await screen.findByLabelText("Add a task");
      fireEvent.change(input, { target: { value: "applications drill 30m" } });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty(
          "disabled",
          true,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText("applications drill");
      fireEvent.click(screen.getByRole("button", { name: "Complete applications drill" }));
      await screen.findByText("Changed your list");

      // Manual edit in preview shows planner adjustment honestly.
      fireEvent.change(screen.getByLabelText("Add a task"), {
        target: { value: "applications manual 30m" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      fireEvent.change(screen.getByLabelText("Estimate in minutes"), {
        target: { value: "40" },
      });
      expect(await screen.findByText(/planner uses 46m from 40m/i)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

      // Completing a recurring task occurrence records start-hour evidence.
      fireEvent.change(screen.getByLabelText("Add a task"), {
        target: { value: "Weekly review 20m" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      fireEvent.click(screen.getByRole("button", { name: "More details" }));
      fireEvent.change(screen.getByLabelText("Repeat task"), {
        target: { value: "FREQ=WEEKLY" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText("Weekly review");
      fireEvent.click(screen.getByRole("button", { name: "Week" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Complete this occurrence" }),
      );
      await waitFor(() =>
        expect(screen.queryByText("Weekly review")).toBeNull(),
      );
      openSubTab("Insights");
      await screen.findByText(/task: strongest start hour .*2 observations/);
    } finally {
      window.prompt = originalPrompt;
    }
  });

  it("recomputes preview estimate on title change, uses current estimate in prompt, and learns recurring start hours on Today", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 28, 9, 0, 0));
    const originalPrompt = window.prompt;
    const promptMock = vi.fn<typeof window.prompt>();
    window.prompt = promptMock;
    try {
      render(<App />);
      const input = await screen.findByLabelText("Add a task");
      fireEvent.change(input, { target: { value: "applications prep 30m" } });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Save task" })).not.toHaveProperty(
          "disabled",
          true,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText("applications prep");

      promptMock.mockReturnValueOnce("60");
      fireEvent.click(screen.getByRole("button", { name: "Complete applications prep" }));
      await screen.findByText("Changed your list");
      openSubTab("Insights");
      await screen.findByText(/applications: suggested duration bias 15%/);
      fireEvent.click(screen.getByRole("button", { name: "Today" }));

      // Changing preview title from biased category to unbiased recomputes estimate (35 -> 30).
      fireEvent.change(screen.getByLabelText("Add a task"), {
        target: { value: "applications task 30m" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      expect(
        (screen.getByLabelText("Estimate in minutes") as HTMLInputElement).value,
      ).toBe("35");
      fireEvent.change(screen.getByLabelText("Task title"), {
        target: { value: "groceries run" },
      });
      expect(
        (screen.getByLabelText("Estimate in minutes") as HTMLInputElement).value,
      ).toBe("30");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

      // Save an applications task (35m from 30m), correct bias to 50% (45m), then check prompt default.
      fireEvent.change(screen.getByLabelText("Add a task"), {
        target: { value: "applications followup 30m" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText("applications followup");

      openSubTab("Insights");
      const biasInput = await screen.findByLabelText(
        "Duration correction for applications",
      );
      fireEvent.change(biasInput, { target: { value: "50" } });
      fireEvent.click(
        screen.getByRole("button", { name: "Save correction for applications" }),
      );
      await screen.findByText(/applications: suggested duration bias 50%/);

      fireEvent.click(screen.getByRole("button", { name: "Today" }));
      promptMock.mockReturnValueOnce(null);
      fireEvent.click(
        screen.getByRole("button", { name: "Complete applications followup" }),
      );
      expect(promptMock).toHaveBeenLastCalledWith(
        expect.stringContaining("applications followup"),
        "45",
      );

      // Completing a recurring task series from Today records its scheduled start hour.
      fireEvent.change(screen.getByLabelText("Add a task"), {
        target: { value: "Weekly standup 15m" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      fireEvent.click(screen.getByRole("button", { name: "More details" }));
      fireEvent.change(screen.getByLabelText("Repeat task"), {
        target: { value: "FREQ=WEEKLY" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save task" }));
      await screen.findByText("Weekly standup");
      promptMock.mockReturnValueOnce("15");
      fireEvent.click(
        screen.getByRole("button", { name: "Complete Weekly standup" }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Complete Weekly standup" }),
        ).toBeNull(),
      );
      openSubTab("Insights");
      await screen.findByText(/task: strongest start hour .*2 observations/);
    } finally {
      window.prompt = originalPrompt;
    }
  });

  it("renders 5,000 tasks with pagination while keeping exact counts", async () => {
    const db = await storage.openDatabase();
    const bulk = Array.from({ length: 5000 }, (_, i) => ({
      id: `bulk-${i}`,
      kind: "task" as const,
      title: `Bulk task ${i}`,
      minutes: 30,
      priority: (i % 4) + 1,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-22T07:00:00.000Z",
    }));
    await storage.saveTasks(db, bulk);
    db.close();

    render(<App />);
    await screen.findByText(/Showing 100 of 5000/);
    expect(screen.getByText(/5000 open tasks/)).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /Show 100 more \(4900 remaining\)/ }),
    );
    await screen.findByText(/Showing 200 of 5000/);
  });

  it("groups future tasks under Upcoming even when locale date format is DD.MM.YYYY", async () => {
    vi.spyOn(Date.prototype, "toLocaleDateString").mockReturnValue("22.12.2026");
    vi.setSystemTime(new Date("2026-12-22T10:55:00.000Z"));
    const db = await storage.openDatabase();
    await storage.saveTasks(db, [
      {
        id: "t-today",
        kind: "task",
        title: "buy milk",
        minutes: 15,
        priority: 2,
        dependsOn: [],
        done: false,
        createdAt: "2026-12-22T10:00:00.000Z",
      },
      {
        id: "t-tomorrow-fixed",
        kind: "task",
        title: "call mum",
        minutes: 30,
        priority: 2,
        dependsOn: [],
        done: false,
        fixedStart: "2026-12-23T08:00:00.000Z",
        fixedEnd: "2026-12-23T08:30:00.000Z",
        locked: true,
        createdAt: "2026-12-22T10:00:00.000Z",
      },
      {
        id: "t-tomorrow-day",
        kind: "task",
        title: "apply to 3 jobs",
        minutes: 30,
        priority: 2,
        dependsOn: [],
        done: false,
        scheduledDate: "2026-12-23",
        createdAt: "2026-12-22T10:00:00.000Z",
      },
      {
        id: "t-future-deadline-today-slot",
        kind: "task",
        title: "call bank",
        minutes: 20,
        priority: 2,
        dependsOn: [],
        done: false,
        deadline: "2026-12-25T16:00:00.000Z",
        createdAt: "2026-12-22T10:00:00.000Z",
      },
    ]);
    db.close();

    render(<App />);
    const upcoming = await screen.findByRole("region", { name: "Upcoming" });
    expect(upcoming.textContent).toContain("call mum");
    expect(upcoming.textContent).toContain("apply to 3 jobs");
    expect(upcoming.textContent).not.toContain("buy milk");
    expect(upcoming.textContent).not.toContain("call bank");
  });
});
