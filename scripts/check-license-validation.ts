// One-shot: find why three-vrm-core rejects the license URL.
import * as fs from 'node:fs';

const candidates = [
  'node_modules/@pixiv/three-vrm-core/lib/meta/VRMMetaLoaderPlugin.module.js',
  'node_modules/@pixiv/three-vrm-core/lib/meta/VRMMetaLoaderPlugin.js',
  'node_modules/@pixiv/three-vrm-core/types/meta/VRMMetaLoaderPlugin.d.ts',
];
let src: string | null = null;
for (const p of candidates) {
  try { src = fs.readFileSync(p, 'utf8'); console.log('read:', p); break; } catch { /* next */ }
}
if (src === null) {
  // scan lib for the error string
  const dir = 'node_modules/@pixiv/three-vrm-core/lib';
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = d + '/' + f.name;
      if (f.isDirectory()) stack.push(p);
      else if (f.name.endsWith('.js') || f.name.endsWith('.mjs')) {
        try {
          const c = fs.readFileSync(p, 'utf8');
          if (c.includes('is not accepted')) { src = c; console.log('found in:', p); break; }
        } catch { /* skip */ }
      }
      if (src) break;
    }
    if (src) break;
  }
}
if (src === null) { console.log('error string not found anywhere'); process.exit(0); }
const i = src.indexOf('is not accepted');
console.log('--- context ---');
console.log(src.slice(Math.max(0, i - 700), i + 250));
