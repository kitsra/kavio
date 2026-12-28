# Metal compositor for the native renderer

Metal is opt-in. The default Rust compositor stays on the CPU. On a Mac with a unified-memory GPU, build the [native renderer](../README.md) and then run these commands from the repository root with Xcode and a recent macOS SDK.

```sh
sh native/metal/build.sh
node packages/cli/dist/index.js --json render composition.json --render-mode native --compositor metal --encoder videotoolbox
```

The helper and shader live beside the Rust binary. For a custom Cargo target pass the release directory to the build script. The JavaScript equivalents are `renderMode: "native"`, `compositor: "metal"` and `encoder: "videotoolbox"`. The environment variable `KAVIO_COMPOSITOR=metal` also selects Metal when native rendering is used. An explicit compositor takes precedence.

For hardware video input and output, see [end-to-end zero-copy setup, limits and benchmark results](zero-copy.md).

## What happens during export

Rust validates and samples the same protocol-2 scene as the CPU backend. It sends static surfaces once and updates video and caption surfaces when their source samples change. A Metal compute shader blends up to 32 ordered layers with position, anchor, scale, rotation, opacity, [shape, procedural, and retained asset masks](../../docs/native-masks.md) and [color controls and transition washes](../../docs/native-effects.md). Protocol 12 preserves the 128-byte shader layer record: procedural mask mode, edge, direction, period and offset are packed into the existing mask word. The static stream additionally contains one bounded (64 MiB) local-coverage buffer and per-layer offsets for asset mattes, uploaded once rather than per frame. Each streamed layer update carries a padding word followed by three box radii when padding is nonzero. A separate GPU table maps layers to [bounded blur textures](../../docs/native-effects.md). Rebuild both with the matching Rust binary after an upgrade. Identical frames reuse the last output. The `metal` option requires Metal. With `prefer-metal`, unsupported effects or a missing helper allow CPU fallback. On a failed RGB frame in this mode, Rust discards partial bytes and recomputes from the current source sample.

- For H.264 or HEVC MP4 with VideoToolbox, no custom bitrate, and whole-number frame rates from 1 to 120, Metal writes directly to IOSurface-backed encoder buffers. The writer requires the selected hardware encoder and requests 8 Mb/s. Kavio uses a private temporary MP4, then FFmpeg copies the encoded video and mixes declared audio tracks or adds silence. Budget local disk space for that intermediate. With eligible VideoToolbox inputs, the same helper also imports decoder surfaces directly into Metal.
- Other presets use a readback to RGB24 and the existing FFmpeg pipeline. If shared export fails, Kavio retries through the RGB path within the native timeout. Cancellation and timeouts stop the render. Explicit hardware encoder and decoder requests still require hardware.
- Inspect `outputs[].native.compositor`, `fallbackReason` and `transfer` in CLI JSON. A successful shared export reports `"transfer": "shared-video"`. Audio comes from the composition's audio tracks. Video layer sound is not added implicitly.

## Experimental asynchronous decoding

```sh
sh native/metal/build-async.sh
KAVIO_ZERO_COPY=0 KAVIO_VT_ASYNC=1 node packages/cli/dist/index.js --json render composition.json --render-mode native --compositor metal --decoder videotoolbox --encoder videotoolbox
```

Use local H.264 or [tagged SDR HEVC Main](../apple/README.md), presentation-order timestamps and [footage within the input limits](zero-copy.md). The helper renders RGBA directly, reuses one readback buffer and keeps the separate BGRA verification format. The queue allows four outstanding samples at up to 1080p and two above it. Timestamps are checked against input order and decoder callbacks. This compatibility mode sends RGBA through a pipe and reads decoded frames back to the CPU. The normal software decoder supports scaling and variable-rate sources and remains the default. See [measurements and limitations](../../experiments/decode-lab/README.md).

## Verification

With the workspace, native binary and both helpers built, run the following commands. The hardware suite requires an available VideoToolbox encoder and decoder.

```sh
(cd native && cargo test --release --locked --offline)
sh experiments/decode-lab/test.sh
KAVIO_VIDEOTOOLBOX_E2E=1 KAVIO_COMPOSITOR=metal KAVIO_ZERO_COPY=0 KAVIO_VT_ASYNC=1 node --test --test-concurrency=1 packages/render/test/native-e2e.mjs packages/render/test/metal-integration-e2e.mjs packages/render/test/native-metal-command.test.mjs
```
