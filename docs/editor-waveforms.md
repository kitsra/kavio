# Editor Source Waveform Lanes

Multi-source projects display one source-clock waveform lane per project
recording beneath the program waveform. Lanes are read-only views over the
project's existing deterministic `waveform` data; Kavio does not duplicate
media, decode new audio in the browser, or change project/export audio tracks
to draw them.

Each lane is aligned to the same concatenated source-clock axis as the program
waveform. Its waveform is visible only in that source's offset/duration window.
The lane stack shares the program waveform's zoom width and horizontal scroll
viewport, so cuts, markers, and source boundaries stay aligned.

Clicking a lane selects that known project source in the media bin and source
monitor, then seeks the program preview to the corresponding source-local
frame. It does not change scenes, audio mixing, or exports. Sources without an
audio stream remain selectable and are labeled `no audio` rather than being
silently omitted.

Lane source windows are half-open. Clicking the exact visual end of a lane
selects that lane's final frame. Zoom, resize and source changes preserve
the buttons and keyboard focus. The editor combines repeated paint requests
into one redraw per animation frame and ignores detached canvases.
