// Find how VRMLoaderPlugin registers sub-plugins in three-vrm v3.
import * as fs from 'node:fs';

const src = fs.readFileSync('node_modules/@pixiv/three-vrm/lib/three-vrm.module.js', 'utf8');
const needles = ['new _VRMExpressionLoaderPlugin', 'new _VRM1LoaderPlugin', 'VRM1LoaderPlugin(', 'register(', 'plugins', 'expressionManager'];
const lines = src.split('\n');
const hits: Array<string> = [];
for (let i = 0; i < lines.length; i++) {
  for (const needle of needles) {
    if (lines[i].includes(needle)) {
      hits.push(`${i + 1}: ${lines[i].trim().slice(0, 160)}`);
      break;
    }
  }
  if (hits.length > 30) break;
}
console.log(hits.join('\n'));
