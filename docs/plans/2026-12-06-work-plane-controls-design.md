# Work plane controls rework — design

Status: **implemented** (phases A–D), with these decisions:

- Placing a plane returns to the previous tool right away. Fine-tuning
  happens by reopening the tool ("Adjust" in the pop-up, or W).
- The press-and-hold-on-a-face shortcut is on in drawing tools (Menu can turn
  it off).
- Fingers stay camera-only.
- Not done: the solid outline around the plane (3.6).

## 1. Why the current controls feel hard

Moving the work plane is the core 3D move, but today it is split over four
places that each work differently:

| Where | What it does | Problem |
|---|---|---|
| Plane tool (W), tap a line | Stands the plane on it. Tapping again cycles *wall → flat → cross-section* | The cycle is hidden. You can't see what the next tap will do, and you often have to tap 2–3 times and watch. |
| Plane tool, drag | Offsets along the normal | Works, but there is no handle, so it isn't discoverable. Every drag that misses a line becomes an offset. |
| Top bar ▸ Rotate | 12 buttons: ±15°/±90° about the red axis, the green axis and the normal | You have to work out which colored axis is which in the current view. Rotation is about the plane's *origin*, which is often somewhere unhelpful, so the plane swings off the geometry. |
| Top bar ▸ Offset | Keypad | Fine, but it lives far away from the plane. |

What's missing:

- **No snapping to faces.** You can't tap the side or the top of an extruded
  shape (or the inside of a closed rectangle) to draw on it. You have to find
  one of its edges and cycle until the plane lies right.
- **No preview.** Every action commits right away, so you learn by trial and
  error plus undo.
- **No direct rotation.** The plane can't be grabbed and swung around an edge,
  which is the natural way to say "this wall, but leaning 30°".

## 2. Principles

1. **Snap first, adjust second.** Almost every plane you want lies on
   something you've already drawn: a face, an edge or a point. Make that one
   tap. Free rotation and offset are only for fine-tuning afterwards.
2. **Show it before it happens.** When you hover with the pen, a ghost of the
   resulting plane is drawn. A tap only confirms what you already see.
3. **Rotate about something meaningful.** Rotation always turns about a visible
   *hinge*: the edge you snapped to, or one of the plane's own axis lines drawn
   through a point you chose. It never turns about an invisible origin.
4. **One place.** Everything to do with the plane lives in the Plane tool:
   its gizmo on the canvas and its chips in the context bar. The top bar keeps
   only the presets, saved planes and *Look at plane*.

## 3. The new control setup

### 3.1 Place: tap what you want to draw on

In the Plane tool, the pen hovers over the model. The thing under it is
highlighted, and a translucent ghost plane with a dashed outline shows the
result. A tap commits it as one undo step.

| You hover / tap | Resulting plane | Notes |
|---|---|---|
| **Flat face**: side or cap of an extrusion, inside of a closed shape | Lies on the face. Normal points out of the solid. Origin at the face corner nearest the pen. | **New.** It's the main "draw on the side of this" action. |
| **Curved face**: side of an extruded circle or arc | Tangent to the face at the tap point | Chip: *Through axis* turns it into the plane containing the cylinder axis. |
| **Edge**: line, polyline segment, extrusion edge | Hinged on the edge. Default orientation: see below. The hinge stays active, so you can swing it at once (3.2). | Replaces the hidden tap cycle. |
| **Point**: endpoint, center, midpoint… | Same orientation, moved so it passes through the point | As today. |
| Empty space | Nothing | Dragging on empty space no longer offsets; use the arrow handle. |

**Default orientation for an edge**, picked automatically. Chips in the context
bar show the alternatives as named buttons, not a cycle:

- If the edge borders a face (an extrusion edge, or a closed shape's edge),
  use that face. That is almost always what you mean.
- Otherwise use **Wall**: standing up perpendicular to the edge's own plane.
- Chips: **Wall · Flat · Cross-section · Flip**. *Cross-section* is
  perpendicular to the edge at the end nearer the tap.

### 3.2 Adjust: the plane gizmo

While the Plane tool is active, the plane shows a small gizmo at its origin
(or on the hinge). There are only two kinds of handle:

```
            ▲  offset arrow (normal)
            │
   ─────────●─────────   hinge line (orange): the snapped edge,
           ╱ ╲            or the plane's u or v axis
          ◜   ◝  rotation arc: drag to swing the plane about the hinge
```

- **Offset arrow** (along the normal)
  - Drag: offset, snapping to grid steps and to key points the pen passes over
    (the plane jumps so it goes through the point). This is today's drag, moved
    onto a handle.
  - Tap: keypad for an exact offset.
- **Rotation arc** about the current **hinge**
  - Drag: swing the plane. A live angle label shows the angle relative to where
    the drag started. It snaps to:
    - 15° steps (the `angleStep` setting), plus 0° and 90°
    - world orientations: exactly horizontal or vertical
    - **through a point**: hovering an endpoint or center while dragging swings
      the plane until it contains that point
    - **onto a face**: hovering a flat face swings the plane parallel to it
      (only if the face is parallel to the hinge)
  - Tap the angle label: keypad for an exact angle.
- **Choosing the hinge**
  - After snapping to an edge, the hinge is that edge.
  - Otherwise, tap the plane's red or green axis line to make it the hinge.
  - Tap a point first to move the origin, so the axis lines run through it.
    That gives you "rotate about this corner".
  - The hinge is drawn orange, so it's always clear what the plane turns about.

Holding a finger still, or Alt, suspends snapping, as everywhere else.

### 3.3 Context bar (Plane tool)

`Wall` `Flat` `Cross-section` `Flip` · `Offset…` `Angle…` · `3 points` · `Save plane` · `Done`

The edge chips show only when the hinge is an edge. `Done` (or tapping empty
space twice) returns to the tool you came from.

### 3.4 Getting in and out quickly

Switching tools to move the plane and then switching back is part of the
friction today.

- **Momentary plane mode**: tapping the Plane button (or W) from a drawing tool
  enters the Plane tool and remembers the previous tool. *Done*, or a second
  tap on W, returns to it. Holding W on a keyboard is "plane mode while held".
- **Shortcut from any drawing tool**: a long press with the pen on a flat face,
  with no movement, snaps the plane to that face and stays in the current tool.
  The smart pen already uses press-and-hold *at the end of a stroke*. This would
  be press-and-hold *at the start*, before any ink, so the two don't clash.
  Optional and behind a setting; see open questions.

### 3.5 Top bar after the rework

`Top` `Front` `Right` · `Saved planes` · `Look at plane` · `3D view` · `Ortho`

The **Rotate** popover and the **Offset** button are removed. Their jobs move to
the gizmo and the context bar.

### 3.6 Visual feedback

- The ghost preview while hovering: translucent fill, dashed outline sized to
  the face or edge, and a small normal arrow.
- The active plane gets a thin solid outline around the region in view, so its
  edge reads clearly at grazing angles. Today the grid only fades out.
- The hinge is orange. Angle and offset labels follow the handle being dragged.
- A short toast after each placement names the result, e.g. "On face · normal
  +X" or "Wall on edge".

## 4. Implementation outline

### Geometry (`src/geom/`)

- `faces.ts` (new): flat faces of the model. For each extruded entity, list its
  side quads (one per straight segment), curved sides (circle/arc → cylinder
  patch) and both caps (closed profiles only). Closed non-extruded profiles
  give one face each. A face is `{ entityId, kind, frame (outward normal),
  outline3D[] }`.
- `frame.ts`: add `frameOnFace(face, nearPoint)`, `rotateAboutLine(f, a, b,
  angle)` and `frameThroughLineAndPoint(a, b, p)`. Keep `rotateFrame` for the
  keypad path.
- `planeSnap.ts` (new): given a hinge and a candidate angle, return the snapped
  angle and its reason (step, world-horizontal, through-point, parallel-face).
  This is pure and unit-testable.

### Picking (`src/view/entityView.ts`)

- `pickFace(px)`: raycast against the extrusion meshes (they already exist for
  the shaded and hidden-line styles; keep an invisible copy for wireframe) and
  against closed-profile fills. Return the face plus the hit point.
- Priority under the pen: point (16 px) > edge (12 px) > face. This matches
  `PlaneTool.target` today with faces added last.

### Tool (`src/tools/planeTool.ts`)

Rewrite as a small state machine:

```
idle ──hover──▶ preview(target) ──tap──▶ placed(hinge?)
placed ──drag arrow──▶ offsetting ──up──▶ placed
placed ──drag arc────▶ rotating   ──up──▶ placed
placed ──tap target──▶ placed (new placement)
placed ──Done────────▶ back to previous tool
```

- Each drag or tap commits one `SetPlane`, so undo steps match the gestures.
- Remove the `cycle` state. The edge orientations become chips.
- The gizmo is drawn by `overlay.ts`, extended with an arrow, an arc and a
  hinge line, and hit-tested in screen space.

### UI (`src/ui/ui.ts`, `src/app.ts`)

- Remove `openRotate` and the offset button from the top bar.
- Add the Plane tool's context chips (`contextButtons()` already supports
  this).
- `App.setTool` remembers the previous tool for momentary mode.

### Tests (`tests/`)

- `frameOnFace` for each face kind: the outward normal is correct for clockwise
  and counter-clockwise profiles and for negative extrusions.
- `rotateAboutLine` keeps the hinge points on the plane.
- `planeSnap`: steps, world-vertical, through-point, parallel-face.
- Default edge orientation: an extrusion edge picks the adjacent face; a lone
  line picks the wall.

## 5. Phases

| Phase | Content | Result |
|---|---|---|
| **A: snap to faces + preview** | `faces.ts`, `pickFace`, hover ghost, edge chips replace the cycle | "Draw on the side of this box" is one tap |
| **B: gizmo** | Offset arrow, hinge, rotation arc with snapping, keypads on tap | Free adjustment by direct manipulation |
| **C: cleanup** | Remove the Rotate popover and Offset button, momentary plane mode, plane outline, README update | One consistent place for the plane |
| **D: optional** | Long-press-on-face shortcut from drawing tools | Fewer tool switches |

## 6. Open questions

1. Momentary plane mode: should placing a plane return to the previous tool
   automatically, or only on *Done*?
2. Is the long-press-on-face shortcut wanted, or is it too easy to trigger by
   accident while drawing?
3. Should finger gestures ever move the plane? Today they only move the camera,
   and keeping it that way avoids conflicts. This proposal keeps it.
