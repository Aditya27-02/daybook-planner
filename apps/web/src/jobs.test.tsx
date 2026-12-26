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
import { App } from "./app.js";
import { JobsScreen } from "./jobs.js";
import * as storage from "./storage.js";

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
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

describe("JobsScreen review regressions", () => {
  it("extracts explicit fields without overwriting manual edits, rejects duplicate cancel, and persists goal", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-22T07:00:00"));
    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save job" }),
      ).not.toHaveProperty("disabled", true),
    );

    // Manually set company first; pasting text must not overwrite it.
    fireEvent.change(screen.getByLabelText("Company or institution"), {
      target: { value: "My Custom Lab" },
    });
    fireEvent.change(screen.getByLabelText("Paste job text or a link"), {
      target: {
        value:
          "Company: Old Lab\nRole: Data Analyst\nLocation: Munich\n" +
          "Deadline: 2027-01-15\nSource: Uni board\n€52,000 per year\n" +
          "https://example.test/role.",
      },
    });
    expect(
      (screen.getByLabelText("Company or institution") as HTMLInputElement)
        .value,
    ).toBe("My Custom Lab");
    expect(
      (screen.getByLabelText("Role or outreach title") as HTMLInputElement)
        .value,
    ).toBe("Data Analyst");
    expect(
      (screen.getByLabelText("Location or place") as HTMLInputElement).value,
    ).toBe("Munich");
    expect(
      (screen.getByLabelText("Application deadline") as HTMLInputElement).value,
    ).toBe("2027-01-15");
    expect(
      (screen.getByLabelText("Source") as HTMLInputElement).value,
    ).toBe("Uni board");
    expect(
      (screen.getByLabelText("Salary as stated") as HTMLInputElement).value,
    ).toBe("€52,000 per year");

    // Persist weekly goal and verify invalid best hours are not persisted.
    fireEvent.change(screen.getByLabelText("Weekly application goal"), {
      target: { value: "4" },
    });
    fireEvent.change(screen.getByLabelText("Best hours start"), {
      target: { value: "15" },
    });
    fireEvent.change(screen.getByLabelText("Best hours end"), {
      target: { value: "13" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Add remaining goal blocks to planner" }),
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Best hours must end after they start",
    );
    fireEvent.change(screen.getByLabelText("Best hours start"), {
      target: { value: "9" },
    });
    fireEvent.change(screen.getByLabelText("Best hours end"), {
      target: { value: "12" },
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Save job" }));
    await screen.findByText("Data Analyst · My Custom Lab");

    // Remount to confirm goal and valid best hours persisted, not invalid ones.
    cleanup();
    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await screen.findByText("Data Analyst · My Custom Lab");
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Weekly application goal") as HTMLInputElement)
          .value,
      ).toBe("4"),
    );
    expect(
      (screen.getByLabelText("Best hours start") as HTMLInputElement).value,
    ).toBe("9");
    expect(
      (screen.getByLabelText("Best hours end") as HTMLInputElement).value,
    ).toBe("12");

    // Cancel duplicate confirm keeps count at 1.
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    fireEvent.change(screen.getByLabelText("Company or institution"), {
      target: { value: "my custom lab" },
    });
    fireEvent.change(screen.getByLabelText("Role or outreach title"), {
      target: { value: "data analyst" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save job" }));
    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(screen.getAllByText("Data Analyst · My Custom Lab")).toHaveLength(1);
  });

  it("handles PhD one-follow-up, edits replies, blocks unsafe links, and sorts ready first", async () => {
    const db = await storage.openDatabase();
    await storage.saveJobs(db, [
      {
        id: "j-unsafe",
        kind: "phd",
        company: "Uni One",
        role: "Dr. Alpha",
        stage: "saved",
        link: "javascript:alert(1)",
        history: [{ stage: "saved", at: "2026-12-20T10:00:00.000Z" }],
      },
      {
        id: "j-ready",
        kind: "phd",
        company: "Uni Two",
        role: "Dr. Beta",
        stage: "ready",
        history: [{ stage: "ready", at: "2026-12-21T10:00:00.000Z" }],
      },
    ]);
    db.close();

    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    fireEvent.change(screen.getByLabelText("Kind"), {
      target: { value: "phd" },
    });
    await screen.findByText("Dr. Beta · Uni Two");

    // Ready job appears before saved job.
    const headings = screen.getAllByRole("heading", { level: 3 });
    expect(headings.map((h) => h.textContent)).toEqual([
      "Ready to submit first",
      "Dr. Beta · Uni Two",
      "Dr. Alpha · Uni One",
    ]);

    // Unsafe javascript: link is never rendered as an anchor.
    expect(screen.queryByRole("link", { name: "Open provided link" })).toBeNull();

    // Mark PhD outreach applied -> creates 1 follow-up; move away and back -> still 1.
    fireEvent.change(screen.getByLabelText("Stage for Dr. Beta at Uni Two"), {
      target: { value: "applied" },
    });
    await screen.findByText(/This week: 1 of 3/);
    fireEvent.change(screen.getByLabelText("Stage for Dr. Beta at Uni Two"), {
      target: { value: "saved" },
    });
    await screen.findByText("Moved to saved.");
    fireEvent.change(screen.getByLabelText("Stage for Dr. Beta at Uni Two"), {
      target: { value: "applied" },
    });
    await screen.findByText("Moved to applied.");
    const dbCheck = await storage.openDatabase();
    const tasks = await storage.loadTasks(dbCheck);
    dbCheck.close();
    expect(
      tasks.filter((t) => t.title === "Follow up: Dr. Beta at Uni Two"),
    ).toHaveLength(1);

    // Edit saved PhD job to add reply -> counted honestly in replies.
    const betaCard = screen.getByText("Dr. Beta · Uni Two").closest("article")!;
    fireEvent.click(betaCard.querySelector("button")!); // Edit job
    fireEvent.change(screen.getByLabelText("Reply received"), {
      target: { value: "Let us meet next week" },
    });
    fireEvent.change(screen.getByLabelText("Result"), {
      target: { value: "Positive reply" },
    });
    fireEvent.change(screen.getByLabelText("Result date"), {
      target: { value: "2026-12-22" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save job changes" }));
    await screen.findByText(/Let us meet next week/);
    expect(screen.getByText(/This week:/)?.textContent).toContain("1 replies");
  });

  it("keeps locked interview on Today and lowers morning application blocks after 4h sleep", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 22, 7, 0, 0));
    const db = await storage.openDatabase();
    await storage.saveJobs(db, [
      {
        id: "j1",
        kind: "career",
        company: "Northstar",
        role: "Researcher",
        stage: "applied",
        history: [{ stage: "applied", at: new Date(2026, 11, 21, 9, 0, 0).toISOString() }],
      },
    ]);
    db.close();

    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await screen.findByText("Researcher · Northstar");

    // Add 4 remaining blocks (goal 5 - 1 applied) in default 09:00-12:00 window.
    fireEvent.click(
      screen.getByRole("button", { name: "Add remaining goal blocks to planner" }),
    );
    await screen.findByText(/4 focused blocks added/);

    // Schedule interview at 14:00 today.
    vi.spyOn(window, "prompt").mockReturnValueOnce("2026-12-22T14:00");
    fireEvent.change(
      screen.getByLabelText("Stage for Researcher at Northstar"),
      { target: { value: "interview" } },
    );
    await screen.findByText("Moved to interview.");

    // Verify locked interview event is saved in IndexedDB.
    const dbCheck = await storage.openDatabase();
    const events = await storage.loadEvents(dbCheck);
    dbCheck.close();
    expect(events[0]?.locked).toBe(true);
    expect(events[0]?.title).toBe("Researcher interview · Northstar");

    // Go to Today and count blocks scheduled on Today before short sleep.
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await screen.findByText("Researcher interview · Northstar");
    const countTodayBlocks = () =>
      screen
        .getAllByText(/Job application block/)
        .map((node) => node.closest("article")?.textContent ?? "")
        .filter((text) => text.includes("Today,")).length;
    expect(countTodayBlocks()).toBe(4);

    // 4h sleep check-in cuts morning preferred-hour blocks today, keeping interview.
    fireEvent.change(screen.getByLabelText("Actual bed time"), {
      target: { value: "03:00" },
    });
    fireEvent.change(screen.getByLabelText("Actual wake time"), {
      target: { value: "07:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "I’m up" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("50%"),
    );
    expect(countTodayBlocks()).toBeLessThan(4);
    expect(screen.getByText("Researcher interview · Northstar")).toBeTruthy();
  });

  it("rolls back job stage and creates no side effects when atomic save fails", async () => {
    const db = await storage.openDatabase();
    await storage.saveJobs(db, [
      {
        id: "j-fail",
        kind: "career",
        company: "Acme",
        role: "Analyst",
        stage: "saved",
        history: [{ stage: "saved", at: "2026-12-21T10:00:00.000Z" }],
      },
    ]);
    db.close();

    vi.spyOn(storage, "saveJobWithSideEffects").mockRejectedValueOnce(
      new Error("quota exceeded"),
    );
    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await screen.findByText("Analyst · Acme");
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Acme"), {
      target: { value: "applied" },
    });
    await screen.findByText(/Nothing was changed/);
    expect(
      (screen.getByLabelText("Stage for Analyst at Acme") as HTMLSelectElement)
        .value,
    ).toBe("saved");

    const dbCheck = await storage.openDatabase();
    const tasks = await storage.loadTasks(dbCheck);
    dbCheck.close();
    expect(tasks).toEqual([]);
  });

  it("saves applied date, cancels interview prompt cleanly, and clears stale undo rejection", async () => {
    const db = await storage.openDatabase();
    await storage.saveJobs(db, [
      {
        id: "j-edit",
        kind: "career",
        company: "Helios",
        role: "Analyst",
        stage: "saved",
        history: [{ stage: "saved", at: "2026-12-20T09:00:00.000Z" }],
      },
    ]);
    db.close();

    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await screen.findByText("Analyst · Helios");

    // Edit job to set an explicit applied date.
    const card = screen.getByText("Analyst · Helios").closest("article")!;
    fireEvent.click(card.querySelector("button")!);
    fireEvent.change(screen.getByLabelText("Applied date"), {
      target: { value: "2026-12-19" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save job changes" }));
    await screen.findByText(/Applied:/);

    // Reject job -> Undo rejection appears.
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Helios"), {
      target: { value: "rejected" },
    });
    await screen.findByRole("button", { name: "Undo rejection" });

    // Editing the rejected job clears the stale undo snapshot.
    const updatedCard = screen
      .getByText("Analyst · Helios")
      .closest("article")!;
    fireEvent.click(updatedCard.querySelector("button")!);
    fireEvent.change(screen.getByLabelText("Next step"), {
      target: { value: "Follow up next quarter" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save job changes" }));
    await screen.findByText(/Follow up next quarter/);
    expect(
      screen.queryByRole("button", { name: "Undo rejection" }),
    ).toBeNull();

    // Reject again, then cancel the interview prompt quietly (no error).
    vi.spyOn(window, "prompt").mockReturnValueOnce(null);
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Helios"), {
      target: { value: "interview" },
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Stage for Analyst at Helios") as HTMLSelectElement)
          .value,
      ).toBe("rejected"),
    );
    expect(screen.queryByRole("alert")).toBeNull();

    // Moving rejected job directly to interview also clears Undo rejection.
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Helios"), {
      target: { value: "rejected" },
    });
    await screen.findByRole("button", { name: "Undo rejection" });
    vi.spyOn(window, "prompt").mockReturnValueOnce("2027-01-10T10:00");
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Helios"), {
      target: { value: "interview" },
    });
    await screen.findByText("Moved to interview.");
    expect(
      screen.queryByRole("button", { name: "Undo rejection" }),
    ).toBeNull();
  });

  it("reverts queued settings state when a settings write fails", async () => {
    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save job" }),
      ).not.toHaveProperty("disabled", true),
    );

    const saveSpy = vi.spyOn(storage, "saveSettings");
    saveSpy.mockRejectedValueOnce(new Error("disk full"));
    fireEvent.change(screen.getByLabelText("Weekly application goal"), {
      target: { value: "9" },
    });
    await screen.findByText(/Could not save job search settings/);

    // Next unrelated settings update must not carry forward the failed goal 9,
    // and the visible goal input must revert to the last saved value (5).
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Weekly application goal") as HTMLInputElement)
          .value,
      ).toBe("5"),
    );
    fireEvent.change(screen.getByLabelText("Best hours start"), {
      target: { value: "10" },
    });
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(2));
    const lastSaved = saveSpy.mock.calls[1]?.[1];
    expect(lastSaved?.applicationGoals).toBeUndefined();
    expect(lastSaved?.bestApplicationHours?.career).toEqual({
      start: 10,
      end: 12,
    });

    // Failed best-hours save also reverts visible input back to last saved (10).
    saveSpy.mockRejectedValueOnce(new Error("disk full"));
    fireEvent.change(screen.getByLabelText("Best hours start"), {
      target: { value: "11" },
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Best hours start") as HTMLInputElement).value,
      ).toBe("10"),
    );
  });

  it("disables job writes until initial load completes and keeps existing jobs intact", async () => {
    const existing = {
      id: "j-keep",
      kind: "career" as const,
      company: "KeepCo",
      role: "Engineer",
      stage: "saved" as const,
      history: [{ stage: "saved" as const, at: "2026-12-20T09:00:00.000Z" }],
    };
    const db = await storage.openDatabase();
    await storage.saveJobs(db, [existing]);
    db.close();

    let resolveLoad!: (jobs: typeof existing[]) => void;
    const loadSpy = vi.spyOn(storage, "loadJobs").mockImplementationOnce(
      () => new Promise((resolve) => (resolveLoad = resolve)),
    );

    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(1));
    const saveButton = screen.getByRole("button", {
      name: "Save job",
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Add remaining goal blocks to planner",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    resolveLoad([existing]);
    await screen.findByText("Engineer · KeepCo");
    expect(saveButton.disabled).toBe(false);
  });

  it("does not leak a failed queued settings update or invalid cross-kind best hours", async () => {
    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save job" }),
      ).not.toHaveProperty("disabled", true),
    );

    const saveSpy = vi.spyOn(storage, "saveSettings");
    saveSpy.mockRejectedValueOnce(new Error("transient failure"));

    // Fire two updates back-to-back without awaiting the first.
    fireEvent.change(screen.getByLabelText("Weekly application goal"), {
      target: { value: "9" },
    });
    fireEvent.change(screen.getByLabelText("Best hours start"), {
      target: { value: "10" },
    });
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(2));
    expect(saveSpy.mock.calls[1]?.[1]?.applicationGoals).toBeUndefined();
    expect(saveSpy.mock.calls[1]?.[1]?.bestApplicationHours?.career).toEqual({
      start: 10,
      end: 12,
    });

    // Enter invalid career hours, trigger validation error, switch to PhD
    // (error clears), save valid PhD hours, and switch back: career's draft
    // must remain untouched instead of snapping back to 10.
    fireEvent.change(screen.getByLabelText("Best hours start"), {
      target: { value: "15" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Add remaining goal blocks to planner" }),
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Best hours must end after they start",
    );
    fireEvent.change(screen.getByLabelText("Kind"), {
      target: { value: "phd" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByLabelText("Best hours start"), {
      target: { value: "11" },
    });
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(3));
    expect(saveSpy.mock.calls[2]?.[1]?.bestApplicationHours).toEqual({
      career: { start: 10, end: 12 },
      phd: { start: 11, end: 12 },
    });
    fireEvent.change(screen.getByLabelText("Kind"), {
      target: { value: "career" },
    });
    expect(
      (screen.getByLabelText("Best hours start") as HTMLInputElement).value,
    ).toBe("15");
  });

  it("preserves manually entered PhD sent date when moving stage to applied", async () => {
    const db = await storage.openDatabase();
    await storage.saveJobs(db, [
      {
        id: "j-phd",
        kind: "phd",
        company: "Uni Test",
        role: "Prof Test",
        stage: "saved",
        phdSentAt: "2026-12-10",
        history: [{ stage: "saved", at: "2026-12-10T09:00:00.000Z" }],
      },
    ]);
    db.close();

    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    fireEvent.change(screen.getByLabelText("Kind"), {
      target: { value: "phd" },
    });
    await screen.findByText("Prof Test · Uni Test");
    fireEvent.change(screen.getByLabelText("Stage for Prof Test at Uni Test"), {
      target: { value: "applied" },
    });
    await screen.findByText("Moved to applied.");
    const dbCheck = await storage.openDatabase();
    const [saved] = await storage.loadJobs(dbCheck);
    dbCheck.close();
    expect(saved?.phdSentAt).toBe("2026-12-10");
  });

  it("keeps saved fields intact when pasting notes while editing and rejects bad interview dates", async () => {
    const db = await storage.openDatabase();
    await storage.saveJobs(db, [
      {
        id: "j-guard",
        kind: "career",
        company: "Northstar",
        role: "Data Engineer",
        place: "Hamburg",
        salary: "€60,000",
        deadline: "2027-01-20",
        source: "Board",
        stage: "saved",
        history: [{ stage: "saved", at: "2026-12-20T09:00:00.000Z" }],
      },
    ]);
    db.close();

    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await screen.findByText("Data Engineer · Northstar");

    // Clearing the numeric goal input must not persist 0.
    fireEvent.change(screen.getByLabelText("Weekly application goal"), {
      target: { value: "" },
    });
    expect(
      (screen.getByLabelText("Weekly application goal") as HTMLInputElement)
        .value,
    ).toBe("5");

    // Editing and pasting plain notes must not wipe existing saved fields.
    fireEvent.click(
      screen.getByRole("button", { name: "Edit job Data Engineer at Northstar" }),
    );
    fireEvent.change(screen.getByLabelText("Paste job text or a link"), {
      target: { value: "Extra interview hint: ask about team size" },
    });
    expect(
      (screen.getByLabelText("Company or institution") as HTMLInputElement)
        .value,
    ).toBe("Northstar");
    expect(
      (screen.getByLabelText("Role or outreach title") as HTMLInputElement)
        .value,
    ).toBe("Data Engineer");
    expect(
      (screen.getByLabelText("Location or place") as HTMLInputElement).value,
    ).toBe("Hamburg");
    expect(
      (screen.getByLabelText("Salary as stated") as HTMLInputElement).value,
    ).toBe("€60,000");
    expect(
      (screen.getByLabelText("Application deadline") as HTMLInputElement).value,
    ).toBe("2027-01-20");
    expect(
      (screen.getByLabelText("Source") as HTMLInputElement).value,
    ).toBe("Board");
    fireEvent.click(screen.getByRole("button", { name: "Cancel edit" }));

    // Calendar-invalid interview date must fail validation without creating an event.
    vi.spyOn(window, "prompt").mockReturnValueOnce("2027-02-31T14:00");
    fireEvent.change(
      screen.getByLabelText("Stage for Data Engineer at Northstar"),
      { target: { value: "interview" } },
    );
    await screen.findByText(/Enter a valid interview date and time/);
    const dbCheck = await storage.openDatabase();
    const events = await storage.loadEvents(dbCheck);
    dbCheck.close();
    expect(events).toEqual([]);
  });

  it("does not restore cleared parsed fields on submit", async () => {
    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save job" }),
      ).not.toHaveProperty("disabled", true),
    );

    fireEvent.change(screen.getByLabelText("Paste job text or a link"), {
      target: {
        value:
          "Company: ClearCo\nRole: Analyst\nLocation: Wrong City\n" +
          "Deadline: 2027-01-15\nSource: Bad Board\n€40,000 per year",
      },
    });
    // User explicitly clears wrong auto-parsed values before saving.
    fireEvent.change(screen.getByLabelText("Location or place"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("Salary as stated"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("Source"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("Application deadline"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save job" }));
    await screen.findByText("Analyst · ClearCo");

    const dbCheck = await storage.openDatabase();
    const [saved] = await storage.loadJobs(dbCheck);
    dbCheck.close();
    expect(saved?.place).toBeUndefined();
    expect(saved?.salary).toBeUndefined();
    expect(saved?.source).toBeUndefined();
    expect(saved?.deadline).toBeUndefined();
  });

  it("keeps newer rapid goal edits when an earlier settings save resolves and formats local phdSentAt", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Local 2026-12-22 00:30 (in UTC+ zones, toISOString() is 2026-12-21).
    const localMidnightPlus = new Date(2026, 11, 22, 0, 30, 0);
    const expectedLocalIso = "2026-12-22";
    vi.setSystemTime(localMidnightPlus);

    const db = await storage.openDatabase();
    await storage.saveJobs(db, [
      {
        id: "j-tz-phd",
        kind: "phd",
        company: "Uni Local",
        role: "Prof Local",
        stage: "saved",
        history: [{ stage: "saved", at: localMidnightPlus.toISOString() }],
      },
    ]);
    db.close();

    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save job" }),
      ).not.toHaveProperty("disabled", true),
    );

    const origSave = storage.saveSettings;
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let callCount = 0;
    vi.spyOn(storage, "saveSettings").mockImplementation(async (idb, next) => {
      callCount++;
      if (callCount === 1) {
        await new Promise<void>((resolve) => (releaseFirst = resolve));
      } else if (callCount === 2) {
        await new Promise<void>((resolve) => (releaseSecond = resolve));
      }
      return origSave(idb, next);
    });

    fireEvent.change(screen.getByLabelText("Weekly application goal"), {
      target: { value: "7" },
    });
    await waitFor(() => expect(callCount).toBe(1));
    fireEvent.change(screen.getByLabelText("Weekly application goal"), {
      target: { value: "8" },
    });
    releaseFirst();
    await waitFor(() => expect(callCount).toBe(2));
    // While save 2 is still in flight, save 1's onSettings echo must not
    // overwrite the in-progress goal value "8" back to "7".
    expect(
      (screen.getByLabelText("Weekly application goal") as HTMLInputElement)
        .value,
    ).toBe("8");
    releaseSecond();
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Weekly application goal") as HTMLInputElement)
          .value,
      ).toBe("8"),
    );

    // Moving PhD outreach to applied saves local date instead of UTC day.
    fireEvent.change(screen.getByLabelText("Kind"), {
      target: { value: "phd" },
    });
    await screen.findByText("Prof Local · Uni Local");
    fireEvent.change(
      screen.getByLabelText("Stage for Prof Local at Uni Local"),
      { target: { value: "applied" } },
    );
    await screen.findByText("Moved to applied.");
    const dbCheck = await storage.openDatabase();
    const [saved] = await storage.loadJobs(dbCheck);
    dbCheck.close();
    expect(saved?.phdSentAt).toBe(expectedLocalIso);
  });

  it("ignores stale superseded settings props so later saves do not lose prior updates", async () => {
    const db = await storage.openDatabase();
    const emitted: storage.DaybookSettings[] = [];
    const baseSettings = { ...storage.defaultSettings };
    const commonProps = {
      db,
      tasks: [],
      events: [],
      onTasks: vi.fn(),
      onEvents: vi.fn(),
      onSettings: (next: storage.DaybookSettings) => {
        emitted.push(next);
      },
    };
    const saveSpy = vi.spyOn(storage, "saveSettings");
    const { rerender } = render(
      <JobsScreen {...commonProps} settings={baseSettings} />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save job" }),
      ).not.toHaveProperty("disabled", true),
    );

    // Save 1 updates career goal to 7; Save 2 switches to phd and sets goal to 6.
    fireEvent.change(screen.getByLabelText("Weekly application goal"), {
      target: { value: "7" },
    });
    fireEvent.change(screen.getByLabelText("Kind"), {
      target: { value: "phd" },
    });
    fireEvent.change(screen.getByLabelText("Weekly application goal"), {
      target: { value: "6" },
    });
    await waitFor(() => expect(emitted).toHaveLength(2));

    // Simulate a late React commit delivering S1 after S2 already saved.
    rerender(<JobsScreen {...commonProps} settings={emitted[0]!} />);

    // Save 3 updates bestHours end to 14 and must preserve S2's phd goal: 6.
    fireEvent.change(screen.getByLabelText("Best hours end"), {
      target: { value: "14" },
    });
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(3));
    expect(saveSpy.mock.calls[2]?.[1]?.applicationGoals).toEqual({
      career: 7,
      phd: 6,
    });
    expect(saveSpy.mock.calls[2]?.[1]?.bestApplicationHours?.phd).toEqual({
      start: 9,
      end: 14,
    });
    db.close();
  });

  it("disables goal and best-hours inputs while db is still opening and ignores early changes", async () => {
    const baseSettings = { ...storage.defaultSettings };
    const { rerender } = render(
      <JobsScreen
        db={null}
        tasks={[]}
        events={[]}
        settings={baseSettings}
        onTasks={vi.fn()}
        onEvents={vi.fn()}
        onSettings={vi.fn()}
      />,
    );
    const goalInput = screen.getByLabelText(
      "Weekly application goal",
    ) as HTMLInputElement;
    const startInput = screen.getByLabelText(
      "Best hours start",
    ) as HTMLInputElement;
    const endInput = screen.getByLabelText(
      "Best hours end",
    ) as HTMLInputElement;
    expect(goalInput.disabled).toBe(true);
    expect(startInput.disabled).toBe(true);
    expect(endInput.disabled).toBe(true);

    // Even a synthetic change while db is null must not block hydration.
    fireEvent.change(goalInput, { target: { value: "99" } });
    fireEvent.change(startInput, { target: { value: "14" } });
    fireEvent.change(endInput, { target: { value: "16" } });

    const db = await storage.openDatabase();
    rerender(
      <JobsScreen
        db={db}
        tasks={[]}
        events={[]}
        settings={{
          ...baseSettings,
          applicationGoals: { career: 4 },
          bestApplicationHours: { career: { start: 10, end: 13 } },
        }}
        onTasks={vi.fn()}
        onEvents={vi.fn()}
        onSettings={vi.fn()}
      />,
    );
    await waitFor(() => expect(goalInput.disabled).toBe(false));
    expect(goalInput.value).toBe("4");
    expect(startInput.value).toBe("10");
    expect(endInput.value).toBe("13");
    db.close();
  });

  it("preserves appliedAt when moving to applied during inline edit and rejects bad slash interview dates", async () => {
    const db = await storage.openDatabase();
    await storage.saveJobs(db, [
      {
        id: "j-edit-stage",
        kind: "career",
        company: "Helios",
        role: "Analyst",
        stage: "saved",
        history: [{ stage: "saved", at: "2026-12-20T09:00:00.000Z" }],
      },
    ]);
    db.close();

    render(<App />);
    await screen.findByLabelText("Add a task");
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await screen.findByText("Analyst · Helios");

    // Open inline edit before appliedAt exists, then move stage to applied.
    fireEvent.click(
      screen.getByRole("button", { name: "Edit job Analyst at Helios" }),
    );
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Helios"), {
      target: { value: "applied" },
    });
    await screen.findByText("Moved to applied.");

    // Saving unrelated changes without touching Applied date keeps appliedAt.
    fireEvent.change(screen.getByLabelText("Next step"), {
      target: { value: "Wait for reply" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save job changes" }));
    await screen.findByText(/Wait for reply/);
    const dbCheck = await storage.openDatabase();
    const [updated] = await storage.loadJobs(dbCheck);
    expect(updated?.appliedAt).toBeTruthy();

    // Slash calendar-invalid interview date is rejected cleanly.
    vi.spyOn(window, "prompt").mockReturnValueOnce("2027/02/31 14:00");
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Helios"), {
      target: { value: "interview" },
    });
    await screen.findByText(/Enter a valid interview date and time/);
    expect(await storage.loadEvents(dbCheck)).toEqual([]);

    // Single-digit month calendar-invalid interview date is also rejected.
    vi.spyOn(window, "prompt").mockReturnValueOnce("2027/2/31 14:00");
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Helios"), {
      target: { value: "interview" },
    });
    await screen.findByText(/Enter a valid interview date and time/);
    expect(await storage.loadEvents(dbCheck)).toEqual([]);

    // UTC Z-suffix calendar-invalid interview date is also rejected.
    vi.spyOn(window, "prompt").mockReturnValueOnce("2027-02-31Z");
    fireEvent.change(screen.getByLabelText("Stage for Analyst at Helios"), {
      target: { value: "interview" },
    });
    await screen.findByText(/Enter a valid interview date and time/);
    expect(await storage.loadEvents(dbCheck)).toEqual([]);
    dbCheck.close();
  });
});
