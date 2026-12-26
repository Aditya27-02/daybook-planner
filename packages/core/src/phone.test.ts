import { describe, expect, it } from "vitest";
import { makeTask, phoneEvents, readSignal, repeatIdeas, tripForSignal, usualNight, type SavedTrip } from "./index.js";

const at = Date.parse("2026-12-22T12:00:00");
const db = "de.hafas.android.db", dhl = "de.dhl.paket", pay = "com.paypal.android.p2pmobile", wallet = "com.google.android.apps.walletnfcrel";
const read = (app: string, title: string, text: string) => readSignal({ app, title, text, at });

describe("notifications", () => {
  it.each([
    [pay, "PayPal", "You paid €12.40 EUR to REWE Markt GmbH", 1240, "EUR", "REWE Markt GmbH"],
    [pay, "Zahlung erfolgreich", "Du hast 1.249,99 € an MediaMarkt bezahlt.", 124999, "EUR", "MediaMarkt"],
    [wallet, "ALDI Nord", "€8.15 paid with Visa ••1234", 815, "EUR", "ALDI Nord"],
    ["se.tfbank.tfbankmobile", "Kartenzahlung", "Kartenzahlung über 23,50 EUR bei Lidl", 2350, "EUR", "Lidl"],
  ])("reads a payment from %s: %s", (app, title, text, amountMinor, currency, shop) => {
    expect(read(app, title, text)).toEqual({ type: "payment", amountMinor, currency, shop, kind: "expense" });
  });
  it.each([
    [pay, "Money received", "Anna sent you €20.00. You received 20,00 €"],
    [pay, "Payment failed", "Your payment of €20.00 to Shop was declined"],
    ["com.myklarnamobile", "Zahlung fällig", "Deine Zahlung von 30,00 € ist morgen fällig"],
    [pay, "Save up to €5.00", "Get cashback on your next purchase"],
    [pay, "Security", "New login from Hamburg"],
  ])("ignores what is not spending: %s %s", (app, title, text) => {
    expect(read(app, title, text)).toBeNull();
  });
  it.each([
    ["com.transferwise.android", "Lidl", "You spent 12.50 EUR at Lidl. Your balance is 100.00 EUR", 1250, "EUR", "Lidl"],
    ["com.transferwise.android", "You paid Edeka", "4.20 EUR", 420, "EUR", "Edeka"],
    ["com.samsung.android.spay", "Payment completed", "€8.15 at ALDI Nord", 815, "EUR", "ALDI Nord"],
    ["com.samsung.android.spay", "Samsung Wallet", "Zahlung abgeschlossen: 8,15 € bei ALDI Nord", 815, "EUR", "ALDI Nord"],
    [wallet, "Rossmann", "8,15 € mit Visa •• 1234", 815, "EUR", "Rossmann"],
    ["se.tfbank.tfbankmobile", "Neuer Kauf", "Du hast 23,50 € bei Lidl ausgegeben", 2350, "EUR", "Lidl"],
    ["com.myklarnamobile", "Zalando", "Dein Einkauf über 49,95 € bei Zalando ist bestätigt", 4995, "EUR", "Zalando"],
    [pay, "PayPal", "Sie haben 20,00 € an Max Muster gesendet", 2000, "EUR", "Max Muster"],
    [pay, "PayPal", "₹1,250.00 paid to Swiggy", 125000, "INR", "Swiggy"],
  ])("reads other wordings: %s, %s: %s", (app, title, text, amountMinor, currency, shop) => {
    expect(read(app, title, text)).toEqual({ type: "payment", amountMinor, currency, shop, kind: "expense" });
  });
  it("reads other delay and parcel wordings", () => {
    expect(read(pay, "PayPal", "Max hat Ihnen 20,00 € gesendet")).toBeNull();
    expect(read(wallet, "Coupon", "Save €5.00 with this pass")).toBeNull();
    expect(read(db, "Ihre Reise nach Flensburg", "RE 7: Abfahrt 16:51 statt 16:39 (+12)")).toMatchObject({ line: "RE7", delayMinutes: 12 });
    expect(read(db, "RE7", "Abfahrt 00:05 statt 23:55")).toMatchObject({ delayMinutes: 10 });
    expect(read("de.hochbahn.hvvswitch", "Störung U3", "U3: Verspätungen bis zu 15 Minuten")).toMatchObject({ line: "U3", delayMinutes: 15 });
    expect(read(db, "Reise beginnt", "Ihr Zug RE7 fährt in 30 Min. ab")).toBeNull();
    expect(read(dhl, "DHL", "Ihre Sendung wurde in der Filiale Musterstr. 5 zur Abholung hinterlegt")).toMatchObject({ state: "ready" });
    expect(read(dhl, "DHL", "Ihre Sendung wurde heute zugestellt")).toBeNull();
  });
  it("reads a refund", () => {
    expect(read(pay, "PayPal", "Refund of €9.99 from Zalando")).toMatchObject({ kind: "refund", amountMinor: 999, shop: "Zalando" });
  });
  it("reads delays, cancellations and platforms, and finds the trip", () => {
    const late = read(db, "RE 7 nach Flensburg", "Verspätung: ca. 12 Min. später");
    expect(late).toEqual({ type: "trip", cancelled: false, line: "RE7", delayMinutes: 12 });
    expect(read(db, "RE7", "Dieser Zug fällt aus.")).toMatchObject({ cancelled: true });
    expect(read(db, "Gleiswechsel", "RE 7 fährt heute von Gleis 8")).toMatchObject({ platform: "8", line: "RE7" });
    expect(read(db, "Sparpreis", "Tickets ab 17,99 €")).toBeNull();
    const trip = (line: string, leaveAt: string) => ({ chosen: { line, leaveAt } }) as unknown as SavedTrip;
    const trips = { a: trip("RE8 (1)", "2026-12-22T15:00:00"), b: trip("RE7 (11174)", "2026-12-22T16:39:00") };
    if (late?.type !== "trip") throw new Error();
    expect(tripForSignal(late, trips, at)).toBe("b");
    expect(tripForSignal(late, { b: trip("RE7 (1)", "2026-12-25T16:39:00") }, at)).toBeUndefined();
  });
  it.each([
    ["RE 7 fällt heute aus", { cancelled: true }],
    ["Zug fällt leider aus", { cancelled: true }],
    ["Fahrt wurde gestrichen", { cancelled: true }],
    ["Verkehrt heute nicht", { cancelled: true }],
    ["Halt in Kiel entfällt. RE 7 fällt aus", { cancelled: true }],
    ["Halt in Neumünster entfällt", { cancelled: false, partly: true }],
    ["Zug fällt zwischen Neumünster und Flensburg aus", { cancelled: false, partly: true }],
    ["Train is cancelled between Kiel and Flensburg", { cancelled: false, partly: true }],
    ["Verspätung von 1 Std. 5 Min.", { cancelled: false, delayMinutes: 65 }],
    ["Delayed by 1 h 20 min", { cancelled: false, delayMinutes: 80 }],
    ["Half an hour late", { cancelled: false, delayMinutes: 30 }],
    ["ca. eine Stunde Verspätung", { cancelled: false, delayMinutes: 60 }],
    ["Neue Abfahrt: 16:51 (geplant 16:39)", { cancelled: false, delayMinutes: 12 }],
    ["Geplant 16:39, jetzt 16:51 Uhr", { cancelled: false, delayMinutes: 12 }],
    ["Abfahrt verschoben von 16:39 auf 16:51", { cancelled: false, delayMinutes: 12 }],
    ["Abfahrt in 20 Min. mit 5 Min. Verspätung", { cancelled: false, delayMinutes: 5 }],
    ["Verspätung: 12 Min., Umstieg 5 Min.", { cancelled: false, delayMinutes: 12 }],
    ["Fährt von Gleis 8 auf Gleis 5", { cancelled: false, platform: "5" }],
    ["Statt Gleis 8 heute Gleis 5", { cancelled: false, platform: "5" }],
    ["Platform 8 changed to platform 5", { cancelled: false, platform: "5" }],
  ])("reads the travel notice “%s”", (text, expected) => {
    expect(read(db, "RE 7 nach Flensburg", text)).toEqual({ type: "trip", line: "RE7", ...expected });
  });
  it.each([
    "Abfahrt in 12 Min. Keine Verspätung",
    "Departs in 12 min, no delays",
    "Der Zug fällt nicht aus",
    "Der Zug ist +0 pünktlich",
    "Sitzplatzreservierung storniert",
    "Kiel 16:39 → 18:20",
    "Abfahrt 16:30 statt 16:39",
  ])("makes no delay out of “%s”", (text) => {
    expect(read(db, "RE 7 nach Flensburg", text)).toBeNull();
  });
  it("reads parcels", () => {
    expect(read(dhl, "Ihr Paket ist abholbereit", "Es liegt in der Packstation 145 bis 29.12. bereit.")).toEqual({
      type: "parcel", state: "ready", place: "Packstation 145", until: new Date("2026-12-29T18:00:00").toISOString(),
    });
    expect(read(dhl, "Ihre Sendung", "Ihr Paket kommt heute")).toEqual({ type: "parcel", state: "today" });
    expect(read(dhl, "Zugestellt", "Ihr Paket wurde zugestellt")).toBeNull();
    expect(read(dhl, "Bereit zur Abholung", "Abholung bis 02.01. in Filiale 5")).toMatchObject({ until: new Date("2027-01-02T18:00:00").toISOString() });
  });
});

describe("phone calendar", () => {
  const item = (more: object) => ({ id: "7", title: "Dentist", begin: at, end: at + 3_600_000, allDay: false, place: "", free: false, ...more });
  it("skips copies and hidden ones, and never blocks whole days", () => {
    const [one] = phoneEvents([item({}), item({ id: "8" })], []);
    expect(phoneEvents([item({}), item({ id: "8" })], [])).toHaveLength(1);
    expect(phoneEvents([item({})], [one])).toEqual([]);
    expect(phoneEvents([item({})], [], ["phone:7"])).toEqual([]);
    const [day] = phoneEvents([item({ allDay: true, begin: Date.UTC(2026, 11, 24), end: Date.UTC(2026, 11, 25) })], []);
    expect(day.allDay).toBe(true);
    expect(new Date(day.start)).toEqual(new Date(2026, 11, 24));
  });
});

describe("habits", () => {
  const did = (title: string, ...days: string[]) =>
    days.map((day) => ({ ...makeTask(title), done: true, history: [{ at: `2026-12-${day}T18:00:00`, outcome: "complete" as const }] }));
  const now = new Date("2026-12-22T12:00:00");
  it("suggests the next time for a steady habit only", () => {
    expect(repeatIdeas(did("Laundry", "03", "10", "17"), now)).toEqual([{ title: "Laundry", everyDays: 7, nextDate: "2026-12-24", times: 3 }]);
    expect(repeatIdeas(did("Laundry", "03", "10"), now)).toEqual([]);
    expect(repeatIdeas(did("Random", "01", "03", "20"), now)).toEqual([]);
    expect(repeatIdeas(did("Stopped", "01", "02", "03"), now)).toEqual([]);
    expect(repeatIdeas([...did("Laundry", "03", "10", "17"), makeTask("laundry")], now)).toEqual([]);
    expect(repeatIdeas(did("Laundry", "03", "10", "17"), now, ["laundry"])).toEqual([]);
  });
  it("learns sleeping hours across midnight", () => {
    const night = (bed: string, wake: string) => ({ bed: `2026-12-${bed}:00`, wake: `2026-12-${wake}:00` });
    const nights = [night("10T23:50", "11T08:20"), night("12T00:40", "12T08:30"), night("13T00:30", "13T08:40"), night("14T00:25", "14T09:00"), night("15T01:10", "15T08:25")];
    expect(usualNight(nights, { usualBed: "23:00", usualWake: "07:00" })).toEqual({ usualBed: "00:30", usualWake: "08:30", nights: 5 });
    expect(usualNight(nights, { usualBed: "00:15", usualWake: "08:15" })).toBeNull();
    expect(usualNight(nights.slice(1), { usualBed: "23:00", usualWake: "07:00" })).toBeNull();
  });
});
