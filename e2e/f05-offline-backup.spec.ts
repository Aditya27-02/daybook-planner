import { expect, test } from "@playwright/test";

test(
  "offline reload, full backup restore, rejected backup, and recurring ICS",
  async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Add a task").fill("offline backup check 20m");
    await page.getByRole("button", { name: "Preview" }).click();
    await page.getByRole("button", { name: "Save task" }).click();
    await expect(
      page.getByText("offline backup check", { exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Habits", exact: true }).click();
    await page.getByLabel("New habit").fill("Morning walk");
    await page.getByRole("button", { name: "Add habit" }).click();
    await expect(page.getByText("Morning walk")).toBeVisible();

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByLabel("New project").fill("Home");
    await page.getByRole("button", { name: "Add project" }).click();
    await expect(page.getByText("Home", { exact: true })).toBeVisible();

    const downloadWait = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export JSON backup" }).click();
    const backup = await downloadWait;
    const backupPath = await backup.path();
    expect(backupPath).not.toBeNull();

    await page.evaluate(async () => {
      const request = indexedDB.open("daybook-local");
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction(Array.from(db.objectStoreNames), "readwrite");
      for (const name of Array.from(db.objectStoreNames)) {
        tx.objectStore(name).clear();
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    });
    await page.reload();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByLabel("Restore full backup").setInputFiles(backupPath!);
    await expect(page.getByRole("alert")).toContainText("Backup restored");
    await expect(page.getByText("Home", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Habits", exact: true }).click();
    await expect(page.getByText("Morning walk")).toBeVisible();
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(
      page.getByText("offline backup check", { exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByLabel("Restore full backup").setInputFiles({
      name: "broken-json.json",
      mimeType: "application/json",
      buffer: Buffer.from("{broken"),
    });
    await expect(page.getByRole("alert")).toContainText("not valid JSON");
    await page.getByLabel("Restore full backup").setInputFiles({
      name: "broken.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({ format: "daybook-backup", version: 1, tasks: [null] }),
      ),
    });
    await expect(page.getByRole("alert")).toContainText("Backup is invalid");
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(
      page.getByText("offline backup check", { exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:weekly",
      "DTSTART;TZID=Europe/Berlin:20261222T090000",
      "DTEND;TZID=Europe/Berlin:20261222T093000",
      "RRULE:FREQ=WEEKLY;BYDAY=TU",
      "SUMMARY:Weekly appointment",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    await page.getByLabel("Import calendar file").setInputFiles({
      name: "calendar.ics",
      mimeType: "text/calendar",
      buffer: Buffer.from(`${ics}\r\n`),
    });
    await expect(page.getByRole("alert")).toContainText(
      "Imported 0 tasks and 1 events",
    );
    await page.reload();
    await page.getByRole("button", { name: "Week", exact: true }).click();
    await expect(
      page.getByText("Weekly appointment", { exact: true }),
    ).toBeVisible();

    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.getByLabel("Add a task")).toBeVisible();
    await page.getByLabel("Add a task").fill("created while offline 15m");
    await page.getByRole("button", { name: "Preview" }).click();
    await page.getByRole("button", { name: "Save task" }).click();
    await expect(
      page.getByText("created while offline", { exact: true }),
    ).toBeVisible();
    await page.context().setOffline(false);
  },
);
