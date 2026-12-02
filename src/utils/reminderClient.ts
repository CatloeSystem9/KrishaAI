/**
 * Reminders & Alarms — browser client.
 *
 * The browser is the presentation half: it talks to the server's reminder
 * API and shows the alarm. The server owns the schedule; the client never
 * keeps its own copy of "when".
 *
 * The OS notification is a WEB Notification — it works while the tab is open
 * and the page is alive. The durable guarantee comes from the server side:
 * a reminder that fires while the browser is closed is queued and delivered
 * the moment the browser reconnects.
 */

import type { Reminder, ReminderRecurrence, ReminderView } from '../agent/reminders/reminderTypes';
import { formatFullInZone, formatRelative, getSystemTimeZone } from '../agent/reminders/reminderTime';

export interface ReminderCreateRequest {
  /** The natural-language request ("remind me tomorrow at 7am to X"). */
  text?: string;
  /** Structured creation (used by the UI and the agent tools). */
  title?: string;
  fireAt?: number;
  timezone?: string;
  recurrence?: ReminderRecurrence;
  weekdays?: number[];
  notes?: string;
  source?: 'chat' | 'voice' | 'ui' | 'api';
}

export interface ReminderCreateResponse {
  /** 'created' | 'clarification' | 'error' | 'list' | 'cancelled' | 'completed' | 'updated' */
  status: 'created' | 'clarification' | 'error' | 'list' | 'cancelled' | 'completed' | 'updated';
  reminder?: ReminderView;
  /** The reminders of a list request. */
  reminders?: ReminderView[];
  /** The question to ask the user when the time could not be resolved. */
  clarification?: string;
  error?: string;
}

export interface ReminderUpdateRequest {
  title?: string;
  notes?: string;
  fireAt?: number;
  timezone?: string;
  recurrence?: ReminderRecurrence;
  weekdays?: number[];
}

/** The user's own IANA zone — where "7 AM" is understood. */
export function getUserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Add the human labels a UI needs on top of the stored reminder. */
export function toReminderView(reminder: Reminder, now: number = Date.now()): ReminderView {
  return {
    ...reminder,
    whenLabel: formatFullInZone(reminder.fireAt, reminder.timezone),
    relativeLabel: formatRelative(reminder.fireAt, now),
  };
}

/** List every reminder (pending first). */
export async function listReminders(): Promise<ReminderView[]> {
  const res = await fetch('/api/reminders');
  if (!res.ok) throw new Error(`Could not load reminders (${res.status})`);
  const data = await res.json();
  const list: Reminder[] = Array.isArray(data?.reminders) ? data.reminders : [];
  const now = Date.now();
  return list.map((r) => toReminderView(r, now));
}

/** Create a reminder from a natural-language request or structured fields. */
export async function createReminder(request: ReminderCreateRequest): Promise<ReminderCreateResponse> {
  const body = {
    ...request,
    timezone: request.timezone || getUserTimeZone(),
    source: request.source || 'ui',
  };
  const res = await fetch('/api/reminders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { status: 'error', error: data?.error || `Could not create the reminder (${res.status})` };
  }
  const status = (data?.status ?? 'created') as ReminderCreateResponse['status'];
  return {
    status,
    reminder: data?.reminder ? toReminderView(data.reminder) : undefined,
    reminders: Array.isArray(data?.reminders) ? data.reminders.map((r: Reminder) => toReminderView(r)) : undefined,
    clarification: data?.clarification,
    error: data?.error,
  };
}

/** Edit a reminder (time, text, recurrence). */
export async function updateReminder(id: string, changes: ReminderUpdateRequest): Promise<Reminder | null> {
  const res = await fetch(`/api/reminders/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.reminder ?? null;
}

/** Cancel a reminder. */
export async function cancelReminder(id: string): Promise<Reminder | null> {
  const res = await fetch(`/api/reminders/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.reminder ?? null;
}

/** Mark a reminder as done. */
export async function completeReminder(id: string): Promise<Reminder | null> {
  const res = await fetch(`/api/reminders/${encodeURIComponent(id)}/complete`, { method: 'POST' });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.reminder ?? null;
}

/** Delete a reminder outright. */
export async function deleteReminder(id: string): Promise<boolean> {
  const res = await fetch(`/api/reminders/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return res.ok;
}

// ---------------------------------------------------------------- notifications

export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported';

/** Can this browser show OS notifications? */
export function supportsNotifications(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

/** The current notification permission (never throws). */
export function getNotificationPermission(): NotificationPermissionState {
  if (!supportsNotifications()) return 'unsupported';
  try {
    return (window as any).Notification.permission as NotificationPermissionState;
  } catch {
    return 'default';
  }
}

/**
 * Ask for notification permission. Must be called from a user gesture
 * (a click) — browsers reject it otherwise.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (!supportsNotifications()) return 'unsupported';
  try {
    const result = await (window as any).Notification.requestPermission();
    return result as NotificationPermissionState;
  } catch {
    return getNotificationPermission();
  }
}

/**
 * Show the OS notification for a reminder.
 *
 * Returns false when notifications are unavailable or not permitted — the
 * caller still delivers the reminder in chat, so the alarm is never lost
 * just because the OS refused the permission.
 */
export function showReminderNotification(reminder: Reminder): boolean {
  if (!supportsNotifications()) return false;
  if (getNotificationPermission() !== 'granted') return false;
  try {
    const notification = new (window as any).Notification('Krisha — reminder', {
      body: reminder.title,
      tag: `krisha-reminder-${reminder.id}`,
      requireInteraction: false,
    });
    notification.onclick = () => {
      try {
        window.focus();
        notification.close();
      } catch {
        // the browser may not allow focusing; the notification still closed
      }
    };
    return true;
  } catch {
    return false;
  }
}
