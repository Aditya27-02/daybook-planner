import {
  isValidLearnState,
  isValidLocationDataState,
  isValidMoneyState,
  localDateKey,
} from "@daybook/core";
import type { PhoneBridge } from "./phone-bridge.js";
import {
  loadLearnState,
  loadLocationData,
  loadMoneyState,
  readAllStoresForBackup,
  replaceBackupData,
  saveLearnState,
  saveLocationData,
  saveMoneyState,
} from "./storage.js";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  decryptJson,
  encryptJson,
} from "./sync-crypto.js";
import { validateBackup } from "./transfer.js";

const ITERATIONS = 600_000;
const KEY_DATABASE = "daybook-backup-key";
export const lastBackupKey = "daybook.last-backup.v1";
// Small settings kept outside the database that a new phone would miss.
const EXTRA_KEYS = [
  "daybook.trips.v1",
  "daybook.chat-notes.v1",
  "daybook.chat-history.v1",
  "daybook.lights.v1",
  "daybook.shop-hours.v1",
  "daybook.leave-rings-on-silent.v1",
  "daybook.phone.v1",
  "daybook.country.v1",
];

type SavedKey = { key: CryptoKey; salt: string; iterations: number };
type EncryptedBackup = {
  format: "daybook-encrypted-backup";
  version: 1;
  savedAt: string;
  salt: string;
  iterations: number;
  iv: string;
  data: string;
};

/** The password itself is never stored, only a key that cannot be read out. */
export async function deriveBackupKey(
  password: string,
  salt: string,
  iterations = ITERATIONS,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: base64UrlToBytes(salt), iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function keyStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(KEY_DATABASE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("key");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("key", mode);
      const req = work(tx.objectStore("key"));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

export const readBackupKey = () =>
  keyStore<SavedKey | undefined>("readonly", (store) => store.get("main"));

export async function setBackupPassword(password: string): Promise<void> {
  if (password.length < 8) throw new Error("Use at least 8 characters.");
  const salt = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveBackupKey(password, salt);
  await keyStore("readwrite", (store) =>
    store.put({ key, salt, iterations: ITERATIONS } satisfies SavedKey, "main"),
  );
}

async function collect(db: IDBDatabase) {
  const extras: Record<string, string> = {};
  for (const name of EXTRA_KEYS) {
    const value = localStorage.getItem(name);
    if (value !== null) extras[name] = value;
  }
  let chatMemory: unknown = [];
  try {
    chatMemory = JSON.parse(localStorage.getItem("daybook.chat-memory.v1") ?? "[]");
  } catch {
    // Unreadable chat memory must not stop the rest from being saved.
  }
  return {
    format: "daybook-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    ...(await readAllStoresForBackup(db)),
    chatMemory,
    money: await loadMoneyState(db),
    learn: await loadLearnState(db),
    locations: await loadLocationData(db),
    extras,
  };
}

export async function runBackup(
  db: IDBDatabase,
  phone: PhoneBridge,
  now = new Date(),
): Promise<boolean> {
  const saved = await readBackupKey();
  if (!saved) return false;
  const { iv, ciphertext } = await encryptJson(saved.key, await collect(db));
  const file: EncryptedBackup = {
    format: "daybook-encrypted-backup",
    version: 1,
    savedAt: now.toISOString(),
    salt: saved.salt,
    iterations: saved.iterations,
    iv,
    data: ciphertext,
  };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const name = `daybook-${localDateKey(now, zone)}.backup`;
  const content = JSON.stringify(file);
  await phone.saveBackup({ name, content });
  const back = await phone.readBackup({ name });
  if (back.content !== content) {
    throw new Error("The backup file could not be read back.");
  }
  localStorage.setItem(lastBackupKey, now.toISOString());
  return true;
}

/** Due once a day: the first time Daybook is open after 3 at night. */
export function backupDue(last: string | null, now: Date): boolean {
  const time = Date.parse(last ?? "");
  if (!Number.isFinite(time) || time > now.getTime()) return true;
  const day = (ms: number) => new Date(ms - 3 * 3_600_000).toDateString();
  return day(time) !== day(now.getTime());
}

/** Checks everything before it replaces anything. */
export async function restoreEncrypted(
  db: IDBDatabase,
  content: string,
  password: string,
): Promise<void> {
  let file: EncryptedBackup;
  try {
    file = JSON.parse(content) as EncryptedBackup;
  } catch {
    throw new Error("This is not a Daybook backup. Nothing was changed.");
  }
  if (
    file?.format !== "daybook-encrypted-backup" ||
    file.version !== 1 ||
    !Number.isInteger(file.iterations) ||
    file.iterations < 100_000 ||
    file.iterations > 5_000_000
  ) {
    throw new Error("This is not a Daybook backup. Nothing was changed.");
  }
  let raw: Record<string, unknown>;
  try {
    const key = await deriveBackupKey(password, file.salt, file.iterations);
    raw = await decryptJson<Record<string, unknown>>(key, file.iv, file.data);
  } catch {
    throw new Error(
      "The password does not match this backup, or the file is damaged. Nothing was changed.",
    );
  }
  const { money, learn, locations, extras, ...main } = raw;
  const data = validateBackup(main);
  if (
    !isValidMoneyState(money) ||
    !isValidLearnState(learn) ||
    !isValidLocationDataState(locations)
  ) {
    throw new Error("This backup is incomplete. Nothing was changed.");
  }
  await replaceBackupData(db, data);
  await saveMoneyState(db, money);
  await saveLearnState(db, learn);
  await saveLocationData(db, locations);
  localStorage.setItem("daybook.chat-memory.v1", JSON.stringify(data.chatMemory));
  for (const name of EXTRA_KEYS) {
    const value = (extras as Record<string, unknown> | undefined)?.[name];
    if (typeof value === "string") localStorage.setItem(name, value);
  }
}
