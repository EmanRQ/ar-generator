// main.js — upload a picture, cut it out, extrude it, and hand the result to
// the AR viewer.
import { compileImageTarget } from './compile.js';
import { analyse, removeRegion, toJSON } from './card.js';
import { createPreview } from './preview.js';
import { saveSession } from './store.js';

const dropEl = document.getElementById('drop');
const fileEl = document.getElementById('file');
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

fileEl.addEventListener('change', () => {
  if (fileEl.files?.[0]) handleFile(fileEl.files[0]);
});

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
  if (!file.type.startsWith('image/')) {
    report('That is not an image.');
    return;
  }

  cardName = file.name.replace(/\.[^.]+$/, '');
  downloadEl.download = `${cardName}.mind`;

  mindBlob = null;
  cardJson = null;
  setReady(false);

  progressEl.classList.add('visible');
  resultEl.classList.remove('visible');
  report('reading picture…');

  let img;
  try {
    img = await loadImageEl(URL.createObjectURL(file));
  } catch (err) {
    report(err.message);
    return;
  }

  report('finding the shape…');
  try {
    result = analyse(img);
    sourceImg = img;
    resetCutEl.hidden = true;
  } catch (err) {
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
      barEl.value = Math.round(pct);
      report(`building AR tracking data… ${Math.round(pct)}%`);
    });
    barEl.value = 100;

    if (compiledUrl) URL.revokeObjectURL(compiledUrl);
    mindBlob = new Blob([bytes], { type: 'application/octet-stream' });
    compiledUrl = URL.createObjectURL(mindBlob);
    downloadEl.href = compiledUrl;

    await handOff();
    setReady(true);
    progressEl.classList.remove('visible');
  } catch (err) {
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
async function handOff() {
  if (!cardJson || !mindBlob) return;
  try {
    await saveSession({ mind: mindBlob, card: cardJson, name: cardName });
  } catch (err) {
    console.warn('could not save the hand-off', err);
  }
}
