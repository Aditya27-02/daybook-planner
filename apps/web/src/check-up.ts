import type { PhoneStatus } from "./phone-bridge.js";
import { backupDue } from "./auto-backup.js";

export type CheckRow = {
  id: string;
  name: string;
  state: "ok" | "fix" | "optional";
  detail: string;
  action?: string;
};
export type CheckInput = {
  phone: PhoneStatus;
  rings: boolean;
  homeSaved: boolean;
  watchReadAt?: string;
  watchHasSleep: boolean;
  backupReady: boolean;
  lastBackup: string | null;
  emailConnected: boolean;
  lightsOn: boolean;
  aiReady: boolean;
  now: Date;
};

/** Everything Daybook relies on, in plain words, broken things first. */
export function checkRows(input: CheckInput): CheckRow[] {
  const { phone, now } = input;
  const row = (
    id: string,
    name: string,
    ok: boolean,
    good: string,
    bad: string,
    action: string,
    optional = false,
  ): CheckRow => ({
    id,
    name,
    state: ok ? "ok" : optional ? "optional" : "fix",
    detail: ok ? good : bad,
    ...(ok ? {} : { action }),
  });
  const watchAge = now.getTime() - Date.parse(input.watchReadAt ?? "");
  const watchFresh = watchAge < 36 * 3_600_000;
  const rows = [
    row("alerts", "Reminders", phone.alerts, "Your phone may show them.", "Off, so nothing can remind you.", "Turn on"),
    row("exactAlarms", "On-time alarms", phone.exactAlarms, "Reminders come at the exact minute.", "Reminders can come late.", "Allow"),
    row("battery", "Battery saving", phone.battery, "Your phone lets Daybook work in the background.", "Your phone may stop Daybook in the background. Choose Daybook, then Don’t optimise.", "Open setting", true),
    row("rings", "Leaving on silent", input.rings, "Leave reminders ring even on silent.", "On silent, leave reminders make no sound.", "Turn on", true),
    row("locationOn", "Phone location", phone.locationOn, "On.", "Location is off for the whole phone, so Daybook cannot plan from where you are.", "Open setting"),
    phone.location && !phone.locationAlways
      ? row("locationAlways", "Location for Daybook", false, "", "Only while Daybook is open. Shop reminders need “Allow all the time”.", "Allow")
      : row("location", "Location for Daybook", phone.location, "Allowed all the time.", "Not allowed.", "Allow"),
    row("home", "Home", input.homeSaved, "Saved, so trips start from your door.", "Not saved. Tap this when you are at home.", "Save Home here"),
    row("calendar", "Phone calendar", phone.calendar, "Appointments block time in your plan.", "Daybook cannot see your appointments.", "Allow"),
    row("files", "Calendar downloads", phone.files, "Downloaded calendar files are added for you.", "Downloaded calendar files are not found.", "Allow", true),
    row("notifications", "Delays, payments, parcels", phone.notifications, "Read from the apps you choose below.", "Not allowed.", "Allow", true),
    !phone.watch
      ? row("watch", "Watch", false, "", "Daybook may not read your sleep and steps.", "Allow")
      : row("watchData", "Watch", watchFresh && input.watchHasSleep, "Up to date.", `${watchFresh ? "Steps arrive, but no sleep" : "No recent data"}. In Samsung Health, open Settings, then Health Connect, and allow sleep and heart rate.`, "Read again"),
    row("usage", "Phone use at night", phone.usage, "Fills in your sleep when the watch has none.", "Not allowed.", "Allow", true),
    row("backup", "Backup", input.backupReady && !backupDue(input.lastBackup, now), "Saved today.", input.backupReady ? "Not saved today." : "Choose a password below to turn it on.", input.backupReady ? "Back up now" : "Choose password"),
    row("email", "Gmail", input.emailConnected, "Connected.", "Not connected. You sign in yourself in Settings.", "Open Settings", true),
    row("lights", "Lights at bedtime", input.lightsOn, "Daybook sends the signal. Your Samsung routine turns the lights off.", "Off.", "Open Settings", true),
    row("ai", "On-phone AI", input.aiReady, "Ready.", "Not installed. Daybook works without it.", "Open Settings", true),
  ];
  const order = { fix: 0, optional: 1, ok: 2 };
  return rows.sort((a, b) => order[a.state] - order[b.state]);
}
