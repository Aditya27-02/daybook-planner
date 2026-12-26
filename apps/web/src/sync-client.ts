import {
  buildPairingPayload,
  initialHlc,
  isValidMoneyState,
  isValidSyncEntity,
  mergeSyncEntity,
  moneyStateForSync,
  normalizeServerUrl,
  opaqueEntityStorageKey,
  parsePairingInput,
  receiveHlc,
  reconcileEntityWithLocal,
  syncEnvelopeDueAt,
  type Event,
  type Habit,
  type Job,
  type MoneyState,
  type Reminder,
  type SyncEntity,
  type SyncEntityKind,
  type SyncEnvelope,
  type SyncPullItem,
  type Task,
} from "@daybook/core";
import {
  clearSyncStore,
  loadMoneyState,
  loadSyncEntityCache,
  loadSyncMeta,
  readAllStoresForBackup,
  replaceBackupData,
  saveMoneyState,
  saveSyncEntityCache,
  saveSyncMeta,
  type DaybookSettings,
  type ProjectRecord,
  type SyncEntityCacheRecord,
  type SyncMetaRecord,
} from "./storage.js";
import {
  decryptJson,
  encodeRecoveryCode,
  encryptJson,
  generatePairingCode,
  generateVaultKeyBase64,
  importVaultKey,
  pairingCodeHash,
  unwrapKeyWithPairingCode,
  wrapKeyWithPairingCode,
} from "./sync-crypto.js";

export type LocalSnapshot = {
  tasks: Task[];
  projects: ProjectRecord[];
  events: Event[];
  habits: Habit[];
  reminders: Reminder[];
  jobs: Job[];
  settings: DaybookSettings;
};

export type SyncDeviceView = {
  id: string;
  label: string;
  createdAt: number;
  lastSeenAt: number;
  revokedAt: number | null;
  isSelf: boolean;
};

export type SyncRunResult = {
  meta: SyncMetaRecord;
  snapshot: LocalSnapshot;
  pushed: number;
  pulled: number;
  applied: number;
};

type ApiErrorBody = {
  error?: string;
  message?: string;
};

export class SyncApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiFetch<T>(
  serverUrl: string,
  path: string,
  init: RequestInit & { token?: string; fetchImpl?: typeof fetch } = {},
): Promise<T> {
  const { token, fetchImpl = fetch, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (rest.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  let response: Response;
  try {
    response = await fetchImpl(`${serverUrl}${path}`, {
      ...rest,
      headers,
    });
  } catch {
    throw new SyncApiError(
      0,
      "network_error",
      "Could not reach the sync server. Your changes are saved on this device.",
    );
  }
  const text = await response.text();
  let body: unknown = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = {};
    }
  }
  if (!response.ok) {
    const err = body as ApiErrorBody;
    throw new SyncApiError(
      response.status,
      err.error ?? "request_failed",
      err.message ?? `Sync request failed (${response.status}).`,
    );
  }
  return body as T;
}

export function defaultDeviceLabel(userAgent = ""): string {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/Android/i.test(userAgent)) return "Android phone";
  return "Browser device";
}

function cacheIdFor(opaqueId: string): string {
  return `entity:${opaqueId}`;
}

function snapshotToRecordMap(
  snapshot: LocalSnapshot,
  money?: MoneyState | null,
): Map<string, { kind: SyncEntityKind; id: string; data: Record<string, unknown> }> {
  const map = new Map<
    string,
    { kind: SyncEntityKind; id: string; data: Record<string, unknown> }
  >();
  const addList = (kind: SyncEntityKind, list: { id: string }[]) => {
    for (const item of list) {
      map.set(opaqueEntityStorageKey(kind, item.id), {
        kind,
        id: item.id,
        data: item as unknown as Record<string, unknown>,
      });
    }
  };
  addList("task", snapshot.tasks);
  addList("project", snapshot.projects);
  addList("event", snapshot.events);
  addList("habit", snapshot.habits);
  addList("reminder", snapshot.reminders);
  addList("job", snapshot.jobs);
  map.set(opaqueEntityStorageKey("settings", "main"), {
    kind: "settings",
    id: "main",
    data: snapshot.settings as unknown as Record<string, unknown>,
  });
  // Money sync is strictly opt-in (off by default) and strips raw originals.
  if (money && money.syncEnabled) {
    map.set(opaqueEntityStorageKey("money", "main"), {
      kind: "money",
      id: "main",
      data: moneyStateForSync(money) as unknown as Record<string, unknown>,
    });
  }
  return map;
}

function cacheMapToSnapshot(
  cache: Map<string, SyncEntityCacheRecord>,
  fallbackSettings: DaybookSettings,
): LocalSnapshot {
  const tasks: Task[] = [];
  const projects: ProjectRecord[] = [];
  const events: Event[] = [];
  const habits: Habit[] = [];
  const reminders: Reminder[] = [];
  const jobs: Job[] = [];
  let settings: DaybookSettings = fallbackSettings;

  for (const record of cache.values()) {
    const { entity } = record;
    if (entity.deleted) continue;
    switch (entity.kind) {
      case "task":
        tasks.push(entity.data as unknown as Task);
        break;
      case "project":
        projects.push(entity.data as unknown as ProjectRecord);
        break;
      case "event":
        events.push(entity.data as unknown as Event);
        break;
      case "habit":
        habits.push(entity.data as unknown as Habit);
        break;
      case "reminder":
        reminders.push(entity.data as unknown as Reminder);
        break;
      case "job":
        jobs.push(entity.data as unknown as Job);
        break;
      case "settings":
        settings = entity.data as unknown as DaybookSettings;
        break;
    }
  }
  return { tasks, projects, events, habits, reminders, jobs, settings };
}

export async function createVaultAndEnableSync(
  db: IDBDatabase,
  rawServerUrl: string,
  deviceLabel: string,
  fetchImpl?: typeof fetch,
): Promise<{ meta: SyncMetaRecord; recoveryCode: string }> {
  const serverUrl = normalizeServerUrl(rawServerUrl);
  const keyBase64 = generateVaultKeyBase64();
  const key = await importVaultKey(keyBase64);
  const labelEnc = await encryptJson(key, {
    label: deviceLabel.trim() || "Daybook device",
  });

  const created = await apiFetch<{
    vaultId: string;
    deviceId: string;
    deviceToken: string;
  }>(serverUrl, "/v1/vaults", {
    method: "POST",
    body: JSON.stringify({
      labelIv: labelEnc.iv,
      labelCiphertext: labelEnc.ciphertext,
    }),
    fetchImpl,
  });

  const meta: SyncMetaRecord = {
    id: "meta",
    serverUrl,
    vaultId: created.vaultId,
    deviceId: created.deviceId,
    deviceToken: created.deviceToken,
    keyBase64,
    deviceLabel: deviceLabel.trim() || "Daybook device",
    lastPullSeq: 0,
    initialized: true,
    hlc: initialHlc(created.deviceId, Date.now()),
  };
  await clearSyncStore(db);
  await saveSyncMeta(db, meta);
  const recoveryCode = await encodeRecoveryCode(meta.vaultId, meta.keyBase64);
  return { meta, recoveryCode };
}

export async function createPairingSession(
  meta: SyncMetaRecord,
  fetchImpl?: typeof fetch,
): Promise<{ code: string; qrPayload: string; expiresAt: number }> {
  const code = generatePairingCode();
  const wrapped = await wrapKeyWithPairingCode(
    meta.keyBase64,
    meta.vaultId,
    code,
  );
  const res = await apiFetch<{ expiresAt: number }>(
    meta.serverUrl,
    "/v1/pair",
    {
      method: "POST",
      token: meta.deviceToken,
      body: JSON.stringify(wrapped),
      fetchImpl,
    },
  );
  return {
    code,
    qrPayload: buildPairingPayload(meta.serverUrl, code),
    expiresAt: res.expiresAt,
  };
}

export async function joinVaultWithPairing(
  db: IDBDatabase,
  rawPairingInput: string,
  fallbackServerUrl: string,
  deviceLabel: string,
  fetchImpl?: typeof fetch,
): Promise<SyncMetaRecord> {
  const { serverUrl, code } = parsePairingInput(
    rawPairingInput,
    fallbackServerUrl,
  );
  const codeHash = await pairingCodeHash(code);
  const claimed = await apiFetch<{
    vaultId: string;
    deviceId: string;
    deviceToken: string;
    salt: string;
    iv: string;
    wrappedKey: string;
  }>(serverUrl, "/v1/pair/claim", {
    method: "POST",
    body: JSON.stringify({ codeHash }),
    fetchImpl,
  });

  const unwrapped = await unwrapKeyWithPairingCode(
    code,
    claimed.salt,
    claimed.iv,
    claimed.wrappedKey,
  );
  const key = await importVaultKey(unwrapped.keyBase64);
  const label = deviceLabel.trim() || "Daybook device";
  const labelEnc = await encryptJson(key, { label });
  try {
    await apiFetch(serverUrl, "/v1/devices/self", {
      method: "PATCH",
      token: claimed.deviceToken,
      body: JSON.stringify({
        labelIv: labelEnc.iv,
        labelCiphertext: labelEnc.ciphertext,
      }),
      fetchImpl,
    });
  } catch {
    // Non-fatal: device label stays generic if PATCH fails.
  }

  const meta: SyncMetaRecord = {
    id: "meta",
    serverUrl,
    vaultId: unwrapped.vaultId,
    deviceId: claimed.deviceId,
    deviceToken: claimed.deviceToken,
    keyBase64: unwrapped.keyBase64,
    deviceLabel: label,
    lastPullSeq: 0,
    initialized: false,
    hlc: initialHlc(claimed.deviceId, Date.now()),
  };
  await clearSyncStore(db);
  await saveSyncMeta(db, meta);
  return meta;
}

export async function getRecoveryCode(meta: SyncMetaRecord): Promise<string> {
  return encodeRecoveryCode(meta.vaultId, meta.keyBase64);
}

export async function syncNow(
  db: IDBDatabase,
  options?: { nowMs?: () => number; fetchImpl?: typeof fetch },
): Promise<SyncRunResult> {
  const meta = await loadSyncMeta(db);
  if (!meta) {
    throw new Error("Sync is not connected on this device.");
  }
  if (meta.revoked) {
    throw new SyncApiError(
      401,
      "device_revoked",
      "This device was revoked and disconnected from sync. Local data is safe.",
    );
  }
  const nowMs = options?.nowMs ? options.nowMs() : Date.now();
  const fetchImpl = options?.fetchImpl;
  const key = await importVaultKey(meta.keyBase64);

  const cachedList = await loadSyncEntityCache(db);
  const cacheMap = new Map<string, SyncEntityCacheRecord>();
  for (const record of cachedList) {
    cacheMap.set(record.entity.id, record);
  }

  let currentMeta: SyncMetaRecord = { ...meta };
  const committedPullSeq = meta.lastPullSeq;
  const committedInitialized = meta.initialized;
  let cacheCommitted = false;
  let snapshot = await readAllStoresForBackup(db);
  const localMoney = await loadMoneyState(db).catch(() => null);
  const moneySyncEnabled = Boolean(localMoney?.syncEnabled);
  let pushed = 0;
  let pulled = 0;
  let applied = 0;
  const changedCache = new Map<string, SyncEntityCacheRecord>();

  // Step 1: On an already-initialized device, reconcile offline local edits
  // BEFORE pulling remote changes so concurrent edits merge with true HLCs.
  if (currentMeta.initialized) {
    const localMap = snapshotToRecordMap(snapshot, localMoney);
    const allIds = new Set([...localMap.keys(), ...cacheMap.keys()]);
    for (const opaqueId of allIds) {
      const localEntry = localMap.get(opaqueId);
      const cached = cacheMap.get(opaqueId);
      const kind = localEntry?.kind ?? cached!.entity.kind;
      // Never sync or tombstone money records while Money sync is off.
      if (kind === "money" && !moneySyncEnabled) continue;
      const res = reconcileEntityWithLocal(
        kind,
        opaqueId,
        localEntry?.data,
        cached?.entity,
        currentMeta.hlc,
        nowMs,
        currentMeta.deviceId,
      );
      currentMeta = { ...currentMeta, hlc: res.clock };
      if (res.changed && res.entity) {
        const updated: SyncEntityCacheRecord = {
          id: cacheIdFor(res.entity.id),
          entity: res.entity,
          dirty: true,
          dirtyOpId: crypto.randomUUID(),
        };
        cacheMap.set(opaqueId, updated);
        changedCache.set(opaqueId, updated);
      }
    }
    if (changedCache.size > 0) {
      await saveSyncEntityCache(db, [...changedCache.values()]);
      await saveSyncMeta(db, currentMeta);
    }
  }

  try {
    // Step 2: Pull all remote changes since lastPullSeq (resumable pages).
    let hasMore = true;
    while (hasMore) {
      const page = await apiFetch<{
        changes: SyncPullItem[];
        nextSeq: number;
        hasMore: boolean;
      }>(
        currentMeta.serverUrl,
        `/v1/sync/pull?since=${currentMeta.lastPullSeq}&limit=200`,
        { method: "GET", token: currentMeta.deviceToken, fetchImpl },
      );

      for (const item of page.changes) {
        pulled += 1;
        let decrypted: unknown;
        try {
          decrypted = await decryptJson(key, item.iv, item.ciphertext);
        } catch {
          throw new Error(
            "Could not decrypt a synced record. Check your recovery key.",
          );
        }
        if (!isValidSyncEntity(decrypted)) {
          throw new Error("A synced record was damaged and could not be applied.");
        }
        const remoteEntity = decrypted as SyncEntity;
        // Skip remote money updates while Money sync is off on this device.
        if (remoteEntity.kind === "money" && !moneySyncEnabled) continue;
        for (const clock of Object.values(remoteEntity.clocks)) {
          currentMeta = {
            ...currentMeta,
            hlc: receiveHlc(
              currentMeta.hlc,
              clock,
              nowMs,
              currentMeta.deviceId,
            ),
          };
        }
        if (remoteEntity.deletedClock) {
          currentMeta = {
            ...currentMeta,
            hlc: receiveHlc(
              currentMeta.hlc,
              remoteEntity.deletedClock,
              nowMs,
              currentMeta.deviceId,
            ),
          };
        }

        const existing = cacheMap.get(remoteEntity.id);
        const merged = mergeSyncEntity(existing?.entity, remoteEntity);
        if (merged.changedLocal || merged.changedRemote || !existing) {
          const needsPush = existing?.dirty || merged.changedRemote;
          const updated: SyncEntityCacheRecord = {
            id: cacheIdFor(merged.entity.id),
            entity: merged.entity,
            dirty: Boolean(needsPush),
            dirtyOpId: needsPush ? crypto.randomUUID() : null,
          };
          cacheMap.set(remoteEntity.id, updated);
          changedCache.set(remoteEntity.id, updated);
          if (merged.changedLocal || !existing) {
            applied += 1;
          }
        }
      }

      currentMeta = {
        ...currentMeta,
        lastPullSeq: Math.max(currentMeta.lastPullSeq, page.nextSeq),
      };
      hasMore = page.hasMore;
    }

    // If this device just joined an existing vault, merge any local items
    // the user already had (ignoring unmodified defaults if remote settings exist).
    if (!currentMeta.initialized) {
      const localMap = snapshotToRecordMap(snapshot, localMoney);
      for (const [opaqueId, localEntry] of localMap.entries()) {
        if (localEntry.kind === "settings" && cacheMap.has(opaqueId)) {
          continue;
        }
        const cached = cacheMap.get(opaqueId);
        const res = reconcileEntityWithLocal(
          localEntry.kind,
          opaqueId,
          localEntry.data,
          cached?.entity,
          currentMeta.hlc,
          nowMs,
          currentMeta.deviceId,
        );
        currentMeta = { ...currentMeta, hlc: res.clock };
        if (res.changed && res.entity) {
          const updated: SyncEntityCacheRecord = {
            id: cacheIdFor(opaqueId),
            entity: res.entity,
            dirty: true,
            dirtyOpId: crypto.randomUUID(),
          };
          cacheMap.set(opaqueId, updated);
          changedCache.set(opaqueId, updated);
        }
      }
      currentMeta = { ...currentMeta, initialized: true };
    }

    if (applied > 0 || !meta.initialized) {
      snapshot = cacheMapToSnapshot(cacheMap, snapshot.settings);
      await replaceBackupData(db, snapshot);
      if (moneySyncEnabled && localMoney) {
        const cachedMoney = cacheMap.get(opaqueEntityStorageKey("money", "main"));
        if (cachedMoney && !cachedMoney.entity.deleted) {
          const candidate = cachedMoney.entity.data;
          if (isValidMoneyState(candidate)) {
            await saveMoneyState(db, {
              ...candidate,
              originals: localMoney.originals,
              keepOriginals: localMoney.keepOriginals,
              lockEnabled: localMoney.lockEnabled,
              syncEnabled: true,
            });
          }
        }
      }
      if (changedCache.size > 0) {
        await saveSyncEntityCache(db, [...changedCache.values()]);
      }
    }

    // Step 3: Push all dirty entities in bounded encrypted chunks.
    const dirtyRecords = [...cacheMap.values()].filter(
      (rec) => rec.dirty && (rec.entity.kind !== "money" || moneySyncEnabled),
    );
    for (let i = 0; i < dirtyRecords.length; i += 100) {
      const chunk = dirtyRecords.slice(i, i + 100);
      const envelopes: SyncEnvelope[] = [];
      for (const rec of chunk) {
        const encrypted = await encryptJson(key, rec.entity);
        envelopes.push({
          id: rec.entity.id,
          kind: rec.entity.kind,
          iv: encrypted.iv,
          ciphertext: encrypted.ciphertext,
          opId: rec.dirtyOpId ?? crypto.randomUUID(),
          dueAt: syncEnvelopeDueAt(
            rec.entity.kind,
            rec.entity.data,
            rec.entity.deleted,
          ),
        });
      }
      const res = await apiFetch<{
        accepted: { id: string; opId: string; seq: number }[];
        latestSeq: number;
      }>(currentMeta.serverUrl, "/v1/sync/push", {
        method: "POST",
        token: currentMeta.deviceToken,
        body: JSON.stringify({ items: envelopes }),
        fetchImpl,
      });
      pushed += res.accepted.length;
      for (const rec of chunk) {
        const clean: SyncEntityCacheRecord = {
          ...rec,
          dirty: false,
          dirtyOpId: null,
        };
        cacheMap.set(rec.entity.id, clean);
        changedCache.set(rec.entity.id, clean);
      }
    }

    currentMeta = {
      ...currentMeta,
      lastSyncAt: new Date(nowMs).toISOString(),
      lastError: undefined,
    };
    if (changedCache.size > 0) {
      await saveSyncEntityCache(db, [...changedCache.values()]);
    }
    cacheCommitted = true;
    await saveSyncMeta(db, currentMeta);

    return { meta: currentMeta, snapshot, pushed, pulled, applied };
  } catch (reason) {
    const isRevoked =
      reason instanceof SyncApiError && reason.code === "device_revoked";
    const errMsg =
      reason instanceof Error ? reason.message : "Sync failed unexpectedly.";
    currentMeta = {
      ...currentMeta,
      lastPullSeq: cacheCommitted ? currentMeta.lastPullSeq : committedPullSeq,
      initialized: cacheCommitted
        ? currentMeta.initialized
        : committedInitialized,
      lastError: errMsg,
      ...(isRevoked ? { revoked: true } : {}),
    };
    await saveSyncMeta(db, currentMeta);
    throw reason;
  }
}

export async function listVaultDevices(
  meta: SyncMetaRecord,
  fetchImpl?: typeof fetch,
): Promise<SyncDeviceView[]> {
  const key = await importVaultKey(meta.keyBase64);
  const res = await apiFetch<{
    selfId: string;
    devices: {
      id: string;
      labelIv: string | null;
      labelCiphertext: string | null;
      createdAt: number;
      lastSeenAt: number;
      revokedAt: number | null;
    }[];
  }>(meta.serverUrl, "/v1/devices", {
    method: "GET",
    token: meta.deviceToken,
    fetchImpl,
  });

  const views: SyncDeviceView[] = [];
  for (const d of res.devices) {
    let label = d.id === res.selfId ? meta.deviceLabel : "Paired device";
    if (d.labelIv && d.labelCiphertext) {
      try {
        const decrypted = await decryptJson<{ label?: string }>(
          key,
          d.labelIv,
          d.labelCiphertext,
        );
        if (typeof decrypted.label === "string" && decrypted.label.trim()) {
          label = decrypted.label.trim();
        }
      } catch {
        label = "Device (unreadable label)";
      }
    }
    views.push({
      id: d.id,
      label,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      revokedAt: d.revokedAt,
      isSelf: d.id === res.selfId,
    });
  }
  return views;
}

export async function revokeVaultDevice(
  meta: SyncMetaRecord,
  targetDeviceId: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  await apiFetch(
    meta.serverUrl,
    `/v1/devices/${encodeURIComponent(targetDeviceId)}`,
    {
      method: "DELETE",
      token: meta.deviceToken,
      fetchImpl,
    },
  );
}

export async function deleteServerVault(
  db: IDBDatabase,
  meta: SyncMetaRecord,
  fetchImpl?: typeof fetch,
): Promise<void> {
  await apiFetch(meta.serverUrl, "/v1/vault", {
    method: "DELETE",
    token: meta.deviceToken,
    fetchImpl,
  });
  await clearSyncStore(db);
}

export async function disconnectLocalSync(db: IDBDatabase): Promise<void> {
  await clearSyncStore(db);
}
