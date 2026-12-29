// ai-cutout.js — on-device automatic background removal for common subjects.
//
// Runs Google MediaPipe's Image Segmenter with DeepLab-V3 entirely in the
// browser (WASM). It labels every pixel with one of 21 Pascal-VOC classes
// (bird, cat, dog, cow, horse, sheep, potted plant, person, …) and we keep the
// biggest non-background class as the cutout mask.
//
// Why this and not a big ISNet model: this is ~2.8 MB + a ~13.5 MB WASM
// runtime, works on a phone and is Apache-2.0. No photo leaves the device.
// It is only used when the simple border flood-fill could not find a
// background; otherwise the existing cutout runs and this file is never loaded.

import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';

// DeepLab-V3 label map (21 Pascal VOC classes).
const LABELS = [
  'background', 'aeroplane', 'bicycle', 'bird', 'boat', 'bottle', 'bus',
  'car', 'cat', 'chair', 'cow', 'dining table', 'dog', 'horse', 'motorbike',
  'person', 'potted plant', 'sheep', 'sofa', 'train', 'tv',
];

const MIN_SUBJECT_SHARE = 0.02; // ignore noise: subject must cover >= 2% of pixels

let segmenterPromise = null;
let activeDelegate = null;

async function getSegmenter() {
  if (segmenterPromise) return segmenterPromise;
  segmenterPromise = (async () => {
    const base = document.baseURI;
    const wasmPath = new URL('mediapipe/wasm', base).href;
    const modelPath = new URL('models/deeplab_v3.tflite', base).href;

    const fileset = await FilesetResolver.forVisionTasks(wasmPath);
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: modelPath, delegate },
      runningMode: 'IMAGE',
      outputCategoryMask: true,
      outputConfidenceMasks: false,
    });

    try {
      const seg = await ImageSegmenter.createFromOptions(fileset, options('GPU'));
      activeDelegate = 'GPU';
      return seg;
    } catch (err) {
      console.warn('MediaPipe GPU delegate failed, using CPU', err);
      const seg = await ImageSegmenter.createFromOptions(fileset, options('CPU'));
      activeDelegate = 'CPU';
      return seg;
    }
  })().catch((err) => {
    segmenterPromise = null;
    throw err;
  });
  return segmenterPromise;
}

/**
 * Segment the main subject of a canvas.
 * @param {HTMLCanvasElement} canvas  rasterised picture (any size)
 * @returns {Promise<{mask: Uint8Array, label: string}|null>} mask in canvas
 *   resolution (1 = subject, 0 = background), or null if no known subject.
 */
export async function aiSubjectMask(canvas) {
  const segmenter = await getSegmenter();

  const result = segmenter.segment(canvas);
  const categoryMask = result.categoryMask;
  if (!categoryMask) return null;

  const mw = categoryMask.width;
  const mh = categoryMask.height;
  const data = categoryMask.getAsUint8Array();
  const w = canvas.width;
  const h = canvas.height;

  // Count pixels per class.
  const counts = new Uint32Array(LABELS.length);
  for (let i = 0; i < data.length; i++) counts[data[i]]++;

  // Biggest non-background class.
  let best = -1;
  let bestCount = 0;
  for (let c = 1; c < LABELS.length; c++) {
    if (counts[c] > bestCount) { bestCount = counts[c]; best = c; }
  }
  if (best < 0 || bestCount / data.length < MIN_SUBJECT_SHARE) {
    categoryMask.close?.();
    return null;
  }

  // Build the mask at canvas resolution (nearest-neighbour if the model's mask
  // is at a different size).
  const mask = new Uint8Array(w * h);
  let kept = 0;
  for (let y = 0; y < h; y++) {
    const my = Math.min(mh - 1, Math.floor((y * mh) / h));
    for (let x = 0; x < w; x++) {
      const mx = Math.min(mw - 1, Math.floor((x * mw) / w));
      if (data[my * mw + mx] === best) {
        mask[y * w + x] = 1;
        kept++;
      }
    }
  }
  categoryMask.close?.();

  if (kept < w * h * MIN_SUBJECT_SHARE) return null;
  return { mask, label: LABELS[best], delegate: activeDelegate };
}
