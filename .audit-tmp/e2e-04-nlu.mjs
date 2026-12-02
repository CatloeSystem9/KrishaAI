// e2e-04-nlu.mjs — §12 scenario 13: ambiguous / emotional / question / greeting /
// temporary / hypothetical statements must NOT become knowledge; one explicit
// durable fact in the same conversation MUST.
import { open, newConversation, chat, store, sleep } from './e2e-lib.mjs';

const cdp = await open();
const before = await store(cdp);
await newConversation(cdp);

// 1) One explicit, durable, user-provided fact.
const control = 'My solar inverter is a Fronius Primo Gen 24.';
const r1 = await chat(cdp, control);
await sleep(4500);
const mid = await store(cdp);

// 2) A batch of statements that must all be rejected.
const rejects = [
  'I feel really sad about the project delay.',
  'Hello there, how are you today?',
  'What is the capital of France?',
  'If I were to switch to PostgreSQL, would that be better?',
  'Maybe I should use Redis for the cache, not sure though.',
  'I am using Redis for caching today only.',
];
const r2 = await chat(cdp, rejects.join(' '));
await sleep(4500);
const after = await store(cdp);

const beforeLabels = new Set(before.concepts.map((c) => c.label));
const midLabels = new Set(mid.concepts.map((c) => c.label));
const fromControl = mid.concepts.filter((c) => !beforeLabels.has(c.label));
const fromRejects = after.concepts.filter((c) => !midLabels.has(c.label));

console.log(
  JSON.stringify(
    {
      scenario: '12.13 — ambiguous, emotional, question, greeting, temporary and hypothetical statements',
      controlSentence: control,
      rejectSentences: rejects,
      conceptsFromControl: fromControl,
      conceptsFromRejects: fromRejects,
      counts: { before: before.counts, afterControl: mid.counts, afterRejects: after.counts },
      correctionsCreated: after.counts?.corrections - before.counts?.corrections,
      passed: fromControl.length > 0 && fromRejects.length === 0,
    },
    null,
    2
  )
);
cdp.close();
process.exit(0);
