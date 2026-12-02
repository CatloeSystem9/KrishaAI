// e2e-02-recall.mjs — §12 scenarios 4 & 5: retrieve the learned fact in a SEPARATE
// conversation and verify the live model applies it.
// usage: node e2e-02-recall.mjs "<question>" "<expected token>"
import { open, newConversation, chat, store, sleep } from './e2e-lib.mjs';

const question = process.argv[2] || 'Which firmware does my 3D printer use?';
const token = process.argv[3] || 'klipper';

const cdp = await open();
const before = await store(cdp);
const convoId = await newConversation(cdp);
const res = await chat(cdp, question);
await sleep(2000);
const after = await store(cdp);

const lc = res.request ? res.request.learnedContext : null;
const reply = res.reply || '';

console.log(
  JSON.stringify(
    {
      scenario: '12.4 + 12.5 — retrieve in a separate conversation, live model applies it',
      question,
      separateConvoId: convoId,
      clientSentLearnedContext: lc,
      learnedContextLen: lc ? lc.length : 0,
      learnedContextContainsFact: lc ? lc.toLowerCase().includes(token.toLowerCase()) : false,
      reply,
      replyMentionsToken: reply.toLowerCase().includes(token.toLowerCase()),
      conceptCountBefore: before.counts?.concepts,
      conceptCountAfter: after.counts?.concepts,
      passed:
        !!lc &&
        lc.toLowerCase().includes(token.toLowerCase()) &&
        reply.toLowerCase().includes(token.toLowerCase()),
    },
    null,
    2
  )
);
cdp.close();
process.exit(0);
