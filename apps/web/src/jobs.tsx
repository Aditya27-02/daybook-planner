import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  changeJobStage,
  computeJobStats,
  detectJobDuplicate,
  isSafeHttpUrl,
  makeTask,
  parseJobText,
  parseValidDateMs,
  type Event,
  type Job,
  type JobKind,
  type JobStage,
  type SheetMapping,
  type Task,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";
import type { PhoneBridge } from "./phone-bridge.js";
import { TrackerPanel } from "./tracker-panel.js";
import { SheetImportPanel } from "./sheet-import-panel.js";
import {
  loadJobs,
  saveJobs,
  saveJobWithSideEffects,
  saveSettings,
  type DaybookSettings,
} from "./storage.js";

const kinds: JobKind[] = ["career", "casual", "phd"];
const stages: JobStage[] = [
  "saved",
  "ready",
  "applied",
  "interview",
  "offer",
  "rejected",
  "closed",
];
const defaultGoals: Record<JobKind, number> = {
  career: 5,
  casual: 2,
  phd: 3,
};
const defaultHours: Record<JobKind, { start: number; end: number }> = {
  career: { start: 9, end: 12 },
  casual: { start: 9, end: 12 },
  phd: { start: 9, end: 12 },
};

function clampInt(value: string, fallback: number, min: number, max: number) {
  if (!value.trim()) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function parseInterviewDate(raw: string): number | null {
  return parseValidDateMs(raw);
}

function isValidHours(hours: { start: number; end: number }): boolean {
  return (
    Number.isInteger(hours.start) &&
    Number.isInteger(hours.end) &&
    hours.start >= 0 &&
    hours.start <= 23 &&
    hours.end >= 1 &&
    hours.end <= 24 &&
    hours.end > hours.start
  );
}

function localDateIso(ms: number): string {
  const date = new Date(ms);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toLocalDateInput(value?: string): string {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? localDateIso(parsed) : value.slice(0, 10);
}

function formatDateOnly(value?: string): string {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString();
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString() : value;
}

function joinMeta(parts: (string | false | undefined)[]): string {
  return parts.filter(Boolean).join(" · ");
}

type Props = {
  db: IDBDatabase | null;
  tasks: Task[];
  events: Event[];
  settings: DaybookSettings;
  nowMs?: number;
  bridge?: DaybookNativeBridge;
  phone?: PhoneBridge;
  /** Hands a question about one application to the chat. */
  onAsk?: (question: string) => void;
  onTasks: (items: Task[]) => void;
  onEvents: (items: Event[]) => void;
  onSettings: (next: DaybookSettings) => void;
};

type FormDraft = {
  text: string;
  company: string;
  role: string;
  place: string;
  deadline: string;
  salary: string;
  source: string;
  notes: string;
  fit: Job["fit"];
  fitReasons: string;
  gaps: string;
  language: string;
  howToApply: string;
  contact: string;
  documents: string;
  appliedAt: string;
  result: string;
  resultDate: string;
  nextStep: string;
  institution: string;
  topics: string;
  phdSentAt: string;
  phdReply: string;
  phdFollowUpDays: number;
  followUpDays: number;
};

const emptyDraft: FormDraft = {
  text: "",
  company: "",
  role: "",
  place: "",
  deadline: "",
  salary: "",
  source: "",
  notes: "",
  fit: undefined,
  fitReasons: "",
  gaps: "",
  language: "",
  howToApply: "",
  contact: "",
  documents: "",
  appliedAt: "",
  result: "",
  resultDate: "",
  nextStep: "",
  institution: "",
  topics: "",
  phdSentAt: "",
  phdReply: "",
  phdFollowUpDays: 14,
  followUpDays: 7,
};

function draftFromJob(job: Job): FormDraft {
  return {
    text: "",
    company: job.company,
    role: job.role,
    place: job.place ?? "",
    deadline: toLocalDateInput(job.deadline),
    salary: job.salary ?? "",
    source: job.source ?? "",
    notes: job.notes ?? "",
    fit: job.fit,
    fitReasons: job.fitReasons ?? "",
    gaps: job.gaps ?? "",
    language: job.language ?? "",
    howToApply: job.howToApply ?? "",
    contact: job.contact ?? "",
    documents: job.documents ?? "",
    appliedAt: toLocalDateInput(job.appliedAt),
    result: job.result ?? "",
    resultDate: toLocalDateInput(job.resultDate),
    nextStep: job.nextStep ?? "",
    institution: job.institution ?? "",
    topics: job.topics ?? "",
    phdSentAt: toLocalDateInput(job.phdSentAt),
    phdReply: job.phdReply ?? "",
    phdFollowUpDays: job.phdFollowUpDays ?? 14,
    followUpDays: job.followUpDays ?? 7,
  };
}

export function JobsScreen({
  db,
  tasks,
  events,
  settings,
  nowMs,
  bridge,
  phone,
  onAsk,
  onTasks,
  onEvents,
  onSettings,
}: Props) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsLoaded, setJobsLoaded] = useState(false);
  const [kind, setKind] = useState<JobKind>("career");
  const [draft, setDraft] = useState<FormDraft>({ ...emptyDraft });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [goal, setGoal] = useState<Record<JobKind, number>>({
    ...defaultGoals,
    ...settings.applicationGoals,
  });
  const [bestHours, setBestHours] = useState<
    Record<JobKind, { start: number; end: number }>
  >({
    career: settings.bestApplicationHours?.career ?? { ...defaultHours.career },
    casual: settings.bestApplicationHours?.casual ?? { ...defaultHours.casual },
    phd: settings.bestApplicationHours?.phd ?? { ...defaultHours.phd },
  });
  const [saving, setSaving] = useState(false);
  const [linked, setLinked] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [undoRejected, setUndoRejected] = useState<Job | null>(null);

  const lastSavedSettingsRef = useRef(settings);
  const supersededSettingsRef = useRef(new WeakSet<DaybookSettings>());
  const pendingSettingsWritesRef = useRef(0);
  const prevGoalsPropRef = useRef(settings.applicationGoals);
  const goalSeqRef = useRef<Record<JobKind, number>>({
    career: 0,
    casual: 0,
    phd: 0,
  });
  const goalSyncedSeqRef = useRef<Record<JobKind, number>>({
    career: 0,
    casual: 0,
    phd: 0,
  });
  const prevBestHoursPropRef = useRef(settings.bestApplicationHours);
  const bestHoursSeqRef = useRef<Record<JobKind, number>>({
    career: 0,
    casual: 0,
    phd: 0,
  });
  const bestHoursSyncedSeqRef = useRef<Record<JobKind, number>>({
    career: 0,
    casual: 0,
    phd: 0,
  });
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const touchedFieldsRef = useRef(new Set<keyof FormDraft>());

  useEffect(() => {
    if (
      pendingSettingsWritesRef.current > 0 ||
      supersededSettingsRef.current.has(settings)
    ) {
      return;
    }
    lastSavedSettingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    if (!db) return;
    let active = true;
    setJobsLoaded(false);
    void loadJobs(db)
      .then((loaded) => {
        if (active) {
          setJobs(loaded);
          setJobsLoaded(true);
        }
      })
      .catch(() => {
        if (active) setError("Could not load saved jobs.");
      });
    return () => {
      active = false;
    };
  }, [db]);

  useEffect(() => {
    const prev = prevGoalsPropRef.current;
    const next = settings.applicationGoals;
    prevGoalsPropRef.current = next;
    if (!next) return;
    setGoal((current) => {
      const updated = { ...current };
      let changed = false;
      for (const k of kinds) {
        if (goalSyncedSeqRef.current[k] < goalSeqRef.current[k]) continue;
        const nextVal = next[k];
        if (nextVal !== undefined && nextVal !== prev?.[k]) {
          updated[k] = nextVal;
          changed = true;
        }
      }
      return changed ? updated : current;
    });
  }, [settings.applicationGoals]);

  useEffect(() => {
    const prev = prevBestHoursPropRef.current;
    const next = settings.bestApplicationHours;
    prevBestHoursPropRef.current = next;
    if (!next) return;
    setBestHours((current) => {
      const updated = { ...current };
      let changed = false;
      for (const k of kinds) {
        if (bestHoursSyncedSeqRef.current[k] < bestHoursSeqRef.current[k]) {
          continue;
        }
        const prevVal = prev?.[k];
        const nextVal = next[k];
        if (
          nextVal &&
          (nextVal.start !== prevVal?.start || nextVal.end !== prevVal?.end)
        ) {
          updated[k] = nextVal;
          changed = true;
        }
      }
      return changed ? updated : current;
    });
  }, [settings.bestApplicationHours]);

  const currentNowMs = nowMs ?? Date.now();
  const duplicate = useMemo(
    () =>
      editingId ? undefined : detectJobDuplicate(jobs, draft.company, draft.role),
    [jobs, draft.company, draft.role, editingId],
  );
  const stats = useMemo(
    () => computeJobStats(jobs, kind, currentNowMs),
    [jobs, kind, currentNowMs],
  );

  async function persistSettingsUpdate(
    updater: (current: DaybookSettings) => DaybookSettings,
    callbacks?: {
      onSuccess?: () => void;
      onFailure?: (saved: DaybookSettings) => void;
    },
  ) {
    if (!db) return;
    pendingSettingsWritesRef.current += 1;
    persistQueueRef.current = persistQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        const next = updater(lastSavedSettingsRef.current);
        try {
          await saveSettings(db, next);
          supersededSettingsRef.current.add(lastSavedSettingsRef.current);
          lastSavedSettingsRef.current = next;
          callbacks?.onSuccess?.();
          onSettings(next);
          setError((prev) =>
            prev === "Could not save job search settings on this device."
              ? ""
              : prev,
          );
        } catch {
          callbacks?.onFailure?.(lastSavedSettingsRef.current);
          setError("Could not save job search settings on this device.");
        } finally {
          pendingSettingsWritesRef.current = Math.max(
            0,
            pendingSettingsWritesRef.current - 1,
          );
        }
      });
    await persistQueueRef.current;
  }

  function updateField<K extends keyof FormDraft>(
    key: K,
    value: FormDraft[K],
    manual = true,
  ) {
    if (manual) touchedFieldsRef.current.add(key);
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function handlePasteChange(value: string) {
    const parsed = parseJobText(value);
    const touched = touchedFieldsRef.current;
    setDraft((current) => ({
      ...current,
      text: value,
      company: touched.has("company") ? current.company : parsed.company,
      role: touched.has("role") ? current.role : parsed.role,
      place: touched.has("place") ? current.place : (parsed.place ?? ""),
      salary: touched.has("salary") ? current.salary : (parsed.salary ?? ""),
      deadline: touched.has("deadline")
        ? current.deadline
        : (parsed.deadline ?? ""),
      source: touched.has("source") ? current.source : (parsed.source ?? ""),
    }));
  }

  function resetForm() {
    setDraft({ ...emptyDraft });
    setEditingId(null);
    touchedFieldsRef.current.clear();
  }

  function updateGoal(raw: string) {
    if (!db) return;
    const targetKind = kind;
    const value = clampInt(raw, goal[targetKind], 0, 100);
    const seq = ++goalSeqRef.current[targetKind];
    setGoal((current) => ({ ...current, [targetKind]: value }));
    void persistSettingsUpdate(
      (current) => ({
        ...current,
        applicationGoals: {
          ...current.applicationGoals,
          [targetKind]: value,
        },
      }),
      {
        onSuccess() {
          goalSyncedSeqRef.current[targetKind] = Math.max(
            goalSyncedSeqRef.current[targetKind],
            seq,
          );
        },
        onFailure(saved) {
          if (goalSeqRef.current[targetKind] !== seq) return;
          goalSyncedSeqRef.current[targetKind] = seq;
          const fallback =
            saved.applicationGoals?.[targetKind] ?? defaultGoals[targetKind];
          setGoal((current) => ({ ...current, [targetKind]: fallback }));
        },
      },
    );
  }

  function updateBestHours(edge: "start" | "end", raw: string) {
    if (!db) return;
    const targetKind = kind;
    const value =
      edge === "start"
        ? clampInt(raw, bestHours[targetKind].start, 0, 23)
        : clampInt(raw, bestHours[targetKind].end, 1, 24);
    const nextRange = { ...bestHours[targetKind], [edge]: value };
    const seq = ++bestHoursSeqRef.current[targetKind];
    setBestHours((current) => ({ ...current, [targetKind]: nextRange }));
    if (isValidHours(nextRange)) {
      setError((prev) =>
        prev === "Best hours must end after they start." ? "" : prev,
      );
      void persistSettingsUpdate(
        (current) => ({
          ...current,
          bestApplicationHours: {
            ...current.bestApplicationHours,
            [targetKind]: nextRange,
          },
        }),
        {
          onSuccess() {
            bestHoursSyncedSeqRef.current[targetKind] = Math.max(
              bestHoursSyncedSeqRef.current[targetKind],
              seq,
            );
          },
          onFailure(saved) {
            if (bestHoursSeqRef.current[targetKind] !== seq) return;
            bestHoursSyncedSeqRef.current[targetKind] = seq;
            const fallback =
              saved.bestApplicationHours?.[targetKind] ??
              defaultHours[targetKind];
            setBestHours((current) => ({
              ...current,
              [targetKind]: fallback,
            }));
          },
        },
      );
    }
  }

  async function persistJobsOnly(next: Job[]) {
    if (!db || !jobsLoaded) {
      setError("Local storage is still opening.");
      return false;
    }
    setSaving(true);
    try {
      await saveJobs(db, next);
      setJobs(next);
      setError("");
      return true;
    } catch {
      setError("Could not save this job. Your current entry is still here.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function submitJob(event: FormEvent) {
    event.preventDefault();
    if (!db || !jobsLoaded) {
      setError("Local storage is still opening.");
      return;
    }
    const parsed = parseJobText(draft.text);
    const org = draft.company.trim() || parsed.company;
    const title = draft.role.trim() || parsed.role;
    if (!org || !title) {
      setError("Add a company or institution and a role or outreach title.");
      return;
    }
    const existing = editingId
      ? jobs.find((item) => item.id === editingId)
      : undefined;
    if (!existing) {
      const match = detectJobDuplicate(jobs, org, title);
      if (
        match &&
        !window.confirm(
          `A matching job already exists (${match.stage}). Add another anyway?`,
        )
      ) {
        return;
      }
    }
    const stamp = new Date(currentNowMs).toISOString();
    const touched = touchedFieldsRef.current;
    const trimmedNotes =
      draft.notes.trim() || (touched.has("notes") ? undefined : parsed.notes) ||
      undefined;
    const place =
      draft.place.trim() || (touched.has("place") ? undefined : parsed.place) ||
      undefined;
    const salary =
      draft.salary.trim() ||
      (touched.has("salary") ? undefined : parsed.salary) ||
      undefined;
    const source =
      draft.source.trim() ||
      (touched.has("source") ? undefined : parsed.source) ||
      undefined;
    const deadline =
      draft.deadline ||
      (touched.has("deadline") ? undefined : parsed.deadline) ||
      undefined;
    const link = existing?.link ?? parsed.link;
    const safeLink = link && isSafeHttpUrl(link) ? link : undefined;
    const existingAppliedDate = toLocalDateInput(existing?.appliedAt);
    const appliedAt =
      draft.appliedAt && draft.appliedAt === existingAppliedDate
        ? existing?.appliedAt
        : draft.appliedAt ||
          (touched.has("appliedAt") ? undefined : existing?.appliedAt);
    const existingPhdSentDate = toLocalDateInput(existing?.phdSentAt);
    const phdSentAt =
      draft.phdSentAt && draft.phdSentAt === existingPhdSentDate
        ? existing?.phdSentAt
        : draft.phdSentAt ||
          (touched.has("phdSentAt") ? undefined : existing?.phdSentAt);
    const nextJob: Job = {
      ...(existing ?? {
        id: crypto.randomUUID(),
        kind,
        stage: "saved" as JobStage,
        history: [{ stage: "saved" as JobStage, at: stamp }],
      }),
      company: org,
      role: title,
      place,
      deadline,
      salary,
      source,
      notes: trimmedNotes,
      link: safeLink,
      fit: draft.fit,
      fitReasons: draft.fitReasons.trim() || undefined,
      gaps: draft.gaps.trim() || undefined,
      language: draft.language.trim() || undefined,
      howToApply: draft.howToApply.trim() || undefined,
      contact: draft.contact.trim() || undefined,
      documents: draft.documents.trim() || undefined,
      result: draft.result.trim() || undefined,
      resultDate: draft.resultDate || undefined,
      nextStep: draft.nextStep.trim() || undefined,
      ...((existing?.kind ?? kind) === "phd"
        ? {
            institution: draft.institution.trim() || undefined,
            topics: draft.topics.trim() || undefined,
            phdSentAt,
            phdReply: draft.phdReply.trim() || undefined,
            phdFollowUpDays: Math.max(1, Math.min(90, draft.phdFollowUpDays)),
          }
        : {
            appliedAt,
            followUpDays: Math.max(1, Math.min(90, draft.followUpDays)),
          }),
    };
    const nextJobs = existing
      ? jobs.map((item) => (item.id === existing.id ? nextJob : item))
      : [nextJob, ...jobs];
    if (!(await persistJobsOnly(nextJobs))) return;
    if (existing && undoRejected?.id === existing.id) {
      setUndoRejected(null);
    }
    resetForm();
    setMessage(
      existing
        ? "Job details updated."
        : "Job saved. Check extracted fields before relying on them.",
    );
  }

  async function stage(job: Job, nextStage: JobStage) {
    if (!db || !jobsLoaded) {
      setError("Local storage is still opening.");
      return;
    }
    const stamp = new Date(currentNowMs).toISOString();
    const updated = changeJobStage(job, nextStage, stamp);
    let nextTasks: Task[] | undefined;
    let nextEvents: Event[] | undefined;

    if (nextStage === "applied") {
      const alreadyApplied = job.history.some(
        (entry) => entry.stage === "applied",
      );
      if (!alreadyApplied) {
        updated.appliedAt = job.appliedAt || stamp;
        const days =
          job.kind === "phd"
            ? (job.phdFollowUpDays ?? 14)
            : (job.followUpDays ?? 7);
        const followAt = new Date(currentNowMs + days * 86400000).toISOString();
        updated.followUpAt = followAt;
        if (job.kind === "phd") {
          updated.phdSentAt = job.phdSentAt || localDateIso(currentNowMs);
        }
        const follow = makeTask(`Follow up: ${job.role} at ${job.company}`, 15);
        follow.deadline = followAt;
        follow.priority = 3;
        nextTasks = [follow, ...tasks];
      }
    }

    if (nextStage === "interview") {
      const at = window.prompt(
        "Interview date and time (for example 2027-01-08T14:00)",
      );
      if (at === null) {
        setError("");
        return;
      }
      const parsedAt = parseInterviewDate(at);
      if (parsedAt === null) {
        setError(
          "Enter a valid interview date and time to create the fixed event.",
        );
        return;
      }
      const start = new Date(parsedAt).toISOString();
      const end = new Date(parsedAt + 3600000).toISOString();
      updated.interviewAt = start;
      const interviewEvent: Event = {
        id: crypto.randomUUID(),
        kind: "event",
        title: `${job.role} interview · ${job.company}`,
        start,
        end,
        locked: true,
        createdAt: stamp,
      };
      const prep = makeTask(
        `Prepare for ${job.role} interview at ${job.company}`,
        45,
      );
      prep.deadline = start;
      prep.priority = 4;
      nextEvents = [interviewEvent, ...events];
      nextTasks = [prep, ...tasks];
    }

    const nextJobs = jobs.map((item) => (item.id === job.id ? updated : item));
    setSaving(true);
    try {
      await saveJobWithSideEffects(db, {
        jobs: nextJobs,
        ...(nextTasks ? { tasks: nextTasks } : {}),
        ...(nextEvents ? { events: nextEvents } : {}),
      });
      setJobs(nextJobs);
      if (nextTasks) onTasks(nextTasks);
      if (nextEvents) onEvents(nextEvents);
      setError("");
      if (nextStage === "rejected") setUndoRejected(job);
      else if (undoRejected?.id === job.id) setUndoRejected(null);
      setMessage(
        nextStage === "rejected"
          ? "Recorded. A rejection is one outcome, not a measure of your worth."
          : `Moved to ${nextStage}.`,
      );
    } catch {
      setError(
        "Could not save the stage change and its related items. " +
          "Nothing was changed.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function remove(job: Job) {
    if (!window.confirm(`Delete ${job.role} at ${job.company}?`)) return;
    if (await persistJobsOnly(jobs.filter((item) => item.id !== job.id))) {
      if (editingId === job.id) resetForm();
      if (undoRejected?.id === job.id) setUndoRejected(null);
      setMessage("Job deleted.");
    }
  }

  async function planGoal() {
    if (!isValidHours(bestHours[kind])) {
      setError("Best hours must end after they start.");
      return;
    }
    const remaining = Math.max(0, goal[kind] - stats.appliedThisWeek);
    if (!remaining) {
      setError("");
      setMessage("This week's goal is already met.");
      return;
    }
    if (!db || !jobsLoaded) {
      setError("Local storage is still opening.");
      return;
    }
    const prefix =
      kind === "phd"
        ? "PhD outreach"
        : kind === "casual"
          ? "Casual job"
          : "Job application";
    const blocks = Array.from({ length: remaining }, (_, i) => {
      const task = makeTask(`${prefix} block ${i + 1}`, 30);
      task.priority = 3;
      task.preferredHours = { ...bestHours[kind] };
      return task;
    });
    const nextTasks = [...blocks, ...tasks];
    setSaving(true);
    try {
      await saveJobWithSideEffects(db, { jobs, tasks: nextTasks });
      onTasks(nextTasks);
      setError("");
      setMessage(
        `${remaining} focused ${remaining === 1 ? "block" : "blocks"} added ` +
          "to your planner. Sleep-aware planning will shorten today's " +
          "capacity after short sleep.",
      );
    } catch {
      setError("Could not add application blocks to the planner.");
    } finally {
      setSaving(false);
    }
  }

  async function undoRejection() {
    if (!undoRejected) return;
    const previous = undoRejected;
    const current = jobs.find((item) => item.id === previous.id);
    if (!current || current.stage !== "rejected") {
      setUndoRejected(null);
      return;
    }
    const nextJobs = jobs.map((item) =>
      item.id === previous.id ? previous : item,
    );
    if (await persistJobsOnly(nextJobs)) {
      setUndoRejected(null);
      setMessage("Rejection undone.");
    }
  }

  async function handleCommitImport(
    nextJobs: Job[],
    savedMapping: SheetMapping,
    summary: string,
  ): Promise<boolean> {
    if (!db || !jobsLoaded) {
      setError("Local storage is still opening.");
      return false;
    }
    setSaving(true);
    try {
      await saveJobs(db, nextJobs);
      setError((prev) =>
        prev === "Could not save this job. Your current entry is still here." ||
        prev === "Local storage is still opening."
          ? ""
          : prev,
      );
      await persistSettingsUpdate((current) => {
        const existing = current.sheetMappings ?? [];
        const filtered = existing.filter(
          (m) => m.headerSignature !== savedMapping.headerSignature,
        );
        return {
          ...current,
          sheetMappings: [savedMapping, ...filtered].slice(0, 50),
        };
      });
      setJobs(nextJobs);
      setMessage(summary);
      return true;
    } catch {
      setError("Could not save this job. Your current entry is still here.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  const editingJob = editingId
    ? jobs.find((item) => item.id === editingId)
    : undefined;
  const activeKind = editingJob?.kind ?? kind;
  // Fields that were filled in are never hidden.
  const [moreOpen, setMoreOpen] = useState(false);
  const detailsFilled = [draft.salary, draft.source, draft.fit, draft.fitReasons, draft.gaps, draft.language, draft.howToApply, draft.contact, draft.documents, draft.nextStep, draft.result, draft.resultDate].some(Boolean);
  useEffect(() => {
    if (detailsFilled) setMoreOpen(true);
  }, [detailsFilled]);

  return (
    <section aria-label="Job search">
      <h2>Job search</h2>
      <p className="note">
        Track career roles, casual work and PhD outreach. Daybook never visits
        job sites or submits applications.
      </p>
      <TrackerPanel
        onAsk={onAsk}
        phone={phone}
        jobs={jobs}
        ready={Boolean(db) && jobsLoaded}
        mappings={settings.sheetMappings ?? []}
        nowMs={currentNowMs}
        onLinked={setLinked}
        onJobs={async (next) => {
          await saveJobs(db!, next);
          setJobs(next);
        }}
      />
      <details key={linked ? "linked" : "own"} open={!linked} className="jobs-more">
        <summary>Add and edit jobs, goals, import</summary>
      <div className="inline-form">
        <label>
          Kind{" "}
          <select
            value={kind}
            onChange={(e) => {
              const nextKind = e.target.value as JobKind;
              setKind(nextKind);
              if (editingId) resetForm();
              if (isValidHours(bestHours[nextKind])) {
                setError((prev) =>
                  prev === "Best hours must end after they start." ? "" : prev,
                );
              }
            }}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {k === "phd"
                  ? "PhD outreach"
                  : k === "casual"
                    ? "Casual jobs"
                    : "Career jobs"}
              </option>
            ))}
          </select>
        </label>
        <label>
          Weekly application goal{" "}
          <input
            aria-label="Weekly application goal"
            type="number"
            min="0"
            max="100"
            disabled={!db}
            value={goal[kind]}
            onChange={(e) => updateGoal(e.target.value)}
          />
        </label>
      </div>
      <div className="inline-form">
        <label>
          Best hours start{" "}
          <input
            aria-label="Best hours start"
            type="number"
            min="0"
            max="23"
            disabled={!db}
            value={bestHours[kind].start}
            onChange={(e) => updateBestHours("start", e.target.value)}
          />
        </label>
        <label>
          Best hours end{" "}
          <input
            aria-label="Best hours end"
            type="number"
            min="1"
            max="24"
            disabled={!db}
            value={bestHours[kind].end}
            onChange={(e) => updateBestHours("end", e.target.value)}
          />
        </label>
      </div>
      <progress className="goal" aria-label="Applications this week" value={Math.min(stats.appliedThisWeek, goal[kind])} max={Math.max(1, goal[kind])} />
      <p role="status">
        This week: {stats.appliedThisWeek} of {goal[kind]} applications ·{" "}
        {stats.waiting} waiting · {stats.replies} replies · {stats.interviews}{" "}
        interviews/offers
      </p>
      <button
        type="button"
        disabled={!db || !jobsLoaded || saving}
        onClick={() => void planGoal()}
      >
        Add remaining goal blocks to planner
      </button>
      <SheetImportPanel
        db={db}
        jobsLoaded={jobsLoaded}
        jobs={jobs}
        savedMappings={settings.sheetMappings ?? []}
        bridge={bridge}
        nowMs={currentNowMs}
        onCommitImport={handleCommitImport}
      />
      <form onSubmit={(e) => void submitJob(e)} noValidate>
        <label htmlFor="job-text">Paste job text or a link</label>
        <textarea
          id="job-text"
          value={draft.text}
          onChange={(e) => handlePasteChange(e.target.value)}
          rows={4}
          placeholder={
            "Company: Example\nRole: Research assistant\nLocation: Berlin"
          }
        />
        <label htmlFor="job-company">Company or institution</label>
        <input
          id="job-company"
          value={draft.company}
          onChange={(e) => updateField("company", e.target.value)}
        />
        <label htmlFor="job-role">Role or outreach title</label>
        <input
          id="job-role"
          value={draft.role}
          onChange={(e) => updateField("role", e.target.value)}
        />
        <label htmlFor="job-place">Location or place</label>
        <input
          id="job-place"
          value={draft.place}
          onChange={(e) => updateField("place", e.target.value)}
        />
        <label htmlFor="job-deadline">Application deadline</label>
        <input
          id="job-deadline"
          type="date"
          value={draft.deadline}
          onChange={(e) => updateField("deadline", e.target.value)}
        />
        <label htmlFor="job-notes">Notes, next step, or PhD topics</label>
        <textarea
          id="job-notes"
          value={draft.notes}
          onChange={(e) => updateField("notes", e.target.value)}
          rows={2}
        />
        <details className="fold" open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
          <summary>More details</summary>
        <label htmlFor="job-salary">Salary as stated</label>
        <input
          id="job-salary"
          value={draft.salary}
          onChange={(e) => updateField("salary", e.target.value)}
        />
        <label htmlFor="job-source">Source</label>
        <input
          id="job-source"
          value={draft.source}
          onChange={(e) => updateField("source", e.target.value)}
        />
        <label htmlFor="job-fit">Fit</label>
        <select
          id="job-fit"
          value={draft.fit ?? ""}
          onChange={(e) =>
            updateField("fit", (e.target.value || undefined) as Job["fit"])
          }
        >
          <option value="">Not assessed</option>
          <option value="strong">Strong</option>
          <option value="good">Good</option>
          <option value="stretch">Stretch</option>
        </select>
        <label htmlFor="job-fit-reasons">Fit reasons</label>
        <input
          id="job-fit-reasons"
          value={draft.fitReasons}
          onChange={(e) => updateField("fitReasons", e.target.value)}
        />
        <label htmlFor="job-gaps">Gaps to address</label>
        <input
          id="job-gaps"
          value={draft.gaps}
          onChange={(e) => updateField("gaps", e.target.value)}
        />
        <label htmlFor="job-language">Language needed</label>
        <input
          id="job-language"
          value={draft.language}
          onChange={(e) => updateField("language", e.target.value)}
        />
        <label htmlFor="job-how">How to apply</label>
        <input
          id="job-how"
          value={draft.howToApply}
          onChange={(e) => updateField("howToApply", e.target.value)}
        />
        <label htmlFor="job-contact">Contact</label>
        <input
          id="job-contact"
          value={draft.contact}
          onChange={(e) => updateField("contact", e.target.value)}
        />
        <label htmlFor="job-documents">Documents to send</label>
        <input
          id="job-documents"
          value={draft.documents}
          onChange={(e) => updateField("documents", e.target.value)}
        />
        <label htmlFor="job-next">Next step</label>
        <input
          id="job-next"
          value={draft.nextStep}
          onChange={(e) => updateField("nextStep", e.target.value)}
        />
        <label htmlFor="job-result">Result</label>
        <input
          id="job-result"
          value={draft.result}
          onChange={(e) => updateField("result", e.target.value)}
        />
        <label htmlFor="job-result-date">Result date</label>
        <input
          id="job-result-date"
          type="date"
          value={draft.resultDate}
          onChange={(e) => updateField("resultDate", e.target.value)}
        />
        </details>
        {activeKind !== "phd" && (
          <>
            <label htmlFor="job-applied-at">Applied date</label>
            <input
              id="job-applied-at"
              type="date"
              value={draft.appliedAt}
              onChange={(e) => updateField("appliedAt", e.target.value)}
            />
            <label htmlFor="job-followup-days">Follow-up after (days)</label>
            <input
              id="job-followup-days"
              type="number"
              min="1"
              max="90"
              value={draft.followUpDays}
              onChange={(e) =>
                updateField(
                  "followUpDays",
                  clampInt(e.target.value, draft.followUpDays, 1, 90),
                )
              }
            />
          </>
        )}
        {activeKind === "phd" && (
          <>
            <label htmlFor="job-institution">Institution</label>
            <input
              id="job-institution"
              value={draft.institution}
              onChange={(e) => updateField("institution", e.target.value)}
            />
            <label htmlFor="job-topics">Research topics</label>
            <input
              id="job-topics"
              value={draft.topics}
              onChange={(e) => updateField("topics", e.target.value)}
            />
            <label htmlFor="job-phd-sent">Sent date</label>
            <input
              id="job-phd-sent"
              type="date"
              value={draft.phdSentAt}
              onChange={(e) => updateField("phdSentAt", e.target.value)}
            />
            <label htmlFor="job-phd-reply">Reply received</label>
            <input
              id="job-phd-reply"
              value={draft.phdReply}
              onChange={(e) => updateField("phdReply", e.target.value)}
            />
            <label htmlFor="job-phd-days">One follow-up after (days)</label>
            <input
              id="job-phd-days"
              type="number"
              min="1"
              max="90"
              value={draft.phdFollowUpDays}
              onChange={(e) =>
                updateField(
                  "phdFollowUpDays",
                  clampInt(e.target.value, draft.phdFollowUpDays, 1, 90),
                )
              }
            />
          </>
        )}
        {duplicate && (
          <p role="alert">
            Possible duplicate: {duplicate.role} at {duplicate.company} (
            {duplicate.stage}). You will be asked before adding.
          </p>
        )}
        <div className="preview-actions">
          <button
            className="primary"
            type="submit"
            disabled={!db || !jobsLoaded || saving}
          >
            {editingJob ? "Save job changes" : "Save job"}
          </button>
          {editingJob && (
            <button type="button" onClick={resetForm}>
              Cancel edit
            </button>
          )}
        </div>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {undoRejected && (
        <button
          type="button"
          disabled={!db || !jobsLoaded || saving}
          onClick={() => void undoRejection()}
        >
          Undo rejection
        </button>
      )}
      <h3>Ready to submit first</h3>
      {jobs
        .filter((item) => item.kind === kind)
        .sort(
          (a, b) => Number(b.stage === "ready") - Number(a.stage === "ready"),
        )
        .map((job) => (
          <article className="card" key={job.id}>
            <h3>
              {job.role} · {job.company}
            </h3>
            {joinMeta([
              job.place,
              job.salary,
              job.deadline && `Deadline: ${formatDateOnly(job.deadline)}`,
              job.source && `Source: ${job.source}`,
            ]) && (
              <p>
                {joinMeta([
                  job.place,
                  job.salary,
                  job.deadline && `Deadline: ${formatDateOnly(job.deadline)}`,
                  job.source && `Source: ${job.source}`,
                ])}
              </p>
            )}
            {joinMeta([
              job.fit && `Fit: ${job.fit}`,
              job.fitReasons && `Why: ${job.fitReasons}`,
              job.gaps && `Gaps: ${job.gaps}`,
            ]) && (
              <p>
                {joinMeta([
                  job.fit && `Fit: ${job.fit}`,
                  job.fitReasons && `Why: ${job.fitReasons}`,
                  job.gaps && `Gaps: ${job.gaps}`,
                ])}
              </p>
            )}
            {joinMeta([
              job.language && `Language: ${job.language}`,
              job.howToApply && `Apply via: ${job.howToApply}`,
              job.contact && `Contact: ${job.contact}`,
              job.documents && `Docs: ${job.documents}`,
            ]) && (
              <p>
                {joinMeta([
                  job.language && `Language: ${job.language}`,
                  job.howToApply && `Apply via: ${job.howToApply}`,
                  job.contact && `Contact: ${job.contact}`,
                  job.documents && `Docs: ${job.documents}`,
                ])}
              </p>
            )}
            {joinMeta([
              job.institution && `Institution: ${job.institution}`,
              job.topics && `Topics: ${job.topics}`,
              job.phdSentAt && `Sent: ${formatDateOnly(job.phdSentAt)}`,
              job.phdReply && `Reply: ${job.phdReply}`,
            ]) && (
              <p>
                {joinMeta([
                  job.institution && `Institution: ${job.institution}`,
                  job.topics && `Topics: ${job.topics}`,
                  job.phdSentAt && `Sent: ${formatDateOnly(job.phdSentAt)}`,
                  job.phdReply && `Reply: ${job.phdReply}`,
                ])}
              </p>
            )}
            {joinMeta([
              job.appliedAt && `Applied: ${formatDateOnly(job.appliedAt)}`,
              job.followUpAt && `Follow-up: ${formatDateOnly(job.followUpAt)}`,
              job.interviewAt &&
                `Interview: ${new Date(job.interviewAt).toLocaleString()}`,
              job.result && `Result: ${job.result}`,
              job.resultDate &&
                `Result date: ${formatDateOnly(job.resultDate)}`,
              job.nextStep && `Next: ${job.nextStep}`,
            ]) && (
              <p>
                {joinMeta([
                  job.appliedAt && `Applied: ${formatDateOnly(job.appliedAt)}`,
                  job.followUpAt &&
                    `Follow-up: ${formatDateOnly(job.followUpAt)}`,
                  job.interviewAt &&
                    `Interview: ${new Date(job.interviewAt).toLocaleString()}`,
                  job.result && `Result: ${job.result}`,
                  job.resultDate &&
                    `Result date: ${formatDateOnly(job.resultDate)}`,
                  job.nextStep && `Next: ${job.nextStep}`,
                ])}
              </p>
            )}
            {job.link && isSafeHttpUrl(job.link) && (
              <p>
                <a href={job.link} target="_blank" rel="noreferrer">
                  Open provided link
                </a>
              </p>
            )}
            {job.notes && (
              <details>
                <summary>Pasted notes</summary>
                <p>{job.notes}</p>
              </details>
            )}
            <p>
              Stage: {job.stage} · History:{" "}
              {job.history
                .map((h) => `${h.stage} ${new Date(h.at).toLocaleDateString()}`)
                .join(" → ")}
            </p>
            <div className="inline-form">
              <label>
                Stage{" "}
                <select
                  aria-label={`Stage for ${job.role} at ${job.company}`}
                  value={job.stage}
                  disabled={!db || !jobsLoaded || saving}
                  onChange={(e) => void stage(job, e.target.value as JobStage)}
                >
                  {stages.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                aria-label={`Edit job ${job.role} at ${job.company}`}
                disabled={!db || !jobsLoaded || saving}
                onClick={() => {
                  const nextDraft = draftFromJob(job);
                  setEditingId(job.id);
                  setDraft(nextDraft);
                  touchedFieldsRef.current.clear();
                  for (const key of [
                    "company",
                    "role",
                    "place",
                    "deadline",
                    "salary",
                    "source",
                  ] as const) {
                    if (nextDraft[key]) touchedFieldsRef.current.add(key);
                  }
                  setError("");
                }}
              >
                Edit job
              </button>
              <button
                type="button"
                className="delete"
                aria-label={`Delete job ${job.role} at ${job.company}`}
                disabled={!db || !jobsLoaded || saving}
                onClick={() => void remove(job)}
              >
                Delete job
              </button>
            </div>
          </article>
        ))}
      </details>
    </section>
  );
}
