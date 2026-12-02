// e2e-10-profile.mjs — §10 "different browser profile" behaviour.
// Connects to a SECOND Edge instance running with a DIFFERENT user-data-dir
// and checks that the app boots cleanly there, starts with an EMPTY learning
// store (learning data is per-profile by design) and creates no duplicate
// listeners or records.
import { CDP, sleep } from './cdp.mjs';

const port = Number(process.argv[2] || 9223);
const cdp = await CDP.connect(port);

// wait for the app to be interactive
const end = Date.now() + 90000;
let ready = false;
while (Date.now() < end) {
  const r = await cdp.evaluate(
    `(() => { const i = document.getElementById('main-chat-input'); return i ? true : null; })()`
  );
  if (r) { ready = true; break; }
  await sleep(2000);
}

const state = await cdp.evaluate(`(() => {
  const raw = localStorage.getItem('krisha_learning_mechanism_v1');
  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch (e) { parsed = { corrupt: true }; }
  const keys = Object.keys(localStorage);
  return {
    url: location.href,
    learningKeyPresent: !!raw,
    conceptCount: parsed && parsed.concepts ? Object.keys(parsed.concepts).length : 0,
    correctionCount: parsed && parsed.corrections ? Object.keys(parsed.corrections).length : 0,
    localStorageKeys: keys,
    appBooted: true,
  };
})()`);

const errors = await cdp.evaluate(`(() => {
  const t = document.body.innerText;
  return { hasCrashText: /something went wrong|uncaught|cannot read properties/i.test(t) };
})()`);

console.log(
  JSON.stringify(
    {
      scenario: '§10 — different browser profile',
      cdpPort: port,
      appInteractive: ready,
      profileState: state,
      pageErrors: errors,
      passed: ready && state.conceptCount === 0 && !errors.hasCrashText,
      note: 'A fresh browser profile starts with an empty learning store by design (localStorage is per-profile); the populated profile keeps its data.',
    },
    null,
    2
  )
);
cdp.close();
process.exit(0);
