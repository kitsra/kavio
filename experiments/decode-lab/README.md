# VideoToolbox to Metal experiment

This isolated macOS prototype requires hardware H.264 decoding. It requests an
IOSurface-backed BGRA `CVPixelBuffer`, turns that buffer into a Metal texture
through `CVMetalTextureCache`, and composites into a private Metal texture.
The hot path calls neither `CVPixelBufferLockBaseAddress` nor a GPU readback.

The [integrated native renderer](../../native/metal/README.md) can use this
helper with `--async --rgba`. That mode performs one GPU readback per frame
for Rust's retained surfaces. The standalone device-only measurement keeps
frames on the GPU. The two workflows have different transfer costs.

```sh
sh experiments/decode-lab/build.sh
experiments/decode-lab/kavio-vt-metal --input /absolute/input.mp4 --width 1280 --height 720 --fps 30
```

Set `KAVIO_DECODE_LAB_BIN` to build into a temporary path. Run
`sh experiments/decode-lab/test.sh` for upright color verification, ordered
RGBA output across queue wraparound, draining and device-only diagnostics.
Use `--async` for the bounded queue and `--verify` to inspect BGRA pixels.

## Local timing

Run `python3 experiments/decode-lab/benchmark.py` with FFmpeg on PATH.
On an M1 Max, a 120-frame 1280×720 testsrc2 clip at 30 fps took 83 ms
for FFmpeg software decoding to discarded BGRA frames, 444 ms for synchronous
hardware decoding plus a Metal pass, and 287 ms for the asynchronous version.
These medians include setup and six rotating runs after warmup. The GPU
workflows include a draw. None includes the Rust RGBA pipe or final encoding.

Use local, upright, constant-rate H.264 with no B-frames. The prototype
validates presentation timestamps and rejects unsupported ordering.
