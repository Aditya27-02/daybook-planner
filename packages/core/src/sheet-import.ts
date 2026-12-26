import { isValidIsoDate, parseValidDateMs } from "./time.js";
import type { Job, JobKind, JobStage } from "./types.js";

export const SHEETS_READONLY_SCOPE =
  "https://www.googleapis.com/auth/spreadsheets.readonly";

export const SHEET_API_LINKS = {
  authorizationClient: "https://developer.android.com/identity/authorization",
  sheetsApiGet:
    "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/get",
} as const;

export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;

export type SheetLayoutId =
  | "career-applied"
  | "phd-outreach"
  | "casual-jobs"
  | "career-shortlist"
  | "custom";

export type JobImportField =
  | "rowNumber"
  | "company"
  | "role"
  | "location"
  | "appliedAt"
  | "result"
  | "resultDate"
  | "notes"
  | "link"
  | "documents"
  | "phdSentAt"
  | "phdReply"
  | "nextStep"
  | "topics"
  | "topics2"
  | "email"
  | "addressChecked"
  | "draftStatus"
  | "salary"
  | "source"
  | "contact"
  | "status"
  | "fit"
  | "fitReasons"
  | "gaps"
  | "language"
  | "howToApply";

export const JOB_IMPORT_FIELD_OPTIONS: {
  value: JobImportField | "";
  label: string;
}[] = [
  { value: "", label: "Ignore column" },
  { value: "rowNumber", label: "Row # / ID" },
  { value: "company", label: "Company / Institution" },
  { value: "role", label: "Role / Job title / Professor" },
  { value: "location", label: "Location / City / Area" },
  { value: "appliedAt", label: "Applied on / Date" },
  { value: "result", label: "Result" },
  { value: "resultDate", label: "Result date" },
  { value: "notes", label: "Notes" },
  { value: "link", label: "Job link / URL" },
  { value: "documents", label: "Files / Docs to send" },
  { value: "phdSentAt", label: "Sent on (PhD)" },
  { value: "phdReply", label: "Reply (PhD)" },
  { value: "nextStep", label: "Next step" },
  { value: "topics", label: "Topic 1 / Topics" },
  { value: "topics2", label: "Topic 2" },
  { value: "email", label: "Email" },
  { value: "addressChecked", label: "Address checked?" },
  { value: "draftStatus", label: "Draft status" },
  { value: "salary", label: "Salary / Pay" },
  { value: "source", label: "Channel / Source" },
  { value: "contact", label: "Contact" },
  { value: "status", label: "Status" },
  { value: "fit", label: "Fit" },
  { value: "fitReasons", label: "Why / gaps" },
  { value: "gaps", label: "Gaps" },
  { value: "language", label: "German / Language needed" },
  { value: "howToApply", label: "Apply via" },
];

const VALID_IMPORT_FIELDS = new Set<string>(
  JOB_IMPORT_FIELD_OPTIONS.map((opt) => opt.value).filter(Boolean),
);
const VALID_LAYOUT_IDS = new Set<string>([
  "career-applied",
  "phd-outreach",
  "casual-jobs",
  "career-shortlist",
  "custom",
]);
const VALID_KINDS = new Set<string>(["career", "casual", "phd"]);

export type SheetMapping = {
  id: string;
  label: string;
  kind: JobKind;
  layout: SheetLayoutId;
  headerSignature: string;
  columns: Record<string, JobImportField | "">;
  updatedAt: string;
};

export type ParsedTable = {
  headers: string[];
  rows: string[][];
  rowCount: number;
};

export type StatusGuess = {
  stage: JobStage;
  confidence: "high" | "medium" | "low";
  reason: string;
  date?: string;
  dateYearGuessed?: boolean;
  followUpDate?: string;
  followUpYearGuessed?: boolean;
  raw: string;
};

export type SheetDateResult = {
  iso: string;
  yearGuessed: boolean;
};

export type ConflictField = {
  field: string;
  appValue: string;
  sheetValue: string;
};

export type ImportPreviewRow = {
  rowIndex: number;
  rowKey: string;
  proposed: Job;
  rawStatus: string;
  statusGuess: StatusGuess;
  yearGuessedFields: string[];
  action: "create" | "update" | "unchanged" | "conflict";
  existingJobId?: string;
  changedFields: string[];
  conflictFields: ConflictField[];
  autoMergedAppFields: string[];
};

export type ConflictChoice = "keep-app" | "use-sheet";

export const KNOWN_HEADER_SETS: Record<
  Exclude<SheetLayoutId, "custom">,
  {
    label: string;
    kind: JobKind;
    headers: string[];
    map: Record<string, JobImportField>;
  }
> = {
  "career-applied": {
    label: "Career applications (a)",
    kind: "career",
    headers: [
      "#",
      "Company",
      "Role",
      "Location",
      "Applied on",
      "Result",
      "Result date",
      "Note",
      "Job link",
      "Files to upload",
    ],
    map: {
      "#": "rowNumber",
      company: "company",
      role: "role",
      location: "location",
      "applied on": "appliedAt",
      result: "result",
      "result date": "resultDate",
      note: "notes",
      "job link": "link",
      "files to upload": "documents",
    },
  },
  "phd-outreach": {
    label: "PhD outreach (b)",
    kind: "phd",
    headers: [
      "#",
      "Professor",
      "Institution",
      "City",
      "Email",
      "Address checked?",
      "Topic 1",
      "Topic 2",
      "Draft status",
      "Sent on",
      "Reply",
      "Next step",
    ],
    map: {
      "#": "rowNumber",
      professor: "role",
      institution: "company",
      city: "location",
      email: "email",
      "address checked?": "addressChecked",
      "topic 1": "topics",
      "topic 2": "topics2",
      "draft status": "draftStatus",
      "sent on": "phdSentAt",
      reply: "phdReply",
      "next step": "nextStep",
    },
  },
  "casual-jobs": {
    label: "Casual jobs (c)",
    kind: "casual",
    headers: [
      "Date",
      "Company",
      "Job title",
      "Area",
      "Pay",
      "Channel",
      "Contact",
      "Link",
      "Status",
      "Notes",
    ],
    map: {
      date: "appliedAt",
      company: "company",
      "job title": "role",
      area: "location",
      pay: "salary",
      channel: "source",
      contact: "contact",
      link: "link",
      status: "status",
      notes: "notes",
    },
  },
  "career-shortlist": {
    label: "Career shortlist & fit (d)",
    kind: "career",
    headers: [
      "#",
      "Company",
      "Role",
      "Location",
      "Fit",
      "Why / gaps",
      "German needed",
      "Salary",
      "Apply via",
      "Link",
      "Docs to send",
      "Status",
      "Next step",
    ],
    map: {
      "#": "rowNumber",
      company: "company",
      role: "role",
      location: "location",
      fit: "fit",
      "why / gaps": "fitReasons",
      "german needed": "language",
      salary: "salary",
      "apply via": "howToApply",
      link: "link",
      "docs to send": "documents",
      status: "status",
      "next step": "nextStep",
    },
  },
};

const ALIAS_MAP: Record<string, JobImportField> = {
  "#": "rowNumber",
  id: "rowNumber",
  no: "rowNumber",
  "no.": "rowNumber",
  company: "company",
  organisation: "company",
  organization: "company",
  employer: "company",
  institution: "company",
  university: "company",
  role: "role",
  "job title": "role",
  title: "role",
  position: "role",
  professor: "role",
  prof: "role",
  location: "location",
  city: "location",
  area: "location",
  place: "location",
  "applied on": "appliedAt",
  "applied date": "appliedAt",
  applied: "appliedAt",
  date: "appliedAt",
  result: "result",
  "result date": "resultDate",
  note: "notes",
  notes: "notes",
  "job link": "link",
  link: "link",
  url: "link",
  "job url": "link",
  "files to upload": "documents",
  "docs to send": "documents",
  documents: "documents",
  docs: "documents",
  "sent on": "phdSentAt",
  "sent date": "phdSentAt",
  reply: "phdReply",
  "next step": "nextStep",
  "topic 1": "topics",
  topics: "topics",
  topic: "topics",
  "topic 2": "topics2",
  email: "email",
  "address checked?": "addressChecked",
  "address checked": "addressChecked",
  "draft status": "draftStatus",
  salary: "salary",
  pay: "salary",
  compensation: "salary",
  channel: "source",
  source: "source",
  contact: "contact",
  status: "status",
  fit: "fit",
  "why / gaps": "fitReasons",
  "why/gaps": "fitReasons",
  "fit reasons": "fitReasons",
  gaps: "gaps",
  "german needed": "language",
  language: "language",
  "apply via": "howToApply",
  "how to apply": "howToApply",
};

const TRACKED_JOB_FIELDS = [
  "company",
  "role",
  "place",
  "deadline",
  "salary",
  "source",
  "link",
  "notes",
  "stage",
  "fit",
  "fitReasons",
  "gaps",
  "language",
  "howToApply",
  "contact",
  "documents",
  "appliedAt",
  "result",
  "resultDate",
  "nextStep",
  "institution",
  "topics",
  "phdSentAt",
  "phdReply",
] as const;

type TrackedJobField = (typeof TRACKED_JOB_FIELDS)[number];

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  januar: 1,
  feb: 2,
  february: 2,
  februar: 2,
  mar: 3,
  march: 3,
  maerz: 3,
  märz: 3,
  mrz: 3,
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

function normalizeHeader(value: string): string {
  return value
    .replace(/^\uFEFF/, "")
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    // "Files to upload (Drive)" is the "Files to upload" column.
    .replace(/(\S)\s*\((?!\d+\))[^)]*\)$/, "$1");
}

function normalizeMatchText(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

function isSafeLink(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const urlMatch =
    /^https?:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,120})(?:[/?#]|$)/.exec(
      trimmed,
    );
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9_-]{15,120}$/.test(trimmed)) return trimmed;
  return null;
}

export function formatSheetsErrorMessage(
  errorCode: string | undefined,
): string {
  switch (errorCode) {
    case "permission_denied":
      return (
        "Google Sheets access was refused. You can export your sheet as " +
        "CSV or XLSX and import the file below instead."
      );
    case "not_configured":
      return (
        "Google sign-in is not configured in this build. Export your sheet " +
        "as CSV or XLSX and import the file below instead."
      );
    case "auth_expired":
      return (
        "Your Google Sheets access expired. Tap again to reconnect, or " +
        "import a CSV or XLSX file below."
      );
    case "offline":
      return (
        "You appear to be offline. Try again when online, or import a CSV " +
        "or XLSX file below."
      );
    case "not_found":
      return (
        "That Google Sheet could not be found or is not accessible. Check " +
        "the link or ID, or import a CSV/XLSX file below."
      );
    default:
      return (
        "Could not read the Google Sheet right now. Export it as CSV or " +
        "XLSX and import the file below instead."
      );
  }
}

export function isValidSheetMapping(value: unknown): value is SheetMapping {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (
    typeof rec.id !== "string" ||
    !rec.id.trim() ||
    typeof rec.label !== "string" ||
    !rec.label.trim() ||
    typeof rec.kind !== "string" ||
    !VALID_KINDS.has(rec.kind) ||
    typeof rec.layout !== "string" ||
    !VALID_LAYOUT_IDS.has(rec.layout) ||
    typeof rec.headerSignature !== "string" ||
    !rec.headerSignature.trim() ||
    typeof rec.updatedAt !== "string" ||
    parseValidDateMs(rec.updatedAt) === null ||
    !rec.columns ||
    typeof rec.columns !== "object" ||
    Array.isArray(rec.columns)
  ) {
    return false;
  }
  for (const field of Object.values(rec.columns as Record<string, unknown>)) {
    if (
      typeof field !== "string" ||
      (field !== "" && !VALID_IMPORT_FIELDS.has(field))
    ) {
      return false;
    }
  }
  return true;
}

export function buildHeaderSignature(headers: string[]): string {
  return headers.map(normalizeHeader).filter(Boolean).join("|");
}

function detectDelimiter(sample: string): "," | ";" | "\t" {
  let inQuotes = false;
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const ch = sample[i];
    if (ch === '"') {
      if (inQuotes && sample[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes) {
      if (ch === "\n" || ch === "\r") break;
      if (ch === ",") commas += 1;
      else if (ch === ";") semis += 1;
      else if (ch === "\t") tabs += 1;
    }
  }
  if (tabs > commas && tabs >= semis) return "\t";
  if (semis > commas) return ";";
  return ",";
}

/** RFC 4180 CSV/TSV parser supporting quotes, embedded newlines, BOM,
 *  European semicolons, umlauts, and ragged rows. */
export function parseCsv(rawText: string): ParsedTable {
  const text = rawText.replace(/^\uFEFF/, "");
  if (!text.trim()) {
    throw new Error("The file is empty. Choose a CSV or XLSX file with rows.");
  }
  const delimiter = detectDelimiter(text);
  const allRows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      row.push(cell);
      cell = "";
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      row.push(cell);
      allRows.push(row);
      row = [];
      cell = "";
      if (ch === "\r" && text[i + 1] === "\n") i += 2;
      else i += 1;
      continue;
    }
    cell += ch;
    i += 1;
  }
  if (inQuotes) {
    throw new Error(
      "This CSV file appears damaged (an unclosed quote was found). " +
        "Nothing was imported.",
    );
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    allRows.push(row);
  }
  return normalizeTableRows(allRows);
}

export function normalizeTableRows(allRows: string[][]): ParsedTable {
  const nonEmpty = allRows.filter((r) =>
    r.some((value) => String(value ?? "").trim().length > 0),
  );
  if (nonEmpty.length === 0) {
    throw new Error("No rows were found in this sheet.");
  }
  const rawHeaders = nonEmpty[0].map((h) => String(h ?? "").trim());
  const dataRows = nonEmpty.slice(1).map((r) => r.map((c) => String(c ?? "")));
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new Error(
      `This sheet has ${dataRows.length} rows (limit is ${MAX_IMPORT_ROWS}). ` +
        "Split it into smaller sheets and try again.",
    );
  }
  let maxCols = rawHeaders.length;
  for (const r of dataRows) {
    if (r.length > maxCols) maxCols = r.length;
  }
  const headers: string[] = [];
  const used = new Set<string>();
  for (let col = 0; col < maxCols; col += 1) {
    const base = rawHeaders[col] || `Column ${col + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base} (${suffix})`;
      suffix += 1;
    }
    used.add(candidate);
    headers.push(candidate);
  }
  const hasRealHeader = headers.some((h) => !/^Column \d+$/.test(h));
  if (!hasRealHeader) {
    throw new Error(
      "Could not find column headers in the first row. Nothing was imported.",
    );
  }
  return { headers, rows: dataRows, rowCount: dataRows.length };
}

export function detectSheetLayout(headers: string[]): {
  layout: SheetLayoutId;
  kind: JobKind;
  label: string;
} {
  const normHeaders = headers.map(normalizeHeader);
  let best: {
    layout: Exclude<SheetLayoutId, "custom">;
    score: number;
    ratio: number;
  } | null = null;
  for (const [id, spec] of Object.entries(KNOWN_HEADER_SETS) as [
    Exclude<SheetLayoutId, "custom">,
    (typeof KNOWN_HEADER_SETS)[Exclude<SheetLayoutId, "custom">],
  ][]) {
    const keys = Object.keys(spec.map);
    const hits = keys.filter((key) => normHeaders.includes(key)).length;
    const ratio = hits / keys.length;
    if (hits >= 4 && (!best || ratio > best.ratio || (ratio === best.ratio && hits > best.score))) {
      best = { layout: id, score: hits, ratio };
    }
  }
  if (best && best.ratio >= 0.5) {
    const spec = KNOWN_HEADER_SETS[best.layout];
    return { layout: best.layout, kind: spec.kind, label: spec.label };
  }
  return { layout: "custom", kind: "career", label: "Custom sheet" };
}

export function suggestColumnMapping(
  headers: string[],
  savedMappings: SheetMapping[] = [],
  nowMs = Date.now(),
): SheetMapping {
  const signature = buildHeaderSignature(headers);
  const remembered = savedMappings.find(
    (entry) => entry.headerSignature === signature,
  );
  if (remembered) {
    return {
      ...remembered,
      columns: { ...remembered.columns },
    };
  }
  const detected = detectSheetLayout(headers);
  const layoutMap =
    detected.layout === "custom"
      ? undefined
      : KNOWN_HEADER_SETS[detected.layout].map;
  const columns: Record<string, JobImportField | ""> = {};
  for (const header of headers) {
    const norm = normalizeHeader(header);
    columns[header] = layoutMap?.[norm] ?? ALIAS_MAP[norm] ?? "";
  }
  return {
    id: `map-${signature.slice(0, 24).replace(/[^a-z0-9]/g, "_")}-${Date.now().toString(36)}`,
    label: detected.label,
    kind: detected.kind,
    layout: detected.layout,
    headerSignature: signature,
    columns,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

function toIsoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isValidIsoDate(iso) ? iso : null;
}

function inferYear(month: number, day: number, nowMs: number): number | null {
  const ref = new Date(nowMs);
  const refYear = ref.getFullYear();
  const candidate = toIsoDate(refYear, month, day);
  if (!candidate) {
    // Allow 29 Feb if previous year was a leap year.
    if (month === 2 && day === 29) {
      return toIsoDate(refYear - 1, 2, 29) ? refYear - 1 : null;
    }
    return null;
  }
  const candidateMs = new Date(refYear, month - 1, day).getTime();
  const thirtyDays = 30 * 86_400_000;
  if (candidateMs - nowMs > thirtyDays) {
    return refYear - 1;
  }
  return refYear;
}

export function excelSerialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return null;
  const wholeDays = Math.floor(serial);
  const ms = Date.UTC(1899, 11, 30) + wholeDays * 86_400_000;
  const date = new Date(ms);
  return toIsoDate(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
  );
}

export function parseFlexibleSheetDate(
  raw: string,
  nowMs = Date.now(),
): SheetDateResult | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Bare Excel serial number (e.g. 46008)
  if (/^\d{5}(?:\.\d+)?$/.test(trimmed)) {
    const iso = excelSerialToIsoDate(Number(trimmed));
    if (iso) return { iso, yearGuessed: false };
  }

  // Exact ISO YYYY-MM-DD or YYYY-MM-DDTHH:MM
  const isoMatch = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(trimmed);
  if (isoMatch) {
    const iso = toIsoDate(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3]),
    );
    return iso ? { iso, yearGuessed: false } : null;
  }

  // YYYY/MM/DD
  const ymdSlash = /\b(\d{4})\/(\d{1,2})\/(\d{1,2})\b/.exec(trimmed);
  if (ymdSlash) {
    const iso = toIsoDate(
      Number(ymdSlash[1]),
      Number(ymdSlash[2]),
      Number(ymdSlash[3]),
    );
    return iso ? { iso, yearGuessed: false } : null;
  }

  // German DD.MM.YYYY
  const dmyDot = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/.exec(trimmed);
  if (dmyDot) {
    const iso = toIsoDate(
      Number(dmyDot[3]),
      Number(dmyDot[2]),
      Number(dmyDot[1]),
    );
    return iso ? { iso, yearGuessed: false } : null;
  }

  // DD/MM/YYYY
  const dmySlash = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(trimmed);
  if (dmySlash) {
    const first = Number(dmySlash[1]);
    const second = Number(dmySlash[2]);
    const year = Number(dmySlash[3]);
    const iso = toIsoDate(year, second, first);
    return iso ? { iso, yearGuessed: false } : null;
  }

  // Day Month Year (e.g. "17 Dec 2026", "17. Dezember 2026")
  const dmyWord =
    /\b(\d{1,2})\.?\s+([A-Za-zÄÖÜäöü]{3,12})\.?\s+(\d{4})\b/.exec(trimmed);
  if (dmyWord) {
    const month = MONTH_MAP[dmyWord[2].toLocaleLowerCase()];
    if (month) {
      const iso = toIsoDate(Number(dmyWord[3]), month, Number(dmyWord[1]));
      return iso ? { iso, yearGuessed: false } : null;
    }
  }

  // Month Day, Year (e.g. "Dec 17, 2026")
  const mdyWord =
    /\b([A-Za-zÄÖÜäöü]{3,12})\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(trimmed);
  if (mdyWord) {
    const month = MONTH_MAP[mdyWord[1].toLocaleLowerCase()];
    if (month) {
      const iso = toIsoDate(Number(mdyWord[3]), month, Number(mdyWord[2]));
      return iso ? { iso, yearGuessed: false } : null;
    }
  }

  // Missing year: "17 Dec" or "17. Dez"
  const dmWord = /\b(\d{1,2})\.?\s+([A-Za-zÄÖÜäöü]{3,12})\.?\b/.exec(trimmed);
  if (dmWord) {
    const month = MONTH_MAP[dmWord[2].toLocaleLowerCase()];
    const day = Number(dmWord[1]);
    if (month) {
      const year = inferYear(month, day, nowMs);
      if (year !== null) {
        const iso = toIsoDate(year, month, day);
        return iso ? { iso, yearGuessed: true } : null;
      }
    }
  }

  // Missing year: "Dec 17"
  const mdWord = /\b([A-Za-zÄÖÜäöü]{3,12})\.?\s+(\d{1,2})\b/.exec(trimmed);
  if (mdWord) {
    const month = MONTH_MAP[mdWord[1].toLocaleLowerCase()];
    const day = Number(mdWord[2]);
    if (month) {
      const year = inferYear(month, day, nowMs);
      if (year !== null) {
        const iso = toIsoDate(year, month, day);
        return iso ? { iso, yearGuessed: true } : null;
      }
    }
  }

  // Missing year: "17.12." or "17/12"
  const dmShort = /\b(\d{1,2})[./](\d{1,2})\.?(?!\d|[./]\d)/.exec(trimmed);
  if (dmShort) {
    const day = Number(dmShort[1]);
    const month = Number(dmShort[2]);
    const year = inferYear(month, day, nowMs);
    if (year !== null) {
      const iso = toIsoDate(year, month, day);
      return iso ? { iso, yearGuessed: true } : null;
    }
  }

  return null;
}

export function mapFreeTextStatus(
  raw: string,
  kind: JobKind,
  nowMs = Date.now(),
): StatusGuess {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      stage: "saved",
      confidence: "high",
      reason: "Blank status mapped to saved.",
      raw: trimmed,
    };
  }
  const lower = trimmed.toLocaleLowerCase();
  const followUpMatch =
    /follow[- ]?up(?:\s+sent)?\s*(?:on\s*)?(.+)$/i.exec(trimmed);
  const followUpParsed = followUpMatch
    ? parseFlexibleSheetDate(followUpMatch[1], nowMs)
    : null;
  const primarySegment = trimmed.split(/[;|]/)[0] ?? trimmed;
  const primaryDate = parseFlexibleSheetDate(primarySegment, nowMs);

  let stage: JobStage = "saved";
  let confidence: StatusGuess["confidence"] = "medium";
  let reason = "Check this free-text status.";

  if (/^(?:apply\b|not delivered\b|drafted\b|text ready\b|scheduled\b)/.test(lower) && !/\bclosed\b/.test(lower)) {
    // "Apply via portal - deadline …", "Not delivered - apply by phone": your move.
    stage = "ready";
    confidence = "high";
    reason = "It is waiting for you to send it.";
  } else if (/^(?:duplicate|skip(?:ped)?)\b/.test(lower)) {
    stage = "closed";
    confidence = "high";
    reason = "You marked it as not to be done.";
  } else if (/^(?:not drafted|found|to fill)\b/.test(lower)) {
    stage = "saved";
    confidence = "high";
    reason = "Nothing has been prepared yet.";
  } else if (/^no reply yet\b/.test(lower)) {
    stage = "applied";
    confidence = "high";
    reason = "It was sent and has no answer.";
  } else if (
    /\b(reject(?:ed)?|declined|unsuccessful|absage|not selected|no reply.*closed)\b/.test(
      lower,
    ) ||
    lower === "no"
  ) {
    stage = "rejected";
    confidence = "high";
    reason = "Matched rejection wording.";
  } else if (
    /\b(offer|accepted|zusage|contract)\b/.test(lower)
  ) {
    stage = "offer";
    confidence = "high";
    reason = "Matched offer wording.";
  } else if (
    /\b(interview|vorstellungsgespräch|vorstellungsgespraech|call scheduled|screening|assessment)\b/.test(
      lower,
    )
  ) {
    stage = "interview";
    confidence = "high";
    reason = "Matched interview wording.";
  } else if (
    /\b(closed|expired|filled|withdrawn|cancelled|canceled|abgelaufen|beendet)\b/.test(
      lower,
    )
  ) {
    stage = "closed";
    confidence = "high";
    reason = "Matched closed/expired wording.";
  } else if (
    /\b(ready to submit|ready to send|ready to apply|draft ready|fertig)\b/.test(
      lower,
    ) ||
    lower === "ready"
  ) {
    stage = "ready";
    confidence = "high";
    reason = "Matched ready-to-submit wording.";
  } else if (
    /\b(sent|applied|submitted|emailed|follow[- ]?up|gesendet|beworben|eingereicht|waiting|pending)\b/.test(
      lower,
    )
  ) {
    stage = "applied";
    confidence = "high";
    reason =
      kind === "phd"
        ? "Matched outreach sent wording."
        : "Matched sent/applied wording.";
  } else if (
    /\b(draft|saved|to apply|not sent|shortlist|bookmark|planned|entwurf|offen)\b/.test(
      lower,
    )
  ) {
    stage = "saved";
    confidence = "high";
    reason = "Matched draft/saved wording.";
  } else {
    stage = "saved";
    confidence = "low";
    reason = "Unrecognized status text; kept original and defaulted to saved.";
  }

  return {
    stage,
    confidence,
    reason,
    raw: trimmed,
    ...(primaryDate
      ? { date: primaryDate.iso, dateYearGuessed: primaryDate.yearGuessed }
      : {}),
    ...(followUpParsed
      ? {
          followUpDate: followUpParsed.iso,
          followUpYearGuessed: followUpParsed.yearGuessed,
        }
      : {}),
  };
}

/** What a professor's answer means. Undefined: nothing that changes the stage. */
export function stageFromReply(reply: string): JobStage | undefined {
  const lower = reply.toLocaleLowerCase();
  if (!lower.trim() || /^(?:no reply|only an? (?:automatic|out-of-office)|auto-?reply)/.test(lower)) return undefined;
  if (/\bbounced\b|\bnot delivered\b/.test(lower)) return "ready";
  if (/:\s*positive\b/.test(lower)) return "interview";
  if (/\basked\b.*\bto write again\b/.test(lower)) return undefined;
  if (
    /\bdeclined?\b|\bwithdrew\b|\bno longer funded\b|\bno (?:current |open |suitable |further )*(?:positions?|openings?|capacity|vacanc(?:y|ies)|projects? or positions?)\b/.test(lower)
  ) {
    return "rejected";
  }
  return undefined;
}

/** "deadline 10 Jan 2027" written inside another column. */
function deadlineIn(texts: (string | undefined)[], nowMs: number): string | undefined {
  for (const text of texts) {
    const match = /\b(?:deadline|bewerbungsfrist|frist)\s*:?\s*((?:\d{4}-\d{1,2}-\d{1,2})|(?:\d{1,2}\.\s?\d{1,2}\.\s?\d{4})|(?:\d{1,2}\.?\s+\p{L}{3,9}\.?\s+\d{4}))/iu.exec(text ?? "");
    const parsed = match && parseFlexibleSheetDate(match[1], nowMs);
    if (parsed) return parsed.iso;
  }
  return undefined;
}

export function parseFitValue(raw: string): Job["fit"] {
  const lower = raw.trim().toLocaleLowerCase();
  if (!lower) return undefined;
  if (lower.includes("strong") || lower.includes("high") || lower === "a") {
    return "strong";
  }
  if (lower.includes("good") || lower.includes("medium") || lower === "b") {
    return "good";
  }
  if (
    lower.includes("stretch") ||
    lower.includes("low") ||
    lower.includes("partial") ||
    lower === "c"
  ) {
    return "stretch";
  }
  return undefined;
}

function getFieldValue(job: Job, field: TrackedJobField): string {
  const val = job[field];
  return typeof val === "string" ? val.trim() : "";
}

function buildSnapshot(job: Job): Record<string, string> {
  const snap: Record<string, string> = {};
  for (const field of TRACKED_JOB_FIELDS) {
    const val = getFieldValue(job, field);
    if (val) snap[field] = val;
  }
  return snap;
}

function joinParts(parts: (string | undefined)[]): string | undefined {
  const cleaned = parts.map((p) => p?.trim()).filter(Boolean) as string[];
  return cleaned.length > 0 ? cleaned.join(" · ") : undefined;
}

export function buildSheetImportPreview(options: {
  table: ParsedTable;
  mapping: SheetMapping;
  sourceId: string;
  existingJobs: Job[];
  statusOverrides?: Record<string, JobStage>;
  /** Other sheets read as well: their entries are never taken over by this one. */
  otherSources?: string[];
  nowMs?: number;
}): ImportPreviewRow[] {
  const {
    table,
    mapping,
    sourceId,
    existingJobs,
    statusOverrides = {},
    otherSources = [],
    nowMs = Date.now(),
  } = options;
  const headerIndex = new Map<string, number>();
  table.headers.forEach((h, idx) => headerIndex.set(h, idx));

  const existingByKey = new Map<string, Job>();
  const existingByName = new Map<string, Job[]>();
  for (const job of existingJobs) {
    if (job.importKey) existingByKey.set(job.importKey, job);
    if (job.importSource && job.importSource !== sourceId && otherSources.includes(job.importSource)) continue;
    const nameKey = `${job.kind}::${normalizeMatchText(job.company)}::${normalizeMatchText(job.role)}`;
    existingByName.set(nameKey, [...(existingByName.get(nameKey) ?? []), job]);
  }
  const taken = new Set<string>();

  const read = table.rows.map((row) => {
    const buckets: Partial<Record<JobImportField, string>> = {};
    for (const [header, field] of Object.entries(mapping.columns)) {
      if (!field) continue;
      const idx = headerIndex.get(header);
      if (idx === undefined) continue;
      const val = String(row[idx] ?? "").trim();
      if (!val) continue;
      buckets[field] = buckets[field] ? `${buckets[field]} · ${val}` : val;
    }
    return buckets;
  });
  const usedRowKeys = new Set<string>();
  const keys = read.map((buckets) => {
    if (!buckets.company && !buckets.role && mapping.kind !== "phd") return "";
    const baseKey = buckets.rowNumber
      ? `${sourceId}::row:${normalizeMatchText(buckets.rowNumber)}`
      : `${sourceId}::${normalizeMatchText(buckets.company ?? (mapping.kind === "phd" ? "Unknown institution" : ""))}::${normalizeMatchText(buckets.role ?? (mapping.kind === "phd" ? "Unknown professor" : ""))}`;
    let key = baseKey;
    for (let dup = 2; usedRowKeys.has(key); dup += 1) key = `${baseKey}#${dup}`;
    usedRowKeys.add(key);
    return key;
  });
  const allKeys = new Set(keys);
  const stamp = new Date(nowMs).toISOString();
  const preview: ImportPreviewRow[] = [];

  for (let i = 0; i < table.rows.length; i += 1) {
    const buckets = read[i];

    const company =
      buckets.company ?? (mapping.kind === "phd" ? "Unknown institution" : "");
    const role =
      buckets.role ?? (mapping.kind === "phd" ? "Unknown professor" : "");
    if (!company && !role) continue;

    const yearGuessedFields: string[] = [];
    const statusRaw = joinParts([
      buckets.status,
      buckets.draftStatus,
      mapping.layout === "career-applied" ? buckets.result : undefined,
    ]) ?? "";
    const statusGuess = mapFreeTextStatus(statusRaw, mapping.kind, nowMs);
    if (statusGuess.dateYearGuessed) yearGuessedFields.push("status date");
    if (statusGuess.followUpYearGuessed) {
      yearGuessedFields.push("follow-up date");
    }

    if (mapping.kind === "phd" && buckets.phdSentAt) {
      // Once it was sent, the answer decides, not the state of the draft.
      if (statusGuess.stage !== "closed") {
        statusGuess.stage = stageFromReply(buckets.phdReply ?? "") ?? "applied";
        statusGuess.confidence = "high";
        statusGuess.reason = buckets.phdReply ? "Read from the reply." : "It was sent and has no answer.";
      }
    }

    let appliedAt: string | undefined;
    if (mapping.layout === "casual-jobs") {
      // The date column says when you found the job; the status says when you sent it.
      if (!["saved", "ready"].includes(statusGuess.stage)) {
        appliedAt = statusGuess.date ?? parseFlexibleSheetDate(buckets.appliedAt ?? "", nowMs)?.iso;
      } else if (!statusRaw && buckets.appliedAt) {
        appliedAt = parseFlexibleSheetDate(buckets.appliedAt, nowMs)?.iso;
      }
    } else if (buckets.appliedAt) {
      const parsed = parseFlexibleSheetDate(buckets.appliedAt, nowMs);
      if (parsed) {
        appliedAt = parsed.iso;
        if (parsed.yearGuessed) yearGuessedFields.push("applied date");
      }
    } else if (mapping.kind !== "phd" && statusGuess.date && statusGuess.stage === "applied") {
      appliedAt = statusGuess.date;
    }

    let phdSentAt: string | undefined;
    if (buckets.phdSentAt) {
      const parsed = parseFlexibleSheetDate(buckets.phdSentAt, nowMs);
      if (parsed) {
        phdSentAt = parsed.iso;
        if (parsed.yearGuessed) yearGuessedFields.push("sent date");
      }
    } else if (mapping.kind === "phd" && statusGuess.date && statusGuess.stage === "applied") {
      phdSentAt = statusGuess.date;
    }

    let resultDate: string | undefined;
    if (buckets.resultDate) {
      const parsed = parseFlexibleSheetDate(buckets.resultDate, nowMs);
      if (parsed) {
        resultDate = parsed.iso;
        if (parsed.yearGuessed) yearGuessedFields.push("result date");
      }
    }

    const rawLink = buckets.link?.trim();
    const safeLink = rawLink && isSafeLink(rawLink) ? rawLink : undefined;
    const topics = joinParts([buckets.topics, buckets.topics2]);
    const contact = joinParts([buckets.contact, buckets.email]);
    const notes = joinParts([
      buckets.notes,
      buckets.addressChecked ? `Address checked: ${buckets.addressChecked}` : undefined,
      buckets.draftStatus && buckets.draftStatus !== statusRaw
        ? `Draft status: ${buckets.draftStatus}`
        : undefined,
      rawLink && !safeLink ? `Ignored unsafe link: ${rawLink}` : undefined,
      statusRaw ? `Sheet status: ${statusRaw}` : undefined,
    ]);

    const rowKey = keys[i];

    // A date in the "applied" column says more than an empty result.
    const sent = !statusRaw && Boolean(appliedAt ?? phdSentAt);
    if (sent) {
      statusGuess.stage = "applied";
      statusGuess.reason = "It has a date you applied and no result yet.";
      statusGuess.confidence = "high";
    }
    const stage = statusOverrides[rowKey] ?? statusGuess.stage;
    const deadline = deadlineIn([statusRaw, buckets.howToApply, buckets.nextStep], nowMs);
    const proposed: Job = {
      id: `imp-${rowKey.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64)}`,
      kind: mapping.kind,
      company: company || "Unspecified",
      role: role || "Unspecified",
      stage,
      history: [{ stage, at: stamp }],
      ...(buckets.location ? { place: buckets.location } : {}),
      ...(deadline ? { deadline } : {}),
      ...(buckets.salary ? { salary: buckets.salary } : {}),
      ...(buckets.source ? { source: buckets.source } : {}),
      ...(safeLink ? { link: safeLink } : {}),
      ...(notes ? { notes } : {}),
      ...(buckets.fit ? { fit: parseFitValue(buckets.fit) } : {}),
      ...(buckets.fitReasons ? { fitReasons: buckets.fitReasons } : {}),
      ...(buckets.gaps ? { gaps: buckets.gaps } : {}),
      ...(buckets.language ? { language: buckets.language } : {}),
      ...(buckets.howToApply ? { howToApply: buckets.howToApply } : {}),
      ...(contact ? { contact } : {}),
      ...(buckets.documents ? { documents: buckets.documents } : {}),
      ...(appliedAt ? { appliedAt } : {}),
      ...(buckets.result ? { result: buckets.result } : {}),
      ...(resultDate ? { resultDate } : {}),
      ...(buckets.nextStep ? { nextStep: buckets.nextStep } : {}),
      ...(mapping.kind === "phd" && buckets.company
        ? { institution: buckets.company }
        : {}),
      ...(topics ? { topics } : {}),
      ...(phdSentAt ? { phdSentAt } : {}),
      ...(buckets.phdReply ? { phdReply: buckets.phdReply } : {}),
      ...(statusGuess.followUpDate
        ? { followUpAt: statusGuess.followUpDate }
        : {}),
      importSource: sourceId,
      importKey: rowKey,
      ...(statusRaw ? { importRawStatus: statusRaw } : {}),
    };
    proposed.importSnapshot = buildSnapshot(proposed);

    const nameKey = `${mapping.kind}::${normalizeMatchText(proposed.company)}::${normalizeMatchText(proposed.role)}`;
    const existing =
      existingByKey.get(rowKey) ??
      existingByName.get(nameKey)?.find((job) => !taken.has(job.id) && !(job.importKey && allKeys.has(job.importKey)));
    if (existing) taken.add(existing.id);

    if (!existing) {
      preview.push({
        rowIndex: i + 2,
        rowKey,
        proposed,
        rawStatus: statusRaw,
        statusGuess,
        yearGuessedFields,
        action: "create",
        changedFields: [],
        conflictFields: [],
        autoMergedAppFields: [],
      });
      continue;
    }

    const snap = existing.importSnapshot;
    const changedFields: string[] = [];
    const conflictFields: ConflictField[] = [];
    const autoMergedAppFields: string[] = [];

    for (const field of TRACKED_JOB_FIELDS) {
      const sheetVal = getFieldValue(proposed, field);
      const appVal = getFieldValue(existing, field);
      if (sheetVal === appVal) continue;
      if (snap) {
        const snapVal = (snap[field] ?? "").trim();
        const sheetChanged = sheetVal !== snapVal;
        const appChanged = appVal !== snapVal;
        if (!sheetChanged && appChanged) {
          autoMergedAppFields.push(field);
        } else if (sheetChanged && !appChanged) {
          changedFields.push(field);
        } else if (sheetChanged && appChanged) {
          conflictFields.push({ field, appValue: appVal, sheetValue: sheetVal });
        }
      } else {
        // Existing manual job without import snapshot: never overwrite non-empty fields silently.
        if (!appVal && sheetVal) {
          changedFields.push(field);
        } else if (appVal && sheetVal) {
          conflictFields.push({ field, appValue: appVal, sheetValue: sheetVal });
        } else {
          autoMergedAppFields.push(field);
        }
      }
    }

    const action =
      conflictFields.length > 0
        ? "conflict"
        : changedFields.length > 0
          ? "update"
          : "unchanged";

    preview.push({
      rowIndex: i + 2,
      rowKey,
      proposed,
      rawStatus: statusRaw,
      statusGuess,
      yearGuessedFields,
      action,
      existingJobId: existing.id,
      changedFields,
      conflictFields,
      autoMergedAppFields,
    });
  }

  return preview;
}

/** True when nothing was changed in the app since the sheet was read. */
export function isUntouchedImport(job: Job): boolean {
  const snapshot = job.importSnapshot;
  if (!snapshot) return false;
  return TRACKED_JOB_FIELDS.every((field) => getFieldValue(job, field) === (snapshot[field] ?? "").trim());
}

export function applySheetImportDecisions(options: {
  existingJobs: Job[];
  preview: ImportPreviewRow[];
  conflictChoices?: Record<string, ConflictChoice>;
  nowMs?: number;
}): {
  jobs: Job[];
  created: number;
  updated: number;
  unchanged: number;
  conflictsResolved: number;
} {
  const {
    existingJobs,
    preview,
    conflictChoices = {},
    nowMs = Date.now(),
  } = options;
  const stamp = new Date(nowMs).toISOString();
  const nextById = new Map<string, Job>();
  const orderedIds: string[] = [];
  for (const job of existingJobs) {
    nextById.set(job.id, job);
    orderedIds.push(job.id);
  }
  const newJobs: Job[] = [];
  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let conflictsResolved = 0;

  for (const row of preview) {
    if (row.action === "unchanged") {
      unchanged += 1;
      // The sheet or its row was renamed: remember where it is now.
      const same = row.existingJobId ? nextById.get(row.existingJobId) : undefined;
      if (same && same.importKey !== row.proposed.importKey) {
        nextById.set(same.id, { ...same, importSource: row.proposed.importSource, importKey: row.proposed.importKey, importSnapshot: buildSnapshot(row.proposed) });
      }
      continue;
    }
    if (row.action === "create") {
      newJobs.push({
        ...row.proposed,
        id: crypto.randomUUID(),
        importSnapshot: buildSnapshot(row.proposed),
      });
      created += 1;
      continue;
    }
    const existing = row.existingJobId
      ? nextById.get(row.existingJobId)
      : undefined;
    if (!existing) continue;

    const merged: Job = {
      ...existing,
      importSource: row.proposed.importSource,
      importKey: row.proposed.importKey,
      ...(row.proposed.importRawStatus
        ? { importRawStatus: row.proposed.importRawStatus }
        : {}),
    };
    const nextSnap = buildSnapshot(row.proposed);
    let anyChanged = false;

    for (const field of row.changedFields as TrackedJobField[]) {
      const value = row.proposed[field];
      if (value !== undefined) {
        (merged as Record<string, unknown>)[field] = value;
      } else {
        delete (merged as Record<string, unknown>)[field];
      }
      anyChanged = true;
    }

    if (row.action === "conflict") {
      const choice = conflictChoices[row.rowKey] ?? "keep-app";
      conflictsResolved += 1;
      if (choice === "use-sheet") {
        for (const conflict of row.conflictFields) {
          const field = conflict.field as TrackedJobField;
          const value = row.proposed[field];
          if (value !== undefined) {
            (merged as Record<string, unknown>)[field] = value;
          } else {
            delete (merged as Record<string, unknown>)[field];
          }
          anyChanged = true;
        }
      }
    }

    if (merged.stage !== existing.stage) {
      merged.history = [...existing.history, { stage: merged.stage, at: stamp }];
    }
    merged.importSnapshot = nextSnap;
    nextById.set(existing.id, merged);
    if (anyChanged) updated += 1;
    else unchanged += 1;
  }

  return {
    jobs: [...newJobs, ...orderedIds.map((id) => nextById.get(id)!)],
    created,
    updated,
    unchanged,
    conflictsResolved,
  };
}
