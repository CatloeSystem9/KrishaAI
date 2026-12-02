// check-store.mjs — read the Learning Mechanism store from the live app origin.
import { open, readLearning, lsKeys } from './krix-lib.mjs';

const label = process.argv[2] || 'check';
const cdp = await open();
const st = await readLearning(cdp);
console.log(JSON.stringify({
  label,
  url: await cdp.evaluate('location.href'),
  learningPresent: st.present,
  counts: st.counts,
  conceptLabels: (st.concepts || []).map((c) => c.label),
  correctionCount: (st.corrections || []).length,
  lsKeys: await lsKeys(cdp),
}, null, 2));
cdp.close(); process.exit(0);
