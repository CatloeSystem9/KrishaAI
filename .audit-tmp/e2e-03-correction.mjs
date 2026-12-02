// e2e-03-correction.mjs — §12 scenarios 6 & 7: correct an incorrect fact through
// ordinary chat and verify a real correction record is created.
// usage: node e2e-03-correction.mjs "<correction sentence>"
import { open, newConversation, chat, store, sleep } from './e2e-lib.mjs';

const sentence =
  process.argv[2] ||
  'My espresso machine is not a Rancilio Silvia, it is a Gaggia Classic.';

const cdp = await open();
const before = await store(cdp);
const convoId = await newConversation(cdp);
const res = await chat(cdp, sentence);
await sleep(5000);
const after = await store(cdp);

const newCorrections = after.corrections.slice(before.corrections.length);
const beforeLabels = new Set(before.concepts.map((c) => c.label));
const newConcepts = after.concepts.filter((c) => !beforeLabels.has(c.label));

console.log(
  JSON.stringify(
    {
      scenario: '12.6 + 12.7 — correction through ordinary chat creates a correction record',
      sentence,
      activeConvoId: convoId,
      reply: res.reply,
      correctionsBefore: before.counts?.corrections,
      correctionsAfter: after.counts?.corrections,
      newCorrectionRecords: newCorrections,
      newConceptsFromCorrection: newConcepts,
      linkedConceptIsNotAuthoritative: newConcepts.every(
        (c) => c.verificationStatus !== 'fact' && c.verificationStatus !== 'user_provided'
      ),
      passed: newCorrections.length > 0 && Boolean(newCorrections[0].validatedAt),
    },
    null,
    2
  )
);
cdp.close();
process.exit(0);
