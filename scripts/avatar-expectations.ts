// One-shot diagnostic: map KrixAvatar3D.tsx expectations for the VRM builder.
import * as fs from 'node:fs';

const src = fs.readFileSync('src/components/KrixAvatar3D.tsx', 'utf8');
const lines = src.split('\n');

const find = (needle: string, max = 6): void => {
  const hits: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(needle)) {
      hits.push(`${i + 1}: ${lines[i].trim().slice(0, 130)}`);
      if (hits.length >= max) break;
    }
  }
  console.log(`--- ${needle} ---`);
  console.log(hits.length ? hits.join('\n') : '(none)');
};

find('rIndex1');
find('RightIndexProximal');
find('expressionManager');
find("setValue('aa'");
find("setValue('oh'");
find("setValue('blink'");
find("setValue('happy'");
find("setValue('relaxed'");
find('lipSync');
find('getNormalizedBoneNode');
find('springBone');
find('VRM_MODEL_PATH');
find('proxy');
find('rawBoneName');
