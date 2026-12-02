// capture-body.mjs — capture the app's next /api/chat request body to a file.
import { open, send, sleep, waitInputReady } from './krix-lib.mjs';
import fs from 'node:fs';

const cdp = await open();
let saved = null;
cdp.on((m) => {
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/chat') && !saved) {
    saved = m.params.request.postData || '';
    fs.writeFileSync('C:/Users/Expert/OneDrive/Documents/GitHub/Krisha-AI/.audit-tmp/chat-body.json', saved);
  }
});
await cdp.send('Network.enable');
await cdp.send('Page.enable');
await cdp.send('Page.reload', { ignoreCache: false });
await sleep(12000);
await waitInputReady(cdp);
await send(cdp, 'Which library do I use for pressure sensor calibration?', { settleMs: 1000 });
await sleep(20000);
console.log(JSON.stringify({ captured: !!saved, bytes: saved ? saved.length : 0 }));
if (saved) {
  const p = JSON.parse(saved);
  console.log('keys:', JSON.stringify(Object.keys(p)));
  console.log('identity bytes:', (p.identity || '').length);
  console.log('learnedContext bytes:', (p.learnedContext || '').length);
  console.log('messages:', (p.messages || []).length, 'memories:', (p.memories || []).length);
  console.log('userLocation:', JSON.stringify(p.userLocation || null));
  console.log('useMapsGrounding:', p.useMapsGrounding, 'isExplicitLocationQuery:', p.isExplicitLocationQuery, 'wantsToOpenMaps:', p.wantsToOpenMaps);
}
cdp.close(); process.exit(0);
