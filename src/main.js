// main.js — upload a picture, cut it out, extrude it, and hand the result to
// the AR viewer.
import { compileImageTarget } from './compile.js';
import { analyse, removeRegion, toJSON } from './card.js';
import { createPreview } from './preview.js';
import { saveSession } from './store.js';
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

const viewer = createPreview(document.getElementById('preview3d'));
const previewCtx = previewEl.getContext('2d');

let compiledUrl = null;
let mindBlob = null;
let cardJson = null;
let result = null;
let sourceImg = null;
let cardName = 'target';
let runId = 0;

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
  wand: 'We removed the background automatically. If it kept too much, tap the picture above.',
  full: 'That picture has no obvious background to remove, so we kept all of it. Tap the picture to cut pieces away.',
};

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

// Tap the picture to erase whatever region you touched. The canvas holds the
// raster the mask was computed from, so the click maps 1:1.
previewEl.addEventListener('click', (e) => {
  if (!result) return;
  const rect = previewEl.getBoundingClientRect();
  const px = ((e.clientX - rect.left) / rect.width) * result.w;
  const py = ((e.clientY - rect.top) / rect.height) * result.h;

  const next = removeRegion(result, px, py);
  if (!next) return; // would have removed everything — ignore the tap

  result = next;
  resetCutEl.hidden = false;
  showResult();
});

// Tapping is destructive, so there has to be a way back.
resetCutEl.addEventListener('click', () => {
  if (!sourceImg) return;
  try {
    result = analyse(sourceImg);
  } catch {
    return;
  }
  resetCutEl.hidden = true;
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
    resetCutEl.hidden = true;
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
    setReady(true);
    progressEl.classList.remove('visible');
  } catch (err) {
    if (id !== runId) return;
    console.error(err);
    report(`AR data failed: ${err?.message ?? err}`);
  }
}

/** Paint the current cutout — removed areas show the checkerboard through. */
function paintMaskedImage() {
  const { imageData, mask, w, h } = result;
  const out = new ImageData(new Uint8ClampedArray(imageData.data), w, h);
  for (let p = 0; p < mask.length; p++) out.data[p * 4 + 3] = mask[p] ? 255 : 0;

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

  shapeTitleEl.textContent = result.shape.title;
  maskNoteEl.textContent =
    (MASK_NOTES[result.method] ?? MASK_NOTES.full) +
    ` The shape covers ${result.shape.coverage}% of the picture.`;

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
}

/** Persist both halves so the viewer can pick them up without a file picker. */
async function handOff(id) {
  if (id !== runId || !cardJson || !mindBlob) return;
  const payload = { mind: mindBlob, card: cardJson, name: cardName };
  try {
    await saveSession(payload);
  } catch (err) {
    console.warn('could not save the hand-off', err);
  }
}
