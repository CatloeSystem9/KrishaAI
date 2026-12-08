/**
 * Permission mirror test (FIX 1).
 * ---------------------------------------------------------------------------
 * The server keeps its session permissions IN MEMORY (serverSafety.ts), so a
 * server restart drops every grant the browser made. `screen.observation` was
 * granted client-side at startup but never mirrored, so the server refused
 * every UI Automation / vision request with
 * "permission_denied: screen.observation" and no screen task could observe —
 * let alone verify — anything.
 *
 * This test pins the contract:
 *   1. screen.observation IS mirrored to the server (startup + per task).
 *   2. mouse.control / keyboard.control are NOT auto-mirrored: they stay
 *      behind the operator confirmation flow.
 *   3. When the operator APPROVES that confirmation, the two control domains
 *      DO reach the server.
 *   4. When the operator REJECTS it, they never do.
 *
 * No live server is contacted: fetch is stubbed.
 * Run: npx tsx scripts/test-permission-mirror.ts
 */
import assert from 'node:assert/strict';
import { PermissionManager } from '../src/agent/permissions';
import { PermissionConfirmationManager } from '../src/agent/permissionConfirmation';
import { ScopedPermissionManager } from '../src/agent/safety/scopedPermissions';
import { mirrorScreenObservation, runAgentTask } from '../src/agent/bridge';

/* ----------------------------- fetch stub -------------------------------- */

type MirrorCall = { grant: string[]; revoke: string[] };
const calls: MirrorCall[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any) => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input);
  if (url.includes('/api/permissions/session')) {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ grant: body.grant ?? [], revoke: body.revoke ?? [] });
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  throw new Error(`unexpected fetch in this test: ${url}`);
}) as typeof fetch;

/* -------------------------------- helpers -------------------------------- */

let passed = 0;
const t = async (name: string, fn: () => Promise<void> | void) => {
  try {
    await fn();
    passed++;
    console.log('  ok  ', name);
  } catch (e: any) {
    console.log('  FAIL', name, '\n      ', e.message);
    process.exitCode = 1;
  }
};

const reset = () => {
  calls.length = 0;
};

const grantsOf = (name: string) => calls.filter((c) => c.grant.includes(name)).length;

/** A minimal agent system with the same permission setup createAgentSystem uses. */
function makeSystem() {
  const permissions = new PermissionManager();
  // createAgentSystem grants the read-only observation domain locally.
  permissions.grant('screen.observation');
  const permissionConfirmation = new PermissionConfirmationManager({
    permissions,
    scoped: new ScopedPermissionManager(),
  });
  let submitted = '';
  const core = {
    submit: async (input: string) => {
      submitted = input;
      return { id: 'task_test', summary: 'task summary', status: 'completed' };
    },
  };
  const system = { core, permissions, permissionConfirmation } as any;
  return { system, permissions, permissionConfirmation, getSubmitted: () => submitted };
}

/* --------------------------------- tests --------------------------------- */

console.log('--- screen.observation reaches the server ---');

await t('mirrorScreenObservation grants screen.observation and nothing else', async () => {
  reset();
  await mirrorScreenObservation();
  assert.equal(calls.length, 1, 'exactly one mirror request');
  assert.deepEqual(calls[0].grant, ['screen.observation']);
  assert.deepEqual(calls[0].revoke, []);
  assert.equal(grantsOf('mouse.control'), 0, 'mouse.control must never be auto-mirrored');
  assert.equal(grantsOf('keyboard.control'), 0, 'keyboard.control must never be auto-mirrored');
});

await t('mirrorScreenObservation survives an unreachable server', async () => {
  reset();
  const saved = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('server is down');
  }) as typeof fetch;
  try {
    await mirrorScreenObservation(); // must not throw
  } finally {
    globalThis.fetch = saved;
  }
});

console.log('--- the control domains stay behind the operator ---');

await t('mouse/keyboard are NOT mirrored before the operator decides', async () => {
  reset();
  const { system, permissionConfirmation } = makeSystem();
  const running = runAgentTask(system, 'Open Calculator and do 1+1');

  // Wait for the confirmation card to appear.
  for (let i = 0; i < 50 && permissionConfirmation.pending().length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const pending = permissionConfirmation.pending();
  assert.equal(pending.length, 1, 'a confirmation request is pending');
  assert.deepEqual(
    pending[0].permissions.sort(),
    ['keyboard.control', 'mouse.control'],
    'the two control domains are what needs approval'
  );

  // screen.observation is mirrored; the control domains are NOT.
  assert.equal(grantsOf('screen.observation') >= 1, true, 'screen.observation is mirrored');
  assert.equal(grantsOf('mouse.control'), 0, 'mouse.control is not mirrored before approval');
  assert.equal(grantsOf('keyboard.control'), 0, 'keyboard.control is not mirrored before approval');

  permissionConfirmation.approve(pending[0].id);
  await running;
});

await t('APPROVED mouse/keyboard reach the server', async () => {
  reset();
  const { system, permissionConfirmation } = makeSystem();
  const running = runAgentTask(system, 'Open Calculator and do 1+1');

  for (let i = 0; i < 50 && permissionConfirmation.pending().length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const pending = permissionConfirmation.pending();
  assert.equal(pending.length, 1);
  permissionConfirmation.approve(pending[0].id);
  await running;

  assert.equal(grantsOf('mouse.control') >= 1, true, 'mouse.control reached the server after approval');
  assert.equal(grantsOf('keyboard.control') >= 1, true, 'keyboard.control reached the server after approval');
  assert.equal(grantsOf('screen.observation') >= 1, true, 'screen.observation is still mirrored');
});

await t('REJECTED mouse/keyboard never reach the server', async () => {
  reset();
  const { system, permissionConfirmation } = makeSystem();
  const running = runAgentTask(system, 'Open Calculator and do 1+1');

  for (let i = 0; i < 50 && permissionConfirmation.pending().length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const pending = permissionConfirmation.pending();
  assert.equal(pending.length, 1);
  permissionConfirmation.reject(pending[0].id);
  await running;

  assert.equal(grantsOf('mouse.control'), 0, 'a rejected mouse.control must not be mirrored');
  assert.equal(grantsOf('keyboard.control'), 0, 'a rejected keyboard.control must not be mirrored');
});

console.log('--- the task itself is not blocked by the mirror ---');

await t('a plain task still runs and the summary comes back', async () => {
  reset();
  const { system, getSubmitted } = makeSystem();
  const res = await runAgentTask(system, 'tell me about the weather');
  assert.equal(getSubmitted(), 'tell me about the weather');
  assert.equal(res.summary, 'task summary');
  assert.equal(grantsOf('screen.observation') >= 1, true, 'the observation grant is (re-)established per task');
});

globalThis.fetch = realFetch;
console.log(`\n${passed} checks passed`);
