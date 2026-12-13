// preview.js — a small three.js viewport for the upload page, so the user sees
// the pop-up before they ever open the camera.
import * as THREE from 'three';

export function createPreview(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.05, 20);
  camera.position.set(0, 0, 2.4);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x30364a, 1.5));

  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(1.3, 1.8, 2.6);
  scene.add(key);

  const fill = new THREE.DirectionalLight(0x8fb6ff, 0.9);
  fill.position.set(-2, -0.6, 1.2);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xff7a4d, 0.8);
  rim.position.set(-1.2, 1.4, -2.2);
  scene.add(rim);

  const holder = new THREE.Group();
  scene.add(holder);

  const clock = new THREE.Clock();
  let raf = 0;
  let dragging = false;
  let velocity = 0;
  let spin = 0;

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    if (!dragging) spin += (0.35 + velocity) * dt;
    velocity *= 0.94;
    holder.rotation.y = spin;
    holder.rotation.x = Math.sin(spin * 0.6) * 0.06;
    renderer.render(scene, camera);
    raf = requestAnimationFrame(frame);
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    renderer.setSize(rect.width, rect.height, false);
    camera.aspect = rect.width / rect.height;
    camera.updateProjectionMatrix();
  }

  new ResizeObserver(resize).observe(canvas);
  resize();
  frame();

  let lastX = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    spin += dx * 0.012;
    velocity = dx * 0.35;
  });
  const stop = () => { dragging = false; };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);

  function setMesh(mesh) {
    disposeChildren();
    if (mesh) holder.add(mesh);
  }

  function disposeChildren() {
    holder.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose();
      const materials = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of materials) {
        m?.map?.dispose();
        m?.dispose();
      }
    });
    holder.clear();
  }

  function dispose() {
    disposeChildren();
    cancelAnimationFrame(raf);
    renderer.dispose();
  }

  return { setMesh, resize, dispose };
}
