export type SleepCheckIn = {
  usualBed: string;
  usualWake: string;
  actualBed: string;
  actualWake: string;
};

export type SleepPlanChange = {
  capacityRatio: number;
  rebuildFrom: Date;
  preferLightTasks: boolean;
  movedFlexibleTasks: boolean;
  reason: string;
};

function parseClock(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error("Sleep times must use HH:MM.");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error("Sleep time is outside the day.");
  return hour * 60 + minute;
}

function duration(bed: number, wake: number): number {
  return (wake - bed + 1440) % 1440 || 1440;
}

function signedMinuteDiff(actual: number, usual: number): number {
  return (((actual - usual + 720) % 1440) + 1440) % 1440 - 720;
}

export function replanAfterSleep(
  input: SleepCheckIn,
  now = new Date(),
): SleepPlanChange {
  const usualBed = parseClock(input.usualBed);
  const usualWake = parseClock(input.usualWake);
  const actualBed = parseClock(input.actualBed);
  const wake = parseClock(input.actualWake);
  const usual = duration(usualBed, usualWake);
  const actual = duration(actualBed, wake);
  const localWake = new Date(now);
  localWake.setHours(Math.floor(wake / 60), wake % 60, 0, 0);
  const ratio =
    actual >= usual - 30 ? 1 : Math.max(0.5, Math.min(1, actual / usual));
  const wakeDiff = signedMinuteDiff(wake, usualWake);
  const late = wakeDiff > 30;
  const early = wakeDiff < -30;
  const short = ratio < 1;
  const reasons = [
    short
      ? `Sleep was ${Math.round(usual - actual)} minutes shorter ` +
        `than your usual ${input.usualBed}–${input.usualWake}.`
      : "Sleep duration was close to your usual night.",
    late
      ? "The day starts from your later wake time."
      : early
        ? "The day rebuilds from your earlier wake time."
        : "The day starts from your actual wake time.",
  ];
  return {
    capacityRatio: ratio,
    rebuildFrom: localWake,
    preferLightTasks: short,
    movedFlexibleTasks: short || late || early,
    reason: reasons.join(" "),
  };
}
