// viewer.js — pin the extruded card to a .mind target.
//
// MindAR hard-requires WebGL and *hangs* instead of rejecting when it isn't
// available (tfjs can't init). preflightWebGL() catches that up front.
import * as THREE from 'three';
import 'mind-ar/dist/mindar-image-three.prod.js';
import { fromJSON } from './card.js';
import { loadSession } from './store.js';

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

function showError(message) {
  errEl.textContent = message;
  bootEl.hidden = false;
  hudEl.hidden = true;
}

/** Error objects from the camera stack are sometimes plain `undefined`. */
function reason(err, fallback) {
  return err?.message ?? (typeof err === 'string' ? err : null) ?? fallback;
}

/**
 * Start MindAR, but fail loudly with a timeout instead of hanging silently.
 */
function startWithTimeout(mindar, ms = 15_000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`tracking timed out after ${ms / 1000}s — camera permission denied or no WebGL`)),
      ms,
    );
  });
  return Promise.race([mindar.start(), timeout]).finally(() => clearTimeout(timer));
}

/** Fallback object for when we have a .mind but no card data. */
function fallbackShape() {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(0.3, 32, 24),
    new THREE.MeshStandardMaterial({
      color: 0x35e0ff, metalness: 0.2, roughness: 0.4,
      emissive: 0x35e0ff, emissiveIntensity: 0.2,
    }),
  );
  body.position.y = 0.32;
  group.add(body);
  return group;
}

async function run(targetSrc, targetName, card) {
  try {
    preflightWebGL();
  } catch (err) {
    showError(reason(err, 'WebGL is not available in this browser.'));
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

  scene.add(new THREE.HemisphereLight(0xffffff, 0x30364a, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(1.3, 1.8, 2.6);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x8fb6ff, 0.9);
  fill.position.set(-2, -0.6, 1.2);
  scene.add(fill);

  const anchor = mindar.addAnchor(0);

  let object;
  if (card) {
    try {
      const built = await fromJSON(card);
      object = built.mesh;
      if (built.shape?.title) statusEl.textContent = built.shape.title.toLowerCase() + ' — searching…';
    } catch (err) {
      console.error('card failed to build', err);
    }
  }
  if (!object) object = fallbackShape();

  // Sit the card above the target plane so it reads as a pop-up, not a decal.
  object.position.y = 0.5;
  anchor.group.add(object);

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
    showError(reason(err, 'the camera could not start — check the permission and try again'));
    return;
  }

  const clock = new THREE.Clock();
  const baseY = object.position.y;
  renderer.setAnimationLoop(() => {
    const t = clock.getElapsedTime();
    object.position.y = baseY + Math.sin(t * 1.4) * 0.012;
    object.rotation.y = Math.sin(t * 0.7) * 0.12;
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
    const url = URL.createObjectURL(new Blob([reader.result], { type: 'application/octet-stream' }));
    run(url, file.name.replace(/\.[^.]+$/, ''), null);
  };
  reader.readAsArrayBuffer(file);
});

(async function boot() {
  if (!MindARThree) {
    showError('MindAR failed to load. This build needs a browser with WebGL.');
    return;
  }

  let session;
  try {
    session = await loadSession();
  } catch (err) {
    console.warn('could not read the saved session', err);
  }

  if (session?.mind) {
    const url = URL.createObjectURL(session.mind);
    run(url, session.name ?? null, session.card ?? null);
  }
})();
