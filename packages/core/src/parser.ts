export type QuickAdd = { title: string; minutes: number; due?: string; recurrence?: string };
const REPEATS: Record<string, string> = { day: "FREQ=DAILY", week: "FREQ=WEEKLY", month: "FREQ=MONTHLY", year: "FREQ=YEARLY", weekday: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" };
const days: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};
const dayNames =
  "sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?";

export function parseQuickAdd(input: string, now = new Date()): QuickAdd {
  let title = input.trim();
  let minutes = 30;
  let due: Date | undefined;

  const comboDuration = title.match(
    /\b(\d+)\s*(?:h|hr|hrs|hour|hours)\s*(\d+)\s*(?:m|min|mins|minute|minutes)\b/i,
  );
  if (comboDuration) {
    minutes = Number(comboDuration[1]) * 60 + Number(comboDuration[2]);
    title = title.replace(comboDuration[0], " ");
  } else {
    const duration = title.match(
      /\b(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\b/i,
    );
    if (duration) {
      minutes = Number(duration[1]) * (/^h/i.test(duration[2]) ? 60 : 1);
      title = title.replace(duration[0], " ");
    }
  }

  const recurrence = title.match(
    /\bevery\s+(day|week|month|year|weekday)s?\b/i,
  );
  if (recurrence) title = title.replace(recurrence[0], " ");

  const beforePattern = new RegExp(
    `\\bbefore\\s+(today|tomorrow|tonight|(?:next\\s+)?(?:${dayNames}))\\b`,
    "i",
  );
  const dayTimePattern = new RegExp(
    `\\b(today|tomorrow|(?:next\\s+)?(?:${dayNames}))\\s+(?:at\\s+)?(\\d{1,2})(?::(\\d\\d))?\\s*(am|pm)?\\b`,
    "i",
  );
  const beforeDayTimePattern = new RegExp(
    `\\bbefore\\s+(today|tomorrow|(?:next\\s+)?(?:${dayNames}))\\s+(?:at\\s+)?(\\d{1,2})(?::(\\d\\d))?\\s*(am|pm)?\\b`,
    "i",
  );
  const tonightPattern = /\btonight\b/i;

  const beforeDayTime = title.match(beforeDayTimePattern);
  const before = beforeDayTime ? null : title.match(beforePattern);
  const at = beforeDayTime ? null : title.match(dayTimePattern);
  const tonight =
    !beforeDayTime && !before && !at ? title.match(tonightPattern) : null;
  // "buy milk today", "on Friday call mum": only at the ends, so "watch Friday Night Lights" keeps its name.
  const wholeDay =
    !beforeDayTime && !before && !at && !tonight
      ? (title.match(new RegExp(`\\s(?:on\\s+|by\\s+)?(today|tomorrow|(?:next\\s+)?(?:${dayNames}))[.!]?\\s*$`, "i")) ??
        title.match(new RegExp(`^(?:on\\s+)?(today|tomorrow|(?:next\\s+)?(?:${dayNames})),?\\s(?=\\s*\\S)`, "i")))
      : null;

  const matchedTime = beforeDayTime ?? at;
  const matchedClause = beforeDayTime ?? at ?? before ?? tonight ?? wholeDay;
  const token = (matchedClause?.[1] ?? (tonight ? "tonight" : ""))
    .toLowerCase()
    .replace(/^next\s+/, "");

  if (matchedClause) {
    const candidate = new Date(now);
    if (token === "tomorrow") candidate.setDate(candidate.getDate() + 1);
    else if (token !== "today" && token !== "tonight") {
      const d = days[token.slice(0, 3)];
      if (d !== undefined) {
        candidate.setDate(
          candidate.getDate() + ((d - candidate.getDay() + 7) % 7 || 7),
        );
      }
    }

    let validTime = true;
    if (matchedTime) {
      let hour = Number(matchedTime[2]);
      const minute = Number(matchedTime[3] || 0);
      const meridiem = matchedTime[4]?.toLowerCase();
      if (minute < 0 || minute > 59) validTime = false;
      else if (meridiem) {
        if (hour < 1 || hour > 12) validTime = false;
        else if (meridiem === "pm" && hour < 12) hour += 12;
        else if (meridiem === "am" && hour === 12) hour = 0;
      } else if (hour < 0 || hour > 23) validTime = false;
      if (validTime) candidate.setHours(hour, minute, 0, 0);
    } else if (token === "tonight") {
      candidate.setHours(20, 0, 0, 0);
    } else if (wholeDay) {
      candidate.setHours(23, 59, 0, 0);
    } else {
      candidate.setHours(17, 0, 0, 0);
    }

    if (validTime) {
      due = candidate;
      title = title.replace(matchedClause[0], " ");
    }
  }

  title = title.replace(/\s+/g, " ").trim() || input.trim();
  const repeats = recurrence && REPEATS[recurrence[1].toLowerCase()];
  return { title, minutes, ...(due ? { due: due.toISOString() } : {}), ...(repeats ? { recurrence: repeats } : {}) };
}
