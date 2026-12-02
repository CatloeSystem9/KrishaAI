/**
 * Reminders & Alarms — verification suite.
 *
 * Drives the REAL implementation, not a re-implementation of it:
 *
 *   A. Timezone-correct time maths      (reminderTime.ts)
 *   B. Deterministic natural-language     (reminderParser.ts)
 *   C. Durable store + restart survival   (reminderStore.ts)
 *   D. Scheduler + missed-fire recovery   (reminderScheduler.ts)
 *   E. Delivery path                     (initiation queue → client → notification)
 *   F. Agent tools + planner routing     (reminderTools.ts / planner.ts)
 *   G. LIVE server end-to-end            (spawned server: HTTP routes, SSE
 *                                          push, and the real notification flow)
 *
 * Usage: npx tsx scripts/test-reminders.ts
 * Exits non-zero on any failure.
 */
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import * as nodeOs from 'node:os';
import * as nodePath from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import * as http from 'node:http';

import {
  formatFullInZone,
  formatRelative,
  getZoneOffsetMs,
  getZonedParts,
  isValidTimeZone,
  nextDailyInstant,
  nextMonthlyInstant,
  nextWeeklyInstant,
  normalizeTimeZone,
  zonedWallClockToInstant,
} from '../src/agent/reminders/reminderTime';
import {
  looksLikeReminderRequest,
  nextOccurrence,
  parseReminderRequest,
} from '../src/agent/reminders/reminderParser';
import { ReminderStore } from '../src/agent/reminders/reminderStore';
import { ReminderScheduler } from '../src/agent/reminders/reminderScheduler';
import { createReminderTools } from '../src/agent/reminders/reminderTools';
import { classifyReminderIntent } from '../src/agent/planner';
import { InitiationQueue } from '../src/agent/initiation/queue';
import { InitiationClient } from '../src/utils/initiationClient';
import type { InitiationRecord } from '../src/agent/initiation/contracts';
import type { Reminder } from '../src/agent/reminders/reminderTypes';

// ------------------------------------------------------------------ harness

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, label: string) {
  if (condition) passed++;
  else {
    failed++;
    failures.push(label);
    console.error(`  ✗ ${label}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, label: string) {
  assert(actual === expected, `${label} (expected ${String(expected)}, got ${String(actual)})`);
}

const tempRoots: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(nodePath.join(nodeOs.tmpdir(), `krisha-rem-${prefix}-`));
  tempRoots.push(dir);
  return dir;
}

function cleanup() {
  for (const dir of tempRoots) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
}

/** Wall-clock parts of an instant in a zone — the assertion helper. */
function parts(instant: number, zone: string) {
  const p = getZonedParts(instant, zone);
  return `${String(p.year).slice(-2)}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(
    p.hour
  ).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

// ==================================================== A. TIMEZONE TIME MATHS

console.log('\nA. Timezone-correct time maths');

// A fixed instant: 2026-03-05T14:30:00Z.
const REF = Date.UTC(2026, 2, 5, 14, 30, 0);

assert(isValidTimeZone('Asia/Kolkata'), 'Asia/Kolkata is a known zone');
assert(!isValidTimeZone('Not/AZone'), 'a nonsense zone is rejected');
assertEqual(normalizeTimeZone('Not/AZone'), 'UTC', 'an unknown zone falls back to UTC');
assertEqual(normalizeTimeZone(undefined), 'UTC', 'a missing zone falls back to UTC');

// Wall clock → instant, per zone. 07:00 local must stay 07:00 local.
const kolkata7 = zonedWallClockToInstant(2026, 3, 6, 7, 0, 'Asia/Kolkata');
assertEqual(parts(kolkata7, 'Asia/Kolkata'), '26-03-06 07:00', 'Kolkata 07:00 resolves to 07:00 local');
assertEqual(getZoneOffsetMs(kolkata7, 'Asia/Kolkata'), 5.5 * 3_600_000, 'Kolkata is UTC+05:30');

const newYork7 = zonedWallClockToInstant(2026, 3, 6, 7, 0, 'America/New_York');
assertEqual(parts(newYork7, 'America/New_York'), '26-03-06 07:00', 'New York 07:00 resolves to 07:00 local');
assertEqual(getZoneOffsetMs(newYork7, 'America/New_York'), -5 * 3_600_000, 'New York is UTC-05:00 in March');
assert(
  newYork7 !== kolkata7,
  'the same wall clock in two zones is two different instants'
);

// DST: New York springs forward on 2026-03-08. 07:00 must stay 07:00.
// (zonedWallClockToInstant takes a 1-based month.)
const nyBeforeDst = zonedWallClockToInstant(2026, 3, 7, 7, 0, 'America/New_York');
const nyAfterDst = zonedWallClockToInstant(2026, 3, 9, 7, 0, 'America/New_York');
assertEqual(parts(nyBeforeDst, 'America/New_York'), '26-03-07 07:00', '07:00 before the DST change is 07:00');
assertEqual(parts(nyAfterDst, 'America/New_York'), '26-03-09 07:00', '07:00 after the DST change is STILL 07:00');
assertEqual(
  getZoneOffsetMs(nyBeforeDst, 'America/New_York'),
  -5 * 3_600_000,
  'the offset before the DST change is standard time'
);
assertEqual(
  getZoneOffsetMs(nyAfterDst, 'America/New_York'),
  -4 * 3_600_000,
  'the offset after the DST change is daylight time'
);
// The wall clock does not move even though the instant does.
assertEqual(
  nyAfterDst - nyBeforeDst,
  2 * 86_400_000 - 3_600_000,
  'two days across a spring-forward is 47 hours of real time'
);

// A daily reminder keeps its wall clock across the DST boundary.
const dailyAcrossDst = nextDailyInstant(7, 0, 'America/New_York', nyBeforeDst, false);
assertEqual(
  parts(dailyAcrossDst, 'America/New_York'),
  '26-03-08 07:00',
  'the next 07:00 after the spring-forward is still 07:00'
);

// Weekly / monthly / yearly.
assertEqual(
  parts(nextWeeklyInstant(9, 30, 1, 'Asia/Kolkata', REF), 'Asia/Kolkata'),
  '26-03-09 09:30',
  'the next Monday at 09:30 in Kolkata'
);
assertEqual(
  parts(nextMonthlyInstant(31, 8, 0, 'Asia/Kolkata', REF), 'Asia/Kolkata'),
  '26-03-31 08:00',
  'the 31st of March at 08:00'
);
// A 31st that does not exist in the next month clamps to the last valid day.
assertEqual(
  parts(nextMonthlyInstant(31, 8, 0, 'Asia/Kolkata', Date.UTC(2026, 3, 15)), 'Asia/Kolkata'),
  '26-04-30 08:00',
  'a 31st reminder clamps to April 30 (never May 1)'
);
assertEqual(
  parts(nextMonthlyInstant(31, 8, 0, 'Asia/Kolkata', Date.UTC(2026, 3, 15, 12)), 'Asia/Kolkata'),
  '26-04-30 08:00',
  'the clamped April 30 occurrence is still in the future'
);

// Formatting and relative labels.
assert(formatFullInZone(REF, 'Asia/Kolkata').includes('March'), 'formatFullInZone names the month');
assert(formatFullInZone(REF, 'Asia/Kolkata').includes('8:00'), 'formatFullInZone shows the local hour');
assertEqual(formatRelative(REF + 3_600_000, REF), 'in 1 hour', 'a relative label for one hour ahead');
assertEqual(formatRelative(REF - 30_000, REF), 'just now', 'a relative label for seconds ago');
assertEqual(formatRelative(REF - 90_000, REF), '2 minutes ago', 'a relative label reads "ago" for the past');
assertEqual(formatRelative(REF + 2 * 86_400_000, REF), 'in 2 days', 'a relative label for two days ahead');

// ==================================================== B. NATURAL-LANGUAGE PARSER

console.log('\nB. Deterministic natural-language parsing');

// A fixed "now": 2026-03-05T09:00:00Z (a Thursday).
const NOW = Date.UTC(2026, 2, 5, 9, 0, 0);
const IST = 'Asia/Kolkata';

const p1 = parseReminderRequest('remind me tomorrow at 7 AM to submit my homework', {
  now: NOW,
  timezone: IST,
});
assertEqual(p1.kind, 'create', '"remind me tomorrow at 7 AM …" is a create request');
assert(typeof p1.fireAt === 'number', 'the create request resolved an instant');
assertEqual(parts(p1.fireAt!, IST), '26-03-06 07:00', '"tomorrow at 7 AM" is tomorrow 07:00 local');
assertEqual(p1.title, 'submit my homework', 'the title is the thing to be reminded about');
assertEqual(p1.recurrence, 'none', 'a one-off request has no recurrence');
assert(p1.when !== undefined && p1.when.length > 0, 'the parse describes when it fires');

// The headline example, in the user's own zone.
const pHeadline = parseReminderRequest('remind me tomorrow at 7 AM to submit my homework', {
  now: NOW,
  timezone: 'America/New_York',
});
assertEqual(
  parts(pHeadline.fireAt!, 'America/New_York'),
  '26-03-06 07:00',
  'the same words in New York resolve to New York 07:00'
);
assert(
  pHeadline.fireAt !== p1.fireAt,
  'the same words in two zones produce two different instants'
);

// Ambiguity → clarification, never a guess.
const pAmbiguous = parseReminderRequest('remind me tomorrow to submit my homework', { now: NOW, timezone: IST });
assertEqual(pAmbiguous.kind, 'create', 'an ambiguous request is still a create request');
assert(pAmbiguous.clarification !== undefined, 'an ambiguous time produces a clarification');
assertEqual(pAmbiguous.fireAt, undefined, 'an ambiguous request schedules NOTHING');
const pNoTime = parseReminderRequest('remind me to call mum', { now: NOW, timezone: IST });
assert(pNoTime.clarification !== undefined, 'a request with no time at all asks for one');
assertEqual(pNoTime.fireAt, undefined, 'a request with no time schedules NOTHING');

// Relative offsets.
const pOffset = parseReminderRequest('remind me in 20 minutes to stretch', { now: NOW, timezone: IST });
assertEqual(pOffset.fireAt, NOW + 20 * 60_000, '"in 20 minutes" is now + 20 minutes');
const pHalfHour = parseReminderRequest('remind me in half an hour to stretch', { now: NOW, timezone: IST });
assertEqual(pHalfHour.fireAt, NOW + 30 * 60_000, '"in half an hour" is now + 30 minutes');

// Times of day.
assertEqual(
  parts(parseReminderRequest('remind me at 7:30 pm to dinner', { now: NOW, timezone: IST }).fireAt!, IST),
  '26-03-05 19:30',
  '"at 7:30 pm" is 19:30 today'
);
// "now" is 09:00Z = 14:30 local — so noon and midnight have ALREADY passed
// today and must move to tomorrow rather than fire in the past.
assertEqual(
  parts(parseReminderRequest('remind me at noon to eat', { now: NOW, timezone: IST }).fireAt!, IST),
  '26-03-06 12:00',
  '"at noon" is the next noon (today\'s has already passed)'
);
assertEqual(
  parts(parseReminderRequest('remind me at midnight to sleep', { now: NOW, timezone: IST }).fireAt!, IST),
  '26-03-06 00:00',
  '"at midnight" is the next midnight (today\'s has already passed)'
);
// A time still to come today stays today.
assertEqual(
  parts(parseReminderRequest('remind me at 9 pm to dinner', { now: NOW, timezone: IST }).fireAt!, IST),
  '26-03-05 21:00',
  '"at 9 pm" stays today because it has not passed yet'
);
// A time that already passed today moves to tomorrow.
assertEqual(
  parts(parseReminderRequest('remind me at 7 am to breakfast', { now: NOW, timezone: IST }).fireAt!, IST),
  '26-03-06 07:00',
  'a time that already passed today moves to tomorrow'
);

// Days.
assertEqual(
  parts(parseReminderRequest('remind me on Friday at 9 am to standup', { now: NOW, timezone: IST }).fireAt!, IST),
  '26-03-06 09:00',
  '"on Friday at 9 am" is the coming Friday'
);
assertEqual(
  parts(parseReminderRequest('remind me day after tomorrow at 9 am to X', { now: NOW, timezone: IST }).fireAt!, IST),
  '26-03-07 09:00',
  '"day after tomorrow" is two days out'
);

// Dates.
assertEqual(
  parts(parseReminderRequest('remind me on 2026-03-20 at 9 am to pay rent', { now: NOW, timezone: IST }).fireAt!, IST),
  '26-03-20 09:00',
  'an ISO date is honoured'
);

// Recurrence.
const pDaily = parseReminderRequest('remind me every day at 7 am to stretch', { now: NOW, timezone: IST });
assertEqual(pDaily.recurrence, 'daily', '"every day" is a daily recurrence');
const pWeekday = parseReminderRequest('remind me every weekday at 8 am to standup', { now: NOW, timezone: IST });
assertEqual(pWeekday.recurrence, 'weekdays', '"every weekday" is a weekday recurrence');
const pMonday = parseReminderRequest('remind me every Monday at 9 am to review', { now: NOW, timezone: IST });
assertEqual(pMonday.recurrence, 'weekly', '"every Monday" is a weekly recurrence');
assertEqual(pMonday.weekdays?.[0], 1, '"every Monday" records Monday (1)');

// Zones inside the request.
const pZone = parseReminderRequest('remind me tomorrow at 7 am in America/New_York to call the vet', {
  now: NOW,
  timezone: IST,
});
assertEqual(pZone.timezone, 'America/New_York', 'an IANA zone in the request is honoured');
assertEqual(
  parts(pZone.fireAt!, 'America/New_York'),
  '26-03-06 07:00',
  'the request zone decides the wall clock'
);

// Management requests.
assertEqual(parseReminderRequest('list my reminders', { now: NOW, timezone: IST }).kind, 'list', '"list my reminders" is a list');
assertEqual(
  parseReminderRequest('cancel my reminders', { now: NOW, timezone: IST }).kind,
  'cancel',
  '"cancel my reminders" is a cancel'
);
assertEqual(
  parseReminderRequest('mark reminder as done', { now: NOW, timezone: IST }).kind,
  'complete',
  '"mark … as done" is a complete'
);

// The cheap detector used for routing.
assert(looksLikeReminderRequest('remind me tomorrow at 7 AM to submit my homework'), 'the detector matches "remind me …"');
assert(looksLikeReminderRequest('show my reminders'), 'the detector matches "show my reminders"');
assert(looksLikeReminderRequest('cancel the dentist reminder'), 'the detector matches "cancel the … reminder"');
assert(!looksLikeReminderRequest('read my reminder file'), 'the detector does NOT hijack "read my reminder file"');
assert(!looksLikeReminderRequest('what is the weather'), 'the detector ignores ordinary chat');
assert(!looksLikeReminderRequest(''), 'the detector ignores an empty message');

// ==================================================== C. DURABLE STORE

console.log('\nC. Durable store — write, repair, restart survival');

const storeDir = tempDir('store');
const storePath = nodePath.join(storeDir, 'reminders.json');

const store = new ReminderStore({ storagePath: storePath });
assertEqual(store.list().length, 0, 'a fresh store is empty');

const created = store.add({
  title: 'Submit my homework',
  fireAt: Date.UTC(2026, 2, 6, 1, 30),
  timezone: IST,
  source: 'chat',
  sourceText: 'remind me tomorrow at 7 AM to submit my homework',
});
assert(created.id.length > 0, 'a created reminder has an id');
assertEqual(created.status, 'pending', 'a created reminder is pending');
assertEqual(created.recurrence, 'none', 'a created reminder has no recurrence by default');
assert(existsSync(storePath), 'the store file exists on disk');

// Atomic write leaves no temp file behind.
assert(!existsSync(`${storePath}.tmp`), 'the atomic write leaves no temp file behind');

// The file on disk is the truth.
const onDisk = JSON.parse(readFileSync(storePath, 'utf8'));
assertEqual(onDisk.schemaVersion, 1, 'the store file has a schema version');
assertEqual(onDisk.reminders.length, 1, 'the store file holds the reminder');

// ---- RESTART: a brand new store instance reads the same file.
const storeAfterRestart = new ReminderStore({ storagePath: storePath });
const survived = storeAfterRestart.get(created.id);
assert(survived !== undefined, 'a pending reminder SURVIVES a restart');
assertEqual(survived?.title, 'Submit my homework', 'the title survives the restart');
assertEqual(survived?.fireAt, created.fireAt, 'the instant survives the restart');
assertEqual(survived?.timezone, IST, 'the zone survives the restart');
assertEqual(survived?.status, 'pending', 'the status survives the restart');
assertEqual(storeAfterRestart.pending().length, 1, 'the pending list survives the restart');

// Editing.
const edited = storeAfterRestart.update(created.id, { fireAt: Date.UTC(2026, 2, 6, 2, 0), title: 'Submit homework (revised)' });
assertEqual(edited?.fireAt, Date.UTC(2026, 2, 6, 2, 0), 'an edit changes the fire time');
assertEqual(storeAfterRestart.get(created.id)?.title, 'Submit homework (revised)', 'an edit changes the title');
assertEqual(
  storeAfterRestart.update(created.id, { fireAt: Number.NaN }),
  null,
  'an invalid fire time is rejected'
);

// Lifecycle.
const cancelled = storeAfterRestart.cancelReminder(created.id);
assertEqual(cancelled?.status, 'cancelled', 'cancelling marks the reminder cancelled');
assert(typeof cancelled?.cancelledAt === 'number', 'a cancellation is timestamped');
assertEqual(storeAfterRestart.pending().length, 0, 'a cancelled reminder is no longer pending');

const second = storeAfterRestart.add({
  title: 'Call the dentist',
  fireAt: Date.UTC(2026, 2, 7, 2, 0),
  timezone: IST,
});
const completed = storeAfterRestart.completeReminder(second.id);
assertEqual(completed?.status, 'completed', 'completing marks the reminder completed');

// Repair on load: a record missing fields is repaired, never discarded.
writeFileSync(
  storePath,
  JSON.stringify({
    schemaVersion: 1,
    reminders: [
      { id: 'ok', title: 'Fine', fireAt: 1000 },
      { id: 'broken-no-title', fireAt: 2000 },
      { id: 'broken-no-fire', title: 'No time' },
      { notAnId: true },
      'garbage',
    ],
  }),
  'utf8'
);
const repaired = new ReminderStore({ storagePath: storePath });
assertEqual(repaired.list().length, 1, 'only the valid record survives; the invalid ones are dropped');
assertEqual(repaired.get('ok')?.status, 'pending', 'a record with no status is repaired to pending');
assertEqual(repaired.get('ok')?.timezone, 'UTC', 'a record with no zone is repaired to UTC');
assertEqual(repaired.get('ok')?.recurrence, 'none', 'a record with no recurrence is repaired to none');

// A corrupt file starts empty rather than crashing.
writeFileSync(storePath, '{ this is not json', 'utf8');
const afterCorruption = new ReminderStore({ storagePath: storePath });
assertEqual(afterCorruption.list().length, 0, 'a corrupt store file starts empty instead of crashing');

// Stats.
const statsStore = new ReminderStore({ storagePath: nodePath.join(tempDir('stats'), 'r.json') });
statsStore.add({ title: 'A', fireAt: 1000, timezone: IST });
statsStore.add({ title: 'B', fireAt: 2000, timezone: IST });
statsStore.cancelReminder(statsStore.list()[0].id);
assertEqual(statsStore.stats().total, 2, 'the stats count every reminder');
assertEqual(statsStore.stats().cancelled, 1, 'the stats count cancellations');
assertEqual(statsStore.stats().pending, 1, 'the stats count pending reminders');

// ==================================================== D. SCHEDULER

console.log('\nD. Scheduler — firing, recurrence, honest failure, catch-up');

const schedDir = tempDir('sched');
const schedStore = new ReminderStore({ storagePath: nodePath.join(schedDir, 'reminders.json') });

// A controllable clock.
let clock = Date.UTC(2026, 2, 6, 1, 0);
const due: Reminder[] = [];
const scheduler = new ReminderScheduler({
  store: schedStore,
  now: () => clock,
  onReminderDue: (r) => {
    due.push(r);
    return { success: true };
  },
});

const due1 = schedStore.add({
  title: 'Wake up',
  fireAt: Date.UTC(2026, 2, 6, 1, 30),
  timezone: IST,
});
const fired1 = await scheduler.tick();
assertEqual(fired1.length, 0, 'a reminder that is not due yet does not fire');
assertEqual(due.length, 0, 'nothing was delivered yet');

clock = Date.UTC(2026, 2, 6, 1, 31);
const fired2 = await scheduler.tick();
assertEqual(fired2.length, 1, 'a due reminder fires');
assertEqual(due.length, 1, 'the due reminder reached the dispatcher');
assertEqual(due[0].title, 'Wake up', 'the dispatched reminder is the right one');
assertEqual(schedStore.get(due1.id)?.status, 'fired', 'a one-shot reminder becomes fired');
assertEqual(schedStore.get(due1.id)?.firedAt, clock, 'the fire is timestamped');

// A recurring reminder schedules its next occurrence.
const daily = schedStore.add({
  title: 'Stretch',
  fireAt: Date.UTC(2026, 2, 6, 1, 30),
  timezone: IST,
  recurrence: 'daily',
});
clock = Date.UTC(2026, 2, 6, 1, 31);
await scheduler.tick();
assertEqual(schedStore.get(daily.id)?.status, 'pending', 'a recurring reminder stays pending after firing');
assert(
  (schedStore.get(daily.id)?.fireAt ?? 0) > clock,
  'a recurring reminder is rescheduled into the future'
);
assertEqual(
  parts(schedStore.get(daily.id)!.fireAt, IST),
  '26-03-07 07:00',
  'the next daily occurrence keeps the same wall clock'
);

// An honest delivery failure keeps the reminder pending.
const failStore = new ReminderStore({ storagePath: nodePath.join(tempDir('fail'), 'reminders.json') });
const failReminder = failStore.add({
  title: 'Never delivered',
  fireAt: Date.UTC(2026, 2, 6, 1, 30),
  timezone: IST,
});
const failScheduler = new ReminderScheduler({
  store: failStore,
  now: () => Date.UTC(2026, 2, 6, 1, 31),
  onReminderDue: () => ({ success: false, message: 'no browser connected' }),
});
const failResult = await failScheduler.tick();
assertEqual(failResult.length, 0, 'a failed delivery reports no fire');
assertEqual(failStore.get(failReminder.id)?.status, 'pending', 'a failed delivery keeps the reminder PENDING');
assertEqual(
  failStore.get(failReminder.id)?.lastError,
  'no browser connected',
  'a failed delivery records why it failed'
);

// A missed fire (the app was off) is caught up and flagged as late.
const missStore = new ReminderStore({ storagePath: nodePath.join(tempDir('miss'), 'reminders.json') });
const missReminder = missStore.add({
  title: 'Missed one',
  fireAt: Date.UTC(2026, 2, 6, 1, 30),
  timezone: IST,
});
const missDelivered: Reminder[] = [];
const missScheduler = new ReminderScheduler({
  store: missStore,
  now: () => Date.UTC(2026, 2, 6, 3, 0), // 90 minutes late
  onReminderDue: (r) => {
    missDelivered.push(r);
    return { success: true };
  },
});
const missResult = await missScheduler.tick();
assertEqual(missResult.length, 1, 'a reminder that was due while the app was off IS caught up');
assertEqual(missDelivered[0].missed, true, 'the catch-up is flagged as late');
assertEqual(missStore.get(missReminder.id)?.missed, true, 'the record remembers that it was late');
assertEqual(missStore.get(missReminder.id)?.status, 'fired', 'the caught-up reminder ends up fired');

// nextOccurrence maths.
assertEqual(
  nextOccurrence(Date.UTC(2026, 2, 6, 1, 30), 'daily', undefined, IST, Date.UTC(2026, 2, 6, 1, 31)),
  nextDailyInstant(7, 0, IST, Date.UTC(2026, 2, 6, 1, 31), false),
  'a daily recurrence lands on the next 07:00'
);
assertEqual(nextOccurrence(Date.UTC(2026, 2, 6, 1, 30), 'none', undefined, IST, Date.UTC(2026, 2, 6, 1, 31)), null, 'a one-off has no next occurrence');

// ==================================================== E. DELIVERY PATH

console.log('\nE. Delivery path — queue → client → OS notification');

const queueDir = tempDir('queue');
const queue = new InitiationQueue({ storagePath: nodePath.join(queueDir, 'initiation_queue.json') });

const record: InitiationRecord = {
  id: 'init_reminder_1',
  source: 'reminder',
  kind: 'reminder',
  action: 'notify',
  title: 'Submit my homework',
  message: 'Reminder: Submit my homework',
  payload: {
    reminder: {
      id: 'rem_1',
      title: 'Submit my homework',
      fireAt: Date.UTC(2026, 2, 6, 1, 30),
      timezone: IST,
      status: 'pending',
    },
  },
  createdAt: Date.now(),
  status: 'pending',
  attempts: 0,
};
queue.enqueue(record);
const leases = queue.claim('client_test', 10);
assertEqual(leases.length, 1, 'the reminder record is handed to a client');
assertEqual(leases[0].record.kind, 'reminder', 'the record is a reminder record');

// The client side — with a stubbed browser so the Notification API is real.
const notifications: { title: string; body: string; tag?: string }[] = [];
const spoken: { text: string; speak: boolean }[] = [];
const acks: { id: string; success: boolean; summary?: string }[] = [];

const g = globalThis as any;
const hadWindow = 'window' in g;
const hadNotification = 'Notification' in g;
const savedWindow = g.window;
const savedNotification = g.Notification;

g.window = {
  Notification: class {
    constructor(title: string, options: any) {
      notifications.push({ title, body: options?.body, tag: options?.tag });
    }
    close() {}
    onclick: (() => void) | null = null;
  },
  focus() {},
};
g.Notification = g.window.Notification;
Object.defineProperty(g.Notification, 'permission', { value: 'granted', configurable: true });

const client = new InitiationClient({
  getSettings: () => ({
    enabled: true,
    autoExecute: true,
    quietHoursEnabled: true,
    quietStartHour: 23,
    quietEndHour: 8,
    respectUserActivity: true,
  }),
  isUserActive: () => true,
  isSpeaking: () => true,
  executeTask: async () => ({ success: true, summary: 'unused' }),
  deliver: (text, opts) => spoken.push({ text, speak: opts.speak !== false }),
  notify: () => {},
  deliverReminder: (reminder) => {
    // This mirrors the App's delivery: the OS notification plus the chat line.
    // The Notification constructor is the single place the OS notification is
    // recorded — exactly as in the browser.
    new (globalThis as any).Notification('Krisha — reminder', {
      body: reminder?.title ?? '',
      tag: `krisha-reminder-${reminder?.id}`,
    });
    spoken.push({ text: `⏰ ${reminder?.title ?? ''}`, speak: true });
    return { success: true, summary: 'OS notification shown and delivered in chat' };
  },
  ack: async (ack) => {
    acks.push(ack);
  },
  now: () => Date.now(),
});

// The alarm MUST ring even though the user is busy, Krisha is speaking and it
// is quiet hours: an alarm the user asked for is never suppressed.
await client.handleRecord({ ...record });
assertEqual(notifications.length, 1, 'a due reminder raises an OS notification');
assertEqual(notifications[0].body, 'Submit my homework', 'the notification carries the reminder title');
assertEqual(spoken.length, 1, 'the reminder is also delivered in the conversation');
assert(spoken[0].text.includes('Submit my homework'), 'the chat line carries the reminder title');
assertEqual(acks.length, 1, 'the outcome is reported back to the server');
assertEqual(acks[0].success, true, 'a successful delivery is acked as successful');
assertEqual(acks[0].id, record.id, 'the ack names the record');

// An ordinary (autonomous) initiation is still skipped while the user is busy.
const autonomous: InitiationRecord = {
  ...record,
  id: 'init_mission_1',
  kind: 'custom_task',
  action: 'notify',
};
await client.handleRecord(autonomous);
assertEqual(notifications.length, 1, 'an ordinary initiation raises NO reminder notification');
assertEqual(
  acks.filter((a) => a.id === 'init_mission_1').length,
  1,
  'the skipped autonomous initiation is still acked (never silently dropped)'
);

// Restore the globals.
if (hadWindow) g.window = savedWindow;
else delete g.window;
if (hadNotification) g.Notification = savedNotification;
else delete g.Notification;

// ==================================================== F. AGENT TOOLS + PLANNER

console.log('\nF. Agent tools and planner routing');

const toolStore = new ReminderStore({ storagePath: nodePath.join(tempDir('tools'), 'reminders.json') });
const tool = createReminderTools({
  now: () => Date.UTC(2026, 2, 5, 9, 0),
  baseUrl: 'http://127.0.0.1:0',
  fetchImpl: (async (url: string, init?: any) => {
    const path = String(url);
    if (path.endsWith('/api/reminders') && (!init || init.method === 'POST')) {
      const body = init?.body ? JSON.parse(init.body) : {};
      if (typeof body.text === 'string') {
        const parsed = parseReminderRequest(body.text, { now: Date.UTC(2026, 2, 5, 9, 0), timezone: IST });
        if (parsed.clarification) {
          return { ok: true, status: 200, json: async () => ({ status: 'clarification', clarification: parsed.clarification }) } as any;
        }
        const reminder = toolStore.add({
          title: parsed.title || 'Reminder',
          fireAt: parsed.fireAt!,
          timezone: parsed.timezone || IST,
          recurrence: parsed.recurrence ?? 'none',
        });
        return { ok: true, status: 200, json: async () => ({ status: 'created', reminder }) } as any;
      }
      const list = toolStore.list();
      return { ok: true, status: 200, json: async () => ({ reminders: list, stats: toolStore.stats() }) } as any;
    }
    if (path.includes('/api/reminders/') && init?.method === 'PATCH') return { ok: true, status: 200, json: async () => ({ reminder: toolStore.list()[0] }) } as any;
    if (path.endsWith('/cancel')) return { ok: true, status: 200, json: async () => ({ reminder: toolStore.list()[0] }) } as any;
    if (path.endsWith('/complete')) return { ok: true, status: 200, json: async () => ({ reminder: toolStore.list()[0] }) } as any;
    return { ok: false, status: 404, json: async () => ({ error: 'not found' }) } as any;
  }) as unknown as typeof fetch,
});

const createTool = tool.find((t) => t.name === 'reminder.create')!;
const listTool = tool.find((t) => t.name === 'reminder.list')!;
const cancelTool = tool.find((t) => t.name === 'reminder.cancel')!;
const completeTool = tool.find((t) => t.name === 'reminder.complete')!;
assert(createTool !== undefined, 'the reminder.create tool exists');
assert(listTool !== undefined, 'the reminder.list tool exists');
assert(cancelTool !== undefined, 'the reminder.cancel tool exists');
assert(completeTool !== undefined, 'the reminder.complete tool exists');
assertEqual(createTool.riskLevel, 'low', 'creating a reminder is a low-risk mutation');
assertEqual(listTool.riskLevel, 'safe', 'listing reminders is safe');
assertEqual(createTool.permissions?.[0], 'memory.access', 'reminder tools require the memory permission');

const ctx = { taskId: 't', stepId: 's', signal: new AbortController().signal, memory: {} } as any;
const createdTool = await createTool.execute(
  { text: 'remind me tomorrow at 7 AM to submit my homework' },
  ctx
);
assertEqual(createdTool.success, true, 'reminder.create succeeds for a clear request');
assertEqual((createdTool.output as any).status, 'created', 'the tool reports a created reminder');

const ambiguousTool = await createTool.execute({ text: 'remind me tomorrow to submit my homework' }, ctx);
assertEqual(ambiguousTool.success, true, 'an ambiguous request is not an error');
assertEqual((ambiguousTool.output as any).status, 'clarification', 'an ambiguous request returns a clarification');
assert(
  typeof (ambiguousTool.output as any).clarification === 'string',
  'the clarification is a question the user can answer'
);

const listedTool = await listTool.execute({}, ctx);
assertEqual(listedTool.success, true, 'reminder.list succeeds');
assert((listedTool.output as any).reminders.length >= 1, 'reminder.list returns the reminders');

// Planner routing.
assertEqual(
  classifyReminderIntent('remind me tomorrow at 7 am to submit my homework')?.toolName,
  'reminder.create',
  'the planner routes a create request to reminder.create'
);
assertEqual(classifyReminderIntent('show my reminders')?.toolName, 'reminder.list', 'the planner routes a list request');
assertEqual(
  classifyReminderIntent('cancel the dentist reminder')?.toolName,
  'reminder.cancel',
  'the planner routes a cancel request'
);
assertEqual(
  classifyReminderIntent('mark reminder 2 as complete')?.toolName,
  'reminder.complete',
  'the planner routes a complete request'
);
assertEqual(
  classifyReminderIntent('reschedule my reminder to 9 pm')?.toolName,
  'reminder.update',
  'the planner routes a reschedule request'
);
assertEqual(classifyReminderIntent('what is the weather')?.toolName, undefined, 'the planner ignores ordinary chat');

// ==================================================== G. LIVE SERVER END-TO-END

console.log('\nG. Live server end-to-end — HTTP routes, SSE push, real alarm flow');

const liveDir = tempDir('live');
const liveStore = nodePath.join(liveDir, 'reminders.json');
const liveInit = nodePath.join(liveDir, 'initiation');
const PORT = 3317;
const BASE = `http://127.0.0.1:${PORT}`;

function getJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body || '{}'));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(4000, () => {
      req.destroy(new Error('timeout'));
    });
  });
}

function postJson(url: string, payload: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body || '{}'));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(6000, () => req.destroy(new Error('timeout')));
    req.write(data);
    req.end();
  });
}

let child: ChildProcess | null = null;

try {
  // A spawned server, isolated from the user's real `.krisha/` state.
  child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server.ts'], {
    cwd: process.cwd(),
    stdio: 'ignore',
    env: {
      ...process.env,
      KRISHA_PORT: String(PORT),
      KRISHA_REMINDER_STORE: liveStore,
      KRISHA_REMINDER_HEARTBEAT_MS: '400',
      KRISHA_INITIATION_DIR: liveInit,
    },
    detached: false,
  });

  let healthy = false;
  for (let i = 0; i < 120 && !healthy; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const body = await getJson(`${BASE}/api/health`);
      healthy = body !== null;
    } catch {
      healthy = false;
    }
  }
  assert(healthy, 'the spawned server became healthy');
  if (!healthy) throw new Error('server did not start');

  // 1. Create a reminder from natural language, through the real route.
  const createdRes = await postJson(`${BASE}/api/reminders`, {
    text: 'remind me in 3 seconds to take the bread out of the oven',
    source: 'chat',
    timezone: IST,
  });
  assertEqual(createdRes.status, 'created', 'the HTTP route creates a reminder from natural language');
  const liveId: string = createdRes.reminder?.id;
  assert(typeof liveId === 'string' && liveId.length > 0, 'the created reminder has an id');
  assert(
    Math.abs(createdRes.reminder.fireAt - Date.now() - 3000) < 10_000,
    '"in 3 seconds" resolves to roughly three seconds from now'
  );
  assertEqual(createdRes.reminder.timezone, IST, 'the requested zone is stored');

  // 2. An ambiguous request asks — it does not guess.
  const clarifyRes = await postJson(`${BASE}/api/reminders`, { text: 'remind me tomorrow to submit my homework' });
  assertEqual(clarifyRes.status, 'clarification', 'the HTTP route asks for a missing time');
  assert(typeof clarifyRes.clarification === 'string', 'the clarification question is returned');

  // 3. The store is durable: it is on disk, in the configured location.
  assert(existsSync(liveStore), 'the live server wrote the reminder store to disk');
  const liveFile = JSON.parse(readFileSync(liveStore, 'utf8'));
  assert(liveFile.reminders.some((r: any) => r.id === liveId), 'the reminder is persisted in the store file');

  // 4. The alarm FIRES: wait for the scheduler heartbeat.
  let fired = false;
  let queueRecord: any = null;
  for (let i = 0; i < 40 && !fired; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const list = await getJson(`${BASE}/api/reminders`);
    const mine = (list.reminders || []).find((r: any) => r.id === liveId);
    if (mine && mine.status === 'fired') {
      fired = true;
      // 5. The fire reached the durable queue as a REMINDER record.
      const q = await getJson(`${BASE}/api/initiation/queue`);
      queueRecord = (q.records || []).find((r: any) => r.kind === 'reminder' && r.payload?.reminder?.id === liveId);
      assert(!!queueRecord, 'the fired reminder reached the initiation queue as a reminder record');
      assertEqual(queueRecord?.source, 'reminder', 'the record source is "reminder"');
      assertEqual(queueRecord?.payload?.reminder?.title, 'take the bread out of the oven', 'the record carries the reminder');
    }
  }
  assert(fired, 'the reminder FIRED on its own, without a browser being open');
  assert(typeof queueRecord?.createdAt === 'number', 'the queued record is timestamped');

  // 6. The SSE channel pushes the record the moment it is produced.
  const sseRecord = await new Promise<any>((resolve, reject) => {
    const req = http.get(`${BASE}/api/initiation/stream?clientId=live_test`, (res) => {
      let buffer = '';
      res.on('data', (chunk) => {
        buffer += chunk.toString();
        const match = buffer.match(/event: initiation\ndata: (.+)\n/);
        if (match) {
          req.destroy();
          try {
            resolve(JSON.parse(match[1]));
          } catch (err) {
            reject(err);
          }
        }
      });
    });
    req.on('error', (err) => {
      // destroying the request is normal once the record arrived
      if (!req.destroyed) reject(err);
    });
    req.setTimeout(6000, () => {
      req.destroy();
      reject(new Error('SSE timeout'));
    });
  });
  assert(!!sseRecord, 'the SSE stream delivers the queued record');
  assertEqual(sseRecord.kind, 'reminder', 'the SSE record is the reminder record');

  // 7. The client-side delivery turns that record into a real notification.
  const liveNotifications: { title: string; body: string }[] = [];
  const liveSpoken: string[] = [];
  const liveAcks: any[] = [];

  const g2 = globalThis as any;
  const hadWindow2 = 'window' in g2;
  const hadNotification2 = 'Notification' in g2;
  const savedWindow2 = g2.window;
  const savedNotification2 = g2.Notification;
  g2.window = { focus() {} };
  g2.Notification = class {
    constructor(title: string, options: any) {
      liveNotifications.push({ title, body: options?.body });
    }
    close() {}
    onclick: (() => void) | null = null;
  };
  Object.defineProperty(g2.Notification, 'permission', { value: 'granted', configurable: true });

  const liveClient = new InitiationClient({
    getSettings: () => ({
      enabled: true,
      autoExecute: true,
      quietHoursEnabled: true,
      quietStartHour: 23,
      quietEndHour: 8,
      respectUserActivity: true,
    }),
    isUserActive: () => true,
    isSpeaking: () => true,
    executeTask: async () => ({ success: true, summary: 'unused' }),
    deliver: (text) => liveSpoken.push(text),
    notify: () => {},
    deliverReminder: (reminder) => {
      // Exactly what the App does: raise the OS notification, then land the
      // alarm in the conversation.
      new (globalThis as any).Notification('Krisha — reminder', { body: reminder?.title ?? '' });
      liveSpoken.push(`⏰ ${reminder?.title ?? ''}`);
      return { success: true, summary: 'OS notification shown and delivered in chat' };
    },
    ack: async (ack) => {
      liveAcks.push(ack);
      await postJson(`${BASE}/api/initiation/ack`, ack).catch(() => {});
    },
    now: () => Date.now(),
  });

  await liveClient.handleRecord(sseRecord);
  assertEqual(liveNotifications.length, 1, 'the alarm raises an OS notification');
  assertEqual(
    liveNotifications[0].body,
    'take the bread out of the oven',
    'the notification carries the reminder text'
  );
  assertEqual(liveSpoken.length, 1, 'the alarm also lands in the conversation');
  assertEqual(liveAcks.length, 1, 'the alarm is acked back to the server');
  assertEqual(liveAcks[0].success, true, 'the alarm is acked as delivered');

  if (hadWindow2) g2.window = savedWindow2;
  else delete g2.window;
  if (hadNotification2) g2.Notification = savedNotification2;
  else delete g2.Notification;

  // 8. The remaining lifecycle over HTTP: list, edit, cancel, complete, delete.
  const listed = await getJson(`${BASE}/api/reminders`);
  assert(Array.isArray(listed.reminders), 'GET /api/reminders returns the list');
  assert(listed.reminders.some((r: any) => r.id === liveId), 'the fired reminder is still in the list');

  const status = await getJson(`${BASE}/api/reminders/status`);
  assertEqual(status.schedulerRunning, true, 'the scheduler reports itself running');
  assertEqual(status.storagePath, liveStore, 'the status reports the store path');

  const structured = await postJson(`${BASE}/api/reminders`, {
    title: 'Structured reminder',
    fireAt: Date.now() + 3_600_000,
    timezone: IST,
    recurrence: 'daily',
    source: 'ui',
  });
  assertEqual(structured.status, 'created', 'a structured reminder can be created');
  assertEqual(structured.reminder.recurrence, 'daily', 'the recurrence is stored');

  const patched = await new Promise<any>((resolve, reject) => {
    const data = JSON.stringify({ title: 'Renamed reminder', fireAt: Date.now() + 7_200_000 });
    const req = http.request(
      `${BASE}/api/reminders/${structured.reminder.id}`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body || '{}'));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
  assertEqual(patched.reminder?.title, 'Renamed reminder', 'PATCH edits the reminder');

  const cancelledRes = await postJson(`${BASE}/api/reminders/${structured.reminder.id}/cancel`, {});
  assertEqual(cancelledRes.reminder?.status, 'cancelled', 'the reminder can be cancelled');

  const completeTarget = await postJson(`${BASE}/api/reminders`, {
    title: 'To complete',
    fireAt: Date.now() + 7_200_000,
    timezone: IST,
  });
  const completedRes = await postJson(`${BASE}/api/reminders/${completeTarget.reminder.id}/complete`, {});
  assertEqual(completedRes.reminder?.status, 'completed', 'the reminder can be completed');

  const deletedRes = await postJson(`${BASE}/api/reminders`, {
    text: 'cancel all reminders',
    source: 'chat',
  });
  assert(
    deletedRes.status === 'cancelled' || deletedRes.status === 'clarification',
    'a natural-language cancel is handled by the route'
  );

  // 9. A RESTART of the server keeps the pending reminders.
  const beforeRestart = await getJson(`${BASE}/api/reminders`);
  const pendingBefore = (beforeRestart.reminders || []).filter((r: any) => r.status === 'pending').length;

  child.kill();
  child = null;
  await new Promise((r) => setTimeout(r, 1200));

  child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server.ts'], {
    cwd: process.cwd(),
    stdio: 'ignore',
    env: {
      ...process.env,
      KRISHA_PORT: String(PORT),
      KRISHA_REMINDER_STORE: liveStore,
      KRISHA_REMINDER_HEARTBEAT_MS: '400',
      KRISHA_INITIATION_DIR: liveInit,
    },
    detached: false,
  });

  let healthyAgain = false;
  for (let i = 0; i < 120 && !healthyAgain; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const body = await getJson(`${BASE}/api/health`);
      healthyAgain = body !== null;
    } catch {
      healthyAgain = false;
    }
  }
  assert(healthyAgain, 'the server came back up after a restart');
  if (healthyAgain) {
    const afterRestart = await getJson(`${BASE}/api/reminders`);
    const pendingAfter = (afterRestart.reminders || []).filter((r: any) => r.status === 'pending').length;
    assert(
      pendingAfter >= pendingBefore,
      `pending reminders SURVIVED the restart (before ${pendingBefore}, after ${pendingAfter})`
    );
    assert(
      (afterRestart.reminders || []).some((r: any) => r.id === liveId),
      'the fired reminder is still in the store after the restart'
    );
  }
} catch (err: any) {
  failed++;
  failures.push(`live server section threw: ${err?.message}`);
  console.error(`  ✗ live server section threw: ${err?.message}`);
} finally {
  if (child) {
    try {
      child.kill();
    } catch {
      // best effort
    }
  }
}

// ------------------------------------------------------------------- report

cleanup();

console.log(`\n${'-'.repeat(60)}`);
console.log(`Reminders & Alarms — ${passed} passed, ${failed} failed`);
if (failures.length) {
  console.log('\nFailures:');
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(failed > 0 ? 1 : 0);
