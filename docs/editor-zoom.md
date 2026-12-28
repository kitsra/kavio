# Waveform zoom and follow

The local editor’s waveform is a source-clock strip. Use the `−`, `+`, and
**Reset zoom** controls to choose 100% through 1600% horizontal zoom; the
viewport scrolls horizontally while the waveform, trim handles, markers, and
playhead retain their original source times.

Clicks, trim drags, source marks, and project-media drops use the rendered
waveform geometry, so they remain source-accurate at every zoom level and
scroll position. During playback, the viewport follows the playhead only when
it leaves the central viewing region; paused manual scrolling is left intact.

Peak rendering responds to both zoom and viewport resize. Existing waveform
arrow-frame stepping, J/K/L shuttle, media-bin drag/drop, trim operations, and
undo/redo shortcuts are unchanged.
