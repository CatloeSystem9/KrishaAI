// e2e-09-duplicate.mjs — §12 scenario 18 (runtime half): the same teaching
// sentence must never create duplicate learning records, and re-initialising
// the app (page reload → fresh listeners) must not duplicate them either.
import { open, newConversation, chat, store, sleep } from './e2e-lib.mjs';

const sentence =
  process.argv[2] ||
  'My backup schedule is a full disk image every Sunday using restic for deduplication.';

const cdp = await open();
const before = await store(cdp);
await newConversation(cdp);

// Same sentence twice in the same conversation.
await chat(cdp, sentence);
await sleep(4000);
await chat(cdp, sentence);
await sleep(4000);
const afterTwice = await store(cdp);

// Reload the page: the whole client-side agent system (and its event
// subscriptions) is re-initialised.
await cdp.send('Page.enable');
await cdp.reload();
await sleep(12000);
const afterReload = await store(cdp);

await newConversation(cdp);
await chat(cdp, sentence);
await sleep(4000);
const afterReloadSend = await store(cdp);

const beforeLabels = new Set(before.concepts.map((c) => c.label));
const match = (s) => s.concepts.filter((c) => !beforeLabels.has(c.label));

console.log(
  JSON.stringify(
    {
      scenario: '12.18 — no duplicate learning records / no duplicate subscriptions',
      sentence,
      counts: {
        before: before.counts,
        afterSameSentenceTwice: afterTwice.counts,
        afterPageReload: afterReload.counts,
        afterReloadAndResend: afterReloadSend.counts,
      },
      newConceptsAfterTwice: match(afterTwice),
      newConceptsAfterReload: match(afterReload),
      newConceptsAfterReloadAndResend: match(afterReloadSend),
      duplicatesFound: match(afterReloadSend).length > 1,
      passed: match(afterTwice).length === 1 && match(afterReloadSend).length === 1,
    },
    null,
    2
  )
);
cdp.close();
process.exit(0);
