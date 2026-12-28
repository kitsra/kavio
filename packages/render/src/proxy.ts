import { execFile } from "node:child_process";
import { env } from "node:process";
import { link, mkdir, mkdtemp, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createFfmpegRunner } from "./ffmpeg-runner.js";

type ProxyFormat = "mp4" | "webm";
export type ProxyInputColor = "srgb-bt601" | "srgb-bt709";

function colorTags(inputColor: ProxyInputColor | undefined) {
  if (inputColor === undefined) return;
  if (inputColor !== "srgb-bt601" && inputColor !== "srgb-bt709")
    throw new RangeError("Choose srgb-bt601 or srgb-bt709 for untagged SDR media.");
  return {
    color_space: inputColor === "srgb-bt601" ? "smpte170m" : "bt709",
    color_transfer: "iec61966-2-1", color_primaries: "bt709"
  };
}

// A source interpretation fills missing metadata. It must never relabel a
// conflicting matrix, transfer or primary set (in particular HDR material).
async function verifyColor(file: string, tags: NonNullable<ReturnType<typeof colorTags>>,
  allowMissing: boolean, signal?: AbortSignal) {
  const stdout = await new Promise<string>((done, fail) => {
    execFile(env.KAVIO_FFPROBE_PATH ?? "ffprobe", [
      "-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "v:0",
      "-show_entries", "stream=color_space,color_transfer,color_primaries", "-of", "json", file
    ], { encoding: "utf8", timeout: 10000, ...(signal && {signal}) },
    (error, data) => error ? fail(error) : done(data));
  });
  const stream = JSON.parse(stdout).streams?.[0];
  if (!stream) throw new Error("Cannot determine proxy color metadata.");
  for (const [field, expected] of Object.entries(tags)) {
    const actual = stream[field];
    if (allowMissing && (actual === undefined || actual === "unknown")) continue;
    if (actual !== expected) throw new Error(`Conflicting ${field} on ${allowMissing ? "source" : "proxy"}: expected ${expected}, found ${actual ?? "missing"}.`);
  }
}

export interface VideoProxyOptions {
  /** Optional explicit container, otherwise inferred from the destination. */
  format?: ProxyFormat;
  inputColor?: ProxyInputColor;
  /** Maximum long edge in pixels. Original timing and orientation are retained. */
  maxEdge?: number;
  signal?: AbortSignal;
}

/** Make a local, seek-friendly editing copy without changing the source or
 * replacing an existing destination, even when two writers race. */
export async function createVideoProxy(source: string, destination: string, options: VideoProxyOptions = {}) {
  const maxEdge = options.maxEdge ?? 960;
  validateEdge(maxEdge);
  const input = resolve(source);
  const output = resolve(destination);
  const format = options.format ?? (output.toLowerCase().endsWith(".webm") ? "webm" : "mp4");
  if ((format !== "mp4" && format !== "webm") || !output.toLowerCase().endsWith("." + format) || input === output)
    throw new Error("Choose a separate MP4 or WebM path matching the requested proxy format.");
  if (!(await stat(input)).isFile()) throw new Error("Expected a regular local video file.");
  const tags = colorTags(options.inputColor);
  if (tags) await verifyColor(input, tags, true, options.signal);
  const metadata = tags ? ["-colorspace", tags.color_space, "-color_primaries", tags.color_primaries,
    "-color_trc", tags.color_transfer] : [];
  await mkdir(dirname(output), { recursive: true });
  const dir = await mkdtemp(join(dirname(output), ".kavio-proxy-"));
  const file = join(dir, "proxy." + format);
  const needsRemux = tags && format === "webm";
  const encoded = needsRemux ? join(dir, "encoded.webm") : file;
  // WebM timestamps use milliseconds. Nearest rounding pushes every third
  // 60 fps sample beyond its presentation boundary, so floor to a millisecond
  // after rescaling the original (potentially variable) timestamps.
  const clock = format === "webm" ? ",settb=1/1000000,setpts=floor(PTS/1000)*1000" : "";
  const frameTags = tags && format === "mp4"
    ? `,setparams=color_primaries=${tags.color_primaries}:color_trc=${tags.color_transfer}:colorspace=${tags.color_space}`
    : "";
  const encode = format === "webm"
    ? ["-enc_time_base:v", "1:1000", "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "4", "-crf", "12", "-b:v", "3M",
       "-g", "12", "-c:a", "libopus", "-b:a", "128k"]
    : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-g", "12",
       "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"];
  try {
    await createFfmpegRunner().run([
      "-nostdin", "-v", "error", "-n", "-protocol_whitelist", "file,pipe", "-i", input,
      "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
      "-vf", `scale=w='min(iw,${maxEdge})':h='min(ih,${maxEdge})':force_original_aspect_ratio=decrease:force_divisible_by=2${clock}${frameTags}`,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", ...encode, ...(needsRemux ? [] : metadata), encoded
    ], options.signal ? { signal: options.signal } : {});
    // libvpx can discard primaries and transfer on encode. Reuse packets
    // and set WebM container metadata without re-encoding either stream.
    if (needsRemux) {
      await createFfmpegRunner().run([
        "-nostdin", "-v", "error", "-n", "-protocol_whitelist", "file,pipe", "-i", encoded,
        "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", ...metadata, file
      ], options.signal ? { signal: options.signal } : {});
    }
    if (tags) await verifyColor(file, tags, false, options.signal);
    options.signal?.throwIfAborted();
    const bytes = (await stat(file)).size;
    if (!bytes) throw new Error("Empty proxy output.");
    await link(file, output);
    return { output, bytes, maxEdge };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function validateEdge(maxEdge: number) {
  if (!Number.isInteger(maxEdge) || maxEdge < 64 || maxEdge > 3840 || maxEdge % 2 !== 0) {
    throw new RangeError("maxEdge must be an even integer from 64 to 3840.");
  }
}

function probeProxy(file: string, signal?: AbortSignal): Promise<{ width: number; height: number }> {
  return new Promise((resolveProbe, reject) => {
    execFile(env.KAVIO_FFPROBE_PATH ?? "ffprobe", [
      "-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "v:0",
      "-show_entries", "stream=width,height", "-of", "csv=p=0", file
    ], { encoding: "utf8", timeout: 10000, ...(signal && {signal}) }, (error, stdout) => {
      if (error) return reject(error);
      const [width = 0, height = 0] = stdout.trim().split(",").map(Number);
      if (![width,height].every(value => Number.isSafeInteger(value) && value > 0)) {
        return reject(new Error("Cannot determine proxy dimensions."));
      }
      resolveProbe({width,height});
    });
  });
}

export interface VideoProxyLadderOptions {
  format?: ProxyFormat;
  inputColor?: ProxyInputColor;
  maxEdges?: readonly number[];
  signal?: AbortSignal;
}

/** Generate serially in a new directory. Readers use the manifest as the
 * completion marker. Relative URLs resolve beside the manifest. */
export async function createVideoProxyLadder(source: string, directory: string, options: VideoProxyLadderOptions = {}) {
  colorTags(options.inputColor);
  const format = options.format ?? "mp4";
  if (format !== "mp4" && format !== "webm") throw new Error("Choose mp4 or webm for proxy format.");
  const edges = options.maxEdges ?? [640, 960, 1280];
  if (!Array.isArray(edges) || edges.length < 1 || edges.length > 6 || new Set(edges).size !== edges.length) {
    throw new RangeError("Choose one to six distinct proxy edges.");
  }
  for (const edge of edges) validateEdge(edge);
  const output = resolve(directory);
  options.signal?.throwIfAborted();
  await mkdir(dirname(output), {recursive:true});
  await mkdir(output);
  const owned = new Set<string>();
  const variants: Array<{width:number; height:number; src:string; bytes:number; maxEdge:number}> = [];
  try {
    for (const maxEdge of [...edges].sort((a,b)=>a-b)) {
      options.signal?.throwIfAborted();
      const src = `proxy-${maxEdge}.${format}`;
      const path = join(output, src);
      const {bytes} = await createVideoProxy(source, path, {
        maxEdge, ...(options.inputColor && {inputColor:options.inputColor}), ...(options.signal && {signal:options.signal})
      });
      owned.add(path);
      const size = await probeProxy(path, options.signal);
      if (variants.some(item => item.width === size.width)) {
        await rm(path);
        owned.delete(path);
      } else {
        variants.push({...size,src,bytes,maxEdge});
      }
      // Neither source dimension reached the requested edge. Larger
      // variants would duplicate this copy because proxies never upscale.
      if (Math.max(size.width,size.height) < maxEdge - 1) break;
    }
    options.signal?.throwIfAborted();
    const manifest = join(output, "variants.json");
    const stage = await mkdtemp(join(output,".manifest-"));
    try {
      const file = join(stage,"variants.json");
      await writeFile(file, JSON.stringify(variants,null,2)+"\n");
      options.signal?.throwIfAborted();
      await link(file,manifest);
      owned.add(manifest);
    } finally {
      await rm(stage,{recursive:true,force:true});
    }
    return {output,manifest,variants};
  } catch (error) {
    await Promise.allSettled([...owned].map(file => rm(file,{force:true})));
    await rmdir(output).catch(()=>{}); // Leave unrelated files untouched.
    throw error;
  }
}
