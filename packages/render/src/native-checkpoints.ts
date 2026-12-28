import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { resolveFfmpegPath } from "./binaries.js";
import { renderError } from "./errors.js";
import { NATIVE_PROTOCOL, NATIVE_FILMCRAFT_REVISION, type NativeScene } from "./native-scene.js";
import { isNativeTimeoutMs, streamNativeFrames } from "./native-stream.js";

export interface NativeCheckpointOptions {
  scene: NativeScene;
  binary: string;
  directory: string;
  /** A maximum. Each segment is also limited to 32 MiB of raw RGB. */
  segmentFrames?: number;
  /** Per-job upper bound before compression. Defaults to 512 MiB. */
  maxRawBytes?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onChunk(bytes: Uint8Array): Promise<void>;
  onSegment?(segment: { start: number; end: number; key: string; reused: boolean }): void;
}

export function nativeCheckpointError(mode: string | undefined, compositor: unknown, decoder: unknown,
    hybrid: boolean, format: string, rawBytes: number): string | undefined {
  if (mode !== "native" || (compositor ?? "cpu") !== "cpu" || (decoder ?? "software") !== "software" ||
      hybrid || format === "png" || rawBytes > 512 * 1024 * 1024) {
    return "Checkpoints require explicit native CPU, software decode, no hybrid planes, a sequence or video and at most 512 MiB of raw RGB.";
  }
  return undefined;
}

const segmentLimit = 32 * 1024 * 1024;
const hash = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw renderError({ code:"RENDER_CANCELLED", stage:"render", message:"Checkpoint render cancelled." });
}

async function digestFile(path: string, remaining: () => number) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    remaining();
    digest.update(chunk);
  }
  return digest.digest("hex");
}

// A retained state stays visible until superseded. Include the last sample
// before the boundary as well as changes inside the requested window.
function visibleSamples<T extends {frame:number}>(samples: T[], start: number, end: number) {
  let first = 0;
  while (first + 1 < samples.length && samples[first + 1]!.frame <= start) first++;
  let after = first;
  while (after < samples.length && samples[after]!.frame < end) after++;
  return samples.slice(first,after);
}

function rangeKey(scene: NativeScene, start: number, end: number, engine: string, digests: Map<string,string>) {
  const layers = scene.layers.filter(layer => layer.start < end && layer.end > start).map(layer => {
    const content = layer.content;
    const asset = content.kind === "image" || content.kind === "video" ? content.path : undefined;
    const states = visibleSamples(layer.states,start,end);
    const mattes = new Set<string>();
    for (const state of states) {
      const mask = state.effects?.mask;
      if (mask?.shape === "asset") mattes.add(mask.path);
    }
    return {
      ...layer, states,
      ...(mattes.size && {mattes:[...mattes].map(path => digests.get(path))}),
      content: content.kind === "text" && content.captions
        ? { ...content, captions: visibleSamples(content.captions,start,end) } : content,
      digest: asset && digests.get(asset)
    };
  });
  return hash(JSON.stringify({version:1,engine,start,end,scene:{...scene,layers}}));
}

// Each entry is one atomically published file. Its header authenticates the
// range key and decompressed bytes against accidental corruption.
async function restore(path: string, key: string, length: number) {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size < 129 || info.size > length + 65536) return;
    const entry = await readFile(path);
    const header = new TextDecoder().decode(entry.subarray(0,128));
    if (!header.startsWith(key)) return;
    const rgb = inflateRawSync(entry.subarray(128), { maxOutputLength:length });
    if (rgb.length === length && hash(rgb) === header.slice(64)) return rgb;
  } catch (error) {
    const code = (error as {code?:string}).code;
    if (code !== "ENOENT" && code !== "ERR_BUFFER_TOO_LARGE" && !code?.startsWith("Z_")) throw error;
  }
}

async function publish(directory: string, path: string, key: string, rgb: Uint8Array) {
  const temp = await mkdtemp(join(directory,".pending-"));
  try {
    const data = deflateRawSync(rgb,{level:1});
    const entry = new Uint8Array(128 + data.length);
    entry.set(new TextEncoder().encode(key + hash(rgb)));
    entry.set(data,128);
    const file = join(temp,"segment");
    await writeFile(file,entry);
    await rename(file,path);
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
}

/** Opt-in local CPU checkpoints. Output is always the full ordered RGB stream,
 * so downstream encoders can start fresh after a cancelled attempt. */
export async function streamCheckpointedNativeFrames(options: NativeCheckpointOptions) {
  const {scene, binary, directory, signal} = options;
  const started = performance.now();
  if (options.timeoutMs !== undefined && !isNativeTimeoutMs(options.timeoutMs))
    throw renderError({code:"RENDER_FAILED",stage:"render",path:"timeoutMs",message:"Invalid checkpoint timeout."});
  const timeout = () => renderError({code:"RENDER_TIMEOUT",stage:"render",message:"Native checkpoint render exceeded its deadline."});
  function remaining() {
    check(signal);
    const ms = Math.floor((options.timeoutMs ?? 120000) - (performance.now() - started));
    if (ms < 1) throw timeout();
    return ms;
  }
  let rasterizations = 0, composites = 0, firstFrameMs = 0;
  check(signal);
  const bytes = scene.width * scene.height * 3;
  const total = bytes * scene.frames;
  const budget = options.maxRawBytes ?? 512 * 1024 * 1024;
  const requested = options.segmentFrames ?? 120;
  if (![scene.width, scene.height, scene.frames, bytes, total, budget, requested].every(n => Number.isSafeInteger(n) && n > 0)
      || bytes > segmentLimit || total > budget) {
    throw renderError({code:"ASSET_UNSUPPORTED",stage:"render",path:"maxRawBytes",message:"Invalid checkpoint dimensions, segment length or raw RGB budget."});
  }
  const stride = Math.min(requested, Math.floor(segmentLimit / bytes));
  const ffmpeg = await resolveFfmpegPath();
  const paths = new Set([binary,ffmpeg]);
  const fonts = new Set<string>();
  for (const {content,states} of scene.layers) {
    for (const state of states) {
      const mask = state.effects?.mask;
      if (mask?.shape === "asset") paths.add(mask.path);
    }
    if (content.kind === "video" || content.kind === "image") paths.add(content.path);
    if (content.kind === "text") {
      for (const {font_path} of [content,...(content.font_fallbacks ?? [])]) {
        if (font_path) { fonts.add(font_path); paths.add(font_path); }
      }
    }
  }
  const digests = new Map<string,string>();
  for (const path of paths) digests.set(path,await digestFile(path,remaining));
  // Registration is process-wide. Even a face used later can affect selection.
  const engine = hash(JSON.stringify([...digests].filter(([path]) => fonts.has(path) || path === binary || path === ffmpeg)));
  await mkdir(directory,{recursive:true});
  let hits = 0, misses = 0;
  for (let start=0; start<scene.frames; start+=stride) {
    check(signal);
    const end = Math.min(scene.frames,start+stride);
    const length = bytes * (end-start);
    const key = rangeKey(scene,start,end,engine,digests);
    const path = join(directory,key+".rgbz");
    let rgb = await restore(path,key,length);
    const reused = rgb !== undefined;
    if (rgb) hits++;
    else {
      const buffer = new Uint8Array(length);
      let offset = 0;
      const rendered = await streamNativeFrames({scene,binary,frameWindow:[start,end],compositor:"cpu",decoder:"software",
        ...(signal && {signal}), timeoutMs:remaining(),
        async onChunk(chunk) { buffer.set(chunk,offset); offset += chunk.length; }});
      check(signal);
      rasterizations += rendered.native.rasterizations;
      composites += rendered.native.composites;
      await publish(directory,path,key,buffer);
      rgb = buffer;
      misses++;
    }
    check(signal);
    remaining();
    if (start === 0) firstFrameMs = performance.now() - started;
    // A cached range never starts a native child. Enforce the same deadline
    // while waiting for a stalled sink, even on the last fully cached chunk.
    let rejectAbort: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = remaining();
    try {
      const interrupted = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeout()), wait);
        rejectAbort = () => reject(renderError({code:"RENDER_CANCELLED",stage:"render",message:"Checkpoint render cancelled."}));
        signal?.addEventListener("abort", rejectAbort, {once:true});
      });
      await Promise.race([options.onChunk(rgb), interrupted]);
      remaining();
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (rejectAbort) signal?.removeEventListener("abort", rejectAbort);
    }
    options.onSegment?.({start,end,key,reused});
  }
  check(signal);
  const checkpoints = { hits, misses, bytes:total, segmentFrames:stride };
  return { ...checkpoints, openMs:0, native: {
    protocol:NATIVE_PROTOCOL as typeof NATIVE_PROTOCOL, filmcraftRevision:NATIVE_FILMCRAFT_REVISION, compositor:"cpu" as const,
    ...(misses > 0 && scene.layers.some(layer => layer.content.kind === "video") && {videoDecoder:"software" as const}),
    rasterizations, composites, firstFrameMs, checkpoints
  } };
}
