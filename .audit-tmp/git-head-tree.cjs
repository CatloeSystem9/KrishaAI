// git-head-tree.cjs — READ-ONLY. Read HEAD commit -> tree -> blob for given paths; compare to index + worktree.
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

function readLoose(sha) {
  const p = path.join('.git', 'objects', sha.slice(0, 2), sha.slice(2));
  if (!fs.existsSync(p)) return null;
  try {
    const raw = zlib.inflateSync(fs.readFileSync(p)).toString('utf8');
    return raw.slice(raw.indexOf('\0') + 1);
  } catch { return null; }
}

// index
const buf = fs.readFileSync('.git/index');
const count = buf.readUInt32BE(8);
let off = 12;
const index = new Map();
for (let i = 0; i < count; i++) {
  const sha = buf.slice(off + 40, off + 60).toString('hex');
  const flags = buf.readUInt16BE(off + 60);
  const nameLen = flags & 0xfff;
  const name = buf.slice(off + 62, off + 62 + nameLen).toString('utf8');
  index.set(name, sha);
  off += Math.ceil((62 + nameLen + 1) / 8) * 8;
  if (off >= buf.length) break;
}

// HEAD
let headRef = fs.readFileSync('.git/HEAD', 'utf8').trim();
if (headRef.startsWith('ref: ')) headRef = fs.readFileSync(path.join('.git', headRef.slice(5).trim()), 'utf8').trim();
const commitRaw = readLoose(headRef);
if (!commitRaw) { console.log('HEAD commit object not loose (packed) — cannot walk tree'); process.exit(0); }
const commit = commitRaw;
const treeSha = /tree ([0-9a-f]{40})/.exec(commit)[1];
const commitMsg = commit.split('\n\n').slice(1).join('\n\n').trim();

function parseTree(sha) {
  const raw = readLoose(sha);
  if (!raw) return null;
  const body = raw.slice(raw.indexOf('\0') + 1);
  const buf2 = Buffer.from(body, 'binary');
  const out = [];
  let i = 0;
  while (i < buf2.length) {
    const sp = buf2.indexOf(0x20, i);
    const mode = buf2.slice(i, sp).toString();
    const nul = buf2.indexOf(0x00, sp);
    const name = buf2.slice(sp + 1, nul).toString('utf8');
    const sha2 = buf2.slice(nul + 1, nul + 21).toString('hex');
    out.push({ mode, name, sha: sha2 });
    i = nul + 21;
  }
  return out;
}
function walk(treeSha, prefix, acc) {
  const entries = parseTree(treeSha);
  if (!entries) return null;
  for (const e of entries) {
    const full = prefix ? prefix + '/' + e.name : e.name;
    if (e.mode === '40000') { if (!walk(e.sha, full, acc)) return null; }
    else acc.set(full, e.sha);
  }
  return acc;
}
const headTree = walk(treeSha, '', new Map());
if (!headTree) { console.log('tree objects not loose (packed)'); process.exit(0); }

const targets = process.argv.slice(2);
const res = [];
for (const t of targets) {
  const headSha = headTree.get(t) || null;
  const idxSha = index.get(t) || null;
  let headBlob = headSha ? readLoose(headSha) : null;
  let wt = null;
  try { wt = fs.readFileSync(t, 'utf8'); } catch {}
  const norm = (s) => (s === null ? null : s.replace(/\r\n/g, '\n'));
  res.push({
    path: t,
    inHead: !!headSha,
    inIndex: !!idxSha,
    indexMatchesHead: headSha && idxSha ? headSha === idxSha : null,
    worktreeMatchesHeadContent: headBlob !== null && wt !== null ? norm(headBlob) === norm(wt) : null,
  });
}
console.log(JSON.stringify({ headCommit: headRef, commitMessage: commitMsg, headTree: treeSha, headTreeFiles: headTree.size, indexEntries: count, results: res }, null, 2));
