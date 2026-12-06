/**
 * TEMPORARY (deleted after the run): run the local OCR worker directly to see
 * the real failure behind "ocr_inspection_failed", and compare a tiny image
 * with a real screen capture.
 */
import { OcrWorker } from '../src/agent/spf/visualInspection';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execFileAsync = promisify(execFile);

async function shoot(script: string): Promise<string> {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(process.cwd(), 'scripts', script)],
    { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 }
  );
  return stdout.trim();
}

const worker = new OcrWorker();
async function tryImage(label: string, b64: string) {
  try {
    await worker.ensureReady(20000);
    const res = await worker.inspect(b64, 20000);
    console.log(`${label}: status=${res.status} lines=${Array.isArray(res.lines) ? res.lines.length : 'n/a'}`);
    console.log(`   sample: ${JSON.stringify(res).slice(0, 300)}`);
  } catch (err: any) {
    console.log(`${label}: WORKER ERROR: ${String(err?.message || err)}`);
  }
}

try {
  const tiny = await shoot('tmp-tiny-image.ps1');
  console.log('tiny base64 length:', tiny.length);
  await tryImage('tiny 200x120 (no text)', tiny);
  const ascii = await shoot('tmp-ascii-image.ps1');
  console.log('ascii base64 length:', ascii.length);
  await tryImage('ascii text 400x120', ascii);
  const screen = await shoot('tmp-screen-capture.ps1');
  console.log('screen base64 length:', screen.length);
  await tryImage('screen capture', screen);
} finally {
  worker.kill();
}
