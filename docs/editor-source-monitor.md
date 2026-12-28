# Editor Source Monitor

The local editor separates **program** and **source** monitoring. The program
preview remains on the assembled cut. Selecting an item in Project media loads
that known project recording into the independent source monitor instead, so
browsing a take does not move the program playhead or alter the cut.

The source monitor is muted by default. **Solo source audio** is an explicit,
reversible monitoring mode for a selected recording with audio: it snapshots
the program preview's mute and volume values, silences the program, and enables
the source monitor's native audio control. Leaving solo restores the exact
program state and re-mutes the source monitor, so the two previews never sound
at once. Silent sources disable the solo control.

Program play, J/K/L and frame-step transport, and program source changes exit
source solo before previewing the program. Switching the source monitor to a
silent source also exits solo and restores program audio. Use the source-frame
buttons to seek exact frames, then **Use monitor for in** and **Use monitor for
out** to populate the existing source-range controls. The normal Insert,
Append, clipboard, and drag operations remain the only ways to alter the
timeline, and still use the existing range-validation and undo/redo path.

Program **Mark in** also synchronizes the selected range source, media-bin
selection, and source monitor to the program recording and local frame.
Likewise, source-range clipboard paste restores its copied source in all three
places. This prevents a program mark or paste from silently applying against a
previously browsed recording. Frame stepping pauses source-monitor playback
before seeking.

Global J/K/L shuttle keys deliberately ignore source-monitor focus. They control program transport elsewhere. Native monitor controls and ordinary text input retain their normal behavior.
