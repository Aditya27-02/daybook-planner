// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeTask,
  type ChatModel,
  type Event,
  type PlanResult,
  type Reminder,
  type Task,
} from "@daybook/core";
import {
  ChatScreen,
  chatMemoryKey,
  getPlatformChatModel,
  readChatMemory,
} from "./chat.js";
import * as storage from "./storage.js";

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
}

function Harness({
  db,
  initial,
  model,
}: {
  db: IDBDatabase;
  initial: Task[];
  model?: ChatModel;
}) {
  const [tasks, setTasks] = useState<Task[]>(initial);
  return <ChatScreen db={db} tasks={tasks} onTasks={setTasks} model={model} />;
}

let activeDb: IDBDatabase | null = null;

beforeEach(async () => {
  localStorage.clear();
  await deleteDatabase(storage.databaseName);
});

afterEach(() => {
  activeDb?.close();
  activeDb = null;
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ChatScreen", () => {
  it("uses rules first, calls the model on unrecognized text, confirms before saving, and learns for next time", async () => {
    const db = (activeDb = await storage.openDatabase());
    const memory = [
      { input: "prep", title: "Review CV", minutes: 25 },
      { input: "sweep the balcony floor", title: "Sweep balcony", minutes: 10 },
    ];
    localStorage.setItem(chatMemoryKey, JSON.stringify(memory));

    const parseSpy = vi
      .fn<ChatModel["parse"]>()
      .mockResolvedValueOnce({
        type: "create-task",
        title: "Water balcony plants",
        minutes: 15,
      })
      .mockResolvedValueOnce({ type: "delete-everything" })
      .mockRejectedValueOnce(new Error("model unavailable"));

    render(<Harness db={db} initial={[]} model={{ parse: parseSpy }} />);
    const input = screen.getByLabelText("Message Daybook");

    // Memory matches directly — model is NOT called.
    fireEvent.change(input, { target: { value: "prep" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "Added “Review CV” (25 minutes).",
      );
      expect(screen.getByRole("log").textContent).toContain(
        "Used what I learned from you (no AI needed).",
      );
    });
    expect(parseSpy).not.toHaveBeenCalled();

    // Rules handle this directly — model is NOT called.
    fireEvent.change(input, { target: { value: "add write draft 20m" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "Added “write draft” (20 minutes).",
      );
    });
    expect(parseSpy).not.toHaveBeenCalled();

    // Unrecognized sentence goes to the model and requires confirmation.
    fireEvent.change(input, {
      target: { value: "balcony greens need tending" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "Confirm AI suggestion" }),
      ).toBeTruthy();
    });
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(parseSpy.mock.calls[0][0]).toBe("balcony greens need tending");
    // Only the related lesson is shown to the model.
    expect(parseSpy.mock.calls[0][1]).toEqual([memory[1]]);

    // Edit title before confirming — saves both the task and the learned example.
    fireEvent.change(screen.getByLabelText("AI suggested title"), {
      target: { value: "Water plants" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "Added “Water plants” (15 minutes).",
      );
      expect(screen.getByRole("log").textContent).toContain(
        "Saved under Learned from you.",
      );
    });

    // Next identical wording works directly from memory WITHOUT calling the model.
    fireEvent.change(input, {
      target: { value: "balcony greens need tending" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "Used what I learned from you (no AI needed).",
      );
    });
    expect(parseSpy).toHaveBeenCalledTimes(1);

    // Bad model output falls back to Task / Event / Note buttons.
    fireEvent.change(input, { target: { value: "florp zing" } });
    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Add as task" }),
      ).toBeTruthy();
    });

    // Throwing model falls back to Task / Event / Note buttons.
    fireEvent.change(input, { target: { value: "quux blurb" } });
    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(parseSpy).toHaveBeenCalledTimes(3);
      expect(
        screen.getAllByRole("button", { name: "Add as note" }).length,
      ).toBeGreaterThanOrEqual(2);
    });
    db.close();
  });

  it("shows accurate undo actions for move, complete, delete, and job capture", async () => {
    const db = (activeDb = await storage.openDatabase());
    const gym = makeTask("Gym", 45);
    await storage.saveTasks(db, [gym]);
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);

    render(<Harness db={db} initial={[gym]} />);
    const input = screen.getByLabelText("Message Daybook");

    fireEvent.change(input, { target: { value: "move Gym to Friday" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain("Moved “Gym”");
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo moving Gym" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Undo moving Gym" }),
      ).toBeNull();
      expect(screen.getByRole("log").textContent).toContain("Undone");
    });

    fireEvent.change(input, { target: { value: "complete Gym" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain("Completed “Gym”.");
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Undo completing Gym" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Undo completing Gym" }),
      ).toBeNull();
    });

    fireEvent.change(input, { target: { value: "delete Gym" } });
    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain("Cancelled.");
    });
    expect((input as HTMLTextAreaElement).value).toBe("delete Gym");

    fireEvent.change(input, { target: { value: "delete Gym" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain("Deleted “Gym”.");
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Undo deleting Gym" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Undo deleting Gym" }),
      ).toBeNull();
    });

    fireEvent.change(input, {
      target: { value: "I applied to Acme for Analyst" },
    });
    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "Recorded your application to Acme for Analyst.",
      );
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Undo application to Acme" }),
    );
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain("Undone");
    });
    expect(await storage.loadJobs(db)).toEqual([]);
    db.close();
  });

  it("handles corrupted memory safely and reports localStorage write errors", async () => {
    localStorage.setItem(chatMemoryKey, "{bad-json");
    expect(readChatMemory()).toEqual([]);

    localStorage.setItem(
      chatMemoryKey,
      JSON.stringify([
        { input: "too-long", title: "a".repeat(201), minutes: 20 },
        { input: "b".repeat(201), title: "Long phrase", minutes: 20 },
        { input: "ok", title: "Short title", minutes: 20 },
      ]),
    );
    expect(readChatMemory()).toEqual([
      { input: "ok", title: "Short title", minutes: 20 },
    ]);

    localStorage.setItem(
      chatMemoryKey,
      JSON.stringify([{ input: "prep", title: "Review CV", minutes: 20 }]),
    );
    const db = (activeDb = await storage.openDatabase());
    render(<Harness db={db} initial={[]} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Learned from you (1)" }),
    );
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("quota");
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("log").textContent).toContain(
      "Could not update memory",
    );
    fireEvent.click(screen.getByRole("button", { name: "Erase all memory" }));
    expect(screen.getByRole("log").textContent).toContain(
      "Could not erase memory",
    );
    db.close();
  });

  it("counts only recent non-future applications including PhD outreach dates", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    const db = (activeDb = await storage.openDatabase());
    await storage.saveJobs(db, [
      {
        id: "recent-career",
        kind: "career",
        company: "Acme",
        role: "Analyst",
        stage: "applied",
        appliedAt: "2026-12-20T10:00:00Z",
        history: [],
      },
      {
        id: "recent-phd",
        kind: "phd",
        company: "Uni",
        role: "PhD",
        stage: "applied",
        phdSentAt: "2026-12-19",
        history: [],
      },
      {
        id: "future-date",
        kind: "career",
        company: "Future",
        role: "Eng",
        stage: "applied",
        appliedAt: "2026-12-29",
        history: [],
      },
      {
        id: "history-only",
        kind: "casual",
        company: "Cafe",
        role: "Barista",
        stage: "applied",
        history: [{ stage: "applied", at: "2026-12-21T09:00:00Z" }],
      },
      {
        id: "saved-stale-date",
        kind: "career",
        company: "NotApplied",
        role: "Analyst",
        stage: "saved",
        appliedAt: "2026-12-21T09:00:00Z",
        history: [],
      },
    ]);

    render(<Harness db={db} initial={[]} />);
    fireEvent.change(screen.getByLabelText("Message Daybook"), {
      target: { value: "how many jobs did I apply to this week?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "3 applications recorded",
      );
    });
    db.close();
  });

  it("refuses to move a locked task or re-complete a done task", async () => {
    const db = (activeDb = await storage.openDatabase());
    const locked = { ...makeTask("Gym", 45), locked: true };
    const completed = { ...makeTask("Report", 30), done: true };
    await storage.saveTasks(db, [locked, completed]);

    const parseSpy = vi
      .fn<ChatModel["parse"]>()
      .mockResolvedValueOnce({
        type: "move-task",
        taskId: locked.id,
        deadline: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .mockResolvedValueOnce({
        type: "complete-task",
        taskId: completed.id,
      });

    render(
      <Harness db={db} initial={[locked, completed]} model={{ parse: parseSpy }} />,
    );
    const input = screen.getByLabelText("Message Daybook");

    fireEvent.change(input, { target: { value: "bump gym session please" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "Confirm AI suggestion" }),
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "“Gym” has a locked time. Unlock it on Today before moving it.",
      );
    });

    fireEvent.change(input, { target: { value: "wrap report item" } });
    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "Confirm AI suggestion" }),
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "“Report” is already completed.",
      );
    });
    const byId = (a: Task, b: Task) => a.id.localeCompare(b.id);
    expect((await storage.loadTasks(db)).sort(byId)).toEqual(
      [locked, completed].sort(byId),
    );
  });

  it("refuses to move a completed task", async () => {
    const db = (activeDb = await storage.openDatabase());
    const completed = { ...makeTask("Report", 30), done: true };
    await storage.saveTasks(db, [completed]);
    const parseSpy = vi.fn<ChatModel["parse"]>().mockResolvedValueOnce({
      type: "move-task",
      taskId: completed.id,
      deadline: new Date(Date.now() + 86_400_000).toISOString(),
    });

    render(
      <Harness db={db} initial={[completed]} model={{ parse: parseSpy }} />,
    );
    fireEvent.change(screen.getByLabelText("Message Daybook"), {
      target: { value: "shift report slot" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "Confirm AI suggestion" }),
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "“Report” is already completed.",
      );
    });
    expect(await storage.loadTasks(db)).toEqual([completed]);
  });

  it("deduplicates entries when editing a remembered phrase", async () => {
    localStorage.setItem(
      chatMemoryKey,
      JSON.stringify([
        { input: "prep", title: "Review CV", minutes: 20 },
        { input: "sync", title: "Check notes", minutes: 10 },
      ]),
    );
    const db = (activeDb = await storage.openDatabase());
    vi.spyOn(window, "prompt")
      .mockReturnValueOnce("PREP")
      .mockReturnValueOnce("Updated CV")
      .mockReturnValueOnce("25");

    render(<Harness db={db} initial={[]} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Learned from you (2)" }),
    );
    const editButtons = screen.getAllByRole("button", { name: "Edit" });
    fireEvent.click(editButtons[1]);
    expect(readChatMemory()).toEqual([
      { input: "PREP", title: "Updated CV", minutes: 25 },
    ]);
    expect(
      screen.getByRole("button", { name: "Hide learned from you" }),
    ).toBeTruthy();
  });

  it("rejects remembered titles over 200 characters when adding or editing", async () => {
    const db = (activeDb = await storage.openDatabase());
    localStorage.setItem(
      chatMemoryKey,
      JSON.stringify([{ input: "prep", title: "Review CV", minutes: 20 }]),
    );
    vi.spyOn(window, "prompt")
      .mockReturnValueOnce("a".repeat(201))
      .mockReturnValueOnce("prep")
      .mockReturnValueOnce("b".repeat(201));

    render(<Harness db={db} initial={[]} />);
    const input = screen.getByLabelText("Message Daybook");
    fireEvent.change(input, { target: { value: "sync" } });
    fireEvent.click(screen.getByRole("button", { name: "Teach a phrase" }));
    expect(screen.getByRole("log").textContent).toContain(
      "Keep the task title to 200 characters or fewer.",
    );
    expect(readChatMemory()).toEqual([
      { input: "prep", title: "Review CV", minutes: 20 },
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "Learned from you (1)" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("log").textContent).toContain(
      "Keep the task title to 200 characters or fewer.",
    );
    expect(readChatMemory()).toEqual([
      { input: "prep", title: "Review CV", minutes: 20 },
    ]);
  });

  it("rejects remembered phrase inputs over 200 characters when adding or editing", async () => {
    const db = (activeDb = await storage.openDatabase());
    localStorage.setItem(
      chatMemoryKey,
      JSON.stringify([{ input: "prep", title: "Review CV", minutes: 20 }]),
    );
    vi.spyOn(window, "prompt").mockReturnValueOnce("p".repeat(201));

    render(<Harness db={db} initial={[]} />);
    const input = screen.getByLabelText("Message Daybook");
    fireEvent.change(input, { target: { value: "q".repeat(201) } });
    fireEvent.click(screen.getByRole("button", { name: "Teach a phrase" }));
    expect(screen.getByRole("log").textContent).toContain(
      "Keep the remembered phrase to 200 characters or fewer.",
    );
    expect(readChatMemory()).toEqual([
      { input: "prep", title: "Review CV", minutes: 20 },
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "Learned from you (1)" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("log").textContent).toContain(
      "Keep the remembered phrase to 200 characters or fewer.",
    );
    expect(readChatMemory()).toEqual([
      { input: "prep", title: "Review CV", minutes: 20 },
    ]);
  });

  it("exposes daybookChatModel only on Android", () => {
    const fakeModel: ChatModel = { parse: async () => ({ type: "query-open" }) };
    const host = { daybookChatModel: fakeModel } as unknown as Window &
      typeof globalThis;
    expect(
      getPlatformChatModel(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        host,
      ),
    ).toBeUndefined();
    expect(
      getPlatformChatModel(
        "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile",
        host,
      ),
    ).toBe(fakeModel);
    expect(
      getPlatformChatModel(
        "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile",
        { daybookChatModel: { parse: "nope" } } as unknown as Window &
          typeof globalThis,
      ),
    ).toBeUndefined();
  });

  it("disables Send and preserves typed input while storage is still opening", () => {
    const parseSpy = vi.fn<ChatModel["parse"]>();
    const { container } = render(
      <ChatScreen
        db={null}
        tasks={[]}
        onTasks={vi.fn()}
        model={{ parse: parseSpy }}
      />,
    );
    const input = screen.getByLabelText("Message Daybook") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "what is left today?" } });
    const sendButton = screen.getByRole("button", {
      name: "Send",
    }) as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
    const form = container.querySelector("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    expect(screen.getByRole("log").textContent).toContain(
      "Local storage is still opening.",
    );
    expect(input.value).toBe("what is left today?");
    expect(parseSpy).not.toHaveBeenCalled();
  });

  it("supports history, Enter send, inline sleep, unknown fallback, job updates, lights, and ambiguous completion", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-22T10:55:00Z"));
    const db = (activeDb = await storage.openDatabase());
    const sleepSpy = vi.fn().mockResolvedValue("Updated sleep (02:00–10:00).");
    const undoSleepSpy = vi.fn().mockResolvedValue(true);
    const lightsOffSpy = vi.fn().mockResolvedValue("Sent lights-off notification.");
    const lightsChangeSpy = vi.fn();

    const milkA = makeTask("milk at Aldi", 15);
    const milkB = makeTask("milk at Lidl", 15);
    await storage.saveTasks(db, [milkA, milkB]);

    function RichHarness() {
      const [tasks, setTasks] = useState<Task[]>([milkA, milkB]);
      const [events, setEvents] = useState<Event[]>([]);
      const [reminders, setReminders] = useState<Reminder[]>([]);
      const [lights, setLights] = useState({
        enabled: false,
        autoOnBedtime: false,
      });
      return (
        <ChatScreen
          db={db}
          tasks={tasks}
          onTasks={setTasks}
          events={events}
          onEvents={setEvents}
          reminders={reminders}
          onReminders={setReminders}
          localZone="Europe/Berlin"
          onSleepCheckIn={sleepSpy}
          onUndoSleepCheckIn={undoSleepSpy}
          lightsSettings={lights}
          onChangeLightsSettings={(next) => {
            lightsChangeSpy(next);
            setLights(next);
          }}
          onLightsOff={lightsOffSpy}
        />
      );
    }

    const { unmount } = render(<RichHarness />);
    const input = screen.getByLabelText("Message Daybook");

    // Enter sends a reminder with fixed time + creates reminder
    fireEvent.change(input, {
      target: { value: "remind me tomorrow at 9 to call mum" },
    });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain("with a reminder");
      expect(screen.getByRole("log").textContent).toContain("09:00");
    });

    // Ambiguous completion shows choice buttons
    fireEvent.change(input, { target: { value: "bought milk" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "milk at Aldi" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "milk at Lidl" }),
      ).toBeTruthy();
    });

    // Sleep badly opens inline form instead of sending user away
    fireEvent.change(input, { target: { value: "I slept badly" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByLabelText("Chat bed time")).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("Chat bed time"), {
      target: { value: "02:00" },
    });
    fireEvent.change(screen.getByLabelText("Chat wake time"), {
      target: { value: "10:00" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Update today’s plan" }),
    );
    await waitFor(() => {
      expect(sleepSpy).toHaveBeenCalledWith("02:00", "10:00");
    });

    // Lights off while disabled offers one-tap Turn on lights automation
    fireEvent.change(input, {
      target: { value: "goodnight, turn off the lights" },
    });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Turn on lights automation" }),
      ).toBeTruthy();
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Turn on lights automation" }),
    );
    await waitFor(() => {
      expect(lightsChangeSpy).toHaveBeenCalledWith({
        enabled: true,
        autoOnBedtime: false,
      });
    });

    // Unknown sentence offers Add as task / event / note
    fireEvent.change(input, { target: { value: "blue elephant piano" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Add as task" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add as event" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add as note" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Add as note" }));
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "Saved note: “blue elephant piano”.",
      );
    });

    // Interview update creates unknown job + fixed event + prep task
    fireEvent.change(input, {
      target: { value: "I have an interview with Siemens on Monday at 10" },
    });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "didn’t have Siemens saved yet",
      );
      expect(screen.getByRole("log").textContent).toContain("45m prep task");
    });
    expect((await storage.loadJobs(db)).some((j) => j.company === "Siemens")).toBe(
      true,
    );

    // History persists across remount and Clear chat clears it
    unmount();
    render(<RichHarness />);
    expect(screen.getByRole("log").textContent).toContain("Siemens");
    fireEvent.click(screen.getByRole("button", { name: "Clear chat" }));
    expect(screen.getByRole("log").textContent).toContain("Chat cleared.");
  });

  it("aligns 'what is left today?' with Today even when short sleep pushes undated tasks to tomorrow", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.setSystemTime(new Date("2026-12-22T15:04:00Z"));
      const db = (activeDb = await storage.openDatabase());
      const flexible = makeTask("Submit resume", 30);
      const tomorrowFixed: Task = {
        ...makeTask("Call mum", 15),
        fixedStart: "2026-12-23T09:00:00Z",
        scheduledDate: "2026-12-23",
      };
      const futureDeadlinePlannedToday: Task = {
        ...makeTask("Prep deck", 20),
        deadline: "2026-12-25T17:00:00Z",
      };
      const futureDeadlinePlannedLater: Task = {
        ...makeTask("Tax form", 20),
        deadline: "2026-12-25T17:00:00Z",
      };
      const waitingPlace: Task = {
        ...makeTask("buy milk", 10),
        place: "Aldi",
        waitingForPlace: true,
      };
      const planned: PlanResult = {
        scheduled: [
          {
            task: flexible,
            slot: {
              start: new Date("2026-12-23T08:00:00Z"),
              end: new Date("2026-12-23T08:30:00Z"),
              reason: "Moved after short sleep",
            },
          },
          {
            task: futureDeadlinePlannedToday,
            slot: {
              start: new Date("2026-12-22T15:30:00Z"),
              end: new Date("2026-12-22T15:50:00Z"),
              reason: "Fits today",
            },
          },
          {
            task: futureDeadlinePlannedLater,
            slot: {
              start: new Date("2026-12-24T09:00:00Z"),
              end: new Date("2026-12-24T09:20:00Z"),
              reason: "Scheduled later",
            },
          },
        ],
        unscheduled: [],
      };
      render(
        <ChatScreen
          db={db}
          tasks={[
            flexible,
            tomorrowFixed,
            futureDeadlinePlannedToday,
            futureDeadlinePlannedLater,
            waitingPlace,
          ]}
          onTasks={() => {}}
          planned={planned}
          localZone="UTC"
        />,
      );
      const input = screen.getByLabelText("Message Daybook");
      fireEvent.change(input, { target: { value: "what is left today?" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => {
        const logText = screen.getByRole("log").textContent ?? "";
        expect(logText).toContain("2 tasks left today: Submit resume, Prep deck");
        expect(logText).toContain("Waiting for a place: buy milk (Aldi)");
        expect(logText).not.toContain("Call mum");
        expect(logText).not.toContain("Tax form");
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
