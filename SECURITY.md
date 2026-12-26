# Security

Daybook has no accounts, ads or trackers. Everything is stored on the phone, so most problems can only happen there.

## Report a problem

Please do not describe a security problem in a public issue. Open an issue that says only that you found one, and you will get a private way to send the details. Only the newest version on `main` is supported.

The most serious problems would be:

- another app or website reading the plan, health data, money, mails or places
- a mail, calendar file, backup or shared link that makes Daybook do something it should not
- the server for sync, or anyone who steals its data, being able to read it
- data leaving the phone without the owner choosing it

## What is protected

1. Tasks, events, habits, reminders, job applications, spending and what Daybook learned
2. Watch and phone data: steps, sleep, heart rate, exercise
3. Saved places and past locations
4. Mails, and the read-only access to a mailbox (Android only)
5. The keys, pairing codes and recovery code for sync

## Whom Daybook trusts

- **The phone:** trusted. Storage, encryption, the built-in rules and the optional AI all run there.
- **The server for sync:** not trusted. It is optional and stores only encrypted data, random IDs, due times, counters and hashes.
- **Text from outside:** not trusted. Mails, calendar files, backups, web pages and notifications are data, never instructions.
- **The AI on the phone:** it words answers and suggests actions, and the person confirms them. It may read the plan, jobs, spending, usual places, nights and steps. It gets no mailbox access and no keys, and nothing it reads leaves the phone. The [privacy table](apps/web/public/privacy.html) lists it all.

## Threats and mitigations

| Threat | Mitigation | Residual risk |
| --- | --- | --- |
| Sync server compromise or database leak | Client-side AES-256-GCM encryption (`sync-crypto.ts`); vault key never leaves devices in plaintext; device tokens and pairing codes stored as SHA-256 hashes only. | Metadata (`due_at`, record count, `kind`, `updated_at`, ciphertext size) is visible to the Worker owner. |
| Pairing code brute-force | One-time high-entropy pairing code with TTL (`pairingCodeTtlMs`), atomic `UPDATE ... WHERE used_at IS NULL`, global `attempts` increment across active codes, and per-IP/device rate limits. | Low; keep `ALLOWED_ORIGINS` restricted on deployed Worker. |
| Cross-device sync replay, race, or partial batch | Per-field HLCs + tombstones, atomic `UPDATE vaults SET next_seq = next_seq + 1 ... RETURNING next_seq`, `applied_ops` deduplication with `ON CONFLICT DO NOTHING`, and full-batch envelope validation before any DB write. | On non-batch D1 adapters, a crash between `applied_ops` claim and record upsert can leave an empty gap in `next_seq` (harmless). |
| SQL injection | 100% parameterized `.prepare(...).bind(...)` queries in `apps/worker/src/worker.ts`. | None identified. |
| XSS / clickjacking / CSRF | React auto-escaping; strict API headers (`CSP: default-src 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`); CORS allowlist; Cloudflare Pages `apps/web/public/_headers` CSP for static assets. | Inline CSP meta is intentionally omitted from `index.html` so Vite dev HMR works; deploy static hosting with `_headers` enabled. |
| Prompt injection via pasted email or chat | Pre-model guards (`checkUntrustedOrBulkRequest`, `checkUnsupportedFeature`) run in `parseWithFallback` *before* `model.parse`. Emails, place reminders, `"good night"`, and mailbox searches are handled deterministically with confirmation previews only. | Malicious prose could still suggest a weird preview title, which the user must explicitly confirm before saving. |
| Credential leakage (Gmail / IMAP / keys) | Android `daybook_email_secrets.xml` is encrypted using hardware-backed Android Keystore and excluded from Auto Backup and device transfer (`backup_rules.xml`, `data_extraction_rules.xml`). No OAuth client secret or SmartThings token is stored in the app. | Nobody outside the project has reviewed this code yet. |
| Secret committed to source control | `tools/check-private.sh` looks for keys, key files and private notes in every pull request. `GOOGLE_OAUTH_CLIENT_ID` is injected at build time. | Keep future keys in build/runtime environment only. |
| Malformed import, backup, or settings crash | Strict validation in `normalizeSettingsRecord`, `validateBackup`, and `importIcs` (calendar-valid dates via `parseValidDateMs`, `RRULE` checks, duplicate ID rejection, size/range limits). `AppBoundary` offers `Export backup` with `readRawStoresForRecovery` fallback. | Arbitrary `VTIMEZONE` definitions and `VALARM` imports are unsupported. |
| Storage full / offline update failure | `QuotaExceededError` translated to plain-language recovery message; build-hashed SW cache (`precache-manifest.json` + shell files) with user-confirmed `SKIP_WAITING` update prompt. | Quota-full behavior is unit-tested, not tested on a physical full device. |
| DoS / unbounded payloads or oversized lists | 512 KB request limit (`readJsonBody` UTF-8 byte check), batch/page limits, per-route rate limits, `planner.ts` O(N log N) sorted/merged busy intervals, and capped DOM rendering (`100` list / `50` unscheduled per page). | Very large sync vaults (>10k records) should monitor Cloudflare D1 free limits. |
| Supply chain / dependencies | Zero analytics/telemetry packages. The GitHub workflows pin every action to a full commit SHA with minimal `permissions: contents: read`. | A package can be taken over between two checks. `npm audit` found no known problems on 26 December 2026. |

## Free-tier Worker limits (`FREE_TIER_LIMITS`)
Enforced in `packages/core/src/sync.ts` and `apps/worker/src/worker.ts` to stay
well inside Cloudflare's free plan:
- Max request body: `512 KB`
- Max push batch size: `200` items
- Max pull page size: `500` items
- Max pairing attempts: `5` per active window
- Pairing code TTL: `10` minutes
- Rate limits: `20/min` vault create / pair create / pair claim; `120/min` push; `240/min` pull.
