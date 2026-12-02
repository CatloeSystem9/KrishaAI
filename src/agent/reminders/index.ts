/**
 * Reminders & Alarms — public surface (browser-safe).
 *
 * Everything re-exported here is dependency-free: no `fs`, no `path`, no DOM.
 * The SERVER-ONLY modules (`reminderStore`, `reminderScheduler`) are NOT in
 * this barrel — import them directly from their own files on the Node side,
 * so a browser bundle never pulls `fs` in.
 */
export type {
  Reminder,
  ReminderParseOptions,
  ReminderParseResult,
  ReminderRecurrence,
  ReminderRequestKind,
  ReminderSource,
  ReminderStatus,
  ReminderView,
} from './reminderTypes';

export {
  formatDateInZone,
  formatFullInZone,
  formatRelative,
  formatTimeInZone,
  getSystemTimeZone,
  getZoneOffsetMs,
  getZonedParts,
  isValidTimeZone,
  nextDailyInstant,
  nextMonthlyInstant,
  nextWeeklyInstant,
  nextYearlyInstant,
  normalizeTimeZone,
  zonedWallClockToInstant,
} from './reminderTime';

export {
  describeInstant,
  looksLikeReminderRequest,
  nextOccurrence,
  parseReminderRequest,
  parseTargetOperation,
} from './reminderParser';

export { createReminderTools, type ReminderToolsDeps } from './reminderTools';
