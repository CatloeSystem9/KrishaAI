/**
 * TEMPORARY (deleted after the run): the emergency-stop check.
 *
 * A task is started on the real desktop and the safety stop is activated
 * mid-task — exactly what the Ctrl+Alt+X tray hotkey does on the server side.
 * The run must ABORT and say so, never report success and never keep going.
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

// A task that keeps acting, so there is a window in which the stop can land.
const goal = 'Open Calculator and do 1+1';

const started = Date.now();
const run = achieveGoal(goal, { driver });

// Activate the safety stop a couple of seconds in — the same server-side
// effect the Ctrl+Alt+X tray hotkey has.
const stopper = (async () => {
  await new Promise((r) => setTimeout(r, 2500));
  const res = await fetch(`${BASE}/api/safety/stop/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'emergency stop (Ctrl+Alt+X equivalent) pressed mid-task' }),
  });
  const body: any = await res.json().catch(() => null);
  console.log('stop activated ->', res.status, JSON.stringify(body?.result?.kind ?? body));
})();

const result = await run;
await stopper;

console.log('---- RESULT ----');
console.log('goal        :', result.goal);
console.log('status      :', result.status);
console.log('verified    :', result.verified);
console.log('actions     :', result.stats.actions);
console.log('elapsed ms  :', Date.now() - started);
console.log('MESSAGE     :', result.message);
console.log('reason      :', result.reason ?? '(none)');
