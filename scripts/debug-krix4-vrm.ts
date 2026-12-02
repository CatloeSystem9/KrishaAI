// Debug: inspect raw vs normalized humanoid state + blendShape parse.
import * as fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';

const data = fs.readFileSync('public/model/Krix4.vrm');
const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

loader.parse(ab as unknown as ArrayBuffer, '', (gltf) => {
  const vrm = (gltf.userData as Record<string, unknown>).vrm as import('@pixiv/three-vrm').VRM;

  // raw head node
  const rawHead = gltf.scene.getObjectByName('head');
  if (rawHead) {
    rawHead.updateWorldMatrix(true, false);
    const p = new THREE.Vector3().setFromMatrixPosition(rawHead.matrixWorld);
    console.log('raw head world:', p.x.toFixed(3), p.y.toFixed(3), p.z.toFixed(3));
  } else {
    console.log('raw head node NOT FOUND in scene');
  }

  const normHead = vrm.humanoid?.getNormalizedBoneNode('head' as never);
  if (normHead) {
    normHead.updateWorldMatrix(true, false);
    const p = new THREE.Vector3().setFromMatrixPosition(normHead.matrixWorld);
    console.log('normalized head world:', p.x.toFixed(3), p.y.toFixed(3), p.z.toFixed(3));
    // walk up the normalized parent chain
    let n: THREE.Object3D | null = normHead;
    const chain: string[] = [];
    while (n) { chain.push(`${n.name}@(${n.position.x.toFixed(2)},${n.position.y.toFixed(2)},${n.position.z.toFixed(2)})`); n = n.parent; }
    console.log('normalized chain:', chain.join(' <- '));
  } else {
    console.log('normalized head NOT FOUND');
  }

  // expression/blendShape parse state
  const json = (gltf.parser.json as { extensions?: { VRMC_vrm?: { blendShapeMaster?: unknown } } });
  console.log('blendShapeMaster in json:', !!json.extensions?.VRMC_vrm?.blendShapeMaster);
  console.log('expressionManager:', !!vrm.expressionManager);
  console.log('expressions:', vrm.expressionManager?.expressions.map((e) => e.expressionName).join(', ') ?? '(none)');

  // hips world
  const normHips = vrm.humanoid?.getNormalizedBoneNode('hips' as never);
  if (normHips) {
    normHips.updateWorldMatrix(true, false);
    const p = new THREE.Vector3().setFromMatrixPosition(normHips.matrixWorld);
    console.log('normalized hips world:', p.x.toFixed(3), p.y.toFixed(3), p.z.toFixed(3));
  }

  process.exit(0);
}, (err) => { console.error('parse fail', err); process.exit(1); });
