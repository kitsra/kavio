import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env, kill, platform } from "node:process";
import { resolveFfmpegPath } from "./binaries.js";
import { renderError } from "./errors.js";
import { NATIVE_FILMCRAFT_REVISION, nativeLayerInputIndex, type NativeScene } from "./native-scene.js";

export type VideoDecoder = "software" | "software-prefetch" | "videotoolbox";
export type NativeCompositor = "cpu" | "metal" | "prefer-metal";

/** Static input contract. Only opening the codec session verifies local hardware. */
export const videoToolboxInputSupport = {
  platform: "darwin",
  upright: true,
  displayRotationDegrees: [0,90,180,270],
  reflectedDisplayMatrix: false,
  requiresMatchingConstantFrameRate: false,
  variableFrameRate: true,
  sampleSelection: "active-at-output-timestamp",
  fit: ["cover", "fill", "contain", "none"],
  reverse: true,
  standalone: {
    reverse: true,
    trimmedLoops: true,
    reverseWindowBytes: 128 * 1024 * 1024,
    codecs: ["h264", "hevc"],
    reorderedFrames: "bounded",
    maxExtraReorderSurfacesPerLayer: 3,
    reorderBudgetBytes: 96 * 1024 * 1024,
    hevc: { profile:"Main", bitDepth:8, chroma:"4:2:0", primaries:"bt709", matrix:"bt709", transfer:["bt709","iec61966-2-1"] }
  },
  sharedMetal: { reverse:false, trimmedLoops:true, loopRequiresExplicitZeroCopy:true, maxLoopFrames:120, loopCacheBytes:128*1024*1024, codecs:["h264","hevc"], reorderedFrames:"bounded" }
} as const;

/** Static Metal constraints. Actual availability is verified by the native helper. */
export function getCompositorError(value: unknown, scene: NativeScene): string | undefined {
  if (value === undefined || value === "cpu" || value === "prefer-metal") return;
  if (value !== "metal") return "Expected cpu, metal or prefer-metal as native compositor.";
  if (platform !== "darwin") return "Metal requires macOS.";
  if (scene.layers.length > 32) return "Metal supports at most 32 layers.";
  let slots = 0, bytes = 0;
  for (const layer of scene.layers) {
    let sigma = 0;
    for (const state of layer.states) {
      const blur = state.effects?.blur;
      if (blur === undefined) continue;
      if (!Number.isFinite(blur) || blur < 0 || blur > 48) return "Metal blur requires a radius between 0 and 48.";
      sigma = Math.max(sigma, Math.fround(blur));
    }
    if (sigma <= Math.fround(0.01)) continue;
    const pad = Math.ceil(Math.fround(sigma * 3));
    const pixels = (layer.width + 2*pad) * (layer.height + 2*pad);
    if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > 9_437_184)
      return "Metal blur exceeds the native scratch surface limit.";
    bytes += pixels * 16;
    if (++slots > 8 || bytes > 256*1024*1024) return "Metal blur exceeds 8 layers or 256 MiB of scratch textures.";
  }
  const layer = scene.layers.find(layer => layer.states.some(state => !metalStaticEffectsOnly(state.effects)));
  if (layer) return `Metal supports shape, image and procedural masks, color effects, transition washes, and inset/circle/diamond/diagonal reveals and clock/bars/grid/tile patterns; other layer or transition effects on layer "${layer.id}" require CPU compositing.`;
  return;
}

function metalStaticEffectsOnly(effects: NativeScene["layers"][number]["states"][number]["effects"]): boolean {
  if (effects === undefined) return true;
  const allowed = new Set(["blur", "blend", "mask", "wash", "grayscale", "brightness", "contrast", "saturate", "tint", "reveal", "revealShape", "revealPattern"]);
  if (!Object.keys(effects).every(key => allowed.has(key))) return false;
  if (effects.revealPattern !== undefined) {
    if (!["diagonal", "clock", "bars", "grid", "tiles"].includes(effects.revealPattern.kind)) return false;
    if (["bars", "grid", "tiles"].includes(effects.revealPattern.kind) && (effects.reveal !== undefined || effects.revealShape !== undefined)) return false;
  }
  if (effects.revealShape !== undefined && !["circle", "diamond"].includes(effects.revealShape.shape)) return false;
  return (
    effects.blur !== undefined
    || effects.blend !== undefined
    || effects.mask !== undefined
    || effects.wash !== undefined
    || effects.grayscale !== undefined
    || effects.brightness !== undefined
    || effects.contrast !== undefined
    || effects.saturate !== undefined
    || effects.tint !== undefined
    || effects.reveal !== undefined
    || effects.revealShape !== undefined
    || effects.revealPattern !== undefined
  );
}

export function getVideoDecoderError(decoder: unknown, mode: string, hasVideo: boolean, reverse = false, looped = false): string | undefined {
  if (decoder === undefined || decoder === "software") return;
  if (decoder === "software-prefetch") return mode === "native" && hasVideo ? undefined : "Software prefetch requires native mode and at least one video layer.";
  if (decoder !== "videotoolbox") return "Expected software, software-prefetch or videotoolbox as video decoder.";
  if (looped && env.KAVIO_ZERO_COPY === "1") return "Video loops with zero-copy require an explicit trimEndFrames and an interval of 1–120 frames.";
  if (reverse && env.KAVIO_ZERO_COPY === "1") return "Reverse playback requires buffered VideoToolbox decode. Explicit zero-copy video is unsupported.";
  if (platform !== "darwin") return "VideoToolbox decoding requires macOS.";
  if (mode !== "native" || !hasVideo) return "VideoToolbox decoding requires native mode and at least one video layer.";
  return;
}

/** Native decoder admission belongs beside the scene wire contract. This
 * keeps explicit hardware selection fail-closed before a child process starts. */
export function getNativeDecoderError(scene: NativeScene, decoder?: VideoDecoder): string | undefined {
  const hasVideo = scene.layers.some(layer => layer.content.kind === "video");
  const reverse = scene.layers.some(layer => layer.content.kind === "video" && layer.content.reverse_frames !== undefined);
  const unsupportedLoop = scene.layers.some(({content}) => content.kind === "video" && content.looped &&
    (content.trim_end_frames == null || content.trim_end_frames <= content.offset_frames ||
      content.trim_end_frames - content.offset_frames > videoToolboxInputSupport.sharedMetal.maxLoopFrames));
  const base = getVideoDecoderError(decoder, "native", hasVideo, reverse, unsupportedLoop);
  if (base) return base;
  if (decoder === "software-prefetch") return getPrefetchError(scene);
  return;
}

export function getPrefetchError(scene: NativeScene): string | undefined {
  let total = 0, spare = 0;
  for (const layer of scene.layers) {
    const bytes = layer.width * layer.height * 4;
    total += bytes;
    if (layer.content.kind === "video" && layer.content.reverse_frames === undefined && !layer.content.looped) spare += bytes;
  }
  if (!spare) return "Software prefetch requires at least one forward video layer.";
  if (total + spare > 256 * 1024 * 1024) return "Software prefetch exceeds the 256 MiB retained-surface limit.";
  return;
}

function nativeExitError(scene: NativeScene, code: number | null, stderr: string) {
  let detail: unknown;
  try { detail = JSON.parse(stderr.trim().split("\n").at(-1) ?? "{}")?.error; }
  catch { /* Older native helpers may report plain text. */ }
  if (typeof detail === "string") {
    const faceErrors = [
      "Native font selection does not exactly match the declared face: ",
      "Native font is not a supported SFNT font: ",
      "Native font must be a local TTF, OTF, TTC, or OTC file: ",
      "Native font exceeds the 32 MiB file limit: "
    ];
    const descriptorIndex = scene.layers.findIndex(layer=>layer.content.kind==="text" &&
      faceErrors.some(prefix=>detail===prefix+layer.id));
    if (descriptorIndex>=0) return renderError({code:"ASSET_UNSUPPORTED",stage:"render",
      path:`layers.${nativeLayerInputIndex(scene.layers[descriptorIndex]!,descriptorIndex)}.style.fontFamily`,
      message:detail, hint:"Choose a local TTF, OTF, TTC or OTC up to 32 MiB and match its internal family, weight and italic style."});
    const cluster = detail.startsWith("Native font fallback cannot split a grapheme in layer ");
    const heading = cluster ? "Native font fallback cannot split a grapheme in layer " : "Native glyph coverage error in layer ";
    const reason = cluster
      ? /^(?: caption sample [0-9]+)?; (?:declare one face covering|no declared face covers protected cluster beginning) U\+[0-9A-F]{4,6}$/
      : /^(?: caption sample [0-9]+)?: U\+[0-9A-F]{4,6} is not present /;
    const index = scene.layers.findIndex(layer => {
      const prefix = heading + layer.id;
      return layer.content.kind === "text" && detail.startsWith(prefix) && reason.test(detail.slice(prefix.length));
    });
    if (index >= 0) return renderError({code:"ASSET_UNSUPPORTED",stage:"render",
      path:`layers.${nativeLayerInputIndex(scene.layers[index]!,index)}.style.fontFamily`,message:detail,
      hint:cluster ? "Declare one local face covering the entire cluster, including its marks and joined characters."
        : "Select a local face covering this code point and declare its exact family, weight and style."});
  }
  return renderError({code:"RENDER_FRAME_FAILED",stage:"render",message:`Native renderer exited ${code}: ${stderr}`});
}

export interface NativeRenderStats {
  checkpoints?: { hits: number; misses: number; bytes: number; segmentFrames: number };
  /** Confirmed absolute half-open RGB frame window, when explicitly requested. */
  frameWindow?: [number,number];
  browserLayers?: string[];
  browserCaptureMs?: number;
  videoDecoder?: VideoDecoder;
  compositor?: "cpu" | "metal";
  /** Present only when native handed the encoded video to FFmpeg without RGB24 stdout. */
  transfer?: "shared-video";
  /** Confirmed decoder IOSurface → Metal → encoder IOSurface transfer. */
  zeroCopyVideo?: true;
  fallbackReason?: string;
  protocol: 2;
  filmcraftRevision: string;
  rasterizations: number;
  composites: number;
  /** Native launch to first complete RGB frame or first shared encoder handoff. */
  firstFrameMs: number;
  /** Sum of GPU command-buffer durations, excluding decode and encoding. */
  gpuMs?: number;
}
interface NativeChild {
  pid?: number;
  stdout: AsyncIterable<Uint8Array>;
  stderr: { on(event: "data", callback: (data: unknown) => void): void };
  on(event: "error", callback: (error: Error) => void): void;
  on(event: "close", callback: (code: number | null) => void): void;
  kill(signal?: string): void;
}
export interface NativeStreamOptions {
  scene: NativeScene;
  /** Render only this half-open interval while retaining absolute scene timing. */
  frameWindow?: readonly [number,number];
  decoder?: VideoDecoder;
  /** Only prefer-metal permits fallback to CPU. */
  compositor?: NativeCompositor;
  /** Request a silent VideoToolbox file instead of RGB24 stdout. */
  metalOutput?: string;
  metalCodec?: "h264" | "hevc";
  fps?: number;
  binary?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onChunk(bytes: Uint8Array): Promise<void>;
}

/** Node wraps out-of-range timer delays down to a single millisecond. */
export function isNativeTimeoutMs(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 2147483647;
}

export function resolveNativeBinary(binary?: string) {
  return binary ?? env.KAVIO_NATIVE_BINARY ?? decodeURIComponent(new URL("../../../native/target/release/kavio-native", import.meta.url).pathname);
}

/** One native process per composition. stdout is bounded by the downstream
 * queue/FFmpeg backpressure; only stderr's final 8 KiB is retained. */
export async function streamNativeFrames(options: NativeStreamOptions): Promise<{ openMs: number; native: NativeRenderStats }> {
  if (options.signal?.aborted) throw cancelled();
  if (options.timeoutMs !== undefined && !isNativeTimeoutMs(options.timeoutMs))
    throw renderError({code:"RENDER_FAILED",stage:"render",path:"timeoutMs",message:"Invalid native streaming timeout."});
  const window = options.frameWindow;
  if (window !== undefined && (!Array.isArray(window) || window.length !== 2 ||
      !Number.isSafeInteger(window[0]) || !Number.isSafeInteger(window[1]) || window[0] < 0 ||
      window[0] >= window[1] || window[1] > options.scene.frames || options.metalOutput !== undefined)) {
    throw renderError({code:"ASSET_UNSUPPORTED",stage:"render",path:"frameWindow",
      message:"Choose a non-empty [start, end) frame window inside the native scene for RGB output."});
  }
  const unsupported = getCompositorError(options.compositor, options.scene);
  if (unsupported) throw renderError({ code: "ASSET_UNSUPPORTED", stage: "render", path: "compositor", message: unsupported });
  const hasVideo = options.scene.layers.some(layer => layer.content.kind === "video");
  const invalid = getNativeDecoderError(options.scene, options.decoder);
  if (invalid) throw renderError({ code: "ASSET_UNSUPPORTED", stage: "render", path: "decoder", message: invalid });
  const requireDevice = hasVideo && options.decoder === "videotoolbox" && env.KAVIO_ZERO_COPY === "1";
  if (requireDevice && (!options.metalOutput || options.compositor === "cpu" || !options.compositor))
    throw renderError({code:"ASSET_UNSUPPORTED",stage:"render",path:"decoder",message:"Explicit zero-copy video requires shared Metal output."});
  const binary = resolveNativeBinary(options.binary);
  try { await stat(binary); } catch {
    throw renderError({ code: "BINARY_MISSING", stage: "render", message: `Kavio native renderer not found: ${binary}`, hint: "Build native/ with Cargo, or set KAVIO_NATIVE_BINARY to the compiled binary." });
  }
  const ffmpeg = await resolveFfmpegPath();
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-"));
  let child: NativeChild | undefined;
  let finished: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stderr = "";
  let interrupted: "abort" | "timeout" | undefined;
  const terminate = () => {
    if (platform !== "win32" && child?.pid !== undefined) {
      try { kill(-child.pid, "SIGKILL"); return; } catch { /* Already exited. */ }
    }
    child?.kill("SIGKILL");
  };
  const stop = () => { interrupted = "abort"; terminate(); };
  try {
    const scenePath = join(directory, "scene.json");
    await writeFile(scenePath, JSON.stringify(options.scene));
    if (options.signal?.aborted) throw cancelled();
    const start = performance.now();
    const metalArgs = options.metalOutput === undefined ? [] : ["--metal-output", options.metalOutput, "--fps", String(options.fps),
      ...(options.metalCodec === "hevc" ? ["--metal-codec", "hevc"] : [])];
    child = spawn(binary, ["--scene", scenePath, "--ffmpeg", ffmpeg,
      ...(window ? ["--start-frame", String(window[0]), "--end-frame", String(window[1])] : []),
      ...(options.decoder === "videotoolbox" ? ["--decoder", "videotoolbox"] : []),
      ...(options.compositor && options.compositor !== "cpu" ? ["--compositor", options.compositor] : []), ...metalArgs], {
        detached: platform !== "win32",
        ...(options.decoder === "software-prefetch" && { env: { ...env, KAVIO_SOFTWARE_PREFETCH: "1" } })
      }) as NativeChild;
    const process = child;
    finished = new Promise<void>((resolve, reject) => {
      process.on("error", error => reject(renderError({ code: "BINARY_INCOMPATIBLE", stage: "render", message: error.message })));
      process.on("close", code => code === 0 ? resolve() : reject(nativeExitError(options.scene,code,stderr)));
    });
    // The process may fail while a consumer is still draining stdout.
    void finished.catch(() => undefined);
    let firstFrameMs = 0;
    process.stderr.on("data", chunk => {
      const incoming = stderr + String(chunk);
      if (options.metalOutput !== undefined && !firstFrameMs &&
          /(?:^|\n)kavio-metal:first-frame-accepted\n/.test(incoming)) {
        firstFrameMs = performance.now() - start;
      }
      stderr = incoming.slice(-8192);
    });
    options.signal?.addEventListener("abort", stop, { once: true });
    if (options.signal?.aborted) stop();
    timer = setTimeout(() => { interrupted = "timeout"; terminate(); }, options.timeoutMs ?? 120_000);
    const expected = options.metalOutput === undefined ? options.scene.width * options.scene.height * 3 * (window ? window[1]-window[0] : options.scene.frames) : 0;
    let count = 0;
    let openMs = 0;
    const frameBytes = options.scene.width * options.scene.height * 3;
    for await (const chunk of process.stdout) {
      if (count === 0) openMs = performance.now() - start;
      if (count < frameBytes && count + chunk.byteLength >= frameBytes) firstFrameMs = performance.now() - start;
      count += chunk.byteLength;
      if (count > expected) throw renderError({ code: "RENDER_FRAME_FAILED", stage: "render", message: "Native renderer emitted more frame bytes than its scene specifies." });
      await options.onChunk(chunk);
    }
    await finished;
    if (count !== expected) throw renderError({ code: "RENDER_FRAME_FAILED", stage: "render", message: `Native renderer emitted ${count} bytes; expected ${expected}.` });
    const stats = JSON.parse(stderr.trim().split("\n").at(-1) ?? "{}") as { frameWindow?: unknown; videoDecoder?: string; softwarePrefetch?: boolean; compositor?: string; transfer?: string; zeroCopyVideo?: unknown; fallbackReason?: string; protocol?: number; filmcraftRevision?: string; rasterizations?: number; composites?: number };
    if (window && JSON.stringify(stats.frameWindow) !== JSON.stringify(window)) {
      throw renderError({code:"BINARY_INCOMPATIBLE",stage:"render",path:"frameWindow",message:"Native renderer did not confirm the requested frame range."});
    }
    if (stats.protocol !== 2 || stats.filmcraftRevision !== NATIVE_FILMCRAFT_REVISION || !Number.isInteger(stats.rasterizations) || !Number.isInteger(stats.composites)) throw renderError({ code: "BINARY_INCOMPATIBLE", stage: "render", message: "Native renderer returned incompatible statistics." });
    if (options.decoder === "software-prefetch" && (stats.videoDecoder !== "software" || stats.softwarePrefetch !== true)) {
      throw renderError({ code: "BINARY_INCOMPATIBLE", stage: "render", path: "decoder", message: "Native renderer did not confirm software prefetch." });
    }
    if (options.decoder === "videotoolbox" && stats.videoDecoder !== "videotoolbox") {
      throw renderError({ code: "BINARY_INCOMPATIBLE", stage: "render", path: "decoder", message: "Native renderer did not confirm VideoToolbox decoding." });
    }
    if (options.compositor === "metal" && stats.compositor !== "metal") {
      throw renderError({ code: "BINARY_INCOMPATIBLE", stage: "render", path: "compositor", message: "Native renderer did not confirm required Metal compositing." });
    }
    if (stats.compositor !== undefined && stats.compositor !== "cpu" && stats.compositor !== "metal") {
      throw renderError({ code: "BINARY_INCOMPATIBLE", stage: "render", message: "Native renderer returned an invalid compositor." });
    }
    if (requireDevice && stats.zeroCopyVideo !== true)
      throw renderError({code:"BINARY_INCOMPATIBLE",stage:"render",path:"decoder",message:"Native renderer did not confirm required zero-copy video."});
    if (stats.zeroCopyVideo !== undefined && (stats.zeroCopyVideo !== true || !hasVideo ||
        options.metalOutput === undefined || options.decoder !== "videotoolbox" ||
        stats.compositor !== "metal" || stats.transfer !== "shared-video")) {
      throw renderError({ code: "BINARY_INCOMPATIBLE", stage: "render", message: "Invalid native zero-copy video confirmation." });
    }
    if (stats.transfer !== undefined && stats.transfer !== "shared-video") {
      throw renderError({ code: "BINARY_INCOMPATIBLE", stage: "render", message: "Native renderer returned an invalid transfer mode." });
    }
    const metalTiming = stats.compositor === "metal"
      ? /(?:^|\n)\{"frames":(\d+),"gpuMs":(\d+\.\d+),"frameCopies":\d+\}\n/.exec(stderr) : null;
    const gpuMs = metalTiming && Number(metalTiming[1]) === (window ? window[1]-window[0] : options.scene.frames)
      ? Number(metalTiming[2]) : undefined;
    return { openMs, native: { ...(window && {frameWindow:[window[0],window[1]] as [number,number]}), ...(hasVideo && { videoDecoder: stats.softwarePrefetch === true ? "software-prefetch" : options.decoder ?? "software" }),
      ...(stats.compositor !== undefined && { compositor: stats.compositor }),
      ...(stats.transfer !== undefined && { transfer: stats.transfer }),
      ...(stats.zeroCopyVideo === true && { zeroCopyVideo: true as const }),
      ...(typeof stats.fallbackReason === "string" && { fallbackReason: stats.fallbackReason }),
      ...(gpuMs !== undefined && Number.isFinite(gpuMs) && { gpuMs }),
      firstFrameMs, protocol: 2, filmcraftRevision: NATIVE_FILMCRAFT_REVISION, rasterizations: stats.rasterizations!, composites: stats.composites! } };
  } catch (error) {
    if (interrupted === "abort") throw cancelled();
    if (interrupted === "timeout") throw renderError({ code: "RENDER_TIMEOUT", stage: "render", message: "Native rendering exceeded its time limit." });
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
    terminate();
    await finished?.catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
}
function cancelled() { return renderError({ code: "RENDER_CANCELLED", stage: "render", message: "Native rendering cancelled." }); }
