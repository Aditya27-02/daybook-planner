export const SYNC_ENTITY_KINDS = [
  "task",
  "project",
  "event",
  "habit",
  "reminder",
  "job",
  "settings",
  "money",
] as const;

export type SyncEntityKind = (typeof SYNC_ENTITY_KINDS)[number];

export const FREE_TIER_LIMITS = {
  workerRequestsPerDay: 100_000,
  workerCpuMsPerRequest: 10,
  d1RowsReadPerDay: 5_000_000,
  d1RowsWrittenPerDay: 100_000,
  d1StorageBytes: 5 * 1024 * 1024 * 1024,
  maxRequestBytes: 512 * 1024,
  maxPushBatchSize: 200,
  maxPullPageSize: 500,
  pairingCodeTtlMs: 10 * 60 * 1000,
  maxPairingAttempts: 5,
} as const;

export type Hlc = {
  ts: number;
  counter: number;
  deviceId: string;
};

export type SyncEntity = {
  id: string;
  kind: SyncEntityKind;
  data: Record<string, unknown>;
  clocks: Record<string, Hlc>;
  deleted: boolean;
  deletedClock: Hlc | null;
};

export type SyncEnvelope = {
  id: string;
  kind: SyncEntityKind;
  iv: string;
  ciphertext: string;
  opId: string;
  dueAt?: string | null;
};

export type SyncPullItem = {
  seq: number;
  id: string;
  kind: SyncEntityKind;
  iv: string;
  ciphertext: string;
  updatedAt: number;
  dueAt: string | null;
};

export const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** 12 symbols of 5 bits each: 60 bits, stretched with PBKDF2 before use. */
export const PAIRING_CODE_LENGTH = 12;

const KIND_SET = new Set<string>(SYNC_ENTITY_KINDS);

export function isSyncEntityKind(value: unknown): value is SyncEntityKind {
  return typeof value === "string" && KIND_SET.has(value);
}

export function isValidHlc(value: unknown): value is Hlc {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.ts === "number" &&
    Number.isInteger(record.ts) &&
    record.ts >= 0 &&
    typeof record.counter === "number" &&
    Number.isInteger(record.counter) &&
    record.counter >= 0 &&
    record.counter <= 1_000_000 &&
    typeof record.deviceId === "string" &&
    record.deviceId.trim().length > 0 &&
    record.deviceId.length <= 128
  );
}

export function initialHlc(deviceId: string, wallMs = 0): Hlc {
  return {
    ts: Math.max(0, Math.floor(wallMs)),
    counter: 0,
    deviceId,
  };
}

export function compareHlc(a: Hlc, b: Hlc): number {
  if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  if (a.deviceId === b.deviceId) return 0;
  return a.deviceId < b.deviceId ? -1 : 1;
}

export function tickHlc(local: Hlc, wallMs: number, deviceId: string): Hlc {
  const safeWall = Math.max(0, Math.floor(wallMs));
  if (safeWall > local.ts) {
    return { ts: safeWall, counter: 0, deviceId };
  }
  return { ts: local.ts, counter: local.counter + 1, deviceId };
}

export function receiveHlc(
  local: Hlc,
  remote: Hlc,
  wallMs: number,
  deviceId: string,
): Hlc {
  const safeWall = Math.max(0, Math.floor(wallMs));
  const maxTs = Math.max(safeWall, local.ts, remote.ts);
  if (maxTs === local.ts && maxTs === remote.ts) {
    return {
      ts: maxTs,
      counter: Math.max(local.counter, remote.counter) + 1,
      deviceId,
    };
  }
  if (maxTs === local.ts) {
    return { ts: maxTs, counter: local.counter + 1, deviceId };
  }
  if (maxTs === remote.ts) {
    return { ts: maxTs, counter: remote.counter + 1, deviceId };
  }
  return { ts: maxTs, counter: 0, deviceId };
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort();
  const pairs = keys.map(
    (key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`,
  );
  return `{${pairs.join(",")}}`;
}

export function areFieldValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return stableStringify(a) === stableStringify(b);
}

export function clonePlainValue<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function isValidSyncEntity(value: unknown): value is SyncEntity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    record.id.trim().length === 0 ||
    record.id.length > 256 ||
    !isSyncEntityKind(record.kind) ||
    !record.data ||
    typeof record.data !== "object" ||
    Array.isArray(record.data) ||
    !record.clocks ||
    typeof record.clocks !== "object" ||
    Array.isArray(record.clocks) ||
    typeof record.deleted !== "boolean"
  ) {
    return false;
  }
  if (record.deletedClock !== null && !isValidHlc(record.deletedClock)) {
    return false;
  }
  for (const [key, clock] of Object.entries(
    record.clocks as Record<string, unknown>,
  )) {
    if (!key || !isValidHlc(clock)) return false;
  }
  return true;
}

/** Deterministic per-field HLC merge with tombstones.
 *  Commutative, associative, and idempotent across offline edits,
 *  duplicates, reordering, and skewed clocks. */
export function mergeSyncEntity(
  local: SyncEntity | undefined,
  remote: SyncEntity,
): { entity: SyncEntity; changedLocal: boolean; changedRemote: boolean } {
  if (!local) {
    const copy: SyncEntity = {
      id: remote.id,
      kind: remote.kind,
      data: clonePlainValue(remote.data),
      clocks: clonePlainValue(remote.clocks),
      deleted: remote.deleted,
      deletedClock: remote.deletedClock ? { ...remote.deletedClock } : null,
    };
    return { entity: copy, changedLocal: true, changedRemote: false };
  }

  let changedLocal = false;
  let changedRemote = false;

  const mergedData: Record<string, unknown> = {};
  const mergedClocks: Record<string, Hlc> = {};
  const allKeys = new Set([
    ...Object.keys(local.data),
    ...Object.keys(remote.data),
    ...Object.keys(local.clocks),
    ...Object.keys(remote.clocks),
  ]);

  for (const key of allKeys) {
    const localClock = Object.hasOwn(local.clocks, key)
      ? local.clocks[key]
      : undefined;
    const remoteClock = Object.hasOwn(remote.clocks, key)
      ? remote.clocks[key]
      : undefined;
    const hasLocalVal = Object.hasOwn(local.data, key);
    const hasRemoteVal = Object.hasOwn(remote.data, key);

    let winner: "local" | "remote";
    if (localClock && !remoteClock) {
      winner = "local";
    } else if (!localClock && remoteClock) {
      winner = "remote";
    } else if (localClock && remoteClock) {
      const cmp = compareHlc(localClock, remoteClock);
      if (cmp > 0) winner = "local";
      else if (cmp < 0) winner = "remote";
      else {
        const lStr = stableStringify(local.data[key]);
        const rStr = stableStringify(remote.data[key]);
        winner = lStr >= rStr ? "local" : "remote";
      }
    } else {
      winner = hasLocalVal ? "local" : "remote";
    }

    const winClock = winner === "local" ? localClock : remoteClock;
    const winHasVal = winner === "local" ? hasLocalVal : hasRemoteVal;
    const winVal = winner === "local" ? local.data[key] : remote.data[key];

    if (winClock) mergedClocks[key] = { ...winClock };
    if (winHasVal && winVal !== undefined) {
      mergedData[key] = clonePlainValue(winVal);
    }

    const localVal = hasLocalVal ? local.data[key] : undefined;
    const remoteVal = hasRemoteVal ? remote.data[key] : undefined;
    const mergedVal = mergedData[key];
    if (
      !areFieldValuesEqual(localVal, mergedVal) ||
      (localClock && winClock && compareHlc(localClock, winClock) !== 0) ||
      (!localClock && Boolean(winClock))
    ) {
      changedLocal = true;
    }
    if (
      !areFieldValuesEqual(remoteVal, mergedVal) ||
      (remoteClock && winClock && compareHlc(remoteClock, winClock) !== 0) ||
      (!remoteClock && Boolean(winClock))
    ) {
      changedRemote = true;
    }
  }

  let deleted = local.deleted;
  let deletedClock = local.deletedClock ? { ...local.deletedClock } : null;
  if (local.deletedClock && !remote.deletedClock) {
    deleted = local.deleted;
    deletedClock = { ...local.deletedClock };
    changedRemote = true;
  } else if (!local.deletedClock && remote.deletedClock) {
    deleted = remote.deleted;
    deletedClock = { ...remote.deletedClock };
    changedLocal = true;
  } else if (local.deletedClock && remote.deletedClock) {
    const cmp = compareHlc(local.deletedClock, remote.deletedClock);
    if (cmp > 0) {
      deleted = local.deleted;
      deletedClock = { ...local.deletedClock };
      changedRemote = true;
    } else if (cmp < 0) {
      deleted = remote.deleted;
      deletedClock = { ...remote.deletedClock };
      changedLocal = true;
    } else if (local.deleted !== remote.deleted) {
      // Tie-break same HLC delete vs restore deterministically: tombstone wins
      deleted = true;
      if (!local.deleted) changedLocal = true;
      if (!remote.deleted) changedRemote = true;
    }
  }

  return {
    entity: {
      id: local.id,
      kind: local.kind,
      data: mergedData,
      clocks: mergedClocks,
      deleted,
      deletedClock,
    },
    changedLocal,
    changedRemote,
  };
}

export function isEntityEffectivelyDeleted(entity: SyncEntity): boolean {
  return entity.deleted;
}

export function reconcileEntityWithLocal(
  kind: SyncEntityKind,
  id: string,
  localData: Record<string, unknown> | undefined,
  previous: SyncEntity | undefined,
  clock: Hlc,
  wallMs: number,
  deviceId: string,
): { entity: SyncEntity | null; clock: Hlc; changed: boolean } {
  let nextClock = clock;

  if (!localData) {
    if (!previous || previous.deleted) {
      return { entity: previous ?? null, clock: nextClock, changed: false };
    }
    nextClock = tickHlc(nextClock, wallMs, deviceId);
    return {
      entity: {
        ...previous,
        deleted: true,
        deletedClock: { ...nextClock },
      },
      clock: nextClock,
      changed: true,
    };
  }

  if (!previous) {
    const clocks: Record<string, Hlc> = {};
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(localData)) {
      if (value === undefined) continue;
      nextClock = tickHlc(nextClock, wallMs, deviceId);
      data[key] = clonePlainValue(value);
      clocks[key] = { ...nextClock };
    }
    return {
      entity: {
        id,
        kind,
        data,
        clocks,
        deleted: false,
        deletedClock: null,
      },
      clock: nextClock,
      changed: true,
    };
  }

  let changed = false;
  const data = clonePlainValue(previous.data);
  const clocks = clonePlainValue(previous.clocks);
  const keys = new Set([
    ...Object.keys(previous.data),
    ...Object.keys(localData),
  ]);
  for (const key of keys) {
    const prevVal = previous.data[key];
    const nextVal = localData[key];
    if (areFieldValuesEqual(prevVal, nextVal)) continue;
    nextClock = tickHlc(nextClock, wallMs, deviceId);
    clocks[key] = { ...nextClock };
    if (nextVal === undefined) {
      delete data[key];
    } else {
      data[key] = clonePlainValue(nextVal);
    }
    changed = true;
  }

  let deleted = previous.deleted;
  let deletedClock = previous.deletedClock
    ? { ...previous.deletedClock }
    : null;
  if (previous.deleted) {
    nextClock = tickHlc(nextClock, wallMs, deviceId);
    deleted = false;
    deletedClock = { ...nextClock };
    changed = true;
  }

  if (!changed) {
    return { entity: previous, clock: nextClock, changed: false };
  }
  return {
    entity: { id, kind, data, clocks, deleted, deletedClock },
    clock: nextClock,
    changed: true,
  };
}

export function normalizePairingCode(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatPairingCode(normalized: string): string {
  const clean = normalizePairingCode(normalized);
  return (clean.slice(0, PAIRING_CODE_LENGTH).match(/.{1,4}/g) ?? []).join("-");
}

export function isValidPairingCode(input: string): boolean {
  const clean = normalizePairingCode(input);
  if (clean.length !== PAIRING_CODE_LENGTH) return false;
  for (const ch of clean) {
    if (!PAIRING_ALPHABET.includes(ch)) return false;
  }
  return true;
}

export function normalizeServerUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid sync server URL (e.g. http://127.0.0.1:8787).");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Sync server URL must start with https:// or http://.");
  }
  const isLocal =
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol === "http:" && !isLocal) {
    throw new Error(
      "Use https:// for remote sync servers. http:// is only allowed on localhost.",
    );
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

export function buildPairingPayload(serverUrl: string, code: string): string {
  const normalizedUrl = normalizeServerUrl(serverUrl);
  const formattedCode = formatPairingCode(code);
  const params = new URLSearchParams({
    s: normalizedUrl,
    c: formattedCode,
  });
  return `daybook://pair?${params.toString()}`;
}

export function parsePairingInput(
  raw: string,
  fallbackServerUrl?: string,
): { serverUrl: string; code: string } {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith("daybook://pair?")) {
    const parsed = new URL(trimmed);
    const serverParam = parsed.searchParams.get("s") ?? "";
    const codeParam = parsed.searchParams.get("c") ?? "";
    const serverUrl = normalizeServerUrl(serverParam);
    if (!isValidPairingCode(codeParam)) {
      throw new Error("Pairing code in QR payload is not valid.");
    }
    return { serverUrl, code: formatPairingCode(codeParam) };
  }
  if (!isValidPairingCode(trimmed)) {
    throw new Error(
      "Enter the 12-character pairing code (for example, ABCD-EFGH-JKLM).",
    );
  }
  const serverUrl = normalizeServerUrl(fallbackServerUrl ?? "");
  return { serverUrl, code: formatPairingCode(trimmed) };
}

export function opaqueEntityStorageKey(
  kind: SyncEntityKind,
  entityId: string,
): string {
  return `${kind}:${entityId}`;
}

export function syncEnvelopeDueAt(
  kind: SyncEntityKind,
  data: Record<string, unknown>,
  deleted: boolean,
): string | null {
  if (deleted) return null;
  if (kind === "reminder" && typeof data.at === "string") {
    return typeof data.snoozedUntil === "string" ? data.snoozedUntil : data.at;
  }
  return null;
}

export function validateSyncEnvelope(
  value: unknown,
): { ok: true; envelope: SyncEnvelope } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "Invalid sync envelope." };
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    record.id.trim().length === 0 ||
    record.id.length > 256
  ) {
    return { ok: false, error: "Sync envelope id must be 1-256 characters." };
  }
  if (!isSyncEntityKind(record.kind)) {
    return { ok: false, error: "Sync envelope kind is invalid." };
  }
  if (
    typeof record.iv !== "string" ||
    record.iv.length < 12 ||
    record.iv.length > 64
  ) {
    return { ok: false, error: "Sync envelope iv is invalid." };
  }
  if (
    typeof record.ciphertext !== "string" ||
    record.ciphertext.length < 16 ||
    record.ciphertext.length > 200_000
  ) {
    return { ok: false, error: "Sync envelope ciphertext is invalid." };
  }
  if (
    typeof record.opId !== "string" ||
    record.opId.trim().length === 0 ||
    record.opId.length > 128
  ) {
    return { ok: false, error: "Sync envelope opId is invalid." };
  }
  if (
    record.dueAt !== undefined &&
    record.dueAt !== null &&
    (typeof record.dueAt !== "string" || record.dueAt.length > 64)
  ) {
    return { ok: false, error: "Sync envelope dueAt is invalid." };
  }
  return {
    ok: true,
    envelope: {
      id: record.id,
      kind: record.kind,
      iv: record.iv,
      ciphertext: record.ciphertext,
      opId: record.opId,
      dueAt: record.dueAt ?? null,
    },
  };
}
