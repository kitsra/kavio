export const KAVIO_RENDER_PACKAGE = "@kitsra/kavio-render";

export { evaluateEasing, type EasingValue } from "@kitsra/kavio-core";
export { renderError, isRenderError, RENDER_ERROR_CODES, type RenderErrorCode, type RenderErrorOptions } from "./errors.js";
export {
  assembleDirectRenderCommand,
  assembleRenderCommand,
  getDirectRenderSupport,
  getDirectTransitionSupport,
  type AssembleDirectRenderCommandOptions,
  type AssembleRenderCommandOptions,
  type DirectRenderSupport,
  type DirectTransitionSupport
} from "./assemble-command.js";
export {
  resolveFfmpegDiagnostics,
  resolveFfmpegPath,
  type FfmpegBinaryDiagnostics,
  type FfmpegBinarySource
} from "./binaries.js";
export {
  createFfmpegRunner,
  type FfmpegRunner,
  type FfmpegRunOptions,
  type FfmpegRunResult,
  type FfmpegSpawn,
  type FfmpegChildProcess,
  type FfmpegChildWritable,
  type CreateFfmpegRunnerOptions
} from "./ffmpeg-runner.js";
export { createFrameByteQueue, type FrameByteQueue, type CreateFrameByteQueueOptions } from "./frame-stream.js";
export {
  createRenderHarnessServer,
  loadBrowserRendererSources,
  type RenderHarnessServer,
  type CreateRenderHarnessServerOptions
} from "./harness-server.js";
export {
  PlaywrightDriver,
  createBrowserSession,
  type BrowserSession,
  type HtmlFrameRenderer,
  type PlaywrightDriverOptions
} from "./playwright-driver.js";
export { compileNativeScene, getNativeRenderSupport, nativeTransitionTypes, NATIVE_PROTOCOL, NATIVE_FILMCRAFT_REVISION, type NativeScene, type NativeRenderSupport } from "./native-scene.js";
export { videoToolboxInputSupport, streamNativeFrames, getCompositorError, getPrefetchError, getNativeDecoderError, getVideoDecoderError, type VideoDecoder, type NativeCompositor, type NativeRenderStats, type NativeStreamOptions } from "./native-stream.js";
export {
  renderComposition, isNativeTimeoutMs, getZeroCopyOutputError,
  type RenderCompositionMode,
  type ResolvedRenderCompositionMode,
  type RenderCompositionOptions,
  type RenderCompositionResult,
  type RenderStageTimings
} from "./render-composition.js";
export { getHardwareEncoderSupport, isRenderEncoder, type HardwareEncoderSupport, type RenderEncoder } from "./encoding.js";
export { renderBatch, type RenderBatchOptions, type RenderBatchItemResult } from "./render-batch.js";
export { expandRenderBatch, createStableOutputName, type RenderBatchInput, type RenderBatchRow } from "@kitsra/kavio-render-worker";
export {
  FakeBrowserDriver,
  createFakeFfmpegRunner,
  type FakeFfmpegRunner,
  type CreateFakeFfmpegRunnerOptions
} from "./testing.js";
export { probeVideoToolbox } from "./binaries.js";
export { inspectRenderBackends, selectRenderBackend } from "./backend.js";
export { createVideoProxy, createVideoProxyLadder, type VideoProxyOptions, type VideoProxyLadderOptions, type ProxyInputColor } from "./proxy.js";
export {
  createLocalHtmlDriver, createTrustedLocalHtmlDriver, createGsapPausedTimelineSeek,
  type HtmlCompositionOptions, type TrustedHtmlPage, type HtmlTimelineClock, type TrustedHtmlTimelineOptions
} from "./html-composition.js";
export { inspectVideoFrame, measureVideoScopes } from "./scopes.js";
export { inspectLocalHtml, inspectTrustedLocalHtml } from "./html-inspection.js";
export type { HtmlFinding } from "./html-layout.js";
export { inspectAudioLoudness, type AudioLoudness } from "./audio-analysis.js";
export { importSubtitles, exportSubtitles, SubtitleFormatError, type SubtitleDiagnostic, type SubtitleFormat } from "./subtitles.js";
export { planStaticHybrid } from "./hybrid.js";

export { applyEffectPlugin, type EffectPlugin, type EffectRequest } from "./effect-plugins.js";
export { nativeCheckpointError, streamCheckpointedNativeFrames, type NativeCheckpointOptions } from "./native-checkpoints.js";
export { planBrowserGraphics } from "./graphics-stack.js";

export { resolveCaptionFiles } from "./caption-files.js";
export { streamPreviewMedia, type PreviewMediaFile } from "./preview-media.js";
