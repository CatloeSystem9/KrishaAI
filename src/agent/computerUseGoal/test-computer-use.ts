// Run with your other test scripts, e.g. npx tsx src/agent/computerUseGoal/test-computer-use.ts.
// Imports expect all files in one folder (and '../types' for the tool wrapper test, same as codeReviewTools.ts).
//
// TEST ONLY — NOT PART OF THE PRODUCTION BUILD: nothing in `src/` imports this
// file, so it is never bundled. It lives beside the code it tests so its
// relative imports stay identical to the reference implementation.
import assert from 'node:assert/strict';
import {
  AbortedError,
  type Action,
  type DecideContext,
  type Decider,
  type Decision,
  type RunEvent,
} from './computerUseTypes';
import { normalizeKeys, sanitizeAction, defaultPolicy } from './actions';
import { runGoal, evalExpectation, DEFAULT_LIMITS } from './goalRunner';
import { buildDecisionPrompt, parseDecision, createVisionDecider, DecisionParseError } from './visionDecider';
import {
  parseCalculatorGoal,
  evalLeftToRight,
  evalPrecedence,
  parseCalculatorDisplay,
  calculatorRecipe,
} from './calculatorRecipe';
import { parseOpenAppGoal, openAppRecipe } from './openAppRecipe';
import { achieveGoal, matchRecipe } from './achieve';
import { createComputerAchieveTool } from './computerAchieveTool';
import { createKrishaDriver } from './krishaDriver';
import { FakeClock, SimDesktop, type SimOptions } from './simDesktop';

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

/* ------------------------------- helpers -------------------------------- */

type World = { clock: FakeClock; sim: SimDesktop };
const world = (o: Partial<SimOptions> = {}): World => {
  const clock = new FakeClock();
  const sim = new SimDesktop({ clock, ...o });
  clock.onAdvance = () => sim.pump();
  return { clock, sim };
};
const A = (action: Action, extra: Partial<Extract<Decision, { kind: 'act' }>> = {}): Decision => ({ kind: 'act', action, ...extra });
const DONE = (quote?: string, summary = 'finished'): Decision => ({ kind: 'done', summary, evidence: quote ? { quote } : undefined });
const BLOCKED = (reason: string): Decision => ({ kind: 'blocked', reason });

type Step = Decision | Error | ((ctx: DecideContext) => Decision);
const scripted = (steps: Step[], usesModel = true): Decider & { calls: DecideContext[] } => {
  let i = 0;
  const calls: DecideContext[] = [];
  return {
    usesModel,
    calls,
    async decide(ctx) {
      calls.push(ctx);
      const s = steps[Math.min(i++, steps.length - 1)];
      if (s instanceof Error) throw s;
      return typeof s === 'function' ? s(ctx) : s;
    },
  };
};
const run = (w: World, decider: Decider, extra: Record<string, unknown> = {}) =>
  runGoal({ goal: 'test goal', driver: w.sim.driver, decider, clock: w.clock, ...extra } as any);
const achieve = (goal: string, w: World, extra: Record<string, unknown> = {}) =>
  achieveGoal(goal, { driver: w.sim.driver, clock: w.clock, ...extra } as any);

/* =============== 1. the reported bug: "Open Calculator and do 1+1" ======= */
console.log('--- "Open Calculator and do 1+1" ---');
await t('opens Calculator, enters 1+1, VERIFIES the display shows 2, with zero model calls', async () => {
  const w = world();
  const r = await achieve('Open Calculator and do 1+1', w);
  assert.equal(r.status, 'success', r.message);
  assert.equal(r.verified, true);
  assert.equal(r.verification?.method, 'verifier');
  assert.equal(r.route, 'recipe');
  assert.equal(r.stats.modelCalls, 0);
  assert.equal(w.sim.calc.display, '2');
  assert.equal(w.sim.stray.length, 0, 'nothing may be typed into another window');
  assert.ok(r.stats.actions >= 4, `only ${r.stats.actions} actions: she must keep going after the first one`);
  assert.ok(w.sim.log.some((a) => a.type === 'type' && a.text === '1+1'));
  assert.ok(w.sim.log.some((a) => a.type === 'key' && a.keys === 'enter'));
  assert.match(r.message, /Calculator/); assert.match(r.message, /1 \+ 1/); assert.match(r.message, /2/);
  assert.ok(r.steps.filter((s) => s.kind === 'action').length >= 4);
});
await t('many phrasings work and each is verified against the right answer', async () => {
  const cases: [string, string][] = [
    ['open the calculator and calculate 12 * 7', '84'],
    ['calc 100/4', '25'],
    ['use the calculator to compute 5 plus 3 times 2', '16'], // Standard mode: left to right
    ['what is 9 minus 4 in the calculator', '5'],
    ['Please open calculator, then type 2.5 x 4', '10'],
    ['calculate 1234+4321 in calculator', '5,555'],
    ['open calculator and do 0.1+0.2', '0.3'],
  ];
  for (const [goal, display] of cases) {
    const w = world();
    const r = await achieve(goal, w);
    assert.equal(r.status, 'success', `${goal}: ${r.message}`);
    assert.equal(w.sim.calc.display, display, goal);
    assert.equal(r.stats.modelCalls, 0);
  }
});
await t('the REAL request ("krisha, please open calculator and do 27*64 on it") is CARRIED OUT, not chatted about', async () => {
  // The reported failure: the request arrived with a vocative and an "on it"
  // tail, so no recipe matched and the request fell through to the chat flow,
  // where Krisha ANSWERED "I'm opening the calculator right now" without
  // touching the screen. It must now reach the deterministic recipe.
  const w = world();
  const goal = 'krisha, please open calculator and do 27*64 on it';
  const plan = matchRecipe(goal, w.sim.caps);
  assert.ok(plan, 'the calculator recipe must match the real request');
  assert.equal(plan.recipeId, 'calculator');
  const r = await achieve(goal, w);
  assert.equal(r.status, 'success', r.message);
  assert.equal(r.route, 'recipe');
  assert.equal(r.stats.modelCalls, 0, 'the deterministic recipe needs no model call');
  assert.equal(r.verified, true);
  assert.equal(w.sim.calc.display, '1,728');
  assert.ok(w.sim.log.some((a) => a.type === 'type' && a.text === '27*64'));
});
await t('operator precedence: Standard-mode left-to-right result is accepted and labelled', async () => {
  const w = world();
  const r = await achieve('open calculator and do 2+3*4', w);
  assert.equal(r.status, 'success'); assert.equal(w.sim.calc.display, '20');
  assert.match(r.verification!.detail, /Standard mode/);
});
await t('division by zero: the "cannot divide by zero" message is the verified outcome', async () => {
  const w = world();
  const r = await achieve('open calculator and do 5/0', w);
  assert.equal(r.status, 'success'); assert.match(r.message, /cannot divide by zero/i);
});
await t('slow-opening Calculator (2.5 s) is waited for, not abandoned', async () => {
  const w = world({ launchDelayMs: 2500 });
  const r = await achieve('Open Calculator and do 1+1', w);
  assert.equal(r.status, 'success', r.message); assert.equal(w.sim.calc.display, '2');
});
await t('display that updates late (900 ms lag) is handled', async () => {
  const w = world({ lagMs: 900 });
  const r = await achieve('Open Calculator and do 1+1', w);
  assert.equal(r.status, 'success', r.message);
});
await t('77*88 completes under 2 s (clock time) with 0 model calls', async () => {
  const w = world();
  const t0 = w.clock.now();
  const r = await achieve('Open Calculator and do 77*88', w);
  const elapsed = w.clock.now() - t0;
  assert.equal(r.status, 'success', r.message);
  assert.equal(r.verified, true);
  assert.equal(r.stats.modelCalls, 0, 'deterministic recipe needs no model call');
  assert.equal(w.sim.calc.display, '6,776', '77 * 88 = 6776');
  assert.ok(elapsed < 2000, `took ${elapsed} ms, expected under 2000 ms`);
  assert.ok(r.stepTimings && r.stepTimings.length > 0, 'step timings should be logged');
  const total = r.stepTimings!.reduce((sum, s) => sum + s.durationMs, 0);
  assert.ok(total <= elapsed, `step timings (${total} ms) should not exceed elapsed (${elapsed} ms)`);
});
await t('a window steals focus: she refocuses Calculator and NOTHING is typed elsewhere', async () => {
  const w = world({ stealFocus: 'once' });
  const r = await achieve('Open Calculator and do 1+1', w);
  assert.equal(r.status, 'success', r.message); assert.equal(w.sim.stray.length, 0);
});
await t('focus stolen and cannot be restored: honest failure, still nothing typed elsewhere', async () => {
  const w = world({ stealFocus: 'always', caps: { focus: false } });
  const r = await achieve('Open Calculator and do 1+1', w);
  assert.notEqual(r.status, 'success'); assert.equal(r.verified, false);
  assert.equal(w.sim.stray.length, 0, 'keystrokes leaked into another window');
  assert.equal(w.sim.calc.display, '0');
  assert.doesNotMatch(r.message, /matches the expected|verified the display/);
});
await t('dropped keystrokes: wrong first result is NOT accepted; she retries and succeeds', async () => {
  const w = world({ dropChars: { count: 2 } });
  const r = await achieve('Open Calculator and do 1+1', w);
  assert.equal(r.status, 'success', r.message); assert.equal(w.sim.calc.display, '2');
  assert.ok(w.sim.log.filter((a) => a.type === 'type').length >= 2, 'should have retyped');
});
await t('keystrokes dropped every time: honest failure that states what Calculator actually shows', async () => {
  const w = world({ dropChars: { count: 1, persistent: true } });
  const r = await achieve('Open Calculator and do 1+1', w);
  assert.notEqual(r.status, 'success'); assert.equal(r.verified, false);
  assert.match(r.message, /Calculator shows/); assert.doesNotMatch(r.message, /matches the expected/);
});
await t('Calculator already showing an old "2": she still does the work (stale result cannot fake success)', async () => {
  for (const ignoreEscape of [false, true]) {
    const w = world({ staleCalculator: '2', ignoreEscape });
    const r = await achieve('Open Calculator and do 1+1', w);
    assert.equal(r.status, 'success', `${ignoreEscape}: ${r.message}`);
    assert.ok(w.sim.log.some((a) => a.type === 'type' && a.text === '1+1'), 'must actually type the expression');
    assert.ok(r.stats.actions >= 3);
  }
});
await t('Calculator that never opens: honest failure, no claim, nothing typed', async () => {
  const w = world({ neverOpen: true });
  const r = await achieve('Open Calculator and do 1+1', w);
  assert.notEqual(r.status, 'success'); assert.equal(r.verified, false);
  assert.match(r.message, /did not|couldn't|need your help/i); assert.equal(w.sim.stray.length, 0);
});
await t('compound goal is NOT half-done: no recipe matches, nothing is touched, honest answer', async () => {
  const w = world();
  const goal = 'open calculator and do 1+1 and then open notepad';
  assert.equal(parseCalculatorGoal(goal), null);
  assert.equal(matchRecipe(goal, w.sim.caps), null);
  const r = await achieve(goal, w);
  assert.equal(r.status, 'failed'); assert.equal(w.sim.log.length, 0); assert.equal(r.route, 'none');
  assert.match(r.message, /can't do that one/);
});

/* ================= 2. open-app recipe ================================= */
console.log('--- open app ---');
await t('"open notepad" is verified by the window that is actually in front', async () => {
  const w = world();
  const r = await achieve('open notepad', w);
  assert.equal(r.status, 'success', r.message); assert.equal(r.verification?.method, 'verifier');
  assert.equal(w.sim.driver.observe && (await w.sim.driver.observe()).activeWindow?.title, 'Untitled - Notepad');
  assert.equal(r.stats.modelCalls, 0);
});
await t('"open calculator" alone works; an app that never appears is reported honestly', async () => {
  assert.equal((await achieve('Open Calculator', world())).status, 'success');
  const w = world();
  const r = await achieve('open flurbo', w);
  assert.notEqual(r.status, 'success'); assert.equal(r.verified, false); assert.match(r.message, /did not come to the front|did not confirm/i);
});
await t('goal parsing: bare "open <app>" only', () => {
  assert.deepEqual(parseOpenAppGoal('please open the file explorer'), { spoken: 'file explorer', label: 'File Explorer' });
  assert.equal(parseOpenAppGoal('open chrome and search for cats'), null);
  assert.equal(parseOpenAppGoal('open calculator and do 1+1'), null);
  assert.equal(parseOpenAppGoal('open one two three four'), null);
  assert.equal(parseOpenAppGoal('hello there'), null);
});

/* ==================== 3. the runner never trusts a claim ================= */
console.log('--- runner: no premature "done" ---');
await t('REPRODUCES THE BUG: model claims done after the first action -> rejected, she keeps going', async () => {
  const w = world();
  const d = scripted([
    A({ type: 'launch', app: 'calculator' }),
    DONE('Display is 2', 'Calculator opened and 1+1 is 2'), // premature: Calculator is not even open yet
    A({ type: 'wait', ms: 800 }), // a sensible model waits for the window
    A({ type: 'type', text: '1+1' }, { intoWindow: 'Calculator' }),
    A({ type: 'key', keys: 'enter' }, { intoWindow: 'Calculator' }),
    DONE('Display is 2', 'Calculated 1+1 = 2'),
  ]);
  const r = await run(w, d);
  assert.equal(r.status, 'success', r.message); assert.equal(r.verification?.method, 'evidence-quote');
  assert.ok(r.steps.some((s) => s.kind === 'rejected-done'), 'the premature claim must be recorded as rejected');
  assert.equal(r.stats.actions, 4); assert.equal(w.sim.calc.display, '2');
});
await t('"done" with no action at all is rejected', async () => {
  const w = world();
  const d = scripted([DONE('anything'), A({ type: 'launch', app: 'calculator' }), DONE('Display is 0')]);
  const r = await run(w, d);
  assert.ok(r.steps[0].kind === 'rejected-done' && /no action/.test(r.steps[0].reason!));
});
await t('"done" without quoted evidence, or with evidence not on screen, is rejected; repeated -> honest failure', async () => {
  const w = world();
  const r = await run(w, scripted([A({ type: 'launch', app: 'calculator' }), DONE(undefined), DONE('Display is 99'), DONE('nothing here')]));
  assert.equal(r.status, 'failed'); assert.equal(r.verified, false); assert.match(r.message, /did not confirm/);
  assert.equal(r.steps.filter((s) => s.kind === 'rejected-done').length, 3);
});
await t('criteria declared on the first action decide success; premature claims cannot bypass them; no extra model call', async () => {
  const w = world();
  const d = scripted([
    A({ type: 'launch', app: 'calculator' }, { criteria: [{ textIncludes: 'Display is 2' }] }),
    DONE('Calculator', 'opened Calculator'), // weak evidence, but criteria are authoritative
    A({ type: 'wait', ms: 800 }),
    A({ type: 'type', text: '1+1' }, { intoWindow: 'Calculator' }),
    A({ type: 'key', keys: 'enter' }, { intoWindow: 'Calculator' }),
  ]);
  const r = await run(w, d);
  assert.equal(r.status, 'success', r.message); assert.equal(r.verification?.method, 'criteria'); assert.equal(r.verified, true);
  assert.equal(r.stats.modelCalls, 5, 'success must be detected by the runner, without another model call');
});
await t('criteria that were ALREADY true at the start still need the screen to change and come back', async () => {
  // harmless action + done: the stale "2" must not count
  const w = world({ staleCalculator: '2' });
  const stuck = await run(w, scripted([A({ type: 'wait', ms: 100 }, { criteria: [{ textIncludes: 'Display is 2' }] }), DONE('Display is 2')]));
  assert.equal(stuck.status, 'failed', stuck.message); assert.equal(stuck.verified, false);
  // doing the real work passes
  const w2 = world({ staleCalculator: '2' });
  const ok = await run(w2, scripted([
    A({ type: 'key', keys: 'escape' }, { intoWindow: 'Calculator', criteria: [{ textIncludes: 'Display is 2' }] }),
    A({ type: 'type', text: '1+1' }, { intoWindow: 'Calculator' }),
    A({ type: 'key', keys: 'enter' }, { intoWindow: 'Calculator' }),
  ]));
  assert.equal(ok.status, 'success', ok.message);
});
await t('evidence that was on screen at the start and never went away proves nothing', async () => {
  const w = world({ staleCalculator: '2' });
  const r = await run(w, scripted([A({ type: 'wait', ms: 100 }), DONE('Display is 2'), DONE('Display is 2'), DONE('Display is 2')]));
  assert.equal(r.status, 'failed'); assert.match(r.steps.find((s) => s.kind === 'rejected-done')!.reason!, /never went away/);
});
await t('no text access (image-only): needs a second look; an action in between resets it', async () => {
  const w = world({ noText: true });
  const r = await run(w, scripted([A({ type: 'launch', app: 'calculator' }), DONE(undefined, 'opened'), DONE(undefined, 'opened')]));
  assert.equal(r.status, 'success'); assert.equal(r.verification?.method, 'double-look'); assert.equal(r.verified, false);
  assert.match(r.message, /second look/); assert.equal(r.stats.modelCalls, 3);
  const w2 = world({ noText: true });
  const r2 = await run(w2, scripted([A({ type: 'launch', app: 'calculator' }), DONE(undefined), A({ type: 'wait', ms: 300 }), DONE(undefined), DONE(undefined)]));
  assert.equal(r2.stats.modelCalls, 5, 'an action after the first claim must restart the second-look requirement');
  const w3 = world({ noText: true });
  const r3 = await run(w3, scripted([A({ type: 'launch', app: 'calculator' }), DONE(undefined)]), { confirmWithSecondLook: false });
  assert.equal(r3.status, 'success'); assert.equal(r3.verified, false);
});
await t('blocked -> needs_user with the reason; message never claims success', async () => {
  const w = world();
  const r = await run(w, scripted([BLOCKED('a login page needs a password')]));
  assert.equal(r.status, 'needs_user'); assert.match(r.message, /login page/); assert.equal(r.verified, false);
});

/* ===================== 4. stalls, budgets, errors ======================== */
console.log('--- stalls, budgets, errors ---');
await t('actions that change nothing are noticed and end in an honest failure (not "done")', async () => {
  const w = world();
  const r = await run(w, scripted([A({ type: 'click', x: 5, y: 5 })]));
  assert.equal(r.status, 'failed'); assert.equal(r.stats.actions, DEFAULT_LIMITS.maxNoEffect); assert.match(r.message, /no effect|stuck/i);
});
await t('the "no visible effect" feedback reaches the decider', async () => {
  const w = world(); const d = scripted([A({ type: 'click', x: 5, y: 5 }), A({ type: 'click', x: 6, y: 6 }), BLOCKED('give up')]);
  await run(w, d);
  assert.ok(d.calls[1].notes.some((n) => /no visible effect/.test(n)));
  assert.ok(d.calls[2].notes.some((n) => /Several actions in a row did nothing/.test(n)));
});
await t('step budget and time budget end the run honestly', async () => {
  const w = world();
  const r = await run(w, scripted([A({ type: 'wait', ms: 10 })]), { limits: { maxSteps: 5 } });
  assert.equal(r.status, 'budget_exhausted'); assert.match(r.reason!, /steps/); assert.equal(r.stats.steps, 5);
  const w2 = world();
  const r2 = await run(w2, scripted([A({ type: 'wait', ms: 700 })]), { limits: { maxMs: 2000 } });
  assert.equal(r2.status, 'budget_exhausted'); assert.match(r2.reason!, /time/);
});
await t('unusable decisions: fed back, then an honest failure', async () => {
  const w = world();
  const d = scripted([new DecisionParseError('not JSON')]);
  const r = await run(w, d);
  assert.equal(r.status, 'failed'); assert.equal(r.stats.modelCalls, 3); assert.ok(d.calls[1].notes.some((n) => /not JSON/.test(n)));
});
await t('proposed actions are validated: out of bounds, bad key, oversized text, control chars, path in launch', async () => {
  const bad: Action[] = [
    { type: 'click', x: 99999, y: 5 }, { type: 'key', keys: 'banana' }, { type: 'type', text: 'x'.repeat(501) },
    { type: 'type', text: 'a\u0007b' }, { type: 'launch', app: 'C:\\Windows\\System32\\cmd.exe' }, { type: 'launch', app: 'calc & del *' },
  ];
  for (const action of bad) {
    const w = world(); const d = scripted([A(action), BLOCKED('stop')]);
    await run(w, d);
    assert.equal(w.sim.log.length, 0, `executed ${JSON.stringify(action)}`);
    assert.ok(d.calls[1].notes.some((n) => /Action rejected/.test(n)), JSON.stringify(action));
  }
});
await t('a driver that fails: errors recorded, then an honest failure; unreadable screen at start fails cleanly', async () => {
  const w = world();
  const driver = { ...w.sim.driver, perform: async () => { throw new Error('mouse locked'); } };
  const r = await runGoal({ goal: 'g', driver, decider: scripted([A({ type: 'wait', ms: 1 }), A({ type: 'key', keys: 'enter' })]), clock: w.clock });
  assert.equal(r.status, 'failed'); assert.match(r.message, /kept failing/); assert.ok(r.steps.some((s) => s.kind === 'action-error'));
  const dead = { ...w.sim.driver, observe: async () => { throw new Error('no display'); } };
  const r2 = await runGoal({ goal: 'g', driver: dead, decider: scripted([BLOCKED('x')]), clock: w.clock });
  assert.equal(r2.status, 'failed'); assert.match(r2.message, /could not capture the screen/);
});
await t('a driver with no window/text/fingerprint still works (change detection simply off)', async () => {
  const w = world();
  const blind = { capabilities: { activeWindow: false, visibleText: false, readElement: false, launch: true, focus: false }, observe: async () => ({ image: 'x' }), perform: async () => {} };
  const acts = [1, 2, 3, 4, 5].map((i) => A({ type: 'click', x: i * 10, y: i * 10 }));
  const r = await runGoal({ goal: 'g', driver: blind, decider: scripted([...acts, DONE(undefined), DONE(undefined)]), clock: w.clock });
  assert.equal(r.status, 'success'); assert.equal(r.stats.actions, 5);
});
await t('events and stats are reported; a throwing logger cannot break a run', async () => {
  const w = world(); const ev: RunEvent[] = [];
  const r = await achieve('open notepad', w, { onEvent: (e: RunEvent) => { ev.push(e); throw new Error('logger bug'); } });
  assert.equal(r.status, 'success');
  for (const type of ['observe', 'decide', 'act', 'verify', 'finish']) assert.ok(ev.some((e) => e.type === type), type);
  assert.ok(r.stats.observations > r.stats.actions); assert.ok(r.stats.ms > 0);
});

/* ============== 4b. settling: waiting for slow effects ================ */
console.log('--- settling ---');
await t('the runner waits for a slow effect to appear before judging the action (no false "no effect")', async () => {
  const w = world({ launchDelayMs: 300 }); // appears after 300 ms, i.e. after the first 150 ms poll
  const d = scripted([A({ type: 'launch', app: 'calculator' }, { expect: { windowTitleIncludes: 'Calculator' } }), BLOCKED('stop here')]);
  const r = await run(w, d);
  const step = r.steps.find((x) => x.kind === 'action')!;
  assert.equal(step.expectMet, true, 'the window appeared during settling, so the expectation must be met');
  assert.equal(step.windowAfter, 'Calculator'); assert.equal(d.calls[1].obs.activeWindow?.title, 'Calculator');
  assert.ok(!d.calls[1].notes.some((n) => /expected result was not seen|no visible effect/.test(n)));
});
await t('a screen that never stops changing (animation) cannot hang the runner: settling is bounded', async () => {
  const w = world(); let n = 0;
  const animated = { ...w.sim.driver, observe: async () => ({ activeWindow: { title: 'Animated' }, visibleText: `frame ${n++}` }), perform: async () => {} };
  const started = w.clock.now();
  const r = await runGoal({ goal: 'g', driver: animated, decider: scripted([A({ type: 'key', keys: 'enter' }), BLOCKED('done looking')]), clock: w.clock, limits: { settleTimeoutMs: 1000 } });
  assert.equal(r.status, 'needs_user');
  assert.ok(w.clock.now() - started < 1500, `settling took ${w.clock.now() - started} ms`);
});

/* ============================ 5. safety =============================== */
console.log('--- safety ---');
await t('keyboard input never goes to the wrong window (and is not typed anywhere)', async () => {
  const w = world({ stealFocus: 'always', caps: { focus: false } });
  w.sim.active = 0; // Messenger in front
  const d = scripted([A({ type: 'type', text: '1+1' }, { intoWindow: 'Calculator' }), BLOCKED('stop')]);
  await run(w, d);
  assert.equal(w.sim.stray.length, 0); assert.ok(d.calls[1].notes.some((n) => /Keyboard input would go to "Messenger"/.test(n)));
});
await t('with focus support the runner fixes the focus itself before typing', async () => {
  const w = world({ stealFocus: 'once' });
  w.sim.windows.push({ title: 'Calculator', app: 'c.exe' }); w.sim.active = 0; // Messenger in front, Calculator exists
  const r = await run(w, scripted([A({ type: 'type', text: '7' }, { intoWindow: 'Calculator' }), BLOCKED('done for test')]));
  assert.equal(w.sim.stray.length, 0); assert.equal(w.sim.calc.display, '7'); assert.equal(r.stats.actions, 2 - 1);
});
await t('default policy refuses typing into a terminal; repeated attempts end in an honest failure', async () => {
  const w = world({ startWindow: { title: 'Windows PowerShell', app: 'powershell.exe' } });
  const r = await run(w, scripted([A({ type: 'type', text: 'del /s *' }, { intoWindow: 'PowerShell' })]));
  assert.equal(r.status, 'failed'); assert.equal(w.sim.stray.length, 0); assert.match(r.message, /terminal/i);
});
await t('risky shortcuts: Alt+F4 asks; approval allows, refusal stops, no approver blocks', async () => {
  const mk = () => scripted([A({ type: 'key', keys: 'Alt+F4' }), BLOCKED('after')]);
  const w1 = world(); const r1 = await run(w1, mk(), { requestApproval: async () => true });
  assert.ok(w1.sim.log.some((a) => a.type === 'key' && a.keys === 'alt+f4'));
  const w2 = world(); const r2 = await run(w2, mk(), { requestApproval: async () => false });
  assert.equal(r2.status, 'needs_user'); assert.match(r2.reason!, /you declined/); assert.equal(w2.sim.log.length, 0);
  const w3 = world(); await run(w3, mk()); assert.equal(w3.sim.log.length, 0);
  assert.equal(r1.status, 'needs_user'); // the scripted BLOCKED afterwards
});
await t('forbidden chords are never sent; key aliases normalise', async () => {
  for (const keys of ['ctrl+alt+del', 'Win+L', 'control+shift+esc']) {
    const w = world(); await run(w, scripted([A({ type: 'key', keys }), BLOCKED('x')]));
    assert.equal(w.sim.log.length, 0, keys);
  }
  assert.equal(normalizeKeys('Ctrl+Alt+Del'), 'ctrl+alt+delete'); assert.equal(normalizeKeys('Return'), 'enter');
  assert.equal(normalizeKeys('win'), 'win'); assert.equal(normalizeKeys('ctrl+a+b'), null); assert.equal(normalizeKeys('ctrl+'), null);
  assert.equal(normalizeKeys('Shift+Ctrl+T'), 'ctrl+shift+t');
});
await t('safety stop / abort: stops at once, reports it, never claims success', async () => {
  const w = world();
  const r = await achieve('Open Calculator and do 1+1', w, { shouldStop: () => w.sim.log.length >= 1 });
  assert.equal(r.status, 'aborted'); assert.equal(r.stats.actions, 1); assert.equal(r.verified, false); assert.match(r.message, /stopped/);
  const ac = new AbortController(); ac.abort();
  const w2 = world(); const r2 = await achieve('open notepad', w2, { signal: ac.signal });
  assert.equal(r2.status, 'aborted'); assert.equal(w2.sim.log.length, 0);
  const w3 = world(); const ac3 = new AbortController();
  const slow = { ...w3.sim.driver, perform: async (a: Action) => { await w3.sim.driver.perform(a); ac3.abort(); } };
  const r3 = await runGoal({ goal: 'g', driver: slow, decider: scripted([A({ type: 'launch', app: 'notepad' })]), clock: w3.clock, signal: ac3.signal });
  assert.equal(r3.status, 'aborted');
});

/* ========================== 6. the vision decider ====================== */
console.log('--- vision decider (uses YOUR existing call) ---');
await t('parseDecision: tolerant of formatting, strict about meaning', () => {
  const act = '{"kind":"act","action":{"type":"click","x":10,"y":20},"reason":"r","intoWindow":"Calc","expect":{"textIncludes":"2"},"criteria":[{"textIncludes":"Display is 2"}]}';
  const p = parseDecision(act).decision as any;
  assert.equal(p.kind, 'act'); assert.equal(p.action.x, 10); assert.equal(p.intoWindow, 'Calc'); assert.equal(p.criteria[0].textIncludes, 'Display is 2');
  assert.equal((parseDecision('```json\n' + act + '\n```').decision as any).kind, 'act');
  assert.equal((parseDecision('Sure! Here you go:\n' + act + '\nHope that helps').decision as any).kind, 'act');
  assert.equal((parseDecision('{"action":"click","x":1,"y":2}').decision as any).action.type, 'click');
  const both = parseDecision('{"kind":"done","summary":"s","action":{"type":"key","keys":"enter"}}');
  assert.equal(both.decision.kind, 'act'); assert.ok(both.warnings.length === 1);
  const done = parseDecision('{"kind":"done","summary":"ok","evidence":{"quote":"Display is 2"}}').decision as any;
  assert.equal(done.evidence.quote, 'Display is 2');
  assert.equal((parseDecision('{"kind":"blocked","reason":"captcha"}').decision as any).reason, 'captcha');
  for (const bad of ['', '   ', 'not json', '[1,2]', '{"kind":"act"}', '{"foo":1}', '{"kind":"dance"}']) assert.throws(() => parseDecision(bad), DecisionParseError, bad);
});
await t('the prompt carries goal, window, text, history, feedback; asks for criteria only on the first action', () => {
  const base: DecideContext = {
    goal: 'open Calculator and do 1+1',
    obs: { seq: 1, takenAt: 0, activeWindow: { title: 'Calculator', app: 'calc.exe' }, visibleText: 'Display is 0', screen: { width: 1920, height: 1080 }, image: 'BIGIMAGEDATA' },
    history: [{ n: 1, kind: 'action', action: { type: 'launch', app: 'calculator' }, changed: true, at: 0 }, { n: 2, kind: 'action', action: { type: 'click', x: 1, y: 1 }, changed: false, at: 0 }],
    notes: ['Completion rejected: nothing proves it'], stats: { steps: 2, actions: 2, modelCalls: 2, observations: 3, doneClaims: 0, ms: 0 },
    caps: { activeWindow: true, visibleText: true, readElement: false, launch: true, focus: true }, firstAction: true,
  };
  const p = buildDecisionPrompt(base);
  for (const s of ['open Calculator and do 1+1', '"Calculator"', 'Display is 0', '1920x1080', 'open calculator', 'no visible effect', 'Completion rejected', 'criteria']) assert.ok(p.includes(s), s);
  assert.ok(!p.includes('BIGIMAGEDATA'), 'the image must travel separately, not inside the prompt');
  assert.ok(!buildDecisionPrompt({ ...base, firstAction: false }).includes('FIRST action'));
  assert.match(buildDecisionPrompt({ ...base, obs: { ...base.obs, visibleText: 'x'.repeat(5000) } }, 100), /truncated/);
  assert.match(buildDecisionPrompt({ ...base, obs: { ...base.obs, visibleText: undefined } }), /not available/);
});
await t('createVisionDecider makes exactly one call of YOUR function per decision, passing image and signal', async () => {
  const seen: any[] = [];
  const dec = createVisionDecider(async (req) => { seen.push(req); return '{"kind":"blocked","reason":"x"}'; });
  const ac = new AbortController();
  const ctx = { goal: 'g', obs: { seq: 1, takenAt: 0, image: 'IMG' }, history: [], notes: [], stats: { steps: 0, actions: 0, modelCalls: 0, observations: 1, doneClaims: 0, ms: 0 }, caps: { activeWindow: false, visibleText: false, readElement: false, launch: false, focus: false }, firstAction: true } as DecideContext;
  const d = await dec.decide(ctx, ac.signal);
  assert.equal(d.kind, 'blocked'); assert.equal(seen.length, 1); assert.equal(seen[0].image, 'IMG'); assert.equal(seen[0].signal, ac.signal); assert.equal(dec.usesModel, true);
});
await t('general loop end-to-end with a fake model: one call per step, finishes by declared criteria', async () => {
  const w = world(); const prompts: string[] = []; let n = 0;
  const replies = [
    '{"kind":"act","action":{"type":"launch","app":"calculator"},"criteria":[{"textIncludes":"Display is 12"}]}',
    '{"kind":"act","action":{"type":"wait","ms":800},"reason":"wait for the window"}',
    '{"kind":"act","action":{"type":"type","text":"5+7"},"intoWindow":"Calculator"}',
    '{"kind":"act","action":{"type":"key","keys":"enter"},"intoWindow":"Calculator"}',
  ];
  const r = await achieve('add five and seven using the calculator app', w, { visionCall: async ({ prompt }: any) => { prompts.push(prompt); return replies[n++]; } });
  assert.equal(r.status, 'success', r.message); assert.equal(r.route, 'vision'); assert.equal(r.stats.modelCalls, 4); assert.equal(prompts.length, 4);
  assert.equal(w.sim.calc.display, '12'); assert.ok(prompts[2].includes('Display is 0'));
});

/* ======================== 7. routing and fallback ======================= */
console.log('--- routing ---');
await t('a recipe that cannot finish falls back to the vision loop, which is told what already happened', async () => {
  const w = world({ neverOpen: true }); const prompts: string[] = [];
  const r = await achieve('Open Calculator and do 1+1', w, { visionCall: async ({ prompt }: any) => { prompts.push(prompt); return '{"kind":"blocked","reason":"Calculator will not open"}'; } });
  assert.equal(r.route, 'recipe+vision'); assert.equal(r.recipeId, 'calculator'); assert.equal(r.status, 'needs_user');
  assert.match(prompts[0], /scripted attempt/); assert.equal(r.stats.modelCalls, 1); assert.ok(r.stats.actions >= 1, 'stats must include the recipe actions');
});
await t('a declined approval or an abort never falls back to the model', async () => {
  let calls = 0; const vision = async () => { calls++; return '{"kind":"blocked","reason":"x"}'; };
  const w = world(); const policy = { check: () => ({ allow: 'ask' as const, reason: 'launching needs approval' }) };
  const r = await achieve('open notepad', w, { visionCall: vision, policy, requestApproval: async () => false });
  assert.equal(r.status, 'needs_user'); assert.equal(r.route, 'recipe'); assert.equal(calls, 0);
  const ac = new AbortController(); ac.abort(); const w2 = world();
  const r2 = await achieve('open notepad', w2, { visionCall: vision, signal: ac.signal });
  assert.equal(r2.status, 'aborted'); assert.equal(calls, 0);
});
await t('fallbackToVision:false keeps the honest recipe failure; empty / oversized goals are refused', async () => {
  let calls = 0;
  const w = world({ neverOpen: true });
  const r = await achieve('open notepad', w, { visionCall: async () => { calls++; return ''; }, fallbackToVision: false });
  assert.notEqual(r.status, 'success'); assert.equal(calls, 0);
  assert.equal((await achieve('   ', world())).status, 'failed');
  assert.match((await achieve('x'.repeat(1001), world())).message, /too long/);
});
await t('recipes are skipped when the driver cannot verify (no window title / no text)', () => {
  const caps = { activeWindow: false, visibleText: false, readElement: false, launch: true, focus: true };
  assert.equal(calculatorRecipe.match('open calculator and do 1+1', caps), null);
  assert.equal(openAppRecipe.match('open notepad', caps), null);
  assert.equal(calculatorRecipe.match('open calculator and do 1+1', { ...caps, activeWindow: true }), null);
  assert.ok(calculatorRecipe.match('open calculator and do 1+1', { ...caps, activeWindow: true, readElement: true }));
});

/* =========================== 8. the tool wrapper ======================== */
console.log('--- tool wrapper ---');
await t('computer.achieve: success -> ok; failure -> fail with the honest message; bad input handled; never auto-retried', async () => {
  const w = world(); const [tool] = createComputerAchieveTool({ driver: w.sim.driver, clock: w.clock } as any);
  assert.equal(tool.name, 'computer.achieve'); assert.equal(tool.retryPolicy.maxAttempts, 1);
  const good: any = await tool.execute({ goal: 'Open Calculator and do 1+1' }, {} as any);
  assert.equal(good.success, true); assert.equal(good.output.verified, true); assert.equal(good.output.modelCalls, 0); assert.match(good.output.message, /Calculator/);
  const w2 = world({ neverOpen: true }); const [t2] = createComputerAchieveTool({ driver: w2.sim.driver, clock: w2.clock } as any);
  const bad: any = await t2.execute({ goal: 'Open Calculator and do 1+1' }, {} as any);
  assert.equal(bad.success, false); assert.equal(bad.retryable, false); assert.match(bad.error, /did not confirm|need your help/);
  for (const goal of [undefined, '', 42, '   ']) { const r: any = await tool.execute({ goal } as any, {} as any); assert.equal(r.errorKind, 'invalid_input'); }
  const boom = createComputerAchieveTool({ driver: { ...w.sim.driver, observe: async () => { throw new Error('x'); } }, clock: w.clock } as any)[0];
  assert.equal(((await boom.execute({ goal: 'open notepad' }, {} as any)) as any).success, false);
  const ac = new AbortController(); ac.abort();
  const [t3] = createComputerAchieveTool({ driver: world().sim.driver, getSignal: () => ac.signal } as any);
  assert.match(((await t3.execute({ goal: 'open notepad' }, {} as any)) as any).error, /stopped/);
});
await t('an UNVERIFIED success is never reported as success', async () => {
  // A driver that cannot read the screen text: no recipe can verify, so the
  // runner falls back to the model's "done" claim and a second look. The
  // runner ends with status 'success' but verified=false - that is NOT a
  // success, and Krisha must say she could not confirm it.
  const w = world({ noText: true });
  const claim = 'Done - I opened Calculator and computed 1+1';
  const decisions = [
    { kind: 'act', action: { type: 'wait', ms: 10 } },
    { kind: 'done', summary: claim },
    { kind: 'done', summary: claim },
  ];
  let i = 0;
  const visionCall = async () => JSON.stringify(decisions[Math.min(i++, decisions.length - 1)]);
  const [tool] = createComputerAchieveTool({ driver: w.sim.driver, clock: w.clock, visionCall } as any);
  const res: any = await tool.execute({ goal: 'Open Calculator and do 1+1' }, {} as any);
  assert.equal(res.success, false, 'an unverified run must never be reported as a success');
  assert.equal(res.errorKind, 'verification_failed');
  assert.equal(res.output.verified, false);
  assert.match(res.error, /could not confirm/i, 'the report must say plainly that it could not confirm');
  assert.doesNotMatch(res.error, /computed 1\+1/, "the model's own success claim must not be repeated");
});

/* ======================= 8b. the real driver: a capture cannot hang ==== */
console.log('--- real driver ---');
await t('the driver: a capture that never answers cannot hang observe()', async () => {
  // The screen-capture picker (getDisplayMedia) does not fail when nobody
  // answers it - its promise never settles. A hanging observe() would run
  // past the goal budget (which is only checked BETWEEN steps) and the whole
  // task would die on the agent-core step timeout instead of finishing.
  const driver = createKrishaDriver({
    mouse: {} as any,
    keyboard: {} as any,
    capture: () => new Promise<never>(() => {}), // never settles
    screenBounds: async () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    uia: async () => ({ title: 'Calculator', app: 'ApplicationFrameHost', elements: [{ id: 'CalculatorResults', name: 'Display is 0' }] }),
    captureTimeoutMs: 60,
  });
  const started = Date.now();
  const obs = await driver.observe();
  assert.ok(Date.now() - started < 2000, 'observe() must not hang on a capture that never answers');
  assert.equal(obs.activeWindow?.title, 'Calculator');
  assert.equal(obs.image, undefined, 'a timed-out capture is simply "no image this step"');
  assert.match(String(obs.visibleText), /Display is 0/, 'the local text must still be there');
});
await t('the driver: a capture that rejects is "no image", not a crash', async () => {
  const driver = createKrishaDriver({
    mouse: {} as any,
    keyboard: {} as any,
    capture: async () => { throw new Error('the share prompt was never answered'); },
    screenBounds: async () => null,
    uia: async () => ({ title: 'Krisha', app: 'msedge', elements: [] }),
    captureTimeoutMs: 60,
  });
  const obs = await driver.observe();
  assert.equal(obs.image, undefined);
  assert.equal(obs.activeWindow?.title, 'Krisha');
});

/* ============================ 9. pure units ============================= */
console.log('--- units ---');
await t('calculator goal parsing: full-coverage only', () => {
  const ok: [string, string][] = [
    ['Open Calculator and do 1+1', '1+1'], ['open the calculator, then calculate 12 times 7', '12*7'], ['calc 100/4', '100/4'],
    ['What is 9 minus 4 in the calculator?', '9-4'], ['calculate 3 × 4 using calculator', '3*4'], ['use the calculator to work out 8 divided by 2', '8/2'],
    // A trailing phrase that still points at the SAME app is part of the
    // request, so the recipe still covers it completely.
    ['open calculator and do 27*64 on it', '27*64'], ['open calculator and do 1+1 there', '1+1'],
    ['open calculator and do 1+1 on the calculator', '1+1'], ['open calculator and do 1+1 for me', '1+1'],
    // A vocative is an address, not part of the request.
    ['krisha, please open calculator and do 27*64 on it', '27*64'], ['hey krisha, open calculator and do 1+1', '1+1'],
    ['krisha can you please open calculator and do 27*64 on it', '27*64'],
  ];
  for (const [g, e] of ok) assert.equal(parseCalculatorGoal(g)?.expression, e, g);
  for (const g of ['open calculator', 'open calculator and do 1+1 and then open notepad', 'what is 1+1', 'open calculator and do 5', 'open calculator and do -5+3', 'open calculator and do (1+2)*3',
    'open calculator and do 1+1 then email me', 'x'.repeat(400), '', 'calculate 1234567890123+1 in calculator',
    // The tail must point at the calculator, not at something else.
    'open calculator and do 1+1 on the desktop', 'open calculator and do 1+1 on the spreadsheet',
    // A word that merely STARTS with "krisha" is not a vocative.
    'krishana open calculator and do 1+1']) assert.equal(parseCalculatorGoal(g), null, g);
});
await t('evaluation: Standard (left-to-right) vs Scientific (precedence); display parsing', () => {
  const tk = (s: string) => s.match(/\d+(?:\.\d+)?|[-+*/]/g)!;
  assert.deepEqual(evalLeftToRight(tk('2+3*4')), { kind: 'number', value: 20 }); assert.deepEqual(evalPrecedence(tk('2+3*4')), { kind: 'number', value: 14 });
  assert.deepEqual(evalLeftToRight(tk('5/0')), { kind: 'div0' }); assert.deepEqual(evalPrecedence(tk('1+5/0')), { kind: 'div0' });
  assert.deepEqual(evalPrecedence(tk('10-4-3')), { kind: 'number', value: 3 });
  assert.deepEqual(parseCalculatorDisplay('Display is 5,555'), { kind: 'number', value: 5555, shown: '5,555' });
  assert.deepEqual(parseCalculatorDisplay('Display is −3'), { kind: 'number', value: -3, shown: '−3' });
  assert.deepEqual(parseCalculatorDisplay('Cannot divide by zero'), { kind: 'div0' });
  assert.equal(parseCalculatorDisplay('Display is abc').kind, 'unknown');
});
await t('sanitizeAction and evalExpectation basics', () => {
  const obs = { seq: 1, takenAt: 0, screen: { width: 100, height: 100 } };
  assert.deepEqual(sanitizeAction({ type: 'click', x: 10.4, y: 20.6 }, obs, { maxTypedChars: 10 }), { ok: true, action: { type: 'click', x: 10, y: 21, button: 'left', double: false } });
  assert.equal(sanitizeAction({ type: 'wait', ms: 99999 }, obs, { maxTypedChars: 10 }).ok && (sanitizeAction({ type: 'wait', ms: 99999 }, obs, { maxTypedChars: 10 }) as any).action.ms, 10000);
  for (const bad of [null, 'click', { type: 'explode' }, { type: 'click', x: 'a', y: 1 }, { type: 'scroll', dy: 99999 }, { type: 'focus', title: '' }]) assert.equal(sanitizeAction(bad, obs, { maxTypedChars: 10 }).ok, false);
  assert.equal(evalExpectation({ seq: 1, takenAt: 0, visibleText: 'Hello World' }, { textIncludes: 'hello  world' }).ok, true);
  assert.equal(evalExpectation({ seq: 1, takenAt: 0 }, { textIncludes: 'x' }).ok, undefined);
  assert.equal(evalExpectation({ seq: 1, takenAt: 0, visibleText: 'a' }, { textExcludes: 'a' }).ok, false);
  assert.equal(defaultPolicy.check({ type: 'type', text: 'a\nb' }, { seq: 1, takenAt: 0 }) instanceof Promise, false);
});
await t('an AbortedError type exists for custom clocks', () => { assert.equal(new AbortedError().name, 'AbortedError'); });

console.log(`\n${passed} checks passed${process.exitCode ? ' — WITH FAILURES' : ''}`);
