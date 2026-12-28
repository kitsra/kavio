# Hardware H.264 and HEVC Encoding

Kavio uses software encoding by default. Software H.264 uses `libx264` and is the portable, deterministic choice for local renders and CI.

On macOS, an H.264 or HEVC MP4 or MOV export can opt into Apple's VideoToolbox hardware encoder:

```sh
kavio render composition.json --encoder videotoolbox
```

The option selects FFmpeg's `h264_videotoolbox` or `hevc_videotoolbox` encoder and passes `-allow_sw 0`. A missing or unusable hardware implementation fails the render. Kavio does not replace it with `libx264`.

## Repeatable exports

Use the default software H.264 path when a job requires repeatable video
packets. Pin the renderer, FFmpeg build, settings and inputs. VideoToolbox
can produce different supplemental metadata for identical pictures.
The [RC1 checks](rc1-engineering-gates.md#encoder-repeatability) compare
both the complete video packets and the decoded frames. A successful
picture comparison alone does not establish a byte-identical file.

## Requirements

- macOS
- An `h264` or `hevc` export preset in MP4 or MOV format
- FFmpeg with the corresponding VideoToolbox encoder enabled

Check the installed FFmpeg before a long render:

```sh
ffmpeg -hide_banner -encoders | rg h264_videotoolbox
ffmpeg -hide_banner -h encoder=h264_videotoolbox
```

VideoToolbox uses bitrate control in Kavio. Set an explicit export `bitrate`, or Kavio uses `8M` when none is supplied. The software-only `crf` setting does not control this encoder.

```json
{
  "exports": [{
    "name": "reel",
    "format": "mp4",
    "codec": "h264",
    "width": 1080,
    "height": 1920,
    "bitrate": "12M"
  }]
}
```

PNG, PNG sequence, GIF, VP9 and ProRes exports are rejected with a clear error when `--encoder videotoolbox` is selected. Use the default software encoder for those formats and codecs.

For API callers, pass `encoder: "videotoolbox"` to `renderComposition` or `renderBatch`. The option is propagated to every batch job.

Use `await probeVideoToolbox("hevc")` from @kitsra/kavio-render to test one synthetic frame. This checks session creation at 320×180. The actual render can still fail at other dimensions.

Deterministic frame evaluation does not guarantee identical decoded pixels after hardware compression. A [two-minute repeatability check](benchmark-results.md#two-minute-simultaneous-video-caption-and-repeatability-check) found one differing decoded hash. The raw RGB checks and a second set of retained hardware exports matched within each set. A [ten-minute run](benchmark-results.md#ten-minute-captioned-pip-export-on-the-m1-max) reproduced decoded pixel variation. The two-minute test that hashed the RGB stream and decoded output in the same run matched across all four exports. The cause remains open.

The [30-minute paired run](benchmark-results.md#thirty-minute-paired-frame-hashes-on-the-m1-max)
found identical Rust RGB digests on all four passes and different decoded
output across passes. Repeatability-sensitive workflows should verify
decoded output against their own tolerances. The experiment has not isolated
the hardware encoder from FFmpeg conversion or decoding.

### Checking compressed video before decoding

For retained MP4 or MOV exports, compare video payloads in demux order.

```sh
node scripts/packet-comparison.mjs first.mp4 repeat.mp4 comparison.json
```

The check requires matching packet counts and presentation and decode
timestamps. It reports the first changed packet in demux order and the
earliest presentation timestamp among changed packets. These can differ
when the encoder reorders frames. FFprobe hashes compressed video payloads.
Container metadata, audio and codec initialization data are excluded. This
is a repeatability diagnostic and cannot establish visual quality.
