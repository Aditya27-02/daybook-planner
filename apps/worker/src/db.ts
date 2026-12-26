export type D1RunResult = {
  changes: number;
};

export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<D1RunResult>;
};

export type D1Like = {
  prepare(sql: string): D1Statement;
  exec(sql: string): Promise<void>;
  batch?(statements: D1Statement[]): Promise<unknown[]>;
};

export type CloudflareD1Database = {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>;
      all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
      run(): Promise<{ meta?: { changes?: number } }>;
    };
  };
  exec(sql: string): Promise<unknown>;
};

/** Adapts Cloudflare's D1 binding to the minimal D1Like interface. */
export function wrapCloudflareD1(db: CloudflareD1Database): D1Like {
  const wrapPrepared = (
    bound: ReturnType<ReturnType<CloudflareD1Database["prepare"]>["bind"]>,
  ): D1Statement => ({
    bind() {
      throw new Error("Already bound");
    },
    first<T>() {
      return bound.first<T>();
    },
    async all<T>() {
      const res = await bound.all<T>();
      return { results: res.results ?? [] };
    },
    async run() {
      const res = await bound.run();
      return { changes: res.meta?.changes ?? 0 };
    },
  });

  return {
    prepare(sql: string): D1Statement {
      const stmt = db.prepare(sql);
      return {
        bind(...values: unknown[]) {
          return wrapPrepared(stmt.bind(...values));
        },
        first<T>() {
          return stmt.bind().first<T>();
        },
        async all<T>() {
          const res = await stmt.bind().all<T>();
          return { results: res.results ?? [] };
        },
        async run() {
          const res = await stmt.bind().run();
          return { changes: res.meta?.changes ?? 0 };
        },
      };
    },
    async exec(sql: string) {
      await db.exec(sql);
    },
  };
}

export const INIT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vaults (
  id TEXT PRIMARY KEY,
  next_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  label_iv TEXT,
  label_ciphertext TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  FOREIGN KEY (vault_id) REFERENCES vaults(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_devices_vault ON devices(vault_id);

CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  salt TEXT NOT NULL,
  iv TEXT NOT NULL,
  wrapped_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER,
  FOREIGN KEY (vault_id) REFERENCES vaults(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pairing_active
  ON pairing_codes(used_at, expires_at);

CREATE TABLE IF NOT EXISTS records (
  vault_id TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  seq INTEGER NOT NULL,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  due_at TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id, id),
  FOREIGN KEY (vault_id) REFERENCES vaults(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_records_vault_seq ON records(vault_id, seq);

CREATE TABLE IF NOT EXISTS applied_ops (
  vault_id TEXT NOT NULL,
  op_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id, op_id),
  FOREIGN KEY (vault_id) REFERENCES vaults(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
`;
