/** The country Daybook works for: the one chosen in Settings, or else the one the phone's
 *  clock says. Nothing is looked up, so the same app fits Hamburg, Pune or Boston. */

const EURO = "AT BE HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES MC ME SM AD XK";
const MONEY_OF: Record<string, string> = {
  ...Object.fromEntries(EURO.split(" ").map((country) => [country, "EUR"])),
  IN: "INR", GB: "GBP", US: "USD", CH: "CHF", DK: "DKK", SE: "SEK", NO: "NOK", PL: "PLN", CZ: "CZK", HU: "HUF", RO: "RON", BG: "EUR", TR: "TRY",
  UA: "UAH", CA: "CAD", AU: "AUD", NZ: "NZD", SG: "SGD", MY: "MYR", TH: "THB", PH: "PHP", ID: "IDR", AE: "AED", SA: "SAR", QA: "QAR",
  KW: "KWD", OM: "OMR", BH: "BHD", IL: "ILS", EG: "EGP", ZA: "ZAR", NG: "NGN", KE: "KES", GH: "GHS", BD: "BDT", LK: "LKR", NP: "NPR",
  PK: "PKR", HK: "HKD", TW: "TWD", CN: "CNY", BR: "BRL", MX: "MXN", AR: "ARS", CL: "CLP", CO: "COP",
  LI: "CHF", IS: "ISK", RS: "RSD", BA: "BAM", MK: "MKD", AL: "ALL", MD: "MDL", GE: "GEL", AM: "AMD", AZ: "AZN", KZ: "KZT", UZ: "UZS",
  JP: "JPY", KR: "KRW", VN: "VND", KH: "KHR", LA: "LAK", MM: "MMK", MN: "MNT", BT: "BTN", MV: "MVR", IQ: "IQD", JO: "JOD", LB: "LBP",
  MA: "MAD", TN: "TND", DZ: "DZD", ET: "ETB", UG: "UGX", TZ: "TZS", RW: "RWF", ZM: "ZMW", MU: "MUR", SN: "XOF", CI: "XOF", CM: "XAF",
  PE: "PEN", UY: "UYU", BO: "BOB", PY: "PYG", EC: "USD", PA: "USD", CR: "CRC", GT: "GTQ", DO: "DOP", JM: "JMD", TT: "TTD",
};
/** Old and new names of the same clock; browsers still report both. */
const CLOCKS: Record<string, string> = { "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Europe/Berlin": "DE", "Asia/Katmandu": "NP", "Asia/Kathmandu": "NP" };

let clocks: Map<string, string> | undefined;
function clockCountries(): Map<string, string> {
  if (clocks) return clocks;
  clocks = new Map(Object.entries(CLOCKS));
  for (const country of Object.keys(MONEY_OF)) {
    try {
      const place = new Intl.Locale(`und-${country}`) as Intl.Locale & { getTimeZones?: () => string[]; timeZones?: string[] };
      for (const zone of place.getTimeZones?.() ?? place.timeZones ?? []) if (!clocks.has(zone)) clocks.set(zone, country);
    } catch {
      // An old browser: the short list above still works.
    }
  }
  return clocks;
}

/** The phone's country as two letters, or undefined when its clock does not say. */
export const countryOfClock = (zone: string): string | undefined => clockCountries().get(zone);

export type Region = { country: string; name: string; currency: string };

function regionOf(country: string): Region {
  let name = country;
  try {
    name = new Intl.DisplayNames(["en"], { type: "region" }).of(country) ?? country;
  } catch {
    // The two letters are understood too.
  }
  return { country, name, currency: MONEY_OF[country] ?? "EUR" };
}

export const regionFor = (zone: string): Region => regionOf(countryOfClock(zone) ?? "DE");

let chosen: string | undefined;
/** Uses this country instead of the one the clock says. Undefined goes back to the clock. */
export function chooseCountry(country?: string): void {
  chosen = country && MONEY_OF[country] ? country : undefined;
}

export const hereRegion = (zone?: string): Region =>
  chosen ? regionOf(chosen) : regionFor(zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);

/** Codes that are also English words count only where that money is used. */
const WORDS = new Set(["ALL", "TRY", "MAD", "COP", "TOP"]);

/** The money codes a sentence may hold, for a search pattern. */
export function moneyCodes(): string {
  const here = hereRegion().currency;
  return ["EUR", ...new Set(Object.values(MONEY_OF))].filter((code, at, all) => all.indexOf(code) === at && (!WORDS.has(code) || code === here)).join("|");
}

/** All countries Daybook knows, by name. */
export const allRegions = (): Region[] => Object.keys(MONEY_OF).map(regionOf).sort((a, b) => a.name.localeCompare(b.name));

/** An example people there would really type. */
export const spendingExample = (country = hereRegion().country): string => (country === "IN" ? "spent ₹250 at DMart" : country === "GB" ? "spent £12 at Tesco" : country === "US" ? "spent $12 at Target" : (MONEY_OF[country] ?? "EUR") === "EUR" ? "spent 12 € at Lidl" : `spent 120 ${MONEY_OF[country]} at the supermarket`);

/** Rupees as people write them: "Rs. 1,23,456.50", "₹500/-", "500 rupees". */
export function plainRupees(text: string): string {
  return text
    .replace(/(?<![\p{L}\d])(?:₹|rs(?!232|485)\.?|rupees?|inr\.?)\s*(?=-?\d)/giu, "INR ")
    .replace(/(\d)\s*(?:₹|rs\b\.?|rupees?\b|inr\b)/gi, "$1 INR")
    .replace(/(\d)\/-(?!\d)/g, (_, digit: string, at: number, all: string) => (/INR\s*[\d.,]*$/.test(all.slice(0, at + 1)) ? digit : `${digit} INR`))
    .replace(/(?<![\d.,])\d{1,2}(?:,\d{2})+,\d{3}(?!\d)/g, (lakh) => lakh.replaceAll(",", ""));
}
