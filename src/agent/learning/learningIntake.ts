/**
 * Learning Intake — deterministic local filtering and classification of
 * potential learning material.
 *
 * Reuses `detectCorrection` (memoryService.ts) and `hashKey` (routing/cache.ts).
 * Filters out chitchat, greetings, secrets, temporary output, questions,
 * emotional states, hypotheticals and ambiguous statements so Krisha does not
 * treat every conversation as something to learn.
 *
 * Everything here is LOCAL and DETERMINISTIC — no model call is ever made to
 * decide whether a user sentence is worth learning.
 */
import { detectCorrection } from '../memory/memoryService';
import { hashKey } from '../routing/cache';
import type {
  ExperienceRecord,
  LearningCandidate,
  LearningCandidateType,
  LearningConfig,
  LearningSource,
} from './learningTypes';

const SECRET_RE =
  /\b(api[_-]?key|apikey|password|passwd|secret|token|credential)s?\b\s*[:=]|\bsk-[a-z0-9]{16,}|\bghp_[A-Za-z0-9]{20,}/i;

const TEMPORARY_NOISE_RE =
  /^(?:hi|hello|hey|ok|okay|thanks|thank you|cool|nice|great|lol|haha|yes|no|bye|good morning|good night|what time is it|weather today)[\s!.?]*$/i;

/** Sentences that are questions should not be treated as learnable facts. */
const QUESTION_RE =
  /^(?:what|where|when|who|whom|whose|which|why|how|is|are|was|were|do|does|did|can|could|should|would|will|shall|may|might|have|has|had)\b.*\?$/i;

/**
 * A question that lost its question mark ("Which port does it use"). Only the
 * unambiguous interrogative + auxiliary shape qualifies, so declarative
 * sentences that merely start with a wh-word ("How I deploy is via CI") are
 * still learnable.
 */
const QUESTION_LEAD_RE =
  /^(?:what|which|who|whom|whose|where|when|why|how)\s+(?:is|are|was|were|do|does|did|can|could|should|would|will|have|has|had)\b/i;
const QUESTION_AUX_LEAD_RE =
  /^(?:is|are|do|does|did|can|could|should|would|will|have|has|had)\s+(?:my|the|our|your|his|her|their|it|this|that|there)\b/i;

/**
 * First-person emotional state. These describe HOW THE USER FEELS, not what is
 * true — they must never become durable knowledge. The lookahead keeps
 * "I am happy that X is true" learnable, because there the emotion qualifies a
 * fact instead of replacing it.
 */
const EMOTIONAL_STATE_RE =
  /\b(?:i(?:'m| am| feel| felt| was)\s+(?:so |very |really |extremely |deeply |quite |a bit )?(?:sad|happy|upset|angry|anxious|excited|scared|afraid|worried|stressed|exhausted|tired|depressed|lonely|heartbroken|devastated|grateful|nervous|overwhelmed|unhappy|miserable|elated)(?!\s+that)|my heart\s+(?:is|was|feels)\s+heavy|i\s+feel\s+(?:so |very |really |extremely )?(?:sad|happy|upset|angry|anxious|excited|scared|worried|stressed|lonely|grateful|overwhelmed))\b/i;

/** Conditional / counterfactual statements describe a scenario, not reality. */
const HYPOTHETICAL_RE =
  /\b(?:if\s+(?:i|we|you|they|he|she|it|there|the|a|an)\s+(?:were|was|had|do|did|use|migrate|move|switch|build|try|started|is|are|be|seem|appears)|were\s+(?:i|we|you)\s+to|i\s+were\s+to|i'?d\s+(?:use|move|migrate|switch|use)|suppose(?:d)?\s+(?:i|we|you)|let'?s\s+say|hypothetically|in\s+(?:a\s+hypothetical|theoretical)\s+case|imagining\s+that|assuming\s+(?:that\s+)?(?:i|we|the|all)|in\s+theory|for\s+the\s+sake\s+of\s+example)\b/i;

/** Hedged statements — the speaker is not sure, so they are not knowledge. */
const AMBIGUOUS_RE =
  /\b(?:i\s+guess|i'?m\s+not\s+sure|i\s+am\s+not\s+sure|not\s+sure|maybe|perhaps|possibly|or\s+maybe|i\s+think\s+maybe|i\s+don'?t\s+know\s+if|i\s+can'?t\s+remember|i\s+don'?t\s+remember|not\s+clear|unclear|some\s+kind\s+of)\b/i;

/** Time-boxed statements — true now, but not durable. */
const TEMPORAL_RE =
  /\b(?:right\s+now|at\s+the\s+moment|for\s+now|temporarily|today|tonight|this\s+(?:week|morning|afternoon|evening)|next\s+week|later\s+today|tomorrow|until\s+(?:tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|the\s+end\s+of\s+the\s+(?:day|week|month)))\b/i;

const FACT_RE =
  /\b(?:is|are|means|refers to|defined as|consists of|uses|enables|runs on|supports)\b/i;

const PROCEDURE_RE =
  /\b(?:step\s*\d+|first[,:\s].*\bthen\b|to\s+[a-z0-9_ ]+:\s*|you\s+(?:can|should|must)\s+(?:run|use|call|configure|set))\b/i;

const RELATIONSHIP_RE =
  /\b(?:is a (?:type|kind|subset|part) of|requires|depends on|relates to|is related to|extends|inherits from|contradicts)\b/i;

const SKILL_CHANGE_RE =
  /\b(?:instead of|update the procedure|change how you|new way to|better way to)\b/i;

const ENVIRONMENTAL_CAUSE_RE =
  /\b(?:permission|denied|network|offline|timeout|timed out|rate.?limit|429|503|econnrefused|emergency.?stop|aborted|cancelled)\b/i;

/**
 * A correction signal that unambiguously marks the speaker as correcting
 * something (not merely stating a preference such as "I never use tabs").
 */
const STRONG_CORRECTION_RE =
  /\b(?:that'?s|that\s+is|this\s+is|it'?s|you'?re)?\s*(?:wrong|incorrect|not\s+right)\b|\bactually\b|\binstead\s+of\b|\bno,?\s+(?:it'?s|that'?s|the|use|it\s+is)\b|\bnot\s+[^,.;]{2,40}?,\s*(?:it'?s|it\s+is|use|go\s+with|switch\s+to)\b|\bthe\s+correct(?:\s+one)?\s+(?:is|are)\b|\bcorrect(?:ly)?\s+(?:is|are)\b|\bmy\s+earlier\s+answer\s+was\s+wrong\b/i;

/** Leading discourse markers that carry no subject information. */
const LEADING_DISCURSE_RE =
  /^(?:(?:no|okay|ok|hey|hi|hello|actually|correction|wait|hmm|also|and|but|so|right|well|please)\b[\s,!.]*)+/i;

const CORRECTION_TAIL_RE =
  /[\s,;]*(?:and\s+then\s+.*|then\s+.*|please\s+.*|and\s+confirm.*|confirm\s+it.*|acknowledge\s+.*)$/i;

// --------------------------------------------------------------- correction pair

export interface CorrectionPair {
  /** The information that was asserted incorrectly (may equal `correction`). */
  mistake: string;
  /** The information the user says is correct. */
  correction: string;
  /** True when both sides were separated with reasonable confidence. */
  confident: boolean;
}

/**
 * Split a correction statement into the mistaken claim and the corrected
 * claim. Deterministic and bounded — no model call. When the structure is not
 * recognisable the whole statement is returned for both sides and
 * `confident` is false, so callers can refuse to create a correction record.
 */
export function extractCorrectionPair(text: string): CorrectionPair {
  const raw = String(text ?? '').trim();
  if (!raw) return { mistake: '', correction: '', confident: false };

  // Trim a trailing conversational instruction ("..., and then confirm it").
  const body = raw.replace(CORRECTION_TAIL_RE, '').trim() || raw;

  // 1) "the wrong X was A and the correct one is B"
  //    The optional comma before "and" matters, and the corrected clause may
  //    name its subject again ("the correct coolant is …") or use the generic
  //    "the correct one is …".
  const wrongCorrect = body.match(
    /\bthe\s+wrong\s+([^,.;]+?)\s+(?:is|was|were)\s+([^,.;]+?)\s*,?\s*and\s+the\s+correct(?:\s+one)?(?:\s+([^,.;]{2,40}?))?\s+(?:is|was|are)\s+([^,.;]+)/i
  );
  if (wrongCorrect) {
    const subject = (wrongCorrect[3] ?? '').trim() || wrongCorrect[1].trim();
    return {
      mistake: `${subject} is ${wrongCorrect[2].trim()}`,
      correction: `${subject} is ${wrongCorrect[4].trim()}`,
      confident: true,
    };
  }

  // 2) "the correct X is Y, not Z"
  const correctNot = body.match(
    /\b(?:the\s+)?correct\s+([^,.;]+?)\s+(?:is|are|=|:)\s+([^,.;]+?)(?:,\s*(?:not|rather\s+than)\s+([^,.;]+?))?[.!]?$/i
  );
  if (correctNot) {
    const subject = correctNot[1].trim();
    const right = correctNot[2].trim();
    const wrong = (correctNot[3] ?? '').trim();
    if (wrong) {
      return {
        mistake: `${subject} is ${wrong}`,
        correction: `${subject} is ${right}`,
        confident: true,
      };
    }
    return { mistake: `${subject} is ${right}`, correction: `${subject} is ${right}`, confident: false };
  }

  // 3) "X is not Y, it is Z" / "X is not Y but Z" / "X is not Y, it's Z"
  //    The separator alternatives are ordered so that ", it is" is consumed as
  //    a whole — otherwise the corrected value would keep the pronoun and the
  //    learned statement would read "X is it is Z".
  const notBut = body.match(
    /\b([^,.;]{3,60}?)\s+(?:is\s+not|isn'?t|not)\s+([^,.;]{2,60}?)\s*(?:,\s*(?:it\s+is|it'?s|it\s+was)\b|\bit\s+is\b|\bit'?s\b|\bit\s+was\b|\bbut\b|,)\s*(.+?)[.!]?$/i
  );
  if (notBut) {
    return {
      mistake: `${notBut[1].trim()} is ${notBut[2].trim()}`,
      correction: `${notBut[1].trim()} is ${notBut[3].trim()}`,
      confident: true,
    };
  }

  // 4) "instead of X, use Y"
  const instead = body.match(/\binstead\s+of\s+([^,.;]{2,60}?)\s*,?\s*(?:use|do|go\s+with|switch\s+to)\s+([^,.;]{2,60})[.!]?$/i);
  if (instead) {
    return {
      mistake: `use ${instead[1].trim()}`,
      correction: `use ${instead[2].trim()}`,
      confident: true,
    };
  }

  // 5) "the port is 8443 not 8080"
  const valueNot = body.match(/\b([^,.;]{3,60}?)\s+(?:is|are)\s+([^,.;]{1,40}?)\s+not\s+([^,.;]{1,40})[.!]?$/i);
  if (valueNot) {
    return {
      mistake: `${valueNot[1].trim()} is ${valueNot[3].trim()}`,
      correction: `${valueNot[1].trim()} is ${valueNot[2].trim()}`,
      confident: true,
    };
  }

  // 6) Fallback: split around the correction signal.
  const signal = body.match(STRONG_CORRECTION_RE);
  if (signal && signal.index !== undefined) {
    const before = body.slice(0, signal.index).replace(LEADING_DISCURSE_RE, '').trim();
    const after = body
      .slice(signal.index + signal[0].length)
      .replace(/^[\s,.:;—–-]+/, '')
      .replace(/^(?:actually|correctly|correct|it'?s|it\s+is|use|go\s+with|the\s+correct\s+(?:one|answer|value)\s+is)\s*/i, '')
      .trim();
    const mistake = before.length >= 4 ? before : body;
    const correction = after.length >= 4 ? after : body;
    return { mistake, correction, confident: false };
  }

  return { mistake: body, correction: body, confident: false };
}

export class LearningIntake {
  /**
   * Analyze incoming text and extract bounded, deduplicated learning candidates.
   * Returns an empty array for chitchat, temporary noise, secrets, questions,
   * emotional states, hypotheticals and ambiguous statements.
   */
  identifyLearningCandidates(
    rawText: string,
    source: LearningSource,
    sessionId: string,
    config: LearningConfig,
    context: Record<string, unknown> = {}
  ): LearningCandidate[] {
    const trimmed = String(rawText ?? '').trim();
    if (trimmed.length < 18 || trimmed.length > 4000) return [];
    if (SECRET_RE.test(trimmed)) return [];
    if (TEMPORARY_NOISE_RE.test(trimmed)) return [];
    if (this.looksLikeQuestion(trimmed)) return [];

    // Split into sentences / clauses while keeping context intact
    const segments = trimmed
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 15 && s.length <= 1500);

    const seenKeys = new Set<string>();
    const candidates: LearningCandidate[] = [];

    for (const seg of segments) {
      if (SECRET_RE.test(seg) || TEMPORARY_NOISE_RE.test(seg) || this.looksLikeQuestion(seg)) continue;

      const classified = this.classifySegment(seg, source);
      if (classified.type === 'temporary' || classified.confidence < 0.4) {
        continue;
      }

      const idempotencyKey = `lc_${hashKey(`${source}|${classified.type}|${seg.toLowerCase()}`)}`;
      if (seenKeys.has(idempotencyKey)) continue;
      seenKeys.add(idempotencyKey);

      candidates.push({
        id: `cand_${Date.now()}_${hashKey(idempotencyKey).slice(0, 8)}`,
        type: classified.type,
        source,
        content: seg,
        context: { ...context, originalLength: trimmed.length, ...(classified.extra ?? {}) },
        confidence: classified.confidence,
        sessionId,
        timestamp: Date.now(),
        idempotencyKey,
      });
    }

    // Bound to top 5 highest-confidence candidates per turn
    candidates.sort((a, b) => b.confidence - a.confidence);
    return candidates.slice(0, Math.min(5, config.maxQueueSize));
  }

  /** True when the text asks a question rather than asserting a fact. */
  private looksLikeQuestion(text: string): boolean {
    if (QUESTION_RE.test(text)) return true;
    if (QUESTION_LEAD_RE.test(text)) return true;
    if (QUESTION_AUX_LEAD_RE.test(text)) return true;
    return false;
  }

  private classifySegment(
    segment: string,
    source: LearningSource
  ): { type: LearningCandidateType; confidence: number; extra?: Record<string, unknown> } {
    // Statement QUALITY gates run first: a question-shaped, emotional,
    // hypothetical, hedged or time-boxed sentence is not knowledge, whatever
    // else it contains.
    if (EMOTIONAL_STATE_RE.test(segment)) {
      return { type: 'temporary', confidence: 0.2 };
    }
    if (HYPOTHETICAL_RE.test(segment)) {
      return { type: 'temporary', confidence: 0.2 };
    }
    if (AMBIGUOUS_RE.test(segment)) {
      return { type: 'temporary', confidence: 0.2 };
    }
    if (TEMPORAL_RE.test(segment)) {
      return { type: 'temporary', confidence: 0.2 };
    }

    if (source === 'correction') {
      const pair = extractCorrectionPair(segment);
      return {
        type: 'correction',
        confidence: 0.82,
        extra: { correctionPair: pair },
      };
    }

    // A correction needs a genuine correction signal AND a structure we can
    // split. A preference ("I never use tabs") is not a correction.
    const weakSignal = detectCorrection(segment).isCorrection;
    const strongSignal = STRONG_CORRECTION_RE.test(segment);
    if (strongSignal) {
      const pair = extractCorrectionPair(segment);
      if (weakSignal || pair.confident) {
        return {
          type: 'correction',
          confidence: 0.82,
          extra: { correctionPair: pair },
        };
      }
    }

    if (PROCEDURE_RE.test(segment)) {
      return { type: 'procedure', confidence: source === 'academy' ? 0.85 : 0.72 };
    }

    if (RELATIONSHIP_RE.test(segment)) {
      return { type: 'relationship', confidence: source === 'academy' ? 0.85 : 0.72 };
    }

    if (FACT_RE.test(segment)) {
      const base = source === 'academy' ? 0.82 : source === 'research' ? 0.7 : 0.65;
      return { type: 'new_knowledge', confidence: base };
    }

    // Academy lessons can still carry conceptual prose without "is/are"
    if (source === 'academy' && segment.length >= 25) {
      return { type: 'new_knowledge', confidence: 0.65 };
    }

    return { type: 'temporary', confidence: 0.2 };
  }

  /**
   * Convert a completed or failed task into an ExperienceRecord, classifying
   * whether a failure was environmental (permissions/network/timeout) rather
   * than a knowledge/procedure flaw.
   */
  identifyTaskOutcome(
    taskId: string,
    success: boolean,
    description: string,
    toolsUsed: string[] = [],
    errorText?: string
  ): ExperienceRecord {
    const combined = `${description} ${errorText ?? ''}`.trim();
    const environmental = !success && ENVIRONMENTAL_CAUSE_RE.test(combined);
    const cause = success
      ? 'task_succeeded'
      : environmental
        ? 'environmental_or_permission_constraint'
        : errorText || 'execution_or_knowledge_gap';

    const lessonDerived =
      !success && !environmental && combined.length >= 15
        ? `Avoid failure in "${description.slice(0, 100)}": ${errorText ?? 'verify prerequisites and inputs'}`
        : success && toolsUsed.length > 0 && description.length >= 15
          ? `Procedure for "${description.slice(0, 100)}" succeeded using ${toolsUsed.join(', ')}`
          : undefined;

    return {
      id: `exp_${Date.now()}_${hashKey(taskId).slice(0, 8)}`,
      taskId,
      outcome: success ? 'success' : 'failure',
      environmental,
      cause,
      lessonDerived,
      validated: false,
      conceptIds: [],
      toolsUsed,
      timestamp: Date.now(),
    };
  }
}
