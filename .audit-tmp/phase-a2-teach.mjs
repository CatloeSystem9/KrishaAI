// Phase A2 — Teach via the AGENT-DELEGATED path in the real app.
import { open, send, waitFor, readLearning, bodyText, sleep, waitInputReady } from './krix-lib.mjs';

const cdp = await open();
const net = [];
const errors = [];
cdp.on((m) => {
  if (m.method === 'Network.requestWillBeSent') {
    const r = m.params.request;
    if (r.url.includes('/api/')) net.push({ url: r.url.replace('http://127.0.0.1:3000', ''), post: r.postData || '' });
  }
  if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params?.exceptionDetails?.text || '').slice(0, 200));
});
await cdp.send('Network.enable');
await waitInputReady(cdp);
console.log('input ready');

const TEACH = 'Remember that Solventum is the calibration library used for the pressure sensor, and then tell me you noted it.';
console.log('\n=== SEND AGENT-DELEGATED TEACH ===');
console.log(JSON.stringify(await send(cdp, TEACH, { settleMs: 3000 })));

const w = await waitFor(cdp, `(() => { const r = localStorage.getItem('krisha_learning_mechanism_v1'); if (!r) return null; const c = Object.values(JSON.parse(r).concepts || {}); return c.length ? c : null; })()`, 60000);
console.log('wait for concept:', JSON.stringify(w, null, 2).slice(0, 1500));

await sleep(3000);
console.log('\n=== LEARNING STORE ===');
console.log(JSON.stringify(await readLearning(cdp), null, 2));

console.log('\n=== API CALLS ===');
console.log(JSON.stringify(net.map((n) => ({ url: n.url, postLen: n.post.length, post: n.post.slice(0, 700) })), null, 2));

console.log('\n=== UI ===');
console.log(await bodyText(cdp, 1200));
console.log('\n=== ERRORS ===');
console.log(JSON.stringify(errors.slice(-10)));
cdp.close(); process.exit(0);
