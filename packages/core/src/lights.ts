import { isValidIsoDate, parseValidDateMs } from "./time.js";

export const LIGHTS_NOTIFICATION_CHANNEL_ID = "daybook_lights_signal";
export const LIGHTS_NOTIFICATION_TITLE = "Daybook Lights Off";
export const LIGHTS_NOTIFICATION_BODY =
  "Good night — run lights off routine";

export type LightsSignalSource = "chat" | "bedtime" | "manual";

export type LightsSettings = {
  enabled: boolean;
  autoOnBedtime: boolean;
  lastSignalDate?: string;
  lastSignalSource?: LightsSignalSource;
  lastSignalAt?: string;
};

export type LightsSignalResult = {
  sent: boolean;
  reason: string;
  deduplicated?: boolean;
  signalId?: string;
};

/** Adapter interface for turning lights off so an official SmartThings API
 *  login can be added later without changing Chat or bedtime logic. */
export type SmartHomeLightsAdapter = {
  readonly id: string;
  readonly label: string;
  sendLightsOff(context: {
    source: LightsSignalSource;
    dateKey: string;
    atIso: string;
  }): Promise<LightsSignalResult>;
};

export const SAMSUNG_ROUTINES_SETUP_STEPS: readonly string[] = [
  "Open SmartThings on your phone and make sure your lights-off scene exists (no token is needed in Daybook).",
  "Open Settings → Modes and Routines → Routines → tap + to create a new routine.",
  "Under If, choose Notification received → select Daybook → set Keyword to “Daybook Lights Off”.",
  "Under Then, choose SmartThings → Control devices or Run scene → pick your lights-off scene.",
  "Name the routine “Daybook bedtime lights” and save it.",
  "Turn on Lights automation in Daybook Settings, then say “good night” in Chat once to test.",
];

export const defaultLightsSettings: LightsSettings = {
  enabled: false,
  autoOnBedtime: false,
};

export function isValidLightsSettings(value: unknown): value is LightsSettings {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  if (typeof item.enabled !== "boolean") return false;
  if (typeof item.autoOnBedtime !== "boolean") return false;
  if (
    item.lastSignalDate !== undefined &&
    (typeof item.lastSignalDate !== "string" ||
      !isValidIsoDate(item.lastSignalDate))
  ) {
    return false;
  }
  if (
    item.lastSignalSource !== undefined &&
    item.lastSignalSource !== "chat" &&
    item.lastSignalSource !== "bedtime" &&
    item.lastSignalSource !== "manual"
  ) {
    return false;
  }
  if (
    item.lastSignalAt !== undefined &&
    (typeof item.lastSignalAt !== "string" ||
      parseValidDateMs(item.lastSignalAt) === null)
  ) {
    return false;
  }
  return true;
}

export function lightsDateKey(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function shouldSendLightsOffSignal(
  settings: LightsSettings,
  source: LightsSignalSource,
  dateKey: string,
): { send: boolean; reason: string; deduplicated?: boolean } {
  if (!settings.enabled) {
    return {
      send: false,
      reason:
        "Lights automation is turned off in Settings. No lights signal was sent.",
    };
  }
  if (source === "bedtime" && !settings.autoOnBedtime) {
    return {
      send: false,
      reason:
        "Automatic bedtime lights-off is turned off. No lights signal was sent.",
    };
  }
  if (settings.lastSignalDate === dateKey) {
    return {
      send: false,
      deduplicated: true,
      reason:
        "Lights-off signal was already sent tonight. Skipping duplicate signal.",
    };
  }
  return {
    send: true,
    reason:
      "Sent the “Daybook Lights Off” notification for Samsung Modes and Routines.",
  };
}

function parseClockMinutes(clock: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

/** Returns true when current local time falls in [bedtime - 15m, bedtime + 45m]. */
/** The next two weeks of bedtimes, leaving out a night already signalled. */
export function nextBedtimes(
  usualBed: string,
  now: Date,
  lastSignalDate?: string | null,
): number[] {
  const target = parseClockMinutes(usualBed);
  if (target === null) return [];
  const result: number[] = [];
  for (let day = 0; day <= 14; day += 1) {
    const at = new Date(now);
    at.setDate(at.getDate() + day);
    at.setHours(Math.floor(target / 60), target % 60, 0, 0);
    if (at.getTime() > now.getTime() && lightsDateKey(at) !== lastSignalDate) {
      result.push(at.getTime());
    }
  }
  return result;
}

export function isBedtimeNow(
  usualBed: string,
  actualBed: string | undefined,
  now: Date,
): boolean {
  const target = parseClockMinutes(actualBed ?? usualBed);
  if (target === null) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  const diff = (current - target + 1440) % 1440;
  // diff in [0, 45] (after bedtime) or [1425, 1439] (within 15m before)
  return diff <= 45 || diff >= 1425;
}
