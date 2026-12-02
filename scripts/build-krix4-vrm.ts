/**
 * Krix4.vrm builder — generates a VRM 1.0 model file programmatically.
 *
 * Everything is authored from code: skeleton, skinned geometry, materials,
 * expression morph targets, and the VRMC_vrm 1.0 extension. The output is a
 * binary glTF (.glb) written to public/model/Krix4.vrm — a procedural,
 * chibi-style fallback avatar loadable by KrixAvatar3D.tsx when Krix3.vrm
 * is unavailable.
 *
 * Compatibility contract (derived from KrixAvatar3D.tsx):
 *  - VRM 1.0, model faces +Z, T-pose, ~1.45 m tall (eyes at ~1.35).
 *  - Humanoid bones used by the component: hips..head, arms, right finger
 *    chains (RightIndexProximal..RightLittleIntermediate for thumbs_up),
 *    legs, plus leftEye/rightEye for the lookAt applier.
 *  - Expressions: happy, relaxed, surprised, sad, angry, neutral, aa, oh,
 *    blink, blinkLeft, blinkRight (lip sync drives 'aa').
 *  - No textures, no spring bones, no MToon — plain PBR materials.
 *
 * Run: npx tsx scripts/build-krix4-vrm.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

// ── vec3 helpers ───────────────────────────────────────────────────────────────
type V3 = [number, number, number];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

// ── geometry primitives ────────────────────────────────────────────────────────
interface Geom { pos: number[]; idx: number[]; }

function sphereGeom(c: V3, r: V3, segU: number, segV: number, thetaStart = 0, thetaLen = Math.PI): Geom {
  const pos: number[] = []; const idx: number[] = [];
  for (let y = 0; y <= segV; y++) {
    const tv = thetaStart + (thetaLen * y) / segV;
    for (let u = 0; u <= segU; u++) {
      const tu = (Math.PI * 2 * u) / segU;
      pos.push(c[0] + r[0] * Math.sin(tv) * Math.cos(tu), c[1] + r[1] * Math.cos(tv), c[2] + r[2] * Math.sin(tv) * Math.sin(tu));
    }
  }
  for (let y = 0; y < segV; y++) {
    for (let u = 0; u < segU; u++) {
      const a = y * (segU + 1) + u, b = a + segU + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return { pos, idx };
}

function cylinderY(c: V3, radius: number, height: number, segU = 10): Geom {
  const pos: number[] = []; const idx: number[] = [];
  const half = height / 2;
  for (let u = 0; u <= segU; u++) {
    const tu = (Math.PI * 2 * u) / segU;
    const px = Math.cos(tu), pz = Math.sin(tu);
    pos.push(c[0] + radius * px, c[1] + half, c[2] + radius * pz);
    pos.push(c[0] + radius * px, c[1] - half, c[2] + radius * pz);
  }
  for (let u = 0; u < segU; u++) {
    const a = u * 2;
    idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  return { pos, idx };
}

function capsuleY(c: V3, radius: number, height: number, segU = 10, segV = 8): Geom {
  const half = height / 2 - radius;
  const top = sphereGeom([c[0], c[1] + half, c[2]], [radius, radius, radius], segU, Math.ceil(segV / 2), 0, Math.PI / 2);
  const bot = sphereGeom([c[0], c[1] - half, c[2]], [radius, radius, radius], segU, Math.ceil(segV / 2), Math.PI / 2, Math.PI / 2);
  const cyl = cylinderY(c, radius, half * 2, segU);
  return mergeGeoms([top, bot, cyl]);
}

function capsuleX(x0: number, x1: number, y: number, z: number, radius: number, segU = 8, segV = 6): Geom {
  const dir = Math.sign(x1 - x0) || 1;
  const mid = (x0 + x1) / 2;
  const half = Math.abs(x1 - x0) / 2 - radius;
  const a = sphereGeom([mid, y, z], [half, radius, radius], segU, segV);
  const b = sphereGeom([dir > 0 ? x1 - radius : x0 + radius, y, z], [radius, radius, radius], segU, Math.ceil(segV / 2), 0, Math.PI / 2);
  const c = sphereGeom([dir > 0 ? x0 + radius : x1 - radius, y, z], [radius, radius, radius], segU, Math.ceil(segV / 2), Math.PI / 2, Math.PI / 2);
  return mergeGeoms([a, b, c]);
}

function latheY(profile: Array<[number, number]>, cx: number, cz: number, segU = 12): Geom {
  const pos: number[] = []; const idx: number[] = [];
  for (let p = 0; p < profile.length; p++) {
    for (let u = 0; u <= segU; u++) {
      const tu = (Math.PI * 2 * u) / segU;
      pos.push(cx + profile[p][1] * Math.cos(tu), profile[p][0], cz + profile[p][1] * Math.sin(tu));
    }
  }
  for (let p = 0; p < profile.length - 1; p++) {
    for (let u = 0; u < segU; u++) {
      const a = p * (segU + 1) + u, b = a + segU + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return { pos, idx };
}

function taperedLock(top: V3, tip: V3, r0: number, r1: number, segs: number, segU: number, squashZ = 1): Geom {
  const pos: number[] = []; const idx: number[] = [];
  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    const c = add(top, sub(tip, top).map((d) => d * t) as V3);
    const r = r0 + (r1 - r0) * t;
    for (let u = 0; u <= segU; u++) {
      const tu = (Math.PI * 2 * u) / segU;
      pos.push(c[0] + r * Math.cos(tu), c[1], c[2] + r * Math.sin(tu) * squashZ);
    }
  }
  for (let s = 0; s < segs; s++) {
    for (let u = 0; u < segU; u++) {
      const a = s * (segU + 1) + u, b = a + segU + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return { pos, idx };
}

function mergeGeoms(parts: Geom[]): Geom {
  const pos: number[] = []; const idx: number[] = [];
  let offset = 0;
  for (const p of parts) {
    for (const vv of p.pos) pos.push(vv);
    for (const i of p.idx) idx.push(i + offset);
    offset += p.pos.length / 3;
  }
  return { pos, idx };
}

function computeNormals(pos: number[], idx: number[]): number[] {
  const n = new Array<number>(pos.length).fill(0);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    n[a] += nx; n[a + 1] += ny; n[a + 2] += nz;
    n[b] += nx; n[b + 1] += ny; n[b + 2] += nz;
    n[c] += nx; n[c + 1] += ny; n[c + 2] += nz;
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
  }
  return n;
}

// ── mesh builder ───────────────────────────────────────────────────────────────
class SubMesh {
  pos: number[] = []; idx: number[] = [];
  joints: number[][] = []; weights: number[][] = []; tags: string[] = [];
  constructor(public readonly material: number) {}
  vertexCount(): number { return this.pos.length / 3; }
  add(geom: Geom, joint: number, tag: string): void {
    const base = this.vertexCount();
    for (let i = 0; i < geom.pos.length; i += 3) {
      this.pos.push(geom.pos[i], geom.pos[i + 1], geom.pos[i + 2]);
      this.joints.push([joint, 0, 0, 0]);
      this.weights.push([1, 0, 0, 0]);
      this.tags.push(tag);
    }
    for (const i of geom.idx) this.idx.push(i + base);
  }
}

class MeshData {
  readonly primitives: SubMesh[] = [];
  readonly morphs: Array<{ name: string; targets: number[][][] }> = []; // per primitive: per vertex [dx,dy,dz]
  prim(material: number): SubMesh { const s = new SubMesh(material); this.primitives.push(s); return s; }
  vertexCount(): number { return this.primitives.reduce((a, p) => a + p.vertexCount(), 0); }
  /** Morph target: callback returns the NEW world position or null (unchanged). */
  addMorph(name: string, apply: (p: V3, tag: string) => V3 | null): void {
    const targets = this.primitives.map((prim) => {
      const t: number[][] = [];
      for (let i = 0; i < prim.pos.length; i += 3) {
        const cur: V3 = [prim.pos[i], prim.pos[i + 1], prim.pos[i + 2]];
        const next = apply(cur, prim.tags[i / 3]);
        t.push(next ? [next[0] - cur[0], next[1] - cur[1], next[2] - cur[2]] : [0, 0, 0]);
      }
      return t;
    });
    this.morphs.push({ name, targets });
  }
}

// ── skeleton definition ────────────────────────────────────────────────────────
const HC: V3 = [0, 1.30, 0.015]; // head center
const boneDefs: Array<{ name: string; parent: string | null; pos: V3 }> = [
  { name: 'hips', parent: null, pos: [0, 0.70, 0] },
  { name: 'spine', parent: 'hips', pos: [0, 0.80, 0] },
  { name: 'chest', parent: 'spine', pos: [0, 0.90, 0] },
  { name: 'upperChest', parent: 'chest', pos: [0, 1.00, 0] },
  { name: 'neck', parent: 'upperChest', pos: [0, 1.15, 0] },
  { name: 'head', parent: 'neck', pos: [0, 1.21, 0] },
  { name: 'leftEye', parent: 'head', pos: [-0.072, 1.352, 0.12] },
  { name: 'rightEye', parent: 'head', pos: [0.072, 1.352, 0.12] },
  { name: 'leftShoulder', parent: 'upperChest', pos: [-0.07, 1.11, 0] },
  { name: 'leftUpperArm', parent: 'leftShoulder', pos: [-0.16, 1.10, 0] },
  { name: 'leftLowerArm', parent: 'leftUpperArm', pos: [-0.36, 1.10, 0] },
  { name: 'leftHand', parent: 'leftLowerArm', pos: [-0.54, 1.10, 0] },
  { name: 'rightShoulder', parent: 'upperChest', pos: [0.07, 1.11, 0] },
  { name: 'rightUpperArm', parent: 'rightShoulder', pos: [0.16, 1.10, 0] },
  { name: 'rightLowerArm', parent: 'rightUpperArm', pos: [0.36, 1.10, 0] },
  { name: 'rightHand', parent: 'rightLowerArm', pos: [0.54, 1.10, 0] },
  { name: 'rightIndexProximal', parent: 'rightHand', pos: [0.605, 1.086, 0.024] },
  { name: 'rightIndexIntermediate', parent: 'rightIndexProximal', pos: [0.648, 1.084, 0.028] },
  { name: 'rightMiddleProximal', parent: 'rightHand', pos: [0.608, 1.076, 0.006] },
  { name: 'rightMiddleIntermediate', parent: 'rightMiddleProximal', pos: [0.652, 1.074, 0.008] },
  { name: 'rightRingProximal', parent: 'rightHand', pos: [0.604, 1.068, -0.012] },
  { name: 'rightRingIntermediate', parent: 'rightRingProximal', pos: [0.646, 1.066, -0.016] },
  { name: 'rightLittleProximal', parent: 'rightHand', pos: [0.598, 1.062, -0.029] },
  { name: 'rightLittleIntermediate', parent: 'rightLittleProximal', pos: [0.636, 1.060, -0.033] },
  { name: 'leftUpperLeg', parent: 'hips', pos: [-0.09, 0.62, 0] },
  { name: 'leftLowerLeg', parent: 'leftUpperLeg', pos: [-0.09, 0.34, 0] },
  { name: 'leftFoot', parent: 'leftLowerLeg', pos: [-0.09, 0.075, 0] },
  { name: 'leftToes', parent: 'leftFoot', pos: [-0.09, 0.03, 0.055] },
  { name: 'rightUpperLeg', parent: 'hips', pos: [0.09, 0.62, 0] },
  { name: 'rightLowerLeg', parent: 'rightUpperLeg', pos: [0.09, 0.34, 0] },
  { name: 'rightFoot', parent: 'rightLowerLeg', pos: [0.09, 0.075, 0] },
  { name: 'rightToes', parent: 'rightFoot', pos: [0.09, 0.03, 0.055] },
];
const JOINT: Record<string, number> = {};
boneDefs.forEach((b, i) => { JOINT[b.name] = i; });

// ── materials ──────────────────────────────────────────────────────────────────
const MAT_SKIN = 0, MAT_HAIR = 1, MAT_OUTFIT = 2, MAT_ACCENT = 3, MAT_DARK = 4, MAT_IRIS = 5, MAT_MOUTH = 6, MAT_BOOTS = 7;
const materials = [
  { name: 'skin', baseColorFactor: [0.99, 0.92, 0.87, 1], roughnessFactor: 0.85 },
  { name: 'hair', baseColorFactor: [0.56, 0.48, 0.86, 1], roughnessFactor: 0.65 },
  { name: 'outfit', baseColorFactor: [0.97, 0.96, 0.99, 1], roughnessFactor: 0.8 },
  { name: 'accent', baseColorFactor: [0.95, 0.62, 0.72, 1], roughnessFactor: 0.8 },
  { name: 'dark', baseColorFactor: [0.13, 0.12, 0.17, 1], roughnessFactor: 0.4 },
  { name: 'iris', baseColorFactor: [0.28, 0.56, 0.76, 1], roughnessFactor: 0.3 },
  { name: 'mouth', baseColorFactor: [0.72, 0.33, 0.38, 1], roughnessFactor: 0.7 },
  { name: 'boots', baseColorFactor: [0.30, 0.28, 0.42, 1], roughnessFactor: 0.7 },
];

// ── FACE mesh (expression morph targets) ───────────────────────────────────────
const face = new MeshData();
{
  face.prim(MAT_SKIN).add(sphereGeom(HC, [0.185, 0.20, 0.175], 28, 20), JOINT.head, 'skin');
  const eyesDark = face.prim(MAT_DARK);
  const iris = face.prim(MAT_IRIS);
  for (const side of [-1, 1]) {
    const ec: V3 = [side * 0.075, HC[1] + 0.045, 0.152];
    eyesDark.add(sphereGeom(ec, [0.036, 0.048, 0.010], 12, 8), JOINT.head, 'eye');
    iris.add(sphereGeom([ec[0], ec[1] - 0.002, ec[2] + 0.007], [0.022, 0.032, 0.006], 10, 6), JOINT.head, 'eye');
  }
  const brows = face.prim(MAT_DARK);
  brows.add(capsuleX(-0.112, -0.038, HC[1] + 0.098, 0.142, 0.008), JOINT.head, 'brow');
  brows.add(capsuleX(0.038, 0.112, HC[1] + 0.098, 0.142, 0.008), JOINT.head, 'brow');
  face.prim(MAT_MOUTH).add(sphereGeom([0, HC[1] - 0.062, 0.135], [0.026, 0.016, 0.008], 12, 6), JOINT.head, 'mouth');
}

const HCY = HC[1], HCZ = HC[2];
const inBox = (p: V3, x0: number, x1: number, y0: number, y1: number, z0: number): boolean => {
  const hx = p[0], hy = p[1] - HCY, hz = p[2] - HCZ;
  return hx >= x0 && hx <= x1 && hy >= y0 && hy <= y1 && hz >= z0;
};
const toward = (p: V3, c: V3, s: number): V3 => [c[0] + (p[0] - c[0]) * s, c[1] + (p[1] - c[1]) * s, c[2] + (p[2] - c[2]) * s];
const shifted = (p: V3, dx: number, dy: number, dz: number): V3 => [p[0] + dx, p[1] + dy, p[2] + dz];
const EYE_L: V3 = [-0.075, HCY + 0.045, 0.152];
const EYE_R: V3 = [0.075, HCY + 0.045, 0.152];
const MOUTH: V3 = [0, HCY - 0.062, 0.135];
const isEyeZone = (p: V3, side: number): boolean => side < 0 ? inBox(p, -0.115, -0.030, 0.005, 0.095, 0.10) : inBox(p, 0.030, 0.115, 0.005, 0.095, 0.10);
const isMouthZone = (p: V3): boolean => inBox(p, -0.05, 0.05, -0.09, -0.02, 0.10);
const isBrowZone = (p: V3, side: number): boolean => side < 0 ? inBox(p, -0.115, -0.038, 0.085, 0.130, 0.10) : inBox(p, 0.038, 0.115, 0.085, 0.130, 0.10);
const isCheek = (p: V3): boolean => inBox(p, -0.15, 0.15, -0.06, -0.005, 0.10) && Math.abs(p[0]) > 0.05;
const isJaw = (p: V3): boolean => inBox(p, -0.12, 0.12, -0.20, -0.05, HCZ + 0.005);

face.addMorph('blink', (p) => {
  if (isEyeZone(p, -1)) return toward(p, EYE_L, p[1] > EYE_L[1] ? 0.10 : 0.30);
  if (isEyeZone(p, 1)) return toward(p, EYE_R, p[1] > EYE_R[1] ? 0.10 : 0.30);
  if (inBox(p, -0.115, 0.115, 0.055, 0.090, 0.10)) return shifted(p, 0, -0.016, 0.004);
  return null;
});
face.addMorph('blinkLeft', (p) => {
  if (isEyeZone(p, -1)) return toward(p, EYE_L, p[1] > EYE_L[1] ? 0.10 : 0.30);
  if (inBox(p, -0.115, -0.030, 0.055, 0.090, 0.10)) return shifted(p, 0, -0.016, 0.004);
  return null;
});
face.addMorph('blinkRight', (p) => {
  if (isEyeZone(p, 1)) return toward(p, EYE_R, p[1] > EYE_R[1] ? 0.10 : 0.30);
  if (inBox(p, 0.030, 0.115, 0.055, 0.090, 0.10)) return shifted(p, 0, -0.016, 0.004);
  return null;
});
face.addMorph('aa', (p) => {
  if (isMouthZone(p)) return shifted(toward(p, MOUTH, 1.9), 0, -0.004, 0.004);
  if (isJaw(p)) return shifted(p, 0, -0.008 * Math.min(1, (HCY - p[1]) / 0.10), 0.002);
  return null;
});
face.addMorph('ih', (p) => {
  if (isMouthZone(p)) return shifted(toward(p, [MOUTH[0], MOUTH[1] + 0.002, MOUTH[2]], 1.0), 0, 0, 0.003);
  return null;
});
face.addMorph('ou', (p) => {
  if (isMouthZone(p)) return shifted(toward(p, MOUTH, 1.35), 0, 0.002, 0.002);
  return null;
});
face.addMorph('ee', (p) => {
  if (isMouthZone(p)) return shifted(toward(p, MOUTH, 1.15), 0, 0, 0.002);
  return null;
});
face.addMorph('oh', (p) => {
  if (isMouthZone(p)) return shifted(toward(p, MOUTH, 1.55), 0, 0.001, 0.002);
  return null;
});
face.addMorph('happy', (p) => {
  if (isMouthZone(p)) return shifted(toward(p, MOUTH, 1.25), 0, 0.005, 0);
  if (isCheek(p)) return shifted(p, 0, 0.005, 0.002);
  return null;
});
face.addMorph('sad', (p) => {
  if (isBrowZone(p, -1)) return shifted(p, p[0] < -0.075 ? 0 : -0.003, p[0] < -0.075 ? 0.002 : -0.006, 0);
  if (isBrowZone(p, 1)) return shifted(p, p[0] > 0.075 ? 0 : 0.003, p[0] > 0.075 ? 0.002 : -0.006, 0);
  if (isMouthZone(p)) return shifted(p, 0, -0.005, 0);
  return null;
});
face.addMorph('angry', (p) => {
  if (isBrowZone(p, -1)) return shifted(p, p[0] < -0.075 ? 0.003 : 0, -0.010, 0);
  if (isBrowZone(p, 1)) return shifted(p, p[0] > 0.075 ? -0.003 : 0, -0.010, 0);
  if (isMouthZone(p)) return shifted(p, 0, -0.004, 0);
  return null;
});
face.addMorph('surprised', (p) => {
  if (isEyeZone(p, -1)) return toward(p, EYE_L, 1.12);
  if (isEyeZone(p, 1)) return toward(p, EYE_R, 1.12);
  if (isBrowZone(p, -1) || isBrowZone(p, 1)) return shifted(p, 0, 0.010, 0);
  if (isMouthZone(p)) return shifted(toward(p, MOUTH, 1.4), 0, 0.002, 0);
  if (isJaw(p)) return shifted(p, 0, -0.005, 0.002);
  return null;
});
face.addMorph('relaxed', (p) => {
  if (isBrowZone(p, -1) || isBrowZone(p, 1)) return shifted(p, 0, -0.003, 0);
  if (isMouthZone(p)) return shifted(toward(p, MOUTH, 1.1), 0, 0.003, 0);
  return null;
});

// ── BODY mesh (hair, neck, torso/dress, arms, fingers, legs, boots) ────────────
const body = new MeshData();
{
  const hair = body.prim(MAT_HAIR);
  hair.add(sphereGeom([HC[0], HC[1] + 0.018, HC[2] - 0.012], [0.196, 0.208, 0.192], 26, 18, 0, 1.92), JOINT.head, 'hair');
  for (let i = -2; i <= 2; i++) {
    const x = i * 0.055;
    const top: V3 = [x, HCY + 0.13, 0.115];
    const tip: V3 = [x * 1.05, HCY - 0.02 + Math.abs(i) * 0.006, 0.150];
    hair.add(taperedLock(top, tip, 0.030, 0.006, 5, 6, 0.6), JOINT.head, 'hair');
  }
  for (const side of [-1, 1]) {
    hair.add(taperedLock([side * 0.165, HCY + 0.08, 0.055], [side * 0.175, HCY - 0.24, 0.075], 0.040, 0.010, 6, 6), JOINT.head, 'hair');
  }
  hair.add(taperedLock([0, HCY + 0.05, -0.14], [0, HCY - 0.28, -0.175], 0.055, 0.018, 6, 8), JOINT.head, 'hair');

  body.prim(MAT_SKIN).add(capsuleY([0, 1.165, 0], 0.045, 0.09, 10, 4), JOINT.neck, 'neck');

  const dressProfile: Array<[number, number]> = [
    [1.14, 0.095], [1.08, 0.125], [1.02, 0.130], [0.96, 0.126],
    [0.90, 0.132], [0.84, 0.140], [0.78, 0.160], [0.72, 0.185],
    [0.66, 0.210], [0.60, 0.230], [0.545, 0.242],
  ];
  const torso = body.prim(MAT_OUTFIT);
  {
    const g = latheY(dressProfile, 0, 0, 14);
    const base = torso.vertexCount();
    for (let i = 0; i < g.pos.length; i += 3) {
      const y = g.pos[i + 1];
      torso.pos.push(g.pos[i], y, g.pos[i + 2]);
      const joint = y >= 1.00 ? JOINT.upperChest : y >= 0.90 ? JOINT.chest : y >= 0.80 ? JOINT.spine : JOINT.hips;
      torso.joints.push([joint, 0, 0, 0]);
      torso.weights.push([1, 0, 0, 0]);
      torso.tags.push('torso');
    }
    for (const i of g.idx) torso.idx.push(i + base);
  }
  body.prim(MAT_ACCENT).add(latheY([[0.545, 0.242], [0.520, 0.238]], 0, 0, 14), JOINT.hips, 'hem');
  body.prim(MAT_ACCENT).add(latheY([[1.145, 0.100], [1.120, 0.112]], 0, 0, 14), JOINT.upperChest, 'collar');

  for (const side of [-1, 1]) {
    const jU = side < 0 ? JOINT.leftUpperArm : JOINT.rightUpperArm;
    const jL = side < 0 ? JOINT.leftLowerArm : JOINT.rightLowerArm;
    const jH = side < 0 ? JOINT.leftHand : JOINT.rightHand;
    body.prim(MAT_OUTFIT).add(capsuleX(side * 0.13, side * 0.31, 1.098, 0, 0.052), jU, 'arm');
    body.prim(MAT_SKIN).add(capsuleX(side * 0.31, side * 0.52, 1.100, 0, 0.038), jL, 'arm');
    body.prim(MAT_SKIN).add(sphereGeom([side * 0.575, 1.100, 0], [0.055, 0.050, 0.030], 10, 6), jH, 'hand');
  }

  const fingerDefs: Array<{ j1: number; j2: number; x0: number; y: number; z: number; len: number }> = [
    { j1: JOINT.rightIndexProximal, j2: JOINT.rightIndexIntermediate, x0: 0.598, y: 1.086, z: 0.024, len: 0.050 },
    { j1: JOINT.rightMiddleProximal, j2: JOINT.rightMiddleIntermediate, x0: 0.602, y: 1.076, z: 0.007, len: 0.054 },
    { j1: JOINT.rightRingProximal, j2: JOINT.rightRingIntermediate, x0: 0.598, y: 1.068, z: -0.010, len: 0.050 },
    { j1: JOINT.rightLittleProximal, j2: JOINT.rightLittleIntermediate, x0: 0.592, y: 1.062, z: -0.027, len: 0.045 },
  ];
  for (const f of fingerDefs) {
    body.prim(MAT_SKIN).add(capsuleX(f.x0, f.x0 + f.len, f.y, f.z, 0.013), f.j1, 'finger');
    body.prim(MAT_SKIN).add(capsuleX(f.x0 + f.len, f.x0 + f.len + 0.040, f.y, f.z, 0.011), f.j2, 'finger');
  }

  for (const side of [-1, 1]) {
    const jT = side < 0 ? JOINT.leftUpperLeg : JOINT.rightUpperLeg;
    const jS = side < 0 ? JOINT.leftLowerLeg : JOINT.rightLowerLeg;
    const jF = side < 0 ? JOINT.leftFoot : JOINT.rightFoot;
    const jTo = side < 0 ? JOINT.leftToes : JOINT.rightToes;
    body.prim(MAT_SKIN).add(capsuleY([side * 0.09, 0.50, 0], 0.055, 0.30, 10, 6), jT, 'leg');
    body.prim(MAT_SKIN).add(capsuleY([side * 0.09, 0.25, 0], 0.042, 0.34, 10, 6), jS, 'leg');
    body.prim(MAT_BOOTS).add(capsuleY([side * 0.09, 0.065, 0], 0.049, 0.14, 10, 5), jF, 'boot');
    body.prim(MAT_BOOTS).add(sphereGeom([side * 0.09, 0.028, 0.055], [0.052, 0.034, 0.092], 10, 5), jTo, 'boot');
  }
}

// ── glTF assembly ──────────────────────────────────────────────────────────────
const meshesData = [face, body];
const meshNames = ['Krix4Face', 'Krix4Body'];
const chunks: Uint8Array[] = [];
let binLength = 0;
const bufferViews: Array<Record<string, unknown>> = [];
const accessors: Array<Record<string, unknown>> = [];
const meshes: Array<Record<string, unknown>> = [];

function addView(data: Uint8Array | Float32Array | Uint16Array, target?: number): number {
  // BYTE-accurate: a Float32Array.length is the ELEMENT count, not bytes —
  // using .length here corrupts every float bufferView (root cause of the
  // first invalid-VRM build).
  const u8 = new Uint8Array((data as unknown as { buffer: ArrayBuffer }).buffer, (data as unknown as { byteOffset: number }).byteOffset, (data as unknown as { byteLength: number }).byteLength);
  const pad = (4 - (binLength % 4)) % 4;
  if (pad > 0) { chunks.push(new Uint8Array(pad)); binLength += pad; }
  const idx = bufferViews.length;
  bufferViews.push({ buffer: 0, byteLength: u8.length, byteOffset: binLength, ...(target ? { target } : {}) });
  chunks.push(u8); binLength += u8.length;
  return idx;
}
function addAccessor(view: number, componentType: number, type: string, count: number, min?: number[], max?: number[]): number {
  accessors.push({ bufferView: view, componentType, count, type, ...(min ? { min } : {}), ...(max ? { max } : {}) });
  return accessors.length - 1;
}
function minMax(flat: number[], stride: number, component: number): { min: number[]; max: number[] } {
  const min: number[] = [], max: number[] = [];
  for (let c = 0; c < component; c++) {
    let lo = Infinity, hi = -Infinity;
    for (let i = c; i < flat.length; i += stride) { if (flat[i] < lo) lo = flat[i]; if (flat[i] > hi) hi = flat[i]; }
    min.push(lo === Infinity ? 0 : lo); max.push(hi === -Infinity ? 0 : hi);
  }
  return { min, max };
}

const faceMeshIdx = 0, bodyMeshIdx = 1;
meshesData.forEach((data, meshIdx) => {
  const primitives: Array<Record<string, unknown>> = [];
  const targetNames = data.morphs.map((m) => m.name);
  for (const prim of data.primitives) {
    const normals = computeNormals(prim.pos, prim.idx);
    const pmm = minMax(prim.pos, 3, 3);
    const posAcc = addAccessor(addView(new Float32Array(prim.pos), 34962), 5126, 'VEC3', prim.vertexCount(), pmm.min, pmm.max);
    const normAcc = addAccessor(addView(new Float32Array(normals), 34962), 5126, 'VEC3', prim.vertexCount());
    const jointAcc = addAccessor(addView(new Uint16Array(prim.joints.flat()), 34962), 5123, 'VEC4', prim.vertexCount());
    const weightAcc = addAccessor(addView(new Float32Array(prim.weights.flat()), 34962), 5126, 'VEC4', prim.vertexCount());
    const idxAcc = addAccessor(addView(new Uint16Array(prim.idx), 34963), 5123, prim.idx.length);
    const targets = data.morphs.map((m) => {
      const t: number[] = [];
      const target = m.targets[data.primitives.indexOf(prim)];
      for (let i = 0; i < prim.pos.length; i += 3) {
        t.push(prim.pos[i] + target[i / 3][0], prim.pos[i + 1] + target[i / 3][1], prim.pos[i + 2] + target[i / 3][2]);
      }
      const tmm = minMax(t, 3, 3);
      return { POSITION: addAccessor(addView(new Float32Array(t)), 5126, 'VEC3', prim.vertexCount(), tmm.min, tmm.max) };
    });
    primitives.push({
      attributes: { POSITION: posAcc, NORMAL: normAcc, JOINTS_0: jointAcc, WEIGHTS_0: weightAcc },
      indices: idxAcc, material: prim.material, targets,
    });
  }
  meshes.push({
    name: meshNames[meshIdx], primitives,
    ...(targetNames.length ? { extras: { targetNames }, weights: new Array(targetNames.length).fill(0) } : {}),
  });
});

// skeleton + inverse bind matrices
const worldOf: Record<string, V3> = {};
for (const b of boneDefs) {
  // boneDefs positions are WORLD positions (T-pose) - no accumulation needed.
  worldOf[b.name] = [...b.pos] as V3;
}
const ibmFloats: number[] = [];
const skinJoints: number[] = [];
boneDefs.forEach((b, i) => {
  skinJoints.push(i);
  ibmFloats.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -worldOf[b.name][0], -worldOf[b.name][1], -worldOf[b.name][2], 1);
});
const ibmAcc = addAccessor(addView(new Float32Array(ibmFloats)), 5126, 'MAT4', boneDefs.length);
const skins = [{ inverseBindMatrices: ibmAcc, joints: skinJoints }];

// nodes (bones first, then mesh nodes)
const nodes: Array<Record<string, unknown>> = [];
boneDefs.forEach((b, i) => {
  const local = b.parent ? sub(b.pos, worldOf[b.parent]) : b.pos;
  nodes.push({ name: b.name, translation: local as number[], children: [] as number[] });
});
boneDefs.forEach((b, i) => {
  if (b.parent) (nodes[boneDefs.findIndex((d) => d.name === b.parent)].children as number[]).push(i);
});
nodes.push({ name: 'Krix4Face', mesh: faceMeshIdx, skin: 0 });
nodes.push({ name: 'Krix4Body', mesh: bodyMeshIdx, skin: 0 });
const faceNodeIdx = boneDefs.length, bodyNodeIdx = boneDefs.length + 1;
const rootNodeIdx = nodes.push({ name: 'Krix4Root', children: [0, faceNodeIdx, bodyNodeIdx] }) - 1;
// glTF hygiene: empty children arrays are stripped (leaf bones)
for (const n of nodes) {
  if (Array.isArray(n.children) && (n.children as number[]).length === 0) delete n.children;
}

const humanBones: Record<string, { node: number }> = {};
for (const [key, vrmName] of Object.entries({
  hips: 'hips', spine: 'spine', chest: 'chest', upperChest: 'upperChest', neck: 'neck', head: 'head',
  leftEye: 'leftEye', rightEye: 'rightEye',
  leftShoulder: 'leftShoulder', leftUpperArm: 'leftUpperArm', leftLowerArm: 'leftLowerArm', leftHand: 'leftHand',
  rightShoulder: 'rightShoulder', rightUpperArm: 'rightUpperArm', rightLowerArm: 'rightLowerArm', rightHand: 'rightHand',
  rightIndexProximal: 'rightIndexProximal', rightIndexIntermediate: 'rightIndexIntermediate',
  rightMiddleProximal: 'rightMiddleProximal', rightMiddleIntermediate: 'rightMiddleIntermediate',
  rightRingProximal: 'rightRingProximal', rightRingIntermediate: 'rightRingIntermediate',
  rightLittleProximal: 'rightLittleProximal', rightLittleIntermediate: 'rightLittleIntermediate',
  leftUpperLeg: 'leftUpperLeg', leftLowerLeg: 'leftLowerLeg', leftFoot: 'leftFoot', leftToes: 'leftToes',
  rightUpperLeg: 'rightUpperLeg', rightLowerLeg: 'rightLowerLeg', rightFoot: 'rightFoot', rightToes: 'rightToes',
})) {
  humanBones[vrmName] = { node: boneDefs.findIndex((b) => b.name === key) };
}

const json = {
  asset: { version: '2.0', generator: 'Krisha procedural VRM builder (Krix4)' },
  scene: 0,
  scenes: [{ name: 'Krix4Scene', nodes: [rootNodeIdx] }],
  nodes,
  meshes,
  skins,
  materials,
  accessors,
  bufferViews,
  buffers: [{ byteLength: 0 }],
  extensionsUsed: ['VRMC_vrm'],
  extensionsRequired: ['VRMC_vrm'],
  extensions: {
    VRMC_vrm: {
      specVersion: '1.0',
      meta: {
        name: 'Krix4',
        version: '1.0',
        licenseUrl: 'https://vrm.dev/licenses/1.0/',
        author: 'Krisha (procedurally generated fallback avatar)',
        allowExcessivelySexualUsage: false,
        allowViolentUsage: false,
      },
      humanoid: { humanBones },
      firstPerson: {
        meshAnnotations: [
          { mesh: faceMeshIdx, type: 'auto' },
          { mesh: bodyMeshIdx, type: 'auto' },
        ],
      },
      lookAt: {
        offsetFromHeadBone: { x: 0, y: 0.055, z: 0.035 },
        rangeMapHorizonalInner: { inputMaxValue: 90, outputScale: 15 },
        rangeMapHorizonalOuter: { inputMaxValue: 90, outputScale: 15 },
        rangeMapVerticalDown: { inputMaxValue: 90, outputScale: 15 },
        rangeMapVerticalUp: { inputMaxValue: 90, outputScale: 15 },
      },
      // three-vrm v3 reads the VRM 1.0 `expressions` schema (binds reference
      // the NODE carrying the mesh + morph index; weight is 0.0-1.0). The
      // older blendShapeMaster schema is ignored by this loader version.
      expressions: {
        preset: {
          neutral: { morphTargetBinds: [] },
          blink: { isBinary: true, morphTargetBinds: [{ node: faceNodeIdx, index: 0, weight: 1.0 }] },
          blinkLeft: { isBinary: true, morphTargetBinds: [{ node: faceNodeIdx, index: 1, weight: 1.0 }] },
          blinkRight: { isBinary: true, morphTargetBinds: [{ node: faceNodeIdx, index: 2, weight: 1.0 }] },
          aa: { morphTargetBinds: [{ node: faceNodeIdx, index: 3, weight: 1.0 }] },
          ih: { morphTargetBinds: [{ node: faceNodeIdx, index: 4, weight: 1.0 }] },
          ou: { morphTargetBinds: [{ node: faceNodeIdx, index: 5, weight: 1.0 }] },
          ee: { morphTargetBinds: [{ node: faceNodeIdx, index: 6, weight: 1.0 }] },
          oh: { morphTargetBinds: [{ node: faceNodeIdx, index: 7, weight: 1.0 }] },
          happy: { morphTargetBinds: [{ node: faceNodeIdx, index: 8, weight: 1.0 }] },
          sad: { morphTargetBinds: [{ node: faceNodeIdx, index: 9, weight: 1.0 }] },
          angry: { morphTargetBinds: [{ node: faceNodeIdx, index: 10, weight: 1.0 }] },
          surprised: { morphTargetBinds: [{ node: faceNodeIdx, index: 11, weight: 1.0 }] },
          relaxed: { morphTargetBinds: [{ node: faceNodeIdx, index: 12, weight: 1.0 }] },
        },
      },
    },
  },
};

json.buffers[0].byteLength = binLength;

// ── glb container ──────────────────────────────────────────────────────────────
const jsonText = JSON.stringify(json);
const jsonBytes = new TextEncoder().encode(jsonText);
const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
const jsonPadded = new Uint8Array(jsonBytes.length + jsonPad);
jsonPadded.set(jsonBytes);
for (let i = 0; i < jsonPad; i++) jsonPadded[jsonBytes.length + i] = 0x20;
const binPad = (4 - (binLength % 4)) % 4;
const binPadded = new Uint8Array(binLength + binPad);
let off = 0;
for (const c of chunks) { binPadded.set(c, off); off += c.length; }
const totalLength = 12 + 8 + jsonPadded.length + 8 + binPadded.length;

const header = new DataView(new ArrayBuffer(12));
header.setUint32(0, 0x46546c67, true); // 'glTF'
header.setUint32(4, 2, true);
header.setUint32(8, totalLength, true);
const jsonHeader = new DataView(new ArrayBuffer(8));
jsonHeader.setUint32(0, jsonPadded.length, true);
jsonHeader.setUint32(4, 0x4e4f534a, true); // 'JSON'
const binHeader = new DataView(new ArrayBuffer(8));
binHeader.setUint32(0, binPadded.length, true);
binHeader.setUint32(4, 0x004e4942, true); // 'BIN'

const glb = new Uint8Array(totalLength);
glb.set(new Uint8Array(header.buffer), 0);
glb.set(new Uint8Array(jsonHeader.buffer), 12);
glb.set(jsonPadded, 20);
glb.set(new Uint8Array(binHeader.buffer), 20 + jsonPadded.length);
glb.set(binPadded, 28 + jsonPadded.length);

const outPath = path.resolve('public', 'model', 'Krix4.vrm');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, glb);
console.log(`Krix4.vrm written: ${outPath} (${(glb.length / 1024).toFixed(1)} KB, ${boneDefs.length} bones, ${face.morphs.length} expressions, ${face.vertexCount() + body.vertexCount()} vertices)`);
