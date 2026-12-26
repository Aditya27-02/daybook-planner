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
  emptyLocationDataState,
  evaluateLocationArrival,
  makeTask,
  type Task,
} from "@daybook/core";
import { ChatScreen } from "./chat.js";
import { PlaceArrivalAlerts, PlacesPanel } from "./places-panel.js";
import * as storage from "./storage.js";

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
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
  vi.restoreAllMocks();
});

describe("Places UI and Chat integration", () => {
  it("creates a place reminder in Chat and offers to save unknown place", async () => {
    const db = (activeDb = await storage.openDatabase());
    const savePlaceMock = vi
      .fn<(placeName: string) => Promise<string>>()
      .mockResolvedValue("Saved current location as Aldi.");

    function Harness() {
      const [tasks, setTasks] = useState<Task[]>([]);
      return (
        <ChatScreen
          db={db}
          tasks={tasks}
          onTasks={setTasks}
          places={[]}
          onSaveCurrentPlaceForName={savePlaceMock}
        />
      );
    }

    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Message Daybook"), {
      target: { value: "remind me to buy eggs next time I am at Aldi" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByRole("log").textContent).toContain(
        "No location is saved for Aldi yet",
      );
    });

    const saveBtn = screen.getByRole("button", {
      name: "Save current location as Aldi",
    });
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(savePlaceMock).toHaveBeenCalledWith("Aldi");
      expect(screen.getByRole("log").textContent).toContain(
        "Saved current location as Aldi.",
      );
    });
    const stored = await storage.loadTasks(db);
    expect(stored).toHaveLength(1);
    expect(stored[0].title).toBe("buy eggs");
    expect(stored[0].place).toBe("Aldi");
  });

  it("renders arrival alerts with Done and Snooze until next visit", () => {
    const task = { ...makeTask("buy eggs", 15), place: "Aldi" };
    const place = {
      id: "aldi-1",
      name: "Aldi",
      branch: "High St",
      lat: 52.52,
      lng: 13.405,
      radiusMeters: 150,
      createdAt: "2026-12-22T08:00:00.000Z",
    };
    const { triggeredAlerts } = evaluateLocationArrival({
      point: { lat: 52.52, lng: 13.405 },
      tasks: [task],
      state: { ...emptyLocationDataState(), places: [place] },
      nowMs: 1_000_000,
    });
    const onDone = vi.fn();
    const onSnooze = vi.fn();
    render(
      <PlaceArrivalAlerts
        alerts={triggeredAlerts}
        onDone={onDone}
        onSnooze={onSnooze}
      />,
    );
    expect(screen.getByText(/buy eggs — Aldi \(High St\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Snooze until next visit" }),
    );
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onSnooze).toHaveBeenCalledTimes(1);
  });

  it("validates place form, shows travel buffer, and deletes history", async () => {
    const db = (activeDb = await storage.openDatabase());
    const onSavePlace = vi.fn().mockResolvedValue(undefined);
    const onDeleteHistory = vi.fn().mockResolvedValue(undefined);
    const aldi = {
      id: "aldi-1",
      name: "Aldi",
      branch: "Central",
      lat: 52.52,
      lng: 13.405,
      radiusMeters: 150,
      createdAt: "2026-12-22T08:00:00.000Z",
    };
    render(
      <PlacesPanel
        db={db}
        locationData={{
          places: [aldi],
          visitStates: {
            "aldi-1": {
              placeId: "aldi-1",
              inside: false,
              activeVisitId: null,
            },
          },
          taskAlerts: {},
          history: [
            {
              id: "h1",
              placeId: "aldi-1",
              placeName: "Aldi",
              branch: "Central",
              event: "enter",
              at: "2026-12-22T09:00:00.000Z",
            },
          ],
          lastPosition: { lat: 52.5, lng: 13.38 },
          permission: "granted",
          backgroundPermission: "unknown",
        }}
        tasks={[{ ...makeTask("buy eggs", 15), place: "Aldi" }]}
        onSavePlace={onSavePlace}
        onDeletePlace={vi.fn().mockResolvedValue(undefined)}
        onCheckLocation={vi.fn().mockResolvedValue("Checked.")}
        onReadCurrentPoint={vi.fn().mockResolvedValue(null)}
        onDeleteHistory={onDeleteHistory}
        onRequestAndroidForeground={vi.fn().mockResolvedValue("")}
        onRequestAndroidBackground={vi.fn().mockResolvedValue("")}
      />,
    );

    expect(screen.getByText(/Straight-line travel buffers/)).toBeTruthy();
    expect(screen.getByText(/Arrived at Aldi \(Central\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Save place" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "Enter a place name",
    );

    fireEvent.change(screen.getByLabelText("Place name"), {
      target: { value: "Aldi" },
    });
    fireEvent.change(screen.getByLabelText("Branch label"), {
      target: { value: "North" },
    });
    fireEvent.change(screen.getByLabelText("Place latitude"), {
      target: { value: "52.55" },
    });
    fireEvent.change(screen.getByLabelText("Place longitude"), {
      target: { value: "13.41" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save place" }));
    await waitFor(() => {
      expect(onSavePlace).toHaveBeenCalledTimes(1);
    });
    await screen.findByText(/Saved place “Aldi \(North\)”/);

    fireEvent.click(
      screen.getByRole("button", { name: "Delete location history" }),
    );
    await waitFor(() => {
      expect(onDeleteHistory).toHaveBeenCalledTimes(1);
    });
  });
});
