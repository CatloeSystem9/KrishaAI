/**
 * computerAchieveTool.ts
 * ---------------------------------------------------------------------------
 * Registers `computer.achieve` — "get this done on the screen" — as an agent
 * tool, written in the same shape as codeReviewTools.ts / codeMakerTools.ts.
 *
 * Make THIS the tool the planner uses for multi-step screen work. Keep your
 * single-action tools (click, type...) for primitives, but do not let a
 * successful single action end a screen task.
 *
 * Success is returned ONLY when the goal was verified (or, with no way to
 * check text, confirmed on a second look). Anything else is a failure whose
 * message already explains, honestly, what was and was not achieved.
 * ---------------------------------------------------------------------------
 */
import type { AgentTool, ToolPermission, ToolResult } from '../types';
import { ok, fail } from '../types';
import { achieveGoal, type AchieveDeps } from './achieve';

/**
 * The permission domains this tool really needs: it reads the screen
 * (verification), and it moves the mouse and the keyboard (the actions).
 * They are the same three domains the Phase 7 `computer.use` tool declares —
 * all default-deny, so nothing happens until the operator grants them.
 */
const COMPUTER_PERMISSIONS: ToolPermission[] = ['screen.observation', 'mouse.control', 'keyboard.control'];

export type ComputerAchieveToolDeps = Omit<AchieveDeps, 'signal'> & {
  /** Read at call time, so it can return a fresh AbortSignal / flag each run (e.g. Krisha's emergency stop). */
  getSignal?: () => AbortSignal | undefined;
};

export function createComputerAchieveTool(deps: ComputerAchieveToolDeps): AgentTool[] {
  const maxMs = deps.limits?.maxMs ?? 90_000;
  return [
    {
      name: 'computer.achieve',
      description:
        'Carry out a task on the screen with the mouse and keyboard and keep going until the goal is actually achieved and verified, for example "open Calculator and do 1+1" or "open Notepad". Reports honestly what was verified. Use this instead of single click/type tools for any multi-step screen task.',
      category: 'computer',
      riskLevel: 'medium', // it drives the mouse and the keyboard on the real desktop
      cost: 'moderate',
      reliability: 0.8,
      capabilities: ['computer.achieve', 'computer.autonomous'],
      permissions: [...COMPUTER_PERMISSIONS],
      inputSchema: {
        optional: ['goal'],
        types: { goal: 'string' } as Record<string, 'string' | 'number' | 'boolean' | 'object' | 'array'>,
      },
      verification: {
        strategy: 'self_reported',
        description:
          'The runner re-observes the screen after every action and only reports success when an independent check (deterministic routine, declared on-screen criteria, or quoted on-screen text) confirms the goal; otherwise it reports what it could not confirm.',
      },
      timeoutMs: maxMs + 20_000,
      retryPolicy: { maxAttempts: 1 }, // never auto-retry: a retry would repeat real clicks and keystrokes
      async execute(input, ctx): Promise<ToolResult> {
        const goal = typeof input.goal === 'string' ? input.goal.trim() : '';
        if (!goal) {
          return fail('computer.achieve requires a goal, for example "open Calculator and do 1+1"', {
            errorKind: 'invalid_input',
            retryable: false,
          });
        }
        // The task's own signal (the Agent Core aborts it when the emergency
        // stop fires) wins; getSignal() is the fallback for callers that drive
        // the tool directly.
        const signal = ctx?.signal ?? deps.getSignal?.();
        let result;
        try {
          result = await achieveGoal(goal, { ...deps, signal });
        } catch (err: any) {
          return fail(`Screen control failed: ${String(err?.message || err)}`, { errorKind: 'execution_error', retryable: false });
        }
        // Success is reported ONLY when the runner VERIFIED the result on the
        // screen. The runner can legitimately end with status 'success' and
        // verified=false - a model "done" claim that no independent check could
        // confirm, because the screen text was unreadable and it fell back to a
        // second look. That is NOT a success: Krisha must say plainly that she
        // could not confirm it, and the Agent Core must not mark the step
        // completed - it would report 'pass' and even learn a reusable skill
        // from an unverified run.
        if (result.status === 'success' && result.verified) {
          return ok({
            output: {
              // The spoken/shown answer is result.message — the runner's own
              // evidence-based summary. `summary` mirrors it so the Agent Core
              // task report carries the same honest sentence.
              summary: result.message,
              message: result.message,
              verified: result.verified,
              verification: result.verification,
              route: result.route,
              actions: result.stats.actions,
              modelCalls: result.stats.modelCalls,
              finalWindow: result.finalWindow,
            },
          });
        }
        if (result.status === 'success') {
          // Unverified. The runner's own message can start with the MODEL's
          // "Done ..." summary, so it is NOT reused as the report: Krisha says
          // plainly that she could not confirm the result.
          const unverified =
            `I could not confirm that "${goal}" was completed. ` +
            `I ${result.stats.actions} action${result.stats.actions === 1 ? '' : 's'} on the screen, ` +
            'but no independent check confirmed the result, so I am not going to claim it worked.';
          return fail(unverified, {
            errorKind: 'verification_failed',
            retryable: false,
            output: { summary: unverified, message: unverified, verified: false, route: result.route, modelCalls: result.stats.modelCalls },
          });
        }
        // A non-success is a FAILURE, never a silent success: the honest
        // message says what was and was not confirmed.
        return fail(result.message, { errorKind: 'execution_error', retryable: false, output: { summary: result.message, message: result.message, verified: false, route: result.route, modelCalls: result.stats.modelCalls } });
      },
    },
  ];
}
