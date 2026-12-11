/**
 * Skill Promotion Gate — safe, evidence-gated promotion of LearnedWorkflows
 * into verified AcquiredSkills, with automatic regression demotion.
 *
 * Safety invariants:
 *  - Never promotes workflows with unverified corrections, low confidence,
 *    or recent safety_stopped / undone implicit feedback.
 *  - Supports an injectable sandbox runner so workflows can be dry-run tested
 *    before promotion.
 *  - Automatically demotes promoted skills if post-promotion episodes regress.
 */
import { hashKey } from '../routing/cache';
import type { EpisodeRecord } from './episodeLog';
import type { LearningStore } from './learningStore';
import type {
  AcquiredSkill,
  LearnedWorkflow,
  RevisionRequirement,
} from './learningTypes';
import { CONFIDENCE_THRESHOLDS } from './learningTypes';

export interface SkillPromotionOptions {
  /** Minimum workflow confidence required for promotion (default: 0.7 = trusted). */
  minConfidence?: number;
  /** Minimum successful uses required (default: 3). */
  minSuccessfulUses?: number;
  /** Optional sandbox verification hook; must return { passed: true } to promote. */
  sandboxCheck?: (workflow: LearnedWorkflow) => Promise<{ passed: boolean; reason?: string }>;
  /** Recent episodes used to detect safety stops or negative implicit feedback. */
  recentEpisodes?: EpisodeRecord[];
}

export interface PromotionResult {
  promoted: boolean;
  skill?: AcquiredSkill;
  reason: string;
}

export interface RegressionCheckResult {
  regressed: boolean;
  demoted: boolean;
  observedSuccessRate: number;
  sampleSize: number;
  reason: string;
}

export class SkillPromotionGate {
  /**
   * Evaluate a LearnedWorkflow against evidence, safety, and optional sandbox
   * gates. Promotes to an AcquiredSkill in `store` only when all gates pass.
   */
  async evaluateAndPromote(
    workflow: LearnedWorkflow,
    store: LearningStore,
    options: SkillPromotionOptions = {}
  ): Promise<PromotionResult> {
    const minConfidence = options.minConfidence ?? CONFIDENCE_THRESHOLDS.trusted;
    const minSuccessfulUses = options.minSuccessfulUses ?? 3;

    if (workflow.status !== 'active') {
      return { promoted: false, reason: `workflow status is "${workflow.status}"` };
    }
    if (workflow.confidence < minConfidence) {
      return {
        promoted: false,
        reason: `confidence ${workflow.confidence} < ${minConfidence}`,
      };
    }
    if (workflow.usage.successfulUses < minSuccessfulUses) {
      return {
        promoted: false,
        reason: `successfulUses ${workflow.usage.successfulUses} < ${minSuccessfulUses}`,
      };
    }
    if (workflow.steps.length === 0) {
      return { promoted: false, reason: 'workflow has no steps' };
    }
    if (workflow.corrections.some((c) => !c.verified)) {
      return { promoted: false, reason: 'workflow has unverified corrections' };
    }

    // Check recent episodes for safety_stopped or undone signals on matching tools/goal
    if (options.recentEpisodes && options.recentEpisodes.length > 0) {
      const workflowTools = new Set(workflow.steps.map((s) => s.toolName));
      const blocked = options.recentEpisodes.some(
        (ep) =>
          workflowTools.has(ep.route) &&
          (ep.implicitFeedback?.kind === 'safety_stopped' ||
            ep.implicitFeedback?.kind === 'undone')
      );
      if (blocked) {
        return {
          promoted: false,
          reason: 'blocked by recent safety_stopped or undone feedback',
        };
      }
    }

    if (options.sandboxCheck) {
      try {
        const res = await options.sandboxCheck(workflow);
        if (!res.passed) {
          return {
            promoted: false,
            reason: `sandbox check failed: ${res.reason ?? 'unknown'}`,
          };
        }
      } catch (err) {
        return {
          promoted: false,
          reason: `sandbox check threw: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    const now = Date.now();
    const skillId = `skill_wf_${hashKey(workflow.id)}`;
    const existing = store.getSkill(skillId);

    const stepsText = workflow.steps
      .map((s) => `${s.order}. ${s.toolName}${s.capability ? ` (${s.capability})` : ''}`)
      .join(' -> ');

    const skill: AcquiredSkill = {
      id: skillId,
      label: workflow.name,
      description: `Promoted workflow for "${workflow.trigger.goalPattern}"`,
      prerequisites: existing?.prerequisites ?? [],
      requiredKnowledge: existing?.requiredKnowledge ?? [],
      requiredPermissions: workflow.trigger.requiredCapabilities,
      procedure: stepsText,
      validationEvidence: [
        ...(existing?.validationEvidence ?? []),
        {
          type: 'repeated_success' as const,
          description: `Promoted from workflow ${workflow.id} (confidence=${workflow.confidence}, uses=${workflow.usage.successfulUses})`,
          timestamp: now,
          passed: true,
        },
      ].slice(-12),
      masteryStatus: workflow.usage.successfulUses >= 5 ? 'proficient' : 'tested',
      version: (existing?.version ?? 0) + 1,
      lastTestedAt: now,
      knownLimitations: workflow.knownFailurePoints ?? [],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    store.saveSkill(skill);
    return { promoted: true, skill, reason: 'promoted after passing all gates' };
  }

  /**
   * Monitor recent episodes for a promoted skill's primary route.
   * If success rate drops below `minSuccessRate` or a safety stop occurs,
   * demote the skill back to `unverified` and flag a RevisionRequirement.
   */
  checkRegression(
    skillId: string,
    primaryRoute: string,
    recentEpisodes: EpisodeRecord[],
    store: LearningStore,
    minSuccessRate = 0.6
  ): RegressionCheckResult {
    const skill = store.getSkill(skillId);
    if (!skill) {
      return {
        regressed: false,
        demoted: false,
        observedSuccessRate: 0,
        sampleSize: 0,
        reason: 'skill not found',
      };
    }

    const relevant = recentEpisodes.filter((ep) => ep.route === primaryRoute);
    if (relevant.length === 0) {
      return {
        regressed: false,
        demoted: false,
        observedSuccessRate: 1,
        sampleSize: 0,
        reason: 'no recent episodes for route',
      };
    }

    const safetyStop = relevant.some(
      (ep) => ep.implicitFeedback?.kind === 'safety_stopped'
    );
    const passes = relevant.filter((ep) => ep.outcome === 'pass' && ep.verified).length;
    const rate = Math.round((passes / relevant.length) * 1000) / 1000;

    if (safetyStop || (relevant.length >= 2 && rate < minSuccessRate)) {
      const reason = safetyStop
        ? `Safety stop triggered on route "${primaryRoute}"`
        : `Observed success rate ${rate} < ${minSuccessRate} over ${relevant.length} episodes`;

      const now = Date.now();
      const demotedSkill: AcquiredSkill = {
        ...skill,
        masteryStatus: 'unverified',
        validationEvidence: [
          ...skill.validationEvidence,
          {
            type: 'task_success' as const,
            description: reason,
            timestamp: now,
            passed: false,
          },
        ].slice(-12),
        knownLimitations: Array.from(new Set([...skill.knownLimitations, reason])),
        lastTestedAt: now,
        updatedAt: now,
      };
      store.saveSkill(demotedSkill);

      const rev: RevisionRequirement = {
        id: `rev_skill_${hashKey(skillId)}`,
        conceptId: skillId,
        reason,
        failureCount: relevant.length - passes,
        priority: 'high',
        resolved: false,
        createdAt: Date.now(),
      };
      store.saveRevision(rev);

      return {
        regressed: true,
        demoted: true,
        observedSuccessRate: rate,
        sampleSize: relevant.length,
        reason,
      };
    }

    return {
      regressed: false,
      demoted: false,
      observedSuccessRate: rate,
      sampleSize: relevant.length,
      reason: 'within healthy threshold',
    };
  }
}
