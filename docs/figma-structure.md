# Studio built the way Figma is built

Goal (set 2027-01-01): Motvin Studio built close to how Figma is built, as a foundation for later
features (plugins, per-shape history, live editing if ever wanted). Not an exact copy: Figma's code is
private. Saving stays in Google Drive and the newest save wins, by choice.

| Part | Figma | Studio before | Studio after |
|---|---|---|---|
| Drawing | graphics card | graphics card | done |
| Panels | React + TypeScript | React + TypeScript | done |
| Shapes | objects | SVG text | objects (`lib/studio/scene.ts`) |
| File format | its own | SVG inside `.mot` | own tree format, still `.mot`, old files open |
| Engine | C++ → WebAssembly | TypeScript + Rust fills | Rust where a test shows it faster |

## 1. Shapes as objects

`sceneModel.ts` is the object model: a tree of `SceneNode { key, tag, attrs, children, lay }`.

- `sceneOf(source)` reads SVG text into the tree; `svgOf(scene)` writes it back. Whitespace, quotes and words
  between elements are kept on the nodes (`lay`) only where they differ from the plain form, so **any** text comes
  back letter for letter (tested on 3,300 real artboards), and both directions are cached: nothing is re-read or
  re-written unless it changed. `writeDoc` gives the text and its parsed form in one pass, so `parseSvg` of that text
  reads nothing.
- Node ids stay the preorder index, as `parseSvg` numbers them, so the selection, undo and every function keep
  working. Each node also carries a `key` that is stable for the session (Figma's node id), for per-shape history and
  live edits later.
- **Every edit is an object edit.** The edit helpers (`setAttrEdit`, `removeAttrEdit`, `removeNodeEdit`,
  `replaceNodeEdit`, `insertEdit`, `innerEdit`, `appendToRootEdit`, `insertAfterEdit`) describe what they do to the
  tree (`op`), and `applyEdits` applies them to the tree (`applyOps`), then writes the text from it. The old text
  splicing stays only as the reference (`applyTextEdits`) and the fallback for the ~50 places that still splice raw
  text (ranges across elements, attribute-value spans): those are the next to move. A random-edit test checks that
  the tree path gives the very text the text path would, on real artboards.
- The move tool, resize handles, arrow keys, grow and Round to pixels go straight to the scene (`moveText`,
  `sizeText`); a drawing with instances or clips takes the text route for those (they move as wholes).
- Geometry maths is `shapes.ts` either way, so the two paths can't drift.

Cost: a whole-page recolour of 4,938 shapes takes 8 ms by objects against 3 ms by text splicing (both well inside a
frame); a whole-page move is 15 ms by objects + Rust against 40 ms by text.

## 2. File format

`.mot` version 5 is Studio's own binary form (`motBinary.ts`) of the object trees, gzipped. Names go in a table
once; path numbers are written as numbers (thousandths, as the difference from the point before, in a stream of their
own) where that gives the very same text back, text otherwise; the structure is written node by node. It is not
readable as text. Versions 1–4 (gzipped JSON) still open; the Drive list and change records stay JSON, since every
Studio reads those.

Size (8 real-style path artboards, 3-decimal numbers): 1.42 MB against 1.81 MB as text, 22% smaller; raw, 3.48 MB
against 10.5 MB. Files whose numbers have 17 digits (the test generator's) gain nothing: those stay text.

A Studio older than this can't open a version-5 file, so the deployed Studio must be updated **before** anyone saves
with this build. Drive files are rewritten only when next saved.

## 3. Engine

Rust is used only where a measured test shows it faster than the TypeScript it replaces, with the same output. Fills
already were (2×). Added now: moving every path of a page (`engine/src/path.rs`, `fastMoveD`), 40 ms → 15 ms on the
300 MB file's biggest page, which is what a drag of a whole page costs each frame. Strokes, SVG reading and path
bounds were measured and stay in TypeScript. Numbers and what was left out: `engine/README.md`.

## 4. Drawing on the graphics card, measured (2027-01-01)

The canvas already draws the way Figma's does: every shape's fill and stroke as triangles on the card
(`lib/studio/gl/artLayer.ts`), effects as passes on the card (`fxPass.ts`), text from glyph outlines, the closed
artboards as one picture (`boards.ts`), point handles and selection outlines on the card too. The SVG over the canvas
holds only the boxes, handles and marks; a layer goes to the SVG only for a filter from another app, a pattern the
card has no paint for, or a colour it can't read. Zooming and panning change one matrix; a drag slides the picked
shapes by another and the file changes once, on release.

Measured on the 300 MB file's biggest page (4,938 paths, 4,937 picked), Chromium, WebGPU, frames in ms:

| Action | Before | After | Where the time went |
|---|---|---|---|
| First press on a shape (cold) | 430–470 | 100–130 | the layer list read layout inside React's commit (`LayersPanel` RowWindow); now next frame |
| Drag the shapes, per frame | 17 (60 fps) | 17 | already on the card; the board painter read the viewport's rect every frame (now twice a second) |
| Release inside the artboard | 233 | 17–83 | the drop handler read the whole drawing before finding the shapes stayed home |
| Release outside the artboard | 633 | 633 | a real move out to a free layer (copy, delete, re-cut); left as is |
| Redo of the move | 700 | 33–50 | per-artboard caches by object identity (`frameMemo.ts`, `noPics`) |
| Drag the artboard itself, per frame | 21, spikes to 50 | 17 | the file fingerprint was hashed again on every step (now kept by text, `saveKey.ts`) |

What is not Figma's: the file is still one text per artboard underneath the object tree, so a committed edit re-reads
and re-cuts that artboard (about 50 ms on a 1.2 MB page). Figma's tree is the file. That gap shows only on release of
an edit on a page this size, never during the gesture.

## 5. Clipboard, like Figma's

⌘C (and Copy, Cut in the menus) put the layers in an HTML note only Studio reads (`data-motvin-layers`, base64 of
the self-contained SVG; `lib/studio/clipboard.ts`). Plain text carries only a text layer's words, so a copy pasted in
a chat or an editor leaves no code, as Figma's does. ⌘V reads the note first, then falls back to SVG text from any
other app, as before. "Copy SVG" and "Copy as SVG" still put code on the clipboard.
