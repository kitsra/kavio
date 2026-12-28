# Inspect an exported video frame

Open a local review with `node bin/kavio.js edit-review edit.json --serve` and follow the printed loopback URL. Expand the color scopes to select an RGB and luma histogram, luma waveform, RGB parade or Cb/Cr vectorscope. The editor uses the same `measureVideoScopes` calculation as the export inspector on a 96 × 54 sample, at most four times a second during playback, with fresh readings on paused seeks and source changes. The sample comes from the decoded source before framing, captions and overlays. Blocked canvas access clears the old plot. Use the export inspector for the finished composition.

Run from the built workspace with a local FFmpeg binary.

```sh
node bin/kavio.js scopes renders/clip.mp4 --frame 30 --out frame-30.html --json
```

Open the standalone HTML report locally. It embeds numeric counts and runs offline. Omit `--out` for JSON only. The command refuses to overwrite an existing report. Frame numbers are zero-based in decoded presentation order. Sampling starts at the beginning of the file, including for variable frame rates. An out-of-range frame fails. The decoder has a 60-second timeout.

The render SDK exports `inspectVideoFrame(path, frame, signal?)` and `measureVideoScopes(rgb24, width, height)`. The first area-resamples the selected picture to a 320 × 180 grid. The second accepts tightly packed 8-bit RGB up to 16 megapixels. The MCP tool `inspect_video_frame` accepts an absolute local video path in `source`, a `frame` integer and an optional `histogram` boolean. It returns summary values by default to keep agent context small.

The histogram uses 256 bins for red, green, blue and Rec. 709 luma. The luma waveform plots horizontal position against level. The RGB parade places three such plots side by side. The vectorscope uses Cb horizontally and Cr vertically. Grid rows start at the bottom. Each chart uses logarithmic intensity for display. The raw arrays contain sample counts. Black and white count samples whose rounded luma reaches 0 or 255. Scaling can hide small highlights and the display RGB conversion loses out-of-range values. These scopes cannot certify broadcast levels or HDR compliance.
