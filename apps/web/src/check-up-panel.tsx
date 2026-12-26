import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { DaybookNativeBridge } from "./android-bridge.js";
import { lastBackupKey, readBackupKey, runBackup } from "./auto-backup.js";
import { AutoBackupPanel } from "./auto-backup-panel.js";
import { checkRows, type CheckRow } from "./check-up.js";
import type { PhoneBridge } from "./phone-bridge.js";

export function CheckUpScreen({
  db,
  phone,
  bridge,
  homeSaved,
  rings,
  onRings,
  watchReadAt,
  watchHasSleep,
  lightsOn,
  onSaveHome,
  onReadWatch,
  onOpenSettings,
  children,
}: {
  db: IDBDatabase | null;
  phone: PhoneBridge;
  bridge?: DaybookNativeBridge;
  homeSaved: boolean;
  rings: boolean;
  onRings: () => void;
  watchReadAt?: string;
  watchHasSleep: boolean;
  lightsOn: boolean;
  onSaveHome: () => Promise<string>;
  onReadWatch: () => Promise<string>;
  onOpenSettings: () => void;
  children?: ReactNode;
}) {
  const [rows, setRows] = useState<CheckRow[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");

  const refresh = useCallback(async () => {
    const [status, key, email, ai] = await Promise.all([
      phone.status(),
      readBackupKey().catch(() => undefined),
      bridge?.getEmailConnectionStatus?.().catch(() => undefined),
      bridge?.getLlmStatus().catch(() => undefined),
    ]);
    setRows(
      checkRows({
        phone: status,
        rings,
        homeSaved,
        watchReadAt,
        watchHasSleep,
        backupReady: Boolean(key),
        lastBackup: localStorage.getItem(lastBackupKey),
        emailConnected: Boolean(email?.connected),
        lightsOn,
        aiReady: Boolean(ai?.available && ai.modelInstalled),
        now: new Date(),
      }),
    );
  }, [phone, bridge, rings, homeSaved, watchReadAt, watchHasSleep, lightsOn]);

  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible") {
        void refresh().catch(() => setMessage("The phone did not answer. Try again."));
      }
    };
    again();
    // Coming back from Android's settings must show the new state.
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, [refresh]);

  async function fix(id: string): Promise<string> {
    switch (id) {
      case "alerts": {
        const res = await bridge?.requestNotificationPermission?.({ openSettings: true });
        return res?.permission === "granted" ? "Reminders are on." : "";
      }
      case "exactAlarms":
        await bridge?.openExactAlarmSettings();
        return "";
      case "rings":
        onRings();
        return "";
      case "location":
        if ((await bridge?.requestForegroundLocation?.())?.permission !== "granted") {
          await phone.openSetting({ which: "location" });
        }
        return "";
      case "locationAlways":
        if ((await bridge?.requestBackgroundLocation?.())?.permission !== "granted") {
          await phone.openSetting({ which: "location" });
        }
        return "";
      case "home":
        return onSaveHome();
      case "calendar":
        if (!(await phone.requestCalendar()).granted) {
          await phone.openSetting({ which: "calendar" });
        }
        return "";
      case "watch":
        await bridge?.requestHealthPermissions();
        return onReadWatch();
      case "watchData":
        return onReadWatch();
      case "backup":
        if (db && (await readBackupKey())) {
          await runBackup(db, phone);
          return "Backup saved.";
        }
        document.getElementById("auto-backup")?.scrollIntoView({ block: "start" });
        return "";
      case "email":
      case "lights":
      case "ai":
        onOpenSettings();
        return "";
      default:
        await phone.openSetting({ which: id });
        return "";
    }
  }

  const open = rows.filter((row) => row.state === "fix").length;
  return (
    <section className="check-up" aria-label="Check-up">
      <p role="status">
        {rows.length === 0
          ? "Checking…"
          : open === 0
            ? "Everything important works."
            : `${open} ${open === 1 ? "thing needs" : "things need"} you.`}
      </p>
      {message && <p role="alert">{message}</p>}
      <ul className="check-list">
        {rows.map((row) => (
          <li key={row.id} data-state={row.state}>
            <span className="check-mark" aria-hidden="true">
              {row.state === "ok" ? "✓" : row.state === "fix" ? "!" : "–"}
            </span>
            <div>
              <b>{row.name}</b>
              <small>
                {row.state === "ok" ? "" : row.state === "fix" ? "Needs you: " : "Optional: "}
                {row.detail}
              </small>
            </div>
            {row.action && (
              <button
                type="button"
                aria-label={`${row.name}: ${row.action}`}
                disabled={busy !== ""}
                onClick={() => {
                  setBusy(row.id);
                  setMessage("");
                  void fix(row.id)
                    .then(setMessage)
                    .catch((reason: unknown) =>
                      setMessage(reason instanceof Error ? reason.message : "That did not work."),
                    )
                    .finally(() => {
                      setBusy("");
                      void refresh().catch(() => undefined);
                    });
                }}
              >
                {row.action}
              </button>
            )}
          </li>
        ))}
      </ul>
      {children}
      <div id="auto-backup">
        <AutoBackupPanel db={db} phone={phone} onChange={() => void refresh()} />
      </div>
    </section>
  );
}
