export const SAFE_LEAD_CHOICES = [5, 10, 15, 30] as const;
export type SafeLeadChoice = (typeof SAFE_LEAD_CHOICES)[number];

export type DurationModel = {
  bias: number;
  count: number;
  updatedAt?: string;
};

export type HoursModel = {
  bins: number[];
  count: number;
  updatedAt?: string;
};

export type SnoozeModel = {
  snoozed: number;
  reminders: number;
  weight?: number;
  updatedAt?: string;
};

export type LeadModel = {
  totalMinutes: number;
  count: number;
  weight?: number;
  updatedAt?: string;
};

export type LeadChoiceStats = {
  accepted: number;
  total: number;
};

export type LearningState = {
  paused: boolean;
  duration: Record<string, DurationModel>;
  hours: Record<string, HoursModel>;
  snooze: SnoozeModel;
  lead: LeadModel;
  leadChoices?: Record<string, LeadChoiceStats>;
};

export const emptyLearning: LearningState = {
  paused: false,
  duration: {},
  hours: {},
  snooze: { snoozed: 0, reminders: 0, weight: 0 },
  lead: { totalMinutes: 0, count: 0, weight: 0 },
  leadChoices: {},
};

const OBSERVATION_DECAY = 0.96;
const DAILY_TIME_DECAY = 0.985;
const DURATION_RATE = 0.15;
const MIN_BIAS = -0.75;
const MAX_BIAS = 3;
const SAFE_CHOICE_SET = new Set<string>(SAFE_LEAD_CHOICES.map(String));
const LEAD_PRIORITY: readonly SafeLeadChoice[] = [10, 15, 5, 30];

export function learningCategory(title: string): string {
  const raw = title.trim().split(/\s+/)[0] ?? "";
  const cleaned = raw
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .toLocaleLowerCase();
  return cleaned.slice(0, 24) || "other";
}

function nearestSafeLead(minutes: number): SafeLeadChoice {
  const clamped = Number.isFinite(minutes) ? Math.max(0, minutes) : 10;
  let best: SafeLeadChoice = SAFE_LEAD_CHOICES[0];
  let bestDiff = Math.abs(clamped - best);
  for (const choice of SAFE_LEAD_CHOICES) {
    const diff = Math.abs(clamped - choice);
    if (diff < bestDiff) {
      best = choice;
      bestDiff = diff;
    }
  }
  return best;
}

function elapsedDays(previousIso?: string, nowMs?: number): number {
  if (!previousIso || nowMs === undefined || !Number.isFinite(nowMs)) {
    return 0;
  }
  const previousMs = Date.parse(previousIso);
  if (!Number.isFinite(previousMs) || nowMs <= previousMs) return 0;
  return (nowMs - previousMs) / 86_400_000;
}

function timeDecayFactor(previousIso?: string, nowMs?: number): number {
  const days = elapsedDays(previousIso, nowMs);
  return days > 0 ? Math.pow(DAILY_TIME_DECAY, days) : 1;
}

function maxUpdatedAt(previousIso?: string, nowMs?: number): string | undefined {
  if (nowMs === undefined || !Number.isFinite(nowMs)) return previousIso;
  if (previousIso) {
    const previousMs = Date.parse(previousIso);
    if (Number.isFinite(previousMs) && nowMs <= previousMs) return previousIso;
  }
  return new Date(nowMs).toISOString();
}

function getOwn<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isOptionalDateString(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const prefix = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\D|$)/);
  if (prefix) {
    const year = Number(prefix[1]);
    const month = Number(prefix[2]);
    const day = Number(prefix[3]);
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
      dt.getUTCFullYear() !== year ||
      dt.getUTCMonth() + 1 !== month ||
      dt.getUTCDate() !== day
    ) {
      return false;
    }
  }
  return Number.isFinite(Date.parse(trimmed));
}

export function isValidLearningState(value: unknown): value is LearningState {
  if (!isPlainObject(value)) return false;
  if (typeof value.paused !== "boolean") return false;
  if (!isPlainObject(value.duration) || !isPlainObject(value.hours)) {
    return false;
  }
  for (const [key, entry] of Object.entries(value.duration)) {
    if (!key || !isPlainObject(entry)) return false;
    if (
      typeof entry.bias !== "number" ||
      !Number.isFinite(entry.bias) ||
      entry.bias < MIN_BIAS ||
      entry.bias > MAX_BIAS ||
      !Number.isInteger(entry.count) ||
      (entry.count as number) < 0 ||
      !isOptionalDateString(entry.updatedAt)
    ) {
      return false;
    }
  }
  for (const [key, entry] of Object.entries(value.hours)) {
    if (!key || !isPlainObject(entry)) return false;
    if (
      !Array.isArray(entry.bins) ||
      entry.bins.length !== 24 ||
      entry.bins.some(
        (bin) => typeof bin !== "number" || !Number.isFinite(bin) || bin < 0,
      ) ||
      !Number.isInteger(entry.count) ||
      (entry.count as number) < 0 ||
      !isOptionalDateString(entry.updatedAt)
    ) {
      return false;
    }
  }
  if (!isPlainObject(value.snooze)) return false;
  const snooze = value.snooze;
  if (
    typeof snooze.snoozed !== "number" ||
    !Number.isFinite(snooze.snoozed) ||
    snooze.snoozed < 0 ||
    !Number.isInteger(snooze.reminders) ||
    (snooze.reminders as number) < 0 ||
    (snooze.weight !== undefined &&
      (typeof snooze.weight !== "number" ||
        !Number.isFinite(snooze.weight) ||
        snooze.weight < 0)) ||
    snooze.snoozed >
      ((snooze.weight as number | undefined) ?? (snooze.reminders as number)) +
        1e-6 ||
    ((snooze.reminders as number) === 0 && snooze.snoozed > 0) ||
    (snooze.weight !== undefined &&
      (((snooze.reminders as number) === 0 && snooze.weight > 0) ||
        ((snooze.reminders as number) > 0 && snooze.weight === 0))) ||
    !isOptionalDateString(snooze.updatedAt)
  ) {
    return false;
  }
  if (!isPlainObject(value.lead)) return false;
  const lead = value.lead;
  if (
    typeof lead.totalMinutes !== "number" ||
    !Number.isFinite(lead.totalMinutes) ||
    lead.totalMinutes < 0 ||
    !Number.isInteger(lead.count) ||
    (lead.count as number) < 0 ||
    (lead.weight !== undefined &&
      (typeof lead.weight !== "number" ||
        !Number.isFinite(lead.weight) ||
        lead.weight < 0)) ||
    ((lead.count as number) === 0 && lead.totalMinutes > 0) ||
    (lead.weight !== undefined &&
      (((lead.count as number) === 0 && lead.weight > 0) ||
        ((lead.count as number) > 0 && lead.weight === 0) ||
        (lead.weight === 0 && lead.totalMinutes > 0))) ||
    !isOptionalDateString(lead.updatedAt)
  ) {
    return false;
  }
  if (value.leadChoices !== undefined) {
    if (!isPlainObject(value.leadChoices)) return false;
    for (const [key, entry] of Object.entries(value.leadChoices)) {
      if (!SAFE_CHOICE_SET.has(key) || !isPlainObject(entry)) return false;
      if (
        typeof entry.accepted !== "number" ||
        !Number.isFinite(entry.accepted) ||
        entry.accepted < 0 ||
        typeof entry.total !== "number" ||
        !Number.isFinite(entry.total) ||
        entry.total < 0 ||
        entry.accepted > entry.total + 1e-6
      ) {
        return false;
      }
    }
  }
  return true;
}

export function learnDuration(
  state: LearningState,
  title: string,
  estimated: number,
  actual: number,
  nowMs?: number,
): LearningState {
  if (state.paused || !Number.isFinite(actual) || actual < 1) return state;
  const key = learningCategory(title);
  const previous: DurationModel =
    getOwn(state.duration, key) ?? { bias: 0, count: 0 };
  const base = Number.isFinite(estimated) && estimated > 0 ? estimated : 1;
  const observed = Math.max(MIN_BIAS, Math.min(MAX_BIAS, actual / base - 1));
  const agedBias = previous.bias * timeDecayFactor(previous.updatedAt, nowMs);
  const nextBias = agedBias * (1 - DURATION_RATE) + observed * DURATION_RATE;
  const updatedAt = maxUpdatedAt(previous.updatedAt, nowMs);
  return {
    ...state,
    duration: {
      ...state.duration,
      [key]: {
        bias: Math.max(MIN_BIAS, Math.min(MAX_BIAS, nextBias)),
        count: previous.count + 1,
        ...(updatedAt ? { updatedAt } : {}),
      },
    },
  };
}

export function estimateMinutes(
  state: LearningState,
  title: string,
  estimated: number,
): { minutes: number; reason: string; bias: number; count: number } {
  const safeEstimated =
    Number.isFinite(estimated) && estimated >= 1 ? estimated : 1;
  const model = getOwn(state.duration, learningCategory(title));
  const bias = model?.bias ?? 0;
  const count = model?.count ?? 0;
  return {
    minutes: Math.max(1, Math.round(safeEstimated * (1 + bias))),
    bias,
    count,
    reason: count
      ? `Based on ${count} completion${count === 1 ? "" : "s"} in this category`
      : bias !== 0
        ? "Manual correction; no completion history yet"
        : "Starting estimate; no completion history yet",
  };
}

export function correctDuration(
  state: LearningState,
  title: string,
  percent: number,
  nowMs?: number,
): LearningState {
  if (!Number.isFinite(percent)) return state;
  const key = learningCategory(title);
  const previous: DurationModel =
    getOwn(state.duration, key) ?? { bias: 0, count: 0 };
  const updatedAt = maxUpdatedAt(previous.updatedAt, nowMs);
  return {
    ...state,
    duration: {
      ...state.duration,
      [key]: {
        bias: Math.max(MIN_BIAS, Math.min(MAX_BIAS, percent / 100)),
        count: previous.count,
        ...(updatedAt ? { updatedAt } : {}),
      },
    },
  };
}

export function learnStartHour(
  state: LearningState,
  kind: string,
  hour: number,
  nowMs?: number,
): LearningState {
  if (state.paused || !Number.isFinite(hour)) return state;
  const key = kind.trim().toLowerCase() || "task";
  const previous: HoursModel = getOwn(state.hours, key) ?? {
    bins: Array<number>(24).fill(1),
    count: 0,
  };
  const decay = OBSERVATION_DECAY * timeDecayFactor(previous.updatedAt, nowMs);
  const bins = previous.bins.map((value) => value * decay);
  const bucket = Math.max(0, Math.min(23, Math.floor(hour)));
  bins[bucket] += 1;
  const updatedAt = maxUpdatedAt(previous.updatedAt, nowMs);
  return {
    ...state,
    hours: {
      ...state.hours,
      [key]: {
        bins,
        count: previous.count + 1,
        ...(updatedAt ? { updatedAt } : {}),
      },
    },
  };
}

export function bestHour(
  state: LearningState,
  kind: string,
): { hour: number; count: number } | undefined {
  const key = kind.trim().toLowerCase() || "task";
  const model = getOwn(state.hours, key);
  if (!model || model.count < 2) return undefined;
  let bestIndex = 0;
  let bestValue = model.bins[0] ?? 0;
  for (let i = 1; i < model.bins.length; i++) {
    if (model.bins[i] > bestValue) {
      bestValue = model.bins[i];
      bestIndex = i;
    }
  }
  return { hour: bestIndex, count: model.count };
}

export function learnReminder(
  state: LearningState,
  snoozed: boolean,
  leadMinutes: number,
  nowMs?: number,
): LearningState {
  if (state.paused) return state;
  const choice = nearestSafeLead(leadMinutes);
  const snoozeDecay =
    OBSERVATION_DECAY * timeDecayFactor(state.snooze.updatedAt, nowMs);
  const leadDecay =
    OBSERVATION_DECAY * timeDecayFactor(state.lead.updatedAt, nowMs);
  const prevSnoozeWeight = state.snooze.weight ?? state.snooze.reminders;
  const prevLeadWeight = state.lead.weight ?? state.lead.count;
  const nextChoices: Record<string, LeadChoiceStats> = {};
  for (const safe of SAFE_LEAD_CHOICES) {
    const key = String(safe);
    const existing = state.leadChoices && getOwn(state.leadChoices, key);
    if (existing) {
      nextChoices[key] = {
        accepted: existing.accepted * leadDecay,
        total: existing.total * leadDecay,
      };
    }
  }
  const choiceKey = String(choice);
  const currentChoice = nextChoices[choiceKey] ?? { accepted: 0, total: 0 };
  nextChoices[choiceKey] = {
    accepted: currentChoice.accepted + (snoozed ? 0 : 1),
    total: currentChoice.total + 1,
  };
  const snoozeUpdatedAt = maxUpdatedAt(state.snooze.updatedAt, nowMs);
  const leadUpdatedAt = maxUpdatedAt(state.lead.updatedAt, nowMs);
  return {
    ...state,
    snooze: {
      snoozed: state.snooze.snoozed * snoozeDecay + Number(snoozed),
      reminders: state.snooze.reminders + 1,
      weight: prevSnoozeWeight * snoozeDecay + 1,
      ...(snoozeUpdatedAt ? { updatedAt: snoozeUpdatedAt } : {}),
    },
    lead: {
      totalMinutes: state.lead.totalMinutes * leadDecay + choice,
      count: state.lead.count + 1,
      weight: prevLeadWeight * leadDecay + 1,
      ...(leadUpdatedAt ? { updatedAt: leadUpdatedAt } : {}),
    },
    leadChoices: nextChoices,
  };
}

export function snoozeLikelihood(state: LearningState): {
  rate: number;
  count: number;
} {
  const count = state.snooze.reminders;
  const weight = state.snooze.weight ?? count;
  if (count <= 0 || weight <= 0) return { rate: 0, count: 0 };
  const rate = Math.max(0, Math.min(1, state.snooze.snoozed / weight));
  return { rate, count };
}

export function averageLeadMinutes(state: LearningState): {
  minutes: number;
  count: number;
} {
  const count = state.lead.count;
  const weight = state.lead.weight ?? count;
  if (count <= 0 || weight <= 0) return { minutes: 0, count: 0 };
  return { minutes: Math.round(state.lead.totalMinutes / weight), count };
}

export function recommendedLeadMinutes(state: LearningState): {
  minutes: SafeLeadChoice;
  count: number;
  reason: string;
} {
  const count = state.lead.count;
  const choices = state.leadChoices ?? {};
  if (count === 0 || Object.keys(choices).length === 0) {
    return {
      minutes: 10,
      count: 0,
      reason: "Default safe lead time; no reminder outcomes yet",
    };
  }
  let best: SafeLeadChoice = LEAD_PRIORITY[0];
  let bestScore = -1;
  for (const choice of LEAD_PRIORITY) {
    const stats = getOwn(choices, String(choice)) ?? { accepted: 0, total: 0 };
    const score = (stats.accepted + 1) / (stats.total + 2);
    if (score > bestScore) {
      bestScore = score;
      best = choice;
    }
  }
  return {
    minutes: best,
    count,
    reason:
      `Best safe choice from ${count} reminder ` +
      `outcome${count === 1 ? "" : "s"}`,
  };
}

export function resetLearning(): LearningState {
  return {
    paused: false,
    duration: {},
    hours: {},
    snooze: { snoozed: 0, reminders: 0, weight: 0 },
    lead: { totalMinutes: 0, count: 0, weight: 0 },
    leadChoices: {},
  };
}
