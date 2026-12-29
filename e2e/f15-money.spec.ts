import { expect, test } from "@playwright/test";

function buildInventedPdf(lines: string[]): Buffer {
  const escapePdf = (s: string) =>
    s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const contentLines = [
    "BT",
    "/F1 12 Tf",
    "50 750 Td",
    "16 TL",
    ...lines.map((line, i) =>
      i === 0 ? `(${escapePdf(line)}) Tj` : `T* (${escapePdf(line)}) Tj`,
    ),
    "ET",
  ];
  const stream = contentLines.join("\n");
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

test("Money tracks text, PDF bill, CSV duplicate, refund, exact totals, recurring bill task, delete all, and sends no money data over network", async ({
  page,
}) => {
  const moneyLeaks: string[] = [];
  page.on("request", (req) => {
    const url = req.url();
    const post = req.postData() ?? "";
    const combined = `${url}\n${post}`;
    if (
      /Muster Strom|Aldi|47\.60|47,60|12\.40|12,40|39\.99|Fiber Internet/i.test(
        combined,
      )
    ) {
      moneyLeaks.push(url);
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Money", exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Money" }),
  ).toBeVisible();
  const quick = page.getByLabel("Quick expense");
  await expect(quick).toBeEnabled();

  // 1) Add expense by text (German decimal format)
  await quick.fill("spent 12,40 at Aldi");
  await page.getByRole("button", { name: "Check expense" }).click();
  await expect(page.getByLabel("Preview amount")).toHaveValue("12.40");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByText(/Saved expense €12\.40 at Aldi/)).toBeVisible();

  // 2) Add invented text PDF bill on device and correct wrong amount
  const pdfBuffer = buildInventedPdf([
    "Muster Strom GmbH",
    "Rechnungsdatum: 18.12.2026",
    "Gesamtbetrag: 49.60 EUR",
  ]);
  await page
    .getByLabel("Import bill PDF or photo (on device only)")
    .setInputFiles({
      name: "muster-strom-bill.pdf",
      mimeType: "application/pdf",
      buffer: pdfBuffer,
    });
  await expect(page.getByLabel("Preview amount")).toHaveValue("49.60");
  // Correct wrong amount to 47.60
  await page.getByLabel("Preview amount").fill("47.60");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(
    page.getByText(/Saved expense €47\.60 at Muster Strom GmbH/),
  ).toBeVisible();

  // 3) Import bank CSV with duplicate of PDF bill + a refund
  const csvBuffer = Buffer.from(
    [
      "Buchungstag;Empfänger;Betrag;Währung",
      "19.12.2026;Muster Strom GmbH;-47,60;EUR",
      "20.12.2026;Aldi;2,40;EUR",
    ].join("\n"),
    "utf8",
  );
  await page.getByLabel("Import bank CSV").setInputFiles({
    name: "bank-dec.csv",
    mimeType: "text/csv",
    buffer: csvBuffer,
  });
  await expect(page.getByText(/1 possible duplicate unchecked/)).toBeVisible();
  await page.getByRole("button", { name: "Save selected rows" }).click();
  await expect(page.getByText("Saved 1 CSV transaction.")).toBeVisible();

  // Exact-to-the-cent total: 12.40 + 47.60 - 2.40 = 57.60
  await expect(
    page.getByLabel(/EUR summary for/).locator(".money-total"),
  ).toHaveText("€57.60");

  // 4) Recurring bill creates exactly one task
  await page.getByLabel("Bill name").fill("Fiber Internet");
  await page.getByLabel("Bill amount").fill("39.99");
  await page.getByRole("button", { name: "Add recurring bill" }).click();
  await expect(
    page.getByText(/Added recurring bill “Fiber Internet”/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add upcoming bill tasks" }).click();
  await expect(
    page.getByText("Added 1 upcoming bill task to your plan."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add upcoming bill tasks" }).click();
  await expect(
    page.getByText("No new upcoming bill tasks to add."),
  ).toBeVisible();

  // Confirm reload persists exact total
  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Money", exact: true }).click();
  await expect(
    page.getByLabel(/EUR summary for/).locator(".money-total"),
  ).toHaveText("€57.60");

  // 5) Delete all money data
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete all money data" }).click();
  await expect(
    page.getByText("All money data deleted from this device."),
  ).toBeVisible();

  expect(moneyLeaks).toEqual([]);
});

test("Chat reads pay as money in and asks when it cannot tell", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const input = page.getByLabel("Message Daybook");
  const log = page.getByRole("log");
  const send = async (text: string) => {
    await input.fill(text);
    await input.press("Enter");
  };

  await send("salary 2500 €");
  await expect(log).toContainText("Check this refund before saving: €2,500.00 at salary.");

  await send("got 20 € from mum");
  await expect(log).toContainText("Did you get this or pay it?");
  await page.getByRole("button", { name: "I got it" }).click();
  await expect(log).toContainText("Check this refund before saving: €20.00 at mum.");
  await page.getByRole("button", { name: /save/i }).last().click();
  await expect(log).toContainText("Saved refund €20.00 at mum");

  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Money", exact: true }).click();
  await expect(page.locator(".money-entry-row").filter({ hasText: "mum" })).toContainText("Refund");

  await page.getByLabel("Quick expense").fill("got 20 € from mum");
  await page.getByRole("button", { name: "Check expense" }).click();
  await expect(page.getByText("Did you get this or pay it?")).toBeVisible();
});
