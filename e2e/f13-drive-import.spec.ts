import { expect, test } from "@playwright/test";

const LAYOUT_A =
  "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload\n" +
  "1,Nordstern GmbH,Data Analyst,München,2026-12-10,Sent 17 Dec,,Friendly team,https://example.test/a1,CV\n";

const LAYOUT_B =
  "#,Professor,Institution,City,Email,Address checked?,Topic 1,Topic 2,Draft status,Sent on,Reply,Next step\n" +
  "1,Dr. Lena Weber,Universität Köln,Köln,weber@example.test,Yes,ML,NLP,Sent; follow-up sent 2026-12-07,2026-12-01,,Wait for reply\n";

const LAYOUT_C =
  "Date,Company,Job title,Area,Pay,Channel,Contact,Link,Status,Notes\n" +
  "2026-12-12,Bäckerei Süd,Barista,Berlin Mitte,€14/hr,Walk-in,Frau Klein,https://example.test/c1,Ready to submit,Morning shift\n";

const LAYOUT_D =
  "#,Company,Role,Location,Fit,Why / gaps,German needed,Salary,Apply via,Link,Docs to send,Status,Next step\n" +
  "1,Alpen Cloud,Backend Dev,Hamburg,Strong,Good TS; gaps in Go,B1,€58k,Portal,https://example.test/d1,CV + Letter,Draft,Tailor CV\n";

function csvPayload(name: string, text: string) {
  return {
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(text, "utf-8"),
  };
}

test("imports all four layouts, corrects a status, handles re-import conflict, and ignores broken files", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-22T10:00:00") });
  await page.goto("/");
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save job" })).toBeEnabled();

  await page
    .getByText("Import tracker (CSV, XLSX, or Google Sheets)")
    .click();
  const fileInput = page.getByLabel("Import tracker file");

  // Broken file changes nothing.
  await fileInput.setInputFiles(
    csvPayload("broken.csv", 'Company,Role\n"unclosed'),
  );
  await expect(
    page.getByRole("alert").filter({ hasText: /unclosed quote/i }),
  ).toBeVisible();

  // Layout (a): correct guessed status and save.
  await fileInput.setInputFiles(csvPayload("career-applied.csv", LAYOUT_A));
  await expect(page.getByText("Career applications (a)")).toBeVisible();
  await page
    .getByLabel("Stage for row 2 Nordstern GmbH")
    .selectOption("interview");
  await page.getByRole("button", { name: "Save imported rows (1)" }).click();
  await expect(page.getByLabel("Import preview")).toBeHidden();
  await expect(fileInput).toBeEnabled();
  await expect(
    page.getByText("Data Analyst · Nordstern GmbH"),
  ).toBeVisible();

  // Layout (b): PhD outreach.
  await fileInput.setInputFiles(csvPayload("phd.csv", LAYOUT_B));
  await expect(page.getByText("PhD outreach (b)")).toBeVisible();
  await page.getByRole("button", { name: "Save imported rows (1)" }).click();
  await expect(page.getByLabel("Import preview")).toBeHidden();
  await expect(fileInput).toBeEnabled();

  // Layout (c): Casual jobs.
  await fileInput.setInputFiles(csvPayload("casual.csv", LAYOUT_C));
  await expect(page.getByText("Casual jobs (c)")).toBeVisible();
  await page.getByRole("button", { name: "Save imported rows (1)" }).click();
  await expect(page.getByLabel("Import preview")).toBeHidden();
  await expect(fileInput).toBeEnabled();

  // Layout (d): Career shortlist & fit.
  await fileInput.setInputFiles(csvPayload("shortlist.csv", LAYOUT_D));
  await expect(page.getByText("Career shortlist & fit (d)")).toBeVisible();
  await page.getByRole("button", { name: "Save imported rows (1)" }).click();
  await expect(page.getByLabel("Import preview")).toBeHidden();
  await expect(fileInput).toBeEnabled();
  await expect(page.getByText("Backend Dev · Alpen Cloud")).toBeVisible();

  // Reload to confirm persistence, then verify PhD & Casual kinds.
  await page.reload();
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await expect(
    page.getByText("Data Analyst · Nordstern GmbH"),
  ).toBeVisible();
  await page.getByLabel("Kind").selectOption("phd");
  await expect(
    page.getByText("Dr. Lena Weber · Universität Köln"),
  ).toBeVisible();
  await page.getByLabel("Kind").selectOption("casual");
  await expect(page.getByText("Barista · Bäckerei Süd")).toBeVisible();
  await page.getByLabel("Kind").selectOption("career");

  // Edit Nordstern locally so a changed re-import asks about the conflict.
  await page
    .getByRole("button", {
      name: "Edit job Data Analyst at Nordstern GmbH",
    })
    .click();
  await page.getByLabel("Location or place").fill("Stuttgart");
  await page.getByRole("button", { name: "Save job changes" }).click();
  await expect(page.getByText(/Stuttgart/)).toBeVisible();

  await page
    .getByText("Import tracker (CSV, XLSX, or Google Sheets)")
    .click();
  const updatedA =
    "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload\n" +
    "1,Nordstern GmbH,Data Analyst,Zürich,2026-12-10,Sent 17 Dec,,Friendly team,https://example.test/a1,CV\n" +
    "2,Ostsee Systems,QA Engineer,Bremen,2026-12-21,Saved,,,https://example.test/a2,CV\n";
  await fileInput.setInputFiles(csvPayload("career-applied.csv", updatedA));
  await expect(
    page.getByRole("alert").filter({ hasText: /Edit conflict detected/i }),
  ).toBeVisible();
  await page.getByLabel("Conflict choice for row 2").selectOption("keep-app");
  await page.getByRole("button", { name: "Save imported rows (2)" }).click();
  await expect(page.getByLabel("Import preview")).toBeHidden();
  await expect(
    page.getByText("QA Engineer · Ostsee Systems"),
  ).toBeVisible();
  await expect(
    page.getByText("Data Analyst · Nordstern GmbH"),
  ).toHaveCount(1);
  await expect(page.getByText(/Stuttgart/)).toBeVisible();
});

test("falls back to file import when Android Google Sheets permission is refused", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Linux; Android 16; SM-S948B)",
      configurable: true,
    });
    (window as unknown as Record<string, unknown>).daybookNative = {
      checkHealthConnectAvailability: async () => ({
        status: "available",
        backgroundReadAvailable: false,
      }),
      getHealthPermissions: async () => ({ granted: [], permission: "denied" }),
      requestHealthPermissions: async () => ({
        granted: [],
        permission: "denied",
      }),
      readWatchHealth: async () => ({
        capturedAt: new Date().toISOString(),
        source: "health_connect",
      }),
      checkExactAlarmPermission: async () => ({ canScheduleExact: true }),
      openExactAlarmSettings: async () => ({ opened: true }),
      scheduleNotification: async () => ({ scheduled: true, mode: "exact" }),
      cancelNotification: async () => ({ cancelled: true }),
      syncScheduledReminders: async () => ({ scheduledCount: 0, mode: "exact" }),
      getKeystoreStatus: async () => ({
        ready: true,
        backupExcluded: true,
        alias: "daybook-test",
      }),
      getLlmStatus: async () => ({
        available: false,
        modelInstalled: false,
        modelName: null,
        modelSizeMb: null,
        backend: "none",
      }),
      parseWithLlm: async () => ({ output: "" }),
      connectGoogleSheets: async () => ({
        connected: false,
        errorCode: "permission_denied",
      }),
      readGoogleSheet: async () => ({
        ok: false,
        errorCode: "permission_denied",
      }),
    };
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save job" })).toBeEnabled();
  await page
    .getByText("Import tracker (CSV, XLSX, or Google Sheets)")
    .click();
  await page
    .getByLabel("Google Sheets link or ID (read-only)")
    .fill(
      "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit",
    );
  await page
    .getByRole("button", { name: "Import from Google Sheets" })
    .click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: /Google Sheets access was refused/i }),
  ).toBeVisible();
  await expect(page.getByText(/Fallback ready:/i)).toBeVisible();

  // Fallback CSV import succeeds seamlessly.
  await page
    .getByLabel("Import tracker file")
    .setInputFiles(csvPayload("fallback.csv", LAYOUT_A));
  await expect(page.getByText("Career applications (a)")).toBeVisible();
  await page.getByRole("button", { name: "Save imported rows (1)" }).click();
  await expect(
    page.getByText("Data Analyst · Nordstern GmbH"),
  ).toBeVisible();
});
