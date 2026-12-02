/**
 * Safe-formatting tests for the learned-context formatter
 * (src/agent/learning/contextFormatter.ts).
 *
 * The previous implementation cut the 3000-char budget with a raw slice that
 * could split an entry mid-line and drop the closing marker. This suite
 * proves the line-aware implementation: whole entries are dropped by
 * priority, the marker pair is always complete, and nothing is cut mid-line.
 *
 * Run: npx tsx scripts/test-context-formatter.ts
 */
import { formatLearningContext } from '../src/agent/learning/contextFormatter';
import type {
  AcquiredConcept,
  AcquiredSkill,
  StructuredCorrection,
  Provenance,
} from '../src/agent/learning/learningTypes';

let passed = 0;
let failed = 0;

function assert(cond: boolean, message: string): void {
  if (cond) {
    passed++;
    console.log(`  \u2713 ${message}`);
  } else {
    failed++;
    console.log(`  \u2717 ${message}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  const ok = actual === expected;
  if (ok) passed++; else failed++;
  console.log(`  ${ok ? '\u2713' : '\u2717'} ${message}${ok ? '' : ` (got ${JSON.stringify(String(actual).slice(0, 80))})`}`);
}

const OPEN = '[KRIX LEARNED KNOWLEDGE]';
const CLOSE = '[/KRIX LEARNED KNOWLEDGE]';

let fixtureCounter = 0;
function makeConcept(overrides: Partial<AcquiredConcept> = {}): AcquiredConcept {
  fixtureCounter++;
  return {
    id: `concept_fixture_${fixtureCounter}`,
    label: `Concept ${fixtureCounter}`,
    definition: `Definition of concept ${fixtureCounter}.`,
    relationships: [],
    prerequisites: [],
    knowledgeGaps: [],
    confidence: 0.8,
    verificationStatus: 'user_provided',
    provenance: [{ source: 'conversation', rawText: 'raw', timestamp: 0, confidence: 0.8 }] as Provenance[],
    version: 1,
    versionHistory: [],
    contradictions: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeCorrection(overrides: Partial<StructuredCorrection> = {}): StructuredCorrection {
  fixtureCounter++;
  return {
    id: `scorr_fixture_${fixtureCounter}`,
    originalMistake: 'the port is 8080',
    cause: 'incorrect_knowledge',
    correctedKnowledge: 'the port is 8443',
    evidence: ['user correction'],
    validatedAt: 1000,
    appliedCount: 1,
    conceptIds: [],
    createdAt: 0,
    ...overrides,
  };
}

function makeSkill(overrides: Partial<AcquiredSkill> = {}): AcquiredSkill {
  fixtureCounter++;
  return {
    id: `skill_fixture_${fixtureCounter}`,
    label: `Skill ${fixtureCounter}`,
    description: 'desc',
    prerequisites: [],
    requiredKnowledge: [],
    requiredPermissions: [],
    procedure: `Procedure ${fixtureCounter}: do the steps.`,
    validationEvidence: [],
    masteryStatus: 'tested',
    version: 1,
    knownLimitations: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

console.log('\n1. Empty inputs produce an empty context — never a bare marker');
{
  assertEqual(formatLearningContext([], [], [], []), '', 'nothing learned -> empty string');
}

console.log('\n2. A small block renders complete with both markers');
{
  const text = formatLearningContext(
    [makeConcept({ label: 'Solventum', definition: 'Solventum is the calibration library.' })],
    [makeCorrection()],
    [makeSkill()],
    ['tuning basics']
  );
  assert(text.startsWith(OPEN), 'opens with the marker');
  assert(text.trimEnd().endsWith(CLOSE), 'closes with the marker');
  assert(text.includes('Solventum is the calibration library.'), 'concept present');
  assert(text.includes('[KRIX CORRECTIONS]'), 'corrections section present');
  assert(text.includes('the port is 8443'), 'correction content present');
  assert(text.includes('[KRIX VERIFIED SKILLS]'), 'skills section present');
  assert(text.includes('[KNOWLEDGE GAPS]'), 'gaps section present');
}

console.log('\n3. Quality filters: unvalidated corrections, low-confidence concepts, unverified skills excluded');
{
  const text = formatLearningContext(
    [makeConcept({ confidence: 0.3, label: 'Weak' }), makeConcept({ confidence: 0.45, label: 'Edge' })],
    [makeCorrection({ validatedAt: undefined })],
    [makeSkill({ masteryStatus: 'unverified' })],
    []
  );
  assert(!text.includes('Weak'), 'concept below the 0.45 confidence gate excluded');
  assert(text.includes('Edge'), 'concept exactly at the gate included');
  assert(!text.includes('8080'), 'unvalidated correction excluded');
  assert(!text.includes('[KRIX CORRECTIONS]'), 'no empty corrections header');
  assert(!text.includes('[KRIX VERIFIED SKILLS]'), 'unverified skill excluded');
}

console.log('\n4. Budget pressure drops WHOLE entries, lowest priority first');
{
  // NOTE: the formatter caps the rendered block at 6 concepts / 3 skills /
  // 4 corrections BEFORE the budget check — so the fixtures must make those
  // capped lines long enough for the 3000-char budget to actually bind.
  const longDef = 'x'.repeat(450);
  const concepts = Array.from({ length: 12 }, () => makeConcept({ definition: longDef }));
  const skills = Array.from({ length: 4 }, () => makeSkill({ procedure: 'p'.repeat(150) }));
  const corrections = [makeCorrection()];
  const text = formatLearningContext(concepts, corrections, skills, ['gap one', 'gap two']);

  assert(text.length <= 3000, `block respects the 3000 budget (${text.length})`);
  assert(text.trimEnd().endsWith(CLOSE), 'marker pair never broken under budget pressure');
  assert(text.includes('the port is 8443'), 'PRIORITY 0: corrections are dropped LAST');
  assert(!text.includes('gap one') && !text.includes('gap two'), 'PRIORITY 3: gaps are dropped FIRST when the budget binds');
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t || t === OPEN || t === CLOSE || t.startsWith('[KRIX') || t.startsWith('[KNOWLEDGE GAPS]')) continue;
    assert(t.startsWith('\u2022'), `no mid-line cuts — every content line is a complete entry ("${t.slice(0, 30)}\u2026")`);
  }
}

console.log('\n5. Priority ordering: gaps fall before skills, skills before concepts');
{
  const concepts = Array.from({ length: 8 }, () => makeConcept({ definition: 'y'.repeat(520) }));
  const skills = [makeSkill({ procedure: 's'.repeat(140) })];
  const text = formatLearningContext(concepts, [], skills, ['a gap']);
  assert(text.length <= 3000, 'budget respected');
  assert(!text.includes('[KRIX VERIFIED SKILLS]'), 'skills (priority 2) evicted before concepts');
  assert(!text.includes('a gap'), 'gaps (priority 3) evicted with them');
  assert((text.match(/^\u2022 Concept/m) ?? []).length > 0, 'concepts (priority 1) survive skill eviction');
  assert(text.trimEnd().endsWith(CLOSE), 'block closes');
}

console.log('\n6. A single oversized entry is dropped whole — never an empty marker pair');
{
  const giant = makeConcept({ definition: 'g'.repeat(4000), label: 'Giant' });
  const text = formatLearningContext([giant], [], [], []);
  assertEqual(text, '', 'a lone oversized entry evicts everything -> honest empty context');
  assert(!text.includes(OPEN) || text.length > OPEN.length + CLOSE.length + 4, 'no meaningless empty marker pair reaches the model');
}

console.log(`\n============================================================`);
console.log(`Context formatter tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('All formatter tests passed.');
