# Rust and Metal compositing experiment

This opt-in macOS experiment builds a private copy of the Rust engine and an Apple framework helper. It leaves the normal renderer, command line and shared Cargo target untouched. The helper requires unified-memory Metal and hardware H.264. Tested on macOS 26.5.1 with Apple M1 Max, Rust 1.95.0 and FFmpeg 8.1.1.

## Reproduce

Use an existing native dependency snapshot as described in [the native prerequisites](../../native/README.md), Xcode with a recent macOS SDK, Python 3.9+, ffmpeg and ffprobe. The build uses locked offline Cargo sources and adds no dependencies. Run from the repository root.

```sh
out=$(mktemp -d)
sh experiments/metal-lab/build.sh "$out"
python3 experiments/metal-lab/benchmark.py "$out" --check
python3 experiments/metal-lab/benchmark.py "$out"
```

The benchmark writes samples to `$out/results.json`. To render an existing protocol-2 native scene, pass its path to `"$out/metal-lab" scene.json shared "$out/clip.mp4"`. Use a fresh output path. This expects a compiled native scene, not a Kavio composition document.

## Implementation and limits

Rust validates the scene, shapes text, decodes still images and uses the existing inverse transform math. It sends a one-time RGBA atlas and seven floats per layer per frame to a child process. The compute shader samples in premultiplied alpha, composites in layer order and rounds after each blend. The helper waits for GPU completion before handing a frame to the encoder. There is no pipeline overlap between consecutive GPU draws.

In shared mode the Metal texture binds directly to the IOSurface of an AVAssetWriter pool buffer. The helper checks IOSurface identity at submission. There is no application-side readback, pixel lock or frame copy between Metal and the encoder. The driver or hardware can still perform internal BGRA-to-YUV conversion or copies. Initial surface uploads and separate hardware decoding are outside this claim.

Supported scenes have even dimensions, at most 32 retained rectangle, image and fixed-text layers, animated position, scale, rotation and opacity, and an opaque background. The lab rejects video layers, changing captions and effects. Output is silent 30 fps H.264 at a requested 8 Mb/s. The [decode experiment](../decode-lab/README.md) runs separately. Audio, video integration and cancellation remain production work.

## Results

[Raw samples](results-m1-max.json) from 27 December 2026. Median elapsed milliseconds over five runs after a warmup, rotating execution order. Each synthetic scene combines three overlapping translucent rectangles and a text title. Both H.264 paths require hardware, disable frame reordering and include process startup and finalization. The pipe uses the current Rust RGB24 producer and FFmpeg directly, excluding the CLI and audio. The shared and copy paths use AVAssetWriter, so the complete export comparison includes differences in conversion and muxing.

| Scene | CPU draw | Metal draw | Current RGB pipe | Metal with CPU copy | Metal shared | Export speedup |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1080p animated, 120 frames | 677 | 189 | 1,062 | 541 | 551 | 1.93× |
| 4K animated, 36 frames | 761 | 142 | 1,170 | 638 | 626 | 1.87× |
| 1080p static, 120 frames | 61 | 159 | 565 | 545 | 547 | 1.03× |

CPU draw writes to /dev/null. Metal draw renders to a reusable IOSurface. The CPU reuses unchanged frames and the prototype redraws them. The copy control draws into a reusable scratch surface and copies each BGRA row to the encoder pool. Removing this copy changed time by about 2% in opposite directions at 1080p and 4K. The measured gain is primarily in animated composition and the combined pipeline.

The 12-frame raw check includes a rotated test image, transformed text, clipping, zero scale and opacity blending. The largest RGB channel difference from the CPU was 1 out of 255. FFprobe verified dimensions, codec, cadence and decoded frame count for each final timing output. Decoded full-video SSIM against the RGB pipe was 0.997604, 0.998197 and 0.997416 respectively. Shared and copy outputs scored 1.0 against each other on all three scenes.
