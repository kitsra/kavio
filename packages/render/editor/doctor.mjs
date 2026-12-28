import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PlaywrightDriver, resolveFfmpegDiagnostics } from "@kitsra/kavio-render";

const run = promisify(execFile);

async function binary(name) {
  const { stdout } = await run(name, ["-version"], {
    timeout: 5000, killSignal: "SIGKILL", maxBuffer: 128 * 1024, windowsHide: true,
  });
  const result = /^(ffmpeg|ffprobe) version\s+(\S+)/im.exec(stdout);
  if (result?.[1] !== name) throw new Error("Incompatible executable");
  return { version: result[2], source: "PATH" };
}

const sampleHints = {
  MP4_TEMP_FAILED: "Provide writable temporary storage for a short local export.",
  MP4_VIDEO_FAILED: "Check libx264 and MP4 support in the renderer FFmpeg selected by KAVIO_FFMPEG_PATH or PATH.",
  MP4_MUX_FAILED: "Check AAC, setts and MP4 support in FFmpeg on PATH.",
  MP4_DECODE_FAILED: "Check H.264 and AAC decoding in ffprobe on PATH and the integrity of FFmpeg output.",
};

// Both binary selections match incremental export. Raw inputs need no lavfi or recording.
async function exportSample(renderer) {
  let cwd;
  let code = "MP4_TEMP_FAILED";
  const options = { timeout: 5000, killSignal: "SIGKILL", maxBuffer: 128 * 1024, windowsHide: true };
  const flags = ["-nostdin", "-v", "error"];
  try {
    cwd = await mkdtemp(join(tmpdir(), "kavio-doctor-export-"));
    await writeFile(join(cwd, "sample.rgb"), Buffer.alloc(64 * 64 * 3 * 3, 128));
    await writeFile(join(cwd, "sample.pcm"), Buffer.alloc(4800 * 2 * 2));
    code = "MP4_VIDEO_FAILED";
    await run(renderer, [...flags, "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x64",
      "-framerate", "30", "-i", join(cwd, "sample.rgb"), "-c:v", "libx264", "-pix_fmt", "yuv420p", join(cwd, "picture.mp4")], options);
    code = "MP4_MUX_FAILED";
    await run("ffmpeg", [...flags, "-i", join(cwd, "picture.mp4"), "-f", "s16le", "-ar", "48000", "-ac", "2",
      "-i", join(cwd, "sample.pcm"), "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
      "-bsf:v", "setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS", "-movflags", "+faststart", join(cwd, "cut.mp4")], options);
    code = "MP4_DECODE_FAILED";
    const { stdout } = await run("ffprobe", ["-v", "error", "-count_frames", "-show_entries",
      "stream=codec_name,nb_read_frames", "-of", "json", join(cwd, "cut.mp4")], options);
    const { streams } = JSON.parse(stdout);
    if (!streams.some(s => s.codec_name === "h264" && Number(s.nb_read_frames) === 3) ||
        !streams.some(s => s.codec_name === "aac" && Number(s.nb_read_frames) > 0))
      throw new Error("Incomplete export");
    return { evidence: "decoded-h264-aac" };
  } catch {
    throw Object.assign(new Error("Export check failed"), { code });
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true });
  }
}

async function browser() {
  const driver = new PlaywrightDriver({ readyTimeoutMs: 5000 });
  try {
    await driver.open({
      version: "0.1", composition: { width: 64, height: 64, fps: 30, durationFrames: 1 },
      assets: {}, layers: [{ id: "sample", type: "text", text: "OK", startFrame: 0, durationFrames: 1 }],
      exports: [{ name: "check", format: "mp4", width: 64, height: 64, fps: 30 }],
    });
    await driver.renderFrame(0);
    return { version: driver.chromiumVersion, source: process.env.KAVIO_CHROMIUM_PATH ? "environment" : "playwright", evidence: "captured-frame" };
  } finally {
    await driver.close();
  }
}

export function mediaProbes() {
  let renderer;
  return [
    ["node", "Use Node.js 22 or newer.", async () => {
      if (Number(process.versions.node.split(".")[0]) < 22) throw new Error();
      return { version: process.versions.node };
    }],
    ["ffmpeg", "Make a compatible FFmpeg executable available on PATH for editor media processing.", () => binary("ffmpeg")],
    ["ffprobe", "Make ffprobe available on PATH alongside FFmpeg.", () => binary("ffprobe")],
    ["renderer", "Check KAVIO_FFMPEG_PATH or provide FFmpeg on PATH for the renderer.", async () => {
      const { path, source, version } = await resolveFfmpegDiagnostics();
      renderer = path;
      return { source, version };
    }],
    ["mp4", "Check writable temporary storage, renderer libx264, PATH FFmpeg AAC and setts, and ffprobe H.264/AAC decoding.",
      () => exportSample(renderer), ["ffmpeg", "ffprobe", "renderer"]],
    ["chromium", "Check KAVIO_CHROMIUM_PATH or provision matching Playwright Chromium and system libraries.", browser],
  ];
}

export async function runDiagnostics(probes, requirements) {
  async function check([id, hint, probe]) {
    try {
      return { id, available: true, ...await probe() };
    } catch (error) {
      if (id === "mp4" && Object.hasOwn(sampleHints, error?.code))
        return { id, available: false, code: error.code, hint: sampleHints[error.code] };
      const code = ["ENOENT", "EACCES", "BINARY_MISSING", "BINARY_INCOMPATIBLE", "RENDER_FAILED"].includes(error?.code)
        ? error.code : "CHECK_FAILED";
      return { id, available: false, code, hint };
    }
  }
  const checks = await Promise.all(probes.filter(p => !p[3]).map(check));
  // Report the root blocker once when a prerequisite is missing.
  for (const probe of probes.filter(p => p[3])) {
    if (probe[3].every(id => checks.some(c => c.id === id && c.available)))
      checks.push(await check(probe));
  }
  const missing = new Set(checks.filter(c => !c.available).map(c => c.id));
  const workflows = Object.fromEntries(Object.entries(requirements).map(([name, ids]) => {
    const blockers = ids.filter(id => missing.has(id));
    return [name, { ready: !blockers.length, blockers }];
  }));
  return { platform: process.platform, arch: process.arch, checks, workflows };
}

// SDK and MCP do not require CLI review assets or a speech installation.
export function diagnoseEditor() {
  return runDiagnostics(mediaProbes(), {
    edit: ["node", "ffmpeg", "ffprobe"],
    "render-video": ["node", "ffmpeg", "ffprobe", "renderer", "mp4"],
    render: ["node", "ffmpeg", "ffprobe", "renderer", "mp4", "chromium"],
  });
}
