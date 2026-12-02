// Debug: find what contributes to the 3.01 m bbox height.
import * as fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';

const data = fs.readFileSync('public/model/Krix4.vrm');
const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

loader.parse(ab as unknown as ArrayBuffer, '', (gltf) => {
  const scene = gltf.scene;
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if ((mesh as THREE.Mesh).isMesh && mesh.geometry) {
      mesh.geometry.computeBoundingBox();
      const bb = mesh.geometry.boundingBox!;
      console.log(`mesh ${o.name}: min.y=${bb.min.y.toFixed(3)} max.y=${bb.max.y.toFixed(3)}`);
    }
  });
  const bb = new THREE.Box3().setFromObject(scene);
  console.log('scene bbox min.y:', bb.min.y.toFixed(3), 'max.y:', bb.max.y.toFixed(3));
  // find any non-mesh object with extreme positions
  scene.traverse((o) => {
    if (Math.abs(o.position.y) > 1.6) console.log(`extreme position: ${o.name || o.type} y=${o.position.y.toFixed(3)}`);
  });
  process.exit(0);
}, (err) => { console.error(err); process.exit(1); });
