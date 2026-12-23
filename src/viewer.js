// viewer.js — pin the extruded card to a .mind target.
//
// MindAR hard-requires WebGL and *hangs* instead of rejecting when it isn't
// available (tfjs can't init). preflightWebGL() catches that up front.
//
// The saved picture from the upload page is the primary path: the viewer loads
// it from IndexedDB and tries to start the camera automatically. Only if there
// is no saved picture (or the camera refuses) does a screen appear — and it
// keeps showing the picture, with "Try camera again" and an optional .mind
// picker, instead of pretending nothing was found.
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
const bootTitleEl = document.getElementById('bootTitle');
const bootTextEl = document.getElementById('bootText');
const bootThumbEl = document.getElementById('bootThumb');
const retryBtnEl = document.getElementById('retryBtn');
const pickLabelEl = document.getElementById('pickLabel');

let session = null;       // { mind, card, name, url } from IndexedDB
let lastAttempt = null;   // arguments for "Try camera again"
let current = null;       // active MindARThree attempt: { mindar, renderer }

function preflightWebGL() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
  if (!gl) throw new Error('WebGL is not available in this browser.');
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
      () => reject(new Error(`tracking timed out after ${ms / 1000}s`)),
      ms,
    );
  });
  return Promise.race([mindar.start(), timeout]).finally(() => clearTimeout(timer));
}

/** True when the browser will refuse getUserMedia no matter what we do. */
function cameraBlocked() {
  return !window.isSecureContext || !navigator.mediaDevices?.getUserMedia;
}

/**
 * Ask for the camera directly, so we get the REAL error name/message. MindAR
 * swallows getUserMedia rejections (it rejects with `undefined`), which leaves
 * the UI with nothing useful to say.
 */
function probeCamera() {
  return new Promise((resolve) => {
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) {
      resolve({ ok: false, name: 'NoMediaDevices', message: 'navigator.mediaDevices.getUserMedia is unavailable' });
      return;
    }
    md.getUserMedia({ audio: false, video: { facingMode: 'environment' } })
      .then((stream) => {
        stream.getTracks().forEach((track) => track.stop());
        resolve({ ok: true });
      })
      .catch((err) => {
        resolve({ ok: false, name: err?.name || 'Error', message: err?.message || String(err) });
      });
  });
}

function errorHint(detail) {
  if (cameraBlocked()) {
    return 'The browser is blocking the camera because this page is not on a trusted HTTPS address. Open the site through the trusted Tailscale link, then tap Try camera again.';
  }
  if (/NotAllowed|Permission|Security/i.test(detail)) {
    return 'Camera permission is blocked for this site. In the browser tap the site settings / lock icon → Camera → Allow, then tap Try camera again.';
  }
  if (/NotFound|DevicesNotFound/i.test(detail)) {
    return 'No camera was found on this device.';
  }
  if (/NotReadable|TrackStart|Abort/i.test(detail)) {
    return 'The camera is busy in another app or could not start. Close other camera apps and tap Try camera again.';
  }
  if (/timed out/i.test(detail)) {
    return 'The camera took too long to start. Tap Try camera again.';
  }
  return 'The camera did not start. Allow the camera for this site if asked, then tap Try camera again.';
}

async function envInfo() {
  const info = {
    href: location.href,
    secure: window.isSecureContext,
    mediaDevices: !!navigator.mediaDevices,
    getUserMedia: !!navigator.mediaDevices?.getUserMedia,
    ua: navigator.userAgent,
  };
  try {
    if (navigator.permissions?.query) {
      info.cameraPerm = (await navigator.permissions.query({ name: 'camera' })).state;
    }
  } catch (err) {
    info.cameraPerm = 'err:' + (err?.name || err);
  }
  try {
    const devices = await navigator.mediaDevices?.enumerateDevices?.();
    info.cameras = (devices || []).filter((d) => d.kind === 'videoinput').length;
  } catch { /* enumerateDevices unavailable */ }
  return info;
}

/** Best-effort diagnostic sent to the dev/preview server (.diag.log). */
function postDiag(event, extra = {}) {
  envInfo().then((info) => {
    try {
      fetch(new URL('./__diag', location.href), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event, ...info, ...extra }),
        keepalive: true,
      }).catch(() => {});
    } catch { /* ignore */ }
  }).catch(() => {});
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

function showBoot({ state, detail = '' }) {
  bootEl.hidden = false;
  hudEl.hidden = true;
  errEl.textContent = detail;

  retryBtnEl.classList.add('hidden');
  pickLabelEl.classList.add('hidden');
  bootThumbEl.hidden = true;

  if (state === 'empty') {
    bootTitleEl.textContent = 'No picture saved on this phone yet';
    bootTextEl.textContent = 'Go back, take or pick a picture — it will open here automatically.';
    pickLabelEl.textContent = 'Or open a .mind file';
    pickLabelEl.classList.remove('hidden');
  } else if (state === 'error') {
    bootTitleEl.textContent = 'Your picture is here — the camera is not';
    bootTextEl.textContent = errorHint(detail);
    retryBtnEl.classList.remove('hidden');
    pickLabelEl.textContent = 'Or open a different .mind file';
    pickLabelEl.classList.remove('hidden');
    if (lastAttempt?.saved && session?.card?.imageUrl) {
      bootThumbEl.src = session.card.imageUrl;
      bootThumbEl.hidden = false;
    }
  } else if (state === 'unsupported') {
    bootTitleEl.textContent = 'This browser cannot run AR';
    bootTextEl.textContent = 'It needs a browser with WebGL.';
  }
}

/** Stop a previous attempt so "Try camera again" can build a fresh one. */
async function stopCurrent() {
  const prev = current;
  current = null;
  if (!prev) return;

  try { prev.mindar?.stop?.(); } catch { /* may not have started */ }
  try { prev.renderer?.setAnimationLoop?.(null); } catch { /* already gone */ }
  for (const video of arEl.querySelectorAll('video')) {
    try { video.srcObject?.getTracks?.().forEach((t) => t.stop()); } catch { /* no stream */ }
  }
  arEl.replaceChildren();
}

async function run(targetSrc, targetName, card, { saved = false } = {}) {
  lastAttempt = { targetSrc, targetName, card, saved };

  try {
    preflightWebGL();
  } catch (err) {
    showBoot({ state: 'unsupported', detail: reason(err, 'WebGL is not available in this browser.') });
    return;
  }

  await stopCurrent();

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
  current = { mindar, renderer };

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
    const first = reason(err, 'camera could not start');
    await stopCurrent();

    // MindAR rejects with `undefined` when getUserMedia fails, so ask the
    // browser directly to find out what actually went wrong.
    let kind = 'no-media-devices';
    let detail = first;
    if (navigator.mediaDevices?.getUserMedia) {
      const probe = await probeCamera();
      if (probe.ok) {
        kind = 'mindar-failed-probe-ok';
      } else {
        kind = 'getusermedia-failed';
        detail = `${probe.name}: ${probe.message}`;
      }
    }
    postDiag('camera-failed', { kind, detail, first });
    showBoot({ state: 'error', detail });
    return;
  }

  if (statusEl.textContent === 'starting camera…') statusEl.textContent = 'searching…';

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

retryBtnEl.addEventListener('click', () => {
  if (!lastAttempt) return;
  const { targetSrc, targetName, card, saved } = lastAttempt;
  run(targetSrc, targetName, card, { saved });
});

fileEl.addEventListener('change', () => {
  const file = fileEl.files?.[0];
  fileEl.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const url = URL.createObjectURL(new Blob([reader.result], { type: 'application/octet-stream' }));
    run(url, file.name.replace(/\.[^.]+$/, ''), null, { saved: false });
  };
  reader.readAsArrayBuffer(file);
});

(async function boot() {
  if (!MindARThree) {
    showBoot({ state: 'unsupported', detail: 'MindAR failed to load. This build needs a browser with WebGL.' });
    return;
  }

  try {
    session = await loadSession();
  } catch (err) {
    console.warn('could not read the saved session', err);
  }

  postDiag('boot', { hasSession: !!session?.mind, path: location.pathname });

  if (session?.mind) {
    session.url = URL.createObjectURL(session.mind);
    run(session.url, session.name ?? null, session.card ?? null, { saved: true });
  } else {
    showBoot({ state: 'empty' });
  }
})();
