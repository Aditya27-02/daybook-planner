import { describe, expect, it } from "vitest";
import {
  buildPairingPayload,
  compareHlc,
  formatPairingCode,
  initialHlc,
  isValidPairingCode,
  mergeSyncEntity,
  normalizeServerUrl,
  parsePairingInput,
  receiveHlc,
  reconcileEntityWithLocal,
  tickHlc,
  validateSyncEnvelope,
  type SyncEntity,
} from "./sync.js";

describe("sync HLC and merge", () => {
  it("ticks monotonically even when the wall clock jumps backwards", () => {
    const start = initialHlc("dev-a", 10_000);
    const t1 = tickHlc(start, 9_000, "dev-a");
    expect(t1).toEqual({ ts: 10_000, counter: 1, deviceId: "dev-a" });
    const t2 = tickHlc(t1, 10_000, "dev-a");
    expect(t2).toEqual({ ts: 10_000, counter: 2, deviceId: "dev-a" });
    const t3 = tickHlc(t2, 12_500, "dev-a");
    expect(t3).toEqual({ ts: 12_500, counter: 0, deviceId: "dev-a" });
    expect(compareHlc(t1, t2)).toBeLessThan(0);
    expect(compareHlc(t2, t3)).toBeLessThan(0);
  });

  it("merges skewed remote clocks cleanly", () => {
    const local = { ts: 1_000, counter: 3, deviceId: "dev-a" };
    const remote = { ts: 50_000, counter: 7, deviceId: "dev-b" };
    const next = receiveHlc(local, remote, 1_100, "dev-a");
    expect(next).toEqual({ ts: 50_000, counter: 8, deviceId: "dev-a" });
  });

  it("preserves concurrent edits to different fields and converges identically", () => {
    const base: SyncEntity = {
      id: "task:1",
      kind: "task",
      data: { id: "1", title: "Original", minutes: 30, done: false },
      clocks: {
        id: { ts: 100, counter: 0, deviceId: "dev-a" },
        title: { ts: 100, counter: 0, deviceId: "dev-a" },
        minutes: { ts: 100, counter: 0, deviceId: "dev-a" },
        done: { ts: 100, counter: 0, deviceId: "dev-a" },
      },
      deleted: false,
      deletedClock: null,
    };

    const devA = reconcileEntityWithLocal(
      "task",
      "task:1",
      { id: "1", title: "Call bank", minutes: 30, done: false },
      base,
      { ts: 100, counter: 0, deviceId: "dev-a" },
      200,
      "dev-a",
    ).entity!;

    const devB = reconcileEntityWithLocal(
      "task",
      "task:1",
      { id: "1", title: "Original", minutes: 45, done: true },
      base,
      { ts: 100, counter: 0, deviceId: "dev-b" },
      180,
      "dev-b",
    ).entity!;

    const ab = mergeSyncEntity(devA, devB).entity;
    const ba = mergeSyncEntity(devB, devA).entity;

    expect(ab).toEqual(ba);
    expect(ab.data.title).toBe("Call bank");
    expect(ab.data.minutes).toBe(45);
    expect(ab.data.done).toBe(true);
    // Re-applying duplicate is idempotent
    const dup = mergeSyncEntity(ab, devB);
    expect(dup.changedLocal).toBe(false);
    expect(dup.entity).toEqual(ab);
  });

  it("handles tombstones deterministically and allows explicit restore", () => {
    const startClock = initialHlc("dev-a", 100);
    const created = reconcileEntityWithLocal(
      "task",
      "task:t1",
      { id: "t1", title: "Draft" },
      undefined,
      startClock,
      100,
      "dev-a",
    );
    const deleted = reconcileEntityWithLocal(
      "task",
      "task:t1",
      undefined,
      created.entity!,
      created.clock,
      200,
      "dev-a",
    );
    expect(deleted.entity?.deleted).toBe(true);
    expect(deleted.entity?.deletedClock).not.toBeNull();

    // Older edit on device B loses to tombstone
    const editedB = reconcileEntityWithLocal(
      "task",
      "task:t1",
      { id: "t1", title: "Draft edited" },
      created.entity!,
      created.clock,
      150,
      "dev-b",
    );
    const mergedAB = mergeSyncEntity(deleted.entity!, editedB.entity!).entity;
    const mergedBA = mergeSyncEntity(editedB.entity!, deleted.entity!).entity;
    expect(mergedAB.deleted).toBe(true);
    expect(mergedBA.deleted).toBe(true);
    expect(mergedAB).toEqual(mergedBA);

    // Explicit restore after seeing tombstone clears deleted flag
    const restored = reconcileEntityWithLocal(
      "task",
      "task:t1",
      { id: "t1", title: "Draft restored" },
      mergedAB,
      deleted.clock,
      300,
      "dev-b",
    );
    expect(restored.entity?.deleted).toBe(false);
    expect(mergeSyncEntity(mergedAB, restored.entity!).entity.deleted).toBe(
      false,
    );
  });

  it("validates pairing codes, QR payloads, URLs, and envelopes", () => {
    expect(formatPairingCode("abcdefghjklm")).toBe("ABCD-EFGH-JKLM");
    expect(isValidPairingCode("ABCD-EFGH-JKLM")).toBe(true);
    expect(isValidPairingCode("0000-1111-0000")).toBe(false);
    expect(isValidPairingCode("ABCD-EFGH")).toBe(false);
    expect(isValidPairingCode("short")).toBe(false);

    expect(normalizeServerUrl("http://127.0.0.1:8787/")).toBe(
      "http://127.0.0.1:8787",
    );
    expect(normalizeServerUrl("https://sync.example.com/")).toBe(
      "https://sync.example.com",
    );
    expect(() => normalizeServerUrl("http://sync.example.com")).toThrow(/https/i);

    const qr = buildPairingPayload("http://127.0.0.1:8787", "abcdefghjklm");
    expect(parsePairingInput(qr)).toEqual({
      serverUrl: "http://127.0.0.1:8787",
      code: "ABCD-EFGH-JKLM",
    });
    expect(parsePairingInput("abcd efgh jklm", "http://127.0.0.1:8787")).toEqual({
      serverUrl: "http://127.0.0.1:8787",
      code: "ABCD-EFGH-JKLM",
    });

    expect(validateSyncEnvelope({ id: "x", kind: "bad" }).ok).toBe(false);
    expect(
      validateSyncEnvelope({
        id: "task:1",
        kind: "task",
        iv: "1234567890123456",
        ciphertext: "12345678901234567890",
        opId: "op-1",
      }).ok,
    ).toBe(true);
  });
});
