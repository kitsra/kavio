import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { resolveFfmpegPath } from "./binaries.js";
import { renderError } from "./errors.js";
import { createFfmpegRunner } from "./ffmpeg-runner.js";

const MAX_SOURCE_BYTES = 2 * 1024 * 1024 * 1024;
const ANALYSIS_TIMEOUT_MS = 120_000;
const PROGRESS_TAIL_BYTES = 2_048;

export interface AudioLoudness {
  integratedLufs: number | null;
  loudnessRangeLu: number | null;
  truePeakDbtp: number | null;
  durationSeconds: number;
  silent: boolean;
  diagnostics: { ffmpeg: string; bytes: number };
}

/** Measures local audio with FFmpeg's EBU R128 loudnorm analysis filter. */
export async function inspectAudioLoudness(source: string, signal?: AbortSignal): Promise<AudioLoudness> {
  if (!isAbsolute(source)) throw unsupported("Audio analysis requires a local absolute file.");
  const info = await stat(source).catch(() => undefined);
  if (!info?.isFile()) throw unsupported("Audio analysis requires a local regular file.");
  if (info.size > MAX_SOURCE_BYTES) throw unsupported("Audio analysis input exceeds the 2 GiB limit.");
  if (signal?.aborted) throw cancelled();
  const ffmpeg = await resolveFfmpegPath();
  const deadline = AbortSignal.timeout(ANALYSIS_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let progress = "";
  try {
    const result = await createFfmpegRunner({ resolveBinary: () => ffmpeg }).run([
      "-nostdin", "-nostats", "-v", "info",
      "-protocol_whitelist", "file,pipe",
      "-format_whitelist", "wav,mp3,flac,ogg,matroska,webm,mp4,mov,3gp,aac,ac3",
      "-i", source, "-map", "0:a:0",
      "-af", "loudnorm=I=-23:LRA=7:TP=-2:print_format=json",
      "-f", "null", "-progress", "pipe:1", "-"
    ], { signal: combined, onProgress: (chunk) => { progress = `${progress}${chunk}`.slice(-PROGRESS_TAIL_BYTES); } });
    const metrics = parseMetrics(result.stderr);
    if (metrics === undefined) throw unsupported("Input has no analyzable audio stream.");
    return {
      integratedLufs: finiteMetric(metrics.input_i),
      loudnessRangeLu: finiteMetric(metrics.input_lra),
      truePeakDbtp: finiteMetric(metrics.input_tp),
      durationSeconds: durationFromProgress(progress),
      silent: metrics.input_tp?.trim().toLowerCase() === "-inf",
      diagnostics: { ffmpeg, bytes: info.size }
    };
  } catch (error) {
    if (deadline.aborted && !signal?.aborted) {
      throw renderError({ code: "RENDER_TIMEOUT", stage: "render", message: "Audio loudness analysis exceeded the 120 second limit." });
    }
    if (isMissingAudio(error)) throw unsupported("Input has no analyzable audio stream.");
    throw error;
  }
}

function parseMetrics(stderr: string): Record<string, string> | undefined {
  const match = stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  if (match === null) return undefined;
  try {
    const metrics = JSON.parse(match[0]) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, String(value)]));
  } catch { return undefined; }
}
function finiteMetric(value: string | undefined): number | null {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
function durationFromProgress(progress: string): number {
  const values = [...progress.matchAll(/out_time_us=(\d+)/g)].map(match => Number(match[1]) / 1_000_000);
  return values.at(-1) ?? 0;
}
function isMissingAudio(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const detail = `${"message" in error ? String(error.message) : ""} ${"hint" in error ? String(error.hint) : ""}`;
  return /matches no streams|stream map.*audio|output file does not contain any stream/i.test(detail);
}
function unsupported(message: string): ReturnType<typeof renderError> {
  return renderError({ code: "ASSET_UNSUPPORTED", stage: "render", message });
}
function cancelled() { return renderError({ code: "RENDER_CANCELLED", stage: "render", message: "Audio analysis cancelled." }); }
