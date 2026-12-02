/**
 * Reminders & Alarms — the scheduler (server side).
 *
 * The scheduler is the part that keeps time. It runs in the Node process, so
 * a reminder fires even while the browser is closed — the browser is only
 * the place where the alarm is *shown*.
 *
 * Reliability rules:
 *  - A heartbeat checks for due reminders on a short interval, so the worst
 *    case delay between the intended time and the alarm is one heartbeat.
 *  - A reminder whose time passed while the app was OFF is caught up on the
 *    next start and marked `missed` — the user is told it is late rather
 *    than the alarm being silently dropped.
 *  - A recurring reminder schedules its NEXT occurrence at the moment it
 *    fires, so it keeps ringing every day / week / month.
 *  - A delivery failure does NOT consume the reminder: it stays pending with
 *    an honest `lastError` and tries again.
 *
 * The heartbeat timer is unref'd so it never keeps a Node process alive.
 */
import type { ReminderStore } from './reminderStore';
import type { Reminder } from './reminderTypes';
import { nextOccurrence } from './reminderParser';

export interface ReminderSchedulerOptions {
  store: ReminderStore;
  /** How often due reminders are checked. */
  heartbeatIntervalMs?: number;
  /** Injectable clock (tests). */
  now?: () => number;
  /**
   * Called when a reminder is due. Return an honest result: `success: false`
   * keeps the reminder pending so it can be retried.
   */
  onReminderDue?: (reminder: Reminder) => Promise<{ success: boolean; message?: string }> | { success: boolean; message?: string };
  /**
   * How late a reminder may be and still be reported as "on time". Beyond
   * this it is reported as MISSED (the user is told it is late).
   */
  onTimeWindowMs?: number;
  audit?: (event: { kind: string; [key: string]: unknown }) => void;
}

const DEFAULT_HEARTBEAT_MS = 15_000;
const DEFAULT_ON_TIME_WINDOW_MS = 5 * 60_000;

export class ReminderScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private readonly store: ReminderStore;
  private readonly heartbeatIntervalMs: number;
  private readonly nowFn: () => number;
  private readonly onReminderDue?: ReminderSchedulerOptions['onReminderDue'];
  private readonly onTimeWindowMs: number;
  private readonly audit?: (event: { kind: string; [key: string]: unknown }) => void;

  constructor(options: ReminderSchedulerOptions) {
    this.store = options.store;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS;
    this.nowFn = options.now || (() => Date.now());
    this.onReminderDue = options.onReminderDue;
    this.onTimeWindowMs = options.onTimeWindowMs ?? DEFAULT_ON_TIME_WINDOW_MS;
    this.audit = options.audit;
  }

  /** Start the heartbeat and immediately catch up on anything already due. */
  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.heartbeatIntervalMs);
    // Unref so the timer never prevents a clean Node shutdown.
    this.timer.unref?.();
    // Catch up on reminders whose time passed while the app was off.
    void this.tick();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** True while the heartbeat is running. */
  public isRunning(): boolean {
    return this.timer !== null;
  }

  /**
   * One evaluation cycle: fire every reminder whose time has come.
   *
   * Public so a test (or an explicit "check now" action) can drive it
   * deterministically without waiting for the heartbeat.
   */
  public async tick(): Promise<Reminder[]> {
    if (this.isTicking) return [];
    this.isTicking = true;
    const fired: Reminder[] = [];

    try {
      const now = this.nowFn();
      const due = this.store
        .pending()
        .filter((r) => r.fireAt <= now)
        .sort((a, b) => a.fireAt - b.fireAt);

      for (const reminder of due) {
        const outcome = await this.fire(reminder, now);
        if (outcome) fired.push(outcome);
      }
    } finally {
      this.isTicking = false;
    }

    return fired;
  }

  /**
   * Fire one reminder. Returns the reminder as it stands afterwards, or null
   * when the delivery failed and the reminder stays pending.
   */
  private async fire(reminder: Reminder, now: number): Promise<Reminder | null> {
    const late = now - reminder.fireAt;
    const missed = late > this.onTimeWindowMs;

    this.audit?.({
      kind: 'reminder_due',
      id: reminder.id,
      fireAt: reminder.fireAt,
      lateMs: late,
      missed,
    });

    let success = false;
    let message: string | undefined;

    if (this.onReminderDue) {
      try {
        const result = await this.onReminderDue({ ...reminder, missed });
        success = result.success;
        message = result.message;
      } catch (err: any) {
        success = false;
        message = err?.message || String(err);
      }
    } else {
      message = 'No reminder dispatcher is attached';
    }

    if (!success) {
      // Honest failure: the reminder STAYS pending and is retried. A failed
      // delivery never silently consumes the alarm.
      this.store.markFailed(reminder.id, message || 'delivery failed');
      this.audit?.({ kind: 'reminder_delivery_failed', id: reminder.id, message });
      return null;
    }

    // A recurring reminder schedules its next occurrence now; a one-shot
    // reminder becomes "fired" and stops.
    const nextFireAt = nextOccurrence(
      reminder.fireAt,
      reminder.recurrence,
      reminder.weekdays,
      reminder.timezone,
      now
    );

    if (nextFireAt !== null) {
      this.store.markFired(reminder.id, now, nextFireAt, missed);
    } else {
      this.store.markFiredOnce(reminder.id, now, missed);
    }

    this.audit?.({ kind: 'reminder_fired', id: reminder.id, missed, nextFireAt: nextFireAt ?? undefined });
    return this.store.get(reminder.id) ?? null;
  }

  /** The reminders that are still waiting to fire. */
  public pending(): Reminder[] {
    return this.store.pending();
  }
}
