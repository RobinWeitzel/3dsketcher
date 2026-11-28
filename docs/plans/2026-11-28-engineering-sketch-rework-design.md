# Engineering Sketch Rework — Design Plan

## Goal

Make it quick to draw clean 3D engineering sketches on a tablet with a pen
(Samsung Tab + S Pen). Users are engineers, not artists. A sketch should
explain an idea well enough to model it properly in CAD later.

**In scope:** clean lines, arcs and circles; snapping and inference; work planes
in 3D; approximate dimensions; simple 3D helpers (extrude, mirror); export that
a CAD program can import.

**Out of scope (on purpose):** parametric constraint solver, feature history,
solids and booleans, real surface modelling. If a feature needs one of these,
it does not belong here.

## Diagnosis: what limits the current app

| Area | Today | Problem |
|---|---|---|
| Data model | A stroke is a raw list of 3D points stored on a `THREE.Line`/`Mesh` (`StrokeManager.js`) | Shaky input stays shaky forever. There is nothing to snap to or edit, only points. |
| Plane | One global plane, moved with handles (`PlaneHandles.js`) | You can't place a plane *on existing geometry*, which is the main 3D workflow. |
| Snapping | Only 5° rotation snap on the plane handles | No grid, endpoint, angle or alignment snapping while drawing. |
| Rendering | 1px `THREE.Line`, or a `TubeGeometry` for thick strokes | Line width depends on depth, the look is inconsistent, tubes are heavy. No construction or hidden-line styles. |
| Undo | Stroke add/remove only | Plane moves, edits and layer changes can't be undone. |
| Architecture | `ModeController` (700 lines) mixes UI, inline CSS and state; `InputHandler` is one big if/else per tool; `main.js` monkey-patches `endStroke` | Each new tool makes this worse. |
| Export | STL/OBJ of tubes | Tubes around lines are not useful in CAD. |

The main change is the **data model**: from *ink* (point lists) to
*entities* (line, arc, circle, spline…) that sit on a *work plane*. Recognition,
snapping, editing, dimensions and DXF export all build on that.

---

## 1. Core data model (foundation)

```
Document
 ├─ units: 'mm' | 'cm' | 'in', gridStep
 ├─ workplanes[]  { id, name, origin(3D), xAxis, yAxis (orthonormal) }
 ├─ layers[]      { id, name, visible, locked, color }
 └─ entities[]    { id, layerId, workplaneId, style, type, params }
       type: point | line | polyline | arc | circle | ellipse | rect | spline | freehand
       params: in plane-local 2D (u,v) coords, e.g. line {a:[u,v], b:[u,v]}
       style: { kind: 'solid'|'construction'|'center'|'hidden', weight: 1|2|3, color }
```

- Entities are stored in **2D on their work plane**. That keeps the geometry
  maths 2D (fitting, snapping, intersections) and makes DXF/SVG export simple.
  3D comes from the plane transform.
- Work planes are first-class and saved, so you can go back to "Top of
  bracket" later.
- The rendering layer (`three.js` objects) is rebuilt from the document. It
  never holds the only copy of the data.
- **Commands** (`AddEntity`, `DeleteEntity`, `EditEntity`, `SetWorkplane`,
  `Transform`…) give one undo/redo stack that covers everything.
- File format v2 with a migrator: old v1 strokes load as `freehand` entities on
  a fitted plane, so existing sketches still open.

## 2. Making pen input look clean

Two ways to draw, both producing the same entities:

### a) Smart pen (default): recognise on pen-up
A pipeline that runs when the pen lifts, as pure functions that can be unit-tested:

1. Resample and smooth (remove jitter, use `getCoalescedEvents()` for density).
2. Find corners (ShortStraw / curvature method) and split into segments.
3. Fit each segment: **line** (low perpendicular error relative to length),
   **arc/circle** (least-squares circle fit), otherwise **spline**
   (Ramer-Douglas-Peucker + a smooth Catmull-Rom/Bezier fit).
4. Whole-stroke checks: closed and 4 near-right corners → **rectangle**; closed
   and round → **circle/ellipse**; several lines → **polyline**.
5. Snap the fitted result (endpoints, angles, radii; see §3).
6. Show the result right away, with a small chip: *"Line ✓ · keep freehand"*.
   Tapping it reverts the stroke to its raw shape.

Plus **draw-and-hold**: if you pause with the pen down at the end of a
stroke, it snaps to a shape right away (the QuickShape pattern from Samsung
Notes and Procreate, so tablet users already know it). Dragging while still
holding adjusts the size and rotation of the shape.

### b) Explicit tools (precise)
Line/polyline (tap–tap–tap), rectangle (2 corners or centre+corner), circle
(centre+radius, 2 or 3 points), arc (3-point, centre-start-end, tangent from an
endpoint), construction line. Use these when you know what you want. They
make no guesses.

### Line style
Engineering look, not brush look: constant screen-space width
(`Line2`/`LineMaterial` from three/addons, which replaces `TubeGeometry`), 2–3
fixed weights, dashed **construction** lines, dash-dot **centre lines**,
endpoint dots shown while editing. Pressure only affects freehand.

## 3. Snapping & inference (the biggest gain in quality)

A `SnapEngine` that takes a pen position (screen px) and returns the best
snap target plus a visual hint. Tolerances are in **screen pixels** (about
14 px, adjustable), so they work the same at any zoom.

Priority order (highest first):

1. **Endpoint**, **midpoint**, **centre** (arc/circle), **intersection**,
   **quadrant points** of circles
2. **On-entity** (nearest point on a line or curve)
3. **Inference guides** (dotted lines, as in SketchUp):
   - horizontal/vertical alignment with existing points, in plane axes
   - extension of an existing line
   - **parallel** / **perpendicular** to a line you hovered recently
   - **tangent** to a circle or arc
4. **Angle snap** of the segment in progress: 15° steps (adjustable), relative
   to the plane axes and to the previous segment
5. **Length/radius snap** to grid step increments; **equal length** to a
   recently touched line
6. **Grid**

Points of entities **on other planes** that lie on the current plane, or
whose projection is close, can be snapped to as well. This lets you join
geometry across planes, for example to draw the side wall of a box from the
corners of its base.

Feedback: a coloured marker for each snap type (□ endpoint, △ midpoint, ○ centre,
✕ intersection) and a short label. Hint lines fade out.

Turning snapping off for a moment: **hold a finger anywhere on the screen**
(the non-drawing hand) while drawing, or use the S-Pen barrel button. This
replaces Shift/Alt on a desktop.

## 4. Work planes: the 3D workflow

The plane-handle gizmo stays, but the main way to place a plane is **on
geometry**:

- **Tap a point** → move the plane there, keeping its orientation.
- **Tap a line** → plane contains that line, rotated to the nearest principal
  orientation, or perpendicular to the current plane ("stand a wall on this
  edge").
- **Tap a line end** → plane perpendicular to the line at that end, for
  drawing a cross-section.
- **3 points** → plane through them.
- **Tap a closed shape** → that shape's plane.
- **Offset** current plane by a number you type (keypad pops up), or by
  dragging the arrow with grid-step snapping.
- Rotation snaps at 15°/90° with a readout (5° exists today).
- **Named planes** list: quick switching, plus the three main planes at
  the origin.
- **Look at plane** button: animates the camera to face the plane straight on,
  with an orthographic option. Drawing face-on gives much cleaner results.
  A second button goes back to the previous 3D view.
- Keep the current "ghost geometry behind the plane" shader. It works well.

## 5. Dimensions & numbers (light, no solver)

- Live readout while drawing: length and angle for lines, radius for circles.
- Tap the readout during or after drawing → large numeric keypad suited to
  pen use → the value is applied ("this line is 40 mm"). This is a one-off
  edit, not a stored constraint.
- Optional **dimension annotations** (linear, radius/diameter, angle) shown in
  3D and exported. Changing one changes the entity it belongs to. Nothing else
  updates.
- Document units plus a grid step; the ruler tool becomes "measure between
  snap points".

## 6. Editing

- **Select** tool: tap or lasso; shows endpoint/centre handles; drag handles
  with full snapping.
- Move / copy / rotate / **mirror** the selection (about a line, or about a
  plane through it), **linear/circular array**.
- **Trim/extend** to the nearest intersection (tap a segment to trim).
- **Fillet** a corner between two lines with a set radius. Engineers use this
  constantly, and it is easy to do in 2D.
- Change a selection's style (solid ↔ construction) and layer.
- The eraser works per entity, or per segment when Trim mode is on.

## 7. 3D helpers (help people read the shape)

- **Extrude** a closed profile by a distance: copies the profile along the
  plane normal and adds connecting edges, with optional semi-transparent
  faces. One tap turns a rectangle into a box.
- **Revolve preview** (profile + axis → a few rotated copies and circles).
  Optional.
- Primitive wireframes: box, cylinder, from snapped corners or centres.
- View styles: wireframe / **hidden lines dashed** / faces shaded. Can wait
  until Phase 4.

## 8. Tablet / S-Pen input model

- **Pen** = draw/act. **Finger**: 1 finger orbit, 2 fingers pan/zoom (as
  today). **2-finger tap = undo, 3-finger tap = redo** (as in Procreate and
  Concepts). The current "finger tap toggles move-plane" is removed; plane
  editing gets its own tool.
- Palm rejection: ignore touch while the pen is hovering or pressed
  (`pointerType === 'pen'` hover events), not just while drawing.
- Hover preview: show the snap marker before the pen touches (S Pen supports
  hover in Chrome on Samsung).
- Barrel button: hold to suspend snapping (S Pen in Chrome reports it as
  `buttons & 2`). Earlier commits had trouble with this, so it must be tested on
  the device with a fallback.
- UI: move the main tools to a **vertical side rail** with big targets (≥ 44
  px), a context bar for the active tool's options, and a left/right-handed
  setting. Put the "hold to disable snap" area where the non-drawing hand's
  thumb rests.

## 9. Export

- **DXF** (3D LINE/ARC/CIRCLE/LWPOLYLINE/SPLINE, layers kept): imports into
  Fusion, FreeCAD, SolidWorks and Onshape. This is the main handoff to CAD.
  Per-plane 2D DXF export is also useful: "send this sketch to a CAD sketch".
- **SVG/PNG** of the current view, for documentation and chat.
- Keep OBJ for line geometry. Drop STL, or keep it only for extrusions with
  faces.

## 10. Architecture refactor

```
src/
  model/       Document, Entity types, Workplane, Layer, serialization + v1 migration
  geom/        2D/3D maths: fits, intersections, projections (pure, unit tested)
  recognize/   stroke → entities pipeline (pure, unit tested)
  snap/        SnapEngine + inference providers (unit tested)
  commands/    Command classes, UndoStack
  tools/       Tool interface {onHover, onDown, onMove, onUp, onCancel, render}
               SmartPen, Line, Arc, Circle, Rect, Select, Trim, Fillet, Workplane, Measure, Extrude
  view/        three.js scene sync (document → objects), Line2 materials, overlays (snap markers, guides)
  input/       pointer routing (pen/touch/gesture), palm rejection, modifiers
  ui/          toolbar rail, context bar, keypad, layer panel, CSS file (no more inline styles)
  io/          save/load, DXF, SVG, OBJ
```

- Add **Vitest** for `geom`, `recognize` and `snap`. Getting recognition and
  snapping right needs tuning, and tests with recorded sample strokes make that
  repeatable.
- Recommendation: move to **TypeScript** while rewriting. A rework of
  geometry-heavy code is the cheapest moment to do it. Vanilla JS with JSDoc
  also works if you'd rather keep it simple.
- Keep Vite, three.js and Lucide. No UI framework needed.

---

## Phasing

Each phase leaves the app usable and deployable.

| Phase | Content | Result |
|---|---|---|
| **0 — Foundation** | Document/entity model, commands + undo, tool framework, input router, `Line2` rendering, v2 format + v1 migration, Vitest | Same features as today on the new base |
| **1 — Clean lines** | Line/polyline/rect/circle/arc tools; smart pen recognition + hold-to-snap; SnapEngine with endpoint/mid/centre/grid/angle; live length readout | Sketches look clean |
| **2 — 3D workflow** | Plane from geometry (point/line/3 pts/shape), offset by value, named planes, look-at-plane + ortho, cross-plane snapping, new gestures | Building 3D shapes is fast |
| **3 — Precision & editing** | Inference guides (parallel/perp/align/tangent/intersection), select + handle editing, numeric keypad entry, trim, fillet, mirror/array | Proportions are right |
| **4 — 3D helpers & look** | Extrude, primitives, construction/centre line styles, hidden-line view, dimension annotations | Reads like an engineering sketch |
| **5 — Handoff** | DXF (3D + per-plane 2D), SVG/PNG export | Moves easily into CAD |

Phases 0–1 deliver the most. 2 is what makes it worth using in 3D.

## Decisions (2026-11-28)

1. Smart recognition is **on** by default, with a "Keep freehand" chip.
2. Rewrite in **TypeScript**.
3. Units: **millimetres**, 10 mm default grid step.
4. **No migration** of old (v1) saves; the v2 format starts fresh.
5. A specific CAD target is **out of scope for now**.

## Status

- **Phase 0 — done.** Document model, commands/undo, tool framework, input
  router, `Line2` rendering, v2 format, Vitest.
- **Phase 1 — done.** Smart pen with recognition and hold-to-snap; line,
  rectangle, circle and 3-point arc tools; snap engine (endpoint, midpoint,
  centre, quadrant, intersection, on-curve, grid, angle); live read-outs;
  keypad "Set size".
- **Phase 2 — mostly done.** Plane from point / line / rectangle edge (cycles
  stand-up → flat → cross-section) / shape / 3 points, offset by drag or value,
  rotate in steps, saved planes, look-at-plane, orthographic toggle,
  cross-plane snapping (on-plane points and projections), finger gestures and
  palm rejection.
- **Phase 3 — done.** Alignment/parallel/perpendicular inference, keypad
  entry, Select tool (tap/lasso, move with snapping, handle editing, copy,
  mirror across a line or the work plane, linear and circular arrays, rotate,
  style changes), Trim, Fillet.
- **Phase 4 — done.** Extrude (drag or keypad, edits stay parametric as a
  depth on the profile), box/cylinder via rectangle/circle + extrude,
  construction and centre line styles, hidden-line / shaded / wireframe views,
  linear and radial dimension annotations.
- **Phase 5 — done.** DXF 3D (R12, Z-up, mm, OCS-correct arcs/circles),
  per-work-plane 2D DXF, SVG and PNG of the current view.

Not done / later: revolve preview, ellipse recognition, true silhouette edges
for cylinders (side edges are drawn at the quadrants), associative dimensions
(dimensions annotate, they don't drive geometry), SVG/PNG hidden-line removal.
