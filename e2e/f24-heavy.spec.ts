import { expect, test } from "@playwright/test";
test.setTimeout(100_000);
test("heavy data stays quick", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto("/"); await expect(page.getByRole("main")).toBeVisible();
  // On a busy computer the screen shows before Daybook has created its database.
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toContain("daybook-local");
  await page.evaluate(async () => {
    const dbs = await indexedDB.databases(); const name = dbs.map((d) => d.name!).find((n) => !/key/.test(n))!;
    const db: IDBDatabase = await new Promise((ok) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); });
    const names = [...db.objectStoreNames]; const tx = db.transaction(names, "readwrite"); const now = Date.now(); const iso = (ms: number) => new Date(now + ms).toISOString();
    const ts = names.find((n) => /task/.test(n))!, ev = names.find((n) => /event/.test(n))!, mo = names.find((n) => /money/.test(n))!;
    for (let i = 0; i < 1200; i++) tx.objectStore(ts).put({ id: `t${i}`, kind: "task", title: `Made up task ${i}`, minutes: 15 + (i % 8) * 15, priority: 1 + (i % 4), done: i % 3 !== 0, dependsOn: [], createdAt: iso(-i * 3600e3), ...(i % 5 === 0 ? { deadline: iso((i % 30) * 86400e3) } : {}), ...(i % 40 === 0 ? { recurrence: "FREQ=DAILY" } : {}) });
    for (let i = 0; i < 500; i++) tx.objectStore(ev).put({ id: `e${i}`, kind: "event", title: `Event ${i}`, start: iso((i - 250) * 6 * 3600e3), end: iso((i - 250) * 6 * 3600e3 + 3600e3), createdAt: iso(-1e9) });
    const old: any = await new Promise((ok) => { const r = tx.objectStore(mo).get("main"); r.onsuccess = () => ok(r.result); });
    (window as any).hadMoney = !!old; await new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = () => no(tx.error); });
  });
  const took: Record<string, number> = {}; let t = Date.now(); await page.reload(); await expect(page.getByRole("main")).toContainText("Made up task", { timeout: 40_000 }); took.start = Date.now() - t;
  for (const tab of ["Chat", "Week", "Jobs", "Money", "More", "Today"]) { t = Date.now(); await page.getByRole("button", { name: tab, exact: true }).last().click(); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); took[tab] = Date.now() - t; }
  await page.getByRole("button", { name: "Chat", exact: true }).click(); t = Date.now(); await page.getByLabel("Message Daybook").pressSequentially("buy milk tomorrow at 5pm"); took.typing24 = Date.now() - t; t = Date.now(); await page.getByRole("button", { name: "Send", exact: true }).click(); await expect(page.getByRole("log")).toContainText("Added"); took.send = Date.now() - t;
  expect(errors).toEqual([]);
  // Generous limits, so a busy computer does not fail the test.
  expect(took.start).toBeLessThan(8_000);
  for (const [step, ms] of Object.entries(took)) if (step !== "start") expect(ms, step).toBeLessThan(3_000);
});
