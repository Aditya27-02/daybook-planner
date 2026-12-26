import { afterEach, describe, expect, it } from "vitest";
import { createSqliteD1 } from "./local-server.js";
import { handleWorkerRequest } from "./worker.js";

let closeDb: (() => void) | null = null;

afterEach(() => {
  if (closeDb) {
    closeDb();
    closeDb = null;
  }
});

function setup(options?: { allowedOrigins?: string[]; now?: () => number }) {
  const { db, raw, close } = createSqliteD1(":memory:");
  closeDb = close;
  let currentNow = options?.now ? options.now() : 1_700_000_000_000;
  const call = (
    path: string,
    init?: RequestInit & { token?: string; origin?: string },
  ) => {
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    if (init?.token) headers.set("Authorization", `Bearer ${init.token}`);
    if (init?.origin) headers.set("Origin", init.origin);
    return handleWorkerRequest(
      new Request(`http://127.0.0.1:8787${path}`, { ...init, headers }),
      {
        db,
        allowedOrigins: options?.allowedOrigins,
        allowLocalOrigins: (options?.allowedOrigins ?? []).length === 0,
        now: () => currentNow,
      },
    );
  };
  return {
    db,
    raw,
    call,
    advanceMs: (ms: number) => {
      currentNow += ms;
    },
  };
}

describe("daybook sync worker", () => {
  it("reports health, enforces auth, CORS, and security headers", async () => {
    const { call } = setup({ allowedOrigins: ["https://daybook.test"] });

    const health = await call("/v1/health", {
      origin: "https://daybook.test",
    });
    expect(health.status).toBe(200);
    expect(health.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(health.headers.get("Content-Security-Policy")).toContain(
      "default-src 'none'",
    );
    expect(health.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://daybook.test",
    );
    const body = (await health.json()) as { webPush: boolean };
    expect(body.webPush).toBe(false);

    const badOrigin = await call("/v1/health", {
      origin: "https://evil.example",
    });
    expect(badOrigin.status).toBe(403);

    const unauth = await call("/v1/sync/pull");
    expect(unauth.status).toBe(401);
  });

  it("supports idempotent push, paginated pull, and stores only ciphertext", async () => {
    const { call, raw } = setup();

    const createRes = await call("/v1/vaults", {
      method: "POST",
      body: JSON.stringify({
        labelIv: "abcdefghijklmnop",
        labelCiphertext: "encrypted-label-payload-1",
      }),
    });
    expect(createRes.status).toBe(201);
    const { deviceToken } = (await createRes.json()) as {
      vaultId: string;
      deviceId: string;
      deviceToken: string;
    };

    const items = [
      {
        id: "task:opaque-1",
        kind: "task",
        iv: "iv-000000000001",
        ciphertext: "CIPHERTEXT_BLOB_AAA_11111",
        opId: "op-1",
      },
      {
        id: "task:opaque-2",
        kind: "task",
        iv: "iv-000000000002",
        ciphertext: "CIPHERTEXT_BLOB_BBB_22222",
        opId: "op-2",
      },
    ];

    const push1 = await call("/v1/sync/push", {
      method: "POST",
      token: deviceToken,
      body: JSON.stringify({ items }),
    });
    expect(push1.status).toBe(200);
    const p1Body = (await push1.json()) as {
      accepted: { duplicate: boolean; seq: number }[];
      latestSeq: number;
    };
    expect(p1Body.latestSeq).toBe(2);
    expect(p1Body.accepted.every((a) => !a.duplicate)).toBe(true);

    // Duplicate push is idempotent
    const push2 = await call("/v1/sync/push", {
      method: "POST",
      token: deviceToken,
      body: JSON.stringify({ items }),
    });
    const p2Body = (await push2.json()) as {
      accepted: { duplicate: boolean }[];
      latestSeq: number;
    };
    expect(p2Body.latestSeq).toBe(2);
    expect(p2Body.accepted.every((a) => a.duplicate)).toBe(true);

    // Resumable pull page 1
    const pull1 = await call("/v1/sync/pull?since=0&limit=1", {
      token: deviceToken,
    });
    const page1 = (await pull1.json()) as {
      changes: { id: string; seq: number }[];
      nextSeq: number;
      hasMore: boolean;
    };
    expect(page1.changes).toHaveLength(1);
    expect(page1.hasMore).toBe(true);

    const pull2 = await call(`/v1/sync/pull?since=${page1.nextSeq}&limit=10`, {
      token: deviceToken,
    });
    const page2 = (await pull2.json()) as {
      changes: { id: string; seq: number }[];
      hasMore: boolean;
    };
    expect(page2.changes).toHaveLength(1);
    expect(page2.hasMore).toBe(false);

    // Oversized body rejected
    const huge = "a".repeat(520 * 1024);
    const tooLarge = await call("/v1/sync/push", {
      method: "POST",
      token: deviceToken,
      body: JSON.stringify({ items: [{ id: "x", ciphertext: huge }] }),
    });
    expect(tooLarge.status).toBe(413);

    const storedRows = raw.prepare("SELECT * FROM records").all();
    expect(storedRows).toHaveLength(2);
    expect(JSON.stringify(storedRows)).not.toContain(deviceToken);

    // Invalid item later in batch rejects entire batch before any write
    const partialBatch = await call("/v1/sync/push", {
      method: "POST",
      token: deviceToken,
      body: JSON.stringify({
        items: [
          {
            id: "task:should-not-persist",
            kind: "task",
            iv: "iv-000000000003",
            ciphertext: "CIPHERTEXT_BLOB_CCC_33333",
            opId: "op-3",
          },
          { id: "task:bad", kind: "invalid-kind" },
        ],
      }),
    });
    expect(partialBatch.status).toBe(400);
    expect(raw.prepare("SELECT * FROM records").all()).toHaveLength(2);
    expect(
      raw.prepare("SELECT next_seq FROM vaults").get(),
    ).toEqual({ next_seq: 2 });

    // Concurrent pushes allocate strictly distinct sequence numbers
    const [c1, c2] = await Promise.all([
      call("/v1/sync/push", {
        method: "POST",
        token: deviceToken,
        body: JSON.stringify({
          items: [
            {
              id: "task:conc-1",
              kind: "task",
              iv: "iv-000000000011",
              ciphertext: "CIPHERTEXT_CONC_111111",
              opId: "op-conc-1",
            },
          ],
        }),
      }),
      call("/v1/sync/push", {
        method: "POST",
        token: deviceToken,
        body: JSON.stringify({
          items: [
            {
              id: "task:conc-2",
              kind: "task",
              iv: "iv-000000000012",
              ciphertext: "CIPHERTEXT_CONC_222222",
              opId: "op-conc-2",
            },
          ],
        }),
      }),
    ]);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    const seqs = [
      ((await c1.json()) as { accepted: { seq: number }[] }).accepted[0].seq,
      ((await c2.json()) as { accepted: { seq: number }[] }).accepted[0].seq,
    ].sort((a, b) => a - b);
    expect(seqs).toEqual([3, 4]);

    // Concurrent pushes with the SAME opId succeed without 500 error
    // and treat the second write as a duplicate.
    const sameOpPayload = JSON.stringify({
      items: [
        {
          id: "task:same-op",
          kind: "task",
          iv: "iv-000000000021",
          ciphertext: "CIPHERTEXT_SAME_OP_111",
          opId: "op-same-race",
        },
      ],
    });
    const [d1, d2] = await Promise.all([
      call("/v1/sync/push", {
        method: "POST",
        token: deviceToken,
        body: sameOpPayload,
      }),
      call("/v1/sync/push", {
        method: "POST",
        token: deviceToken,
        body: sameOpPayload,
      }),
    ]);
    expect(d1.status).toBe(200);
    expect(d2.status).toBe(200);
    const b1 = (await d1.json()) as {
      accepted: { seq: number; duplicate: boolean }[];
    };
    const b2 = (await d2.json()) as {
      accepted: { seq: number; duplicate: boolean }[];
    };
    expect(b1.accepted[0].seq).toBe(b2.accepted[0].seq);
    expect([b1.accepted[0].duplicate, b2.accepted[0].duplicate].sort()).toEqual([
      false,
      true,
    ]);
  });

  it("pairs once, rejects wrong/reused/expired codes, revokes, and deletes vault", async () => {
    const { call, raw, advanceMs } = setup();
    const createRes = await call("/v1/vaults", {
      method: "POST",
      body: JSON.stringify({}),
    });
    const { deviceId: devA, deviceToken: tokenA } = (await createRes.json()) as {
      deviceId: string;
      deviceToken: string;
    };

    const goodHash = "a".repeat(64);
    const badHash = "b".repeat(64);
    const pairRes = await call("/v1/pair", {
      method: "POST",
      token: tokenA,
      body: JSON.stringify({
        codeHash: goodHash,
        salt: "salt-1234567890123456",
        iv: "iv-123456789012",
        wrappedKey: "wrapped-key-ciphertext-1234567890",
      }),
    });
    expect(pairRes.status).toBe(201);

    // Wrong code returns 401
    const wrong = await call("/v1/pair/claim", {
      method: "POST",
      body: JSON.stringify({ codeHash: badHash }),
    });
    expect(wrong.status).toBe(401);

    // Valid code claims once
    const claimed = await call("/v1/pair/claim", {
      method: "POST",
      body: JSON.stringify({ codeHash: goodHash }),
    });
    expect(claimed.status).toBe(200);
    const { deviceId: devB, deviceToken: tokenB } = (await claimed.json()) as {
      deviceId: string;
      deviceToken: string;
    };
    expect(devB).not.toBe(devA);

    // Reusing code fails
    const reused = await call("/v1/pair/claim", {
      method: "POST",
      body: JSON.stringify({ codeHash: goodHash }),
    });
    expect(reused.status).toBe(401);

    // 5 wrong guesses burn an active pairing code
    const burnHash = "c".repeat(64);
    await call("/v1/pair", {
      method: "POST",
      token: tokenA,
      body: JSON.stringify({
        codeHash: burnHash,
        salt: "salt-1234567890123456",
        iv: "iv-123456789012",
        wrappedKey: "wrapped-key-ciphertext-1234567890",
      }),
    });
    for (let i = 0; i < 5; i += 1) {
      const r = await call("/v1/pair/claim", {
        method: "POST",
        body: JSON.stringify({ codeHash: "d".repeat(64) }),
      });
      expect(r.status).toBe(401);
    }
    const burned = await call("/v1/pair/claim", {
      method: "POST",
      body: JSON.stringify({ codeHash: burnHash }),
    });
    expect(burned.status).toBe(401);

    // Expired code fails
    const expHash = "e".repeat(64);
    await call("/v1/pair", {
      method: "POST",
      token: tokenA,
      body: JSON.stringify({
        codeHash: expHash,
        salt: "salt-1234567890123456",
        iv: "iv-123456789012",
        wrappedKey: "wrapped-key-ciphertext-1234567890",
      }),
    });
    advanceMs(11 * 60 * 1000);
    const expired = await call("/v1/pair/claim", {
      method: "POST",
      body: JSON.stringify({ codeHash: expHash }),
    });
    expect(expired.status).toBe(401);

    // Revoke device B from device A
    const rev = await call(`/v1/devices/${devB}`, {
      method: "DELETE",
      token: tokenA,
    });
    expect(rev.status).toBe(200);
    const bAfterRevoke = await call("/v1/sync/pull", { token: tokenB });
    expect(bAfterRevoke.status).toBe(401);
    expect(((await bAfterRevoke.json()) as { error: string }).error).toBe(
      "device_revoked",
    );

    // Malformed percent-encoding in device id returns 400, not 500
    const badDev = await call("/v1/devices/%E0%A4%A", {
      method: "DELETE",
      token: tokenA,
    });
    expect(badDev.status).toBe(400);

    // Multi-byte UTF-8 body exceeding 512 KB returns 413 even when char count < 512 KB
    const bigUtf8 = JSON.stringify({ note: "é".repeat(300_000) });
    expect(bigUtf8.length).toBeLessThan(512 * 1024);
    expect(new TextEncoder().encode(bigUtf8).byteLength).toBeGreaterThan(
      512 * 1024,
    );
    const tooBig = await call("/v1/sync/push", {
      method: "POST",
      token: tokenA,
      body: bigUtf8,
    });
    expect(tooBig.status).toBe(413);

    // Delete vault clears all rows
    const del = await call("/v1/vault", { method: "DELETE", token: tokenA });
    expect(del.status).toBe(200);
    expect(raw.prepare("SELECT COUNT(*) as n FROM vaults").get()).toEqual({
      n: 0,
    });
    expect(raw.prepare("SELECT COUNT(*) as n FROM devices").get()).toEqual({
      n: 0,
    });
    expect(raw.prepare("SELECT COUNT(*) as n FROM records").get()).toEqual({
      n: 0,
    });
  });
});
