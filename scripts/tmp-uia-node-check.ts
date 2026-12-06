/**
 * TEMPORARY check (deleted after the live check): run the FIXED internal
 * uia-snapshot.ps1 twice through the SAME worker process and compare the
 * element counts — is the shallow tree a warm-up effect?
 */
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const path = 'src/agent/computerUseGoal/uia-snapshot.ps1';
const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');

const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});

let out = '';
let err = '';
proc.stdout.on('data', (d) => (out += String(d)));
proc.stderr.on('data', (d) => (err += String(d)));

let id = 0;
const runScript = async (label: string) => {
  const marker = `REQDONE ${++id}`;
  const started = Date.now();
  proc.stdin.write(`${raw}\nWrite-Output "${marker}"\n`);
  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      if (out.includes(marker)) {
        clearInterval(timer);
        resolve();
      }
    }, 20);
  });
  const payload = out.slice(0, out.indexOf(marker)).trim();
  out = out.slice(out.indexOf(marker) + marker.length);
  try {
    const parsed = JSON.parse(payload);
    console.log(`${label}: ms=${Date.now() - started} title=${parsed.title} total=${parsed.total} elements=${parsed.elements?.length} error=${parsed.error || '-'}`);
  } catch {
    console.log(`${label}: ms=${Date.now() - started} RAW=${payload.slice(0, 200)}`);
  }
};

await runScript('run 1 (cold worker)');
await runScript('run 2 (warm worker)');
await new Promise((r) => setTimeout(r, 1500));
await runScript('run 3 (after 1.5 s)');
console.log('stderr:', err.trim().slice(0, 300) || '(none)');
proc.kill();
