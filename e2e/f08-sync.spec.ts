import { expect, test, type Page } from "@playwright/test";
import { startLocalSyncServer } from "../apps/worker/dist/local-server.js";

let server: Awaited<ReturnType<typeof startLocalSyncServer>>;

test.beforeAll(async () => {
  server = await startLocalSyncServer({ port: 0, dbPath: ":memory:" });
});

test.afterAll(async () => {
  await server.close();
});

async function waitForTaskSaved(page: Page) {
  await expect(page.getByRole("form", { name: "Task preview" })).toHaveCount(0);
}

async function addTask(page: Page, text: string) {
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await page.getByLabel("Add a task").fill(text);
  await page.getByRole("button", { name: "Preview" }).click();
  const save = page.getByRole("button", { name: "Save task" });
  await expect(save).toBeEnabled();
  await save.click();
  await waitForTaskSaved(page);
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByText("Two-phone encrypted sync")).toBeVisible();
}

async function syncDevice(page: Page) {
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await openSettings(page);
  const button = page.getByRole("button", { name: "Sync now" });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(
    page.getByRole("status").filter({ hasText: /^Synced:/ }),
  ).toBeVisible();
}

/** Edit and Delete sit behind the row's options button. */
async function openOptions(page: Page, title: string) {
  const button = page.getByRole("button", { name: `Options for ${title}` });
  if ((await button.getAttribute("aria-expanded")) !== "true") {
    await button.click();
  }
}

test("two devices pair, sync CRUD both ways, merge offline edits, hide server text, and revoke", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const androidCtx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    userAgent:
      "Mozilla/5.0 (Linux; Android 16; SM-S948B) AppleWebKit/537.36 Mobile Safari/537.36",
  });
  const iphoneCtx = await browser.newContext({
    viewport: { width: 430, height: 932 },
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
  });

  const android = await androidCtx.newPage();
  const iphone = await iphoneCtx.newPage();

  try {
    await android.goto("/");
    await iphone.goto("/");

    // 1. Android creates a task and enables encrypted sync
    await addTask(android, "Secret dental checkup 30m");
    await openSettings(android);
    await android.getByLabel("Sync server URL").fill(server.url);
    await android.getByLabel("Device label").fill("My S26 Ultra");
    const enable = android.getByRole("button", {
      name: "Enable sync",
    });
    await expect(enable).toBeEnabled();
    await enable.click();
    await expect(android.getByText(/Encrypted sync enabled/i)).toBeVisible();
    await expect(
      android.getByLabel("Recovery code", { exact: true }),
    ).toHaveValue(/^DBK1\./);

    // Generate pairing code + QR
    await android.getByRole("button", { name: "Pair another phone" }).click();
    const code =
      (await android.getByTestId("pairing-code").textContent())?.trim() ?? "";
    expect(code).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$/);
    await expect(
      android.getByRole("img", { name: /Pairing QR code/i }),
    ).toBeVisible();

    // 2. iPhone tries a wrong code first -> fails cleanly
    await openSettings(iphone);
    await iphone.getByLabel("Sync server URL").fill(server.url);
    await iphone.getByLabel("Device label").fill("My iPhone 15");
    await iphone.getByLabel("Pairing code or QR text").fill("ZZZZ-ZZZZ-ZZZZ");
    const pairBtn = iphone.getByRole("button", { name: "Pair this device" });
    await expect(pairBtn).toBeEnabled();
    await pairBtn.click();
    await expect(iphone.getByRole("alert")).toContainText(
      /invalid or expired/i,
    );

    // iPhone pairs with the real code
    await iphone.getByLabel("Pairing code or QR text").fill(code);
    await pairBtn.click();
    await expect(iphone.getByText(/Paired phones/i)).toBeVisible();

    // iPhone sees Android's task
    await iphone.getByRole("button", { name: "Today", exact: true }).click();
    await expect(
      iphone.locator("article", { hasText: "Secret dental checkup" }),
    ).toBeVisible();

    // 3. iPhone creates, updates, and deletes -> Android sees each change
    await addTask(iphone, "Buy fresh oat milk 15m");
    await syncDevice(iphone);
    await syncDevice(android);
    await android.getByRole("button", { name: "Today", exact: true }).click();
    await expect(
      android.locator("article", { hasText: "Buy fresh oat milk" }),
    ).toBeVisible();

    await iphone.getByRole("button", { name: "Today", exact: true }).click();
    await openOptions(iphone, "Buy fresh oat milk");
    await iphone
      .getByRole("button", { name: "Edit Buy fresh oat milk" })
      .click();
    await iphone.getByLabel("Task title").fill("Buy organic oat milk");
    await iphone.getByRole("button", { name: "Save changes" }).click();
    await waitForTaskSaved(iphone);
    await syncDevice(iphone);
    await syncDevice(android);
    await android.getByRole("button", { name: "Today", exact: true }).click();
    await expect(
      android.locator("article", { hasText: "Buy organic oat milk" }),
    ).toBeVisible();

    await iphone.getByRole("button", { name: "Today", exact: true }).click();
    await openOptions(iphone, "Buy organic oat milk");
    await iphone
      .getByRole("button", { name: "Delete Buy organic oat milk" })
      .click();
    await expect(
      iphone.locator("article", { hasText: "Buy organic oat milk" }),
    ).toHaveCount(0);
    await syncDevice(iphone);
    await syncDevice(android);
    await android.getByRole("button", { name: "Today", exact: true }).click();
    await expect(android.getByText("Buy organic oat milk")).toHaveCount(0);

    // 4. Android updates & deletes -> iPhone sees changes
    await openOptions(android, "Secret dental checkup");
    await android
      .getByRole("button", { name: "Edit Secret dental checkup" })
      .click();
    await android.getByLabel("Task title").fill("Morning dental checkup");
    await android.getByRole("button", { name: "Save changes" }).click();
    await waitForTaskSaved(android);
    await syncDevice(android);
    await syncDevice(iphone);
    await iphone.getByRole("button", { name: "Today", exact: true }).click();
    await expect(
      iphone.locator("article", { hasText: "Morning dental checkup" }),
    ).toBeVisible();

    // 5. Both edit offline (same task, different fields + new tasks), reconnect
    await androidCtx.setOffline(true);
    await iphoneCtx.setOffline(true);

    await android.getByRole("button", { name: "Today", exact: true }).click();
    await openOptions(android, "Morning dental checkup");
    await android
      .getByRole("button", { name: "Edit Morning dental checkup" })
      .click();
    await android.getByLabel("Task title").fill("Dental visit confirmed");
    await android.getByRole("button", { name: "Save changes" }).click();
    await waitForTaskSaved(android);
    await addTask(android, "Offline Android draft 20m");

    await iphone.getByRole("button", { name: "Today", exact: true }).click();
    await openOptions(iphone, "Morning dental checkup");
    await iphone
      .getByRole("button", { name: "Edit Morning dental checkup" })
      .click();
    await iphone.getByLabel("Estimate in minutes").fill("45");
    await iphone.getByRole("button", { name: "Save changes" }).click();
    await waitForTaskSaved(iphone);
    await addTask(iphone, "Offline iPhone draft 25m");

    await androidCtx.setOffline(false);
    await iphoneCtx.setOffline(false);

    await syncDevice(android);
    await syncDevice(iphone);
    await syncDevice(android);

    await android.getByRole("button", { name: "Today", exact: true }).click();
    await iphone.getByRole("button", { name: "Today", exact: true }).click();
    for (const page of [android, iphone]) {
      const dentalCard = page.locator("article", {
        hasText: "Dental visit confirmed",
      });
      await expect(dentalCard).toBeVisible();
      await expect(dentalCard).toContainText(/45\s*minutes/i);
      await expect(
        page.locator("article", { hasText: "Offline Android draft" }),
      ).toBeVisible();
      await expect(
        page.locator("article", { hasText: "Offline iPhone draft" }),
      ).toBeVisible();
    }

    // Android deletes a synced task -> iPhone sees the deletion
    await openOptions(android, "Offline Android draft");
    await android
      .getByRole("button", { name: "Delete Offline Android draft" })
      .click();
    await expect(
      android.locator("article", { hasText: "Offline Android draft" }),
    ).toHaveCount(0);
    await syncDevice(android);
    await syncDevice(iphone);
    await iphone.getByRole("button", { name: "Today", exact: true }).click();
    await expect(iphone.getByText("Offline Android draft")).toHaveCount(0);

    // 6. Stored SQLite server rows contain NO readable text
    const serverDump = JSON.stringify({
      vaults: server.raw.prepare("SELECT * FROM vaults").all(),
      devices: server.raw.prepare("SELECT * FROM devices").all(),
      records: server.raw.prepare("SELECT * FROM records").all(),
    });
    for (const secret of [
      "Secret dental checkup",
      "Dental visit confirmed",
      "Buy fresh oat milk",
      "Buy organic oat milk",
      "Offline Android draft",
      "Offline iPhone draft",
      "My S26 Ultra",
      "My iPhone 15",
    ]) {
      expect(serverDump).not.toContain(secret);
    }

    // 7. Revoke iPhone from Android -> iPhone sync fails
    await openSettings(android);
    await android.getByRole("button", { name: "Show paired devices" }).click();
    await android.getByRole("button", { name: "Revoke My iPhone 15" }).click();
    await expect(android.getByText(/Revoked My iPhone 15/i)).toBeVisible();

    await openSettings(iphone);
    await iphone.getByRole("button", { name: "Sync now" }).click();
    await expect(iphone.getByRole("alert")).toContainText(/revoked/i);
  } finally {
    await androidCtx.close();
    await iphoneCtx.close();
  }
});
