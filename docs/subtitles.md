# Plain-text subtitles

`@kitsra/kavio-render` provides deterministic, dependency-free subtitle
conversion for canonical `KavioCaptionCue[]` values:

```ts
import { importSubtitles, exportSubtitles } from "@kitsra/kavio-render";

const { cues } = importSubtitles(srtText, "srt", 30);
const { text, warnings } = exportSubtitles(cues, "vtt", 30);
```

Supported formats are plain-text SRT, WebVTT, and ASS. Import returns cues at
integer FPS using deterministic nearest-frame rounding. WebVTT accepts both
`MM:SS.mmm` and `HH:MM:SS.mmm`; SRT uses `HH:MM:SS,mmm`; ASS uses
`H:MM:SS.cc`.

The converter intentionally refuses styling, cue positioning, markup, ASS
override/control codes, and WebVTT `NOTE`, `STYLE`, or `REGION` blocks. Errors
are `SubtitleFormatError` values with stable codes and source lines where
available, so callers can give an actionable repair request rather than silently
dropping data.

Export emits a `WORD_TIMING_DROPPED` warning whenever Kavio word timing is
present: these interchange formats retain cue timing and text, not per-word
timestamps. It rejects text containing CR or blank lines because those cannot
round-trip through block formats. ASS export rounds timestamps to centiseconds with an `ASS_TIME_ROUNDED` warning when the original frames are preserved. It rejects times that would move to a different frame, as can happen above 100 fps. Import reports omitted ASS style definitions as `ASS_STYLES_DROPPED`.

Inputs are bounded to 4 MiB UTF-8 source text, 10,000 cues, and 10,000 UTF-8
bytes per cue. All formats preserve ordinary Unicode and single multiline cues.
