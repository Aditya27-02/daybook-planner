import {
  buildLocalAiPrompt,
  filterRemindersForReschedule,
  findBranchesByName,
  formatIsoDateParts,
  getLocalDateParts,
  isValidWatchHealthSnapshot,
  LIGHTS_NOTIFICATION_TITLE,
  planAndroidNotificationAlarm,
  reminderAlarmId,
  selectPromptExamples,
  tripCheckTimes,
  type ChatMemory,
  type ChatModel,
  type ChatModelCallContext,
  type EmailAuthErrorCode,
  type EmailConnectionStatus,
  type EmailMessage,
  type RawEmail,
  type GeoPoint,
  type LocalAiModelSpec,
  type LocalAiModelState,
  type LocationPermissionState,
  type Reminder,
  type SavedPlace,
  type SavedTrip,
  type ScheduledAlarmPlan,
  type SoundState,
  type Task,
  type WatchHealthSnapshot,
  type WatchPermissionState,
} from "@daybook/core";
import type { NotificationAdapter } from "./notifications.js";
import { connectionsUrl } from "./outing-client.js";

export type HealthConnectAvailability = {
  status: "available" | "unavailable" | "update_required";
  backgroundReadAvailable: boolean;
};

export type KeystoreStatus = {
  ready: boolean;
  backupExcluded: boolean;
  alias: string;
};

export type NativeLlmStatus = {
  available: boolean;
  modelInstalled: boolean;
  modelName: string | null;
  modelSizeMb: number | null;
  backend: string;
};

export type DaybookNativeBridge = {
  checkHealthConnectAvailability(): Promise<HealthConnectAvailability>;
  getHealthPermissions(): Promise<{
    granted: string[];
    permission: WatchPermissionState;
  }>;
  requestHealthPermissions(): Promise<{
    granted: string[];
    permission: WatchPermissionState;
  }>;
  readWatchHealth(options?: {
    changesTokens?: Record<string, string>;
    sinceIso?: string;
  }): Promise<WatchHealthSnapshot>;
  checkExactAlarmPermission(): Promise<{ canScheduleExact: boolean }>;
  openExactAlarmSettings(): Promise<{ opened: boolean }>;
  scheduleNotification(
    plan: ScheduledAlarmPlan,
  ): Promise<{ scheduled: boolean; mode: "exact" | "inexact" }>;
  cancelNotification(options: { id: number }): Promise<{ cancelled: boolean }>;
  syncScheduledReminders(options: {
    reminders: {
      id: number;
      title: string;
      triggerAtMs: number;
      kind?: "lights" | "leave" | "trip";
      payload?: string;
    }[];
  }): Promise<{ scheduledCount: number; mode: "exact" | "inexact" }>;
  requestNotificationPermission?(options?: {
    openSettings?: boolean;
  }): Promise<{ permission: "granted" | "denied" }>;
  showReminder?(options: {
    id: number;
    title: string;
    kind?: "leave";
  }): Promise<{ shown: boolean }>;
  getSoundState?(): Promise<SoundState>;
  openAlarmClock?(options: { hour: number; minute: number; label: string }): Promise<{ opened: boolean }>;
  getKeystoreStatus(): Promise<KeystoreStatus>;
  getLlmStatus(): Promise<NativeLlmStatus>;
  parseWithLlm(options: {
    prompt?: string;
    /** Your own instructions; without them the phone sorts one chat message. */
    system?: string;
    maxTokens?: number;
    patient?: boolean;
    /** Name under which "aiText" events report the answer so far. */
    stream?: string;
    todayIso?: string;
    timeZone?: string;
    text: string;
    memory: ChatMemory;
    tasks: { id: string; title: string; done: boolean; locked?: boolean }[];
  }): Promise<{ output: string; backend?: string; loadMs?: number; answerMs?: number }>;
  addListener?(name: "aiText", heard: (event: { id: string; text: string }) => void): Promise<{ remove(): Promise<void> }>;
  getLocalAiState?(): Promise<LocalAiModelState>;
  startModelDownload?(options: {
    /** Full details, so a new model never needs new Android code. */
    spec: LocalAiModelSpec;
    wifiOnly: boolean;
  }): Promise<LocalAiModelState>;
  pauseModelDownload?(): Promise<LocalAiModelState>;
  resumeModelDownload?(options?: {
    wifiOnly?: boolean;
  }): Promise<LocalAiModelState>;
  cancelModelDownload?(): Promise<LocalAiModelState>;
  useLocalModel?(options: { fileName: string }): Promise<LocalAiModelState>;
  removeLocalModel?(options?: { fileName?: string }): Promise<LocalAiModelState>;
  pickLocalModelFile?(options?: { catalog: readonly LocalAiModelSpec[] }): Promise<LocalAiModelState>;
  setChatOpen?(options: { open: boolean }): Promise<{ ok: boolean }>;
  getLocationPermissions?(): Promise<{
    foreground: LocationPermissionState;
    background: LocationPermissionState;
  }>;
  requestForegroundLocation?(): Promise<{
    permission: LocationPermissionState;
  }>;
  requestBackgroundLocation?(): Promise<{
    permission: LocationPermissionState;
  }>;
  syncGeofences?(options: {
    places: (SavedPlace & { openItems?: string[] })[];
  }): Promise<{ registeredCount: number }>;
  clearGeofences?(): Promise<{ cleared: boolean }>;
  getEmailConnectionStatus?(): Promise<EmailConnectionStatus>;
  connectGoogleEmail?(): Promise<EmailConnectionStatus>;
  connectImapEmail?(options: {
    host: string;
    port: number;
    username: string;
    password: string;
  }): Promise<EmailConnectionStatus>;
  disconnectEmail?(): Promise<{ disconnected: boolean }>;
  searchEmail?(options: {
    query: string;
    maxResults?: number;
  }): Promise<
    | { ok: true; messages: (EmailMessage | RawEmail)[] }
    | { ok: false; errorCode: EmailAuthErrorCode; message?: string }
  >;
  consumeSharedText?(): Promise<{ text: string | null }>;
  sendLightsOffNotification?(options: {
    title: string;
    body: string;
    channelId: string;
  }): Promise<{ sent: boolean; signalId?: string }>;
  connectGoogleSheets?(): Promise<{
    connected: boolean;
    errorCode?:
      | "permission_denied"
      | "not_configured"
      | "auth_expired"
      | "offline"
      | "network_error";
    message?: string;
  }>;
  readGoogleSheet?(options: {
    spreadsheetId: string;
    sheetName?: string;
  }): Promise<
    | {
        ok: true;
        title: string;
        sheetNames: string[];
        selectedSheet: string;
        rows: string[][];
      }
    | {
        ok: false;
        errorCode:
          | "permission_denied"
          | "not_configured"
          | "auth_expired"
          | "offline"
          | "network_error"
          | "not_found";
        message?: string;
      }
  >;
  recognizeReceiptText?(options: {
    base64Image: string;
    mimeType: string;
  }): Promise<{ ok: true; text: string } | { ok: false; message: string }>;
  authenticateMoneyLock?(options: {
    title: string;
    subtitle: string;
  }): Promise<{
    authenticated: boolean;
    errorCode?: "cancelled" | "unavailable" | "failed";
  }>;
};

type NativeHost = Window &
  typeof globalThis & {
    daybookNative?: unknown;
    Capacitor?: {
      Plugins?: {
        DaybookNative?: unknown;
      };
      isNativePlatform?: () => boolean;
    };
  };

function isBridgeLike(value: unknown): value is DaybookNativeBridge {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as { readWatchHealth?: unknown }).readWatchHealth ===
      "function" &&
    typeof (value as { requestHealthPermissions?: unknown })
      .requestHealthPermissions === "function"
  );
}

/** Returns the native Android bridge (Capacitor plugin or injected test fake)
 *  only on Android. iPhone never exposes Health Connect or native alarms. */
export function getDaybookNativeBridge(
  userAgent: string,
  browser: Window & typeof globalThis,
): DaybookNativeBridge | undefined {
  if (!/Android/i.test(userAgent)) return undefined;
  const host = browser as NativeHost;
  if (isBridgeLike(host.daybookNative)) return host.daybookNative;
  const capPlugin = host.Capacitor?.Plugins?.DaybookNative;
  if (isBridgeLike(capPlugin)) return capPlugin;
  return undefined;
}

export async function safeReadWatchHealth(
  bridge: DaybookNativeBridge,
  options?: { changesTokens?: Record<string, string>; sinceIso?: string },
): Promise<WatchHealthSnapshot> {
  const raw = await bridge.readWatchHealth(options);
  if (!isValidWatchHealthSnapshot(raw)) {
    throw new Error(
      "Watch health response was invalid and was ignored to protect your data.",
    );
  }
  return raw;
}

/** Reminders to set off use the alarm sound, so silent mode does not hide them. */
export const isLeaveReminder = (title: string) => /^(?:in 2 minutes: )?leave (?:now:|for )|^wake up$/i.test(title);

/** Lets the phone look a planned train up again shortly before you leave. */
export function tripAlarms(
  trips: Record<string, SavedTrip>,
  tasks: Task[],
  nowMs: number,
  ring: boolean,
): { id: number; title: string; triggerAtMs: number; kind: "trip"; payload: string }[] {
  return tasks.flatMap((task) => {
    const trip = Object.hasOwn(trips, task.id) ? trips[task.id] : undefined;
    if (task.done || !trip?.chosen?.line || !trip.chosen.scheduled) return [];
    const { chosen, from, to } = trip;
    const leaveAt = task.fixedStart ?? chosen.leaveAt;
    if (Date.parse(leaveAt) > Date.parse(chosen.scheduled)) return [];
    const times = tripCheckTimes(leaveAt, nowMs);
    return times.map((at, i) => ({
      id: reminderAlarmId(`trip-${task.id}`, at),
      title: task.title,
      triggerAtMs: at,
      kind: "trip" as const,
      payload: JSON.stringify({
        url: connectionsUrl(from, to, chosen.leaveAt),
        line: chosen.line,
        scheduled: chosen.scheduled,
        ...(chosen.later ? { later: chosen.later.map(({ line, scheduled }) => ({ line, scheduled })) } : {}),
        last: i === times.length - 1,
        ring,
      }),
    }));
  });
}

/** Syncs future un-notified reminders into native Android AlarmManager +
 *  boot-reschedule storage. Safe no-op on iPhone or plain browser. */
export async function syncRemindersToAndroid(
  bridge: DaybookNativeBridge | undefined,
  reminders: Reminder[],
  nowMs: number,
  lightsAtMs: number[] = [],
  tripChecks: ReturnType<typeof tripAlarms> = [],
  ringLeave = false,
): Promise<{ scheduledCount: number; mode: "exact" | "inexact" } | null> {
  if (!bridge || typeof bridge.syncScheduledReminders !== "function") {
    return null;
  }
  const upcoming = filterRemindersForReschedule(reminders, nowMs).map((item) =>
    ringLeave && isLeaveReminder(item.title) ? { ...item, kind: "leave" as const } : item,
  );
  const lights = lightsAtMs
    .filter((at) => at > nowMs)
    .map((at) => ({
      id: reminderAlarmId("lights", at),
      title: LIGHTS_NOTIFICATION_TITLE,
      triggerAtMs: at,
      kind: "lights" as const,
    }));
  return bridge.syncScheduledReminders({ reminders: [...upcoming, ...lights, ...tripChecks] });
}

/** Connects Daybook's validated ChatModel seam to the native Android LLM
 *  (LiteRT-LM) when installed. Builds a bounded prompt with today's date,
 *  time zone, allowed actions JSON, up to 5 examples, and minimal open
 *  tasks only: sorting one message needs nothing else. */
export function createNativeChatModel(
  bridge: DaybookNativeBridge | undefined,
  userAgent: string,
  getTasks: () => Task[] = () => [],
  getTimeZone: () => string = () =>
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
): ChatModel | undefined {
  if (!/Android/i.test(userAgent) || !bridge) return undefined;
  if (typeof bridge.parseWithLlm !== "function") return undefined;
  return {
    async parse(
      input: string,
      examples: ChatMemory = [],
      context?: ChatModelCallContext,
    ): Promise<string> {
      // Only what is needed to recognise a task; a short prompt is a fast one.
      const minimalTasks = getTasks().filter((task) => !task.done).slice(0, 30).map((task) => ({
        id: task.id,
        title: task.title,
        done: task.done,
        ...(task.locked ? { locked: true } : {}),
      }));
      const timeZone = context?.timeZone || getTimeZone();
      const todayIso =
        context?.todayIso ||
        formatIsoDateParts(getLocalDateParts(new Date(), timeZone));
      const topExamples = selectPromptExamples(examples, input, 5);
      const prompt = buildLocalAiPrompt(input, {
        todayIso,
        nowLocal: new Intl.DateTimeFormat("en-GB", {
          timeZone,
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }).format(new Date()),
        timeZone,
        examples: topExamples,
        tasks: minimalTasks,
      });
      const res = await bridge.parseWithLlm({
        prompt,
        todayIso,
        timeZone,
        text: input,
        memory: topExamples,
        tasks: minimalTasks,
      });
      return res.output;
    },
  };
}

/** Reads current coordinates from the browser Geolocation API (foreground
 *  only). Never throws; reports denied/unavailable states explicitly. */
export function readCurrentBrowserPosition(
  browser: Window & typeof globalThis,
): Promise<
  | { ok: true; point: GeoPoint }
  | { ok: false; reason: LocationPermissionState; message: string }
> {
  const geo = browser.navigator?.geolocation;
  if (!geo || typeof geo.getCurrentPosition !== "function") {
    return Promise.resolve({
      ok: false,
      reason: "unavailable",
      message: "Location is not available in this browser.",
    });
  }
  return new Promise((resolve) => {
    try {
      geo.getCurrentPosition(
        (position) => {
          resolve({
            ok: true,
            point: {
              lat: position.coords.latitude,
              lng: position.coords.longitude,
              ...(Number.isFinite(position.coords.accuracy)
                ? { accuracyMeters: position.coords.accuracy }
                : {}),
              recordedAt: new Date(
                Number.isFinite(position.timestamp)
                  ? position.timestamp
                  : Date.now(),
              ).toISOString(),
            },
          });
        },
        (err) => {
          if (err && err.code === 1) {
            resolve({
              ok: false,
              reason: "denied",
              message:
                "Location permission was denied. Enable location in device " +
                "settings to use place reminders, or enter coordinates manually.",
            });
            return;
          }
          resolve({
            ok: false,
            reason: "unavailable",
            message:
              err?.message ||
              "Could not read your current location right now.",
          });
        },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
      );
    } catch {
      resolve({
        ok: false,
        reason: "unavailable",
        message: "Location could not be read in this browser.",
      });
    }
  });
}

/** Syncs saved place geofences to Android native plugin when available.
 *  Safe no-op on iPhone or plain browser. */
export async function syncGeofencesToAndroid(
  bridge: DaybookNativeBridge | undefined,
  places: SavedPlace[],
  tasks: Task[] = [],
): Promise<{ registeredCount: number } | null> {
  if (!bridge || typeof bridge.syncGeofences !== "function") {
    return null;
  }
  // The phone needs the shopping list itself: the app may be closed on arrival.
  return bridge.syncGeofences({
    places: places.map((place) => ({
      ...place,
      openItems: tasks
        .filter(
          (task) =>
            !task.done &&
            task.place &&
            findBranchesByName([place], task.place).length > 0,
        )
        .map((task) => task.title),
    })),
  });
}

/** Android notification adapter honoring exact-alarm fallback.
 *  iPhone never requests notification permission and never alerts. */
export function createAndroidNotificationAdapter(
  userAgent: string,
  browser: Window & typeof globalThis,
  bridge?: DaybookNativeBridge,
  ringLeave = false,
): NotificationAdapter {
  const android = /Android/i.test(userAgent);
  return {
    async requestPermission(openSettings = false) {
      if (!android) return "unsupported";
      if (bridge && typeof bridge.requestNotificationPermission === "function") {
        try {
          return (await bridge.requestNotificationPermission({ openSettings }))
            .permission;
        } catch {
          return "denied";
        }
      }
      if (!("Notification" in browser)) return bridge ? "granted" : "denied";
      try {
        return (await browser.Notification.requestPermission()) === "granted"
          ? "granted"
          : "denied";
      } catch {
        return "denied";
      }
    },
    notify(title, alarmId) {
      if (!android) return false;
      if (alarmId && bridge && typeof bridge.showReminder === "function") {
        // The phone skips it when its own alarm already rang.
        void bridge
          .showReminder({ id: alarmId, title, ...(ringLeave && isLeaveReminder(title) ? { kind: "leave" as const } : {}) })
          .catch(() => undefined);
        return true;
      }
      if (bridge && typeof bridge.scheduleNotification === "function") {
        const plan = planAndroidNotificationAlarm({
          id: Math.floor(Date.now() % 2_000_000_000) || 1,
          title,
          triggerAtMs: Date.now() + 1000,
          canScheduleExact: true,
          nowMs: Date.now(),
        });
        void bridge.scheduleNotification(plan).catch(() => {
          // Best-effort dispatch; caller also tracks notifiedAt.
        });
        return true;
      }
      if (
        !("Notification" in browser) ||
        browser.Notification.permission !== "granted"
      ) {
        return false;
      }
      try {
        new browser.Notification(title, { body: "Daybook reminder" });
        return true;
      } catch {
        return false;
      }
    },
  };
}
