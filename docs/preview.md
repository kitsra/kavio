# Browser Preview

Kavio preview is browser-based. It loads a valid composition, evaluates the
timeline with `@kitsra/kavio-core`, and renders visible layers into a DOM stage.

## Start A Preview

Build the workspace first:

```bash
corepack pnpm run build
```

Then run:

```bash
node packages/cli/dist/index.js preview examples/basic-json/composition.json
```

The CLI prints a local URL:

```text
Kavio preview: http://127.0.0.1:53123/
Composition: /absolute/path/to/examples/basic-json/composition.json
Renderer: browser renderer
Press Ctrl+C to stop the preview server.
```

Open the URL in a browser.

## Preview Controls

The current preview UI supports:

- Frame scrubber.
- Play, pause, loop, mute, speed and fullscreen.
- Safe-zone toggle.
- Export-aspect preview when the composition has export presets.

## Runtime API

`@kitsra/kavio-browser-renderer` exposes a DOM runtime for app integrations.

```ts
import { installBrowserRendererRuntime } from "@kitsra/kavio-browser-renderer";

const runtime = installBrowserRendererRuntime({
  document,
  root: document.getElementById("preview-root")!
});

await runtime.loadComposition(composition);
await runtime.renderFrame(42);
```

The runtime is also installed on `window.__kavio` when
`installBrowserRendererRuntime()` is used.

## Programmatic Preview Controller

```ts
import { createBrowserPreviewController } from "@kitsra/kavio-browser-renderer";

const controller = createBrowserPreviewController({
  root: document.getElementById("preview-root")!,
  controlsRoot: document.getElementById("controls-root")!,
  loop: true,
  frameStep: 1
});

await controller.loadComposition(composition);
await controller.setFrame(30);
controller.play();
```

Important methods:

- `loadComposition(composition, options?)`
- `renderFrame(frame?)`
- `setFrame(frame)`
- `step(delta?)`
- `play()`
- `pause()`
- `togglePlayback(force?)`
- `setSafeZonesVisible(visible)`
- `setPreviewExport(selection)`
- `destroy()`

## Rendered Layer Support

The MVP browser renderer supports:

- Text layers.
- Video layers with DOM fit rendering and subject-crop preview positioning.
- Image layers.
- Rect shape layers.
- Caption layers with safe-area placement and word highlighting.
- Font loading through declared font assets where the browser supports
  `FontFace`.

Final MP4 output is handled by the render pipeline, which captures browser
frames and encodes through FFmpeg.

## Visual Fixtures

`examples/visual-fixtures/fixed-frame` contains a composition plus expected
frame metadata for future screenshot and golden-frame tests.

## Embedding controls

```ts
const unsubscribe = controller.subscribe(state => {
  scrubber.value = String(state.frame)
})
controller.setLoop(false)
controller.setPlaybackRate(1.5)
controller.setMuted(true)
await controller.setFrame(12)
await controller.updateProps({ title: "Second take" })
fullscreenButton.onclick = () => controller.requestFullscreen()
// On unmount
unsubscribe()
controller.destroy()
```

Updates resolve against the last loaded template and retain the current export and frame where possible. Pass the complete prop override set. Muting suppresses video elements and restoring sound respects the layer mute setting. Fullscreen requires browser support and a user gesture. Use `await controller.seekAndWait(frame, 5000)` to pause and wait for active video elements to finish seeking. The timeout is in milliseconds. Ordinary `setFrame` allows rapid scrubbing without waiting for decoding. Active video layers retain their decoder across frames.

The CLI streams declared media under the composition folder, including HTTP byte ranges for seeks. Unavailable files, external URLs and symlinks outside the folder are excluded. Data URLs remain inline. Only the preview copy of the JSON changes.

The `frameStep` option defaults to one. Each playback tick advances that
many frames. At `frameStep: 2` and a playback rate of 1.5, the picture and
explicit audio tracks both advance at 3×. Browser audio rate limits still
apply. Calling `step(delta)` during playback resets the playback clock and
audio position at the requested frame. Omitting `delta` uses `frameStep`.

The controller plays explicit audio tracks using browser media elements. It follows source offsets, trims, finite loops, overlaps, fades, mute and playback rate. It resynchronizes against the playhead on a seek or when drift exceeds two frames or 80 ms, whichever is larger. Browser policy can block playback without a gesture. Use the `onAudioError(trackId, message)` controller option to surface decode and playback failures. Gain above unity is capped in preview. Ducking, mastering and sample-accurate mixing still require an export.

### Monitoring and transport events

`controller.setVolume(0.6)` adjusts playback only. The volume slider and
controller accept values from zero to one and preserve mute independently.
The monitor multiplies this gain by each track's [volume automation](schema.md#volume-automation).
The original document and exported audio are unchanged.

Pass `onPlaybackEvent(event, snapshot)` when creating a controller to receive
`play`, `pause`, `loop`, `ended` and `seeked`. Each snapshot is frozen.
A non-looping finish pauses playback and reports the final frame with
`ended`. Only a completed `seekAndWait` reports `seeked`. Starting another
seek supersedes the older request, which rejects. Use `subscribe` for ongoing
state and frame changes.

### Editing proxies

Generate a smaller local copy with `kavio proxy original.mp4 --out preview.mp4 --max-edge 960` or the render SDK's `createVideoProxy`. Supply URLs accessible from the preview page, keyed by video asset ID. Switch sources with `await controller.setVideoProxies({ interview: "preview.mp4" })` and restore originals with `await controller.setVideoProxies({})`. The current frame and play state are retained. The export document keeps the original assets. The controller also accepts an initial `videoProxies` map.

For browsers without H.264 playback, use a WebM editing copy with VP8 video
and optional Opus audio. The destination extension selects the encoder for
single copies. Supply `format: "webm"` to the SDK or MCP for a ladder.
MP4 remains the default. Both formats need the corresponding local FFmpeg
encoders and never modify the original.

```sh
kavio proxy original.mov --out preview.webm --max-edge 960
kavio proxy original.mov --out variants --edges 320,640,960 --format webm
```

WebM records time in milliseconds. Kavio rounds each video timestamp down
to the millisecond to keep source pictures available at their intended
timeline boundary. This can move a timestamp earlier by less than a
millisecond. Original timestamps and export media remain unchanged.

### Color interpretation for untagged SDR footage

If you know the original YUV matrix and the footage uses sRGB transfer and
BT.709 primaries, you can fill missing color labels on the editing copy.
Choose `srgb-bt601` for the SMPTE 170M matrix or `srgb-bt709` for BT.709.

```sh
kavio proxy original.mov --out preview.webm --input-color srgb-bt601
```

The SDK and MCP accept `inputColor` with the same values for one file or
a ladder. Existing conflicting matrix, transfer or primary metadata causes
an error. FFprobe verifies the proxy tags before the file appears at its
destination. This option assigns metadata only. It cannot convert between
color spaces or tone-map HDR footage. Omit it when the source interpretation
is unknown. See the [paired color experiment](benchmark-results.md#video-color-metadata-and-preview-fidelity).

## Adaptive video proxies

After loading a composition, attach a resolution observer to the visible viewport. Supply local, frame-aligned proxy URLs for each video asset. The observer uses the displayed width and device pixel ratio, then selects the smallest proxy covering that many physical pixels. Above the largest width the original asset is used.

```ts
import { observePreviewResolution } from "@kitsra/kavio-browser-renderer";

const stop = observePreviewResolution(controller, viewport, {
  interview: [
    { width: 640, src: "./media/interview-640.mp4" },
    { width: 1280, src: "./media/interview-1280.mp4" }
  ]
}, error => console.error(error));

// Before destroying the player or switching to manual proxy selection
stop();
```

The observer coalesces rapid resizes while a source reload is pending. The controller preserves the playhead and resumes active playback after a switch. Switching can temporarily pause playback. The observer owns the complete preview proxy map while attached. It leaves the last selection in place when stopped. Export continues to use the original composition. The heuristic uses viewport width for every source, including small inset videos.

## Generate adaptive editing copies

Run `kavio proxy original.mov --out preview --edges 640,960,1280` to build a new directory. The SDK equivalent is `createVideoProxyLadder(source, directory, { maxEdges: [640, 960, 1280] })` from `@kitsra/kavio-render`. The MCP tool `create_video_proxy` accepts an absolute local `source`, a simple `directory` name under renders and optional `maxEdges`. Single-file `filename` and `maxEdge` options remain available separately.

Kavio generates one copy at a time, keeps the first audio stream when present and probes the encoded dimensions with FFprobe. Supply one to six distinct even long edges from 64 to 3840. No copy is upscaled. Widths that would compete for the same preview slot are deduplicated. A new `variants.json` marks a complete set. Each entry contains measured width, height, file size in bytes, requested maximum edge and a relative media URL. Resolve paths against the manifest before passing them to a player hosted elsewhere.

```ts
const manifest = new URL("./preview/variants.json", document.baseURI);
const response = await fetch(manifest);
if (!response.ok) throw new Error("Cannot read preview variants");
const variants = await response.json();
const ladder = { interview: variants.map(({width, src}: {width: number, src: string}) =>
  ({width, src: new URL(src, manifest).href})) };
const stop = observePreviewResolution(controller, viewport, ladder, console.error);
```

Serve the files from the same trusted local project as the player. Keep source assets in the composition for export.

### Checking media playback

The local CLI preview and render harness stream declared media with HTTP
byte ranges. A changed file identity requires reloading the project. The
harness checks the file it opens against the one registered at startup.
This prevents a replaced file from silently changing frames during a run.

The [two-video benchmark](benchmark-results.md#two-video-preview-on-m1-max-28-december-2026)
checks both controller updates and media timestamps. Playhead progress
alone cannot verify that a video is displaying fresh pictures.


For the local timeline editor, [serve explicitly selected editing copies](local-editor.md#review-with-editing-copies) with `edit-review --serve --proxy 0=preview.webm`. The editor checks picture clocks before opening the review. The adaptive player API remains separate.
