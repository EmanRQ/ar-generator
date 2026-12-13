// compile.js — turn an image into a MindAR .mind target, inline.
//
// Same pattern that ended up in the RIC showcase: no worker, so Vite's
// dependency optimizer cannot trip over `?worker&inline` on Windows.

import * as tf from '@tensorflow/tfjs';
import { CompilerBase } from 'mind-ar/src/image-target/compiler-base.js';
import { extractTrackingFeatures } from 'mind-ar/src/image-target/tracker/extract-utils.js';
import { buildTrackingImageList } from 'mind-ar/src/image-target/image-list.js';

// MindAR's bundle only registers the WebGL tfjs kernels. CPU fallback dies with
// "BinomialFilter not registered" — register both sets.
import 'mind-ar/src/image-target/detector/kernels/cpu/index.js';
import 'mind-ar/src/image-target/detector/kernels/webgl/index.js';

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed to load'));
    img.src = src;
  });
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data);
}

class InlineCompiler extends CompilerBase {
  createProcessCanvas(img) {
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    return canvas;
  }
  async compileTrack({ progressCallback, targetImages, basePercent }) {
    const percentPerImage = 100.0 / targetImages.length;
    let percent = 0;
    const list = [];
    for (const targetImage of targetImages) {
      const imageList = buildTrackingImageList(targetImage);
      const percentPerAction = percentPerImage / imageList.length;
      list.push(
        extractTrackingFeatures(imageList, () => {
          percent += percentPerAction;
          progressCallback(basePercent + (percent * basePercent) / 100);
        })
      );
    }
    return list;
  }
}

/**
 * Compile one or more images into .mind bytes.
 * @param {HTMLImageElement|HTMLImageElement[]} input
 * @param {(pct:number)=>void} [onProgress]
 * @returns {Promise<Uint8Array>}
 */
export async function compileImageTarget(input, onProgress = () => {}) {
  const images = Array.isArray(input) ? input : [input];
  await tf.ready();
  const compiler = new InlineCompiler();
  await compiler.compileImageTargets(images, onProgress);
  return toBytes(await compiler.exportData());
}
