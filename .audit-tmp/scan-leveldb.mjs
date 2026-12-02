// scan-leveldb.mjs — search the Edge profile's Local Storage leveldb for a marker.
// usage: node scan-leveldb.mjs <profileRoot> <marker>
import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
const marker = process.argv[3] || 'Solventum';
const dir = path.join(root, 'Local Storage', 'leveldb');
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.endsWith('.lock')) : [];
const u16 = Buffer.from(marker, 'utf16le');
const u8 = Buffer.from(marker, 'utf8');

const found = [];
for (const f of files) {
  let buf;
  try { buf = fs.readFileSync(path.join(dir, f)); } catch { continue; }
  const at16 = buf.indexOf(u16);
  const at8 = buf.indexOf(u8);
  if (at16 >= 0 || at8 >= 0) {
    // pull a readable window around the match
    const at = at16 >= 0 ? at16 : at8;
    const enc = at16 >= 0 ? 'utf16le' : 'utf8';
    const slice = buf.subarray(Math.max(0, at - 400), Math.min(buf.length, at + 1200));
    found.push({ file: f, encoding: enc, context: slice.toString(enc).replace(/[^\x20-\x7E\u0900-\u097F\u0600-\u06FF]+/g, ' ').slice(0, 900) });
  }
}
console.log(JSON.stringify({ dir, filesScanned: files.length, marker, matches: found.length, found }, null, 2));
