// Inspect VRMExpressionLoaderPlugin._import conditions (three-vrm module).
import * as fs from 'node:fs';

const src = fs.readFileSync('node_modules/@pixiv/three-vrm/lib/three-vrm.module.js', 'utf8');
const marker = '_VRMExpressionLoaderPlugin = class';
const i = src.indexOf(marker);
if (i < 0) { console.log('class marker not found'); process.exit(0); }
// print the whole class body (until the next 'var _' marker)
const end = src.indexOf('\nvar _', i + 100);
const body = src.slice(i, end > i ? end : i + 6000);
console.log(body.slice(0, 5500));
