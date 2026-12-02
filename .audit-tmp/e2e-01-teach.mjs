// e2e-01-teach.mjs — §12 scenarios 1 & 2: teach a fact through ORDINARY chat and
// verify it is stored with provenance.
// usage: node e2e-01-teach.mjs "<sentence>"
import { open, newConversation, chat, store, sleep } from './e2e-lib.mjs';

const sentence =
  process.argv[2] ||
  'My workshop 3D printer uses a Voron 2.4 with the Klipper firmware for all my prints.';

const cdp = await open();
const before = await store(cdp);
const convoId = await newConversation(cdp);
const res = await chat(cdp, sentence);
await sleep(4000); // let the bounded learning queue drain
const after = await store(cdp);

const beforeLabels = new Set(before.concepts.map((c) => c.label));
const added = after.concepts.filter((c) => !beforeLabels.has(c.label));

console.log(
  JSON.stringify(
    {
      scenario: '12.1 + 12.2 — teach through ordinary chat, stored with provenance',
      sentence,
      activeConvoId: convoId,
      reply: res.reply,
      chatRequestCount: res.requestCount,
      learnedContextSentByClient: res.request ? res.request.learnedContext : null,
      countsBefore: before.counts,
      countsAfter: after.counts,
      newConcepts: added,
      newCorrections: after.corrections.length - before.corrections.length,
      passed:
        added.length > 0 &&
        added.some((c) => c.provenance.some((p) => /conversation/i.test(p.source))),
    },
    null,
    2
  )
);
cdp.close();
process.exit(0);
