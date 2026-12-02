/**
 * learning-unit.ts — deterministic, isolated checks for the repaired Learning
 * Mechanism pieces (intake classification, correction pairs, concept labels,
 * context formatting). No model calls, no server.
 *
 * Run: node_modules\.bin\tsx.cmd .audit-tmp\learning-unit.ts
 */
import { extractCorrectionPair, LearningIntake } from '../src/agent/learning/learningIntake';
import { ConceptFormation } from '../src/agent/learning/conceptFormation';
import { formatLearningContext } from '../src/agent/learning/contextFormatter';
import type {
  AcquiredConcept,
  AcquiredSkill,
  LearningCandidate,
  LearningConfig,
  StructuredCorrection,
} from '../src/agent/learning/learningTypes';

let pass = 0;
let fail = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) {
    pass++;
  } else {
    fail++;
    failures.push(`${name} :: ${JSON.stringify(detail)}`);
    console.log(`  FAIL ${name} :: ${JSON.stringify(detail)}`);
  }
}

const intake = new LearningIntake();
const formation = new ConceptFormation();

const CONFIG: LearningConfig = {
  maxQueueSize: 5,
  deduplicationWindowMs: 60_000,
  confidenceThreshold: 0.4,
  minContentLength: 15,
  maxContentLength: 1500,
} as LearningConfig;

// ---------------------------------------------------------------- corrections
console.log('\n== extractCorrectionPair ==');
const pairs: Array<[string, { mistake: string; correction: string; confident: boolean }]> = [
  [
    'My espresso machine is not a Rancilio Silvia, it is a Gaggia Classic.',
    { mistake: 'My espresso machine is a Rancilio Silvia', correction: 'My espresso machine is a Gaggia Classic', confident: true },
  ],
  [
    'The wrong coolant is water, and the correct coolant is a 50/50 ethylene glycol mix.',
    { mistake: 'coolant is water', correction: 'coolant is a 50/50 ethylene glycol mix', confident: true },
  ],
  [
    'The deployment port is 8443 not 8080.',
    { mistake: 'The deployment port is 8080', correction: 'The deployment port is 8443', confident: true },
  ],
  [
    'Instead of Redis, use Memcached for the session cache.',
    { mistake: 'use Redis', correction: 'use Memcached for the session cache', confident: true },
  ],
];
for (const [text, expected] of pairs) {
  const got = extractCorrectionPair(text);
  check(
    `pair: ${text.slice(0, 44)}`,
    got.mistake === expected.mistake && got.correction === expected.correction && got.confident === expected.confident,
    { got, expected }
  );
}

// A correction-shaped signal that cannot be split must NOT be confident.
const vague = extractCorrectionPair('Actually that is wrong.');
check('vague correction is not confident', vague.confident === false, vague);

// ------------------------------------------------------------ classification
console.log('\n== intake classification ==');
function classify(text: string) {
  const cands = intake.identifyLearningCandidates(text, 'conversation', 'sess-test', CONFIG, {});
  return cands.map((c) => ({ type: c.type, confidence: c.confidence, label: c.content.slice(0, 60) }));
}

const shouldReject: Array<[string, string]> = [
  ['What is the capital of France?', 'question'],
  ['Which port does the service use?', 'question without question mark'],
  ['I feel really sad about the project delay.', 'emotional'],
  ['I am so happy that the release shipped.', 'emotional (qualified by fact)'],
  ['If I were to switch to PostgreSQL, would that be better?', 'hypothetical'],
  ['Let us say we migrate to Kafka someday.', 'hypothetical'],
  ['Maybe I should use Redis for the cache, not sure though.', 'ambiguous'],
  ['I am not sure which database we use.', 'ambiguous'],
  ['I am using Redis for caching today only.', 'temporary'],
  ['My team stands up the new cluster tomorrow.', 'temporary'],
];
for (const [text, why] of shouldReject) {
  const res = classify(text);
  check(`reject (${why}): ${text.slice(0, 44)}`, res.length === 0, { res });
}

const shouldAccept: Array<[string, string]> = [
  ['My workshop 3D printer uses a Voron 2.4 with the Klipper firmware for all my prints.', 'explicit fact'],
  ['My solar inverter is a Fronius Primo Gen 24.', 'explicit fact'],
  ['The billing service runs on Kubernetes in the eu-west-1 region.', 'explicit fact'],
];
for (const [text, why] of shouldAccept) {
  const res = classify(text);
  check(`accept (${why}): ${text.slice(0, 44)}`, res.length === 1 && res[0].type === 'new_knowledge', { res });
}

// A correction through ordinary chat must be classified as a correction.
const corrRes = classify('My espresso machine is not a Rancilio Silvia, it is a Gaggia Classic.');
check(
  'ordinary-chat correction is routed as a correction candidate',
  corrRes.length === 1 && corrRes[0].type === 'correction',
  { corrRes }
);

// A preference is not a correction.
const prefRes = classify('I never use tabs in my editor, I always use spaces.');
check('preference is not a correction', prefRes.every((c) => c.type !== 'correction'), { prefRes });

// ------------------------------------------------------------ concept labels
console.log('\n== concept labels ==');
function label(text: string, source: LearningCandidate['source'] = 'conversation') {
  const candidate: LearningCandidate = {
    id: 'cand_test',
    type: 'new_knowledge',
    source,
    content: text,
    context: {},
    confidence: 0.7,
    sessionId: 'sess-test',
    timestamp: Date.now(),
    idempotencyKey: 'key-test',
  };
  const { concepts } = formation.extractConcepts(candidate, []);
  return concepts[0];
}

const l1 = label('My workshop 3D printer uses a Voron 2.4 with the Klipper firmware.');
check('plain fact label', l1.label === 'My workshop 3D printer', l1.label);

const l2 = label('The deployment port — the one for the public gateway — is 8443.');
check('em dash subject label has no trailing dash', !/[-–—]\s*$/.test(l2.label) && l2.label.length > 3, l2.label);
check('em dash fact is not the old garbage label', l2.label.toLowerCase() !== 'no wrong correct', l2.label);

const l3 = label('Actually, the correct telemetry endpoint is https://telemetry.internal/v2');
check('discourse marker stripped from label', !/^actually/i.test(l3.label), l3.label);

const l4 = label('My espresso machine is a Gaggia Classic', 'correction');
check('correction-sourced concept is a hypothesis, not an established fact', l4.verificationStatus === 'hypothesis', l4.verificationStatus);

const l5 = label('My workshop 3D printer uses a Voron 2.4 with the Klipper firmware.');
check('conversation fact is user_provided', l5.verificationStatus === 'user_provided', l5.verificationStatus);
check('provenance preserved', l5.provenance[0]?.rawText.startsWith('My workshop 3D printer') === true, l5.provenance);

// ------------------------------------------------------- context formatting
console.log('\n== context formatting ==');
function concept(i: number, len: number): AcquiredConcept {
  return {
    id: `concept_${i}`,
    label: `Concept number ${i}`,
    definition: 'D'.repeat(len),
    relationships: [],
    prerequisites: [],
    knowledgeGaps: [],
    confidence: 0.8,
    verificationStatus: 'user_provided',
    provenance: [{ source: 'conversation', sourceId: 's', timestamp: Date.now(), rawText: 'raw', confidence: 0.8 }],
    version: 1,
    versionHistory: [],
    contradictions: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  } as unknown as AcquiredConcept;
}

const empty = formatLearningContext([], [], [], []);
check('empty context is empty string', empty === '', JSON.stringify(empty));

const small = formatLearningContext([concept(1, 20)], [], [], []);
check('markers both present', small.includes('[KRIX LEARNED KNOWLEDGE]') && small.includes('[/KRIX LEARNED KNOWLEDGE]'), small.slice(0, 80));

const big = formatLearningContext(
  Array.from({ length: 6 }, (_, i) => concept(i, 900)),
  [],
  [],
  ['gap one', 'gap two']
);
check('budget respected (<=3000 chars)', big.length <= 3000, big.length);
check('closing marker present after truncation', big.trimEnd().endsWith('[/KRIX LEARNED KNOWLEDGE]'), big.slice(-60));
check('opening marker present after truncation', big.startsWith('[KRIX LEARNED KNOWLEDGE]'), big.slice(0, 60));

const correctionObj = {
  id: 'corr_1',
  originalMistake: 'm',
  correctedKnowledge: 'c',
  cause: 'cause',
  evidence: [],
  validatedAt: Date.now(),
  conceptIds: [],
  createdAt: Date.now(),
} as unknown as StructuredCorrection;
const withCorr = formatLearningContext([concept(1, 20)], [correctionObj], [], []);
check(
  'corrections are prioritised over concepts',
  withCorr.indexOf('Avoid "m"') < withCorr.indexOf('Concept number 1'),
  withCorr.slice(0, 200)
);

const skillObj = {
  id: 'skill_1',
  label: 'Skill label',
  procedure: 'P'.repeat(50),
  masteryStatus: 'verified',
} as unknown as AcquiredSkill;
const withSkill = formatLearningContext([], [], [skillObj], []);
check('skill entry rendered', withSkill.includes('Skill label'), withSkill.slice(0, 160));

console.log(`\nRESULT pass=${pass} fail=${fail}`);
if (fail > 0) {
  console.log('FAILURES:\n' + failures.join('\n'));
}
process.exit(fail === 0 ? 0 : 1);
