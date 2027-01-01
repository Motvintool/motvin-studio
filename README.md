# Motvin Studio

The Studio app (motvin.com/studio): My files, projects, settings and the vector editor. Split out of `motvin-web` on
2026-12-31 so it can be built, released and sped up on its own. Vite + React; no server pages.

- Login: Firebase (same account as the site); keys in `.env.local` (`NEXT_PUBLIC_*`, the same names as the site's).
- Backend: `motvin-backend` (`NEXT_PUBLIC_API_BASE_URL`; `localhost:3000` in development) for Google Drive and fonts.
- Files: saved in the browser (IndexedDB `motvin-studio`), backed up to Google Drive.

## Run

```bash
npm run dev        # http://localhost:3002/studio/
npm test           # vitest
npm run lint
npm run typecheck
npm run build      # dist/, served under /studio/
npm run bench -- big 103        # zoom/pan frame times on a 103 MB file (dev server up, Mac plugged in)
npm run bench -- big 103 open   # how long that file takes to open (editor, first artboards, all artboards)
npm run wasm                    # builds the Rust cutting engine (engine/) to src/lib/studio/gl/wasm/cut.wasm
                                # (needs rustup with the wasm32-unknown-unknown target; the .wasm is checked in)
```

Against a production build: `npx vite preview --port 3003` then `PORT=3003 AUTH_GLOB='**/assets/index-*.js' npm run bench -- big 103`.
The bench signs in as a pretend user and stands in for Motvin's server (Drive not set up), so it needs no account.

## Deploy (Dokploy)

Live at motvin.com/studio since 1 January 2027, as a third service beside Backend and Frontend. Pushing `master` deploys it:

- Source: this repository, branch `master`, build type Dockerfile.
- Build-time Arguments: the `NEXT_PUBLIC_FIREBASE_*` values `motvin-web` has (`NEXT_PUBLIC_API_BASE_URL` defaults to
  `https://api.motvin.com`). The build stops when the Firebase ones are missing.
- Domain: `motvin.com`, path `/studio`, container port `3002`, **Strip Path off**.

Files saved here are `.mot` version 5, which the Studio in `motvin-web` can't open, so going back after that loses
access to newly saved files. The live site redirects its `/icons/studio` links to `/studio/open?…` here (motvin-web's
`next.config.ts`).

The backend needs `STUDIO_DRIVE_WEB_ORIGINS=https://motvin.com` beside its Google keys, or connecting Drive is refused.

## Layout

- `src/lib/studio` — the editor's model, files, Drive sync, text, the GPU renderer (`gl/`)
- `src/lib/studio/gl/fast.ts` + `engine/` — the cutting engine in Rust → WebAssembly (fills and strokes as triangles); the
  TypeScript in `gl/tessellate.ts` is the reference and the fallback while the `.wasm` is missing or loading
- `src/lib/studio/gl/textOutline.ts` — SVG `<text>` as glyph outlines on the card once its font is known
- `src/lib/studio/gl/card.ts` — the one drawing interface (`Card`) the layers draw through; `gl/webgpu/` (WGSL, pipelines,
  compute blur) and `gl/webgl2/` (GLSL) implement it. `gl/backend.ts` picks WebGPU when the browser has it, else WebGL 2,
  and moves every canvas to WebGL 2 if the WebGPU device is lost. `?gpu=webgl2` or `?gpu=webgpu` forces one (kept in
  localStorage `mvs-gpu`); the bench takes `GPU=webgl2|webgpu SEED=7` to draw the same file with each
- `src/components/studio` — the editor UI; `src/components/studio-home` — My files, settings, login
- `src/shims` — `next/link` and `next/navigation` on react-router, so the code moved over unchanged
- `src/lib/firebase`, `src/components/shared` — login, copied from the site
