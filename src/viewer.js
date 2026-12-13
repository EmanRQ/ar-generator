// viewer.js — anchor 3D to a .mind target.
//
// MindAR hard-requires WebGL and *hangs* instead of rejecting when it isn't
// available (tfjs can't init). preflightWebGL() catches that up front.
import * as THREE from 'three';
import 'mind-ar/dist/mindar-image-three.prod.js';

const { MindARThree } = window.MINDAR?.IMAGE ?? {};
const arEl = document.getElementById('ar');
const hudEl = document.getElementById('hud');
const bootEl = document.getElementById('boot');
const fileEl = document.getElementById('file');
const statusEl = document.getElementById('status');
const errEl = document.getElementById('err');
const backEl = document.getElementById('back');

function preflightWebGL() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
  if (!gl) throw new Error('WebGL is not available in this browser.');
}

function bytesToBase64(bytes) {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * Start MindAR, but fail loudly with a timeout instead of hanging silently.
 */
function startWithTimeout(mindar, ms = 15_000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`tracking timed out after ${ms/1000}s — camera permission denied or no WebGL`)), ms);
  });
  return Promise.race([mindar.start(), timeout]).finally(() => clearTimeout(timer));
}

async function run(targetSrc, targetName) {
  try {
    preflightWebGL();
  } catch (err) {
    errEl.textContent = err.message;
    return;
  }

  bootEl.hidden = true;
  hudEl.hidden = false;
  statusEl.textContent = 'starting camera…';

  const mindar = new MindARThree({
    container: arEl,
    imageTargetSrc: targetSrc,
    uiLoading: 'no',
    uiScanning: 'no',
    uiError: 'no',
    maxTrack: 1,
    missTolerance: 8,
    warmupTolerance: 4,
  });

  const { renderer, scene, camera } = mindar;

  scene.add(new THREE.HemisphereLight(0xbfe6ff, 0x201008, 1.2));
  const key = new THREE.DirectionalLight(0xffffff, 2.0);
  key.position.set(1.4, 3, 2.6);
  scene.add(key);

  // The 3D object anchored to the image. A simple spinning shape — swap this
  // for whatever the project needs (extruded outline, model, etc.).
  const anchor = mindar.addAnchor(0);
  const shape = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x35e0ff, metalness: 0.2, roughness: 0.4,
    emissive: 0x35e0ff, emissiveIntensity: 0.2,
  });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.3, 32, 24), bodyMat);
  body.scale.y = 0.85;
  body.position.y = 0.32;
  shape.add(body);

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.38, 0.03, 16, 48),
    new THREE.MeshStandardMaterial({ color: 0xff5a3c, metalness: 0.3, roughness: 0.35 })
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.01;
  shape.add(ring);

  anchor.group.add(shape);

  anchor.onTargetFound = () => {
    statusEl.textContent = `locked${targetName ? ' — ' + targetName : ''}`;
  };
  anchor.onTargetLost = () => {
    statusEl.textContent = 'searching…';
  };

  try {
    await startWithTimeout(mindar);
  } catch (err) {
    console.error(err);
    errEl.textContent = err.message;
    bootEl.hidden = false;
    hudEl.hidden = true;
    return;
  }

  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const t = clock.getElapsedTime();
    shape.rotation.y = t * 0.5;
    shape.position.y = Math.sin(t * 1.6) * 0.02;
    renderer.render(scene, camera);
  });
}

// --- boot ----------------------------------------------------------------

backEl.addEventListener('click', () => {
  location.href = './index.html';
});

fileEl.addEventListener('change', () => {
  const file = fileEl.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const bytes = new Uint8Array(reader.result);
    run(URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' })),
        file.name.replace(/\.[^.]+$/, ''));
  };
  reader.readAsArrayBuffer(file);
});

// If the generator just produced a target, auto-launch.
const cached = sessionStorage.getItem('ar-target');
const cachedName = sessionStorage.getItem('ar-target-name') ?? null;
if (cached && MindARThree) {
  run(cached, cachedName);
} else if (!MindARThree) {
  errEl.textContent = 'MindAR failed to load. This build needs a browser with WebGL.';
}
