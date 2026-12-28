import {
  createElement,
  useEffect,
  useRef,
  useState,
  type CSSProperties
} from "react";
import type { KavioDocument } from "@kitsra/kavio-schema";

export type KavioPlayerExportSelection = string | number | null | undefined;

export type KavioPlaybackEvent = "play" | "pause" | "ended" | "loop" | "seeked";
export interface KavioPlayerState {
  volume?: number;
  loop: boolean;
  playbackRate: number;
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

/** Structural return type so this browser-only entry point need not import the renderer. */
export interface KavioPlayerRenderedFrame {
  frame: number;
  width: number;
  height: number;
  layers: readonly unknown[];
}

/** @internal Stable marker for sequencing content, resolved props, and controlled seeks. */
export function createKavioPlayerPreparationKey(
  contentRequest: number,
  proxyKey: string,
  props: Record<string, unknown> | undefined
): string {
  return JSON.stringify([contentRequest, proxyKey, props ?? null]);
}

export interface KavioPlayerController {
  readonly state: KavioPlayerState;
  loadComposition(composition: KavioDocument, options?: { export?: KavioPlayerExportSelection }): Promise<unknown>;
  updateProps(values: Record<string, unknown>): Promise<unknown>;
  setLoop(loop: boolean): void;
  play(): void;
  pause(): void;
  /** Present on current browser-preview controllers; optional for legacy injected factories. */
  seekAndWait?(frame: number, timeoutMs?: number): Promise<KavioPlayerRenderedFrame>;
  setMuted?(muted: boolean): void;
  setVolume?(volume: number): void;
  requestFullscreen?(): Promise<void>;
  setPlaybackRate?(rate: number): void;
  setVideoProxies?(proxies: Readonly<Record<string, string>>): Promise<unknown>;
  subscribe(listener: (state: Readonly<KavioPlayerState>) => void): () => void;
  destroy(): void;
}

export interface KavioPlayerControllerOptions {
  root: HTMLElement;
  controlsRoot?: HTMLElement;
  loop?: boolean;
  frameStep?: number;
  videoProxies?: Readonly<Record<string, string>>;
  onPlaybackEvent?: (event: KavioPlaybackEvent, state: Readonly<KavioPlayerState>) => void;
  onAudioError?: (trackId: string, message: string) => void;
}

/** Inject createBrowserPreviewController from @kitsra/kavio-browser-renderer in browser applications. */
export type KavioPlayerControllerFactory = (options: KavioPlayerControllerOptions) => KavioPlayerController;

export interface KavioPlayerProps {
  composition: KavioDocument;
  createController: KavioPlayerControllerFactory;
  /** Resolved against the Kavio document after it has loaded. */
  props?: Record<string, unknown>;
  export?: KavioPlayerExportSelection;
  controls?: boolean;
  loop?: boolean;
  frameStep?: number;
  muted?: boolean;
  volume?: number;
  playbackRate?: number;
  /** Controlled preview frame. Current browser controllers pause and await decoded video. */
  frame?: number;
  seekTimeoutMs?: number;
  /** Preview-only video source URLs indexed by asset ID. */
  videoProxies?: Readonly<Record<string, string>>;
  onPlaybackEvent?: (event: KavioPlaybackEvent, state: Readonly<KavioPlayerState>) => void;
  onAudioError?: (trackId: string, message: string) => void;
  autoPlay?: boolean;
  className?: string;
  style?: CSSProperties;
  onStateChange?: (state: Readonly<KavioPlayerState>) => void;
  onError?: (error: unknown) => void;
  onController?: (controller: KavioPlayerController | null) => void;
}

export interface KavioPlayerLifecycleOptions {
  createController: KavioPlayerControllerFactory;
  controllerOptions: KavioPlayerControllerOptions;
  onStateChange?: (state: Readonly<KavioPlayerState>) => void;
  onError?: (error: unknown) => void;
}

export interface KavioPlayerLifecycle {
  readonly controller: KavioPlayerController;
  load(composition: KavioDocument, selection: KavioPlayerExportSelection): Promise<boolean>;
  updateProps(props: Record<string, unknown>): Promise<boolean>;
  setVideoProxies(proxies: Readonly<Record<string, string>>): Promise<boolean>;
  seekAndWait(frame: number, timeoutMs?: number): Promise<KavioPlayerRenderedFrame | null>;
  destroy(): void;
}

/**
 * Owns cancellation-safe controller work independently from React. It is
 * exported for framework adapters and focused lifecycle tests.
 */
export function createKavioPlayerLifecycle(options: KavioPlayerLifecycleOptions): KavioPlayerLifecycle {
  const controller = options.createController(options.controllerOptions);
  let destroyed = false;
  const operations = { content: 0, props: 0, seek: 0 };
  let contentTail: Promise<void> = Promise.resolve();
  let contentBusy = false;
  let propTail: Promise<void> = Promise.resolve();
  let propBusy = false;
  const unsubscribe = controller.subscribe((state) => {
    if (!destroyed) options.onStateChange?.(state);
  });

  function runSerialized(
    lane: "content" | "props",
    operationFn: () => Promise<unknown>
  ): Promise<boolean> {
    const token = ++operations[lane];
    const tail = lane === "content" ? contentTail : propTail;
    const busy = lane === "content" ? contentBusy : propBusy;
    const execute = async () => {
      if (destroyed || token !== operations[lane]) return false;
      try {
        await operationFn();
        return !destroyed && token === operations[lane];
      } catch (error) {
        if (!destroyed && token === operations[lane]) options.onError?.(error);
        return false;
      }
    };
    const next = busy ? tail.then(execute) : execute();
    const settled = next.then(() => undefined, () => undefined);
    if (lane === "content") {
      contentBusy = true;
      contentTail = settled;
      void settled.then(() => { if (contentTail === settled) contentBusy = false; });
    } else {
      propBusy = true;
      propTail = settled;
      void settled.then(() => { if (propTail === settled) propBusy = false; });
    }
    return next;
  }

  return {
    controller,
    load: (composition, selection) => runSerialized("content", () => selection === undefined
      ? controller.loadComposition(composition)
      : controller.loadComposition(composition, { export: selection })
    ),
    updateProps: (props) => runSerialized("props", () => controller.updateProps(props)),
    setVideoProxies: (proxies) =>
      controller.setVideoProxies === undefined ? Promise.resolve(!destroyed) : runSerialized("content", () => controller.setVideoProxies!(proxies)),
    seekAndWait: async (frame, timeoutMs) => {
      if (controller.seekAndWait === undefined || destroyed) return null;
      const token = ++operations.seek;
      try {
        const rendered = await controller.seekAndWait(frame, timeoutMs);
        return !destroyed && token === operations.seek ? rendered : null;
      } catch (error) {
        if (!destroyed && token === operations.seek) options.onError?.(error);
        return null;
      }
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      operations.content += 1;
      operations.props += 1;
      operations.seek += 1;
      unsubscribe();
      controller.destroy();
    }
  };
}

/**
 * Browser-only React wrapper for Kavio's preview controller. Import this from
 * @kitsra/kavio-react/player and inject the browser renderer factory.
 */
export function KavioPlayer({
  composition,
  createController,
  props,
  export: exportSelection,
  controls = true,
  loop,
  frameStep,
  muted,
  volume,
  playbackRate,
  frame,
  seekTimeoutMs,
  videoProxies,
  onAudioError,
  onPlaybackEvent,
  autoPlay = false,
  className,
  style,
  onStateChange,
  onError,
  onController
}: KavioPlayerProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const [lifecycle, setLifecycle] = useState<KavioPlayerLifecycle | null>(null);
  const [loadedRequest, setLoadedRequest] = useState(0);
  const [preparedKey, setPreparedKey] = useState("");
  const loadRequestRef = useRef(0);
  const stateChangeRef = useRef(onStateChange);
  const errorRef = useRef(onError);
  const controllerRef = useRef(onController);
  const audioErrorRef = useRef(onAudioError);
  const playbackEventRef = useRef(onPlaybackEvent);
  const proxyKeyRef = useRef<string | null>(null);
  const hadProps = useRef(false);
  stateChangeRef.current = onStateChange;
  errorRef.current = onError;
  controllerRef.current = onController;
  audioErrorRef.current = onAudioError;
  playbackEventRef.current = onPlaybackEvent;
  const proxyKey = JSON.stringify(Object.entries(videoProxies ?? {}).sort(([left], [right]) => left.localeCompare(right)));
  const preparationKey = createKavioPlayerPreparationKey(loadedRequest, proxyKey, props);

  useEffect(() => {
    const root = stageRef.current;
    if (root === null) return;
    const next = createKavioPlayerLifecycle({
      createController,
      controllerOptions: {
        root,
        ...(controls && controlsRef.current !== null ? { controlsRoot: controlsRef.current } : {}),
        ...(loop === undefined ? {} : { loop }),
        ...(frameStep === undefined ? {} : { frameStep }),
        ...(videoProxies === undefined ? {} : { videoProxies }),
        onPlaybackEvent: (event,state) => playbackEventRef.current?.(event,state),
        onAudioError: (trackId, message) => audioErrorRef.current?.(trackId, message)
      },
      onStateChange: (state) => stateChangeRef.current?.(state),
      onError: (error) => errorRef.current?.(error)
    });
    controllerRef.current?.(next.controller);
    proxyKeyRef.current = proxyKey;
    setLifecycle(next);
    return () => {
      next.destroy();
      controllerRef.current?.(null);
      setLifecycle((current) => current === next ? null : current);
    };
  }, [createController, controls, frameStep]);

  useEffect(() => {
    if (lifecycle === null || loop === undefined) return;
    lifecycle.controller.setLoop(loop);
  }, [lifecycle, loop]);

  useEffect(() => {
    if (lifecycle === null || muted === undefined) return;
    lifecycle.controller.setMuted?.(muted);
  }, [lifecycle, muted]);

  useEffect(() => {
    if (lifecycle === null || volume === undefined) return;
    try {
      lifecycle.controller.setVolume?.(volume);
    } catch (error) {
      errorRef.current?.(error);
    }
  }, [lifecycle, volume]);

  useEffect(() => {
    if (lifecycle === null || playbackRate === undefined) return;
    try {
      lifecycle.controller.setPlaybackRate?.(playbackRate);
    } catch (error) {
      errorRef.current?.(error);
    }
  }, [lifecycle, playbackRate]);

  useEffect(() => {
    if (lifecycle === null) return;
    let cancelled = false;
    const request = ++loadRequestRef.current;
    void lifecycle.load(composition, exportSelection).then((loaded) => {
      if (!cancelled && loaded && request === loadRequestRef.current) setLoadedRequest(request);
    });
    return () => { cancelled = true; };
  }, [lifecycle, composition, exportSelection]);

  useEffect(() => {
    if (lifecycle === null || loadedRequest === 0 || proxyKeyRef.current === proxyKey) return;
    let cancelled = false;
    const request = ++loadRequestRef.current;
    proxyKeyRef.current = proxyKey;
    void lifecycle.setVideoProxies(videoProxies ?? {}).then((loaded) => {
      if (!cancelled && loaded && request === loadRequestRef.current) setLoadedRequest(request);
    });
    return () => { cancelled = true; };
  }, [lifecycle, loadedRequest, proxyKey]);

  useEffect(() => {
    if (lifecycle === null || loadedRequest !== loadRequestRef.current) return;
    if (props === undefined && !hadProps.current) {
      setPreparedKey(preparationKey);
      return;
    }
    let cancelled = false;
    // Re-resolve template defaults when controlled props are removed.
    hadProps.current = props !== undefined;
    void lifecycle.updateProps(props ?? {}).then((updated) => {
      if (!cancelled && updated && loadedRequest === loadRequestRef.current) setPreparedKey(preparationKey);
    });
    return () => { cancelled = true; };
  }, [lifecycle, loadedRequest, preparationKey]);

  useEffect(() => {
    if (lifecycle === null || loadedRequest !== loadRequestRef.current || preparedKey !== preparationKey || frame !== undefined || !autoPlay) return;
    lifecycle.controller.play();
  }, [lifecycle, preparedKey, preparationKey, frame, autoPlay]);

  useEffect(() => {
    if (lifecycle === null || loadedRequest !== loadRequestRef.current || frame === undefined || preparedKey !== preparationKey) return;
    void lifecycle.seekAndWait(frame, seekTimeoutMs);
  }, [lifecycle, frame, seekTimeoutMs, preparedKey, preparationKey]);

  return createElement(
    "div",
    { className, style, "data-kavio-player": "true" },
    createElement("div", { ref: stageRef, "data-kavio-player-stage": "true" }),
    controls ? createElement("div", { ref: controlsRef, "data-kavio-player-controls": "true" }) : null
  );
}
