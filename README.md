# Oh! Tools — tools.ohsigns.shop

Browser-based calculators and tools for the shop. Astro 5 + React 19 + Tailwind v4.
No backend, no accounts — everything runs client-side.

## Run locally
```
npm install
npm run dev        # http://localhost:4321
```

## Deploy to Cloudflare Pages
1. Push this folder to a Git repo (its own repo, or a subfolder of an existing one).
2. Cloudflare dashboard → Workers & Pages → Create → Pages → connect the repo.
   - Build command: `npm run build`
   - Output directory: `dist`
   - (If in a subfolder, set the root directory accordingly.)
3. Custom domain: add `tools.ohsigns.shop`. Since ohsigns.shop's DNS is already
   on Cloudflare, it creates the CNAME + certificate automatically.

## Structure
- `src/pages/*.astro` — one page per tool + index (each is a real, indexable URL)
- `src/components/tools/*.tsx` — the tools as React islands (`client:load`)
- `src/components/ui/` — shared primitives (Panel, Stat, NumField, SegmentedPicker…)
- `src/lib/` — shared math/format/storage helpers
- `src/styles/global.css` — Tailwind v4 theme tokens (ink/paper/CMYK)

## Notes
- Tint estimator stores "garage" measurements in localStorage (per browser),
  with JSON export/import for backup.
- Handwriting Font (`/handwriting-font`): prints a 2-page template with corner marks,
  reads scans/photos in the browser (corner marks → homography → per-box crop), traces
  each box to Bézier outlines, then offers a glyph editor, spacing and kerning. Exports
  OTF (opentype.js), TTF and WOFF2 (fonteditor-core; `public/handfont/woff2.wasm` is a
  copy of its encoder). Kerning is written as both GPOS and kern tables. Work saves in
  localStorage; scanned boxes in IndexedDB.
- Effects (`/effects`): upload a logo or image and rebuild it as an animated effect.
  Effects live in `src/lib/effects/` and are listed in `registry.ts`; each one brings its
  controls, a WebGL2 fragment shader (preview, PNG, video, GIF) and a CSS snippet writer,
  so a new effect needs no UI code. Effects so far: CRT phosphor (`crt.ts`), Off-Register wobble (`offregister.ts`, CMYK plates that drift and snap back; its CSS snippet uses one PNG per plate, made in the browser through `snippetImages`), Glitch / RGB split (`glitch.ts`, stepped jolts where the color channels tear apart, slices jump and the picture shakes; its snippet uses one PNG per color channel, tiled into strips with `clip-path` keyframes), Neon flicker (`neon.ts`, a glow and white-hot core with stepped flickers and one sputtering part you place; its snippet uses a lit-tube PNG and glow PNGs made in the browser, with opacity keyframes), and Holographic foil (`holo.ts`, rainbow foil bands and a light streak that slide while the image tilts in 3D; its snippet needs no extra images: the image is the base layer and the mask for a blended `repeating-linear-gradient` and a streak gradient, which slide with `transform` keyframes, sized in `cqw`, inside a `perspective()` + `rotate3d()` card), and Vinyl peel reveal (`vinyl.ts`, transfer tape that peels back from a corner or edge, folded flat over itself with a curl and a shadow, then fades back on; its snippet needs no extra images: the stuck tape and the peeled flap are `clip-path` half-planes whose corners move with the fold, the flap is mirrored with a fixed `transform: matrix()` and slid with the `translate` property, the shadow is a blurred copy of the flap inside the stuck tape, and the curl shading rides along on a gradient), and Marker write-on (`marker.ts`, the lettering draws itself in stroke by stroke with a wet-ink tip; `strokes.ts` works the strokes out from the image: it thins each ink shape to a center line, walks it like a pen and gives every pixel the time the pen reaches it, as a "time map". The shader gets that map as a data texture through `textures` (any effect can ask for these; the renderer makes them once per image and settings and shares them between the preview and the exports). Its snippet is an inline SVG with no scripts: the map as a gray PNG, turned into masks by SVG filters whose `intercept` is animated with `<animate>`), and Halftone pulse (`halftone.ts`, the image rebuilt as a turned grid of round, square, diamond or line dots sized by the art's coverage or tone, with a wave that runs across it in a line, out from the middle or a point, or all at once, growing and shrinking the dots as it passes; the per-cell ink amount and color are worked out once on the CPU and reach the shader as small data textures. Its snippet is an inline SVG with no scripts: a "halftone map" PNG holds each pixel's distance from its dot's centre, the dot's full size and its place in the wave, and SVG filters turn that into the dots, with the wave's timing animated by `<animate>` on a `feComponentTransfer` intercept and a table for the wave's shape; a second PNG holds the dot colors), and Sticker hop (`sticker.ts`, the image becomes a die-cut sticker with a border that follows the art's outline, an edge shadow and a sheen, and it drops, slides or pops in, hops with squash and stretch and a rotation wobble over a floor shadow that shrinks in the air, holds, then leaves. The motion is keyframe tracks (translate x, translate y, scale, rotate, floor shadow, opacity, sheen) with a cubic-bezier ease per key; the preview evaluates them on the CPU and the shader draws that frame, and the snippet writes the same tracks as `@keyframes` on nested elements, one transform property each. The sticker shape comes from a distance transform of the art's alpha (holes inside can be filled like a die cut); the shader reads the signed distance and the edge shadow as data textures, and the snippet gets them as a shape PNG, also used as the sheen's `mask-image`, and a shadow PNG). Video uses
  MediaRecorder (MP4 where the browser can, otherwise WebM), recorded in real time (see-through WebM where the browser can); GIF
  uses the `gifenc` npm package with one palette per loop, optionally with a clear color. Presets save as JSON;
  current settings stay in localStorage.
  Effects can be stacked like layers (`stack.ts`, drawn by `StackRenderer` in `renderer.ts`). The
  image is placed once on a canvas-sized texture with the stack's margin (the biggest of the
  layers' `pad` settings, or one you set); then each switched-on layer, bottom first, runs its own
  shader with `pad` 0 and `ctx.stacked` true, see-through, into a texture that the next layer reads
  as its `u_img` (premultiplied, mipmapped, row 0 at the top, like an uploaded image). The last
  result is laid on the stack's background, or left see-through, on the canvas. Data textures are
  worked out from the image at rest, placed the same way, so the stroke map and sticker outline
  don't follow a moving layer under them (the tool warns and offers to move them under it); Halftone
  pulse reads its cells from the layer below every frame when stacked (`u_live`). Loops: the stack's
  loop is picked automatically (the longest layer's, or a multiple of one layer's loop of at most
  12s that keeps every layer within 15% of its own speed) or set by hand, and each layer repeats a
  whole number of times in it, retimed slightly to fit, or plays once, stretched. A stack has no CSS
  snippet unless exactly one layer is on, because each effect's snippet redraws the image from its
  own picture files. Stacks save as JSON (`kind: "stack"`); one layer is the plain single-effect tool.
- QR generation uses the `qrcode-generator` npm package (no CDN).
- Vehicle model autocomplete uses the free NHTSA vPIC API; degrades to free
  text when offline.
