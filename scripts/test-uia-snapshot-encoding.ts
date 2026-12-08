/**
 * UI Automation snapshot encoding test (FIX 2).
 * ---------------------------------------------------------------------------
 * The UIA snapshot is the ONLY way Krisha can read the screen locally (the
 * Calculator exposes its result as the element "Display is 2"), and it is
 * produced by a PowerShell script whose output is decoded by the host as
 * UTF-8 (server.ts).
 *
 * The defect: the default Windows PowerShell output encoding is the OEM code
 * page (437/850) whenever the process has no console - and the tray starts
 * the server in a HIDDEN window, so the worker has no console. In CP437/CP850
 * a curly quote (U+201C/U+201D) is encoded as byte 0x22, a literal double
 * quote, which terminates the JSON string early: the whole snapshot became
 * unparseable ("the UI Automation snapshot produced malformed JSON") and the
 * runner silently degraded to "no screen" instead of an honest failure.
 *
 * A second, older defect of the same kind: PowerShell 5.1 ConvertTo-Json does
 * not escape control characters, so one byte < 0x20 inside an accessible name
 * produced invalid JSON as well.
 *
 * This test runs the REAL shipped pieces (the UTF-8 setup and the
 * ConvertTo-SafeJson helper are extracted from uia-snapshot.ps1 itself, so
 * removing the fix fails this test) with a fake accessible name containing
 * curly quotes, an emoji and a control character, and checks what the host
 * would receive.
 *
 * No live server is contacted. Run: npx tsx scripts/test-uia-snapshot-encoding.ts
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SCRIPT_PATH = path.join(process.cwd(), 'src', 'agent', 'computerUseGoal', 'uia-snapshot.ps1');
const source = fs.readFileSync(SCRIPT_PATH, 'utf8');

/* ---------------- the shipped pieces (extracted from the real file) ------ */

const preludeMatch = source.match(
  /\$script:Utf8NoBom[\s\S]*?\[Console\]::OutputEncoding = \$script:Utf8NoBom/
);
assert.ok(preludeMatch, 'uia-snapshot.ps1 must set UTF-8 on the pipe (the fix)');
const PRELUDE = preludeMatch![0];

const safeJsonMatch = source.match(/^function ConvertTo-SafeJson\(\$obj\) \{.*\}$/m);
assert.ok(safeJsonMatch, 'uia-snapshot.ps1 must define ConvertTo-SafeJson (the fix)');
const SAFE_JSON = safeJsonMatch![0];

// The output line must actually USE the helper.
assert.match(
  source,
  /ConvertTo-SafeJson\s*@\{/,
  'uia-snapshot.ps1 must build its JSON with ConvertTo-SafeJson'
);

/* ------------------------------ the payload ------------------------------ */
// Built with code points so the payload survives the PowerShell STDIN
// encoding on every machine (the script is piped in as text).
const PAYLOAD = [
  "$q  = [char]0x201C",
  "$dq = [char]0x201D",
  "$ap = [char]0x2019",
  "$fire = [char]::ConvertFromUtf32(0x1F525)",
  "$bell = [char]0x07",
  "$name = $q + 'Hawk tuah' + $dq + ' and ' + $fire + ' tail' + $ap",
  "$payload = @{ title = 'Calculator'; app = 'ApplicationFrameHost'; elements = @(@{ id = ''; name = $name }, @{ id = 'CalculatorResults'; name = 'Display is 2' }); error = ''; total = 2; max = 300 }",
].join("\n");

/* --------------------- run PowerShell exactly like the host -------------- */

function runPowerShell(src: string): Promise<{ bytes: Buffer; serverText: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], {
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let serverText = '';
    // EXACTLY what server.ts does with the worker's stdout.
    p.stdout.on('data', (d: Buffer) => {
      chunks.push(d);
      serverText += String(d);
    });
    p.stderr.on('data', () => {
      /* progress noise is ignored, like the host */
    });
    p.on('error', reject);
    p.on('close', () => resolve({ bytes: Buffer.concat(chunks), serverText }));
    p.stdin.write(src);
    p.stdin.end();
  });
}

/** The host picks the last line that starts with "{" and JSON.parses it. */
function hostParse(serverText: string): { ok: boolean; error?: string; value?: any } {
  const line = serverText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .pop();
  if (!line) return { ok: false, error: 'no JSON line in the output' };
  try {
    return { ok: true, value: JSON.parse(line) };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
}

/* -------------------------------- checks -------------------------------- */

let passed = 0;
const t = async (name: string, fn: () => Promise<void> | void) => {
  try {
    await fn();
    passed++;
    console.log('  ok  ', name);
  } catch (e: any) {
    console.log('  FAIL', name, '\n      ', e.message);
    process.exitCode = 1;
  }
};

console.log('--- the fix: UTF-8 on the pipe + safe JSON ---');

await t('the shipped script still produces a snapshot the host can parse', async () => {
  // The REAL file, through the REAL worker mechanism (-Command - on stdin),
  // whatever happens to be in the foreground right now.
  const { serverText } = await runPowerShell(source);
  const parsed = hostParse(serverText);
  assert.ok(parsed.ok, `the shipped script must produce parseable JSON: ${parsed.error}`);
  assert.ok(Array.isArray(parsed.value.elements), 'the snapshot has an elements array');
});

await t('a curly-quote / emoji accessible name produces JSON the host can parse', async () => {
  const { serverText } = await runPowerShell(`${PRELUDE}\n${SAFE_JSON}\n${PAYLOAD}\nWrite-Output (ConvertTo-SafeJson $payload)\n`);
  const parsed = hostParse(serverText);
  assert.ok(parsed.ok, `the host must be able to parse the snapshot: ${parsed.error}`);
  const names: string[] = parsed.value.elements.map((e: any) => e.name);
  assert.ok(
    names.some((n) => n.includes('\u201C') && n.includes('\u201D')),
    `the curly quotes must survive intact: ${JSON.stringify(names)}`
  );
  assert.ok(
    names.some((n) => n.includes('\u{1F525}')),
    `the emoji must survive intact: ${JSON.stringify(names)}`
  );
  assert.equal(parsed.value.elements[1].id, 'CalculatorResults');
  assert.equal(parsed.value.elements[1].name, 'Display is 2');
});

await t('a control character in an accessible name cannot break the JSON', async () => {
  const withBell = PAYLOAD.replace(
    "$payload = @{",
    "$name = $name + $bell\n$payload = @{"
  );
  const { bytes, serverText } = await runPowerShell(
    `${PRELUDE}\n${SAFE_JSON}\n${withBell}\nWrite-Output (ConvertTo-SafeJson $payload)\n`
  );
  const parsed = hostParse(serverText);
  assert.ok(parsed.ok, `the snapshot must still parse: ${parsed.error}`);
  // No raw control byte (other than whitespace) may survive in the stream.
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
      assert.fail(`a raw control byte 0x${b.toString(16)} leaked into the output at ${i}`);
    }
  }
});

console.log('--- the bug it replaces (OEM code page, no console) ---');

await t('without the UTF-8 setup the OEM code page corrupts the JSON', async () => {
  // Exactly what a no-console PowerShell does by default: CP437.
  const oem = '[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding(437)';
  const { serverText } = await runPowerShell(
    `${oem}\n${SAFE_JSON}\n${PAYLOAD}\nWrite-Output (ConvertTo-SafeJson $payload)\n`
  );
  const parsed = hostParse(serverText);
  assert.equal(parsed.ok, false, 'the OEM code page must break the snapshot (this is the defect)');
  assert.match(String(parsed.error), /position|token|JSON/i, `unexpected error: ${parsed.error}`);
});

await t('the UTF-8 setup is what makes the same payload parse', async () => {
  const oem = '[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding(437)';
  const { serverText } = await runPowerShell(
    `${oem}\n${PRELUDE}\n${SAFE_JSON}\n${PAYLOAD}\nWrite-Output (ConvertTo-SafeJson $payload)\n`
  );
  const parsed = hostParse(serverText);
  assert.ok(parsed.ok, `the shipped prelude must win over the OEM default: ${parsed.error}`);
});

console.log(`\n${passed} checks passed`);
