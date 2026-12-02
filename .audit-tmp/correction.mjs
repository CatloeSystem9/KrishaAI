// correction.mjs — teach a correction, check provenance, then retrieve & apply it.
import { open, send, waitFor, readLearning, sleep, waitInputReady } from './krix-lib.mjs';

const cdp = await open();
const chatReqs = [];
cdp.on((m) => {
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/chat')) {
    chatReqs.push(m.params.request.postData || '');
  }
});
await cdp.send('Network.enable');
await waitInputReady(cdp);

console.log('=== BEFORE ===');
const before = await readLearning(cdp);
const beforeLabels = (before.concepts || []).map((c) => c.label);
console.log(JSON.stringify({ counts: before.counts, labels: beforeLabels }, null, 2));

const CORRECTION_MSG = 'Note that the wrong gateway port was 8080 and the correct one is 8443, and then confirm the correction.';
console.log('\n=== SEND CORRECTION ===');
console.log(JSON.stringify(await send(cdp, CORRECTION_MSG, { settleMs: 3000 })));
await sleep(12000);

const after = await readLearning(cdp);
console.log('\n=== AFTER (store) ===');
console.log(JSON.stringify({
  counts: after.counts,
  newConcepts: (after.concepts || []).filter((c) => !beforeLabels.includes(c.label)),
  allConceptLabels: (after.concepts || []).map((c) => c.label),
  corrections: after.corrections,
}, null, 2));

// Now ask a DIFFERENT but relevant task and see if the correction is retrieved + applied.
const QUERY = 'Which port does the Krisha gateway use for HTTP traffic?';
console.log('\n=== SEND RETRIEVAL QUERY ===');
await send(cdp, QUERY, { settleMs: 2000 });
await sleep(16000);
const last = chatReqs[chatReqs.length - 1];
if (last) {
  const p = JSON.parse(last);
  console.log('learnedContext:\n---\n' + (p.learnedContext || '(empty)') + '\n---');
  console.log('has CORRECTIONS section:', /\[KRIX CORRECTIONS\]/.test(p.learnedContext || ''));
  console.log('mentions 8443:', /8443/.test(p.learnedContext || ''));
}
const ui = await cdp.evaluate(`(() => { const t=document.body.innerText; const q=[...t.matchAll(/"([^"]{5,900})"/g)].map(m=>m[1]); return { last: q[q.length-1], mentions8443: /8443/.test(t) }; })()`);
console.log('UI:', JSON.stringify(ui));
cdp.close(); process.exit(0);
