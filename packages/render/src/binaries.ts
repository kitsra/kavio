import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { renderError } from "./errors.js";

export type FfmpegBinarySource = "environment" | "system" | "ffmpeg-static";

export interface FfmpegBinaryDiagnostics {
  path: string;
  source: FfmpegBinarySource;
  version: string;
}

interface ResolvedFfmpegBinary {
  path: string;
  source: FfmpegBinarySource;
}

/**
 * Resolve FFmpeg in operational-precedence order: an explicit
 * `KAVIO_FFMPEG_PATH`, a system binary on PATH, then `ffmpeg-static`.
 */
export async function resolveFfmpegPath(): Promise<string> {
  return (await resolveFfmpegBinary()).path;
}

/** Resolve FFmpeg and report the exact binary and version selected. */
export async function resolveFfmpegDiagnostics(): Promise<FfmpegBinaryDiagnostics> {
  const binary = await resolveFfmpegBinary();

  try {
    const output = execFileSync(binary.path, ["-version"], {
      timeout: 5000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    const version = /^ffmpeg version\s+(\S+)/im.exec(output)?.[1];
    if (version === undefined) {
      throw new Error("version output was not recognized");
    }
    return { ...binary, version };
  } catch {
    throw renderError({
      code: "BINARY_INCOMPATIBLE",
      stage: "ffmpeg",
      message: `FFmpeg at '${binary.path}' did not return a recognizable version.`,
      hint: `Run '${binary.path} -version' and confirm that the configured binary is FFmpeg.`
    });
  }
}

async function resolveFfmpegBinary(): Promise<ResolvedFfmpegBinary> {
  const configuredPath = process.env.KAVIO_FFMPEG_PATH;
  if (configuredPath !== undefined && configuredPath.length > 0) {
    const path = resolve(configuredPath);
    if (!(await isExecutableFile(path))) {
      throw renderError({
        code: "BINARY_MISSING",
        stage: "ffmpeg",
        message: `KAVIO_FFMPEG_PATH does not point to an executable file: '${path}'.`,
        hint: "Correct or unset KAVIO_FFMPEG_PATH; Kavio will only try system and ffmpeg-static fallbacks when it is unset."
      });
    }
    return { path, source: "environment" };
  }

  const systemPath = await findSystemFfmpeg();
  if (systemPath !== null) {
    return { path: systemPath, source: "system" };
  }

  let staticPath: unknown;
  try {
    const mod = (await import("ffmpeg-static")) as { default?: unknown };
    staticPath = mod.default ?? mod;
  } catch {
    throw missingFfmpeg();
  }

  if (typeof staticPath !== "string" || staticPath.length === 0 || !(await isExecutableFile(staticPath))) {
    throw missingFfmpeg();
  }

  return { path: staticPath, source: "ffmpeg-static" };
}

async function findSystemFfmpeg(): Promise<string | null> {
  if (process.platform !== "win32") {
    // Minimal agent environments often ship the media tools without which.
    for (const dir of (process.env.PATH ?? "").split(":")) {
      if (!dir) continue;
      const path = resolve(dir, "ffmpeg");
      if (await isExecutableFile(path)) return path;
    }
    return null;
  }
  try {
    const output = execFileSync("where", ["ffmpeg"], {
      timeout: 5000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    const path = output.split(/\r?\n/, 1)[0]?.trim();
    return path && await isExecutableFile(path) ? path : null;
  } catch {
    return null;
  }
}

export async function isExecutableFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    await access(path, constants.X_OK);
    return info.isFile();
  } catch {
    return false;
  }
}

function missingFfmpeg(): ReturnType<typeof renderError> {
  return renderError({
    code: "BINARY_MISSING",
    stage: "ffmpeg",
    message: "No usable FFmpeg binary is available.",
    hint: "Set KAVIO_FFMPEG_PATH, install a system ffmpeg, or install render binaries with 'corepack pnpm run install:render-binaries'."
  });
}

/** Open an actual hardware session on a synthetic frame. Platform checks alone
 * cannot tell whether this FFmpeg build and host can start the encoder. */
export async function probeVideoToolbox(codec: "h264" | "hevc") {
  if (codec !== "h264" && codec !== "hevc") throw new TypeError("Expected h264 or hevc");
  const encoder = `${codec}_videotoolbox`;
  if (process.platform !== "darwin") return { available: false, encoder, reason: "VideoToolbox requires macOS" };
  const path = await resolveFfmpegPath();
  try {
    execFileSync(path, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=320x180:r=30",
      "-frames:v", "1", "-c:v", encoder, "-allow_sw", "0", "-b:v", "2M", "-f", "null", "-"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 });
    return { available: true, encoder, path };
  } catch (error) {
    return { available: false, encoder, path, reason: String(error) };
  }
}
