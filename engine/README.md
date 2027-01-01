# Studio cutting engine (Rust → WebAssembly)

The hot part of cutting shapes into triangles (`fillTriangles`, `strokeTriangles` of `src/lib/studio/gl/tessellate.ts`),
ported line for line to Rust. The TypeScript stays as the reference and the fallback; the tests compare the two.

Build (needs rustup with the `wasm32-unknown-unknown` target):

    npm run wasm

which runs `cargo build --release --target wasm32-unknown-unknown` here and copies the result to
`src/lib/studio/gl/wasm/cut.wasm`. The `.wasm` is checked in, so a deploy needs no Rust.

The module has a plain C ABI (no wasm-bindgen): `alloc`/`free` for input buffers, `fill`/`stroke` that cut and leave
their triangles in a module-side buffer read through `out_ptr`/`out_len` (and `anc_ptr` for a stroke's anchors).

## Measured (what moved to Rust and what didn't)

The rule: a part moves to Rust only where a test shows it faster than the TypeScript it replaces, output letter
for letter the same (`fast.test.ts`, `fastPath.test.ts`). Best of 5, Node 20 on an M-series Mac, Jan 2027:

| Part | TypeScript | Rust | Used? |
|---|---|---|---|
| Fills → triangles (2,200 curved shapes, Dec 2026) | 29 ms | 14 ms | yes (`fastFill`) |
| Strokes → triangles (same) | 12 ms | 30 ms | no: copying points in and out costs more than the work |
| Move every path of a page (`move_paths`; 4,938 paths, 0.9 M chars of `d`) | 40 ms | 15 ms | yes (`fastMoveD`, via `translateScene`) |
| Same, 1,731 paths | 15 ms | 6 ms | yes |
| Reading a page's SVG text (`parseSvg`, 1.2 M chars) | 2 ms | — | no: not worth a port |
| Path bounds of a page (`tightPathBounds`, 4,938 paths) | 1 ms | — | no |

What the Rust path mover does not do: resize (`scaleShape`), turns, arcs under mirroring, or any shape but
`<path>`; those stay in TypeScript, which is also the fallback while the engine loads and for text that isn't ASCII.
