// Phase B — Retrieval: does learned context reach the REAL model request?
import { open, send, waitFor, readLearning, bodyText, sleep, waitInputReady } from './krix-lib.mjs';

const cdp = await open();
const chatReqs = [];
const chatResps = [];
let bodyIdx = 0;
cdp.on(async (m) => {
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/chat')) {
    chatReqs.push({ postData: m.params.request.postData || '' });
  }
  if (m.method === 'Network.loadingFinished') {
    try {
      const b = await cdp.send('Network.getResponseBody', { requestId: m.params.requestId });
      if (b && b.body && b.body.includes('"reply"')) chatResps.push(b.body);
    } catch { /* ignore */ }
  }
});
await cdp.send('Network.enable');
await waitInputReady(cdp);

const QUERY = 'Which library do I use for pressure sensor calibration?';
console.log('=== SEND RETRIEVAL QUERY (does NOT name the concept) ===');
console.log(JSON.stringify(await send(cdp, QUERY, { settleMs: 2000 })));
await sleep(15000);

console.log('\n=== /api/chat REQUEST BODY (last) ===');
const last = chatReqs[chatReqs.length - 1];
if (!last) {
  console.log('NO /api/chat REQUEST CAPTURED');
} else {
  const parsed = JSON.parse(last.postData);
  console.log('body keys:', JSON.stringify(Object.keys(parsed)));
  console.log('learnedContext present:', 'learnedContext' in parsed);
  console.log('learnedContext value:\n---\n' + (parsed.learnedContext || '(empty)') + '\n---');
}

console.log('\n=== /api/chat RESPONSE ===');
console.log(chatResps.length ? chatResps[chatResps.length - 1].slice(0, 900) : '(none captured)');

console.log('\n=== VISIBLE REPLY ===');
console.log(await bodyText(cdp, 1000));
cdp.close(); process.exit(0);
