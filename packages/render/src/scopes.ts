import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createFfmpegRunner } from "./ffmpeg-runner.js";

/** Count grids run left to right, then bottom to top. Full-range, encoded RGB. */
export function measureVideoScopes(rgb: Uint8Array, width: number, height: number) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width * height > 16_777_216 || rgb.byteLength !== width * height * 3) {
    throw new RangeError("Expected one RGB24 frame up to 16 megapixels.");
  }
  const bins = 64;
  const counts = (n: number) => Array<number>(n).fill(0);
  const histogram = { red: counts(256), green: counts(256), blue: counts(256), luma: counts(256) };
  const waveform = counts(bins * bins);
  const parade = counts(3 * bins * bins);
  const vectorscope = counts(bins * bins);
  const quantize = (value: number) => Math.min(bins - 1, Math.max(0, Math.floor(value * bins)));
  let min = 255, max = 0, sum = 0;
  for (let i = 0; i < width * height; i++) {
    const r = rgb[3 * i]!, g = rgb[3 * i + 1]!, b = rgb[3 * i + 2]!;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const level = Math.round(y);
    min = Math.min(min, level);
    max = Math.max(max, level);
    sum += level;
    histogram.red[r]!++;
    histogram.green[g]!++;
    histogram.blue[b]!++;
    histogram.luma[level]!++;
    const x = Math.floor((i % width) * bins / width);
    waveform[(level >> 2) * bins + x]!++;
    parade[(r >> 2) * 3 * bins + x]!++;
    parade[(g >> 2) * 3 * bins + bins + x]!++;
    parade[(b >> 2) * 3 * bins + 2 * bins + x]!++;
    const cb = quantize(0.5 + (b - y) / (255 * 1.8556));
    const cr = quantize(0.5 + (r - y) / (255 * 1.5748));
    vectorscope[cr * bins + cb]!++;
  }
  return {
    summary: { width, height, samples: width * height, minLuma: min, maxLuma: max, meanLuma: sum / (width * height),
      black: histogram.luma[0]!, white: histogram.luma[255]! },
    bins, histogram, waveform, parade, vectorscope
  };
}

/** Select by presentation order even for VFR. Bound both the sampled frame and decode time. */
export async function inspectVideoFrame(source: string, frame: number, signal?: AbortSignal) {
  if (!Number.isSafeInteger(frame) || frame < 0) throw new RangeError("Frame must be a nonnegative integer.");
  const path = resolve(source);
  if (!(await stat(path)).isFile()) throw new Error("Expected a regular local video file.");
  const width = 320, height = 180;
  const pixels = new Uint8Array(width * height * 3);
  let length = 0;
  const deadline = AbortSignal.timeout(60_000);
  await createFfmpegRunner().run([
    "-nostdin", "-v", "error", "-protocol_whitelist", "file",
    "-format_whitelist", "mov,matroska,webm,avi,mpegts,flv,ogg,mxf,mpeg", "-i", path,
    "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", `select=eq(n\\,${frame}),scale=${width}:${height}:flags=area`,
    "-frames:v", "1", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"
  ], {
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    onBytes(chunk) {
      if (length + chunk.length <= pixels.length) pixels.set(chunk, length);
      length += chunk.length;
    }
  });
  if (length !== pixels.length) throw new RangeError(`Could not decode frame ${frame}. Check the source frame count.`);
  return { frame, ...measureVideoScopes(pixels, width, height) };
}
