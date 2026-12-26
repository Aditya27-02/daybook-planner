import type { PhoneNight, PhoneSteps } from "@daybook/core";
export type PhoneStatus = {
  alerts: boolean;
  exactAlarms: boolean;
  locationOn: boolean;
  location: boolean;
  locationAlways: boolean;
  battery: boolean;
  calendar: boolean;
  files: boolean;
  notifications: boolean;
  usage: boolean;
  watch: boolean;
  /** Such as "samsung" or "Xiaomi". */
  maker?: string;
};
export type PhoneCalendarEvent = {
  id: string;
  title: string;
  begin: number;
  end: number;
  allDay: boolean;
  place: string;
  free: boolean;
};
export type PhoneSignal = {
  id: string;
  app: string;
  title: string;
  text: string;
  at: number;
};
export type { PhoneNight } from "@daybook/core";

type PhoneStay = { lat: number; lng: number; from: number; to: number; paid?: number; type?: string };
export type PhoneVisits = { on: boolean; stays: PhoneStay[]; photos: PhoneStay[]; photosAllowed: boolean; timeline: PhoneStay[]; timelineAt: number };

/** The Android side of what the user allowed. Nothing here uses the internet. */
export type PhoneBridge = {
  status(): Promise<PhoneStatus>;
  openSetting(options: { which: string }): Promise<{ opened: boolean }>;
  requestCalendar(): Promise<{ granted: boolean }>;
  readCalendar(options: { fromMs: number; toMs: number }): Promise<{
    allowed: boolean;
    events: PhoneCalendarEvent[];
  }>;
  readCalendarFiles(options: { sinceMs: number }): Promise<{
    files: { name: string; modified: number; text: string }[];
  }>;
  /** Optional: an older installed app does not have these. */
  readVisits?(options: { sinceMs: number; photoLimit?: number }): Promise<PhoneVisits>;
  setPlaceLearning?(options: { on: boolean }): Promise<{ on: boolean }>;
  clearVisits?(): Promise<unknown>;
  requestPhotoPlaces?(): Promise<unknown>;
  readPhoneSteps?(): Promise<PhoneSteps>;
  countPhoneSteps?(): Promise<PhoneSteps>;
  setWidget?(options: { steps: { at: number; end: number; title: string; free: boolean }[] }): Promise<{ placed: boolean }>;
  addWidget?(): Promise<{ asked: boolean }>;
  takeOpenScreen?(): Promise<{ screen: string | null }>;
  readSignals(): Promise<{ signals: PhoneSignal[] }>;
  clearSignals(options: { ids: string[] }): Promise<unknown>;
  setSignalApps(options: { apps: string[] }): Promise<unknown>;
  listApps(): Promise<{ apps: { id: string; name: string }[] }>;
  /** The wallpaper colours, from Android 12 on. */
  /** The bend of a foldable phone, or null on any other screen. */
  getFold?(): Promise<{ fold: { axis: "vertical" | "horizontal"; start: number; end: number; half: boolean } | null }>;
  getColours?(): Promise<{ shades: Record<string, string> | null }>;
  readNights(options: { days: number }): Promise<{ nights: PhoneNight[] }>;
  saveBackup(options: { name: string; content: string }): Promise<{
    saved: boolean;
    bytes: number;
    shared: boolean;
  }>;
  listBackups(): Promise<{ backups: { name: string; bytes: number }[] }>;
  readBackup(options: { name: string }): Promise<{ content: string }>;
  pickTracker(): Promise<{ files: TrackerFile[] }>;
  readTracker(): Promise<{ files: TrackerFile[] }>;
  forgetTracker(options: { id: string }): Promise<unknown>;
};
/** `error` is set when this one file could not be opened. */
export type TrackerFile = { id: string; name: string; base64?: string; error?: string };

export function getPhoneBridge(browser: Window): PhoneBridge | undefined {
  if (!/Android/i.test(browser.navigator.userAgent)) return undefined;
  const host = browser as Window & {
    daybookPhone?: PhoneBridge;
    Capacitor?: { Plugins?: { DaybookPhone?: PhoneBridge } };
  };
  const found = host.daybookPhone ?? host.Capacitor?.Plugins?.DaybookPhone;
  return typeof found?.status === "function" ? found : undefined;
}
