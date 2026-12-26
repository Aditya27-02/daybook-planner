import { wrapCloudflareD1, type CloudflareD1Database } from "./db.js";
import { handleWorkerRequest } from "./worker.js";

export type Env = {
  DB: CloudflareD1Database;
  ALLOWED_ORIGINS?: string;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const allowedOrigins = (env.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
    return handleWorkerRequest(request, {
      db: wrapCloudflareD1(env.DB),
      allowedOrigins,
      allowLocalOrigins: allowedOrigins.length === 0,
    });
  },
};
