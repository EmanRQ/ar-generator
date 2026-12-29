# AR Generator

Browser-only picture → AR pipeline. Drop in any picture, it becomes a **pop-up
card** — the visible silhouette, extruded into a thin 3D slab textured with the
real image — and the viewer anchors that card to the picture when the camera
sees it.

```
index.html   ── picture ──> cutout ──> extruded pop-up + shape panel + .mind
viewer.html  ── saved session ──> camera ──> the same card, pinned to the picture
```

Nothing is uploaded anywhere. Segmentation, geometry and the tracking-target
compile all run in the browser.

## Commands

```powershell
npm run dev       # dev server (port 5180, HTTPS for camera) — unminified, slow on a phone
npm run build     # production build -> dist/
npm run preview   # serve dist/ on port 5180, HTTPS — use this one for phone testing
```

For phone testing over Tailscale, use `npm run preview`: the dev server ships
~30 MB of unminified modules, the production build ships ~1.5 MB (~0.4 MB
gzip) in 3 requests.

### Phone link (trusted HTTPS)

Use the Tailscale MAGICDNS name, not the IP:

```
https://desktop-iaik8jq.tail5da516.ts.net:5180/
```

The camera (`getUserMedia`) only works in a *trusted* secure context. Chrome
treats an HTTPS page whose certificate was clicked through (self-signed, IP
address) as insecure — `navigator.mediaDevices` is `undefined`, and the AR
viewer shows "Your picture is here — the camera is not".

The cert lives in `.certs/ts.crt` + `.certs/ts.key` (gitignored) and is issued
by Let's Encrypt through Tailscale. Renew with:

```powershell
tailscale cert --cert-file .certs/ts.crt --key-file .certs/ts.key desktop-iaik8jq.tail5da516.ts.net
```

`vite.config.js` uses those files for both `dev` and `preview`; without them it
falls back to the self-signed `basicSsl` cert (fine for WebGL, bad for the
camera). IndexedDB is per-origin — a picture saved under the old IP link will
not show up after switching to the hostname link; upload it once more there.

## How it flows

1. Open `index.html` on a phone.
2. Pick or take a picture. The cutout, the pop-up and the shape panel appear at
   once; the `.mind` compiles in the background.
3. Wrong cutout? Pick a brush:
   - **Select wanted** (bright green, default) paints the part you want *into*
     the 3D object. If the auto-cutout could not find the object (busy
     background), nothing is selected at first — you paint it in with green.
   - **Remove unwanted** (bright red) cuts parts away.
   Drag with a finger; the brush snaps to colour regions (assist). **Undo**
   steps back one stroke; after 3 undos the snap becomes gentle, after 5 it is
   off (free brush). **Reset** returns to the automatic cutout.
4. **Open AR viewer** — the `.mind` and the card are already in IndexedDB.
5. Point the camera at the picture (printed, or on a second screen).
   Once the object is on screen: **drag** with one finger to spin it,
   **pinch** to zoom, **double-tap** to reset.

Sample CC0 animal images for trying it out (and for the demo video) are in
[`samples/`](samples/README.md) — a mallard duck and a scarlet macaw on white
backgrounds.

Pictures made on this phone are kept in **Recent pictures** for 24 hours
(IndexedDB `history` store); tap one to reopen it with its edits, or open the
viewer with it again.

## How the "3D" works

There is no 3D reconstruction and no ML model in the loop. It is a silhouette
extrusion:

| step | file | what happens |
|---|---|---|
| mask | `card.js` | alpha, else flood-fill the background in from the border |
| contour | `card.js` | marching squares → closed loops → RDP simplify → biggest loop wins |
| geometry | `card.js` | `ExtrudeGeometry`, UVs projected from *image* space so the texture lands where the mask was |
| description | `card.js` | aspect / fill / circularity → a plain-English shape name |

That keeps the result exactly faithful to the picture — it *is* the picture —
and costs a few milliseconds instead of a GPU round-trip.

## What's in it

| file | role |
|---|---|
| `src/card.js` | mask → contour → extrusion → shape description |
| `src/heic.js` | HEIC/HEIF → JPEG fallback via libheif WASM (lazy) |
| `src/ai-cutout.js` | optional on-device AI background removal (MediaPipe DeepLab-V3, lazy) |
| `public/models/` | DeepLab-V3 `.tflite` model (2.8 MB) |
| `public/mediapipe/wasm/` | MediaPipe vision WASM runtime (~13.5 MB, cached after first use) |
| `src/compile.js` | image → `.mind`, inline compiler (no worker — avoids `os error 123`) |
| `src/main.js` | upload page: drop, analyse, preview, hand-off |
| `src/preview.js` | three.js viewport for the upload page |
| `src/store.js` | IndexedDB hand-off between the two pages |
| `src/viewer.js` | AR page: WebGL preflight, MindAR bootstrap, anchored card |
| `vite.config.js` | HTTPS via `@vitejs/plugin-basic-ssl` (port 5180) |

## Formats

Any picture the browser can open works (JPEG, PNG, WebP, GIF…). **HEIC/HEIF
photos also work** — the format iPhones and many Android "high efficiency"
camera modes save — even though Chrome cannot read HEIC natively. They are
decoded in the browser with a WebAssembly build of libheif (`src/heic.js`) and
re-encoded to JPEG automatically; the ~2 MB decoder is lazy-loaded only when a
HEIC picture is actually picked, so normal uploads never pay for it.

## Automatic background removal (AI)

When the simple border flood-fill cannot find a background (busy photo), the
page falls back to **on-device AI segmentation** — Google MediaPipe
Image Segmenter with **DeepLab-V3** (`src/ai-cutout.js`):

- Runs entirely in the browser (WASM), no photo leaves the device.
- Recognises 20 Pascal-VOC classes: **bird, cat, dog, cow, horse, sheep,
  potted plant**, person, car, bottle, chair, sofa, etc. The biggest
  non-background class becomes the cutout automatically (e.g. a duck or parrot
  is found as `bird`).
- Cost: ~2.8 MB model + ~13.5 MB WASM runtime in `public/`, downloaded **only
  the first time** it is needed and cached afterwards. Inference ~0.1–1 s on
  CPU/GPU.
- If no known class is found the picture stays unselected and the green brush
  is used as before. The brush always remains for fine-tuning.

Apache-2.0 (MediaPipe Tasks Vision + DeepLab-V3 model).
For arbitrary objects outside those 20 classes, a larger general model such as
`@imgly/background-removal` (~40–55 MB first download, AGPL-3.0) could be added
later.

## Shape description

`describeShape()` reports one phrase plus two numbers:

- **Wide / Tall / Square-ish** from the bounding-box aspect ratio.
- **rectangular / round / rounded / jagged** from fill and circularity.

Circularity is *normalised against a rectangle of the same aspect* — raw
circularity scores every rectangle at ~78% "round", which is nonsense. After
normalisation a plain box reads as a box and an oval reads as round.

## Known limits

- **Cutout quality is the whole game.** A uniform border gives a clean cutout;
  a busy or gradient border first tries the on-device AI segmenter (for its 20
  known classes), and if nothing is recognised selects **nothing** at first,
  so the user paints the wanted object with the green *Select wanted* brush.
  Faded pixels in the picture are not in the 3D object. The AI mask is coarse
  (257×257 model input) — the brush refines the edges.
- **One silhouette.** Holes and separate pieces are ignored — the largest closed
  loop wins. A picture of a cup with a handle still reads as one shape; a picture
  of three separate objects keeps only the biggest.
- **Tracking quality is not checked yet.** MindAR tracks texture, not objects. A
  flat or blurry picture compiles fine and then tracks badly. This is the next
  thing to fix before a non-technical user touches it.
- The viewer sets MindAR's smoothing filter to `filterMinCF: 0.0001,
  filterBeta: 0.001` (defaults are 0.001 / 1000, which shake visibly on a
  phone) and does not animate the anchored object, so the card stays still on
  the picture.
- The card is scaled so its longest side is 1 MindAR unit (≈ the target's width).
  Tall pictures therefore overhang the target.

## Gotchas

- The cert is self-signed (localhost only). A phone on the LAN gets a
  name-mismatch warning → **Advanced → Proceed** once per device.
- MindAR hard-requires WebGL and *hangs* if it isn't there. `viewer.js` runs a
  preflight and a start timeout that throws a readable error instead.
- `canvas` (the npm package) is pulled in by MindAR's dependency tree and fails
  to install here — `--ignore-scripts` skips its native build, which we don't use.
- `three` is pinned to `^0.160.1` because MindAR imports `sRGBEncoding`, removed
  in later releases.
- `@tensorflow/tfjs` is imported by `compile.js` but is only present because
  `mind-ar` depends on it. It should be a direct dependency.

## Next phase

- A tracking-quality check on the picture before compiling.
- Cards: saved shape + editable text alongside the `.mind`.
- Calm visual mode for the learning use case.

## Backup / restore

Milestone tag **`core-working-v1`** marks the first fully working core:
upload/take photo → cutout → green/red brush edit → extruded pop-up → camera
check → MindAR AR, plus HEIC support, 24-hour history and smoothed tracking.

A standalone snapshot also lives outside the project:

```
C:\Users\Eman\Desktop\AR Generator Backups\ar-generator-core-working-v1-2026-12-23.zip
```

Restore from git (discards anything committed after the tag):

```powershell
git reset --hard core-working-v1
```

Or from the zip — extract it to a fresh folder, then:

```powershell
npm install --ignore-scripts
npm run build
npm run preview   # https://desktop-iaik8jq.tail5da516.ts.net:5180/
```

`.certs/` (private key) and `.diag.log` are not in the backup. Regenerate the
trusted cert with the `tailscale cert ...` command above; without it Vite
falls back to the self-signed cert.
