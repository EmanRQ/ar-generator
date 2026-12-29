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
const camPreviewEl = document.getElementById('camPreview');
const retryBtnEl = document.getElementById('retryBtn');
const pickLabelEl = document.getElementById('pickLabel');

let session = null;       // { mind, card, name, url } from IndexedDB
let lastAttempt = null;   // arguments for "Try camera again"
let current = null;       // active MindARThree attempt: { mindar, renderer }
let previewStream = null; // the small live camera check stream

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
 * The timeout is generous because the camera was already verified in the
 * small preview — anything hitting this is the AR engine itself.
 */
function startWithTimeout(mindar, ms = 30_000) {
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
    return /camera preview worked/i.test(detail)
      ? 'The camera works, but the AR tracker did not start in time. Tap Try camera again.'
      : 'The camera took too long to start. Tap Try camera again.';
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

function stopPreview() {
  if (previewStream) {
    previewStream.getTracks().forEach((track) => track.stop());
    previewStream = null;
  }
  camPreviewEl.srcObject = null;
  camPreviewEl.hidden = true;
}

/**
 * Open the camera by itself and show it in the small live box, so we know the
 * camera works before MindAR takes over (and before its timeout clock runs).
 */
async function openCameraPreview() {
  const md = navigator.mediaDevices;
  if (!md?.getUserMedia) {
    const err = new Error('this page is not on a trusted HTTPS address');
    err.name = 'InsecureContext';
    throw err;
  }

  const stream = await md.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' } },
  });
  previewStream = stream;
  camPreviewEl.srcObject = stream;
  camPreviewEl.hidden = false;

  await new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      camPreviewEl.removeEventListener('loadeddata', onReady);
      camPreviewEl.removeEventListener('error', onErr);
    };
    const onReady = () => { cleanup(); resolve(); };
    const onErr = () => { cleanup(); reject(Object.assign(new Error('camera preview failed to load'), { name: 'PreviewError' })); };
    timer = setTimeout(
      () => { cleanup(); reject(Object.assign(new Error('camera preview timed out'), { name: 'PreviewTimeout' })); },
      12_000,
    );
    if (camPreviewEl.readyState >= 2 && camPreviewEl.videoWidth > 0) { onReady(); return; }
    camPreviewEl.addEventListener('loadeddata', onReady);
    camPreviewEl.addEventListener('error', onErr);
  });

  try { await camPreviewEl.play(); } catch { /* muted + playsinline should autoplay */ }
  return stream;
}

function showBoot({ state, detail = '' }) {
  bootEl.hidden = false;
  hudEl.hidden = true;
  errEl.textContent = detail;

  retryBtnEl.classList.add('hidden');
  pickLabelEl.classList.add('hidden');
  bootThumbEl.hidden = true;
  camPreviewEl.hidden = true;

  if (state === 'camera') {
    bootTitleEl.textContent = 'Opening camera…';
    bootTextEl.textContent = 'Allow camera access if your browser asks.';
    camPreviewEl.hidden = false;
  } else if (state === 'empty') {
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
  stopPreview();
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

  // 1) Camera check: show the camera live in a small box first. This proves
  // the camera works, and the permission prompt happens before MindAR's
  // start-timeout clock begins.
  showBoot({ state: 'camera' });
  try {
    await openCameraPreview();
  } catch (err) {
    stopPreview();
    const detail = `${err?.name || 'CameraError'}: ${err?.message || err}`;
    postDiag('camera-preview-failed', { detail });
    showBoot({ state: 'error', detail });
    return;
  }

  postDiag('camera-preview-ok', {
    videoWidth: camPreviewEl.videoWidth,
    videoHeight: camPreviewEl.videoHeight,
  });
  bootTitleEl.textContent = 'Camera works';
  bootTextEl.textContent = 'Starting AR…';
  await sleep(800);           // let the user actually see the live box
  stopPreview();
  await sleep(250);           // give the device a moment to release the camera

  // 2) Hand over to MindAR for the full-screen AR view.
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
    // MindAR's OneEuro filter. Defaults (0.001 / 1000) are visibly shaky on a
    // phone; the community-tuned pair is much steadier (a little lag on very
    // fast camera moves, which is the right trade for a card pinned to a photo).
    filterMinCF: 0.0001,
    filterBeta: 0.001,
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

  // Log where MindAR's start gets to, so a phone timeout is diagnosable.
  // (After addImageTargets `postMatrixs` exists; `controller` exists from the
  // start of the AR phase; the video's readyState shows if metadata loaded.)
  const arStart = performance.now();
  const snapshot = () => {
    const v = mindar.video;
    return {
      ms: Math.round(performance.now() - arStart),
      hasVideo: !!v,
      readyState: v ? v.readyState : null,
      vw: v ? v.videoWidth : null,
      vh: v ? v.videoHeight : null,
      paused: v ? v.paused : null,
      hasStream: !!(v && v.srcObject),
      hasController: !!mindar.controller,
      postMatrixs: Array.isArray(mindar.postMatrixs) ? mindar.postMatrixs.length : null,
    };
  };
  const progressTimer = setInterval(() => postDiag('ar-start-progress', snapshot()), 2500);

  try {
    await startWithTimeout(mindar);
    clearInterval(progressTimer);
    postDiag('ar-started', snapshot());
  } catch (err) {
    clearInterval(progressTimer);
    console.error(err);
    const snap = snapshot();
    const first = reason(err, 'camera could not start');
    await stopCurrent();

    let kind = 'no-media-devices';
    let detail = first;
    if (/timed out/i.test(first)) {
      kind = 'mindar-timeout';
      detail = `${first} — camera preview worked, the AR tracker did not start`;
    } else if (navigator.mediaDevices?.getUserMedia) {
      // MindAR rejects with `undefined` when its own getUserMedia fails, so
      // ask the browser directly to find out what actually went wrong.
      const probe = await probeCamera();
      if (probe.ok) {
        kind = 'mindar-failed-probe-ok';
      } else {
        kind = 'getusermedia-failed';
        detail = `${probe.name}: ${probe.message}`;
      }
    }
    postDiag('camera-failed', { kind, detail, first, snap });
    showBoot({ state: 'error', detail });
    return;
  }

  if (statusEl.textContent === 'starting camera…') statusEl.textContent = 'searching…';

  // --- finger gestures on the 3D object ---------------------------------
  // One finger drag = spin (yaw + pitch, with a little inertia when released)
  // Two fingers = pinch to zoom the object
  // Double-tap = reset the object's orientation and size
  const canvas = renderer.domElement;
  canvas.style.touchAction = 'none';
  const pointers = new Map();
  const spin = { yaw: 0, pitch: 0, scale: 1, vy: 0 };
  let lastTap = 0;
  let pinchDist = 0;

  const applyObject = () => {
    object.rotation.y = spin.yaw;
    object.rotation.x = spin.pitch;
    object.scale.setScalar(spin.scale);
  };

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    } else if (pointers.size === 1) {
      const now = performance.now();
      if (now - lastTap < 300) {
        spin.yaw = 0;
        spin.pitch = 0;
        spin.scale = 1;
        spin.vy = 0;
        applyObject();
      }
      lastTap = now;
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;

    if (pointers.size === 1) {
      spin.yaw += dx * 0.012;
      spin.pitch = Math.max(-1.3, Math.min(1.3, spin.pitch + dy * 0.012));
      spin.vy = dx * 0.35;
      applyObject();
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0) {
        spin.scale = Math.max(0.4, Math.min(2.5, spin.scale * (d / pinchDist)));
      }
      pinchDist = d;
      applyObject();
    }
  });

  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    pinchDist = 0;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  const clock = new THREE.Clock();
  // No bob or sway of our own — the object sits still on the target until a
  // finger moves it.
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05);
    if (pointers.size === 0 && Math.abs(spin.vy) > 0.002) {
      spin.yaw += spin.vy * dt;
      spin.vy *= 0.92;
      applyObject();
    }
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
