/**
 * Reflective Consolidator — offline / idle-time episode replay & synthesis.
 *
 * Reads grounded EpisodeRecords from EpisodeLogger, clusters recurring
 * failure modes and repeated verified successes, prunes stale/contradicted
 * concepts, and produces bounded, secret-free causal lessons.
 *
 * Works deterministically with zero model calls by default, with an optional
 * async `synthesizer` hook for LLM-assisted rule distillation during idle runs.
 */
import { hybridSimilarity } from '../memory/similarity';
import { hashKey } from '../routing/cache';
import type { EpisodeLogger, EpisodeRecord } from './episodeLog';
import type { LearningStore } from './learningStore';
import { SECRET_VALUE_RE } from './learningTypes';
import type {
  AcquiredConcept,
  RevisionRequirement,
  StructuredCorrection,
} from './learningTypes';

export interface ConsolidationOptions {
  /** Only inspect episodes at or after this epoch ms (default: 0 = all). */
  sinceMs?: number;
  /** Maximum recent episodes to inspect in one consolidation pass. */
  maxEpisodes?: number;
  /** Minimum episodes in a cluster to emit a consolidated lesson (default: 2). */
  minClusterSize?: number;
  /** Similarity threshold for grouping goals/errors into one cluster (default: 0.55). */
  clusterSimilarity?: number;
  /** Age in ms after which unreinforced low-confidence concepts are pruned (default: 30 days). */
  staleAgeMs?: number;
  /** Optional LLM-backed causal rule synthesizer (must return plain text or null). */
  synthesizer?: (cluster: EpisodeCluster) => Promise<string | null>;
}

export interface EpisodeCluster {
  id: string;
  kind: 'verified_pattern' | 'failure_pattern';
  route: string;
  domain: string;
  representativeGoal: string;
  representativeError: string | null;
  episodes: EpisodeRecord[];
  successRate: number;
  avgDurationMs: number;
  avgModelCalls: number;
  avgImplicitReward: number | null;
}

export interface ConsolidatedLesson {
  id: string;
  kind: 'verified_pattern' | 'failure_pattern';
  route: string;
  domain: string;
  rule: string;
  sampleSize: number;
  successRate: number;
  createdAt: number;
}

export interface ConsolidationReport {
  inspectedEpisodes: number;
  clustersFound: number;
  lessons: ConsolidatedLesson[];
  revisionsFlagged: number;
  staleConceptsPruned: number;
  ranAt: number;
}

const TRANSIENT_ENV_ERROR_RE =
  /\b(econnrefused|econnreset|etimedout|enotfound|network\s+error|timeout|timed\s+out|rate\s*limit|429|503)\b/i;

function isTransientEnvironmentalFailure(ep: EpisodeRecord): boolean {
  if (ep.outcome !== 'fail') return false;
  if (!ep.error) return false;
  // If user explicitly cancelled/corrected/safety-stopped, it's NOT merely environmental.
  if (ep.implicitFeedback && ep.implicitFeedback.reward < 0) return false;
  return TRANSIENT_ENV_ERROR_RE.test(ep.error);
}

function scrubRuleText(text: string): string {
  return text
    .replace(SECRET_VALUE_RE, '[redacted]')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280);
}

/**
 * Offline / idle-time reflective consolidation over EpisodeLogger + LearningStore.
 */
export class ReflectiveConsolidator {
  async consolidate(
    episodeLogger: EpisodeLogger,
    store: LearningStore,
    options: ConsolidationOptions = {}
  ): Promise<ConsolidationReport> {
    const now = Date.now();
    const maxEpisodes = options.maxEpisodes ?? 500;
    const minClusterSize = Math.max(2, options.minClusterSize ?? 2);
    const simThreshold = options.clusterSimilarity ?? 0.55;
    const staleAgeMs = options.staleAgeMs ?? 30 * 24 * 60 * 60 * 1000;

    const all = episodeLogger.readAll(options.sinceMs ?? 0);
    const episodes = all.slice(-maxEpisodes);

    const clusters = this.clusterEpisodes(episodes, simThreshold);
    const significant = clusters.filter((c) => c.episodes.length >= minClusterSize);

    const lessons: ConsolidatedLesson[] = [];
    let revisionsFlagged = 0;

    for (const cluster of significant) {
      let rule = this.buildDeterministicRule(cluster);
      if (options.synthesizer) {
        try {
          const llmRule = await options.synthesizer(cluster);
          if (llmRule && llmRule.trim().length > 0) {
            rule = scrubRuleText(llmRule);
          }
        } catch {
          // Consolidation must remain resilient if optional synthesizer fails.
        }
      }

      const lesson: ConsolidatedLesson = {
        id: `lesson_${hashKey(`${cluster.kind}|${cluster.route}|${cluster.representativeGoal}`)}`,
        kind: cluster.kind,
        route: cluster.route,
        domain: cluster.domain,
        rule,
        sampleSize: cluster.episodes.length,
        successRate: cluster.successRate,
        createdAt: now,
      };
      lessons.push(lesson);

      if (cluster.kind === 'verified_pattern') {
        const conceptId = `c_lesson_${hashKey(`${cluster.route}|${cluster.representativeGoal}`)}`;
        const existing = store.getConcept(conceptId);
        const conf = Math.min(0.95, Math.round((0.55 + 0.1 * cluster.episodes.length) * 100) / 100);
        const concept: AcquiredConcept = {
          id: conceptId,
          label: `Verified: ${cluster.route}`,
          definition: rule,
          relationships: existing?.relationships ?? [],
          prerequisites: existing?.prerequisites ?? [],
          knowledgeGaps: existing?.knowledgeGaps ?? [],
          confidence: Math.max(existing?.confidence ?? 0, conf),
          verificationStatus: 'verified',
          provenance: [
            ...(existing?.provenance ?? []),
            {
              source: 'task_outcome',
              sourceId: lesson.id,
              timestamp: now,
              rawText: cluster.representativeGoal,
              confidence: conf,
            },
          ].slice(-10),
          version: (existing?.version ?? 0) + 1,
          versionHistory: existing?.versionHistory ?? [],
          contradictions: existing?.contradictions ?? [],
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        store.saveConcept(concept);
      } else if (cluster.kind === 'failure_pattern') {
        const revId = `rev_ep_${hashKey(`${cluster.route}|${cluster.representativeGoal}`)}`;
        const rev: RevisionRequirement = {
          id: revId,
          conceptId: `route:${cluster.route}`,
          reason: rule,
          failureCount: cluster.episodes.length,
          priority: cluster.episodes.length >= 4 ? 'high' : 'medium',
          resolved: false,
          createdAt: now,
        };
        store.saveRevision(rev);
        revisionsFlagged += 1;

        const corrId = `corr_ep_${hashKey(`${cluster.route}|${cluster.representativeGoal}`)}`;
        const existingCorr = store.getCorrection(corrId);
        const correction: StructuredCorrection = {
          id: corrId,
          originalMistake: `${cluster.route} on "${cluster.representativeGoal}"`,
          cause: 'wrong_procedure',
          correctedKnowledge: rule,
          evidence: cluster.episodes.slice(-5).map((e) => e.id),
          appliedCount: existingCorr?.appliedCount ?? 0,
          conceptIds: [`route:${cluster.route}`],
          createdAt: existingCorr?.createdAt ?? now,
        };
        store.saveCorrection(correction);
      }
    }

    const staleConceptsPruned = this.pruneStaleConcepts(store, now, staleAgeMs);

    return {
      inspectedEpisodes: episodes.length,
      clustersFound: significant.length,
      lessons,
      revisionsFlagged,
      staleConceptsPruned,
      ranAt: now,
    };
  }

  /** Group episodes by route + kind + semantic/token similarity. */
  clusterEpisodes(episodes: EpisodeRecord[], simThreshold = 0.55): EpisodeCluster[] {
    const groups: Array<{
      kind: 'verified_pattern' | 'failure_pattern';
      route: string;
      domain: string;
      repGoal: string;
      repError: string | null;
      items: EpisodeRecord[];
    }> = [];

    for (const ep of episodes) {
      if (isTransientEnvironmentalFailure(ep)) continue;

      const isVerifiedSuccess =
        ep.outcome === 'pass' &&
        ep.verified === true &&
        (ep.implicitFeedback === undefined || ep.implicitFeedback.reward >= 0);

      const isFailure =
        ep.outcome === 'fail' ||
        (ep.implicitFeedback !== undefined && ep.implicitFeedback.reward < 0);

      if (!isVerifiedSuccess && !isFailure) continue;

      const kind: 'verified_pattern' | 'failure_pattern' = isVerifiedSuccess
        ? 'verified_pattern'
        : 'failure_pattern';
      const domain = ep.domain ?? 'general';

      let matched = false;
      for (const g of groups) {
        if (g.kind !== kind || g.route !== ep.route) continue;
        const goalSim = hybridSimilarity(g.repGoal, ep.goal, [g.domain], [domain]);
        const errSim =
          g.repError && ep.error ? hybridSimilarity(g.repError, ep.error) : 0;
        if (goalSim >= simThreshold || (kind === 'failure_pattern' && errSim >= simThreshold)) {
          g.items.push(ep);
          matched = true;
          break;
        }
      }

      if (!matched) {
        groups.push({
          kind,
          route: ep.route,
          domain,
          repGoal: ep.goal,
          repError: ep.error,
          items: [ep],
        });
      }
    }

    return groups.map((g, idx) => {
      const n = g.items.length;
      const passes = g.items.filter((e) => e.outcome === 'pass' && e.verified).length;
      const totalDur = g.items.reduce((acc, e) => acc + (e.duration_ms || 0), 0);
      const totalCalls = g.items.reduce((acc, e) => acc + (e.model_calls || 0), 0);
      const rewards = g.items
        .map((e) => e.implicitFeedback?.reward)
        .filter((r): r is number => typeof r === 'number');
      const avgReward =
        rewards.length > 0
          ? Math.round((rewards.reduce((a, b) => a + b, 0) / rewards.length) * 1000) / 1000
          : null;

      return {
        id: `cluster_${idx}_${hashKey(`${g.kind}|${g.route}|${g.repGoal}`)}`,
        kind: g.kind,
        route: g.route,
        domain: g.domain,
        representativeGoal: g.repGoal,
        representativeError: g.repError,
        episodes: g.items,
        successRate: Math.round((passes / n) * 1000) / 1000,
        avgDurationMs: Math.round(totalDur / n),
        avgModelCalls: Math.round((totalCalls / n) * 100) / 100,
        avgImplicitReward: avgReward,
      };
    });
  }

  private buildDeterministicRule(cluster: EpisodeCluster): string {
    if (cluster.kind === 'verified_pattern') {
      return scrubRuleText(
        `Route "${cluster.route}" (${cluster.domain}) reliably succeeded ${cluster.episodes.length}x ` +
          `for goals like "${cluster.representativeGoal}" (avg ${cluster.avgDurationMs}ms, ${cluster.avgModelCalls} calls).`
      );
    }
    const errNote = cluster.representativeError
      ? ` Error pattern: "${cluster.representativeError}".`
      : '';
    const feedbackNote =
      cluster.avgImplicitReward !== null && cluster.avgImplicitReward < 0
        ? ` Implicit user reward: ${cluster.avgImplicitReward}.`
        : '';
    return scrubRuleText(
      `Route "${cluster.route}" failed ${cluster.episodes.length}x on goals like "${cluster.representativeGoal}".${errNote}${feedbackNote}`
    );
  }

  private pruneStaleConcepts(
    store: LearningStore,
    now: number,
    staleAgeMs: number
  ): number {
    let pruned = 0;
    for (const concept of store.getAllConcepts()) {
      const age = now - concept.updatedAt;
      const hasUnresolvedContradictions = concept.contradictions.some((c) => !c.resolved);
      // Only prune concepts that are old, low-confidence, and contradicted (never delete high-confidence knowledge).
      if (age > staleAgeMs && concept.confidence < 0.35 && hasUnresolvedContradictions) {
        if (store.deleteConcept(concept.id)) {
          pruned += 1;
        }
      }
    }
    return pruned;
  }
}
