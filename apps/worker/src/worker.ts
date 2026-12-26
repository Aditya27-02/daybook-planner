import {
  FREE_TIER_LIMITS,
  validateSyncEnvelope,
  type SyncEntityKind,
} from "@daybook/core";
import type { D1Like } from "./db.js";

export type WorkerOptions = {
  db: D1Like;
  allowedOrigins?: string[];
  now?: () => number;
  allowLocalOrigins?: boolean;
};

type AuthDevice = {
  id: string;
  vault_id: string;
  revoked_at: number | null;
};

function randomBase64Url(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let binary = "";
  for (let i = 0; i < buf.length; i += 1) {
    binary += String.fromCharCode(buf[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function securityHeaders(corsOrigin: string | null): Headers {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  });
  if (corsOrigin) {
    headers.set("Access-Control-Allow-Origin", corsOrigin);
    headers.set("Vary", "Origin");
    headers.set(
      "Access-Control-Allow-Methods",
      "GET, POST, PATCH, DELETE, OPTIONS",
    );
    headers.set(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization",
    );
    headers.set("Access-Control-Max-Age", "600");
  }
  return headers;
}

function jsonResponse(
  status: number,
  body: unknown,
  corsOrigin: string | null,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: securityHeaders(corsOrigin),
  });
}

function resolveCorsOrigin(
  request: Request,
  allowedOrigins: string[],
  allowLocalOrigins: boolean,
): { ok: true; origin: string | null } | { ok: false } {
  const origin = request.headers.get("Origin");
  if (!origin) return { ok: true, origin: null };
  if (allowedOrigins.length > 0) {
    return allowedOrigins.includes(origin)
      ? { ok: true, origin }
      : { ok: false };
  }
  if (allowLocalOrigins) {
    try {
      const parsed = new URL(origin);
      const isLocal =
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]";
      if (isLocal && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
        return { ok: true, origin };
      }
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

function getClientKey(request: Request): string {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp) return cfIp.slice(0, 64);
  const forwarded = request.headers.get("X-Forwarded-For");
  if (forwarded) return forwarded.split(",")[0].trim().slice(0, 64);
  return "local";
}

async function checkRateLimit(
  db: D1Like,
  bucket: string,
  maxCount: number,
  windowMs: number,
  nowMs: number,
): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT count, reset_at FROM rate_limits WHERE bucket = ?",
    )
    .bind(bucket)
    .first<{ count: number; reset_at: number }>();

  if (!row || row.reset_at <= nowMs) {
    await db
      .prepare(
        "INSERT INTO rate_limits (bucket, count, reset_at) VALUES (?, 1, ?) " +
          "ON CONFLICT(bucket) DO UPDATE SET count = 1, reset_at = excluded.reset_at",
      )
      .bind(bucket, nowMs + windowMs)
      .run();
    return true;
  }

  if (row.count >= maxCount) {
    return false;
  }

  await db
    .prepare("UPDATE rate_limits SET count = count + 1 WHERE bucket = ?")
    .bind(bucket)
    .run();
  return true;
}

async function readJsonBody(
  request: Request,
  corsOrigin: string | null,
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; response: Response }
> {
  const contentLength = Number(request.headers.get("Content-Length") ?? "0");
  if (
    Number.isFinite(contentLength) &&
    contentLength > FREE_TIER_LIMITS.maxRequestBytes
  ) {
    return {
      ok: false,
      response: jsonResponse(
        413,
        { error: "payload_too_large", message: "Request body exceeds 512 KB." },
        corsOrigin,
      ),
    };
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > FREE_TIER_LIMITS.maxRequestBytes) {
    return {
      ok: false,
      response: jsonResponse(
        413,
        { error: "payload_too_large", message: "Request body exceeds 512 KB." },
        corsOrigin,
      ),
    };
  }
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        response: jsonResponse(
          400,
          { error: "invalid_json", message: "JSON object body required." },
          corsOrigin,
        ),
      };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        400,
        { error: "invalid_json", message: "Request body is not valid JSON." },
        corsOrigin,
      ),
    };
  }
}

function isOptionalBase64(value: unknown, maxLen = 1024): value is string | undefined {
  if (value === undefined || value === null) return true;
  return typeof value === "string" && value.length >= 8 && value.length <= maxLen;
}

function isHexSha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
}

async function authenticate(
  request: Request,
  db: D1Like,
  nowMs: number,
  corsOrigin: string | null,
): Promise<
  { ok: true; device: AuthDevice } | { ok: false; response: Response }
> {
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) {
    return {
      ok: false,
      response: jsonResponse(
        401,
        { error: "unauthorized", message: "Missing bearer token." },
        corsOrigin,
      ),
    };
  }
  const token = header.slice(7).trim();
  if (token.length < 16 || token.length > 256) {
    return {
      ok: false,
      response: jsonResponse(
        401,
        { error: "unauthorized", message: "Invalid bearer token." },
        corsOrigin,
      ),
    };
  }
  const tokenHash = await sha256Hex(token);
  const device = await db
    .prepare(
      "SELECT id, vault_id, revoked_at FROM devices WHERE token_hash = ?",
    )
    .bind(tokenHash)
    .first<AuthDevice>();

  if (!device) {
    return {
      ok: false,
      response: jsonResponse(
        401,
        { error: "unauthorized", message: "Unknown device token." },
        corsOrigin,
      ),
    };
  }
  if (device.revoked_at !== null) {
    return {
      ok: false,
      response: jsonResponse(
        401,
        {
          error: "device_revoked",
          message: "This device has been revoked.",
        },
        corsOrigin,
      ),
    };
  }

  await db
    .prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?")
    .bind(nowMs, device.id)
    .run();

  return { ok: true, device };
}

export async function handleWorkerRequest(
  request: Request,
  options: WorkerOptions,
): Promise<Response> {
  const { db } = options;
  const nowMs = options.now ? options.now() : Date.now();
  const allowedOrigins = (options.allowedOrigins ?? []).filter(Boolean);
  const allowLocalOrigins = options.allowLocalOrigins ?? allowedOrigins.length === 0;

  const cors = resolveCorsOrigin(request, allowedOrigins, allowLocalOrigins);
  if (!cors.ok) {
    return jsonResponse(
      403,
      { error: "cors_forbidden", message: "Origin is not allowed." },
      null,
    );
  }
  const corsOrigin = cors.origin;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: securityHeaders(corsOrigin) });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const clientKey = getClientKey(request);

  if (path === "/v1/health" && method === "GET") {
    return jsonResponse(
      200,
      {
        ok: true,
        service: "daybook-sync",
        webPush: false,
        limits: FREE_TIER_LIMITS,
      },
      corsOrigin,
    );
  }

  if (path === "/v1/vaults" && method === "POST") {
    const allowed = await checkRateLimit(
      db,
      `vaults:${clientKey}`,
      20,
      60_000,
      nowMs,
    );
    if (!allowed) {
      return jsonResponse(
        429,
        { error: "rate_limited", message: "Too many requests. Try again soon." },
        corsOrigin,
      );
    }
    const parsed = await readJsonBody(request, corsOrigin);
    if (!parsed.ok) return parsed.response;
    const { labelIv, labelCiphertext } = parsed.data;
    if (
      !isOptionalBase64(labelIv, 64) ||
      !isOptionalBase64(labelCiphertext, 2048)
    ) {
      return jsonResponse(
        400,
        { error: "invalid_label", message: "Encrypted device label is invalid." },
        corsOrigin,
      );
    }
    const vaultId = randomBase64Url(18);
    const deviceId = randomBase64Url(16);
    const deviceToken = randomBase64Url(32);
    const tokenHash = await sha256Hex(deviceToken);

    await db
      .prepare("INSERT INTO vaults (id, next_seq, created_at) VALUES (?, 0, ?)")
      .bind(vaultId, nowMs)
      .run();
    await db
      .prepare(
        "INSERT INTO devices " +
          "(id, vault_id, token_hash, label_iv, label_ciphertext, created_at, last_seen_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        deviceId,
        vaultId,
        tokenHash,
        labelIv ?? null,
        labelCiphertext ?? null,
        nowMs,
        nowMs,
      )
      .run();

    return jsonResponse(
      201,
      { vaultId, deviceId, deviceToken },
      corsOrigin,
    );
  }

  if (path === "/v1/pair/claim" && method === "POST") {
    const allowed = await checkRateLimit(
      db,
      `pair-claim:${clientKey}`,
      20,
      60_000,
      nowMs,
    );
    if (!allowed) {
      return jsonResponse(
        429,
        {
          error: "rate_limited",
          message: "Too many pairing attempts. Wait a minute and try again.",
        },
        corsOrigin,
      );
    }
    const parsed = await readJsonBody(request, corsOrigin);
    if (!parsed.ok) return parsed.response;
    const { codeHash } = parsed.data;
    if (!isHexSha256(codeHash)) {
      return jsonResponse(
        400,
        { error: "invalid_code", message: "Invalid or expired pairing code." },
        corsOrigin,
      );
    }
    const normalizedHash = codeHash.toLowerCase();

    const row = await db
      .prepare(
        "SELECT code_hash, vault_id, salt, iv, wrapped_key, expires_at, attempts, used_at " +
          "FROM pairing_codes WHERE code_hash = ?",
      )
      .bind(normalizedHash)
      .first<{
        code_hash: string;
        vault_id: string;
        salt: string;
        iv: string;
        wrapped_key: string;
        expires_at: number;
        attempts: number;
        used_at: number | null;
      }>();

    if (
      !row ||
      row.used_at !== null ||
      row.expires_at <= nowMs ||
      row.attempts >= FREE_TIER_LIMITS.maxPairingAttempts
    ) {
      // Increment attempts on all active unexpired codes so rotating IPs
      // cannot brute-force a short pairing code.
      await db
        .prepare(
          "UPDATE pairing_codes SET attempts = attempts + 1 " +
            "WHERE used_at IS NULL AND expires_at > ?",
        )
        .bind(nowMs)
        .run();
      return jsonResponse(
        401,
        { error: "invalid_code", message: "Invalid or expired pairing code." },
        corsOrigin,
      );
    }

    // Atomically mark used
    const claimRes = await db
      .prepare(
        "UPDATE pairing_codes SET used_at = ? " +
          "WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?",
      )
      .bind(nowMs, normalizedHash, nowMs)
      .run();
    if (claimRes.changes === 0) {
      return jsonResponse(
        401,
        { error: "invalid_code", message: "Invalid or expired pairing code." },
        corsOrigin,
      );
    }

    const deviceId = randomBase64Url(16);
    const deviceToken = randomBase64Url(32);
    const tokenHash = await sha256Hex(deviceToken);

    await db
      .prepare(
        "INSERT INTO devices " +
          "(id, vault_id, token_hash, created_at, last_seen_at) " +
          "VALUES (?, ?, ?, ?, ?)",
      )
      .bind(deviceId, row.vault_id, tokenHash, nowMs, nowMs)
      .run();

    return jsonResponse(
      200,
      {
        vaultId: row.vault_id,
        deviceId,
        deviceToken,
        salt: row.salt,
        iv: row.iv,
        wrappedKey: row.wrapped_key,
      },
      corsOrigin,
    );
  }

  // All remaining routes require an active authenticated device.
  const auth = await authenticate(request, db, nowMs, corsOrigin);
  if (!auth.ok) return auth.response;
  const { device } = auth;

  if (path === "/v1/pair" && method === "POST") {
    const allowed = await checkRateLimit(
      db,
      `pair-create:${device.id}`,
      20,
      60_000,
      nowMs,
    );
    if (!allowed) {
      return jsonResponse(
        429,
        { error: "rate_limited", message: "Too many pairing codes created." },
        corsOrigin,
      );
    }
    const parsed = await readJsonBody(request, corsOrigin);
    if (!parsed.ok) return parsed.response;
    const { codeHash, salt, iv, wrappedKey } = parsed.data;
    if (
      !isHexSha256(codeHash) ||
      typeof salt !== "string" ||
      salt.length < 16 ||
      salt.length > 128 ||
      typeof iv !== "string" ||
      iv.length < 12 ||
      iv.length > 64 ||
      typeof wrappedKey !== "string" ||
      wrappedKey.length < 24 ||
      wrappedKey.length > 4096
    ) {
      return jsonResponse(
        400,
        { error: "invalid_pairing", message: "Pairing payload is invalid." },
        corsOrigin,
      );
    }

    // Remove expired or old unused pairing codes for this vault
    await db
      .prepare(
        "DELETE FROM pairing_codes WHERE vault_id = ? AND (expires_at <= ? OR used_at IS NOT NULL)",
      )
      .bind(device.vault_id, nowMs)
      .run();

    const expiresAt = nowMs + FREE_TIER_LIMITS.pairingCodeTtlMs;
    await db
      .prepare(
        "INSERT INTO pairing_codes " +
          "(code_hash, vault_id, created_by, salt, iv, wrapped_key, expires_at, attempts, used_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL)",
      )
      .bind(
        codeHash.toLowerCase(),
        device.vault_id,
        device.id,
        salt,
        iv,
        wrappedKey,
        expiresAt,
      )
      .run();

    return jsonResponse(201, { expiresAt }, corsOrigin);
  }

  if (path === "/v1/devices/self" && method === "PATCH") {
    const parsed = await readJsonBody(request, corsOrigin);
    if (!parsed.ok) return parsed.response;
    const { labelIv, labelCiphertext } = parsed.data;
    if (
      typeof labelIv !== "string" ||
      labelIv.length < 12 ||
      labelIv.length > 64 ||
      typeof labelCiphertext !== "string" ||
      labelCiphertext.length < 16 ||
      labelCiphertext.length > 2048
    ) {
      return jsonResponse(
        400,
        { error: "invalid_label", message: "Encrypted device label is invalid." },
        corsOrigin,
      );
    }
    await db
      .prepare(
        "UPDATE devices SET label_iv = ?, label_ciphertext = ? WHERE id = ? AND vault_id = ?",
      )
      .bind(labelIv, labelCiphertext, device.id, device.vault_id)
      .run();
    return jsonResponse(200, { ok: true }, corsOrigin);
  }

  if (path === "/v1/devices" && method === "GET") {
    const res = await db
      .prepare(
        "SELECT id, label_iv, label_ciphertext, created_at, last_seen_at, revoked_at " +
          "FROM devices WHERE vault_id = ? ORDER BY created_at ASC",
      )
      .bind(device.vault_id)
      .all<{
        id: string;
        label_iv: string | null;
        label_ciphertext: string | null;
        created_at: number;
        last_seen_at: number;
        revoked_at: number | null;
      }>();
    return jsonResponse(
      200,
      {
        selfId: device.id,
        devices: res.results.map((row) => ({
          id: row.id,
          labelIv: row.label_iv,
          labelCiphertext: row.label_ciphertext,
          createdAt: row.created_at,
          lastSeenAt: row.last_seen_at,
          revokedAt: row.revoked_at,
        })),
      },
      corsOrigin,
    );
  }

  if (path.startsWith("/v1/devices/") && method === "DELETE") {
    let targetId: string;
    try {
      targetId = decodeURIComponent(path.slice("/v1/devices/".length));
    } catch {
      return jsonResponse(
        400,
        { error: "invalid_device", message: "Invalid device id." },
        corsOrigin,
      );
    }
    if (!targetId || targetId.length > 128) {
      return jsonResponse(
        400,
        { error: "invalid_device", message: "Invalid device id." },
        corsOrigin,
      );
    }
    const existing = await db
      .prepare("SELECT id FROM devices WHERE id = ? AND vault_id = ?")
      .bind(targetId, device.vault_id)
      .first<{ id: string }>();
    if (!existing) {
      return jsonResponse(
        404,
        { error: "not_found", message: "Device not found." },
        corsOrigin,
      );
    }
    await db
      .prepare(
        "UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) " +
          "WHERE id = ? AND vault_id = ?",
      )
      .bind(nowMs, targetId, device.vault_id)
      .run();
    return jsonResponse(200, { ok: true, revokedId: targetId }, corsOrigin);
  }

  if (path === "/v1/sync/push" && method === "POST") {
    const allowed = await checkRateLimit(
      db,
      `push:${device.id}`,
      120,
      60_000,
      nowMs,
    );
    if (!allowed) {
      return jsonResponse(
        429,
        { error: "rate_limited", message: "Sync push rate limit reached." },
        corsOrigin,
      );
    }
    const parsed = await readJsonBody(request, corsOrigin);
    if (!parsed.ok) return parsed.response;
    const items = parsed.data.items;
    if (!Array.isArray(items)) {
      return jsonResponse(
        400,
        { error: "invalid_items", message: "items must be an array." },
        corsOrigin,
      );
    }
    if (items.length > FREE_TIER_LIMITS.maxPushBatchSize) {
      return jsonResponse(
        400,
        {
          error: "batch_too_large",
          message: `Push batch exceeds ${FREE_TIER_LIMITS.maxPushBatchSize} items.`,
        },
        corsOrigin,
      );
    }

    const envelopes = [];
    for (const raw of items) {
      const checked = validateSyncEnvelope(raw);
      if (!checked.ok) {
        return jsonResponse(
          400,
          { error: "invalid_envelope", message: checked.error },
          corsOrigin,
        );
      }
      envelopes.push(checked.envelope);
    }

    const accepted: { id: string; opId: string; seq: number; duplicate: boolean }[] = [];
    for (const env of envelopes) {
      const existingOp = await db
        .prepare("SELECT seq FROM applied_ops WHERE vault_id = ? AND op_id = ?")
        .bind(device.vault_id, env.opId)
        .first<{ seq: number }>();
      if (existingOp) {
        accepted.push({
          id: env.id,
          opId: env.opId,
          seq: existingOp.seq,
          duplicate: true,
        });
        continue;
      }

      const seqRow = await db
        .prepare(
          "UPDATE vaults SET next_seq = next_seq + 1 WHERE id = ? " +
            "RETURNING next_seq",
        )
        .bind(device.vault_id)
        .first<{ next_seq: number }>();
      const seq = seqRow?.next_seq ?? 1;

      const opRes = await db
        .prepare(
          "INSERT INTO applied_ops (vault_id, op_id, seq, created_at) " +
            "VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(vault_id, op_id) DO NOTHING",
        )
        .bind(device.vault_id, env.opId, seq, nowMs)
        .run();
      if (opRes.changes === 0) {
        const racedOp = await db
          .prepare(
            "SELECT seq FROM applied_ops WHERE vault_id = ? AND op_id = ?",
          )
          .bind(device.vault_id, env.opId)
          .first<{ seq: number }>();
        accepted.push({
          id: env.id,
          opId: env.opId,
          seq: racedOp?.seq ?? seq,
          duplicate: true,
        });
        continue;
      }

      await db
        .prepare(
          "INSERT INTO records (vault_id, id, kind, seq, iv, ciphertext, due_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(vault_id, id) DO UPDATE SET " +
            "kind = excluded.kind, seq = excluded.seq, iv = excluded.iv, " +
            "ciphertext = excluded.ciphertext, due_at = excluded.due_at, " +
            "updated_at = excluded.updated_at",
        )
        .bind(
          device.vault_id,
          env.id,
          env.kind,
          seq,
          env.iv,
          env.ciphertext,
          env.dueAt ?? null,
          nowMs,
        )
        .run();

      accepted.push({ id: env.id, opId: env.opId, seq, duplicate: false });
    }

    const latestRow = await db
      .prepare("SELECT next_seq FROM vaults WHERE id = ?")
      .bind(device.vault_id)
      .first<{ next_seq: number }>();

    return jsonResponse(
      200,
      { accepted, latestSeq: latestRow?.next_seq ?? 0 },
      corsOrigin,
    );
  }

  if (path === "/v1/sync/pull" && method === "GET") {
    const allowed = await checkRateLimit(
      db,
      `pull:${device.id}`,
      240,
      60_000,
      nowMs,
    );
    if (!allowed) {
      return jsonResponse(
        429,
        { error: "rate_limited", message: "Sync pull rate limit reached." },
        corsOrigin,
      );
    }
    const rawSince = Number(url.searchParams.get("since") ?? "0");
    const since =
      Number.isFinite(rawSince) && rawSince >= 0 ? Math.floor(rawSince) : 0;
    const rawLimit = Number(url.searchParams.get("limit") ?? "200");
    const limit = Math.min(
      FREE_TIER_LIMITS.maxPullPageSize,
      Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 200),
    );

    const res = await db
      .prepare(
        "SELECT seq, id, kind, iv, ciphertext, due_at, updated_at " +
          "FROM records WHERE vault_id = ? AND seq > ? " +
          "ORDER BY seq ASC LIMIT ?",
      )
      .bind(device.vault_id, since, limit + 1)
      .all<{
        seq: number;
        id: string;
        kind: SyncEntityKind;
        iv: string;
        ciphertext: string;
        due_at: string | null;
        updated_at: number;
      }>();

    const hasMore = res.results.length > limit;
    const page = hasMore ? res.results.slice(0, limit) : res.results;
    const nextSeq = page.length > 0 ? page[page.length - 1].seq : since;

    return jsonResponse(
      200,
      {
        changes: page.map((row) => ({
          seq: row.seq,
          id: row.id,
          kind: row.kind,
          iv: row.iv,
          ciphertext: row.ciphertext,
          dueAt: row.due_at,
          updatedAt: row.updated_at,
        })),
        nextSeq,
        hasMore,
      },
      corsOrigin,
    );
  }

  if (path === "/v1/vault" && method === "DELETE") {
    await db
      .prepare("DELETE FROM applied_ops WHERE vault_id = ?")
      .bind(device.vault_id)
      .run();
    await db
      .prepare("DELETE FROM records WHERE vault_id = ?")
      .bind(device.vault_id)
      .run();
    await db
      .prepare("DELETE FROM pairing_codes WHERE vault_id = ?")
      .bind(device.vault_id)
      .run();
    await db
      .prepare("DELETE FROM devices WHERE vault_id = ?")
      .bind(device.vault_id)
      .run();
    await db
      .prepare("DELETE FROM vaults WHERE id = ?")
      .bind(device.vault_id)
      .run();

    return jsonResponse(200, { ok: true, deleted: true }, corsOrigin);
  }

  return jsonResponse(
    404,
    { error: "not_found", message: "Route not found." },
    corsOrigin,
  );
}
