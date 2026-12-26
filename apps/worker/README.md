# Daybook Sync Worker (`@daybook/worker`)

Optional, zero-cost, end-to-end encrypted sync server for two devices, for example an Android phone and an iPhone.
The app works completely offline without this server. Web Push is **not** built because the iPhone is only for viewing and editing, and the Android phone has its own reminders.

## Privacy guarantee
- All records (tasks, projects, events, habits, reminders, jobs, settings) and device labels are encrypted on the device using **AES-256-GCM** (WebCrypto).
- The server stores only opaque IDs, entity kinds, random IVs, ciphertext, sequence numbers, and token SHA-256 hashes.
- Device-local Chat phrase memory is not synced.
- Pairing codes are 12 characters, stretched with PBKDF2 before the server sees a lookup hash, one-time use, expire after 10 minutes, and burn after 5 failed attempts.

## Published free plan limits (Cloudflare Workers + D1)
| Resource | Published free limit | Daybook guard |
| --- | --- | --- |
| Worker requests | 100,000 / day | Rate-limited per device/IP |
| Worker CPU | 10 ms / invocation | Lightweight SQL only |
| D1 rows read | 5,000,000 / day | Paginated pulls (`<= 500`/page) |
| D1 rows written | 100,000 / day | Diffed pushes (`<= 200`/batch) |
| D1 storage | 5 GB total | Max 512 KB per request |

## Run locally (Node 24, no Cloudflare account required)
```powershell
npm.cmd --workspace @daybook/worker run build
npm.cmd --workspace @daybook/worker run dev
```
This starts the exact same `handleWorkerRequest` handler backed by Node 24's built-in `node:sqlite` at `http://127.0.0.1:8787`.

## Deploy later to Cloudflare (free plan)
1. Install Wrangler on your own computer (`npm install -g wrangler`) and run `wrangler login`.
2. Create a D1 database: `wrangler d1 create daybook-sync`.
3. Put the returned `database_id` into `apps/worker/wrangler.toml` and set `ALLOWED_ORIGINS` to your PWA origin.
4. Apply the schema: `wrangler d1 migrations apply daybook-sync`.
5. Deploy: `wrangler deploy`.
