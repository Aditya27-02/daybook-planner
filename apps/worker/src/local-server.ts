import http from "node:http";
import { pathToFileURL } from "node:url";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { INIT_SCHEMA_SQL, type D1Like, type D1Statement } from "./db.js";
import { handleWorkerRequest } from "./worker.js";

export function createSqliteD1(filePath = ":memory:"): {
  db: D1Like;
  raw: DatabaseSync;
  close: () => void;
} {
  const raw = new DatabaseSync(filePath);
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(INIT_SCHEMA_SQL);

  const makeStatement = (sql: string, boundValues: SQLInputValue[]): D1Statement => ({
    bind(...values: unknown[]) {
      return makeStatement(sql, values as SQLInputValue[]);
    },
    async first<T>() {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...boundValues) as T | undefined;
      return row ?? null;
    },
    async all<T>() {
      const stmt = raw.prepare(sql);
      const rows = stmt.all(...boundValues) as T[];
      return { results: rows };
    },
    async run() {
      const stmt = raw.prepare(sql);
      const info = stmt.run(...boundValues);
      return { changes: Number(info.changes ?? 0) };
    },
  });

  const db: D1Like = {
    prepare(sql: string) {
      return makeStatement(sql, []);
    },
    async exec(sql: string) {
      raw.exec(sql);
    },
  };

  return {
    db,
    raw,
    close: () => raw.close(),
  };
}

export async function startLocalSyncServer(options?: {
  port?: number;
  host?: string;
  dbPath?: string;
  allowedOrigins?: string[];
  now?: () => number;
}): Promise<{
  url: string;
  port: number;
  raw: DatabaseSync;
  db: D1Like;
  close: () => Promise<void>;
}> {
  const host = options?.host ?? "127.0.0.1";
  const port = options?.port ?? 8787;
  const { db, raw, close: closeDb } = createSqliteD1(options?.dbPath ?? ":memory:");

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://${host}:${port}`);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }

      const method = req.method ?? "GET";
      let body: Uint8Array | undefined;
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > 1024 * 1024) {
            res.writeHead(413, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: "payload_too_large",
                message: "Request body exceeds limit.",
              }),
            );
            return;
          }
          chunks.push(buf);
        }
        body = new Uint8Array(Buffer.concat(chunks));
      }

      const webRequest = new Request(reqUrl.toString(), {
        method,
        headers,
        ...(body && body.length > 0 ? { body } : {}),
      });

      const webResponse = await handleWorkerRequest(webRequest, {
        db,
        allowedOrigins: options?.allowedOrigins,
        allowLocalOrigins: (options?.allowedOrigins ?? []).length === 0,
        now: options?.now,
      });

      const outHeaders: Record<string, string> = {};
      webResponse.headers.forEach((value, key) => {
        outHeaders[key] = value;
      });
      res.writeHead(webResponse.status, outHeaders);
      const responseBuf = Buffer.from(await webResponse.arrayBuffer());
      res.end(responseBuf);
    } catch {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "internal_error" }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    url,
    port: actualPort,
    raw,
    db,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeDb();
    },
  };
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const port = Number(process.env.DAYBOOK_SYNC_PORT ?? "8787");
  const dbPath = process.env.DAYBOOK_SYNC_DB ?? "./daybook-sync.sqlite";
  startLocalSyncServer({ port, dbPath }).then((server) => {
    console.log(`Daybook local sync worker listening on ${server.url} (DB: ${dbPath})`);
  });
}
