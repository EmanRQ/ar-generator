// main.js — upload a picture, cut it out, extrude it, and hand the result to
// the AR viewer.
import { compileImageTarget } from './compile.js';
import { analyse, createStroke, addStrokePoints, rebuildFromMask, toJSON } from './card.js';
import { createPreview } from './preview.js';
import { saveSession, getHistory, saveHistoryEntry } from './store.js';
import { convertHeic, isHeic } from './heic.js';

const dropEl = document.getElementById('drop');
const fileEl = document.getElementById('file');
const cameraEl = document.getElementById('camera');
const progressEl = document.getElementById('progress');
const barEl = document.getElementById('bar');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const previewEl = document.getElementById('preview');
const shapeTitleEl = document.getElementById('shapeTitle');
const maskNoteEl = document.getElementById('maskNote');
const shapeStatsEl = document.getElementById('shapeStats');
const downloadEl = document.getElementById('download');
const openViewerEl = document.getElementById('openViewer');
const resetCutEl = document.getElementById('resetCut');
const undoBtnEl = document.getElementById('undoBtn');
const assistNoteEl = document.getElementById('assistNote');
const brushKeepEl = document.getElementById('brushKeep');
const brushRemoveEl = document.getElementById('brushRemove');
const editHintEl = document.getElementById('editHint');
const historySectionEl = document.getElementById('history');
const historyListEl = document.getElementById('historyList');

const viewer = createPreview(document.getElementById('preview3d'));
const previewCtx = previewEl.getContext('2d');

let compiledUrl = null;
let mindBlob = null;
let cardJson = null;
let result = null;
let sourceImg = null;
let cardName = 'target';
let runId = 0;

// Editing state. `history` holds the mask from before each brush stroke;
// `undoCount` counts undo presses for this picture and lowers the snap assist
// when the user keeps rejecting what the assist chose.
let history = [];
let undoCount = 0;
let stroke = null;
let lastPoint = null;
let brushMode = 'keep';   // green = select wanted (default), red = remove unwanted
let resetMask = null;     // automatic cutout, restored by "Reset"
let historyId = null;     // id of this picture in the 24h history store
let historyCreatedAt = null;

function setBrushMode(mode) {
  brushMode = mode === 'remove' ? 'remove' : 'keep';
  const keep = brushMode === 'keep';
  brushKeepEl.classList.toggle('active', keep);
  brushKeepEl.setAttribute('aria-pressed', String(keep));
  brushRemoveEl.classList.toggle('active', !keep);
  brushRemoveEl.setAttribute('aria-pressed', String(!keep));
  showEditHint('');
}
brushKeepEl.addEventListener('click', () => setBrushMode('keep'));
brushRemoveEl.addEventListener('click', () => setBrushMode('remove'));
setBrushMode('keep');

function showEditHint(text) {
  editHintEl.hidden = !text;
  editHintEl.textContent = text;
}

/** Tiny diagnostic post (server writes it to .diag.log). */
function logDiag(event, extra = {}) {
  try {
    fetch(new URL('./__diag', location.href), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event, href: location.href, ...extra }),
      keepalive: true,
    }).catch(() => {});
  } catch { /* ignore */ }
}

function countChanged(a, b) {
  let n = 0;
  for (let p = 0; p < a.length; p++) if (a[p] !== b[p]) n++;
  return n;
}

function assistLevel() {
  if (undoCount >= 5) return 0;
  if (undoCount >= 3) return 0.5;
  return 1;
}

function updateEditUi() {
  undoBtnEl.hidden = history.length === 0;
  resetCutEl.hidden = history.length === 0;
  const level = assistLevel();
  assistNoteEl.textContent = level === 1
    ? 'Snap assist: high'
    : level > 0
      ? 'Snap assist: gentle'
      : 'Snap assist: off — free brush';
}

function report(text) { statusEl.textContent = text; }

function setReady(ready) {
  downloadEl.setAttribute('aria-disabled', String(!ready));
  openViewerEl.setAttribute('aria-disabled', String(!ready));
}

function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('that picture could not be opened'));
    img.src = src;
  });
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i;

function looksLikeImage(file) {
  // Some camera/gallery pickers leave `type` empty; fall back to the name.
  return file.type ? file.type.startsWith('image/') : IMAGE_EXT.test(file.name || '');
}

/**
 * Decode a picked file to something drawable: <img> first, then
 * createImageBitmap, then a HEIC→JPEG conversion via WebAssembly for the
 * phone-photo format the browser cannot read itself.
 */
async function openPicture(file, onConvert) {
  const url = URL.createObjectURL(file);
  try {
    return await loadImageEl(url);
  } catch {
    // fall through to the other decoders
  } finally {
    URL.revokeObjectURL(url);
  }

  try {
    return await createImageBitmap(file);
  } catch {
    // fall through
  }

  if (isHeic(file)) {
    try {
      onConvert?.();
      const jpeg = await convertHeic(file);
      const jpegUrl = URL.createObjectURL(jpeg);
      try {
        return await loadImageEl(jpegUrl);
      } finally {
        URL.revokeObjectURL(jpegUrl);
      }
    } catch (err) {
      console.warn('HEIC conversion failed', err);
    }
  }

  const kb = Math.max(1, Math.round((file.size || 0) / 1024));
  throw new Error(`could not open “${file.name || 'picture'}” (${file.type || 'unknown type'}, ${kb} KB). Try a screenshot of it or a different photo.`);
}

const MASK_NOTES = {
  alpha: 'Kept the transparent part of the picture — the cutout was already in the file.',
  wand: 'We removed the background automatically. Green adds to the object; red cuts away.',
  ai: 'Background removed automatically by on-device AI. Green adds parts; red cuts them away.',
  none: 'We could not spot the object automatically, so nothing is selected yet. Paint over what you want with the green Select wanted brush.',
};

/**
 * On-device AI cutout (MediaPipe DeepLab-V3, loaded lazily). Only called when
 * the simple border flood-fill could not find a background.
 */
async function tryAiCutout(res) {
  try {
    report('removing background automatically…');
    const { aiSubjectMask } = await import('./ai-cutout.js');
    return await aiSubjectMask(res.canvas);
  } catch (err) {
    console.warn('AI cutout unavailable', err);
    return null;
  }
}

dropEl.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropEl.classList.add('dragover');
});
dropEl.addEventListener('dragleave', () => dropEl.classList.remove('dragover'));
dropEl.addEventListener('drop', (e) => {
  e.preventDefault();
  dropEl.classList.remove('dragover');
  const file = e.dataTransfer.files?.[0];
  if (file) handleFile(file);
});

// Tapping empty space in the drop zone picks a picture (desktop convenience).
dropEl.addEventListener('click', (e) => {
  if (e.target.closest('label, input, button, a')) return;
  fileEl.click();
});

function onPicked(input) {
  const file = input.files?.[0];
  input.value = ''; // allow picking the same file again after an error
  if (file) handleFile(file);
}

fileEl.addEventListener('change', () => onPicked(fileEl));
cameraEl.addEventListener('change', () => onPicked(cameraEl));

// ---- brush editing --------------------------------------------------------
// Drag a brush over the picture to erase. The canvas holds the raster the mask
// was computed from, so pointer coordinates map 1:1.

function eventToPoint(e) {
  const rect = previewEl.getBoundingClientRect();
  return [
    ((e.clientX - rect.left) / rect.width) * result.w,
    ((e.clientY - rect.top) / rect.height) * result.h,
  ];
}

function commitStroke(s) {
  const next = rebuildFromMask(result, s.next);
  if (!next) {
    paintMaskedImage();
    return;
  }
  const changed = countChanged(result.mask, s.next);
  history.push(result.mask);
  result = next;
  updateEditUi();
  logDiag('stroke', { mode: brushMode, points: s.points || 0, changed, hasShape: !!result.shape });
  showResult();
  if (changed === 0) {
    showEditHint(brushMode === 'keep'
      ? 'Nothing added there — that part is already selected. Paint somewhere faded, or use red to cut part away.'
      : 'Nothing removed there — that part is already cut away. Use green to select it again.');
  } else {
    showEditHint('');
  }
}

previewEl.addEventListener('pointerdown', (e) => {
  if (!result || stroke || (e.pointerType === 'mouse' && e.button !== 0)) return;
  e.preventDefault();
  previewEl.setPointerCapture(e.pointerId);

  const p = eventToPoint(e);
  stroke = createStroke(result, {
    radius: Math.max(10, Math.round(Math.max(result.w, result.h) * 0.06)),
    assist: assistLevel(),
    mode: brushMode,
  });
  addStrokePoints(stroke, [p]);
  lastPoint = p;
  paintMaskedImage(stroke.next);
});

previewEl.addEventListener('pointermove', (e) => {
  if (!stroke) return;
  e.preventDefault();
  const p = eventToPoint(e);

  // Interpolate so fast finger drags leave no gaps.
  const [lx, ly] = lastPoint;
  const dist = Math.hypot(p[0] - lx, p[1] - ly);
  const step = Math.max(2, stroke.radius * 0.45);
  const n = Math.max(1, Math.ceil(dist / step));
  const points = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    points.push([lx + (p[0] - lx) * t, ly + (p[1] - ly) * t]);
  }
  addStrokePoints(stroke, points);
  lastPoint = p;
  paintMaskedImage(stroke.next);
});

function endStroke(e) {
  if (!stroke) return;
  if (e?.pointerId !== undefined && previewEl.hasPointerCapture?.(e.pointerId)) {
    previewEl.releasePointerCapture(e.pointerId);
  }
  const s = stroke;
  stroke = null;
  lastPoint = null;
  commitStroke(s);
}

previewEl.addEventListener('pointerup', endStroke);
previewEl.addEventListener('pointercancel', endStroke);

undoBtnEl.addEventListener('click', () => {
  if (!history.length) return;
  const prev = history.pop();
  const restored = rebuildFromMask(result, prev);
  if (!restored) return;
  result = restored;
  undoCount++;
  showEditHint('');
  updateEditUi();
  showResult();
});

resetCutEl.addEventListener('click', () => {
  if (!resetMask) return;
  const fresh = rebuildFromMask(result, resetMask.slice());
  if (!fresh) return;
  result = fresh;
  history = [];
  undoCount = 0;
  showEditHint('');
  updateEditUi();
  showResult();
});

async function handleFile(file) {
  const id = ++runId; // a newer pick supersedes anything still in flight

  if (!looksLikeImage(file)) {
    progressEl.classList.add('visible');
    report('That does not look like a picture. Try a JPEG or PNG.');
    return;
  }

  cardName = (file.name || 'target').replace(/\.[^.]+$/, '') || 'target';
  downloadEl.download = `${cardName}.mind`;

  mindBlob = null;
  cardJson = null;
  historyId = null;
  historyCreatedAt = null;
  setReady(false);

  progressEl.classList.add('visible');
  resultEl.classList.remove('visible');
  report('reading picture…');

  let img;
  try {
    img = await openPicture(file, () => report('converting HEIC photo…'));
  } catch (err) {
    if (id !== runId) return;
    console.error(err);
    report(err.message);
    return;
  }
  if (id !== runId) return;

  report('finding the shape…');
  try {
    result = analyse(img);
    sourceImg = img;

    // Busy photo and no clear background? Ask the on-device AI segmenter to
    // find the main subject (bird, cat, dog, potted plant, …) and cut the
    // background away automatically.
    if (result.method === 'none') {
      const ai = await tryAiCutout(result);
      if (id !== runId) return;
      if (ai) {
        const aiResult = rebuildFromMask(result, ai.mask);
        if (aiResult && aiResult.shape) {
          aiResult.method = 'ai';
          aiResult.aiLabel = ai.label;
          result = aiResult;
        }
      }
    }

    resetMask = result.mask.slice();
    history = [];
    undoCount = 0;
    stroke = null;
    lastPoint = null;
    setBrushMode('keep');
    updateEditUi();
    logDiag('picture', {
      method: result.method,
      aiLabel: result.aiLabel ?? null,
      coverage: result.shape?.coverage ?? 0,
    });
  } catch (err) {
    if (id !== runId) return;
    console.error(err);
    report(`could not find a shape: ${err.message}`);
    return;
  }

  showResult();

  // The .mind is needed only for AR; build it after the preview is on screen.
  report('building AR tracking data…');
  barEl.value = 0;
  try {
    const bytes = await compileImageTarget(img, (pct) => {
      if (id !== runId) return;
      barEl.value = Math.round(pct);
      report(`building AR tracking data… ${Math.round(pct)}%`);
    });
    if (id !== runId) return;
    barEl.value = 100;

    if (compiledUrl) URL.revokeObjectURL(compiledUrl);
    mindBlob = new Blob([bytes], { type: 'application/octet-stream' });
    compiledUrl = URL.createObjectURL(mindBlob);
    downloadEl.href = compiledUrl;

    await handOff(id);
    if (id !== runId) return;
    setReady(Boolean(cardJson));
    progressEl.classList.remove('visible');
  } catch (err) {
    if (id !== runId) return;
    console.error(err);
    report(`AR data failed: ${err?.message ?? err}`);
  }
}

/**
 * Paint the current cutout (or a live stroke mask) — removed areas show the
 * checkerboard through.
 */
function paintMaskedImage(mask = result.mask) {
  const { imageData, w, h } = result;
  const out = new ImageData(new Uint8ClampedArray(imageData.data), w, h);
  const GHOST = 80; // unselected picture stays faintly visible so it can be painted
  for (let p = 0; p < mask.length; p++) {
    if (mask[p]) { out.data[p * 4 + 3] = 255; continue; }
    out.data[p * 4 + 3] = imageData.data[p * 4 + 3] >= 24 ? GHOST : 0;
  }

  if (previewEl.width !== w || previewEl.height !== h) {
    previewEl.width = w;
    previewEl.height = h;
  }
  previewCtx.clearRect(0, 0, w, h);
  previewCtx.putImageData(out, 0, 0);
}

/** Paint the picture, the 3D viewport and the panel from the current result. */
function showResult() {
  if (!result) return;

  paintMaskedImage();
  viewer.setMesh(result.mesh);

  if (!result.shape) {
    shapeTitleEl.textContent = 'Nothing selected yet';
    maskNoteEl.textContent = MASK_NOTES.none;
    shapeStatsEl.replaceChildren();
    cardJson = null;
    resultEl.classList.add('visible');
    setReady(false);
    return;
  }

  shapeTitleEl.textContent = result.shape.title;
  const methodNote = result.method === 'ai'
    ? `Background removed automatically by AI${result.aiLabel ? ` (found: ${result.aiLabel})` : ''}. Green adds parts; red cuts them away.`
    : result.method === 'none'
      ? 'You are painting the object by hand. Green adds parts; red cuts them away.'
      : (MASK_NOTES[result.method] ?? '');
  maskNoteEl.textContent =
    methodNote + ` The shape covers ${result.shape.coverage}% of the picture.`;

  shapeStatsEl.replaceChildren(
    ...result.shape.stats.flatMap(({ label, value }) => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      return [dt, dd];
    }),
  );

  resultEl.classList.add('visible');
  cardJson = toJSON(result);
  setReady(Boolean(mindBlob && cardJson));
  void handOff(runId); // keep the viewer's saved card in sync with edits
}

/** Persist both halves so the viewer can pick them up without a file picker. */
async function handOff(id) {
  if (id !== runId) return;
  const payload = {};
  if (mindBlob) payload.mind = mindBlob;
  if (cardJson) payload.card = cardJson;
  if (!payload.mind && !payload.card) return;
  payload.name = cardName;
  try {
    await saveSession(payload);
  } catch (err) {
    console.warn('could not save the hand-off', err);
  }

  // Once the .mind exists the picture is complete enough to be kept in the
  // 24-hour history; later brush edits update the same entry.
  if (mindBlob && cardJson && resetMask && result && result.shape) {
    if (!historyId) {
      historyId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      historyCreatedAt = Date.now();
    }
    try {
      await saveHistoryEntry({
        id: historyId,
        name: cardName,
        createdAt: historyCreatedAt,
        card: cardJson,
        mind: mindBlob,
        mask: result.mask.slice(),
        autoMask: resetMask.slice(),
        w: result.w,
        h: result.h,
        method: result.method,
      });
    } catch (err) {
      console.warn('could not save history', err);
    }
    void refreshHistory();
  }
}

// ---- history (last 24 hours) ----------------------------------------------

function timeAgo(ts) {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ago`;
}

async function refreshHistory() {
  let entries = [];
  try {
    entries = await getHistory();
  } catch (err) {
    console.warn('could not read history', err);
  }

  if (!entries.length) {
    historySectionEl.hidden = true;
    historyListEl.replaceChildren();
    return;
  }
  historySectionEl.hidden = false;
  historyListEl.replaceChildren(...entries.map((entry) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'history-item';

    const img = document.createElement('img');
    img.src = entry.card?.imageUrl || '';
    img.alt = '';

    const meta = document.createElement('span');
    meta.className = 'history-meta';
    const name = document.createElement('b');
    name.textContent = entry.name || 'picture';
    const when = document.createElement('small');
    when.textContent = timeAgo(entry.createdAt);
    meta.append(name, when);

    btn.append(img, meta);
    btn.addEventListener('click', () => { void loadHistoryEntry(entry); });
    return btn;
  }));
}

async function loadHistoryEntry(entry) {
  const id = ++runId;

  let img;
  try {
    img = await loadImageEl(entry.card.imageUrl);
  } catch (err) {
    console.warn('that history picture could not be opened', err);
    return;
  }
  if (id !== runId) return;

  const canvas = document.createElement('canvas');
  canvas.width = entry.w;
  canvas.height = entry.h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, entry.w, entry.h);
  const imageData = ctx.getImageData(0, 0, entry.w, entry.h);

  const mask = entry.mask instanceof Uint8Array ? entry.mask.slice() : new Uint8Array(entry.mask);
  const base = { canvas, imageData, mask, w: entry.w, h: entry.h, method: entry.method || 'full' };
  const restored = rebuildFromMask(base, mask);
  if (!restored) return;

  cardName = entry.name || 'picture';
  downloadEl.download = `${cardName}.mind`;
  mindBlob = entry.mind || null;
  if (mindBlob) {
    if (compiledUrl) URL.revokeObjectURL(compiledUrl);
    compiledUrl = URL.createObjectURL(mindBlob);
    downloadEl.href = compiledUrl;
  }

  result = restored;
  sourceImg = img;
  const auto = entry.autoMask && entry.autoMask.length === mask.length ? entry.autoMask : mask;
  resetMask = auto instanceof Uint8Array ? auto.slice() : new Uint8Array(auto);
  history = [];
  undoCount = 0;
  stroke = null;
  lastPoint = null;
  historyId = entry.id;
  historyCreatedAt = entry.createdAt;
  setBrushMode('keep');
  showEditHint('');
  updateEditUi();
  progressEl.classList.remove('visible');
  showResult();
  setReady(Boolean(mindBlob && cardJson));
  logDiag('history-open', { method: result.method, hasShape: !!result.shape, name: cardName });
}

void refreshHistory();
