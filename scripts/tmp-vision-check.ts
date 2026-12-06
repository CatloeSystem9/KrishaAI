/**
 * TEMPORARY (deleted after the run): is the local SPF OCR inspection working
 * at all on this machine? It gates EVERY cloud-vision route, so the existing
 * /api/vision/analyze is the control: if it fails the same way, the block is
 * a pre-existing machine condition and not something the goal runner caused.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const BASE = 'http://localhost:3000';

const { stdout } = await execFileAsync(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(process.cwd(), 'scripts', 'tmp-screen-capture.ps1')],
  { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 }
);
const b64 = stdout.trim();
console.log('captured bytes (base64):', b64.length);

async function post(route: string, body: unknown) {
  const res = await fetch(`${BASE}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  console.log(`${route} -> HTTP ${res.status}`);
  console.log('   ', text.slice(0, 400));
}

await post('/api/vision/analyze', { image: b64, question: 'what is on the screen?' });
await post('/api/computer/vision', { image: b64, prompt: 'reply with {"kind":"done"}' });
