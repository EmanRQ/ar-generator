// card.js — picture -> cutout silhouette -> extruded pop-up card.
//
// No ML. The "object becomes 3D" illusion comes from tracing the visible
// silhouette and extruding it into a thin slab textured with the real image.
// That keeps the result 100% faithful to the picture (it *is* the picture) and
// runs in a few milliseconds in the browser.
//
// Pipeline:
//   image  -> raster canvas (<=512px)
//          -> mask      (alpha, or border flood-fill)
//          -> contour   (marching squares + RDP simplify)
//          -> geometry  (ExtrudeGeometry, UVs projected from image space)

import * as THREE from 'three';

const PROCESS_MAX = 512;

// ---------------------------------------------------------------------------
// raster
// ---------------------------------------------------------------------------

export function rasterize(img, maxSide = PROCESS_MAX) {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const width = Math.max(4, Math.round(img.width * scale));
  const height = Math.max(4, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, width, height);
  return { canvas, ctx, imageData: ctx.getImageData(0, 0, width, height) };
}

// ---------------------------------------------------------------------------
// magic wand (contiguous, neighbour-diff flood fill)
// ---------------------------------------------------------------------------

/**
 * Contiguous flood fill around a reference colour.
 *
 * Comparing every candidate to the SAME reference — rather than to the pixel
 * next to it — is what stops the fill from creeping across a soft edge and
 * eating the subject. A neighbour-diff version walks straight through the
 * anti-aliased fringe of a JPEG and removes the entire picture.
 *
 * The reference is the per-channel median of the seed pixels, which is robust
 * to a background that is mostly one colour with a few odd corners.
 */
export function magicWand(imageData, seeds, tol = 52) {
  const { data, width: w, height: h } = imageData;
  const n = w * h;
  const hit = new Uint8Array(n);

  const valid = seeds.filter((s) => s >= 0 && s < n);

  const ref = [0, 1, 2].map((c) => {
    const values = valid.map((s) => data[s * 4 + c]).sort((a, b) => a - b);
    return values[values.length >> 1] ?? 0;
  });
  const [rr, rg, rb] = ref;
  const limit = tol * tol * 3;

  const near = (j) => {
    const dr = data[j * 4] - rr;
    const dg = data[j * 4 + 1] - rg;
    const db = data[j * 4 + 2] - rb;
    return dr * dr + dg * dg + db * db <= limit;
  };

  const stack = [];
  for (const s of valid) {
    if (hit[s] || !near(s)) continue;
    hit[s] = 1;
    stack.push(s);
  }

  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    const y = (i - x) / w;

    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);

    function push(j) {
      if (hit[j] || !near(j)) return;
      hit[j] = 1;
      stack.push(j);
    }
  }
  return hit;
}

function borderSeeds(w, h) {
  const seeds = [];
  for (let x = 0; x < w; x++) seeds.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) seeds.push(y * w, y * w + w - 1);
  return seeds;
}

/**
 * Mean absolute deviation of the colours along the picture's border, 0..255.
 * A uniform (or near-uniform) border means there is a background worth
 * removing; a busy or gradient border means there isn't, and guessing produces
 * a stripe of leftovers rather than a cutout.
 */
function borderUniformity(imageData) {
  const { data, width: w, height: h } = imageData;
  const idx = [];
  for (let x = 0; x < w; x += 2) idx.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y += 2) idx.push(y * w, y * w + w - 1);

  const mean = [0, 0, 0];
  for (const i of idx) for (let c = 0; c < 3; c++) mean[c] += data[i * 4 + c];
  for (let c = 0; c < 3; c++) mean[c] /= idx.length;

  let dev = 0;
  for (const i of idx) for (let c = 0; c < 3; c++) dev += Math.abs(data[i * 4 + c] - mean[c]);
  return dev / (idx.length * 3);
}

/**
 * Build the keep-mask. Returns { mask, method } where method tells the UI how
 * the cutout was obtained, so it can say something honest.
 */
export function buildMask(imageData, { tolerance = 52, uniformityLimit = 20 } = {}) {
  const { data, width: w, height: h } = imageData;
  const n = w * h;
  const empty = () => ({ mask: new Uint8Array(n), method: 'none' });

  // 1. transparent PNG / WebP cutout — trust it.
  let hasAlpha = false;
  for (let p = 0; p < n; p++) {
    if (data[p * 4 + 3] < 250) { hasAlpha = true; break; }
  }
  if (hasAlpha) {
    const mask = new Uint8Array(n);
    for (let p = 0; p < n; p++) mask[p] = data[p * 4 + 3] >= 24 ? 1 : 0;
    return { mask, method: 'alpha' };
  }

  // 2. Only attempt a cutout when the border actually looks like a background.
  // If we cannot identify one, start with NOTHING selected: the green
  // "Select wanted" brush is then how the user paints the object they want.
  if (borderUniformity(imageData) > uniformityLimit) return empty();

  // 3. flood the background in from the edges.
  const bg = magicWand(imageData, borderSeeds(w, h), tolerance);
  let bgCount = 0;
  for (let p = 0; p < n; p++) bgCount += bg[p];
  const kept = 1 - bgCount / n;

  // If the wand ate the subject, or left a sliver, don't pretend it worked.
  if (kept < 0.04 || kept > 0.995) return empty();

  const mask = new Uint8Array(n);
  for (let p = 0; p < n; p++) mask[p] = bg[p] ? 0 : 1;
  return { mask, method: 'wand' };
}

// ---------------------------------------------------------------------------
// marching squares -> contour loops
// ---------------------------------------------------------------------------

// Edge ids: 0 = top, 1 = right, 2 = bottom, 3 = left.
// Case bits: tl = 8, tr = 4, br = 2, bl = 1.
const CASES = [
  [],                  // 0
  [[3, 2]],            // 1  bl
  [[2, 1]],            // 2  br
  [[3, 1]],            // 3  bottom row
  [[1, 0]],            // 4  tr
  [[3, 0], [1, 2]],    // 5  saddle
  [[2, 0]],            // 6  right column
  [[3, 0]],            // 7  all but tl
  [[0, 3]],            // 8  tl
  [[0, 2]],            // 9  left column
  [[0, 1], [3, 2]],    // 10 saddle
  [[0, 1]],            // 11 all but tr
  [[3, 1]],            // 12 top row
  [[1, 2]],            // 13 all but br
  [[3, 2]],            // 14 all but bl
  [],                  // 15
];

export function traceContours(mask, w, h) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x]);
  const point = (x, y, e) => (
    e === 0 ? [x + 0.5, y] :
    e === 1 ? [x + 1, y + 0.5] :
    e === 2 ? [x + 0.5, y + 1] :
    [x, y + 0.5]
  );

  const adj = new Map();
  const key = (p) => `${p[0]},${p[1]}`;
  const link = (a, b) => {
    const ka = key(a), kb = key(b);
    if (!adj.has(ka)) adj.set(ka, { p: a, n: [] });
    if (!adj.has(kb)) adj.set(kb, { p: b, n: [] });
    adj.get(ka).n.push(kb);
    adj.get(kb).n.push(ka);
  };

  // Start one cell outside the grid. Without that ring, a mask that touches the
  // image border produces an OPEN contour (and the walker turns it into a
  // meaningless polygon) because no cell exists to the left/above it.
  for (let y = -1; y < h; y++) {
    for (let x = -1; x < w; x++) {
      const code =
        (at(x, y) ? 8 : 0) |
        (at(x + 1, y) ? 4 : 0) |
        (at(x + 1, y + 1) ? 2 : 0) |
        (at(x, y + 1) ? 1 : 0);
      const pairs = CASES[code];
      for (let i = 0; i < pairs.length; i++) {
        const [ea, eb] = pairs[i];
        link(point(x, y, ea), point(x, y, eb));
      }
    }
  }

  // Walk the segment graph into closed loops.
  const used = new Set();
  const loops = [];
  for (const startKey of adj.keys()) {
    if (used.has(startKey)) continue;
    const loop = [];
    let cur = startKey;
    let prev = null;
    let guard = 0;

    while (cur && guard++ < adj.size * 4) {
      used.add(cur);
      loop.push(adj.get(cur).p);
      const neighbours = adj.get(cur).n;
      let next = null;
      for (const k of neighbours) {
        if (k !== prev && !used.has(k)) { next = k; break; }
      }
      if (!next) break;
      prev = cur;
      cur = next;
      if (cur === startKey) break;
    }

    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

export function polygonArea(loop) {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x1, y1] = loop[i];
    const [x2, y2] = loop[(i + 1) % loop.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

export function polygonPerimeter(loop) {
  let p = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x1, y1] = loop[i];
    const [x2, y2] = loop[(i + 1) % loop.length];
    p += Math.hypot(x2 - x1, y2 - y1);
  }
  return p;
}

/** Ramer–Douglas–Peucker. Keeps the silhouette but drops pixel stair-steps. */
export function simplify(loop, eps = 1.1) {
  if (loop.length < 4) return loop;
  const closed = [...loop, loop[0]];
  const out = rdp(closed, eps);
  out.pop(); // drop the duplicate closing point
  return out.length >= 3 ? out : loop;
}

function rdp(points, eps) {
  if (points.length < 3) return points;
  const [x1, y1] = points[0];
  const [x2, y2] = points[points.length - 1];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;

  let dmax = 0;
  let idx = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i];
    const d = Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / len;
    if (d > dmax) { dmax = d; idx = i; }
  }

  if (dmax > eps) {
    const head = rdp(points.slice(0, idx + 1), eps);
    const tail = rdp(points.slice(idx), eps);
    return head.slice(0, -1).concat(tail);
  }
  return [points[0], points[points.length - 1]];
}

/** The silhouette that matters: the biggest closed loop in the mask. */
export function largestLoop(mask, w, h) {
  const loops = traceContours(mask, w, h);
  if (!loops.length) return null;

  let best = null;
  let bestArea = 0;
  for (const loop of loops) {
    const a = Math.abs(polygonArea(loop));
    if (a > bestArea) { bestArea = a; best = loop; }
  }
  if (!best) return null;

  // Very noisy masks can produce huge loops; simplify harder.
  const eps = best.length > 1800 ? 2.6 : best.length > 900 ? 1.7 : 1.1;
  return simplify(best, eps);
}

// ---------------------------------------------------------------------------
// what the panel says
// ---------------------------------------------------------------------------

export function describeShape(loop, w, h) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of loop) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const bw = Math.max(1e-6, maxX - minX);
  const bh = Math.max(1e-6, maxY - minY);

  const area = Math.abs(polygonArea(loop));
  const perimeter = polygonPerimeter(loop);
  const aspect = bw / bh;
  const fill = Math.min(1, area / (bw * bh));
  const circ = (4 * Math.PI * area) / Math.max(1e-6, perimeter * perimeter);

  // Raw circularity makes every rectangle look ~78% round, which is nonsense.
  // Rescale so a rectangle of this aspect scores 0 and an ellipse scores 1,
  // then a plain box reads as a box and an oval reads as round.
  const rectCirc = (Math.PI * bw * bh) / ((bw + bh) ** 2);
  const ellipseCirc = (4 * bw * bh) / ((bw + bh) ** 2);
  const roundness = clamp01((circ - rectCirc) / Math.max(1e-6, ellipseCirc - rectCirc));

  const orientation = Math.abs(aspect - 1) < 0.12 ? 'Square-ish'
    : aspect > 1 ? 'Wide' : 'Tall';

  const form = fill > 0.93 ? 'rectangular'
    : roundness > 0.72 ? 'round'
    : roundness > 0.36 ? 'rounded'
    : 'jagged';

  return {
    title: `${orientation} and ${form}`,
    // The silhouette's share of the frame — tells the user if the cutout caught
    // just the object or the whole photo.
    coverage: Math.round((area / (w * h)) * 100),
    stats: [
      { label: 'Proportion', value: aspect >= 1 ? `${aspect.toFixed(2)} : 1 wide` : `1 : ${(1 / aspect).toFixed(2)} tall` },
      { label: 'How solid', value: `${Math.round(fill * 100)}%` },
    ],
  };
}

function clamp01(n) {
  return Math.max(0, Math.min(1, n));
}

/** Average colour of the kept pixels — used as the extrusion's side colour. */
export function edgeColour(imageData, mask) {
  const { data } = imageData;
  let r = 0, g = 0, b = 0, n = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    r += data[p * 4]; g += data[p * 4 + 1]; b += data[p * 4 + 2]; n++;
  }
  if (!n) return new THREE.Color(0x2a2f3a);
  return new THREE.Color(r / n / 255, g / n / 255, b / n / 255).multiplyScalar(0.55);
}

// ---------------------------------------------------------------------------
// geometry
// ---------------------------------------------------------------------------

export function buildMesh(canvas, loop, w, h, { depth = 0.14, sideColour } = {}) {
  const s = 1 / Math.max(w, h);
  const halfW = w / 2;

  // Image space (y down) -> three space (y up), centred, longest side = 1.
  const pts = loop.map(([x, y]) => new THREE.Vector2((x - halfW) * s, (h / 2 - y) * s));
  if (pts.length < 3) return null;

  const shape = new THREE.Shape(pts);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: false,
    curveSegments: 1,
    steps: 1,
  });
  geometry.translate(0, 0, -depth / 2);

  // Project UVs from image space so the texture lands exactly where the mask
  // was — this also handles objects that do not fill the frame.
  const pos = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(
      i,
      0.5 + pos.getX(i) / (s * w),
      0.5 + pos.getY(i) / (s * h),
    );
  }
  uv.needsUpdate = true;
  geometry.computeVertexNormals();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  const capMaterial = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.88,
    metalness: 0.0,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
  });
  const sideMaterial = new THREE.MeshStandardMaterial({
    color: sideColour ?? new THREE.Color(0x2a2f3a),
    roughness: 0.85,
    metalness: 0.05,
  });

  const mesh = new THREE.Mesh(geometry, [capMaterial, sideMaterial]);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  return mesh;
}

// ---------------------------------------------------------------------------
// full pipeline
// ---------------------------------------------------------------------------

/**
 * One image in, everything the UI and the viewer need out.
 */
export function analyse(img, { tolerance = 52, depth = 0.14 } = {}) {
  const { canvas, imageData } = rasterize(img);
  const w = canvas.width;
  const h = canvas.height;

  const { mask, method } = buildMask(imageData, { tolerance });
  const loop = method === 'none' ? null : largestLoop(mask, w, h);

  if (!loop) {
    // No automatic cutout: start with an empty selection. The user paints
    // the wanted object with the green "Select wanted" brush.
    return {
      canvas, imageData, mask, method, w, h,
      loop: null, shape: null, colour: new THREE.Color(0x2a2f3a), mesh: null,
    };
  }

  const shape = describeShape(loop, w, h);
  const colour = edgeColour(imageData, mask);
  const mesh = buildMesh(canvas, loop, w, h, { depth, sideColour: colour });

  return { canvas, imageData, mask, method, loop, w, h, shape, colour, mesh };
}

// ---------------------------------------------------------------------------
// brush strokes — erase with a finger, optionally snapped to colour regions
// ---------------------------------------------------------------------------

const MAX_SNAP_TOLERANCE = 56;

function stampCircle(mask, cx, cy, r, w, h, value = 0, alphaAt = null) {
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy > r2) continue;
      const p = y * w + x;
      // Painting green over a transparent area of the original PNG should not
      // pull blank pixels into the object.
      if (value === 1 && alphaAt && alphaAt(p) < 24) continue;
      mask[p] = value;
    }
  }
}

/**
 * Start a brush stroke. `assist` is 0..1: 0 = pure brush, 1 = every touched
 * pixel also snaps to the whole connected colour region under the brush (the
 * fill stops at the picture's own edges, so one swipe can clear a background).
 *
 * `mode`: 'keep' (green — add pixels to the wanted object, mask = 1) or
 * 'remove' (red — cut pixels away, mask = 0).
 */
export function createStroke(result, { radius = 18, assist = 1, mode = 'remove' } = {}) {
  const keep = mode === 'keep';
  return {
    result,
    next: result.mask.slice(),
    visited: new Uint8Array(result.w * result.h),
    radius,
    tol: Math.round(MAX_SNAP_TOLERANCE * clamp01(assist)),
    keep,
    value: keep ? 1 : 0,
  };
}

/** Add points to the stroke (raster pixel coordinates); returns the live mask. */
export function addStrokePoints(stroke, points) {
  const { result, next, visited, radius, tol, keep, value } = stroke;
  const { imageData, w, h } = result;
  const alphaAt = (p) => imageData.data[p * 4 + 3];

  for (const [px, py] of points) {
    stroke.points = (stroke.points || 0) + 1;
    if (tol > 0) {
      const x = Math.round(px);
      const y = Math.round(py);
      if (x >= 0 && y >= 0 && x < w && y < h) {
        const seed = y * w + x;
        // Remove: snap only from a pixel still in the shape. Seeds in already
        // removed (transparent) areas are (0,0,0) and would match the darkest
        // real shapes instead. Keep: snap from any visible pixel of the photo.
        const seedOk = keep ? alphaAt(seed) >= 24 : next[seed] === 1;
        if (seedOk && !visited[seed]) {
          const hit = magicWand(imageData, [seed], tol);
          for (let p = 0; p < hit.length; p++) {
            if (!hit[p]) continue;
            visited[p] = 1;
            if (keep && alphaAt(p) < 24) continue;
            next[p] = value;
          }
        }
      }
    }
    stampCircle(next, px, py, radius, w, h, value, keep ? alphaAt : null);
  }
  return next;
}

/**
 * Turn a mask into a full result (loop → shape → mesh). An empty (or
 * untraceable) mask is a valid state: nothing selected yet, no shape/mesh.
 */
export function rebuildFromMask(result, mask) {
  const { canvas, imageData, w, h } = result;
  let left = 0;
  for (let p = 0; p < mask.length; p++) left += mask[p];

  const blank = () => ({
    ...result,
    mask,
    loop: null,
    shape: null,
    colour: new THREE.Color(0x2a2f3a),
    mesh: null,
  });

  if (left === 0) return blank();

  const loop = largestLoop(mask, w, h);
  if (!loop) return blank();

  const shape = describeShape(loop, w, h);
  const colour = edgeColour(imageData, mask);
  const mesh = buildMesh(canvas, loop, w, h, { sideColour: colour });

  return { ...result, mask, loop, shape, colour, mesh };
}

/** Serialisable card — everything the viewer needs, no live objects. */
export function toJSON(result) {
  const { canvas, loop, w, h, shape, colour } = result;
  return {
    imageUrl: canvas.toDataURL('image/jpeg', 0.9),
    loop,
    w,
    h,
    shape,
    sideColour: colour.getHex(),
    version: 1,
  };
}

export async function fromJSON(card) {
  const img = await loadImageEl(card.imageUrl);
  const canvas = document.createElement('canvas');
  canvas.width = card.w;
  canvas.height = card.h;
  canvas.getContext('2d').drawImage(img, 0, 0, card.w, card.h);
  const mesh = buildMesh(canvas, card.loop, card.w, card.h, {
    sideColour: new THREE.Color(card.sideColour),
  });
  return { mesh, shape: card.shape };
}

function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('card image failed to load'));
    img.src = src;
  });
}
