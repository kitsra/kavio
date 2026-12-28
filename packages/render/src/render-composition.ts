import { resolveCaptionFiles } from "./caption-files.js";
import { captureGraphicsStack, graphicsStack, type planBrowserGraphics } from "./graphics-stack.js";
import { env } from "node:process";
import { planStaticHybrid, captureStaticHybrid } from "./hybrid.js";
import { captionCache } from "./caption-cache.js";
import { selectRenderBackend } from "./backend.js";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyExportPreset, collectCompositionResourceLimitInputs, collectResourceLimitViolations, resolveDocumentProps } from "@kitsra/kavio-core";
import {
  extensionForFormat,
  validateComposition,
  type KavioDocument,
  type KavioError,
  type KavioExportPreset
} from "@kitsra/kavio-schema";
import {
  captureFrames,
  createRenderMetadata,
  type BrowserDriver,
  type RenderChecksum,
  type RenderOutputMetadata
} from "@kitsra/kavio-render-worker";
import { assembleDirectRenderCommand, assembleRenderCommand } from "./assemble-command.js";
import { createFfmpegRunner, type FfmpegRunner } from "./ffmpeg-runner.js";
import { createFrameByteQueue } from "./frame-stream.js";
import { isRenderError, renderError } from "./errors.js";
import { PlaywrightDriver } from "./playwright-driver.js";
import { defaultVideoCodec, getHardwareEncoderSupport, isRenderEncoder, type RenderEncoder, withEffectiveCodecs } from "./encoding.js";
import { compileNativeScene } from "./native-scene.js";
import { nativeCheckpointError, streamCheckpointedNativeFrames } from "./native-checkpoints.js";
import { isNativeTimeoutMs, resolveNativeBinary, streamNativeFrames, getCompositorError, getNativeDecoderError, getVideoDecoderError, type NativeCompositor, type VideoDecoder, type NativeRenderStats } from "./native-stream.js";

export type RenderCompositionMode = "auto" | "browser-overlay" | "ffmpeg-direct" | "native";
export type ResolvedRenderCompositionMode = Exclude<RenderCompositionMode, "auto">;

export interface RenderCompositionOptions {
  preset: string | import("@kitsra/kavio-schema").KavioExportPreset;
  propValues?: Record<string, unknown>;
  outDir?: string;
  subtitleRoot?: string;
  outputName?: string;
  /**
   * "auto" selects FFmpeg-direct for eligible video compositions and falls
   * back to browser-overlay. Explicit FFmpeg-direct rejects unsupported views.
   */
  renderMode?: RenderCompositionMode;
  /** Explicit video encoder implementation. Defaults to portable software encoding. */
  encoder?: RenderEncoder;
  decoder?: VideoDecoder;
  /** Opt into capturing unsupported static graphic planes once in Chromium. */
  hybridStatic?: boolean;
  nativeCheckpoints?: boolean;
  /** Experimental native compositor. Defaults to cpu unless KAVIO_COMPOSITOR=metal. */
  compositor?: NativeCompositor;
  /** Explicit executable override; defaults to KAVIO_NATIVE_BINARY or a local release build. */
  nativeBinary?: string;
  /** Native generation deadline. Defaults to 120 seconds. */
  nativeTimeoutMs?: number;
  /**
   * Concurrent capture pages for browser-overlay renders. Defaults to
   * min(4, cores - 1). Deterministic: output bytes match serial capture.
   */
  captureParallelism?: number;
  /** Reuse unchanged inline caption overlays on FFmpeg video planes. */
  reuseCaptionFrames?: boolean;
  driver?: BrowserDriver;
  ffmpegRunner?: FfmpegRunner;
  signal?: AbortSignal;
  continueOnFrameError?: boolean;
  ffmpegVersion?: string;
  chromiumRevision?: string;
}

export { isNativeTimeoutMs } from "./native-stream.js";

export interface RenderStageTimings {
  /** Requested mode, including auto when used. */
  requestedRenderMode: RenderCompositionMode;
  /** Explanation shared with the SDK selector and MCP plan_render. */
  backendReason?: string;
  /** Renderer actually used for this export. */
  renderMode: ResolvedRenderCompositionMode;
  /** Browser capture or native frame generation wall time; absent for ffmpeg-direct renders. */
  captureMs?: number;
  /** Driver open wall time (browser launch + harness ready) within captureMs. */
  browserOpenMs?: number;
  /** Chromium processes launched during this render; zero means a batch session reused them. */
  browserLaunches?: number;
  browserPlanes?: ReturnType<typeof planBrowserGraphics>;
  /** Summed per-frame seek/evaluate time, when the driver reports it. */
  captureEvaluateMs?: number;
  /** Summed per-frame screenshot time, when the driver reports it. */
  captureScreenshotMs?: number;
  reusedCaptionFrames?: number;
  /** FFmpeg encode wall time. */
  encodeMs: number;
  /** Output checksum wall time. */
  checksumMs: number;
  /** Full renderComposition wall time, including validation and cleanup. */
  totalMs: number;
}

export type RenderCompositionResult =
  | { ok: true; outputPath: string; outputPattern?: string; metadata: RenderOutputMetadata; timings: RenderStageTimings; native?: NativeRenderStats }
  | { ok: false; errors: KavioError[] };

/** End-to-end render for one (composition × export): props → view → validate → capture → encode. */
export async function renderComposition(
  doc: KavioDocument,
  options: RenderCompositionOptions
): Promise<RenderCompositionResult> {
  const totalStart = performance.now();
  let metalDirectory: string | undefined;
  let hybridDirectory: string | undefined;
  let detachAbort: (() => void) | undefined;
  if (options.captureParallelism !== undefined && (!Number.isInteger(options.captureParallelism) || options.captureParallelism < 1)) {
    return {
      ok: false,
      errors: [
        renderError({
          code: "RENDER_FAILED",
          stage: "render",
          path: "captureParallelism",
          message: "captureParallelism must be a positive integer."
        })
      ]
    };
  }

  // resolveDocumentProps merges declared prop defaults before substitution.
  const resolution = resolveDocumentProps(doc, options.propValues ?? {});
  if (!resolution.ok) {
    return { ok: false, errors: resolution.errors };
  }

  let view: KavioDocument;
  try {
    view = applyExportPreset(resolution.value, options.preset);
  } catch (error) {
    return { ok: false, errors: [toKavioError(error)] };
  }

  const preset = view.exports[0];
  if (preset === undefined) {
    return {
      ok: false,
      errors: [renderError({ code: "RENDER_FAILED", stage: "render", message: "No export preset resolved for render." })]
    };
  }

  const validation = validateComposition(view);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors };
  }

  try {
    view = await resolveCaptionFiles(view, options.subtitleRoot);
  } catch (error) {
    return {ok:false, errors:[toKavioError(error)]};
  }

  const violations = collectResourceLimitViolations(collectCompositionResourceLimitInputs(view));
  if (violations.length > 0) {
    return { ok: false, errors: violations };
  }

  const renderabilityError = validateRenderablePreset(preset, view.composition.background);
  if (renderabilityError !== null) {
    return { ok: false, errors: [renderabilityError] };
  }

  const pngSequence = preset.format === "png-sequence";
  if (pngSequence && options.continueOnFrameError === true) {
    return {
      ok: false,
      errors: [
        renderError({
          code: "RENDER_FAILED",
          stage: "render",
          path: "continueOnFrameError",
          message: "png-sequence exports require every frame and do not support continueOnFrameError.",
          hint: "Remove continueOnFrameError so a missing frame fails and cleans up the incomplete sequence."
        })
      ]
    };
  }
  const requestedOutputName = options.outputName ?? `${preset.name}.${extensionForFormat(preset.format)}`;
  const sequenceOutput = pngSequence ? resolvePngSequenceOutputName(requestedOutputName) : null;
  if (sequenceOutput !== null && !sequenceOutput.ok) {
    return { ok: false, errors: [sequenceOutput.error] };
  }
  const outputName = sequenceOutput?.name ?? requestedOutputName;
  const outputPath = options.outDir === undefined ? outputName : join(options.outDir, outputName);
  const stillImage = preset.format === "png";
  const imageOutput = stillImage || pngSequence;
  const encoder = options.encoder ?? "software";
  if (!isRenderEncoder(encoder)) {
    return {
      ok: false,
      errors: [renderError({
        code: "RENDER_FAILED",
        stage: "render",
        path: "encoder",
        message: `Unknown Kavio video encoder: ${String(encoder)}.`,
        hint: "Use software or videotoolbox."
      })]
    };
  }
  if (encoder === "videotoolbox") {
    if (imageOutput || preset.format === "gif") {
      return {
        ok: false,
        errors: [renderError({
          code: "RENDER_FAILED",
          stage: "render",
          path: "encoder",
          message: "--encoder videotoolbox requires an MP4 or MOV video export.",
          hint: "Use a software encoder for PNG, PNG sequence, or GIF exports."
        })]
      };
    }
    const support = getHardwareEncoderSupport(encoder, preset.codec ?? defaultVideoCodec(preset.format));
    if (!support.ok) {
      return { ok: false, errors: [renderError({ code: "RENDER_FAILED", stage: "render", path: "encoder", message: support.reason })] };
    }
  }
  const metadataPreset = imageOutput ? preset : withEffectiveCodecs(preset);
  const requestedRenderMode = options.renderMode ?? "browser-overlay";
  const customCapture = options.driver !== undefined &&
    (!(options.driver instanceof PlaywrightDriver) || !options.driver.usesKavioRenderHarness);
  const { renderMode, reason: backendReason } = requestedRenderMode === "auto" && customCapture &&
    (imageOutput || options.driver instanceof PlaywrightDriver)
    ? { renderMode: "browser-overlay" as const, reason: "The custom capture driver supplies the composition frames." }
    : selectRenderBackend(view, requestedRenderMode, Boolean(options.nativeBinary ?? env.KAVIO_NATIVE_BINARY), options.decoder);

  const captureOnly = imageOutput && renderMode === "browser-overlay" && !view.layers.some(layer => layer.type === "video");
  let partialSequence: string | undefined;
  try {
    if (!["browser-overlay", "ffmpeg-direct", "native"].includes(renderMode)) {
      throw renderError({ code: "RENDER_FAILED", stage: "render", message: `Unknown render mode: ${renderMode}` });
    }
    const decoderError = getVideoDecoderError(options.decoder, renderMode, view.layers.some(layer => layer.type === "video"), view.layers.some(layer => layer.type === "video" && layer.reverse));
    if (decoderError) throw renderError({ code: "ASSET_UNSUPPORTED", stage: "render", path: "decoder", message: decoderError });
    if (renderMode === "native" && options.nativeTimeoutMs !== undefined &&
        !isNativeTimeoutMs(options.nativeTimeoutMs)) {
      throw renderError({ code: "RENDER_FAILED", stage: "render", path: "nativeTimeoutMs", message: "Expected a positive timeout in milliseconds up to 2147483647." });
    }
    if (options.compositor !== undefined && renderMode !== "native") {
      throw renderError({ code: "ASSET_UNSUPPORTED", stage: "render", path: "compositor", message: "Compositor selection requires native rendering." });
    }
    const compositor = options.compositor ?? (renderMode === "native" ? env.KAVIO_COMPOSITOR : undefined) ?? "cpu";
    if (compositor !== "cpu" && compositor !== "metal" && compositor !== "prefer-metal") {
      throw renderError({ code: "RENDER_FAILED", stage: "render", path: "compositor", message: "Expected cpu, metal or prefer-metal as native compositor." });
    }
    if (options.hybridStatic && (requestedRenderMode !== "native" ||
        (options.driver && (!(options.driver instanceof PlaywrightDriver) || !options.driver.usesKavioRenderHarness))))
      throw renderError({ code:"ASSET_UNSUPPORTED",stage:"render",path:"hybridStatic",message:"Static hybrid capture requires explicit native mode and the built-in Kavio stage." });
    if (options.nativeCheckpoints) {
      const problem = nativeCheckpointError(requestedRenderMode, compositor, options.decoder,
        Boolean(options.hybridStatic), preset.format, view.composition.durationFrames * preset.width * preset.height * 3);
      if (problem) throw renderError({code:"ASSET_UNSUPPORTED",stage:"render",path:"nativeCheckpoints",message:problem});
    }
    const hybrid = options.hybridStatic ? planStaticHybrid(view) : undefined;
    const nativeScene = hybrid?.scene ?? (renderMode === "native" ? compileNativeScene(view) : undefined);
    let hybridCapture: Awaited<ReturnType<typeof captureStaticHybrid>> | undefined;
    if (nativeScene) {
      const sceneDecoderError = getNativeDecoderError(nativeScene, options.decoder);
      if (sceneDecoderError) throw renderError({ code: "ASSET_UNSUPPORTED", stage: "render", path: "decoder", message: sceneDecoderError });
      const outputError = getZeroCopyOutputError(options.decoder, compositor, preset, encoder, preset.fps ?? view.composition.fps, nativeScene);
      if (outputError) throw renderError({code:"ASSET_UNSUPPORTED",stage:"render",path:"decoder",message:outputError});
      const problem = getCompositorError(compositor, nativeScene);
      if (problem) throw renderError({ code: "ASSET_UNSUPPORTED", stage: "render", path: "compositor", message: problem });
    }
    let nativeStats: NativeRenderStats | undefined;
    let captureMs: number | undefined;
    let browserOpenMs: number | undefined;
    let browserLaunches: number | undefined;
    let browserPlanes: ReturnType<typeof planBrowserGraphics> | undefined;
    let captureEvaluateMs: number | undefined;
    let captureScreenshotMs: number | undefined;
    let reusedCaptionFrames: number | undefined;
    let encodeMs = 0;

    await mkdir(dirname(outputPath), { recursive: true });
    const ffmpegRunner = options.ffmpegRunner ?? createFfmpegRunner();
    let browserDriver: BrowserDriver | undefined;
    let sequenceChecksum: RenderChecksum | undefined;
    let outputPattern: string | undefined;

    if (stillImage && captureOnly) {
      // Still images bypass ffmpeg entirely: capture one frame and write the
      // PNG bytes. The stage paints the effective background in-browser, so
      // opaque and transparent exports both match the preview exactly.
      browserDriver = options.driver ?? new PlaywrightDriver();
      const launchesBefore = browserLaunchCountOf(browserDriver);
      const captureStart = performance.now();
      const captureResult = await captureFrames({
        driver: browserDriver,
        composition: withStillImageBackground(view, preset),
        startFrame: preset.frame ?? 0,
        frameCount: 1,
        retainCaptures: true
      });
      captureMs = performance.now() - captureStart;
      browserOpenMs = captureResult.openMs;
      browserLaunches = browserLaunchDelta(browserDriver, launchesBefore);
      captureEvaluateMs = captureResult.evaluateMs;
      captureScreenshotMs = captureResult.screenshotMs;
      const bytes = captureResult.captures[0]?.bytes;
      if (bytes === undefined) {
        throw renderError({
          code: "RENDER_FRAME_FAILED",
          stage: "render",
          message: `Still-image capture produced no frame for "${preset.name}".`
        });
      }
      await writeFile(outputPath, bytes);
    } else if (pngSequence && captureOnly) {
      await createPngSequenceDirectory(outputPath);
      browserDriver = options.driver ?? new PlaywrightDriver();
      const launchesBefore = browserLaunchCountOf(browserDriver);
      const hash = createHash("sha256");
      let bytes = 0;
      outputPattern = join(outputPath, "frame-%05d.png");
      const captureStart = performance.now();
      try {
        const captureResult = await captureFrames({
          driver: browserDriver,
          composition: withStillImageBackground(view, preset),
          parallelism: options.captureParallelism ?? defaultCaptureParallelism(),
          continueOnFrameError: options.continueOnFrameError === true,
          onFrame: async (capture) => {
            hash.update(capture.bytes);
            bytes += capture.bytes.byteLength;
            await writeFile(join(outputPath, pngSequenceFrameName(capture.frame)), capture.bytes);
          }
        });
        captureMs = performance.now() - captureStart;
        browserOpenMs = captureResult.openMs;
        browserLaunches = browserLaunchDelta(browserDriver, launchesBefore);
        captureEvaluateMs = captureResult.evaluateMs;
        captureScreenshotMs = captureResult.screenshotMs;
        sequenceChecksum = { algorithm: "sha256", value: hash.digest("hex"), bytes };
      } catch (error) {
        await rm(outputPath, { recursive: true, force: true });
        throw error;
      }
    } else if (renderMode === "ffmpeg-direct") {
      const args = assembleDirectRenderCommand({ view, preset, outputPath, encoder });
      const encodeStart = performance.now();
      await ffmpegRunner.run(args, options.signal === undefined ? {} : { signal: options.signal });
      encodeMs = performance.now() - encodeStart;
    } else {
      // Overlay frames stream straight into ffmpeg stdin so capture and encode
      // overlap; the bounded queue applies backpressure instead of buffering
      // the render or round-tripping PNG files through a temp directory.
      browserDriver = nativeScene === undefined ? options.driver ?? new PlaywrightDriver() : undefined;
      const captureDriver = browserDriver;
      const flattenedBrowserFrames = captureDriver !== undefined && canFlattenBrowserFrames(captureDriver, view, preset);
      const captureView = flattenedBrowserFrames ? withStillImageBackground(view, preset) : view;
      const launchesBefore = captureDriver && browserLaunchCountOf(captureDriver);
      const frames = createFrameByteQueue();
      const nativeAbort = new AbortController();
      const abortNative = () => nativeAbort.abort();
      options.signal?.addEventListener("abort", abortNative, { once: true });
      detachAbort = () => options.signal?.removeEventListener("abort", abortNative);
      if (options.signal?.aborted) abortNative();
      const captureStart = performance.now();
      const nativeDeadline = captureStart + (options.nativeTimeoutMs ?? 120_000);
      const remainingNativeTimeout = (): number => {
        const remaining = Math.floor(nativeDeadline - performance.now());
        if (remaining < 1) throw renderError({ code: "RENDER_TIMEOUT", stage: "render", message: "Native rendering exceeded its time limit." });
        return remaining;
      };

      if (hybrid?.planes.length) {
        hybridDirectory = await mkdtemp(join(tmpdir(),"kavio-hybrid-"));
        hybridCapture = await captureStaticHybrid(view, hybrid, hybridDirectory, remainingNativeTimeout(), options.signal);
        browserLaunches = hybridCapture.launches;
      }
      let metalVideoPath: string | undefined;
      let metalStats: NativeRenderStats | undefined;
      let metalFallbackReason: string | undefined;
      if (nativeScene !== undefined && canUseMetalTransfer(compositor, preset, encoder, preset.fps ?? view.composition.fps, nativeScene)) {
        metalDirectory = await mkdtemp(join(tmpdir(), "kavio-native-metal-"));
        const candidate = join(metalDirectory, "video.mp4");
        try {
          const metalTimeout = remainingNativeTimeout();
          const result = await streamNativeFrames({ scene: nativeScene, signal: nativeAbort.signal, compositor: "metal",
            ...(options.decoder === undefined ? {} : { decoder: options.decoder }), metalOutput: candidate,
            ...(preset.codec === "hevc" ? { metalCodec: "hevc" as const } : {}), fps: preset.fps ?? view.composition.fps,
            timeoutMs: metalTimeout,
            ...(options.nativeBinary === undefined ? {} : { binary: options.nativeBinary }), onChunk: async () => {} });
          metalStats = result.native;
          if (result.native.compositor === "metal" && result.native.transfer === "shared-video") {
            const output = await stat(candidate);
            if (!output.isFile() || output.size === 0) throw renderError({ code: "RENDER_FRAME_FAILED", stage: "render", message: "Native Metal transfer produced no video output." });
            metalVideoPath = candidate;
          } else {
            metalFallbackReason = result.native.fallbackReason ?? "Native Metal shared-video transfer was unavailable.";
          }
        } catch (error) {
          if (isRenderError(error) && (error.code === "RENDER_CANCELLED" || error.code === "RENDER_TIMEOUT" || error.path.endsWith(".style.fontFamily"))) {
            throw error;
          }
          if (options.decoder === "videotoolbox" && env.KAVIO_ZERO_COPY === "1") throw error;
          // The RGB path below remains the authoritative fallback when shared-surface setup fails.
          metalFallbackReason = metalFallbackReason ?? "Native Metal shared-video transfer failed.";
        }
      }
      if (pngSequence) {
        await createPngSequenceDirectory(outputPath);
        partialSequence = outputPath;
        outputPattern = join(outputPath, "frame-%05d.png");
      }
      const planes = captureDriver && !customCapture ? graphicsStack(view) : [];
      if (planes.length && options.continueOnFrameError) throw renderError({code:"ASSET_UNSUPPORTED",stage:"render",
        path:"continueOnFrameError",message:"Interleaved capture requires all graphics planes on every frame."});
      const args = assembleRenderCommand({ view, preset, singleOverlay:customCapture, outputPath: pngSequence ? join(outputPath.replaceAll("%", "%%"), "frame-%05d.png") : outputPath, flattenedBrowserFrames, encoder,
        ...(nativeScene && metalVideoPath === undefined && { frameFormat: "rgb24" as const }),
        ...(metalVideoPath !== undefined && { preencodedVideoPath: metalVideoPath }) });

      // captureFrames manages browser-context cleanup (open → capture → close).
      let producer: Promise<{ openMs: number; evaluateMs?: number; screenshotMs?: number; native?: NativeRenderStats }>;
      if (metalVideoPath !== undefined) {
        producer = Promise.resolve({ openMs: 0, native: metalStats! });
      } else if (nativeScene !== undefined && options.nativeCheckpoints) {
        producer = streamCheckpointedNativeFrames({ scene:nativeScene, signal:nativeAbort.signal,
          directory:join(options.outDir ?? ".", ".kavio-checkpoints"), binary:resolveNativeBinary(options.nativeBinary),
          timeoutMs:remainingNativeTimeout(), onChunk:bytes => frames.push(bytes) });
      } else if (nativeScene !== undefined) {
        const rgbTimeout = remainingNativeTimeout();
        producer = streamNativeFrames({ scene: nativeScene, signal: nativeAbort.signal,
          ...(compositor !== "cpu" ? { compositor } : {}),
          ...(options.decoder === undefined ? {} : { decoder: options.decoder }),
          ...(stillImage && {frameWindow:[preset.frame ?? 0,(preset.frame ?? 0)+1] as const}),
          timeoutMs: rgbTimeout,
          ...(options.nativeBinary === undefined ? {} : { binary: options.nativeBinary }),
          onChunk: bytes => frames.push(bytes) });
      } else if (planes.length && captureDriver instanceof PlaywrightDriver) {
        browserPlanes = planes.map(({beforeVideo,layers})=>({beforeVideo,layerIds:layers.map(layer=>layer.id)}));
        producer = captureGraphicsStack(captureDriver,view,planes,bytes=>frames.push(bytes),nativeAbort.signal);
      } else {
        const reuse = options.reuseCaptionFrames !== false && !options.continueOnFrameError &&
          captureDriver instanceof PlaywrightDriver && captureDriver.constructor === PlaywrightDriver &&
          captureDriver.usesKavioRenderHarness && !flattenedBrowserFrames
          ? captionCache(captureDriver,captureView) : undefined;
        producer = captureFrames({
          driver: reuse?.driver ?? captureDriver!,
          composition: captureView,
          ...(stillImage && {startFrame:preset.frame ?? 0,frameCount:1}),
          parallelism: options.captureParallelism ?? defaultCaptureParallelism(),
          continueOnFrameError: options.continueOnFrameError === true,
          onFrame: async (capture) => { reusedCaptionFrames = reuse?.stats.reused; await frames.push(capture.bytes); }
        });
      }
      const capturePromise = producer.then(
        (captureResult) => {
          captureMs = performance.now() - captureStart;
          if (captureDriver) {
            browserOpenMs = captureResult.openMs;
            browserLaunches = browserLaunchDelta(captureDriver, launchesBefore);
          }
          nativeStats = captureResult.native === undefined ? undefined : {
            ...captureResult.native,
            ...(hybridCapture && hybrid && { browserLayers:hybrid.planes.map(layer=>layer.id), browserCaptureMs:hybridCapture.ms }),
            ...(metalFallbackReason === undefined || captureResult.native.fallbackReason ? {} : { fallbackReason: metalFallbackReason })
          };
          captureEvaluateMs = captureResult.evaluateMs;
          captureScreenshotMs = captureResult.screenshotMs;
          frames.end();
        },
        (error: unknown) => {
          frames.fail(error);
          throw error;
        }
      );

      const encodeStart = performance.now();
      const ffmpegPromise = Promise.resolve()
        .then(() => ffmpegRunner.run(args, metalVideoPath === undefined
          ? (options.signal === undefined ? { stdin: frames } : { stdin: frames, signal: options.signal })
          : (options.signal === undefined ? {} : { signal: options.signal })))
        .then(
          (result) => {
            encodeMs = performance.now() - encodeStart;
            return result;
          },
          (error: unknown) => {
            // Stop capture instead of letting it fill the queue for a dead consumer.
            frames.fail(error);
            nativeAbort.abort();
            throw error;
          }
        );

      const [captureSettled, ffmpegSettled] = await Promise.allSettled([capturePromise, ffmpegPromise]);
      // A genuine capture failure poisons the queue and surfaces through the
      // ffmpeg rejection too, so prefer the ffmpeg outcome, then capture.
      if (ffmpegSettled.status === "rejected") {
        throw ffmpegSettled.reason;
      }
      if (captureSettled.status === "rejected") {
        throw captureSettled.reason;
      }
    }

    const checksumStart = performance.now();
    if (pngSequence && !captureOnly) {
      // Preserve the established sequence digest (encoded PNG bytes in frame
      // order). Stream each file and require every expected frame to exist.
      const hash = createHash("sha256");
      let bytes = 0;
      for (let frame=0;frame<view.composition.durationFrames;frame++) {
        const before = bytes;
        for await (const chunk of createReadStream(join(outputPath,pngSequenceFrameName(frame)),{highWaterMark:1024*1024})) {
          hash.update(chunk);
          bytes += chunk.byteLength;
        }
        if (bytes === before) throw renderError({code:"RENDER_FRAME_FAILED",stage:"render",message:`Empty PNG frame ${frame}.`});
      }
      sequenceChecksum = {algorithm:"sha256",value:hash.digest("hex"),bytes};
    }
    const checksum = sequenceChecksum ?? await sha256File(outputPath);
    const checksumMs = performance.now() - checksumStart;

    const metadata = createRenderMetadata({
      composition: view.composition,
      preset: metadataPreset,
      outputName,
      outputPath,
      checksums: checksum,
      ffmpegVersion: options.ffmpegVersion ?? (captureOnly ? "not-used" : "ffmpeg-static"),
      chromiumRevision: options.chromiumRevision ?? hybridCapture?.revision ?? (renderMode !== "browser-overlay" ? "not-used" : chromiumRevisionOf(browserDriver))
    });

    const timings: RenderStageTimings = {
      requestedRenderMode,
      backendReason,
      renderMode,
      ...(captureMs !== undefined && { captureMs }),
      ...(browserPlanes && { browserPlanes }),
      ...(browserOpenMs !== undefined && { browserOpenMs }),
      ...(browserLaunches !== undefined && { browserLaunches }),
      ...(captureEvaluateMs !== undefined && { captureEvaluateMs }),
      ...(reusedCaptionFrames !== undefined && { reusedCaptionFrames }),
      ...(captureScreenshotMs !== undefined && { captureScreenshotMs }),
      encodeMs,
      checksumMs,
      totalMs: performance.now() - totalStart
    };
    if (nativeStats) metadata.tools.native = { protocol: nativeStats.protocol, filmcraftRevision: nativeStats.filmcraftRevision };
    partialSequence = undefined;
    return { ok: true, outputPath, ...(outputPattern !== undefined && { outputPattern }), metadata, timings,
      ...(nativeStats && { native: nativeStats }) };
  } catch (error) {
    return { ok: false, errors: [toKavioError(error)] };
  } finally {
    detachAbort?.();
    if (partialSequence !== undefined) await rm(partialSequence,{recursive:true,force:true});
    if (hybridDirectory !== undefined) await rm(hybridDirectory, {recursive:true,force:true});
    if (metalDirectory !== undefined) await rm(metalDirectory, { recursive: true, force: true });
  }
}

export function getZeroCopyOutputError(decoder: VideoDecoder | undefined, compositor: unknown, preset: KavioExportPreset,
  encoder: RenderEncoder, fps: number, scene: {width:number;height:number}): string | undefined {
  if (decoder === "videotoolbox" && env.KAVIO_ZERO_COPY === "1" &&
      !canUseMetalTransfer(compositor, preset, encoder, fps, scene))
    return "Explicit zero-copy video requires Metal, VideoToolbox encoding and a 1–120 fps integer-rate MP4 (H.264 or HEVC) without a custom bitrate.";
}

function canUseMetalTransfer(compositor: unknown, preset: KavioExportPreset, encoder: RenderEncoder, fps: number, scene: { width: number; height: number }): boolean {
  return (compositor === "metal" || compositor === "prefer-metal") && encoder === "videotoolbox"
    && preset.format === "mp4" && ((preset.codec ?? "h264") === "h264" || preset.codec === "hevc") && preset.bitrate === undefined
    && Number.isInteger(fps) && fps >= 1 && fps <= 120 && scene.width > 0 && scene.height > 0;
}

function defaultCaptureParallelism(): number {
  return Math.max(1, Math.min(4, availableParallelism() - 1));
}

function chromiumRevisionOf(driver: BrowserDriver | undefined): string {
  if (driver && "chromiumVersion" in driver && typeof driver.chromiumVersion === "string") {
    return driver.chromiumVersion;
  }
  return "unknown";
}

function browserLaunchCountOf(driver: BrowserDriver): number | undefined {
  return "browserLaunches" in driver && typeof driver.browserLaunches === "number" ? driver.browserLaunches : undefined;
}

function browserLaunchDelta(driver: BrowserDriver, before: number | undefined): number | undefined {
  const after = browserLaunchCountOf(driver);
  return before === undefined || after === undefined ? undefined : after - before;
}

async function sha256File(path: string): Promise<RenderChecksum> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    hash.update(chunk);
    bytes += chunk.byteLength;
  }
  return { algorithm: "sha256", value: hash.digest("hex"), bytes };
}

function validateRenderablePreset(preset: KavioExportPreset, compositionBackground: string | undefined): KavioError | null {
  const background = preset.background ?? compositionBackground;
  if (background === "transparent" && preset.format !== "webm" && preset.format !== "mov" && preset.format !== "png-sequence" && preset.format !== "png") {
    return renderError({
      code: "RENDER_FAILED",
      stage: "render",
      path: "exports.0.background",
      message: `kavio render does not support transparent ${preset.format} outputs.`,
      hint: "Use transparent webm, mov, png-sequence, or png exports for alpha output."
    });
  }

  return null;
}

function resolvePngSequenceOutputName(outputName: string): { ok: true; name: string } | { ok: false; error: KavioError } {
  const name = outputName.toLowerCase().endsWith(".zip") ? outputName.slice(0, -4) : outputName;
  if (name.length === 0 || name === "." || name === ".." || /[\\/]/u.test(name)) {
    return {
      ok: false,
      error: renderError({
        code: "RENDER_FAILED",
        stage: "render",
        path: "outputName",
        message: "png-sequence outputName must name one new directory and cannot contain path separators.",
        hint: "Pass the parent directory with outDir and a directory name such as frames with outputName."
      })
    };
  }
  return { ok: true, name };
}

async function createPngSequenceDirectory(outputPath: string): Promise<void> {
  try {
    await mkdir(outputPath);
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      throw renderError({
        code: "RENDER_FAILED",
        stage: "render",
        path: "outputName",
        message: `png-sequence output path already exists: ${outputPath}`,
        hint: "Choose a new outputName or remove the existing directory before rendering."
      });
    }
    throw error;
  }
}

function pngSequenceFrameName(frame: number): string {
  return `frame-${String(frame).padStart(5, "0")}.png`;
}

function isNodeError(error: unknown): error is Error & { code: string } {
  return error instanceof Error && "code" in error && typeof error.code === "string";
}

/**
 * Still images paint their effective background in the browser stage instead
 * of compositing it in ffmpeg, so exports default to the composition
 * background rather than capturing transparent pixels.
 */
function withStillImageBackground(view: KavioDocument, preset: KavioExportPreset): KavioDocument {
  const background = preset.background ?? view.composition.background ?? "#000000";
  const [first, ...rest] = view.exports;
  if (first === undefined) {
    return view;
  }
  return { ...view, exports: [{ ...first, background }, ...rest] };
}

function canFlattenBrowserFrames(driver: BrowserDriver, view: KavioDocument, preset: KavioExportPreset): boolean {
  const background = preset.background ?? view.composition.background ?? "#000000";
  return (
    driver instanceof PlaywrightDriver &&
    driver.usesKavioRenderHarness &&
    background !== "transparent" &&
    !view.layers.some((layer) => layer.type === "video")
  );
}

function toKavioError(error: unknown): KavioError {
  if (isRenderError(error)) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return renderError({ code: "RENDER_FAILED", stage: "render", message });
}
