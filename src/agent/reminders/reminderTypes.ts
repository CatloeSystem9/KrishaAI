/**
 * Reminders & Alarms — shared contracts.
 *
 * Browser-safe and dependency-free (no `fs`, no `path`, no DOM): the server
 * owns the durable store and the timer, the browser owns the presentation and
 * the notification, and both sides speak these types.
 *
 * Design notes:
 *  - A reminder ALWAYS stores an absolute instant (`fireAt`) AND the IANA
 *    zone it was resolved in (`timezone`). The instant is what fires; the
 *    zone is what lets us describe it back in the user's own wall clock and
 *    re-derive the next occurrence for a recurring reminder.
 *  - `status` is the honest lifecycle. A reminder is never silently dropped:
 *    it is pending → fired → completed, or cancelled, explicitly.
 */

export type ReminderStatus = 'pending' | 'fired' | 'completed' | 'cancelled';

/** How often a reminder repeats. */
export type ReminderRecurrence =
  | 'none'
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'monthly'
  | 'yearly';

/** Where the reminder came from (content-free provenance). */
export type ReminderSource = 'chat' | 'voice' | 'ui' | 'api';

export interface Reminder {
  id: string;
  /** What the user asked to be reminded about. */
  title: string;
  /** Extra detail (optional). */
  notes?: string;
  /** Epoch ms when the reminder fires. */
  fireAt: number;
  /** IANA zone the wall-clock time was resolved in (e.g. "Asia/Kolkata"). */
  timezone: string;
  recurrence: ReminderRecurrence;
  /**
   * For `weekly`: the weekdays it repeats on (0 = Sunday … 6 = Saturday).
   * Empty means "the weekday of the original fire time".
   */
  weekdays?: number[];
  status: ReminderStatus;
  source: ReminderSource;
  createdAt: number;
  updatedAt: number;
  /** Epoch ms when it actually fired. */
  firedAt?: number;
  /** Epoch ms when the user completed it. */
  completedAt?: number;
  /** Epoch ms when the user cancelled it. */
  cancelledAt?: number;
  /**
   * True when the fire time passed while the app was not running and the
   * reminder was caught up on the next start. Honest about being late.
   */
  missed?: boolean;
  /** Why the last attempt failed (empty = no failure). */
  lastError?: string;
  /** The original natural-language request that created it. */
  sourceText?: string;
}

/** What the parser concluded about a request. */
export type ReminderRequestKind = 'create' | 'list' | 'cancel' | 'complete' | 'update' | 'unknown';

export interface ReminderParseOptions {
  /** Epoch ms treated as "now" (tests inject a fixed clock). */
  now?: number;
  /** The user's IANA zone. Defaults to the host zone. */
  timezone?: string;
}

export interface ReminderParseResult {
  kind: ReminderRequestKind;
  /** The reminder text (for `create`). */
  title?: string;
  /** Resolved instant (for `create` / `update`). */
  fireAt?: number;
  /** Resolved zone. */
  timezone?: string;
  recurrence?: ReminderRecurrence;
  /** Weekdays for a weekly recurrence (0 = Sunday). */
  weekdays?: number[];
  /** A one-line human summary, e.g. "Tomorrow at 7:00 AM". */
  when?: string;
  /**
   * Why the request could not be resolved. The caller must ASK the user
   * rather than guess a time.
   */
  clarification?: string;
  /** The reminder id referenced by a cancel/complete/update request. */
  targetId?: string;
  /** Free-text target for cancel/complete ("the dentist one"). */
  targetText?: string;
  /** The raw text the parser saw. */
  sourceText?: string;
}

/** A reminder plus a human-readable rendering of when it fires. */
export interface ReminderView extends Reminder {
  /** "Tomorrow at 7:00 AM" */
  whenLabel: string;
  /** "in about 18 hours" */
  relativeLabel: string;
}
