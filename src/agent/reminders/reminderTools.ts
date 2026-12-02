/**
 * Reminders & Alarms — tools.
 *
 * The whole tool surface of the reminder feature. Every tool goes through the
 * ToolRegistry → Phase 18 SafetyGate like every other capability.
 *
 * Two rules shape this file:
 *
 *  - The TIME is decided by the deterministic parser on the server, never by
 *    the model. A tool may pass a natural-language request straight through
 *    and report the server's verdict — including "I need a time" — but it
 *    never invents a time of day.
 *  - The tools are thin. All state lives in the server-side durable store;
 *    these are verbs over the existing `/api/reminders` routes.
 */
import { fail, ok } from '../types';
import type { AgentTool } from '../types';
import type { Reminder, ReminderRecurrence } from './reminderTypes';
import { formatFullInZone, formatRelative, getSystemTimeZone } from './reminderTime';

const RECURRENCES: ReminderRecurrence[] = ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'];

export interface ReminderToolsDeps {
  /** Injectable clock (tests). */
  now?: () => number;
  /** Override the API base (tests). */
  baseUrl?: string;
  /** Injectable fetch (tests). */
  fetchImpl?: typeof fetch;
}

interface ReminderViewLite {
  id: string;
  title: string;
  fireAt: number;
  timezone: string;
  recurrence: ReminderRecurrence;
  status: string;
  when: string;
  relative: string;
  missed?: boolean;
  lastError?: string;
}

function viewOf(reminder: Reminder, now: number): ReminderViewLite {
  return {
    id: reminder.id,
    title: reminder.title,
    fireAt: reminder.fireAt,
    timezone: reminder.timezone,
    recurrence: reminder.recurrence,
    status: reminder.status,
    when: formatFullInZone(reminder.fireAt, reminder.timezone),
    relative: formatRelative(reminder.fireAt, now),
    ...(reminder.missed ? { missed: true } : {}),
    ...(reminder.lastError ? { lastError: reminder.lastError } : {}),
  };
}

export function createReminderTools(deps: ReminderToolsDeps = {}): AgentTool[] {
  const nowFn = deps.now || (() => Date.now());
  const base = deps.baseUrl || '';
  const doFetch = deps.fetchImpl || ((...args: Parameters<typeof fetch>) => fetch(...args));

  const request = async (path: string, init?: RequestInit): Promise<any> => {
    const res = await doFetch(`${base}${path}`, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `reminder request failed (${res.status})`);
    }
    return data;
  };

  const postJson = (path: string, body: unknown): Promise<any> =>
    request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  const reminderCreate: AgentTool = {
    name: 'reminder.create',
    description:
      'Schedule a reminder/alarm. Pass the user\'s own words as `text` ("remind me tomorrow at 7am to submit homework") and the server resolves the time deterministically; or pass `title` + `fireAt` (epoch ms) + `timezone` for a structured reminder. If the time is ambiguous the result carries a `clarification` to ask the user — never invent a time.',
    category: 'system',
    riskLevel: 'low',
    capabilities: ['reminder.create'],
    permissions: ['memory.access'],
    verification: { strategy: 'self_reported', description: 'Server-confirmed reminder record with an absolute instant and its zone' },
    inputSchema: {
      required: [],
      optional: ['text', 'title', 'fireAt', 'timezone', 'recurrence', 'weekdays', 'notes'],
      types: { text: 'string', title: 'string', fireAt: 'number', timezone: 'string', recurrence: 'string', weekdays: 'array', notes: 'string' },
      description: 'text: the user\'s natural-language request. title+fireAt: a structured reminder (fireAt is epoch milliseconds).',
    },
    async execute(input) {
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      if (!text && !title) return fail('text or title is required', { errorKind: 'invalid_input' });

      try {
        const body: Record<string, unknown> = {
          timezone: typeof input.timezone === 'string' ? input.timezone : getSystemTimeZone(),
          source: 'api',
        };
        if (text) body.text = text;
        if (title) body.title = title;
        if (input.fireAt !== undefined) body.fireAt = Number(input.fireAt);
        if (typeof input.notes === 'string') body.notes = input.notes;
        if (typeof input.recurrence === 'string' && RECURRENCES.includes(input.recurrence as ReminderRecurrence)) {
          body.recurrence = input.recurrence;
        }
        if (Array.isArray(input.weekdays)) body.weekdays = input.weekdays;

        const data = await postJson('/api/reminders', body);

        if (data?.status === 'clarification') {
          return ok({
            output: {
              status: 'clarification',
              clarification: data.clarification || 'When should I remind you?',
              title: data.title,
            },
            metadata: { needsClarification: true },
          });
        }

        const reminder = data?.reminder as Reminder | undefined;
        if (!reminder) return fail('the reminder was not created', { errorKind: 'execution_error' });

        return ok({
          output: { status: 'created', reminder: viewOf(reminder, nowFn()) },
        });
      } catch (err: any) {
        return fail(err?.message || 'Could not create the reminder', { errorKind: 'execution_error' });
      }
    },
  };

  const reminderList: AgentTool = {
    name: 'reminder.list',
    description: 'List the user\'s reminders and alarms with when they fire (read-only)',
    category: 'system',
    riskLevel: 'safe',
    capabilities: ['reminder.list'],
    permissions: ['memory.access'],
    verification: { strategy: 'self_reported', description: 'Bounded read of the durable reminder store' },
    inputSchema: { required: [], optional: ['status'], types: { status: 'string' }, description: 'Optional status filter (pending/fired/completed/cancelled)' },
    async execute(input) {
      try {
        const data = await request('/api/reminders');
        const now = nowFn();
        const filter = typeof input.status === 'string' ? input.status.trim().toLowerCase() : '';
        const list: Reminder[] = Array.isArray(data?.reminders) ? data.reminders : [];
        const filtered = filter ? list.filter((r) => r.status === filter) : list;
        return ok({
          output: {
            reminders: filtered.map((r) => viewOf(r, now)),
            stats: data?.stats ?? null,
          },
        });
      } catch (err: any) {
        return fail(err?.message || 'Could not load the reminders', { errorKind: 'execution_error' });
      }
    },
  };

  /** Shared body for the cancel / complete tools. */
  const targetOperation = (
    verb: 'cancel' | 'complete',
    description: string,
    doneSummary: (r: Reminder) => string
  ): AgentTool => ({
    name: `reminder.${verb}`,
    description,
    category: 'system',
    riskLevel: 'low',
    capabilities: [`reminder.${verb}`],
    permissions: ['memory.access'],
    verification: { strategy: 'self_reported', description: 'Server-confirmed lifecycle transition on the reminder record' },
    inputSchema: {
      required: [],
      optional: ['id', 'text'],
      types: { id: 'string', text: 'string' },
      description: 'id: the reminder id. text: a natural-language request such as "cancel reminder 2" or "cancel the dentist one".',
    },
    async execute(input) {
      const id = typeof input.id === 'string' ? input.id.trim() : '';
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      try {
        let targetId = id;
        if (!targetId && text) {
          // The server resolves the target (position or title match) and
          // applies the operation — one implementation, one answer.
          const data = await postJson('/api/reminders', { text, source: 'api' });
          if (data?.status === 'clarification') {
            return ok({
              output: { status: 'clarification', clarification: data.clarification },
              metadata: { needsClarification: true },
            });
          }
          const reminder = data?.reminder as Reminder | undefined;
          if (!reminder) return fail('no matching reminder was found', { errorKind: 'not_found' });
          return ok({ output: { status: data?.status ?? verb, reminder: viewOf(reminder, nowFn()) } });
        }
        if (!targetId) return fail('id or text is required', { errorKind: 'invalid_input' });

        const data = await postJson(`/api/reminders/${encodeURIComponent(targetId)}/${verb}`, {});
        const reminder = data?.reminder as Reminder | undefined;
        if (!reminder) return fail('the reminder was not found', { errorKind: 'not_found' });
        return ok({ output: { status: verb, summary: doneSummary(reminder), reminder: viewOf(reminder, nowFn()) } });
      } catch (err: any) {
        return fail(err?.message || `Could not ${verb} the reminder`, { errorKind: 'execution_error' });
      }
    },
  });

  const reminderCancel = targetOperation(
    'cancel',
    'Cancel a reminder or alarm (by id, or by natural language such as "cancel reminder 2" / "cancel the dentist one")',
    (r) => `Cancelled "${r.title}".`
  );

  const reminderComplete = targetOperation(
    'complete',
    'Mark a reminder or alarm as done (by id, or by natural language such as "mark reminder 2 as complete")',
    (r) => `Marked "${r.title}" as done.`
  );

  const reminderUpdate: AgentTool = {
    name: 'reminder.update',
    description:
      'Edit an existing reminder: change its text, its time (fireAt in epoch ms + timezone), or its recurrence. Never change the time silently — the caller must supply the new time explicitly.',
    category: 'system',
    riskLevel: 'low',
    capabilities: ['reminder.update'],
    permissions: ['memory.access'],
    verification: { strategy: 'self_reported', description: 'Server-confirmed updated reminder record' },
    inputSchema: {
      required: ['id'],
      optional: ['title', 'notes', 'fireAt', 'timezone', 'recurrence', 'weekdays'],
      types: { id: 'string', title: 'string', notes: 'string', fireAt: 'number', timezone: 'string', recurrence: 'string', weekdays: 'array' },
      description: 'id: the reminder id. fireAt: epoch milliseconds for the new time.',
    },
    async execute(input) {
      const id = typeof input.id === 'string' ? input.id.trim() : '';
      if (!id) return fail('id is required', { errorKind: 'invalid_input' });

      const body: Record<string, unknown> = {};
      if (typeof input.title === 'string' && input.title.trim()) body.title = input.title.trim();
      if (typeof input.notes === 'string') body.notes = input.notes;
      if (input.fireAt !== undefined) body.fireAt = Number(input.fireAt);
      if (typeof input.timezone === 'string') body.timezone = input.timezone;
      if (typeof input.recurrence === 'string' && RECURRENCES.includes(input.recurrence as ReminderRecurrence)) {
        body.recurrence = input.recurrence;
      }
      if (Array.isArray(input.weekdays)) body.weekdays = input.weekdays;
      if (Object.keys(body).length === 0) return fail('nothing to change', { errorKind: 'invalid_input' });

      try {
        const data = await request(`/api/reminders/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const reminder = data?.reminder as Reminder | undefined;
        if (!reminder) return fail('the reminder was not found', { errorKind: 'not_found' });
        return ok({ output: { status: 'updated', reminder: viewOf(reminder, nowFn()) } });
      } catch (err: any) {
        return fail(err?.message || 'Could not update the reminder', { errorKind: 'execution_error' });
      }
    },
  };

  return [reminderCreate, reminderList, reminderCancel, reminderComplete, reminderUpdate];
}
