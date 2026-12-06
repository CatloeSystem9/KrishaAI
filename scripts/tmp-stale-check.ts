/**
 * TEMPORARY (deleted after the run): the STALE case.
 *
 * The display must already show "2" BEFORE the request, and the runner must
 * still clear, retype and re-verify instead of accepting what it already sees.
 */
import { achieveGoal } from '../src/agent/computerUseGoal/achieve';
import { createKrishaDriver } from '../src/agent/computerUseGoal/krishaDriver';
import { setUiaServerBaseUrl } from '../src/agent/computerUseGoal/uiaSnapshot';
import { setMouseBackendBaseUrl } from '../src/agent/computer/powerShellMouse';
import { setKeyboardBackendBaseUrl } from '../src/agent/computer/powerShellKeyboard';
import { PowerShellMouseBackend } from '../src/agent/computer/powerShellMouse';
import { PowerShellKeyboardBackend } from '../src/agent/computer/powerShellKeyboard';
import { ComputerControlService } from '../src/agent/computer/computerControl';
import { KeyboardControlService } from '../src/agent/computer/keyboardControl';

const PORT = process.env.KRISHA_PORT || '3000';
const BASE = `http://127.0.0.1:${PORT}`;
setMouseBackendBaseUrl(BASE);
setKeyboardBackendBaseUrl(BASE);
setUiaServerBaseUrl(BASE);

const mouseBackend = new PowerShellMouseBackend();
const mouse = new ComputerControlService({ backend: mouseBackend });
const keyboard = new KeyboardControlService({ backend: new PowerShellKeyboardBackend() });

const driver = createKrishaDriver({
  mouse,
  keyboard,
  capture: async () => null,
  screenBounds: async () => {
    const b = await mouseBackend.getScreenBounds();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  },
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function displayNow(): Promise<string> {
  const obs = await driver.observe();
  const hit = obs.visibleText?.split('\n').find((l) => /^Display is /i.test(l.trim()));
  return `window='${obs.activeWindow?.title ?? ''}' display='${hit ?? 'unknown'}'`;
}

// 1. Run the goal once so Calculator is in the foreground showing 2.
const first = await achieveGoal('Open Calculator and do 1+1', { driver });
console.log('first run           :', first.status, '|', first.verification?.detail ?? first.message);
for (let i = 0; i < 10; i++) {
  await sleep(400);
  if (/calculator/i.test((await driver.observe()).activeWindow?.title ?? '')) break;
}
console.log('before the request :', await displayNow());

// 2. The request.
const started = Date.now();
const result = await achieveGoal('Open Calculator and do 1+1', { driver });

console.log('---- RESULT ----');
console.log('status      :', result.status);
console.log('verified    :', result.verified);
console.log('verification:', JSON.stringify(result.verification));
console.log('modelCalls  :', result.stats.modelCalls);
console.log('actions     :', result.stats.actions);
console.log('elapsed ms  :', Date.now() - started);
console.log('MESSAGE     :', result.message);
console.log('after the request :', await displayNow());
console.log('---- TRACE ----');
for (const s of result.steps) {
  console.log(
    `  ${s.n}. ${s.kind}${s.action ? ` ${JSON.stringify(s.action)}` : ''}${s.changed !== undefined ? ` changed=${s.changed}` : ''}${
      s.expectMet !== undefined ? ` expect=${s.expectMet}` : ''
    }${s.windowAfter ? ` window="${s.windowAfter}"` : ''}${s.reason ? ` — ${s.reason}` : ''}`
  );
}
