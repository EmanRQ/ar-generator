# AR Generator

Browser-only image-to-AR pipeline. Upload any image, compile it to a MindAR
tracking target, then open the viewer to see a 3D object anchored to it.

```
index.html   ── upload / compile ──> .mind + image preview
viewer.html  ── pick .mind ──> camera ──> 3D anchored to the image
```

Nothing is uploaded anywhere. The compile runs in the browser using tfjs +
MindAR's inline compiler.

## Commands

```powershell
npm run dev       # dev server (port 5180, HTTPS for camera)
npm run build     # production build -> dist/
npm run preview   # serve dist/ locally
```

## How it flows

1. Open `index.html` on your phone or laptop.
2. Drop or pick an image. The browser compiles it — a few seconds.
3. The page shows a preview of your image (print it, or keep it on another screen)
   and a **Download .mind** button plus an **Open AR viewer** link.
4. Open the viewer (the compiled .mind is already in sessionStorage, so it
   launches automatically if you came from the upload page, or pick a .mind file
   from disk).
5. Point your camera at the printed/displayed image. A 3D shape appears on top.

## What's in it

| file | role |
|---|---|
| `src/compile.js` | Image → .mind, inline compiler (no worker — avoids `os error 123`) |
| `src/main.js` | Upload page: drag-drop, compile progress, preview, hand-off to viewer |
| `src/viewer.js` | AR page: WebGL preflight, MindAR bootstrap, anchored 3D shape |
| `vite.config.js` | HTTPS via `@vitejs/plugin-basic-ssl` (port 5180) |

## Next phase

The 3D object in the viewer is currently a static sphere+tentacle. Planned:

- let the user **draw or place simple 3D shapes** in the upload page
- store them alongside the .mind (as a small JSON)
- viewer loads both: image → track, JSON → 3D scene

The anchor plumbing (`addAnchor(0)`) is already there — only the editor UI
and the JSON schema need adding.

## Gotchas

- The cert is self-signed (localhost only). A phone on the LAN gets a
  name-mismatch warning → tap **Advanced → Proceed** once per device. For a
  production deploy, swap in a proper cert or a tunnel.
- MindAR hard-requires WebGL and *hangs* if it isn't there. `viewer.js` runs a
  preflight that throws a readable error instead.
- `canvas` (the npm package) is pulled in by MindAR's dependency tree and fails
  to install on this machine — `--ignore-scripts` skips its native build, which
  we don't need.
- `three` is pinned to `^0.160.1` because MindAR imports `sRGBEncoding`,
  removed in later releases.
