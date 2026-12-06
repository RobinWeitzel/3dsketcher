# Extrude rework — design

Status: **proposal, not implemented yet.**

## 1. How extrude works today

An extrusion is a single number on an entity: `entity.extrude = depth`. The
profile is pushed along its own plane's normal. Rendering, picking and export
all expand that one entity into a base copy, a top copy and side edges
(`expand()` in `geom/entities.ts`).

That model is simple, but it causes most of what feels limited:

| What you try | What happens | Why |
|---|---|---|
| Draw a closed outline with the Line tool, or with separate pen strokes, then extrude it | You get loose walls with no top or bottom | Each line is its own entity, so each is extruded on its own. Closing a line chain doesn't make it one shape. |
| A circle inside a rectangle (a plate with a hole) | Two separate solids, with the rectangle's top filled over the hole | There is no idea of a *region* with holes. Each profile becomes its own solid. |
| Tap inside a closed shape to extrude it | Nothing happens; you have to hit the outline | The Extrude tool only picks edges. |
| Push a circle *into* a box to make a hole or pocket | It grows out of the other side as a cylinder | There are no cuts and no booleans. Solids just overlap. |
| Pull the top face of a box up | Only works by grabbing an edge of the original profile | Faces of solids aren't push/pull targets. |
| Pull out the side of a box | Not possible | You can only extrude a profile you drew. |
| Extrude both ways, symmetrically, or "up to this face" | Only one direction; snapping to points does give you "up to" a point | Depth is one signed number. |
| Trim or fillet a profile after extruding it | The tools ignore extruded shapes | They are filtered out with `!e.extrude`. |
| Look at an extruded circle from an angle | Four fixed side lines, no outline at the sides | Curved sides have no silhouette edges. |
| Give it to CAD | DXF/OBJ contain only edges | There is no surface or solid output. |

## 2. What people will expect

Users will compare it with SketchUp's Push/Pull and with sketch-then-extrude in
Fusion, Onshape or FreeCAD. The common expectations:

1. **Press inside an area and pull.** Any closed area counts: one shape, or
   lines that happen to enclose it. Holes inside it stay open.
2. **Pull out = add, push in = cut.** Drawing a circle on a face and pushing it
   in makes a hole. Pushing it through makes a through-hole.
3. **Every face can be pushed or pulled.** Pulling the top of a box makes it
   taller. Pulling a side makes it wider, or adds a bump if you drew a shape on
   it first.
4. **"Up to" is easy.** Snap the depth to a point, edge or face of other
   geometry, and to "through all".
5. **It stays editable.** Changing the sketch updates the solid. Depth,
   direction and add/cut can be changed afterwards.
6. **It looks like a solid.** Clean edges, outlines on curved sides, and
   hidden lines in the hidden-line view.

All of this has to fit the app's existing habits: a ghost shows the result
before you commit, tap means type a value, hold a finger still to suspend
snapping, one undo step per gesture, and a pop-up chip for alternatives.

## 3. The proposed model

### 3.1 Regions instead of single shapes

A **region** is a closed area on one plane: an outer loop plus any hole loops.
It is found from *all* sketch geometry on that plane, not from one entity:

- Collect the lines, polylines, arcs, circles and splines lying on the plane.
  Construction lines are skipped.
- Split them where they cross or touch. Snapping already makes endpoints meet
  exactly.
- Find the smallest closed loops (planar graph faces). A loop inside another
  loop becomes a hole of that region.

So a rectangle made of four separate lines is one region. A circle inside it
makes a region with a hole, and the circle on its own is a second region. Two
overlapping rectangles give three regions, and you pick the one you press in.
This is the behaviour of SketchUp faces and of CAD sketch profiles.

Open lines and arcs (no area) can still be extruded as a **surface**, a thin
wall like today. That's useful for sheet parts and quick walls.

### 3.2 Extrusion as its own feature

Extrusion moves out of the entity into a new document item:

```
Feature {
  id, layerId
  kind: 'extrude'
  plane: Frame                  // the sketch plane
  sources: string[]             // sketch entity ids the region was built from
  seed: Vec2                    // a point inside the region, to find it again
  loops: Vec2[][]               // cached region (outer + holes), used if the sketch breaks
  op: 'add' | 'cut' | 'surface'
  extent: { type: 'depth', d: number }        // signed, along the normal
        | { type: 'symmetric', d: number }    // d/2 each way
        | { type: 'twoSided', d1: number, d2: number }
        | { type: 'throughAll', dir: 1 | -1 }
}
```

- **Linked to the sketch.** When a source entity changes (reshaped, trimmed,
  filleted), the region is found again from `seed`. If the region is gone, the
  feature keeps its cached loops and shows a warning badge, so nothing
  disappears silently.
- **Sketch lines stay.** Once a feature uses them they are drawn as part of the
  solid, with no doubled lines. Select ▸ *Edit profile* shows them again.
- **Migration.** Old files with `entity.extrude` become one feature each: a
  closed profile gives `add`, an open one gives `surface`.

### 3.3 Solid evaluation

All `add` features are joined and `cut` features subtracted, using
**manifold-3d**, a robust boolean library compiled to WebAssembly. It is loaded
only once the first solid exists, so plain 2D sketching stays light. The
result is a triangle mesh in which each triangle remembers which feature face
it came from. That gives us:

- **Faces** for picking and for snapping the work plane (`geom/faces.ts`
  switches from per-entity faces to the evaluated mesh, keeping the same
  `Face` shape).
- **Edges** to draw: sharp creases between faces plus boundaries. Curved sides
  get **silhouette edges**, recomputed when the camera moves (only in the
  hidden-line and shaded views).
- **Snap points**: vertices, edge midpoints and circle centres of the solid
  edges, including new edges a cut creates (for example the rim of a hole).

Cuts affect every solid they pass through. That's the simplest rule for
sketching, and the same as SketchUp. Separate, non-touching adds stay separate
pieces visually, but the app doesn't track bodies as named objects.

## 4. Interaction

### 4.1 Extrude tool (X): push/pull

**Hover** highlights what a press would grab:

- a **region**: fills it, holes left open
- a **face of a solid**: outlines it
- an **open line or arc**: as today, for a surface

**Press and drag** pulls along the normal. A ghost solid follows the pen, with
a blue arrow and a live label.

- **Direction decides add or cut.** On a face of a solid, or a region drawn on
  one: pulling out is *add* (blue ghost) and pushing in is *cut* (red ghost,
  label "Cut 12 mm"). On a free-standing region it is always *add*, in either
  direction.
- **Snapping**, in order: a key point's height ("to point"), a face's plane
  ("to face"), grid steps. Pushing a cut past the far side of the solid snaps
  to **Through all**. Holding a finger still turns snapping off, as usual.
- **Release** commits one feature and one undo step.

**Tap without dragging** opens the keypad, with a row of options above the
numbers: `Add | Cut` · `One side | Both sides | Symmetric` · `Through all`.

**Press a face of an existing solid:**

- The end cap of an extrusion (top, or bottom) **edits that feature's depth**.
  No new feature is made, so "make the box taller" leaves no clutter.
- Any other face (a box side, the floor of a pocket): a new feature using that
  face as its region. That's SketchUp's general push/pull.

**After a commit**, the chip shows "Extruded 20 mm" with `Flip` · `Both sides`
· `Cut/Add` · `Draw on top`. *Draw on top* puts the work plane on the new end
face, using the new plane tool. This ties extrusion into the "build up in 3D"
workflow.

**Repeat:** the next press within a few seconds offers *Same depth (20 mm)* in
the chip, like SketchUp's double-click.

### 4.2 Select tool

- Tapping a face or edge of a solid selects its **feature**, and the solid is
  highlighted. A second tap selects the edge's sketch line instead, for when
  you want to reshape.
- Actions for a feature: `Depth…` `Flip` `Add/Cut` `Both sides` `Through all`
  `Edit profile` `Delete`.
- Selected sketch regions can be extruded together: `Extrude` asks once and
  applies the depth to all of them.
- Moving, copying, mirroring, rotating and arraying a feature takes its source
  sketch with it.

### 4.3 Other tools

- **Trim and Fillet** work on sketch lines that a feature uses. The feature
  updates.
- **Dimension and Measure** can use solid edges and vertices, so heights and
  hole positions can be dimensioned.
- **Eraser** on a solid edge erases the feature, after a confirm chip.
  Erasing sketch lines may break a region; then the feature falls back to its
  cached loops and shows the warning badge.

## 5. Export

- **DXF 3D**: the solid's edges (creases and boundaries) instead of
  profile-based edges, so holes and cuts come out right. Dimensions as today.
- **DXF section at the work plane** (new): cuts the solid with the plane and
  writes the outline in plane coordinates. A box cut through a hole gives the
  CAD sketch you'd rebuild from.
- **STL** (new) and **OBJ with faces**: the evaluated mesh, for viewing or 3D
  printing a rough model.
- STEP stays out of scope: it needs a real CAD kernel, which is beyond a
  sketching tool.

## 6. Implementation outline

| Area | Change |
|---|---|
| `geom/regions.ts` (new) | Split curves at intersections (reuse `geom/ops.ts` intersection code), build the planar graph, find loops and nesting. Return regions as outer and hole loops with source ids. Pure and unit-tested. |
| `model/types.ts`, `model/document.ts` | `Feature` type, `doc.features`, commands `AddFeature` / `UpdateFeature` / `RemoveFeature`, migration of `extrude`. |
| `geom/solid.ts` (new) | Build a manifold mesh per feature (extrude the region's loops, curves sampled at a fixed chord error). Union and subtract. Return mesh, face groups, crease edges and snap points. Cached per feature, and run in a Web Worker if evaluation gets slow. |
| `view/solidView.ts` (new) | Faces, crease edges, silhouettes and hidden-line pass for the evaluated solid. `entityView` stops drawing extrusions. |
| `geom/faces.ts` | Faces come from the solid mesh; region faces from `regions.ts` (for not-yet-extruded areas). The plane tool keeps working unchanged. |
| `tools/modelTools.ts` | Rewrite `ExtrudeTool` as push/pull: region and face targets, add/cut by direction, snapping, keypad options, chip. |
| `tools/selectTool.ts` | Feature selection and actions; transforms carry source sketches. |
| `snap/snap.ts` | Snap points from solid edges. |
| `io/dxf.ts`, `io/export.ts` | Solid edges, section at plane, STL / OBJ faces. |

## 7. Phases

| Phase | Content | Result |
|---|---|---|
| **1: regions and features** | `regions.ts`, the `Feature` model and migration, extrude by pressing inside a region, holes rendered correctly (cap triangulation with holes, no booleans yet), pull the end cap to change depth, keypad options (both sides, symmetric), chip with *Draw on top* | Lines that enclose an area extrude properly; plates with holes look right |
| **2: booleans** | manifold-3d, push in = cut, through all, joined solids, crease and silhouette edges, faces and picking from the mesh | Holes and pockets; clean solid drawings |
| **3: full push/pull and editing** | Push/pull any solid face, feature selection and actions, linked profile edits, trim/fillet on used sketch lines, snapping to solid edges | Behaves like users expect from SketchUp/CAD |
| **4: handoff** | DXF solid edges, DXF section at plane, STL / OBJ faces | Clean transfer to CAD and printing |

Phase 1 alone fixes the most visible problems, without any new dependency.

## 8. Open questions

1. **Linked or copied profiles?** Linked (the solid follows sketch edits) is
   what CAD users expect and is proposed here. Copying is simpler, but edits to
   the sketch would no longer change the solid.
2. **Should cuts go through everything they touch** (proposed), or only the
   solid they start on?
3. **Is a WebAssembly boolean library acceptable** as a dependency? It is
   loaded lazily. Without it, cuts would have to be approximate (rendering
   tricks), and pushing into a solid could not really make a hole.
4. **Surface extrusions of open lines**: keep them as thin walls (proposed), or
   give them a thickness?
