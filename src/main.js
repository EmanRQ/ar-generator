// main.js — the generator: pick an image, compile it, offer a download + viewer link.
import { compileImageTarget, loadImage } from './compile.js';

const dropEl = document.getElementById('drop');
const fileEl = document.getElementById('file');
const progressEl = document.getElementById('progress');
const barEl = document.getElementById('bar');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const previewEl = document.getElementById('preview');
const downloadEl = document.getElementById('download');

let compiledBytes = null;
let compiledUrl = null;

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

function report(text) { statusEl.textContent = text; }

async function handleFile(file) {
  if (!file.type.startsWith('image/')) {
    report('That is not an image.');
    return;
  }

  const url = URL.createObjectURL(file);
  previewEl.src = url;
  downloadEl.download = file.name.replace(/\.[^.]+$/, '') + '.mind';

  progressEl.classList.add('visible');
  resultEl.classList.remove('visible');
  report('reading image…');

  try {
    const img = await loadImage(url);
    report('compiling tracking data…');
    compiledBytes = await compileImageTarget(img, (pct) => {
      barEl.value = Math.round(pct);
      report(`compiling… ${Math.round(pct)}%`);
    });

    barEl.value = 100;
    report(`done — ${(compiledBytes.length / 1024).toFixed(1)} KB`);

    if (compiledUrl) URL.revokeObjectURL(compiledUrl);
    compiledUrl = URL.createObjectURL(new Blob([compiledBytes], { type: 'application/octet-stream' }));
    downloadEl.href = compiledUrl;

    // Stash the compiled .mind so viewer.html can pick it up without a file picker.
    try {
      sessionStorage.setItem('ar-target', compiledUrl);
      sessionStorage.setItem('ar-target-name', file.name.replace(/\.[^.]+$/, ''));
    } catch {}

    resultEl.classList.add('visible');
  } catch (err) {
    console.error(err);
    report(`compile failed: ${err?.message ?? String(err)}`);
  }
}
