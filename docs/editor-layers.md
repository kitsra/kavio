# Editor Motion-Layer Controls

Kavio motion layers are ordered JSON values in each scene's `motion` array.
That order is the export stacking order: raising or lowering a layer changes
the exported z-order and invalidates the affected scene cache.

Each layer may carry optional backward-compatible booleans:

- `locked: true` keeps the layer visible and exportable, but disables canvas
  gestures, keyboard nudges, inspector edits, destructive actions, and moves
  across locked neighbors.
- `hidden: true` keeps the layer and its keyframes in project JSON but removes
  it from preview and export.

Lock, visibility, duplication, and ordering are normal editor revisions. They
are undoable/redoable and survive revision download and reload. Older projects
without either flag retain their existing visible, editable behavior.
