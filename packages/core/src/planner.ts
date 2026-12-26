import type { PlanResult, Task } from "./types.js";
import { zonedDate } from "./time.js";
export type Busy = { start: Date; end: Date; locked?: boolean };
export type DayHours = { start: number; end: number };
export type PlanOptions = {
  workStart?: number;
  workEnd?: number;
  weekdays?: number[];
  bufferMinutes?: number;
  zone?: string;
  preferLightTasks?: boolean;
  weekdayHours?: Partial<Record<number, DayHours>>;
  firstDayHours?: DayHours;
  firstDayCapacityRatio?: number;
  softPreferredHours?: DayHours;
};

type IntervalMs = { startMs: number; endMs: number };

const WEEKDAYS_BY_NAME: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function hourToParts(hour: number): { hour: number; minute: number } {
  const total = Math.max(0, Math.min(24 * 60, Math.round(hour * 60)));
  return { hour: Math.floor(total / 60), minute: total % 60 };
}

function formatMinutes(total: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(total)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function mergeBusyIntervals(
  intervals: IntervalMs[],
  bufferMs: number,
): IntervalMs[] {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].sort(
    (a, b) => a.startMs - b.startMs || a.endMs - b.endMs,
  );
  const mergeGap = bufferMs * 2;
  const merged: IntervalMs[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.startMs <= prev.endMs + mergeGap) {
      if (curr.endMs > prev.endMs) prev.endMs = curr.endMs;
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function insertBusyInterval(
  merged: IntervalMs[],
  interval: IntervalMs,
  bufferMs: number,
): void {
  const mergeGap = bufferMs * 2;
  let lo = 0;
  let hi = merged.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (merged[mid].startMs < interval.startMs) lo = mid + 1;
    else hi = mid;
  }
  let startMs = interval.startMs;
  let endMs = interval.endMs;
  let removeStart = lo;
  if (lo > 0 && merged[lo - 1].endMs + mergeGap >= startMs) {
    removeStart = lo - 1;
    startMs = Math.min(startMs, merged[removeStart].startMs);
    endMs = Math.max(endMs, merged[removeStart].endMs);
  }
  let removeEnd = lo;
  while (
    removeEnd < merged.length &&
    merged[removeEnd].startMs <= endMs + mergeGap
  ) {
    endMs = Math.max(endMs, merged[removeEnd].endMs);
    removeEnd += 1;
  }
  merged.splice(removeStart, removeEnd - removeStart, { startMs, endMs });
}

function findFirstBusyIndex(merged: IntervalMs[], cursorMs: number, bufferMs: number): number {
  let lo = 0;
  let hi = merged.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (merged[mid].endMs + bufferMs <= cursorMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function plan(
  tasks: Task[],
  start: Date,
  end: Date,
  events: Busy[] = [],
  options: PlanOptions = {},
): PlanResult {
  const {
    workStart = 9,
    workEnd = 17,
    weekdays = [1, 2, 3, 4, 5],
    bufferMinutes = 0,
  } = options;
  const scheduled: PlanResult["scheduled"] = [];
  const scheduledById = new Map<string, { start: Date; end: Date }>();
  const unscheduled: PlanResult["unscheduled"] = [];
  const startMs = start.getTime();
  const endMs = end.getTime();
  const weekdaySet = new Set(weekdays);
  const pending = tasks
    .filter((t) => !t.done)
    .sort((a, b) => {
      if (options.preferLightTasks) {
        const aHasDeadline = Boolean(a.deadline);
        const bHasDeadline = Boolean(b.deadline);
        if (aHasDeadline !== bHasDeadline) return aHasDeadline ? -1 : 1;
        if (!aHasDeadline && !bHasDeadline) {
          const energyDiff =
            Number(a.energy !== "low") - Number(b.energy !== "low");
          if (energyDiff !== 0) return energyDiff;
        } else if (a.deadline !== b.deadline) {
          return (a.deadline ?? "").localeCompare(b.deadline ?? "");
        }
      }
      // Undated things must not take the time a deadline needs.
      const due = (t: Task) => (t.deadline ? new Date(t.deadline).getTime() : Number.POSITIVE_INFINITY);
      return b.priority - a.priority || (due(a) === due(b) ? 0 : due(a) - due(b)) || a.createdAt.localeCompare(b.createdAt);
    });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const cycleCache = new Map<string, boolean>();
  const detectCycle = (id: string, stack: Set<string>): boolean => {
    if (stack.has(id)) return true;
    const cached = cycleCache.get(id);
    if (cached !== undefined) return cached;
    stack.add(id);
    const deps = byId.get(id)?.dependsOn ?? [];
    let cycle = false;
    for (let i = 0; i < deps.length; i++) {
      if (detectCycle(deps[i], stack)) {
        cycle = true;
        break;
      }
    }
    stack.delete(id);
    if (!cycle) cycleCache.set(id, false);
    return cycle;
  };
  const zone = options.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const bufferMs = Math.max(0, bufferMinutes) * 60000;
  const rawBusy: IntervalMs[] = [];
  for (const e of events) {
    const s = new Date(e.start).getTime();
    const en = new Date(e.end).getTime();
    if (Number.isFinite(s) && Number.isFinite(en) && en > s) {
      rawBusy.push({ startMs: s, endMs: en });
    }
  }
  // Reserve valid user-locked slots before placing flexible tasks so higher-
  // priority flexible tasks never overlap a locked item.
  const lockedSlots = new Map<string, { start: Date; end: Date }>();
  for (const task of pending) {
    if (!task.locked || !task.fixedStart || !task.fixedEnd) continue;
    const fixedStart = new Date(task.fixedStart);
    const fixedEnd = new Date(task.fixedEnd);
    if (
      Number.isFinite(fixedStart.getTime()) &&
      Number.isFinite(fixedEnd.getTime()) &&
      fixedEnd > fixedStart
    ) {
      const fixed = { start: fixedStart, end: fixedEnd };
      lockedSlots.set(task.id, fixed);
      rawBusy.push({
        startMs: fixedStart.getTime(),
        endMs: fixedEnd.getTime(),
      });
    }
  }
  const mergedBusy = mergeBusyIntervals(rawBusy, bufferMs);

  // Reuse one Intl.DateTimeFormat instance per plan() call for speed on 5,000+ tasks.
  const wallFormatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const wall = (ms: number) => {
    const parts = wallFormatter.formatToParts(ms);
    let weekday = "Sun";
    let year = 0;
    let month = 0;
    let day = 0;
    let hour = 0;
    let minute = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.type === "weekday") weekday = part.value;
      else if (part.type === "year") year = Number(part.value);
      else if (part.type === "month") month = Number(part.value);
      else if (part.type === "day") day = Number(part.value);
      else if (part.type === "hour") hour = Number(part.value);
      else if (part.type === "minute") minute = Number(part.value);
    }
    return {
      day: WEEKDAYS_BY_NAME[weekday] ?? 0,
      minute: hour * 60 + minute,
      year,
      month,
      date: day,
    };
  };
  const startLocal = wall(startMs);
  const windowForDay = (local: ReturnType<typeof wall>) => {
    const isFirstDay =
      options.firstDayHours !== undefined &&
      local.year === startLocal.year &&
      local.month === startLocal.month &&
      local.date === startLocal.date;
    const daily = isFirstDay
      ? options.firstDayHours
      : options.weekdayHours?.[local.day];
    return {
      from: Math.round((daily?.start ?? workStart) * 60),
      to: Math.round((daily?.end ?? workEnd) * 60),
    };
  };
  const nextWorkday = (local: ReturnType<typeof wall>) => {
    let year = local.year;
    let month = local.month;
    let date = local.date;
    for (let i = 0; i < 8; i++) {
      const next = new Date(Date.UTC(year, month - 1, date + 1));
      year = next.getUTCFullYear();
      month = next.getUTCMonth() + 1;
      date = next.getUTCDate();
      const weekday = new Date(Date.UTC(year, month - 1, date)).getUTCDay();
      if (!weekdaySet.has(weekday)) continue;
      const daily = options.weekdayHours?.[weekday];
      const dayStart = daily?.start ?? workStart;
      const dayEnd = daily?.end ?? workEnd;
      if (dayEnd <= dayStart) continue;
      const parts = hourToParts(dayStart);
      return zonedDate(year, month, date, parts.hour, parts.minute, zone).getTime();
    }
    return endMs;
  };

  // Resolve locked items first (never move), then iterate flexible tasks so a
  // higher-priority dependent task waits for a lower-priority dependency.
  // Tasks waiting for a place are not placed at a time.
  const waiting: Task[] = [];
  for (const task of pending) {
    if (task.waitingForPlace) continue;
    if (task.locked) {
      const fixed = lockedSlots.get(task.id);
      if (fixed) {
        const pastDeadline =
          task.deadline && fixed.end > new Date(task.deadline);
        scheduled.push({
          task,
          slot: {
            ...fixed,
            reason: pastDeadline
              ? "User-locked time preserved exactly (past deadline)"
              : "User-locked time preserved exactly",
          },
        });
        scheduledById.set(task.id, fixed);
      } else {
        unscheduled.push({
          task,
          reason:
            task.fixedStart && task.fixedEnd
              ? "Locked item has an invalid fixed time; it was not moved"
              : "Locked item has no fixed time; it was not moved",
        });
      }
      continue;
    }
    if (task.dependsOn.length > 0 && detectCycle(task.id, new Set())) {
      unscheduled.push({ task, reason: "Dependency cycle detected" });
      continue;
    }
    if (
      task.preferredHours &&
      (!Number.isFinite(task.preferredHours.start) ||
        !Number.isFinite(task.preferredHours.end) ||
        task.preferredHours.end <= task.preferredHours.start)
    ) {
      unscheduled.push({
        task,
        reason: "Preferred hours must end after they start",
      });
      continue;
    }
    waiting.push(task);
  }

  const capacityRatio =
    options.firstDayCapacityRatio !== undefined &&
    Number.isFinite(options.firstDayCapacityRatio) &&
    options.firstDayCapacityRatio > 0 &&
    options.firstDayCapacityRatio < 1
      ? options.firstDayCapacityRatio
      : 1;

  // Monotonic lower bound: if a non-preferred task of duration D failed across
  // the full [startMs, endMs] horizon, no task of duration >= D starting at
  // or after startMs can fit either (busy intervals only grow).
  let minFailedNoPrefDuration = Infinity;
  let minFailedSoftPrefDuration = Infinity;

  let queue = waiting;
  while (queue.length > 0) {
    const nextQueue: Task[] = [];
    let progressed = false;
    for (const task of queue) {
      let unmet: string | undefined;
      let baseCursorMs = startMs;
      if (task.scheduledDate && /^\d{4}-\d{2}-\d{2}$/.test(task.scheduledDate)) {
        const y = Number(task.scheduledDate.slice(0, 4));
        const m = Number(task.scheduledDate.slice(5, 7));
        const d = Number(task.scheduledDate.slice(8, 10));
        const earliestMs = zonedDate(y, m, d, 0, 0, zone).getTime();
        if (Number.isFinite(earliestMs) && earliestMs > baseCursorMs) {
          baseCursorMs = earliestMs;
        }
      }
      const deps = task.dependsOn;
      for (let i = 0; i < deps.length; i++) {
        const depId = deps[i];
        if (byId.get(depId)?.done) continue;
        const depSlot = scheduledById.get(depId);
        if (!depSlot) {
          unmet = depId;
          break;
        }
        const depEnd = depSlot.end.getTime();
        if (depEnd > baseCursorMs) baseCursorMs = depEnd;
      }
      if (unmet) {
        nextQueue.push(task);
        continue;
      }
      progressed = true;
      const duration = Math.max(1, task.minutes) * 60000;
      // Too late already: it still needs a place, as soon as possible.
      const late = Boolean(task.deadline) && new Date(task.deadline!).getTime() <= startMs;
      const deadlineMs = task.deadline && !late
        ? Math.min(endMs, new Date(task.deadline).getTime())
        : endMs;

      const searchSlot = (
        prefHours: DayHours | undefined,
        prefKind: "user" | "learned" | "none",
      ) => {
        let cursorMs = baseCursorMs;
        let busyIdx = findFirstBusyIndex(mergedBusy, cursorMs, bufferMs);
        while (cursorMs < endMs) {
          const local = wall(cursorMs);
          const dayWindow = windowForDay(local);
          const isFirstDay =
            local.year === startLocal.year &&
            local.month === startLocal.month &&
            local.date === startLocal.date;
          let workFrom = dayWindow.from;
          let workTo = dayWindow.to;
          if (prefHours) {
            const prefFrom = Math.round(prefHours.start * 60);
            const prefTo = Math.round(prefHours.end * 60);
            const scaledPrefTo =
              isFirstDay && capacityRatio < 1
                ? prefFrom + Math.floor((prefTo - prefFrom) * capacityRatio)
                : prefTo;
            workFrom = Math.max(dayWindow.from, prefFrom);
            workTo = Math.min(dayWindow.to, scaledPrefTo);
          }
          if (
            !weekdaySet.has(local.day) ||
            workTo <= workFrom ||
            local.minute >= workTo
          ) {
            cursorMs = nextWorkday(local);
            while (
              busyIdx < mergedBusy.length &&
              mergedBusy[busyIdx].endMs + bufferMs <= cursorMs
            ) {
              busyIdx += 1;
            }
            continue;
          }
          if (local.minute < workFrom) {
            const parts = hourToParts(workFrom / 60);
            const dayStartMs = zonedDate(
              local.year,
              local.month,
              local.date,
              parts.hour,
              parts.minute,
              zone,
            ).getTime();
            cursorMs =
              dayStartMs > cursorMs
                ? dayStartMs
                : cursorMs + (workFrom - local.minute) * 60000;
            while (
              busyIdx < mergedBusy.length &&
              mergedBusy[busyIdx].endMs + bufferMs <= cursorMs
            ) {
              busyIdx += 1;
            }
            continue;
          }
          const finishMs = cursorMs + duration;
          if (finishMs > endMs || finishMs > deadlineMs) {
            if (finishMs > deadlineMs) return undefined;
            cursorMs = nextWorkday(local);
            continue;
          }
          const finishLocal = wall(finishMs);
          const sameDay =
            finishLocal.year === local.year &&
            finishLocal.month === local.month &&
            finishLocal.date === local.date;
          if (finishLocal.minute > workTo || !sameDay) {
            cursorMs = nextWorkday(local);
            while (
              busyIdx < mergedBusy.length &&
              mergedBusy[busyIdx].endMs + bufferMs <= cursorMs
            ) {
              busyIdx += 1;
            }
            continue;
          }
          while (
            busyIdx < mergedBusy.length &&
            mergedBusy[busyIdx].endMs + bufferMs <= cursorMs
          ) {
            busyIdx += 1;
          }
          if (
            busyIdx >= mergedBusy.length ||
            mergedBusy[busyIdx].startMs >= finishMs + bufferMs
          ) {
            return {
              chosen: new Date(cursorMs),
              chosenWindow: dayWindow,
              chosenPreferred:
                prefHours ? { from: workFrom, to: workTo } : undefined,
              prefKind,
            };
          }
          cursorMs = mergedBusy[busyIdx].endMs + bufferMs;
          busyIdx += 1;
        }
        return undefined;
      };

      const softValid =
        !task.preferredHours &&
        options.softPreferredHours &&
        Number.isFinite(options.softPreferredHours.start) &&
        Number.isFinite(options.softPreferredHours.end) &&
        options.softPreferredHours.end > options.softPreferredHours.start
          ? options.softPreferredHours
          : undefined;

      let found:
        | {
            chosen: Date;
            chosenWindow: { from: number; to: number };
            chosenPreferred: { from: number; to: number } | undefined;
            prefKind: "user" | "learned" | "none";
          }
        | undefined;

      if (task.preferredHours) {
        found = searchSlot(task.preferredHours, "user");
      } else {
        if (softValid && duration < minFailedSoftPrefDuration) {
          found = searchSlot(softValid, "learned");
          if (!found && baseCursorMs === startMs && deadlineMs >= endMs) {
            minFailedSoftPrefDuration = Math.min(
              minFailedSoftPrefDuration,
              duration,
            );
          }
        }
        if (!found && duration < minFailedNoPrefDuration) {
          found = searchSlot(undefined, "none");
          if (!found && baseCursorMs === startMs && deadlineMs >= endMs) {
            minFailedNoPrefDuration = Math.min(
              minFailedNoPrefDuration,
              duration,
            );
          }
        }
      }

      if (found) {
        const slot = {
          start: found.chosen,
          end: new Date(found.chosen.getTime() + duration),
          reason:
            `Earliest free ${options.zone ?? "local-time"} slot within ` +
            `${
              found.chosenPreferred
                ? `${found.prefKind === "learned" ? "learned hours" : "preferred hours"} ` +
                  `(${formatMinutes(found.chosenPreferred.from)}-` +
                  `${formatMinutes(found.chosenPreferred.to)}) within `
                : ""
            }working hours (${formatMinutes(found.chosenWindow.from)}-` +
            `${formatMinutes(found.chosenWindow.to)}), after dependencies and ` +
            (late ? "as soon as possible because it is overdue" : "before deadline"),
        };
        scheduled.push({ task, slot });
        scheduledById.set(task.id, slot);
        insertBusyInterval(
          mergedBusy,
          { startMs: slot.start.getTime(), endMs: slot.end.getTime() },
          bufferMs,
        );
      } else {
        unscheduled.push({
          task,
          reason: task.deadline && !late
            ? "No free working-hours slot can finish before the deadline"
            : "No free working-hours slot in the planning window",
        });
      }
    }
    if (!progressed) {
      for (const task of nextQueue) {
        const dep = task.dependsOn.find(
          (id) => !byId.get(id)?.done && !scheduledById.has(id),
        );
        unscheduled.push({
          task,
          reason:
            dep && byId.has(dep)
              ? `Waiting for dependency: ${byId.get(dep)!.title}`
              : `Missing dependency: ${dep}`,
        });
      }
      break;
    }
    queue = nextQueue;
  }
  return { scheduled, unscheduled };
}
