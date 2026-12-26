import {
  LIGHTS_NOTIFICATION_BODY,
  LIGHTS_NOTIFICATION_CHANNEL_ID,
  LIGHTS_NOTIFICATION_TITLE,
  defaultLightsSettings,
  isValidLightsSettings,
  type LightsSettings,
  type SmartHomeLightsAdapter,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";

export const lightsSettingsKey = "daybook.lights.v1";

export function readLightsSettings(): LightsSettings {
  try {
    const raw = localStorage.getItem(lightsSettingsKey);
    if (!raw) return { ...defaultLightsSettings };
    const parsed: unknown = JSON.parse(raw);
    return isValidLightsSettings(parsed)
      ? parsed
      : { ...defaultLightsSettings };
  } catch {
    return { ...defaultLightsSettings };
  }
}

export function saveLightsSettings(next: LightsSettings): void {
  if (!isValidLightsSettings(next)) {
    throw new Error("Lights settings are invalid and were not saved.");
  }
  localStorage.setItem(lightsSettingsKey, JSON.stringify(next));
}

/** Default Smart Home adapter that emits a distinct Android notification for
 *  Samsung Modes and Routines to trigger a SmartThings scene. No SmartThings
 *  token is stored. An official API adapter can implement this interface later. */
export function createRoutinesLightsAdapter(
  userAgent: string,
  browser: Window & typeof globalThis,
  bridge?: DaybookNativeBridge,
): SmartHomeLightsAdapter {
  const android = /Android/i.test(userAgent);
  return {
    id: "samsung-routines-notification",
    label: "Samsung Modes and Routines notification",
    async sendLightsOff({ source, dateKey }) {
      if (!android) {
        return {
          sent: false,
          reason:
            "Lights-off signals run on a Samsung phone via Samsung Modes and Routines. No signal was sent from iPhone.",
        };
      }
      if (
        bridge &&
        typeof bridge.sendLightsOffNotification === "function"
      ) {
        const res = await bridge.sendLightsOffNotification({
          title: LIGHTS_NOTIFICATION_TITLE,
          body: LIGHTS_NOTIFICATION_BODY,
          channelId: LIGHTS_NOTIFICATION_CHANNEL_ID,
        });
        return {
          sent: res.sent,
          signalId: res.signalId ?? `lights-${dateKey}-${source}`,
          reason: res.sent
            ? "Sent the “Daybook Lights Off” notification for Samsung Modes and Routines."
            : "Could not post the lights-off notification. Check Android notification permission.",
        };
      }
      if (
        "Notification" in browser &&
        browser.Notification.permission === "granted"
      ) {
        try {
          new browser.Notification(LIGHTS_NOTIFICATION_TITLE, {
            body: LIGHTS_NOTIFICATION_BODY,
            tag: `daybook-lights-off-${dateKey}`,
          });
          return {
            sent: true,
            signalId: `lights-${dateKey}-${source}`,
            reason:
              "Sent the “Daybook Lights Off” notification for Samsung Modes and Routines.",
          };
        } catch {
          return {
            sent: false,
            reason:
              "Could not post the lights-off notification in this browser.",
          };
        }
      }
      return {
        sent: false,
        reason:
          "Notification permission is not granted yet. Enable Android notifications to trigger your lights-off routine.",
      };
    },
  };
}
