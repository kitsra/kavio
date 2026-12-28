# Standalone VideoToolbox decode

Build the synchronous helper with `sh native/apple/build-vt-decode.sh`.
Build the experimental asynchronous helper with `sh native/metal/build-async.sh`
and select it with `KAVIO_VT_ASYNC=1`. Both require an actual hardware
session. Use `--render-mode native --decoder videotoolbox` in the CLI or
set `renderMode` to `native` and `decoder` to `videotoolbox` in the SDK.

Use local footage with a single video track, one stable format,
a presentation cursor, one continuous media edit after any leading gap and a finite last sample duration. The input may have a constant or variable rate independent of the output.
Both standalone helpers accept H.264 and a restricted subset of HEVC.

- HEVC requires an hvcC description for Main profile, 8-bit 4:2:0.
- Tag HEVC with BT.709 primaries and matrix and a BT.709 or sRGB transfer.
  Main 10, PQ, HLG and missing transfer metadata fail before pixel output.
  The helper does not tone map HDR or infer the input color space.
- Rust probes source dimensions locally with ffprobe, decodes at source size
  and fits the picture into the layer. Cover, contain, fill and natural size
  are supported. Standalone decode transfers RGBA to the host.
- The [shared Metal path](../metal/zero-copy.md) has a separate input
  contract and bounded B-frame reordering. Reverse playback uses the standalone contract.

The render SDK exports `videoToolboxInputSupport` as a static contract.
A successful session on the requested file verifies device availability.
For opt-in regression tests run the following from the built workspace.

```sh
KAVIO_VIDEOTOOLBOX_E2E=1 node --test packages/render/test/{standalone-hevc,hardware-clock,hardware-presentation}.test.mjs
```

## Source timing

Repeated intervals normally use the standalone VideoToolbox decoder through
the [bounded Rust window](../../docs/rendering.md#looped-footage). The
[shared Metal path](../metal/zero-copy.md#short-forward-loops) can retain
short, explicitly trimmed forward repeats when zero-copy is required.


Both helpers use the picture active at each output timestamp. A picture
becomes visible at its presentation time relative to the first picture.
It stays visible until the next timestamp, or for the declared last sample
duration at EOF. The end is exclusive. Duplicate or decreasing timestamps
fail. The [shared Metal decoder](../metal/zero-copy.md#source-clock) can
also reorder B-frames. The Rust evaluator still applies trims, playback
rate and freeze to the output grid.

Each helper submits compressed samples in decode order and uses an AVSampleCursor
to drain decoded pictures in presentation order. The synchronous path starts
with one slot. Async starts with four up to 1080p and two above that. Rust
divides 96 MiB of projected additional BGRA storage across video layers,
allowing at most three extra slots per helper. This excludes driver allocations,
stride padding, ordinary prefetch and reverse windows. Rust separately limits the combined projected helper queues, targets and readback to 256 MiB. A missing next picture
at capacity fails the render. No software retry occurs.

The asynchronous decoder performs
one GPU readback per selected source picture. It emits repeated RGBA frames
from the same scratch buffer. Diagnostics distinguish input `sourceFrames`
from normalized output `frames`.

## Display orientation

A single unmirrored right-angle transform can rotate the coded image
90°, 180° or 270°. The helper accepts an origin-based rotation or
the equivalent translation into the positive display rectangle.
Arbitrary translations, mirrors, shear and scaling fail explicitly.
Pass `--width` and `--height` in display orientation to the raw helpers.

Rust uses the oriented dimensions for fitting and subject focus. The sync
decoder reads the original pixel buffer in display order. The async helper
uses the existing Metal draw pass. Shared Metal applies the inverse display
mapping while sampling the original IOSurface, including the blur input.
No transport needs a separate rotated full-frame allocation.
Rebuild all helpers and the shader together. The Rust-to-Metal wire format
is still 12 and the private shader interface is revision 13.

## Reverse windows

A reversed video layer selects frames from the normalized forward clock
in descending order. Each miss starts a hardware session at the media
origin to preserve decode references and VFR timing. Both helpers accept
a trailing `--first-frame N` on the normalized output grid. Earlier
pictures require no RGBA conversion, pipe transfer or Metal readback.
Rust requests `--window-header` immediately before `--first-frame`.
After verifying hardware acceleration the helper writes the four ASCII
bytes `KVW1` and the unsigned big-endian 32-bit start index. Rust rejects
missing, truncated or mismatched headers before reading any RGBA sample.
Rebuild both helpers when upgrading.

The renderer divides 128 MiB between reverse layers and retains up to 120
source-sized RGBA samples per window. Hardware admission fails if a single
frame exceeds its share. Large reversals may spend considerable time
decoding reference pictures again. Trim, speed and frame ranges use
the same sample rules as forward video. Audio keeps its own clock.

A mixed scene with reverse playback uses standalone decoding for all
video layers. The shared Metal encoder can still receive GPU surfaces.
The result omits `zeroCopyVideo` because decode needs a host copy.
Setting `KAVIO_ZERO_COPY=1` explicitly rejects this combination.
