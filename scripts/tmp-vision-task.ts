/**
 * TEMPORARY (deleted after the run): the VISION path on a task with no built-in
 * routine. "type 5+5 in the calculator window and press enter" is not covered
 * by any recipe, so it goes through the general loop: ONE model call per step,
 * and the run may only stop on VERIFIED criteria.
 */
import { achieveGoal } from '../src/agent/computerUseGoal/achieve';
import { createKrishaDriver } from '../src/agent/computerUseGoal/krishaDriver';
import { createKrishaVisionCall } from '../src/agent/computerUseGoal/krishaVision';
import { setUiaServerBaseUrl } from '../src/agent/computerUseGoal/uiaSnapshot';
import { setVisionServerBaseUrl } from '../src/agent/computerUseGoal/krishaVision';
import { setMouseBackendBaseUrl } from '../src/agent/computer/powerShellMouse';
import { setKeyboardBackendBaseUrl } from '../src/agent/computer/powerShellKeyboard';
import { PowerShellMouseBackend } from '../src/agent/computer/powerShellMouse';
import { PowerShellKeyboardBackend } from '../src/agent/computer/powerShellKeyboard';
import { ComputerControlService } from '../src/agent/computer/computerControl';
import { KeyboardControlService } from '../src/agent/computer/keyboardControl';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const PORT = process.env.KRISHA_PORT || '3000';
const BASE = `http://127.0.0.1:${PORT}`;
setMouseBackendBaseUrl(BASE);
setKeyboardBackendBaseUrl(BASE);
setUiaServerBaseUrl(BASE);
setVisionServerBaseUrl(BASE);

let cachedFrame: { dataUrl: string; at: number } | null = null;
async function captureScreen(): Promise<{ dataUrl: string } | null> {
  const now = Date.now();
  if (cachedFrame && now - cachedFrame.at < 300) return { dataUrl: cachedFrame.dataUrl };
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(process.cwd(), 'scripts', 'tmp-screen-capture.ps1')],
      { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 }
    );
    const b64 = stdout.trim();
    if (!b64 || b64.length < 100) return null;
    cachedFrame = { dataUrl: `data:image/jpeg;base64,${b64}`, at: now };
    return { dataUrl: cachedFrame.dataUrl };
  } catch {
    return null;
  }
}

const mouseBackend = new PowerShellMouseBackend();
const mouse = new ComputerControlService({ backend: mouseBackend });
const keyboard = new KeyboardControlService({ backend: new PowerShellKeyboardBackend() });

const driver = createKrishaDriver({
  mouse,
  keyboard,
  capture: async () => ((await captureScreen()) as any),
  screenBounds: async () => {
    const b = await mouseBackend.getScreenBounds();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  },
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Put the Calculator in the foreground so the task starts from a known window.
await driver.perform({ type: 'launch', app: 'calculator' });
for (let i = 0; i < 20; i++) {
  await sleep(400);
  if (/calculator/i.test((await driver.observe()).activeWindow?.title ?? '')) break;
}
const before = await driver.observe();
console.log('before the request : window=', before.activeWindow?.title);
console.log('display            :', before.visibleText?.split('\n').find((l) => /^Display is /i.test(l.trim())));

const started = Date.now();
const result = await achieveGoal('type 5+5 in the calculator window and press enter', {
  driver,
  visionCall: createKrishaVisionCall(),
});

console.log('---- RESULT ----');
console.log('status      :', result.status);
console.log('verified    :', result.verified);
console.log('verification:', JSON.stringify(result.verification));
console.log('route       :', result.route, result.recipeId ?? '');
console.log('modelCalls  :', result.stats.modelCalls);
console.log('steps       :', result.stats.steps);
console.log('actions     :', result.stats.actions);
console.log('elapsed ms  :', Date.now() - started);
console.log('MESSAGE     :', result.message);
console.log('reason      :', result.reason ?? '(none)');
const after = await driver.observe();
console.log('after        : window=', after.activeWindow?.title);
console.log('display      :', after.visibleText?.split('\n').find((l) => /^Display is /i.test(l.trim())));
console.log('---- TRACE ----');
for (const s of result.steps) {
  console.log(
    `  ${s.n}. ${s.kind}${s.action ? ` ${JSON.stringify(s.action)}` : ''}${s.changed !== undefined ? ` changed=${s.changed}` : ''}${
      s.expectMet !== undefined ? ` expect=${s.expectMet}` : ''
    }${s.windowAfter ? ` window="${s.windowAfter}"` : ''}${s.reason ? ` — ${s.reason}` : ''}${s.note ? ` — ${s.note}` : ''}`
  );
}
