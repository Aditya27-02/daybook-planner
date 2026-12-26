import { useEffect, useMemo, useRef, useState } from "react";
import {
  applySheetImportDecisions,
  buildHeaderSignature,
  buildSheetImportPreview,
  isSafeHttpUrl,
  isUntouchedImport,
  parseCsv,
  parseXlsxBuffer,
  suggestColumnMapping,
  type Job,
  type JobStage,
  type ParsedTable,
  type SheetMapping,
} from "@daybook/core";
import type { PhoneBridge, TrackerFile } from "./phone-bridge.js";

const STAGE_WORDS: Record<JobStage, string> = {
  saved: "Saved",
  ready: "Ready",
  applied: "Applied",
  interview: "Interview",
  offer: "Offer",
  rejected: "Rejected",
  closed: "Closed",
};

async function readTables(file: TrackerFile, saved: SheetMapping[]): Promise<Record<string, ParsedTable>> {
  const bytes = Uint8Array.from(atob(file.base64 ?? ""), (char) => char.charCodeAt(0));
  // A zip starts with PK; every xlsx is one, whatever the file is called.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return (await parseXlsxBuffer(bytes.buffer)).tables;
  if (String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-") {
    const [pdfjs, { default: workerUrl }, { tablesFromPdf }] = await Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
      import("./sheet-pdf.js"),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    const task = pdfjs.getDocument({ data: bytes });
    try {
      const tables = await tablesFromPdf(await task.promise, pdfjs, (row) => {
        const fields = Object.values(suggestColumnMapping(row, saved, 0).columns);
        return saved.some((entry) => entry.headerSignature === buildHeaderSignature(row)) || (fields.includes("company") && fields.includes("role"));
      });
      // A PDF does not say what its sheets are called.
      return Object.fromEntries(tables.map((table, i) => [i === 0 ? "Sheet" : `Sheet ${i + 1}`, { ...table, rowCount: table.rows.length }]));
    } finally {
      void task.destroy();
    }
  }
  return { [file.name]: parseCsv(new TextDecoder().decode(bytes)) };
}

const shortName = (file: { name: string }) => file.name.replace(/\.(xlsx|csv|pdf)$/i, "");
const sourceStart = (file: { name: string }) => `drive:${shortName(file)}:`;

/** Your own sheet always wins: this is a copy to look at on the phone. */
export async function jobsFromTracker(
  file: TrackerFile,
  jobs: Job[],
  saved: SheetMapping[],
  nowMs: number,
  otherFiles: { name: string }[] = [],
): Promise<{ jobs: Job[]; created: number; updated: number; removed: number }> {
  let next = jobs;
  let created = 0;
  let updated = 0;
  let removed = 0;
  let known = 0;
  const otherSources = [...new Set(jobs.map((job) => job.importSource ?? ""))].filter((source) =>
    otherFiles.some((other) => source.startsWith(sourceStart(other))),
  );
  for (const [sheet, table] of Object.entries(await readTables(file, saved))) {
    const mapping = suggestColumnMapping(table.headers, saved, nowMs);
    const fields = Object.values(mapping.columns);
    const remembered = saved.some((entry) => entry.headerSignature === buildHeaderSignature(table.headers));
    if (!remembered && !(fields.includes("company") && fields.includes("role"))) continue;
    known += 1;
    const sourceId = `${sourceStart(file)}${sheet}`;
    const preview = buildSheetImportPreview({ table, mapping, sourceId, existingJobs: next, otherSources, nowMs });
    const result = applySheetImportDecisions({
      existingJobs: next,
      preview,
      conflictChoices: Object.fromEntries(preview.map((row) => [row.rowKey, "use-sheet" as const])),
      nowMs,
    });
    next = result.jobs;
    created += result.created;
    updated += result.updated;
    // Rows you deleted go too, unless you changed them here or most of the sheet is suddenly gone.
    const keys = new Set(preview.map((row) => row.rowKey));
    const gone = next.filter((job) => job.importSource === sourceId && !keys.has(job.importKey ?? "") && isUntouchedImport(job));
    if (gone.length > 0 && gone.length <= Math.max(1, keys.size)) {
      next = next.filter((job) => !gone.includes(job));
      removed += gone.length;
    }
  }
  if (known === 0) {
    throw new Error("no columns for company and role. Use “Import tracker” below once to match the columns.");
  }
  return { jobs: next, created, updated, removed };
}

export function TrackerPanel({
  phone,
  jobs,
  ready,
  mappings,
  nowMs,
  onJobs,
  onLinked,
  onAsk,
}: {
  phone?: PhoneBridge;
  jobs: Job[];
  ready: boolean;
  mappings: SheetMapping[];
  nowMs: number;
  onJobs: (jobs: Job[]) => Promise<void>;
  onLinked: (linked: boolean) => void;
  onAsk?: (question: string) => void;
}) {
  const [files, setFiles] = useState<TrackerFile[]>([]);
  const [only, setOnly] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [stage, setStage] = useState<JobStage | "">("");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(30);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;

  async function load(read: () => Promise<{ files: TrackerFile[] }>, asked: boolean) {
    setBusy(true);
    setError("");
    try {
      const found = (await read()).files;
      setFiles(found.map(({ id, name }) => ({ id, name })));
      onLinked(found.length > 0);
      if (found.length === 0) return;
      let next = jobsRef.current;
      let created = 0;
      let updated = 0;
      let removed = 0;
      const problems: string[] = [];
      // One tracker that cannot be read does not stop the others.
      for (const file of found) {
        try {
          if (file.error || !file.base64) throw new Error(file.error ?? "it could not be opened.");
          const result = await jobsFromTracker(file, next, mappings, nowMs, found.filter((other) => other.id !== file.id));
          next = result.jobs;
          created += result.created;
          updated += result.updated;
          removed += result.removed;
        } catch (reason) {
          problems.push(`${shortName(file)}: ${reason instanceof Error ? reason.message : "it could not be read."}`);
        }
      }
      if (next !== jobsRef.current && created + updated + removed > 0) await onJobs(next);
      setMessage(
        created + updated + removed > 0
          ? `${created} new, ${updated} changed${removed ? `, ${removed} removed` : ""}.`
          : asked && problems.length === 0
            ? "Nothing changed."
            : "",
      );
      if (problems.length > 0) setError(problems.join(" "));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "The trackers could not be read. The list below is from last time.",
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (phone && ready) void load(() => phone.readTracker(), false);
    // Once, when Jobs opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, ready]);

  const inTracker = useMemo(
    () => (only ? jobs.filter((job) => job.importSource?.startsWith(sourceStart({ name: only }))) : jobs),
    [jobs, only],
  );
  const counts = useMemo(() => {
    const out = new Map<JobStage, number>();
    for (const job of inTracker) out.set(job.stage, (out.get(job.stage) ?? 0) + 1);
    return out;
  }, [inTracker]);
  const rows = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const date = (job: Job) => job.appliedAt ?? job.phdSentAt ?? "";
    return inTracker
      .filter((job) => !stage || job.stage === stage)
      .filter((job) => {
        const text = `${job.company} ${job.role} ${job.place ?? ""}`.toLowerCase();
        return words.every((word) => text.includes(word));
      })
      .sort((a, b) => date(b).localeCompare(date(a)));
  }, [inTracker, stage, search]);

  if (!phone) return null;
  return (
    <section className="phone-card" aria-label="Tracker">
      <h3>{files.length > 1 ? "Trackers" : "Tracker"}</h3>
      {files.length > 0 && (
        <ul className="tracker-files" aria-label="Linked trackers">
          {files.map((file) => (
            <li key={file.id}>
              <span>{shortName(file)}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={`Unlink ${shortName(file)}`}
                onClick={() =>
                  void phone.forgetTracker({ id: file.id }).then(() => {
                    const left = files.filter((other) => other.id !== file.id);
                    setFiles(left);
                    setOnly("");
                    setMessage("");
                    onLinked(left.length > 0);
                  })
                }
              >
                Unlink
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        {files.length > 0 && (
          <button type="button" disabled={busy} onClick={() => void load(() => phone.readTracker(), true)}>
            {busy ? "Reading…" : "Refresh"}
          </button>
        )}
        <button
          type="button"
          className={files.length > 0 ? undefined : "primary"}
          disabled={busy || !ready}
          onClick={() => void load(() => phone.pickTracker(), true)}
        >
          {files.length > 0 ? "Add another tracker" : "Choose your trackers from Drive"}
        </button>
      </div>
      {files.length > 0 && <p className="note">Read each time you open Jobs. Edit them on your PC; nothing is written back.</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {files.length > 0 && jobs.length > 0 && (
        <>
          {files.length > 1 && (
            <label>
              Show
              <select aria-label="Show tracker" value={only} onChange={(event) => { setOnly(event.target.value); setStage(""); setShown(30); }}>
                <option value="">All trackers</option>
                {files.map((file) => (
                  <option key={file.id} value={shortName(file)}>{shortName(file)}</option>
                ))}
              </select>
            </label>
          )}
          <div className="tracker-stages" role="group" aria-label="Show stage">
            <button type="button" aria-pressed={!stage} onClick={() => setStage("")}>All {inTracker.length}</button>
            {(Object.keys(STAGE_WORDS) as JobStage[])
              .filter((item) => counts.get(item))
              .map((item) => (
                <button key={item} type="button" aria-pressed={stage === item} onClick={() => setStage(item)}>
                  {STAGE_WORDS[item]} {counts.get(item)}
                </button>
              ))}
          </div>
          <label>
            Search the tracker
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
          <ul className="tracker-list">
            {rows.slice(0, shown).map((job) => (
              <li key={job.id}>
                <b>{job.company}</b>
                <span>{job.role}</span>
                <small>
                  {[
                    STAGE_WORDS[job.stage],
                    (job.appliedAt ?? job.phdSentAt) &&
                      new Date(job.appliedAt ?? job.phdSentAt!).toLocaleDateString(),
                    job.deadline && !["applied", "rejected", "closed"].includes(job.stage) && `Deadline ${new Date(`${job.deadline.slice(0, 10)}T12:00`).toLocaleDateString()}`,
                    job.place,
                    job.interviewAt && `Interview ${new Date(job.interviewAt).toLocaleString()}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  {job.link && isSafeHttpUrl(job.link) && (
                    <>
                      {" · "}
                      <a href={job.link} target="_blank" rel="noreferrer">Open</a>
                    </>
                  )}
                </small>
                {onAsk && !["rejected", "closed"].includes(job.stage) && (
                  <button
                    type="button"
                    aria-label={`Ask AI about ${job.role} at ${job.company}`}
                    onClick={() =>
                      onAsk(
                        job.stage === "interview" || job.stage === "offer"
                          ? `Prepare me for the interview: ${job.role} at ${job.company}. Which questions will they ask and what should I say?`
                          : job.stage === "applied"
                            ? `Write a short, polite follow-up for my application: ${job.role} at ${job.company}`
                            : `What should I stress in my application: ${job.role} at ${job.company}?`,
                      )
                    }
                  >
                    {job.stage === "interview" ? "Prepare" : job.stage === "applied" ? "Follow-up text" : "Ask AI"}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {rows.length === 0 && <p>Nothing matches.</p>}
          {rows.length > shown && (
            <button type="button" onClick={() => setShown((count) => count + 50)}>
              Show more ({rows.length - shown})
            </button>
          )}
        </>
      )}
    </section>
  );
}
