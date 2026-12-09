/**
 * Durable episode log verification suite.
 * Usage: npx tsx scripts/test-episode-log.ts
 * Exits non-zero on any failure.
 *
 * Covers: record shape, redaction, ~4 KB per-record cap, ~5 MB file rotation,
 * and that failed/uncertain tasks are never logged as verified.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildEpisodeRecord,
  redactEpisode,
  serializeEpisode,
  fitRecordToBytes,
  EpisodeLogger,
  type EpisodeRecord,
  type EpisodeSink,
} from '../src/agent/learning/episodeLog';
import { createFileEpisodeSink } from '../src/server/episodeLogFile';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, label: string) {
  if (condition) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; failures.push(label); console.error(`  ✗ ${label}`); }
}
function assertEqual(actual: unknown, expected: unknown, label: string) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${label} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
}

// ---------------------------------------------------------------- in-memory sink

class MemorySink implements EpisodeSink {
  lines: string[] = [];
  append(line: string) { this.lines.push(line); }
  readLines(): string[] { return [...this.lines]; }
}

function makeTask(overrides: Partial<{
  status: 'completed' | 'failed' | 'uncertain' | 'cancelled';
  goal: string;
  error: string | null;
  verification: { outcome: 'pass' | 'uncertain' | 'fail'; expected: string; actual: string; reason: string; checkedAt: number } | null;
  steps: Array<{ toolName: string; status: string }>;
  createdAt: number;
  completedAt: number | null;
  updatedAt: number;
}> = {}): any {
  const t: any = {
    id: 'task_123_xyz',
    goal: { rawInput: overrides.goal ?? 'open Calculator and do 1+1', description: 'open Calculator' },
    plan: { steps: overrides.steps ?? [
      { toolName: 'computer.achieve', status: 'completed' },
      { toolName: 'system.note', status: 'skipped' },
    ], skillFrom: undefined, learnedFrom: undefined },
    status: overrides.status ?? 'completed',
    error: overrides.error ?? null,
    verification: overrides.verification ?? null,
    currentStepIndex: 0,
    createdAt: overrides.createdAt ?? 1000,
    updatedAt: overrides.updatedAt ?? 2000,
    completedAt: overrides.completedAt ?? null,
  };
  if (overrides.completedAt !== undefined) t.completedAt = overrides.completedAt;
  return t;
}

// ---------------------------------------------------------------- Test 1: record shape

{
  console.log('Test 1 — episode record shape');
  const sink = new MemorySink();
  const log = new EpisodeLogger(sink);
  const task = makeTask({ status: 'completed', verification: { outcome: 'pass', expected: 'ok', actual: 'ok', reason: 'v', checkedAt: 2000 }, completedAt: 2500 });
  // Agent-core 'pass' alone does NOT make an episode verified: only the
  // goal-runner verifier can.
  log.record(buildEpisodeRecord(task));
  const [unverifiedLine] = sink.lines;
  const unverifiedRec = JSON.parse(unverifiedLine) as EpisodeRecord;
  assert(unverifiedRec.verified === false, 'agent-core pass without goal-runner confirmation -> verified=false');

  // A goal-runner confirmed run IS verified.
  sink.lines.length = 0;
  log.record(buildEpisodeRecord(task, { goal: 'open Calculator and do 1+1', verified: true, verification: { method: 'calculator-display' }, model_calls: 2 }));
  const [verifiedLine] = sink.lines;
  const rec = JSON.parse(verifiedLine) as EpisodeRecord;
  assert(typeof rec.id === 'string' && rec.id.length > 0, 'has id');
  assert(typeof rec.timestamp === 'number', 'has timestamp');
  assert(typeof rec.goal === 'string' && rec.goal.length > 0, 'has goal text');
  assert(typeof rec.route === 'string', 'has route');
  assert(Array.isArray(rec.steps) && rec.steps.length === 2, 'has steps array');
  assert(rec.steps.every((s: any) => typeof s.type === 'string' && typeof s.result === 'string'), 'steps are type+result only');
  assert(rec.outcome === 'pass', 'outcome pass for completed');
  assert(rec.verified === true, 'verified true when the goal runner confirmed the goal');
  assert(rec.model_calls === 2, 'real model-call count carried');
  assert(typeof rec.duration_ms === 'number' && rec.duration_ms > 0, 'has duration_ms');
  assert(rec.verification?.method === 'calculator-display', 'verification method carried (no screen text)');
  // No raw screen/input/secret fields stored.
  assert(!('input' in rec) && !('output' in rec), 'no tool input/output stored');
}

// ---------------------------------------------------------------- Test 2: redaction

{
  console.log('Test 2 — redaction of secrets and screen text');
  const task = makeTask({
    goal: 'open Calculator and do 1+1, key sk-abcdef1234567890 here',
    error: 'failed with token ghp_abc1234567890123456789',
    steps: [
      { toolName: 'computer.achieve', status: 'completed' },
      { toolName: 'browser.type', status: 'completed' },
    ],
  });
  const rec = redactEpisode(buildEpisodeRecord(task));
  assert(!rec.goal.includes('sk-') && !rec.goal.includes('abcdef1234567890'), 'goal secret redacted');
  assert(rec.goal.includes('[redacted]'), 'goal contains redaction marker');
  assert(rec.error != null && !rec.error!.includes('ghp_'), 'error secret redacted');
  // Steps carry only type + result, never input/screen text.
  assert(rec.steps.every((s: any) => Object.keys(s).sort().join(',') === 'result,type' || Object.keys(s).length === 2), 'steps only type+result');
  assert(rec.steps[0].type === 'computer.achieve' && rec.steps[0].result === 'completed', 'step type+result preserved');
}

// ---------------------------------------------------------------- Test 3: only goal-runner confirmation verifies

{
  console.log('Test 3 — verified requires goal-runner confirmation, not agent-core pass');
  // Without goal-runner evidence, nothing is ever verified (even agent-core 'pass').
  const noEvidence: Array<{ status: 'failed' | 'uncertain' | 'completed'; verificationOutcome: 'pass' | 'uncertain' | 'fail' | null }> = [
    { status: 'failed', verificationOutcome: 'fail' },
    { status: 'uncertain', verificationOutcome: 'uncertain' },
    { status: 'completed', verificationOutcome: 'pass' },
    { status: 'completed', verificationOutcome: null },
  ];
  for (const c of noEvidence) {
    const task = makeTask({ status: c.status, verification: c.verificationOutcome ? { outcome: c.verificationOutcome, expected: 'e', actual: 'a', reason: 'r', checkedAt: 1 } : null });
    const rec = buildEpisodeRecord(task);
    assert(rec.verified === false, `${c.status} (verification=${c.verificationOutcome ?? 'null'}) with no goal-runner evidence -> verified=false`);
    if (c.status === 'failed' || c.status === 'uncertain') {
      assert(rec.outcome !== 'pass', `${c.status} outcome not pass`);
    }
  }

  // Goal-runner confirmation makes the episode verified.
  const confirmed = makeTask({ status: 'completed', verification: { outcome: 'pass', expected: 'e', actual: 'a', reason: 'r', checkedAt: 1 } });
  const recConfirmed = buildEpisodeRecord(confirmed, { goal: 'open Calculator and do 77*88', verified: true, verification: { method: 'calculator-display' }, model_calls: 3 });
  assert(recConfirmed.verified === true, 'goal-runner confirmed run -> verified=true');
  assert(recConfirmed.model_calls === 3, 'real model-call count carried');

  // Goal-runner rejection (verified=false) never verifies.
  const recRejected = buildEpisodeRecord(confirmed, { goal: 'open Calculator and do 77*88', verified: false, model_calls: 3 });
  assert(recRejected.verified === false, 'goal-runner rejected run -> verified=false');
}

// ---------------------------------------------------------------- Test 4: per-record ~4 KB cap

{
  console.log('Test 4 — per-record ~4 KB cap');
  const longGoal = 'x'.repeat(10000);
  const task = makeTask({ goal: longGoal });
  const sink = new MemorySink();
  const log = new EpisodeLogger(sink);
  log.record(buildEpisodeRecord(task));
  const [line] = sink.lines;
  assert(Buffer.byteLength(line, 'utf8') <= 4000 + 2, `record within ~4 KB cap (${Buffer.byteLength(line, 'utf8')} bytes)`);
  const rec = JSON.parse(line);
  assert(rec.goal.length <= 201, 'goal truncated to ~200 chars (+ ellipsis)');
  assert(rec.goal.endsWith('…'), 'goal truncated with ellipsis');
}

// ---------------------------------------------------------------- Test 5: file rotation at ~5 MB

{
  console.log('Test 5 — file rotation at ~5 MB');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'krix-ep-rot-'));
  const logPath = path.join(dir, 'episodes.jsonl');
  const sink = createFileEpisodeSink(logPath, { maxFileBytes: 200_000 }); // small to force rotation quickly
  const log = new EpisodeLogger(sink, { maxRecordBytes: 4000 });
  const bigGoal = 'g'.repeat(3000);
  let count = 0;
  while (fs.existsSync(logPath) ? fs.statSync(logPath).size < 250_000 : true) {
    log.record(buildEpisodeRecord(makeTask({ goal: bigGoal })));
    count++;
    if (count > 5000) break; // safety
  }
  const entries = fs.readdirSync(dir).filter((f) => f.startsWith('episodes'));
  assert(entries.length >= 2, `rotation produced a rolled file (got ${entries.length})`);
  // The sink can still read back lines.
  const all = sink.readLines();
  assert(all.length > 0, 'sink readable after rotation');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- Test 6: readLast N

{
  console.log('Test 6 — readLast(n) returns last N episodes');
  const sink = new MemorySink();
  const log = new EpisodeLogger(sink);
  for (let i = 0; i < 10; i++) {
    const status = i % 2 === 0 ? 'completed' : 'failed';
    const task = makeTask({
      goal: `task ${i}`,
      status,
      verification: status === 'completed' ? { outcome: 'pass', expected: 'e', actual: 'a', reason: 'r', checkedAt: 1 } : { outcome: 'fail', expected: 'e', actual: 'a', reason: 'r', checkedAt: 1 },
    });
    // Completed tasks are goal-runner confirmed; failed tasks are not.
    log.record(buildEpisodeRecord(task, status === 'completed'
      ? { goal: `task ${i}`, verified: true, model_calls: 1 }
      : { goal: `task ${i}`, verified: false, model_calls: 0 }));
  }
  const last3 = log.readLast(3);
  assert(last3.length === 3, `readLast(3) returns 3 (got ${last3.length})`);
  assert(last3[2].goal === 'task 9', 'last3 newest is task 9');
  // i=7 failed (verified false), i=8 completed + confirmed (verified true), i=9 failed (verified false)
  assert(last3[0].verified === false && last3[1].verified === true && last3[2].verified === false, 'readLast preserves verified');
}

// ---------------------------------------------------------------- summary

console.log(`\nEpisode log test results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error('Failures:', failures.join(', '));
  process.exit(1);
}
