// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { emptyMoneyState, type Task } from "@daybook/core";
import { ChatScreen } from "./chat.js";
import { MoneyScreen } from "./money-panel.js";
import {
  DATABASE_VERSION,
  loadMoneyState,
  openDatabase,
  saveMoneyState,
} from "./storage.js";

const openDbs: IDBDatabase[] = [];

async function freshDb(): Promise<IDBDatabase> {
  const name = `daybook-money-${Math.random().toString(36).slice(2)}`;
  const db = await openDatabase(DATABASE_VERSION, name);
  openDbs.push(db);
  return db;
}

afterEach(() => {
  cleanup();
  while (openDbs.length > 0) openDbs.pop()!.close();
  vi.restoreAllMocks();
});

describe("MoneyScreen and Chat money integration", () => {
  it("adds quick expense, catches duplicates, applies refunds, and learns category corrections", async () => {
    const db = await freshDb();
    const user = userEvent.setup();
    const fixedNow = new Date("2026-12-22T10:00:00Z");

    render(
      <MoneyScreen
        db={db}
        tasks={[]}
        onTasks={vi.fn()}
        now={fixedNow}
      />,
    );

    const quick = (await screen.findByLabelText(
      "Quick expense",
    )) as HTMLInputElement;
    await waitFor(() => expect(quick.disabled).toBe(false));

    // Add German-formatted expense
    await user.type(quick, "spent 12,40 at Aldi");
    await user.click(screen.getByRole("button", { name: "Check expense" }));
    expect(
      (screen.getByLabelText("Preview amount") as HTMLInputElement).value,
    ).toBe("12.40");
    await user.click(screen.getByRole("button", { name: "Save entry" }));

    expect(
      await screen.findByText(/Saved expense €12\.40 at Aldi/),
    ).toBeTruthy();
    expect(
      within(screen.getByLabelText("EUR summary for 2026-12")).getByText(
        "€12.40",
        { selector: ".money-total" },
      ),
    ).toBeTruthy();

    // Duplicate warning when entering the same expense again
    await user.type(quick, "spent 12.40 at Aldi");
    await user.click(screen.getByRole("button", { name: "Check expense" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Possible duplicate/,
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Add refund lowering month total exactly
    await user.type(quick, "refund 2.40 from Aldi");
    await user.click(screen.getByRole("button", { name: "Check expense" }));
    await user.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(
        within(screen.getByLabelText("EUR summary for 2026-12")).getByText(
          "€10.00",
          { selector: ".money-total" },
        ),
      ).toBeTruthy(),
    );

    // Correct category on Aldi and confirm merchant category learning saved
    await user.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    await user.selectOptions(screen.getByLabelText("Preview category"), "Dining");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(async () => {
      const saved = await loadMoneyState(db);
      expect(saved.merchantCategories.aldi).toBe("Dining");
      expect(saved.syncEnabled).toBe(false);
      expect(saved.keepOriginals).toBe(false);
    });
  });

  it("creates one task per upcoming recurring bill and deletes all money data", async () => {
    const db = await freshDb();
    const user = userEvent.setup();
    let tasks: Task[] = [];
    const onTasks = (next: Task[]) => {
      tasks = next;
    };
    const fixedNow = new Date("2026-12-22T10:00:00Z");

    const { rerender } = render(
      <MoneyScreen db={db} tasks={tasks} onTasks={onTasks} now={fixedNow} />,
    );

    const billName = (await screen.findByLabelText(
      "Bill name",
    )) as HTMLInputElement;
    await waitFor(() => expect(billName.disabled).toBe(false));

    await user.type(billName, "Fiber Internet");
    await user.type(screen.getByLabelText("Bill amount"), "39.99");
    await user.click(screen.getByRole("button", { name: "Add recurring bill" }));

    expect(
      await screen.findByText(/Added recurring bill “Fiber Internet”/),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Add upcoming bill tasks" }),
    );
    await waitFor(() => expect(tasks).toHaveLength(1));
    expect(tasks[0].title).toContain("Fiber Internet");
    expect(tasks[0].title).toContain("€39.99");

    rerender(
      <MoneyScreen db={db} tasks={tasks} onTasks={onTasks} now={fixedNow} />,
    );
    await user.click(
      screen.getByRole("button", { name: "Add upcoming bill tasks" }),
    );
    expect(
      await screen.findByText("No new upcoming bill tasks to add."),
    ).toBeTruthy();
    expect(tasks).toHaveLength(1);

    // Delete all money data
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await user.click(
      screen.getByRole("button", { name: "Delete all money data" }),
    );
    expect(
      await screen.findByText("All money data deleted from this device."),
    ).toBeTruthy();
    const cleared = await loadMoneyState(db);
    expect(cleared).toEqual(emptyMoneyState());
  });

  it("imports bank CSV, catches duplicate against existing bill, and keeps currencies separate", async () => {
    const db = await freshDb();
    await saveMoneyState(db, {
      ...emptyMoneyState(),
      entries: [
        {
          id: "pdf-existing",
          kind: "expense",
          amountMinor: 4760,
          currency: "EUR",
          date: "2026-12-18",
          shop: "Muster Strom GmbH",
          category: "Utilities",
          source: "pdf",
          confidence: "high",
          createdAt: "2026-12-18T09:00:00Z",
        },
      ],
    });
    const user = userEvent.setup();
    const fixedNow = new Date("2026-12-22T10:00:00Z");

    render(
      <MoneyScreen db={db} tasks={[]} onTasks={vi.fn()} now={fixedNow} />,
    );

    const csvInput = (await screen.findByLabelText(
      "Import bank CSV",
    )) as HTMLInputElement;
    await waitFor(() => expect(csvInput.disabled).toBe(false));

    const csvContent = [
      "Buchungstag;Empfänger;Betrag;Währung",
      "19.12.2026;Muster Strom GmbH;-47,60;EUR",
      "20.12.2026;Cloud Books;-15.00;USD",
    ].join("\n");
    const file = new File([csvContent], "bank.csv", { type: "text/csv" });
    await user.upload(csvInput, file);

    expect(
      await screen.findByText(/1 possible duplicate unchecked/),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Save selected rows" }),
    );
    expect(
      await screen.findByText("Saved 1 CSV transaction."),
    ).toBeTruthy();
    expect(
      within(screen.getByLabelText("EUR summary for 2026-12")).getByText(
        "€47.60",
        { selector: ".money-total" },
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByLabelText("USD summary for 2026-12")).getByText(
        "$15.00",
        { selector: ".money-total" },
      ),
    ).toBeTruthy();
  });

  it("handles Chat expense deterministically without calling AI model and saves after preview", async () => {
    const db = await freshDb();
    const user = userEvent.setup();
    const fakeModel = {
      parse: vi.fn().mockResolvedValue({ type: "query-open" }),
    };

    render(
      <ChatScreen
        db={db}
        tasks={[]}
        onTasks={vi.fn()}
        model={fakeModel}
      />,
    );

    await user.type(
      screen.getByLabelText("Message Daybook"),
      "spent 12.40 at Aldi",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("Check expense before saving"),
    ).toBeTruthy();
    expect(fakeModel.parse).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Save expense" }));
    expect(
      await screen.findByText(/Saved expense €12\.40 at Aldi/),
    ).toBeTruthy();

    const stored = await loadMoneyState(db);
    expect(stored.entries).toHaveLength(1);
    expect(stored.entries[0].amountMinor).toBe(1240);
    expect(stored.entries[0].currency).toBe("EUR");
  });
});
