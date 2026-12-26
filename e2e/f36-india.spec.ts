import { expect, test, type Page } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Everything here is made up. The phone's clock is all that says where it is.
test.use({ timezoneId: "Asia/Kolkata" });
const at = (day: string, time: string) => new Date(`2026-12-${day}T${time}:00+05:30`);
const say = async (page: Page, text: string) => {
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};

test("A phone in India uses rupees, Indian payments and Indian times", async ({ page }) => {
  await page.clock.setFixedTime(at("24", "18:00"));
  await fakePhone(page, {
    status: { calendar: true } as never,
    signals: [
      { id: "upi", app: "com.phonepe.app", title: "PhonePe", text: "Rs 1,23,456.50 debited from A/c XX1234 to VPA musterstore@okbank. Never share your PIN.", at: at("24", "17:30").getTime() },
      { id: "in", app: "com.phonepe.app", title: "PhonePe", text: "You received ₹900 from Asha", at: at("24", "17:31").getTime() },
    ],
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "spent 250 at DMart");
  await page.getByRole("button", { name: /^(?:Save|Confirm|Add)\b.*(?:expense|money|spending|entry)/i }).click();
  await say(page, "call Asha tomorrow at 9");
  await expect(page.getByRole("log")).toContainText("09:00");
  await page.getByRole("button", { name: "Money", exact: true }).click();
  const money = page.getByRole("main");
  await expect(money).toContainText("₹250.00");
  await expect(money.getByLabel(/shop/i).first()).toHaveValue("musterstore");
  await expect(money).toContainText("₹1,23,456.50");
  await expect(money).not.toContainText("₹900");
  await expect(money).not.toContainText("€");
  await page.reload();
  await page.getByRole("button", { name: "Money", exact: true }).click();
  await expect(money).toContainText("₹250.00");
});

test("Indian trains show their number, and a town without a timetable gets a Google Maps link", async ({ page }) => {
  await page.clock.setFixedTime(at("24", "18:00"));
  await fakePhone(page);
  let none = false;
  await page.route("https://api.transitous.org/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/geocode")) {
      const pune = url.searchParams.get("text") === "Pune";
      return route.fulfill({ json: [{ type: "STOP", name: pune ? "PUNE JN,  -" : "MUMBAI CENTRAL,  -", lat: pune ? 18.53 : 18.97, lon: pune ? 73.87 : 72.82, modes: ["REGIONAL_RAIL"] }] });
    }
    if (none) return route.fulfill({ json: { itineraries: [] } });
    const [start, end] = [at("25", "10:00").toISOString(), at("25", "13:10").toISOString()];
    return route.fulfill({ json: { itineraries: [{ startTime: start, endTime: end, legs: [{ mode: "REGIONAL_RAIL", displayName: "12345", startTime: start, scheduledStartTime: start, endTime: end, from: { name: "MUMBAI CENTRAL,  -" }, to: { name: "PUNE JN,  -" } }] }] } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "Leave for Pune tomorrow at 9:30");
  await expect(page.getByRole("log")).toContainText("Leave for Pune");
  await page.getByRole("button", { name: "Today", exact: true }).click();
  const card = page.getByRole("region", { name: "Trip to Pune" });
  await card.getByLabel("Where do you start?").fill("Mumbai Central");
  await card.getByRole("button", { name: "Find trains" }).click();
  await expect(card).toContainText("From MUMBAI CENTRAL: train 12345 at 10:00 from MUMBAI CENTRAL to PUNE JN, arriving 13:10");
  await page.reload();
  await expect(card).toContainText("train 12345 at 10:00");
  none = true;
  await card.getByRole("button", { name: "Check again" }).click();
  await expect(card.getByRole("alert").last()).toContainText("No connection to Pune was found");
  await expect(card.getByRole("alert").first()).toHaveText("Train 12345 no longer shows up in the timetable.");
  await expect(card.getByRole("link", { name: "Look in Google Maps" })).toHaveAttribute("href", /travelmode=transit&origin=18\.97.*destination=18\.53/);
});
