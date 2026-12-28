# Local subtitle conversion

Use the frame rate of the destination composition. JSON files contain a caption layer's inline source with `kind` and `cues`. Put that object in the layer's `source` field. Cue frames are relative to the layer start. The CLI writes a new file and refuses to replace an existing one.

```sh
kavio subtitles take.srt --fps 30 --out inline.json
kavio subtitles inline.json --fps 30 --out review.vtt
kavio subtitles review.vtt --fps 30 --out captions.ass
```

The MCP tool `convert_subtitles` takes `fps`, `format` and either `text` for import or `cues` for export. It never writes files. For an import use the returned `kind` and `cues` as the inline source. Inspect `warnings` separately. Preserve the original transcript because plain subtitle exports can lose per-word timing. See [SDK format limits](subtitles.md).

## Rendering subtitle files

Declare a local UTF-8 subtitle asset and reference it from a caption layer.

```json
{"type":"subtitle","src":"captions/take.vtt"}
```

With the asset registered as `words`, use this layer source.

```json
{"kind":"vtt","asset":"words"}
```

Use `kind: "srt"` for SubRip or `kind: "asset"` to infer either format
from the extension. CLI inspect, preview and render use the composition
directory. The SDK requires an explicit `subtitleRoot` option on
`renderComposition` or `renderBatch`. For in-memory playback, inspection
or native compilation, first call `await resolveCaptionFiles(doc, root)`
on the host. The helper returns a document with inline, layer-local cues.
It leaves the original references intact on the input. File access is
limited to regular files beneath the chosen root, including symlink targets.
The combined budget is 4 MiB of sources counted once per layer and 10,000 resolved cues.
The importer requires whole-number FPS from 1 through 240. Direct FFmpeg
routing cannot paint captions. Use the existing inline conversion for MCP,
ASS or word timing. Structural validation alone does not read files.
