/**
 * Learning-to-Learn — tracks measured outcomes of learning strategies,
 * identifies concepts that repeatedly cause difficulties, and flags revision
 * requirements based strictly on observed evidence.
 */
import { hashKey } from '../routing/cache';
import type { LearningStore } from './learningStore';
import type {
  LearningSource,
  LearningStrategyStat,
  RevisionRequirement,
} from './learningTypes';

const MIN_SAMPLES_FOR_PATTERN = 2;
const DIFFICULTY_REVISION_THRESHOLD = 3;
const DEFAULT_EXPLORATION_C = 0.7;

export interface RankedStrategy {
  method: string;
  source: LearningSource;
  successRate: number;
  sampleSize: number;
  ucbScore: number;
}

export interface CalibratedConfidence {
  empiricalRate: number;
  /** Conservative 95% Wilson lower bound in [0, 1]. */
  lowerBound: number;
  sampleSize: number;
  /** True when evidence is too weak or risky, so the agent should ask/verify. */
  shouldConfirm: boolean;
}

export class LearningToLearn {
  /**
   * Record an observed learning attempt outcome for a strategy & concept.
   * Never invents scores; updates exact counts and measured successRate.
   */
  trackAttempt(
    method: string,
    source: LearningSource,
    success: boolean,
    conceptId: string,
    store: LearningStore
  ): LearningStrategyStat {
    const id = `lstat_${hashKey(`${method}|${source}`)}`;
    const existing = store.getStrategy(id);
    const now = Date.now();

    const stat: LearningStrategyStat = existing
      ? {
          ...existing,
          conceptDifficulties: { ...existing.conceptDifficulties },
        }
      : {
          id,
          method,
          source,
          successCount: 0,
          failureCount: 0,
          successRate: 0,
          sampleSize: 0,
          conceptDifficulties: {},
          lastUpdatedAt: now,
        };

    if (success) stat.successCount += 1;
    else {
      stat.failureCount += 1;
      if (conceptId) {
        stat.conceptDifficulties[conceptId] =
          (stat.conceptDifficulties[conceptId] ?? 0) + 1;
        if (stat.conceptDifficulties[conceptId] >= DIFFICULTY_REVISION_THRESHOLD) {
          this.flagRevision(
            conceptId,
            `Repeated learning failures (${stat.conceptDifficulties[conceptId]}) under strategy "${method}"`,
            stat.conceptDifficulties[conceptId],
            store
          );
        }
      }
    }

    stat.sampleSize = stat.successCount + stat.failureCount;
    stat.successRate =
      stat.sampleSize > 0
        ? Math.round((stat.successCount / stat.sampleSize) * 1000) / 1000
        : 0;
    stat.lastUpdatedAt = now;

    store.saveStrategy(stat);
    return stat;
  }

  /**
   * Recommend the best-performing learning strategy for a given source based
   * on measured outcomes (requires >= MIN_SAMPLES_FOR_PATTERN).
   */
  suggestStrategy(source: LearningSource, store: LearningStore): string {
    const candidates = store
      .getAllStrategies()
      .filter(
        (s) =>
          (s.source === source || s.sampleSize >= MIN_SAMPLES_FOR_PATTERN) &&
          s.sampleSize >= MIN_SAMPLES_FOR_PATTERN
      )
      .sort(
        (a, b) => b.successRate - a.successRate || b.sampleSize - a.sampleSize
      );

    return candidates[0]?.method ?? 'standard';
  }

  /** Identify concepts that have triggered revision requirements. */
  getDifficultConcepts(store: LearningStore): RevisionRequirement[] {
    return store.getAllRevisions().filter((r) => !r.resolved);
  }

  /**
   * Rank candidate strategies using Upper Confidence Bound (UCB1) so Krisha
   * exploits proven strategies while still exploring under-sampled ones.
   */
  rankStrategies(
    source: LearningSource,
    store: LearningStore,
    explorationC = DEFAULT_EXPLORATION_C
  ): RankedStrategy[] {
    const all = store
      .getAllStrategies()
      .filter((s) => s.source === source || s.sampleSize >= MIN_SAMPLES_FOR_PATTERN);
    const totalSamples = Math.max(
      1,
      all.reduce((acc, s) => acc + s.sampleSize, 0)
    );

    return all
      .map((s) => {
        const n = Math.max(1, s.sampleSize);
        const bonus =
          s.sampleSize === 0
            ? Number.POSITIVE_INFINITY
            : explorationC * Math.sqrt(Math.log(totalSamples + 1) / n);
        const ucbScore =
          bonus === Number.POSITIVE_INFINITY
            ? Number.MAX_SAFE_INTEGER
            : Math.round((s.successRate + bonus) * 10000) / 10000;
        return {
          method: s.method,
          source: s.source,
          successRate: s.successRate,
          sampleSize: s.sampleSize,
          ucbScore,
        };
      })
      .sort((a, b) => b.ucbScore - a.ucbScore || b.sampleSize - a.sampleSize);
  }

  /**
   * Active bandit strategy selection: explores any untried method from
   * `availableMethods` first, then picks the highest UCB1-scored method.
   */
  selectBestStrategy(
    source: LearningSource,
    store: LearningStore,
    availableMethods?: string[],
    explorationC = DEFAULT_EXPLORATION_C
  ): string {
    if (availableMethods && availableMethods.length > 0) {
      for (const method of availableMethods) {
        const id = `lstat_${hashKey(`${method}|${source}`)}`;
        const existing = store.getStrategy(id);
        if (!existing || existing.sampleSize === 0) {
          return method;
        }
      }
      const allowed = new Set(availableMethods);
      const ranked = this.rankStrategies(source, store, explorationC).filter((r) =>
        allowed.has(r.method)
      );
      return ranked[0]?.method ?? availableMethods[0];
    }

    const ranked = this.rankStrategies(source, store, explorationC);
    return ranked[0]?.method ?? 'standard';
  }

  /**
   * Wilson 95% lower confidence bound for a strategy's observed success rate.
   * Used to calibrate autonomy: low lowerBound triggers confirmation/verification.
   */
  getCalibratedConfidence(
    method: string,
    source: LearningSource,
    store: LearningStore,
    minSafeBound = 0.55
  ): CalibratedConfidence {
    const id = `lstat_${hashKey(`${method}|${source}`)}`;
    const stat = store.getStrategy(id);
    if (!stat || stat.sampleSize === 0) {
      return {
        empiricalRate: 0,
        lowerBound: 0,
        sampleSize: 0,
        shouldConfirm: true,
      };
    }

    const n = stat.sampleSize;
    const p = stat.successCount / n;
    const z = 1.96;
    const z2 = z * z;
    const denom = 1 + z2 / n;
    const center = p + z2 / (2 * n);
    const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
    const lowerBound = Math.max(
      0,
      Math.round(((center - margin) / denom) * 1000) / 1000
    );

    return {
      empiricalRate: stat.successRate,
      lowerBound,
      sampleSize: n,
      shouldConfirm: n < MIN_SAMPLES_FOR_PATTERN || lowerBound < minSafeBound,
    };
  }

  private flagRevision(
    conceptId: string,
    reason: string,
    failureCount: number,
    store: LearningStore
  ): void {
    const id = `rev_${hashKey(conceptId)}`;
    const rev: RevisionRequirement = {
      id,
      conceptId,
      reason,
      failureCount,
      priority: failureCount >= 5 ? 'high' : 'medium',
      resolved: false,
      createdAt: Date.now(),
    };
    store.saveRevision(rev);
  }
}
