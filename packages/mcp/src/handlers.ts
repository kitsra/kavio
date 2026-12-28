import { isAbsolute, join, relative, resolve } from "node:path";
import {
  applyExportPreset,
  collectCompositionResourceLimitInputs,
  collectResourceLimitViolations,
  compileTransitionOverlapWindows,
  resolveDocumentProps,
  resolveTemplateProps
} from "@kitsra/kavio-core";
import { socialMediaPresets } from "@kitsra/kavio-builder";
import {
  assembleDirectRenderCommand,
  assembleRenderCommand,
  planBrowserGraphics,
  compileNativeScene, planStaticHybrid,
  createVideoProxy, createVideoProxyLadder,
  inspectVideoFrame,
  inspectLocalHtml,
  inspectAudioLoudness,
  createLocalHtmlDriver,
  type RenderCompositionMode,
  type ResolvedRenderCompositionMode,
  isNativeTimeoutMs, nativeCheckpointError, inspectRenderBackends, getNativeRenderSupport, getCompositorError, getNativeDecoderError, getVideoDecoderError, getZeroCopyOutputError, selectRenderBackend, isRenderEncoder, getHardwareEncoderSupport,
  getDirectTransitionSupport,
  renderBatch,
  type FfmpegRunner,
  type RenderBatchOptions
} from "@kitsra/kavio-render";
import { expandRenderBatch, type BrowserDriver, type RenderBatchInput, type RenderBatchRow } from "@kitsra/kavio-render-worker";
import { schemaVersion, validateComposition as schemaValidate, type KavioDocument, type KavioError } from "@kitsra/kavio-schema";
import type { ToolResult } from "./types.js";

export const STANDARD_PRESETS = socialMediaPresets;

export function validateComposition(input: unknown): ToolResult {
  const document = readDocument(input);
  if (document.ok === false) {
    return document.result;
  }
  const result = schemaValidate(document.value);
  if (result.ok) {
    return { ok: true, data: { ok: true, errors: [] } };
  }
  return { ok: false, errors: result.errors };
}

export function inspectComposition(input: unknown): ToolResult {
  const document = readDocument(input);
  if (document.ok === false) {
    return document.result;
  }
  const validation = schemaValidate(document.value);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors };
  }

  const doc = document.value as KavioDocument;
  const fps = Number(doc.composition.fps);
  return {
    ok: true,
    data: {
      version: doc.version,
      composition: {
        width: doc.composition.width,
        height: doc.composition.height,
        fps,
        durationFrames: doc.composition.durationFrames,
        durationSeconds: fps > 0 ? doc.composition.durationFrames / fps : 0
      },
      props: { count: doc.props === undefined ? 0 : Object.keys(doc.props).length },
      assets: { count: Object.keys(doc.assets).length, types: countTypes(Object.values(doc.assets)) },
      layers: { count: doc.layers.length, types: countTypes(doc.layers) },
      renderBackends: inspectRenderBackends(doc),
      nativeRender: getNativeRenderSupport(doc),
      masks: inspectMasks(doc),
      tracks: {
        count: doc.tracks === undefined ? 0 : doc.tracks.length,
        clipCount: doc.tracks === undefined ? 0 : doc.tracks.reduce((total, track) => total + track.clips.length, 0),
        transitionWindows: compileTransitionOverlapWindows(doc.tracks).map((window) => {
          const direct = getDirectTransitionSupport(window.transition);
          return {
            trackId: window.trackId,
            previousClipId: window.previousClipId,
            previousLayerId: window.previousLayerId,
            nextClipId: window.nextClipId,
            nextLayerId: window.nextLayerId,
            startFrame: window.startFrame,
            endFrame: window.endFrame,
            durationFrames: window.durationFrames,
            transitionType: window.transition.type,
            renderSupport: {
              browser: { supported: true },
              ffmpegDirect: direct.ok ? { supported: true, filter: direct.filter } : { supported: false, reason: direct.reason }
            }
          };
        })
      },
      audio: { count: doc.audio === undefined ? 0 : doc.audio.length },
      exports: {
        count: doc.exports.length,
        names: doc.exports.map((entry, index) => (typeof entry.name === "string" ? entry.name : `export-${index + 1}`))
      }
    }
  };
}

interface MaskSummary {
  count: number;
  shapeCount: number;
  assetMasks: Array<{
    layerId: string;
    asset: string;
    mode: string;
    width?: number;
    height?: number;
  }>;
  proceduralMasks: Array<{
    layerId: string;
    type: string;
    seed: number;
    direction?: string;
    width?: number;
    height?: number;
  }>;
  invertedCount: number;
}

function inspectMasks(document: KavioDocument): MaskSummary {
  const summary: MaskSummary = {
    count: 0,
    shapeCount: 0,
    assetMasks: [],
    proceduralMasks: [],
    invertedCount: 0
  };

  for (const layer of document.layers) {
    const mask = layer.mask;
    if (!mask) {
      continue;
    }

    summary.count += 1;
    if (mask.invert === true) {
      summary.invertedCount += 1;
    }

    switch (mask.source.kind) {
      case "shape":
        summary.shapeCount += 1;
        break;
      case "asset":
        summary.assetMasks.push(withResolution({
          layerId: layer.id,
          asset: mask.source.asset,
          mode: mask.source.mode ?? "alpha"
        }, mask.source.resolution));
        break;
      case "procedural":
        summary.proceduralMasks.push(withResolution({
          layerId: layer.id,
          type: mask.source.type,
          seed: mask.source.seed,
          ...(mask.source.direction === undefined ? {} : { direction: mask.source.direction })
        }, mask.source.resolution));
        break;
    }
  }

  return summary;
}

function withResolution<T extends { width?: number; height?: number }>(
  value: Omit<T, "width" | "height">,
  resolution: { width: number; height: number } | undefined
): T {
  return (
    resolution === undefined
      ? value
      : {
          ...value,
          width: resolution.width,
          height: resolution.height
        }
  ) as T;
}

export function migrateComposition(input: unknown): ToolResult {
  const document = readDocument(input);
  if (document.ok === false) {
    return document.result;
  }
  const version = isRecord(document.value) ? document.value.version : undefined;
  if (typeof version !== "string") {
    return { ok: false, errors: [mcpError("Document is missing a string version.")] };
  }
  if (version !== schemaVersion) {
    return {
      ok: false,
      errors: [mcpError(`No migration path from ${version} to ${schemaVersion}.`, "MCP_MIGRATION_UNSUPPORTED")]
    };
  }
  const validation = schemaValidate(document.value);
  if (!validation.ok) return { ok: false, errors: validation.errors };
  return { ok: true, data: { changed: false, fromVersion: version, toVersion: schemaVersion, document: document.value } };
}

export function resolveProps(input: unknown): ToolResult {
  if (!isRecord(input) || !("document" in input)) {
    return { ok: false, errors: [mcpError("Expected { document, props } input.")] };
  }
  const props = (input as { props?: unknown }).props;
  const values = isRecord(props) ? (props as Record<string, unknown>) : {};
  const resolution = resolveTemplateProps((input as { document: unknown }).document, values);
  if (resolution.ok) {
    return { ok: true, data: resolution.value };
  }
  return { ok: false, errors: resolution.errors };
}

export function listExportPresets(_input: unknown): ToolResult {
  return { ok: true, data: STANDARD_PRESETS.map((preset) => ({ ...preset, preset: { ...preset.preset } })) };
}

export function planRender(input: unknown): ToolResult {
  const decoder = isRecord(input) && input.decoder !== undefined ? input.decoder : "software";
  if (decoder !== "software" && decoder !== "software-prefetch" && decoder !== "videotoolbox") return { ok: false, errors: [mcpError("Expected software, software-prefetch or videotoolbox.", "MCP_INPUT_INVALID", "decoder")] };
  const encoder = isRecord(input) && input.encoder !== undefined ? input.encoder : "software";
  if (!isRenderEncoder(encoder)) return { ok: false, errors: [mcpError("Expected software or videotoolbox.", "MCP_INPUT_INVALID", "encoder")] };
  const mode = readRenderMode(input);
  if (!mode.ok) return { ok: false, errors: [mode.error] };
  const timeout = readNativeTimeout(input,mode.value);
  if (!timeout.ok) return {ok:false,errors:[timeout.error]};
  const nativeTimeoutMs = timeout.value;
  const nativeCheckpoints = isRecord(input) ? input.nativeCheckpoints : undefined;
  if (nativeCheckpoints !== undefined && (typeof nativeCheckpoints !== "boolean" || (nativeCheckpoints && mode.value !== "native")))
    return {ok:false,errors:[mcpError("Checkpoints require explicit native mode.", "MCP_INPUT_INVALID", "nativeCheckpoints")]};
  const hybridStatic = isRecord(input) ? input.hybridStatic : undefined;
  if (hybridStatic !== undefined && (typeof hybridStatic !== "boolean" || (hybridStatic && mode.value !== "native")))
    return {ok:false,errors:[mcpError("Static hybrid capture requires explicit native mode.", "MCP_INPUT_INVALID", "hybridStatic")]};
  const compositor = isRecord(input) ? input.compositor : undefined;
  if (compositor !== undefined && (mode.value !== "native" || (compositor !== "cpu" && compositor !== "metal" && compositor !== "prefer-metal"))) {
    return { ok: false, errors: [mcpError("Choose cpu, metal or prefer-metal with native mode.", "MCP_INPUT_INVALID", "compositor")] };
  }
  const html = readHtmlOptions(input, mode.value);
  if (!html.ok) return { ok: false, errors: [html.error] };
  const parsed = parseBatchInput(input);
  if (parsed.ok === false) {
    return { ok: false, errors: [parsed.error] };
  }

  const jobs: Array<{
    id: string;
    outputName: string;
    preset: unknown;
    renderMode: ResolvedRenderCompositionMode;
    reason: string;
    decoder: string;
    compositor?: string;
    nativeCheckpoints?: boolean;
    nativeTimeoutMs?: number;
    browserLayers?: string[];
    browserPlanes?: ReturnType<typeof planBrowserGraphics>;
    frameWindow?: [number, number];
    ffmpegArgs: string[];
  }> = [];
  let expanded;
  try {
    expanded = expandRenderBatch(parsed.batchInput);
  } catch (error) {
    return { ok: false, errors: toErrors(error, "MCP_PLAN_FAILED") };
  }

  for (const job of expanded) {
    const resolution = resolveDocumentProps(job.document, job.props);
    if (!resolution.ok) {
      return { ok: false, errors: resolution.errors };
    }
    try {
      const view = applyExportPreset(resolution.value, job.preset);
      const violations = collectResourceLimitViolations(collectCompositionResourceLimitInputs(view));
      if (violations.length > 0) {
        return { ok: false, errors: violations };
      }
      const image = job.preset.format === "png" || job.preset.format === "png-sequence";
      const { renderMode, reason } = selectRenderBackend(view, html.path ? "browser-overlay" : mode.value ?? "auto", Boolean(process.env.KAVIO_NATIVE_BINARY), decoder);
      const decoderError = getVideoDecoderError(decoder, renderMode, view.layers.some(layer => layer.type === "video"), view.layers.some(layer => layer.type === "video" && layer.reverse));
      if (decoderError) return { ok: false, errors: [mcpError(decoderError, "MCP_INPUT_INVALID", "decoder")] };
      if (nativeCheckpoints) {
        const problem = nativeCheckpointError(mode.value, compositor ?? process.env.KAVIO_COMPOSITOR, decoder,
          Boolean(hybridStatic), job.preset.format, view.composition.durationFrames * job.preset.width * job.preset.height * 3);
        if (problem) return {ok:false,errors:[mcpError(problem,"ASSET_UNSUPPORTED","nativeCheckpoints")]};
      }
      const hybrid = hybridStatic ? planStaticHybrid(view) : undefined;
      if (renderMode === "native") {
        const scene = hybrid?.scene ?? compileNativeScene(view);
        const sceneDecoderError = getNativeDecoderError(scene, decoder);
        if (sceneDecoderError) return { ok: false, errors: [mcpError(sceneDecoderError, "ASSET_UNSUPPORTED", "decoder")] };
        const outputError = getZeroCopyOutputError(decoder, compositor ?? process.env.KAVIO_COMPOSITOR, job.preset,
          encoder, job.preset.fps ?? view.composition.fps, scene);
        if (outputError) return {ok:false,errors:[mcpError(outputError,"ASSET_UNSUPPORTED","decoder")]};
        const problem = getCompositorError(compositor ?? process.env.KAVIO_COMPOSITOR, scene);
        if (problem) return { ok: false, errors: [mcpError(problem, "ASSET_UNSUPPORTED", "compositor")] };
      }
      if (encoder === "videotoolbox") {
        const support = getHardwareEncoderSupport(encoder, job.preset.codec ?? (job.preset.format === "mp4" ? "h264" : "prores"));
        if (!support.ok || !["mp4", "mov"].includes(job.preset.format)) {
          return { ok: false, errors: [mcpError(support.ok ? "VideoToolbox requires MP4 or MOV." : support.reason, "MCP_INPUT_INVALID", "encoder")] };
        }
      }
      const outputPath = job.preset.format === "png-sequence"
        ? join(job.outputName.replace(/\.zip$/i, "").replaceAll("%", "%%"), "frame-%05d.png")
        : job.outputName;
      const options = { view, preset: job.preset, outputPath, encoder };
      const captureOnly = image && renderMode === "browser-overlay" && !view.layers.some(layer => layer.type === "video");
      const frame = job.preset.frame ?? 0;
      const browserPlanes = renderMode === "browser-overlay" && !html.path ? planBrowserGraphics(view) : [];
      const requireDevice = renderMode === "native" && decoder === "videotoolbox" && process.env.KAVIO_ZERO_COPY === "1";
      const ffmpegArgs = captureOnly ? [] : renderMode === "ffmpeg-direct"
        ? assembleDirectRenderCommand(options)
        : assembleRenderCommand({
            ...options, singleOverlay:Boolean(html.path),
            ...(requireDevice ? {preencodedVideoPath:"<shared-metal-video.mp4>"} :
              renderMode === "native" ? { frameFormat: "rgb24" as const } : image || browserPlanes.length ? {} : { framePattern: "overlay-%05d.png" })
          });
      jobs.push({
        id:job.id, outputName:job.outputName, preset:job.preset, renderMode, reason, decoder, ffmpegArgs,
        ...(requireDevice && {zeroCopyVideoRequired:true}),
        ...(nativeCheckpoints && {nativeCheckpoints:true}),
        ...(renderMode === "native" && job.preset.format === "png" && {frameWindow:[frame,frame+1] as [number,number]}),
        ...(renderMode === "native" && {nativeTimeoutMs:nativeTimeoutMs ?? 120000}),
        ...(hybrid && {browserLayers:hybrid.planes.map(layer=>layer.id)}),
        ...(browserPlanes.length > 0 && {browserPlanes}),
        ...(compositor !== undefined && {compositor})
      });
    } catch (error) {
      return { ok: false, errors: toErrors(error, "MCP_PLAN_FAILED") };
    }
  }

  return { ok: true, data: { jobs } };
}

export interface RenderHandlerDeps {
  driver?: BrowserDriver;
  ffmpegRunner?: FfmpegRunner;
}

export async function renderHandler(input: unknown, deps: RenderHandlerDeps = {}): Promise<ToolResult> {
  const decoder = isRecord(input) && input.decoder !== undefined ? input.decoder : "software";
  if (decoder !== "software" && decoder !== "software-prefetch" && decoder !== "videotoolbox") return { ok: false, errors: [mcpError("Expected software, software-prefetch or videotoolbox.", "MCP_INPUT_INVALID", "decoder")] };
  const encoder = isRecord(input) && input.encoder !== undefined ? input.encoder : "software";
  if (!isRenderEncoder(encoder)) return { ok: false, errors: [mcpError("Expected software or videotoolbox.", "MCP_INPUT_INVALID", "encoder")] };
  const mode = readRenderMode(input);
  if (!mode.ok) return { ok: false, errors: [mode.error] };
  const timeout = readNativeTimeout(input,mode.value);
  if (!timeout.ok) return {ok:false,errors:[timeout.error]};
  const nativeTimeoutMs = timeout.value;
  const nativeCheckpoints = isRecord(input) ? input.nativeCheckpoints : undefined;
  if (nativeCheckpoints !== undefined && (typeof nativeCheckpoints !== "boolean" || (nativeCheckpoints && mode.value !== "native")))
    return {ok:false,errors:[mcpError("Checkpoints require explicit native mode.", "MCP_INPUT_INVALID", "nativeCheckpoints")]};
  const hybridStatic = isRecord(input) ? input.hybridStatic : undefined;
  if (hybridStatic !== undefined && (typeof hybridStatic !== "boolean" || (hybridStatic && mode.value !== "native")))
    return {ok:false,errors:[mcpError("Static hybrid capture requires explicit native mode.", "MCP_INPUT_INVALID", "hybridStatic")]};
  const compositor = isRecord(input) ? input.compositor : undefined;
  if (compositor !== undefined && (mode.value !== "native" || (compositor !== "cpu" && compositor !== "metal" && compositor !== "prefer-metal"))) {
    return { ok: false, errors: [mcpError("Choose cpu, metal or prefer-metal with native mode.", "MCP_INPUT_INVALID", "compositor")] };
  }
  const html = readHtmlOptions(input, mode.value);
  if (!html.ok) return { ok: false, errors: [html.error] };
  const parsed = parseBatchInput(input);
  if (parsed.ok === false) {
    return { ok: false, errors: [parsed.error] };
  }
  const outDir = safeRenderOutDir(isRecord(input) ? input.outDir : undefined);
  if (outDir.ok === false) {
    return { ok: false, errors: [outDir.error] };
  }

  const options: RenderBatchOptions = { outDir: outDir.value, encoder, decoder };
  if (nativeTimeoutMs !== undefined) options.nativeTimeoutMs = nativeTimeoutMs;
  if (nativeCheckpoints) options.nativeCheckpoints = true;
  if (hybridStatic) options.hybridStatic = true;
  if (compositor !== undefined) options.compositor = compositor;
  // Follow the same default as plan_render. Custom HTML and injected
  // browser drivers own the visual layer and must not be bypassed.
  options.renderMode = html.path ? "browser-overlay" : mode.value ?? (deps.driver ? "browser-overlay" : "auto");
  if (deps.driver !== undefined) {
    options.driver = deps.driver;
  }
  if (deps.ffmpegRunner !== undefined) {
    options.ffmpegRunner = deps.ffmpegRunner;
  }

  let results;
  try {
    if (html.path) options.driver = await createLocalHtmlDriver(html.path, { assets: html.assets, ...(Object.keys(html.blocks).length && {blocks:html.blocks}) });
    results = await renderBatch(parsed.batchInput, options);
  } catch (error) {
    return { ok: false, errors: toErrors(error, "RENDER_FAILED") };
  }

  const outputs = results.map((item) =>
    item.result.ok
      ? { id: item.id, outputName: item.outputName, ok: true, renderMode: item.result.timings.renderMode, timings: item.result.timings, outputPath: item.result.outputPath, metadata: item.result.metadata, ...(item.result.native && { native: item.result.native }) }
      : { id: item.id, outputName: item.outputName, ok: false, errors: item.result.errors }
  );
  const allOk = results.length > 0 && results.every((item) => item.result.ok);
  if (allOk) {
    return { ok: true, data: { outputs } };
  }
  const failures = results.flatMap((item) => (item.result.ok ? [] : item.result.errors));
  return { ok: false, data: { outputs }, errors: failures };
}

function readNativeTimeout(input: unknown, mode: RenderCompositionMode | undefined): {ok:true; value:number | undefined} | {ok:false; error:KavioError} {
  const nativeTimeoutMs = isRecord(input) ? input.nativeTimeoutMs : undefined;
  if (nativeTimeoutMs !== undefined && (!isNativeTimeoutMs(nativeTimeoutMs) ||
      (mode !== undefined && mode !== "auto" && mode !== "native") || (isRecord(input) && input.html !== undefined))) {
    return {ok:false,error:mcpError("Choose native or auto and a native timeout from 1 through 2147483647 ms.","MCP_INPUT_INVALID","nativeTimeoutMs")};
  }
  return {ok:true,value:nativeTimeoutMs};
}

function readRenderMode(input: unknown): { ok: true; value: RenderCompositionMode | undefined } | { ok: false; error: KavioError } {
  const value = isRecord(input) ? input.renderMode : undefined;
  if (value === undefined || value === "auto" || value === "browser-overlay" || value === "ffmpeg-direct" || value === "native") return { ok: true, value };
  return { ok: false, error: mcpError("renderMode must be auto, browser-overlay, ffmpeg-direct, or native.", "MCP_INPUT_INVALID", "renderMode") };
}

function readDocument(input: unknown): { ok: true; value: unknown } | { ok: false; result: ToolResult } {
  if (!isRecord(input) || !("document" in input)) {
    return { ok: false, result: { ok: false, errors: [mcpError("Expected { document } input.")] } };
  }
  return { ok: true, value: (input as { document: unknown }).document };
}

function parseBatchInput(input: unknown): { ok: true; batchInput: RenderBatchInput } | { ok: false; error: KavioError } {
  if (!isRecord(input) || !("document" in input)) {
    return { ok: false, error: mcpError("Expected { document } input.") };
  }

  const document = input.document as KavioDocument;
  const rowsInput = input.rows;
  const presetsInput = input.presets;
  const propsInput = input.props;
  const rows: RenderBatchRow[] = Array.isArray(rowsInput)
    ? (rowsInput as RenderBatchRow[])
    : [{ props: (isRecord(propsInput) ? propsInput : {}) as NonNullable<RenderBatchRow["props"]> }];

  const batchInput: RenderBatchInput = { template: document, rows };
  if (Array.isArray(presetsInput)) {
    batchInput.presets = presetsInput as NonNullable<RenderBatchInput["presets"]>;
  }

  return { ok: true, batchInput };
}

function safeRenderOutDir(input: unknown): { ok: true; value: string } | { ok: false; error: KavioError } {
  const base = resolve("renders");
  const requested = typeof input === "string" && input.length > 0 ? input : ".";
  const outDir = resolve(base, requested);
  const relativePath = relative(base, outDir);
  if (relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath)) {
    return {
      ok: false,
      error: mcpError("outDir must stay inside the renders directory.", "MCP_INPUT_INVALID")
    };
  }

  return { ok: true, value: outDir };
}

function countTypes(items: readonly unknown[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const type = isRecord(item) && typeof item.type === "string" ? item.type : "unknown";
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

function mcpError(message: string, code = "MCP_INPUT_INVALID", path = ""): KavioError {
  return { code, severity: "error", message, path, stage: "validation", retryable: false };
}

function toErrors(error: unknown, fallbackCode: string): KavioError[] {
  if (isRecord(error) && typeof error.code === "string" && typeof error.stage === "string") {
    return [error as unknown as KavioError];
  }
  return [mcpError(error instanceof Error ? error.message : String(error), fallbackCode)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function createProxyHandler(input: unknown): Promise<ToolResult> {
  const format = isRecord(input) ? input.format : undefined;
  if (format !== undefined && format !== "mp4" && format !== "webm")
    return {ok:false,errors:[mcpError("Choose mp4 or webm for proxy format.")]};
  const inputColor = isRecord(input) ? input.inputColor : undefined;
  if (inputColor !== undefined && inputColor !== "srgb-bt601" && inputColor !== "srgb-bt709")
    return {ok:false,errors:[mcpError("Choose srgb-bt601 or srgb-bt709 for untagged SDR media.")]};
  const media: {format?: "mp4" | "webm"; inputColor?: "srgb-bt601" | "srgb-bt709"} = {};
  if (format !== undefined) media.format = format;
  if (inputColor !== undefined) media.inputColor = inputColor;
  if (isRecord(input) && (input.directory !== undefined || input.maxEdges !== undefined)) {
    if (typeof input.source !== "string" || !isAbsolute(input.source) ||
        typeof input.directory !== "string" || !/^[a-zA-Z0-9_-]+$/.test(input.directory) ||
        input.filename !== undefined || input.maxEdge !== undefined ||
        (input.maxEdges !== undefined && (!Array.isArray(input.maxEdges) || !input.maxEdges.every(Number.isSafeInteger)))) {
      return {ok:false,errors:[mcpError("Choose an absolute source, a simple new directory and optional integer maxEdges. Omit filename and maxEdge.")]};
    }
    try {
      return {ok:true,data:await createVideoProxyLadder(input.source,resolve("renders",input.directory),
        input.maxEdges === undefined ? media : {...media, maxEdges:input.maxEdges})};
    } catch (error) {
      return {ok:false,errors:toErrors(error,"PROXY_FAILED")};
    }
  }
  if (!isRecord(input) || typeof input.source !== "string" || !isAbsolute(input.source) ||
      typeof input.filename !== "string" || !/^[a-zA-Z0-9_-]+[.](mp4|webm)$/.test(input.filename) ||
      (format !== undefined && !input.filename.endsWith("." + format)) ||
      (input.maxEdge !== undefined && typeof input.maxEdge !== "number")) {
    return { ok: false, errors: [mcpError("Expected an absolute local source, a simple MP4 or WebM filename and optional numeric maxEdge.")] };
  }
  try {
    const data = await createVideoProxy(input.source, resolve("renders", input.filename),
      input.maxEdge === undefined ? media : { ...media, maxEdge: input.maxEdge });
    return { ok: true, data };
  } catch (error) {
    return { ok: false, errors: toErrors(error, "PROXY_FAILED") };
  }
}

function readHtmlOptions(input: unknown, mode: RenderCompositionMode | undefined):
    { ok: true; path?: string; assets: Record<string, string>; blocks: Record<string, string> } | { ok: false; error: KavioError } {
  if (!isRecord(input) || (input.html === undefined && input.htmlAssets === undefined && input.htmlBlocks === undefined)) return { ok: true, assets: {}, blocks: {} };
  const assets = input.htmlAssets ?? {};
  const blocks = input.htmlBlocks === undefined ? {} : input.htmlBlocks;
  if (!isRecord(blocks) || Object.values(blocks).some(value => typeof value !== "string" || !value.trim())) {
    return { ok: false, error: mcpError("Expected htmlBlocks to map block names to local HTML paths.", "MCP_INPUT_INVALID", "htmlBlocks") };
  }
  if (typeof input.html !== "string" || !input.html || (mode !== undefined && mode !== "browser-overlay") ||
      !isRecord(assets) || Object.values(assets).some(value => typeof value !== "string")) {
    return { ok: false, error: mcpError("Expected a local html path, browser-overlay mode and optional htmlAssets map.", "MCP_INPUT_INVALID", "html") };
  }
  return { ok: true, path: input.html, assets: assets as Record<string, string>, blocks: blocks as Record<string, string> };
}

export async function inspectVideoFrameHandler(input: unknown): Promise<ToolResult> {
  if (!isRecord(input) || typeof input.source !== "string" || !isAbsolute(input.source) ||
      typeof input.frame !== "number" || !Number.isSafeInteger(input.frame) || input.frame < 0 ||
      (input.histogram !== undefined && typeof input.histogram !== "boolean")) {
    return { ok: false, errors: [mcpError("Expected an absolute local path, a zero-based frame and optional boolean histogram.")] };
  }
  try {
    const { frame, summary, histogram } = await inspectVideoFrame(input.source, input.frame);
    return { ok: true, data: { frame, summary, ...(input.histogram === true && { histogram }) } };
  } catch (error) {
    return { ok: false, errors: toErrors(error, "FRAME_ANALYSIS_FAILED") };
  }
}

export async function inspectHtmlHandler(input: unknown): Promise<ToolResult> {
  const html = readHtmlOptions(input, "browser-overlay");
  if (!html.ok) return { ok:false, errors:[html.error] };
  if (!html.path || !isRecord(input) || !isRecord(input.document) ||
      (input.preset !== undefined && typeof input.preset !== "string") ||
      (input.frames !== undefined && (!Array.isArray(input.frames) || input.frames.length > 12 || !input.frames.every(Number.isSafeInteger)))) {
    return { ok:false, errors:[mcpError("Expected a document, html path, optional preset and up to 12 integer frames.")] };
  }
  try {
    const data = await inspectLocalHtml(input.document as unknown as KavioDocument, html.path, {
      assets:html.assets, ...(Object.keys(html.blocks).length && {blocks:html.blocks}), ...(input.preset !== undefined && {preset:input.preset}), ...(input.frames !== undefined && {frames:input.frames})
    });
    return { ok:true, data };
  } catch (error) { return { ok:false, errors:toErrors(error,"HTML_INSPECTION_FAILED") }; }
}

export async function inspectAudioHandler(input: unknown): Promise<ToolResult> {
  if (!isRecord(input) || typeof input.source !== "string" || !isAbsolute(input.source))
    return { ok:false, errors:[mcpError("Expected an absolute local media path.")] };
  try {
    const { diagnostics: _diagnostics, ...data } = await inspectAudioLoudness(input.source);
    return { ok:true, data };
  } catch (error) { return { ok:false, errors:toErrors(error,"AUDIO_ANALYSIS_FAILED") }; }
}

export async function convertSubtitlesHandler(input: unknown): Promise<ToolResult> {
  if (!isRecord(input) || typeof input.fps !== "number" || !Number.isSafeInteger(input.fps) || input.fps < 1 ||
      (input.format !== "srt" && input.format !== "vtt" && input.format !== "ass") ||
      (input.text === undefined) === (input.cues === undefined) ||
      (input.text !== undefined && typeof input.text !== "string") ||
      (input.cues !== undefined && !Array.isArray(input.cues))) {
    return { ok:false, errors:[mcpError("Provide format srt, vtt or ass, integer fps and exactly one of text or cues.")] };
  }
  try {
    const { importSubtitles, exportSubtitles } = await import("@kitsra/kavio-render");
    if (typeof input.text === "string") {
      const result = importSubtitles(input.text, input.format, input.fps);
      return { ok:true, data:{ kind:"inline", ...result } };
    }
    if (Array.isArray(input.cues)) return { ok:true, data:exportSubtitles(input.cues, input.format, input.fps) };
    return { ok:false, errors:[mcpError("Expected a caption cue array.")] };
  } catch (error) { return { ok:false, errors:toErrors(error,"SUBTITLE_CONVERSION_FAILED") }; }
}

/** In-memory interchange only. No project root, filesystem or URL access. */
export async function convertOtioHandler(input: unknown): Promise<ToolResult> {
  try {
    if (!isRecord(input) || Object.keys(input).length !== 2 || Buffer.byteLength(JSON.stringify(input)) > 4 * 1024 * 1024)
      throw new Error("Supply one project/urls or timeline/catalog pair up to 4 MiB.");
    const {exportOtio,importOtio} = await import("@kitsra/kavio-render/editor");
    let data;
    if (isRecord(input.project) && Array.isArray(input.urls)) {
      if (!Array.isArray(input.project.scenes) || input.project.scenes.length > 2000 ||
          !input.urls.every(url => typeof url === "string" && url.length <= 2048))
        throw new Error("Use up to 2,000 cuts and URL strings up to 2,048 characters.");
      data = exportOtio(input.project as Parameters<typeof exportOtio>[0], input.urls);
    } else if (isRecord(input.timeline) && isRecord(input.catalog)) {
      const recordings = input.catalog.recordings;
      if (!Array.isArray(recordings) || recordings.length > 2000)
        throw new Error("Expected a catalog of up to 2,000 approved recordings.");
      data = importOtio(input.timeline,input.catalog as Parameters<typeof importOtio>[1]);
    } else throw new Error("Supply project and urls for export or timeline and catalog for import.");
    if (Buffer.byteLength(JSON.stringify(data)) > 4 * 1024 * 1024)
      throw new Error("Converted project exceeds 4 MiB. Use the local CLI.");
    return {ok:true,data};
  } catch (error) {
    return {ok:false,errors:[mcpError(error instanceof Error ? error.message : "Invalid interchange data.", "OTIO_UNSUPPORTED")]};
  }
}
