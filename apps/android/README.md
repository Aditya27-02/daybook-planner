# The Android app

The screens are the web app from `apps/web`, shown by [Capacitor](https://capacitorjs.com) 9. This folder adds what a browser cannot do.

| Part | File in `android/app/src/main/java/app/daybook/personal` |
| --- | --- |
| Reminders and alarms, also after a restart | `ReminderScheduler.kt`, `ReminderReceiver.kt`, `ReminderAlarmReceiver.kt` |
| Steps, sleep, heart rate and exercise from Health Connect | `HealthConnectReader.kt` |
| Steps counted by the phone | `PhoneSteps.kt` |
| Notifications from the apps you choose | `DaybookNotificationListener.kt` |
| Calendar, downloaded files, the last use of the phone | `PhoneDataHelper.kt` |
| Leaving on time, and delays | `TripCheckWorker.kt`, `LeaveSoundService.kt` |
| Mails, read-only | `EmailHelper.kt`, `ImapClient.kt` |
| Keys in the Android Keystore | `KeystoreHelper.kt` |
| The AI on the phone | `LocalModelEngine.kt`, `LocalModelRunner.kt`, `ModelStore.kt` |
| The widget | `DayWidget.kt` |

The web app calls these through `apps/web/src/android-bridge.ts`. The browser tests replace them with `e2e/phone-fake.ts`.

## Build it

You need JDK 21 and the Android SDK (`compileSdk` 37, `minSdk` 26). From the main folder:

```
npm ci
npm run build
cd apps/android
npx cap sync android
cd android
./gradlew testDebugUnitTest assembleDebug
```

The app is then at `app/build/outputs/apk/debug/app-debug.apk`. Without the Android tools, open a pull request and GitHub builds it for you.

A debug build is signed with a key that exists only on that computer. Android does not install it over a build from another computer, and uninstalling erases the data in Daybook. Use a phone or a pretend phone without real data. To sign with a permanent key, set `DAYBOOK_KEYSTORE_PATH` and `DAYBOOK_SIGNING_PASSWORD`.

## Health data

`Galaxy Watch → Samsung Health → Health Connect → Daybook`. Data can arrive late or have gaps. Daybook shows how old it is, treats missing values as unknown and never as zero, and asks in the morning instead.

## Android documentation
- Health Connect setup & manifest rationale: https://developer.android.com/health-and-fitness/health-connect/get-started
- Health Connect read data, aggregation & `pageToken`: https://developer.android.com/health-and-fitness/health-connect/read-data
- Health Connect incremental `ChangesToken` sync: https://developer.android.com/health-and-fitness/health-connect/sync-data
- Exact alarms, fallback & reboot reschedule: https://developer.android.com/develop/background-work/services/alarms/schedule
- WorkManager persistent background work: https://developer.android.com/develop/background-work/background-tasks/persistent
- Android Keystore system: https://developer.android.com/privacy-and-security/keystore
- Android Auto Backup exclusions: https://developer.android.com/identity/data/autobackup
- LiteRT-LM Kotlin API: https://github.com/google-ai-edge/LiteRT-LM
