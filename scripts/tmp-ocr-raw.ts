/**
 * TEMPORARY (deleted after the run): dump the RAW OCR worker output for a
 * real screen capture, to find why the JSON round-trip breaks.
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

const worker = new OcrWorker();
await worker.ensureReady(20000);

// The boot session keeps the helper functions; run our own op that reuses them
// and prints the RAW "OUT" line so we can see exactly what breaks.
const raw: string = await (worker as any).runOp(
  (id: number) => `
$reqId = ${id}
$out = $null
try {
  $reqImg = '${b64}'
  $engine = Get-OcrEngine
  $bytes = [Convert]::FromBase64String($reqImg)
  $decoded = Get-SoftBitmaps $bytes
  $allLines = @()
  for ($i = 0; $i -lt $decoded.bitmaps.Count; $i++) {
    $bmp = $decoded.bitmaps[$i]
    $ocr = Get-OcrLines $engine $bmp $i
    $allLines += @($ocr.lines)
    try { $bmp.Dispose() } catch { }
  }
  $out = @{ status = 'ok'; width = 0; height = 0; frameCount = $decoded.frameCount; lines = $allLines }
} catch {
  $msg = ''
  if ($_.Exception -and $_.Exception.Message) { $msg = $_.Exception.Message }
  $out = @{ status = 'error'; message = $msg }
}
Write-Output ('OUT ' + ($out | ConvertTo-Json -Compress -Depth 6))
Write-Output ('REQDONE ' + $reqId)
`,
  30_000
);

worker.kill();

const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
const outLine = lines.reverse().find((l) => l.startsWith('OUT '));
console.log('raw length:', raw.length, 'lines:', lines.length);
if (!outLine) {
  console.log('NO OUT LINE. raw head:', JSON.stringify(raw.slice(0, 500)));
} else {
  const json = outLine.slice(4);
  console.log('OUT line length:', json.length);
  try {
    JSON.parse(json);
    console.log('JSON.parse OK');
  } catch (e: any) {
    console.log('JSON.parse FAILED:', e.message);
    const m = /position (\d+)/.exec(e.message);
    const pos = m ? Number(m[1]) : 0;
    console.log('around the failure:', JSON.stringify(json.slice(Math.max(0, pos - 120), pos + 120)));
    console.log('char codes:', Array.from(json.slice(Math.max(0, pos - 8), pos + 8)).map((c) => c.charCodeAt(0)));
  }
  // Non-ASCII characters in the OCR text?
  const nonAscii = [...json].filter((c) => c.charCodeAt(0) > 126);
  console.log('non-ASCII chars in the OUT line:', nonAscii.length, JSON.stringify(nonAscii.slice(0, 20)));
}
