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
import type { AgentTool, ToolResult } from '../types';
import { ok, fail } from '../types';
import { achieveGoal, type AchieveDeps } from './achieve';

export type ComputerAchieveToolDeps = Omit<AchieveDeps, 'signal'> & {
  /** Read at call time, so it can return a fresh AbortSignal / flag each run (e.g. Krisha's emergency stop). */
  getSignal?: () => AbortSignal | undefined;
};

/** Abort as soon as ANY signal aborts (task cancel OR emergency stop). */
function anySignal(signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const list = signals.filter((s): s is AbortSignal => Boolean(s));
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0];
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(list);
  const controller = new AbortController();
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return controller.signal;
}

export function createComputerAchieveTool(deps: ComputerAchieveToolDeps): AgentTool[] {
  const maxMs = deps.limits?.maxMs ?? 90_000;
  return [
    {
      name: 'computer.achieve',
      description:
        'Carry out a task on the screen with the mouse and keyboard and keep going until the goal is actually achieved and verified, for example "open Calculator and do 1+1" or "open Notepad". Reports honestly what was verified. Use this instead of single click/type tools for any multi-step screen task.',
      category: 'computer',
      riskLevel: 'medium',
      cost: 'moderate',
      reliability: 0.8,
      capabilities: ['computer.achieve'],
      permissions: ['screen.observation', 'mouse.control', 'keyboard.control'],
      inputSchema: {
        optional: ['goal'],
        types: { goal: 'string' } as Record<string, 'string' | 'number' | 'boolean' | 'object' | 'array'>,
      },
      verification: {
        strategy: 'state_check',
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
        let result;
        try {
          // Stop when EITHER the task is cancelled OR the emergency stop fires.
          result = await achieveGoal(goal, {
            ...deps,
            signal: anySignal([deps.getSignal?.(), ctx.signal]),
          });
        } catch (err: any) {
          return fail(`Screen control failed: ${String(err?.message || err)}`, { errorKind: 'execution_error', retryable: false });
        }
        if (result.status === 'success') {
          return ok({
            output: {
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
        return fail(result.message, {
          errorKind: result.status === 'aborted' ? 'cancelled' : 'execution_error',
          retryable: false,
          output: { message: result.message, status: result.status, verified: result.verified },
        });
      },
    },
  ];
}
