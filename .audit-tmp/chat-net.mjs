// chat-net.mjs — observe the full network lifecycle of the app's /api/chat call.
import { open, send, sleep, waitInputReady } from './krix-lib.mjs';

const cdp = await open();
const events = [];
cdp.on((m) => {
  const u = m.params?.request?.url || m.params?.response?.url || '';
  if (!u.includes('/api/chat')) return;
  events.push({ method: m.method, at: Date.now(), status: m.params?.response?.status, errorText: m.params?.errorText, reqId: m.params?.requestId });
});
await cdp.send('Network.enable');
await waitInputReady(cdp);
console.log('input ready, sending...');
const r = await send(cdp, 'Which library do I use for pressure sensor calibration?', { settleMs: 1000 });
console.log('sent:', JSON.stringify(r));
await sleep(45000);
console.log(JSON.stringify(events, null, 2));
const ui = await cdp.evaluate(`(() => { const t = document.body.innerText; const q=[...t.matchAll(/"([^"]{5,900})"/g)].map(m=>m[1]); return { last: q[q.length-1], placeholder: (document.getElementById('main-chat-input')||{}).placeholder, quotes: q.slice(-3) }; })()`);
console.log('UI:', JSON.stringify(ui));
cdp.close(); process.exit(0);
