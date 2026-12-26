import { hereRegion, moneyCodes, plainRupees } from "./region.js";
import { detectPromptInjection } from "./email.js";
import { moneySentence, readIncome } from "./income.js";
import { isValidIsoDate } from "./time.js";
import type { Task } from "./types.js";

export type MoneyKind = "expense" | "refund";
export type MoneySource = "manual" | "chat" | "pdf" | "photo" | "email" | "csv" | "phone";
export type MoneyConfidence = "high" | "low";
export type MoneyRecurrence = "weekly" | "monthly" | "yearly";

export const DEFAULT_MONEY_CATEGORIES = [
  "Groceries",
  "Transport",
  "Housing",
  "Utilities",
  "Dining",
  "Health",
  "Shopping",
  "Subscriptions",
  "Education",
  "Work",
  "Income / Refund",
  "Other",
] as const;

export const COMMON_CURRENCIES = ["EUR", "INR", "USD", "GBP", "CHF"] as const;

export const MAX_MONEY_ENTRIES = 10_000;
export const MAX_MONEY_SPLITS = 30;
export const MAX_MONEY_ORIGINALS = 50;
export const MAX_MONEY_ORIGINAL_BYTES = 5 * 1024 * 1024;
export const MAX_RECURRING_BILLS = 200;
export const MAX_CSV_IMPORT_ROWS = 2_000;

export type MoneySplit = {
  label: string;
  category: string;
  amountMinor: number;
};

export type MoneyEntry = {
  id: string;
  kind: MoneyKind;
  amountMinor: number;
  currency: string;
  date: string;
  shop: string;
  category: string;
  notes?: string;
  source: MoneySource;
  sourceHash?: string;
  confidence: MoneyConfidence;
  confidenceReasons?: string[];
  splits?: MoneySplit[];
  originalRef?: string;
  createdAt: string;
};

export type RecurringBill = {
  id: string;
  name: string;
  amountMinor: number;
  currency: string;
  category: string;
  recurrence: MoneyRecurrence;
  nextDueDate: string;
  anchorDay?: number;
  lastTaskDueDate?: string;
  active: boolean;
};

export type MoneyOriginal = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  base64Data: string;
  savedAt: string;
};

export type MoneyState = {
  version: 1;
  defaultCurrency: string;
  entries: MoneyEntry[];
  recurringBills: RecurringBill[];
  budgets: Record<string, number>;
  merchantCategories: Record<string, string>;
  syncEnabled: boolean;
  keepOriginals: boolean;
  lockEnabled: boolean;
  originals: MoneyOriginal[];
};

export type ParsedMoneyCandidate = {
  kind: MoneyKind;
  amountMinor: number | null;
  currency: string;
  date: string;
  shop: string;
  category: string;
  categoryReason: string;
  source: MoneySource;
  sourceHash: string;
  confidence: MoneyConfidence;
  confidenceReasons: string[];
  notes?: string;
  rawText?: string;
  untrustedNotice?: string;
  rowIndex?: number;
};

export function emptyMoneyState(currency = hereRegion().currency): MoneyState {
  return {
    version: 1,
    defaultCurrency: currency,
    entries: [],
    recurringBills: [],
    budgets: {},
    merchantCategories: {},
    syncEnabled: false,
    keepOriginals: false,
    lockEnabled: false,
    originals: [],
  };
}

export function isValidCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

export function normalizeCurrency(
  raw: string | undefined,
  fallback = "EUR",
): string {
  if (!raw) return fallback;
  const trimmed = raw.trim().toUpperCase();
  if (trimmed === "€" || trimmed === "EURO") return "EUR";
  if (trimmed === "$" || trimmed === "US$") return "USD";
  if (trimmed === "£") return "GBP";
  if (trimmed === "₹" || trimmed === "RS" || trimmed === "RS.") return "INR";
  if (trimmed === "FR." || trimmed === "SFR") return "CHF";
  return isValidCurrency(trimmed) ? trimmed : fallback;
}

export function currencySymbol(currency: string): string {
  switch (currency) {
    case "EUR":
      return "€";
    case "USD":
      return "$";
    case "GBP":
      return "£";
    case "INR":
      return "₹";
    case "CHF":
      return "CHF ";
    default:
      return `${currency} `;
  }
}

/** Formats integer minor units without floating-point arithmetic. */
export function formatMoneyMinor(minor: number, currency: string): string {
  const safe = Number.isSafeInteger(minor) ? minor : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.trunc(abs / 100);
  const cents = String(abs % 100).padStart(2, "0");
  // Rupees are grouped as in India: 1,23,456.
  const wholeStr = String(whole).replace(currency === "INR" ? /\B(?=(\d{2})*\d{3}$)/g : /\B(?=(\d{3})+(?!\d))/g, ",");
  const symbol = currencySymbol(currency);
  return `${negative ? "-" : ""}${symbol}${wholeStr}.${cents}`;
}

export function formatSignedMoneyMinor(minor: number, currency: string): string {
  if (minor > 0) return `+${formatMoneyMinor(minor, currency)}`;
  return formatMoneyMinor(minor, currency);
}

export function formatMinorForInput(minor: number): string {
  const safe = Number.isSafeInteger(minor) ? Math.abs(minor) : 0;
  const whole = Math.trunc(safe / 100);
  const cents = String(safe % 100).padStart(2, "0");
  return `${whole}.${cents}`;
}

/** Parses German (1.234,56) and English (1,234.56) amounts strictly into
 *  signed integer minor units without floating-point multiplication. */
export function parseMoneyAmountMinor(
  raw: string,
  fallbackCurrency = "EUR",
): { amountMinor: number; currency: string; isNegative: boolean } | null {
  if (typeof raw !== "string") return null;
  let text = plainRupees(raw.replace(/\u00a0/g, " ").trim());
  if (!text) return null;

  let currency = fallbackCurrency;
  const symbolMatch = new RegExp(`(€|\\$|£|₹|\\b(?:EURO|${moneyCodes()})\\b)`, "i").exec(
    text,
  );
  if (symbolMatch) {
    currency = normalizeCurrency(symbolMatch[1], fallbackCurrency);
    text = text.replace(symbolMatch[0], " ").trim();
  }

  let isNegative = false;
  if (text.startsWith("-") || text.startsWith("−")) {
    isNegative = true;
    text = text.slice(1).trim();
  } else if (text.endsWith("-") || text.endsWith("−")) {
    isNegative = true;
    text = text.slice(0, -1).trim();
  } else if (text.startsWith("+")) {
    text = text.slice(1).trim();
  } else if (/^\(.*\)$/.test(text)) {
    isNegative = true;
    text = text.slice(1, -1).trim();
  }

  text = text.replace(/\s+/g, "");
  if (!/^\d[\d.,]*$/.test(text)) return null;

  const lastDot = text.lastIndexOf(".");
  const lastComma = text.lastIndexOf(",");
  let decimalSep = "";
  let groupSep = "";

  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) {
      decimalSep = ",";
      groupSep = ".";
    } else {
      decimalSep = ".";
      groupSep = ",";
    }
  } else if (lastComma !== -1) {
    const parts = text.split(",");
    if (parts.length === 2 && parts[1].length <= 2) {
      decimalSep = ",";
    } else if (parts.slice(1).every((part) => part.length === 3)) {
      groupSep = ",";
    } else {
      return null;
    }
  } else if (lastDot !== -1) {
    const parts = text.split(".");
    if (parts.length === 2 && parts[1].length <= 2) {
      decimalSep = ".";
    } else if (parts.slice(1).every((part) => part.length === 3)) {
      groupSep = ".";
    } else {
      return null;
    }
  }

  let wholeDigits = text;
  let fracDigits = "";
  if (decimalSep) {
    const idx = text.lastIndexOf(decimalSep);
    wholeDigits = text.slice(0, idx);
    fracDigits = text.slice(idx + 1);
    if (!/^\d{1,2}$/.test(fracDigits)) return null;
  }
  if (groupSep) {
    const groups = wholeDigits.split(groupSep);
    if (
      groups.length < 2 ||
      !/^\d{1,3}$/.test(groups[0]) ||
      groups.slice(1).some((g) => !/^\d{3}$/.test(g))
    ) {
      return null;
    }
    wholeDigits = groups.join("");
  } else if (!/^\d+$/.test(wholeDigits)) {
    return null;
  }

  if (decimalSep && (wholeDigits.includes(".") || wholeDigits.includes(","))) {
    return null;
  }
  const paddedFrac = fracDigits.padEnd(2, "0");
  const totalMinor = BigInt(wholeDigits) * 100n + BigInt(paddedFrac);
  if (totalMinor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    amountMinor: Number(totalMinor),
    currency,
    isNegative,
  };
}

export function normalizeShopKey(shop: string): string {
  return shop
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 80);
}

const KEYWORD_CATEGORIES: [RegExp, string][] = [
  [/\b(aldi|lidl|rewe|edeka|penny|netto|kaufland|dm|rossmann|tesco|sainsbury|supermarkt|grocery|groceries|market|bäcker|bakery|dmart|d-mart|bigbasket|blinkit|zepto|instamart|kirana|reliance (?:fresh|smart)|more supermarket)\b/i, "Groceries"],
  [/\b(db|deutsche bahn|bvg|mvg|s-bahn|u-bahn|uber|bolt|taxi|ola|rapido|irctc|redbus|metro|auto|rickshaw|indian ?oil|bharat petroleum|hp petrol|fastag|shell|aral|esso|tankstelle|fuel|petrol|bus|train|tram|ticket|parking)\b/i, "Transport"],
  [/\b(miete|rent|wohnung|hausverwaltung|landlord|deposit|kaution|immobilien)\b/i, "Housing"],
  [/\b(strom|gas|wasser|energy|electricity|telekom|vodafone|o2|internet|rundfunk|gez|utility|utilities|mobile|airtel|jio|bsnl|recharge|bescom|tata power|dth|broadband)\b/i, "Utilities"],
  [/\b(café|cafe|coffee|lunch|dinner|breakfast|brunch|kebab|sushi|mittagessen|starbucks|restaurant|pizza|döner|burger|bistro|bakery|lieferando|wolt|zomato|swiggy|dhaba|biryani|chai|tiffin|haldiram\w*|uber eats|bar)\b/i, "Dining"],
  [/\b(apotheke|pharmacy|arzt|doctor|dentist|zahnarzt|krankenkasse|tk|aok|health|clinic|chemist|apollo|medplus|1mg|pharmeasy|practo|gym|fitness)\b/i, "Health"],
  [/\b(amazon|flipkart|myntra|meesho|ajio|nykaa|croma|ikea|zalando|saturn|mediamarkt|otto|ebay|shop|store|hardware|bauhaus|obi)\b/i, "Shopping"],
  [/\b(spotify|netflix|adobe|icloud|google one|subscription|abo|mitgliedschaft|disney|prime|hotstar|jiosaavn)\b/i, "Subscriptions"],
  [/\b(uni|university|tuition|semester|book|buch|course|udemy|coursera|exam|prüfung)\b/i, "Education"],
];

export function suggestCategory(
  shop: string,
  kind: MoneyKind,
  merchantCategories: Record<string, string>,
): { category: string; reason: string; highConfidence: boolean } {
  const key = normalizeShopKey(shop);
  if (key && Object.hasOwn(merchantCategories, key)) {
    const learned = merchantCategories[key];
    if (typeof learned === "string" && learned.trim()) {
      return {
        category: learned,
        reason: `Learned from your previous choice for ${shop.trim()}.`,
        highConfidence: true,
      };
    }
  }
  if (kind === "refund") {
    return {
      category: "Income / Refund",
      reason: "Marked as a refund.",
      highConfidence: true,
    };
  }
  const haystack = shop.trim();
  for (const [pattern, category] of KEYWORD_CATEGORIES) {
    if (pattern.test(haystack)) {
      return {
        category,
        reason: `Matched shop keyword for ${category}.`,
        highConfidence: true,
      };
    }
  }
  return {
    category: "Other",
    reason: "No category match yet — please check.",
    highConfidence: false,
  };
}

export function learnMerchantCategory(
  merchantCategories: Record<string, string>,
  shop: string,
  category: string,
): Record<string, string> {
  const key = normalizeShopKey(shop);
  const trimmedCategory = category.trim();
  if (!key || !trimmedCategory || trimmedCategory.length > 60) {
    return merchantCategories;
  }
  if (
    Object.hasOwn(merchantCategories, key) &&
    merchantCategories[key] === trimmedCategory
  ) {
    return merchantCategories;
  }
  const next: Record<string, string> = { ...merchantCategories };
  next[key] = trimmedCategory;
  // Cap map size to keep storage bounded.
  const keys = Object.keys(next);
  if (keys.length > 500) {
    delete next[keys[0]];
  }
  return next;
}

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  januar: 1,
  feb: 2,
  february: 2,
  februar: 2,
  mar: 3,
  march: 3,
  mär: 3,
  märz: 3,
  maerz: 3,
  apr: 4,
  april: 4,
  may: 5,
  mai: 5,
  jun: 6,
  june: 6,
  juni: 6,
  jul: 7,
  july: 7,
  juli: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  okt: 10,
  oktober: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
  dez: 12,
  dezember: 12,
};

function formatIsoYmd(year: number, month: number, day: number): string | null {
  if (year < 1970 || year > 2100) return null;
  const iso =
    `${String(year).padStart(4, "0")}-` +
    `${String(month).padStart(2, "0")}-` +
    `${String(day).padStart(2, "0")}`;
  return isValidIsoDate(iso) ? iso : null;
}

export function todayIsoDate(now = new Date()): string {
  return (
    `${String(now.getFullYear()).padStart(4, "0")}-` +
    `${String(now.getMonth() + 1).padStart(2, "0")}-` +
    `${String(now.getDate()).padStart(2, "0")}`
  );
}

const DAYS_OF_WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A day at the end of an expense: always the latest one that is not ahead. */
function dayWordPast(text: string, now: Date): { index: number; date: string; 1: string } | null {
  const back = (days: number) => todayIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12));
  const ago = /\s+(\d{1,2}|two|three) days? ago[.!]?$/i.exec(text);
  if (ago) return { index: ago.index, 1: "", date: back(({ two: 2, three: 3 } as Record<string, number>)[ago[1].toLowerCase()] ?? Number(ago[1])) };
  const week = /\s+(?:on |last |on last |this )(mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?[.!]?$/i.exec(text);
  if (week) return { index: week.index, 1: "", date: back((now.getDay() - DAYS_OF_WEEK.indexOf(week[1].toLowerCase()) + 7) % 7 || 7) };
  const dotted = /\s+(?:on |am |vom )(\d{1,2})\.(\d{1,2})\.?$/i.exec(text);
  const named = /\s+(?:on |am |vom )?(?:the )?(\d{1,2})(?:st|nd|rd|th|\.)? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[.!]?$/i.exec(text);
  const found = dotted ?? named;
  if (!found) return null;
  const month = dotted ? Number(dotted[2]) : MONTHS.indexOf(named![2].toLowerCase()) + 1;
  const make = (year: number) => formatIsoYmd(year, month, Number(found[1]));
  const date = [make(now.getFullYear()), make(now.getFullYear() - 1)].find((one) => one && one <= todayIsoDate(now));
  return date ? { index: found.index, 1: "", date } : null;
}

export function parseMoneyDate(
  raw: string,
  preferDayFirst = true,
): string | null {
  const text = raw.trim();
  if (!text) return null;

  // ISO: 2026-12-31
  const isoMatch = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(text);
  if (isoMatch) {
    return formatIsoYmd(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3]),
    );
  }

  // German dotted: 31.12.2026 or 31.12.26
  const deMatch = /\b(\d{1,2})\.(\d{1,2})\.(\d{2,4})\b/.exec(text);
  if (deMatch) {
    const rawYear = Number(deMatch[3]);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    return formatIsoYmd(year, Number(deMatch[2]), Number(deMatch[1]));
  }

  // Slash: 31/12/2026 or 12/31/2026
  const slashMatch = /\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/.exec(text);
  if (slashMatch) {
    const a = Number(slashMatch[1]);
    const b = Number(slashMatch[2]);
    const rawYear = Number(slashMatch[3]);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    if (a > 12 && b <= 12) return formatIsoYmd(year, b, a);
    if (b > 12 && a <= 12) return formatIsoYmd(year, a, b);
    return preferDayFirst
      ? formatIsoYmd(year, b, a)
      : formatIsoYmd(year, a, b);
  }

  // Named month: 31 Dec 2026 or 31. Dezember 2026
  const dmyName = /\b(\d{1,2})\.?\s+([A-Za-zÄÖÜäöü]+)\.?\s+(\d{4})\b/.exec(text);
  if (dmyName) {
    const month = MONTH_NAMES[dmyName[2].toLowerCase()];
    if (month) {
      return formatIsoYmd(Number(dmyName[3]), month, Number(dmyName[1]));
    }
  }

  // Named month US: Dec 31, 2026
  const mdyName = /\b([A-Za-zÄÖÜäöü]+)\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(text);
  if (mdyName) {
    const month = MONTH_NAMES[mdyName[1].toLowerCase()];
    if (month) {
      return formatIsoYmd(Number(mdyName[3]), month, Number(mdyName[2]));
    }
  }

  return null;
}

export function hashFingerprint(input: string): string {
  // Deterministic non-cryptographic 32-bit FNV-1a hex for local dedupe only.
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function buildEntryHash(
  source: MoneySource,
  amountMinor: number | null,
  currency: string,
  date: string,
  shop: string,
): string {
  return hashFingerprint(
    `${source}|${currency}|${amountMinor ?? "x"}|${date}|${normalizeShopKey(shop)}`,
  );
}

/** Parses natural-language money input for Chat and Quick Expense box.
 *  Runs strictly deterministically so money data never reaches an AI model. */
/** Turns "I bought meds from Bären Apotheke for 12,50" into the short form
 *  "bought 12,50 at Bären Apotheke". Anything else is returned unchanged. */
function spendingSentence(raw: string): string {
  const text = plainRupees(raw)
    .replace(/\beuros?\b/gi, "EUR")
    .replace(/^(?:i\s+)?(?:just\s+)?(?:got|received)\s+(?:an?\s+)?refund\s+(?:of\s+)?/i, "refund ");
  // "15€ döner"
  const bare = /^((?:€|\$|£|INR)\s*\d[\d.,]*|\d[\d.,]*\s*(?:€|\$|£|EUR|INR))\s+(?:(?:at|for|on|bei|für)\s+)?(?!to\b|due\b|left\b|per\b|a\b|off\b)(\p{L}\S*(?:\s+\S+){0,3})$/iu.exec(text);
  if (bare) return `spent ${bare[1]} at ${bare[2]}`;
  const said = text.replace(/^(?:today,? )?(?:i(?:'ve|’ve| have)? )?(?:just |already )?(?=(?:bought|got|ordered|paid|spent)\b)/i, "");
  const price = "(?:€|\\$|£|EUR|INR|USD|GBP|CHF)?\\s*\\d[\\d.,]*\\s*(?:€|\\$|£|EUR|INR|euros?|USD|GBP|CHF)?";
  const long = new RegExp(
    `^(?:bought|got|ordered) .+? (?:from|at|bei|von) (.+?),? (?:and )?(?:for|(?:i )?paid|(?:it )?costs?|für) (${price})(?: today)?[.!]?$`,
    "i",
  ).exec(said);
  if (long) return `bought ${long[2].replace(/euros?$/i, "EUR")} at ${long[1]}`;
  // "bought shoes for 45 €"
  const thing = /^(?:bought|got|ordered) (.+?) (?:for|für) ((?:€|\$|£|INR)\s*\d[\d.,]*|\d[\d.,]*\s*(?:€|\$|£|EUR|INR))((?: (?:today|yesterday))?)[.!]?$/i.exec(said);
  if (thing) return `spent ${thing[2]} at ${thing[1]}${thing[3]}`;
  return /^(?:paid|spent)\b/i.test(said) ? said : text;
}

export function parseMoneyChatText(
  input: string,
  options?: {
    now?: Date;
    defaultCurrency?: string;
    merchantCategories?: Record<string, string>;
  },
): ParsedMoneyCandidate | null {
  const income = readIncome(input);
  if (income?.direction === "unclear") return null;
  const trimmed = income ? moneySentence(income, income.direction) : spendingSentence(input.trim());
  if (!trimmed || trimmed.length > 300) return null;
  const now = options?.now ?? new Date();
  const defaultCurrency = options?.defaultCurrency ?? hereRegion().currency;
  const merchantCategories = options?.merchantCategories ?? {};

  const match =
    /^(spent|paid|bought|expense|refund|refunded|returned|erstattung)\s+(.+)$/i.exec(
      trimmed,
    );
  if (!match) return null;
  const verb = match[1].toLowerCase();
  const isRefund =
    verb === "refund" ||
    verb === "refunded" ||
    verb === "returned" ||
    verb === "erstattung";
  // "yesterday" is a day, not part of the shop.
  const past = dayWordPast(match[2], now);
  const dayWord = past ?? /\s+(today|yesterday|gestern|heute)[.!]?$/i.exec(match[2]);
  const rest = match[2].slice(0, dayWord?.index).trim();

  const amountTokenMatch =
    new RegExp(`^((?:€|\\$|£|₹|${moneyCodes()})?\\s*-?\\d[\\d.,]*\\s*(?:€|\\$|£|₹|${moneyCodes()})?)(?:\\s+(?:at|from|for|on|to|bei|von|in|für)\\s+(.+))?$`, "i").exec(
      rest,
    );
  if (!amountTokenMatch) return null;

  const parsedAmount = parseMoneyAmountMinor(
    amountTokenMatch[1],
    defaultCurrency,
  );
  if (!parsedAmount || parsedAmount.amountMinor <= 0) return null;

  let tail = (amountTokenMatch[2] ?? "").trim();
  let date = todayIsoDate(now);
  let dateInferred = !dayWord;
  if (/^(?:yesterday|gestern)$/i.test(dayWord?.[1] ?? "")) {
    date = todayIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12));
  }

  if (past) date = past.date;
  const onDateMatch = /\s+(?:on|am)\s+(\S+(?:\s+\S+){0,2})\s*$/i.exec(tail);
  if (onDateMatch) {
    const parsedDate = parseMoneyDate(onDateMatch[1]);
    if (parsedDate) {
      date = parsedDate;
      dateInferred = false;
      tail = tail.slice(0, onDateMatch.index).trim();
    }
  } else {
    const trailingDate = /\s+(\d{1,2}\.\d{1,2}\.\d{2,4}|\d{4}-\d{2}-\d{2})\s*$/.exec(
      tail,
    );
    if (trailingDate) {
      const parsedDate = parseMoneyDate(trailingDate[1]);
      if (parsedDate) {
        date = parsedDate;
        dateInferred = false;
        tail = tail.slice(0, trailingDate.index).trim();
      }
    }
  }

  const shop = tail.replace(/[.!?]+$/, "").trim();
  const kind: MoneyKind = isRefund ? "refund" : "expense";
  const cat = suggestCategory(shop, kind, merchantCategories);
  const confidenceReasons: string[] = [];
  if (!shop) confidenceReasons.push("Shop name is missing.");
  if (dateInferred) {
    confidenceReasons.push("Date defaulted to today — please check.");
  }
  if (!cat.highConfidence) {
    confidenceReasons.push(cat.reason);
  }
  const lowConfidence = !shop || !cat.highConfidence;
  return {
    kind,
    amountMinor: parsedAmount.amountMinor,
    currency: parsedAmount.currency,
    date,
    shop: shop || "Unknown shop",
    category: cat.category,
    categoryReason: cat.reason,
    source: "chat",
    sourceHash: buildEntryHash(
      "chat",
      parsedAmount.amountMinor,
      parsedAmount.currency,
      date,
      shop || "Unknown shop",
    ),
    confidence: lowConfidence ? "low" : "high",
    confidenceReasons,
  };
}

const TOTAL_LABEL_PATTERN =
  /\b(gesamtbetrag|endbetrag|rechnungsbetrag|zu zahlen|summe|gesamt|total due|grand total|amount due|total|balance due|betrag)\b/i;
const SUBTOTAL_PATTERN = /\b(zwischensumme|subtotal|netto|net|mwst|vat|tax|[cs]?gst|igst|steuer)\b/i;
const REFUND_TEXT_PATTERN =
  /\b(gutschrift|erstattung|rückzahlung|refund|credit note|storno)\b/i;

const AMOUNT_GLOBAL_PATTERN =
  /(?:€|\$|£|\bINR\b|\bEUR\b|\bUSD\b|\bGBP\b|\bCHF\b)\s*-?\d[\d.,]*|-?\d[\d.,]*\s*(?:€|\$|£|\bINR\b|\bEUR\b|\bUSD\b|\bGBP\b|\bCHF\b)|\d{1,3}(?:[.,]\d{3})*[.,]\d{2}-?/gi;
const AMOUNT_TEST_PATTERN = new RegExp(AMOUNT_GLOBAL_PATTERN.source, "i");

/** Money handed over or given back is not what the bill cost. */
const CASH_PATTERN =
  /\b(?:bar|gegeben|rückgeld|wechselgeld|cash|change|tendered)\b/i;

/** Joins numbers a photo reader split apart, such as "22. 12.2026" or "7, 00". */
function tidyReceiptLine(line: string): string {
  return line
    .replace(/\b(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4}|\d{2})\b/g, "$1.$2.$3")
    .replace(/(\d)\s?,\s(\d{2})(?!\d)/g, "$1,$2");
}

/** A date such as 22.12.2026 must never be read as the price 22.12. */
function withoutDates(line: string): string {
  return line
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/g, " ")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ");
}

export function parseBillText(
  rawText: string,
  options?: {
    source?: MoneySource;
    now?: Date;
    defaultCurrency?: string;
    merchantCategories?: Record<string, string>;
    fileName?: string;
  },
): ParsedMoneyCandidate {
  const source = options?.source ?? "pdf";
  const now = options?.now ?? new Date();
  const defaultCurrency = options?.defaultCurrency ?? hereRegion().currency;
  const merchantCategories = options?.merchantCategories ?? {};
  const text = rawText.replace(/\r\n?/g, "\n").trim();
  const untrustedNotice = detectPromptInjection(text)
    ? "This bill text contained instruction-like words. They were ignored as untrusted data."
    : undefined;

  const lines = text
    .split("\n")
    .map((line) => plainRupees(tidyReceiptLine(line)).trim())
    .filter(Boolean);

  const kind: MoneyKind = REFUND_TEXT_PATTERN.test(text) ? "refund" : "expense";

  // Extract amount with priority for explicit total lines.
  let bestAmount: { amountMinor: number; currency: string } | null = null;
  let amountFromTotalLabel = false;
  let maxFallback: { amountMinor: number; currency: string } | null = null;

  for (const [index, line] of lines.entries()) {
    const isTotalLine =
      TOTAL_LABEL_PATTERN.test(line) && !SUBTOTAL_PATTERN.test(line);
    let matches = withoutDates(line).match(AMOUNT_GLOBAL_PATTERN);
    if (!matches && isTotalLine) {
      // The price may be printed on its own line just below the label.
      const below = lines[index + 1] ?? "";
      if (/^\D{0,5}\d+[.,]\d{2}\D{0,5}$/.test(below)) {
        matches = below.match(AMOUNT_GLOBAL_PATTERN);
      }
    }
    if (!matches) continue;
    for (const token of matches) {
      const parsed = parseMoneyAmountMinor(token, defaultCurrency);
      if (!parsed || parsed.amountMinor <= 0) continue;
      if (isTotalLine) {
        if (!bestAmount || parsed.amountMinor >= bestAmount.amountMinor) {
          bestAmount = {
            amountMinor: parsed.amountMinor,
            currency: parsed.currency,
          };
          amountFromTotalLabel = true;
        }
      } else if (
        !SUBTOTAL_PATTERN.test(line) &&
        !CASH_PATTERN.test(line) &&
        (!maxFallback || parsed.amountMinor > maxFallback.amountMinor)
      ) {
        maxFallback = {
          amountMinor: parsed.amountMinor,
          currency: parsed.currency,
        };
      }
    }
  }

  const chosenAmount = bestAmount ?? maxFallback;
  const currency = chosenAmount?.currency ?? defaultCurrency;

  // Extract date, preferring lines labeled as invoice/receipt date.
  let date: string | null = null;
  let dateFromLabel = false;
  const dateLabelPattern =
    /\b(rechnungsdatum|datum|date|belegdatum|invoice date|issued|am)\b/i;
  for (const line of lines) {
    if (dateLabelPattern.test(line)) {
      const found = parseMoneyDate(line);
      if (found) {
        date = found;
        dateFromLabel = true;
        break;
      }
    }
  }
  if (!date) {
    for (const line of lines) {
      const found = parseMoneyDate(line);
      if (found) {
        date = found;
        break;
      }
    }
  }

  // Extract shop / merchant name.
  let shop = "";
  let shopFromLabel = false;
  const shopLabelPattern =
    /^(?:from|vendor|merchant|shop|seller|händler|anbieter|firma|aussteller|absender)\s*:\s*(.+)$/i;
  for (const line of lines) {
    const labelMatch = shopLabelPattern.exec(line);
    if (labelMatch) {
      shop = labelMatch[1].trim().slice(0, 80);
      shopFromLabel = true;
      break;
    }
  }
  if (!shop) {
    const skipLine =
      /^(invoice|rechnung|receipt|quittung|beleg|kassenbon|date|datum|total|gesamt|summe|gutschrift|from|to|subject|dear|page|seite)\b/i;
    for (const line of lines.slice(0, 6)) {
      if (
        line.length >= 2 &&
        line.length <= 60 &&
        !skipLine.test(line) &&
        !AMOUNT_TEST_PATTERN.test(line) &&
        !parseMoneyDate(line) &&
        !/^\d+[.\s-]*$/.test(line)
      ) {
        shop = line.replace(/\s+/g, " ").trim();
        break;
      }
    }
  }

  const finalDate = date ?? todayIsoDate(now);
  const finalShop = shop || options?.fileName?.replace(/\.[^.]+$/, "") || "Unknown shop";
  const cat = suggestCategory(finalShop, kind, merchantCategories);

  const confidenceReasons: string[] = [];
  if (!chosenAmount) {
    confidenceReasons.push("Could not find a total amount on this bill.");
  } else if (!amountFromTotalLabel) {
    confidenceReasons.push("No Total/Gesamt label found — used the largest amount.");
  }
  if (!date) {
    confidenceReasons.push("No date found — defaulted to today.");
  } else if (!dateFromLabel) {
    confidenceReasons.push("Date had no label — please verify.");
  }
  if (!shop) {
    confidenceReasons.push("Shop name could not be identified confidently.");
  } else if (!shopFromLabel && source === "photo") {
    confidenceReasons.push("Read from photo text — check shop and digits.");
  }
  if (!cat.highConfidence) {
    confidenceReasons.push(cat.reason);
  }
  if (untrustedNotice) {
    confidenceReasons.push(untrustedNotice);
  }

  const lowConfidence =
    !chosenAmount ||
    !amountFromTotalLabel ||
    !date ||
    !shop ||
    !cat.highConfidence ||
    source === "photo";

  return {
    kind,
    amountMinor: chosenAmount?.amountMinor ?? null,
    currency,
    date: finalDate,
    shop: finalShop,
    category: cat.category,
    categoryReason: cat.reason,
    source,
    sourceHash: buildEntryHash(
      source,
      chosenAmount?.amountMinor ?? null,
      currency,
      finalDate,
      finalShop,
    ),
    confidence: lowConfidence ? "low" : "high",
    confidenceReasons,
    rawText: text.slice(0, 4000),
    ...(untrustedNotice ? { untrustedNotice } : {}),
  };
}

/** RFC 4180 CSV/TSV parser supporting BOM, quoted newlines, umlauts, and
 *  automatic delimiter detection (`,` / `;` / `\t`). */
export function parseBankCsvRows(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const firstLine = text.split("\n").find((l) => l.trim().length > 0) ?? "";
  const countChar = (ch: string) => {
    let inQuotes = false;
    let count = 0;
    for (let i = 0; i < firstLine.length; i += 1) {
      const c = firstLine[i];
      if (c === '"') inQuotes = !inQuotes;
      else if (!inQuotes && c === ch) count += 1;
    }
    return count;
  };
  const semi = countChar(";");
  const comma = countChar(",");
  const tab = countChar("\t");
  const delim =
    tab >= semi && tab >= comma && tab > 0
      ? "\t"
      : semi > comma
        ? ";"
        : ",";

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((value) => value.length > 0)) rows.push(row);
  return rows;
}

function findHeaderIndex(headers: string[], candidates: RegExp[]): number {
  for (const pattern of candidates) {
    const idx = headers.findIndex((h) => pattern.test(h));
    if (idx !== -1) return idx;
  }
  return -1;
}

export function parseBankCsv(
  raw: string,
  options?: {
    now?: Date;
    defaultCurrency?: string;
    merchantCategories?: Record<string, string>;
  },
): {
  ok: true;
  candidates: ParsedMoneyCandidate[];
  skippedRows: number;
} | {
  ok: false;
  error: string;
} {
  const rows = parseBankCsvRows(raw);
  if (rows.length < 2) {
    return {
      ok: false,
      error: "This CSV needs a header row and at least one transaction row.",
    };
  }
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const dateIdx = findHeaderIndex(headers, [
    /^(buchungstag|wertstellung|valuta|datum|booking\s*date|transaction\s*date|date)$/,
    /(datum|date)/,
  ]);
  const shopIdx = findHeaderIndex(headers, [
    /^(empfänger|zahlungsempfänger|auftraggeber|payee|merchant|counterparty|name|empfaenger)$/,
    /^(verwendungszweck|description|beschreibung|memo|reference|details)$/,
    /(empf|payee|merchant|description|beschreibung|verwendung|name)/,
  ]);
  const notesIdx = findHeaderIndex(headers, [
    /^(verwendungszweck|description|beschreibung|memo|reference|details)$/,
  ]);
  const amountIdx = findHeaderIndex(headers, [
    /^(betrag|amount|umsatz|value|summe)$/,
    /(betrag|amount|umsatz)/,
  ]);
  const debitIdx = findHeaderIndex(headers, [/(soll|debit|ausgabe|withdrawal)/]);
  const creditIdx = findHeaderIndex(headers, [/(haben|credit|eingang|deposit)/]);
  const currencyIdx = findHeaderIndex(headers, [/(währung|waehrung|currency|ccy)/]);
  const categoryIdx = findHeaderIndex(headers, [/(kategorie|category)/]);

  if (amountIdx === -1 && debitIdx === -1 && creditIdx === -1) {
    return {
      ok: false,
      error:
        "Could not find an Amount / Betrag (or Debit / Credit) column in this CSV.",
    };
  }

  const now = options?.now ?? new Date();
  const defaultCurrency = options?.defaultCurrency ?? hereRegion().currency;
  const merchantCategories = options?.merchantCategories ?? {};
  const dataRows = rows.slice(1, MAX_CSV_IMPORT_ROWS + 1);
  const candidates: ParsedMoneyCandidate[] = [];
  let skippedRows = Math.max(0, rows.length - 1 - MAX_CSV_IMPORT_ROWS);

  dataRows.forEach((cols, idx) => {
    const rawCurrency =
      currencyIdx >= 0 ? cols[currencyIdx] : undefined;
    const rowCurrency = normalizeCurrency(rawCurrency, defaultCurrency);

    let amountMinor: number | null = null;
    let kind: MoneyKind = "expense";
    const confidenceReasons: string[] = [];

    if (debitIdx >= 0 || creditIdx >= 0) {
      const debitRaw = debitIdx >= 0 ? cols[debitIdx] ?? "" : "";
      const creditRaw = creditIdx >= 0 ? cols[creditIdx] ?? "" : "";
      const parsedDebit = debitRaw
        ? parseMoneyAmountMinor(debitRaw, rowCurrency)
        : null;
      const parsedCredit = creditRaw
        ? parseMoneyAmountMinor(creditRaw, rowCurrency)
        : null;
      if (parsedDebit && parsedDebit.amountMinor > 0) {
        amountMinor = parsedDebit.amountMinor;
        kind = "expense";
      } else if (parsedCredit && parsedCredit.amountMinor > 0) {
        amountMinor = parsedCredit.amountMinor;
        kind = "refund";
      } else if (amountIdx >= 0 && cols[amountIdx]) {
        const parsed = parseMoneyAmountMinor(cols[amountIdx], rowCurrency);
        if (parsed && parsed.amountMinor > 0) {
          amountMinor = parsed.amountMinor;
          kind = parsed.isNegative ? "expense" : "refund";
        }
      }
    } else if (amountIdx >= 0) {
      const parsed = parseMoneyAmountMinor(cols[amountIdx] ?? "", rowCurrency);
      if (parsed && parsed.amountMinor > 0) {
        amountMinor = parsed.amountMinor;
        kind = parsed.isNegative ? "expense" : "refund";
      }
    }

    if (amountMinor === null) {
      skippedRows += 1;
      return;
    }

    const rawDate = dateIdx >= 0 ? cols[dateIdx] ?? "" : "";
    const parsedDate = rawDate ? parseMoneyDate(rawDate) : null;
    const date = parsedDate ?? todayIsoDate(now);
    if (!parsedDate) {
      confidenceReasons.push("Row date was missing or invalid — defaulted to today.");
    }

    const rawShop =
      (shopIdx >= 0 ? cols[shopIdx] : "") ||
      (notesIdx >= 0 ? cols[notesIdx] : "") ||
      "";
    const shop = rawShop.trim().slice(0, 120) || "Unknown shop";
    if (!rawShop.trim()) {
      confidenceReasons.push("Shop/payee name was blank.");
    }
    const notes =
      notesIdx >= 0 && notesIdx !== shopIdx ? cols[notesIdx]?.trim() : undefined;

    const csvCategory = categoryIdx >= 0 ? cols[categoryIdx]?.trim() : "";
    const suggested = suggestCategory(shop, kind, merchantCategories);
    const category = csvCategory || suggested.category;
    const categoryReason = csvCategory
      ? "From CSV category column."
      : suggested.reason;
    if (!csvCategory && !suggested.highConfidence) {
      confidenceReasons.push(suggested.reason);
    }

    const finalCurrency = normalizeCurrency(
      rawCurrency ||
        (amountIdx >= 0
          ? parseMoneyAmountMinor(cols[amountIdx] ?? "", rowCurrency)?.currency
          : undefined),
      defaultCurrency,
    );

    const lowConfidence =
      !parsedDate || !rawShop.trim() || (!csvCategory && !suggested.highConfidence);

    candidates.push({
      kind,
      amountMinor,
      currency: finalCurrency,
      date,
      shop,
      category,
      categoryReason,
      source: "csv",
      sourceHash: buildEntryHash("csv", amountMinor, finalCurrency, date, shop),
      confidence: lowConfidence ? "low" : "high",
      confidenceReasons,
      ...(notes ? { notes: notes.slice(0, 300) } : {}),
      rowIndex: idx + 2,
    });
  });

  if (candidates.length === 0) {
    return {
      ok: false,
      error: "No valid transaction rows with amounts were found in this CSV.",
    };
  }
  return { ok: true, candidates, skippedRows };
}

function isoDateToDayNumber(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function shopNamesMatch(a: string, b: string): boolean {
  const na = normalizeShopKey(a);
  const nb = normalizeShopKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.includes(na)) return true;
  if (nb.length >= 4 && na.includes(nb)) return true;
  return false;
}

/** Catches likely duplicates (e.g. same bill from PDF/photo and bank CSV). */
export function findMoneyDuplicate(
  existing: MoneyEntry[],
  candidate: {
    kind: MoneyKind;
    amountMinor: number | null;
    currency: string;
    date: string;
    shop: string;
    sourceHash?: string;
  },
): MoneyEntry | null {
  if (candidate.amountMinor === null) return null;
  if (!isValidIsoDate(candidate.date)) return null;
  const targetDay = isoDateToDayNumber(candidate.date);

  for (const entry of existing) {
    if (candidate.sourceHash && entry.sourceHash === candidate.sourceHash) {
      return entry;
    }
    if (
      entry.currency === candidate.currency &&
      entry.amountMinor === candidate.amountMinor &&
      entry.kind === candidate.kind &&
      isValidIsoDate(entry.date)
    ) {
      const diff = Math.abs(isoDateToDayNumber(entry.date) - targetDay);
      if (diff <= 3 && shopNamesMatch(entry.shop, candidate.shop)) {
        return entry;
      }
    }
  }
  return null;
}

export type CurrencyMonthSummary = {
  currency: string;
  expensesMinor: number;
  refundsMinor: number;
  netMinor: number;
  previousNetMinor: number;
  deltaMinor: number;
  budgetMinor: number | null;
  remainingMinor: number | null;
  overBudget: boolean;
  byCategory: { category: string; netMinor: number }[];
  entryCount: number;
};

export function previousMonthKey(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return monthKey;
  let y = Number(match[1]);
  let m = Number(match[2]) - 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
}

export function nextMonthKey(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return monthKey;
  let y = Number(match[1]);
  let m = Number(match[2]) + 1;
  if (m > 12) {
    m = 1;
    y += 1;
  }
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
}

export function monthKeyFromDate(isoDate: string): string {
  return isoDate.slice(0, 7);
}

/** Computes exact integer totals per currency — never mixes currencies or
 *  invents exchange rates. Handles refunds and split items accurately. */
export function computeMonthSummaries(
  entries: MoneyEntry[],
  budgets: Record<string, number>,
  monthKey: string,
): CurrencyMonthSummary[] {
  const prevKey = previousMonthKey(monthKey);
  const currencies = new Set<string>();
  const currentByCurrency = new Map<string, MoneyEntry[]>();
  const prevNetByCurrency = new Map<string, number>();

  for (const entry of entries) {
    const key = monthKeyFromDate(entry.date);
    if (key !== monthKey && key !== prevKey) continue;
    currencies.add(entry.currency);
    const signed = entry.kind === "refund" ? -entry.amountMinor : entry.amountMinor;
    if (key === monthKey) {
      const list = currentByCurrency.get(entry.currency) ?? [];
      list.push(entry);
      currentByCurrency.set(entry.currency, list);
    } else {
      prevNetByCurrency.set(
        entry.currency,
        (prevNetByCurrency.get(entry.currency) ?? 0) + signed,
      );
    }
  }
  for (const code of Object.keys(budgets)) {
    if (isValidCurrency(code) && Object.hasOwn(budgets, code)) {
      currencies.add(code);
    }
  }

  return [...currencies].sort().map((currency) => {
    const list = currentByCurrency.get(currency) ?? [];
    let expensesMinor = 0;
    let refundsMinor = 0;
    const categoryTotals = new Map<string, number>();

    for (const entry of list) {
      const sign = entry.kind === "refund" ? -1 : 1;
      if (entry.kind === "refund") refundsMinor += entry.amountMinor;
      else expensesMinor += entry.amountMinor;

      if (entry.splits && entry.splits.length > 0) {
        for (const split of entry.splits) {
          categoryTotals.set(
            split.category,
            (categoryTotals.get(split.category) ?? 0) + sign * split.amountMinor,
          );
        }
      } else {
        categoryTotals.set(
          entry.category,
          (categoryTotals.get(entry.category) ?? 0) + sign * entry.amountMinor,
        );
      }
    }

    const netMinor = expensesMinor - refundsMinor;
    const previousNetMinor = prevNetByCurrency.get(currency) ?? 0;
    const budgetMinor = Object.hasOwn(budgets, currency)
      ? budgets[currency]
      : null;
    const remainingMinor =
      budgetMinor !== null ? budgetMinor - netMinor : null;
    const byCategory = [...categoryTotals.entries()]
      .map(([category, amount]) => ({ category, netMinor: amount }))
      .sort((a, b) => b.netMinor - a.netMinor || a.category.localeCompare(b.category));

    return {
      currency,
      expensesMinor,
      refundsMinor,
      netMinor,
      previousNetMinor,
      deltaMinor: netMinor - previousNetMinor,
      budgetMinor,
      remainingMinor,
      overBudget: remainingMinor !== null && remainingMinor < 0,
      byCategory,
      entryCount: list.length,
    };
  });
}

function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

export function advanceBillDueDate(
  isoDate: string,
  recurrence: MoneyRecurrence,
  anchorDay?: number,
): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (recurrence === "weekly") {
    const dt = new Date(Date.UTC(y, m - 1, d + 7));
    return dt.toISOString().slice(0, 10);
  }
  if (recurrence === "monthly") {
    const nextMonth = m === 12 ? 1 : m + 1;
    const nextYear = m === 12 ? y + 1 : y;
    const targetDay = anchorDay ?? d;
    const clamped = Math.min(targetDay, daysInMonth(nextYear, nextMonth));
    return formatIsoYmd(nextYear, nextMonth, clamped) ?? isoDate;
  }
  const nextYear = y + 1;
  const targetDay = anchorDay ?? d;
  const clamped = Math.min(targetDay, daysInMonth(nextYear, m));
  return formatIsoYmd(nextYear, m, clamped) ?? isoDate;
}

export function recurringBillTaskId(billId: string, dueDate: string): string {
  return `money-bill:${billId}:${dueDate}`;
}

/** Creates a single idempotent task for an upcoming recurring bill. */
export function makeRecurringBillTask(bill: RecurringBill): Task {
  return {
    id: recurringBillTaskId(bill.id, bill.nextDueDate),
    kind: "task",
    title: `Pay bill: ${bill.name} (${formatMoneyMinor(bill.amountMinor, bill.currency)})`,
    minutes: 10,
    priority: 3,
    energy: "low",
    done: false,
    dependsOn: [],
    deadline: `${bill.nextDueDate}T18:00:00`,
    createdAt: new Date().toISOString(),
  };
}

/** Returns upcoming bill tasks due within `horizonDays` that don't already
 *  have a task in `existingTasks`. Never creates duplicates. */
export function computeUpcomingBillTasks(
  bills: RecurringBill[],
  existingTasks: Task[],
  todayIso: string,
  horizonDays = 14,
): { tasks: Task[]; updatedBills: RecurringBill[] } {
  const existingIds = new Set(existingTasks.map((t) => t.id));
  const todayDay = isoDateToDayNumber(todayIso);
  const newTasks: Task[] = [];
  const updatedBills = bills.map((bill) => {
    if (!bill.active || !isValidIsoDate(bill.nextDueDate)) return bill;
    const dueDay = isoDateToDayNumber(bill.nextDueDate);
    if (dueDay > todayDay + horizonDays) return bill;
    const taskId = recurringBillTaskId(bill.id, bill.nextDueDate);
    if (existingIds.has(taskId) || bill.lastTaskDueDate === bill.nextDueDate) {
      return bill;
    }
    newTasks.push(makeRecurringBillTask(bill));
    return { ...bill, lastTaskDueDate: bill.nextDueDate };
  });
  return { tasks: newTasks, updatedBills };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isValidMoneySplit(value: unknown): value is MoneySplit {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.label === "string" &&
    value.label.trim().length > 0 &&
    value.label.length <= 120 &&
    typeof value.category === "string" &&
    value.category.trim().length > 0 &&
    value.category.length <= 60 &&
    typeof value.amountMinor === "number" &&
    Number.isSafeInteger(value.amountMinor) &&
    value.amountMinor > 0
  );
}

export function isValidMoneyEntry(value: unknown): value is MoneyEntry {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    value.id.trim().length === 0 ||
    value.id.length > 128
  ) {
    return false;
  }
  if (value.kind !== "expense" && value.kind !== "refund") return false;
  if (
    typeof value.amountMinor !== "number" ||
    !Number.isSafeInteger(value.amountMinor) ||
    value.amountMinor <= 0
  ) {
    return false;
  }
  if (!isValidCurrency(value.currency)) return false;
  if (typeof value.date !== "string" || !isValidIsoDate(value.date)) {
    return false;
  }
  if (
    typeof value.shop !== "string" ||
    value.shop.trim().length === 0 ||
    value.shop.length > 120
  ) {
    return false;
  }
  if (
    typeof value.category !== "string" ||
    value.category.trim().length === 0 ||
    value.category.length > 60
  ) {
    return false;
  }
  if (
    value.notes !== undefined &&
    (typeof value.notes !== "string" || value.notes.length > 500)
  ) {
    return false;
  }
  if (
    value.source !== "manual" &&
    value.source !== "chat" &&
    value.source !== "pdf" &&
    value.source !== "photo" &&
    value.source !== "email" &&
    value.source !== "csv" &&
    value.source !== "phone"
  ) {
    return false;
  }
  if (
    value.sourceHash !== undefined &&
    (typeof value.sourceHash !== "string" || value.sourceHash.length > 64)
  ) {
    return false;
  }
  if (value.confidence !== "high" && value.confidence !== "low") return false;
  if (
    value.confidenceReasons !== undefined &&
    (!Array.isArray(value.confidenceReasons) ||
      value.confidenceReasons.some((r) => typeof r !== "string" || r.length > 240))
  ) {
    return false;
  }
  if (value.splits !== undefined) {
    if (
      !Array.isArray(value.splits) ||
      value.splits.length > MAX_MONEY_SPLITS ||
      value.splits.some((split) => !isValidMoneySplit(split))
    ) {
      return false;
    }
    if (value.splits.length > 0) {
      const sum = value.splits.reduce(
        (acc, split) => acc + split.amountMinor,
        0,
      );
      if (sum !== value.amountMinor) return false;
    }
  }
  if (
    value.originalRef !== undefined &&
    (typeof value.originalRef !== "string" || value.originalRef.length > 128)
  ) {
    return false;
  }
  if (typeof value.createdAt !== "string" || value.createdAt.length === 0) {
    return false;
  }
  return true;
}

export function isValidRecurringBill(value: unknown): value is RecurringBill {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    value.id.length <= 128 &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    value.name.length <= 120 &&
    typeof value.amountMinor === "number" &&
    Number.isSafeInteger(value.amountMinor) &&
    value.amountMinor > 0 &&
    isValidCurrency(value.currency) &&
    typeof value.category === "string" &&
    value.category.trim().length > 0 &&
    value.category.length <= 60 &&
    (value.recurrence === "weekly" ||
      value.recurrence === "monthly" ||
      value.recurrence === "yearly") &&
    typeof value.nextDueDate === "string" &&
    isValidIsoDate(value.nextDueDate) &&
    (value.anchorDay === undefined ||
      (typeof value.anchorDay === "number" &&
        Number.isInteger(value.anchorDay) &&
        value.anchorDay >= 1 &&
        value.anchorDay <= 31)) &&
    (value.lastTaskDueDate === undefined ||
      (typeof value.lastTaskDueDate === "string" &&
        isValidIsoDate(value.lastTaskDueDate))) &&
    typeof value.active === "boolean"
  );
}

export function isValidMoneyOriginal(value: unknown): value is MoneyOriginal {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    value.id.length <= 128 &&
    typeof value.fileName === "string" &&
    value.fileName.length > 0 &&
    value.fileName.length <= 200 &&
    typeof value.mimeType === "string" &&
    value.mimeType.length > 0 &&
    value.mimeType.length <= 100 &&
    typeof value.sizeBytes === "number" &&
    Number.isSafeInteger(value.sizeBytes) &&
    value.sizeBytes >= 0 &&
    value.sizeBytes <= MAX_MONEY_ORIGINAL_BYTES &&
    typeof value.base64Data === "string" &&
    typeof value.savedAt === "string"
  );
}

export function isValidMoneyState(value: unknown): value is MoneyState {
  if (!isPlainRecord(value)) return false;
  if (value.version !== 1) return false;
  if (!isValidCurrency(value.defaultCurrency)) return false;
  if (
    !Array.isArray(value.entries) ||
    value.entries.length > MAX_MONEY_ENTRIES ||
    value.entries.some((entry) => !isValidMoneyEntry(entry))
  ) {
    return false;
  }
  if (
    !Array.isArray(value.recurringBills) ||
    value.recurringBills.length > MAX_RECURRING_BILLS ||
    value.recurringBills.some((bill) => !isValidRecurringBill(bill))
  ) {
    return false;
  }
  if (!isPlainRecord(value.budgets)) return false;
  for (const [currency, amount] of Object.entries(value.budgets)) {
    if (
      !isValidCurrency(currency) ||
      typeof amount !== "number" ||
      !Number.isSafeInteger(amount) ||
      amount < 0
    ) {
      return false;
    }
  }
  if (!isPlainRecord(value.merchantCategories)) return false;
  for (const [shopKey, cat] of Object.entries(value.merchantCategories)) {
    if (
      !shopKey ||
      shopKey.length > 80 ||
      typeof cat !== "string" ||
      !cat.trim() ||
      cat.length > 60
    ) {
      return false;
    }
  }
  if (
    typeof value.syncEnabled !== "boolean" ||
    typeof value.keepOriginals !== "boolean" ||
    typeof value.lockEnabled !== "boolean"
  ) {
    return false;
  }
  if (
    !Array.isArray(value.originals) ||
    value.originals.length > MAX_MONEY_ORIGINALS ||
    value.originals.some((orig) => !isValidMoneyOriginal(orig))
  ) {
    return false;
  }
  return true;
}

/** Strips raw original files before sync so only structured entries sync
 *  (and only when the user explicitly opts in). */
export function moneyStateForSync(state: MoneyState): MoneyState {
  return {
    ...state,
    originals: [],
  };
}

/** Net spending per currency between two days, optionally for one shop or
 *  category ("lidl", "groceries"). */
export function sumSpending(
  entries: MoneyEntry[],
  from: string,
  to: string,
  about?: string,
): { currency: string; netMinor: number; count: number }[] {
  const stem = (text: string) => text.toLocaleLowerCase().replace(/(?:ies|y|s)$/, "");
  const wanted = about ? stem(about.trim()) : "";
  const fits = (text: string) => stem(text).includes(wanted) || text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => stem(word) === wanted);
  const totals = new Map<string, { netMinor: number; count: number }>();
  for (const entry of entries) {
    if (entry.date < from || entry.date > to) continue;
    let amount = entry.amountMinor;
    if (wanted && !fits(entry.shop)) {
      amount = entry.splits?.length
        ? entry.splits.filter((split) => fits(split.category)).reduce((sum, split) => sum + split.amountMinor, 0)
        : fits(entry.category) ? entry.amountMinor : 0;
      if (amount === 0) continue;
    }
    const total = totals.get(entry.currency) ?? { netMinor: 0, count: 0 };
    total.netMinor += entry.kind === "refund" ? -amount : amount;
    total.count += 1;
    totals.set(entry.currency, total);
  }
  return [...totals].map(([currency, total]) => ({ currency, ...total })).sort((a, b) => a.currency.localeCompare(b.currency));
}
