// git-diff-check.cjs — READ-ONLY. Compare working-tree files against .git/index blobs.
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

const buf = fs.readFileSync('.git/index');
if (buf.slice(0, 4).toString() !== 'DIRC') { console.log('not a git index'); process.exit(1); }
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

function readLoose(sha) {
  const p = path.join('.git', 'objects', sha.slice(0, 2), sha.slice(2));
  if (!fs.existsSync(p)) return null;
  try {
    const raw = zlib.inflateSync(fs.readFileSync(p)).toString('utf8');
    const nul = raw.indexOf('\0');
    return raw.slice(nul + 1);
  } catch { return null; }
}

const targets = process.argv.slice(2);
const out = [];
for (const t of targets) {
  const sha = entries.get(t);
  if (!sha) { out.push({ path: t, tracked: false }); continue; }
  const blob = readLoose(sha);
  let wt = null;
  try { wt = fs.readFileSync(t, 'utf8'); } catch { /* missing */ }
  if (blob === null) { out.push({ path: t, tracked: true, note: 'blob is packed (not loose) — cannot compare directly', sha }); continue; }
  out.push({
    path: t,
    tracked: true,
    modified: blob !== wt,
    indexBytes: blob.length,
    worktreeBytes: wt === null ? null : wt.length,
    sha,
  });
}
console.log(JSON.stringify({ indexEntries: count, results: out }, null, 2));
