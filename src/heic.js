// heic.js — decode HEIC/HEIF photos in the browser.
//
// Phones (especially iPhones, and many Android "high efficiency" camera modes)
// save photos as HEIC. Chrome/Android cannot open HEIC in an <img> or with
// createImageBitmap. libheif compiled to WebAssembly can.
//
// The ~2 MB decoder is loaded lazily — only when a picture actually needs it —
// so normal JPEG/PNG uploads never pay for it.

let libheifPromise;

function loadLibheif() {
  libheifPromise ??= import('libheif-js/libheif-wasm/libheif-bundle.mjs').then(async (m) => {
    // The bundle's default export is Emscripten's init function, not the
    // ready-made module — call it to get the { HeifDecoder } object.
    const factory = m.default;
    return typeof factory === 'function' ? await factory() : factory;
  });
  return libheifPromise;
}

/** Does this look like a HEIC/HEIF file, by type or by extension? */
export function isHeic(file) {
  return /hei[cf]/i.test(file.type || '') || /\.(heic|heif)$/i.test(file.name || '');
}

/**
 * Decode a HEIC/HEIF file and re-encode the first image as JPEG.
 * @param {File|Blob} file
 * @returns {Promise<Blob>}
 */
export async function convertHeic(file, quality = 0.92) {
  const libheif = await loadLibheif();
  const bytes = new Uint8Array(await file.arrayBuffer());

  const decoder = new libheif.HeifDecoder();
  const images = decoder.decode(bytes);
  if (!images?.length) throw new Error('no image found in that HEIC file');

  const image = images[0];
  const width = image.get_width();
  const height = image.get_height();
  if (!width || !height) throw new Error('HEIC has no usable image');

  const pixels = new Uint8ClampedArray(width * height * 4);
  const displayed = await new Promise((resolve) => {
    image.display({ data: pixels, width, height }, (out) => resolve(out));
  });
  if (!displayed) throw new Error('HEIC could not be decoded');

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('HEIC could not be converted to JPEG');
  return blob;
}
