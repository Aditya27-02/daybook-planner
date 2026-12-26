export type Energy = "low" | "medium" | "high";
export type ItemBase = {
  id: string;
  title: string;
  createdAt: string;
  areaId?: string;
  projectId?: string;
};
export type Task = ItemBase & {
  kind: "task";
  minutes: number;
  baseMinutes?: number;
  priority: number;
  deadline?: string;
  energy?: Energy;
  preferredHours?: { start: number; end: number };
  place?: string;
  waitingForPlace?: boolean;
  scheduledDate?: string;
  dependsOn: string[];
  done: boolean;
  locked?: boolean;
  recurrence?: string;
  occurrenceOverrides?: Record<
    string,
    Partial<
      Pick<
        Task,
        "title" | "minutes" | "priority" | "deadline" | "energy" | "place"
      >
    >
  >;
  occurrenceOverrideFrom?: {
    key: string;
    changes: Partial<
      Pick<
        Task,
        "title" | "minutes" | "priority" | "deadline" | "energy" | "place"
      >
    >;
  }[];
  excludedOccurrences?: string[];
  completedOccurrences?: string[];
  occurrenceKey?: string;
  seriesId?: string;
  fixedStart?: string;
  fixedEnd?: string;
  /** Extra alerts, in minutes before it starts. */
  remindBefore?: number[];
  history?: Completion[];
};
export type Event = ItemBase & {
  kind: "event";
  start: string;
  end: string;
  locked?: boolean;
  /** Where it is: an address or the name of a place. */
  place?: string;
  /** Extra alerts, in minutes before it starts. */
  remindBefore?: number[];
  /** You asked for no alert. */
  quiet?: boolean;
  /** Belongs to the day but does not block hours in the plan. */
  allDay?: boolean;
  recurrence?: string;
  occurrenceOverrides?: Record<
    string,
    Partial<Pick<Event, "title" | "start" | "end">>
  >;
  occurrenceOverrideFrom?: {
    key: string;
    changes: Partial<Pick<Event, "title" | "start" | "end">>;
  }[];
  excludedOccurrences?: string[];
  occurrenceKey?: string;
  seriesId?: string;
};
export type Habit = ItemBase & {
  kind: "habit";
  recurrence: string;
  history: Completion[];
  /** How much belongs to one time, for example 20 reps. */
  target?: number;
  unit?: string;
};
export type Reminder = ItemBase & {
  kind: "reminder";
  at: string;
  /** Task this reminder belongs to; its time follows the task. */
  taskId?: string;
  snoozedUntil?: string;
  notifiedAt?: string;
};
export type Completion = {
  at: string;
  outcome: "complete" | "skip" | "snooze" | "edit";
  minutes?: number;
  /** For a habit with a target: how much was added. */
  amount?: number;
};
export type Project = { id: string; name: string; areaId?: string };
export type Area = { id: string; name: string };
export type JobKind = "career" | "casual" | "phd";
export type JobStage =
  "saved" | "ready" | "applied" | "interview" | "offer" | "rejected" | "closed";
export type Job = {
  id: string;
  kind: JobKind;
  company: string;
  role: string;
  place?: string;
  deadline?: string;
  salary?: string;
  source?: string;
  notes?: string;
  link?: string;
  stage: JobStage;
  history: { stage: JobStage; at: string }[];
  followUpAt?: string;
  interviewAt?: string;
  fit?: "strong" | "good" | "stretch";
  fitReasons?: string;
  gaps?: string;
  language?: string;
  howToApply?: string;
  contact?: string;
  documents?: string;
  appliedAt?: string;
  result?: string;
  resultDate?: string;
  nextStep?: string;
  institution?: string;
  topics?: string;
  phdSentAt?: string;
  phdReply?: string;
  phdFollowUpDays?: number;
  followUpDays?: number;
  importSource?: string;
  importKey?: string;
  importRawStatus?: string;
  importSnapshot?: Record<string, string>;
};
export type Slot = { start: Date; end: Date; reason: string };
export type PlanResult = {
  scheduled: { task: Task; slot: Slot }[];
  unscheduled: { task: Task; reason: string }[];
};
