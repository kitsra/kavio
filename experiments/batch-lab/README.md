# Memory-budgeted batch lab

This isolated experiment schedules existing Kavio render work without modifying
the renderer. Every job reserves an estimated memory allowance before starting.
The scheduler limits both concurrent jobs and total reservations.

Run the safety tests with `node --test experiments/batch-lab/*.test.mjs`.
Run the synthetic scheduler benchmark with `node experiments/batch-lab/benchmark.mjs`.

Run a real end-to-end comparison with:

```sh
node experiments/batch-lab/benchmark-real.mjs
```

It creates three identical 640×360, 60-frame H.264 compositions for each
mode, invokes the built CLI with `--render-mode ffmpeg-direct`, and verifies
every output with `ffprobe` before deleting its temporary directory. Serial
runs one render at a time. Budgeted runs at two jobs while reserving a
nominal 25.5 MiB per job, including an encoder headroom allowance. Set
`KAVIO_BATCH_LAB_JOBS` or `KAVIO_BATCH_LAB_PARALLEL` to vary those values.

The comparison measures process-level wall time and declared reservations. It
does not measure actual peak RSS, browser-overlay rendering, native Rust
rendering, GPU memory, or contention from other work on the machine. FFmpeg
process startup is part of each measured job.

On an Apple M1 Max, three local runs of this batch took 1500, 942 and 709 ms
serially versus 814, 660 and 465 ms with two workers. The medians were 942 ms
and 660 ms (1.43×). Each comparison ran serial first and includes ffprobe
verification. Other local build activity affected timings. The scheduler is
opt-in and does not change the default CLI or render batch API.
