/**
 * goalRunner.ts
 * ---------------------------------------------------------------------------
 * Drives a computer-use goal to completion — or to an honest failure.
 *
 * Why "one action, then claims done" happens, and what this changes:
 *  - The old flow lets the model (or a successful tool result) end the task.
 *    Here the RUNNER owns the loop and the ONLY ways to stop are:
 *      1. an independent check says the goal is achieved   -> success
 *      2. the decider says it cannot continue               -> needs_user
 *      3. a budget / stall / loop / policy limit is reached -> failed / budget_exhausted
 *      4. the user or the safety stop aborts                -> aborted
 *  - A "done" claim is never believed on its own. It must pass a gate:
 *      a. at least one action was performed (unless disabled);
 *      b. deterministic verifiers (recipes) or the criteria the model declared
 *         BEFORE acting must hold on a FRESH observation taken after the last
 *         action settled; otherwise
 *      c. the quoted evidence must really be on screen; otherwise
 *      d. (no text access at all) a second look must agree.
 *  - Stale state cannot fake success: if the goal already looks satisfied
 *    before acting (e.g. Calculator still shows an old "2"), success only
 *    counts after the screen has LEFT that state and come back to it.
 *  - After every action it waits for the screen to settle, re-observes, and
 *    notices actions that changed nothing, so it retries instead of pretending.
 *  - Failure messages say what was NOT confirmed; success messages say how it
 *    was verified.
 *
 * API calls: observe() is local. The runner itself makes no model calls; a
 * scripted decider makes none, a model decider makes exactly one per step.
 * ---------------------------------------------------------------------------
 */

import {
  AbortedError,
  BudgetExhaustedError,
  fingerprintOf,
  includesCI,
  type Action,
  type Clock,
  type Criterion,
  type DecideContext,
  type Decision,
  type Expectation,
  type Limits,
  type Observation,
  type RawObservation,
  type RunEvent,
  type RunOptions,
  type RunResult,
  type RunStats,
  type RunStatus,
  type StepRecord,
  type Verification,
  type Verifier,
  type VerifyResult,
} from './computerUseTypes';
import { actionKey, defaultPolicy, describeAction, sanitizeAction } from './actions';

export const DEFAULT_LIMITS: Limits = {
  maxSteps: 25,
  maxActions: 40,
  maxMs: 90_000,
  maxNoEffect: 3,
  maxSameAction: 3,
  maxDoneRejections: 2,
  maxInvalidDecisions: 2,
  maxActionErrors: 3,
  maxPolicyBlocks: 3,
  settlePollMs: 150,
  settleStableMs: 150,
  settleTimeoutMs: 3_000,
  maxTypedChars: 500,
};

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new AbortedError());
      const onAbort = () => {
        clearTimeout(timer);
        reject(new AbortedError());
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

/* --------------------------- Expectation helpers ------------------------ */

/**
 * Evaluate screen conditions locally. true/false when decidable, undefined when
 * the driver does not expose the data needed (e.g. no visible text).
 */
export function evalExpectation(obs: Observation, e: Expectation): { ok: boolean | undefined; detail: string } {
  const parts: { ok: boolean | undefined; text: string }[] = [];
  if (e.windowTitleIncludes) {
    parts.push({
      ok: obs.activeWindow ? includesCI(obs.activeWindow.title, e.windowTitleIncludes) : undefined,
      text: `window title contains "${e.windowTitleIncludes}"`,
    });
  }
  if (e.textIncludes) {
    parts.push({
      ok: obs.visibleText !== undefined ? includesCI(obs.visibleText, e.textIncludes) : undefined,
      text: `screen shows "${e.textIncludes}"`,
    });
  }
  if (e.textExcludes) {
    parts.push({
      ok: obs.visibleText !== undefined ? !includesCI(obs.visibleText, e.textExcludes) : undefined,
      text: `screen does not show "${e.textExcludes}"`,
    });
  }
  if (parts.length === 0) return { ok: undefined, detail: 'no conditions' };
  const detail = parts.map((p) => p.text).join(' and ');
  if (parts.some((p) => p.ok === false)) return { ok: false, detail };
  if (parts.some((p) => p.ok === undefined)) return { ok: undefined, detail };
  return { ok: true, detail };
}

function cleanCriteria(raw: unknown): Criterion[] {
  if (!Array.isArray(raw)) return [];
  const out: Criterion[] = [];
  for (const c of raw.slice(0, 5)) {
    if (!c || typeof c !== 'object') continue;
    const r = c as Record<string, unknown>;
    const pick = (v: unknown) => (typeof v === 'string' && v.trim().length >= 2 && v.length <= 200 ? v.trim() : undefined);
    const crit: Criterion = {
      windowTitleIncludes: pick(r.windowTitleIncludes),
      textIncludes: pick(r.textIncludes),
      textExcludes: pick(r.textExcludes),
    };
    if (crit.windowTitleIncludes || crit.textIncludes || crit.textExcludes) out.push(crit);
  }
  return out;
}

function criteriaVerifier(criteria: Criterion[]): Verifier {
  return {
    name: 'declared-criteria',
    async check(obs): Promise<VerifyResult> {
      const details: string[] = [];
      let ok = true;
      for (const c of criteria) {
        const r = evalExpectation(obs, c);
        details.push(`${r.detail}: ${r.ok === true ? 'yes' : r.ok === false ? 'no' : 'unknown'}`);
        if (r.ok !== true) ok = false;
      }
      return { ok, detail: details.join('; ') };
    },
  };
}

/* -------------------------------- Runner -------------------------------- */

export async function runGoal(opts: RunOptions): Promise<RunResult> {
  const L: Limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const clock = opts.clock ?? realClock;
  const policy = opts.policy ?? defaultPolicy;
  const { driver, decider, goal } = opts;
  const requireAction = opts.requireActionBeforeDone !== false;
  const confirmLook = opts.confirmWithSecondLook !== false;
  const emit = (e: RunEvent) => {
    try {
      opts.onEvent?.(e);
    } catch {
      /* a broken logger must never break a run */
    }
  };

  const startedAt = clock.now();
  const steps: StepRecord[] = [];
  const stats: RunStats = { steps: 0, actions: 0, modelCalls: 0, observations: 0, doneClaims: 0, ms: 0 };
  let notes: string[] = [...(opts.initialNotes ?? [])];
  let seq = 0;
  let verifiers: Verifier[] = opts.verifiers ?? [];
  let usingDeclaredCriteria = false;
  let initialObs: Observation | null = null;
  let obs: Observation | null = null;
  /** Per-step phase timings (start/end ms relative to run start). */
  const stepTimings: Array<{ step: number; phase: string; startMs: number; endMs: number; durationMs: number }> = [];
  const stepNo = () => steps.length + 1;
  const timePhase = async <T>(phase: string, fn: () => Promise<T>): Promise<T> => {
    const n = stepNo();
    const startMs = clock.now() - startedAt;
    const v = await fn();
    const endMs = clock.now() - startedAt;
    stepTimings.push({ step: n, phase, startMs, endMs, durationMs: endMs - startMs });
    return v;
  };
  /** Was the goal already satisfied before any action? null = not evaluated yet. */
  let initiallySatisfied: boolean | null = null;
  /** Has the goal check been seen FAILING since the run started acting? */
  let sawUnsatisfied = false;
  /** Visible text after each action (bounded), used for the evidence edge rule. */
  const postActionTexts: string[] = [];
  let noEffect = 0;
  let doneRejections = 0;
  let invalid = 0;
  let actionErrors = 0;
  let policyBlocks = 0;
  let sameKey = '';
  let sameCount = 0;
  let pendingLook = false;

  const progress = (): string => {
    const win = obs?.activeWindow?.title ? ` The last window I saw was "${obs.activeWindow.title}".` : '';
    return `I performed ${stats.actions} action${stats.actions === 1 ? '' : 's'} so far.${win}`;
  };

  const finish = (status: RunStatus, reason: string, verification?: Verification, successText?: string): RunResult => {
    stats.ms = clock.now() - startedAt;
    let message: string;
    switch (status) {
      case 'success':
        message = successText ?? `Done. ${verification?.detail ?? ''}`.trim();
        break;
      case 'needs_user':
        message = `I need your help to continue: ${reason}. ${progress()}`;
        break;
      case 'aborted':
        message = `I stopped before finishing (${reason}). ${progress()} I did not confirm that the goal was reached.`;
        break;
      case 'budget_exhausted':
        message = `I ran out of ${reason} before reaching the goal. ${progress()} I did not confirm that the goal was reached.`;
        break;
      default:
        message = `I couldn't finish this: ${reason}. ${progress()} I did not confirm that the goal was reached.`;
    }
    emit({ type: 'finish', status });
    return {
      status,
      goal,
      verified: status === 'success' && (verification?.method === 'verifier' || verification?.method === 'criteria' || verification?.method === 'evidence-quote'),
      verification: status === 'success' ? verification : undefined,
      message,
      reason: status === 'success' ? undefined : reason,
      steps,
      stats: { ...stats },
      finalWindow: obs?.activeWindow?.title,
      stepTimings,
    };
  };

  const throwIfStopped = () => {
    if (opts.signal?.aborted || opts.shouldStop?.()) throw new AbortedError();
  };

  const materialize = (raw: RawObservation): Observation => {
    stats.observations++;
    const o: Observation = { ...raw, seq: ++seq, takenAt: clock.now(), fingerprint: fingerprintOf(raw) };
    emit({ type: 'observe', seq: o.seq, window: o.activeWindow?.title });
    return o;
  };

  /** Wait until the screen stops changing, then return that final observation. All local. */
  const settle = async (): Promise<Observation> => {
    const t0 = clock.now();
    let last: RawObservation | undefined;
    let lastFp: string | undefined;
    let haveFp = false;
    let stableSince = t0;
    for (;;) {
      await clock.sleep(L.settlePollMs, opts.signal);
      const raw = await driver.observe();
      last = raw;
      const fp = fingerprintOf(raw);
      const now = clock.now();
      if (fp === undefined) {
        if (now - t0 >= L.settleStableMs) break; // cannot detect stability: one fixed pause
        continue;
      }
      if (!haveFp || fp !== lastFp) {
        haveFp = true;
        lastFp = fp;
        stableSince = now;
      } else if (now - stableSince >= L.settleStableMs) {
        break;
      }
      if (now - t0 >= L.settleTimeoutMs) break;
    }
    return materialize(last as RawObservation);
  };

  const execute = async (action: Action): Promise<void> => {
    if (action.type === 'wait') {
      await clock.sleep(action.ms, opts.signal);
      return;
    }
    if (action.type === 'launch' && !driver.capabilities.launch) {
      // Emulate "open <app>" through the Start-menu search.
      await driver.perform({ type: 'key', keys: 'win' });
      await clock.sleep(700, opts.signal);
      await driver.perform({ type: 'type', text: action.app });
      await clock.sleep(900, opts.signal);
      await driver.perform({ type: 'key', keys: 'enter' });
      return;
    }
    if (action.type === 'focus' && !driver.capabilities.focus) {
      throw new Error('this driver cannot focus windows');
    }
    await driver.perform(action);
  };

  /**
   * The Start-menu search surface: UI Automation calls it "Search", people
   * (and the model's own words) call it "Start". They name the same box.
   */
  const isSearchSurface = (title: string): boolean => /^(search|start|windows search)$/i.test(title.trim());

  const windowGuard = (action: Action, o: Observation, into?: string): string | null => {
    if (action.type !== 'type' && action.type !== 'key') return null; // clicks go where the coordinates are
    const title = o.activeWindow?.title;
    if (title === undefined) return null; // cannot tell which window has focus
    if (opts.allowedWindows?.length && !opts.allowedWindows.some((w) => includesCI(title, w))) {
      return `Keyboard input would go to "${title}", but only ${opts.allowedWindows.map((w) => `"${w}"`).join(' / ')} is allowed.`;
    }
    if (into && !includesCI(title, into)) {
      // A NAME mismatch is not a TARGET mismatch: the search box is the only
      // window titled "Search", so refusing it would block exactly the window
      // the model asked for (it says "Start", the system says "Search").
      if (!isSearchSurface(title)) {
        return `Keyboard input would go to "${title}", not "${into}".`;
      }
    }
    return null;
  };

  const runVerifiers = async (o: Observation): Promise<VerifyResult[]> => {
    const out: VerifyResult[] = [];
    for (const v of verifiers) {
      let r: VerifyResult;
      try {
        r = await v.check(o, driver);
      } catch (e: any) {
        r = { ok: false, detail: `${v.name} could not run: ${String(e?.message || e)}` };
      }
      out.push(r);
      emit({ type: 'verify', ok: r.ok, detail: r.detail });
    }
    return out;
  };

  const successFromVerifiers = (rs: VerifyResult[]): RunResult => {
    const method = usingDeclaredCriteria ? 'criteria' : 'verifier';
    const detail = rs.map((r) => r.detail).join('; ');
    const text = opts.describeSuccess ? opts.describeSuccess(rs) : `Done: ${goal}. Verified on screen — ${detail}.`;
    return finish('success', '', { method, detail }, text);
  };

    try {
      throwIfStopped();
      try {
        obs = await timePhase('observe', async () => materialize(await driver.observe()));
      } catch (e: any) {
        // An abort during the first observation is an ABORT (the safety stop or
        // the operator cancelled), never a generic failure.
        if (e instanceof AbortedError) throw e;
        return finish('failed', `I could not capture the screen (${String(e?.message || e)})`);
    }
    initialObs = obs;

    for (;;) {
      throwIfStopped();
      const cur: Observation = obs!;

      // 1. Independent goal check on the freshest observation (never before any action).
      if (verifiers.length > 0) {
        if (initiallySatisfied === null && stats.actions === 0) {
          // Remember whether the goal already looked satisfied before we touched anything.
          initiallySatisfied = (await timePhase('verify', async () => runVerifiers(cur))).every((r) => r.ok);
        }
        if (!requireAction || stats.actions > 0) {
          const rs = await timePhase('verify', async () => runVerifiers(cur));
          const passes = rs.every((r) => r.ok);
          if (!passes) sawUnsatisfied = true;
          if (passes && (!requireAction || !initiallySatisfied || sawUnsatisfied)) return successFromVerifiers(rs);
          if (passes) {
            notes.push('The goal already looked satisfied before I acted, so I am waiting to see the screen change and settle on it again.');
          } else if (usingDeclaredCriteria) {
            notes.push(`The goal is not yet reached: ${rs.map((r) => r.detail).join('; ')}.`);
          }
        }
      }

      // 2. Budgets.
      if (stats.steps >= L.maxSteps) return finish('budget_exhausted', `steps (${L.maxSteps})`);
      if (stats.actions >= L.maxActions) return finish('budget_exhausted', `actions (${L.maxActions})`);
      if (clock.now() - startedAt > L.maxMs) return finish('budget_exhausted', `time (${Math.round(L.maxMs / 1000)} s)`);

      // 3. Ask the decider for ONE decision.
      stats.steps++;
      const ctx: DecideContext = {
        goal,
        obs: cur,
        history: steps.slice(-12),
        notes: notes,
        stats: { ...stats },
        caps: driver.capabilities,
        firstAction: stats.actions === 0,
        lessons: opts.lessons,
      };
      notes = [];
      let decision: Decision;
      try {
        if (decider.usesModel) stats.modelCalls++;
        decision = await timePhase('decide', async () => decider.decide(ctx, opts.signal));
      } catch (e: any) {
        if (e instanceof AbortedError || opts.signal?.aborted) throw new AbortedError();
        // The model-call budget ran out: that is a budget, not a bad decision.
        if (e instanceof BudgetExhaustedError) {
          return finish('budget_exhausted', `the model-call budget (${String(e?.message || e)})`);
        }
        invalid++;
        const msg = String(e?.message || e).slice(0, 200);
        steps.push({ n: steps.length + 1, kind: 'invalid-decision', note: msg, at: clock.now() });
        emit({ type: 'reject', what: 'decision', reason: msg });
        if (invalid > L.maxInvalidDecisions) return finish('failed', 'the planner kept returning unusable decisions');
        notes.push(`Your last reply could not be used (${msg}). Reply with exactly one valid decision.`);
        continue;
      }
      throwIfStopped();
      emit({ type: 'decide', kind: decision.kind, action: decision.kind === 'act' ? decision.action : undefined });

      /* ---------------------------- blocked ---------------------------- */
      if (decision.kind === 'blocked') {
        return finish('needs_user', String(decision.reason || 'I am stuck').slice(0, 300));
      }

      /* ------------------------------ done ----------------------------- */
      if (decision.kind === 'done') {
        stats.doneClaims++;
        const reject = (reason: string): RunResult | null => {
          doneRejections++;
          steps.push({ n: steps.length + 1, kind: 'rejected-done', reason, at: clock.now() });
          emit({ type: 'reject', what: 'done', reason });
          if (doneRejections > L.maxDoneRejections) {
            return finish('failed', `I could not confirm that the goal was reached (${reason})`);
          }
          notes.push(`Completion rejected: ${reason}`);
          return null;
        };

        if (requireAction && stats.actions === 0) {
          const r = reject('no action has been performed yet, so the goal cannot be complete. Act on the screen first.');
          if (r) return r;
          continue;
        }

        if (verifiers.length > 0) {
          const rs = await timePhase('verify', async () => runVerifiers(cur));
          const passes = rs.every((x) => x.ok);
          if (!passes) sawUnsatisfied = true;
          if (passes && (!requireAction || !initiallySatisfied || sawUnsatisfied)) return successFromVerifiers(rs);
          const r = reject(
            passes
              ? 'the goal already looked satisfied before you acted, and the screen has not changed since, so nothing proves the work was done.'
              : `the goal check failed: ${rs.filter((x) => !x.ok).map((x) => x.detail).join('; ')}`,
          );
          if (r) return r;
          continue;
        }

        if (cur.visibleText !== undefined) {
          const quote = decision.evidence?.quote?.trim();
          if (!quote || quote.length < 2) {
            const r = reject('quote the exact on-screen text that proves the goal is achieved.');
            if (r) return r;
            continue;
          }
          if (!includesCI(cur.visibleText, quote)) {
            const r = reject(`the quoted evidence "${quote.slice(0, 80)}" is not on the screen.`);
            if (r) return r;
            continue;
          }
          const quoteWasThereAtStart = initialObs?.visibleText !== undefined && includesCI(initialObs.visibleText, quote);
          if (quoteWasThereAtStart && !postActionTexts.some((t) => !includesCI(t, quote))) {
            const r = reject(`"${quote.slice(0, 80)}" was already on screen before you acted and never went away, so it does not prove anything.`);
            if (r) return r;
            continue;
          }
          return finish(
            'success',
            '',
            { method: 'evidence-quote', detail: `the screen shows "${quote.slice(0, 80)}"` },
            `${decision.summary || `Done: ${goal}`} Verified on screen: "${quote.slice(0, 80)}".`,
          );
        }

        // No text access at all: fall back to a second look.
        if (!confirmLook) {
          return finish('success', '', { method: 'none', detail: 'not independently verified' }, `${decision.summary || `Done: ${goal}`} (I could not verify this automatically.)`);
        }
        if (!pendingLook) {
          pendingLook = true;
          steps.push({ n: steps.length + 1, kind: 'rejected-done', reason: 'awaiting a second look', at: clock.now() });
          notes.push('Look at the screen again. Answer done a second time ONLY if the goal is clearly achieved; otherwise keep acting.');
          obs = await timePhase('observe', async () => materialize(await driver.observe()));
          continue;
        }
        return finish(
          'success',
          '',
          { method: 'double-look', detail: 'confirmed on a second look (no screen text available to check automatically)' },
          `${decision.summary || `Done: ${goal}`} (Confirmed on a second look; I could not check the screen text automatically.)`,
        );
      }

      /* ------------------------------ act ------------------------------ */
      pendingLook = false;
      const rejectAction = (reason: string, counts: 'policy' | 'invalid'): RunResult | null => {
        steps.push({ n: steps.length + 1, kind: 'rejected-action', action: decision.kind === 'act' ? decision.action : undefined, reason, at: clock.now() });
        emit({ type: 'reject', what: 'action', reason });
        if (counts === 'policy') {
          policyBlocks++;
          if (policyBlocks > L.maxPolicyBlocks) return finish('failed', `my actions kept being blocked (${reason})`);
        } else {
          invalid++;
          if (invalid > L.maxInvalidDecisions) return finish('failed', 'the planner kept proposing invalid actions');
        }
        notes.push(`Action rejected: ${reason}`);
        return null;
      };

      const san = sanitizeAction(decision.action, cur, L);
      // `san.ok === false` (not `!san.ok`): TypeScript does not narrow a union
      // by a BOOLEAN discriminant through a negation.
      if (san.ok === false) {
        const r = rejectAction(san.error, 'invalid');
        if (r) return r;
        continue;
      }
      const action = san.action;

      // Declared success criteria: honoured once, on the first action, before anything changes.
      if (stats.actions === 0 && !usingDeclaredCriteria && (opts.verifiers?.length ?? 0) === 0) {
        const crit = cleanCriteria(decision.criteria);
        if (crit.length > 0) {
          const unusable = crit.some((c) => (c.textIncludes || c.textExcludes) && cur.visibleText === undefined);
          if (unusable) {
            notes.push('Success criteria were ignored: screen text is not available here.');
          } else {
            verifiers = [criteriaVerifier(crit)];
            usingDeclaredCriteria = true;
            initiallySatisfied = crit.every((c) => evalExpectation(initialObs!, c).ok === true);
          }
        }
      }

      // Keyboard input only goes to the intended window.
      let guard = windowGuard(action, cur, decision.intoWindow);
      let working: Observation = cur;
      if (guard && driver.capabilities.focus) {
        const target = opts.allowedWindows?.[0] ?? decision.intoWindow;
        if (target) {
          try {
            await driver.perform({ type: 'focus', title: target });
            await clock.sleep(150, opts.signal);
            working = await timePhase('observe', async () => materialize(await driver.observe()));
            obs = working;
            guard = windowGuard(action, working, decision.intoWindow);
          } catch (e: any) {
            if (e instanceof AbortedError) throw e;
          }
        }
      }
      if (guard) {
        const r = rejectAction(`${guard} Nothing was typed. Focus the right window first.`, 'policy');
        if (r) return r;
        continue;
      }

      // Safety policy (replaceable with your exec gate).
      const verdict = await policy.check(action, working);
      if (verdict.allow === 'no') {
        const r = rejectAction(verdict.reason, 'policy');
        if (r) return r;
        continue;
      }
      if (verdict.allow === 'ask') {
        if (!opts.requestApproval) {
          const r = rejectAction(`${verdict.reason} (needs approval)`, 'policy');
          if (r) return r;
          continue;
        }
        const approved = await opts.requestApproval(action, verdict.reason);
        if (!approved) return finish('needs_user', `you declined: ${describeAction(action)} (${verdict.reason})`);
      }

      throwIfStopped();

      // Perform it.
      const before = working;
      try {
        await timePhase('act', async () => execute(action));
      } catch (e: any) {
        if (e instanceof AbortedError) throw e;
        actionErrors++;
        const msg = String(e?.message || e).slice(0, 200);
        steps.push({ n: steps.length + 1, kind: 'action-error', action, reason: msg, at: clock.now() });
        emit({ type: 'reject', what: 'action', reason: msg });
        if (actionErrors > L.maxActionErrors) return finish('failed', `the action "${describeAction(action)}" kept failing (${msg})`);
        notes.push(`The action "${describeAction(action)}" failed: ${msg}`);
        continue;
      }
      stats.actions++;

      // Re-observe after the screen settles.
      const after = action.type === 'wait'
        ? await timePhase('observe', async () => materialize(await driver.observe()))
        : await timePhase('settle', async () => settle());
      obs = after;
      if (after.visibleText !== undefined) {
        postActionTexts.push(after.visibleText.slice(0, 8000));
        if (postActionTexts.length > 40) postActionTexts.shift();
      }

      const changed =
        before.fingerprint !== undefined && after.fingerprint !== undefined ? before.fingerprint !== after.fingerprint : undefined;
      let expectMet: boolean | undefined;
      let expectDetail = '';
      if (decision.expect) {
        const ev = evalExpectation(after, decision.expect);
        expectMet = ev.ok;
        expectDetail = ev.detail;
      }
      steps.push({
        n: steps.length + 1,
        kind: 'action',
        action,
        reason: decision.reason,
        changed,
        expectMet,
        windowAfter: after.activeWindow?.title,
        at: clock.now(),
      });
      emit({ type: 'act', action, changed, expectMet });

      // A wait that lets something appear is progress; a launch may legitimately finish after the screen settled.
      if (action.type === 'wait' && changed === true) noEffect = 0;
      if (action.type !== 'wait' && action.type !== 'move') {
        if (action.type !== 'launch') {
          if (changed === false || expectMet === false) noEffect++;
          else noEffect = 0;
        }
        const k = actionKey(action);
        if (k === sameKey) sameCount++;
        else {
          sameKey = k;
          sameCount = 1;
        }
        if (changed === false) notes.push(`Your last action (${describeAction(action)}) had no visible effect.`);
        if (expectMet === false) notes.push(`After ${describeAction(action)} the expected result was not seen (${expectDetail}).`);
        if (noEffect >= L.maxNoEffect) return finish('failed', `${noEffect} actions in a row had no effect, so I'm stuck`);
        if (sameCount >= L.maxSameAction && changed !== true) {
          return finish('failed', `I kept repeating "${describeAction(action)}" without making progress`);
        }
        if (noEffect >= 2) notes.push('Several actions in a row did nothing. Try a different approach (for example focus the window first).');
      }
    }
  } catch (e: any) {
    if (e instanceof AbortedError) return finish('aborted', 'stopped by you or by the safety stop');
    if (e instanceof BudgetExhaustedError) return finish('budget_exhausted', `the model-call budget (${String(e?.message || e)})`);
    return finish('failed', `unexpected error: ${String(e?.message || e).slice(0, 200)}`);
  }
}
