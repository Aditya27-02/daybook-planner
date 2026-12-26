import type {
  Energy,
  Task,
  Event,
  Habit,
  Reminder,
  Job,
  Hlc,
  SyncEntity,
} from "@daybook/core";
import {
  emptyLearning,
  emptyLearnState,
  emptyLocationDataState,
  emptyMoneyState,
  isValidLearningState,
  isValidLearnState,
  upgradeLearnState,
  isValidLocationDataState,
  isValidMoneyState,
  isValidSheetMapping,
  isValidWatchHealthSnapshot,
  resetLearning,
  type LearningState,
  type LearnState,
  type LocationDataState,
  type MoneyState,
  type SheetMapping,
  type WatchHealthSnapshot,
} from "@daybook/core";

export const databaseName = "daybook-local";
export const taskStore = "tasks";
export const projectStore = "projects";
export const eventStore = "events";
export const settingsStore = "settings";
export const habitStore = "habits";
export const reminderStore = "reminders";
export const jobStore = "jobs";
export const syncStore = "sync";
export const locationStore = "locations";
export const learnStore = "learn";
export const moneyStore = "money";
export const legacyKey = "daybook.tasks.v1";
export const legacyImportedKey = "daybook.legacy-imported";
export const DATABASE_VERSION = 12;
export const allStoreNames = [
  taskStore,
  projectStore,
  eventStore,
  settingsStore,
  habitStore,
  reminderStore,
  jobStore,
] as const;

export function formatStorageError(reason: unknown, fallback: string): string {
  const name =
    reason && typeof reason === "object" && "name" in reason
      ? String((reason as { name: unknown }).name)
      : "";
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return (
      "Device storage is full. Export a backup, remove old data or free " +
      "space on your device, then try again."
    );
  }
  return reason instanceof Error ? reason.message : fallback;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const VALID_JOB_KEYS = new Set(["career", "casual", "phd"]);

function isClockTimeString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

function isValidHourRange(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const { start, end } = value;
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    (start as number) >= 0 &&
    (start as number) <= 23 &&
    (end as number) >= 1 &&
    (end as number) <= 24 &&
    (start as number) < (end as number)
  );
}

function normalizeSettingsRecord(saved: unknown): DaybookSettings {
  const damagedError =
    "Saved settings look damaged. Restore a backup or save settings again.";
  if (saved !== undefined && !isPlainRecord(saved)) {
    throw new Error(damagedError);
  }
  const record = saved as Record<string, unknown> | undefined;
  let cleaned: Record<string, unknown> | undefined;
  if (record) {
    for (const key of ["usualBed", "usualWake", "actualBed", "actualWake"]) {
      if (record[key] !== undefined && !isClockTimeString(record[key])) {
        throw new Error(damagedError);
      }
    }
    if (
      (record.planningStart !== undefined &&
        (!Number.isInteger(record.planningStart) ||
          (record.planningStart as number) < 0 ||
          (record.planningStart as number) > 23)) ||
      (record.planningEnd !== undefined &&
        (!Number.isInteger(record.planningEnd) ||
          (record.planningEnd as number) < 1 ||
          (record.planningEnd as number) > 24)) ||
      (record.bufferMinutes !== undefined &&
        (!Number.isInteger(record.bufferMinutes) ||
          (record.bufferMinutes as number) < 0 ||
          (record.bufferMinutes as number) > 120))
    ) {
      throw new Error(damagedError);
    }
    const mergedStart =
      (record.planningStart as number | undefined) ??
      defaultSettings.planningStart;
    const mergedEnd =
      (record.planningEnd as number | undefined) ?? defaultSettings.planningEnd;
    if (mergedStart >= mergedEnd) {
      throw new Error(damagedError);
    }
    if (
      record.checkInDate !== undefined &&
      typeof record.checkInDate !== "string"
    ) {
      throw new Error(damagedError);
    }
    if (
      record.setupComplete !== undefined &&
      typeof record.setupComplete !== "boolean"
    ) {
      throw new Error(damagedError);
    }
    if (record.weekdayHours !== undefined) {
      if (!isPlainRecord(record.weekdayHours)) {
        throw new Error(damagedError);
      }
      for (const [dayKey, hours] of Object.entries(record.weekdayHours)) {
        if (
          !/^[0-6]$/.test(dayKey) ||
          (hours !== undefined && !isValidHourRange(hours))
        ) {
          throw new Error(damagedError);
        }
      }
    }
    if (record.bestApplicationHours !== undefined) {
      if (!isPlainRecord(record.bestApplicationHours)) {
        throw new Error(damagedError);
      }
      for (const [kind, hours] of Object.entries(record.bestApplicationHours)) {
        if (
          !VALID_JOB_KEYS.has(kind) ||
          (hours !== undefined && !isValidHourRange(hours))
        ) {
          throw new Error(damagedError);
        }
      }
    }
    if (record.applicationGoals !== undefined) {
      if (!isPlainRecord(record.applicationGoals)) {
        throw new Error(damagedError);
      }
      for (const [kind, goal] of Object.entries(record.applicationGoals)) {
        if (
          !VALID_JOB_KEYS.has(kind) ||
          (goal !== undefined &&
            (!Number.isInteger(goal) || (goal as number) < 0))
        ) {
          throw new Error(damagedError);
        }
      }
    }
    if (record.learning !== undefined && !isValidLearningState(record.learning)) {
      throw new Error(damagedError);
    }
    if (
      record.checkInSource !== undefined &&
      record.checkInSource !== "manual" &&
      record.checkInSource !== "watch"
    ) {
      throw new Error(damagedError);
    }
    if (
      record.appliedWatchSleepId !== undefined &&
      typeof record.appliedWatchSleepId !== "string"
    ) {
      throw new Error(damagedError);
    }
    if (
      record.watchHealth !== undefined &&
      !isValidWatchHealthSnapshot(record.watchHealth)
    ) {
      throw new Error(damagedError);
    }
    if (record.sheetMappings !== undefined) {
      if (
        !Array.isArray(record.sheetMappings) ||
        record.sheetMappings.length > 50 ||
        record.sheetMappings.some((entry) => !isValidSheetMapping(entry))
      ) {
        throw new Error(damagedError);
      }
    }
    const { id: _id, ...rest } = record;
    cleaned = rest;
  }
  const typed = cleaned as Partial<DaybookSettings> | undefined;
  return {
    ...defaultSettings,
    ...typed,
    learning: typed?.learning ?? resetLearning(),
    weekdayHours: isPlainRecord(cleaned?.weekdayHours)
      ? (cleaned.weekdayHours as DaybookSettings["weekdayHours"])
      : {},
  };
}

export async function readRawStoresForRecovery(
  db: IDBDatabase,
): Promise<Record<string, unknown>> {
  const present = allStoreNames.filter((name) =>
    db.objectStoreNames.contains(name),
  );
  if (present.length === 0) return {};
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...present], "readonly");
    const out: Record<string, unknown> = {};
    for (const name of present) {
      const req = tx.objectStore(name).getAll();
      req.onsuccess = () => {
        out[name] = req.result;
      };
    }
    tx.oncomplete = () => resolve(out);
    tx.onerror = () =>
      reject(
        new Error(formatStorageError(tx.error, "Could not read local data.")),
      );
    tx.onabort = () =>
      reject(
        new Error(formatStorageError(tx.error, "Recovery read was cancelled.")),
      );
  });
}

export async function readAllStoresForBackup(db: IDBDatabase): Promise<{
  tasks: Task[];
  projects: ProjectRecord[];
  events: Event[];
  habits: Habit[];
  reminders: Reminder[];
  jobs: Job[];
  settings: DaybookSettings;
}> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...allStoreNames], "readonly");
    let failed: Error | null = null;
    const results: Partial<{
      tasks: Task[];
      projects: ProjectRecord[];
      events: Event[];
      habits: Habit[];
      reminders: Reminder[];
      jobs: Job[];
      settings: DaybookSettings;
    }> = {};
    const abortWith = (reason: unknown, fallback: string) => {
      if (!failed) {
        failed =
          reason instanceof Error
            ? new Error(formatStorageError(reason, fallback))
            : new Error(fallback);
      }
      try {
        tx.abort();
      } catch {
        // Ignore if the transaction already closed.
      }
    };
    const readAll = <T>(
      storeName: (typeof allStoreNames)[number],
      assign: (value: T[]) => void,
    ) => {
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => assign(req.result as T[]);
      req.onerror = () => abortWith(req.error, `Could not read ${storeName}.`);
    };
    readAll<Task>(taskStore, (value) => {
      results.tasks = value;
    });
    readAll<ProjectRecord>(projectStore, (value) => {
      results.projects = value;
    });
    readAll<Event>(eventStore, (value) => {
      results.events = value;
    });
    readAll<Habit>(habitStore, (value) => {
      results.habits = value;
    });
    readAll<Reminder>(reminderStore, (value) => {
      results.reminders = value;
    });
    readAll<Job>(jobStore, (value) => {
      results.jobs = value;
    });
    const settingsReq = tx.objectStore(settingsStore).get("main");
    settingsReq.onsuccess = () => {
      try {
        results.settings = normalizeSettingsRecord(settingsReq.result);
      } catch (reason) {
        abortWith(reason, "Saved settings look damaged.");
      }
    };
    settingsReq.onerror = () =>
      abortWith(settingsReq.error, "Could not read settings.");
    tx.oncomplete = () => {
      if (failed) {
        reject(failed);
        return;
      }
      resolve({
        tasks: results.tasks ?? [],
        projects: results.projects ?? [],
        events: results.events ?? [],
        habits: results.habits ?? [],
        reminders: results.reminders ?? [],
        jobs: results.jobs ?? [],
        settings: results.settings ?? { ...defaultSettings, weekdayHours: {} },
      });
    };
    tx.onerror = () =>
      reject(
        failed ??
          new Error(
            formatStorageError(tx.error, "Could not read backup data."),
          ),
      );
    tx.onabort = () =>
      reject(
        failed ??
          new Error(
            formatStorageError(tx.error, "Backup read was cancelled."),
          ),
      );
  });
}

export async function replaceBackupData(
  db: IDBDatabase,
  data: {
    tasks: Task[];
    projects: ProjectRecord[];
    events: Event[];
    settings: DaybookSettings;
    habits: Habit[];
    reminders: Reminder[];
    jobs: Job[];
  },
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([...allStoreNames], "readwrite");
    try {
      const collections: [string, unknown[]][] = [
        [taskStore, data.tasks],
        [projectStore, data.projects],
        [eventStore, data.events],
        [habitStore, data.habits],
        [reminderStore, data.reminders],
        [jobStore, data.jobs],
      ];
      for (const [name, records] of collections) {
        const store = tx.objectStore(name);
        store.clear();
        records.forEach((record) => store.put(record));
      }
      const settingsObjectStore = tx.objectStore(settingsStore);
      settingsObjectStore.clear();
      settingsObjectStore.put({ ...data.settings, id: "main" });
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Transaction may already have closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(
          formatStorageError(tx.error, "Could not restore the backup."),
        ),
      );
    tx.onabort = () =>
      reject(
        new Error(
          formatStorageError(tx.error, "Backup restore was cancelled."),
        ),
      );
  });
}

export type ProjectRecord = { id: string; name: string };
export type DaybookSettings = {
  usualBed: string;
  usualWake: string;
  planningStart: number;
  planningEnd: number;
  bufferMinutes: number;
  checkInDate?: string;
  checkInSource?: "manual" | "watch";
  appliedWatchSleepId?: string;
  actualBed?: string;
  actualWake?: string;
  watchHealth?: WatchHealthSnapshot;
  weekdayHours?: Partial<Record<number, { start: number; end: number }>>;
  setupComplete?: boolean;
  bestApplicationHours?: Partial<
    Record<"career" | "casual" | "phd", { start: number; end: number }>
  >;
  applicationGoals?: Partial<Record<"career" | "casual" | "phd", number>>;
  learning?: LearningState;
  sheetMappings?: SheetMapping[];
};
export const defaultSettings: DaybookSettings = {
  usualBed: "23:00",
  usualWake: "07:00",
  planningStart: 8,
  planningEnd: 21,
  bufferMinutes: 10,
  weekdayHours: {},
  learning: emptyLearning,
};
export type Migration = { version: number; up: (db: IDBDatabase) => void };

export const migrations: Migration[] = [
  {
    version: 1,
    up(db) {
      if (!db.objectStoreNames.contains(taskStore))
        db.createObjectStore(taskStore, { keyPath: "id" });
      if (!db.objectStoreNames.contains(projectStore))
        db.createObjectStore(projectStore, { keyPath: "id" });
    },
  },
  {
    version: 2,
    up(db) {
      if (!db.objectStoreNames.contains(eventStore))
        db.createObjectStore(eventStore, { keyPath: "id" });
      if (!db.objectStoreNames.contains(settingsStore))
        db.createObjectStore(settingsStore, { keyPath: "id" });
    },
  },
  { version: 3, up() {} },
  {
    version: 4,
    up(db) {
      if (!db.objectStoreNames.contains(habitStore))
        db.createObjectStore(habitStore, { keyPath: "id" });
      if (!db.objectStoreNames.contains(reminderStore))
        db.createObjectStore(reminderStore, { keyPath: "id" });
    },
  },
  {
      version: 5,
    up(db) {
      if (!db.objectStoreNames.contains(jobStore))
        db.createObjectStore(jobStore, { keyPath: "id" });
    },
  },
  { version: 6, up() {} },
  {
    version: 7,
    up(db) {
      if (!db.objectStoreNames.contains(syncStore))
        db.createObjectStore(syncStore, { keyPath: "id" });
    },
  },
  { version: 8, up() {} },
  {
    version: 9,
    up(db) {
      if (!db.objectStoreNames.contains(locationStore))
        db.createObjectStore(locationStore, { keyPath: "id" });
    },
  },
  { version: 10, up() {} },
  {
    version: 11,
    up(db) {
      if (!db.objectStoreNames.contains(learnStore))
        db.createObjectStore(learnStore, { keyPath: "id" });
    },
  },
  {
    version: 12,
    up(db) {
      if (!db.objectStoreNames.contains(moneyStore))
        db.createObjectStore(moneyStore, { keyPath: "id" });
    },
  },
];

export async function loadMoneyState(db: IDBDatabase): Promise<MoneyState> {
  if (!db.objectStoreNames.contains(moneyStore)) {
    return emptyMoneyState();
  }
  const saved = (await request(
    db.transaction(moneyStore, "readonly").objectStore(moneyStore).get("main"),
  )) as unknown;
  if (saved === undefined) return emptyMoneyState();
  if (!isPlainRecord(saved)) {
    throw new Error("Saved Money data looks damaged.");
  }
  const { id: _id, ...rest } = saved;
  if (!isValidMoneyState(rest)) {
    throw new Error("Saved Money data looks damaged.");
  }
  return rest;
}

export async function saveMoneyState(
  db: IDBDatabase,
  state: MoneyState,
): Promise<void> {
  if (!isValidMoneyState(state)) {
    throw new Error("Money data is invalid and was not saved.");
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(moneyStore, "readwrite");
    try {
      tx.objectStore(moneyStore).put({ ...state, id: "main" });
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(formatStorageError(tx.error, "Could not save Money data.")),
      );
    tx.onabort = () =>
      reject(
        new Error(formatStorageError(tx.error, "Money save was cancelled.")),
      );
  });
}

export async function clearMoneyState(db: IDBDatabase): Promise<void> {
  if (!db.objectStoreNames.contains(moneyStore)) return;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(moneyStore, "readwrite");
    try {
      tx.objectStore(moneyStore).clear();
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(formatStorageError(tx.error, "Could not delete Money data.")),
      );
    tx.onabort = () =>
      reject(
        new Error(formatStorageError(tx.error, "Money delete was cancelled.")),
      );
  });
}

export async function loadLearnState(db: IDBDatabase): Promise<LearnState> {
  if (!db.objectStoreNames.contains(learnStore)) {
    return emptyLearnState();
  }
  const saved = (await request(
    db.transaction(learnStore, "readonly").objectStore(learnStore).get("main"),
  )) as unknown;
  if (saved === undefined) return emptyLearnState();
  if (!isPlainRecord(saved)) {
    throw new Error("Saved Learn feed state looks damaged.");
  }
  const { id: _id, ...rest } = saved;
  if (!isValidLearnState(rest)) {
    throw new Error("Saved Learn feed state looks damaged.");
  }
  return upgradeLearnState(rest);
}

export async function saveLearnState(
  db: IDBDatabase,
  state: LearnState,
): Promise<void> {
  if (!isValidLearnState(state)) {
    throw new Error("Learn feed state is invalid and was not saved.");
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(learnStore, "readwrite");
    try {
      tx.objectStore(learnStore).put({ ...state, id: "main" });
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(formatStorageError(tx.error, "Could not save Learn state.")),
      );
    tx.onabort = () =>
      reject(
        new Error(formatStorageError(tx.error, "Learn save was cancelled.")),
      );
  });
}

export async function loadLocationData(
  db: IDBDatabase,
): Promise<LocationDataState> {
  if (!db.objectStoreNames.contains(locationStore)) {
    return emptyLocationDataState();
  }
  const saved = (await request(
    db
      .transaction(locationStore, "readonly")
      .objectStore(locationStore)
      .get("main"),
  )) as unknown;
  if (saved === undefined) return emptyLocationDataState();
  if (!isPlainRecord(saved)) {
    throw new Error("Saved location data looks damaged.");
  }
  const { id: _id, ...rest } = saved;
  if (!isValidLocationDataState(rest)) {
    throw new Error("Saved location data looks damaged.");
  }
  return rest;
}

export async function saveLocationData(
  db: IDBDatabase,
  data: LocationDataState,
): Promise<void> {
  if (!isValidLocationDataState(data)) {
    throw new Error("Location data is invalid and was not saved.");
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(locationStore, "readwrite");
    try {
      tx.objectStore(locationStore).put({ ...data, id: "main" });
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(
          formatStorageError(tx.error, "Could not save location data."),
        ),
      );
    tx.onabort = () =>
      reject(
        new Error(
          formatStorageError(tx.error, "Location save was cancelled."),
        ),
      );
  });
}

export type SyncMetaRecord = {
  id: "meta";
  serverUrl: string;
  vaultId: string;
  deviceId: string;
  deviceToken: string;
  keyBase64: string;
  deviceLabel: string;
  lastPullSeq: number;
  initialized: boolean;
  hlc: Hlc;
  lastSyncAt?: string;
  lastError?: string;
  revoked?: boolean;
};

export type SyncEntityCacheRecord = {
  id: string;
  entity: SyncEntity;
  dirty: boolean;
  dirtyOpId: string | null;
};

export async function loadSyncMeta(
  db: IDBDatabase,
): Promise<SyncMetaRecord | null> {
  const result = (await request(
    db.transaction(syncStore, "readonly").objectStore(syncStore).get("meta"),
  )) as SyncMetaRecord | undefined;
  return result ?? null;
}

export async function saveSyncMeta(
  db: IDBDatabase,
  meta: SyncMetaRecord,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(syncStore, "readwrite");
    try {
      tx.objectStore(syncStore).put(meta);
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(formatStorageError(tx.error, "Could not save sync settings")),
      );
    tx.onabort = () =>
      reject(
        new Error(formatStorageError(tx.error, "Sync settings save cancelled")),
      );
  });
}

export async function loadSyncEntityCache(
  db: IDBDatabase,
): Promise<SyncEntityCacheRecord[]> {
  const all = (await request(
    db.transaction(syncStore, "readonly").objectStore(syncStore).getAll(),
  )) as (SyncMetaRecord | SyncEntityCacheRecord)[];
  return all.filter(
    (entry): entry is SyncEntityCacheRecord =>
      entry.id !== "meta" && "entity" in entry,
  );
}

export async function saveSyncEntityCache(
  db: IDBDatabase,
  records: SyncEntityCacheRecord[],
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(syncStore, "readwrite");
    const store = tx.objectStore(syncStore);
    try {
      for (const record of records) {
        store.put(record);
      }
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(formatStorageError(tx.error, "Could not save sync state")),
      );
    tx.onabort = () =>
      reject(
        new Error(formatStorageError(tx.error, "Sync state save cancelled")),
      );
  });
}

export async function clearSyncStore(db: IDBDatabase): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(syncStore, "readwrite");
    try {
      tx.objectStore(syncStore).clear();
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(formatStorageError(tx.error, "Could not clear sync state")),
      );
    tx.onabort = () =>
      reject(
        new Error(formatStorageError(tx.error, "Sync clear was cancelled")),
      );
  });
}

export async function loadJobs(db: IDBDatabase): Promise<Job[]> {
  return request(
    db.transaction(jobStore, "readonly").objectStore(jobStore).getAll(),
  );
}
export async function saveJobs(db: IDBDatabase, jobs: Job[]): Promise<void> {
  await saveRecords(db, jobStore, jobs, "Could not save jobs");
}

export async function saveJobWithSideEffects(
  db: IDBDatabase,
  change: { jobs: Job[]; tasks?: Task[]; events?: Event[] },
): Promise<void> {
  const storeNames = [jobStore];
  if (change.tasks) storeNames.push(taskStore);
  if (change.events) storeNames.push(eventStore);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeNames, "readwrite");
    const replace = <T>(name: string, records: T[]) => {
      const store = tx.objectStore(name);
      store.clear();
      records.forEach((record) => store.put(record));
    };
    try {
      replace(jobStore, change.jobs);
      if (change.tasks) replace(taskStore, change.tasks);
      if (change.events) replace(eventStore, change.events);
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if the transaction already closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error("Could not save job changes"));
    tx.onabort = () =>
      reject(tx.error ?? new Error("Job changes were cancelled"));
  });
}

export async function loadHabits(db: IDBDatabase): Promise<Habit[]> {
  return request(
    db.transaction(habitStore, "readonly").objectStore(habitStore).getAll(),
  );
}
export async function saveHabits(
  db: IDBDatabase,
  habits: Habit[],
): Promise<void> {
  await saveRecords(db, habitStore, habits, "Could not save habits");
}
export async function loadReminders(db: IDBDatabase): Promise<Reminder[]> {
  return request(
    db
      .transaction(reminderStore, "readonly")
      .objectStore(reminderStore)
      .getAll(),
  );
}
export async function saveReminders(
  db: IDBDatabase,
  reminders: Reminder[],
): Promise<void> {
  await saveRecords(db, reminderStore, reminders, "Could not save reminders");
}
async function saveRecords<T>(
  db: IDBDatabase,
  storeName: string,
  records: T[],
  message: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite"),
      store = tx.objectStore(storeName);
    try {
      store.clear();
      records.forEach((record) => store.put(record));
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if the transaction already closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error(formatStorageError(tx.error, message)));
    tx.onabort = () => reject(new Error(formatStorageError(tx.error, message)));
  });
}

export async function loadEvents(db: IDBDatabase): Promise<Event[]> {
  return request(
    db.transaction(eventStore, "readonly").objectStore(eventStore).getAll(),
  );
}
export async function saveEvents(
  db: IDBDatabase,
  events: Event[],
): Promise<void> {
  await saveRecords(db, eventStore, events, "Could not save events");
}
export async function loadSettings(db: IDBDatabase): Promise<DaybookSettings> {
  const tx = db.transaction(settingsStore, "readonly");
  const saved = (await request(tx.objectStore(settingsStore).get("main"))) as
    | unknown
    | undefined;
  return normalizeSettingsRecord(saved);
}
export async function saveSettings(
  db: IDBDatabase,
  settings: DaybookSettings,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(settingsStore, "readwrite");
    try {
      tx.objectStore(settingsStore).put({ ...settings, id: "main" });
    } catch (reason) {
      try {
        tx.abort();
      } catch {
        // Ignore if the transaction already closed.
      }
      reject(reason);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(formatStorageError(tx.error, "Could not save settings")),
      );
    tx.onabort = () =>
      reject(
        new Error(
          formatStorageError(tx.error, "Settings save was cancelled"),
        ),
      );
  });
}

export function applyMigrations(
  db: IDBDatabase,
  oldVersion: number,
  targetVersion = DATABASE_VERSION,
  list: Migration[] = migrations,
): void {
  const ordered = [...list].sort((a, b) => a.version - b.version);
  for (const migration of ordered) {
    if (migration.version > oldVersion && migration.version <= targetVersion) {
      migration.up(db);
    }
  }
}

function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () =>
      reject(value.error ?? new Error("Database request failed"));
  });
}

function isEnergy(value: unknown): value is Energy {
  return value === "low" || value === "medium" || value === "high";
}

function normalizeLegacyTask(item: unknown): Task {
  if (!item || typeof item !== "object")
    throw new Error("Older task data is invalid; it was left untouched.");
  const record = item as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    !record.id.trim() ||
    typeof record.title !== "string" ||
    !record.title.trim()
  ) {
    throw new Error("Older task data is invalid; it was left untouched.");
  }
  const minutes = record.minutes === undefined ? 30 : Number(record.minutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
    throw new Error("Older task data is invalid; it was left untouched.");
  }
  const priority = record.priority === undefined ? 2 : Number(record.priority);
  if (!Number.isInteger(priority) || priority < 1 || priority > 4) {
    throw new Error("Older task data is invalid; it was left untouched.");
  }
  if (record.dependsOn !== undefined && !Array.isArray(record.dependsOn)) {
    throw new Error("Older task data is invalid; it was left untouched.");
  }
  const dependsOn = (record.dependsOn ?? []).filter(
    (dep): dep is string => typeof dep === "string" && dep.trim().length > 0,
  );
  const done = record.done === undefined ? false : Boolean(record.done);
  const createdAt =
    typeof record.createdAt === "string" &&
    Number.isFinite(new Date(record.createdAt).getTime())
      ? record.createdAt
      : new Date().toISOString();
  const task: Task = {
    id: record.id.trim(),
    kind: "task",
    title: record.title.trim(),
    minutes: Math.round(minutes),
    priority,
    dependsOn,
    done,
    createdAt,
  };
  if (
    typeof record.deadline === "string" &&
    Number.isFinite(new Date(record.deadline).getTime())
  ) {
    task.deadline = new Date(record.deadline).toISOString();
  }
  if (isEnergy(record.energy)) task.energy = record.energy;
  if (typeof record.place === "string" && record.place.trim())
    task.place = record.place.trim();
  if (typeof record.projectId === "string" && record.projectId.trim())
    task.projectId = record.projectId.trim();
  if (typeof record.areaId === "string" && record.areaId.trim())
    task.areaId = record.areaId.trim();
  if (typeof record.locked === "boolean") task.locked = record.locked;
  if (typeof record.recurrence === "string" && record.recurrence.trim())
    task.recurrence = record.recurrence.trim();
  if (Array.isArray(record.excludedOccurrences))
    task.excludedOccurrences = record.excludedOccurrences.filter(
      (key): key is string => typeof key === "string",
    );
  if (Array.isArray(record.completedOccurrences))
    task.completedOccurrences = record.completedOccurrences.filter(
      (key): key is string => typeof key === "string",
    );
  if (
    record.occurrenceOverrides &&
    typeof record.occurrenceOverrides === "object" &&
    !Array.isArray(record.occurrenceOverrides)
  ) {
    task.occurrenceOverrides =
      record.occurrenceOverrides as Task["occurrenceOverrides"];
  }
  if (Array.isArray(record.occurrenceOverrideFrom)) {
    const valid = record.occurrenceOverrideFrom.filter(
      (entry): entry is { key: string; changes: Record<string, unknown> } =>
        Boolean(entry) &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        typeof (entry as Record<string, unknown>).key === "string" &&
        Boolean((entry as Record<string, unknown>).changes) &&
        typeof (entry as Record<string, unknown>).changes === "object" &&
        !Array.isArray((entry as Record<string, unknown>).changes),
    );
    if (valid.length > 0) {
      task.occurrenceOverrideFrom = valid as Task["occurrenceOverrideFrom"];
    }
  }
  if (typeof record.fixedStart === "string")
    task.fixedStart = record.fixedStart;
  if (typeof record.fixedEnd === "string") task.fixedEnd = record.fixedEnd;
  if (Array.isArray(record.history)) task.history = record.history;
  return task;
}

function readLegacyRaw(): { imported: boolean; raw: string | null } {
  try {
    return {
      imported: localStorage.getItem(legacyImportedKey) === "yes",
      raw: localStorage.getItem(legacyKey),
    };
  } catch {
    throw new Error("Could not read older local storage data.");
  }
}

function markLegacyImported(): void {
  try {
    localStorage.setItem(legacyImportedKey, "yes");
  } catch {
    // Ignore flag write failures after IndexedDB already saved the data.
  }
}

export function openDatabase(
  version = DATABASE_VERSION,
  name = databaseName,
): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(
      new Error("Local database storage is not available in this browser."),
    );
  }
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(name, version);
    opening.onupgradeneeded = (event) => {
      applyMigrations(opening.result, event.oldVersion, version);
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () =>
      reject(opening.error ?? new Error("Could not open local database"));
    opening.onblocked = () =>
      reject(new Error("Close another Daybook tab and reload."));
  });
}

export async function loadTasks(db: IDBDatabase): Promise<Task[]> {
  const tx = db.transaction(taskStore, "readonly");
  const stored = (await request(tx.objectStore(taskStore).getAll())) as Task[];
  if (stored.length) return stored;
  const legacy = readLegacyRaw();
  if (legacy.imported) return stored;
  if (!legacy.raw) {
    markLegacyImported();
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(legacy.raw);
  } catch {
    throw new Error("Older task data is invalid; it was left untouched.");
  }
  if (!Array.isArray(parsed))
    throw new Error("Older task data is invalid; it was left untouched.");
  const byId = new Map<string, Task>();
  for (const item of parsed) {
    const task = normalizeLegacyTask(item);
    byId.set(task.id, task);
  }
  const tasks = [...byId.values()];
  await saveTasks(db, tasks);
  markLegacyImported();
  return tasks;
}

export async function saveTasks(db: IDBDatabase, tasks: Task[]): Promise<void> {
  await saveRecords(db, taskStore, tasks, "Could not save tasks");
}

export async function loadProjects(db: IDBDatabase): Promise<ProjectRecord[]> {
  const tx = db.transaction(projectStore, "readonly");
  return request(tx.objectStore(projectStore).getAll());
}

export async function saveProjects(
  db: IDBDatabase,
  projects: ProjectRecord[],
): Promise<void> {
  await saveRecords(db, projectStore, projects, "Could not save projects");
}
