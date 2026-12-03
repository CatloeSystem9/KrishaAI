/**
 * TEMPORARY (deleted after the run): run the local OCR worker directly to see
 * the real failure behind "ocr_inspection_failed".
 */
import { OcrWorker } from '../src/agent/spf/visualInspection';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const { stdout } = await execFileAsync(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(process.cwd(), 'scripts', 'tmp-screen-capture.ps1')],
  { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 }
);
const b64 = stdout.trim();
console.log('image base64 length:', b64.length);

const worker = new OcrWorker();
try {
  await worker.ensureReady(20000);
  console.log('worker ready');
  const res = await worker.inspect(b64, 20000);
  console.log('inspect status:', res.status, 'lines:', Array.isArray(res.lines) ? res.lines.length : 'n/a');
  console.log('sample:', JSON.stringify(res).slice(0, 600));
} catch (err: any) {
  console.log('WORKER ERROR:', String(err?.message || err));
} finally {
  worker.kill();
}
