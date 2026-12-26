# Setting up Daybook

Daybook works without any of this. Each part is optional and free.

## 1. Install the app on Android

1. Open the newest successful run of **Build the Android app** under [Actions](../../../actions/workflows/android.yml) while signed in to GitHub, and download `daybook-debug-apk`. Or build it yourself, see [AGENTS.md](../AGENTS.md).
2. Unzip it, open the file on the phone and allow "Install unknown apps" once.
3. Open Daybook and allow **Notifications** when it asks.
4. For exact reminders: **Android Settings → Apps → Daybook → Alarms & reminders**. Without it, reminders can be a few minutes late.
5. If your phone delays reminders: set **Battery → Unrestricted** for Daybook.

Builds from GitHub without a permanent key are signed with a temporary one, so a newer build does not install over an older one. **Uninstalling erases your data.** Make a backup in **Settings → Backup** first.

## 2. Connect a Galaxy Watch

The watch reaches Daybook through Samsung Health and Health Connect:

`Galaxy Watch → Samsung Health → Health Connect → Daybook → encrypted sync → iPhone`

1. On the phone, install and open **Samsung Health** and **Health Connect**.
2. In **Samsung Health → Settings → Health Connect**, allow Samsung Health to
   write steps, sleep, heart rate, and exercise to Health Connect.
3. Open Daybook → **Settings → Watch & Android** → tap **Grant Health Connect
   access** (read-only).
4. Wear the watch to sleep. When sleep data arrives after waking, Daybook
   automatically replans your day (manual check-ins always win, and a late watch
   record never replans twice).
5. Watch data can arrive late or have gaps (for example if the battery dies).
   Daybook always shows the data age and treats missing data as **unknown**,
   never as zero.

## 3. Use it on an iPhone

1. Deploy the PWA (or host `apps/web/dist` on free Cloudflare Pages — see
   section 6 below) so you have an `https://` URL.
2. Open that URL in **Safari** on your iPhone.
3. Tap **Share → Add to Home Screen → Add**.
4. Open Daybook from your Home Screen icon.
5. Note iPhone web app limits (stated plainly inside the app):
   - No notifications and no push alerts (by design: the Android phone handles alerts).
   - No HealthKit access (watch summary arrives via encrypted sync).
   - Location is read **only while the app is open** (no background geofences).

## 4. Set up SmartThings lights off (no SmartThings token)

Daybook never stores a SmartThings login or token. It posts a distinct local
Android notification (`Daybook Lights Off`) that Samsung Modes and Routines
listens for once:

1. On your Samsung phone, make sure your lights scene (for example **Lights Off**)
   works in the **SmartThings** app.
2. Open Daybook → **Settings → Smart home lights**, turn **Lights trigger
   enabled** on, and tap **Send test lights signal** (this creates the
   `daybook_lights_signal` notification channel).
3. Open **Samsung Settings → Modes and Routines → Routines → +**.
4. **If:** *Notification received* → App: **Daybook** → Keyword:
   `Daybook Lights Off`.
5. **Then:** *SmartThings → Control SmartThings* → select your **Lights Off**
   scene.
6. Save the routine. Now saying **`good night`** in Chat (or reaching your
   bedtime with auto-trigger enabled) sends one signal per night.

## 5. Set up email details (read-only, Android only)

You can always **share or paste** an email into Chat on any device without
connecting any account. Text is parsed locally into a confirmation preview and
no copy is kept.

For optional read-only mailbox search on Android:

- **Option A — app password (works straight away, free):**
  Switch on 2-Step Verification, create an app password named “Daybook” at
  <https://myaccount.google.com/apppasswords>, and enter it with your address in
  **Settings → Email details**. It is encrypted in Android Keystore, excluded
  from cloud backup, never synced and never logged. Daybook only searches and
  reads; mails are never changed or marked as read.
- **Option B — Connect Google account (needs your own Google Cloud registration; the button is hidden without it):**
  1. Create a free project in **Google Cloud Console** (no billing needed).
  2. Enable the **Gmail API**.
  3. Configure the **OAuth consent screen** as External (Testing mode, add your
     own Gmail address as a test user).
  4. Create an **Android OAuth 2.0 Client ID** with package
     `app.daybook.personal` and your APK's SHA-1 fingerprint.
  5. Set `GOOGLE_OAUTH_CLIENT_ID` when building the APK in GitHub Actions
     (client ID only — **no secret** is ever placed in the app).
  6. In Daybook → **Settings → Email**, tap **Connect Google account**. Scope
     is `gmail.readonly` only. Unverified personal apps may require a one-tap
     reconnect about once a week; Daybook reminds you automatically.

## 6. Set up free two-phone sync (Cloudflare Worker + D1)

Daybook works completely offline with **no server**. To sync an Android
phone and an iPhone end-to-end encrypted for free:

1. Create a free **Cloudflare** account (no card required for Workers/D1 free
   tier).
2. In `apps/worker/`, run:
   ```powershell
   npx wrangler login
   npx wrangler d1 create daybook-sync
   ```
3. Paste the returned `database_id` into `apps/worker/wrangler.toml`.
4. Apply the schema:
   ```powershell
   npx wrangler d1 migrations apply daybook-sync --remote
   ```
5. Set `ALLOWED_ORIGINS` in `apps/worker/wrangler.toml` to your exact PWA URL
   (for example `"https://daybook.pages.dev"`), then deploy:
   ```powershell
   npx wrangler deploy
   ```
6. (Optional) Deploy `apps/web/dist` to **Cloudflare Pages** (free);
   `apps/web/public/_headers` automatically applies strict CSP and security
   headers.
7. On your first phone: **Settings → Sync** → enter your Worker URL → tap
   **Enable sync (new vault)** → **save your recovery code safely**.
8. Tap **Pair another phone** to show a one-time QR code and pairing code.
9. On your second phone: **Settings → Sync** → scan or paste the pairing code →
   tap **Join vault**.

Published free-tier limits enforced by the Worker are listed in
[`SECURITY.md`](../SECURITY.md#free-tier-worker-limits-free_tier_limits).

## 7. Backups, `.ics` import/export & recovery

- **Settings → Backup:** Export a full JSON backup anytime (including tasks,
  events, habits, reminders, jobs, settings, learning stats, and Chat phrase
  memory). Restoring a broken file leaves your current data untouched.
- **Calendar `.ics`:** Import and export standard `.ics` files (with time zones
  and `RRULE` repeats).
- **Places & location:** Saved places and location history live only on this
  device and are never synced or sent to AI. Use **Delete location history** in
  Settings anytime.
- **Crash recovery:** If a screen ever hits an error, `AppBoundary` keeps your
  IndexedDB untouched and gives you a direct **Export backup** button (with raw
  recovery export if settings look damaged).

## 8. What the phone tells Daybook (Android)

More → Check-up shows what works and opens the right setting for what does not.

- **Phone calendar:** appointments block time in the plan and are never copied. "Plan the way" finds the trip there.
- **Downloaded calendar files:** new `.ics` files in Downloads are added with a reminder, and can be undone.
- **Notifications:** delays, parcels and payments from the apps on your list. Payments always wait in Money for your check.
- **Sleep:** from the watch, or from when the phone was put down and picked up.
- **Habits:** something done three times at a steady pace is suggested again.
- **Automatic backup:** once a day, the first time Daybook is opened, encrypted with your password. The last 7 stay on the phone.
- **Job tracker:** Jobs → "Choose your tracker from Drive". The sheet is read each time Jobs opens and always wins; nothing is written back.

## 9. The phone AI, and how to change it

Built-in rules answer first; sums and dates are always worked out by Daybook, not by the AI. The optional AI runs on the phone, sends nothing away, and:

- answers questions in Chat about your plan, jobs, spending and usual places, and writes texts such as a follow-up;
- opens “Your day” on Today with a sentence or two (dropped when it mentions a number that is not in your data);
- turns shared Instagram, YouTube, TikTok and web links into study material with a quiz (Learn);
- suggests a category for unknown shops, and words the ideas under Places & ideas.

- **Models:** Settings → "Get the on-device AI". Gemma 4 E4B is the best fit for 12 GB phones; lighter ones are listed below it.
- **A newer model:** "Get another model" → "Add a model from a link" → paste its Hugging Face page. It must offer a `.litertlm` file for phones. Then "Use" and "Test this model" to compare.
- **What Daybook learned stays** when you switch: confirmed and corrected wordings live in "Learned from you", not in the model.

For developers: the list is `LOCAL_AI_MODELS` in `packages/core/src/ai-model.ts` (one entry per model, nothing else to change). Another file format needs one class that implements `LocalModelEngine` and one line in `LocalModelEngines` (`LocalModelEngine.kt`).
