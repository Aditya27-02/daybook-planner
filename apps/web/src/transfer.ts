import {
  isValidLearningState,
  isValidSheetMapping,
  isValidWatchHealthSnapshot,
  parseRecurrence,
  parseValidDateMs,
  zonedDate,
  type Event,
  type ChatMemory,
  type Habit,
  type Job,
  type Reminder,
  type Task,
} from "@daybook/core";
import { CHAT_MEMORY_LIMIT } from "@daybook/core";
import type { DaybookSettings, ProjectRecord } from "./storage.js";

export type BackupData = {
  format: "daybook-backup";
  version: 1;
  exportedAt: string;
  tasks: Task[];
  projects: ProjectRecord[];
  events: Event[];
  habits: Habit[];
  reminders: Reminder[];
  jobs: Job[];
  settings: DaybookSettings;
  chatMemory: ChatMemory;
};

const VALID_JOB_KINDS = new Set(["career", "casual", "phd"]);
const VALID_JOB_STAGES = new Set([
  "saved",
  "ready",
  "applied",
  "interview",
  "offer",
  "rejected",
  "closed",
]);
const VALID_OUTCOMES = new Set(["complete", "skip", "snooze", "edit"]);
const VALID_ENERGIES = new Set(["low", "medium", "high"]);
const VALID_JOB_FITS = new Set(["strong", "good", "stretch"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidDateString(value: unknown): value is string {
  return typeof value === "string" && parseValidDateMs(value) !== null;
}

function isClockTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

function isHourRange(value: unknown): value is { start: number; end: number } {
  if (!isPlainObject(value)) return false;
  const { start, end } = value;
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    (start as number) >= 0 &&
    (start as number) <= 23 &&
    (end as number) >= 1 &&
    (end as number) <= 24 &&
    (start as number) < (end as number)
  );
}

function assertRecordArray(
  value: unknown,
  name: string,
): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.some((entry) => !isPlainObject(entry))) {
    throw new Error(`Backup is invalid: ${name} must be a list of records.`);
  }
  const records = value as Record<string, unknown>[];
  const seen = new Set<string>();
  for (const item of records) {
    if (!isNonEmptyString(item.id)) {
      throw new Error(
        `Backup is invalid: ${name} contains a record without an id.`,
      );
    }
    if (seen.has(item.id)) {
      throw new Error(
        `Backup is invalid: ${name} contains duplicate id "${item.id}".`,
      );
    }
    seen.add(item.id);
  }
  return records;
}

function hasValidRecurrenceUntil(rule: string): boolean {
  const fields = rule.trim().replace(/^RRULE:/i, "").split(";");
  for (const entry of fields) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    if (entry.slice(0, eq).trim().toUpperCase() !== "UNTIL") continue;
    const rawUntil = entry.slice(eq + 1).trim();
    const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(
      rawUntil,
    );
    const valid = compact
      ? isValidCalendarDate(
          Number(compact[1]),
          Number(compact[2]),
          Number(compact[3]),
          Number(compact[4]),
          Number(compact[5]),
          Number(compact[6]),
        )
      : parseValidDateMs(rawUntil) !== null;
    if (!valid) return false;
  }
  return true;
}

function assertRemindBefore(value: unknown, label: string): void {
  if (value !== undefined && (!Array.isArray(value) || value.some((one) => !Number.isInteger(one) || one < 1 || one > 366 * 1440))) {
    throw new Error(`Backup is invalid: ${label} contains an invalid early alert.`);
  }
}

function assertValidRecurrence(
  value: unknown,
  label: string,
  required = false,
): void {
  if (value === undefined && !required) return;
  if (!isNonEmptyString(value)) {
    throw new Error(`Backup is invalid: ${label} has an invalid repeat rule.`);
  }
  try {
    parseRecurrence(value);
  } catch {
    throw new Error(
      `Backup is invalid: ${label} has an unsupported repeat rule.`,
    );
  }
  if (!hasValidRecurrenceUntil(value)) {
    throw new Error(
      `Backup is invalid: ${label} has an invalid repeat UNTIL date.`,
    );
  }
}

function assertHistoryArray(value: unknown, label: string): void {
  if (
    !Array.isArray(value) ||
    value.some(
      (entry) =>
        !isPlainObject(entry) ||
        !isValidDateString(entry.at) ||
        typeof entry.outcome !== "string" ||
        !VALID_OUTCOMES.has(entry.outcome),
    )
  ) {
    throw new Error(
      `Backup is invalid: ${label} contains damaged history entries.`,
    );
  }
}

function assertOverrideFields(
  override: Record<string, unknown>,
  label: string,
  kind: "task" | "event",
): void {
  if (override.kind !== undefined && override.kind !== kind) {
    throw new Error(
      `Backup is invalid: ${label} has an invalid override kind.`,
    );
  }
  if (override.createdAt !== undefined && !isValidDateString(override.createdAt)) {
    throw new Error(
      `Backup is invalid: ${label} has an invalid override createdAt.`,
    );
  }
  if (override.title !== undefined && !isNonEmptyString(override.title)) {
    throw new Error(
      `Backup is invalid: ${label} has an invalid override title.`,
    );
  }
  if (override.locked !== undefined && typeof override.locked !== "boolean") {
    throw new Error(
      `Backup is invalid: ${label} has an invalid override locked flag.`,
    );
  }
  if (override.recurrence !== undefined) {
    assertValidRecurrence(override.recurrence, `${label} override`);
  }
  assertOptionalStringFields(override, ["projectId", "areaId"], label);
  if (kind === "task") {
    if (
      override.minutes !== undefined &&
      (!Number.isInteger(override.minutes) ||
        (override.minutes as number) < 1 ||
        (override.minutes as number) > 1440)
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override minutes value.`,
      );
    }
    if (
      override.baseMinutes !== undefined &&
      (!Number.isInteger(override.baseMinutes) ||
        (override.baseMinutes as number) < 1 ||
        (override.baseMinutes as number) > 1440)
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override baseMinutes value.`,
      );
    }
    if (
      override.priority !== undefined &&
      (!Number.isInteger(override.priority) ||
        (override.priority as number) < 1 ||
        (override.priority as number) > 4)
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override priority.`,
      );
    }
    if (
      override.deadline !== undefined &&
      !isValidDateString(override.deadline)
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override deadline.`,
      );
    }
    if (
      override.energy !== undefined &&
      (typeof override.energy !== "string" ||
        !VALID_ENERGIES.has(override.energy))
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override energy.`,
      );
    }
    if (override.place !== undefined && typeof override.place !== "string") {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override place.`,
      );
    }
    if (
      override.dependsOn !== undefined &&
      (!Array.isArray(override.dependsOn) ||
        override.dependsOn.some((dep) => typeof dep !== "string"))
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override dependsOn list.`,
      );
    }
    if (override.history !== undefined) {
      assertHistoryArray(override.history, `${label} override`);
    }
    if (
      override.preferredHours !== undefined &&
      !isHourRange(override.preferredHours)
    ) {
      throw new Error(
        `Backup is invalid: ${label} has invalid override preferredHours.`,
      );
    }
    if (
      override.fixedStart !== undefined &&
      !isValidDateString(override.fixedStart)
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override fixedStart.`,
      );
    }
    if (
      override.fixedEnd !== undefined &&
      !isValidDateString(override.fixedEnd)
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override fixedEnd.`,
      );
    }
    if (
      override.fixedStart !== undefined &&
      override.fixedEnd !== undefined &&
      Date.parse(override.fixedEnd as string) <=
        Date.parse(override.fixedStart as string)
    ) {
      throw new Error(
        `Backup is invalid: ${label} has an invalid override fixed time range.`,
      );
    }
    return;
  }
  if (override.start !== undefined && !isValidDateString(override.start)) {
    throw new Error(
      `Backup is invalid: ${label} has an invalid override start.`,
    );
  }
  if (override.end !== undefined && !isValidDateString(override.end)) {
    throw new Error(
      `Backup is invalid: ${label} has an invalid override end.`,
    );
  }
  if (
    override.start !== undefined &&
    override.end !== undefined &&
    Date.parse(override.end as string) <= Date.parse(override.start as string)
  ) {
    throw new Error(
      `Backup is invalid: ${label} has an invalid override time range.`,
    );
  }
}

function assertOccurrenceMetadata(
  item: Record<string, unknown>,
  label: string,
  kind: "task" | "event",
): void {
  const keyFields =
    kind === "task"
      ? ["excludedOccurrences", "completedOccurrences"]
      : ["excludedOccurrences"];
  for (const field of keyFields) {
    const val = item[field];
    if (
      val !== undefined &&
      (!Array.isArray(val) || val.some((entry) => !isNonEmptyString(entry)))
    ) {
      throw new Error(`Backup is invalid: ${label} has damaged ${field}.`);
    }
  }
  if (item.occurrenceOverrides !== undefined) {
    if (!isPlainObject(item.occurrenceOverrides)) {
      throw new Error(
        `Backup is invalid: ${label} has damaged occurrenceOverrides.`,
      );
    }
    for (const [key, override] of Object.entries(item.occurrenceOverrides)) {
      if (!isNonEmptyString(key) || !isPlainObject(override)) {
        throw new Error(
          `Backup is invalid: ${label} has damaged occurrenceOverrides.`,
        );
      }
      assertOverrideFields(override, label, kind);
    }
  }
  if (item.occurrenceOverrideFrom !== undefined) {
    if (
      !Array.isArray(item.occurrenceOverrideFrom) ||
      item.occurrenceOverrideFrom.some(
        (entry) =>
          !isPlainObject(entry) ||
          !isNonEmptyString(entry.key) ||
          !isPlainObject(entry.changes),
      )
    ) {
      throw new Error(
        `Backup is invalid: ${label} has damaged occurrenceOverrideFrom.`,
      );
    }
    for (const entry of item.occurrenceOverrideFrom as {
      changes: Record<string, unknown>;
    }[]) {
      assertOverrideFields(entry.changes, label, kind);
    }
  }
}

function assertOptionalStringFields(
  item: Record<string, unknown>,
  fields: string[],
  label: string,
): void {
  for (const field of fields) {
    if (item[field] !== undefined && typeof item[field] !== "string") {
      throw new Error(`Backup is invalid: ${label} has an invalid ${field}.`);
    }
  }
}

function validateSettings(value: unknown): void {
  if (!isPlainObject(value)) {
    throw new Error("Backup is invalid: settings are missing.");
  }
  if (!isClockTime(value.usualBed) || !isClockTime(value.usualWake)) {
    throw new Error(
      "Backup is invalid: settings bed and wake times must use HH:MM.",
    );
  }
  if (value.actualBed !== undefined && !isClockTime(value.actualBed)) {
    throw new Error(
      "Backup is invalid: settings actualBed time must use HH:MM.",
    );
  }
  if (value.actualWake !== undefined && !isClockTime(value.actualWake)) {
    throw new Error(
      "Backup is invalid: settings actualWake time must use HH:MM.",
    );
  }
  if (
    value.checkInDate !== undefined &&
    typeof value.checkInDate !== "string"
  ) {
    throw new Error(
      "Backup is invalid: settings checkInDate must be a string.",
    );
  }
  if (
    value.setupComplete !== undefined &&
    typeof value.setupComplete !== "boolean"
  ) {
    throw new Error(
      "Backup is invalid: settings setupComplete must be a boolean.",
    );
  }
  if (
    !Number.isInteger(value.planningStart) ||
    !Number.isInteger(value.planningEnd) ||
    (value.planningStart as number) < 0 ||
    (value.planningStart as number) > 23 ||
    (value.planningEnd as number) < 1 ||
    (value.planningEnd as number) > 24 ||
    (value.planningStart as number) >= (value.planningEnd as number)
  ) {
    throw new Error(
      "Backup is invalid: settings planning hours must be whole hours 0–24.",
    );
  }
  if (
    !Number.isInteger(value.bufferMinutes) ||
    (value.bufferMinutes as number) < 0 ||
    (value.bufferMinutes as number) > 120
  ) {
    throw new Error(
      "Backup is invalid: settings break buffer must be 0 to 120 minutes.",
    );
  }
  if (value.weekdayHours !== undefined) {
    if (!isPlainObject(value.weekdayHours)) {
      throw new Error("Backup is invalid: weekdayHours must be an object.");
    }
    for (const [dayKey, hours] of Object.entries(value.weekdayHours)) {
      if (!/^[0-6]$/.test(dayKey) || (hours !== undefined && !isHourRange(hours))) {
        throw new Error(
          "Backup is invalid: weekdayHours contains an invalid hour range.",
        );
      }
    }
  }
  if (value.bestApplicationHours !== undefined) {
    if (!isPlainObject(value.bestApplicationHours)) {
      throw new Error(
        "Backup is invalid: bestApplicationHours must be an object.",
      );
    }
    for (const [kind, hours] of Object.entries(value.bestApplicationHours)) {
      if (!VALID_JOB_KINDS.has(kind) || (hours !== undefined && !isHourRange(hours))) {
        throw new Error(
          "Backup is invalid: bestApplicationHours contains an invalid entry.",
        );
      }
    }
  }
  if (value.applicationGoals !== undefined) {
    if (!isPlainObject(value.applicationGoals)) {
      throw new Error(
        "Backup is invalid: applicationGoals must be an object.",
      );
    }
    for (const [kind, goal] of Object.entries(value.applicationGoals)) {
      if (
        !VALID_JOB_KINDS.has(kind) ||
        (goal !== undefined &&
          (!Number.isInteger(goal) || (goal as number) < 0))
      ) {
        throw new Error(
          "Backup is invalid: applicationGoals contains an invalid entry.",
        );
      }
    }
  }
  if (value.learning !== undefined && !isValidLearningState(value.learning)) {
    throw new Error("Backup is invalid: learning data is damaged.");
  }
  if (
    value.checkInSource !== undefined &&
    value.checkInSource !== "manual" &&
    value.checkInSource !== "watch"
  ) {
    throw new Error(
      "Backup is invalid: settings checkInSource must be manual or watch.",
    );
  }
  if (
    value.appliedWatchSleepId !== undefined &&
    typeof value.appliedWatchSleepId !== "string"
  ) {
    throw new Error(
      "Backup is invalid: settings appliedWatchSleepId must be a string.",
    );
  }
  if (
    value.watchHealth !== undefined &&
    !isValidWatchHealthSnapshot(value.watchHealth)
  ) {
    throw new Error("Backup is invalid: watchHealth data is damaged.");
  }
  if (value.sheetMappings !== undefined) {
    if (
      !Array.isArray(value.sheetMappings) ||
      value.sheetMappings.length > 50 ||
      value.sheetMappings.some((entry) => !isValidSheetMapping(entry))
    ) {
      throw new Error(
        "Backup is invalid: sheetMappings contains a damaged mapping.",
      );
    }
  }
}

export function validateBackup(input: unknown): BackupData {
  if (!isPlainObject(input)) {
    throw new Error("This is not a Daybook backup.");
  }
  if (input.format !== "daybook-backup" || input.version !== 1) {
    throw new Error("This backup format is not supported.");
  }
  if (input.exportedAt !== undefined && !isValidDateString(input.exportedAt)) {
    throw new Error("Backup is invalid: exportedAt is not a valid date.");
  }
  const tasks = assertRecordArray(input.tasks, "tasks");
  const projects = assertRecordArray(input.projects, "projects");
  const events = assertRecordArray(input.events, "events");
  const habits = assertRecordArray(input.habits, "habits");
  const reminders = assertRecordArray(input.reminders, "reminders");
  const jobs = assertRecordArray(input.jobs, "jobs");
  validateSettings(input.settings);
  const chatMemory = input.chatMemory ?? [];
  if (
    !Array.isArray(chatMemory) ||
    chatMemory.length > CHAT_MEMORY_LIMIT ||
    chatMemory.some(
      (entry) =>
        !isPlainObject(entry) ||
        !isNonEmptyString(entry.input) ||
        (entry.input as string).trim().length > 200 ||
        !isNonEmptyString(entry.title) ||
        (entry.title as string).trim().length > 200 ||
        !Number.isInteger(entry.minutes) ||
        (entry.minutes as number) < 1 ||
        (entry.minutes as number) > 1440 ||
        (entry.event !== undefined && typeof entry.event !== "boolean"),
    )
  ) {
    throw new Error("Backup is invalid: chatMemory contains a damaged example.");
  }

  for (const item of tasks) {
    if (
      item.kind !== "task" ||
      !isNonEmptyString(item.title) ||
      !Number.isInteger(item.minutes) ||
      (item.minutes as number) < 1 ||
      (item.minutes as number) > 1440 ||
      !Number.isInteger(item.priority) ||
      (item.priority as number) < 1 ||
      (item.priority as number) > 4 ||
      typeof item.done !== "boolean" ||
      !Array.isArray(item.dependsOn) ||
      item.dependsOn.some((dep) => typeof dep !== "string") ||
      !isValidDateString(item.createdAt)
    ) {
      throw new Error(
        "Backup is invalid: tasks contains a damaged task record.",
      );
    }
    if (item.deadline !== undefined && !isValidDateString(item.deadline)) {
      throw new Error(
        "Backup is invalid: tasks contains an invalid deadline.",
      );
    }
    if (
      item.baseMinutes !== undefined &&
      (!Number.isInteger(item.baseMinutes) ||
        (item.baseMinutes as number) < 1 ||
        (item.baseMinutes as number) > 1440)
    ) {
      throw new Error(
        "Backup is invalid: tasks contains an invalid baseMinutes value.",
      );
    }
    if (
      item.energy !== undefined &&
      (typeof item.energy !== "string" || !VALID_ENERGIES.has(item.energy))
    ) {
      throw new Error(
        "Backup is invalid: tasks contains an invalid energy value.",
      );
    }
    if (item.fixedStart !== undefined && !isValidDateString(item.fixedStart)) {
      throw new Error(
        "Backup is invalid: tasks contains an invalid fixedStart.",
      );
    }
    if (item.fixedEnd !== undefined && !isValidDateString(item.fixedEnd)) {
      throw new Error(
        "Backup is invalid: tasks contains an invalid fixedEnd.",
      );
    }
    if (
      item.fixedStart !== undefined &&
      item.fixedEnd !== undefined &&
      Date.parse(item.fixedEnd as string) <=
        Date.parse(item.fixedStart as string)
    ) {
      throw new Error(
        "Backup is invalid: tasks contains an invalid fixed time range.",
      );
    }
    if (
      item.history !== undefined &&
      (!Array.isArray(item.history) ||
        item.history.some(
          (entry) =>
            !isPlainObject(entry) ||
            !isValidDateString(entry.at) ||
            typeof entry.outcome !== "string" ||
            !VALID_OUTCOMES.has(entry.outcome),
        ))
    ) {
      throw new Error(
        "Backup is invalid: tasks contains damaged history entries.",
      );
    }
    if (item.locked !== undefined && typeof item.locked !== "boolean") {
      throw new Error(
        "Backup is invalid: tasks contains an invalid locked flag.",
      );
    }
    if (
      item.preferredHours !== undefined &&
      !isHourRange(item.preferredHours)
    ) {
      throw new Error(
        "Backup is invalid: tasks contains invalid preferredHours.",
      );
    }
    if (
      item.scheduledDate !== undefined &&
      (typeof item.scheduledDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(item.scheduledDate) ||
        parseValidDateMs(item.scheduledDate) === null)
    ) {
      throw new Error(
        "Backup is invalid: tasks contains invalid scheduledDate.",
      );
    }
    if (
      item.waitingForPlace !== undefined &&
      typeof item.waitingForPlace !== "boolean"
    ) {
      throw new Error(
        "Backup is invalid: tasks contains invalid waitingForPlace flag.",
      );
    }
    assertOptionalStringFields(
      item,
      ["place", "projectId", "areaId", "seriesId", "occurrenceKey"],
      "tasks",
    );
    assertRemindBefore(item.remindBefore, "tasks");
    assertValidRecurrence(item.recurrence, "tasks");
    assertOccurrenceMetadata(item, "tasks", "task");
  }
  for (const item of projects) {
    if (!isNonEmptyString(item.name)) {
      throw new Error(
        "Backup is invalid: projects contains a record without a name.",
      );
    }
  }
  for (const item of events) {
    if (
      item.kind !== "event" ||
      !isNonEmptyString(item.title) ||
      !isValidDateString(item.start) ||
      !isValidDateString(item.end) ||
      Date.parse(item.end) <= Date.parse(item.start) ||
      !isValidDateString(item.createdAt)
    ) {
      throw new Error(
        "Backup is invalid: events contains a damaged event record.",
      );
    }
    if (item.locked !== undefined && typeof item.locked !== "boolean") {
      throw new Error(
        "Backup is invalid: events contains an invalid locked flag.",
      );
    }
    assertOptionalStringFields(
      item,
      ["projectId", "areaId", "seriesId", "occurrenceKey", "place"],
      "events",
    );
    assertRemindBefore(item.remindBefore, "events");
    if (item.quiet !== undefined && typeof item.quiet !== "boolean") {
      throw new Error("Backup is invalid: events contains an invalid quiet flag.");
    }
    assertValidRecurrence(item.recurrence, "events");
    assertOccurrenceMetadata(item, "events", "event");
  }
  for (const item of habits) {
    if (
      item.kind !== "habit" ||
      !isNonEmptyString(item.title) ||
      !isNonEmptyString(item.recurrence) ||
      !isValidDateString(item.createdAt) ||
      !Array.isArray(item.history) ||
      item.history.some(
        (entry) =>
          !isPlainObject(entry) ||
          !isValidDateString(entry.at) ||
          (entry.amount !== undefined && !(typeof entry.amount === "number" && Number.isFinite(entry.amount))) ||
          typeof entry.outcome !== "string" ||
          !VALID_OUTCOMES.has(entry.outcome),
      ) ||
      (item.target !== undefined && !(typeof item.target === "number" && Number.isFinite(item.target) && item.target > 0)) ||
      (item.unit !== undefined && !(typeof item.unit === "string" && item.unit.length <= 20))
    ) {
      throw new Error(
        "Backup is invalid: habits contains a damaged habit record.",
      );
    }
    assertOptionalStringFields(item, ["projectId", "areaId"], "habits");
    assertValidRecurrence(item.recurrence, "habits", true);
  }
  for (const item of reminders) {
    if (
      item.kind !== "reminder" ||
      !isNonEmptyString(item.title) ||
      !isValidDateString(item.at) ||
      !isValidDateString(item.createdAt) ||
      (item.snoozedUntil !== undefined &&
        !isValidDateString(item.snoozedUntil)) ||
      (item.notifiedAt !== undefined && !isValidDateString(item.notifiedAt))
    ) {
      throw new Error(
        "Backup is invalid: reminders contains a damaged reminder record.",
      );
    }
    assertOptionalStringFields(item, ["projectId", "areaId", "taskId"], "reminders");
  }
  for (const item of jobs) {
    if (
      typeof item.kind !== "string" ||
      !VALID_JOB_KINDS.has(item.kind) ||
      typeof item.company !== "string" ||
      typeof item.role !== "string" ||
      typeof item.stage !== "string" ||
      !VALID_JOB_STAGES.has(item.stage) ||
      !Array.isArray(item.history) ||
      item.history.some(
        (entry) =>
          !isPlainObject(entry) ||
          typeof entry.stage !== "string" ||
          !VALID_JOB_STAGES.has(entry.stage) ||
          !isValidDateString(entry.at),
      )
    ) {
      throw new Error(
        "Backup is invalid: jobs contains a damaged job record.",
      );
    }
    assertOptionalStringFields(
      item,
      [
        "place",
        "salary",
        "source",
        "notes",
        "link",
        "fitReasons",
        "gaps",
        "language",
        "howToApply",
        "contact",
        "documents",
        "result",
        "nextStep",
        "institution",
        "topics",
        "phdReply",
        "importSource",
        "importKey",
        "importRawStatus",
      ],
      "jobs",
    );
    if (item.importSnapshot !== undefined) {
      if (
        !isPlainObject(item.importSnapshot) ||
        Object.values(item.importSnapshot).some((v) => typeof v !== "string")
      ) {
        throw new Error(
          "Backup is invalid: jobs contains an invalid importSnapshot.",
        );
      }
    }
    for (const dateField of [
      "deadline",
      "followUpAt",
      "interviewAt",
      "appliedAt",
      "resultDate",
      "phdSentAt",
    ]) {
      if (item[dateField] !== undefined && !isValidDateString(item[dateField])) {
        throw new Error(
          `Backup is invalid: jobs contains an invalid ${dateField}.`,
        );
      }
    }
    if (
      item.fit !== undefined &&
      (typeof item.fit !== "string" || !VALID_JOB_FITS.has(item.fit))
    ) {
      throw new Error("Backup is invalid: jobs contains an invalid fit value.");
    }
    for (const dayField of ["followUpDays", "phdFollowUpDays"]) {
      const value = item[dayField];
      if (
        value !== undefined &&
        (!Number.isInteger(value) ||
          (value as number) < 1 ||
          (value as number) > 365)
      ) {
        throw new Error(
          `Backup is invalid: jobs contains an invalid ${dayField}.`,
        );
      }
    }
  }
  return { ...input, chatMemory } as unknown as BackupData;
}

function escapeIcs(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function unescapeIcs(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_match, ch: string) =>
    ch === "n" || ch === "N" ? "\n" : ch,
  );
}

function assertValidTimeZone(zone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    throw new Error(`Calendar time zone "${zone}" is not supported.`);
  }
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): boolean {
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day &&
    check.getUTCHours() === hour &&
    check.getUTCMinutes() === minute &&
    check.getUTCSeconds() === second
  );
}

function icsDate(value: string, zone: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("Cannot export calendar item with an invalid date.");
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return (
    `${get("year")}${get("month")}${get("day")}` +
    `T${get("hour")}${get("minute")}${get("second")}`
  );
}

function parseIcsDurationSeconds(raw: string | undefined): number | null {
  if (!raw) return null;
  const match =
    /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(
      raw.trim(),
    );
  if (!match) return null;
  const [, w, d, h, m, s] = match;
  if (!w && !d && !h && !m && !s) return null;
  const totalSeconds =
    Number(w ?? 0) * 604800 +
    Number(d ?? 0) * 86400 +
    Number(h ?? 0) * 3600 +
    Number(m ?? 0) * 60 +
    Number(s ?? 0);
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return null;
  return totalSeconds;
}

function splitIcsLine(line: string): [string, string] | null {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ":" && !inQuotes) {
      return [line.slice(0, i), line.slice(i + 1)];
    }
  }
  return null;
}

function parseIcsParams(header: string): Map<string, string> {
  const params = new Map<string, string>();
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ";" && !inQuotes) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  for (const part of parts.slice(1)) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const rawVal = part.slice(eq + 1).trim();
    const value = rawVal.replace(/^"(.*)"$/, "$1");
    params.set(key, value);
  }
  return params;
}

function decodeIcsDate(
  line: string | undefined,
  defaultZone: string,
): string | undefined {
  if (!line) return undefined;
  const split = splitIcsLine(line);
  if (!split) return undefined;
  const header = split[0];
  const value = split[1].trim();
  const params = parseIcsParams(header);
  const zone = params.get("TZID");
  const isDateOnly = params.get("VALUE")?.toUpperCase() === "DATE";

  if (isDateOnly || /^\d{8}$/.test(value)) {
    const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
    if (!match) return undefined;
    const [, y, mo, d] = match;
    const year = Number(y),
      month = Number(mo),
      day = Number(d);
    if (!isValidCalendarDate(year, month, day)) return undefined;
    const targetZone = zone ?? defaultZone;
    assertValidTimeZone(targetZone);
    return zonedDate(year, month, day, 0, 0, targetZone).toISOString();
  }

  const dtMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(
    value,
  );
  if (!dtMatch) {
    return undefined;
  }
  const [, y, mo, d, h, mi, s, zFlag] = dtMatch;
  const year = Number(y),
    month = Number(mo),
    day = Number(d),
    hour = Number(h),
    minute = Number(mi),
    second = Number(s);
  if (!isValidCalendarDate(year, month, day, hour, minute, second)) {
    return undefined;
  }
  if (zFlag) {
    return new Date(
      Date.UTC(year, month - 1, day, hour, minute, second),
    ).toISOString();
  }
  const targetZone = zone ?? defaultZone;
  assertValidTimeZone(targetZone);
  const base = zonedDate(year, month, day, hour, minute, targetZone);
  return new Date(base.getTime() + second * 1000).toISOString();
}

export function exportIcs(
  tasks: Task[],
  events: Event[],
  zone: string,
): string {
  assertValidTimeZone(zone);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Daybook//Private Planner//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-TIMEZONE:${zone}`,
  ];
  for (const item of tasks.filter((task) => !task.done)) {
    const start = item.fixedStart ?? item.deadline;
    if (!start) continue;
    const hasValidFixedEnd =
      Boolean(item.fixedStart) &&
      Boolean(item.fixedEnd) &&
      Date.parse(item.fixedEnd!) > Date.parse(item.fixedStart!);
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escapeIcs(item.id)}@daybook.local`,
      `DTSTART;TZID=${zone}:${icsDate(start, zone)}`,
      hasValidFixedEnd
        ? `DTEND;TZID=${zone}:${icsDate(item.fixedEnd!, zone)}`
        : `DURATION:PT${item.minutes}M`,
      `SUMMARY:${escapeIcs(item.title)}`,
    );
    if (item.recurrence) {
      lines.push(`RRULE:${item.recurrence.trim().replace(/^RRULE:/i, "")}`);
    }
    lines.push("END:VEVENT");
  }
  for (const item of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escapeIcs(item.id)}@daybook.local`,
      `DTSTART;TZID=${zone}:${icsDate(item.start, zone)}`,
      `DTEND;TZID=${zone}:${icsDate(item.end, zone)}`,
      `SUMMARY:${escapeIcs(item.title)}`,
    );
    if (item.recurrence) {
      lines.push(`RRULE:${item.recurrence.trim().replace(/^RRULE:/i, "")}`);
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}

function stripNestedComponents(body: string): string {
  const lines = body.split(/\r?\n/);
  const kept: string[] = [];
  let alarmDepth = 0;
  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === "BEGIN:VALARM") {
      alarmDepth++;
      continue;
    }
    if (upper === "END:VALARM") {
      if (alarmDepth > 0) alarmDepth--;
      continue;
    }
    if (alarmDepth === 0) kept.push(line);
  }
  return kept.join("\n");
}

export function importIcs(
  text: string,
  defaultZone = "UTC",
): { tasks: Task[]; events: Event[] } {
  const unfolded = text.replace(/^\uFEFF/, "").replace(/\r?\n[ \t]/g, "");
  if (
    !/^BEGIN:VCALENDAR\s*$/im.test(unfolded) ||
    !/^END:VCALENDAR\s*$/im.test(unfolded)
  ) {
    throw new Error("This file is not a valid iCalendar file.");
  }
  const tasks: Task[] = [];
  const events: Event[] = [];
  const parts = unfolded.split(/^BEGIN:VEVENT\s*$/im);
  const preamble = parts[0] ?? "";
  let calendarZone = defaultZone;
  const wrTzLine = preamble
    .split(/\r?\n/)
    .find((line) => /^X-WR-TIMEZONE[:;]/i.test(line));
  if (wrTzLine) {
    const split = splitIcsLine(wrTzLine);
    const candidate = split?.[1].trim();
    if (candidate) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: candidate });
        calendarZone = candidate;
      } catch {
        // Ignore non-IANA calendar timezone hints and keep defaultZone.
      }
    }
  }
  const blocks = parts.slice(1);
  for (const block of blocks) {
    const endMatch = /^END:VEVENT\s*$/im.exec(block);
    if (!endMatch) {
      throw new Error("Calendar file contains an unclosed event.");
    }
    const body = stripNestedComponents(block.slice(0, endMatch.index));
    const lines = body.split(/\r?\n/);
    const field = (name: string) => {
      const upper = name.toUpperCase();
      return lines.find((line) => {
        const lineUpper = line.toUpperCase();
        return (
          lineUpper.startsWith(`${upper}:`) || lineUpper.startsWith(`${upper};`)
        );
      });
    };
    const raw = (name: string) => {
      const line = field(name);
      if (!line) return undefined;
      const split = splitIcsLine(line);
      return split ? split[1] : undefined;
    };
    const title = raw("SUMMARY");
    const startLine = field("DTSTART");
    const endLine = field("DTEND");
    const durationRaw = raw("DURATION");
    if (!title || !unescapeIcs(title).trim() || !startLine) {
      throw new Error("Calendar item is missing its title or start time.");
    }
    const start = decodeIcsDate(startLine, calendarZone);
    if (!start) {
      throw new Error("Calendar item has an unreadable start time.");
    }
    const end = decodeIcsDate(endLine, calendarZone);
    if (endLine && (!end || Date.parse(end) <= Date.parse(start))) {
      throw new Error("Calendar item has an invalid end time.");
    }
    const recurrence = raw("RRULE")?.trim() || undefined;
    if (recurrence) {
      try {
        parseRecurrence(recurrence);
      } catch {
        throw new Error(
          `Calendar item has an unsupported repeat rule ("${recurrence}").`,
        );
      }
      if (!hasValidRecurrenceUntil(recurrence)) {
        throw new Error(
          `Calendar item has an invalid repeat UNTIL date ("${recurrence}").`,
        );
      }
    }
    const nowIso = new Date().toISOString();
    const recurrenceProp = recurrence ? { recurrence } : {};
    if (end) {
      events.push({
        id: crypto.randomUUID(),
        kind: "event",
        title: unescapeIcs(title),
        start,
        end,
        createdAt: nowIso,
        ...(/VALUE=DATE(?:;|:|$)|:\d{8}\s*$/i.test(startLine) ? { allDay: true } : {}),
        ...recurrenceProp,
      });
    } else {
      const durationSeconds = parseIcsDurationSeconds(durationRaw);
      if (durationRaw && durationSeconds === null) {
        throw new Error("Calendar item has an unreadable duration.");
      }
      if (durationSeconds !== null && durationSeconds > 1440 * 60) {
        const computedEnd = new Date(Date.parse(start) + durationSeconds * 1000);
        if (!Number.isFinite(computedEnd.getTime())) {
          throw new Error("Calendar item has an unreadable duration.");
        }
        events.push({
          id: crypto.randomUUID(),
          kind: "event",
          title: unescapeIcs(title),
          start,
          end: computedEnd.toISOString(),
          createdAt: nowIso,
          ...recurrenceProp,
        });
      } else {
        const minutes =
          durationSeconds === null
            ? 30
            : Math.max(1, Math.round(durationSeconds / 60));
        tasks.push({
          id: crypto.randomUUID(),
          kind: "task",
          title: unescapeIcs(title),
          createdAt: nowIso,
          minutes,
          priority: 2,
          fixedStart: start,
          dependsOn: [],
          done: false,
          ...recurrenceProp,
        });
      }
    }
  }
  return { tasks, events };
}
