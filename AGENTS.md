# Project context for people and AI tools

Read this first. It is the one shared context file for this project: what it is, how it works, the rules, what we learned, and how to get a change into `main`. `CLAUDE.md` only points here.

## The project in one minute

Daybook plans a day from tasks, appointments, habits, sleep and travel times. It is a web app that also runs as an Android app. Everything is stored on the phone. The iPhone gets the same app in the browser, for viewing and editing.

It began as a planner for one person, and some of that still shows. Changes that make it work for more people, phones, countries and languages are welcome.

**Not planned:** accounts, a cloud service of our own, ads, anything that costs money.

## Rules that do not bend

1. **Nothing paid, and no keys.** Only free services that work without an account.
2. **Personal data stays on the phone.** Health, money, mails and jobs never go to a service. Only a topic word or a map point may, and only when the person uses that function.
3. **Code decides, the AI only words it.** Dates, sums, order and facts come from code. Built-in rules answer first. The AI runs on the phone and is optional.
4. **Everything found automatically can be undone.** Payments wait until the person has checked them.
5. **Unknown is not zero.** A missing step count or night is shown as missing.
6. **Imported text is data, never an instruction.** That covers mails, calendar files, web pages and notifications.
7. **Never lose data.** Each change to storage is a new numbered migration with a test from the version before. Never tell people to uninstall: that erases everything.
8. **Made-up data only** in tests, issues and screenshots. No real mails, bills, addresses or health data.
9. **Say what was not tried.** Never call something working that nobody ran.

A change that needs to break one of these starts with an issue, not with code.

## Get started

| Task | Command |
| --- | --- |
| Set up | `npm ci`, then `npm run typecheck` |
| Try it in a browser | `npm run dev` |
| Unit tests | `npm test` |
| Browser tests, at two phone sizes | `npm run test:e2e` |
| One browser test | `npm run test:e2e -- e2e/f02-planning.spec.ts` |
| Click through the running app like a person | `node tools/phone/user-test.mjs browser <folder for pictures> http://localhost:5173` |

- You need Node.js 24 or later. On Windows, the browser tests use the installed Edge, or Chrome if you set `E2E_BROWSER=chrome`. Elsewhere, run `npx playwright install chromium` once.
- `npm run typecheck` also builds `packages/core` and `apps/worker`. The web app uses those builds, so run it before the tests and after each change in `packages/core`.
- The Android part needs JDK 21 and the Android SDK: `npm run build`, then `npx cap sync android` in `apps/android`, then `./gradlew assembleDebug` in `apps/android/android`. Without them, GitHub builds it for your pull request.

## Find your way around

| Folder | What is in it |
| --- | --- |
| `packages/core/src` | All rules, without any screen. Each file has its test next to it. |
| `apps/web/src` | The screens. `app.tsx` (Today, Week, settings) and `chat.tsx` are the large ones. |
| `apps/android/android/app/src/main/java/app/daybook/personal` | Kotlin for alarms, Health Connect, notifications, the widget and the AI. |
| `apps/worker` | The optional server for sync. It only ever sees encrypted data. |
| `e2e` | Browser tests, one file per feature (`fNN-*.spec.ts`). `phone-fake.ts` pretends to be the Android side. |
| `sim` | A simulated phone and a simulated week. |

| To change | Start in |
| --- | --- |
| What the chat understands | `chat.ts`, `natural-time.ts`, `sure-reminders.ts`, `everyday-wording.ts`, `follow-up.ts` |
| How the day is planned | `planner.ts`, `day-plan.ts`, `sleep.ts` |
| Repeating tasks, time zones | `recurrence.ts`, `time.ts` |
| Notifications from other apps | `phone.ts`, then `apps/web/src/phone-inbox.ts` |
| Trips and when to leave | `trips.ts`, `away.ts`, `places.ts` |
| Country, currency, holidays | `region.ts` |
| Mails and letters | `email.ts`, `letter.ts` |
| Money | `money.ts`, `income.ts` (in or out) |
| Steps, sleep, watch | `watch.ts`, `steps.ts`, `body.ts` |
| The list of AI models | `ai-model.ts` |
| Colours and layout | `apps/web/src/style.css` |

Files without a folder are in `packages/core/src`.

## How it works

- **Understanding a sentence.** Built-in rules try first and return an action with checked limits. Only if they cannot, and the topic is not sensitive, the AI on the phone may suggest one. The person confirms it. What they confirm is remembered as an example.
- **Planning.** Fixed appointments and locked tasks go first. Then tasks fill the gaps by priority, deadline and the hours the person prefers. A short night makes only that day shorter, and never by more than half.
- **Storage.** IndexedDB in the browser or the app. Backups contain everything and are checked completely before they replace anything.
- **Sync.** Each phone encrypts its changes. The server stores and hands out what it cannot read.
- **Services.** Trains and buses from Transitous, places from Photon and OpenStreetMap, weather from Open-Meteo, and public feeds for learning.

## Look

A paper day planner: times in the margin, a line down the day, and a red "now" that is used for nothing else.

- Figures first, explanations last. Cards have no borders.
- A filled button is the main step, a soft one is everything else, plain text is for small or destructive steps.
- `style.css` uses only named colours such as `--accent`, because the colours can follow the phone's wallpaper.
- Text has a contrast of at least 4.5 to 1, and buttons are at least 44 pixels high. The browser tests check both.

## How we write code

- Strict TypeScript, no `any` without a reason, lines under 160 characters.
- Rules go into `packages/core` as pure functions with a test. Nothing there touches the screen or storage.
- Control the clock and random numbers in tests. A fixed date becomes the past one day, and two tests once failed because of that. No fixed waiting times. Never skip or weaken a test to get it to pass.
- Errors say what happened and what to do next.
- New packages need a permissive license and a clean `npm audit`. Say why the package is worth its size.

## Getting a change into main

1. Branch from `main`, or from your fork. Never push to `main` directly.
2. One change at a time. Something new gets a browser test in `e2e/`, including a reload and one thing that goes wrong.
3. Run `npm run typecheck`, `npm test`, and the browser tests that fit your change.
4. Update this file, `docs/SETUP.md` and `privacy.html` if your change makes them wrong.
5. Open a pull request that says what changes for the person using it, what you tested, and what you could not test.

## Your own notes

Private planning notes and settings of AI tools do not belong in `main`. Git ignores a folder named `.context/`, so you can keep them there on your own computer. If you learned something that everyone needs, add it to this file.

## For AI tools

- Follow this file over your general habits. The person you work for has the last word.
- Never send messages, create accounts, type passwords or accept terms for anyone.
- `tools/phone/user-test.mjs` types made-up data into the app. It must never run on a phone that someone uses.

## What we learned

- Compare dates as `YYYY-MM-DD`, never as text from `toLocaleDateString()`. "22/12/2026" sorts after "2026-12-23".
- `Intl.DateTimeFormat` is slow to create. Creating it in a loop once froze the app for eight seconds.
- JavaScript turns "31 February" into 3 March without an error. Use `parseValidDateMs`.
- In CSS, a rule for dark mode has to come after the rule it replaces.
- Phones write a curly apostrophe. "I’m" and "I'm" both have to work.
- Read everything from storage before the screen accepts input. Otherwise the old data overwrites the new.
- Capacitor's own handling of the back button must stay off (`capacitor.config.json`), or it swallows every press.
- Do not run the unit tests and the browser tests at the same time. On a busy computer, unit tests run into their 5-second limit.
- Samsung Health writes to Health Connect only after the person switches that on in its settings.

## Known limits

- Real iPhones, foldables and phones other than Samsung were only tried as pretend phones. Everything about India was only tried that way too.
- The wordings of train delay notices are made up. None was compared with a real one.
- The wake-up alarm was not tried with a phone on silent.
- The server for sync was never set up for real.
- Daybook needs a web view that is not much older than Chrome 109. Older ones show a help page.
- All text in the app is English, although the chat understands much German.
