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
| Shapes ▸ Line / Rectangle / Circle / Arc | L R C A | Line chains (tap the last point again to finish, the first to close); rectangle corner to corner; circle center + radius; arc start, end, point on arc. Tap the group button again for the other shapes. |
| Select | V | Tap to add/remove, drag on empty space to lasso. Drag a selected shape to move it (with snapping); drag its dots to reshape. Actions: Size, Copy, Mirror (across a line or the work plane), Array, Circular array, Rotate, Solid/Construction, Apply style, Extrude, Delete. |
| Modify ▸ Trim / Fillet | T G | Trim: tap a piece to remove it up to the nearest crossings. Fillet: tap inside a corner of two straight lines (radius in the bar below). |
| Extrude | X | Tap a shape and drag to extrude it (snaps to the grid and to points); tap without dragging to type a depth. |
| Dimension | D | Tap two points then place the dimension line; or tap a circle/arc for Ø/R. Drag the label dot with Select to move it. |
| Eraser | E | Touch or swipe across lines. |
| Measure | M | Distance between two points in 3D. |
| Work plane | W | Tap what you want to draw on; a ghost shows the result first. **Face** (side/top of an extrusion, inside of a closed shape) → plane on it. **Edge** → the face next to it, or a wall standing on it (pop-up: Face / Wall / Flat / Cross-section / Flip). **Point** → plane moves through it. Then it returns to your previous tool. To fine-tune: drag the blue arrow to offset, drag the orange arc to swing the plane about the orange hinge (snaps to angle steps, horizontal/vertical, through points, parallel to faces); tap either handle to type a value. Tap the red/green axis to make it the hinge. "3 points" → plane through three points. |

In the drawing tools, **press and hold on a face** (without moving) to put the work plane there (Menu ▸ can turn this off).

After drawing, **Set size** opens a keypad for exact lengths/diameters/widths.

Line styles (palette button): solid, construction (dashed), center (long dash),
three weights, colors. View styles (top bar): hidden lines, shaded, wireframe.

### Export (menu)

- **DXF – 3D model**: everything, Z up, mm; extrusions as edges; dimensions on a
  `Dimensions` layer.
- **DXF – work plane (2D)**: only the shapes lying on the current work plane, in
  its own coordinates — ready to use as a sketch in a CAD program.
- **SVG / PNG**: a clean line drawing of the current view.
- **OBJ**: lines only.

### Snapping

Endpoints, midpoints, centers, quadrants, intersections, points on curves,
the grid, 15° angle steps, alignment with recently used points,
parallel/perpendicular to recently touched lines, and projections of points on
other planes. **Hold a finger still on the screen** (or hold the round pad in the
corner, or Alt on a keyboard) to draw without snapping.

### Navigation and gestures

- 1 finger: orbit · 2 fingers: pan/zoom
- 2-finger tap: undo · 3-finger tap: redo
- Top bar: Top/Front/Right planes, saved planes, look at plane, 3D view, orthographic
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
  geom/       vectors, work-plane frames, curves, fitting, trim/fillet,
              extrusion expansion, transforms, dimensions (pure, tested)
  recognize/  stroke → shape recognition (pure, tested)
  snap/       snap engine and inference (pure, tested)
  model/      document, entity types
  commands/   undoable commands and history
  tools/      smart pen, shapes, select/edit, trim, fillet, extrude,
              dimension, eraser, measure, work plane
  view/       three.js viewport, entity rendering, plane grid, SVG overlay
  input/      pen/touch routing, gestures, palm rejection
  ui/         toolbar, popovers, keypad, styles
  io/         save/load (JSON), autosave, DXF/SVG/PNG/OBJ export
```
