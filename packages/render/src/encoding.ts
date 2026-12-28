import process from "node:process";
import type {
  KavioAudioCodec,
  KavioExportCodec,
  KavioExportFormat,
  KavioExportPreset
} from "@kitsra/kavio-schema";

/** Video encoder implementation. Software remains the portable default. */
export type RenderEncoder = "software" | "videotoolbox";

export type HardwareEncoderSupport =
  | { ok: true; ffmpegEncoder: "h264_videotoolbox" | "hevc_videotoolbox" }
  | { ok: false; reason: string };

export function isRenderEncoder(value: unknown): value is RenderEncoder {
  return value === "software" || value === "videotoolbox";
}

export function withEffectiveCodecs(preset: KavioExportPreset): KavioExportPreset {
  return {
    ...preset,
    codec: preset.codec ?? defaultVideoCodec(preset.format),
    audioCodec: preset.audioCodec ?? defaultAudioCodec(preset.format)
  };
}

export function defaultVideoCodec(format: KavioExportFormat): KavioExportCodec {
  switch (format) {
    case "webm":
      return "vp9";
    case "mov":
      return "prores";
    case "mp4":
    case "gif":
    case "png-sequence":
    // Still images never reach the encoder; value is unused.
    case "png":
      return "h264";
  }
  return unreachable(format);
}

export function defaultAudioCodec(format: KavioExportFormat): KavioAudioCodec {
  switch (format) {
    case "webm":
      return "opus";
    case "mp4":
    case "mov":
    case "gif":
    case "png-sequence":
    case "png":
      return "aac";
  }
  return unreachable(format);
}

export function videoEncoder(codec: KavioExportCodec, encoder: RenderEncoder = "software"): string {
  if (!isRenderEncoder(encoder)) {
    throw new Error(`Unknown Kavio video encoder: ${String(encoder)}.`);
  }
  if (encoder === "videotoolbox") {
    if (codec !== "h264" && codec !== "hevc") {
      throw new Error(`VideoToolbox requires h264 or hevc, received ${codec}.`);
    }
    return `${codec}_videotoolbox`;
  }
  switch (codec) {
    case "av1":
      return "libsvtav1";
    case "hevc":
      return "libx265";
    case "vp9":
      return "libvpx-vp9";
    case "prores":
      return "prores_ks";
    case "h264":
      return "libx264";
  }
}

/**
 * Validate the deliberately narrow hardware path before FFmpeg starts. This
 * does not probe or substitute encoders, so an unavailable hardware encoder
 * always fails instead of silently falling back to libx264.
 */
export function getHardwareEncoderSupport(
  encoder: string,
  codec: KavioExportCodec,
  platform: string = process.platform
): HardwareEncoderSupport {
  if (encoder === "software") {
    return { ok: false, reason: "Software encoding does not use a hardware encoder." };
  }
  if (encoder !== "videotoolbox") {
    return { ok: false, reason: `Unknown Kavio video encoder: ${encoder}.` };
  }
  if (platform !== "darwin") {
    return { ok: false, reason: "--encoder videotoolbox is available only on macOS." };
  }
  if (codec !== "h264" && codec !== "hevc") {
    return { ok: false, reason: `--encoder videotoolbox requires an h264 or hevc export preset, received ${codec}.` };
  }
  return { ok: true, ffmpegEncoder: `${codec}_videotoolbox` };
}

export function audioEncoder(codec: KavioAudioCodec): string {
  switch (codec) {
    case "opus":
      return "libopus";
    case "mp3":
      return "libmp3lame";
    case "pcm":
      return "pcm_s16le";
    case "aac":
      return "aac";
  }
}

export function pixelFormat(codec: KavioExportCodec, alpha = false): string {
  switch (codec) {
    case "prores":
      return alpha ? "yuva444p10le" : "yuv422p10le";
    case "vp9":
      return alpha ? "yuva420p" : "yuv420p";
    case "av1":
    case "hevc":
    case "h264":
      return "yuv420p";
  }
}

function unreachable(value: never): never {
  throw new Error(`Unsupported export format: ${String(value)}`);
}
