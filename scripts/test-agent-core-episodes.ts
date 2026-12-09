/**
 * Agent Core end-path episode logging verification suite.
 * Usage: npx tsx scripts/test-agent-core-episodes.ts
 * Exits non-zero on any failure.
 *
 * Every terminal task path must log EXACTLY ONE episode:
 *   completed, early objective completion, failed, cancelled, uncertain, timeout.
 */
import { AgentEventBus } from '../src/agent/events';
import { ToolRegistry } from '../src/agent/toolRegistry';
import { TaskStore, MemoryStorage } from '../src/agent/taskState';
import { AgentCore } from '../src/agent/agentCore';
import type { AgentGoal, AgentPlan, PlanStep, AgentTool, ToolResult } from '../src/agent/types';
import { ok, fail } from '../src/agent/types';
import { buildEpisodeRecord, type EpisodeRecord, type EpisodeSink } from '../src/agent/learning/episodeLog';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, label: string) {
  if (condition) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; failures.push(label); console.error(`  ✗ ${label}`); }
}
function assertEqual<T>(actual: T, expected: T, label: string) {
  const equal = JSON.stringify(actual) === JSON.stringify(expected);
  assert(equal, `${label} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
}

class MemorySink implements EpisodeSink {
  lines: string[] = [];
  append(line: string) { this.lines.push(line); }
  readLines(): string[] { return [...this.lines]; }
}

function tool(name: string, execute: AgentTool['execute'], extra: Partial<AgentTool> = {}): AgentTool {
  return { name, description: name, category: 'test', riskLevel: 'low', capabilities: [name], execute, ...extra };
}

function step(id: string, toolName: string, extra: Partial<PlanStep> = {}): PlanStep {
  return { id, description: `${toolName} step`, toolName, input: {}, status: 'pending', attempts: 0, ...extra };
}

function staticPlanner(steps: PlanStep[]): { makePlan(goal: AgentGoal): AgentPlan; proposeAlternative(step: PlanStep, error: string): PlanStep | null } {
  return {
    makePlan: (goal: AgentGoal) => ({ goal, steps: steps.map((s) => ({ ...s })), createdAt: Date.now(), revision: 1 }),
    proposeAlternative: () => null,
  };
}

interface Harness {
  core: AgentCore;
  sink: MemorySink;
  store: TaskStore;
}

function makeHarness(plannerSteps: PlanStep[], toolDefs: AgentTool[]): Harness {
  const bus = new AgentEventBus();
  const registry = new ToolRegistry(bus);
  for (const t of toolDefs) registry.register(t);
  const storage = new MemoryStorage();
  const store = new TaskStore(storage);
  const sink = new MemorySink();
  const core = new AgentCore({ registry, events: bus, store, planner: staticPlanner(plannerSteps),
    episodeLogger: { record: (e) => sink.append(JSON.stringify(e) + '\n'), readLines: () => sink.readLines() } as any });
  return { core, sink, store };
}

const SUCCESS_GOAL = 'open Calculator and do 1+1';
const SUCCESS_STEPS = [step('s1', 'mock.a')];
const SUCCESS_TOOLS = [tool('mock.a', async () => ok({ output: { value: 1 } }))];

// ---------------------------------------------------------------- Path 1: completed
{
  console.log('Path 1 — completed task logs exactly one episode');
  const h = makeHarness(SUCCESS_STEPS, SUCCESS_TOOLS);
  const task = await h.core.submit(SUCCESS_GOAL);
  assertEqual(task.status, 'completed', 'task completed');
  assertEqual(h.sink.lines.length, 1, 'exactly one episode logged');
  const rec = JSON.parse(h.sink.lines[0]) as EpisodeRecord;
  assert(rec.id === task.id, 'episode id matches task id');
  assert(rec.outcome === 'pass', 'outcome pass');
  assert(rec.verified === false, 'agent-only completion is not verified (no goal runner)');
}

// ---------------------------------------------------------------- Path 2: early objective completion (evidenceKey)
{
  console.log('Path 2 — early objective completion logs exactly one episode');
  const bus = new AgentEventBus();
  const registry = new ToolRegistry(bus);
  registry.register(tool('mock.a', async () => ok({ output: { value: 42 } })));
  const storage = new MemoryStorage();
  const store = new TaskStore(storage);
  const sink = new MemorySink();
  // A plan with an evidenceKey satisfied by step output -> early completion.
  const earlyPlanner = {
    makePlan: (_goal: AgentGoal): AgentPlan => ({
      goal: _goal,
      steps: [step('s1', 'mock.a', { outputKey: 'result' })],
      createdAt: Date.now(), revision: 1, evidenceKey: 'result',
    }),
    proposeAlternative: () => null,
  };
  const core = new AgentCore({ registry, events: bus, store, planner: earlyPlanner,
    episodeLogger: { record: (e) => sink.append(JSON.stringify(e) + '\n'), readLines: () => sink.readLines() } as any });
  const task = await core.submit('produce a result');
  assertEqual(task.status, 'completed', 'early-completed task reached completed state');
  assertEqual(sink.lines.length, 1, 'exactly one episode logged for early completion');
  const rec = JSON.parse(sink.lines[0]) as EpisodeRecord;
  assert(rec.outcome === 'pass', 'early completion outcome is pass');
}

// ---------------------------------------------------------------- Path 3: failed
{
  console.log('Path 3 — failed task logs exactly one episode');
  const h = makeHarness([step('s1', 'mock.a'), step('s2', 'mock.b')],
    [tool('mock.a', async () => ok({ output: { value: 1 } })),
     tool('mock.b', async () => fail('disk exploded', { errorKind: 'execution_error' }))]);
  const task = await h.core.submit(SUCCESS_GOAL);
  assertEqual(task.status, 'failed', 'task failed');
  assertEqual(h.sink.lines.length, 1, 'exactly one episode logged');
  const rec = JSON.parse(h.sink.lines[0]) as EpisodeRecord;
  assert(rec.outcome === 'fail', 'outcome fail');
}

// ---------------------------------------------------------------- Path 4: cancelled
{
  console.log('Path 4 — cancelled task logs exactly one episode');
  const h = makeHarness(SUCCESS_STEPS, SUCCESS_TOOLS);
  const { taskId, promise } = h.core.startTask(SUCCESS_GOAL);
  h.core.cancel(taskId);
  const task = await promise;
  assertEqual(task.status, 'cancelled', 'task cancelled');
  assertEqual(h.sink.lines.length, 1, 'exactly one episode logged');
  const rec = JSON.parse(h.sink.lines[0]) as EpisodeRecord;
  assert(rec.outcome === 'fail', 'cancelled outcome is fail');
}

// ---------------------------------------------------------------- Path 5: uncertain
{
  console.log('Path 5 — uncertain task logs exactly one episode');
  const h = makeHarness([step('s1', 'mock.a')],
    [tool('mock.a', async () => ok({ output: { value: 1, uncertain: true } }))]);
  const task = await h.core.submit(SUCCESS_GOAL);
  assertEqual(task.status, 'uncertain', 'task landed in uncertain state');
  assertEqual(h.sink.lines.length, 1, 'exactly one episode logged');
  const rec = JSON.parse(h.sink.lines[0]) as EpisodeRecord;
  assert(rec.outcome === 'uncertain', 'outcome uncertain');
  assert(rec.verified === false, 'uncertain is never verified');
}

// ---------------------------------------------------------------- Path 6: timeout
{
  console.log('Path 6 — timed-out task logs exactly one episode');
  const h = makeHarness([step('s1', 'mock.a')],
    [tool('mock.a', async () => { await new Promise((r) => setTimeout(r, 120)); return ok({ output: { value: 1 } }); }, { timeoutMs: 15 })]);
  const task = await h.core.submit(SUCCESS_GOAL);
  assertEqual(task.status, 'failed', 'timed-out task failed');
  assertEqual(h.sink.lines.length, 1, 'exactly one episode logged');
}

// ---------------------------------------------------------------- Path 7: verified computer.achieve run logs verified=true
{
  console.log('Path 7 — verified computer.achieve run logs verified=true with real model calls');
  const bus = new AgentEventBus();
  const registry = new ToolRegistry(bus);
  // computer.achieve tool returns a verified result with goal + modelCalls
  registry.register(tool('computer.achieve', async () => ok({
    output: {
      summary: 'Done: 77*88 = 6776',
      message: 'Done: 77*88 = 6776',
      verified: true,
      verification: { method: 'calculator-display' },
      route: 'recipe',
      actions: 4,
      modelCalls: 0,
      finalWindow: 'Calculator',
    },
  }), { capabilities: ['computer.achieve', 'computer.autonomous'] }));
  const storage = new MemoryStorage();
  const store = new TaskStore(storage);
  const sink = new MemorySink();
  const core = new AgentCore({ registry, events: bus, store,
    planner: staticPlanner([step('s1', 'computer.achieve', { input: { goal: 'open Calculator and do 77*88' } })]),
    episodeLogger: { record: (e) => sink.append(JSON.stringify(e) + '\n'), readLines: () => sink.readLines() } as any });
  const task = await core.submit('open Calculator and do 77*88');
  assertEqual(task.status, 'completed', 'computer.achieve task completed');
  assertEqual(sink.lines.length, 1, 'exactly one episode logged');
  const rec = JSON.parse(sink.lines[0]) as EpisodeRecord;
  assert(rec.verified === true, 'verified computer.achieve run -> verified=true');
  assert(rec.goal === 'open Calculator and do 77*88', 'carries the computer.achieve goal');
  assert(rec.verification?.method === 'calculator-display', 'verification method carried (no screen text)');
}

// ---------------------------------------------------------------- summary
console.log(`\nAgent Core end-path episode results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error('Failures:', failures.join(', '));
  process.exit(1);
}
console.log('AGENT CORE END-PATH EPISODE TESTS: ALL GREEN');
