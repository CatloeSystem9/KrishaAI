/**
 * Krix4.vrm load validation — parses the generated file with the SAME
 * loader stack the avatar component uses (GLTFLoader + VRMLoaderPlugin)
 * and verifies humanoid bones, expressions, and lookAt are all present.
 *
 * Run: npx tsx scripts/validate-krix4-vrm.ts
 */
import * as fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMHumanBoneName } from '@pixiv/three-vrm';

let passed = 0;
let failed = 0;
const failures: string[] = [];
function assert(condition: boolean, label: string): void {
  if (condition) { passed++; console.log(`  [OK] ${label}`); }
  else { failed++; failures.push(label); console.error(`  [FAIL] ${label}`); }
}

const data = fs.readFileSync('public/model/Krix4.vrm');
const arrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

loader.parse(arrayBuffer as unknown as ArrayBuffer, '', (gltf) => {
  try {
    const vrm = (gltf.userData as Record<string, unknown>).vrm as import('@pixiv/three-vrm').VRM | undefined;
    assert(!!vrm, 'VRMLoaderPlugin produced a VRM instance');

    const humanoid = vrm!.humanoid;
    assert(!!humanoid, 'humanoid present');

    // every bone the component touches
    const requiredBones: Array<[string, VRMHumanBoneName]> = [
      ['hips', VRMHumanBoneName.Hips], ['spine', VRMHumanBoneName.Spine],
      ['chest', VRMHumanBoneName.Chest], ['upperChest', VRMHumanBoneName.UpperChest],
      ['neck', VRMHumanBoneName.Neck], ['head', VRMHumanBoneName.Head],
      ['leftShoulder', VRMHumanBoneName.LeftShoulder], ['rightShoulder', VRMHumanBoneName.RightShoulder],
      ['leftUpperArm', VRMHumanBoneName.LeftUpperArm], ['rightUpperArm', VRMHumanBoneName.RightUpperArm],
      ['leftLowerArm', VRMHumanBoneName.LeftLowerArm], ['rightLowerArm', VRMHumanBoneName.RightLowerArm],
      ['leftHand', VRMHumanBoneName.LeftHand], ['rightHand', VRMHumanBoneName.RightHand],
      ['leftUpperLeg', VRMHumanBoneName.LeftUpperLeg], ['rightUpperLeg', VRMHumanBoneName.RightUpperLeg],
      ['leftLowerLeg', VRMHumanBoneName.LeftLowerLeg], ['rightLowerLeg', VRMHumanBoneName.RightLowerLeg],
      ['leftFoot', VRMHumanBoneName.LeftFoot], ['rightFoot', VRMHumanBoneName.RightFoot],
      ['rightIndexProximal', VRMHumanBoneName.RightIndexProximal],
      ['rightIndexIntermediate', VRMHumanBoneName.RightIndexIntermediate],
      ['rightMiddleProximal', VRMHumanBoneName.RightMiddleProximal],
      ['rightMiddleIntermediate', VRMHumanBoneName.RightMiddleIntermediate],
      ['rightRingProximal', VRMHumanBoneName.RightRingProximal],
      ['rightRingIntermediate', VRMHumanBoneName.RightRingIntermediate],
      ['rightLittleProximal', VRMHumanBoneName.RightLittleProximal],
      ['rightLittleIntermediate', VRMHumanBoneName.RightLittleIntermediate],
      ['leftEye', VRMHumanBoneName.LeftEye], ['rightEye', VRMHumanBoneName.RightEye],
    ];
    let missing: string[] = [];
    for (const [label, bone] of requiredBones) {
      const node = humanoid.getNormalizedBoneNode(bone);
      if (!node) missing.push(label);
    }
    assert(missing.length === 0, `all ${requiredBones.length} component-required normalized bones resolve${missing.length ? ' (missing: ' + missing.join(',') + ')' : ''}`);

    // head world position sanity (eyes ~1.35 m, feet at ~0)
    const head = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Head)!;
    head.updateWorldMatrix(true, false);
    const headWorld = new THREE.Vector3().setFromMatrixPosition(head.matrixWorld);
    assert(headWorld.y > 1.2 && headWorld.y < 1.6, `head world height sane (${headWorld.y.toFixed(2)} m)`);

    // expressions the component drives
    const em = vrm!.expressionManager!;
    assert(!!em, 'expressionManager present');
    const required = ['happy', 'relaxed', 'surprised', 'sad', 'angry', 'neutral', 'aa', 'oh', 'blink', 'blinkLeft', 'blinkRight'];
    const missingExp = required.filter((name) => em.getExpressionTrackName(name) === undefined && !em.getExpression(name));
    assert(missingExp.length === 0, `all ${required.length} component expressions exist${missingExp.length ? ' (missing: ' + missingExp.join(',') + ')' : ''}`);

    // drive an expression to verify the morph pipeline
    em.setValue('aa', 1.0);
    em.update();
    const aa = em.getExpression('aa');
    assert(!!aa, "'aa' expression settable (lip sync pathway)");

    // lookAt
    assert(!!vrm!.lookAt, 'lookAt present (gaze tracking pathway)');

    // scene bounds
    const scene = vrm!.scene;
    const bbox = new THREE.Box3().setFromObject(scene);
    const height = bbox.max.y - bbox.min.y;
    assert(height > 1.2 && height < 1.7, `model height sane (${height.toFixed(2)} m)`);

    // VRMUtils.rotateVRM0 must be a no-op for VRM 1.0 (spec version >= 1)
    const meta = vrm!.meta as { metaVersion?: string };
    assert(meta?.metaVersion !== '0', 'VRM 1.0 meta (rotateVRM0 no-op safe)');

    console.log(`\nKRIX4 VALIDATION: ${passed} passed, ${failed} failed`);
    if (failed > 0) { for (const f of failures) console.error(' - ' + f); process.exit(1); }
    console.log('KRIX4 VRM VALIDATION: ALL GREEN');
    process.exit(0);
  } catch (err) {
    console.error('validation error:', err);
    process.exit(1);
  }
}, (err) => {
  console.error('PARSE FAILED:', err);
  process.exit(1);
});
