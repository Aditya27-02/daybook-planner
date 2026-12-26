import type { PhoneSteps } from "./steps.js";
import { localDateKey, type WatchHealthSnapshot, type WatchSleepRecord } from "./watch.js";

/** When the phone was put down and picked up again, by the day of waking. */
export type PhoneNight = { date: string; bed: string; wake: string };
export type BodyKind = "steps" | "sleep" | "heartRate" | "exercise";
export type SleepToday = { bed: string; wake: string; minutes: number; from: "watch" | "phone" };

const clock = (at: string, zone: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone });
export const hoursText = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60 ? `${minutes % 60} min` : ""}`.trim());

/** Last night: what the watch measured, or else when the phone lay still. */
export function sleepToday(watch: WatchSleepRecord | null | undefined, nights: PhoneNight[], nowMs: number, zone: string): SleepToday | null {
  const today = localDateKey(new Date(nowMs), zone);
  const night = nights.find((one) => one.date === today);
  for (const [from, bed, wake] of [["watch", watch?.startTime, watch?.endTime], ["phone", night?.bed, night?.wake]] as const) {
    const [start, end] = [Date.parse(bed ?? ""), Date.parse(wake ?? "")];
    const minutes = Math.round((end - start) / 60_000);
    if (minutes >= 30 && minutes <= 20 * 60 && end <= nowMs + 5 * 60_000 && localDateKey(new Date(end), zone) === today) return { bed: bed!, wake: wake!, minutes, from };
  }
  return null;
}

export const sleepText = (sleep: SleepToday, zone: string) =>
  `${hoursText(sleep.minutes)} (${clock(sleep.bed, zone)}–${clock(sleep.wake, zone)}), ${sleep.from === "watch" ? "from your watch" : "from when you put the phone down and picked it up"}`;

const sameDay = (a: number, b: number, zone: string) => localDateKey(new Date(a), zone) === localDateKey(new Date(b), zone);

/** Walking today as this phone felt it. Unknown stays unknown. */
export function walkingText(phone: PhoneSteps | null, nowMs: number, zone: string): string | null {
  if (phone?.state !== "on" || !sameDay(phone.readAt, nowMs, zone)) return null;
  const parts = [
    ...(phone.walkMinutes ? [`about ${hoursText(phone.walkMinutes)}`] : []),
    ...(phone.meters && phone.meters >= 50 ? [phone.meters < 1000 ? `${Math.round(phone.meters / 10) * 10} m` : `${(phone.meters / 1000).toFixed(1)} km`] : []),
  ];
  return parts.length ? `${parts.join(", ")} today, counted by this phone` : null;
}

/** The last days with a count, newest first, without today. */
export function stepsBefore(phone: PhoneSteps | null, nowMs: number, zone: string): { day: string; steps: number }[] {
  const today = localDateKey(new Date(nowMs), zone);
  return (phone?.days ?? []).filter((day) => day.date < today && day.steps > 0).sort((a, b) => b.date.localeCompare(a.date))
    .map(({ date, steps }) => ({ day: new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", ""), steps }));
}

const APPS: Record<string, string> = {
  "com.sec.android.app.shealth": "Samsung Health", "com.google.android.apps.fitness": "Google Fit", "com.fitbit.FitbitMobile": "Fitbit",
  "com.garmin.android.apps.connectmobile": "Garmin Connect", "com.huami.watch.hmwatchmanager": "Zepp", "com.xiaomi.wearable": "Mi Fitness", android: "this phone",
};
export const healthApp = (id: string) => APPS[id] ?? id;

/** Something a watch normally sends never arrived. No workout is no fault, so exercise does not count. */
export const sendsTooLittle = (health: WatchHealthSnapshot | undefined): boolean =>
  (["steps", "sleep", "heartRate"] as const).some((kind) => health?.sources?.[kind]?.length === 0);

/** Why a reading is missing, from what each app really gave Health Connect. */
export function whyMissing(kind: BodyKind, health: WatchHealthSnapshot | undefined): string | null {
  const from = health?.sources?.[kind];
  if (!health || health.permission === "denied" || health.permission === "unavailable" || !from) return null;
  if (from.length) return `${from.map(healthApp).join(" and ")} shared this in the last 30 days, but nothing new. Open that app once so that it syncs.`;
  const nobody = "No app has shared this with Health Connect in the last 30 days.";
  return kind === "heartRate" ? `Only a watch or band can measure this. ${nobody}` : nobody;
}

/** "How long did I sleep?" and the like. The app answers these itself: health never goes to the AI. */
export function asksBody(text: string): "sleep" | "heartRate" | "walking" | null {
  const said = text.trim();
  if (/\b(?:add|remind|yesterday|week|month|usually|should|tomorrow|gestern|woche|morgen)\b/i.test(said)) return null;
  if (/^(?:how (?:long|well|much|many hours) (?:did|have) i (?:sleep|slept)|how was my sleep|(?:show|what(?:'s| is|was)?) my sleep|my sleep(?: last night| today)?|wie lange habe ich geschlafen|wie habe ich geschlafen)\b[^.,]{0,25}$/i.test(said)) return "sleep";
  if (/^(?:(?:what(?:'s|’s| is)|show|how is) )?my (?:heart ?rate|pulse)(?: now| today)?\??$|^wie ist mein puls\??$/i.test(said)) return "heartRate";
  if (/^(?:how (?:far|long|much) (?:did|have) i walk(?:ed)?|wie (?:weit|lange) bin ich gelaufen)\b[^.,]{0,20}$/i.test(said)) return "walking";
  return null;
}
