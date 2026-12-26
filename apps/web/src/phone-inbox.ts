import {
  rideName,
  findMoneyDuplicate,
  makeTask,
  readSignal,
  SUGGESTED_SIGNAL_APPS,
  todayIsoDate,
  tripForSignal,
  type Event,
  type MoneyEntry,
  type MoneyKind,
  type Reminder,
  type SavedTrip,
  type SignalKind,
  type Task,
} from "@daybook/core";
import type { PhoneBridge } from "./phone-bridge.js";
import { eventStore, reminderStore, taskStore } from "./storage.js";
import { importIcs } from "./transfer.js";

const KEY = "daybook.phone.v1";
const DAY = 86_400_000;

export type AppKind = SignalKind | "other";
export type PhoneNews = {
  id: string;
  text: string;
  tasks: string[];
  events: string[];
  reminders: string[];
  /** A mail about an application, as far as its notification showed it. */
  mail?: string;
};
export type PendingPayment = {
  id: string;
  kind: MoneyKind;
  amountMinor: number;
  currency: string;
  shop: string;
  date: string;
  at: number;
  /** Something like it is already saved in Money. */
  known: boolean;
};
export type PhoneMemory = {
  apps: Record<string, { name: string; kind: AppKind }>;
  news: PhoneNews[];
  payments: PendingPayment[];
  hidden: string[];
  done: string[];
  filesSince: number;
  noHabit: string[];
};

export function readPhoneMemory(): PhoneMemory {
  const empty: PhoneMemory = {
    apps: Object.fromEntries(
      Object.entries(SUGGESTED_SIGNAL_APPS).map(([id, kind]) => [id, { name: id, kind }]),
    ),
    news: [],
    payments: [],
    hidden: [],
    done: [],
    filesSince: 0,
    noHabit: [],
  };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return saved && typeof saved === "object" ? { ...empty, ...(saved as Partial<PhoneMemory>) } : empty;
  } catch {
    return empty;
  }
}
export function savePhoneMemory(memory: PhoneMemory) {
  localStorage.setItem(KEY, JSON.stringify(memory));
}

export type Collected = {
  memory: PhoneMemory;
  tasks: Task[];
  events: Event[];
  reminders: Reminder[];
  /** Trips whose timetable should be looked up again. */
  trips: string[];
  signalIds: string[];
};

const when = (iso: string) =>
  new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Turns new notifications and downloaded calendar files into planned things. */
export async function collectFromPhone(input: {
  phone: PhoneBridge;
  memory: PhoneMemory;
  events: Event[];
  trips: Record<string, SavedTrip>;
  money: MoneyEntry[];
  now: Date;
  zone: string;
}): Promise<Collected | null> {
  const { phone, now, zone } = input;
  const nowMs = now.getTime();
  const memory: PhoneMemory = {
    ...input.memory,
    news: [...input.memory.news],
    payments: [...input.memory.payments],
    done: [...input.memory.done],
  };
  const out: Collected = { memory, tasks: [], events: [], reminders: [], trips: [], signalIds: [] };

  const { signals } = await phone.readSignals();
  for (const signal of signals) {
    out.signalIds.push(signal.id);
    if (memory.done.includes(signal.id)) continue;
    memory.done.push(signal.id);
    const kinds = Object.fromEntries(
      Object.entries(memory.apps).flatMap(([id, app]) => (app.kind === "other" ? [] : [[id, app.kind]])),
    ) as Record<string, SignalKind>;
    const reading = readSignal(signal, kinds);
    if (!reading) continue;
    const add = (text: string, more: Partial<PhoneNews> = {}) =>
      memory.news.push({ id: signal.id, text, tasks: [], events: [], reminders: [], ...more });
    if (reading.type === "trip") {
      const taskId = tripForSignal(reading, input.trips, signal.at);
      if (!taskId) continue;
      out.trips.push(taskId);
      add(
        `Your ${rideName(reading.line ?? "train")}: ${
          reading.cancelled
            ? "cancelled"
            : reading.delayMinutes !== undefined
              ? `about ${reading.delayMinutes} minutes late`
              : reading.partly
                ? "does not run everywhere today"
                : `platform ${reading.platform}`
        }, says the travel app. The timetable is being checked again.`,
      );
    } else if (reading.type === "mail") {
      const line = (value: string) => value.replace(/\s+/g, " ").slice(0, 200);
      const about = { interview: "sounds like an interview", rejected: "sounds like a rejection", applied: "confirms an application" }[reading.about];
      add(`Mail from ${line(reading.from)} ${about}: “${line(reading.subject)}”.`, { mail: `From: ${line(reading.from)}\nSubject: ${line(reading.subject)}\n\n${reading.body}` });
    } else if (reading.type === "parcel") {
      if (reading.state === "today") {
        if (nowMs - signal.at < DAY / 2) add("A parcel is arriving today.");
        continue;
      }
      const place = reading.place ?? "";
      const title = `Pick up parcel${place ? ` from ${place}` : ""}`;
      const task: Task = {
        ...makeTask(title, 20),
        ...(place ? { place } : {}),
        deadline: reading.until ?? new Date(signal.at + 6 * DAY).toISOString(),
      };
      out.tasks.push(task);
      add(`Added “${title}”, ${reading.until ? "by" : "best by"} ${when(task.deadline!)}.`, { tasks: [task.id] });
    } else {
      const { type: _type, ...payment } = reading;
      // The shop's app and the card often both report one payment.
      const twin = memory.payments.find(
        (other) =>
          other.amountMinor === payment.amountMinor &&
          other.currency === payment.currency &&
          other.kind === payment.kind &&
          Math.abs(other.at - signal.at) < 10 * 60_000,
      );
      if (twin) {
        twin.shop ||= payment.shop;
        continue;
      }
      const date = todayIsoDate(new Date(signal.at));
      memory.payments.push({
        ...payment,
        id: signal.id,
        date,
        at: signal.at,
        known: Boolean(findMoneyDuplicate(input.money, { ...payment, date })),
      });
    }
  }

  // The first look goes back a month, for files saved before this existed.
  const since = memory.filesSince || nowMs - 30 * DAY;
  const { files } = await phone.readCalendarFiles({ sinceMs: since });
  for (const file of files) {
    memory.filesSince = Math.max(memory.filesSince, file.modified);
    const id = `file:${file.name}:${file.modified}`;
    if (/^METHOD:CANCEL/im.test(file.text)) continue;
    let found: { tasks: Task[]; events: Event[] };
    try {
      found = importIcs(file.text, zone);
    } catch {
      memory.news.push({ id, text: `“${file.name}” could not be read as a calendar file.`, tasks: [], events: [], reminders: [] });
      continue;
    }
    const known = new Set(
      [...input.events, ...out.events].map((event) => `${event.title.toLowerCase()}|${Date.parse(event.start)}`),
    );
    const events = found.events.filter(
      (event) =>
        (event.recurrence || Date.parse(event.end) > nowMs) &&
        !known.has(`${event.title.toLowerCase()}|${Date.parse(event.start)}`),
    );
    // Without an end time a calendar entry is still an appointment, not a task.
    for (const task of found.tasks) {
      const start = Date.parse(task.fixedStart ?? "");
      if (!(start > nowMs || task.recurrence) || known.has(`${task.title.toLowerCase()}|${start}`)) continue;
      events.push({
        id: task.id,
        kind: "event",
        title: task.title,
        start: task.fixedStart!,
        end: new Date(start + task.minutes * 60_000).toISOString(),
        createdAt: task.createdAt,
        ...(task.recurrence ? { recurrence: task.recurrence } : {}),
      });
    }
    if (events.length === 0) continue;
    const reminders = events.flatMap((event): Reminder[] => {
      const at = Date.parse(event.start) - 60 * 60_000;
      return event.allDay || event.recurrence || at <= nowMs
        ? []
        : [{ id: crypto.randomUUID(), kind: "reminder", title: `${event.title} starts in 1 hour`, at: new Date(at).toISOString(), createdAt: now.toISOString() }];
    });
    out.events.push(...events);
    out.reminders.push(...reminders);
    const [first] = events;
    memory.news.push({
      id,
      text: `Added “${first.title}”, ${first.allDay ? new Date(first.start).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }) : when(first.start)}${events.length > 1 ? ` and ${events.length - 1} more` : ""}, from your download${reminders.length ? ", with a reminder an hour before" : ""}.`,
      tasks: [],
      events: events.map((event) => event.id),
      reminders: reminders.map((reminder) => reminder.id),
    });
  }
  if (out.signalIds.length === 0 && files.length === 0) return null;
  memory.done = memory.done.slice(-300);
  memory.news = memory.news.slice(-20);
  memory.payments = memory.payments.slice(-50);
  return out;
}

/** Adds and removes single records, so nothing else is overwritten. */
export async function changeRecords(
  db: IDBDatabase,
  add: { tasks?: Task[]; events?: Event[]; reminders?: Reminder[] },
  remove: { tasks?: string[]; events?: string[]; reminders?: string[] } = {},
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([taskStore, eventStore, reminderStore], "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("Could not save."));
    for (const [name, store] of [["tasks", taskStore], ["events", eventStore], ["reminders", reminderStore]] as const) {
      add[name]?.forEach((record) => tx.objectStore(store).put(record));
      remove[name]?.forEach((id) => tx.objectStore(store).delete(id));
    }
  });
}
