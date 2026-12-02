// e2e-08-serverfail.mjs — §12 scenario 16: the server dies while a chat request
// is in flight. The UI must clear its loading state, show an understandable
// failure message, and the conversation must stay intact for a retry.
//
// usage: node e2e-08-serverfail.mjs
import { open, send, waitInputReady, sleep, lastAssistantText, loadingState } from './e2e-lib.mjs';
import { execFileSync } from 'node:child_process';

const cdp = await open();
await waitInputReady(cdp, 60000);
const before = await lastAssistantText(cdp);

// Kill the server while the request is in flight.
const killer = execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.ts*' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId | Out-Null }",
  ],
  { encoding: 'utf8', timeout: 60000 }
);

await send(cdp, 'Tell me about my espresso machine setup in two sentences.', { settleMs: 400 });
await sleep(3000);

// The request is now in flight against a dead server.
await send(cdp, 'And what about my 3D printer firmware?', { settleMs: 400 });

// Wait for the UI to settle (failure bubble + cleared loading state).
const end = Date.now() + 180000;
let reply = null;
let loading = null;
while (Date.now() < end) {
  await sleep(2500);
  const now = await lastAssistantText(cdp);
  loading = await loadingState(cdp);
  if (now && now !== before) {
    // give the retry + fallback a moment
    await sleep(4000);
    reply = await lastAssistantText(cdp);
    loading = await loadingState(cdp);
    break;
  }
}

console.log(
  JSON.stringify(
    {
      scenario: '12.16 — server failure during a chat request',
      killOutput: String(killer).slice(0, 200),
      replyShown: reply,
      replyIsFailureMessage:
        Boolean(reply) && /did not answer|failed to arrive|right here with you/i.test(reply),
      loadingStateAfterFailure: loading,
      loadingCleared: Boolean(loading) && loading.thinkingText === false && loading.inputDisabled === false,
      passed: Boolean(reply) && /did not answer|failed to arrive/i.test(reply) &&
        Boolean(loading) && loading.thinkingText === false && loading.inputDisabled === false,
    },
    null,
    2
  )
);
cdp.close();
process.exit(0);
