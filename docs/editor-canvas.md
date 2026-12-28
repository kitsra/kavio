# Canvas motion editing

The local review page supports direct manipulation of the selected motion layer
on the video stage. The stage writes the same source-clock keyframes used by
the inspector and renderer. It does not create a separate canvas animation
format.

## Select and move

Click or drag a visible title, lower third, bar, or panel. Dragging changes X
and Y in canvas percentages at the current output frame. The first movement in
one pointer gesture creates one undo step. Layers snap within 1.25 percentage
points of the canvas edges, center lines, and the centers of other visible
motion layers. Mint guides show the snap position while dragging.

Dragging a selection or group also compares its transformed visual edges with
the canvas and visible sibling edges. This makes rotated and scaled overlays
land flush without treating their untransformed center as the edge. Hold Alt
for a gesture to bypass every snap target and guide, for deliberate near-edge
placement. A snapped move remains one undoable gesture.

## Resize and rotate

The selected layer has a lower-right resize handle and a handle above its top
edge for rotation. Resize changes the existing uniform `scale` value. Rotation
changes `rotation` in degrees. Hold Shift while rotating to snap to 15-degree
increments. Values remain inside the existing project validation limits.

## Keyboard

With a selected, visible layer, arrow keys nudge it by one percent. Hold Shift
to nudge five percent. Each key press creates one undo step. The editor keeps
native keyboard behavior inside text, number, color, and select controls.

Direct manipulation is active only at a frame where the selected layer is
visible. A gesture inserts or replaces the keyframe at that frame, retaining
the sampled easing value. Inspect the keyframe buttons and exported MP4 after
editing complex entrances or curved motion.

## Layer controls

The inspector keeps layer order in the same array used by export. **Raise** and
**Lower** change the rendered stacking order. **Duplicate** creates an unlocked
copy immediately above the selected layer. **Hide** removes a layer from both
the live stage and export while retaining its keyframes for later restoration.

**Lock** prevents direct manipulation, keyboard nudging, inspector edits,
visibility changes, duplication, deletion, and order changes for that layer.
Locked layers remain visible and render normally. A locked layer also prevents
an adjacent layer from moving across it, preserving the intended stack. Locking
is editor metadata, while visibility and order affect the generated Kavio
composition and therefore cause the affected scene to render again instead of
reusing its visual cache.

## Motion clipboard

**Copy layer** stores the selected layer in the local editor clipboard.
**Paste layer** is available even in an empty scene. It rebases the copied
layer's source-clock start and end offsets onto the active scene. A paste is
refused if the full layer would not fit in the destination scene or if that
scene already has 32 layers. This avoids implicit clipping or keyframe loss.
Pasted copies are unlocked.

**Copy keyframe** works only at an exact keyframe. **Paste keyframe** writes
the copied values at the exact current output frame of the selected unlocked
layer. Replacing a keyframe at that frame is explicit and reversible with one
undo step. The waveform arrow controls already step by one output frame, so
they provide frame-accurate positioning before copy or paste.

## Cubic Bezier curve editor

The **Cubic Bezier** easing choice stores a portable CSS-style
`cubic-bezier(x1, y1, x2, y2)` value on the selected keyframe's outgoing
segment. Choose it and use **Set keyframe** at an existing or new keyframe;
when that key has a following keyframe, the graph exposes two draggable
controls plus numeric fields. X controls are constrained to 0–1 and Y controls
to -2–3, allowing useful anticipation and overshoot without accepting malformed
or unbounded project data.

One field edit or an entire handle drag is one undoable operation. The local
stage samples the same curve implementation as the exported Kavio keyframes,
so the curve is not flattened or translated during export. The final keyframe
has no outgoing segment and therefore intentionally has no curve editor.

Graph controls map through the SVG viewport, so their values remain stable if
the graph is letterboxed by a responsive layout. The curve and its connector
lines update during a drag. A control begins exactly at its displayed value.

## Hold keyframes

Choose **Hold** for a keyframe’s outgoing easing to keep its motion values
until the exact frame of the next key. The editor exports [`easing: "hold"`](animation.md#easing)
directly. Trimming inside a hold preserves the boundary values without adding
a key for every frame. Changing the easing takes one undo step.

## Retime keyframes

At an exact selected visible keyframe, enter a whole local layer frame in
**Move key to frame** and choose **Move keyframe**. The editor refuses frames
outside the layer's visible scene range and existing destinations before
changing history. Moving retains the complete keyframe pose and outgoing
easing, seeks to the new frame, and is one undoable operation.

## Canvas alignment

Select a visible motion layer or a group and choose **Align left**, **Center
horizontally**, **Align right**, **Align top**, **Center vertically** or
**Align bottom**. Alignment uses the bounds after scaling and rotation.
Group members move by the same amount, preserving their relative positions.

Each operation changes the current frame and takes one undo step. Hidden,
locked or inactive members disable alignment. If any member would exceed
the position limits, the selection stays in place.

## Distribute selected layers

Use Ctrl-click or Command-click in the track list to select at least three
independent overlays. Choose **Distribute horizontally** or **Distribute
vertically** to equalize the gaps between their rotated, scaled bounds.
The two outer overlays stay fixed. When the span is too narrow, equal gaps
can be negative and the overlays overlap. Only the interior overlays that
move receive a pose key at the playhead. Undo restores the whole operation.
Ungroup layers first. Locked, hidden and inactive overlays disable the action.
