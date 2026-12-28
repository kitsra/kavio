import {
  parsePaintColor, renderTextMotionFragmentText, defaultTextMotionSplit, splitTextMotionFragments, textMotionFragmentPaint, textMotionFragmentProgress, textMotionDelayFrame, textMotionOrderIndex,
  resolveProceduralMask, type ProceduralMaskPlan,
  captionWordGaps, wrapCaptionText,
  evaluateAudioFrame,
  videoSourceFrame,
  evaluateSubjectCropFocus,
  compileTransitionOverlapWindows,
  textMotionSweep,
  evaluateLayer,
  evaluateTransitionSeries,
  getCanvasDimensions,
  isLayerActive,
  resolveDocumentProps
} from "@kitsra/kavio-core";
import type { CanvasDimensions, EvaluatedCaptionState, EvaluatedLayer, EvaluatedTransitionOverlap, Size } from "@kitsra/kavio-core";
import type {
  KavioCaptionLayer,
  KavioCaptionStyle,
  KavioDocument,
  KavioExportPreset,
  KavioFontAsset,
  KavioImageAsset,
  KavioLayer,
  KavioLayerOverride,
  KavioLayerMask,
  KavioTextLayer,
  KavioTextMotion,
  KavioShapeGradient,
  KavioTextStyle,
  KavioVideoCrop
} from "@kitsra/kavio-schema";

export interface BrowserRenderer {
  readonly ready: Promise<void>;
  loadComposition(composition: KavioDocument): Promise<LoadedComposition>;
  renderFrame(frame: number): Promise<RenderedFrame>;
}

export interface BrowserRendererOptions {
  document?: Document;
  root?: HTMLElement;
  /**
   * Render video layers as DOM <video> elements. Defaults to true for
   * interactive preview. The render harness sets false: ffmpeg supplies video
   * as base/pip planes, so browser-painted video would double-composite.
   */
  renderVideoLayers?: boolean;
}

export interface BrowserRendererRuntime {
  readonly ready: Promise<void>;
  loadComposition(composition: KavioDocument): Promise<LoadedComposition>;
  renderFrame(frame: number): Promise<RenderedFrame>;
  createPreviewController(options?: BrowserPreviewControllerOptions): BrowserPreviewController;
}

export interface LoadedComposition {
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
}

export interface RenderedFrame {
  frame: number;
  width: number;
  height: number;
  layers: RenderedLayer[];
}

export interface RenderedLayer {
  id: string;
  type: KavioLayer["type"];
  localFrame: number;
  element: HTMLElement;
  evaluation: EvaluatedLayer;
}

export type BrowserPreviewExportSelection = string | number | null | undefined;

export type BrowserPlaybackEvent = "play" | "pause" | "ended" | "loop" | "seeked";
export interface BrowserPreviewControllerOptions {
  onPlaybackEvent?: (event: BrowserPlaybackEvent, state: Readonly<BrowserPreviewState>) => void;
  document?: Document;
  root?: HTMLElement;
  controlsRoot?: HTMLElement;
  runtime?: BrowserRendererRuntime;
  loop?: boolean;
  frameStep?: number;
  onAudioError?: (trackId: string, message: string) => void;
  /** Preview-only video URLs indexed by asset ID. */
  videoProxies?: Readonly<Record<string, string>>;
}

export interface BrowserPreviewLoadOptions {
  export?: BrowserPreviewExportSelection;
}

export interface BrowserPreviewState {
  loop: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
  frame: number;
  playing: boolean;
  safeZonesVisible: boolean;
  exportIndex: number | null;
  exportName: string | null;
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
}

export interface BrowserPreviewController {
  readonly state: BrowserPreviewState;
  readonly controls: HTMLElement | null;
  loadComposition(composition: KavioDocument, options?: BrowserPreviewLoadOptions): Promise<LoadedComposition>;
  renderFrame(frame?: number): Promise<RenderedFrame>;
  setFrame(frame: number): Promise<RenderedFrame>;
  seekAndWait(frame: number, timeoutMs?: number): Promise<RenderedFrame>;
  step(delta?: number): Promise<RenderedFrame>;
  play(): void;
  pause(): void;
  togglePlayback(force?: boolean): void;
  setLoop(loop: boolean): void;
  setPlaybackRate(rate: number): void;
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
  requestFullscreen(): Promise<void>;
  subscribe(listener: (state: Readonly<BrowserPreviewState>) => void): () => void;
  setVideoProxies(proxies: Readonly<Record<string, string>>): Promise<LoadedComposition>;
  updateProps(values: Record<string, unknown>): Promise<LoadedComposition>;
  setSafeZonesVisible(visible: boolean): void;
  setPreviewExport(selection: BrowserPreviewExportSelection): Promise<LoadedComposition>;
  destroy(): void;
}

export interface ExportPreviewComposition {
  composition: KavioDocument;
  exportPreset: KavioExportPreset | null;
  exportIndex: number | null;
}

interface CompositionResources {
  readonly ready: Promise<void>;
  readonly fontFaces: FontFace[];
  readonly document?: Document;
}

interface RenderedContent {
  intrinsicSize?: Size;
}

interface TransitionRenderState {
  overlap: EvaluatedTransitionOverlap;
  role: "previous" | "next";
  clipId: string;
  evaluation: EvaluatedLayer;
}

interface BrowserRenderState {
  readonly staticLayers: Map<string, RenderedLayer>;
  readonly videos: Map<string, HTMLVideoElement>;
  readonly transitionLayerIds: Set<string>;
}

declare global {
  interface Window {
    __kavio?: BrowserRendererRuntime;
  }
}

export function createBrowserRenderer(options: BrowserRendererOptions = {}): BrowserRenderer {
  let loaded: KavioDocument | undefined;
  let resources: CompositionResources = emptyCompositionResources();
  let renderState = createBrowserRenderState();

  return {
    get ready() {
      return resources.ready;
    },
    async loadComposition(composition) {
      releaseCompositionResources(resources);
      loaded = cloneComposition(composition);
      renderState = createBrowserRenderState(loaded);
      resources = prepareCompositionResources(loaded, options);
      resources.ready.catch(() => undefined);
      return getLoadedComposition(loaded);
    },
    async renderFrame(frame) {
      if (!loaded) {
        throw new Error("No composition loaded.");
      }

      assertRenderableFrame(frame, loaded);
      await resources.ready;
      return renderCompositionFrame(loaded, frame, options, renderState);
    }
  };
}

export function installBrowserRendererRuntime(options: BrowserRendererOptions = {}): BrowserRendererRuntime {
  const host = getRuntimeHost(options.document);
  const renderer = createBrowserRenderer(options);
  const runtime: BrowserRendererRuntime = {
    get ready() {
      return renderer.ready;
    },
    loadComposition: (composition) => renderer.loadComposition(composition),
    renderFrame: (frame) => renderer.renderFrame(frame),
    createPreviewController: (controllerOptions) =>
      createBrowserPreviewController(
        withDefinedOptions<BrowserPreviewControllerOptions>({
          document: controllerOptions?.document ?? options.document,
          root: controllerOptions?.root ?? options.root,
          controlsRoot: controllerOptions?.controlsRoot,
          loop: controllerOptions?.loop,
          frameStep: controllerOptions?.frameStep,
          videoProxies: controllerOptions?.videoProxies,
          onAudioError: controllerOptions?.onAudioError,
          runtime
        })
      )
  };

  Object.defineProperty(host, "__kavio", {
    configurable: true,
    enumerable: false,
    value: runtime,
    writable: false
  });

  return runtime;
}

export interface RenderHarnessHtmlOptions {
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
}

/**
 * Pure render-harness HTML generator (no Node APIs). Produces a page that maps
 * `@kitsra/kavio-core` and the browser renderer to server-vendored module URLs, fetches
 * `/composition.json`, installs the runtime on `window.__kavio`, and signals
 * `window.__kavioReady`. Shared by the CLI `preview` command and the render
 * worker's `PlaywrightDriver` so preview and export paint the identical page.
 */
export function createRenderHarnessHtml(options: RenderHarnessHtmlOptions): string {
  const importmap = JSON.stringify({ imports: { "@kitsra/kavio-core": "/vendor/core/index.js" } });
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Kavio Render Harness</title>
  <script type="importmap">${importmap}</script>
  <style>
    html, body { margin: 0; padding: 0; background: transparent; }
    #stage { width: ${options.width}px; height: ${options.height}px; position: relative; overflow: hidden; }
  </style>
</head>
<body>
  <div id="stage" data-kavio-runtime-root="true"></div>
  <script type="module">
    import { installBrowserRendererRuntime } from "/vendor/browser-renderer/index.js";
    const stage = document.getElementById("stage");
    const runtime = installBrowserRendererRuntime({ root: stage, renderVideoLayers: false });
    const composition = await fetch("/composition.json").then((response) => response.json());
    await runtime.loadComposition(composition);
    window.__kavioReady = true;
  </script>
</body>
</html>
`;
}

export function createBrowserPreviewController(options: BrowserPreviewControllerOptions = {}): BrowserPreviewController {
  const runtime =
    options.runtime ??
    installBrowserRendererRuntime(withDefinedOptions<BrowserRendererOptions>({ document: options.document, root: options.root }));
  const listeners = new Set<(state: Readonly<BrowserPreviewState>) => void>();
  let videoProxies = { ...options.videoProxies };
  function withProxies(doc: KavioDocument): KavioDocument {
    if (!Object.keys(videoProxies).length) return doc;
    const copy = cloneComposition(doc);
    for (const [id, url] of Object.entries(videoProxies)) {
      const asset = copy.assets[id];
      if (asset?.type === "video" && url.trim()) asset.src = url;
    }
    return copy;
  }
  let template: KavioDocument | undefined;
  let stepping = false;
  let destroyed = false;
  let seekGeneration = 0;
  let cancelSeek: (() => void) | undefined;
  function supersedeSeek() {
    seekGeneration++;
    cancelSeek?.();
    cancelSeek = undefined;
  }
  function emit(event: BrowserPlaybackEvent) {
    if (!destroyed) options.onPlaybackEvent?.(event,Object.freeze({...state}));
  }
  const audio = new Map<string, HTMLAudioElement>();
  let audioContext: AudioContext | undefined;
  const routes = new Map<string, {source: MediaElementAudioSourceNode; panner: StereoPannerNode}>();
  const failed = new Set<string>();
  const reportAudio = (id: string, message: string) => {
    if (failed.has(id)) return;
    failed.add(id);
    options.onAudioError?.(id, message);
  };
  function releaseAudio(id: string) {
    const media = audio.get(id);
    if (!media) return;
    audio.delete(id);
    const route = routes.get(id);
    route?.source.disconnect();
    route?.panner.disconnect();
    routes.delete(id);
    media.onerror = null;
    media.pause();
    media.removeAttribute("src");
    media.load();
  }
  function clearAudio() {
    for (const id of audio.keys()) releaseAudio(id);
    failed.clear();
  }
  function syncAudio(seek = false) {
    if (!previewComposition) return;
    const samples = evaluateAudioFrame(previewComposition, state.frame);
    const active = new Set(samples.map(sample => sample.id));
    for (const id of audio.keys()) if (!active.has(id)) releaseAudio(id);
    for (const sample of samples) {
      const { id } = sample;
      let media = audio.get(id);
      if (!media && (!state.playing || failed.has(id))) continue;
      const fresh = !media;
      if (!media) {
        media = getPreviewRoot(options).ownerDocument.createElement("audio");
        audio.set(id, media);
        media.onerror = () => reportAudio(id, "Could not decode this audio asset.");
        media.src = sample.src;
      }
      const node = media;
      try {
        if (fresh && sample.pan) {
          const context = audioContext ??= new AudioContext();
          const panner = context.createStereoPanner();
          panner.channelCountMode = "explicit";
          panner.channelCount = 2;
          panner.pan.value = sample.pan;
          const source = context.createMediaElementSource(node);
          routes.set(id, {source, panner});
          source.connect(panner).connect(context.destination);
          if (context.state === "suspended") void context.resume().catch(() => {
            if (audio.get(id) === node) reportAudio(id, "Could not start stereo playback.");
          });
        }
        node.muted = state.muted;
        node.loop = sample.loop;
        node.volume = Math.min(1, sample.volume * state.volume);
        // The picture advances frameStep frames on each clock tick.
        node.playbackRate = state.playbackRate * frameStep;
        let time = sample.sourceFrame / state.fps;
        if (sample.loop && Number.isFinite(node.duration) && node.duration > 0) time %= node.duration;
        if (fresh || seek || Math.abs(node.currentTime-time) > Math.max(0.08, 2/state.fps))
          node.currentTime = time;
        if (state.playing && node.paused && !node.ended && !failed.has(id)) {
          void node.play().catch((error: unknown) => {
            if (audio.get(id) === node && state.playing && (error as Error)?.name !== "AbortError")
              reportAudio(id, error instanceof Error ? error.message : "Audio playback was blocked.");
          });
        }
      } catch (error) {
        releaseAudio(id);
        reportAudio(id, error instanceof Error ? error.message : "Unsupported audio playback settings.");
      }
    }
  }
  const frameStep = Math.max(1, Math.trunc(options.frameStep ?? 1));
  if (!Number.isSafeInteger(frameStep)) throw new RangeError("Frame step must be finite and safe.");
  let sourceComposition: KavioDocument | undefined;
  let previewComposition: KavioDocument | undefined;
  let cancelPlayback: (() => void) | undefined;

  const state: BrowserPreviewState = {
    loop: options.loop ?? true,
    playbackRate: 1,
    volume: 1,
    muted: false,
    frame: 0,
    playing: false,
    safeZonesVisible: false,
    exportIndex: null,
    exportName: null,
    width: 0,
    height: 0,
    fps: 30,
    durationFrames: 0
  };

  const controls = options.controlsRoot ? createPreviewControls(options.controlsRoot.ownerDocument) : null;
  if (controls && options.controlsRoot) {
    options.controlsRoot.replaceChildren(controls.element);
    controls.bind({
      onFrameInput: (frame) => {
        void setFrame(frame);
      },
      onPlayToggle: () => togglePlayback(),
      onMute: () => { state.muted = !state.muted; syncMute(); syncAudio(); updateControls(); },
      onLoop: () => setLoop(!state.loop),
      onVolume: setVolume,
      onSpeed: rate => { state.playbackRate = rate; syncAudio(true); if (state.playing) schedule(); updateControls(); },
      onFullscreen: () => { void getPreviewRoot(options).requestFullscreen?.().catch(() => {}); },
      onSafeZoneToggle: (visible) => setSafeZonesVisible(visible),
      onExportChange: (selection) => {
        void setPreviewExport(selection);
      }
    });
  }

  async function loadComposition(
    composition: KavioDocument,
    loadOptions: BrowserPreviewLoadOptions = {}
  ): Promise<LoadedComposition> {
    supersedeSeek();
    pause();
    template = cloneComposition(composition);
    sourceComposition = cloneComposition(composition);
    const preview = createExportPreviewComposition(sourceComposition, loadOptions.export ?? 0);
    clearAudio();
    previewComposition = withProxies(preview.composition);
    state.exportIndex = preview.exportIndex;
    state.exportName = preview.exportPreset?.name ?? null;
    const loaded = await runtime.loadComposition(previewComposition);
    updateLoadedState(loaded);
    state.frame = clampFrame(state.frame, state.durationFrames);
    updateControls();
    await renderFrame(state.frame);
    return loaded;
  }

  async function renderFrame(frame = state.frame): Promise<RenderedFrame> {
    assertPreviewLoaded(previewComposition);
    const nextFrame = clampFrame(frame, state.durationFrames);
    const rendered = await runtime.renderFrame(nextFrame);
    state.frame = rendered.frame;
    syncMute();
    syncAudio();
    applyPreviewSafeZones(getPreviewRoot(options), state.safeZonesVisible, rendered);
    updateControls();
    return rendered;
  }

  async function setFrame(frame: number): Promise<RenderedFrame> {
    supersedeSeek();
    const rendered = await renderFrame(frame);
    syncAudio(true);
    if (state.playing) schedule();
    return rendered;
  }

  async function step(delta = frameStep): Promise<RenderedFrame> {
    const next = nextPreviewFrame(state.frame, delta, state.durationFrames, state.loop);
    if (next === null) {
      pause();
      return setFrame(state.frame);
    }

    // Rebase playback and all live audio at the requested frame. Otherwise
    // the next animation callback returns to the pre-step clock.
    return setFrame(next);
  }

  function play(): void {
    assertPreviewLoaded(previewComposition);
    if (state.playing) {
      return;
    }

    supersedeSeek();
    state.playing = true;
    failed.clear();
    syncAudio(true);
    updateControls();
    schedule();
    emit("play");
  }

  function setVolume(volume:number) {
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new RangeError("Volume must be between 0 and 1.");
    state.volume = volume;
    syncMute();
    syncAudio();
    updateControls();
  }

  function setLoop(loop:boolean) {
    if (state.loop !== loop && state.playing) schedule();
    state.loop = loop;
    updateControls();
  }

  function schedule(): void {
    cancelPlayback?.();
    const delay = 1000 / (state.fps * state.playbackRate);
    const origin = performance.now(), initial = state.frame;
    let iteration = 0;
    const advance = (now: number) => {
      if (stepping || !state.playing) return;
      const ticks = Math.max(0,Math.floor((now - origin) / delay));
      const target = initial + ticks * frameStep;
      const next = state.loop ? target % state.durationFrames : Math.min(target, state.durationFrames - 1);
      const ended = !state.loop && target >= state.durationFrames;
      const cycle = Math.floor(target / state.durationFrames);
      const wrapped = state.loop && cycle !== iteration;
      iteration = cycle;
      const notify = () => {
        if (ended) emit("ended");
        else if (wrapped && state.playing) emit("loop");
      };
      if (ended) pause();
      if (next === state.frame) { notify(); return; }
      stepping = true;
      void renderFrame(next).then(notify).catch(() => pause()).finally(() => { stepping = false; });
    };
    const host = getPreviewRoot(options).ownerDocument.defaultView;
    if (host?.requestAnimationFrame) {
      // Sample at presentation time. Using setInterval at 16 ms for a 60 Hz
      // display periodically skips a picture even when the renderer is idle.
      let handle: number;
      const tick = (time: number) => {
        handle = host.requestAnimationFrame(tick);
        advance(time);
      };
      handle = host.requestAnimationFrame(tick);
      cancelPlayback = () => host.cancelAnimationFrame(handle);
    } else {
      const timer = setInterval(() => advance(performance.now()), Math.max(1,delay));
      cancelPlayback = () => clearInterval(timer);
    }
  }

  function pause(): void {
    cancelPlayback?.();
    cancelPlayback = undefined;
    const wasPlaying = state.playing;
    state.playing = false;
    for (const node of audio.values()) node.pause();
    updateControls();
    if (wasPlaying) emit("pause");
  }

  function togglePlayback(force?: boolean): void {
    const shouldPlay = force ?? !state.playing;
    if (shouldPlay) {
      play();
    } else {
      pause();
    }
  }

  function setSafeZonesVisible(visible: boolean): void {
    state.safeZonesVisible = visible;
    if (state.durationFrames > 0) {
      applyPreviewSafeZones(getPreviewRoot(options), visible, {
        frame: state.frame,
        width: state.width,
        height: state.height,
        layers: []
      });
    }
    updateControls();
  }

  async function setPreviewExport(selection: BrowserPreviewExportSelection): Promise<LoadedComposition> {
    assertPreviewLoaded(sourceComposition);
    supersedeSeek();
    pause();
    const preview = createExportPreviewComposition(sourceComposition, selection);
    clearAudio();
    previewComposition = withProxies(preview.composition);
    state.exportIndex = preview.exportIndex;
    state.exportName = preview.exportPreset?.name ?? null;
    const loaded = await runtime.loadComposition(previewComposition);
    updateLoadedState(loaded);
    state.frame = clampFrame(state.frame, state.durationFrames);
    updateControls();
    await renderFrame(state.frame);
    return loaded;
  }

  function syncMute(): void {
    for (const media of getPreviewRoot(options).querySelectorAll<HTMLVideoElement>("[data-kavio-media-type='video']")) {
      media.volume = state.volume;
      media.muted = state.muted || media.dataset.kavioOriginalMuted === "true";
    }
  }

  async function updateProps(values: Record<string, unknown>): Promise<LoadedComposition> {
    assertPreviewLoaded(template);
    const resolved = resolveDocumentProps(template, values);
    if (!resolved.ok) throw new Error(resolved.errors.map(error => error.message).join(", "));
    const resume = state.playing;
    sourceComposition = resolved.value;
    const loaded = await setPreviewExport(state.exportIndex);
    if (resume) play();
    return loaded;
  }

  function destroy(): void {
    destroyed = true;
    supersedeSeek();
    listeners.clear();
    pause();
    clearAudio();
    void audioContext?.close();
    audioContext = undefined;
    applyPreviewSafeZones(getPreviewRoot(options), false, {
      frame: state.frame,
      width: state.width,
      height: state.height,
      layers: []
    });
    controls?.element.remove();
  }

  function updateLoadedState(loaded: LoadedComposition): void {
    state.width = loaded.width;
    state.height = loaded.height;
    state.fps = loaded.fps;
    state.durationFrames = loaded.durationFrames;
  }

  function updateControls(): void {
    controls?.update(state, sourceComposition?.exports ?? []);
    if (listeners.size) {
      const snapshot = Object.freeze({ ...state });
      for (const listener of listeners) listener(snapshot);
    }
  }

  return {
    state,
    controls: controls?.element ?? null,
    loadComposition,
    renderFrame,
    setFrame,
    async seekAndWait(frame, timeoutMs = 5000) {
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError("Choose a positive seek timeout.");
      pause();
      const pending = setFrame(frame);
      const generation = seekGeneration;
      const rendered = await pending;
      const unavailable = () => new Error("The requested video frame is no longer available.");
      if (generation !== seekGeneration || destroyed) throw unavailable();
      const cancels = new Set<() => void>();
      const cancel = () => { for (const stop of cancels) stop(); };
      cancelSeek = cancel;
      const videos = getPreviewRoot(options).querySelectorAll<HTMLVideoElement>("[data-kavio-media-type='video']");
      try {
        await Promise.all(Array.from(videos, video => new Promise<void>((ok, fail) => {
          const stop = () => finish(unavailable());
          cancels.add(stop);
          const requested = video.currentTime;
          const timer = setTimeout(() => finish(new Error("Timed out waiting for preview video.")), timeoutMs);
          function finish(error?: Error) {
            cancels.delete(stop);
            clearTimeout(timer);
            for (const name of ["loadeddata","seeked","error"]) video.removeEventListener(name, check);
            if (error) fail(error); else ok();
          }
          function check() {
            if (video.error) return finish(new Error("Preview video could not be decoded."));
            if (video.seeking || video.readyState < 2) return;
            if (state.frame !== rendered.frame || state.playing || Math.abs(video.currentTime-requested) > 0.5/state.fps)
              return finish(new Error("The requested video frame is no longer available."));
            finish();
          }
          for (const name of ["loadeddata","seeked","error"]) video.addEventListener(name, check);
          check();
        })));
        if (generation !== seekGeneration || destroyed) throw unavailable();
        emit("seeked");
        return rendered;
      } finally {
        if (cancelSeek === cancel) cancelSeek = undefined;
        cancel();
      }
    },
    step,
    play,
    pause,
    togglePlayback,
    updateProps,
    async setVideoProxies(proxies) {
      assertPreviewLoaded(sourceComposition);
      const resume = state.playing;
      videoProxies = { ...proxies };
      const loaded = await setPreviewExport(state.exportIndex);
      if (resume) play();
      return loaded;
    },
    setLoop,
    setVolume,
    setPlaybackRate(rate) {
      if (!Number.isFinite(rate) || rate <= 0 || rate > 16) throw new RangeError("Playback rate must be in (0, 16].");
      state.playbackRate = rate;
      syncAudio(true);
      if (state.playing) schedule();
      updateControls();
    },
    setMuted(muted) { state.muted = muted; syncMute(); syncAudio(); updateControls(); },
    async requestFullscreen() { await getPreviewRoot(options).requestFullscreen(); },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setSafeZonesVisible,
    setPreviewExport,
    destroy
  };
}

export type VideoProxyLadder = Readonly<Record<string, readonly { width: number; src: string }[]>>;

/** Select the smallest supplied picture that covers the displayed video width.
 * Omitted IDs retain their original source, including above the largest proxy. */
export function selectPreviewProxies(ladder: VideoProxyLadder, cssWidth: number, pixelRatio = 1): Record<string, string> {
  const width = Math.ceil(cssWidth * pixelRatio);
  if (!Number.isFinite(width) || cssWidth <= 0 || pixelRatio <= 0) throw new RangeError("Choose a positive preview width and pixel ratio.");
  const selected: Record<string, string> = Object.create(null);
  for (const [id, variants] of Object.entries(ladder)) {
    let best = Infinity;
    const seen = new Set<number>();
    for (const variant of variants) {
      if (!Number.isSafeInteger(variant.width) || variant.width <= 0 || !variant.src.trim() || seen.has(variant.width)) {
        throw new RangeError("Each preview proxy needs a URL and a unique positive integer width per asset.");
      }
      seen.add(variant.width);
      if (variant.width >= width && variant.width < best) {
        best = variant.width;
        selected[id] = variant.src;
      }
    }
  }
  return selected;
}

/** Attach after loading a composition. The caller owns cleanup and supplies the
 * visible viewport, which may be narrower than the unscaled composition root. */
export function observePreviewResolution(
  controller: Pick<BrowserPreviewController, "setVideoProxies">,
  viewport: HTMLElement,
  ladder: VideoProxyLadder,
  onError: (error: unknown) => void
): () => void {
  selectPreviewProxies(ladder, 1);
  const host = viewport.ownerDocument.defaultView;
  if (!host?.ResizeObserver) throw new Error("Adaptive preview requires ResizeObserver.");
  let disposed = false, loading = false;
  let applied: string | undefined;
  let pending: Record<string, string> | undefined;
  async function drain() {
    if (loading) return;
    loading = true;
    try {
      while (pending && !disposed) {
        const proxies = pending;
        pending = undefined;
        const key = JSON.stringify(proxies);
        if (key === applied) continue;
        try {
          await controller.setVideoProxies(proxies);
          applied = key;
        } catch (error) {
          applied = undefined;
          if (!disposed) onError(error);
        }
      }
    } finally { loading = false; }
  }
  function resize() {
    if (disposed) return;
    const width = viewport.getBoundingClientRect().width;
    if (width <= 0) { pending = undefined; return; }
    pending = selectPreviewProxies(ladder, width, host?.devicePixelRatio ?? 1);
    void drain();
  }
  const observer = new host.ResizeObserver(resize);
  observer.observe(viewport);
  host.addEventListener("resize", resize);
  resize();
  return () => {
    disposed = true;
    pending = undefined;
    observer.disconnect();
    host.removeEventListener("resize", resize);
  };
}

export function createExportPreviewComposition(
  composition: KavioDocument,
  selection: BrowserPreviewExportSelection = 0
): ExportPreviewComposition {
  const exportIndex = findPreviewExportIndex(composition.exports, selection);
  const exportPreset = exportIndex === null ? null : (composition.exports[exportIndex] ?? null);
  const preview = cloneComposition(composition);

  if (!exportPreset) {
    return {
      composition: preview,
      exportPreset,
      exportIndex
    };
  }

  preview.composition.width = exportPreset.width;
  preview.composition.height = exportPreset.height;
  preview.composition.fps = exportPreset.fps ?? preview.composition.fps;
  preview.exports = [cloneJson(exportPreset)];
  if (exportPreset.layerOverrides) {
    preview.layers = preview.layers.map((layer) => applyPreviewLayerOverride(layer, exportPreset.layerOverrides?.[layer.id]));
  }

  return {
    composition: preview,
    exportPreset: cloneJson(exportPreset),
    exportIndex
  };
}

export function nextPreviewFrame(
  frame: number,
  delta: number,
  durationFrames: number,
  loop = true
): number | null {
  if (durationFrames <= 0) {
    return null;
  }

  const step = Math.trunc(delta);
  if (step === 0) {
    return clampFrame(frame, durationFrames);
  }

  const next = frame + step;
  if (next >= 0 && next < durationFrames) {
    return next;
  }

  if (!loop) {
    return null;
  }

  return ((next % durationFrames) + durationFrames) % durationFrames;
}

export function applyPreviewSafeZones(root: HTMLElement, visible: boolean, frame: RenderedFrame): void {
  removePreviewSafeZones(root);
  if (!visible) {
    return;
  }

  const stage = root.querySelector<HTMLElement>("[data-kavio-stage='true']");
  if (!stage) {
    return;
  }

  stage.append(createPreviewSafeZoneOverlay(stage.ownerDocument, frame.width, frame.height));
}

export function createPreviewSafeZoneOverlay(document: Document, width: number, height: number): HTMLElement {
  const overlay = document.createElement("div");
  overlay.dataset.kavioPreviewSafeZones = "true";
  overlay.style.position = "absolute";
  overlay.style.inset = "0";
  overlay.style.pointerEvents = "none";
  overlay.style.zIndex = "2147483647";
  overlay.style.boxSizing = "border-box";

  const action = createSafeZoneBox(document, "action", width, height, 0.9, "rgba(0, 200, 255, 0.8)");
  const title = createSafeZoneBox(document, "title", width, height, 0.8, "rgba(255, 214, 0, 0.85)");
  overlay.replaceChildren(action, title);
  return overlay;
}

function renderCompositionFrame(
  composition: KavioDocument,
  frame: number,
  options: BrowserRendererOptions,
  state: BrowserRenderState
): Promise<RenderedFrame> {
  const dimensions = getCanvasDimensions(composition.composition);
  const root = getRenderRoot(options);
  const renderableLayers =
    options.renderVideoLayers === false ? composition.layers.filter((layer) => layer.type !== "video") : composition.layers;
  // When FFmpeg supplies the video, it also owns the background. Painting
  // the export color on this overlay would hide the entire base video.
  const overlay = renderableLayers.length !== composition.layers.length;
  const stage = createStage(root, dimensions, overlay ? "transparent" : composition.exports[0]?.background);
  const transitionStates = activeTransitionRenderStates(composition, frame, dimensions);
  const transitionedOutLayers = completedTransitionOutgoingLayers(composition, frame);
  const layerPromises = renderableLayers.flatMap((layer, index) => {
    const transitionState = transitionStates.get(layer.id);
    if (transitionState !== undefined) {
      return [
        renderLayer(stage.ownerDocument, composition, layer, index, frame, dimensions, {
          videos: state.videos,
          evaluation: transitionState.evaluation,
          transition: transitionState
        })
      ];
    }

    if (!isLayerActive(layer, frame) || transitionedOutLayers.has(layer.id)) {
      return [];
    }

    return isStaticLayer(layer, state.transitionLayerIds)
      ? [renderStaticLayer(stage.ownerDocument, composition, layer, index, frame, dimensions, state)]
      : [renderLayer(stage.ownerDocument, composition, layer, index, frame, dimensions, { videos: state.videos })];
  });

  return Promise.all(layerPromises).then(async (layers) => {
    if (state.videos.size) {
      const shown = new Set(layers.map(l => l.id));
      for (const id of state.videos.keys()) if (!shown.has(id)) state.videos.delete(id);
    }
    stage.replaceChildren(...layers.map((layer) => layer.element));
    root.replaceChildren(stage);
    await waitForDocumentFonts(stage.ownerDocument);
    for (const layer of layers) {
      const paint = fragmentGradients.get(layer.element);
      if (paint) positionFragmentGradient(layer.element, paint);
    }

    return {
      frame,
      width: dimensions.width,
      height: dimensions.height,
      layers
    };
  });
}

function createBrowserRenderState(composition?: KavioDocument): BrowserRenderState {
  const transitionLayerIds = new Set<string>();
  for (const window of compileTransitionOverlapWindows(composition?.tracks)) {
    transitionLayerIds.add(window.previousLayerId);
    transitionLayerIds.add(window.nextLayerId);
  }

  return { staticLayers: new Map(), videos: new Map(), transitionLayerIds };
}

async function renderStaticLayer(
  document: Document,
  composition: KavioDocument,
  layer: KavioLayer,
  index: number,
  frame: number,
  dimensions: CanvasDimensions,
  state: BrowserRenderState
): Promise<RenderedLayer> {
  const evaluation = evaluateLayer(layer, frame, dimensions);
  const cached = state.staticLayers.get(layer.id);
  if (cached !== undefined) {
    return { ...cached, localFrame: evaluation.localFrame, evaluation };
  }

  const rendered = await renderLayer(document, composition, layer, index, frame, dimensions, { evaluation });
  state.staticLayers.set(layer.id, rendered);
  return rendered;
}

function isStaticLayer(layer: KavioLayer, transitionLayerIds: ReadonlySet<string>): boolean {
  if (layer.type === "video" || layer.type === "caption" || transitionLayerIds.has(layer.id)) {
    return false;
  }
  if (layer.type === "text" && layer.textMotion !== undefined) {
    return false;
  }
  if (layer.transitionIn != null || layer.transitionOut != null) {
    return false;
  }
  return layer.keyframes === undefined || Object.values(layer.keyframes).every((keyframes) => (keyframes?.length ?? 0) === 0);
}

async function renderLayer(
  document: Document,
  composition: KavioDocument,
  layer: KavioLayer,
  index: number,
  frame: number,
  dimensions: CanvasDimensions,
  options: { evaluation?: EvaluatedLayer; transition?: TransitionRenderState; videos?: Map<string, HTMLVideoElement> } = {}
): Promise<RenderedLayer> {
  const evaluation = options.evaluation ?? evaluateLayer(layer, frame, dimensions);
  const element = document.createElement("div");
  element.dataset.kavioLayerId = layer.id;
  element.dataset.kavioLayerType = layer.type;
  if (options.transition !== undefined) {
    element.dataset.kavioTransitionSeries = "true";
    element.dataset.kavioTransitionTrack = options.transition.overlap.trackId;
    element.dataset.kavioTransitionClip = options.transition.clipId;
    element.dataset.kavioTransitionRole = options.transition.role;
    element.dataset.kavioTransitionType = options.transition.overlap.transition.type;
  }
  element.style.position = "absolute";
  element.style.boxSizing = "border-box";
  element.style.left = `${evaluation.position.x}px`;
  element.style.top = `${evaluation.position.y}px`;
  element.style.opacity = String(evaluation.opacity);
  if (layer.blendMode) element.style.mixBlendMode = layer.blendMode;
  element.style.zIndex = String(layer.z ?? index);

  applyEvaluatedSize(element, evaluation);
  const content = await applyLayerContent(document, element, composition, layer, evaluation, options.videos);
  const renderedSize = resolveRenderedSize(evaluation, content.intrinsicSize);
  applyRenderedSize(element, evaluation, renderedSize);
  applyLayerTransform(element, evaluation);
  applyLayerReveal(element, evaluation);
  applyLayerFilter(element, evaluation);
  applyLayerWash(document, element, evaluation);
  applyLayerMask(element, composition, evaluation.mask);

  return {
    id: layer.id,
    type: layer.type,
    localFrame: evaluation.localFrame,
    element,
    evaluation
  };
}

function activeTransitionRenderStates(
  composition: KavioDocument,
  frame: number,
  dimensions: CanvasDimensions
): Map<string, TransitionRenderState> {
  const states = new Map<string, TransitionRenderState>();
  const overlaps = evaluateTransitionSeries(composition, frame, dimensions);
  for (const overlap of overlaps) {
    states.set(overlap.previous.layerId, {
      overlap,
      role: "previous",
      clipId: overlap.previous.clipId,
      evaluation: overlap.previous.layer
    });
    states.set(overlap.next.layerId, {
      overlap,
      role: "next",
      clipId: overlap.next.clipId,
      evaluation: overlap.next.layer
    });
  }
  return states;
}

function completedTransitionOutgoingLayers(composition: KavioDocument, frame: number): Set<string> {
  const layerIds = new Set<string>();
  for (const window of compileTransitionOverlapWindows(composition.tracks)) {
    if (frame < window.endFrame) {
      continue;
    }

    const track = composition.tracks?.find((entry) => entry.id === window.trackId);
    const previous = track?.clips.find((clip) => clip.id === window.previousClipId);
    if (previous && previous.layerId !== window.nextLayerId && frame < previous.startFrame + previous.durationFrames) {
      layerIds.add(previous.layerId);
    }
  }
  return layerIds;
}

function applyLayerReveal(element: HTMLElement, evaluation: EvaluatedLayer): void {
  if (!evaluation.reveal && !evaluation.revealShape && !evaluation.revealPattern) {
    return;
  }

  element.style.overflow = "hidden";
  if (evaluation.revealShape) {
    element.style.clipPath = revealShapeClipPath(evaluation.revealShape);
  } else if (evaluation.reveal) {
    const { top, right, bottom, left } = evaluation.reveal;
    element.style.clipPath = `inset(${top}% ${right}% ${bottom}% ${left}%)`;
  }

  if (evaluation.revealPattern?.kind === "clock") {
    element.style.clipPath = clockWipeClipPath(evaluation.revealPattern);
  } else if (evaluation.revealPattern?.kind === "diagonal") {
    element.style.clipPath = diagonalWipeClipPath(evaluation.revealPattern);
  } else if (evaluation.revealPattern) {
    applyRevealPatternMask(element, evaluation.revealPattern);
  }
}

let tintId = 0;
function tintFilter(element: HTMLElement, color: string): string {
  const rgba = parsePaintColor(color);
  if (!rgba) throw new Error("Layer tint requires hex, rgb(), rgba() or transparent.");
  const amount = rgba[3]! / 255;
  const [r,g,b] = rgba.slice(0,3).map(channel => 1-amount + amount*channel/255);
  const ns = "http://www.w3.org/2000/svg";
  const svg = element.ownerDocument.createElementNS(ns,"svg");
  const filter = element.ownerDocument.createElementNS(ns,"filter");
  const matrix = element.ownerDocument.createElementNS(ns,"feColorMatrix");
  svg.setAttribute("width","0");
  svg.setAttribute("height","0");
  svg.style.position = "absolute";
  filter.id = "kavio-tint-" + (++tintId);
  filter.setAttribute("color-interpolation-filters","sRGB");
  matrix.setAttribute("values",[r,0,0,0,0, 0,g,0,0,0, 0,0,b,0,0, 0,0,0,1,0].join(" "));
  filter.append(matrix);
  svg.append(filter);
  element.append(svg);
  return "url(#"+filter.id+")";
}

function applyLayerFilter(element: HTMLElement, evaluation: EvaluatedLayer): void {
  const filters: string[] = [];
  if (evaluation.filter?.blur !== undefined && evaluation.filter.blur > 0) {
    filters.push(`blur(${evaluation.filter.blur}px)`);
  }
  if (evaluation.filter?.grayscale !== undefined && evaluation.filter.grayscale > 0) {
    filters.push(`grayscale(${formatUnit(evaluation.filter.grayscale)})`);
  }

  for (const effect of evaluation.effects ?? []) {
    if (effect.type === "blur") filters.push("blur(" + effect.radius + "px)");
    else if (effect.type === "tint") filters.push(tintFilter(element,effect.color));
    else filters.push(effect.type + "(" + effect.value + ")");
  }
  if (filters.length > 0) {
    element.style.filter = filters.join(" ");
  }
}

function applyLayerWash(document: Document, element: HTMLElement, evaluation: EvaluatedLayer): void {
  if (!evaluation.wash || evaluation.wash.opacity <= 0) {
    return;
  }

  element.style.overflow = "hidden";
  const overlay = document.createElement("div");
  overlay.dataset.kavioTransitionOverlay = "wash";
  overlay.style.position = "absolute";
  overlay.style.inset = "0";
  overlay.style.pointerEvents = "none";
  overlay.style.background = evaluation.wash.color;
  overlay.style.opacity = String(evaluation.wash.opacity);
  overlay.style.zIndex = "2147483647";
  element.append(overlay);
}

function applyLayerMask(
  element: HTMLElement,
  composition: KavioDocument,
  mask: KavioLayerMask | undefined
): void {
  if (!mask) {
    return;
  }

  const source = mask.source;
  element.dataset.kavioMaskKind = source.kind;
  element.dataset.kavioMaskInverted = mask.invert === true ? "true" : "false";
  element.style.overflow = "hidden";

  if (mask.opacity !== undefined) {
    element.dataset.kavioMaskOpacity = formatUnit(mask.opacity);
    const currentOpacity = Number(element.style.opacity || "1");
    if (Number.isFinite(currentOpacity)) {
      element.style.opacity = String(currentOpacity * mask.opacity);
    }
  }

  switch (source.kind) {
    case "shape":
      element.dataset.kavioMaskShape = source.shape;
      applyCssMaskImage(element, shapeMaskImage(source.shape, mask.invert === true));
      break;
    case "asset": {
      const asset = composition.assets[source.asset];
      if (!asset || asset.type !== "image") {
        throw new Error(`Mask source references missing image asset "${source.asset}".`);
      }
      element.dataset.kavioMaskAsset = source.asset;
      element.dataset.kavioMaskMode = source.mode ?? "alpha";
      const image = `url("${escapeCssString(asset.src)}")`;
      // Subtract the sampled image from opaque coverage in layer space.
      applyCssMaskImage(element, mask.invert ? `linear-gradient(white, white), ${image}` : image);
      element.style.maskSize = "100% 100%";
      element.style.webkitMaskSize = "100% 100%";
      const mode = source.mode ?? "alpha";
      element.style.maskMode = mask.invert ? `alpha, ${mode}` : mode;
      element.style.maskComposite = mask.invert ? "subtract" : "add";
      element.style.maskRepeat = "no-repeat";
      element.style.webkitMaskRepeat = "no-repeat";
      break;
    }
    case "procedural":
      element.dataset.kavioMaskType = source.type;
      element.dataset.kavioMaskSeed = String(source.seed);
      const plan = resolveProceduralMask(source);
      applyCssMaskImage(element, proceduralMaskImage(plan, mask.invert === true));
      if (plan.shape === "scanlines") {
        const {offset} = plan;
        element.style.maskPosition = `0 ${offset}px`;
        element.style.webkitMaskPosition = `0 ${offset}px`;
      }
      break;
  }
}

function applyCssMaskImage(element: HTMLElement, image: string): void {
  element.style.maskImage = image;
  element.style.webkitMaskImage = image;
  element.style.maskSize = "100% 100%";
  element.style.webkitMaskSize = "100% 100%";
}

function shapeMaskImage(shape: Extract<KavioLayerMask["source"], { kind: "shape" }>["shape"], inverted: boolean): string {
  const visible = maskColor(!inverted);
  const hidden = maskColor(inverted);
  switch (shape) {
    case "circle":
      return `radial-gradient(circle at 50% 50%, ${visible} 0 50%, ${hidden} 50.5% 100%)`;
    case "diamond":
      return `conic-gradient(from 45deg at 50% 50%, ${hidden} 0 12.5%, ${visible} 12.5% 37.5%, ${hidden} 37.5% 62.5%, ${visible} 62.5% 87.5%, ${hidden} 87.5% 100%)`;
    case "rect":
      return `linear-gradient(${visible}, ${visible})`;
  }
}

function proceduralMaskImage(
  plan: ProceduralMaskPlan,
  inverted: boolean
): string {
  const visible = maskColor(!inverted);
  const hidden = maskColor(inverted);
  switch (plan.shape) {
    case "linearGradient": {
      const {edge} = plan;
      return `linear-gradient(${linearGradientDirection(plan.direction)}, ${hidden} 0%, ${hidden} ${50 - edge}%, ${visible} ${50 + edge}%, ${visible} 100%)`;
    }
    case "radialGradient": {
      const {edge} = plan;
      return `radial-gradient(circle at 50% 50%, ${visible} 0%, ${visible} ${50 - edge}%, ${hidden} ${50 + edge}%, ${hidden} 100%)`;
    }
    case "scanlines": {
      const {period} = plan;
      const line = Math.max(1, Math.floor(period / 2));
      return `repeating-linear-gradient(to bottom, ${visible} 0 ${line}px, ${hidden} ${line}px ${period}px)`;
    }
  }
}

function maskColor(visible: boolean): string {
  return visible ? "#000" : "transparent";
}

function linearGradientDirection(direction: "up" | "down" | "left" | "right"): string {
  switch (direction) {
    case "up":
      return "to top";
    case "down":
      return "to bottom";
    case "left":
      return "to left";
    case "right":
      return "to right";
  }
}

function revealShapeClipPath(reveal: NonNullable<EvaluatedLayer["revealShape"]>): string {
  const progress = Math.max(0, Math.min(1, reveal.progress));
  if (reveal.shape === "diamond") {
    const radius = progress * 100;
    return `polygon(50% ${50 - radius}%, ${50 + radius}% 50%, 50% ${50 + radius}%, ${50 - radius}% 50%)`;
  }

  return `circle(${progress * 75}% at 50% 50%)`;
}

function clockWipeClipPath(reveal: NonNullable<EvaluatedLayer["revealPattern"]>): string {
  const progress = Math.max(0, Math.min(1, reveal.progress));
  if (progress <= 0) {
    return "polygon(50% 50%, 50% 0%, 50% 0%)";
  }
  if (progress >= 1) {
    return "inset(0%)";
  }

  const clockwise = reveal.direction !== "left" && reveal.direction !== "up";
  const steps = Math.max(2, Math.ceil((progress * 360) / 15));
  const points = ["50% 50%"];
  for (let index = 0; index <= steps; index += 1) {
    const angle = -90 + (clockwise ? 1 : -1) * progress * 360 * (index / steps);
    const point = squareEdgePoint(angle);
    points.push(`${point.x}% ${point.y}%`);
  }

  return `polygon(${points.join(", ")})`;
}

function diagonalWipeClipPath(reveal: NonNullable<EvaluatedLayer["revealPattern"]>): string {
  const progress = Math.max(0, Math.min(1, reveal.progress));
  if (progress <= 0) {
    return "inset(100%)";
  }
  if (progress >= 1) {
    return "inset(0%)";
  }

  const extent = progress * 2;
  const points = extent <= 1
    ? [{ x: 0, y: 0 }, { x: extent * 100, y: 0 }, { x: 0, y: extent * 100 }]
    : [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: (extent - 1) * 100 }, { x: (extent - 1) * 100, y: 100 }, { x: 0, y: 100 }];
  const corner = reveal.corner ?? "top-left";
  const transformed = points.map(({ x, y }) => ({
    x: corner === "top-right" || corner === "bottom-right" ? 100 - x : x,
    y: corner === "bottom-left" || corner === "bottom-right" ? 100 - y : y
  }));
  return `polygon(${transformed.map(({ x, y }) => `${formatUnit(x)}% ${formatUnit(y)}%`).join(", ")})`;
}

function squareEdgePoint(angleDegrees: number): { x: number; y: number } {
  const angle = (angleDegrees * Math.PI) / 180;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const scale = 50 / Math.max(Math.abs(dx), Math.abs(dy));

  return {
    x: 50 + dx * scale,
    y: 50 + dy * scale
  };
}

function applyRevealPatternMask(element: HTMLElement, reveal: NonNullable<EvaluatedLayer["revealPattern"]>): void {
  if (reveal.kind === "clock" || reveal.kind === "diagonal") {
    return;
  }

  const progress = Math.max(0, Math.min(1, reveal.progress));
  const rows = Math.max(1, Math.min(32, Math.round(reveal.rows)));
  const columns = Math.max(1, Math.min(32, Math.round(reveal.columns)));
  const total = rows * columns;
  const masks: string[] = [];
  const sizes: string[] = [];
  const positions: string[] = [];
  const tileWidth = 100 / columns;
  const tileHeight = 100 / rows;

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const order = reveal.kind === "tiles" ? centeredTileOrder(row, column, rows, columns) : directionalTileOrder(row, column, rows, columns, reveal.direction);
      const tileProgress = reveal.kind === "bars" ? progress : staggeredTileProgress(progress, order, total, reveal.kind);
      if (tileProgress <= 0) {
        continue;
      }

      const placement = tileMaskPlacement(row, column, tileWidth, tileHeight, tileProgress, reveal.direction, reveal.kind);
      masks.push("linear-gradient(#000 0 0)");
      sizes.push(`${placement.width}% ${placement.height}%`);
      // Percentage positions use the space left after sizing the mask.
      const x = placement.width >= 100 ? 0 : placement.x * 100 / (100 - placement.width);
      const y = placement.height >= 100 ? 0 : placement.y * 100 / (100 - placement.height);
      positions.push(`${x}% ${y}%`);
    }
  }

  if (masks.length === 0) {
    element.style.clipPath = "inset(100%)";
    return;
  }

  setMaskProperty(element, "mask-image", masks.join(", "));
  setMaskProperty(element, "mask-size", sizes.join(", "));
  setMaskProperty(element, "mask-position", positions.join(", "));
  setMaskProperty(element, "mask-repeat", masks.map(() => "no-repeat").join(", "));
}

function staggeredTileProgress(progress: number, order: number, total: number, kind: "grid" | "tiles" | "bars"): number {
  if (kind === "bars") {
    return progress;
  }

  const spread = kind === "tiles" ? 0.55 : 0.75;
  const delay = total <= 1 ? 0 : (order / (total - 1)) * spread;
  return Math.max(0, Math.min(1, (progress - delay) / (1 - delay)));
}

function directionalTileOrder(row: number, column: number, rows: number, columns: number, direction: string): number {
  switch (direction) {
    case "left":
      return row * columns + (columns - 1 - column);
    case "up":
      return column * rows + (rows - 1 - row);
    case "down":
      return column * rows + row;
    case "right":
    default:
      return row * columns + column;
  }
}

function centeredTileOrder(row: number, column: number, rows: number, columns: number): number {
  const centerRow = (rows - 1) / 2;
  const centerColumn = (columns - 1) / 2;
  const distance = Math.hypot(row - centerRow, column - centerColumn);
  const maxDistance = Math.hypot(centerRow, centerColumn) || 1;
  return Math.round((distance / maxDistance) * (rows * columns - 1));
}

function tileMaskPlacement(
  row: number,
  column: number,
  tileWidth: number,
  tileHeight: number,
  progress: number,
  direction: string,
  kind: string
): { x: number; y: number; width: number; height: number } {
  if (kind === "tiles") {
    const width = tileWidth * progress;
    const height = tileHeight * progress;
    return {
      x: column * tileWidth + (tileWidth - width) / 2,
      y: row * tileHeight + (tileHeight - height) / 2,
      width,
      height
    };
  }

  if (direction === "up" || direction === "down") {
    const height = tileHeight * progress;
    return {
      x: column * tileWidth,
      y: direction === "up" ? (row + 1) * tileHeight - height : row * tileHeight,
      width: tileWidth,
      height
    };
  }

  const width = tileWidth * progress;
  return {
    x: direction === "left" ? (column + 1) * tileWidth - width : column * tileWidth,
    y: row * tileHeight,
    width,
    height: tileHeight
  };
}

function setMaskProperty(element: HTMLElement, property: string, value: string): void {
  element.style.setProperty(property, value);
  element.style.setProperty(`-webkit-${property}`, value);
}

async function applyLayerContent(
  document: Document,
  element: HTMLElement,
  composition: KavioDocument,
  layer: KavioLayer,
  evaluation: EvaluatedLayer,
  videos?: Map<string, HTMLVideoElement>
): Promise<RenderedContent> {
  switch (layer.type) {
    case "text":
      applyTextStyle(element, layer.style);
      applyTextContent(document, element, layer, evaluation);
      if (layer.style?.gradient && layer.textMotion) {
        // Each animated span owns its paint. A second layer beneath it
        // would double alpha on translucent ink or expose hidden fragments.
        element.style.backgroundImage = "none";
        element.style.backgroundClip = "border-box";
        fragmentGradients.set(element, gradientImage(layer.style.gradient));
      }
      return {};
    case "caption":
      applyCaptionContent(document, element, layer, evaluation.caption);
      return {};
    case "shape":
      element.dataset.kavioShape = layer.shape;
      element.style.backgroundColor = layer.gradient ? "transparent" : layer.fill ?? "transparent";
      if (layer.gradient) {
        element.style.backgroundOrigin = "border-box";
        element.style.backgroundImage = gradientImage(layer.gradient);
      }
      element.style.borderRadius = layer.shape === "circle" ? "50%" : layer.radius === undefined ? "0" : `${layer.radius}px`;
      if (layer.stroke) {
        element.style.border = `${layer.stroke.width}px solid ${layer.stroke.color}`;
      } else {
        element.style.border = "0 solid transparent";
      }
      return {};
    case "image":
      return applyImageContent(document, element, composition, layer);
    case "video":
      return applyVideoContent(document, element, composition, layer, evaluation, videos);
  }
}



function applyTextContent(
  document: Document,
  element: HTMLElement,
  layer: KavioTextLayer,
  evaluation: EvaluatedLayer
): void {
  const motion = layer.textMotion;
  if (!motion) {
    element.textContent = layer.text;
    return;
  }

  applyTextMotionRestingBox(element, motion, evaluation);
  const split = motion.split ?? defaultTextMotionSplit(motion.type);
  const fragments = splitTextMotionFragments(layer.text, split);
  const animatableCount = fragments.filter((fragment) => fragment.animatable).length;
  let animatableIndex = 0;
  const nodes: Node[] = [];

  element.dataset.kavioTextMotionType = motion.type;
  element.dataset.kavioTextMotionSplit = split;
  element.dataset.kavioTextMotionPreserveLayout = String(motion.preserveLayout !== false);

  for (const fragment of fragments) {
    if (!fragment.animatable) {
      nodes.push(document.createTextNode(fragment.text));
      if (fragment.breakAfter) {
        nodes.push(document.createTextNode("\n"));
      }
      continue;
    }

    const fragmentIndex = animatableIndex;
    animatableIndex += 1;
    const span = document.createElement("span");
    span.dataset.kavioTextFragmentIndex = String(fragmentIndex);
    span.dataset.kavioTextFragmentOrder = String(textMotionOrderIndex(fragmentIndex, animatableCount, motion.origin));
    span.style.display = "inline-block";
    span.style.whiteSpace = split === "line" ? "pre-wrap" : "pre";
    span.textContent = renderTextMotionFragmentText(fragment.text, fragmentIndex, evaluation.localFrame, motion, animatableCount);
    applyTextMotionFragmentStyle(span, fragmentIndex, animatableCount, evaluation.localFrame, motion);
    nodes.push(span);

    if (fragment.breakAfter) {
      nodes.push(document.createTextNode("\n"));
    }
  }

  element.replaceChildren(...nodes);
}

function applyTextMotionRestingBox(element: HTMLElement, motion: KavioTextMotion, evaluation: EvaluatedLayer): void {
  if (motion.restingBox?.width !== undefined && evaluation.size.width === null) {
    element.style.width = `${motion.restingBox.width}px`;
  }

  if (motion.restingBox?.height !== undefined && evaluation.size.height === null) {
    element.style.height = `${motion.restingBox.height}px`;
  }
}

function applyTextMotionFragmentStyle(
  element: HTMLElement,
  index: number,
  count: number,
  localFrame: number,
  motion: KavioTextMotion
): void {
  const progress = textMotionFragmentProgress(index, count, localFrame, motion);
  element.dataset.kavioTextFragmentState = progress >= 1 ? "complete" : progress > 0 ? "active" : "pending";

  switch (motion.type) {
    case "typeOn":
      element.style.opacity = localFrame >= textMotionDelayFrame(index, count, motion) ? "1" : "0";
      return;
    case "cascade":
    case "trackingIn": {
      const paint = textMotionFragmentPaint(index, count, progress, motion);
      element.style.opacity = String(paint.opacity);
      element.style.transform = motion.type === "trackingIn"
        ? `translateX(${paint.x}px)`
        : `translate(${paint.x}px, ${paint.y}px)`;
      return;
    }
    case "scramble":
      element.style.opacity = localFrame >= textMotionDelayFrame(index, count, motion) ? "1" : "0";
      return;
    case "highlightSweep":
      applyHighlightSweepStyle(element, index, count, localFrame, motion);
      return;
  }
}

function applyHighlightSweepStyle(
  element: HTMLElement,
  index: number,
  count: number,
  localFrame: number,
  motion: KavioTextMotion
): void {
  const {center, radius} = textMotionSweep(count, localFrame, motion);
  const order = textMotionOrderIndex(index, count, motion.origin);
  element.style.opacity = "1";
  if (Math.abs(order - center) <= radius) {
    element.dataset.kavioTextFragmentState = "active";
    element.style.backgroundColor = motion.color ?? "rgba(255, 214, 0, 0.55)";
  }
}

function gradientImage(paint: KavioShapeGradient): string {
  const stops = paint.stops.map(stop => `${stop.color} ${stop.offset * 100}%`).join(", ");
  return paint.kind === "linear"
    ? `linear-gradient(${paint.angle ?? 180}deg in srgb, ${stops})`
    : `radial-gradient(ellipse 50% 50% at center in srgb, ${stops})`;
}

function clipGradientToInk(element: HTMLElement, image: string): void {
  // The final transparent image keeps the background color on the full box.
  element.style.backgroundImage = image + ", none";
  element.style.backgroundClip = "text, border-box";
  element.style.backgroundOrigin = "border-box";
  element.style.backgroundRepeat = "no-repeat";
  element.style.color = "transparent";
}

const fragmentGradients = new WeakMap<HTMLElement, string>();

function positionFragmentGradient(element: HTMLElement, image: string): void {
  // Inline blocks with transforms paint separately. Use the same gradient
  // coordinates for every fragment, including its animated translation.
  const size = `${element.offsetWidth}px ${element.offsetHeight}px`;
  const spans = Array.from(element.querySelectorAll<HTMLElement>("[data-kavio-text-fragment-index]"));
  const positions = spans.map(span => {
    const shift = new DOMMatrixReadOnly(span.style.transform || undefined);
    return `${-span.offsetLeft - shift.e}px ${-span.offsetTop - shift.f}px`;
  });
  spans.forEach((span, i) => {
    clipGradientToInk(span, image);
    span.style.backgroundSize = size;
    span.style.backgroundPosition = positions[i]!;
  });
}

function applyTextStyle(element: HTMLElement, style: KavioTextStyle | undefined): void {
  const wrap = style?.wrap !== false;
  element.style.whiteSpace = wrap ? "pre-wrap" : "pre";
  element.style.overflowWrap = wrap ? "break-word" : "normal";
  element.style.color = style?.color ?? "currentColor";
  element.style.fontFamily = style?.fontFamily ?? "sans-serif";
  element.style.fontSize = `${style?.fontSize ?? 16}px`;
  element.style.fontWeight = style?.fontWeight === undefined ? "400" : String(style.fontWeight);
  element.style.fontStyle = style?.fontStyle ?? "normal";
  element.style.lineHeight = style?.lineHeight === undefined ? "normal" : String(style.lineHeight);
  element.style.letterSpacing = style?.letterSpacing === undefined ? "normal" : `${style.letterSpacing}px`;
  element.style.textAlign = style?.align ?? "left";
  element.style.direction = style?.direction ?? "";
  element.style.backgroundColor = style?.background ?? "transparent";
  if (style?.gradient) clipGradientToInk(element, gradientImage(style.gradient));
  element.style.padding = style?.padding === undefined ? "0" : `${style.padding}px`;

  if (style?.maxLines !== undefined && style.maxLines > 0) {
    element.style.display = "-webkit-box";
    element.style.overflow = "hidden";
    element.style.setProperty("-webkit-box-orient", "vertical");
    element.style.setProperty("-webkit-line-clamp", String(style.maxLines));
  } else {
    element.style.display = "block";
  }

  if (style?.stroke) {
    element.style.setProperty("-webkit-text-stroke", `${style.stroke.width}px ${style.stroke.color}`);
  } else {
    element.style.setProperty("-webkit-text-stroke", "0 transparent");
  }

  if (style?.shadow) {
    element.style.textShadow = `${style.shadow.x}px ${style.shadow.y}px ${style.shadow.blur}px ${style.shadow.color}`;
  } else {
    element.style.textShadow = "none";
  }
}

function createStage(root: HTMLElement, dimensions: CanvasDimensions, background: string | null | undefined): HTMLElement {
  const stage = root.ownerDocument.createElement("div");
  stage.dataset.kavioStage = "true";
  stage.style.position = "relative";
  stage.style.overflow = "hidden";
  stage.style.isolation = "isolate";
  stage.style.width = `${dimensions.width}px`;
  stage.style.height = `${dimensions.height}px`;
  stage.style.background = background === null || background === "transparent" ? "transparent" : (background ?? "transparent");
  return stage;
}

interface PreviewControlBindings {
  onFrameInput(frame: number): void;
  onPlayToggle(): void;
  onMute(): void;
  onVolume(volume:number): void;
  onLoop(): void;
  onSpeed(rate: number): void;
  onFullscreen(): void;
  onSafeZoneToggle(visible: boolean): void;
  onExportChange(selection: BrowserPreviewExportSelection): void;
}

interface PreviewControls {
  readonly element: HTMLElement;
  bind(bindings: PreviewControlBindings): void;
  update(state: BrowserPreviewState, exports: KavioExportPreset[]): void;
}

function createPreviewControls(document: Document): PreviewControls {
  const element = document.createElement("div");
  element.dataset.kavioPreviewControls = "true";
  element.style.display = "grid";
  element.style.gridTemplateColumns = "auto minmax(160px, 1fr) auto auto auto";
  element.style.gap = "8px";
  element.style.alignItems = "center";

  const playButton = document.createElement("button");
  playButton.type = "button";
  playButton.dataset.kavioPreviewControl = "play";

  const scrubber = document.createElement("input");
  scrubber.type = "range";
  scrubber.min = "0";
  scrubber.step = "1";
  scrubber.dataset.kavioPreviewControl = "scrubber";

  const frameOutput = document.createElement("output");
  frameOutput.dataset.kavioPreviewControl = "frame";

  const safeZonesLabel = document.createElement("label");
  safeZonesLabel.dataset.kavioPreviewControl = "safe-zones";
  const safeZones = document.createElement("input");
  safeZones.type = "checkbox";
  safeZonesLabel.append(safeZones);
  safeZonesLabel.append(document.createTextNode(" Safe zones"));

  const exportSelect = document.createElement("select");
  exportSelect.dataset.kavioPreviewControl = "export";

  const volume = document.createElement("input");
  volume.type = "range";
  volume.min = "0";
  volume.max = "1";
  volume.step = "0.01";
  volume.dataset.kavioPreviewControl = "volume";
  volume.setAttribute("aria-label","Playback volume");
  volume.style.width = "100%";
  const mute = document.createElement("button"), loop = document.createElement("button");
  const fullscreen = document.createElement("button"), speed = document.createElement("select");
  mute.type = loop.type = fullscreen.type = "button";
  mute.dataset.kavioPreviewControl = "mute";
  loop.dataset.kavioPreviewControl = "loop";
  fullscreen.dataset.kavioPreviewControl = "fullscreen";
  fullscreen.textContent = "Full screen";
  speed.dataset.kavioPreviewControl = "speed";
  speed.setAttribute("aria-label","Playback speed");
  scrubber.setAttribute("aria-label","Frame");
  exportSelect.setAttribute("aria-label","Export preset");
  for (const rate of [0.25,0.5,1,1.5,2,4]) {
    const option = document.createElement("option");
    option.value = String(rate);
    option.textContent = rate + "×";
    speed.append(option);
  }
  let previousExports: KavioExportPreset[] | undefined;
  let previousSelection: number | null | undefined;
  element.replaceChildren(playButton, scrubber, frameOutput, safeZonesLabel, exportSelect, mute, volume, speed, loop, fullscreen);

  return {
    element,
    bind(bindings) {
      scrubber.addEventListener("input", () => bindings.onFrameInput(Number(scrubber.value)));
      playButton.addEventListener("click", () => bindings.onPlayToggle());
      mute.addEventListener("click", () => bindings.onMute());
      volume.addEventListener("input", () => bindings.onVolume(Number(volume.value)));
      loop.addEventListener("click", () => bindings.onLoop());
      fullscreen.addEventListener("click", () => bindings.onFullscreen());
      speed.addEventListener("change", () => bindings.onSpeed(Number(speed.value)));
      safeZones.addEventListener("change", () => bindings.onSafeZoneToggle(safeZones.checked));
      exportSelect.addEventListener("change", () => {
        const value = exportSelect.value;
        bindings.onExportChange(value === "" ? null : Number(value));
      });
    },
    update(state, exports) {
      playButton.textContent = state.playing ? "Pause" : "Play";
      scrubber.max = String(Math.max(0, state.durationFrames - 1));
      scrubber.value = String(clampFrame(state.frame, state.durationFrames));
      frameOutput.textContent = `${state.frame + 1}/${Math.max(1, state.durationFrames)}`;
      safeZones.checked = state.safeZonesVisible;
      volume.value = String(state.volume);
      mute.textContent = state.muted ? "Unmute" : "Mute";
      loop.textContent = state.loop ? "Loop on" : "Loop off";
      speed.value = String(state.playbackRate);
      if (previousExports !== exports || previousSelection !== state.exportIndex) {
        replaceExportOptions(document, exportSelect, exports, state.exportIndex);
        previousExports = exports;
        previousSelection = state.exportIndex;
      }
    }
  };
}

function replaceExportOptions(
  document: Document,
  select: HTMLSelectElement,
  exports: KavioExportPreset[],
  selectedIndex: number | null
): void {
  const options = exports.map((preset, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${preset.name} (${preset.width}x${preset.height})`;
    option.selected = selectedIndex === index;
    return option;
  });

  select.replaceChildren(...options);
}

function createSafeZoneBox(
  document: Document,
  zone: string,
  width: number,
  height: number,
  scale: number,
  color: string
): HTMLElement {
  const box = document.createElement("div");
  const zoneWidth = Math.round(width * scale);
  const zoneHeight = Math.round(height * scale);
  box.dataset.kavioPreviewSafeZone = zone;
  box.style.position = "absolute";
  box.style.left = `${Math.round((width - zoneWidth) / 2)}px`;
  box.style.top = `${Math.round((height - zoneHeight) / 2)}px`;
  box.style.width = `${zoneWidth}px`;
  box.style.height = `${zoneHeight}px`;
  box.style.border = `1px dashed ${color}`;
  box.style.boxSizing = "border-box";
  return box;
}

function removePreviewSafeZones(root: HTMLElement): void {
  for (const overlay of root.querySelectorAll<HTMLElement>("[data-kavio-preview-safe-zones='true']")) {
    overlay.remove();
  }
}

function getPreviewRoot(options: BrowserPreviewControllerOptions): HTMLElement {
  if (options.root) {
    return options.root;
  }

  return getRenderRoot(withDefinedOptions<BrowserRendererOptions>({ document: options.document }));
}

function findPreviewExportIndex(exports: KavioExportPreset[], selection: BrowserPreviewExportSelection): number | null {
  if (selection === null || selection === undefined) {
    return null;
  }

  if (typeof selection === "number") {
    if (!Number.isInteger(selection) || selection < 0 || selection >= exports.length) {
      throw new Error(`Unknown export preset index "${selection}".`);
    }
    return selection;
  }

  const index = exports.findIndex((preset) => preset.name === selection);
  if (index < 0) {
    throw new Error(`Unknown export preset "${selection}".`);
  }
  return index;
}

function applyPreviewLayerOverride(layer: KavioLayer, override: KavioLayerOverride | undefined): KavioLayer {
  if (!override) {
    return layer;
  }

  return {
    ...layer,
    ...cloneJson(override),
    id: layer.id,
    type: layer.type
  } as KavioLayer;
}

function assertPreviewLoaded<T>(value: T | undefined): asserts value is T {
  if (!value) {
    throw new Error("No preview composition loaded.");
  }
}

function clampFrame(frame: number, durationFrames: number): number {
  if (durationFrames <= 0) {
    return 0;
  }

  if (!Number.isFinite(frame)) {
    return 0;
  }

  return Math.min(Math.max(0, Math.trunc(frame)), durationFrames - 1);
}

function emptyCompositionResources(): CompositionResources {
  return {
    ready: Promise.resolve(),
    fontFaces: []
  };
}

function prepareCompositionResources(composition: KavioDocument, options: BrowserRendererOptions): CompositionResources {
  const document = getOptionalRuntimeDocument(options);
  if (!document) {
    return emptyCompositionResources();
  }

  const fontFaces: FontFace[] = [];
  const ready = Promise.all([loadFontAssets(document, composition, fontFaces), preloadImageAssets(document, composition)]).then(
    () => undefined
  );

  return {
    ready,
    fontFaces,
    document
  };
}

function releaseCompositionResources(resources: CompositionResources): void {
  const fonts = resources.document?.fonts;
  if (!fonts) {
    return;
  }

  for (const face of resources.fontFaces) {
    fonts.delete(face);
  }
}

async function loadFontAssets(document: Document, composition: KavioDocument, fontFaces: FontFace[]): Promise<void> {
  const fontAssets = Object.values(composition.assets).filter((asset): asset is KavioFontAsset => asset.type === "font");
  if (fontAssets.length === 0) {
    await waitForDocumentFonts(document);
    return;
  }

  const fonts = document.fonts;
  const FontFaceConstructor = getFontFaceConstructor(document);
  if (!fonts || !FontFaceConstructor) {
    throw new Error("Font assets require the CSS Font Loading API to avoid silent system fallback.");
  }

  await Promise.all(
    fontAssets.map(async (asset) => {
      const face = new FontFaceConstructor(asset.family, `url("${escapeCssString(asset.src)}")`, fontDescriptors(asset));
      fonts.add(face);
      fontFaces.push(face);
      await face.load();
    })
  );
  await fonts.ready;
}

function getFontFaceConstructor(document: Document): typeof FontFace | undefined {
  return document.defaultView?.FontFace ?? (typeof FontFace === "undefined" ? undefined : FontFace);
}

function fontDescriptors(asset: KavioFontAsset): FontFaceDescriptors {
  const descriptors: FontFaceDescriptors = {};
  if (asset.weight !== undefined) {
    descriptors.weight = String(asset.weight);
  }
  if (asset.style !== undefined) {
    descriptors.style = asset.style;
  }
  return descriptors;
}

async function preloadImageAssets(document: Document, composition: KavioDocument): Promise<void> {
  await Promise.all(
    Object.entries(composition.assets)
      .filter((entry): entry is [string, KavioImageAsset] => entry[1].type === "image")
      .map(([assetId, asset]) => decodeImageSource(document, asset.src, `image asset "${assetId}"`))
  );
}

async function applyImageContent(
  document: Document,
  element: HTMLElement,
  composition: KavioDocument,
  layer: Extract<KavioLayer, { type: "image" }>
): Promise<RenderedContent> {
  const asset = composition.assets[layer.asset];
  if (!asset || asset.type !== "image") {
    throw new Error(`Image layer "${layer.id}" references missing image asset "${layer.asset}".`);
  }

  const image = document.createElement("img");
  image.alt = "";
  image.decoding = "sync";
  image.draggable = false;
  image.src = asset.src;
  applyMediaPlaceholderContent(element, layer.asset, layer.fit);
  applyImageFit(image, layer.fit ?? "cover");
  element.replaceChildren(image);
  await decodeImageElement(image, `image asset "${layer.asset}"`);

  return {
    intrinsicSize: {
      width: image.naturalWidth,
      height: image.naturalHeight
    }
  };
}

function applyVideoContent(
  document: Document,
  element: HTMLElement,
  composition: KavioDocument,
  layer: Extract<KavioLayer, { type: "video" }>,
  evaluation: EvaluatedLayer,
  videos?: Map<string, HTMLVideoElement>
): RenderedContent {
  const asset = composition.assets[layer.asset];
  if (!asset || asset.type !== "video") {
    throw new Error(`Video layer "${layer.id}" references missing video asset "${layer.asset}".`);
  }

  let video = videos?.get(layer.id);
  if (!video) {
    video = document.createElement("video");
    video.src = asset.src;
    videos?.set(layer.id,video);
  }
  video.muted = layer.muted ?? true;
  video.dataset.kavioOriginalMuted = String(video.muted);
  const fps = composition.composition.fps;
  const node = video;
  const seekPicture = () => {
    const end = asset.trimEndFrames ?? (asset.loop && Number.isFinite(node.duration) && node.duration > 0
      ? Math.ceil(node.duration * fps - 1e-7) : undefined);
    const time = videoSourceFrame(layer, evaluation.localFrame, asset.trimStartFrames, end, asset.loop) / fps;
    if (node.currentTime !== time) node.currentTime = time;
  };
  // Replace pending seeks when a paused player scrubs before metadata arrives.
  node.onloadedmetadata = asset.loop && asset.trimEndFrames == null && !Number.isFinite(node.duration) ? seekPicture : null;
  seekPicture();
  video.loop = false;
  video.preload = "auto";
  video.playsInline = true;
  video.dataset.kavioMediaType = "video";

  applyMediaPlaceholderContent(element, layer.asset, layer.fit);
  applyMediaFit(video, layer.fit ?? "cover");
  applyVideoCropPreview(element, video, (layer.fit ?? "cover") === "cover" ? layer.crop : undefined, evaluation.localFrame);
  element.replaceChildren(video);

  return {};
}

function applyMediaPlaceholderContent(
  element: HTMLElement,
  assetId: string,
  fit: Extract<KavioLayer, { type: "image" | "video" }>["fit"]
): void {
  element.dataset.kavioAsset = assetId;
  element.dataset.kavioFit = fit ?? "cover";
  element.style.overflow = "hidden";
}

function applyImageFit(image: HTMLImageElement, fit: NonNullable<Extract<KavioLayer, { type: "image" }>["fit"]>): void {
  applyMediaFit(image, fit);
}

function applyMediaFit(media: HTMLImageElement | HTMLVideoElement, fit: NonNullable<Extract<KavioLayer, { type: "image" | "video" }>["fit"]>): void {
  media.style.display = "block";
  media.style.width = "100%";
  media.style.height = "100%";
  media.style.objectFit = fit;
  media.style.objectPosition = "center center";
  media.style.pointerEvents = "none";
  media.style.userSelect = "none";
}

function applyVideoCropPreview(
  element: HTMLElement,
  video: HTMLVideoElement,
  crop: KavioVideoCrop | undefined,
  localFrame: number
): void {
  if (crop?.mode !== "subject") {
    element.dataset.kavioCropMode = crop?.mode ?? "center";
    return;
  }

  const focus = evaluateSubjectCropFocus(crop, localFrame);
  const xPercent = `${formatPercent(focus.x)}%`;
  const yPercent = `${formatPercent(focus.y)}%`;
  element.dataset.kavioCropMode = "subject";
  element.dataset.kavioSubjectX = formatUnit(focus.x);
  element.dataset.kavioSubjectY = formatUnit(focus.y);
  video.style.objectPosition = `${xPercent} ${yPercent}`;
}

function formatUnit(value: number): string {
  return String(Number(value.toFixed(4)));
}

function formatPercent(value: number): string {
  return String(Number((value * 100).toFixed(4)));
}

async function decodeImageSource(document: Document, src: string, label: string): Promise<void> {
  const image = document.createElement("img");
  image.decoding = "sync";
  image.src = src;
  await decodeImageElement(image, label);
}

async function decodeImageElement(image: HTMLImageElement, label: string): Promise<void> {
  try {
    if (typeof image.decode === "function") {
      await image.decode();
    } else {
      await waitForImageLoad(image);
    }
  } catch (error) {
    if (!image.complete || image.naturalWidth <= 0) {
      throw new Error(`Failed to decode ${label}.`, { cause: error });
    }
  }

  if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
    throw new Error(`Failed to decode ${label}.`);
  }
}

function waitForImageLoad(image: HTMLImageElement): Promise<void> {
  if (image.complete && image.naturalWidth > 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    image.addEventListener("load", () => resolve(), { once: true });
    image.addEventListener("error", () => reject(new Error("Image load failed.")), { once: true });
  });
}

function applyCaptionContent(
  document: Document,
  element: HTMLElement,
  layer: KavioCaptionLayer,
  caption: EvaluatedCaptionState | undefined
): void {
  applyTextStyle(element, layer.style);
  if (layer.style?.maxCharsPerLine && layer.style.maxCharsPerLine > 0) {
    element.style.maxWidth = `${layer.style.maxCharsPerLine}ch`;
  }

  if (!caption?.visible) {
    element.textContent = "";
    element.dataset.kavioCaptionVisible = "false";
    return;
  }

  element.dataset.kavioCaptionVisible = "true";
  element.dataset.kavioCaptionCueIndex = String(caption.cueIndex ?? "");
  element.dataset.kavioCaptionHighlightMode = caption.highlightMode;

  if (caption.highlightMode === "word" && caption.words.length > 0) {
    renderCaptionWords(document, element, caption, layer.style);
    return;
  }

  const text = wrapCaptionText(caption.lineText, layer.style);
  if (caption.highlightMode === "line") {
    const highlight = document.createElement("span");
    highlight.textContent = text;
    applyCaptionHighlightStyle(highlight, layer.style);
    element.replaceChildren(highlight);
    return;
  }

  element.textContent = text;
}

function renderCaptionWords(
  document: Document,
  element: HTMLElement,
  caption: EvaluatedCaptionState,
  style: KavioCaptionStyle | undefined
): void {
  const nodes: Node[] = [];
  const gaps = captionWordGaps(caption.lineText, caption.words);
  caption.words.forEach((word, index) => {
    const gap = gaps[index];
    if (gap) nodes.push(document.createTextNode(gap));

    const span = document.createElement("span");
    span.textContent = word.text;
    span.dataset.kavioCaptionWordIndex = String(word.index);
    span.dataset.kavioCaptionWordState = word.state;
    if (word.active) {
      span.dataset.kavioCaptionWordActive = "true";
      applyCaptionHighlightStyle(span, style);
    }
    nodes.push(span);
  });

  const suffix = gaps[caption.words.length];
  if (suffix) nodes.push(document.createTextNode(suffix));
  element.replaceChildren(...nodes);
}

function applyCaptionHighlightStyle(element: HTMLElement, style: KavioCaptionStyle | undefined): void {
  const highlight = style?.highlight;
  element.style.color = highlight?.color ?? style?.color ?? (style?.gradient ? "#000000" : "currentColor");
  if (highlight?.scale !== undefined && highlight.scale !== 1) {
    element.style.display = "inline-block";
    element.style.transform = `scale(${highlight.scale})`;
    element.style.transformOrigin = "center";
  }
}

function applyEvaluatedSize(element: HTMLElement, evaluation: EvaluatedLayer): void {
  if (evaluation.size.width !== null) {
    element.style.width = `${evaluation.size.width}px`;
  }

  if (evaluation.size.height !== null) {
    element.style.height = `${evaluation.size.height}px`;
  }
}

function resolveRenderedSize(evaluation: EvaluatedLayer, intrinsicSize: Size | undefined): EvaluatedLayer["size"] {
  if (!intrinsicSize || intrinsicSize.width <= 0 || intrinsicSize.height <= 0) {
    return evaluation.size;
  }

  if (evaluation.size.width !== null && evaluation.size.height !== null) {
    return evaluation.size;
  }

  if (evaluation.size.width !== null) {
    return {
      width: evaluation.size.width,
      height: (intrinsicSize.height / intrinsicSize.width) * evaluation.size.width
    };
  }

  if (evaluation.size.height !== null) {
    return {
      width: (intrinsicSize.width / intrinsicSize.height) * evaluation.size.height,
      height: evaluation.size.height
    };
  }

  return intrinsicSize;
}

function applyRenderedSize(
  element: HTMLElement,
  evaluation: EvaluatedLayer,
  renderedSize: EvaluatedLayer["size"]
): void {
  if (evaluation.size.width === null && renderedSize.width !== null) {
    element.style.width = `${renderedSize.width}px`;
  }

  if (evaluation.size.height === null && renderedSize.height !== null) {
    element.style.height = `${renderedSize.height}px`;
  }
}

function applyLayerTransform(element: HTMLElement, evaluation: EvaluatedLayer): void {
  element.style.transformOrigin = `${evaluation.anchor.x * 100}% ${evaluation.anchor.y * 100}%`;
  if (evaluation.transform) {
    element.style.transformStyle = "preserve-3d";
    element.style.backfaceVisibility = "hidden";
  }
  element.style.transform = [
    `translate(${-evaluation.anchor.x * 100}%, ${-evaluation.anchor.y * 100}%)`,
    ...transitionTransformParts(evaluation),
    `rotate(${evaluation.rotation}deg)`,
    `scale(${evaluation.scale})`
  ].join(" ");
}

function transitionTransformParts(evaluation: EvaluatedLayer): string[] {
  if (!evaluation.transform) {
    return [];
  }

  return [
    `perspective(1200px)`,
    `rotateX(${evaluation.transform.rotateX}deg)`,
    `rotateY(${evaluation.transform.rotateY}deg)`,
    `skewX(${evaluation.transform.skewX}deg)`,
    `skewY(${evaluation.transform.skewY}deg)`,
    `scaleX(${evaluation.transform.scaleX})`,
    `scaleY(${evaluation.transform.scaleY})`
  ];
}

async function waitForDocumentFonts(document: Document): Promise<void> {
  if (document.fonts) {
    await document.fonts.ready;
  }
}

function escapeCssString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\a ");
}

function getRenderRoot(options: BrowserRendererOptions): HTMLElement {
  if (options.root) {
    return options.root;
  }

  const document = getRuntimeDocument(options.document);
  const existingRoot = document.querySelector<HTMLElement>("[data-kavio-runtime-root='true']");
  if (existingRoot) {
    return existingRoot;
  }

  if (!document.body) {
    throw new Error("Browser renderer requires a document body or an explicit root element.");
  }

  const root = document.createElement("div");
  root.dataset.kavioRuntimeRoot = "true";
  document.body.append(root);
  return root;
}

function getLoadedComposition(composition: KavioDocument): LoadedComposition {
  const dimensions = getCanvasDimensions(composition.composition);
  return {
    width: dimensions.width,
    height: dimensions.height,
    fps: composition.composition.fps,
    durationFrames: composition.composition.durationFrames
  };
}

function assertRenderableFrame(frame: number, composition: KavioDocument): void {
  if (!Number.isInteger(frame) || frame < 0) {
    throw new Error("Frame must be a non-negative integer.");
  }

  if (frame >= composition.composition.durationFrames) {
    throw new Error("Frame must be less than composition.durationFrames.");
  }
}

function cloneComposition(composition: KavioDocument): KavioDocument {
  return cloneJson(composition);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function withDefinedOptions<T extends object>(options: Partial<{ [K in keyof T]: T[K] | undefined }>): T {
  const defined: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined) {
      defined[key] = value;
    }
  }

  return defined as T;
}

function getOptionalRuntimeDocument(options: BrowserRendererOptions): Document | undefined {
  if (options.root) {
    return options.root.ownerDocument;
  }

  if (options.document) {
    return options.document;
  }

  return typeof document === "undefined" ? undefined : document;
}

function getRuntimeHost(documentOverride: Document | undefined): Window {
  const defaultView = getRuntimeDocument(documentOverride).defaultView;
  if (defaultView) {
    return defaultView;
  }

  if (typeof window === "undefined") {
    throw new Error("Browser renderer runtime installation requires a Window.");
  }

  return window;
}

function getRuntimeDocument(documentOverride: Document | undefined): Document {
  if (documentOverride) {
    return documentOverride;
  }

  if (typeof document === "undefined") {
    throw new Error("Browser renderer requires a DOM document.");
  }

  return document;
}
