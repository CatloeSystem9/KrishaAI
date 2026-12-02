/**
 * Context Formatter — builds a compact, traceable, budget-bounded block of
 * learned concepts, validated corrections, verified skills, and knowledge gaps
 * for Agent Core reasoning.
 *
 * The block is assembled from DISCRETE entries so the 3000-character budget is
 * honoured by dropping whole lower-relevance entries instead of slicing a line
 * in half. The opening/closing marker pair is always emitted together, so the
 * model never receives a half-open instruction block.
 */
import type {
  AcquiredConcept,
  AcquiredSkill,
  StructuredCorrection,
} from './learningTypes';

const MAX_CONTEXT_CHARS = 3000;

const OPEN_MARKER = '[KRIX LEARNED KNOWLEDGE]';
const CLOSE_MARKER = '[/KRIX LEARNED KNOWLEDGE]';

interface ContextSection {
  /** Optional section header emitted before the section's lines. */
  header: string;
  lines: string[];
  /** Lower number = higher priority = dropped last when the budget is tight. */
  priority: number;
}

export function formatLearningContext(
  concepts: AcquiredConcept[],
  corrections: StructuredCorrection[],
  skills: AcquiredSkill[],
  gaps: string[] = []
): string {
  const usableConcepts = concepts.filter((c) => c.confidence >= 0.45);
  const validCorrections = corrections.filter((c) => Boolean(c.validatedAt));
  const verifiedSkills = skills.filter((s) => s.masteryStatus !== 'unverified');

  const conceptLines = usableConcepts.slice(0, 6).map((c) => {
    const source = c.provenance[0]?.source ?? 'unknown';
    const conflictNote =
      c.contradictions.some((ct) => !ct.resolved) ? ' [CONFLICT FLAGGED]' : '';
    return `• ${c.label}: ${c.definition} (status: ${c.verificationStatus}, confidence: ${c.confidence.toFixed(2)}, source: ${source})${conflictNote}`;
  });

  const correctionLines = validCorrections.slice(0, 4).map((corr) =>
    `• Avoid "${corr.originalMistake.slice(0, 90)}" → Instead: ${corr.correctedKnowledge.slice(0, 140)}`
  );

  const skillLines = verifiedSkills.slice(0, 3).map((sk) =>
    `• ${sk.label} (${sk.masteryStatus}): ${sk.procedure.slice(0, 150)}`
  );

  const gapLines =
    gaps.length > 0 ? [`[KNOWLEDGE GAPS] ${gaps.slice(0, 4).join('; ')}`] : [];

  const sections: ContextSection[] = [
    // Validated corrections are the authoritative guidance — they are dropped
    // LAST.
    { header: '[KRIX CORRECTIONS]', lines: correctionLines, priority: 0 },
    // Concepts are the learned knowledge itself.
    { header: '', lines: conceptLines, priority: 1 },
    { header: '[KRIX VERIFIED SKILLS]', lines: skillLines, priority: 2 },
    // Gaps are advisory only.
    { header: '', lines: gapLines, priority: 3 },
  ];

  if (
    sections.every((s) => s.lines.length === 0)
  ) {
    return '';
  }

  const render = (secs: ContextSection[]): string => {
    const out: string[] = [OPEN_MARKER];
    for (const s of secs) {
      if (s.lines.length === 0) continue;
      if (s.header) out.push(s.header);
      out.push(...s.lines);
    }
    out.push(CLOSE_MARKER);
    return out.join('\n');
  };

  let text = render(sections);
  if (text.length <= MAX_CONTEXT_CHARS) return text;

  // Too long: drop whole entries, lowest priority first, until it fits.
  for (;;) {
    let target: ContextSection | null = null;
    for (const s of sections) {
      if (s.lines.length === 0) continue;
      if (!target || s.priority > target.priority) target = s;
    }
    if (!target) break;
    // The last line of a section is its lowest-relevance entry.
    target.lines.pop();
    text = render(sections);
    if (text.length <= MAX_CONTEXT_CHARS) {
      // Eviction emptied every section (e.g. one lone oversized entry was
      // dropped whole): an empty marker pair would reach the model as a
      // meaningless instruction block — an empty context is the honest result.
      if (!sections.some((s) => s.lines.length > 0)) return '';
      return text;
    }
  }

  // Last resort: a single oversized entry. Cut it at a word boundary and
  // still close the block properly.
  const body = sections
    .filter((s) => s.lines.length > 0)
    .flatMap((s) => (s.header ? [s.header, ...s.lines] : s.lines))
    .join('\n');
  const budget = Math.max(0, MAX_CONTEXT_CHARS - OPEN_MARKER.length - CLOSE_MARKER.length - 2);
  if (body.length <= budget) {
    return `${OPEN_MARKER}\n${body}\n${CLOSE_MARKER}`;
  }
  let clipped = body.slice(0, budget);
  const lastSpace = clipped.lastIndexOf(' ');
  if (lastSpace > budget * 0.5) clipped = clipped.slice(0, lastSpace);
  clipped = `${clipped.trimEnd()}…`;
  return `${OPEN_MARKER}\n${clipped}\n${CLOSE_MARKER}`;
}
