/**
 * Problem Solver — human-like causal diagnosis, analogical transfer, and
 * mistake-to-recovery learning.
 *
 * Instead of blindly repeating a failing tool or giving up:
 *  1. Diagnoses the root cause of a step failure (permission, missing UI/element,
 *     timeout/busy, missing resource, invalid input, or tool failure).
 *  2. Recalls past validated recoveries from LearningStore so Krisha never
 *     repeats the same mistake twice.
 *  3. Proposes a concrete alternative tool (via capability siblings or learned
 *     fix) and records winning recoveries back into LearningStore.
 *  4. Supports analogical transfer from similar past verified workflows.
 */
import { hybridSimilarity } from '../memory/similarity';
import { hashKey } from '../routing/cache';
import type { ToolRegistry } from '../toolRegistry';
import type { PlanStep } from '../types';
import type { LearningStore } from './learningStore';
import type { LearnedWorkflow, StructuredCorrection } from './learningTypes';

export type FailureCause =
  | 'permission_denied'
  | 'element_not_found'
  | 'timeout_or_busy'
  | 'missing_resource'
  | 'invalid_input'
  | 'tool_unavailable'
  | 'unknown';

export interface FailureDiagnosis {
  cause: FailureCause;
  hypothesis: string;
  recommendedAction:
    | 'switch_tool'
    | 'retry_with_backoff'
    | 'request_permission'
    | 'clarify_or_abort';
}

export interface AnalogicalMatch {
  workflow: LearnedWorkflow;
  similarity: number;
  adaptationNote: string;
}

export class ProblemSolver {
  /** Classify a step failure into a causal diagnosis and adaptation strategy. */
  diagnoseFailure(step: PlanStep, error: string): FailureDiagnosis {
    const msg = (error || '').toLowerCase();

    if (/permission|denied|unauthorized|forbidden|eacces|eperm|safety stop/.test(msg)) {
      return {
        cause: 'permission_denied',
        hypothesis: `Tool "${step.toolName}" lacked permission or was blocked by a safety gate.`,
        recommendedAction: 'request_permission',
      };
    }
    if (/not found|no such|enoent|missing|cannot find|element/.test(msg)) {
      if (step.toolName.startsWith('computer.') || step.toolName.startsWith('browser.')) {
        return {
          cause: 'element_not_found',
          hypothesis: `Target UI/DOM element was not found by "${step.toolName}"; an alternative modality or selector may succeed.`,
          recommendedAction: 'switch_tool',
        };
      }
      return {
        cause: 'missing_resource',
        hypothesis: `Expected file or resource for "${step.toolName}" does not exist at the given target.`,
        recommendedAction: 'clarify_or_abort',
      };
    }
    if (/timeout|timed out|etimedout|busy|econnreset|429|503/.test(msg)) {
      return {
        cause: 'timeout_or_busy',
        hypothesis: `Transient timeout or busy resource during "${step.toolName}".`,
        recommendedAction: 'retry_with_backoff',
      };
    }
    if (/invalid|schema|argument|missing required|bad input/.test(msg)) {
      return {
        cause: 'invalid_input',
        hypothesis: `Input parameters did not match "${step.toolName}" contract.`,
        recommendedAction: 'switch_tool',
      };
    }
    if (/unavailable|not registered|unknown tool/.test(msg)) {
      return {
        cause: 'tool_unavailable',
        hypothesis: `Tool "${step.toolName}" is unavailable; switch to a capability sibling.`,
        recommendedAction: 'switch_tool',
      };
    }
    return {
      cause: 'unknown',
      hypothesis: `Step "${step.toolName}" failed with "${error.slice(0, 120)}"; try an alternative capability tool if available.`,
      recommendedAction: 'switch_tool',
    };
  }

  /**
   * Propose an alternative PlanStep using:
   *  1) Past validated recovery corrections in LearningStore, or
   *  2) Alternative tools sharing `step.capability` in ToolRegistry.
   */
  proposeAlternative(
    step: PlanStep,
    error: string,
    registry: ToolRegistry,
    store?: LearningStore,
    excludedTools: Set<string> = new Set()
  ): { step: PlanStep; diagnosis: FailureDiagnosis; fromMemory: boolean } | null {
    const diagnosis = this.diagnoseFailure(step, error);
    if (
      diagnosis.recommendedAction === 'request_permission' ||
      diagnosis.recommendedAction === 'clarify_or_abort'
    ) {
      return null;
    }

    const excluded = new Set(excludedTools);
    excluded.add(step.toolName);

    // 1. Check if we already learned a winning recovery for this tool + error.
    if (store) {
      const corrections = store.getAllCorrections();
      for (const corr of corrections) {
        if (!corr.validatedAt) continue;
        if (
          corr.originalMistake.includes(step.toolName) &&
          hybridSimilarity(corr.originalMistake, `${step.toolName}: ${error}`) >= 0.45
        ) {
          const match = /use\s+"([^"]+)"/i.exec(corr.correctedKnowledge);
          const candidateName = match?.[1];
          if (candidateName && !excluded.has(candidateName)) {
            const tool = registry.get(candidateName);
            if (tool) {
              return {
                fromMemory: true,
                diagnosis,
                step: {
                  ...step,
                  id: `${step.id}_rec_${Date.now()}`,
                  toolName: tool.name,
                  capability: undefined,
                  description: `${step.description} (learned recovery: ${tool.name})`,
                  status: 'pending',
                  attempts: 0,
                  error: undefined,
                },
              };
            }
          }
        }
      }
    }

    // 2. Otherwise, pick a healthy sibling tool with the same capability.
    if (step.capability) {
      const siblings = registry
        .findByCapability(step.capability)
        .filter((t) => !excluded.has(t.name))
        .sort((a, b) => (b.reliability ?? 0.8) - (a.reliability ?? 0.8));

      if (siblings.length > 0) {
        const chosen = siblings[0];
        return {
          fromMemory: false,
          diagnosis,
          step: {
            ...step,
            id: `${step.id}_alt_${Date.now()}`,
            toolName: chosen.name,
            capability: undefined,
            description: `${step.description} (adaptive fallback: ${chosen.name})`,
            status: 'pending',
            attempts: 0,
            error: undefined,
          },
        };
      }
    }

    return null;
  }

  /**
   * Record a validated causal recovery when an alternative tool succeeds after
   * a previous tool failed, so Krisha recalls the fix immediately next time.
   */
  recordRecoverySuccess(
    failedTool: string,
    error: string,
    winningTool: string,
    store: LearningStore
  ): StructuredCorrection {
    const now = Date.now();
    const mistakeKey = `${failedTool}: ${error.slice(0, 120)}`;
    const id = `corr_rec_${hashKey(`${failedTool}|${winningTool}|${error.slice(0, 60)}`)}`;
    const existing = store.getCorrection(id);
    const correction: StructuredCorrection = {
      id,
      originalMistake: mistakeKey,
      cause: 'wrong_procedure',
      correctedKnowledge: `Use "${winningTool}" instead of "${failedTool}" when "${error.slice(0, 80)}" occurs.`,
      evidence: [...(existing?.evidence ?? []), `recovery_${now}`].slice(-8),
      validatedAt: now,
      appliedCount: (existing?.appliedCount ?? 0) + 1,
      conceptIds: [`tool:${failedTool}`, `tool:${winningTool}`],
      createdAt: existing?.createdAt ?? now,
    };
    store.saveCorrection(correction);
    return correction;
  }

  /**
   * Analogical transfer: find the closest active LearnedWorkflow whose
   * required tools are present in the registry, even with paraphrased goals.
   */
  findAnalogicalWorkflow(
    goal: string,
    workflows: LearnedWorkflow[],
    registry: ToolRegistry,
    minSimilarity = 0.42
  ): AnalogicalMatch | null {
    let best: AnalogicalMatch | null = null;
    for (const wf of workflows) {
      if (wf.status !== 'active' || wf.confidence < 0.45) continue;
      if (!wf.steps.every((s) => registry.get(s.toolName) !== undefined)) continue;
      const sim = hybridSimilarity(goal, wf.trigger.goalPattern, undefined, wf.trigger.domains);
      if (sim >= minSimilarity && (!best || sim > best.similarity)) {
        best = {
          workflow: wf,
          similarity: Math.round(sim * 1000) / 1000,
          adaptationNote: `Analogical transfer from "${wf.name}" (sim=${sim.toFixed(2)}, confidence=${wf.confidence})`,
        };
      }
    }
    return best;
  }
}
