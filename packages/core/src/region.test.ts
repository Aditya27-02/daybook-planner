import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseChatAction } from "./chat.js";
import {
  allRegions, chooseCountry, emptyMoneyState, findAddress, formatMoneyMinor, hereRegion, parseBillText, parseMoneyAmountMinor, parseMoneyChatText, parseWithFallbackDetailed, plainRupees, readConnections,
  readSignal, regionFor, shopsShut, spendingExample, tripForSignal, type SavedTrip,
} from "./index.js";

// Everything here is made up.
const { env } = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process;
const home = env.TZ;
const at = new Date("2026-12-24T12:00:00+05:30").getTime();

describe("where the phone is", () => {
  it.each([
    ["Asia/Kolkata", "IN", "INR"], ["Asia/Calcutta", "IN", "INR"], ["Europe/Berlin", "DE", "EUR"], ["America/New_York", "US", "USD"], ["Europe/London", "GB", "GBP"], ["Etc/Unknown", "DE", "EUR"],
  ])("%s", (zone, country, currency) => expect(regionFor(zone)).toMatchObject({ country, currency }));
  it("knows shut days only where shops really shut", () => {
    const christmas = new Date(2026, 11, 25, 12);
    expect([shopsShut(christmas, "DE"), shopsShut(christmas, "IN"), shopsShut(new Date(2026, 9, 3, 12), "IN")]).toEqual([true, false, false]);
  });
});

describe("calendar dates in chat", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const say = (date: string, zone: string) => parseChatAction(`doctor on ${date} at 10am`, now, [], [], zone);

  it.each([
    ["America/New_York", "1/12", "2027-01-12T15:00:00.000Z"],
    ["America/New_York", "12/31", "2026-12-31T15:00:00.000Z"],
    ["America/New_York", "12.1.", "2027-01-12T15:00:00.000Z"],
    ["America/New_York", "2/29/28", "2028-02-29T15:00:00.000Z"],
    ["Europe/Berlin", "1/12", "2027-12-01T09:00:00.000Z"],
    ["Asia/Kolkata", "1/12", "2027-12-01T04:30:00.000Z"],
  ])("reads %s dates like %s", (zone, date, start) => {
    expect(say(date, zone)).toMatchObject({ type: "create-event", title: "doctor", start });
  });

  it.each([
    ["America/New_York", "2/30"],
    ["America/New_York", "2/29/2027"],
    ["Europe/Berlin", "31/4"],
    ["Asia/Kolkata", "12/31"],
  ])("asks about %s date %s instead of using today", (zone, date) => {
    expect(say(date, zone)).toMatchObject({ type: "clarify", question: expect.stringContaining(date) });
  });

  it("uses the chosen country without changing the appointment's time zone", () => {
    chooseCountry("US");
    try {
      expect(say("1/12", "Europe/Berlin")).toMatchObject({ start: "2027-01-12T09:00:00.000Z" });
    } finally {
      chooseCountry();
    }
  });
});

describe("a country picked by hand", () => {
  it("counts more than the clock, and going back works", () => {
    const byClock = hereRegion().country;
    chooseCountry("IN");
    expect(hereRegion()).toEqual({ country: "IN", name: "India", currency: "INR" });
    expect(emptyMoneyState().defaultCurrency).toBe("INR");
    chooseCountry("ZZ");
    expect(hereRegion().country).toBe(byClock);
    chooseCountry();
    expect(hereRegion().country).toBe(byClock);
  });
  it("lists every country once, by name, and its example can be read", () => {
    const all = allRegions();
    expect(new Set(all.map((one) => one.country)).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(90);
    expect(all.every((one) => one.name.length > 2)).toBe(true);
    for (const one of all) {
      chooseCountry(one.country);
      expect(parseMoneyChatText(spendingExample())?.currency, one.name).toBe(one.currency);
    }
    chooseCountry();
    // An English word stays a word where that money is not used.
    expect(parseMoneyChatText("paid 20 for all tickets")).toMatchObject({ amountMinor: 2000 });
  });
});

describe("rupees", () => {
  it.each([
    ["₹1,23,456.50", 12345650], ["Rs. 500", 50000], ["Rs.1,250.00", 125000], ["500 rupees", 50000], ["INR 99", 9900], ["₹500/-", 50000], ["12,34,567", 123456700],
  ])("reads %s", (text, minor) => expect(parseMoneyAmountMinor(text, "INR")).toMatchObject({ amountMinor: minor, currency: "INR" }));
  it("writes them the Indian way and leaves euros alone", () => {
    expect(formatMoneyMinor(12345650, "INR")).toBe("₹1,23,456.50");
    expect(formatMoneyMinor(12345678900, "INR")).toBe("₹12,34,56,789.00");
    expect(formatMoneyMinor(12345650, "EUR")).toBe("€123,456.50");
    expect(plainRupees("spent 12,50 € on 1/2")).toBe("spent 12,50 € on 1/2");
    expect(plainRupees("the first 10 rs232 cables")).toBe("the first 10 rs232 cables");
  });
  it("finds the total on an Indian bill", () => {
    expect(parseBillText("MUSTER STORES\n24/12/2026\nCGST 9% 45.00\nSGST 9% 45.00\nGrand Total Rs. 1,590.00\nCash 2,000.00", { defaultCurrency: "INR" })).toMatchObject({ amountMinor: 159000, currency: "INR", date: "2026-12-24" });
  });
});

describe("payment messages in India", () => {
  const pay = (text: string, title = "Bank") => readSignal({ app: "bank", title, text, at }, { bank: "payment" });
  it.each([
    ["Rs 250.00 debited from A/c XX1234 on 24-12-26 to VPA musterstore@okbank (UPI Ref No 1234)", 25000, "musterstore"],
    ["Bank Acct XX123 debited for Rs 1,250.00 on 24-Dec-26; MUSTER FOODS credited. UPI:1234.", 125000, "MUSTER FOODS"],
    ["Rs.499 spent on your Muster Credit Card ending 1234 at MUSTERMART on 24/12/26. Avl limit: Rs.1,00,000", 49900, "MUSTERMART"],
    ["Sent Rs.80.00 From Muster Bank A/C x1234 To CHAI POINT On 24/12/26", 8000, "CHAI POINT"],
    ["Rs.250 sent to Asha Muster via UPI", 25000, "Asha Muster"],
    ["You paid ₹1,23,456 to Muster Motors", 12345600, "Muster Motors"],
  ])("reads “%s”", (text, amountMinor, shop) => expect(pay(text)).toMatchObject({ type: "payment", kind: "expense", currency: "INR", amountMinor, shop }));
  it.each(["You received ₹500 from Asha", "Rs 5,000 credited to your A/c XX1234", "Get ₹100 cashback on your next recharge", "Asha requested ₹300"])("ignores “%s”", (text) => expect(pay(text)).toBeNull());
});

describe("Indian trains and addresses", () => {
  it("matches a notice to the train by its number", () => {
    const reading = readSignal({ app: "t", title: "Running status", text: "Train 12345 Musterpur Express is running late by 45 mins. PF No. 5", at }, { t: "trip" });
    expect(reading).toMatchObject({ type: "trip", line: "12345", delayMinutes: 45, platform: "5" });
    const t = (time: string) => `2026-12-24T${time}:00.000Z`;
    const [chosen] = readConnections({ itineraries: [{ startTime: t("08:00"), endTime: t("11:00"), legs: [{ mode: "REGIONAL_RAIL", displayName: "12345", startTime: t("08:10"), endTime: t("11:00"), from: { name: "PUNE JN,  -" }, to: { name: "MUMBAI CENTRAL,  -" } }] }] }, t("07:00"), (iso) => iso.slice(11, 16));
    expect(chosen.steps).toBe("train 12345 at 08:10 from PUNE JN to MUMBAI CENTRAL");
    const trip: SavedTrip = { from: { label: "home", lat: 18.5, lng: 73.8 }, to: { label: "Mumbai", lat: 19, lng: 72.8 }, chosen };
    expect(tripForSignal(reading as never, { a: trip }, at)).toBe("a");
  });
  it.each([
    ["12, Muster Road, Kothrud, Pune 411038", "12, Muster Road, Kothrud, Pune 411038"],
    ["Flat 4B, Beispiel Heights\nMuster Nagar\nBengaluru - 560 001", "Flat 4B, Beispiel Heights, Muster Nagar, Bengaluru 560001"],
    ["221 Muster Marg, Andheri East, Mumbai, Maharashtra 400069", "221 Muster Marg, Andheri East, Mumbai 400069"],
  ])("reads “%s”", (text, address) => expect(findAddress(text)?.text).toBe(address));
  it("does not take phone numbers for a PIN", () => expect(findAddress("Call 12 Asha, Pune 98765 43210")).toBeNull());
});

describe("on a phone in India", () => {
  beforeAll(() => { env.TZ = "Asia/Kolkata"; });
  afterAll(() => { if (home === undefined) delete env.TZ; else env.TZ = home; });
  const say = async (text: string) => (await parseWithFallbackDetailed(text, undefined, new Date(at), [], [], "Asia/Kolkata")).action;
  it("starts with rupees", () => {
    expect(hereRegion()).toMatchObject({ country: "IN", name: "India" });
    expect(emptyMoneyState().defaultCurrency).toBe("INR");
  });
  it.each([["spent 250 at DMart", 25000, "DMart"], ["zomato 349.50", 34950, "zomato"], ["paid rent 15000", 1500000, "rent"], ["₹120 chai", 12000, "chai"], ["bought shoes for Rs 1,999", 199900, "shoes"]])("“%s”", async (text, amountMinor, shop) => {
    const { plainWording } = await import("./everyday-wording.js");
    expect(parseMoneyChatText(plainWording(text), { now: new Date(at), defaultCurrency: "INR" })).toMatchObject({ amountMinor, currency: "INR", shop });
  });
  it("sets times on the Indian clock", async () => {
    expect(await say("call Asha tomorrow at 9")).toMatchObject({ fixedStart: "2026-12-25T03:30:00.000Z" });
    expect(await say("Saturday 12:30pm I have to go to Muster Office, 12, Muster Road, Kothrud, Pune 411038")).toMatchObject({ type: "create-event", place: "12, Muster Road, Kothrud, Pune 411038", start: "2026-12-26T07:00:00.000Z" });
  });
});
