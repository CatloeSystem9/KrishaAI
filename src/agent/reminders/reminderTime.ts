/**
 * Reminders & Alarms — timezone-correct time maths.
 *
 * Everything here is pure and dependency-free: no `fs`, no `path`, no DOM.
 * The same code resolves a wall-clock time in the user's own zone on the
 * server and in the browser, so a reminder never lands an hour off because
 * the server and the laptop are in different places.
 *
 * The zone maths uses `Intl.DateTimeFormat` — the platform's own IANA
 * database — instead of a hand-rolled offset table. That means real DST
 * transitions are handled: a reminder set for 07:00 stays at 07:00 across
 * the spring-forward and fall-back boundaries.
 *
 * The core idea (the standard wall-clock → instant conversion):
 *
 *   1. Read the wall clock that `tz` shows for a candidate instant.
 *   2. The DIFFERENCE between that wall clock (read as if it were UTC) and
 *      the candidate instant is the zone's offset.
 *   3. To go the other way: guess the instant, measure the offset there,
 *      and subtract it. One refinement pass settles DST boundaries.
 */

export interface ZonedParts {
  year: number;
  /** 1-12 */
  month: number;
  /** 1-31 */
  day: number;
  /** 0-23 */
  hour: number;
  /** 0-59 */
  minute: number;
  /** 0-59 */
  second: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

/** The host's IANA zone (e.g. "Asia/Kolkata"). */
export function getSystemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Is this a zone the platform actually knows? */
export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalise a zone name. An unknown zone falls back to UTC rather than
 * throwing — a reminder must still schedule, even if it loses the local
 * wall clock.
 */
export function normalizeTimeZone(timeZone?: string | null): string {
  if (timeZone && isValidTimeZone(timeZone)) return timeZone;
  return 'UTC';
}

/** The wall clock `timeZone` shows for a given instant. */
export function getZonedParts(instant: number, timeZone: string): ZonedParts {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: normalizeTimeZone(timeZone),
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  const parts = dtf.formatToParts(new Date(instant));
  const read: Record<string, string> = {};
  for (const part of parts) read[part.type] = part.value;

  const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

  // Some ICU builds emit hour "24" for midnight under h23; normalise it.
  let hour = parseInt(read.hour ?? '0', 10);
  if (!Number.isFinite(hour)) hour = 0;
  if (hour === 24) hour = 0;

  return {
    year: parseInt(read.year ?? '1970', 10),
    month: parseInt(read.month ?? '1', 10),
    day: parseInt(read.day ?? '1', 10),
    hour,
    minute: parseInt(read.minute ?? '0', 10),
    second: parseInt(read.second ?? '0', 10),
    weekday: WEEKDAYS[read.weekday ?? 'Sun'] ?? 0,
  };
}

/**
 * The zone's UTC offset in milliseconds at a given instant
 * (positive east of Greenwich).
 */
export function getZoneOffsetMs(instant: number, timeZone: string): number {
  const p = getZonedParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - instant;
}

/**
 * The instant (epoch ms) at which the given wall clock occurs in the zone.
 *
 * DST-safe: a time that does not exist (spring-forward gap) lands on the
 * first valid instant after the gap; a time that occurs twice (fall-back)
 * resolves to the FIRST occurrence.
 */
export function zonedWallClockToInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
  second = 0
): number {
  const tz = normalizeTimeZone(timeZone);
  const naive = Date.UTC(year, month - 1, day, hour, minute, second);

  // First guess: assume the offset that applies at the naive instant.
  let offset = getZoneOffsetMs(naive, tz);
  let instant = naive - offset;

  // Refine: the offset at the candidate instant may differ (DST boundary).
  const refined = getZoneOffsetMs(instant, tz);
  if (refined !== offset) {
    offset = refined;
    instant = naive - offset;
  }
  return instant;
}

/**
 * The next instant at which the zone's wall clock reads `hour:minute`,
 * starting from `fromInstant`.
 *
 * `inclusive` returns the same day's occurrence when it has not passed yet.
 */
export function nextDailyInstant(
  hour: number,
  minute: number,
  timeZone: string,
  fromInstant: number,
  inclusive = true
): number {
  const tz = normalizeTimeZone(timeZone);
  const start = getZonedParts(fromInstant, tz);

  let candidate = zonedWallClockToInstant(start.year, start.month, start.day, hour, minute, tz);
  if (candidate < fromInstant || (!inclusive && candidate === fromInstant)) {
    // Move to the next calendar day in the zone.
    const nextDay = new Date(Date.UTC(start.year, start.month - 1, start.day) + 86_400_000);
    candidate = zonedWallClockToInstant(
      nextDay.getUTCFullYear(),
      nextDay.getUTCMonth() + 1,
      nextDay.getUTCDate(),
      hour,
      minute,
      tz
    );
  }
  return candidate;
}

/**
 * The next instant at which the zone's wall clock reads `hour:minute` on the
 * given weekday (0 = Sunday). Used for weekly recurrences.
 */
export function nextWeeklyInstant(
  hour: number,
  minute: number,
  weekday: number,
  timeZone: string,
  fromInstant: number
): number {
  const tz = normalizeTimeZone(timeZone);
  const start = getZonedParts(fromInstant, tz);
  const current = start.weekday;

  let dayShift = (weekday - current + 7) % 7;
  const sameDay = zonedWallClockToInstant(start.year, start.month, start.day, hour, minute, tz);
  if (dayShift === 0 && sameDay > fromInstant) return sameDay;

  const nextDay = new Date(Date.UTC(start.year, start.month - 1, start.day) + dayShift * 86_400_000);
  return zonedWallClockToInstant(
    nextDay.getUTCFullYear(),
    nextDay.getUTCMonth() + 1,
    nextDay.getUTCDate(),
    hour,
    minute,
    tz
  );
}

/**
 * The next occurrence of a monthly recurrence: the same day-of-month and
 * time, clamped to the last valid day of the target month (a reminder on the
 * 31st becomes the 30th in November — never the 1st of December).
 */
export function nextMonthlyInstant(
  dayOfMonth: number,
  hour: number,
  minute: number,
  timeZone: string,
  fromInstant: number
): number {
  const tz = normalizeTimeZone(timeZone);
  const start = getZonedParts(fromInstant, tz);

  const attempt = (year: number, month: number): number => {
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const day = Math.min(dayOfMonth, daysInMonth);
    return zonedWallClockToInstant(year, month, day, hour, minute, tz);
  };

  let candidate = attempt(start.year, start.month);
  if (candidate > fromInstant) return candidate;
  const nextMonthStart = new Date(Date.UTC(start.year, start.month - 1, 1) + 32 * 86_400_000);
  return attempt(nextMonthStart.getUTCFullYear(), nextMonthStart.getUTCMonth() + 1);
}

/** The next occurrence of a yearly recurrence (same month + day + time). */
export function nextYearlyInstant(
  month: number,
  dayOfMonth: number,
  hour: number,
  minute: number,
  timeZone: string,
  fromInstant: number
): number {
  const tz = normalizeTimeZone(timeZone);
  const start = getZonedParts(fromInstant, tz);
  const daysInMonth = new Date(Date.UTC(start.year, month, 0)).getUTCDate();
  const day = Math.min(dayOfMonth, daysInMonth);

  let candidate = zonedWallClockToInstant(start.year, month, day, hour, minute, tz);
  if (candidate > fromInstant) return candidate;
  return zonedWallClockToInstant(start.year + 1, month, day, hour, minute, tz);
}

/** Format an instant in a zone — "7:00 AM". */
export function formatTimeInZone(instant: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: normalizeTimeZone(timeZone),
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(instant));
  } catch {
    return '';
  }
}

/** Format an instant in a zone — "Dec 5". */
export function formatDateInZone(instant: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: normalizeTimeZone(timeZone),
      month: 'short',
      day: 'numeric',
    }).format(new Date(instant));
  } catch {
    return '';
  }
}

/** Format an instant in a zone — "Friday, Dec 5, 2026". */
export function formatFullInZone(instant: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: normalizeTimeZone(timeZone),
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(instant));
  } catch {
    return '';
  }
}

/**
 * "in about 18 hours" / "12 minutes ago" — a coarse, honest distance label.
 *
 * The direction is never faked: a past instant reads "… ago", a future one
 * reads "in …".
 */
export function formatRelative(instant: number, now: number): string {
  const diff = instant - now;
  const abs = Math.abs(diff);
  const minute = 60_000;
  const hour = 3_600_000;
  const day = 86_400_000;

  const future = diff >= 0;
  const phrase = (value: number, unit: string) =>
    future
      ? `in ${value} ${unit}${value === 1 ? '' : 's'}`
      : `${value} ${unit}${value === 1 ? '' : 's'} ago`;

  if (abs < minute) return future ? 'in under a minute' : 'just now';
  if (abs < hour) return phrase(Math.round(abs / minute), 'minute');
  if (abs < day) return phrase(Math.round(abs / hour), 'hour');
  const days = Math.round(abs / day);
  if (days <= 30) return phrase(days, 'day');
  const months = Math.round(days / 30);
  if (months <= 12) return phrase(months, 'month');
  return phrase(Math.round(months / 12), 'year');
}
