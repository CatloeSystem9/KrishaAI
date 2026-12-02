// final-chat-check.mjs — full lifecycle of a chat request in the live app (patient).
import { open, send, sleep, waitInputReady } from './krix-lib.mjs';

const cdp = await open();
let reqId = null;
const log = [];
cdp.on((m) => {
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/chat')) {
    reqId = m.params.requestId;
    log.push({ ev: 'request', at: Date.now() });
  }
  if (m.method === 'Network.responseReceived' && m.params.requestId === reqId) {
    log.push({ ev: 'response', at: Date.now(), status: m.params.response.status });
  }
  if (m.method === 'Network.loadingFinished' && m.params.requestId === reqId) {
    log.push({ ev: 'finished', at: Date.now() });
  }
  if (m.method === 'Network.loadingFailed' && m.params.requestId === reqId) {
    log.push({ ev: 'failed', at: Date.now(), error: m.params.errorText });
  }
});
await cdp.send('Network.enable');
await waitInputReady(cdp);
const q = 'Which library do I use for pressure sensor calibration?';
console.log('sending:', q);
console.log('send result:', JSON.stringify(await send(cdp, q, { settleMs: 500 })));

let body = null;
for (let i = 0; i < 30; i++) {
  await sleep(3000);
  if (log.some((e) => e.ev === 'finished' || e.ev === 'failed')) break;
}
console.log('network events:', JSON.stringify(log));
if (reqId && log.some((e) => e.ev === 'finished')) {
  try {
    const b = await cdp.send('Network.getResponseBody', { requestId: reqId });
    body = b.body;
  } catch (e) { body = 'getResponseBody failed: ' + String(e).slice(0, 100); }
}
console.log('response body:', body ? body.slice(0, 700) : '(none)');
const ui = await cdp.evaluate(`(() => { const t = document.body.innerText; return { thinking: /Thinking…|Krisha is thinking/.test(t), hasSolventum: /Solventum/i.test(t), snippet: (t.match(/"[^"]{20,600}"/g) || []).slice(-3) }; })()`);
console.log('UI:', JSON.stringify(ui, null, 2));
cdp.close(); process.exit(0);
