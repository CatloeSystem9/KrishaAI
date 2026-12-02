// pre-existing-check.mjs — determine whether a test-suite failure predates the
// repair. Swaps the ORIGINAL (git index) versions of the learning files in
// place, runs the suite, then always restores the repaired versions.
//
// usage: node pre-existing-check.mjs scripts/test-skills.ts
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const TARGETS = [
  'src/agent/learning/learningIntake.ts',
  'src/agent/learning/learningOrchestrator.ts',
  'src/agent/learning/conceptFormation.ts',
  'src/agent/learning/contextFormatter.ts',
];

const suite = process.argv[2] || 'scripts/test-skills.ts';

// ---- read the git index (blobs are loose for these paths)
const buf = readFileSync('.git/index');
const count = buf.readUInt32BE(8);
let off = 12;
const entries = new Map();
for (let i = 0; i < count; i++) {
  const sha = buf.slice(off + 40, off + 60).toString('hex');
  const flags = buf.readUInt16BE(off + 60);
  const nameLen = flags & 0xfff;
  const name = buf.slice(off + 62, off + 62 + nameLen).toString('utf8');
  entries.set(name, sha);
  off += Math.ceil((62 + nameLen + 1) / 8) * 8;
  if (off >= buf.length) break;
}
function readBlob(sha) {
  const p = path.join('.git', 'objects', sha.slice(0, 2), sha.slice(2));
  if (!existsSync(p)) return null;
  const raw = zlib.inflateSync(readFileSync(p)).toString('utf8');
  return raw.slice(raw.indexOf('\0') + 1);
}

const backupDir = '.audit-tmp/repaired-backup';
mkdirSync(backupDir, { recursive: true });
const repaired = new Map();
const originals = new Map();
for (const t of TARGETS) {
  repaired.set(t, readFileSync(t, 'utf8'));
  const blob = readBlob(entries.get(t));
  if (blob === null) {
    console.log('NO_LOOSE_BLOB ' + t);
    process.exit(2);
  }
  originals.set(t, blob);
}

function run(label) {
  let code = null;
  let tail = '';
  try {
    const out = execFileSync('node_modules\\.bin\\tsx.cmd', [suite], {
      encoding: 'utf8',
      timeout: 300000,
      shell: true,
    });
    code = 0;
    tail = out.split(/\r?\n/).filter((l) => l.trim()).slice(-4).join(' | ');
  } catch (e) {
    code = e.status ?? -1;
    tail = `${e.stdout || ''}${e.stderr || ''}`.split(/\r?\n/).filter((l) => l.trim()).slice(-4).join(' | ');
  }
  console.log(`RUN ${label} exit=${code}`);
  console.log('   ' + tail.slice(0, 600));
  return code;
}

try {
  for (const t of TARGETS) writeFileSync(t, originals.get(t), 'utf8');
  const before = run('ORIGINAL_LEARNING_FILES');
  for (const t of TARGETS) writeFileSync(t, repaired.get(t), 'utf8');
  const after = run('REPAIRED_LEARNING_FILES');
  console.log(JSON.stringify({ suite, originalExit: before, repairedExit: after, failurePredatesRepair: before !== 0 && after !== 0 }));
} finally {
  for (const t of TARGETS) writeFileSync(t, repaired.get(t), 'utf8');
  console.log('restored repaired files');
}
process.exit(0);
