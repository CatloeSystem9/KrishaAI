// Phase A — Teach through the REAL running app (no test doubles).
import { open, send, waitFor, readLearning, lsKeys, bodyText, sleep } from './krix-lib.mjs';

const cdp = await open();
const consoleErrors = [];
const netHits = [];
cdp.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(String(m.params?.exceptionDetails?.text || '').slice(0, 200));
  }
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
    consoleErrors.push(m.params.args.map((a) => String(a.value ?? a.description ?? '')).join(' ').slice(0, 200));
  }
  if (m.method === 'Network.requestWillBeSent') {
    const r = m.params.request;
    if (r.url.includes('/api/')) netHits.push({ url: r.url.replace('http://127.0.0.1:3000', ''), post: (r.postData || '').slice(0, 400) });
  }
});
await cdp.send('Network.enable');

console.log('=== STEP 0: localStorage before any learning ===');
console.log(JSON.stringify(await lsKeys(cdp)));
console.log('learning key present:', JSON.stringify(await readLearning(cdp)));

// STEP 1: plain chat teaching statement (single clause -> inline chat path)
const TEACH_PLAIN = 'Remember that my favourite tea is oolong green tea.';
console.log('\n=== STEP 1: PLAIN CHAT teaching message ===');
console.log(JSON.stringify(await send(cdp, TEACH_PLAIN, { settleMs: 3000 })));
await sleep(6000);
let st = await readLearning(cdp);
console.log('learning after plain chat:', JSON.stringify(st, null, 2));

// STEP 2: agent-delegated teaching message (two clauses -> Agent Core path)
const TEACH_AGENT = 'Remember that Solventum is the calibration library used for the pressure sensor, and then tell me you noted it.';
console.log('\n=== STEP 2: AGENT-DELEGATED teaching message ===');
console.log(JSON.stringify(await send(cdp, TEACH_AGENT, { settleMs: 2000 })));
const w = await waitFor(cdp, `(() => { const r = localStorage.getItem('krisha_learning_mechanism_v1'); return r ? JSON.parse(r).concepts : null; })()`, 45000);
console.log('wait for concept:', JSON.stringify(w));
await sleep(4000);
st = await readLearning(cdp);
console.log('learning after agent teach:', JSON.stringify(st, null, 2));

console.log('\n=== NETWORK (api calls seen) ===');
console.log(JSON.stringify(netHits.slice(-25), null, 2));
console.log('\n=== CONSOLE ERRORS ===');
console.log(JSON.stringify(consoleErrors.slice(-20), null, 2));
console.log('\n=== VISIBLE UI TAIL ===');
console.log(await bodyText(cdp, 900));

cdp.close();
process.exit(0);
