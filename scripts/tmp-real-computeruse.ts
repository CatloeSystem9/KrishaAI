/**
 * TEMPORARY real-machine check (deleted after the run): drive the computer-use
 * goal runner against the REAL Windows desktop through the REAL server routes
 * (UI Automation snapshot + SendInput keyboard) — no fake desktop.
 *
 * Usage: tsx scripts/tmp-real-computeruse.ts <goal> [--vision]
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

/** TEMPORARY: a real screen frame for the vision path (browser capture is the product path). */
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

const BASE = `http://127.0.0.1:${process.env.KRISHA_PORT || '3000'}`;
setMouseBackendBaseUrl(BASE);
setKeyboardBackendBaseUrl(BASE);
// Node has no document origin: the observation/vision clients need the
// absolute server URL (in the browser the relative URL resolves itself).
setUiaServerBaseUrl(BASE);
setVisionServerBaseUrl(BASE);

const goal = process.argv[2] ?? 'Open Calculator and do 1+1';
const useVision = process.argv.includes('--vision');

const mouseBackend = new PowerShellMouseBackend();
const mouse = new ComputerControlService({ backend: mouseBackend });
const keyboard = new KeyboardControlService({ backend: new PowerShellKeyboardBackend() });

const driver = createKrishaDriver({
  mouse,
  keyboard,
  // The browser capture is the product path; in Node we grab a real frame
  // with a temporary PowerShell capture so the VISION path can be exercised.
  capture: async () => (useVision ? ((await captureScreen()) as any) : null),
  screenBounds: async () => {
    const b = await mouseBackend.getScreenBounds();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  },
});

const started = Date.now();
const result = await achieveGoal(goal, {
  driver,
  visionCall: useVision ? createKrishaVisionCall() : undefined,
  requestApproval: async () => false,
});

console.log('---- RESULT ----');
console.log('goal        :', result.goal);
console.log('status      :', result.status);
console.log('verified    :', result.verified);
console.log('verification:', JSON.stringify(result.verification));
console.log('route       :', result.route, result.recipeId ?? '');
console.log('modelCalls  :', result.stats.modelCalls);
console.log('actions     :', result.stats.actions);
console.log('steps       :', result.stats.steps);
console.log('observations:', result.stats.observations);
console.log('elapsed ms  :', Date.now() - started);
console.log('MESSAGE     :', result.message);
console.log('reason      :', result.reason ?? '(none)');
console.log('---- TRACE ----');
for (const s of result.steps) {
  console.log(
    `  ${s.n}. ${s.kind}${s.action ? ` ${JSON.stringify(s.action)}` : ''}${s.changed !== undefined ? ` changed=${s.changed}` : ''}${
      s.expectMet !== undefined ? ` expect=${s.expectMet}` : ''
    }${s.windowAfter ? ` window="${s.windowAfter}"` : ''}${s.reason ? ` — ${s.reason}` : ''}${s.note ? ` — ${s.note}` : ''}`
  );
}
