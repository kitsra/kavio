# Source markers

Markers are local project metadata for notes, review points, beats, and edit
handoffs. They use the source clock, which stays stable when scenes are moved,
trimmed, split, or removed from the output sequence.

## Add and edit

Enter a name, choose a color, and optionally enter a duration in seconds. Use
**Add at playhead** to create a marker at the current source time. Select a
marker in the jump list to seek to it, then use **Update at playhead** to move
and edit it. **Delete marker** removes the selected marker. Markers must stay
inside the complete source timeline. An optional duration must fit entirely
within that same timeline.

Marker changes participate in Undo, Redo, downloaded revisions, and the
explicitly enabled local recovery feature. They do not alter media rendering.

## CSV export

**Export CSV** writes `name`, `start_seconds`, `duration_seconds`, and `color`
in source-time order. Names beginning with spreadsheet formula prefixes such as
`=`, `+`, `-`, or `@` are prefixed with a single quote in the CSV. This prevents
the exported text from being interpreted as a spreadsheet formula.
