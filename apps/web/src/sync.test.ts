import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { makeTask } from "@daybook/core";
import {
  DATABASE_VERSION,
  openDatabase,
  readAllStoresForBackup,
  saveTasks,
  loadSyncMeta,
  loadSyncEntityCache,
} from "./storage.js";
import { encodeQrMatrix, qrToSvgPath } from "./qr.js";
import {
  decodeRecoveryCode,
  decryptJson,
  encodeRecoveryCode,
  encryptJson,
  generatePairingCode,
  sha256Hex,
  generateVaultKeyBase64,
  importVaultKey,
  unwrapKeyWithPairingCode,
  wrapKeyWithPairingCode,
} from "./sync-crypto.js";
import {
  createPairingSession,
  createVaultAndEnableSync,
  deleteServerVault,
  joinVaultWithPairing,
  listVaultDevices,
  revokeVaultDevice,
  syncNow,
} from "./sync-client.js";
import { startLocalSyncServer } from "../../worker/dist/local-server.js";

const dbs: IDBDatabase[] = [];
const dbNames: string[] = [];
let serverClose: (() => Promise<void>) | null = null;

async function freshDb(prefix: string): Promise<IDBDatabase> {
  const name = `${prefix}-${Math.random().toString(36).slice(2)}`;
  dbNames.push(name);
  const db = await openDatabase(DATABASE_VERSION, name);
  dbs.push(db);
  return db;
}

afterEach(async () => {
  while (dbs.length > 0) dbs.pop()!.close();
  while (dbNames.length > 0) {
    const name = dbNames.pop()!;
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }
  if (serverClose) {
    await serverClose();
    serverClose = null;
  }
});

describe("sync crypto, qr, and two-device sync", () => {
  it("encrypts/decrypts AES-256-GCM JSON and rejects tampering", async () => {
    const keyBase64 = generateVaultKeyBase64();
    const key = await importVaultKey(keyBase64);
    const enc = await encryptJson(key, { title: "Secret dentist visit" });
    expect(enc.ciphertext).not.toContain("Secret");
    const dec = await decryptJson<{ title: string }>(
      key,
      enc.iv,
      enc.ciphertext,
    );
    expect(dec.title).toBe("Secret dentist visit");

    const otherKey = await importVaultKey(generateVaultKeyBase64());
    await expect(
      decryptJson(otherKey, enc.iv, enc.ciphertext),
    ).rejects.toThrow();
  });

  it("wraps/unwraps pairing keys and validates recovery code checksums", async () => {
    const keyBase64 = generateVaultKeyBase64();
    const code = generatePairingCode();
    const wrapped = await wrapKeyWithPairingCode(keyBase64, "vault-1", code);
    const unwrapped = await unwrapKeyWithPairingCode(
      code,
      wrapped.salt,
      wrapped.iv,
      wrapped.wrappedKey,
    );
    expect(unwrapped).toEqual({ vaultId: "vault-1", keyBase64 });
    const plain = code.replaceAll("-", "");
    expect(plain).toHaveLength(12);
    expect(wrapped.codeHash).toMatch(/^[0-9a-f]{64}$/);
    // A plain digest of the code would be quick to guess from a stolen database.
    expect(wrapped.codeHash).not.toBe(await sha256Hex(plain));
    expect(wrapped.codeHash).not.toBe(await sha256Hex(`daybook-pair-hash:${plain}`));

    await expect(
      unwrapKeyWithPairingCode(
        "ZZZZ-ZZZZ-ZZZZ",
        wrapped.salt,
        wrapped.iv,
        wrapped.wrappedKey,
      ),
    ).rejects.toThrow();

    const rec = await encodeRecoveryCode("vault-1", keyBase64);
    expect(rec.startsWith("DBK1.")).toBe(true);
    expect(await decodeRecoveryCode(rec)).toEqual({
      vaultId: "vault-1",
      keyBase64,
    });
    const tampered = `${rec.slice(0, -1)}${rec.endsWith("0") ? "1" : "0"}`;
    await expect(decodeRecoveryCode(tampered)).rejects.toThrow(/checksum/i);
  });

  it("encodes valid QR matrices and SVG paths for pairing payloads", () => {
    const matrix = encodeQrMatrix(
      "daybook://pair?s=http%3A%2F%2F127.0.0.1%3A8787&c=ABCD-EFGH",
    );
    expect(matrix).not.toBeNull();
    expect(matrix!.length).toBeGreaterThanOrEqual(21);
    const svg = qrToSvgPath(matrix!);
    expect(svg.size).toBe(matrix!.length + 8);
    expect(svg.path.length).toBeGreaterThan(100);
    // Finder pattern top-left corner is dark
    expect(matrix![0][0]).toBe(true);
    expect(matrix![1][1]).toBe(false);
    expect(matrix![3][3]).toBe(true);
    // Secondary format-info strips match primary top-left copy (ISO 18004)
    const size = matrix!.length;
    for (let i = 0; i <= 5; i += 1) {
      expect(matrix![size - 1 - i][8]).toBe(matrix![8][i]);
      expect(matrix![8][size - 1 - i]).toBe(matrix![i][8]);
    }
    expect(matrix![size - 7][8]).toBe(matrix![8][7]);
    expect(matrix![8][size - 7]).toBe(matrix![7][8]);
    expect(matrix![8][size - 8]).toBe(matrix![8][8]);
    // Over capacity returns null gracefully
    expect(encodeQrMatrix("x".repeat(200))).toBeNull();
  });

  it("syncs two devices end-to-end with offline edits, revoke, and blind server rows", async () => {
    const server = await startLocalSyncServer({ port: 0, dbPath: ":memory:" });
    serverClose = server.close;

    const androidDb = await freshDb("android");
    const iphoneDb = await freshDb("iphone");

    // Seed Android with a private task
    const task1 = { ...makeTask("Private interview prep", 30), id: "t-1" };
    await saveTasks(androidDb, [task1]);

    const { meta: androidMeta } = await createVaultAndEnableSync(
      androidDb,
      server.url,
      "S26 Ultra Private",
    );
    await syncNow(androidDb, { nowMs: () => 1_000 });

    // Pair iPhone using pairing session
    const pair = await createPairingSession(androidMeta);
    await joinVaultWithPairing(
      iphoneDb,
      pair.qrPayload,
      "",
      "iPhone 15 Pro Max Private",
    );
    const pullOnIphone = await syncNow(iphoneDb, { nowMs: () => 2_000 });
    expect(pullOnIphone.snapshot.tasks.map((t) => t.title)).toEqual([
      "Private interview prep",
    ]);

    // Verify stored SQLite server rows contain NO readable text
    const dump = JSON.stringify({
      vaults: server.raw.prepare("SELECT * FROM vaults").all(),
      devices: server.raw.prepare("SELECT * FROM devices").all(),
      records: server.raw.prepare("SELECT * FROM records").all(),
    });
    expect(dump).not.toContain("Private interview prep");
    expect(dump).not.toContain("S26 Ultra Private");
    expect(dump).not.toContain("iPhone 15 Pro Max Private");

    // Offline concurrent edits to DIFFERENT fields on the same task!
    await saveTasks(androidDb, [
      { ...task1, title: "Updated interview prep" },
    ]);
    await saveTasks(iphoneDb, [{ ...task1, minutes: 60, done: true }]);

    // Reconnect and sync both (skewed clocks)
    await syncNow(androidDb, { nowMs: () => 5_000 });
    await syncNow(iphoneDb, { nowMs: () => 4_000 });
    await syncNow(androidDb, { nowMs: () => 6_000 });

    const finalA = (await readAllStoresForBackup(androidDb)).tasks;
    const finalB = (await readAllStoresForBackup(iphoneDb)).tasks;
    expect(finalA).toEqual(finalB);
    expect(finalA[0].title).toBe("Updated interview prep");
    expect(finalA[0].minutes).toBe(60);
    expect(finalA[0].done).toBe(true);

    // Delete on iPhone -> propagates to Android
    await saveTasks(iphoneDb, []);
    await syncNow(iphoneDb, { nowMs: () => 7_000 });
    await syncNow(androidDb, { nowMs: () => 8_000 });
    expect((await readAllStoresForBackup(androidDb)).tasks).toEqual([]);

    // Verify cache keys have no double-prefix (every key is entity:<entity.id>)
    for (const db of [androidDb, iphoneDb]) {
      const cacheRows = await loadSyncEntityCache(db);
      for (const row of cacheRows) {
        expect(row.id).toBe(`entity:${row.entity.id}`);
      }
    }

    // List devices and revoke iPhone from Android
    const devices = await listVaultDevices(androidMeta);
    expect(devices).toHaveLength(2);
    const iphoneEntry = devices.find((d) => !d.isSelf)!;
    expect(iphoneEntry.label).toBe("iPhone 15 Pro Max Private");
    await revokeVaultDevice(androidMeta, iphoneEntry.id);

    await expect(syncNow(iphoneDb)).rejects.toThrow(/revoked/i);
    expect((await loadSyncMeta(iphoneDb))?.revoked).toBe(true);

    // Delete everything on server from Android
    await deleteServerVault(androidDb, androidMeta);
    expect(server.raw.prepare("SELECT COUNT(*) as n FROM records").get()).toEqual(
      { n: 0 },
    );
    expect(await loadSyncMeta(androidDb)).toBeNull();
  });

  it("merges pre-existing local tasks on join without duplicating sync cache keys", async () => {
    const server = await startLocalSyncServer({ port: 0, dbPath: ":memory:" });
    serverClose = server.close;

    const androidDb = await freshDb("android-join");
    const iphoneDb = await freshDb("iphone-join");

    const taskA = { ...makeTask("Android task", 30), id: "a-1" };
    const taskI = { ...makeTask("iPhone pre-existing task", 20), id: "i-1" };
    await saveTasks(androidDb, [taskA]);
    await saveTasks(iphoneDb, [taskI]);

    const { meta: androidMeta } = await createVaultAndEnableSync(
      androidDb,
      server.url,
      "S26 Ultra",
    );
    await syncNow(androidDb, { nowMs: () => 1_000 });

    const pair = await createPairingSession(androidMeta);
    await joinVaultWithPairing(iphoneDb, pair.qrPayload, "", "iPhone 15");
    await syncNow(iphoneDb, { nowMs: () => 2_000 });

    // Edit pre-existing iPhone task and sync again
    await saveTasks(iphoneDb, [
      taskA,
      { ...taskI, title: "iPhone edited task" },
    ]);
    await syncNow(iphoneDb, { nowMs: () => 3_000 });
    await syncNow(androidDb, { nowMs: () => 4_000 });

    const cacheI = await loadSyncEntityCache(iphoneDb);
    const idsI = cacheI.map((row) => row.id);
    expect(new Set(idsI).size).toBe(idsI.length);
    for (const row of cacheI) {
      expect(row.id).toBe(`entity:${row.entity.id}`);
    }

    const tasksA = (await readAllStoresForBackup(androidDb)).tasks;
    expect(tasksA.map((t) => t.title).sort()).toEqual([
      "Android task",
      "iPhone edited task",
    ]);
  });

  it("assigns a fresh opId when a pull merge updates a dirty cached entity", async () => {
    const server = await startLocalSyncServer({ port: 0, dbPath: ":memory:" });
    serverClose = server.close;

    const androidDb = await freshDb("android-opid");
    const iphoneDb = await freshDb("iphone-opid");

    const task = { ...makeTask("Original title", 30), id: "t-opid" };
    await saveTasks(androidDb, [task]);

    const { meta: androidMeta } = await createVaultAndEnableSync(
      androidDb,
      server.url,
      "S26 Ultra",
    );
    await syncNow(androidDb, { nowMs: () => 1_000 });

    const pair = await createPairingSession(androidMeta);
    await joinVaultWithPairing(iphoneDb, pair.qrPayload, "", "iPhone 15");
    await syncNow(iphoneDb, { nowMs: () => 2_000 });

    // Android edits title and pushes, but we drop the HTTP response so its
    // local cache stays dirty with an opId the server has already applied.
    await saveTasks(androidDb, [{ ...task, title: "Android title" }]);
    const dropPushOnce: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (String(input).endsWith("/v1/sync/push")) {
        throw new Error("Simulated dropped response");
      }
      return res;
    };
    await expect(
      syncNow(androidDb, { nowMs: () => 3_000, fetchImpl: dropPushOnce }),
    ).rejects.toThrow();

    // iPhone pulls Android's push, edits minutes, and pushes cleanly.
    await syncNow(iphoneDb, { nowMs: () => 4_000 });
    await saveTasks(iphoneDb, [
      { ...task, title: "Android title", minutes: 50 },
    ]);
    await syncNow(iphoneDb, { nowMs: () => 5_000 });

    // Android retries sync with NO new local edit: Step 2 merges iPhone's
    // minutes=50 into Android's dirty cached entity (which still holds the
    // already-applied opId from the dropped push) and MUST assign a fresh
    // opId so Step 3 is not silently dropped by server-side deduplication.
    const seqBefore = (
      server.raw.prepare("SELECT next_seq FROM vaults").get() as {
        next_seq: number;
      }
    ).next_seq;
    await syncNow(androidDb, { nowMs: () => 6_000 });
    const seqAfter = (
      server.raw.prepare("SELECT next_seq FROM vaults").get() as {
        next_seq: number;
      }
    ).next_seq;
    expect(seqAfter).toBeGreaterThan(seqBefore);
    await syncNow(iphoneDb, { nowMs: () => 7_000 });

    const tasksA = (await readAllStoresForBackup(androidDb)).tasks;
    const tasksI = (await readAllStoresForBackup(iphoneDb)).tasks;
    expect(tasksA).toEqual(tasksI);
    expect(tasksA[0].title).toBe("Android title");
    expect(tasksA[0].minutes).toBe(50);

    // Confirm the server's latest record actually contains the merged state.
    const cacheA = (await loadSyncEntityCache(androidDb)).find(
      (r) => r.entity.id === "task:t-opid",
    );
    expect(cacheA?.dirty).toBe(false);
  });

  it("keeps lastPullSeq and initialized unchanged when sync fails before cache commit", async () => {
    const server = await startLocalSyncServer({ port: 0, dbPath: ":memory:" });
    serverClose = server.close;

    const androidDb = await freshDb("android-cursor");
    const iphoneDb = await freshDb("iphone-cursor");

    await saveTasks(androidDb, [{ ...makeTask("First task", 20), id: "c-1" }]);
    const { meta: androidMeta } = await createVaultAndEnableSync(
      androidDb,
      server.url,
      "S26 Ultra",
    );
    await syncNow(androidDb, { nowMs: () => 1_000 });

    const pair = await createPairingSession(androidMeta);
    await joinVaultWithPairing(iphoneDb, pair.qrPayload, "", "iPhone 15");

    // Pre-existing local task triggers a push during initial join sync.
    // Fail that push so cacheCommitted stays false.
    await saveTasks(iphoneDb, [{ ...makeTask("Local task", 15), id: "c-2" }]);
    const failPush: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/v1/sync/push")) {
        throw new Error("Offline before push");
      }
      return fetch(input, init);
    };
    await expect(
      syncNow(iphoneDb, { nowMs: () => 2_000, fetchImpl: failPush }),
    ).rejects.toThrow();

    const metaAfterFail = await loadSyncMeta(iphoneDb);
    expect(metaAfterFail?.lastPullSeq).toBe(0);
    expect(metaAfterFail?.initialized).toBe(false);

    // Retry succeeds and pulls Android's task + pushes iPhone's task cleanly.
    await syncNow(iphoneDb, { nowMs: () => 3_000 });
    await syncNow(androidDb, { nowMs: () => 4_000 });
    const metaAfterRetry = await loadSyncMeta(iphoneDb);
    expect(metaAfterRetry?.initialized).toBe(true);
    expect((metaAfterRetry?.lastPullSeq ?? 0) > 0).toBe(true);
    expect(
      (await readAllStoresForBackup(iphoneDb)).tasks.map((t) => t.title).sort(),
    ).toEqual(["First task", "Local task"]);
    expect(
      (await readAllStoresForBackup(androidDb)).tasks.map((t) => t.title).sort(),
    ).toEqual(["First task", "Local task"]);
  });

  it("commits pulled cache before push so a push failure causes no phantom edit", async () => {
    const server = await startLocalSyncServer({ port: 0, dbPath: ":memory:" });
    serverClose = server.close;

    const androidDb = await freshDb("android-phantom");
    const iphoneDb = await freshDb("iphone-phantom");

    const shared = { ...makeTask("Old", 20), id: "p-1" };
    await saveTasks(androidDb, [shared]);
    const { meta: androidMeta } = await createVaultAndEnableSync(
      androidDb,
      server.url,
      "S26 Ultra",
    );
    await syncNow(androidDb, { nowMs: () => 1_000 });

    const pair = await createPairingSession(androidMeta);
    await joinVaultWithPairing(iphoneDb, pair.qrPayload, "", "iPhone 15");
    await syncNow(iphoneDb, { nowMs: () => 1_500 });

    // Android updates p-1 -> "New". iPhone has an unrelated dirty task p-2.
    await saveTasks(androidDb, [{ ...shared, title: "New" }]);
    await syncNow(androidDb, { nowMs: () => 2_000 });
    await saveTasks(iphoneDb, [shared, { ...makeTask("Local B", 15), id: "p-2" }]);

    // iPhone pulls "New" (applied to IndexedDB), then push fails.
    const failPush: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/v1/sync/push")) {
        throw new Error("Push failed after pull apply");
      }
      return fetch(input, init);
    };
    await expect(
      syncNow(iphoneDb, { nowMs: () => 2_200, fetchImpl: failPush }),
    ).rejects.toThrow();

    // Android updates p-1 -> "Newer" at ts=2500 before iPhone retries at ts=3000.
    await saveTasks(androidDb, [{ ...shared, title: "Newer" }]);
    await syncNow(androidDb, { nowMs: () => 2_500 });

    // On retry at ts=3000, iPhone must accept "Newer" rather than stamping
    // pulled "New" as a phantom local edit at ts=3000.
    await syncNow(iphoneDb, { nowMs: () => 3_000 });
    await syncNow(androidDb, { nowMs: () => 3_500 });

    const tasksA = (await readAllStoresForBackup(androidDb)).tasks;
    const tasksI = (await readAllStoresForBackup(iphoneDb)).tasks;
    expect(tasksI.find((t) => t.id === "p-1")?.title).toBe("Newer");
    expect(tasksA.find((t) => t.id === "p-1")?.title).toBe("Newer");
    expect(tasksA.find((t) => t.id === "p-2")?.title).toBe("Local B");
  });
});
