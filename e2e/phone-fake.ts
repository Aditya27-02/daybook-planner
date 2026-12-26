import type { Page } from "@playwright/test";

type TrackerFile = { id: string; name: string; base64?: string; error?: string };

export type FakePhone = {
  status: Record<string, boolean>;
  files: { name: string; modified: number; text: string }[];
  events: Record<string, unknown>[];
  signals: { id: string; app: string; title: string; text: string; at: number }[];
  signalApps: string[];
  nights: { date: string; bed: string; wake: string }[];
  backups: Record<string, string>;
  opened: string[];
  watch: Record<string, unknown> | null;
  /** The files the picker offers, and the ones linked so far. */
  tracker: { offered: TrackerFile[]; linked: TrackerFile[] };
  /** What the phone AI answers: the first entry whose key is part of its instructions. */
  ai: Record<string, string> | null;
  asked: { system: string; prompt: string }[];
  shades: Record<string, string> | null;
  /** The bend of a foldable; "broken" is a phone that cannot say. */
  fold: { axis: "vertical" | "horizontal"; start: number; end: number; half: boolean } | "broken" | null;
  widget: { placed: boolean; asked: number; open: string | null; steps: { at: number; end: number; title: string; free: boolean }[] };
  steps: { state: string; steps: number | null; readAt: number; since: number; allow: boolean; walkMinutes?: number; meters?: number; days?: { date: string; steps: number }[] } | null;
  visits: { on: boolean; stays: { lat: number; lng: number; from: number; to: number; paid?: number }[] };
};
const everything = Object.fromEntries(
  ["alerts", "exactAlarms", "locationOn", "location", "locationAlways", "battery", "calendar", "files", "notifications", "usage", "watch"].map((name) => [name, true]),
);

/** A made-up phone: its state survives a reload, like the real one's would. */
export async function fakePhone(page: Page, start: Partial<FakePhone> = {}) {
  const seed: FakePhone = {
    status: everything, files: [], events: [], signals: [], signalApps: [],
    nights: [], backups: {}, opened: [], watch: null, tracker: { offered: [], linked: [] },
    ai: null, asked: [], steps: null, shades: null, fold: null, visits: { on: false, stays: [] }, widget: { placed: true, asked: 0, open: null, steps: [] }, ...start,
  };
  seed.status = { ...everything, ...start.status };
  await page.addInitScript((first: FakePhone) => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 17; SM-S948B)", configurable: true });
    const read = (): FakePhone => JSON.parse(localStorage.getItem("fake-phone") ?? JSON.stringify(first));
    const change = (work: (phone: FakePhone) => void) => {
      const phone = read();
      work(phone);
      localStorage.setItem("fake-phone", JSON.stringify(phone));
    };
    const host = window as unknown as Record<string, unknown>;
    host.changePhone = change;
    host.readPhone = read;
    const empty = { value: null, recordedAt: null };
    host.daybookNative = {
      checkHealthConnectAvailability: async () => ({ status: "available", backgroundReadAvailable: true }),
      getHealthPermissions: async () => ({ granted: ["sleep"], permission: "granted" }),
      requestHealthPermissions: async () => ({ granted: ["sleep"], permission: "granted" }),
      readWatchHealth: async () => read().watch ?? { permission: "granted", steps: empty, heartRateBpm: empty, exerciseMinutes: empty, sleep: null, lastSyncAt: new Date().toISOString() },
      checkExactAlarmPermission: async () => ({ canScheduleExact: true }),
      openExactAlarmSettings: async () => ({ opened: true }),
      requestNotificationPermission: async () => ({ permission: "granted" }),
      scheduleNotification: async () => ({ scheduled: true, mode: "exact" }),
      cancelNotification: async () => ({ cancelled: true }),
      syncScheduledReminders: async (options: { reminders: unknown[] }) => (host.alarms = options.reminders, { scheduledCount: options.reminders.length, mode: "exact" }),
      getKeystoreStatus: async () => ({ available: true }),
      addListener: async (_name: string, heard: (event: { id: string; text: string }) => void) => { host.hearAi = heard; return { remove: async () => undefined }; },
      parseWithLlm: async ({ system = "", prompt = "", stream }: { system?: string; prompt?: string; stream?: string }) => {
        change((phone) => { phone.asked.push({ system, prompt }); });
        const found = Object.entries(read().ai ?? {}).find(([key]) => system.includes(key));
        if (!found) throw new Error("No AI here.");
        if (stream && host.slowAi) {
          (host.hearAi as (event: { id: string; text: string }) => void)({ id: "someone else", text: "Not for you" });
          (host.hearAi as (event: { id: string; text: string }) => void)({ id: stream, text: found[1].slice(0, 12) });
          await new Promise((resolve) => { host.finishAi = resolve; });
        }
        return { output: found[1] };
      },
      getLlmStatus: async () => ({ available: Boolean(read().ai), modelInstalled: Boolean(read().ai), modelName: null, modelSizeMb: null, backend: "" }),
    };
    host.daybookPhone = {
      status: async () => read().status,
      openSetting: async ({ which }: { which: string }) => {
        change((phone) => { phone.opened.push(which); phone.status[which] = true; });
        return { opened: true };
      },
      requestCalendar: async () => { change((phone) => { phone.status.calendar = true; }); return { granted: true }; },
      readCalendar: async () => ({ allowed: read().status.calendar, events: read().status.calendar ? read().events : [] }),
      readCalendarFiles: async ({ sinceMs }: { sinceMs: number }) => ({ files: read().files.filter((file) => file.modified > sinceMs) }),
      readVisits: async () => ({ on: read().visits.on, stays: read().visits.stays, photos: [], photosAllowed: true, timeline: [], timelineAt: 0 }),
      setPlaceLearning: async ({ on }: { on: boolean }) => { change((phone) => { phone.visits.on = on; }); return { on }; },
      clearVisits: async () => { change((phone) => { phone.visits.stays = []; }); return {}; },
      requestPhotoPlaces: async () => ({}),
      readPhoneSteps: async () => read().steps ?? { state: "unavailable", steps: null, readAt: Date.now(), since: 0 },
      countPhoneSteps: async () => {
        change((phone) => { if (phone.steps?.allow) Object.assign(phone.steps, { state: "on", since: Date.now(), readAt: Date.now() }); });
        return read().steps;
      },
      setWidget: async ({ steps }: { steps: FakePhone["widget"]["steps"] }) => { change((phone) => { phone.widget.steps = steps; }); return { placed: read().widget.placed }; },
      addWidget: async () => { change((phone) => { phone.widget.asked += 1; }); return { asked: true }; },
      takeOpenScreen: async () => { const screen = read().widget.open; change((phone) => { phone.widget.open = null; }); return { screen }; },
      readSignals: async () => ({ signals: read().signals }),
      clearSignals: async ({ ids }: { ids: string[] }) => change((phone) => { phone.signals = phone.signals.filter((item) => !ids.includes(item.id)); }),
      setSignalApps: async ({ apps }: { apps: string[] }) => change((phone) => { phone.signalApps = apps; }),
      listApps: async () => ({ apps: [{ id: "de.hafas.android.db", name: "DB Navigator" }, { id: "de.dhl.paket", name: "Post & DHL" }, { id: "com.paypal.android.p2pmobile", name: "PayPal" }, { id: "com.example.chat", name: "Some chat" }] }),
      getFold: async () => {
        const { fold } = read();
        if (fold === "broken") throw new Error("no answer");
        return { fold };
      },
      getColours: async () => ({ shades: read().shades }),
      readNights: async () => ({ nights: read().nights }),
      saveBackup: async ({ name, content }: { name: string; content: string }) => { change((phone) => { phone.backups[name] = content; }); return { saved: true, bytes: content.length, shared: true }; },
      listBackups: async () => ({ backups: Object.entries(read().backups).map(([name, content]) => ({ name, bytes: content.length })) }),
      readBackup: async ({ name }: { name: string }) => ({ content: read().backups[name] }),
      pickTracker: async () => { change((phone) => { phone.tracker.linked = [...phone.tracker.linked.filter((old) => !phone.tracker.offered.some((file) => file.id === old.id)), ...phone.tracker.offered]; }); return { files: read().tracker.linked }; },
      readTracker: async () => ({ files: read().tracker.linked }),
      forgetTracker: async ({ id }: { id: string }) => change((phone) => { phone.tracker.linked = phone.tracker.linked.filter((file) => file.id !== id); }),
    };
  }, seed);
}
export const phoneState = (page: Page) =>
  page.evaluate(() => (window as unknown as { readPhone(): FakePhone }).readPhone());
export const changePhone = (page: Page, change: Partial<FakePhone>) =>
  page.evaluate((next) => (window as unknown as { changePhone(work: (phone: FakePhone) => void): void }).changePhone((phone) => Object.assign(phone, next)), change);
export const openScreen = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name, exact: true }).click();
};
