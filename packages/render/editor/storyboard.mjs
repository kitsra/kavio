import { withVerifiedMedia } from "./verified-media.mjs";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createFfmpegRunner } from "@kitsra/kavio-render";
import { inspectEdit } from "./operations.mjs";

export function storyboardFrames(project, limit = 24) {
  if (!Number.isSafeInteger(limit) || limit < 2 || limit > 48)
    throw new RangeError("Choose 2 to 48 storyboard frames.");
  const { scenes, frames } = inspectEdit(project);
  const selected = new Set([0, frames - 1]);
  // Keep join pairs together when a long cut needs downsampling.
  const joins = scenes.slice(1).map(scene => scene.startFrame);
  const count = Math.min(joins.length, Math.floor((limit - 2) / 2));
  for (let i = 0; i < count; i++) {
    const at = joins[Math.floor((i + 0.5) * joins.length / count)];
    selected.add(at - 1);
    selected.add(at);
  }
  for (const scene of scenes) {
    if (selected.size >= limit) break;
    selected.add(scene.startFrame + Math.floor(scene.durationFrames / 2));
  }
  return [...selected].sort((a, b) => a - b);
}

export async function createStoryboard(source, output, frames, { maxEdge = 640, signal, expectedSha256 } = {}) {
  if (!Array.isArray(frames) || !frames.length || frames.length > 48 ||
      frames.some(f => !Number.isSafeInteger(f) || f < 0 || f > 2147483647))
    throw new RangeError("Expected 1 to 48 nonnegative frame indices.");
  if (!Number.isInteger(maxEdge) || maxEdge < 32 || maxEdge > 2048)
    throw new RangeError("Expected a maximum edge between 32 and 2048.");
  const ordered = [...new Set(frames)].sort((a, b) => a - b);
  if (expectedSha256 !== undefined)
    return withVerifiedMedia(source, expectedSha256, signal, path =>
      decode(path, output, ordered, maxEdge, signal, expectedSha256));
  return decode(source, output, ordered, maxEdge, signal);
}

async function decode(source, output, ordered, maxEdge, signal, sha256) {
  const path = resolve(source);
  if (!(await stat(path)).isFile()) throw new Error("Expected a local recording.");
  const dir = resolve(output);
  await mkdir(dir, { mode: 0o700 });
  try {
    const select = ordered.map(f => "eq(n\\," + f + ")").join("+");
    const scale = "scale=w='min(iw," + maxEdge + ")':h='min(ih," + maxEdge + ")':force_original_aspect_ratio=decrease";
    const deadline = AbortSignal.timeout(120000);
    await createFfmpegRunner().run([
      "-nostdin", "-v", "error", "-xerror", "-n", "-protocol_whitelist", "file",
      "-format_whitelist", "mov,matroska,webm,avi,mpegts,flv,ogg,mxf,mpeg", "-i", path,
      "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", "select=" + select + "," + scale,
      "-frames:v", String(ordered.length), "-fps_mode", "passthrough", "-pix_fmt", "rgb24",
      "-c:v", "png", "-start_number", "0", join(dir.replaceAll("%", "%%"), "frame-%03d.png"),
    ], { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    const samples = [];
    let total = 0;
    for (const [index, frame] of ordered.entries()) {
      const file = "frame-" + String(index).padStart(3, "0") + ".png";
      const png = await readFile(join(dir, file)).catch(error => {
        if (error.code === "ENOENT") throw Object.assign(new RangeError(
          "Missing decoded frame " + frame + ". Frame indices start at zero. Use the rendered frame count minus one for the last frame."
        ), { code: "FRAME_UNAVAILABLE" });
        throw error;
      });
      total += png.length;
      if (total > 128 * 1024 * 1024) throw new RangeError("Storyboard exceeds 128 MiB.");
      samples.push({ frame, file, width: png.readUInt32BE(16), height: png.readUInt32BE(20),
        sha256: createHash("sha256").update(png).digest("hex") });
    }
    const manifest = { backend: "ffmpeg", ...(sha256 && { sha256 }), samples };
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    return manifest;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
