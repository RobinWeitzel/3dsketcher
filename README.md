# 3D Sketcher

> **Disclaimer:** This project was vibecoded with Claude Code. The entire codebase was generated through AI-assisted development.

Quick, clean 3D engineering sketches on a tablet with a pen. It is not a CAD
program: the aim is to get an idea down accurately enough to rebuild it
properly in CAD later. Units are millimetres.

**[Try it live](https://robinweitzel.github.io/3dsketcher/)**

## How it works

You draw on a **work plane** in 3D. Strokes are cleaned up into real geometry
(lines, arcs, circles, rectangles, polylines, smooth curves) and snapped to
what is already there. Move the plane onto existing geometry to build up 3D shapes.

### Tools

| Tool | Key | Use |
|---|---|---|
| Smart pen | P | Draw naturally. Strokes become clean shapes. Press and hold at the end of a stroke to force a shape, then keep moving to adjust it. "Keep freehand" undoes the cleanup. |
| Line | L | Tap–tap–tap (or drag) a chain. Tap the last point again to finish; tap the first point to close. |
| Rectangle | R | Corner to corner. |
| Circle | C | Center, then radius. |
| Arc | A | Start, end, then a point on the arc. |
| Eraser | E | Touch or swipe across lines. |
| Measure | M | Distance between two points in 3D. |
| Work plane | W | Tap a point → move the plane there. Tap a line or rectangle edge → stand the plane up on it (tap again: flat, then cross-section). Tap a circle/arc → use its plane. Drag → offset along the normal. "3 points" → plane through three points. |

After drawing, **Set size** opens a keypad for exact lengths/diameters/widths.

### Snapping

Endpoints, midpoints, centers, quadrants, intersections, points on curves,
the grid, 15° angle steps, alignment with recently used points,
parallel/perpendicular to recently touched lines, and projections of points on
other planes. **Hold a finger still on the screen** (or hold the round pad in the
corner, or Alt on a keyboard) to draw without snapping.

### Navigation and gestures

- 1 finger: orbit · 2 fingers: pan/zoom
- 2-finger tap: undo · 3-finger tap: redo
- Top bar: Top/Front/Right planes, offset, rotate, saved planes, look at plane, 3D view, orthographic
- Mouse: right drag orbits, middle drag pans, wheel zooms

## Development

```bash
npm install
npm run dev      # dev server
npm test         # unit tests (geometry, recognition, snapping)
npm run build    # typecheck + production build into dist/
```

## Code layout

```
src/
  geom/       vectors, work-plane frames, curves, fitting (pure, tested)
  recognize/  stroke → shape recognition (pure, tested)
  snap/       snap engine and inference (pure, tested)
  model/      document, entity types
  commands/   undoable commands and history
  tools/      smart pen, line, rect, circle, arc, eraser, measure, work plane
  view/       three.js viewport, entity rendering, plane grid, SVG overlay
  input/      pen/touch routing, gestures, palm rejection
  ui/         toolbar, popovers, keypad, styles
  io/         save/load (JSON), autosave, OBJ export
```
