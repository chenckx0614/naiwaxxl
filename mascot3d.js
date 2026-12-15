import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import builtInModelBase64 from './naiwa/naiwa3d/naiwa_lite.glb';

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
let baseHatY = 0.88, modelWorldH = 1.82;
let actType = null, actStart = -9999, actDur = 0;
let milkState = null;
let pointerNX = 0, pointerNY = 0, smoothLookX = 0, smoothLookY = 0;

// Shared GPU soft-body shader uniforms (drives living jelly squash, bend, twist, arm-wave, breathing, gulp!)
const deformUniforms = {
  uMaxZ:     { value: 0.0 },
  uSpanZ:    { value: 1.072 },
  uHalfX:    { value: 0.316 },
  uBreath:   { value: 0.0 },
  uSquash:   { value: 0.0 },
  uBendZ:    { value: 0.0 },
  uBendX:    { value: 0.0 },
  uTwist:    { value: 0.0 },
  uArmWave:  { value: 0.0 },
  uArmLift:  { value: 0.0 },
  uGulpAmt:  { value: 0.0 },
  uGulpPos:  { value: 0.5 },
};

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

function attachSoftBodyShader(mesh) {
  if (!mesh || !mesh.material) return;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  if (bb) {
    deformUniforms.uMaxZ.value = bb.max.z;
    deformUniforms.uSpanZ.value = Math.max(0.01, bb.max.z - bb.min.z);
    deformUniforms.uHalfX.value = Math.max(0.01, (bb.max.x - bb.min.x) * 0.5);
  }
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  mats.forEach((mat) => {
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, deformUniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uMaxZ;
          uniform float uSpanZ;
          uniform float uHalfX;
          uniform float uBreath;
          uniform float uSquash;
          uniform float uBendZ;
          uniform float uBendX;
          uniform float uTwist;
          uniform float uArmWave;
          uniform float uArmLift;
          uniform float uGulpAmt;
          uniform float uGulpPos;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float _h = clamp((uMaxZ - transformed.z) / max(0.001, uSpanZ), 0.0, 1.0);
          float _h2 = _h * _h;
          // 1. Rhythmic belly breathing
          float _belly = sin(_h * 3.14159265);
          transformed.x *= 1.0 + uBreath * _belly;
          transformed.y *= 1.0 + uBreath * 1.45 * _belly;
          // 2. Milk swallow bulge traveling down torso
          if (uGulpAmt > 0.001) {
            float _g = uGulpAmt * exp(-pow((_h - uGulpPos) * 7.0, 2.0));
            transformed.x *= 1.0 + _g;
            transformed.y *= 1.0 + _g * 1.5;
          }
          // 3. Volume-preserving elastic squash & stretch anchored at feet
          float _sy = max(0.58, 1.0 + uSquash);
          float _sxz = inversesqrt(_sy);
          transformed.z = uMaxZ - (uMaxZ - transformed.z) * _sy;
          transformed.x *= _sxz;
          transformed.y *= _sxz;
          // 4. Arm / side-limb cheering & dancing wave
          float _side = smoothstep(0.36 * uHalfX, 0.90 * uHalfX, abs(transformed.x))
                      * sin(clamp((_h - 0.20) / 0.62, 0.0, 1.0) * 3.14159265);
          float _sx = transformed.x >= 0.0 ? 1.0 : -1.0;
          transformed.z -= (uArmWave * _sx + uArmLift) * _side * 0.16 * uSpanZ;
          // 5. Progressive torso twist (hips/shoulders wiggle while feet stay planted)
          float _tw = uTwist * _h2;
          float _ct = cos(_tw), _st = sin(_tw);
          vec2 _xy = vec2(transformed.x * _ct - transformed.y * _st,
                          transformed.x * _st + transformed.y * _ct);
          transformed.x = _xy.x;
          transformed.y = _xy.y;
          // 6. Elastic upper-body bend (side sway + forward nod / backward recoil)
          transformed.x += uBendZ * _h2 * uSpanZ * 0.34;
          transformed.y += uBendX * _h2 * uSpanZ * 0.32;
          transformed.z += (uBendZ * uBendZ + uBendX * uBendX) * _h2 * uSpanZ * 0.08;`
        );
    };
    mat.customProgramCacheKey = () => 'naiwa-softbody-v1';
    mat.needsUpdate = true;
  });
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
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.21, 0.14, 24), goldMat);
  band.position.y = 0.06;
  crown.add(band);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.16, 4), goldMat);
    spike.position.set(Math.cos(a) * 0.2, 0.18, Math.sin(a) * 0.2);
    crown.add(spike);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 10), i % 2 ? gemBlue : gemRed);
    tip.position.set(Math.cos(a) * 0.2, 0.26, Math.sin(a) * 0.2);
    crown.add(tip);
  }
  crown.visible = false;
  hatMeshes.crown = crown;

  const bow = new THREE.Group();
  const bowMat = new THREE.MeshStandardMaterial({ color: 0xff6b9d, roughness: 0.45, metalness: 0.05 });
  const loopGeo = new THREE.SphereGeometry(0.14, 16, 16);
  loopGeo.scale(1.25, 0.75, 0.65);
  const loopL = new THREE.Mesh(loopGeo, bowMat); loopL.position.set(-0.14, 0.08, 0.04); loopL.rotation.z = 0.25;
  const loopR = new THREE.Mesh(loopGeo, bowMat); loopR.position.set(0.14, 0.08, 0.04); loopR.rotation.z = -0.25;
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.075, 14, 14), new THREE.MeshStandardMaterial({ color: 0xff477e, roughness: 0.4 }));
  knot.position.set(0, 0.07, 0.08);
  bow.add(loopL, loopR, knot);
  bow.visible = false;
  hatMeshes.bow = bow;

  const halo = new THREE.Group();
  const haloMat = new THREE.MeshStandardMaterial({
    color: 0xffe67a, emissive: 0xffb830, emissiveIntensity: 0.75, roughness: 0.25, metalness: 0.4,
  });
  const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.038, 12, 36), haloMat);
  haloRing.rotation.x = Math.PI / 2;
  haloRing.position.y = 0.26;
  halo.add(haloRing);
  halo.visible = false;
  hatMeshes.halo = halo;

  const tophat = new THREE.Group();
  const feltMat = new THREE.MeshStandardMaterial({ color: 0x242636, roughness: 0.72, metalness: 0.08 });
  const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xe63956, roughness: 0.45 });
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 28), feltMat); brim.position.y = 0.02;
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.22, 0.34, 28), feltMat); cyl.position.y = 0.2;
  const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.232, 0.228, 0.07, 28), ribbonMat); rib.position.y = 0.08;
  tophat.add(brim, cyl, rib);
  tophat.rotation.z = -0.1;
  tophat.visible = false;
  hatMeshes.tophat = tophat;

  const shades = new THREE.Group();
  const lensMat = new THREE.MeshStandardMaterial({ color: 0x111522, roughness: 0.12, metalness: 0.85 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xffd24d, roughness: 0.3, metalness: 0.75 });
  const lensGeo = new THREE.BoxGeometry(0.26, 0.16, 0.05);
  const lensL = new THREE.Mesh(lensGeo, lensMat); lensL.position.set(-0.19, 0, 0);
  const lensR = new THREE.Mesh(lensGeo, lensMat); lensR.position.set(0.19, 0, 0);
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.05), frameMat); bridge.position.set(0, 0.02, 0);
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.032, 0.055), frameMat); bar.position.set(0, 0.075, 0.005);
  shades.add(lensL, lensR, bridge, bar);
  shades.position.set(0, -0.52, 0.44);
  shades.visible = false;
  hatMeshes.shades = shades;

  hatMount = new THREE.Group();
  hatMount.position.set(0, baseHatY, 0);
  Object.values(hatMeshes).forEach((m) => hatMount.add(m));
}

function attachHatMountTo(parent, topY, frontZ) {
  if (!hatMount) return;
  if (hatMount.parent) hatMount.parent.remove(hatMount);
  baseHatY = topY;
  hatMount.position.set(0, topY, 0);
  if (hatMeshes.shades) {
    hatMeshes.shades.position.set(0, -0.52, Math.max(0.38, frontZ));
  }
  parent.add(hatMount);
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
  const geo = new THREE.SphereGeometry(0.05, 8, 8);
  const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 1 });
  for (let i = 0; i < count; i++) {
    const m = new THREE.Mesh(geo, mat.clone());
    const ang = (i / count) * Math.PI * 2 + Math.random() * 0.4;
    const spd = 0.85 + Math.random() * 0.9;
    m.position.set(0, 0.3, 0.15);
    scene.add(m);
    sparkBurst.push({
      mesh: m,
      vx: Math.cos(ang) * spd,
      vy: 1.2 + Math.random() * 1.15,
      vz: Math.sin(ang) * spd,
      age: 0, dur: 0.78 + Math.random() * 0.22,
    });
  }
}

function triggerMascotAction(type) {
  const now = performance.now();
  actType = type || 'poke';
  actStart = now;
  if (actType === 'pet') {
    actDur = 1400;
    spawn3DSparks(0xff7aa8, 14);
  } else if (actType === 'dance') {
    actDur = 3200;
    spawn3DSparks(0xffe066, 16);
  } else if (actType === 'feed') {
    actDur = 1650;
    if (milkOrb) { scene.remove(milkOrb); milkOrb = null; }
    const mGeo = new THREE.SphereGeometry(0.16, 16, 16);
    const mMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, emissive: 0xdff5ff, emissiveIntensity: 0.55, roughness: 0.16,
    });
    milkOrb = new THREE.Mesh(mGeo, mMat);
    milkOrb.position.set(0.12, -0.32, 2.05);
    scene.add(milkOrb);
    milkState = { t: 0, dur: 0.44 };
  } else {
    actDur = 860;
    spawn3DSparks(0x9ce3ff, 10);
  }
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
  camera.position.set(0, 0.65, 3.05);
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

  // Placeholder fallback frog
  const bodyGeo = new THREE.SphereGeometry(0.72, 28, 28);
  bodyGeo.scale(0.85, 1.12, 0.65);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffd54d, roughness: 0.68, metalness: 0.04 });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  const eyeGeo = new THREE.SphereGeometry(0.085, 14, 14);
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.3 });
  const leftEye = new THREE.Mesh(eyeGeo, eyeMat); leftEye.position.set(-0.24, 0.32, 0.42);
  const rightEye = new THREE.Mesh(eyeGeo, eyeMat); rightEye.position.set(0.24, 0.32, 0.42);
  placeholderGroup = new THREE.Group();
  placeholderGroup.add(body, leftEye, rightEye);
  scene.add(placeholderGroup);
  frogGroup = placeholderGroup;
  attachHatMountTo(placeholderGroup, 0.78, 0.46);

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
  controls.autoRotateSpeed = 1.15;

  // Subtle curious head look-at toward pointer + tap to poke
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
  loadMascotModel('naiwa/naiwa3d/naiwa_lite.glb');
}

function animate() {
  if (!isAnimating) return;
  animationFrame = requestAnimationFrame(animate);
  const now = performance.now(), t = now * 0.001;
  const dt = lastAnimationTime ? Math.min(0.05, (now - lastAnimationTime) / 1000) : 0.016;
  lastAnimationTime = now;

  if (mixer) mixer.update(dt);

  // Smooth pointer look-at damping
  smoothLookX += (pointerNX - smoothLookX) * Math.min(1, dt * 5);
  smoothLookY += (pointerNY - smoothLookY) * Math.min(1, dt * 5);

  if (pedestalGroup) {
    pedestalGroup.position.y = -1.04 + Math.sin(t * 1.6) * 0.025;
  }

  if (currentTheme === 'party' && partyLightA && partyLightB) {
    partyLightA.position.set(Math.cos(t * 2.5) * 2.4, 1.5, Math.sin(t * 2.5) * 2.4);
    partyLightB.position.set(Math.cos(t * 2.5 + Math.PI) * 2.4, 1.3, Math.sin(t * 2.5 + Math.PI) * 2.4);
  }

  // Ambient particles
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

  // Milk orb flight
  if (milkState && milkOrb) {
    milkState.t += dt;
    const p = Math.min(1, milkState.t / milkState.dur);
    const inv = 1 - p;
    milkOrb.position.set(
      inv * 0.12,
      inv * inv * (-0.32) + 2 * inv * p * 0.88 + p * p * 0.22,
      inv * 2.05 + p * 0.28,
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

  // 3D sparks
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

  // Soft-body living motion + expressive action choreography
  if (frogGroup) {
    const pedY = pedestalGroup ? pedestalGroup.position.y + 1.04 : 0;
    let lift = 0, rotY = 0;
    let breath = Math.sin(t * 2.7) * 0.045;
    let squash = Math.sin(t * 2.7 - 0.5) * 0.025;
    let bendZ = Math.sin(t * 1.45) * 0.065 + smoothLookX * 0.09;
    let bendX = Math.sin(t * 1.1) * 0.03 - smoothLookY * 0.07;
    let twist = Math.sin(t * 1.2) * 0.05 + smoothLookX * 0.12;
    let armWave = Math.sin(t * 2.4) * 0.14;
    let armLift = 0;
    let gulpAmt = 0, gulpPos = 0.5;

    const elapsedAct = now - actStart;
    if (actType && elapsedAct >= 0 && elapsedAct < actDur) {
      const p = elapsedAct / actDur;
      if (actType === 'pet') {
        // Phase 1: Cozy head pat squish down; Phase 2: Joyful spring jump + 360 spin + cheering arms
        if (p < 0.28) {
          const q = p / 0.28;
          const s = Math.sin(q * Math.PI);
          squash = -0.30 * s;
          bendX = 0.16 * s;
          armLift = 0.45 * s;
        } else {
          const q = (p - 0.28) / 0.72;
          const hop = Math.sin(q * Math.PI);
          lift = hop * 0.34;
          rotY = (1 - Math.pow(1 - q, 2)) * Math.PI * 2;
          squash = Math.sin(q * Math.PI * 2.5) * 0.22 * (1 - q * 0.4);
          bendZ = Math.sin(q * Math.PI * 4) * 0.28 * (1 - q * 0.3);
          twist = Math.sin(q * Math.PI * 4) * 0.32 * (1 - q * 0.3);
          armLift = 0.95 * hop;
          armWave = Math.sin(q * Math.PI * 8) * 0.65;
        }
      } else if (actType === 'feed') {
        // Phase 1: Lean forward & catch milk; Phase 2: Visible swallow gulp wave; Phase 3: Double happy hops!
        if (p < 0.28) {
          const q = p / 0.28;
          const s = Math.sin(q * Math.PI * 0.5);
          bendX = 0.30 * s;
          squash = 0.14 * s;
          armLift = 0.85 * s;
        } else if (p < 0.58) {
          const q = (p - 0.28) / 0.30;
          gulpAmt = Math.sin(q * Math.PI) * 0.34;
          gulpPos = 0.82 - q * 0.52;
          squash = -0.22 * Math.sin(q * Math.PI);
          bendX = (1 - q) * 0.22;
          armLift = 0.5;
        } else {
          const q = (p - 0.58) / 0.42;
          const hop = Math.abs(Math.sin(q * Math.PI * 2));
          lift = hop * 0.36;
          squash = (hop - 0.35) * 0.34;
          bendZ = Math.sin(q * Math.PI * 4) * 0.26;
          armLift = 0.85 * hop;
          armWave = Math.sin(q * Math.PI * 6) * 0.75;
        }
      } else if (actType === 'dance') {
        // 3.2s full groovy rubber-hose dance: beat hops + side bend + hip twist + alternating arms + mid spin!
        const env = Math.min(1, p * 8) * Math.min(1, (1 - p) * 6);
        const beat = p * Math.PI * 8;
        const hop = Math.abs(Math.sin(beat));
        lift = hop * 0.28 * env;
        squash = (hop - 0.38) * 0.34 * env;
        bendZ = Math.sin(beat * 0.5) * 0.52 * env;
        bendX = Math.cos(beat) * 0.14 * env;
        twist = Math.sin(beat * 0.5) * 0.58 * env;
        armWave = Math.sin(beat) * 1.15 * env;
        armLift = 0.55 * env;
        // Celebratory 360 spin in middle of dance
        if (p > 0.35 && p < 0.72) {
          const sq = (p - 0.35) / 0.37;
          rotY = (sq < 0.5 ? 2 * sq * sq : 1 - Math.pow(-2 * sq + 2, 2) / 2) * Math.PI * 2;
        }
      } else {
        // Poke: startled backward recoil + hilarious decaying jelly-pudding jiggle!
        const decay = Math.exp(-p * 3.8);
        lift = Math.sin(Math.min(1, p * 2.2) * Math.PI) * 0.20;
        bendX = -0.44 * Math.sin(Math.min(1, p * 1.8) * Math.PI) * decay;
        squash = Math.cos(p * Math.PI * 7) * 0.30 * decay;
        bendZ = Math.sin(p * Math.PI * 6) * 0.34 * decay;
        twist = Math.sin(p * Math.PI * 5) * 0.32 * decay;
        armLift = 1.0 * decay;
        armWave = Math.sin(p * Math.PI * 8) * 0.65 * decay;
      }
    } else if (actType) {
      actType = null;
    }

    // Feed live deformation uniforms to GPU vertex shader
    deformUniforms.uBreath.value = breath;
    deformUniforms.uSquash.value = squash;
    deformUniforms.uBendZ.value = bendZ;
    deformUniforms.uBendX.value = bendX;
    deformUniforms.uTwist.value = twist;
    deformUniforms.uArmWave.value = armWave;
    deformUniforms.uArmLift.value = armLift;
    deformUniforms.uGulpAmt.value = gulpAmt;
    deformUniforms.uGulpPos.value = gulpPos;

    frogGroup.position.y = pedY + lift;
    frogGroup.rotation.set(0, rotY, 0);
    // Keep placeholder fallback lively too if GLB hasn't finished yet
    if (frogGroup === placeholderGroup) {
      const sy = Math.max(0.65, 1 + squash);
      const sxz = 1 / Math.sqrt(sy);
      frogGroup.scale.set(baseScale * sxz, baseScale * sy, baseScale * sxz);
      frogGroup.rotation.set(bendX * 0.5, rotY + twist * 0.5, -bendZ * 0.5);
    } else {
      frogGroup.scale.setScalar(baseScale);
    }

    // Sync hatMount precisely to the deformed top of the frog's head (h = 1.0)
    if (hatMount) {
      const hSpan = modelWorldH;
      hatMount.position.set(
        bendZ * 0.34 * hSpan,
        baseHatY + squash * hSpan * 0.96 - (bendZ * bendZ + bendX * bendX) * 0.08 * hSpan,
        bendX * 0.32 * hSpan,
      );
      hatMount.rotation.set(bendX * 0.62, -twist, -bendZ * 0.68);
    }

    if (hatMeshes.halo && hatMeshes.halo.visible) {
      hatMeshes.halo.position.y = Math.sin(t * 3.2) * 0.04;
      hatMeshes.halo.rotation.y = t * 0.8;
    }
    if (shadowMesh) {
      const shScale = Math.max(0.55, (1 - lift * 0.95) * (1 - squash * 0.45));
      shadowMesh.scale.setScalar(shScale);
      shadowMesh.material.opacity = Math.max(0.24, 0.92 - lift * 1.4);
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
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(maxDim) || maxDim <= 0) { onError(new Error('模型尺寸无效')); return; }
    const scale = 1.82 / maxDim;
    model.scale.setScalar(scale);
    const minY = box.min.y * scale;
    const maxY = box.max.y * scale;
    const offsetY = -0.92 - minY;
    model.position.set(-center.x * scale, offsetY, -center.z * scale);
    modelWorldH = maxY - minY;
    baseScale = 1;

    // Inject GPU soft-body deformation shader onto every mesh in the sculpt!
    model.traverse((obj) => {
      if (obj.isMesh) attachSoftBodyShader(obj);
    });

    if (mascotGroup) scene.remove(mascotGroup);
    mascotGroup = new THREE.Group();
    mascotGroup.add(model);
    scene.remove(placeholderGroup);
    scene.add(mascotGroup);
    frogGroup = mascotGroup;

    const topY = maxY + offsetY - 0.04;
    const frontZ = (size.z * scale) * 0.47;
    attachHatMountTo(mascotGroup, topY, frontZ);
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
    // Play a cheerful welcome hop right as the 3D frog appears!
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

  if (glbUrl === 'naiwa/naiwa3d/naiwa_lite.glb') {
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
  camera.position.set(0, 0.65, 3.05);
  controls.target.set(0, 0.05, 0);
  controls.update();
}
function captureMascotSnapshot() {
  if (!renderer || !scene || !camera) return null;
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
  debug: () => ({
    actType,
    deform: {
      breath: +deformUniforms.uBreath.value.toFixed(3),
      squash: +deformUniforms.uSquash.value.toFixed(3),
      bendZ: +deformUniforms.uBendZ.value.toFixed(3),
      bendX: +deformUniforms.uBendX.value.toFixed(3),
      twist: +deformUniforms.uTwist.value.toFixed(3),
      armWave: +deformUniforms.uArmWave.value.toFixed(3),
      armLift: +deformUniforms.uArmLift.value.toFixed(3),
    },
    frogY: frogGroup ? +frogGroup.position.y.toFixed(3) : 0,
  }),
};
