// Debug: find which morph target accessor has the extreme y value.
import * as fs from 'node:fs';

const buf = fs.readFileSync('public/model/Krix4.vrm');
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.slice(20, 20 + jsonLen).toString('utf8'));
const binStart = 20 + jsonLen + 8;

const mesh = json.meshes[0]; // face mesh
mesh.primitives.forEach((prim: any, pi: number) => {
  const posAcc = json.accessors[prim.attributes.POSITION];
  if (posAcc.max[1] > 3 || posAcc.min[1] < -3 || posAcc.max[0] > 3 || posAcc.min[0] < -3) {
    console.log(`prim ${pi} BASE POSITION: min=[${posAcc.min.map((v: number) => v.toFixed(2))}] max=[${posAcc.max.map((v: number) => v.toFixed(2))}] count=${posAcc.count}`);
  }
  if (!prim.targets) return;
  prim.targets.forEach((target: any, ti: number) => {
    const acc = json.accessors[target.POSITION];
    if (acc.max[0] > 3 || acc.min[0] < -3 || acc.max[1] > 3 || acc.min[1] < -3 || acc.max[2] > 3 || acc.min[2] < -3) {
      console.log(`prim ${pi} target ${ti} (${mesh.extras?.targetNames?.[ti] ?? '?'}): min=[${acc.min.map((v: number) => v.toFixed(2))}] max=[${acc.max.map((v: number) => v.toFixed(2))}] count=${acc.count}`);
    }
  });
});
console.log('done');
