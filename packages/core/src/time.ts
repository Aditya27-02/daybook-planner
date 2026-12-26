export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return (
    Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 10) === value
  );
}

export function parseValidDateMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const datePrefix = trimmed.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\D|$)/,
  );
  if (datePrefix) {
    const isoPrefix =
      `${datePrefix[1]}-${datePrefix[2].padStart(2, "0")}-` +
      datePrefix[3].padStart(2, "0");
    if (!isValidIsoDate(isoPrefix)) return null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

const zonedPartsFormatters = new Map<string, Intl.DateTimeFormat>();

function getZonedPartsFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = zonedPartsFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    zonedPartsFormatters.set(zone, formatter);
  }
  return formatter;
}

/** Convert a wall-clock date/time in an IANA zone to an instant. Gaps move forward
 * by the transition; overlaps use the earlier instant. */
export function zonedDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  zone: string,
): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const formatter = getZonedPartsFormatter(zone);
  const parts = (date: Date) =>
    Object.fromEntries(
      formatter.formatToParts(date).map((p) => [p.type, Number(p.value)]),
    );
  const offset = (instant: number) => {
    const p = parts(new Date(instant));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - instant;
  };
  let guess = target - offset(target);
  for (let i = 0; i < 4; i++) guess = target - offset(guess);
  const exact = [
    guess - 3600000,
    guess,
    guess + 3600000,
    guess - 7200000,
    guess + 7200000,
  ]
    .filter((x) => {
      const p = parts(new Date(x));
      return (
        p.year === year &&
        p.month === month &&
        p.day === day &&
        p.hour === hour &&
        p.minute === minute
      );
    })
    .sort((a, b) => a - b);
  if (exact.length) return new Date(exact[0]);
  // Gap: shift the requested wall time by the offset jump, preserving minutes.
  const before = offset(target - 12 * 3600000);
  return new Date(target - before);
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatClock24(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Format a local date as "Today, 10:00", "Tomorrow, 10:00", or "Fri, Dec 25, 10:00". */
export function formatFriendlyDate(date: Date, now = new Date()): string {
  const time = formatClock24(date);
  if (sameLocalDay(date, now)) return `Today, ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (sameLocalDay(date, tomorrow)) return `Tomorrow, ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameLocalDay(date, yesterday)) return `Yesterday, ${time}`;
  const day = date.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return `${day}, ${time}`;
}

/** Format a start-end range using a friendly day label, e.g. "Today, 09:00–09:30". */
export function formatFriendlyRange(
  start: Date,
  end: Date,
  now = new Date(),
): string {
  const prefix = formatFriendlyDate(start, now);
  if (sameLocalDay(start, end)) {
    return `${prefix}–${formatClock24(end)}`;
  }
  return `${prefix}–${formatFriendlyDate(end, now)}`;
}
