/**
 * Reminders & Alarms — deterministic natural-language parsing.
 *
 * Krisha's understanding of a reminder request is DETERMINISTIC on purpose:
 * the time semantics (which day, which hour, which zone) are exactly the
 * part a language model is worst at and the part the user cannot afford to
 * get wrong. The model may phrase the confirmation; it does not decide when
 * the alarm rings.
 *
 * The parser is pure and dependency-free (no `fs`, no `path`, no DOM) so it
 * runs identically on the server and in the browser, and so it can be tested
 * exhaustively without a clock, a network or a filesystem.
 *
 * Honesty rules:
 *  - A request WITHOUT a resolvable time returns a CLARIFICATION, never a
 *    guess. "Remind me tomorrow" asks what time; it does not silently pick 9.
 *  - A time in the past is moved forward to the next sensible occurrence,
 *    and the result says so.
 *  - An unrecognised zone falls back to UTC rather than throwing.
 */
import type {
  ReminderParseOptions,
  ReminderParseResult,
  ReminderRecurrence,
} from './reminderTypes';
import {
  formatFullInZone,
  getSystemTimeZone,
  getZonedParts,
  nextDailyInstant,
  nextMonthlyInstant,
  nextWeeklyInstant,
  nextYearlyInstant,
  normalizeTimeZone,
  zonedWallClockToInstant,
} from './reminderTime';

// ---------------------------------------------------------------- zone table

/** Common zone abbreviations → IANA. */
const ZONE_ABBREVIATIONS: Record<string, string> = {
  utc: 'UTC',
  gmt: 'UTC',
  z: 'UTC',
  ist: 'Asia/Kolkata',
  pkst: 'Asia/Karachi',
  gst: 'Asia/Dubai',
  bdt: 'Asia/Dhaka',
  npt: 'Asia/Kathmandu',
  sgt: 'Asia/Singapore',
  hkt: 'Asia/Hong_Kong',
 ict: 'Asia/Bangkok',
  wib: 'Asia/Jakarta',
  myt: 'Asia/Kuala_Lumpur',
  kst: 'Asia/Seoul',
  jst: 'Asia/Tokyo',
  aest: 'Australia/Sydney',
  aedt: 'Australia/Sydney',
  nzst: 'Pacific/Auckland',
  est: 'America/New_York',
  edt: 'America/New_York',
  et: 'America/New_York',
  cst: 'America/Chicago',
  cdt: 'America/Chicago',
  ct: 'America/Chicago',
  mst: 'America/Denver',
  pst: 'America/Los_Angeles',
  pdt: 'America/Los_Angeles',
  pt: 'America/Los_Angeles',
  akst: 'America/Anchorage',
  hst: 'Pacific/Honolulu',
  bst: 'Europe/London',
  cet: 'Europe/Paris',
  cest: 'Europe/Paris',
  eet: 'Europe/Kiev',
  eest: 'Europe/Kiev',
  msk: 'Europe/Moscow',
  wet: 'Europe/Lisbon',
  aest2: 'Africa/Cairo',
  eat: 'Africa/Nairobi',
  wat: 'Africa/Lagos',
  cat: 'Africa/Harare',
  sast: 'Africa/Johannesburg',
};
// ------------------------------------------------------------------ weekdays

const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY_LOOKUP: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const MONTH_LOOKUP: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

/** Time-of-day words and the hour they imply. */
const DAYPART_HOURS: Record<string, number> = {
  morning: 9,
  afternoon: 14,
  noon: 12,
  midday: 12,
  evening: 18,
  night: 21,
  tonight: 20,
  midnight: 0,
};

/** Milliseconds per unit, for relative offsets. */
const UNIT_MS: Record<string, number> = {
  second: 1000, sec: 1000, secs: 1000, seconds: 1000,
  minute: 60_000, min: 60_000, mins: 60_000, minutes: 60_000,
  hour: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hours: 3_600_000,
  day: 86_400_000, days: 86_400_000,
  week: 604_800_000, weeks: 604_800_000,
  month: 2_592_000_000, months: 2_592_000_000,
  year: 31_536_000_000, years: 31_536_000_000,
};

/** The trigger phrases that introduce a reminder request. */
const TRIGGER_PREFIX =
  /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|would\s+you\s+)?(?:set\s+(?:a|an|the)\s+)?(?:reminder|alarm|alert)\s+(?:for|about|to|that)\s+/i;
const REMIND_PREFIX =
  /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|would\s+you\s+)?remind\s+me\s+(?:to\s+|about\s+|that\s+|of\s+)?/i;

/** Words that mean "list my reminders". */
const LIST_RE =
  /\b(?:list|show|display|see|what(?:'s| is| are)?|which|any|my|all)\b[^.]{0,24}\b(?:reminders?|alarms?)\b/i;
const CANCEL_RE = /\b(?:cancel|delete|remove|drop|clear|get rid of)\b[^.]{0,32}\b(?:reminders?|alarms?)\b/i;
const COMPLETE_RE = /\b(?:mark|complete|finish|done|check off|tick off)\b[^.]{0,32}\b(?:reminders?|alarms?)\b/i;
const UPDATE_RE = /\b(?:reschedule|change|move|postpone|shift|delay|push back|bring forward)\b[^.]{0,32}\b(?:reminders?|alarms?)\b/i;
/**
 * The CREATE sense only.
 *
 * It must NOT match the bare noun ("cancel the dentist reminder" mentions
 * "reminder" but creates nothing), so the verb form is required here.
 */
const CREATE_RE =
  /\b(?:remind\s+me|remind\s+us|set\s+(?:a|an|the)\s+reminder|create\s+(?:a|an|the)\s+reminder|add\s+(?:a|an|the)\s+reminder|make\s+(?:a|an|the)\s+reminder|schedule\s+(?:a|an|the)\s+reminder|reminder\s+for)\b/i;
/**
 * A KNOWN zone abbreviation — but only in a TIME CONTEXT.
 *
 * The context is required on purpose: without it ("… to eat") an ordinary
 * English word would be read as a zone abbreviation and the rest of the parse
 * would be broken. Only a clock ("7 AM IST") or a preposition ("in CET")
 * introduces a zone.
 */
const ABBREVIATION_CONTEXT_RE =
  /\b(?:(?:\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)\s+)|(?:(?:in|at|on|for)\s+))([a-z]{2,5})\b/i;

// -------------------------------------------------------------------- helpers

/** A mutable view of the request text; matched spans are consumed out. */
class Workbench {
  public text: string;
  constructor(text: string) {
    this.text = text;
  }

  /** Consume the first match of `re` and return its groups, or null. */
  public consume(re: RegExp): RegExpMatchArray | null {
    const m = this.text.match(re);
    if (!m || m.index === undefined) return null;
    this.text = `${this.text.slice(0, m.index)} ${this.text.slice(m.index + m[0].length)}`;
    return m;
  }

  /** Consume `re` only if it matches — returns the groups without consuming. */
  public peek(re: RegExp): RegExpMatchArray | null {
    return this.text.match(re);
  }

  /**
   * Consume an exact literal (case-insensitively).
   *
   * Used for zone names, whose canonical casing matters and therefore cannot
   * be taken from the lower-cased workbench text.
   */
  public consumeLiteral(literal: string): boolean {
    const index = this.text.toLowerCase().indexOf(literal.toLowerCase());
    if (index === -1) return false;
    this.text = `${this.text.slice(0, index)} ${this.text.slice(index + literal.length)}`;
    return true;
  }
}

interface ClockSpec {
  hour: number;
  minute: number;
  /** The raw text that produced it. */
  source: string;
}

interface DaySpec {
  kind: 'today' | 'tomorrow' | 'day_after_tomorrow' | 'weekday' | 'date' | 'next_week' | 'weekend';
  /** For 'weekday': 0 = Sunday. */
  weekday?: number;
  /** For 'date': the calendar parts. */
  year?: number;
  month?: number;
  day?: number;
}

function cleanTitle(raw: string): string {
  let text = raw.replace(/[\s,;]+$/, '').replace(/\s{2,}/g, ' ').trim();
  // Strip the leading connectives the trigger phrase left behind ("… at to
  // submit my homework" → "submit my homework"). Repeatedly, because there
  // can be more than one.
  for (let i = 0; i < 4; i++) {
    const stripped = text.replace(/^(?:to|that|about|for|of|at)(?:\s+|$)/i, '').trim();
    if (stripped === text) break;
    text = stripped;
  }
  return text;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

// ------------------------------------------------------------------- parsing

/**
 * Parse a natural-language reminder request.
 *
 * Returns what the user asked for — or, when the time is not resolvable, a
 * clarification the caller must ask for.
 */
export function parseReminderRequest(
  text: string,
  options: ReminderParseOptions = {}
): ReminderParseResult {
  const now = options.now ?? Date.now();
  const timezone = normalizeTimeZone(options.timezone ?? getSystemTimeZone());
  const original = (text ?? '').trim();
  if (!original) {
    return { kind: 'unknown', sourceText: original, clarification: 'What should I remind you about?' };
  }

  const lower = original.toLowerCase();

  // ── 1. Which operation is this? ─────────────────────────────────────────
  const mentionsReminder = /\b(?:reminders?|alarms?)\b/.test(lower);
  const cancelAll = /\b(?:all|everything)\b/.test(lower) && CANCEL_RE.test(lower);

  if (mentionsReminder && !CREATE_RE.test(lower)) {
    // "reminders" with no create verb — but "remind me" also contains "remind".
    const onlyReminderNoun = !/\bremind\s+(?:me|that|to)\b/i.test(lower);
    if (onlyReminderNoun) {
      if (CANCEL_RE.test(lower)) return parseTargetOperation(original, 'cancel', cancelAll);
      if (COMPLETE_RE.test(lower)) return parseTargetOperation(original, 'complete', false);
      if (UPDATE_RE.test(lower)) return parseTargetOperation(original, 'update', false);
      if (LIST_RE.test(lower)) return { kind: 'list', sourceText: original };
    }
  }
  if (CANCEL_RE.test(lower) && !CREATE_RE.test(lower)) return parseTargetOperation(original, 'cancel', cancelAll);
  if (COMPLETE_RE.test(lower) && !CREATE_RE.test(lower)) return parseTargetOperation(original, 'complete', false);
  if (UPDATE_RE.test(lower) && !CREATE_RE.test(lower)) return parseTargetOperation(original, 'update', false);

  // ── 2. Strip the trigger phrase ─────────────────────────────────────────
  let body = original;
  const triggerMatch = body.match(TRIGGER_PREFIX) ?? body.match(REMIND_PREFIX);
  if (triggerMatch) body = body.slice(triggerMatch[0].length);
  body = body.trim();

  const wb = new Workbench(body.toLowerCase());

  // ── 3. Time zone ────────────────────────────────────────────────────────
  // A zone named in the request wins over the user's default zone. The
  // IANA form is matched against the ORIGINAL text so its canonical casing
  // survives; the abbreviation form only matches KNOWN abbreviations, and
  // nothing is consumed unless it actually resolves to a zone.
  let zone = timezone;
  const ianaMatch = original.match(/\b([A-Za-z]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)\b/);
  if (ianaMatch && isUsableZone(ianaMatch[1])) {
    zone = ianaMatch[1];
    wb.consumeLiteral(ianaMatch[1]);
  } else {
    // A common abbreviation — but only in a time context ("7 AM IST", "in CET").
    const abbrevMatch = wb.peek(ABBREVIATION_CONTEXT_RE);
    if (abbrevMatch && abbrevMatch[2] && abbrevMatch.index !== undefined) {
      const word = abbrevMatch[2].toLowerCase();
      const mapped = ZONE_ABBREVIATIONS[word];
      if (mapped) {
        zone = mapped;
        // Consume ONLY the abbreviation — the clock in front of it must
        // survive for the time-of-day parse.
        const start = abbrevMatch.index + abbrevMatch[0].length - abbrevMatch[2].length;
        wb.text = `${wb.text.slice(0, start)} ${wb.text.slice(start + abbrevMatch[2].length)}`;
      }
    }
  }

  // ── 4. Recurrence ───────────────────────────────────────────────────────
  let recurrence: ReminderRecurrence = 'none';
  const weekdays: number[] = [];
  const recurrenceMatch = wb.consume(
    /\bevery\s+(day|daily|morning|evening|night|weekday|weekdays|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|month|year)\b/
  );
  if (recurrenceMatch) {
    const word = recurrenceMatch[1];
    if (word === 'day' || word === 'daily') recurrence = 'daily';
    else if (word === 'morning' || word === 'evening' || word === 'night') recurrence = 'daily';
    else if (word === 'weekday' || word === 'weekdays') recurrence = 'weekdays';
    else if (word === 'week') recurrence = 'weekly';
    else if (word === 'month') recurrence = 'monthly';
    else if (word === 'year') recurrence = 'yearly';
    else {
      recurrence = 'weekly';
      if (WEEKDAY_LOOKUP[word] !== undefined) weekdays.push(WEEKDAY_LOOKUP[word]);
    }
  } else if (/\bdaily\b/.test(wb.text)) { wb.consume(/\bdaily\b/); recurrence = 'daily'; }
  else if (/\bweekly\b/.test(wb.text)) { wb.consume(/\bweekly\b/); recurrence = 'weekly'; }
  else if (/\bmonthly\b/.test(wb.text)) { wb.consume(/\bmonthly\b/); recurrence = 'monthly'; }
  else if (/\byearly\b/.test(wb.text)) { wb.consume(/\byearly\b/); recurrence = 'yearly'; }

  // "every Monday and Friday" — extra weekdays.
  const extraWeekdays = wb.consume(/\band\s+(monday|friday|saturday|sunday|tuesday|wednesday|thursday)\b/);
  if (extraWeekdays && recurrence === 'weekly' && WEEKDAY_LOOKUP[extraWeekdays[1]] !== undefined) {
    const d = WEEKDAY_LOOKUP[extraWeekdays[1]];
    if (!weekdays.includes(d)) weekdays.push(d);
  }

  // ── 5. Clock time (most specific first) ────────────────────────────────
  let clock: ClockSpec | null = null;
  const namedClock = wb.consume(/\b(noon|midday|midnight)\b/);
  if (namedClock) {
    const hour = namedClock[1] === 'midnight' ? 0 : 12;
    clock = { hour, minute: 0, source: namedClock[0] };
  }
  if (!clock) {
    const meridiem = wb.consume(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/);
    if (meridiem) {
      let hour = parseInt(meridiem[1], 10);
      const minute = meridiem[2] ? parseInt(meridiem[2], 10) : 0;
      const isPm = /^p/i.test(meridiem[3]);
      if (hour === 12) hour = 0;
      if (isPm) hour += 12;
      clock = { hour: hour % 24, minute, source: meridiem[0] };
    }
  }
  if (!clock) {
    const colon = wb.consume(/(?:^|\bat\s+|\bfrom\s+)(\d{1,2}):(\d{2})\b/);
    if (colon) {
      clock = { hour: parseInt(colon[1], 10) % 24, minute: parseInt(colon[2], 10), source: colon[0] };
    }
  }
  if (!clock) {
    const atClock = wb.consume(/\bat\s+(\d{1,2})(?!\s*[:/-]|\s*(?:st|nd|rd|th)\b)\b/);
    if (atClock) {
      clock = { hour: parseInt(atClock[1], 10) % 24, minute: 0, source: atClock[0] };
    }
  }
  if (!clock) {
    const daypart = wb.consume(/\b(morning|afternoon|evening|night)\b/);
    if (daypart) {
      clock = { hour: DAYPART_HOURS[daypart[1]], minute: 0, source: daypart[0] };
    }
  }

  // ── 6. Day / date ──────────────────────────────────────────────────────
  let day: DaySpec | null = null;
  const iso = wb.consume(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    day = { kind: 'date', year: parseInt(iso[1], 10), month: parseInt(iso[2], 10), day: parseInt(iso[3], 10) };
  }
  if (!day) {
    const monthFirst = wb.consume(
      /\b(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/
    );
    if (monthFirst) {
      const month = MONTH_LOOKUP[monthFirst[1]];
      if (month) day = { kind: 'date', month, day: parseInt(monthFirst[2], 10) };
    }
  }
  if (!day) {
    const dayFirst = wb.consume(
      /\b(?:on\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/
    );
    if (dayFirst) {
      const month = MONTH_LOOKUP[dayFirst[2]];
      if (month) day = { kind: 'date', month, day: parseInt(dayFirst[1], 10) };
    }
  }
  if (!day) {
    const slash = wb.consume(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
    if (slash) {
      const month = parseInt(slash[1], 10);
      const dom = parseInt(slash[2], 10);
      let year = slash[3] ? parseInt(slash[3], 10) : undefined;
      if (year !== undefined && year < 100) year += 2000;
      day = { kind: 'date', month, day: dom, year };
    }
  }
  if (!day) {
    const weekday = wb.consume(
      /\b(?:next\s+|this\s+|come\s+|on\s+|by\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)\b/
    );
    if (weekday) {
      day = { kind: 'weekday', weekday: WEEKDAY_LOOKUP[weekday[1]] ?? 0 };
    }
  }
  if (!day) {
    const rel = wb.consume(
      /\b(day\s+after\s+tomorrow|tomorrow|today|tonight|this\s+morning|this\s+afternoon|this\s+evening|this\s+night|next\s+week|this\s+weekend|weekend)\b/
    );
    if (rel) {
      const w = rel[1].replace(/\s+/g, ' ');
      if (w === 'tomorrow') day = { kind: 'tomorrow' };
      else if (w === 'today') day = { kind: 'today' };
      else if (w === 'day after tomorrow') day = { kind: 'day_after_tomorrow' };
      else if (w === 'next week') day = { kind: 'next_week' };
      else if (w.includes('weekend')) day = { kind: 'weekend' };
      else day = { kind: 'today' };
    }
  }
  // "tonight" also implies a time of day.
  if (day?.kind === 'today' && !clock) {
    const tonight = /\btonight\b/.test(original.toLowerCase());
    if (tonight) clock = { hour: 20, minute: 0, source: 'tonight' };
  }

  // ── 7. Relative offset ("in 20 minutes") ───────────────────────────────
  let offsetMs: number | null = null;
  const offset = wb.consume(
    /\bin\s+(?:about\s+|around\s+)?(\d+|half\s+an?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b/
  );
  if (offset) {
    const rawAmount = offset[1].replace(/\s+/g, ' ');
    const unit = UNIT_MS[offset[2].replace(/s$/, '')] ?? UNIT_MS[offset[2]];
    if (unit !== undefined) {
      const amount = rawAmount.startsWith('half') ? 0.5 : parseInt(rawAmount, 10);
      offsetMs = Math.round(amount * unit);
    }
  }

  // ── 8. Vague words ─────────────────────────────────────────────────────
  if (!clock && !day && offsetMs === null) {
    const vague = wb.peek(/\b(later|eventually|whenever|sometime|some\s+time|soon|anytime)\b/);
    if (vague) {
      return {
        kind: 'create',
        title: cleanTitle(wb.text),
        timezone: zone,
        clarification: 'Sure — when should I remind you?',
        sourceText: original,
      };
    }
  }

  // ── 9. Resolve the instant ─────────────────────────────────────────────
  const title = cleanTitle(wb.text);

  if (offsetMs !== null) {
    const fireAt = now + offsetMs;
    return {
      kind: 'create',
      title,
      fireAt,
      timezone: zone,
      recurrence,
      weekdays: weekdays.length ? weekdays : undefined,
      when: describeInstant(fireAt, zone),
      sourceText: original,
    };
  }

  const resolved = resolveInstant({ clock, day, recurrence, weekdays, now, zone });
  if ('clarification' in resolved) {
    return {
      kind: 'create',
      title,
      timezone: zone,
      recurrence,
      weekdays: weekdays.length ? weekdays : undefined,
      clarification: resolved.clarification,
      sourceText: original,
    };
  }

  return {
    kind: 'create',
    title,
    fireAt: resolved.fireAt,
    timezone: zone,
    recurrence,
    weekdays: weekdays.length ? weekdays : undefined,
    when: describeInstant(resolved.fireAt, zone),
    sourceText: original,
  };
}

// ---------------------------------------------------------------- resolution

interface ResolveInput {
  clock: ClockSpec | null;
  day: DaySpec | null;
  recurrence: ReminderRecurrence;
  weekdays: number[];
  now: number;
  zone: string;
}

type ResolveOutcome = { fireAt: number } | { clarification: string };

function resolveInstant(input: ResolveInput): ResolveOutcome {
  const { clock, day, recurrence, weekdays, now, zone } = input;

  // A recurrence with no clock still needs a time of day.
  if (!clock && recurrence !== 'none') {
    return { clarification: 'What time should it repeat?' };
  }

  if (!day) {
    if (!clock) return { clarification: 'When should I remind you?' };
    // Today at that clock — or tomorrow if it has already passed.
    const fireAt = nextDailyInstant(clock.hour, clock.minute, zone, now, false);
    return { fireAt };
  }

  const startParts = getZonedParts(now, zone);

  if (day.kind === 'date') {
    const year = day.year ?? startParts.year;
    const month = day.month ?? startParts.month;
    const dom = day.day ?? startParts.day;
    if (!clock) return { clarification: 'What time on that day?' };
    let fireAt = zonedWallClockToInstant(year, month, dom, clock.hour, clock.minute, zone);
    // A date that has already passed means next year.
    if (fireAt <= now) {
      fireAt = zonedWallClockToInstant(year + 1, month, dom, clock.hour, clock.minute, zone);
    }
    return { fireAt };
  }

  if (day.kind === 'today') {
    if (!clock) return { clarification: 'What time today?' };
    const fireAt = nextDailyInstant(clock.hour, clock.minute, zone, now, false);
    return { fireAt };
  }

  if (day.kind === 'tomorrow' || day.kind === 'day_after_tomorrow') {
    const offsetDays = day.kind === 'tomorrow' ? 1 : 2;
    if (!clock) return { clarification: `What time ${day.kind === 'tomorrow' ? 'tomorrow' : 'the day after tomorrow'}?` };
    const base = new Date(Date.UTC(startParts.year, startParts.month - 1, startParts.day) + offsetDays * 86_400_000);
    const fireAt = zonedWallClockToInstant(
      base.getUTCFullYear(),
      base.getUTCMonth() + 1,
      base.getUTCDate(),
      clock.hour,
      clock.minute,
      zone
    );
    return { fireAt };
  }

  if (day.kind === 'next_week') {
    if (!clock) return { clarification: 'What time next week?' };
    const base = new Date(Date.UTC(startParts.year, startParts.month - 1, startParts.day) + 7 * 86_400_000);
    const fireAt = zonedWallClockToInstant(
      base.getUTCFullYear(),
      base.getUTCMonth() + 1,
      base.getUTCDate(),
      clock.hour,
      clock.minute,
      zone
    );
    return { fireAt };
  }

  if (day.kind === 'weekend') {
    return { clarification: 'What time on the weekend — Saturday or Sunday?' };
  }

  // weekday
  if (!clock) return { clarification: 'What time that day?' };
  const targetWeekday = day.weekday ?? startParts.weekday;
  const fireAt = nextWeeklyInstant(clock.hour, clock.minute, targetWeekday, zone, now);
  return { fireAt };
}

/** The next occurrence of a recurring reminder, after `after`. */
export function nextOccurrence(
  fireAt: number,
  recurrence: ReminderRecurrence,
  weekdays: number[] | undefined,
  timezone: string,
  after: number
): number | null {
  const parts = getZonedParts(fireAt, timezone);
  const hour = parts.hour;
  const minute = parts.minute;

  switch (recurrence) {
    case 'none':
      return null;
    case 'daily':
      return nextDailyInstant(hour, minute, timezone, after, false);
    case 'weekdays': {
      // Monday → Friday.
      let best: number | null = null;
      for (let d = 1; d <= 5; d++) {
        const candidate = nextWeeklyInstant(hour, minute, d, timezone, after);
        if (best === null || candidate < best) best = candidate;
      }
      return best;
    }
    case 'weekly': {
      const days = weekdays && weekdays.length ? weekdays : [parts.weekday];
      let best: number | null = null;
      for (const d of days) {
        const candidate = nextWeeklyInstant(hour, minute, d, timezone, after);
        if (best === null || candidate < best) best = candidate;
      }
      return best;
    }
    case 'monthly':
      return nextMonthlyInstant(parts.day, hour, minute, timezone, after);
    case 'yearly':
      return nextYearlyInstant(parts.month, parts.day, hour, minute, timezone, after);
    default:
      return null;
  }
}

// -------------------------------------------------------------- target verbs

/**
 * Parse a cancel / complete / update request that targets a reminder.
 *
 * A numeric target ("cancel reminder 3") is a 1-based position in the
 * pending list; a textual target ("cancel the dentist one") is matched
 * against the reminder titles by the caller.
 */
export function parseTargetOperation(
  text: string,
  kind: 'cancel' | 'complete' | 'update',
  all = false
): ReminderParseResult {
  const lower = text.toLowerCase();
  const numbered = lower.match(/\b(?:reminder|alarm)\s*(?:number\s*|#)?(\d+)\b/);
  const targetId = numbered ? numbered[1] : undefined;

  // The text that identifies the reminder, minus the verb and the numbering.
  let targetText = text
    .replace(/^.*?\b(?:cancel|delete|remove|drop|clear|get rid of|mark|complete|finish|done|reschedule|change|move|postpone|shift|delay|push back|bring forward)\b/i, '')
    .replace(/\b(?:reminders?|alarms?)\b/gi, '')
    .replace(/\b(?:number\s*|#)\s*\d+\b/gi, '')
    .replace(/\bas\s+(?:done|complete|completed)\b/gi, '')
    .replace(/^[\s,.:;-]+/, '')
    .replace(/[\s,.:;-]+$/, '')
    .trim();

  if (all) targetText = '';

  return {
    kind,
    targetId,
    targetText: targetText || undefined,
    sourceText: text,
  };
}

/** A one-line, human description of when an instant is. */
export function describeInstant(instant: number, timezone: string): string {
  try {
    return formatFullInZone(instant, timezone);
  } catch {
    return new Date(instant).toISOString();
  }
}

function isUsableZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * A cheap detector: does this text look like a reminder request at all?
 *
 * Used by the UI to decide whether to route a message to the reminder path
 * or to the ordinary chat. It never decides WHEN — that is the parser's job.
 *
 * It is deliberately CONSERVATIVE: the loose words ("my", "all") are not
 * enough on their own, because "read my reminder file" is a file request,
 * not an alarm. A request only counts when it carries an explicit verb.
 */
export function looksLikeReminderRequest(text: string): boolean {
  const lower = (text ?? '').toLowerCase().trim();
  if (lower.length < 4) return false;

  // The unambiguous create form.
  if (/^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|would\s+you\s+)?remind\s+me\b/.test(lower)) return true;

  // Explicit scheduling wording.
  if (/\b(?:set|add|create|make|schedule)\b[^.]{0,20}\b(?:reminder|alarm)\b/.test(lower)) return true;

  // Explicit management wording (cancel / complete / reschedule + the noun).
  if (/\b(?:reminders?|alarms?)\b/.test(lower)) {
    if (
      /\b(?:cancel|delete|remove|drop|clear|get\s+rid\s+of|reschedule|postpone|push\s+back|bring\s+forward|mark)\b/.test(lower)
    ) {
      return true;
    }
    // Listing: the request STARTS with a listing verb.
    if (/^(?:please\s+)?(?:list|show|display|what|which)\b/.test(lower)) return true;
  }

  return false;
}

export { pad };
