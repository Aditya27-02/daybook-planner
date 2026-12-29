import { expect, test } from "@playwright/test";

// Tuesday 22 December 2026, 11:55 Europe/Berlin (UTC+1)
test.use({ timezoneId: "Europe/Berlin" });

test("tonight shows the current hour through midnight after the usual evening window", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-22T21:30:00Z") });
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();

  const input = page.getByLabel("Message Daybook");
  await input.fill("pick up parcel tonight");
  await input.press("Enter");

  await expect(page.getByRole("log")).toContainText(/pick up parcel.*22:00–24:00/i);
});

test("everyday Chat sentences, respected times, German, navigation, undo, and reload", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.clock.install({ time: new Date("2026-12-22T10:55:00Z") });
  await page.goto("/");

  // Bar: Today, Chat, Week, Jobs, Money, More
  const navButtons = page.locator("nav button");
  await expect(navButtons).toHaveCount(6);
  await expect(navButtons).toHaveText(["Today", "Chat", "Week", "Jobs", "Money", "More"]);

  // Open Chat and confirm plain wording (no developer terms)
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const chat = page.getByRole("region", { name: "Chat assistant" });
  await expect(chat).not.toContainText(/TASK-\d+|deterministic parser|model weights/i);

  const input = page.getByLabel("Message Daybook");
  const log = page.getByRole("log");
  const send = async (text: string) => {
    await input.fill(text);
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
    await input.press("Enter");
  };

  // 1. Fixed date+time reminder
  await send("remind me tomorrow at 9 to call mum");
  await expect(log).toContainText("call mum");
  await expect(log).toContainText("09:00");
  await expect(log).toContainText("with a reminder");

  // 2. Event with default 60m duration (rolls to 2027)
  await send("dentist on 5 January at 3pm");
  await expect(log).toContainText("dentist");
  await expect(log).toContainText("15:00–16:00");

  // 3. Weekly recurring anchored on Monday 28 Dec 18:00
  await send("add gym every Monday at 18:00");
  await expect(log).toContainText("gym");
  await expect(log).toContainText("Mon 28 Dec");
  await expect(log).toContainText("18:00");
  await expect(log).toContainText("every week");

  // 4. Compound sentence: two items tomorrow (morning + 6pm)
  await send("apply to 3 jobs tomorrow morning and gym at 6pm");
  await expect(log).toContainText("apply to 3 jobs");
  await expect(log).toContainText("09:00–12:00");
  await expect(log).toContainText("18:00");

  // 5. Place reminders (waiting for place, not planned at a time)
  await send("buy milk next time at lidl");
  await expect(log).toContainText("waiting for lidl");
  await send("eggs next time at aldi");
  await expect(log).toContainText("waiting for aldi");

  // 6. Completion variants
  await send("mark buy milk as done");
  await expect(log).toContainText("Completed “buy milk”");

  // 7. Day / now / free queries
  await send("what is left today?");
  await expect(log).not.toContainText("left today: call mum");
  await send("what do I have tomorrow?");
  await expect(log).toContainText("call mum");
  await send("what is on friday?");
  await expect(log).toContainText("Friday");
  await send("what should I do now?");
  await expect(log).toContainText(/Right now|Next up|You can start|Nothing/);
  await send("am I free at 4?");
  await expect(log).toContainText(/free|Busy/i);

  // 8. Job updates (unknown companies added with undo)
  await send("got a rejection from Acme");
  await expect(log).toContainText("Acme");
  await expect(log).toContainText("rejected");
  await send("I have an interview with Siemens on Monday at 10");
  await expect(log).toContainText("Siemens");
  await expect(log).toContainText("10:00");
  await expect(log).toContainText("45m prep task");

  // 9. Sleep check-in directly in Chat
  await send("went to bed at 2 and woke up at 10");
  await expect(log).toContainText("02:00–10:00");
  await send("slept from 1 to 9");
  await expect(log).toContainText("01:00–09:00");
  await send("just woke up");
  await expect(page.getByLabel("Chat bed time").last()).toBeVisible();
  await send("I slept badly");
  await expect(page.getByLabel("Chat wake time").last()).toBeVisible();

  // 10. Lights now & bedtime
  await send("goodnight, turn off the lights");
  await expect(
    page.getByRole("button", { name: "Turn on lights automation" }).last(),
  ).toBeVisible();
  await send("turn off all lights at bedtime");
  await expect(log).toContainText("Turned on bedtime lights");
  await send("close all the lights when I go to sleep");
  await expect(log).toContainText("Turned on bedtime lights");

  // 11. Unknown fallback offers Add as task / event / note
  await send("purple submarine teacup");
  await expect(
    page.getByRole("button", { name: "Add as task" }).last(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add as event" }).last(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add as note" }).last(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add as note" }).last().click();
  await expect(log).toContainText("Saved note: “purple submarine teacup”.");

  // 12. German sentences (reminder, done, tomorrow, shopping)
  await send("erinner mich morgen um 9 mama anzurufen");
  await expect(log).toContainText("mama anzurufen");
  await send("was habe ich morgen?");
  await expect(log).toContainText("09:00");
  await send("Milch beim nächsten mal bei Lidl kaufen");
  await expect(log).toContainText("waiting for Lidl");

  // 13. Extra everyday wordings (15+ additional sentences)
  const extraPhrases: [string, RegExp][] = [
    ["please remind me tomorrow at 11 to pay rent", /pay rent/i],
    ["can you add stretch every day at 7am", /stretch/i],
    ["add standup weekdays at 9:30", /standup/i],
    ["add laundry every 2 weeks on Sunday", /every 2 weeks/i],
    ["add backup files every month", /every month/i],
    ["add read book 30m", /read book/i],
    ["call plumber tomorrow  at  14:00", /plumber/i],
    ["doctor on 12 Jan at 10:30", /doctor/i],
    ["meeting with Anna on Thursday at 15:00", /Anna/i],
    ["add review notes", /review notes/i],
    ["done with read book", /Completed “read book”/i],
    ["finished my review notes", /Completed “review notes”/i],
    ["bought bread", /couldn’t find|Completed/i],
    ["Milch erledigt", /Completed|couldn’t find/i],
    ["Eier bei Aldi kaufen", /waiting for Aldi/i],
    ["was steht morgen an?", /call mum|09:00/i],
  ];
  for (const [phrase, pattern] of extraPhrases) {
    await send(phrase);
    await expect(log).toContainText(pattern);
  }

  // Undo works right next to the message it belongs to
  await send("add temporary check task 15m");
  await expect(log).toContainText("Added “temporary check task”");
  await expect(page.getByRole("button", { name: "Undo" }).last()).toBeEnabled();
  await page.getByRole("button", { name: "Undo" }).last().click();
  await expect(log).toContainText("Undone");

  // Reload keeps chat history and saved items
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(log).toContainText("Siemens");

  // Today keeps future items under Upcoming and waiting place reminders separate
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(
    page.locator("article", { hasText: "eggs" }).getByText("Waiting for aldi"),
  ).toBeVisible();
  const upcoming = page.getByRole("region", { name: "Upcoming" });
  await expect(upcoming).toContainText("call mum");
  await expect(upcoming).toContainText("gym");

  // Clear chat works
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "Clear chat" }).click();
  await expect(log).toContainText("Chat cleared.");

  // More menu reaches all secondary screens & Settings removes first-run setup after save
  await page.getByRole("button", { name: "More", exact: true }).click();
  for (const screenName of [
    "Inbox",
    "Habits",
    "Money",
    "Learn",
    "Insights",
    "Settings",
  ]) {
    await expect(
      page.getByRole("button", { name: screenName, exact: true }),
    ).toBeVisible();
  }
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Save planning settings" }).click();
  await expect(page.getByRole("status")).toContainText("saved on this device");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByLabel("First-run setup")).toHaveCount(0);
});
