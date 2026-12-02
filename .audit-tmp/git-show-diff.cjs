// git-show-diff.cjs — READ-ONLY. Show added/removed lines between .git/index and worktree.
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

const buf = fs.readFileSync('.git/index');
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
    return raw.slice(raw.indexOf('\0') + 1);
  } catch { return null; }
}

for (const t of process.argv.slice(2)) {
  const sha = entries.get(t);
  const blob = sha ? readLoose(sha) : null;
  if (blob === null) { console.log(`\n### ${t}: (blob packed or untracked)`); continue; }
  const a = blob.split(/\r?\n/);
  const b = fs.readFileSync(t, 'utf8').split(/\r?\n/);
  const setA = new Map();
  a.forEach((l) => { if (!setA.has(l)) setA.set(l, []); setA.get(l).push(l); });
  const removed = [];
  const added = [];
  const aCount = new Map();
  a.forEach((l) => aCount.set(l, (aCount.get(l) || 0) + 1));
  const bCount = new Map();
  b.forEach((l) => bCount.set(l, (bCount.get(l) || 0) + 1));
  for (const [l, n] of aCount) {
    const m = bCount.get(l) || 0;
    if (n > m) removed.push(l);
  }
  for (const [l, n] of bCount) {
    const m = aCount.get(l) || 0;
    if (n > m) added.push(l);
  }
  console.log(`\n### ${t}`);
  console.log(`-- REMOVED (${removed.length}) --`);
  removed.slice(0, 60).forEach((l) => console.log('-' + l.slice(0, 200)));
  console.log(`-- ADDED (${added.length}) --`);
  added.slice(0, 80).forEach((l) => console.log('+' + l.slice(0, 200)));
}
