export type WatchPermissionState =
  | "unknown"
  | "granted"
  | "partial"
  | "denied"
  | "unavailable";

export type WatchMetric<T> = {
  value: T | null;
  recordedAt: string | null;
  source?: string;
};

export type WatchSleepRecord = {
  id: string;
  startTime: string;
  endTime: string;
  recordedAt: string;
};

export type WatchHealthSnapshot = {
  permission: WatchPermissionState;
  steps: WatchMetric<number>;
  heartRateBpm: WatchMetric<number>;
  exerciseMinutes: WatchMetric<number>;
  sleep: WatchSleepRecord | null;
  lastSyncAt: string | null;
  lastChangesTokens?: Record<string, string>;
  error?: string;
  /** False when Samsung Health wrote nothing into Health Connect lately. */
  samsungSends?: boolean;
  /** Which apps gave Health Connect each reading in the last 30 days. */
  sources?: Partial<Record<"steps" | "sleep" | "heartRate" | "exercise", string[]>>;
};

export type WatchSleepDecision = {
  action: "replan" | "ignore";
  source?: "watch";
  actualBed?: string;
  actualWake?: string;
  dateKey?: string;
  reason: string;
};

export type WatchEnergyHint = {
  energyLevel: "low" | "normal" | "high" | "unknown";
  preferLightTasks: boolean;
  capacityHint: number;
  reason: string;
  ageLabel: string;
  stale: boolean;
};

export type ScheduledAlarmPlan = {
  id: number;
  title: string;
  triggerAtMs: number;
  mode: "exact" | "inexact";
  reason: string;
};

export const WATCH_STALE_MS = 6 * 60 * 60 * 1000;
export const WATCH_SLEEP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const WATCH_PERMISSION_STATES = new Set<string>([
  "unknown",
  "granted",
  "partial",
  "denied",
  "unavailable",
]);

export const WATCH_PERMISSIONS_RATIONALE =
  "Daybook reads steps, sleep sessions, heart rate, and exercise from " +
  "Health Connect to show how fresh your watch data is and gently nudge " +
  "daily energy and sleep-aware planning. Missing readings stay unknown " +
  "and are never treated as zero. Health data is never sent to any AI " +
  "service, never used for medical advice, and only leaves this phone " +
  "when end-to-end encrypted to your own paired device.";

export const ANDROID_API_LINKS = {
  healthConnectStart:
    "https://developer.android.com/health-and-fitness/health-connect/get-started",
  healthConnectRead:
    "https://developer.android.com/health-and-fitness/health-connect/read-data",
  healthConnectSync:
    "https://developer.android.com/health-and-fitness/health-connect/sync-data",
  scheduleAlarms:
    "https://developer.android.com/develop/background-work/services/alarms/schedule",
  workManager:
    "https://developer.android.com/develop/background-work/background-tasks/persistent",
  keystore:
    "https://developer.android.com/privacy-and-security/keystore",
  autoBackup:
    "https://developer.android.com/identity/data/autobackup",
  liteRtLm:
    "https://github.com/google-ai-edge/LiteRT-LM",
} as const;

export function emptyWatchHealthSnapshot(
  permission: WatchPermissionState = "unknown",
): WatchHealthSnapshot {
  return {
    permission,
    steps: { value: null, recordedAt: null },
    heartRateBpm: { value: null, recordedAt: null },
    exerciseMinutes: { value: null, recordedAt: null },
    sleep: null,
    lastSyncAt: null,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isValidMetric(
  value: unknown,
  min: number,
  max: number,
): value is WatchMetric<number> {
  if (!isPlainObject(value)) return false;
  const val = value.value;
  if (
    val !== null &&
    (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max)
  ) {
    return false;
  }
  if (value.recordedAt !== null && !isValidTimestamp(value.recordedAt)) {
    return false;
  }
  if (value.source !== undefined && typeof value.source !== "string") {
    return false;
  }
  return true;
}

export function isValidWatchHealthSnapshot(
  value: unknown,
): value is WatchHealthSnapshot {
  if (!isPlainObject(value)) return false;
  if (
    typeof value.permission !== "string" ||
    !WATCH_PERMISSION_STATES.has(value.permission)
  ) {
    return false;
  }
  if (!isValidMetric(value.steps, 0, 500_000)) return false;
  if (!isValidMetric(value.heartRateBpm, 20, 260)) return false;
  if (!isValidMetric(value.exerciseMinutes, 0, 1440)) return false;
  if (value.sleep !== null) {
    if (!isPlainObject(value.sleep)) return false;
    if (
      typeof value.sleep.id !== "string" ||
      !value.sleep.id.trim() ||
      value.sleep.id.length > 200 ||
      !isValidTimestamp(value.sleep.startTime) ||
      !isValidTimestamp(value.sleep.endTime) ||
      !isValidTimestamp(value.sleep.recordedAt) ||
      Date.parse(value.sleep.endTime) <= Date.parse(value.sleep.startTime)
    ) {
      return false;
    }
  }
  if (value.lastSyncAt !== null && !isValidTimestamp(value.lastSyncAt)) {
    return false;
  }
  if (value.lastChangesTokens !== undefined) {
    if (!isPlainObject(value.lastChangesTokens)) return false;
    for (const [k, v] of Object.entries(value.lastChangesTokens)) {
      if (!k || typeof v !== "string") return false;
    }
  }
  if (value.samsungSends !== undefined && typeof value.samsungSends !== "boolean") {
    return false;
  }
  if (value.sources !== undefined) {
    if (!isPlainObject(value.sources)) return false;
    if (!Object.values(value.sources).every((apps) => Array.isArray(apps) && apps.every((app) => typeof app === "string"))) return false;
  }
  if (value.error !== undefined && typeof value.error !== "string") {
    return false;
  }
  return true;
}

export function formatDataAge(
  recordedAt: string | null | undefined,
  nowMs: number,
  staleAfterMs = WATCH_STALE_MS,
): { label: string; minutes: number | null; stale: boolean } {
  if (!recordedAt) {
    return { label: "Unknown (no reading yet)", minutes: null, stale: true };
  }
  const ts = Date.parse(recordedAt);
  if (!Number.isFinite(ts)) {
    return { label: "Unknown (invalid timestamp)", minutes: null, stale: true };
  }
  const diffMs = Math.max(0, nowMs - ts);
  const minutes = Math.round(diffMs / 60_000);
  const stale = diffMs > staleAfterMs;
  let rel: string;
  if (minutes < 1) rel = "just now";
  else if (minutes < 60) rel = `${minutes}m ago`;
  else if (minutes < 24 * 60) {
    const hours = Math.round(minutes / 60);
    rel = `${hours}h ago`;
  } else {
    const days = Math.round(minutes / (24 * 60));
    rel = `${days}d ago`;
  }
  return {
    label: stale ? `${rel} (stale)` : rel,
    minutes,
    stale,
  };
}

export function formatClockHHMM(isoString: string, timeZone: string): string {
  const date = new Date(isoString);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("Invalid sleep timestamp.");
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hour}:${minute}`;
}

export function localDateKey(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

export function decideWatchSleepReplan(input: {
  sleep: WatchSleepRecord | null | undefined;
  existingCheckInDate?: string;
  existingCheckInSource?: "manual" | "watch";
  appliedWatchSleepId?: string;
  todayKey: string;
  timeZone: string;
  nowMs: number;
}): WatchSleepDecision {
  const { sleep, existingCheckInDate, existingCheckInSource, todayKey } = input;
  if (!sleep) {
    return {
      action: "ignore",
      reason:
        "No watch sleep record yet. Use the morning check-in if the watch " +
        "battery died.",
    };
  }
  const startMs = Date.parse(sleep.startTime);
  const endMs = Date.parse(sleep.endTime);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return {
      action: "ignore",
      reason: "Watch sleep timestamps were invalid and ignored.",
    };
  }
  const sleepDurationMin = (endMs - startMs) / 60_000;
  if (sleepDurationMin < 30 || sleepDurationMin > 20 * 60) {
    return {
      action: "ignore",
      reason: "Watch sleep duration looked incomplete and was not applied.",
    };
  }
  if (endMs > input.nowMs + 5 * 60_000) {
    return {
      action: "ignore",
      reason: "Watch sleep end time is in the future and was ignored.",
    };
  }
  const endKey = localDateKey(new Date(endMs), input.timeZone);
  const todayIsoKey = localDateKey(new Date(input.nowMs), input.timeZone);
  if (endKey !== todayIsoKey || input.nowMs - endMs > WATCH_SLEEP_MAX_AGE_MS) {
    return {
      action: "ignore",
      reason:
        "Latest watch sleep record is from an earlier day; today’s plan " +
        "was left unchanged.",
    };
  }
  if (
    existingCheckInDate === todayKey &&
    existingCheckInSource !== "watch"
  ) {
    return {
      action: "ignore",
      reason:
        "Your manual sleep check-in takes priority over the watch record.",
    };
  }
  if (input.appliedWatchSleepId === sleep.id) {
    return {
      action: "ignore",
      reason:
        "This watch sleep record was already applied; a late sync will not " +
        "replan twice.",
    };
  }
  const actualBed = formatClockHHMM(sleep.startTime, input.timeZone);
  const actualWake = formatClockHHMM(sleep.endTime, input.timeZone);
  return {
    action: "replan",
    source: "watch",
    actualBed,
    actualWake,
    dateKey: todayKey,
    reason: `Watch recorded sleep ${actualBed}–${actualWake}.`,
  };
}

export function shouldShowMorningCheckIn(input: {
  checkInDate?: string;
  todayKey: string;
  watchSleepAppliedToday: boolean;
}): boolean {
  if (input.checkInDate === input.todayKey) return false;
  if (input.watchSleepAppliedToday) return false;
  return true;
}

export function parseClockDurationMinutes(bed: string, wake: string): number {
  const b = /^(\d{2}):(\d{2})$/.exec(bed);
  const w = /^(\d{2}):(\d{2})$/.exec(wake);
  if (!b || !w) return 480;
  const bedMin = Number(b[1]) * 60 + Number(b[2]);
  const wakeMin = Number(w[1]) * 60 + Number(w[2]);
  return (wakeMin - bedMin + 1440) % 1440 || 1440;
}

/** Gentle, non-medical energy hint from watch data for M3/planner nudging.
 *  Missing or stale data stays "unknown" and never becomes zero. */
export function computeWatchEnergyHint(input: {
  health: WatchHealthSnapshot | undefined;
  usualSleepMinutes: number;
  nowMs: number;
}): WatchEnergyHint {
  const { health, usualSleepMinutes, nowMs } = input;
  if (!health) {
    return {
      energyLevel: "unknown",
      preferLightTasks: false,
      capacityHint: 1,
      reason:
        "Watch data is not connected. Missing readings are unknown, never zero.",
      ageLabel: "Unknown (no reading yet)",
      stale: true,
    };
  }
  if (health.permission === "denied" || health.permission === "unavailable") {
    return {
      energyLevel: "unknown",
      preferLightTasks: false,
      capacityHint: 1,
      reason:
        health.permission === "denied"
          ? "Health Connect access is denied. Planning continues unchanged."
          : "Health Connect is unavailable on this device.",
      ageLabel: formatDataAge(health.lastSyncAt, nowMs).label,
      stale: true,
    };
  }

  const sleep = health.sleep;
  const sleepAge = formatDataAge(
    sleep?.endTime ?? sleep?.recordedAt,
    nowMs,
    WATCH_SLEEP_MAX_AGE_MS,
  );
  const hasFreshSleep =
    Boolean(sleep) &&
    Number.isFinite(Date.parse(sleep!.startTime)) &&
    Number.isFinite(Date.parse(sleep!.endTime)) &&
    Date.parse(sleep!.endTime) > Date.parse(sleep!.startTime) &&
    !sleepAge.stale;

  const exerciseAge = formatDataAge(
    health.exerciseMinutes.recordedAt,
    nowMs,
    WATCH_STALE_MS,
  );
  const hasFreshExercise =
    health.exerciseMinutes.value !== null && !exerciseAge.stale;

  if (!hasFreshSleep && !hasFreshExercise) {
    return {
      energyLevel: "unknown",
      preferLightTasks: false,
      capacityHint: 1,
      reason:
        "No recent watch sleep or exercise reading. Missing data is treated " +
        "as unknown, so the plan is unchanged.",
      ageLabel: formatDataAge(health.lastSyncAt, nowMs).label,
      stale: true,
    };
  }

  const notes: string[] = [];
  let energyLevel: WatchEnergyHint["energyLevel"] = "normal";
  let preferLightTasks = false;
  let capacityHint = 1;

  if (hasFreshSleep && sleep) {
    const sleepMinutes = Math.round(
      (Date.parse(sleep.endTime) - Date.parse(sleep.startTime)) / 60_000,
    );
    const hours = Math.floor(sleepMinutes / 60);
    const mins = sleepMinutes % 60;
    const usual = Math.max(180, usualSleepMinutes);
    notes.push(`sleep ${hours}h ${mins}m (${sleepAge.label})`);
    if (sleepMinutes < usual - 60) {
      energyLevel = "low";
      preferLightTasks = true;
      capacityHint = Math.max(0.75, Math.min(1, sleepMinutes / usual));
    } else if (sleepMinutes >= usual && !hasFreshExercise) {
      energyLevel = "high";
    }
  }

  if (hasFreshExercise && health.exerciseMinutes.value !== null) {
    const ex = Math.round(health.exerciseMinutes.value);
    notes.push(`exercise ${ex}m (${exerciseAge.label})`);
    if (ex >= 75 && energyLevel !== "low") {
      // Heavy workout today: keep normal/light pacing gently, never medical.
      energyLevel = "normal";
      preferLightTasks = true;
    } else if (ex >= 20 && ex < 75 && energyLevel === "normal") {
      energyLevel = "high";
    }
  }

  const ageSource = hasFreshSleep
    ? sleepAge
    : exerciseAge;
  return {
    energyLevel,
    preferLightTasks,
    capacityHint,
    reason:
      `Watch energy hint (${energyLevel}): based on ${notes.join(" and ")}. ` +
      "Only nudges planning; never medical advice.",
    ageLabel: ageSource.label,
    stale: ageSource.stale,
  };
}

function newerMetric(
  prev: WatchMetric<number> | undefined,
  next: WatchMetric<number>,
): WatchMetric<number> {
  if (next.value === null) return prev ?? { value: null, recordedAt: null };
  if (!prev || prev.value === null || !prev.recordedAt) return next;
  if (!next.recordedAt) return prev;
  return Date.parse(next.recordedAt) >= Date.parse(prev.recordedAt) ? next : prev;
}

export function mergeWatchHealthSnapshots(
  previous: WatchHealthSnapshot | undefined,
  incoming: WatchHealthSnapshot,
): WatchHealthSnapshot {
  if (
    incoming.permission === "denied" ||
    incoming.permission === "unavailable"
  ) {
    return {
      ...emptyWatchHealthSnapshot(incoming.permission),
      lastSyncAt: incoming.lastSyncAt ?? previous?.lastSyncAt ?? null,
      ...(incoming.error ? { error: incoming.error } : {}),
    };
  }
  const prevSleepEnd = previous?.sleep ? Date.parse(previous.sleep.endTime) : -1;
  const nextSleepEnd = incoming.sleep ? Date.parse(incoming.sleep.endTime) : -1;
  const sleep =
    incoming.sleep && nextSleepEnd >= prevSleepEnd
      ? incoming.sleep
      : (previous?.sleep ?? null);
  const lastChangesTokens = {
    ...(previous?.lastChangesTokens ?? {}),
    ...(incoming.lastChangesTokens ?? {}),
  };
  return {
    permission: incoming.permission,
    steps: newerMetric(previous?.steps, incoming.steps),
    heartRateBpm: newerMetric(previous?.heartRateBpm, incoming.heartRateBpm),
    exerciseMinutes: newerMetric(
      previous?.exerciseMinutes,
      incoming.exerciseMinutes,
    ),
    sleep,
    lastSyncAt: incoming.lastSyncAt ?? previous?.lastSyncAt ?? null,
    ...(Object.keys(lastChangesTokens).length > 0 ? { lastChangesTokens } : {}),
    ...(incoming.samsungSends !== undefined ? { samsungSends: incoming.samsungSends } : {}),
    ...(incoming.sources ? { sources: incoming.sources } : {}),
    ...(incoming.error ? { error: incoming.error } : {}),
  };
}

export function createNotificationNumericId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 2_000_000_000 || 1;
}

/** One id per reminder and time, shared by phone alarms and in-app alerts so
 *  the same alert is never shown twice. */
export function reminderAlarmId(reminderId: string, dueMs: number): number {
  return createNotificationNumericId(`${reminderId.split("@")[0]}|${dueMs}`);
}

export function planAndroidNotificationAlarm(input: {
  id: number;
  title: string;
  triggerAtMs: number;
  canScheduleExact: boolean;
  nowMs: number;
}): ScheduledAlarmPlan {
  const safeTrigger = Math.max(input.nowMs + 1000, Math.round(input.triggerAtMs));
  if (input.canScheduleExact) {
    return {
      id: input.id,
      title: input.title,
      triggerAtMs: safeTrigger,
      mode: "exact",
      reason: "Scheduled with exact alarm access.",
    };
  }
  return {
    id: input.id,
    title: input.title,
    triggerAtMs: safeTrigger,
    mode: "inexact",
    reason:
      "Exact alarm access is denied; using inexact delivery fallback so " +
      "reminders still arrive.",
  };
}

export function filterRemindersForReschedule(
  reminders: {
    id: string;
    title: string;
    at: string;
    snoozedUntil?: string;
    notifiedAt?: string;
  }[],
  nowMs: number,
): { id: number; title: string; triggerAtMs: number }[] {
  const result: { id: number; title: string; triggerAtMs: number }[] = [];
  for (const reminder of reminders) {
    if (reminder.notifiedAt) continue;
    const dueMs = Date.parse(reminder.snoozedUntil ?? reminder.at);
    if (!Number.isFinite(dueMs) || dueMs <= nowMs) continue;
    result.push({
      id: reminderAlarmId(reminder.id, dueMs),
      title: reminder.title,
      triggerAtMs: dueMs,
    });
  }
  return result
    .sort((a, b) => a.triggerAtMs - b.triggerAtMs)
    .slice(0, 100);
}
