import {
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  JOB_IMPORT_FIELD_OPTIONS,
  MAX_IMPORT_FILE_BYTES,
  SHEET_API_LINKS,
  applySheetImportDecisions,
  buildSheetImportPreview,
  extractSpreadsheetId,
  formatSheetsErrorMessage,
  normalizeTableRows,
  parseCsv,
  parseXlsxBuffer,
  suggestColumnMapping,
  type ConflictChoice,
  type Job,
  type JobImportField,
  type JobKind,
  type JobStage,
  type ParsedTable,
  type SheetMapping,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";

const PREVIEW_PAGE_SIZE = 50;
const STAGES: JobStage[] = [
  "saved",
  "ready",
  "applied",
  "interview",
  "offer",
  "rejected",
  "closed",
];

type Props = {
  db: IDBDatabase | null;
  jobsLoaded: boolean;
  jobs: Job[];
  savedMappings: SheetMapping[];
  bridge?: DaybookNativeBridge;
  nowMs: number;
  onCommitImport: (
    nextJobs: Job[],
    savedMapping: SheetMapping,
    summary: string,
  ) => Promise<boolean>;
};

type LoadedSource = {
  sourceId: string;
  title: string;
  kind: "file" | "gsheet";
  spreadsheetId?: string;
  sheetNames: string[];
  selectedSheet: string;
  tables: Record<string, ParsedTable>;
};

export function SheetImportPanel({
  db,
  jobsLoaded,
  jobs,
  savedMappings,
  bridge,
  nowMs,
  onCommitImport,
}: Props) {
  const android = /Android/i.test(navigator.userAgent);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadSeqRef = useRef(0);
  const activeOpsRef = useRef(0);
  const [source, setSource] = useState<LoadedSource | null>(null);
  const [mapping, setMapping] = useState<SheetMapping | null>(null);
  const [statusOverrides, setStatusOverrides] = useState<
    Record<string, JobStage>
  >({});
  const [conflictChoices, setConflictChoices] = useState<
    Record<string, ConflictChoice>
  >({});
  const [sheetUrl, setSheetUrl] = useState("");
  const [sheetsConnected, setSheetsConnected] = useState(false);
  const [sheetsFallbackHint, setSheetsFallbackHint] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PREVIEW_PAGE_SIZE);
  const [panelOpen, setPanelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  function beginOp(): number {
    activeOpsRef.current += 1;
    setBusy(true);
    return ++loadSeqRef.current;
  }

  function endOp() {
    activeOpsRef.current = Math.max(0, activeOpsRef.current - 1);
    if (activeOpsRef.current === 0) setBusy(false);
  }

  function activateTable(
    nextSource: LoadedSource,
    sheetName: string,
  ) {
    const table = nextSource.tables[sheetName];
    if (!table) {
      setError(`Sheet "${sheetName}" could not be read.`);
      return;
    }
    const nextMapping = suggestColumnMapping(
      table.headers,
      savedMappings,
      nowMs,
    );
    setSource({ ...nextSource, selectedSheet: sheetName });
    setMapping(nextMapping);
    setStatusOverrides({});
    setConflictChoices({});
    setVisibleCount(PREVIEW_PAGE_SIZE);
    setError("");
    setMessage("");
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Reset input so selecting the same updated file again fires onChange.
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setError("File is larger than 10 MB. Split it into smaller sheets.");
      return;
    }
    const opSeq = beginOp();
    setError("");
    setMessage("");
    try {
      const lower = file.name.toLocaleLowerCase();
      let nextSource: LoadedSource;
      if (lower.endsWith(".xlsx")) {
        const buffer = await file.arrayBuffer();
        const parsed = await parseXlsxBuffer(buffer);
        const first = parsed.sheets[0];
        nextSource = {
          sourceId: `file:${file.name}:${first}`,
          title: file.name,
          kind: "file",
          sheetNames: parsed.sheets,
          selectedSheet: first,
          tables: parsed.tables,
        };
      } else if (
        lower.endsWith(".csv") ||
        lower.endsWith(".tsv") ||
        lower.endsWith(".txt")
      ) {
        const text = await file.text();
        const table = parseCsv(text);
        nextSource = {
          sourceId: `file:${file.name}`,
          title: file.name,
          kind: "file",
          sheetNames: [file.name],
          selectedSheet: file.name,
          tables: { [file.name]: table },
        };
      } else {
        throw new Error(
          "Choose a .csv, .tsv, or .xlsx tracker file. Nothing was imported.",
        );
      }
      if (loadSeqRef.current !== opSeq) return;
      activateTable(nextSource, nextSource.selectedSheet);
      setSheetsFallbackHint(false);
    } catch (reason) {
      if (loadSeqRef.current !== opSeq) return;
      setSource(null);
      setMapping(null);
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not read this file. Nothing was imported.",
      );
    } finally {
      endOp();
    }
  }

  async function handleGoogleSheetLoad(
    event?: FormEvent,
    requestedTab?: string,
  ) {
    event?.preventDefault();
    if (!bridge?.connectGoogleSheets || !bridge?.readGoogleSheet) {
      setSheetsFallbackHint(true);
      setError(formatSheetsErrorMessage("not_configured"));
      return;
    }
    const spreadsheetId = extractSpreadsheetId(sheetUrl);
    if (!spreadsheetId) {
      setError(
        "Paste a valid Google Sheets link or spreadsheet ID, or import a " +
          "CSV/XLSX file below.",
      );
      return;
    }
    const opSeq = beginOp();
    setError("");
    setMessage("");
    setSheetsFallbackHint(false);
    try {
      if (!sheetsConnected) {
        const auth = await bridge.connectGoogleSheets();
        if (loadSeqRef.current !== opSeq) return;
        if (!auth.connected) {
          setSheetsConnected(false);
          setSheetsFallbackHint(true);
          setError(
            auth.message ?? formatSheetsErrorMessage(auth.errorCode),
          );
          return;
        }
        setSheetsConnected(true);
      }
      const res = await bridge.readGoogleSheet({
        spreadsheetId,
        ...(requestedTab ? { sheetName: requestedTab } : {}),
      });
      if (loadSeqRef.current !== opSeq) return;
      if (!res.ok) {
        if (res.errorCode === "auth_expired") {
          setSheetsConnected(false);
        }
        setSheetsFallbackHint(true);
        setError(res.message ?? formatSheetsErrorMessage(res.errorCode));
        return;
      }
      const table = normalizeTableRows(res.rows);
      const nextSource: LoadedSource = {
        sourceId: `gsheet:${spreadsheetId}:${res.selectedSheet}`,
        title: res.title,
        kind: "gsheet",
        spreadsheetId,
        sheetNames: res.sheetNames.length > 0 ? res.sheetNames : [res.selectedSheet],
        selectedSheet: res.selectedSheet,
        tables: {
          ...(source?.spreadsheetId === spreadsheetId ? source.tables : {}),
          [res.selectedSheet]: table,
        },
      };
      activateTable(nextSource, res.selectedSheet);
    } catch (reason) {
      if (loadSeqRef.current !== opSeq) return;
      setSheetsFallbackHint(true);
      setError(
        reason instanceof Error
          ? reason.message
          : formatSheetsErrorMessage("network_error"),
      );
    } finally {
      endOp();
    }
  }

  async function handleSheetTabChange(tabName: string) {
    if (!source) return;
    if (source.tables[tabName]) {
      const nextSourceId =
        source.kind === "gsheet" && source.spreadsheetId
          ? `gsheet:${source.spreadsheetId}:${tabName}`
          : `file:${source.title}:${tabName}`;
      activateTable({ ...source, sourceId: nextSourceId }, tabName);
      return;
    }
    if (source.kind === "gsheet") {
      await handleGoogleSheetLoad(undefined, tabName);
    }
  }

  const activeTable = source ? source.tables[source.selectedSheet] : undefined;
  const preview = useMemo(() => {
    if (!activeTable || !mapping || !source) return [];
    return buildSheetImportPreview({
      table: activeTable,
      mapping,
      sourceId: source.sourceId,
      existingJobs: jobs,
      statusOverrides,
      nowMs,
    });
  }, [activeTable, mapping, source, jobs, statusOverrides, nowMs]);

  const counts = useMemo(() => {
    let create = 0;
    let update = 0;
    let unchanged = 0;
    let conflict = 0;
    for (const row of preview) {
      if (row.action === "create") create += 1;
      else if (row.action === "update") update += 1;
      else if (row.action === "conflict") conflict += 1;
      else unchanged += 1;
    }
    return { create, update, unchanged, conflict };
  }, [preview]);

  async function commitPreview() {
    if (!db || !jobsLoaded || !mapping || !source) return;
    const opSeq = beginOp();
    setError("");
    try {
      const result = applySheetImportDecisions({
        existingJobs: jobs,
        preview,
        conflictChoices,
        nowMs,
      });
      const updatedMapping: SheetMapping = {
        ...mapping,
        updatedAt: new Date(nowMs).toISOString(),
      };
      const parts: string[] = [];
      if (result.created) parts.push(`${result.created} added`);
      if (result.updated) parts.push(`${result.updated} updated`);
      if (result.conflictsResolved) {
        parts.push(`${result.conflictsResolved} conflicts reviewed`);
      }
      if (result.unchanged) parts.push(`${result.unchanged} unchanged`);
      const summary =
        parts.length > 0
          ? `Import complete: ${parts.join(", ")}.`
          : "No rows changed.";
      const ok = await onCommitImport(result.jobs, updatedMapping, summary);
      if (ok && loadSeqRef.current === opSeq) {
        setSource(null);
        setMapping(null);
        setStatusOverrides({});
        setConflictChoices({});
        setMessage(summary);
      }
    } catch (reason) {
      if (loadSeqRef.current !== opSeq) return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not save imported jobs. Nothing was changed.",
      );
    } finally {
      endOp();
    }
  }

  function updateColumn(header: string, value: JobImportField | "") {
    if (!mapping) return;
    setMapping({
      ...mapping,
      layout: "custom",
      columns: { ...mapping.columns, [header]: value },
    });
  }

  function setAllConflicts(choice: ConflictChoice) {
    const next: Record<string, ConflictChoice> = {};
    for (const row of preview) {
      if (row.action === "conflict") next[row.rowKey] = choice;
    }
    setConflictChoices(next);
  }

  const actionableCount = counts.create + counts.update + counts.conflict;
  const visibleRows = preview.slice(0, visibleCount);
  const remainingRows = preview.length - visibleRows.length;

  return (
    <details
      className="card"
      open={panelOpen}
      onToggle={(e) => setPanelOpen(e.currentTarget.open)}
    >
      <summary>Import tracker (CSV, XLSX, or Google Sheets)</summary>
      <p className="note">
        One-way read-only import into Jobs. Daybook never writes back to your
        sheet. Sheet text is untrusted data and is never sent to any AI. Column
        mappings are remembered on this device.
      </p>

      {android && bridge?.readGoogleSheet ? (
        <form onSubmit={(e) => void handleGoogleSheetLoad(e)} noValidate>
          <label htmlFor="gsheet-url">
            Google Sheets link or ID (read-only)
          </label>
          <input
            id="gsheet-url"
            value={sheetUrl}
            onChange={(e) => setSheetUrl(e.target.value)}
            placeholder="https://docs.google.com/spreadsheets/d/..."
            disabled={busy}
          />
          <button
            type="submit"
            disabled={!db || !jobsLoaded || busy}
          >
            Import from Google Sheets
          </button>
        </form>
      ) : (
        <p className="note">
          Direct read-only Google Sheets sign-in runs inside the Android app on
          your phone. On any device, export your tracker as CSV or XLSX and
          import it below.
        </p>
      )}

      {sheetsFallbackHint && (
        <p className="note">
          Fallback ready: choose a CSV or XLSX export below to continue
          importing without Google Sheets permission.
        </p>
      )}

      <div className="file-action">
        <label htmlFor="tracker-file-input">
          Import tracker file (CSV, TSV, or XLSX)
        </label>
        <input
          ref={fileInputRef}
          id="tracker-file-input"
          aria-label="Import tracker file"
          type="file"
          accept=".csv,.tsv,.txt,.xlsx"
          disabled={!db || !jobsLoaded || busy}
          onChange={(e) => void handleFileChange(e)}
        />
      </div>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}

      {source && mapping && activeTable && (
        <div className="preview" aria-label="Import preview">
          <h3>
            Preview: {source.title} ({activeTable.rowCount} rows)
          </h3>
          {source.sheetNames.length > 1 && (
            <label>
              Sheet tab{" "}
              <select
                aria-label="Sheet tab"
                value={source.selectedSheet}
                disabled={busy}
                onChange={(e) => void handleSheetTabChange(e.target.value)}
              >
                {source.sheetNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="inline-form">
            <p className="note">
              Detected layout: <strong>{mapping.label}</strong>
            </p>
            <label>
              Import as kind{" "}
              <select
                aria-label="Import as kind"
                value={mapping.kind}
                onChange={(e) =>
                  setMapping({
                    ...mapping,
                    kind: e.target.value as JobKind,
                  })
                }
              >
                <option value="career">Career jobs</option>
                <option value="casual">Casual jobs</option>
                <option value="phd">PhD outreach</option>
              </select>
            </label>
          </div>

          <details>
            <summary>Edit column mapping (remembered for this header)</summary>
            <div className="preview-fields">
              {activeTable.headers.map((header) => (
                <label key={header}>
                  {header}{" "}
                  <select
                    aria-label={`Map column ${header}`}
                    value={mapping.columns[header] ?? ""}
                    onChange={(e) =>
                      updateColumn(header, e.target.value as JobImportField | "")
                    }
                  >
                    {JOB_IMPORT_FIELD_OPTIONS.map((opt) => (
                      <option key={opt.label} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </details>

          <p role="status">
            {counts.create} new · {counts.update} updates ·{" "}
            {counts.unchanged} unchanged · {counts.conflict} conflicts
          </p>

          {counts.conflict > 0 && (
            <div className="preview-actions">
              <button
                type="button"
                onClick={() => setAllConflicts("keep-app")}
              >
                Keep all app edits
              </button>
              <button
                type="button"
                onClick={() => setAllConflicts("use-sheet")}
              >
                Use all sheet values
              </button>
            </div>
          )}

          {visibleRows.map((row) => (
            <article className="card" key={row.rowKey}>
              <h4>
                Row {row.rowIndex}: {row.proposed.role} ·{" "}
                {row.proposed.company} ({row.action})
              </h4>
              <p className="note">
                Raw status: {row.rawStatus || "(blank)"} · Guess:{" "}
                {row.statusGuess.stage} ({row.statusGuess.reason})
                {row.yearGuessedFields.length > 0 &&
                  ` · Year guessed for ${row.yearGuessedFields.join(", ")}`}
              </p>
              <label>
                Stage for row {row.rowIndex}{" "}
                <select
                  aria-label={`Stage for row ${row.rowIndex} ${row.proposed.company}`}
                  value={statusOverrides[row.rowKey] ?? row.statusGuess.stage}
                  onChange={(e) =>
                    setStatusOverrides((prev) => ({
                      ...prev,
                      [row.rowKey]: e.target.value as JobStage,
                    }))
                  }
                >
                  {STAGES.map((stage) => (
                    <option key={stage} value={stage}>
                      {stage}
                    </option>
                  ))}
                </select>
              </label>
              {row.action === "update" && row.changedFields.length > 0 && (
                <p className="note">
                  Will update: {row.changedFields.join(", ")}
                </p>
              )}
              {row.autoMergedAppFields.length > 0 && (
                <p className="note">
                  Keeping your app edits for:{" "}
                  {row.autoMergedAppFields.join(", ")}
                </p>
              )}
              {row.action === "conflict" && (
                <div>
                  <p role="alert">
                    Edit conflict detected. Choose which version to keep:
                  </p>
                  {row.conflictFields.map((c) => (
                    <p className="note" key={c.field}>
                      <strong>{c.field}</strong>: app “{c.appValue}” vs sheet “
                      {c.sheetValue}”
                    </p>
                  ))}
                  <label>
                    Conflict choice for row {row.rowIndex}{" "}
                    <select
                      aria-label={`Conflict choice for row ${row.rowIndex}`}
                      value={conflictChoices[row.rowKey] ?? "keep-app"}
                      onChange={(e) =>
                        setConflictChoices((prev) => ({
                          ...prev,
                          [row.rowKey]: e.target.value as ConflictChoice,
                        }))
                      }
                    >
                      <option value="keep-app">Keep app edit</option>
                      <option value="use-sheet">Use sheet value</option>
                    </select>
                  </label>
                </div>
              )}
            </article>
          ))}

          {remainingRows > 0 && (
            <button
              type="button"
              onClick={() =>
                setVisibleCount((count) => count + PREVIEW_PAGE_SIZE)
              }
            >
              Show {Math.min(PREVIEW_PAGE_SIZE, remainingRows)} more{" "}
              ({remainingRows} remaining)
            </button>
          )}

          <div className="preview-actions">
            <button
              type="button"
              className="primary"
              disabled={!db || !jobsLoaded || busy || actionableCount === 0}
              onClick={() => void commitPreview()}
            >
              Save imported rows ({actionableCount})
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setSource(null);
                setMapping(null);
                setStatusOverrides({});
                setConflictChoices({});
              }}
            >
              Cancel import
            </button>
          </div>
        </div>
      )}

      <p className="note">
        Official docs:{" "}
        <a href={SHEET_API_LINKS.authorizationClient}>
          Google AuthorizationClient
        </a>{" "}
        · <a href={SHEET_API_LINKS.sheetsApiGet}>Sheets read-only API</a>
      </p>
    </details>
  );
}
