// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyLocationDataState } from "@daybook/core";
import {
  applyMigrations,
  DATABASE_VERSION,
  defaultSettings,
  locationStore,
  loadLocationData,
  saveLocationData,
  formatStorageError,
  habitStore,
  jobStore,
  legacyImportedKey,
  legacyKey,
  loadHabits,
  loadJobs,
  loadProjects,
  loadEvents,
  loadReminders,
  loadSettings,
  loadTasks,
  openDatabase,
  projectStore,
  readAllStoresForBackup,
  readRawStoresForRecovery,
  reminderStore,
  replaceBackupData,
  saveHabits,
  saveJobs,
  saveJobWithSideEffects,
  saveProjects,
  saveEvents,
  saveReminders,
  saveSettings,
  saveSyncMeta,
  loadSyncMeta,
  clearSyncStore,
  syncStore,
  saveTasks,
  taskStore,
} from "./storage.js";

let dbSeq = 0;
let openDbs: IDBDatabase[] = [];

async function openFresh(version = DATABASE_VERSION) {
  const name = `daybook-test-${Date.now()}-${++dbSeq}`;
  const db = await openDatabase(version, name);
  openDbs.push(db);
  return { db, name };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  for (const db of openDbs) db.close();
  openDbs = [];
});

describe("storage migrations and legacy import", () => {
  it("adds the job store when upgrading a version 4 database and persists jobs", async () => {
    const { db: old, name } = await openFresh(4);
    old.close();
    const upgraded = await openDatabase(DATABASE_VERSION, name);
    openDbs.push(upgraded);
    expect(upgraded.objectStoreNames.contains(jobStore)).toBe(true);
    const job = {
      id: "j",
      kind: "career" as const,
      company: "Acme",
      role: "Designer",
      stage: "saved" as const,
      history: [{ stage: "saved" as const, at: "2026-01-01T00:00:00Z" }],
    };
    await saveJobs(upgraded, [job]);
    expect(await loadJobs(upgraded)).toEqual([job]);
  });
  it("migrates a version 5 database to version 6 with intact data and default learning", async () => {
    const { db: old, name } = await openFresh(5);
    const existingTask = {
      id: "v5-t1",
      kind: "task" as const,
      title: "Pre-v6 task",
      minutes: 25,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-20T09:00:00.000Z",
    };
    const existingJob = {
      id: "v5-j1",
      kind: "career" as const,
      company: "Acme",
      role: "Analyst",
      stage: "saved" as const,
      history: [{ stage: "saved" as const, at: "2026-12-20T09:00:00.000Z" }],
    };
    await saveTasks(old, [existingTask]);
    await saveJobs(old, [existingJob]);
    await saveSettings(old, {
      usualBed: "23:00",
      usualWake: "07:00",
      planningStart: 8,
      planningEnd: 21,
      bufferMinutes: 10,
      weekdayHours: {},
    });
    old.close();

    const upgraded = await openDatabase(6, name);
    openDbs.push(upgraded);
    expect(upgraded.version).toBe(6);
    expect(await loadTasks(upgraded)).toEqual([existingTask]);
    expect(await loadJobs(upgraded)).toEqual([existingJob]);
    const loadedSettings = await loadSettings(upgraded);
    expect(loadedSettings.learning).toEqual({
      paused: false,
      duration: {},
      hours: {},
      snooze: { snoozed: 0, reminders: 0, weight: 0 },
      lead: { totalMinutes: 0, count: 0, weight: 0 },
      leadChoices: {},
    });
  });
  it("commits job side effects atomically and rolls back all stores on failure", async () => {
    const { db } = await openFresh();
    const initialJob = {
      id: "j1",
      kind: "career" as const,
      company: "Acme",
      role: "Designer",
      stage: "saved" as const,
      history: [{ stage: "saved" as const, at: "2026-01-01T00:00:00Z" }],
    };
    await saveJobs(db, [initialJob]);
    const appliedJob = {
      ...initialJob,
      stage: "applied" as const,
      history: [
        ...initialJob.history,
        { stage: "applied" as const, at: "2026-01-02T00:00:00Z" },
      ],
    };
    const followUp = {
      id: "t1",
      kind: "task" as const,
      title: "Follow up: Designer at Acme",
      minutes: 15,
      priority: 3,
      dependsOn: [],
      done: false,
      createdAt: "2026-01-02T00:00:00Z",
    };
    const interview = {
      id: "e1",
      kind: "event" as const,
      title: "Designer interview · Acme",
      start: "2026-01-05T10:00:00Z",
      end: "2026-01-05T11:00:00Z",
      locked: true,
      createdAt: "2026-01-02T00:00:00Z",
    };
    await saveJobWithSideEffects(db, {
      jobs: [appliedJob],
      tasks: [followUp],
      events: [interview],
    });
    expect(await loadJobs(db)).toEqual([appliedJob]);
    expect(await loadTasks(db)).toEqual([followUp]);
    expect(await loadEvents(db)).toEqual([interview]);

    // Force a DataError in the task store (missing keyPath "id") and confirm
    // jobs and events remain completely untouched.
    const badTask = { title: "Missing id" } as unknown as typeof followUp;
    await expect(
      saveJobWithSideEffects(db, {
        jobs: [{ ...appliedJob, stage: "rejected" }],
        tasks: [badTask],
        events: [],
      }),
    ).rejects.toThrow();
    expect(await loadJobs(db)).toEqual([appliedJob]);
    expect(await loadTasks(db)).toEqual([followUp]);
    expect(await loadEvents(db)).toEqual([interview]);
  });
  it("persists application goals and preferred hours in settings", async () => {
    const { db } = await openFresh();
    const saved = {
      usualBed: "23:00",
      usualWake: "07:00",
      planningStart: 8,
      planningEnd: 21,
      bufferMinutes: 10,
      applicationGoals: { career: 8, casual: 3, phd: 4 },
      bestApplicationHours: { career: { start: 10, end: 13 } },
    };
    await saveSettings(db, saved);
    expect(await loadSettings(db)).toMatchObject(saved);
  });
  it("runs numbered migrations in order and skips already applied versions", async () => {
    const applied: number[] = [];
    const name = `daybook-mig-${Date.now()}-${++dbSeq}`;
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(name, 2);
      req.onupgradeneeded = (event) => {
        applyMigrations(req.result, event.oldVersion, 2, [
          {
            version: 2,
            up: (db) => {
              applied.push(2);
              db.createObjectStore("notes", { keyPath: "id" });
            },
          },
          {
            version: 1,
            up: (db) => {
              applied.push(1);
              db.createObjectStore(taskStore, { keyPath: "id" });
            },
          },
        ]);
      };
      req.onsuccess = () => {
        openDbs.push(req.result);
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
    expect(applied).toEqual([1, 2]);

    const skipped: number[] = [];
    const fakeDb = {} as IDBDatabase;
    applyMigrations(fakeDb, 1, 2, [
      { version: 1, up: () => skipped.push(1) },
      { version: 2, up: () => skipped.push(2) },
    ]);
    expect(skipped).toEqual([2]);
  });

  it("creates tasks and projects stores on fresh database", async () => {
    const { db } = await openFresh();
    expect(db.objectStoreNames.contains(taskStore)).toBe(true);
    expect(db.objectStoreNames.contains(projectStore)).toBe(true);
    expect(await loadSettings(db)).toMatchObject({
      usualBed: "23:00",
      usualWake: "07:00",
      planningStart: 8,
      planningEnd: 21,
    });
  });

  it("migrates v1 data without loss and persists events and settings", async () => {
    const name = `daybook-v1-${Date.now()}-${++dbSeq}`;
    const old = await openDatabase(1, name);
    const oldTask = {
      id: "t1",
      kind: "task" as const,
      title: "Keep me",
      minutes: 20,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-21T12:00:00.000Z",
    };
    await saveTasks(old, [oldTask]);
    old.close();
    const db = await openDatabase(DATABASE_VERSION, name);
    openDbs.push(db);
    expect(await loadTasks(db)).toEqual([oldTask]);
    const event = {
      id: "e1",
      kind: "event" as const,
      title: "Interview",
      start: "2026-12-22T09:00:00.000Z",
      end: "2026-12-22T10:00:00.000Z",
      createdAt: "2026-12-21T12:00:00.000Z",
      locked: true,
    };
    const settings = {
      usualBed: "22:30",
      usualWake: "06:30",
      planningStart: 7,
      planningEnd: 20,
      bufferMinutes: 15,
      weekdayHours: { 1: { start: 9, end: 16 } },
      setupComplete: true,
    };
    await saveEvents(db, [event]);
    await saveSettings(db, settings);
    expect(await loadEvents(db)).toEqual([event]);
    expect(await loadSettings(db)).toMatchObject(settings);
  });

  it("imports legacy localStorage tasks once, normalizes defaults, and deduplicates ids", async () => {
    const legacy = [
      {
        id: "a",
        title: " First ",
        minutes: 25,
        energy: "high",
        place: " Home ",
      },
      { id: "a", title: "Updated first", minutes: 40, priority: 3 },
      { id: "b", title: "Second", done: true },
    ];
    localStorage.setItem(legacyKey, JSON.stringify(legacy));
    const { db } = await openFresh();
    const loaded = await loadTasks(db);
    expect(loaded).toHaveLength(2);
    const a = loaded.find((t) => t.id === "a")!;
    expect(a.title).toBe("Updated first");
    expect(a.minutes).toBe(40);
    expect(a.priority).toBe(3);
    expect(a.kind).toBe("task");
    expect(a.dependsOn).toEqual([]);
    expect(a.done).toBe(false);
    expect(Number.isFinite(new Date(a.createdAt).getTime())).toBe(true);
    expect(localStorage.getItem(legacyImportedKey)).toBe("yes");
    expect(localStorage.getItem(legacyKey)).not.toBeNull();

    // Deleting all tasks must not trigger re-import from legacy localStorage.
    await saveTasks(db, []);
    const afterDelete = await loadTasks(db);
    expect(afterDelete).toEqual([]);
  });

  it("rejects malformed or invalid legacy data without touching localStorage", async () => {
    const badPayloads = [
      "{broken",
      JSON.stringify({ not: "array" }),
      JSON.stringify([{ id: "x", title: "" }]),
      JSON.stringify([{ id: "x", title: "Ok", minutes: "bad" }]),
      JSON.stringify([{ id: "x", title: "Ok", priority: 9 }]),
      JSON.stringify([{ id: "x", title: "Ok", dependsOn: "oops" }]),
    ];
    for (const payload of badPayloads) {
      localStorage.clear();
      localStorage.setItem(legacyKey, payload);
      const { db } = await openFresh();
      await expect(loadTasks(db)).rejects.toThrow(
        /Older task data is invalid; it was left untouched\./,
      );
      expect(localStorage.getItem(legacyKey)).toBe(payload);
      expect(localStorage.getItem(legacyImportedKey)).toBeNull();
    }
  });

  it("round-trips projects cleanly", async () => {
    const { db } = await openFresh();
    const projects = [{ id: "p1", name: "Home" }];
    await saveProjects(db, projects);
    expect(await loadProjects(db)).toEqual(projects);
  });

  it("migrates v3 data to v4 without loss and round-trips habits and reminders", async () => {
    const name = `daybook-v3-${Date.now()}-${++dbSeq}`;
    const old = await openDatabase(3, name);
    expect(old.objectStoreNames.contains(habitStore)).toBe(false);
    expect(old.objectStoreNames.contains(reminderStore)).toBe(false);
    const existingTask = {
      id: "rt1",
      kind: "task" as const,
      title: "Weekly apply",
      minutes: 30,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-01T09:00:00.000Z",
      recurrence: "FREQ=WEEKLY",
      completedOccurrences: ["2026-12-01T09:00:00.000Z"],
      excludedOccurrences: ["2026-12-08T09:00:00.000Z"],
      occurrenceOverrides: {
        "2026-12-15T09:00:00.000Z": { title: "Special apply" },
      },
      occurrenceOverrideFrom: [
        { key: "2026-12-22T09:00:00.000Z", changes: { title: "Later apply" } },
      ],
    };
    await saveTasks(old, [existingTask]);
    old.close();

    const db = await openDatabase(DATABASE_VERSION, name);
    openDbs.push(db);
    expect(db.objectStoreNames.contains(habitStore)).toBe(true);
    expect(db.objectStoreNames.contains(reminderStore)).toBe(true);
    expect(await loadTasks(db)).toEqual([existingTask]);

    const habits = [
      {
        id: "h1",
        kind: "habit" as const,
        title: "Walk",
        createdAt: "2026-12-22T07:00:00.000Z",
        recurrence: "FREQ=DAILY",
        history: [
          { at: "2026-12-22T07:10:00.000Z", outcome: "complete" as const },
        ],
      },
    ];
    const reminders = [
      {
        id: "r1",
        kind: "reminder" as const,
        title: "Stretch",
        createdAt: "2026-12-22T07:00:00.000Z",
        at: "2026-12-22T08:00:00.000Z",
        notifiedAt: "2026-12-22T08:00:00.000Z",
      },
    ];
    await saveHabits(db, habits);
    await saveReminders(db, reminders);
    expect(await loadHabits(db)).toEqual(habits);
    expect(await loadReminders(db)).toEqual(reminders);
  });

  it("preserves recurrence override metadata during legacy import", async () => {
    const legacy = [
      {
        id: "rec1",
        title: "Weekly",
        recurrence: "FREQ=WEEKLY",
        completedOccurrences: ["2026-12-01T09:00:00.000Z"],
        excludedOccurrences: ["2026-12-08T09:00:00.000Z"],
        occurrenceOverrides: {
          "2026-12-15T09:00:00.000Z": { title: "One-off" },
        },
        occurrenceOverrideFrom: [
          { key: "2026-12-22T09:00:00.000Z", changes: { title: "From then" } },
        ],
      },
    ];
    localStorage.setItem(legacyKey, JSON.stringify(legacy));
    const { db } = await openFresh();
    const [loaded] = await loadTasks(db);
    expect(loaded.completedOccurrences).toEqual(["2026-12-01T09:00:00.000Z"]);
    expect(loaded.excludedOccurrences).toEqual(["2026-12-08T09:00:00.000Z"]);
    expect(loaded.occurrenceOverrides).toEqual({
      "2026-12-15T09:00:00.000Z": { title: "One-off" },
    });
    expect(loaded.occurrenceOverrideFrom).toEqual([
      { key: "2026-12-22T09:00:00.000Z", changes: { title: "From then" } },
    ]);
  });

  it("rolls back all stores when replaceBackupData or saveTasks hits a DataError", async () => {
    const { db } = await openFresh();
    const task = {
      id: "t-keep",
      kind: "task" as const,
      title: "Keep task",
      minutes: 15,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-22T07:00:00.000Z",
    };
    const project = { id: "p-keep", name: "Keep project" };
    await saveTasks(db, [task]);
    await saveProjects(db, [project]);

    const badTask = { title: "No id" } as unknown as typeof task;
    await expect(saveTasks(db, [badTask])).rejects.toThrow();
    expect(await loadTasks(db)).toEqual([task]);

    await expect(
      replaceBackupData(db, {
        tasks: [],
        projects: [],
        events: [],
        habits: [],
        reminders: [],
        jobs: [{ role: "No id" } as never],
        settings: {
          usualBed: "23:00",
          usualWake: "07:00",
          planningStart: 8,
          planningEnd: 21,
          bufferMinutes: 10,
          weekdayHours: {},
        },
      }),
    ).rejects.toThrow();
    expect(await loadTasks(db)).toEqual([task]);
    expect(await loadProjects(db)).toEqual([project]);
  });

  it("translates QuotaExceededError into actionable recovery text", () => {
    const quota = Object.assign(new Error("quota"), {
      name: "QuotaExceededError",
    });
    expect(formatStorageError(quota, "fallback")).toMatch(/storage is full/i);
    expect(formatStorageError(new Error("boom"), "fallback")).toBe("boom");
  });

  it("rejects non-object damaged settings records and invalid field types", async () => {
    const damagedValues: unknown[] = [
      "corrupt",
      { id: "main", usualBed: 123 },
      { id: "main", usualBed: "bad" },
      { id: "main", actualWake: "25:99" },
      { id: "main", planningStart: "eight" },
      { id: "main", planningStart: 18, planningEnd: 9 },
      { id: "main", bufferMinutes: 200 },
      { id: "main", checkInDate: 123 },
      { id: "main", setupComplete: "yes" },
      { id: "main", weekdayHours: "bad" },
      { id: "main", weekdayHours: { "9": { start: 9, end: 17 } } },
      { id: "main", weekdayHours: { "1": { start: 18, end: 9 } } },
      { id: "main", applicationGoals: "bad" },
      { id: "main", applicationGoals: { career: -1 } },
      { id: "main", bestApplicationHours: [] },
      { id: "main", bestApplicationHours: { career: { start: 15, end: 10 } } },
      { id: "main", learning: [] },
      { id: "main", learning: { paused: "no", duration: {}, hours: {}, snooze: { snoozed: 0, reminders: 0 }, lead: { totalMinutes: 0, count: 0 } } },
      {
        id: "main",
        learning: {
          paused: false,
          duration: { app: { bias: 5, count: 1 } },
          hours: {},
          snooze: { snoozed: 0, reminders: 0 },
          lead: { totalMinutes: 0, count: 0 },
        },
      },
    ];
    for (const result of damagedValues) {
      const req = {
        result,
        error: null,
        onsuccess: null as null | (() => void),
        onerror: null as null | (() => void),
      };
      const fakeDb = {
        transaction: () => ({
          objectStore: () => ({
            get: () => {
              queueMicrotask(() => req.onsuccess?.());
              return req;
            },
          }),
        }),
      } as unknown as IDBDatabase;
      await expect(loadSettings(fakeDb)).rejects.toThrow(
        /settings look damaged/i,
      );
    }
  });

  it("reads raw recovery stores when settings are corrupted and strips id from backup settings", async () => {
    const { db } = await openFresh();
    const task = {
      id: "rec-t",
      kind: "task" as const,
      title: "Rescue me",
      minutes: 15,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-22T07:00:00.000Z",
    };
    await saveTasks(db, [task]);
    await saveSettings(db, {
      usualBed: "23:00",
      usualWake: "07:00",
      planningStart: 8,
      planningEnd: 21,
      bufferMinutes: 10,
      weekdayHours: {},
    });
    const cleanSnapshot = await readAllStoresForBackup(db);
    expect("id" in (cleanSnapshot.settings as Record<string, unknown>)).toBe(
      false,
    );

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("settings", "readwrite");
      tx.objectStore("settings").put({ id: "main", usualBed: "corrupt" });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await expect(readAllStoresForBackup(db)).rejects.toThrow(
      /settings look damaged/i,
    );
    const raw = await readRawStoresForRecovery(db);
    expect(raw.tasks).toEqual([task]);
    expect(raw.settings).toEqual([{ id: "main", usualBed: "corrupt" }]);
  });

  it("reads all stores in one readonly snapshot without touching legacy storage", async () => {
    localStorage.setItem(legacyKey, "{broken");
    const { db } = await openFresh();
    const task = {
      id: "snap-t",
      kind: "task" as const,
      title: "Snap task",
      minutes: 20,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-22T07:00:00.000Z",
    };
    const job = {
      id: "snap-j",
      kind: "career" as const,
      company: "Acme",
      role: "Analyst",
      stage: "saved" as const,
      history: [{ stage: "saved" as const, at: "2026-12-22T07:00:00.000Z" }],
    };
    await saveJobs(db, [job]);
    const emptySnapshot = await readAllStoresForBackup(db);
    expect(emptySnapshot.tasks).toEqual([]);
    expect(emptySnapshot.jobs).toEqual([job]);
    expect(emptySnapshot.settings.planningStart).toBe(8);
    expect(localStorage.getItem(legacyImportedKey)).toBeNull();

    await saveTasks(db, [task]);
    const fullSnapshot = await readAllStoresForBackup(db);
    expect(fullSnapshot.tasks).toEqual([task]);
    expect(fullSnapshot.jobs).toEqual([job]);
  });

  it("clears stray settings keys during replaceBackupData", async () => {
    const { db } = await openFresh();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("settings", "readwrite");
      tx.objectStore("settings").put({ id: "stray", corrupt: true });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await replaceBackupData(db, {
      tasks: [],
      projects: [],
      events: [],
      habits: [],
      reminders: [],
      jobs: [],
      settings: {
        usualBed: "23:00",
        usualWake: "07:00",
        planningStart: 8,
        planningEnd: 21,
        bufferMinutes: 10,
        weekdayHours: {},
      },
    });
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const req = db
        .transaction("settings", "readonly")
        .objectStore("settings")
        .getAllKeys();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(keys).toEqual(["main"]);
  });

  it("migrates v6 data to v7 without loss and round-trips sync store", async () => {
    const name = `daybook-v6-${Date.now()}-${++dbSeq}`;
    const old = await openDatabase(6, name);
    expect(old.objectStoreNames.contains(syncStore)).toBe(false);
    const task = {
      id: "t-v6",
      kind: "task" as const,
      title: "Keep across v7",
      minutes: 25,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-22T07:00:00.000Z",
    };
    await saveTasks(old, [task]);
    old.close();

    const db = await openDatabase(7, name);
    openDbs.push(db);
    expect(db.version).toBe(7);
    expect(db.objectStoreNames.contains(syncStore)).toBe(true);
    expect(await loadTasks(db)).toEqual([task]);

    const meta = {
      id: "meta" as const,
      serverUrl: "http://127.0.0.1:8787",
      vaultId: "v1",
      deviceId: "d1",
      deviceToken: "tok",
      keyBase64: "k".repeat(43),
      deviceLabel: "Android",
      lastPullSeq: 0,
      initialized: true,
      hlc: { ts: 100, counter: 0, deviceId: "d1" },
    };
    await saveSyncMeta(db, meta);
    expect(await loadSyncMeta(db)).toEqual(meta);
    await clearSyncStore(db);
    expect(await loadSyncMeta(db)).toBeNull();
  });

  it("migrates v7 data to v8 without loss and persists watchHealth settings", async () => {
    const name = `daybook-v7-${Date.now()}-${++dbSeq}`;
    const old = await openDatabase(7, name);
    const task = {
      id: "t-v7",
      kind: "task" as const,
      title: "Keep across v8",
      minutes: 20,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-22T07:00:00.000Z",
    };
    await saveTasks(old, [task]);
    old.close();

    const db = await openDatabase(8, name);
    openDbs.push(db);
    expect(db.version).toBe(8);
    expect(await loadTasks(db)).toEqual([task]);
    await saveSettings(db, {
      usualBed: "23:00",
      usualWake: "07:00",
      planningStart: 8,
      planningEnd: 21,
      bufferMinutes: 10,
      checkInSource: "watch",
      appliedWatchSleepId: "sleep-1",
      watchHealth: {
        permission: "granted",
        steps: { value: 3200, recordedAt: "2026-12-22T08:00:00.000Z" },
        heartRateBpm: { value: null, recordedAt: null },
        exerciseMinutes: { value: null, recordedAt: null },
        sleep: {
          id: "sleep-1",
          startTime: "2026-12-22T00:00:00.000Z",
          endTime: "2026-12-22T06:00:00.000Z",
          recordedAt: "2026-12-22T06:10:00.000Z",
        },
        lastSyncAt: "2026-12-22T08:00:00.000Z",
      },
    });
    const loaded = await loadSettings(db);
    expect(loaded.checkInSource).toBe("watch");
    expect(loaded.appliedWatchSleepId).toBe("sleep-1");
    expect(loaded.watchHealth?.steps.value).toBe(3200);
    expect(loaded.watchHealth?.heartRateBpm.value).toBeNull();
  });

  it("migrates v8 data to v9 without loss and persists location data", async () => {
    const name = `daybook-v8-${Date.now()}-${++dbSeq}`;
    const old = await openDatabase(8, name);
    expect(old.objectStoreNames.contains(locationStore)).toBe(false);
    const task = {
      id: "t-v8",
      kind: "task" as const,
      title: "Keep across v9",
      minutes: 15,
      priority: 2,
      dependsOn: [],
      done: false,
      createdAt: "2026-12-22T07:00:00.000Z",
      place: "Aldi",
    };
    await saveTasks(old, [task]);
    old.close();

    const db = await openDatabase(DATABASE_VERSION, name);
    openDbs.push(db);
    expect(db.version).toBe(12);
    expect(db.objectStoreNames.contains(locationStore)).toBe(true);
    expect(await loadTasks(db)).toEqual([task]);

    const placeState = {
      places: [
        {
          id: "aldi-1",
          name: "Aldi",
          branch: "Central",
          lat: 52.52,
          lng: 13.405,
          radiusMeters: 150,
          createdAt: "2026-12-22T08:00:00.000Z",
        },
      ],
      visitStates: {},
      taskAlerts: {},
      history: [],
      permission: "granted" as const,
      backgroundPermission: "unknown" as const,
    };
    await saveLocationData(db, placeState);
    expect(await loadLocationData(db)).toEqual(placeState);
  });

  it("upgrades an older v1 database straight to v9 without losing tasks or projects", async () => {
    const name = `daybook-v1-upgrade-${Math.random().toString(36).slice(2)}`;
    const old = await openDatabase(1, name);
    const task = {
      id: "t-v1",
      kind: "task" as const,
      title: "Keep from v1",
      minutes: 25,
      priority: 3,
      dependsOn: [],
      done: false,
      createdAt: "2026-01-10T09:00:00.000Z",
    };
    const project = { id: "p-v1", name: "Career" };
    await saveTasks(old, [task]);
    await new Promise<void>((resolve, reject) => {
      const tx = old.transaction("projects", "readwrite");
      tx.objectStore("projects").put(project);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    old.close();

    const upgraded = await openDatabase(DATABASE_VERSION, name);
    openDbs.push(upgraded);
    expect(upgraded.version).toBe(12);
    for (const storeName of [
      "tasks",
      "projects",
      "events",
      "settings",
      "habits",
      "reminders",
      "jobs",
      "sync",
      "locations",
      "learn",
      "money",
    ]) {
      expect(upgraded.objectStoreNames.contains(storeName)).toBe(true);
    }
    expect(await loadTasks(upgraded)).toEqual([task]);
    expect(await loadSettings(upgraded)).toEqual(defaultSettings);
    expect(await loadLocationData(upgraded)).toEqual(emptyLocationDataState());
  });

  it("upgrades v9 to v10 preserving jobs and storing validated sheetMappings", async () => {
    const name = `daybook-v9-v10-${Math.random().toString(36).slice(2)}`;
    const old = await openDatabase(9, name);
    const job = {
      id: "j-v9",
      kind: "career" as const,
      company: "Alpen Tech",
      role: "Engineer",
      stage: "applied" as const,
      history: [{ stage: "applied" as const, at: "2026-12-01T09:00:00.000Z" }],
    };
    await saveJobs(old, [job]);
    old.close();

    const upgraded = await openDatabase(DATABASE_VERSION, name);
    openDbs.push(upgraded);
    expect(upgraded.version).toBe(12);
    expect(await loadJobs(upgraded)).toEqual([job]);
    const mapping = {
      id: "map-1",
      label: "Career applications (a)",
      kind: "career" as const,
      layout: "career-applied" as const,
      headerSignature: "#|company|role",
      columns: { "#": "rowNumber" as const, Company: "company" as const, Role: "role" as const },
      updatedAt: "2026-12-22T09:00:00.000Z",
    };
    await saveSettings(upgraded, { ...defaultSettings, sheetMappings: [mapping] });
    const loaded = await loadSettings(upgraded);
    expect(loaded.sheetMappings).toEqual([mapping]);
  });

  it("upgrades v10 to v11 creating the learn store and preserving jobs", async () => {
    const name = `daybook-v10-v11-${Math.random().toString(36).slice(2)}`;
    const old = await openDatabase(10, name);
    const job = {
      id: "j-v10",
      kind: "career" as const,
      company: "Nordstern GmbH",
      role: "Analyst",
      stage: "saved" as const,
      gaps: "SQL",
      history: [{ stage: "saved" as const, at: "2026-12-20T09:00:00.000Z" }],
    };
    await saveJobs(old, [job]);
    old.close();

    const upgraded = await openDatabase(DATABASE_VERSION, name);
    openDbs.push(upgraded);
    expect(upgraded.version).toBe(12);
    expect(upgraded.objectStoreNames.contains("learn")).toBe(true);
    expect(upgraded.objectStoreNames.contains("money")).toBe(true);
    expect(await loadJobs(upgraded)).toEqual([job]);
  });

  it("upgrades v11 to v12 creating the money store and preserving jobs", async () => {
    const name = `daybook-v11-v12-${Math.random().toString(36).slice(2)}`;
    const old = await openDatabase(11, name);
    const job = {
      id: "j-v11",
      kind: "career" as const,
      company: "Nordstern GmbH",
      role: "Engineer",
      stage: "saved" as const,
      history: [{ stage: "saved" as const, at: "2026-12-21T09:00:00.000Z" }],
    };
    await saveJobs(old, [job]);
    old.close();

    const upgraded = await openDatabase(DATABASE_VERSION, name);
    openDbs.push(upgraded);
    expect(upgraded.version).toBe(12);
    expect(upgraded.objectStoreNames.contains("money")).toBe(true);
    expect(await loadJobs(upgraded)).toEqual([job]);
  });
});
