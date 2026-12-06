/**
 * Quick verification: EmergencyStop deactivate + onDeactivate hook.
 * Run: node node_modules/tsx/dist/cli.mjs scripts/test-estop-deactivate.ts
 */
import assert from 'node:assert/strict';
import { EmergencyStop } from '../src/agent/safety/emergencyStop';

let passed = 0;
const t = (name: string, fn: () => void) => {
  try { fn(); passed++; console.log('  ok  ', name); }
  catch (e: any) { console.log('  FAIL', name, '\n      ', e.message); process.exitCode = 1; }
}

console.log('--- EmergencyStop deactivate ---');

// 1. activate then deactivate
t('activate then deactivate clears the stop', () => {
  const stop = new EmergencyStop();
  const r1 = stop.activate('test');
  assert.equal(r1.active, true);
  assert.equal(stop.isActive(), true);
  stop.deactivate();
  assert.equal(stop.isActive(), false);
});

// 2. deactivate when already inactive is a no-op
t('deactivate on inactive stop is a no-op', () => {
  const stop = new EmergencyStop();
  stop.deactivate();
  assert.equal(stop.isActive(), false);
});

// 3. onDeactivate hook fires
t('onDeactivate hook fires on deactivate', () => {
  let hookFired = false;
  const stop2 = new EmergencyStop();
  stop2.onDeactivate(() => { hookFired = true; });
  stop2.activate('x');
  stop2.deactivate();
  assert.equal(hookFired, true);
});

// 4. onDeactivate hook does NOT fire on activate-only
t('onDeactivate hook does not fire on activate', () => {
  let hookFired2 = false;
  const stop3 = new EmergencyStop();
  stop3.onDeactivate(() => { hookFired2 = true; });
  stop3.activate('x');
  assert.equal(hookFired2, false);
});

// 5. status reflects deactivation
t('status reflects deactivated state', () => {
  const stop4 = new EmergencyStop();
  stop4.activate('y');
  assert.equal(stop4.status().active, true);
  stop4.deactivate();
  const s = stop4.status();
  assert.equal(s.active, false);
  assert.equal(s.reason, null);
  assert.equal(s.activatedAt, null);
});

console.log(`\n${passed} checks passed`);
