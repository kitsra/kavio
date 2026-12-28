# J/K/L shuttle

The local editor supports source-clock FilmCraft-style shuttle controls when
focus is outside an editable input, select, textarea, or contenteditable field:

- `L` plays forward; repeated presses step through 1×, 2×, 4×, and 8×.
- `J` runs the same ladder in reverse.
- `K` pauses and restores the normal 1× media rate.
- `,` and `.` step one source frame backward and forward while paused.
- `I` and `O` run the existing source **Mark in** and **Mark out** actions at
  the playhead.

Reverse shuttle is intentionally implemented as whole-frame source seeks rather
than relying on unsupported negative HTML media playback rates. It stops at the
recording’s first source frame; forward playback stops at the media end. Shuttle
always leaves cut playback disabled, so it cannot silently cross an edit
boundary. Existing undo/redo and text editing shortcuts retain their normal
focus-safe behavior.

Any source switch, user pause, ordinary media playback, or **Play cut** action
cancels shuttle and restores the normal media rate. A reverse animation frame
after a background-tab pause discards elapsed wall time before resuming, so it
cannot skip through a recording when the tab becomes active again.

## Customize playback shortcuts

Open **Playback shortcuts** below the program monitor. Each of the seven
actions accepts a single A–Z letter, comma or period. Keys are case insensitive.
Change both fields before applying a swap. A conflict or invalid key keeps the
entire previous mapping active. **Restore defaults** reinstates the bindings above.

Preferences use browser storage for the current origin when available. A
different review server port or local file can have different preferences.
When storage is unavailable, the mapping lasts until reload. Shortcuts stay
out of exported revisions and edit history. The independent source monitor
keeps its own keyboard controls. Undo, redo, timeline commands and modifier
shortcuts keep their existing bindings.

## Program timecode

The clock below the program monitor reports the selected occurrence in the
edited cut. Enter a zero-based frame number or non-drop `HH:MM:SS:FF` and
press Enter or **Go**. **−1** and **+1** cross cuts in program order,
including repeated takes. Comma and period still step within a source.
Seeking pauses playback and leaves the revision and undo history intact.
The clock shows a dash while the monitor is outside the selected occurrence.

At 30 fps, frame 59 is `00:00:01:29`. Frame 60 lands on `00:00:02:00`.
Use three frame digits above 100 fps. The last valid frame precedes the
exclusive end. Rates are integer 1 through 120. Drop-frame labels and
fractional broadcast timebases are outside the edit-project format.
The browser seeks the media clock to the chosen sample time. Actual media
presentation still depends on browser codec support and seek completion.
