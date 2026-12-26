import { useEffect, useState, type FormEvent } from "react";
import {
  lastBackupKey,
  readBackupKey,
  restoreEncrypted,
  runBackup,
  setBackupPassword,
} from "./auto-backup.js";
import type { PhoneBridge } from "./phone-bridge.js";

export function AutoBackupPanel({
  db,
  phone,
  onChange,
}: {
  db: IDBDatabase | null;
  phone: PhoneBridge;
  onChange?: () => void;
}) {
  const [ready, setReady] = useState<boolean | null>(null);
  const [files, setFiles] = useState<{ name: string; bytes: number }[]>([]);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [changing, setChanging] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [chosen, setChosen] = useState("");
  const [oldPassword, setOldPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    setReady(Boolean(await readBackupKey()));
    const { backups } = await phone.listBackups();
    setFiles(backups);
    setChosen((current) => current || backups[0]?.name || "");
  }
  useEffect(() => {
    void refresh().catch(() => setReady(false));
  }, [phone]);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setMessage(await work());
      await refresh();
      onChange?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  function savePassword(event: FormEvent) {
    event.preventDefault();
    if (password !== again) {
      setError("The two passwords are not the same.");
      return;
    }
    void run(async () => {
      if (!db) throw new Error("Daybook is still opening. Try again.");
      await setBackupPassword(password);
      setPassword("");
      setAgain("");
      setChanging(false);
      await runBackup(db, phone);
      return "Backup is on. The first one is saved.";
    });
  }

  const last = localStorage.getItem(lastBackupKey);
  return (
    <section className="phone-card" aria-label="Automatic backup">
      <h2>Automatic backup</h2>
      {ready && !changing && (
        <>
          <p>
            Saved once a day when you open Daybook, locked with your password.
            {last && ` Last one: ${new Date(last).toLocaleString()}.`}
          </p>
          <div className="row">
            <button
              type="button"
              disabled={busy || !db}
              onClick={() =>
                void run(async () => {
                  await runBackup(db!, phone);
                  return "Backup saved.";
                })
              }
            >
              Back up now
            </button>
            <button type="button" onClick={() => setChanging(true)}>
              Change password
            </button>
          </div>
        </>
      )}
      {(ready === false || changing) && (
        <form onSubmit={savePassword} noValidate>
          <p>
            Choose a password only you know. Nobody can open a backup without
            it, and it cannot be recovered, so write it down somewhere safe.
          </p>
          <label>
            Backup password
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label>
            Same password again
            <input
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(event) => setAgain(event.target.value)}
            />
          </label>
          <button type="submit" className="primary" disabled={busy || !db}>
            Turn on backup
          </button>
        </form>
      )}
      {files.length > 0 && !restoring && (
        <button type="button" className="quiet" onClick={() => setRestoring(true)}>
          Restore a backup
        </button>
      )}
      {restoring && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const { content } = await phone.readBackup({ name: chosen });
              await restoreEncrypted(db!, content, oldPassword);
              window.setTimeout(() => window.location.reload(), 800);
              return "Backup restored. Daybook is reopening.";
            });
          }}
        >
          <p>This replaces what is in Daybook now.</p>
          <label>
            Backup
            <select aria-label="Which backup" value={chosen} onChange={(event) => setChosen(event.target.value)}>
              {files.map((file) => (
                <option key={file.name} value={file.name}>
                  {file.name.slice(8, 18)} ({Math.max(1, Math.round(file.bytes / 1024))} KB)
                </option>
              ))}
            </select>
          </label>
          <label>
            Password of that backup
            <input
              type="password"
              autoComplete="current-password"
              value={oldPassword}
              onChange={(event) => setOldPassword(event.target.value)}
            />
          </label>
          <div className="row">
            <button type="submit" className="primary" disabled={busy || !db || !chosen}>
              Replace with this backup
            </button>
            <button type="button" onClick={() => setRestoring(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <p className="note">
        The last 7 stay on this phone, in Documents → Daybook when Daybook may
        use files. Copy one to another device now and then: a lost phone takes
        them with it.
      </p>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}
