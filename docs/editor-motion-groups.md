# Editor Motion Groups

Use modifier-click (`Ctrl`/`Cmd`) in the motion-layer list to select more than
one unlocked layer, then choose **Group selected**. Kavio stores a small,
optional deterministic `group` identifier on each selected motion layer. The
identifier is editor metadata only. It preserves preview/export layer
type, timing, z-order and cache semantics.

Dragging any member of a group translates all of its members by the same amount
at the current frame. The entire drag is one undo/redo history entry. Dragging
the resize handle on a visible unlocked group uniformly scales every member
around the average of all member centers. Kavio converts pointer pixels through
the stage bounds before updating percent positions and uniform scales. Resize is
also one undo/redo entry. Group rotation uses the same pivot. All members turn by the same angle and
keep their distance from the pivot in pixels, including on a non-square stage. Hold `Shift` to snap that delta to 15-degree increments.
Rotation is one undo/redo entry. Inspector and keyframe edits
remain deliberately single-layer operations.

Any locked member prevents grouping, group movement, and ungrouping. Unlock all
members before changing group membership or resizing. Hidden members likewise
disable group resize and rotation. **Ungroup** removes the optional
metadata while retaining every layer, keyframe, ordering, and export result.
Older projects have no `group` fields and behave as before.
