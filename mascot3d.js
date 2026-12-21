import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import builtInModelBase64 from './naiwa/naiwa3d/naiwa_rigged.glb';

let renderer, scene, camera, controls;
let frogGroup, placeholderGroup, mascotGroup, hatMount, shadowMesh;
let keyLight, fillLight, rimLight, hemiLight, partyLightA, partyLightB;
let pedestalGroup, islandCapMat, islandRingMat, particlePoints, particleMeta = [];
let milkOrb = null, sparkBurst = [];
let isInitialized = false, isAnimating = false;
let mixer = null, baseScale = 1;
let animationFrame = 0, lastAnimationTime = 0;

let currentTheme = 'sunny';
let currentHat = 'none';
let hatMeshes = {};
let actType = null, actStart = -9999, actDur = 0;
let actAudio = null, lastLaughSparkSec = -1;
let milkState = null;
let pointerNX = 0, pointerNY = 0, smoothLookX = 0, smoothLookY = 0;

// Real 15-bone skeleton references & rest poses
let bones = {};
let restPos = {};
let hasRig = false;

const THEMES = {
  sunny: {
    bg: 0xbfeaff,
    key: [0xffffff, 2.1], fill: [0xfff8e6, 1.05], rim: [0xffe7b3, 0.65],
    hemi: [0xe8f6ff, 0xa8e09e, 0.95],
    cap: 0x7fd468, ring: 0xffffff, ringOp: 0.35,
    pColor: 0xfff6b8, pMode: 'rise', pSize: 0.065,
  },
  sakura: {
    bg: 0xffdde9,
    key: [0xfff5f8, 2.0], fill: [0xffcfe2, 1.15], rim: [0xffb3d4, 0.85],
    hemi: [0xffeaf2, 0xf2b8d0, 0.95],
    cap: 0xf7a8c6, ring: 0xfff0f6, ringOp: 0.45,
    pColor: 0xff8fbd, pMode: 'fall', pSize: 0.085,
  },
  night: {
    bg: 0x101936,
    key: [0xbcd6ff, 1.65], fill: [0x5d7ac4, 0.9], rim: [0xffe099, 1.3],
    hemi: [0x3b4f8c, 0x18254a, 0.95],
    cap: 0x3a6b6e, ring: 0x7ef5ff, ringOp: 0.55,
    pColor: 0xe6ff7a, pMode: 'firefly', pSize: 0.095,
  },
  party: {
    bg: 0x160c2e,
    key: [0xffffff, 1.35], fill: [0x9e6bff, 0.9], rim: [0x5ce8ff, 1.2],
    hemi: [0x582c9c, 0x1e1142, 0.85],
    cap: 0x5c3dc4, ring: 0xff66cc, ringOp: 0.65,
    pColor: 0x7ef2ff, pMode: 'party', pSize: 0.085,
  },
};

function makeRadialTexture(inner, outer) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildPedestal() {
  pedestalGroup = new THREE.Group();
  pedestalGroup.position.set(0, -1.04, 0);

  islandCapMat = new THREE.MeshStandardMaterial({ color: 0x7fd468, roughness: 0.78, metalness: 0.04 });
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(1.02, 0.96, 0.16, 36), islandCapMat);
  cap.position.y = 0.04;
  pedestalGroup.add(cap);

  const baseMat = new THREE.MeshStandardMaterial({ color: 0xc99666, roughness: 0.88, metalness: 0.02 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.58, 0.28, 32), baseMat);
  base.position.y = -0.17;
  pedestalGroup.add(base);

  islandRingMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.06, 1.15, 48), islandRingMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  pedestalGroup.add(ring);

  const flowerCols = [0xffe066, 0xff8fb8, 0x8ad8ff, 0xffffff, 0xffb366];
  const flGeo = new THREE.SphereGeometry(0.055, 10, 10);
  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * Math.PI * 2 + 0.4;
    const rad = 0.76 + (i % 2) * 0.11;
    const fl = new THREE.Mesh(flGeo, new THREE.MeshStandardMaterial({
      color: flowerCols[i % flowerCols.length], roughness: 0.55,
    }));
    fl.scale.set(1, 0.65, 1);
    fl.position.set(Math.cos(ang) * rad, 0.14, Math.sin(ang) * rad);
    pedestalGroup.add(fl);
  }

  const shTex = makeRadialTexture('rgba(20,40,30,0.38)', 'rgba(20,40,30,0)');
  shadowMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1.25, 1.25),
    new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false }),
  );
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.y = 0.125;
  pedestalGroup.add(shadowMesh);

  scene.add(pedestalGroup);
}

function buildParticles() {
  const count = 68;
  const pos = new Float32Array(count * 3);
  particleMeta = [];
  for (let i = 0; i < count; i++) {
    const x = (Math.random() - 0.5) * 4.4;
    const y = (Math.random() - 0.5) * 3.2;
    const z = (Math.random() - 0.5) * 4.0;
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    particleMeta.push({
      x, y, z,
      spd: 0.22 + Math.random() * 0.35,
      phase: Math.random() * Math.PI * 2,
      rad: 0.18 + Math.random() * 0.25,
    });
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const tex = makeRadialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)');
  const mat = new THREE.PointsMaterial({
    size: 0.08, map: tex, transparent: true, opacity: 0.85,
    depthWrite: false, blending: THREE.AdditiveBlending, color: 0xfff6b8,
  });
  particlePoints = new THREE.Points(geo, mat);
  scene.add(particlePoints);
}

function buildAccessories() {
  hatMeshes = {};
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xffcf40, roughness: 0.28, metalness: 0.72 });
  const gemRed = new THREE.MeshStandardMaterial({ color: 0xff4d6d, roughness: 0.2, metalness: 0.2, emissive: 0x440814 });
  const gemBlue = new THREE.MeshStandardMaterial({ color: 0x48c9ff, roughness: 0.2, metalness: 0.2, emissive: 0x062944 });

  const crown = new THREE.Group();
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.17, 0.12, 24), goldMat);
  band.position.y = 0.05;
  crown.add(band);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.14, 4), goldMat);
    spike.position.set(Math.cos(a) * 0.165, 0.15, Math.sin(a) * 0.165);
    crown.add(spike);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 10), i % 2 ? gemBlue : gemRed);
    tip.position.set(Math.cos(a) * 0.165, 0.22, Math.sin(a) * 0.165);
    crown.add(tip);
  }
  crown.visible = false;
  hatMeshes.crown = crown;

  const bow = new THREE.Group();
  const bowMat = new THREE.MeshStandardMaterial({ color: 0xff6b9d, roughness: 0.45, metalness: 0.05 });
  const loopGeo = new THREE.SphereGeometry(0.12, 16, 16);
  loopGeo.scale(1.25, 0.75, 0.65);
  const loopL = new THREE.Mesh(loopGeo, bowMat); loopL.position.set(-0.12, 0.06, 0.03); loopL.rotation.z = 0.25;
  const loopR = new THREE.Mesh(loopGeo, bowMat); loopR.position.set(0.12, 0.06, 0.03); loopR.rotation.z = -0.25;
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.065, 14, 14), new THREE.MeshStandardMaterial({ color: 0xff477e, roughness: 0.4 }));
  knot.position.set(0, 0.05, 0.06);
  bow.add(loopL, loopR, knot);
  bow.position.y = -0.025;
  bow.visible = false;
  hatMeshes.bow = bow;

  const halo = new THREE.Group();
  const haloMat = new THREE.MeshStandardMaterial({
    color: 0xffe67a, emissive: 0xffb830, emissiveIntensity: 0.75, roughness: 0.25, metalness: 0.4,
  });
  const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.034, 12, 36), haloMat);
  haloRing.rotation.x = Math.PI / 2;
  haloRing.position.y = 0.22;
  halo.add(haloRing);
  halo.visible = false;
  hatMeshes.halo = halo;

  const tophat = new THREE.Group();
  const feltMat = new THREE.MeshStandardMaterial({ color: 0x242636, roughness: 0.72, metalness: 0.08 });
  const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xe63956, roughness: 0.45 });
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.035, 28), feltMat); brim.position.y = 0.02;
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.18, 0.30, 28), feltMat); cyl.position.y = 0.18;
  const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.192, 0.188, 0.06, 28), ribbonMat); rib.position.y = 0.07;
  tophat.add(brim, cyl, rib);
  tophat.rotation.z = -0.09;
  tophat.visible = false;
  hatMeshes.tophat = tophat;

  const shades = new THREE.Group();
  const lensMat = new THREE.MeshStandardMaterial({ color: 0x111522, roughness: 0.12, metalness: 0.85 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xffd24d, roughness: 0.3, metalness: 0.75 });
  const lensGeo = new THREE.BoxGeometry(0.15, 0.10, 0.036);
  const lensL = new THREE.Mesh(lensGeo, lensMat); lensL.position.set(-0.115, 0, 0);
  const lensR = new THREE.Mesh(lensGeo, lensMat); lensR.position.set(0.115, 0, 0);
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.028, 0.036), frameMat); bridge.position.set(0, 0.012, 0);
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.39, 0.024, 0.04), frameMat); bar.position.set(0, 0.048, 0.004);
  shades.add(lensL, lensR, bridge, bar);
  shades.position.set(0, -0.122, 0.178);
  shades.visible = false;
  hatMeshes.shades = shades;

  hatMount = new THREE.Group();
  Object.values(hatMeshes).forEach((m) => hatMount.add(m));
}

function setMascotHat(id) {
  currentHat = id || 'none';
  Object.keys(hatMeshes).forEach((k) => {
    hatMeshes[k].visible = (k === currentHat);
  });
}

function setMascotTheme(id) {
  const cfg = THEMES[id] ? id : 'sunny';
  currentTheme = cfg;
  const th = THEMES[cfg];
  if (!scene) return;
  scene.background = new THREE.Color(th.bg);
  keyLight.color.setHex(th.key[0]); keyLight.intensity = th.key[1];
  fillLight.color.setHex(th.fill[0]); fillLight.intensity = th.fill[1];
  rimLight.color.setHex(th.rim[0]); rimLight.intensity = th.rim[1];
  hemiLight.color.setHex(th.hemi[0]); hemiLight.groundColor.setHex(th.hemi[1]); hemiLight.intensity = th.hemi[2];
  if (partyLightA && partyLightB) {
    const isParty = cfg === 'party';
    partyLightA.intensity = isParty ? 3.2 : 0;
    partyLightB.intensity = isParty ? 3.2 : 0;
  }
  if (islandCapMat) islandCapMat.color.setHex(th.cap);
  if (islandRingMat) { islandRingMat.color.setHex(th.ring); islandRingMat.opacity = th.ringOp; }
  if (particlePoints) {
    particlePoints.material.color.setHex(th.pColor);
    particlePoints.material.size = th.pSize;
  }
}

function spawn3DSparks(colorHex, count) {
  if (!scene) return;
  const geo = new THREE.SphereGeometry(0.048, 8, 8);
  const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 1 });
  for (let i = 0; i < count; i++) {
    const m = new THREE.Mesh(geo, mat.clone());
    const ang = (i / count) * Math.PI * 2 + Math.random() * 0.4;
    const spd = 0.8 + Math.random() * 0.85;
    m.position.set(0, 0.35, 0.18);
    scene.add(m);
    sparkBurst.push({
      mesh: m,
      vx: Math.cos(ang) * spd,
      vy: 1.15 + Math.random() * 1.1,
      vz: Math.sin(ang) * spd,
      age: 0, dur: 0.78 + Math.random() * 0.22,
    });
  }
}

function triggerMascotAction(type, audioEl) {
  const now = performance.now();
  actType = type || 'poke';
  actStart = now;
  actAudio = (actType === 'laugh' && audioEl) ? audioEl : null;
  lastLaughSparkSec = -1;
  if (actType === 'pet') {
    actDur = 1550;
    spawn3DSparks(0xff7aa8, 14);
  } else if (actType === 'dance') {
    actDur = 3600;
    spawn3DSparks(0xffe066, 16);
  } else if (actType === 'laugh') {
    actDur = 17510;
    spawn3DSparks(0xffd24d, 14);
  } else if (actType === 'feed') {
    actDur = 1900;
    if (milkOrb) { scene.remove(milkOrb); milkOrb = null; }
    const mGeo = new THREE.SphereGeometry(0.14, 16, 16);
    const mMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, emissive: 0xdff5ff, emissiveIntensity: 0.55, roughness: 0.15,
    });
    milkOrb = new THREE.Mesh(mGeo, mMat);
    milkOrb.position.set(0.0, -0.25, 2.0);
    scene.add(milkOrb);
    milkState = { t: 0, dur: 0.48 };
  } else {
    actDur = 1050;
    spawn3DSparks(0x9ce3ff, 10);
  }
}

// Smoothly approach target bone rotation/position (eliminates any snapping between clips!)
function lerpBoneRot(name, rx, ry, rz, k) {
  const b = bones[name];
  if (!b) return;
  b.rotation.x += (rx - b.rotation.x) * k;
  b.rotation.y += (ry - b.rotation.y) * k;
  b.rotation.z += (rz - b.rotation.z) * k;
}
function lerpBonePos(name, dx, dy, dz, k) {
  const b = bones[name], rp = restPos[name];
  if (!b || !rp) return;
  b.position.x += (rp.x + dx - b.position.x) * k;
  b.position.y += (rp.y + dy - b.position.y) * k;
  b.position.z += (rp.z + dz - b.position.z) * k;
}

function smooth01(a, b, x) {
  const u = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

function updateSkeleton(now, t, dt) {
  if (!hasRig || !bones.Hips) return { lift: 0, posZ: 0, rotX: 0, rotY: 0, rotZ: 0 };

  const k = Math.min(1, dt * 14);
  // Target pose dictionary (all angles in radians, 0 = rest pose)
  const T = {
    hipsP: [0, 0, 0], hipsR: [0, 0, 0],
    spineR: [0, 0, 0], chestR: [0, 0, 0], headR: [0, 0, 0],
    armRR: [0, 0, 0], foreRR: [0, 0, 0],
    armLR: [0, 0, 0], foreLR: [0, 0, 0],
    thighRR: [0, 0, 0], shinRR: [0, 0, 0], footRR: [0, 0, 0],
    thighLR: [0, 0, 0], shinLR: [0, 0, 0], footLR: [0, 0, 0],
  };

  let lift = 0, posZ = 0, rotX = 0, rotY = 0, rotZ = 0;

  // Base lively Idle: soft breathing knees/spine + relaxed arms + curious head look-at cursor
  const br = Math.sin(t * 2.4);
  const sw = Math.sin(t * 1.35);
  T.hipsP[1] = br * 0.008;
  T.spineR[0] = br * 0.025;
  T.chestR[0] = -br * 0.02;
  T.chestR[2] = sw * 0.03;
  T.headR[0] = -br * 0.03 + smoothLookY * 0.22;
  T.headR[1] = sw * 0.08 + smoothLookX * 0.34;
  T.headR[2] = -sw * 0.04 - smoothLookX * 0.08;
  T.armRR[2] = -0.06 - br * 0.04;
  T.armLR[2] =  0.06 + br * 0.04;
  T.foreRR[0] = -0.10 - br * 0.04;
  T.foreLR[0] = -0.10 - br * 0.04;

  let elapsedAct = now - actStart;
  // Lock laugh animation timeline tightly to actual BGM playback time when playing!
  if (actType === 'laugh' && actAudio && !actAudio.paused && actAudio.currentTime > 0.02) {
    elapsedAct = actAudio.currentTime * 1000;
  }
  if (actType && elapsedAct >= 0 && elapsedAct < actDur) {
    const p = elapsedAct / actDur;

    if (actType === 'pet') {
      // Affectionate head tilt & nod + happy double-arm wave + cute knee-bounce hop!
      const env = Math.sin(p * Math.PI);
      const wave = Math.sin(p * Math.PI * 6);
      const hop = p > 0.35 && p < 0.85 ? Math.sin(((p - 0.35) / 0.50) * Math.PI) : 0;
      lift = hop * 0.24;
      T.hipsP[1] = -0.028 * Math.sin(Math.min(1, p * 3) * Math.PI) * (1 - hop);
      T.spineR[0] = 0.08 * env;
      T.chestR[2] = Math.sin(p * Math.PI * 3) * 0.12 * env;
      T.headR[0] = 0.14 * Math.sin(p * Math.PI * 2) * env;
      T.headR[2] = 0.26 * Math.sin(p * Math.PI * 3) * env;
      // Raise both arms happily and wave forearms!
      T.armRR = [-0.28 * env, 0, -1.05 * env + wave * 0.20 * env];
      T.foreRR = [-0.55 * env, 0, -0.28 * env + wave * 0.28 * env];
      T.armLR = [-0.28 * env, 0,  1.05 * env - wave * 0.20 * env];
      T.foreLR = [-0.55 * env, 0,  0.28 * env - wave * 0.28 * env];
      // Knees bend on squat & tuck lightly on hop
      const squat = Math.max(0, -T.hipsP[1] * 8) + hop * 0.35;
      T.thighRR[0] = -squat; T.shinRR[0] = squat * 1.45; T.footRR[0] = -squat * 0.35 + hop * 0.3;
      T.thighLR[0] = -squat; T.shinLR[0] = squat * 1.45; T.footLR[0] = -squat * 0.35 + hop * 0.3;
    } else if (actType === 'feed') {
      // Phase 1: Both arms reach forward to catch milk; Phase 2: Tilt head back & gulp!; Phase 3: Cheerful kick-hop!
      if (p < 0.32) {
        const q = Math.sin((p / 0.32) * Math.PI * 0.5);
        T.spineR[0] = 0.10 * q;
        T.headR[0] = -0.14 * q;
        T.armRR = [-0.78 * q, 0.22 * q, -0.22 * q];
        T.foreRR = [-0.88 * q, 0.28 * q, 0.18 * q];
        T.armLR = [-0.78 * q, -0.22 * q,  0.22 * q];
        T.foreLR = [-0.88 * q, -0.28 * q, -0.18 * q];
      } else if (p < 0.64) {
        const q = (p - 0.32) / 0.32;
        const gulp = Math.sin(q * Math.PI);
        T.spineR[0] = -0.12 * gulp;
        T.chestR[0] = -0.12 * gulp;
        T.headR[0] = -0.34 * gulp; // Tilt head back drinking milk!
        T.armRR = [-0.88, 0.28, -0.18];
        T.foreRR = [-1.05, 0.35, 0.22];
        T.armLR = [-0.88, -0.28, 0.18];
        T.foreLR = [-1.05, -0.35, -0.22];
      } else {
        const q = (p - 0.64) / 0.36;
        const hop = Math.sin(q * Math.PI);
        lift = hop * 0.30;
        T.headR[0] = 0.18 * Math.sin(q * Math.PI * 2);
        T.armRR = [-0.15, 0, -1.25 * hop];
        T.foreRR = [-0.35 * hop, 0, -0.25 * hop];
        T.armLR = [-0.15, 0,  1.25 * hop];
        T.foreLR = [-0.35 * hop, 0,  0.25 * hop];
        T.thighRR[0] = -0.42 * hop; T.shinRR[0] = 0.72 * hop; T.footRR[0] = 0.25 * hop;
        T.thighLR[0] = -0.42 * hop; T.shinLR[0] = 0.72 * hop; T.footLR[0] = 0.25 * hop;
      }
    } else if (actType === 'dance') {
      // Real articulated rhythmic frog dance! Alternating marching knees, swaying hips, alternating raised waving arms, head bob!
      const env = Math.min(1, p * 7) * Math.min(1, (1 - p) * 5);
      const beat = p * Math.PI * 8; // 4 full dance cycles
      const half = beat * 0.5;
      const sway = Math.sin(half);
      const bounce = Math.abs(Math.sin(beat));

      lift = bounce * 0.12 * env;
      T.hipsP[0] = sway * 0.045 * env;
      T.hipsP[1] = (bounce - 0.35) * 0.035 * env;
      T.hipsR[2] = -sway * 0.10 * env;
      T.hipsR[1] = sway * 0.16 * env;

      T.spineR[2] = sway * 0.14 * env;
      T.chestR[1] = -sway * 0.18 * env;
      T.chestR[2] = sway * 0.10 * env;
      T.headR[0] = Math.sin(beat * 2) * 0.12 * env;
      T.headR[2] = -sway * 0.22 * env;
      T.headR[1] = sway * 0.22 * env;

      // Alternating arm groove: one arm raises high & waves, other bends playfully forward!
      const rUp = Math.max(0, Math.sin(half));
      const lUp = Math.max(0, -Math.sin(half));
      T.armRR  = [-0.22 - lUp * 0.55, 0, (-0.16 - rUp * 1.18) * env];
      T.foreRR = [(-0.35 - rUp * 0.42 - lUp * 0.58) * env, 0, Math.sin(beat * 2) * 0.28 * rUp * env];
      T.armLR  = [-0.22 - rUp * 0.55, 0, ( 0.16 + lUp * 1.18) * env];
      T.foreLR = [(-0.35 - lUp * 0.42 - rUp * 0.58) * env, 0, -Math.sin(beat * 2) * 0.28 * lUp * env];

      // Alternating high-stepping legs (natural thigh lift + knee bend!)
      const rStep = Math.max(0, Math.sin(beat));
      const lStep = Math.max(0, -Math.sin(beat));
      T.thighRR[0] = -rStep * 0.58 * env;
      T.shinRR[0]  =  rStep * 0.85 * env;
      T.footRR[0]  =  rStep * 0.24 * env;

      T.thighLR[0] = -lStep * 0.58 * env;
      T.shinLR[0]  =  lStep * 0.85 * env;
      T.footLR[0]  =  lStep * 0.24 * env;

      // Smooth celebratory 360 turn in the middle
      if (p > 0.42 && p < 0.74) {
        const sq = (p - 0.42) / 0.32;
        rotY = (sq < 0.5 ? 2 * sq * sq : 1 - Math.pow(-2 * sq + 2, 2) / 2) * Math.PI * 2;
      }
    } else if (actType === 'laugh') {
      // 17.51s signature "奶蛙大笑" 7-phase choreography synchronized to laugh_bgm.mp3!
      // 1) 0.00-1.85s: Holding belly, suppressing giggle
      // 2) 1.85-3.95s: Burst #1 - Head thrown back clutching shaking belly
      // 3) 3.95-4.65s: Doubled over forward laughing hard
      // 4) 4.65-6.60s: Burst #2 - Upright belly-clutch laughing
      // 5) 6.60-8.50s: Both hands clutching sides of head roaring with laughter!
      // 6) 8.50-13.05s: Bend forward -> Burst #3 head back -> final deep doubled-over crunch
      // 7) 13.05-17.51s: Tumbles backward onto island, rolling on back clutching belly & kicking feet, then pops back up!
      const sec = elapsedAct * 0.001;
      const ha = Math.sin(sec * Math.PI * 9.0);     // ~4.5 Hz iconic laugh pulse!
      const ha2 = Math.sin(sec * Math.PI * 4.5);    // half-beat sway
      const bellyHold = (raiseY = 0) => {
        T.armRR  = [-0.58 - raiseY * 0.25,  0.34, -0.22 - raiseY * 0.06];
        T.foreRR = [-0.88 - raiseY * 0.14,  0.12,  0.56];
        T.armLR  = [-0.58 - raiseY * 0.25, -0.34,  0.22 + raiseY * 0.06];
        T.foreLR = [-0.88 - raiseY * 0.14, -0.12, -0.56];
      };

      // Burst sparkles on each big laugh climax (1.9s, 6.7s, 9.8s, 13.8s)
      if (isAnimating) {
        const marks = [1.9, 6.7, 9.8, 13.8];
        for (const m of marks) {
          if (sec >= m && lastLaughSparkSec < m) {
            lastLaughSparkSec = m;
            spawn3DSparks(m > 13 ? 0xff9ec4 : 0xffe066, 14);
          }
        }
      }

      if (sec < 1.85) {
        // Phase 1: Hands on belly, tiny suppressed giggles & curious peek
        const q = smooth01(0.0, 0.45, sec);
        const gig = Math.sin(sec * 14) * smooth01(0.8, 1.85, sec) * 0.04;
        rotY = -0.22 * q;
        T.hipsP[1] = gig * 0.25;
        T.spineR[0] = 0.06 * q + gig;
        T.chestR[0] = gig * 1.2;
        T.headR[0] = 0.04 * q - gig * 1.5;
        T.headR[1] = 0.20 * q + Math.sin(sec * 3.0) * 0.06;
        T.headR[2] = Math.sin(sec * 4.0) * 0.05;
        T.armRR  = [-0.54 * q,  0.32 * q, -0.20 * q];
        T.foreRR = [-0.82 * q,  0.10 * q,  0.54 * q];
        T.armLR  = [-0.54 * q, -0.32 * q,  0.20 * q];
        T.foreLR = [-0.82 * q, -0.10 * q, -0.54 * q];
      } else if (sec < 3.95) {
        // Phase 2: Burst #1 - Throw head back & clutch shaking belly!
        const hiChest = smooth01(3.35, 3.75, sec) * (1 - smooth01(3.80, 3.95, sec));
        rotY = -0.16 + ha2 * 0.06;
        T.hipsP[1] = -0.022 + ha * 0.014;
        T.spineR[0] = -0.14 + ha * 0.05;
        T.chestR[0] = -0.18 + ha * 0.09;
        T.chestR[2] = ha2 * 0.07;
        T.headR[0]  = -0.44 + ha * 0.14;
        T.headR[1]  = 0.10 + ha2 * 0.10;
        T.headR[2]  = ha2 * 0.10;
        bellyHold(0.25 + hiChest * 0.85 + ha * 0.15);
        T.thighRR[0] = -0.16 - ha * 0.06; T.shinRR[0] = 0.28 + ha * 0.10; T.footRR[0] = -0.10;
        T.thighLR[0] = -0.16 - ha * 0.06; T.shinLR[0] = 0.28 + ha * 0.10; T.footLR[0] = -0.10;
      } else if (sec < 4.65) {
        // Phase 3: Doubled over laughing hard! (feet stay planted cleanly on grass)
        const crunch = Math.sin(((sec - 3.95) / 0.70) * Math.PI);
        rotY = -0.18;
        T.hipsP[1] = -0.036 * crunch;
        T.spineR[0] = 0.42 * crunch + ha * 0.05;
        T.chestR[0] = 0.34 * crunch + ha * 0.07;
        T.headR[0]  = 0.28 * crunch + ha * 0.08;
        T.headR[2]  = ha2 * 0.14;
        bellyHold(-0.22 * crunch);
        T.thighRR[0] = -0.36 * crunch; T.shinRR[0] = 0.62 * crunch; T.footRR[0] = -0.26 * crunch;
        T.thighLR[0] = -0.36 * crunch; T.shinLR[0] = 0.62 * crunch; T.footLR[0] = -0.26 * crunch;
      } else if (sec < 6.60) {
        // Phase 4: Pop upright & belly-clutch roaring laugh (Burst #2)
        rotY = -0.12 + ha2 * 0.08;
        T.hipsP[1] = -0.018 + ha * 0.014;
        T.spineR[0] = -0.12 + ha * 0.06;
        T.chestR[0] = -0.15 + ha * 0.09;
        T.chestR[2] = ha2 * 0.09;
        T.headR[0]  = -0.38 + ha * 0.15;
        T.headR[2]  = ha2 * 0.12;
        bellyHold(0.20 + ha * 0.20);
        T.thighRR[0] = -0.14 - ha * 0.05; T.shinRR[0] = 0.24 + ha * 0.09; T.footRR[0] = -0.10;
        T.thighLR[0] = -0.14 - ha * 0.05; T.shinLR[0] = 0.24 + ha * 0.09; T.footLR[0] = -0.10;
      } else if (sec < 8.50) {
        // Phase 5: ICONIC BOTH HANDS CLUTCHING HEAD LAUGHING WILDLY!!
        const env = smooth01(6.60, 6.95, sec) * (1 - smooth01(8.20, 8.50, sec));
        const sway = Math.sin((sec - 6.60) * 6.2);
        rotY = sway * 0.16 * env;
        T.hipsP[1] = -0.022 * env + ha * 0.012;
        T.spineR[0] = 0.06 * env + ha * 0.06;
        T.spineR[2] = sway * 0.14 * env;
        T.chestR[0] = -0.10 * env + ha * 0.09;
        T.chestR[2] = sway * 0.12 * env;
        T.headR[0]  = -0.18 * env + ha * 0.14;
        T.headR[2]  = -sway * 0.18 * env;
        // Raise both arms high & curl forearms INWARD right onto the sides of the head!
        T.armRR  = [-0.34 * env,  0.22 * env, -2.18 * env + ha * 0.08];
        T.foreRR = [-0.22 * env,  0.14 * env, -1.65 * env - ha * 0.08];
        T.armLR  = [-0.34 * env, -0.22 * env,  2.18 * env - ha * 0.08];
        T.foreLR = [-0.22 * env, -0.14 * env,  1.65 * env + ha * 0.08];
        // Wide bouncy frog squat stance (feet planted cleanly on grass!)
        T.thighRR = [-0.24 * env - ha * 0.05, 0, -0.14 * env];
        T.shinRR  = [ 0.42 * env + ha * 0.08, 0,  0.12 * env];
        T.footRR  = [-0.18 * env, 0, 0];
        T.thighLR = [-0.24 * env - ha * 0.05, 0,  0.14 * env];
        T.shinLR  = [ 0.42 * env + ha * 0.08, 0, -0.12 * env];
        T.footLR  = [-0.18 * env, 0, 0];
      } else if (sec < 10.10) {
        // Phase 6a: Bent forward clutching low belly laughing!
        const crunch = smooth01(8.50, 9.05, sec) * (1 - smooth01(9.75, 10.10, sec));
        rotY = -0.14 + ha2 * 0.06;
        T.hipsP[1] = -0.032 * crunch + ha * 0.010;
        T.spineR[0] = 0.34 * crunch + ha * 0.06;
        T.chestR[0] = 0.26 * crunch + ha * 0.08;
        T.headR[0]  = 0.16 * crunch + ha * 0.12;
        T.headR[2]  = ha2 * 0.14;
        bellyHold(-0.18 * crunch + ha * 0.12);
        T.thighRR[0] = -0.30 * crunch; T.shinRR[0] = 0.52 * crunch; T.footRR[0] = -0.22 * crunch;
        T.thighLR[0] = -0.30 * crunch; T.shinLR[0] = 0.52 * crunch; T.footLR[0] = -0.22 * crunch;
      } else if (sec < 12.35) {
        // Phase 6b: Burst #3 - Upright head thrown way back clutching belly!
        rotY = -0.10 + ha2 * 0.08;
        T.hipsP[1] = -0.018 + ha * 0.014;
        T.spineR[0] = -0.16 + ha * 0.06;
        T.chestR[0] = -0.18 + ha * 0.10;
        T.chestR[2] = ha2 * 0.08;
        T.headR[0]  = -0.46 + ha * 0.14;
        T.headR[2]  = ha2 * 0.12;
        bellyHold(0.28 + ha * 0.18);
        T.thighRR[0] = -0.14 - ha * 0.05; T.shinRR[0] = 0.24 + ha * 0.09; T.footRR[0] = -0.10;
        T.thighLR[0] = -0.14 - ha * 0.05; T.shinLR[0] = 0.24 + ha * 0.09; T.footLR[0] = -0.10;
      } else if (sec < 13.05) {
        // Phase 6c: Deep final doubled-over laugh crunch right before losing balance!
        const crunch = smooth01(12.35, 12.80, sec);
        rotY = -0.20;
        T.hipsP[1] = -0.042 * crunch;
        T.spineR[0] = 0.46 * crunch + ha * 0.06;
        T.chestR[0] = 0.36 * crunch + ha * 0.08;
        T.headR[0]  = 0.30 * crunch + ha * 0.10;
        T.headR[2]  = ha2 * 0.16;
        bellyHold(-0.26 * crunch);
        T.thighRR[0] = -0.40 * crunch; T.shinRR[0] = 0.68 * crunch; T.footRR[0] = -0.28 * crunch;
        T.thighLR[0] = -0.40 * crunch; T.shinLR[0] = 0.68 * crunch; T.footLR[0] = -0.28 * crunch;
      } else if (sec < 13.70) {
        // Phase 7a: THE TUMBLE BACKWARD!! Launches up & flips sideways onto its round back (YXZ order)!
        const u = smooth01(13.05, 13.70, sec);
        const air = Math.sin(u * Math.PI);
        rotX = -u * Math.PI * 0.42;
        rotY = -0.20 * (1 - u) - 1.32 * u;  // Turns sideways so head lands on viewer's right (+X), feet on left (-X)!
        rotZ = air * 0.14;
        lift = air * 0.34 - u * 0.45;
        posZ = u * 0.06;
        T.spineR[0] = -0.20 * air;
        T.headR[0]  = -0.34;
        // Arms fling up in surprise during tumble then settle onto belly!
        T.armRR  = [-0.75 - air * 0.85,  0.25, -0.35 - air * 0.75];
        T.foreRR = [-0.65 - air * 0.30,  0.08,  0.42 * (1 - air)];
        T.armLR  = [-0.75 - air * 0.85, -0.25,  0.35 + air * 0.75];
        T.foreLR = [-0.65 - air * 0.30, -0.08, -0.42 * (1 - air)];
        T.thighRR[0] = -0.68 * air - 0.45 * u; T.shinRR[0] = 0.55;
        T.thighLR[0] = -0.35 * air - 0.45 * u; T.shinLR[0] = 0.85;
      } else if (sec < 16.95) {
        // Phase 7b: ROLLING ON ITS BACK IN FULL SIDE PROFILE (head right, belly up, feet kicking left!)
        const kick = Math.sin((sec - 13.70) * 15.5);
        const rock = Math.sin((sec - 13.70) * 7.2);
        rotX = -Math.PI * 0.42 + rock * 0.08;
        rotY = -1.32 + Math.sin(sec * 2.1) * 0.06;
        rotZ = rock * 0.14;
        lift = -0.45 + Math.abs(rock) * 0.03;
        posZ = 0.06;
        T.spineR[0] = -0.10 + ha * 0.06;
        T.chestR[0] = -0.12 + ha * 0.08;
        T.headR[0]  = -0.36 + ha * 0.14;
        T.headR[1]  = 0.28 + rock * 0.14;  // Peek cheekily toward viewer while roaring with laughter!
        // Both hands clutching/patting its shaking round white belly!
        bellyHold(0.22 + ha * 0.24);
        // Rapid alternating air kicks!
        T.thighRR = [-0.54 + kick * 0.44, 0, -0.10];
        T.shinRR  = [ 0.50 - kick * 0.46, 0,  0];
        T.footRR  = [ 0.26 + kick * 0.24, 0,  0];
        T.thighLR = [-0.54 - kick * 0.44, 0,  0.10];
        T.shinLR  = [ 0.50 + kick * 0.46, 0,  0];
        T.footLR  = [ 0.26 - kick * 0.24, 0,  0];
      } else {
        // Phase 7c: Adorable springy pop-up roll back onto its feet!
        const u = smooth01(16.95, 17.51, sec);
        const hop = Math.sin(u * Math.PI);
        rotX = -(1 - u) * Math.PI * 0.42;
        rotY = -(1 - u) * 1.32;
        lift = -(1 - u) * 0.45 + hop * 0.22;
        posZ = (1 - u) * 0.06;
        T.armRR = [-0.20 * hop, 0, -0.55 * hop];
        T.armLR = [-0.20 * hop, 0,  0.55 * hop];
        T.thighRR[0] = -0.32 * hop; T.shinRR[0] = 0.52 * hop;
        T.thighLR[0] = -0.32 * hop; T.shinLR[0] = 0.52 * hop;
      }
    } else {
      // Poke: startled jump-back, arms fling up in surprise, rapid head-shake!
      const env = Math.sin(p * Math.PI);
      const decay = Math.exp(-p * 2.8);
      lift = Math.sin(Math.min(1, p * 2.0) * Math.PI) * 0.16;
      T.spineR[0] = -0.22 * env;
      T.chestR[0] = -0.14 * env;
      T.headR[0] = -0.16 * env;
      T.headR[1] = Math.sin(p * Math.PI * 6) * 0.34 * decay;
      T.headR[2] = Math.sin(p * Math.PI * 5) * 0.18 * decay;
      T.armRR = [-0.35 * env, 0, -1.12 * env];
      T.foreRR = [-0.75 * env, 0, -0.25 * env];
      T.armLR = [-0.35 * env, 0,  1.12 * env];
      T.foreLR = [-0.75 * env, 0,  0.25 * env];
      T.thighRR[0] = -0.26 * env; T.shinRR[0] = 0.44 * env;
      T.thighLR[0] = -0.26 * env; T.shinLR[0] = 0.44 * env;
    }
  } else if (actType) {
    actType = null;
    actAudio = null;
  }

  // Smoothly interpolate all 14 deforming bones toward target pose
  lerpBonePos('Hips', T.hipsP[0], T.hipsP[1], T.hipsP[2], k);
  lerpBoneRot('Hips', T.hipsR[0], T.hipsR[1], T.hipsR[2], k);
  lerpBoneRot('Spine', T.spineR[0], T.spineR[1], T.spineR[2], k);
  lerpBoneRot('Chest', T.chestR[0], T.chestR[1], T.chestR[2], k);
  lerpBoneRot('Head', T.headR[0], T.headR[1], T.headR[2], k);

  lerpBoneRot('ArmR', T.armRR[0], T.armRR[1], T.armRR[2], k);
  lerpBoneRot('ForearmR', T.foreRR[0], T.foreRR[1], T.foreRR[2], k);
  lerpBoneRot('ArmL', T.armLR[0], T.armLR[1], T.armLR[2], k);
  lerpBoneRot('ForearmL', T.foreLR[0], T.foreLR[1], T.foreLR[2], k);

  lerpBoneRot('ThighR', T.thighRR[0], T.thighRR[1], T.thighRR[2], k);
  lerpBoneRot('ShinR', T.shinRR[0], T.shinRR[1], T.shinRR[2], k);
  lerpBoneRot('FootR', T.footRR[0], T.footRR[1], T.footRR[2], k);

  lerpBoneRot('ThighL', T.thighLR[0], T.thighLR[1], T.thighLR[2], k);
  lerpBoneRot('ShinL', T.shinLR[0], T.shinLR[1], T.shinLR[2], k);
  lerpBoneRot('FootL', T.footLR[0], T.footLR[1], T.footLR[2], k);

  return { lift, posZ, rotX, rotY, rotZ };
}

function initMascot3D() {
  const container = document.getElementById('mascot-3d-container');
  const canvas = document.getElementById('mascot-3d-canvas');
  const loading = document.getElementById('mascot-3d-loading');
  if (!container || !canvas) return;

  const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xbfeaff);

  camera = new THREE.PerspectiveCamera(44, w / h, 0.1, 100);
  camera.position.set(0, 0.55, 3.1);
  camera.lookAt(0, 0.05, 0);

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(w, h, false);

  keyLight = new THREE.DirectionalLight(0xffffff, 2.1); keyLight.position.set(2, 3, 2.5); scene.add(keyLight);
  fillLight = new THREE.DirectionalLight(0xfff8e6, 1.05); fillLight.position.set(-2.2, 1.2, 1.6); scene.add(fillLight);
  rimLight = new THREE.DirectionalLight(0xffe7b3, 0.65); rimLight.position.set(0, 1.4, -2.4); scene.add(rimLight);
  hemiLight = new THREE.HemisphereLight(0xe8f6ff, 0xa8e09e, 0.95); scene.add(hemiLight);
  partyLightA = new THREE.PointLight(0xff4db8, 0, 8); partyLightA.position.set(2, 1.6, 1.5); scene.add(partyLightA);
  partyLightB = new THREE.PointLight(0x38e8ff, 0, 8); partyLightB.position.set(-2, 1.4, 1.5); scene.add(partyLightB);

  buildPedestal();
  buildParticles();
  buildAccessories();

  // Placeholder fallback frog while GLB parses
  const bodyGeo = new THREE.SphereGeometry(0.72, 24, 24);
  bodyGeo.scale(0.85, 1.12, 0.65);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffd54d, roughness: 0.68, metalness: 0.04 });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  placeholderGroup = new THREE.Group();
  placeholderGroup.add(body);
  scene.add(placeholderGroup);
  frogGroup = placeholderGroup;

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.enableZoom = true;
  controls.minDistance = 2.0;
  controls.maxDistance = 4.4;
  controls.enablePan = false;
  controls.maxPolarAngle = Math.PI * 0.62;
  controls.minPolarAngle = Math.PI * 0.2;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.0;

  let downX = 0, downY = 0;
  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointerNX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
  }, { passive: true });
  canvas.addEventListener('pointerleave', () => { pointerNX = 0; pointerNY = 0; });
  canvas.addEventListener('pointerdown', (e) => { downX = e.clientX; downY = e.clientY; });
  canvas.addEventListener('pointerup', (e) => {
    if (!frogGroup) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 12) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(x, y), camera);
    const hits = raycaster.intersectObject(frogGroup, true);
    if (hits.length) {
      triggerMascotAction('poke');
      if (typeof window.__onMascotPoke === 'function') window.__onMascotPoke();
    }
  });

  if (loading) loading.style.display = 'block';
  const overlay = document.getElementById('mascot-screen');
  if (overlay) overlay.classList.add('mascot-3d-loading');
  isInitialized = true;

  const resize = () => {
    if (!renderer || !container) return;
    const width = Math.max(1, container.clientWidth), height = Math.max(1, container.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  };
  window.addEventListener('resize', resize);

  setMascotTheme(currentTheme);
  setMascotHat(currentHat);
  loadMascotModel('naiwa/naiwa3d/naiwa_rigged.glb');
}

function animate() {
  if (!isAnimating) return;
  animationFrame = requestAnimationFrame(animate);
  const now = performance.now(), t = now * 0.001;
  const dt = lastAnimationTime ? Math.min(0.05, (now - lastAnimationTime) / 1000) : 0.016;
  lastAnimationTime = now;

  if (mixer) mixer.update(dt);

  smoothLookX += (pointerNX - smoothLookX) * Math.min(1, dt * 6);
  smoothLookY += (pointerNY - smoothLookY) * Math.min(1, dt * 6);

  if (pedestalGroup) {
    pedestalGroup.position.y = -1.04 + Math.sin(t * 1.5) * 0.02;
  }

  if (currentTheme === 'party' && partyLightA && partyLightB) {
    partyLightA.position.set(Math.cos(t * 2.5) * 2.4, 1.5, Math.sin(t * 2.5) * 2.4);
    partyLightB.position.set(Math.cos(t * 2.5 + Math.PI) * 2.4, 1.3, Math.sin(t * 2.5 + Math.PI) * 2.4);
  }

  if (particlePoints) {
    const arr = particlePoints.geometry.attributes.position.array;
    const mode = THEMES[currentTheme].pMode;
    for (let i = 0; i < particleMeta.length; i++) {
      const m = particleMeta[i];
      if (mode === 'fall') {
        m.y -= m.spd * dt * 0.85;
        if (m.y < -1.5) m.y = 1.7;
        arr[i * 3] = m.x + Math.sin(t * 1.4 + m.phase) * m.rad;
        arr[i * 3 + 1] = m.y;
        arr[i * 3 + 2] = m.z + Math.cos(t * 1.1 + m.phase) * m.rad * 0.6;
      } else if (mode === 'firefly') {
        arr[i * 3] = m.x + Math.sin(t * m.spd * 2 + m.phase) * 0.35;
        arr[i * 3 + 1] = m.y + Math.cos(t * m.spd * 1.6 + m.phase) * 0.25;
        arr[i * 3 + 2] = m.z + Math.sin(t * m.spd * 1.8 + m.phase * 2) * 0.35;
      } else {
        m.y += m.spd * dt * (mode === 'party' ? 1.15 : 0.65);
        if (m.y > 1.7) m.y = -1.5;
        arr[i * 3] = m.x + Math.sin(t + m.phase) * m.rad;
        arr[i * 3 + 1] = m.y;
        arr[i * 3 + 2] = m.z;
      }
    }
    particlePoints.geometry.attributes.position.needsUpdate = true;
  }

  // Milk orb flies straight into the frog's hands/mouth!
  if (milkState && milkOrb) {
    milkState.t += dt;
    const p = Math.min(1, milkState.t / milkState.dur);
    const inv = 1 - p;
    milkOrb.position.set(
      0,
      inv * inv * (-0.25) + 2 * inv * p * 0.92 + p * p * 0.56,
      inv * 2.0 + p * 0.36,
    );
    milkOrb.scale.setScalar(1 - p * 0.45);
    if (p >= 1) {
      scene.remove(milkOrb);
      milkOrb = null;
      milkState = null;
      spawn3DSparks(0xffffff, 16);
      spawn3DSparks(0xffe066, 10);
    }
  }

  for (let i = sparkBurst.length - 1; i >= 0; i--) {
    const s = sparkBurst[i];
    s.age += dt;
    const p = s.age / s.dur;
    if (p >= 1) {
      scene.remove(s.mesh);
      s.mesh.material.dispose();
      sparkBurst.splice(i, 1);
      continue;
    }
    s.mesh.position.x += s.vx * dt;
    s.mesh.position.y += s.vy * dt;
    s.mesh.position.z += s.vz * dt;
    s.vy -= 2.6 * dt;
    s.mesh.scale.setScalar(1 - p * 0.75);
    s.mesh.material.opacity = 1 - p;
  }

  if (frogGroup) {
    const pedY = pedestalGroup ? pedestalGroup.position.y + 1.04 : 0;
    const { lift, posZ, rotX, rotY, rotZ } = updateSkeleton(now, t, dt);
    const rk = Math.min(1, dt * 16);
    frogGroup.position.y += (pedY + lift - frogGroup.position.y) * rk;
    frogGroup.position.z += (posZ - frogGroup.position.z) * rk;
    frogGroup.rotation.x += (rotX - frogGroup.rotation.x) * rk;
    if (actType === 'dance' && rotY > 0.01) {
      frogGroup.rotation.y = rotY;
    } else {
      frogGroup.rotation.y += (rotY - frogGroup.rotation.y) * rk;
    }
    frogGroup.rotation.z += (rotZ - frogGroup.rotation.z) * rk;

    if (hatMeshes.halo && hatMeshes.halo.visible) {
      hatMeshes.halo.position.y = Math.sin(t * 3.2) * 0.035;
      hatMeshes.halo.rotation.y = t * 0.8;
    }
    if (shadowMesh) {
      if (lift < -0.12) {
        shadowMesh.scale.set(1.32, 1.04, 1);
        shadowMesh.material.opacity = 0.88;
      } else {
        const shScale = Math.max(0.55, 1 - Math.max(0, lift) * 1.05);
        shadowMesh.scale.setScalar(shScale);
        shadowMesh.material.opacity = Math.max(0.24, 0.92 - Math.max(0, lift) * 1.4);
      }
    }
  }

  controls.update();
  renderer.render(scene, camera);
}

function startMascot3D() {
  if (!isInitialized) {
    try { initMascot3D(); }
    catch (err) {
      console.error('[mascot3d] WebGL initialization failed:', err);
      const overlay = document.getElementById('mascot-screen');
      if (overlay) overlay.classList.remove('mascot-3d-ready', 'mascot-3d-loading');
      const ld = document.getElementById('mascot-3d-loading');
      if (ld) ld.textContent = '当前浏览器无法显示 3D 模型';
      return;
    }
  }
  if (isAnimating) return;
  isAnimating = true;
  lastAnimationTime = 0;
  animate();
}

function stopMascot3D() {
  isAnimating = false;
  if (animationFrame) cancelAnimationFrame(animationFrame);
  animationFrame = 0;
}

function loadMascotModel(glbUrl) {
  const loader = new GLTFLoader();
  const overlay = document.getElementById('mascot-screen');
  const loading = document.getElementById('mascot-3d-loading');
  const progress = document.getElementById('mascot-3d-progress-fill');
  const pct = document.getElementById('mascot-3d-progress-pct');

  const onLoaded = (gltf) => {
    const model = gltf.scene;
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(maxDim) || maxDim <= 0) { onError(new Error('模型尺寸无效')); return; }

    const scale = 1.82 / maxDim;
    model.scale.setScalar(scale);
    const minY = box.min.y * scale;
    const offsetY = -0.92 - minY;
    model.position.set(-center.x * scale, offsetY, -center.z * scale);
    baseScale = 1;

    // Collect real named skeleton bones & rest positions
    bones = {};
    restPos = {};
    hasRig = false;
    model.traverse((obj) => {
      if (obj.isSkinnedMesh) {
        obj.frustumCulled = false; // prevent culling when jumping/dancing
      }
      if (obj.isBone && obj.name) {
        bones[obj.name] = obj;
        restPos[obj.name] = obj.position.clone();
        hasRig = true;
      }
    });

    if (mascotGroup) scene.remove(mascotGroup);
    mascotGroup = new THREE.Group();
    mascotGroup.rotation.order = 'YXZ';
    mascotGroup.add(model);
    scene.remove(placeholderGroup);
    scene.add(mascotGroup);
    frogGroup = mascotGroup;

    // Parent hatMount NATIVELY to the Head bone so every crown/bow/halo/shades follows head nods & turns!
    if (hatMount) {
      if (hatMount.parent) hatMount.parent.remove(hatMount);
      if (bones.Head) {
        hatMount.position.set(0, 0.20, 0.0);
        hatMount.scale.setScalar(1 / scale);
        bones.Head.add(hatMount);
      } else {
        hatMount.position.set(0, 0.88, 0);
        hatMount.scale.setScalar(1);
        mascotGroup.add(hatMount);
      }
    }
    setMascotHat(currentHat);

    mixer = null;
    if (gltf.animations?.length) {
      mixer = new THREE.AnimationMixer(model);
      mixer.clipAction(gltf.animations[0]).play();
    }
    if (progress) progress.style.width = '100%';
    if (pct) pct.textContent = '100%';
    if (overlay) {
      overlay.classList.remove('mascot-3d-loading');
      overlay.classList.add('mascot-3d-ready', 'mascot-glb-loaded');
    }
    if (loading) loading.style.display = 'none';

    // Friendly wave right as the rigged frog finishes loading!
    triggerMascotAction('pet');
  };

  const onError = (err) => {
    console.error('[mascot3d] GLB load failed:', err);
    if (overlay) overlay.classList.remove('mascot-3d-loading', 'mascot-3d-ready');
    if (loading) {
      loading.textContent = '3D 模型加载失败，已切换到备用形象';
      loading.style.display = 'block';
      loading.style.color = '#a15a35';
    }
  };

  if (glbUrl === 'naiwa/naiwa3d/naiwa_rigged.glb') {
    try {
      const binary = atob(builtInModelBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      loader.parse(bytes.buffer, '', onLoaded, onError);
    } catch (err) { onError(err); }
  } else {
    loader.load(glbUrl, onLoaded, (xhr) => {
      if (xhr.total > 0 && progress && pct) {
        const value = Math.round(xhr.loaded / xhr.total * 100);
        progress.style.width = value + '%';
        pct.textContent = value + '%';
      }
    }, onError);
  }
}

function setMascotAutoRotate(on) {
  if (controls) controls.autoRotate = !!on;
}
function resetMascotCamera() {
  if (!camera || !controls) return;
  camera.position.set(0, 0.55, 3.1);
  controls.target.set(0, 0.05, 0);
  controls.update();
}
function captureMascotSnapshot() {
  if (!renderer || !scene || !camera) return null;
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png');
}
// Helper for visual QA / pose previewing at an exact normalized time [0..1] (or seconds when > 1)
function previewPose(actionName, progress01) {
  if (!renderer || !scene || !camera || !hasRig) return null;
  while (sparkBurst.length) {
    const s = sparkBurst.pop();
    scene.remove(s.mesh);
    s.mesh.material.dispose();
  }
  actType = actionName;
  actAudio = null;
  actDur = actionName === 'laugh' ? 17510 : 1000;
  const fakeNow = 20000;
  actStart = fakeNow - progress01 * actDur;
  controls.autoRotate = false;
  resetMascotCamera();
  for (let i = 0; i < 45; i++) {
    const { lift, posZ, rotX, rotY, rotZ } = updateSkeleton(fakeNow, 1.0, 0.05);
    if (frogGroup) {
      frogGroup.position.set(0, lift, posZ);
      frogGroup.rotation.set(rotX, rotY, rotZ);
    }
  }
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png');
}

window.startMascot3D = startMascot3D;
window.stopMascot3D = stopMascot3D;
window.loadMascotModel = loadMascotModel;
window.Mascot3D = {
  start: startMascot3D,
  stop: stopMascot3D,
  setTheme: setMascotTheme,
  setHat: setMascotHat,
  action: triggerMascotAction,
  setAutoRotate: setMascotAutoRotate,
  resetView: resetMascotCamera,
  capture: captureMascotSnapshot,
  previewPose,
  debug: () => ({
    hasRig,
    boneNames: Object.keys(bones),
    actType,
    armLZ: bones.ArmL ? +bones.ArmL.rotation.z.toFixed(3) : 0,
    armRZ: bones.ArmR ? +bones.ArmR.rotation.z.toFixed(3) : 0,
    thighLX: bones.ThighL ? +bones.ThighL.rotation.x.toFixed(3) : 0,
    headY: bones.Head ? +bones.Head.rotation.y.toFixed(3) : 0,
  }),
};
