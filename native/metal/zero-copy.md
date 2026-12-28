# End-to-end video surfaces on macOS

Use the native renderer with Metal and both VideoToolbox options. The normal renderer and software codec defaults are unchanged. Build the [Rust executable](../README.md) and workspace first.

```sh
sh native/metal/build.sh
node packages/cli/dist/index.js --json render composition.json \
  --render-mode native --compositor metal \
  --decoder videotoolbox --encoder videotoolbox --export clip
```

Look for `outputs[].native.zeroCopyVideo === true`. The renderer sets it only after the helper verifies decoder and encoder IOSurface identity and confirms the complete frame count after finalization. The older `transfer: "shared-video"` flag alone confirms only the output side.

## Eligibility

- Use local H.264 or HEVC with one video track. The input may have a different or variable frame rate. The shared helper reads the coded dimensions from the track. The unrotated raster must match the coded dimensions. The shader supports unmirrored 90°, 180° and 270° display rotation. Reverse requires software decode.
- A source can be up to 3,840 pixels per edge and 8,294,400 pixels total. The layer remains bounded by 3840 × 2160. The shader supports centered cover, explicit subject focus, stretched fill, proportional contain and natural size. Contain and natural size leave transparent padding for lower layers. Natural size centers each axis with the odd extra pixel at the trailing edge.
- The helper budgets 256 MiB of projected raw BGRA pictures across resized and subject-focused streams, including reorder space. Each gets its nominal queue plus a held picture, then an equal share of spare bytes for reordering, up to 18 slots. This excludes driver allocations and row padding. Excess reordering fails explicitly.
- Rebuild Rust and the Metal helper together for protocol 12. The device video tag `UINT32_MAX` is followed by a 32-bit fit number before the path. Values 0 through 4 select cover, fill, contain, natural size and subject cover respectively. On redraw each subject layer contributes two normalized 32-bit focus floats. Moving focus can invalidate blur and trigger a redraw while retaining the same decoded picture. The 128-byte layer record is unchanged.
- Choose H.264 (default) or HEVC (`"codec": "hevc"`) MP4 output at the default bitrate and an integer rate from 1 to 120 fps. The existing native limits include eight video layers and 32 total Metal layers. Explicit Metal requires supported effects. Use `prefer-metal` when CPU compositing is acceptable.
- Other codecs, custom bitrates and ineligible transfers retain the existing transport. The normal hardware decoder helper is needed for RGB fallback. Explicit hardware requests still require hardware. Inspect `fallbackReason` if the transfer flag is absent. The [standalone RGBA helpers](../apple/README.md) accept H.264 and tagged SDR HEVC Main with a smaller reorder budget. Use `--decoder software` for broader input support.

## Short forward loops

For a trimmed video asset with `loop: true`, add `KAVIO_ZERO_COPY=1` to
the example command above. Specify `trimEndFrames` explicitly. The interval
from the asset trim start plus layer offset to the exclusive end must contain
1–120 samples on the export grid. Reverse still needs standalone decoding.
Leave the variable unset for the ordinary buffered loop path.

As the highest requested sample advances, the decoder caches the intervening
samples too. A later wrap at a fractional rate can request any of them.
Each entry keeps the original decoder pixel buffer and Metal texture alive.
Repeated grid samples referring to a single decoded picture share its storage.
All loop layers together may retain up to 128 MiB of IOSurface allocations,
including padding. This excludes the decoder queues and the output surfaces.
High-resolution clips can hit this limit well before 120 frames.

With VideoToolbox decoding selected, `KAVIO_ZERO_COPY=1` requires a shared
export and the native helper's positive confirmation. An ineligible output,
oversized cache or helper failure ends the render. MCP `plan_render` shows
the final video copy with a symbolic intermediate path. Runtime allocation
still depends on the source.

In the protocol 12 device record, fit bit `0x100` signals two additional
little-endian 32-bit words immediately after the source fps. They hold the
inclusive start and exclusive end. Older readers reject this fit value.
Records without the bit have their original layout.

## Source clock

Each Rust request identifies a sample on the composition frame grid.
For grid index `i` and rate `fps`, the shared decoder displays the most
recent picture whose presentation time is at or before `i / fps`, relative
to the start of the video. The final picture ends at its presentation time plus its own sample duration, exclusive. A rounded movie duration cannot add a picture.
A presentation-order sample cursor supplies exact boundaries. The compressed
reader still submits packets in decode order and the bounded callback queue
matches them by timestamp. The cursor and reader use different time origins
on files with encoder reordering delay, so the first cursor timestamp is
subtracted before matching. A held picture reuses its existing Metal texture.
Advancing through several pictures releases each skipped surface.

The [hardware clock regression](../../packages/render/test/hardware-clock.test.mjs)
derives expected samples from actual packet presentation times and checks
decoded gray levels across the cut, offset, speed and freeze cases.

## Data flow

Rust handles validation, timing, offsets, playback rate, transform matrices and caption changes. Each active video layer sends only changed sample indices after its initial path and timing record. A single helper opens the compressed tracks and submits samples asynchronously to VideoToolbox. The helper normally prefetches four samples at up to 1080p and two above it. For B-frames it submits packets in decode order and looks up the next display frame by its adjusted presentation timestamp. It verifies each callback against that timestamp, discards skipped samples and retains frozen frames. Each source allows up to 18 pending surfaces and a presentation lead of 32 frames. Duplicate timestamps, missing frames and excessive reordering fail the shared export.

The shader reads each decoder's BGRA IOSurface directly as a texture and writes the blended output to an encoder-pool IOSurface. The helper waits for GPU completion before releasing or replacing a source buffer. No application CPU readback, pixel lock, RGB frame pipe or full-frame upload occurs for decoded video. Apple frameworks can still perform internal format conversions. HEVC Main 10 input passes through 8-bit BGRA surfaces. This path does not preserve 10-bit precision or HDR. Images and glyphs are uploaded separately. FFmpeg mixes audio and remuxes the compressed video from a private intermediate MP4.

## Timing and memory diagnostics

For shared exports, `native.firstFrameMs` runs from the SDK launching Rust
until it receives the first accepted encoder-input notification. That includes
setup and message delivery. The encoded packet can arrive later. For RGB
transport it still measures receipt of the first full RGB frame. Older
helpers return zero for unknown shared timing. Optional `native.gpuMs`
sums Metal command-buffer durations. Reused frames do not submit a new
composite. This counter does not measure GPU utilization or encoder occupancy.

The standalone hardware path uses local ffprobe metadata to allocate source-sized pictures. It also caps projected in-flight storage for resized and subject-focused streams at
256 MiB separately from the retained CPU surface budget. Synchronous decoding
counts one decoded picture per source. Async counts decoded and RGBA target
buffers for each slot plus one readback buffer. The queue uses four slots up
to 2,073,600 pixels and two above it. These are allocation estimates, excluding
framework overhead and padding.

## Real 4K footage

Apple M1 Max, 27 December 2026. A local macOS aerial provided 3840×2160 SDR HEVC Main 10 footage with hierarchical B-frames. The original 240 fps samples were remuxed at 30 fps by multiplying their timestamps and durations by eight, preserving the compressed pictures. A second fixture encoded those same frames as 8-bit H.264 with three B-frames enabled. No footage is included in the repository.

Each export covers 150 frames (five seconds) with a moving translucent overlay and a separate 48 kHz tone. Times are medians of three timed exports after one warm-up per mode, alternating order. Both paths use Metal, an 8 Mb/s hardware encoder and the same audio mix and MP4 mux. The previous hardware decoder rejected these inputs, so the baseline uses FFmpeg software decoding. H.264 exports use a saved pre-change reference binary. HEVC exports compare both decoders on the new build because the previous build lacked shared HEVC output.

| Input → output | Software decode | Zero-copy | Speedup | Mean SSIM |
| --- | ---: | ---: | ---: | ---: |
| HEVC → H.264 | 4.237 s | 2.081 s | 2.04× | 0.9902 |
| H.264 → H.264 | 3.336 s | 2.120 s | 1.57× | 0.9916 |
| HEVC → HEVC | 3.886 s | 2.106 s | 1.85× | 0.9923 |

FFprobe verified the codec, dimensions, frame count and audio duration. Decoded audio hashes matched. FFmpeg and VideoToolbox decode and convert color separately, and the final encoded pictures differ. SSIM compares the two exports, not the original recording. This is one short scene with two source encodings. [Raw timings](zero-copy-aerial-m1-max.json)

Pass 4K 30 fps clips of at least five seconds to reproduce this comparison with your own footage.

```sh
node scripts/benchmark-zero-copy.mjs aerial-hevc.mp4 aerial-h264.mp4
KAVIO_BENCH_CODEC=hevc node scripts/benchmark-zero-copy.mjs aerial-hevc.mp4
```

## Synthetic measurements

Apple M1 Max, macOS 26.5.1, Rust 1.95.0 and FFmpeg 8.1.1 on 27 December 2026. A pre-change release build supplied the two reference paths. Each export used a 30 fps testsrc2 H.264 clip, a moving translucent rectangle, a 440 Hz audio track and hardware H.264 encoding at 8 Mb/s. Median seconds for three complete exports after one warm-up per mode, rotating order. Measurements include native startup, audio processing, final mux and checksum. Source generation and verification are excluded.

| Scene | Previous sync RGBA | Previous async RGBA | Shared surfaces | Speedup vs sync |
| --- | ---: | ---: | ---: | ---: |
| 1080p, 90 frames | 0.901 | 1.057 | 0.670 | 1.34× |
| 4K, 45 frames | 1.624 | 1.332 | 0.883 | 1.84× |

The last export from each mode had the expected codec, dimensions, frame count and audio duration. Mean per-frame SSIM was 1.0 at FFmpeg's reported precision in all four comparisons. Decoded audio hashes matched. These are short local fixtures and do not predict performance on arbitrary media. See [raw samples](zero-copy-m1-max.json).

## Reproduce

Build the two reference helpers for the benchmark. Set `KAVIO_REFERENCE_BINARY` to use a separate pre-change build with its adjacent helpers. By default the script disables the new transfer for reference runs on the same binary.

```sh
sh native/apple/build-vt-decode.sh
sh native/metal/build-async.sh
node scripts/benchmark-zero-copy.mjs
node --test packages/render/test/zero-copy-e2e.mjs
```

The regression test copies only the Rust executable, Metal helper and shader. It checks that two independent video clocks, delayed audio, a moving frozen overlay, static frame reuse and layer order work without either RGBA decoder helper. It also checks early EOF, irregular timestamps, resizing, incompatible frame rates and software-decoder reporting. Additional tests generate H.264 and HEVC Main 10 clips with B-frames and check display order through the final frame and the requested output codec.
