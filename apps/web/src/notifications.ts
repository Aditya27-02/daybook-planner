export type NotificationAdapter = {
  requestPermission(openSettings?: boolean): Promise<"granted" | "denied" | "unsupported">;
  notify(title: string, alarmId?: number): boolean;
};

/** Notifications in the browser. The Android app plugs its own in here. */
export function createNotificationAdapter(
  userAgent: string,
  browser: Window & typeof globalThis,
): NotificationAdapter {
  const android = /Android/i.test(userAgent);
  return {
    async requestPermission() {
      if (!android || !("Notification" in browser)) return "unsupported";
      try {
        return (await browser.Notification.requestPermission()) === "granted"
          ? "granted"
          : "denied";
      } catch {
        return "denied";
      }
    },
    notify(title) {
      if (
        !android ||
        !("Notification" in browser) ||
        browser.Notification.permission !== "granted"
      ) {
        return false;
      }
      try {
        new browser.Notification(title, { body: "Daybook reminder" });
        return true;
      } catch {
        return false;
      }
    },
  };
}

