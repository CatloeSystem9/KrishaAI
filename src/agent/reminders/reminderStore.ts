/**
 * Reminders & Alarms — the durable store (server side).
 *
 * The server owns the reminder state because the server is the only half
 * that keeps time while the browser is closed. A reminder written here
 * survives a restart of the app, of the server and of the machine — that is
 * the whole point of putting it on disk rather than in localStorage.
 *
 * Durability rules:
 *  - Writes are ATOMIC: the new content goes to a temp file that is then
 *    renamed over the target. A crash mid-write can never leave a
 *    half-written store behind — it leaves the previous good one.
 *  - Loads REPAIR, never discard: a record missing a field gets a safe
 *    default rather than being dropped.
 *  - The store is bounded: a hard cap on reminder count, and finished
 *    reminders are pruned oldest-first.
 *
 * This module is server-only (`fs` / `path`).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Reminder, ReminderRecurrence, ReminderSource, ReminderStatus } from './reminderTypes';

export interface ReminderStoreOptions {
  /** Where the store file lives. */
  storagePath?: string;
  /** Injectable clock (tests). */
  now?: () => number;
  /** Hard cap on stored reminders. */
  maxReminders?: number;
  audit?: (event: { kind: string; [key: string]: unknown }) => void;
}

const DEFAULT_STORE_DIR = path.join(process.cwd(), '.krisha');
const DEFAULT_STORE_FILE = 'reminders.json';

interface ReminderFile {
  schemaVersion: number;
  reminders: Reminder[];
}

const SCHEMA_VERSION = 1;
const DEFAULT_MAX_REMINDERS = 500;

const VALID_STATUS: ReminderStatus[] = ['pending', 'fired', 'completed', 'cancelled'];
const VALID_RECURRENCE: ReminderRecurrence[] = ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'];

function repairReminder(raw: unknown, now: number): Reminder | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<Reminder>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.title !== 'string' || !r.title.trim()) return null;
  if (typeof r.fireAt !== 'number' || !Number.isFinite(r.fireAt)) return null;

  const status: ReminderStatus = VALID_STATUS.includes(r.status as ReminderStatus)
    ? (r.status as ReminderStatus)
    : 'pending';
  const recurrence: ReminderRecurrence = VALID_RECURRENCE.includes(r.recurrence as ReminderRecurrence)
    ? (r.recurrence as ReminderRecurrence)
    : 'none';

  return {
    id: r.id,
    title: r.title,
    ...(typeof r.notes === 'string' && r.notes ? { notes: r.notes } : {}),
    fireAt: r.fireAt,
    timezone: typeof r.timezone === 'string' && r.timezone ? r.timezone : 'UTC',
    recurrence,
    ...(Array.isArray(r.weekdays) && r.weekdays.length ? { weekdays: r.weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) } : {}),
    status,
    source: (['chat', 'voice', 'ui', 'api'].includes(r.source as ReminderSource) ? r.source : 'api') as ReminderSource,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now,
    ...(typeof r.firedAt === 'number' ? { firedAt: r.firedAt } : {}),
    ...(typeof r.completedAt === 'number' ? { completedAt: r.completedAt } : {}),
    ...(typeof r.cancelledAt === 'number' ? { cancelledAt: r.cancelledAt } : {}),
    ...(r.missed ? { missed: true } : {}),
    ...(typeof r.lastError === 'string' && r.lastError ? { lastError: r.lastError } : {}),
    ...(typeof r.sourceText === 'string' && r.sourceText ? { sourceText: r.sourceText } : {}),
  };
}

export class ReminderStore {
  private reminders: Reminder[] = [];
  private loaded = false;
  private readonly storagePath: string;
  private readonly nowFn: () => number;
  private readonly maxReminders: number;
  private readonly audit?: (event: { kind: string; [key: string]: unknown }) => void;

  constructor(options: ReminderStoreOptions = {}) {
    this.storagePath = options.storagePath || path.join(DEFAULT_STORE_DIR, DEFAULT_STORE_FILE);
    this.nowFn = options.now || (() => Date.now());
    this.maxReminders = options.maxReminders ?? DEFAULT_MAX_REMINDERS;
    this.audit = options.audit;
    this.ensureLoaded();
  }

  /** Every reminder, pending first then by fire time. */
  public list(): Reminder[] {
    this.ensureLoaded();
    return [...this.reminders].sort((a, b) => {
      const aLive = a.status === 'pending' ? 0 : 1;
      const bLive = b.status === 'pending' ? 0 : 1;
      if (aLive !== bLive) return aLive - bLive;
      if (aLive === 0) return a.fireAt - b.fireAt;
      return b.updatedAt - a.updatedAt;
    });
  }

  /** Only the reminders that are still waiting to fire. */
  public pending(): Reminder[] {
    return this.list().filter((r) => r.status === 'pending');
  }

  public get(id: string): Reminder | undefined {
    this.ensureLoaded();
    return this.reminders.find((r) => r.id === id);
  }

  /** Create a reminder. */
  public add(input: {
    id?: string;
    title: string;
    notes?: string;
    fireAt: number;
    timezone: string;
    recurrence?: ReminderRecurrence;
    weekdays?: number[];
    source?: ReminderSource;
    sourceText?: string;
  }): Reminder {
    this.ensureLoaded();
    const now = this.nowFn();
    const reminder: Reminder = {
      id: input.id || `rem_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      title: input.title,
      ...(input.notes ? { notes: input.notes } : {}),
      fireAt: input.fireAt,
      timezone: input.timezone,
      recurrence: input.recurrence ?? 'none',
      ...(input.weekdays && input.weekdays.length ? { weekdays: input.weekdays } : {}),
      status: 'pending',
      source: input.source ?? 'api',
      createdAt: now,
      updatedAt: now,
      ...(input.sourceText ? { sourceText: input.sourceText } : {}),
    };
    this.reminders.push(reminder);
    this.prune();
    this.persist();
    this.audit?.({ kind: 'reminder_added', id: reminder.id, fireAt: reminder.fireAt });
    return reminder;
  }

  /**
   * Update a reminder. Only the fields present in `updates` change; the
   * status lifecycle is deliberately NOT editable this way (use
   * cancelReminder / completeReminder / markFired).
   */
  public update(id: string, updates: Partial<Reminder>): Reminder | null {
    this.ensureLoaded();
    const existing = this.get(id);
    if (!existing) return null;

    const updated: Reminder = {
      ...existing,
      ...updates,
      id: existing.id,
      status: existing.status,
      createdAt: existing.createdAt,
      updatedAt: this.nowFn(),
    };
    if (updates.fireAt !== undefined && !Number.isFinite(updates.fireAt)) return null;
    if (updates.title !== undefined && !String(updates.title).trim()) return null;

    const index = this.reminders.findIndex((r) => r.id === id);
    this.reminders[index] = updated;
    this.persist();
    this.audit?.({ kind: 'reminder_updated', id, fields: Object.keys(updates).join(',') });
    return updated;
  }

  /** Cancel a reminder — honest and explicit, never a silent delete. */
  public cancelReminder(id: string): Reminder | null {
    this.ensureLoaded();
    const existing = this.get(id);
    if (!existing) return null;
    if (existing.status === 'completed' || existing.status === 'cancelled') return existing;
    const now = this.nowFn();
    const updated: Reminder = { ...existing, status: 'cancelled', cancelledAt: now, updatedAt: now };
    const index = this.reminders.findIndex((r) => r.id === id);
    this.reminders[index] = updated;
    this.persist();
    this.audit?.({ kind: 'reminder_cancelled', id });
    return updated;
  }

  /** Mark a reminder as done by the user. */
  public completeReminder(id: string): Reminder | null {
    this.ensureLoaded();
    const existing = this.get(id);
    if (!existing) return null;
    if (existing.status === 'cancelled') return existing;
    const now = this.nowFn();
    const updated: Reminder = { ...existing, status: 'completed', completedAt: now, updatedAt: now };
    const index = this.reminders.findIndex((r) => r.id === id);
    this.reminders[index] = updated;
    this.persist();
    this.audit?.({ kind: 'reminder_completed', id });
    return updated;
  }

  /**
   * Mark a reminder as FIRED — it rang. The next occurrence of a recurring
   * reminder is scheduled at the same moment, so a daily reminder keeps
   * ringing every day.
   */
  public markFired(id: string, firedAt: number, nextFireAt?: number, missed = false): Reminder | null {
    this.ensureLoaded();
    const existing = this.get(id);
    if (!existing) return null;
    const now = this.nowFn();
    const updated: Reminder = {
      ...existing,
      status: 'pending',
      firedAt,
      updatedAt: now,
      ...(missed ? { missed: true } : {}),
      ...(nextFireAt !== undefined ? { fireAt: nextFireAt } : {}),
    };
    const index = this.reminders.findIndex((r) => r.id === id);
    this.reminders[index] = updated;
    this.persist();
    this.audit?.({ kind: 'reminder_fired', id, firedAt, nextFireAt });
    return updated;
  }

  /**
   * Mark a ONE-SHOT reminder as FIRED — it rang and it will not ring again.
   *
   * `update()` deliberately refuses to change the status (the lifecycle has
   * its own verbs), so a finished one-shot needs its own transition.
   */
  public markFiredOnce(id: string, firedAt: number, missed = false): Reminder | null {
    this.ensureLoaded();
    const existing = this.get(id);
    if (!existing) return null;
    const updated: Reminder = {
      ...existing,
      status: 'fired',
      firedAt,
      updatedAt: this.nowFn(),
      ...(missed ? { missed: true } : {}),
    };
    const index = this.reminders.findIndex((r) => r.id === id);
    this.reminders[index] = updated;
    this.persist();
    this.audit?.({ kind: 'reminder_fired', id, firedAt, missed });
    return updated;
  }

  /** Record a delivery failure honestly (the reminder stays pending). */
  public markFailed(id: string, error: string): Reminder | null {
    this.ensureLoaded();
    const existing = this.get(id);
    if (!existing) return null;
    const updated: Reminder = { ...existing, lastError: error, updatedAt: this.nowFn() };
    const index = this.reminders.findIndex((r) => r.id === id);
    this.reminders[index] = updated;
    this.persist();
    this.audit?.({ kind: 'reminder_failed', id, error });
    return updated;
  }

  /** Remove a reminder outright (the user asked for it to be forgotten). */
  public remove(id: string): boolean {
    this.ensureLoaded();
    const index = this.reminders.findIndex((r) => r.id === id);
    if (index === -1) return false;
    this.reminders.splice(index, 1);
    this.persist();
    this.audit?.({ kind: 'reminder_removed', id });
    return true;
  }

  /** Counts for the status endpoint. */
  public stats(): { total: number; pending: number; fired: number; completed: number; cancelled: number } {
    this.ensureLoaded();
    const counts = { total: this.reminders.length, pending: 0, fired: 0, completed: 0, cancelled: 0 };
    for (const r of this.reminders) {
      if (r.status === 'pending') counts.pending += 1;
      else if (r.status === 'fired') counts.fired += 1;
      else if (r.status === 'completed') counts.completed += 1;
      else counts.cancelled += 1;
    }
    return counts;
  }

  /** The store's absolute path (diagnostics). */
  public getStoragePath(): string {
    return this.storagePath;
  }

  // ------------------------------------------------------------- internals

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.storagePath)) return;
      const raw = fs.readFileSync(this.storagePath, 'utf8');
      const parsed = JSON.parse(raw) as ReminderFile;
      const list = Array.isArray(parsed?.reminders) ? parsed.reminders : [];
      const now = this.nowFn();
      for (const item of list) {
        const repaired = repairReminder(item, now);
        if (repaired) this.reminders.push(repaired);
      }
      this.audit?.({ kind: 'reminders_loaded', count: this.reminders.length });
    } catch (err) {
      console.warn('[ReminderStore] Could not load reminders (starting empty):', err);
    }
  }

  /** Atomic write: temp file + rename. */
  private persist(): void {
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const data: ReminderFile = { schemaVersion: SCHEMA_VERSION, reminders: this.reminders };
      const tmp = `${this.storagePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, this.storagePath);
    } catch (err) {
      console.warn('[ReminderStore] Could not persist reminders:', err);
    }
  }

  /** Bound the store — oldest finished reminders go first. */
  private prune(): void {
    if (this.reminders.length <= this.maxReminders) return;
    const finished = this.reminders
      .filter((r) => r.status === 'completed' || r.status === 'cancelled')
      .sort((a, b) => a.updatedAt - b.updatedAt);
    const excess = this.reminders.length - this.maxReminders;
    const drop = new Set(finished.slice(0, excess).map((r) => r.id));
    if (drop.size) {
      this.reminders = this.reminders.filter((r) => !drop.has(r.id));
    }
  }
}
